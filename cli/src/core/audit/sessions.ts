// cli/src/core/audit/sessions.ts
//
// Índice `provider + sessionId` → ejecución, para los hooks. El índice solo apunta:
// la autoridad sigue siendo `owner.json`, y resolver no concede escritura.
import fs from 'fs';
import path from 'path';
import {
    assertBatch, assertOpen, assertRootPresent, checkoutAt, locked, lockedRun, withProducer, write,
} from './custody';
import { MAX_SESSIONS, isPlain, readJson, readOwner, samePlace, saveOwner, type Checkout, type Owner } from './owner';
import { AuditError, SESSION_PROVIDERS, auditRelativePath, isRunId, sha256, type AuditOrigin, type SessionProvider } from './schema';
import { publishExclusive, replaceFile, safeDirectory, sanitized, type AppendResult } from './store';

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
        assertBatch(inputs);
        const resolved = resolveSession(cwd, provider, sessionId);
        if (!resolved.ok) throw new AuditError('invalid-session', `session binding is not usable: ${resolved.reason}`);
        return lockedRun(checkoutAt(cwd), resolved.runId, ({ directory, owner }, assertHeld) => {
            if (owner.state !== 'bound' || owner.generation !== resolved.generation) throw new AuditError('stale-generation', 'writer generation is stale');
            return write(directory, owner, origin, withProducer(inputs, origin), assertHeld);
        });
    });
}
