// cli/src/core/audit/sessions.ts
//
// Índice `provider + sessionId` → ejecución, para los hooks. El índice solo apunta:
// la autoridad sigue siendo `owner.json`, y resolver no concede escritura.
import fs from 'fs';
import path from 'path';
import {
    assertBatch, assertOpen, assertRootPresent, checkoutAt, hold, locked, withProducer, write,
} from './custody';
import { MAX_SESSIONS, isPlain, readJson, readOwner, samePlace, saveOwner, type Checkout, type Owner } from './owner';
import { AuditError, SESSION_PROVIDERS, auditRelativePath, isRunId, sha256, type AuditOrigin, type SessionProvider } from './schema';
import { publishExclusive, replaceFile, safeDirectory, sanitized, withLock, type AppendResult } from './store';

const SESSION_SCHEMA = 'awm-cycle-session/v1';

export type SessionResolution =
    | { ok: true; runId: string; generation: number; root: string; auditPath: string }
    | { ok: false; reason: 'no-binding' | 'invalid-index' | 'not-bound' | 'stale-generation' | 'destination-unavailable' };

function sessionKey(provider: SessionProvider, sessionId: string): string {
    if (!(SESSION_PROVIDERS as readonly string[]).includes(provider) || typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 256) {
        throw new AuditError('invalid-session', 'session needs a known provider and a bounded id');
    }
    return sha256(`${provider}\0${sessionId}`);
}

export function pointerFile(checkout: Checkout, key: string, create = false): string | null {
    const directory = safeDirectory(checkout.commonDir, ['awm', 'cycles', 'sessions'], create);
    return directory === null ? null : path.join(directory, `${key}.json`);
}

export function readPointer(file: string): { runId: string; generation: number } | null | undefined {
    const raw = readJson(file, 4096);
    if (raw === null) return null;
    if (!isPlain(raw) || raw.schema !== SESSION_SCHEMA || !isRunId(raw.runId) || !Number.isSafeInteger(raw.generation)) return undefined;
    return { runId: raw.runId, generation: raw.generation as number };
}

/** Creación exclusiva; solo se reemplaza el puntero propio o el de una ejecución que ya no existe. */
export function publishPointer(checkout: Checkout, key: string, owner: Owner): void {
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

/** Al cerrar: retira los punteros que sigan apuntando a esta ejecución. */
export function dropPointers(checkout: Checkout, owner: Owner): void {
    for (const key of owner.sessions) {
        const file = pointerFile(checkout, key);
        if (file !== null && readPointer(file)?.runId === owner.runId) fs.rmSync(file, { force: true });
    }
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

interface LockedRun { directory: string; owner: Owner; assertHeld: () => void; }

/**
 * Resuelve la sesión bajo el lock de su ejecución: el registro no cambia entre
 * resolver y lo que haga `use`, y un escritor concurrente no se ve a medias.
 */
function withSession<T>(cwd: string, provider: SessionProvider, sessionId: string, use: (resolution: SessionResolution, run?: LockedRun) => T): T {
    const key = sessionKey(provider, sessionId);
    const checkout = checkoutAt(cwd);
    const file = pointerFile(checkout, key);
    const refuse = (reason: Extract<SessionResolution, { ok: false }>['reason']): T => use({ ok: false, reason });
    const seen = file === null ? null : readPointer(file);
    if (seen === null) return refuse('no-binding');
    if (seen === undefined) return refuse('invalid-index');
    const directory = safeDirectory(checkout.commonDir, ['awm', 'cycles', seen.runId], false);
    if (directory === null) return refuse('invalid-index');
    return withLock(path.join(directory, 'lock'), (assertHeld) => {
        const pointer = readPointer(file!);
        if (pointer === null) return refuse('no-binding');
        if (pointer === undefined) return refuse('invalid-index');
        // El puntero cambió de ejecución mientras se esperaba el lock.
        if (pointer.runId !== seen.runId) return refuse('stale-generation');
        const owner = readOwner(directory, pointer.runId);
        if (!owner || !samePlace(owner.repository, checkout.repository) || !owner.sessions.includes(key)) return refuse('invalid-index');
        if (owner.state !== 'bound') return refuse('not-bound');
        if (owner.generation !== pointer.generation) return refuse('stale-generation');
        try { assertRootPresent(owner.root); } catch { return refuse('destination-unavailable'); }
        return use(
            { ok: true, runId: owner.runId, generation: owner.generation, root: owner.root.path, auditPath: auditRelativePath(owner.runId) },
            { directory, owner, assertHeld },
        );
    });
}

/**
 * Para hooks: desde cualquier checkout del mismo repositorio devuelve el destino
 * vinculado. Resolver no concede `resume` ni escritura al checkout que pregunta.
 */
export function resolveSession(cwd: string, provider: SessionProvider, sessionId: string): SessionResolution {
    return sanitized(() => withSession(cwd, provider, sessionId, (resolution) => resolution));
}

/** Escritura desde un hook: resuelve la sesión y anexa solo en el destino vinculado. */
export function appendSessionEvents(
    cwd: string, provider: SessionProvider, sessionId: string, origin: AuditOrigin, inputs: readonly unknown[], options: { held?: boolean } = {},
): AppendResult[] {
    return sanitized(() => {
        assertBatch(inputs);
        return withSession(cwd, provider, sessionId, (resolution, run) => {
            if (!resolution.ok) throw new AuditError('invalid-session', `session binding is not usable: ${resolution.reason}`);
            return (options.held ? hold : write)(run!.directory, run!.owner, origin, withProducer(inputs, origin), run!.assertHeld);
        });
    });
}
