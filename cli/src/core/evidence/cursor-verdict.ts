// cli/src/core/evidence/cursor-verdict.ts
//
// Adaptador de Cursor IDE (diseño §3.2). El evento `subagentStop` no identifica al
// hijo: liga la reserva el encabezado exacto de `task`, que además tiene que ser el
// primer encargo del transcript del hijo, y la identidad la da ese archivo.
// El `summary` nunca es fuente de aprobación; si trae un bloque completo, coincide.
//
// El formato del transcript de Cursor no está documentado: solo se reconocen líneas
// JSON con `role`/`type` de usuario o asistente y contenido de texto; cualquier otra
// forma no acredita.
import fs from 'fs';
import path from 'path';
import type { ObservedRole } from '../audit/events';
import { isCliVersion, sha256 } from '../audit/schema';
import { readGuardedBytes } from '../guarded-read';
import { isObservableInode } from '../fs-identity';
import { childIdentity, readDispatch, type PendingTranscript, type VerdictView } from './dispatch-record';
import { settleReturn, type ReturnObservation } from './settlement';
import { resolveRun } from './host-run';
import { VERDICT_TAG, assessReturn, dispatchIdOf, messageDigest, observedContext, parseNativeReturn, sameVerdict, type Verdict } from './native-verdict';

const MAX_TRANSCRIPT_BYTES = 16 * 1024 * 1024;

export interface CursorStop {
    conversationId: string; dispatchId: string; completed: boolean; summary: string; childFile: string | null; parentFile: string | null;
    workspaces: string[];
    /** `cursor_version` del evento; `null` si falta o no tiene forma de versión. */
    hostVersion: string | null;
    durationMs: number | null;
}

const bounded = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max && !value.includes('\0');
const absolute = (value: unknown): string | null => (bounded(value, 4096) && path.isAbsolute(value) ? value : null);

/** `null` cuando no es un cierre de subagente de un encargo de AWM. */
export function parseCursorStop(value: unknown): CursorStop | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const row = value as Record<string, unknown>;
    const dispatchId = dispatchIdOf(row.task);
    if (row.hook_event_name !== 'subagentStop' || dispatchId === null || !bounded(row.conversation_id, 256)) return null;
    return {
        conversationId: row.conversation_id, dispatchId, completed: row.status === 'completed',
        summary: typeof row.summary === 'string' ? row.summary : '',
        childFile: absolute(row.agent_transcript_path), parentFile: absolute(row.transcript_path),
        workspaces: Array.isArray(row.workspace_roots) ? row.workspace_roots.filter((root): root is string => absolute(root) !== null) : [],
        hostVersion: isCliVersion(row.cursor_version) ? row.cursor_version : null,
        durationMs: typeof row.duration_ms === 'number' && Number.isFinite(row.duration_ms) && row.duration_ms >= 0 && row.duration_ms <= Number.MAX_SAFE_INTEGER
            ? Math.round(row.duration_ms) : null,
    };
}

/**
 * `born` distingue dos archivos que recibieron el mismo inodo: un inodo liberado se
 * reutiliza enseguida y un hijo nuevo no puede pasar por el alias de uno anterior.
 */
interface ChildFile { file: string; dev: string; ino: string; born: string; content: Buffer; }

const inside = (root: string, file: string): string | null => {
    const relative = path.relative(root, file);
    return relative === '' || relative.startsWith('..') || path.isAbsolute(relative) ? null : relative;
};

/** La ruta canónica de `file` dentro del almacén de Cursor, sin seguir enlaces por debajo de su raíz. */
function underCursor(home: string, file: string): string | null {
    const declared = path.join(home, '.cursor');
    let real: string;
    try { real = fs.realpathSync.native(declared); } catch { return null; }
    const relative = inside(path.resolve(declared), path.resolve(file)) ?? inside(real, path.resolve(file));
    return relative === null ? null : path.join(real, relative);
}

/** El hijo puede estar escribiéndose: unas pocas lecturas antes de darlo por ilegible. */
function readStored(file: string): ChildFile {
    for (let attempt = 1; ; attempt++) {
        try { return readOnce(file); } catch (error) { if (attempt >= 3) throw error; }
    }
}

function readOnce(file: string): ChildFile {
    const stats = fs.lstatSync(file, { bigint: true });
    // Un segundo nombre del mismo archivo es un alias: no se puede saber de quién es.
    if (!stats.isFile() || stats.nlink !== 1n || !isObservableInode(stats.ino)) throw new Error('child transcript is not an individual regular file');
    const content = readGuardedBytes(file, MAX_TRANSCRIPT_BYTES);
    if (content === null) throw new Error('child transcript is absent');
    return { file, dev: stats.dev.toString(), ino: stats.ino.toString(), born: stats.birthtimeNs.toString(), content };
}

/** El directorio de proyecto de una ruta del almacén: `projects/<slug>/…`. */
function projectOf(home: string, file: string): string | null {
    let root: string;
    try { root = fs.realpathSync.native(path.join(home, '.cursor', 'projects')); } catch { return null; }
    const segments = inside(root, file)?.split(path.sep) ?? [];
    return segments.length > 1 ? segments[0] : null;
}

/**
 * El archivo del hijo: dentro de un proyecto del almacén de Cursor, de esta
 * conversación (su ID en la ruta, o junto al transcript principal que lleva ese ID)
 * y distinto de él. Cursor no documenta cómo nombra un proyecto a partir del
 * workspace, así que la pertenencia solo se puede comprobar contra el proyecto del
 * transcript principal: cuando el evento no lo trae, no queda verificada.
 */
function childTranscript(home: string, stop: CursorStop): ChildFile | null {
    const file = stop.childFile === null ? null : underCursor(home, stop.childFile);
    if (file === null) return null;
    const parent = stop.parentFile === null ? null : underCursor(home, stop.parentFile);
    const stem = (value: string): string => path.basename(value).replace(/\.[^.]*$/, '');
    const besideParent = parent !== null && stem(parent) === stop.conversationId && inside(path.dirname(parent), file) !== null;
    if (!besideParent && !file.split(path.sep).includes(stop.conversationId)) return null;
    if (stem(file) === stop.conversationId || file === parent) return null;
    const project = projectOf(home, file);
    if (project === null || (stop.parentFile !== null && (parent === null || projectOf(home, parent) !== project))) return null;
    try {
        const child = readStored(file);
        if (parent !== null) {
            const main = fs.statSync(parent, { bigint: true, throwIfNoEntry: false });
            if (main && main.dev.toString() === child.dev && main.ino.toString() === child.ino) return null;
        }
        return child;
    } catch {
        return null;
    }
}

interface Turns { prompt: string | null; final: string | null; bytes: number; }

/** Primer encargo y final del transcript; lo que sigue al último salto está a medio escribir. */
function readTurns(content: Buffer): Turns {
    const bytes = content.lastIndexOf(0x0a) + 1;
    let prompt: string | null = null;
    let final: string | null = null;
    for (const line of content.subarray(0, bytes).toString('utf8').split('\n')) {
        let entry: Record<string, unknown> | null = null;
        try { entry = line === '' ? null : JSON.parse(line) as Record<string, unknown>; } catch { return { prompt: null, final: null, bytes }; }
        if (line !== '' && (entry === null || typeof entry !== 'object' || Array.isArray(entry))) return { prompt: null, final: null, bytes };
        const role = entry?.role ?? entry?.type;
        if (role !== 'user' && role !== 'assistant') continue;
        const body = (entry!.message as Record<string, unknown> | undefined)?.content ?? entry!.content;
        const blocks = Array.isArray(body) ? body as Array<Record<string, unknown>> : [];
        const text = typeof body === 'string' ? body
            : blocks.filter((block) => block?.type === 'text' && typeof block.text === 'string').map((block) => block.text as string).join('');
        if (role === 'user') {
            if (prompt === null) prompt = text.replace(/^<user_query>\r?\n/, '').replace(/\r?\n<\/user_query>\s*$/, '');
            final = null;
        } else {
            final = text !== '' && !blocks.some((block) => block?.type === 'tool_use') ? text : null;
        }
    }
    return { prompt, final, bytes };
}

/** El bloque completo que traiga el resumen, si trae alguno. */
function summaryBlock(summary: string): Verdict | null {
    for (const line of summary.split('\n').map((each) => each.trim()).filter((each) => each.startsWith(VERDICT_TAG))) {
        const parsed = parseNativeReturn(line);
        if (parsed.kind === 'verdict') return parsed.verdict;
    }
    return null;
}

/** Cursor informa de la duración del subagente; no de sus llamadas ni de sus tokens. */
const role = (durationMs: number | null): ObservedRole => ({ source: 'host', calls: null, durationMs, startedMs: null, endedMs: null, clock: null });

function observation(
    sessionId: string, dispatchId: string, child: ChildFile, turns: Turns, summary: Verdict | null,
    host: { hostVersion: string | null; durationMs: number | null },
): ReturnObservation {
    const returned = turns.final === null ? null : assessReturn(turns.final);
    // Sin bloque el texto puede ser intermedio: no fija todavía ningún final. Una
    // petición de contexto sí cierra su turno: la respuesta llega con otro cierre.
    const concluded = returned !== null && (returned.kind !== 'none' || returned.issue === 'needs-context');
    const pending: PendingTranscript = {
        file: child.file, dev: child.dev, ino: child.ino, prefixBytes: turns.bytes, prefixDigest: sha256(child.content.subarray(0, turns.bytes)),
        summary: summary === null ? null : JSON.stringify(summary), sessionId, durationMs: host.durationMs,
    };
    return {
        provider: 'cursor', sessionId, dispatchId, identity: childIdentity('cursor', sessionId, child.file),
        physical: `file:${sha256(`${child.dev}:${child.ino}:${child.born}`)}`, source: 'cursor-subagent-stop', returned,
        fingerprint: concluded ? messageDigest(turns.final!) : null,
        conflict: returned !== null && returned.kind !== 'none' && summary !== null && !sameVerdict(summary, returned.verdict), interrupted: false,
        pending: concluded ? null : pending,
        hostVersion: host.hostVersion, context: turns.prompt === null ? null : observedContext(turns.prompt), usage: role(host.durationMs),
    };
}

export function captureCursorStop(input: { cwds: readonly string[]; value: unknown; home: string }): VerdictView | null {
    const stop = parseCursorStop(input.value);
    if (!stop) return null;
    const run = resolveRun([...stop.workspaces, ...input.cwds], 'cursor', stop.conversationId);
    if (!run || !readDispatch(run.cwd, run.runId, stop.dispatchId)) return null;
    const child = childTranscript(input.home, stop);
    const turns = child ? readTurns(child.content) : null;
    // El encargo inicial del archivo es el que liga: la cabecera de `task` sola no basta.
    const bound = child !== null && turns !== null && dispatchIdOf(turns.prompt) === stop.dispatchId;
    const seen = bound ? observation(stop.conversationId, stop.dispatchId, child, turns, summaryBlock(stop.summary), stop) : null;
    if (stop.completed) return seen === null ? null : settleReturn(run.cwd, run.runId, seen);
    // Que el host diera por fallido o abortado el encargo no depende de que su transcript se pueda leer.
    return settleReturn(run.cwd, run.runId, {
        ...(seen ?? {
            provider: 'cursor', sessionId: stop.conversationId, dispatchId: stop.dispatchId, identity: null, physical: null,
            source: 'cursor-subagent-stop', returned: null, fingerprint: null, conflict: false, hostVersion: stop.hostVersion, usage: role(stop.durationMs),
        }),
        interrupted: true, pending: null,
    });
}

/**
 * El mismo archivo, si sigue ahí. `changed` es otra identidad o un prefijo
 * reescrito; `unreadable` es un fallo que puede pasar y no dice nada del hijo.
 */
function reread(pending: PendingTranscript): ChildFile | 'changed' | 'unreadable' {
    let child: ChildFile;
    try {
        const stats = fs.lstatSync(pending.file, { bigint: true });
        if (!stats.isFile() || stats.nlink !== 1n || stats.dev.toString() !== pending.dev || stats.ino.toString() !== pending.ino) return 'changed';
        child = readStored(pending.file);
    } catch {
        return 'unreadable';
    }
    const intact = child.dev === pending.dev && child.ino === pending.ino && child.content.length >= pending.prefixBytes
        && sha256(child.content.subarray(0, pending.prefixBytes)) === pending.prefixDigest;
    return intact ? child : 'changed';
}

/**
 * Al consumir: si el final aún no estaba escrito, relee el mismo archivo. Exige la
 * misma identidad física y el prefijo ya verificado; otra cosa invalida la reserva.
 * Un fallo de lectura la deja pendiente para otro consumo.
 */
export function refreshPendingCursor(cwd: string, runId: string, dispatchId: string): void {
    const record = readDispatch(cwd, runId, dispatchId);
    const pending = record?.state === 'pending' ? record.pending : null;
    if (!record || record.provider !== 'cursor' || !pending) return;
    const child = reread(pending);
    if (child === 'unreadable') return;
    if (child === 'changed') {
        settleReturn(cwd, runId, {
            provider: 'cursor', sessionId: pending.sessionId, dispatchId, identity: record.identity!, physical: record.physical,
            source: 'cursor-subagent-stop', returned: null, fingerprint: null, conflict: true, interrupted: false,
        });
        return;
    }
    const summary = pending.summary === null ? null : JSON.parse(pending.summary) as Verdict;
    // La identidad ya quedó fijada en el cierre; releer el mismo archivo no la cambia.
    const host = { hostVersion: record.hostVersion, durationMs: pending.durationMs };
    settleReturn(cwd, runId, { ...observation(pending.sessionId, dispatchId, child, readTurns(child.content), summary, host), physical: record.physical });
}
