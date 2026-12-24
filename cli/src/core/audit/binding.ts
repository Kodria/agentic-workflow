// cli/src/core/audit/binding.ts
//
// Custodia de una ejecución. `<git-common-dir>/awm/cycles/<runId>/owner.json` es
// la única autoridad: repositorio, checkout emisor, raíz vigente, generación,
// estado y cursor. El índice `sessions/` solo apunta a él. Nada de esto se
// versiona; lo único que entra en Git es `docs/awm/audit/<runId>.jsonl`.
//
//   pending ──bind──▶ moving ──(prefijo materializado)──▶ bound ──▶ closed
//
// Ni el archivo versionado ni un evento otorgan permisos: la custodia se decide
// por identidad de filesystem del repositorio y del checkout.
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { isRegularFileInside } from '../changes/fs-safe';
import { commonGitDir, currentBranch, headSha, isAncestor, listWorktreeRoots, repoRoot } from '../changes/git';
import { addFlowDecision, parseFlowSnapshot, type FlowSnapshot } from '../process/flow-selection';
import { emptyCursor, parseCursor, recoverCursor, verifiesPrefix, type AuditCursor } from './cursor';
import {
    AUDIT_DIR, AuditError, CYCLE_PROTOCOL, MAX_AUDIT_BYTES, MAX_FLOW_BYTES, OBSERVABLE_TYPES, SESSION_PROVIDERS,
    auditRelativePath, buildEvent, isCliVersion, isRunId, sanitizeBranch, sourceLabel, serializeEvent, sha256,
    type AuditEvent, type AuditEventInput, type AuditOrigin, type SessionProvider,
} from './schema';
import {
    appendToLog, directoryIdentity, leafStat, publishExclusive, readAuditLog, readBounded, realDirectory, replaceFile, safeDirectory,
    sameIdentity, sanitized, syncLog, toLf, withLock, type AppendResult, type FileIdentity,
} from './store';

const OWNER_SCHEMA = 'awm-cycle-owner/v1';
const SESSION_SCHEMA = 'awm-cycle-session/v1';
const MAX_OWNER_BYTES = 4 * 1024 * 1024;
const MAX_SESSIONS = 64;
const MAX_BATCH = 64;
const FLOW_CHUNK_BYTES = 40 * 1024;
const MAX_DECISIONS = 4096;
const AUDIT_SEGMENTS = AUDIT_DIR.split('/');

export type RunState = 'pending' | 'moving' | 'bound' | 'closed';
interface Place extends FileIdentity { path: string; }
interface Owner {
    schema: typeof OWNER_SCHEMA;
    protocol: typeof CYCLE_PROTOCOL;
    runId: string;
    repository: FileIdentity;
    emitter: Place;
    base: string;
    /** Rama del emisor al abrir; tras el traspaso, la del destino. `null` si HEAD está separado. */
    branch: string | null;
    generation: number;
    state: RunState;
    /** Raíz con custodia: el emisor mientras está `pending`. */
    root: Place;
    transfer: { target: Place; branch: string | null; line: string; prefix: string } | null;
    sessions: string[];
    cursor: AuditCursor;
}
interface Checkout { root: Place; commonDir: string; repository: FileIdentity; }
export interface RunHandle { runId: string; generation: number; state: RunState; root: string; }
export type SessionResolution =
    | { ok: true; runId: string; generation: number; root: string; auditPath: string }
    | { ok: false; reason: 'no-binding' | 'invalid-index' | 'not-bound' | 'stale-generation' | 'destination-unavailable' };

const isPlain = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const samePlace = (left: FileIdentity, right: FileIdentity): boolean => sameIdentity(left, right);
const handle = (owner: Owner): RunHandle => ({ runId: owner.runId, generation: owner.generation, state: owner.state, root: owner.root.path });

// ---------------------------------------------------------------------------
// Checkout y estado local

function placeOf(directory: string): Place {
    const real = realDirectory(directory);
    return { path: real, ...directoryIdentity(real) };
}

function checkoutAt(cwd: string): Checkout {
    const top = repoRoot(cwd);
    const common = commonGitDir(cwd);
    if (top === null || common === null) throw new AuditError('not-repository', 'not inside a git working tree');
    const commonDir = realDirectory(common);
    return { root: placeOf(top), commonDir, repository: directoryIdentity(commonDir) };
}

function cyclesDir(checkout: Checkout, create: boolean): string | null {
    return safeDirectory(checkout.commonDir, ['awm', 'cycles'], create);
}

function runDir(checkout: Checkout, runId: string): string {
    if (!isRunId(runId)) throw new AuditError('invalid-run', 'runId must be a lowercase UUID v4');
    const directory = safeDirectory(checkout.commonDir, ['awm', 'cycles', runId], false);
    if (directory === null) throw new AuditError('run-not-found', 'run not found in this repository');
    return directory;
}

function parsePlace(raw: unknown): Place | undefined {
    if (!isPlain(raw) || typeof raw.path !== 'string' || !path.isAbsolute(raw.path) || typeof raw.dev !== 'string' || typeof raw.ino !== 'string') return undefined;
    return { path: raw.path, dev: raw.dev, ino: raw.ino };
}

const isBranch = (value: unknown): value is string | null => value === null || (typeof value === 'string' && value.length > 0 && value.length <= 4096);

function parseOwner(raw: unknown, runId: string): Owner | undefined {
    if (!isPlain(raw) || raw.schema !== OWNER_SCHEMA || raw.protocol !== CYCLE_PROTOCOL || raw.runId !== runId) return undefined;
    const { repository, base, branch, generation, state, transfer, sessions } = raw;
    const emitter = parsePlace(raw.emitter);
    const root = parsePlace(raw.root);
    const cursor = parseCursor(raw.cursor);
    if (!emitter || !root || !cursor || !isPlain(repository) || typeof repository.dev !== 'string' || typeof repository.ino !== 'string'
        || typeof base !== 'string' || !/^[0-9a-f]{40,64}$/.test(base) || !isBranch(branch) || !Number.isSafeInteger(generation) || (generation as number) < 1
        || !['pending', 'moving', 'bound', 'closed'].includes(state as string)
        || !Array.isArray(sessions) || sessions.length > MAX_SESSIONS || !sessions.every((key) => typeof key === 'string' && /^[0-9a-f]{64}$/.test(key))) return undefined;
    let parsedTransfer: Owner['transfer'] = null;
    if (state === 'moving') {
        const target = isPlain(transfer) ? parsePlace(transfer.target) : undefined;
        if (!isPlain(transfer) || !target || !isBranch(transfer.branch) || typeof transfer.line !== 'string' || typeof transfer.prefix !== 'string') return undefined;
        parsedTransfer = { target, branch: transfer.branch, line: transfer.line, prefix: transfer.prefix };
    }
    return {
        schema: OWNER_SCHEMA, protocol: CYCLE_PROTOCOL, runId, repository: { dev: repository.dev, ino: repository.ino }, emitter, base, branch,
        generation: generation as number, state: state as RunState, root, transfer: parsedTransfer, sessions: sessions as string[], cursor,
    };
}

function readJson(file: string, maxBytes: number): unknown {
    const content = readBounded(file, maxBytes);
    if (content === null) return null;
    try { return JSON.parse(content.toString('utf8')) as unknown; } catch { return undefined; }
}

function readOwner(directory: string, runId: string): Owner | null {
    const raw = readJson(path.join(directory, 'owner.json'), MAX_OWNER_BYTES);
    if (raw === null) return null;
    const owner = parseOwner(raw, runId);
    if (!owner) throw new AuditError('invalid-state', 'cycle record is invalid; it is preserved untouched');
    return owner;
}

function saveOwner(directory: string, owner: Owner): void {
    replaceFile(path.join(directory, 'owner.json'), `${JSON.stringify(owner)}\n`);
}

function loadRun(checkout: Checkout, runId: string): { directory: string; owner: Owner } {
    const directory = runDir(checkout, runId);
    const owner = readOwner(directory, runId);
    if (!owner) throw new AuditError('run-not-found', 'run not found in this repository');
    if (!samePlace(owner.repository, checkout.repository)) throw new AuditError('foreign-repository', 'run record belongs to a different repository');
    return { directory, owner };
}

/** Lock de repositorio (propiedad entre ejecuciones) y después el de la ejecución. */
function locked<T>(checkout: Checkout, runId: string, critical: (run: { directory: string; owner: Owner }, assertHeld: () => void) => T): T {
    const directory = runDir(checkout, runId);
    return withLock(path.join(cyclesDir(checkout, true)!, 'repo.lock'), (repoHeld) =>
        withLock(path.join(directory, 'lock'), (runHeld) => critical(loadRun(checkout, runId), () => { repoHeld(); runHeld(); })));
}

function lockedRun<T>(checkout: Checkout, runId: string, critical: (run: { directory: string; owner: Owner }, assertHeld: () => void) => T): T {
    const directory = runDir(checkout, runId);
    return withLock(path.join(directory, 'lock'), (held) => critical(loadRun(checkout, runId), held));
}

function assertOpen(owner: Owner): void {
    if (owner.state === 'closed') throw new AuditError('closed', 'run is already closed');
}

/** Solo la raíz vigente escribe: ni el checkout anterior ni una raíz ajena. */
function assertCustody(owner: Owner, checkout: Checkout): void {
    assertOpen(owner);
    if (owner.state === 'moving') throw new AuditError('transfer-pending', 'custody transfer is pending; run bind again or resume from the destination');
    if (!samePlace(owner.root, checkout.root)) throw new AuditError('wrong-root', 'this checkout is not the bound root of the run');
}

function stillThere(place: Place): boolean {
    try { return samePlace(directoryIdentity(place.path), place); } catch { return false; }
}

function assertRootPresent(place: Place): void {
    if (!stillThere(place)) throw new AuditError('wrong-root', 'the bound root is no longer the same directory');
}

function auditFileAt(root: Place, runId: string, create: boolean): string | null {
    const directory = safeDirectory(root.path, AUDIT_SEGMENTS, create);
    return directory === null ? null : path.join(directory, `${runId}.jsonl`);
}

/** Cola privada hasta el traspaso; después, el archivo versionado de la raíz vigente. */
function logOf(directory: string, owner: Owner): string {
    if (owner.state === 'pending' || owner.state === 'moving') return path.join(directory, 'queue.jsonl');
    assertRootPresent(owner.root);
    return auditFileAt(owner.root, owner.runId, true)!;
}

function environment(root: string): { ts: string; branch: string | null; commit: string | null } {
    const branch = currentBranch(root);
    return { ts: new Date().toISOString(), branch: sanitizeBranch(branch), commit: branch === null ? headSha(root) : null };
}

function assertBranch(root: string, recorded: string | null): void {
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
function write(directory: string, owner: Owner, origin: AuditOrigin, inputs: readonly unknown[], assertHeld: () => void): AppendResult[] {
    const log = logOf(directory, owner);
    const synced = syncLog(log, owner.cursor, owner.runId, directory);
    const env = environment(owner.root.path);
    const builders = inputs.map((input) => (seq: number) => assertReferences(owner.root.path, buildEvent(owner.runId, origin, input, { ...env, seq })));
    const appended = appendToLog(log, synced, builders, assertHeld);
    owner.cursor = appended.cursor;
    saveOwner(directory, owner);
    return appended.results;
}

// ---------------------------------------------------------------------------
// Apertura

export interface OpenRunOptions { flow: FlowSnapshot; cliVersion: string; indexDigest: string | null; }

/** El flujo completo entra en `run.open`, en partes numeradas si no cabe en un evento. */
function openingEvents(options: OpenRunOptions, base: string): AuditEventInput[] {
    const { snapshot } = parseFlowSnapshot(structuredClone(options.flow));
    if (!snapshot) throw new AuditError('invalid-event', 'flow snapshot is invalid');
    const { steps, ...header } = snapshot;
    const flow = {
        ...header,
        ...(header.source === undefined ? {} : { source: sourceLabel(header.source) }),
        diagnostics: [],
    };
    if (Buffer.byteLength(JSON.stringify(snapshot), 'utf8') > MAX_FLOW_BYTES) throw new AuditError('limit-exceeded', 'flow snapshot exceeds 1 MiB');
    const chunks: unknown[][] = [[]];
    let size = Buffer.byteLength(JSON.stringify(flow), 'utf8');
    for (const step of steps) {
        const bytes = Buffer.byteLength(JSON.stringify(step), 'utf8');
        if (size + bytes > FLOW_CHUNK_BYTES && (chunks.length === 1 || chunks[chunks.length - 1].length > 0)) {
            chunks.push([]);
            size = 0;
        }
        chunks[chunks.length - 1].push(step);
        size += bytes;
    }
    return chunks.map((chunk, part) => ({
        type: 'run.open', producer: 'cli', operationId: 'open', ordinal: part,
        data: part === 0
            ? { part, parts: chunks.length, steps: chunk, flow, protocol: CYCLE_PROTOCOL, cliVersion: isCliVersion(options.cliVersion) ? options.cliVersion : null, indexDigest: options.indexDigest, base }
            : { part, parts: chunks.length, steps: chunk },
    }));
}

/** Reserva el runId en Git común. No escribe nada en el árbol de trabajo. */
export function openRun(cwd: string, options: OpenRunOptions): RunHandle {
    return sanitized(() => {
        const checkout = checkoutAt(cwd);
        const base = headSha(checkout.root.path);
        if (base === null) throw new AuditError('not-repository', 'the repository has no commit to anchor the run');
        const inputs = openingEvents(options, base);
        const runId = crypto.randomUUID();
        // Se valida entero antes de reservar nada en disco.
        inputs.forEach((input, index) => serializeEvent(buildEvent(runId, 'cli', input, { ...environment(checkout.root.path), seq: index + 1 })));
        const directory = path.join(cyclesDir(checkout, true)!, runId);
        fs.mkdirSync(directory, { mode: 0o700 });
        const owner: Owner = {
            schema: OWNER_SCHEMA, protocol: CYCLE_PROTOCOL, runId, repository: checkout.repository, emitter: checkout.root, base,
            branch: currentBranch(checkout.root.path), generation: 1, state: 'pending', root: checkout.root, transfer: null, sessions: [], cursor: emptyCursor(),
        };
        // La cola se escribe antes que owner.json: sin él, el directorio no es una ejecución.
        write(directory, owner, 'cli', inputs, () => {});
        return handle(owner);
    });
}

// ---------------------------------------------------------------------------
// Traspaso

function destination(checkout: Checkout, cwd: string, worktree: string): Checkout {
    const invalid = new AuditError('invalid-destination', 'destination must be the root of a registered worktree of this repository');
    if (typeof worktree !== 'string' || worktree.length === 0 || worktree.includes('\0')) throw invalid;
    let target: Checkout;
    let requested: Place;
    try {
        requested = placeOf(path.resolve(cwd, worktree));
        target = checkoutAt(requested.path);
    } catch { throw invalid; }
    const registered = (listWorktreeRoots(checkout.root.path) ?? []).some((root) => {
        try { return samePlace(placeOf(root), target.root); } catch { return false; }
    });
    if (!registered || !samePlace(requested, target.root) || !samePlace(target.repository, checkout.repository)) throw invalid;
    return target;
}

function assertUnowned(checkout: Checkout, runId: string, target: Place): void {
    const cycles = cyclesDir(checkout, true)!;
    for (const name of fs.readdirSync(cycles)) {
        if (!isRunId(name) || name === runId) continue;
        const directory = safeDirectory(cycles, [name], false);
        const other = directory === null ? null : readOwner(directory, name);
        if (!other || other.state === 'pending' || other.state === 'closed') continue;
        const root = other.transfer?.target ?? other.root;
        // Una raíz que ya no está en su ruta no posee nada: su identidad puede haberse reutilizado.
        if (samePlace(root, target) && stillThere(root)) throw new AuditError('destination-occupied', 'destination is owned by another run');
    }
}

/** Temporales de una publicación cortada junto al archivo versionado: no deben acabar en un commit. */
function removeLeftovers(file: string): void {
    const name = path.basename(file);
    for (const entry of fs.readdirSync(path.dirname(file))) {
        const own = entry.startsWith(`${name}.`) || entry.startsWith(`.${name}.`);
        if (own && entry.endsWith('.tmp')) fs.rmSync(path.join(path.dirname(file), entry), { force: true });
    }
}

/** `moving` → `bound`: materializa exactamente el prefijo registrado y confirma la custodia. */
function completeTransfer(checkout: Checkout, directory: string, owner: Owner, assertHeld: () => void): void {
    const { target, branch, line, prefix } = owner.transfer!;
    assertRootPresent(target);
    assertBranch(target.path, branch);
    const queue = readBounded(path.join(directory, 'queue.jsonl'), MAX_AUDIT_BYTES);
    const expected = Buffer.concat([queue ?? Buffer.alloc(0), Buffer.from(line, 'utf8')]);
    if (sha256(expected) !== prefix) throw new AuditError('destination-divergent', 'provisional queue diverges from the recorded transfer');
    const file = auditFileAt(target, owner.runId, true)!;
    assertHeld();
    removeLeftovers(file);
    if (!leafStat(file)) publishExclusive(file, expected);
    const current = readBounded(file, MAX_AUDIT_BYTES)!;
    if (!current.equals(expected)) {
        // Solo un prefijo estricto de lo esperado es una escritura propia cortada.
        if (current.length >= expected.length || !expected.subarray(0, current.length).equals(current)) {
            throw new AuditError('destination-divergent', 'destination audit file diverges from the transfer; it is preserved');
        }
        replaceFile(file, expected.toString('utf8'), 0o644);
    }
    const { cursor } = recoverCursor(expected, emptyCursor(), owner.runId);
    assertHeld();
    Object.assign(owner, { state: 'bound', generation: owner.generation + 1, root: target, branch, transfer: null, cursor });
    saveOwner(directory, owner);
}

/** Tras confirmar la custodia: retira la cola y repunta las sesiones a la generación vigente. */
function settle(checkout: Checkout, directory: string, owner: Owner): void {
    fs.rmSync(path.join(directory, 'queue.jsonl'), { force: true });
    for (const key of owner.sessions) publishPointer(checkout, key, owner);
}

/**
 * Transfiere la custodia una sola vez a `worktree` (o la vincula al checkout
 * actual). Repetirlo no duplica eventos y completa un traspaso interrumpido.
 */
export function bindRun(cwd: string, runId: string, worktree: string): RunHandle {
    return sanitized(() => {
        const checkout = checkoutAt(cwd);
        return locked(checkout, runId, ({ directory, owner }, assertHeld) => {
            assertOpen(owner);
            const target = destination(checkout, cwd, worktree);
            if (owner.state === 'bound' || owner.state === 'moving') {
                const current = owner.transfer?.target ?? owner.root;
                if (!samePlace(current, target.root)) throw new AuditError('already-bound', 'run is already bound to another destination');
                if (!samePlace(checkout.root, owner.emitter) && !samePlace(checkout.root, target.root)) throw new AuditError('wrong-root', 'this checkout is neither the emitter nor the bound root of the run');
                if (owner.state === 'moving') completeTransfer(checkout, directory, owner, assertHeld);
                else assertBranch(target.root.path, owner.branch);
                settle(checkout, directory, owner);
                return handle(owner);
            }
            if (!samePlace(checkout.root, owner.emitter)) throw new AuditError('wrong-root', 'bind runs from the checkout that opened the run, not from another root');
            assertBranch(checkout.root.path, owner.branch);
            const head = headSha(target.root.path);
            if (head === null || !isAncestor(target.root.path, owner.base, head)) throw new AuditError('invalid-destination', 'destination does not descend from the base of the run');
            assertUnowned(checkout, runId, target.root);
            const existing = auditFileAt(target.root, runId, false);
            if (existing !== null && leafStat(existing)) throw new AuditError('destination-occupied', 'destination already has an audit file for this run');

            const synced = syncLog(path.join(directory, 'queue.jsonl'), owner.cursor, runId, directory);
            owner.cursor = synced.cursor;
            const from = environment(checkout.root.path);
            const to = environment(target.root.path);
            const generation = owner.generation + 1;
            const line = serializeEvent(buildEvent(runId, 'cli', {
                type: 'custody.transfer', producer: 'cli', operationId: `bind-${generation}`,
                data: { fromBranch: from.branch, toBranch: to.branch, fromCommit: headSha(checkout.root.path), toCommit: head, generation },
            }, { ...to, seq: owner.cursor.seq + 1 }));
            owner.state = 'moving';
            owner.transfer = {
                target: target.root, branch: currentBranch(target.root.path), line,
                prefix: sha256(Buffer.concat([synced.content, Buffer.from(line, 'utf8')])),
            };
            assertHeld();
            saveOwner(directory, owner);
            completeTransfer(checkout, directory, owner, assertHeld);
            settle(checkout, directory, owner);
            return handle(owner);
        });
    });
}

/**
 * Continúa en la raíz vinculada. No transfiere permisos: lo único que completa es
 * un traspaso ya registrado, y solo desde su destino.
 */
export function resumeRun(cwd: string, runId: string): RunHandle {
    return sanitized(() => {
        const checkout = checkoutAt(cwd);
        return locked(checkout, runId, ({ directory, owner }, assertHeld) => {
            assertOpen(owner);
            if (owner.state === 'moving' && samePlace(checkout.root, owner.transfer!.target)) {
                completeTransfer(checkout, directory, owner, assertHeld);
            }
            assertCustody(owner, checkout);
            if (owner.state === 'bound') settle(checkout, directory, owner);
            write(directory, owner, 'cli', [{ type: 'run.resume', producer: 'cli', operationId: crypto.randomUUID(), data: { generation: owner.generation } }], assertHeld);
            return handle(owner);
        });
    });
}

export function closeRun(cwd: string, runId: string): void {
    sanitized(() => {
        const checkout = checkoutAt(cwd);
        locked(checkout, runId, ({ directory, owner }, assertHeld) => {
            if (owner.state === 'closed') return;
            assertCustody(owner, checkout);
            assertHeld();
            owner.state = 'closed';
            saveOwner(directory, owner);
            for (const key of owner.sessions) {
                const file = pointerFile(checkout, key);
                if (file !== null && readPointer(file)?.runId === runId) fs.rmSync(file, { force: true });
            }
        });
    });
}

// ---------------------------------------------------------------------------
// Eventos

/** Escritor interno (CLI o adaptador de proveedor) desde la raíz vinculada. */
export function appendRunEvents(
    cwd: string, runId: string, origin: AuditOrigin, inputs: readonly unknown[], options: { generation?: number } = {},
): AppendResult[] {
    return sanitized(() => {
        if (!Array.isArray(inputs) || inputs.length === 0 || inputs.length > MAX_BATCH) throw new AuditError('limit-exceeded', 'an append takes between 1 and 64 events');
        const checkout = checkoutAt(cwd);
        return lockedRun(checkout, runId, ({ directory, owner }, assertHeld) => {
            assertCustody(owner, checkout);
            if (options.generation !== undefined && options.generation !== owner.generation) {
                throw new AuditError('stale-generation', 'writer generation is stale');
            }
            return write(directory, owner, origin, withProducer(inputs, origin), assertHeld);
        });
    });
}

const withProducer = (inputs: readonly unknown[], origin: AuditOrigin): unknown[] =>
    inputs.map((input) => (isPlain(input) && input.producer === undefined ? { ...input, producer: origin } : input));

/** Declaración externa: siempre origen y productor `agent`, y sin tipos de custodia ni de aprobación. */
export function observeEvent(cwd: string, runId: string, input: unknown): AppendResult {
    if (!isPlain(input) || Object.prototype.hasOwnProperty.call(input, 'producer') || Object.prototype.hasOwnProperty.call(input, 'origin')) {
        throw new AuditError('invalid-event', 'an observation is one object without origin or producer');
    }
    if (!(OBSERVABLE_TYPES as readonly unknown[]).includes(input.type)) throw new AuditError('invalid-event', 'event.type cannot be observed externally');
    return appendRunEvents(cwd, runId, 'agent', [{ ...input, producer: 'agent' }])[0];
}

// ---------------------------------------------------------------------------
// Índice de sesiones

function sessionKey(provider: SessionProvider, sessionId: string): string {
    if (!(SESSION_PROVIDERS as readonly string[]).includes(provider) || typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 256) {
        throw new AuditError('invalid-session', 'session needs a known provider and a bounded id');
    }
    return sha256(`${provider}\0${sessionId}`);
}

function pointerFile(checkout: Checkout, key: string, create = false): string | null {
    const directory = safeDirectory(checkout.commonDir, ['awm', 'cycles', 'sessions'], create);
    return directory === null ? null : path.join(directory, `${key}.json`);
}

function readPointer(file: string): { runId: string; generation: number } | null | undefined {
    const raw = readJson(file, 4096);
    if (raw === null) return null;
    if (!isPlain(raw) || raw.schema !== SESSION_SCHEMA || !isRunId(raw.runId) || !Number.isSafeInteger(raw.generation)) return undefined;
    return { runId: raw.runId, generation: raw.generation as number };
}

/** Creación exclusiva; solo se reemplaza el puntero propio o el de una ejecución que ya no existe. */
function publishPointer(checkout: Checkout, key: string, owner: Owner): void {
    const file = pointerFile(checkout, key, true)!;
    const content = `${JSON.stringify({ schema: SESSION_SCHEMA, runId: owner.runId, generation: owner.generation })}\n`;
    if (publishExclusive(file, Buffer.from(content, 'utf8'), 0o600) === 'created') return;
    const current = readPointer(file);
    if (current && current.runId !== owner.runId) {
        const directory = safeDirectory(checkout.commonDir, ['awm', 'cycles', current.runId], false);
        const other = directory === null ? null : readOwner(directory, current.runId);
        if (other && other.state !== 'closed') throw new AuditError('session-collision', 'this session is already bound to another run');
    }
    replaceFile(file, content);
}

/** Indexa `provider + sessionId` hacia la ejecución, desde su emisor o su raíz vinculada. */
export function bindSession(cwd: string, runId: string, provider: SessionProvider, sessionId: string): void {
    sanitized(() => {
        const key = sessionKey(provider, sessionId);
        const checkout = checkoutAt(cwd);
        locked(checkout, runId, ({ directory, owner }, assertHeld) => {
            assertOpen(owner);
            if (!samePlace(checkout.root, owner.root) && !samePlace(checkout.root, owner.emitter)) {
                throw new AuditError('wrong-root', 'this checkout is neither the emitter nor the bound root of the run');
            }
            assertHeld();
            publishPointer(checkout, key, owner);
            if (!owner.sessions.includes(key)) {
                if (owner.sessions.length >= MAX_SESSIONS) throw new AuditError('limit-exceeded', 'too many sessions for one run');
                owner.sessions.push(key);
                saveOwner(directory, owner);
            }
        });
    });
}

/**
 * Para hooks: desde cualquier checkout del mismo repositorio devuelve el destino
 * vinculado. Resolver no concede `resume` ni escritura al checkout que pregunta.
 */
export function resolveSession(cwd: string, provider: SessionProvider, sessionId: string): SessionResolution {
    return sanitized((): SessionResolution => {
        const key = sessionKey(provider, sessionId);
        const checkout = checkoutAt(cwd);
        const file = pointerFile(checkout, key);
        const pointer = file === null ? null : readPointer(file);
        if (pointer === null) return { ok: false, reason: 'no-binding' };
        if (pointer === undefined) return { ok: false, reason: 'invalid-index' };
        const directory = safeDirectory(checkout.commonDir, ['awm', 'cycles', pointer.runId], false);
        const owner = directory === null ? null : readOwner(directory, pointer.runId);
        if (!owner || !samePlace(owner.repository, checkout.repository) || !owner.sessions.includes(key)) return { ok: false, reason: 'invalid-index' };
        if (owner.state !== 'bound') return { ok: false, reason: 'not-bound' };
        if (owner.generation !== pointer.generation) return { ok: false, reason: 'stale-generation' };
        try { assertRootPresent(owner.root); } catch { return { ok: false, reason: 'destination-unavailable' }; }
        return { ok: true, runId: owner.runId, generation: owner.generation, root: owner.root.path, auditPath: auditRelativePath(owner.runId) };
    });
}

/** Escritura desde un hook: resuelve la sesión y anexa solo en el destino vinculado. */
export function appendSessionEvents(
    cwd: string, provider: SessionProvider, sessionId: string, origin: AuditOrigin, inputs: readonly unknown[],
): AppendResult[] {
    return sanitized(() => {
        if (!Array.isArray(inputs) || inputs.length === 0 || inputs.length > MAX_BATCH) throw new AuditError('limit-exceeded', 'an append takes between 1 and 64 events');
        const resolved = resolveSession(cwd, provider, sessionId);
        if (!resolved.ok) throw new AuditError('invalid-session', `session binding is not usable: ${resolved.reason}`);
        return lockedRun(checkoutAt(cwd), resolved.runId, ({ directory, owner }, assertHeld) => {
            if (owner.state !== 'bound' || owner.generation !== resolved.generation) throw new AuditError('stale-generation', 'writer generation is stale');
            return write(directory, owner, origin, withProducer(inputs, origin), assertHeld);
        });
    });
}

// ---------------------------------------------------------------------------
// Lectura

export interface RunRead {
    runId: string;
    events: AuditEvent[];
    diagnostics: string[];
    /** `none`: solo se leyó el archivo versionado; sin estado local no se certifica nada. */
    custody: 'local' | 'none';
    state: RunState | null;
}

export function readRun(cwd: string, runId: string): RunRead {
    return sanitized(() => {
        const relative = auditRelativePath(runId);
        const checkout = checkoutAt(cwd);
        const directory = safeDirectory(checkout.commonDir, ['awm', 'cycles', runId], false);
        const record = directory === null ? null : readOwner(directory, runId);
        const owner = record && samePlace(record.repository, checkout.repository) ? record : null;
        let file: string | null = null;
        if (owner && (owner.state === 'pending' || owner.state === 'moving')) file = path.join(directory!, 'queue.jsonl');
        else if (owner) {
            try { assertRootPresent(owner.root); file = auditFileAt(owner.root, runId, false); } catch { file = null; }
        }
        if (file === null || !leafStat(file)) file = safeDirectory(checkout.root.path, AUDIT_SEGMENTS, false) === null ? null : path.join(checkout.root.path, relative);
        const content = file === null ? null : readBounded(file, MAX_AUDIT_BYTES);
        if (content === null) throw new AuditError('run-not-found', 'no audit record for this run in this checkout');
        const read = readAuditLog(content, runId);
        // Con custodia local, lo leído tiene que conservar el prefijo que el escritor verificó.
        if (owner && !verifiesPrefix(toLf(content), owner.cursor)) read.diagnostics.unshift('audit log diverges from the verified prefix');
        return { runId, ...read, custody: owner ? 'local' : 'none', state: owner?.state ?? null };
    });
}

/** Reconstruye el flujo congelado al abrir y le añade las rutas observadas, con su origen. */
export function flowFromEvents(events: readonly AuditEvent[]): FlowSnapshot | undefined {
    const parts = events.filter((event) => event.type === 'run.open').sort((left, right) => left.ordinal - right.ordinal);
    const head = parts[0]?.data;
    if (!head || !isPlain(head.flow) || parts.length !== head.parts) return undefined;
    const header = Object.fromEntries(Object.entries(head.flow).filter(([, value]) => value !== null));
    const { snapshot } = parseFlowSnapshot({ ...header, steps: parts.flatMap((part) => part.data.steps as unknown[]) });
    if (!snapshot) return undefined;
    const routes = events.filter((event) => event.type === 'route')
        .map((event) => ({ fact: event.data.fact as string, value: event.data.value as boolean, origin: event.origin }));
    // Lo de `cli`/`provider` se reduce a la última por hecho y entra siempre; el exceso
    // de declaraciones del agente solo podía añadir obligaciones y se recorta.
    const authoritative = [...new Map(routes.filter((route) => route.origin !== 'agent').map((route) => [route.fact, route])).values()];
    const room = Math.max(0, MAX_DECISIONS - snapshot.decisions.length - authoritative.length);
    return [...authoritative, ...routes.filter((route) => route.origin === 'agent').slice(0, room)].reduce<FlowSnapshot>(addFlowDecision, snapshot);
}
