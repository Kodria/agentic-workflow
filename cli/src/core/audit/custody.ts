// cli/src/core/audit/custody.ts
//
// Identidad del checkout, locks y autoridad para escribir. `owner.json` es la
// única autoridad: ni el archivo versionado ni un evento otorgan permisos.
import fs from 'fs';
import path from 'path';
import { isRegularFileInside } from '../changes/fs-safe';
import { commonGitDir, currentBranch, headSha, repoRoot } from '../changes/git';
import { isPlain, readOwner, samePlace, saveOwner, type Checkout, type Owner, type Place } from './owner';
import type { AuditCursor } from './cursor';
import {
    AUDIT_DIR, AuditError, MAX_AUDIT_BYTES, MAX_EVENTS, buildEvent, isRunId, sanitizeBranch, serializeEvent, type AuditEvent, type AuditOrigin,
} from './schema';
import { appendToLog, directoryIdentity, readBounded, realDirectory, replaceFile, safeDirectory, syncLog, withLock, type AppendResult } from './store';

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
    if (owner.state === 'closed') throw new AuditError('closed', owner.abandoned === undefined ? 'run is already closed' : 'run was abandoned');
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
    if (event.type === 'plan.bound' && !(event.origin === 'cli' && String(event.data.planRef).startsWith(`external:${event.runId}:`)) && !isRegularFileInside(root, event.data.planRef as string)) {
        throw new AuditError('invalid-event', 'data.planRef is not an accepted value');
    }
    return event;
}

// ---------------------------------------------------------------------------
// Hechos retenidos
//
// Anotar un control mientras corre no puede ensuciar el árbol que ese control certifica: con la
// custodia vinculada, el hecho espera en estado local (con su momento, rama y commit) y entra en el
// archivo versionado delante del siguiente anexado o al cerrar la ejecución.

const HELD_FILE = 'held.jsonl';
const MAX_HELD_BYTES = 4 * 1024 * 1024;
// Lo retenido nunca ocupa el log entero: queda sitio para los eventos corrientes.
const MAX_HELD_SEQ = MAX_EVENTS - 1000;
const MAX_HELD_LOG_BYTES = MAX_AUDIT_BYTES - 4 * 1024 * 1024;

type Environment = ReturnType<typeof environment>;

const heldFile = (directory: string): string => path.join(directory, HELD_FILE);

function heldText(directory: string): string {
    try { return readBounded(heldFile(directory), MAX_HELD_BYTES)?.toString('utf8') ?? ''; } catch { return ''; }
}

interface Held { line: string; build: (seq: number) => AuditEvent; }

/** Los retenidos que aún faltan en el log. Una línea dañada o ya anexada se salta: nunca bloquea la custodia. */
function heldRecords(directory: string, runId: string, cursor: AuditCursor): Held[] {
    const seen = new Set<string>();
    return heldText(directory).split('\n').flatMap((line) => {
        try {
            const { origin, env, input } = JSON.parse(line) as { origin: AuditOrigin; env: Environment; input: unknown };
            const build = (seq: number) => buildEvent(runId, origin, input, { ...env, seq });
            const event = build(1);
            serializeEvent(event);
            if (seen.has(event.eventId) || cursor.keys[event.eventId] !== undefined) return [];
            seen.add(event.eventId);
            return [{ line, build }];
        } catch {
            return [];
        }
    });
}

/** Lo retenido como eventos legibles, numerado a continuación de lo ya escrito. */
export function heldEvents(directory: string, owner: Owner): AuditEvent[] {
    return heldRecords(directory, owner.runId, owner.cursor).map(({ build }, index) => build(owner.cursor.seq + index + 1));
}

/** Cuántos retenidos, en orden, caben todavía dejando libre el margen y los `ordinary` que van detrás. */
function fitting(held: readonly Held[], cursor: AuditCursor, ordinary: number): number {
    let bytes = cursor.bytes;
    let count = 0;
    for (const { build } of held) {
        const seq = cursor.seq + count + 1;
        if (seq + ordinary > MAX_HELD_SEQ) break;
        bytes += Buffer.byteLength(serializeEvent(build(seq)));
        if (bytes > MAX_HELD_LOG_BYTES) break;
        count++;
    }
    return count;
}

/** Retira lo ya anexado; lo que no cupo sigue pendiente. Fallar aquí no tumba el anexado: el cursor deduplica. */
function keepHeld(directory: string, rest: readonly Held[]): void {
    if (heldText(directory) === '') return;
    try {
        if (rest.length === 0) fs.rmSync(heldFile(directory), { force: true });
        else replaceFile(heldFile(directory), rest.map(({ line }) => `${line}\n`).join(''));
    } catch { /* se reintenta en el siguiente anexado */ }
}

/** Anota sin tocar el árbol. Antes del traspaso la cola ya es privada y se escribe en ella directamente. */
export function hold(directory: string, owner: Owner, origin: AuditOrigin, inputs: readonly unknown[], assertHeld: () => void): AppendResult[] {
    if (owner.state !== 'bound') return write(directory, owner, origin, inputs, assertHeld);
    const env = environment(owner.root.path);
    const events = inputs.map((input) => buildEvent(owner.runId, origin, input, { ...env, seq: 1 }));
    const prior = readBounded(heldFile(directory), MAX_HELD_BYTES)?.toString('utf8') ?? '';
    const next = prior + inputs.map((input) => `${JSON.stringify({ origin, env, input })}\n`).join('');
    const waiting = next.split('\n').length - 1;
    if (Buffer.byteLength(next) > MAX_HELD_BYTES || owner.cursor.seq + waiting > MAX_HELD_SEQ) throw new AuditError('limit-exceeded', 'too many pending records for this run');
    assertHeld();
    replaceFile(heldFile(directory), next);
    return events.map((event) => ({ eventId: event.eventId, duplicate: false }));
}

/** Anexa al log vigente, delante lo retenido, y confirma el cursor; el llamador ya tiene el lock y la custodia. */
export function write(directory: string, owner: Owner, origin: AuditOrigin, inputs: readonly unknown[], assertHeld: () => void): AppendResult[] {
    const log = logOf(directory, owner);
    const synced = syncLog(log, owner.cursor, owner.runId, directory);
    const env = environment(owner.root.path);
    const builders = inputs.map((input) => (seq: number) => assertReferences(owner.root.path, buildEvent(owner.runId, origin, input, { ...env, seq })));
    const held = owner.state === 'bound' ? heldRecords(directory, owner.runId, synced.cursor) : [];
    const drained = fitting(held, synced.cursor, builders.length);
    const appended = appendToLog(log, synced, [...held.slice(0, drained).map(({ build }) => build), ...builders], assertHeld);
    owner.cursor = appended.cursor;
    saveOwner(directory, owner);
    // Retirarlos después de guardar el cursor: una interrupción los reintenta y el cursor los deduplica.
    if (owner.state === 'bound') keepHeld(directory, held.slice(drained));
    return appended.results.slice(drained);
}

export const hasHeld = (directory: string): boolean => heldText(directory) !== '';

/** Un lote de escritor interno: acotado y con el productor del origen si no trae otro. */
export function assertBatch(inputs: readonly unknown[]): void {
    if (!Array.isArray(inputs) || inputs.length === 0 || inputs.length > MAX_BATCH) throw new AuditError('limit-exceeded', 'an append takes between 1 and 64 events');
}

export const withProducer = (inputs: readonly unknown[], origin: AuditOrigin): unknown[] =>
    inputs.map((input) => (isPlain(input) && input.producer === undefined ? { ...input, producer: origin } : input));
