// cli/src/core/audit/store.ts
//
// Disco del archivo de auditoría y de su estado local: rutas sin enlaces, lock
// exclusivo, publicación atómica y anexado JSONL verificado contra el cursor.
// El repositorio es entrada no confiable (CTX-CONSTITUTION-009/052): cada
// componente se inspecciona y la identidad bigint se compara antes de publicar.
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fsyncDirSync, writeFileAtomicDurable } from '../atomic-file';
import { isObservableInode } from '../fs-identity';
import { readGuardedFile } from '../guarded-read';
import { parseJsonNoDuplicate } from '../plan/json';
import { advanceCursor, recoverCursor, type AuditCursor } from './cursor';
import {
    AuditError, MAX_AUDIT_BYTES, MAX_EVENT_BYTES, MAX_EVENTS, contentDigest, parseAuditEvent, serializeEvent, sha256, type AuditEvent,
} from './schema';

const NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const MAX_DIAGNOSTICS = 50;
const LOCK_TIMEOUT_MS = 10_000;
const LOCK_ORPHAN_MS = 30_000;
const TRANSIENT = new Set(['EPERM', 'EACCES', 'EBUSY']);
const READ_ATTEMPTS = 25;

export interface FileIdentity { dev: string; ino: string; }

const errno = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | undefined)?.code;
const sleep = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

/** Un fallo del sistema nunca sale con su mensaje: Node incluye la ruta absoluta. */
export function sanitized<T>(operation: () => T): T {
    try {
        return operation();
    } catch (error) {
        if (error instanceof AuditError) throw error;
        const code = errno(error);
        throw new AuditError('io', `audit operation failed (${typeof code === 'string' && /^E[A-Z0-9]+$/.test(code) ? code : 'unexpected'})`);
    }
}

function inspect(file: string): fs.BigIntStats | null {
    try {
        return fs.lstatSync(file, { bigint: true });
    } catch (error) {
        if (errno(error) === 'ENOENT') return null;
        throw error;
    }
}

function identityOfStats(stats: fs.BigIntStats): FileIdentity {
    if (!isObservableInode(stats.ino)) throw new AuditError('unsafe-path', 'filesystem identity is unobservable');
    return { dev: stats.dev.toString(), ino: stats.ino.toString() };
}

export const sameIdentity = (left: FileIdentity | null, right: FileIdentity | null): boolean =>
    left !== null && right !== null && left.dev === right.dev && left.ino === right.ino;

/** Identidad de un directorio real; lanza si es un enlace, no existe o no es directorio. */
export function directoryIdentity(directory: string): FileIdentity {
    const stats = inspect(directory);
    if (!stats || !stats.isDirectory()) throw new AuditError('unsafe-path', 'expected a real directory');
    return identityOfStats(stats);
}

export function realDirectory(directory: string): string {
    const real = fs.realpathSync.native(directory);
    directoryIdentity(real);
    return real;
}

/**
 * `root` (ya canónico) + `segments`, componente a componente y sin enlaces.
 * Con `create` los crea; sin él devuelve `null` si falta alguno.
 */
export function safeDirectory(root: string, segments: readonly string[], create: boolean): string | null {
    let current = root;
    for (const segment of segments) {
        current = path.join(current, segment);
        let stats = inspect(current);
        if (!stats) {
            if (!create) return null;
            try { fs.mkdirSync(current, { mode: 0o755 }); } catch (error) { if (errno(error) !== 'EEXIST') throw error; }
            stats = inspect(current);
        }
        if (!stats || !stats.isDirectory()) throw new AuditError('unsafe-path', 'a directory component is a link or not a directory');
    }
    return current;
}

/** Hoja regular o ausente; un enlace o cualquier otro tipo se rechaza. */
export function leafStat(file: string): fs.BigIntStats | null {
    const stats = inspect(file);
    if (stats && !stats.isFile()) throw new AuditError('unsafe-path', 'target is a link or not a regular file');
    return stats;
}

/**
 * Lectura guardada y acotada. Otro escritor puede anexar o sustituir el archivo
 * entre inspeccionarlo y abrirlo: la guarda lo detecta y aquí se vuelve a mirar,
 * un número acotado de veces.
 */
export function readBounded(file: string, maxBytes: number): Buffer | null {
    for (let attempt = 1; ; attempt++) {
        const stats = leafStat(file);
        if (!stats) return null;
        if (stats.size > BigInt(maxBytes)) throw new AuditError('limit-exceeded', 'file exceeds its size limit');
        try {
            return readGuardedFile(file, (descriptor, size) => {
                const content = Buffer.alloc(Number(size));
                let offset = 0;
                while (offset < content.length) {
                    const read = fs.readSync(descriptor, content, offset, content.length - offset, offset);
                    if (read === 0) throw new AuditError('unsafe-path', 'file changed while being read');
                    offset += read;
                }
                return content;
            }, maxBytes);
        } catch (error) {
            if (attempt >= READ_ATTEMPTS) throw error;
            sleep(Math.min(attempt, 10));
        }
    }
}

/** Sustitución atómica y durable; reintenta los bloqueos transitorios de Windows. */
export function replaceFile(file: string, content: string, mode = 0o600): void {
    leafStat(file);
    for (let attempt = 0; ; attempt++) {
        try {
            writeFileAtomicDurable(file, content, mode);
            return;
        } catch (error) {
            if (attempt >= 8 || process.platform !== 'win32' || !TRANSIENT.has(errno(error) ?? '')) throw error;
            sleep(25 * (attempt + 1));
        }
    }
}

/** Publica `file` solo si no existe: nunca sobrescribe contenido ajeno. */
export function publishExclusive(file: string, content: Buffer, mode = 0o644): 'created' | 'exists' {
    const temporary = `${file}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`;
    const write = (target: string): void => {
        const fd = fs.openSync(target, 'wx', mode);
        try {
            fs.writeFileSync(fd, content);
            fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
    };
    try {
        write(temporary);
        try {
            fs.linkSync(temporary, file);
        } catch (error) {
            if (errno(error) === 'EEXIST') return 'exists';
            // Sistemas de archivos sin enlaces duros: creación exclusiva directa.
            if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(errno(error) ?? '')) throw error;
            try { write(file); } catch (inner) { if (errno(inner) === 'EEXIST') return 'exists'; throw inner; }
        }
        fsyncDirSync(path.dirname(file));
        return 'created';
    } finally {
        fs.rmSync(temporary, { force: true });
    }
}

interface LockOwner { pid: number; host: string; nonce: string; }

function lockContent(lockFile: string): string | null {
    try {
        return leafStat(lockFile) ? fs.readFileSync(lockFile, 'utf8').slice(0, 512) : null;
    } catch (error) {
        if (error instanceof AuditError) throw error;
        return null;
    }
}

function isAbandoned(lockFile: string, content: string): boolean {
    try {
        const owner = JSON.parse(content) as Partial<LockOwner>;
        if (typeof owner.pid === 'number' && Number.isInteger(owner.pid) && owner.pid > 0 && typeof owner.host === 'string') {
            if (owner.host !== os.hostname()) return false;
            try { process.kill(owner.pid, 0); return false; } catch (error) { return errno(error) === 'ESRCH'; }
        }
    } catch { /* cortado entre crear y escribir: decide la antigüedad */ }
    const stats = inspect(lockFile);
    return stats !== null && Date.now() - Number(stats.mtimeMs) > LOCK_ORPHAN_MS;
}

/** Retira un lock abandonado bajo un segundo lock, para que dos rompedores no se pisen. */
function breakAbandoned(lockFile: string, observed: string): void {
    const breaker = `${lockFile}.break`;
    try {
        fs.closeSync(fs.openSync(breaker, 'wx', 0o600));
    } catch {
        const stats = inspect(breaker);
        if (stats && Date.now() - Number(stats.mtimeMs) > LOCK_ORPHAN_MS) fs.rmSync(breaker, { force: true });
        return;
    }
    try {
        if (lockContent(lockFile) === observed) fs.rmSync(lockFile, { force: true });
    } finally {
        fs.rmSync(breaker, { force: true });
    }
}

/**
 * Exclusión local por archivo creado con `wx`. `assertHeld` se llama antes de
 * publicar: si otro proceso dio el lock por abandonado, no se escribe.
 */
export function withLock<T>(lockFile: string, critical: (assertHeld: () => void) => T, timeoutMs = LOCK_TIMEOUT_MS): T {
    const nonce = crypto.randomBytes(16).toString('hex');
    const body = JSON.stringify({ pid: process.pid, host: os.hostname(), nonce } satisfies LockOwner);
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        try {
            const fd = fs.openSync(lockFile, 'wx', 0o600);
            try { fs.writeFileSync(fd, body); } finally { fs.closeSync(fd); }
            break;
        } catch (error) {
            // Windows responde EPERM mientras el archivo anterior está pendiente de borrado.
            if (errno(error) !== 'EEXIST' && !(process.platform === 'win32' && errno(error) === 'EPERM')) throw error;
        }
        const observed = lockContent(lockFile);
        if (observed !== null && isAbandoned(lockFile, observed)) breakAbandoned(lockFile, observed);
        if (Date.now() >= deadline) throw new AuditError('busy', 'cycle lock is held; retry, or remove the lock file under <git-common-dir>/awm/cycles if no awm process is running');
        sleep(20);
    }
    const assertHeld = (): void => {
        if (lockContent(lockFile) !== body) throw new AuditError('busy', 'cycle lock was lost; nothing was published');
    };
    try {
        return critical(assertHeld);
    } finally {
        if (lockContent(lockFile) === body) fs.rmSync(lockFile, { force: true });
    }
}

/** Un checkout con autocrlf reescribe con `\r\n`; el JSON escapa todo `\r`, así que quitarlo es exacto. */
export function toLf(content: Buffer): Buffer {
    return content.includes('\r\n') ? Buffer.from(content.toString('utf8').replace(/\r\n/g, '\n'), 'utf8') : content;
}

export interface SyncedLog { cursor: AuditCursor; content: Buffer; }

/**
 * Verifica el prefijo entero contra el cursor y lo pone al día. Una cola a medio
 * escribir se copia a `quarantine` (estado local) antes de publicar el prefijo
 * verificado; un prefijo distinto se conserva y se rechaza.
 */
export function syncLog(file: string, cursor: AuditCursor, runId: string, quarantine: string): SyncedLog {
    if (!leafStat(file)) {
        if (cursor.seq > 0) throw new AuditError('log-missing', 'audit log is missing; it is not recreated');
        return { cursor, content: Buffer.alloc(0) };
    }
    const found = readBounded(file, MAX_AUDIT_BYTES)!;
    const content = toLf(found);
    const recovered = recoverCursor(content, cursor, runId);
    const verified = content.subarray(0, recovered.cursor.bytes);
    if (recovered.partial) {
        publishExclusive(path.join(quarantine, `partial-${sha256(recovered.partial).slice(0, 16)}`), recovered.partial, 0o600);
    }
    if (recovered.partial || content.length !== found.length) replaceFile(file, verified.toString('utf8'), 0o644);
    return { cursor: recovered.cursor, content: verified };
}

export interface AppendResult { eventId: string; duplicate: boolean; }

/**
 * Anexa los eventos que falten en una sola escritura. Todos se validan antes de
 * tocar el archivo: un ID repetido con otro contenido no escribe ninguno.
 * `synced` es el resultado de `syncLog`: el digest nuevo se calcula sobre lo verificado.
 */
export function appendToLog(
    file: string, synced: SyncedLog, builders: ReadonlyArray<(seq: number) => AuditEvent>, assertHeld: () => void,
): { cursor: AuditCursor; results: AppendResult[] } {
    const { cursor, content } = synced;
    let next: AuditCursor = { ...cursor, keys: { ...cursor.keys } };
    const lines: Buffer[] = [];
    const results: AppendResult[] = [];
    for (const build of builders) {
        const event = build(next.seq + 1);
        const prior = next.keys[event.eventId];
        if (prior !== undefined) {
            if (prior !== contentDigest(event)) throw new AuditError('event-conflict', 'an event with this identity already exists with different content');
            results.push({ eventId: event.eventId, duplicate: true });
            continue;
        }
        const line = Buffer.from(serializeEvent(event), 'utf8');
        if (next.seq >= MAX_EVENTS || next.bytes + line.length > MAX_AUDIT_BYTES) throw new AuditError('limit-exceeded', 'audit log is full');
        next = advanceCursor(next, event, line.length);
        lines.push(line);
        results.push({ eventId: event.eventId, duplicate: false });
    }
    if (lines.length === 0) return { cursor, results };
    const before = leafStat(file);
    const flags = fs.constants.O_WRONLY | NOFOLLOW | (before ? fs.constants.O_APPEND : fs.constants.O_CREAT | fs.constants.O_EXCL);
    const fd = fs.openSync(file, flags, 0o644);
    try {
        const opened = fs.fstatSync(fd, { bigint: true });
        if (before && !sameIdentity(identityOfStats(before), identityOfStats(opened))) throw new AuditError('unsafe-path', 'audit log was replaced before writing');
        if (!opened.isFile() || opened.size !== BigInt(cursor.bytes)) throw new AuditError('log-divergent', 'audit log diverges from the verified prefix');
        assertHeld();
        const buffer = Buffer.concat(lines);
        for (let written = 0; written < buffer.length;) written += fs.writeSync(fd, buffer, written, buffer.length - written);
        fs.fsyncSync(fd);
        next = { ...next, digest: sha256(Buffer.concat([content, buffer])) };
    } finally {
        fs.closeSync(fd);
    }
    if (!before) fsyncDirSync(path.dirname(file));
    return { cursor: next, results };
}

/** Lectura de un archivo no confiable: cada línea se valida y lo dudoso se informa, nunca se repara. */
export function readAuditLog(content: Buffer, runId: string): { events: AuditEvent[]; diagnostics: string[] } {
    const events: AuditEvent[] = [];
    const diagnostics: string[] = [];
    const report = (line: number, problem: string): void => { if (diagnostics.length < MAX_DIAGNOSTICS) diagnostics.push(`line ${line}: ${problem}`); };
    const seen = new Map<string, string>();
    let offset = 0;
    for (let line = 1; offset < content.length; line++) {
        // Con el cupo de diagnósticos lleno, el archivo ya no es fiable: seguir solo cuesta tiempo.
        if (diagnostics.length >= MAX_DIAGNOSTICS) { diagnostics.push(`line ${line}: further lines were not checked`); break; }
        const end = content.indexOf(0x0a, offset);
        if (end < 0) { report(line, 'incomplete line'); break; }
        const bytes = content.subarray(offset, end);
        offset = end + 1;
        let event: AuditEvent | undefined;
        // Un checkout con autocrlf añade `\r`: se admite al leer, nunca se escribe.
        if (bytes.length <= MAX_EVENT_BYTES && events.length < MAX_EVENTS) {
            try { event = parseAuditEvent(parseJsonNoDuplicate(new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r$/, ''))); } catch { /* informado abajo */ }
        }
        if (!event || event.runId !== runId) { report(line, 'not a valid awm-audit/v1 event of this run'); continue; }
        const digest = contentDigest(event);
        const prior = seen.get(event.eventId);
        if (prior !== undefined) { report(line, prior === digest ? 'duplicated event' : 'event identity reused with different content'); continue; }
        if (event.seq !== (events.at(-1)?.seq ?? 0) + 1) report(line, 'sequence gap or reordering');
        seen.set(event.eventId, digest);
        events.push(event);
    }
    return { events, diagnostics };
}
