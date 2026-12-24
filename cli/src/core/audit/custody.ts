// cli/src/core/audit/custody.ts
//
// Identidad del checkout, locks y autoridad para escribir. `owner.json` es la
// única autoridad: ni el archivo versionado ni un evento otorgan permisos.
import path from 'path';
import { isRegularFileInside } from '../changes/fs-safe';
import { commonGitDir, currentBranch, headSha, repoRoot } from '../changes/git';
import { isPlain, readOwner, samePlace, saveOwner, type Checkout, type Owner, type Place } from './owner';
import { AUDIT_DIR, AuditError, buildEvent, isRunId, sanitizeBranch, type AuditEvent, type AuditOrigin } from './schema';
import { appendToLog, directoryIdentity, realDirectory, safeDirectory, syncLog, withLock, type AppendResult } from './store';

export const MAX_BATCH = 64;
export const AUDIT_SEGMENTS = AUDIT_DIR.split('/');

export function placeOf(directory: string): Place {
    const real = realDirectory(directory);
    return { path: real, ...directoryIdentity(real) };
}

export function checkoutAt(cwd: string): Checkout {
    const top = repoRoot(cwd);
    const common = commonGitDir(cwd);
    if (top === null || common === null) throw new AuditError('not-repository', 'not inside a git working tree');
    const commonDir = realDirectory(common);
    return { root: placeOf(top), commonDir, repository: directoryIdentity(commonDir) };
}

export function cyclesDir(checkout: Checkout, create: boolean): string | null {
    return safeDirectory(checkout.commonDir, ['awm', 'cycles'], create);
}

export function runDir(checkout: Checkout, runId: string): string {
    if (!isRunId(runId)) throw new AuditError('invalid-run', 'runId must be a lowercase UUID v4');
    const directory = safeDirectory(checkout.commonDir, ['awm', 'cycles', runId], false);
    if (directory === null) throw new AuditError('run-not-found', 'run not found in this repository');
    return directory;
}

function loadRun(checkout: Checkout, runId: string): { directory: string; owner: Owner } {
    const directory = runDir(checkout, runId);
    const owner = readOwner(directory, runId);
    if (!owner) throw new AuditError('run-not-found', 'run not found in this repository');
    if (!samePlace(owner.repository, checkout.repository)) throw new AuditError('foreign-repository', 'run record belongs to a different repository');
    return { directory, owner };
}

/** Lock de repositorio (propiedad entre ejecuciones) y después el de la ejecución. */
export function locked<T>(checkout: Checkout, runId: string, critical: (run: { directory: string; owner: Owner }, assertHeld: () => void) => T): T {
    const directory = runDir(checkout, runId);
    return withLock(path.join(cyclesDir(checkout, true)!, 'repo.lock'), (repoHeld) =>
        withLock(path.join(directory, 'lock'), (runHeld) => critical(loadRun(checkout, runId), () => { repoHeld(); runHeld(); })));
}

export function lockedRun<T>(checkout: Checkout, runId: string, critical: (run: { directory: string; owner: Owner }, assertHeld: () => void) => T): T {
    const directory = runDir(checkout, runId);
    return withLock(path.join(directory, 'lock'), (held) => critical(loadRun(checkout, runId), held));
}

export function assertOpen(owner: Owner): void {
    if (owner.state === 'closed') throw new AuditError('closed', 'run is already closed');
}

/** Solo la raíz vigente escribe: ni el checkout anterior ni una raíz ajena. */
export function assertCustody(owner: Owner, checkout: Checkout): void {
    assertOpen(owner);
    if (owner.state === 'moving') throw new AuditError('transfer-pending', 'custody transfer is pending; run bind again or resume from the destination');
    if (!samePlace(owner.root, checkout.root)) throw new AuditError('wrong-root', 'this checkout is not the bound root of the run');
}

export function stillThere(place: Place): boolean {
    try { return samePlace(directoryIdentity(place.path), place); } catch { return false; }
}

export function assertRootPresent(place: Place): void {
    if (!stillThere(place)) throw new AuditError('wrong-root', 'the bound root is no longer the same directory');
}

export function auditFileAt(root: Place, runId: string, create: boolean): string | null {
    const directory = safeDirectory(root.path, AUDIT_SEGMENTS, create);
    return directory === null ? null : path.join(directory, `${runId}.jsonl`);
}

/** Cola privada hasta el traspaso; después, el archivo versionado de la raíz vigente. */
function logOf(directory: string, owner: Owner): string {
    if (owner.state === 'pending' || owner.state === 'moving') return path.join(directory, 'queue.jsonl');
    assertRootPresent(owner.root);
    return auditFileAt(owner.root, owner.runId, true)!;
}

export function environment(root: string): { ts: string; branch: string | null; commit: string | null } {
    const branch = currentBranch(root);
    return { ts: new Date().toISOString(), branch: sanitizeBranch(branch), commit: branch === null ? headSha(root) : null };
}

export function assertBranch(root: string, recorded: string | null): void {
    if (currentBranch(root) !== recorded) throw new AuditError('branch-mismatch', 'the checkout is not on the branch recorded for the run');
}

/** Un plan referido tiene que ser un archivo real del checkout, escrito tal cual. */
function assertReferences(root: string, event: AuditEvent): AuditEvent {
    if (event.type === 'plan.bound' && !isRegularFileInside(root, event.data.planRef as string)) {
        throw new AuditError('invalid-event', 'data.planRef is not an accepted value');
    }
    return event;
}

/** Anexa al log vigente y confirma el cursor; el llamador ya tiene el lock y la custodia. */
export function write(directory: string, owner: Owner, origin: AuditOrigin, inputs: readonly unknown[], assertHeld: () => void): AppendResult[] {
    const log = logOf(directory, owner);
    const synced = syncLog(log, owner.cursor, owner.runId, directory);
    const env = environment(owner.root.path);
    const builders = inputs.map((input) => (seq: number) => assertReferences(owner.root.path, buildEvent(owner.runId, origin, input, { ...env, seq })));
    const appended = appendToLog(log, synced, builders, assertHeld);
    owner.cursor = appended.cursor;
    saveOwner(directory, owner);
    return appended.results;
}

/** Un lote de escritor interno: acotado y con el productor del origen si no trae otro. */
export function assertBatch(inputs: readonly unknown[]): void {
    if (!Array.isArray(inputs) || inputs.length === 0 || inputs.length > MAX_BATCH) throw new AuditError('limit-exceeded', 'an append takes between 1 and 64 events');
}

export const withProducer = (inputs: readonly unknown[], origin: AuditOrigin): unknown[] =>
    inputs.map((input) => (isPlain(input) && input.producer === undefined ? { ...input, producer: origin } : input));
