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
import { sha256 } from '../audit/schema';
import { readGuardedFile } from '../guarded-read';
import { isObservableInode } from '../fs-identity';
import { childIdentity, readDispatch, settleReturn, type PendingTranscript, type ReturnObservation, type VerdictView } from './dispatch-store';
import { resolveRun } from './host-run';
import { VERDICT_TAG, assessReturn, dispatchIdOf, messageDigest, parseNativeReturn, sameVerdict, type Verdict } from './native-verdict';

const MAX_TRANSCRIPT_BYTES = 16 * 1024 * 1024;

export interface CursorStop {
    conversationId: string; dispatchId: string; completed: boolean; summary: string; childFile: string | null; parentFile: string | null;
    workspaces: string[];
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

function readStored(file: string): ChildFile {
    const stats = fs.lstatSync(file, { bigint: true });
    // Un segundo nombre del mismo archivo es un alias: no se puede saber de quién es.
    if (!stats.isFile() || stats.nlink !== 1n || !isObservableInode(stats.ino)) throw new Error('child transcript is not an individual regular file');
    const content = readGuardedFile(file, (descriptor, size) => {
        const bytes = Buffer.alloc(Number(size));
        for (let offset = 0; offset < bytes.length;) {
            const read = fs.readSync(descriptor, bytes, offset, bytes.length - offset, offset);
            if (read === 0) throw new Error('child transcript changed while being read');
            offset += read;
        }
        return bytes;
    }, MAX_TRANSCRIPT_BYTES);
    if (content === null) throw new Error('child transcript is absent');
    return { file, dev: stats.dev.toString(), ino: stats.ino.toString(), born: stats.birthtimeNs.toString(), content };
}

/**
 * El archivo del hijo: dentro del almacén de Cursor, de esta conversación (su ID en
 * la ruta, o junto al transcript principal que lleva ese ID) y distinto de él.
 */
function childTranscript(home: string, stop: CursorStop): ChildFile | null {
    const file = stop.childFile === null ? null : underCursor(home, stop.childFile);
    if (file === null) return null;
    const parent = stop.parentFile === null ? null : underCursor(home, stop.parentFile);
    const stem = (value: string): string => path.basename(value).replace(/\.[^.]*$/, '');
    const besideParent = parent !== null && stem(parent) === stop.conversationId && inside(path.dirname(parent), file) !== null;
    if (!besideParent && !file.split(path.sep).includes(stop.conversationId)) return null;
    if (stem(file) === stop.conversationId || file === parent) return null;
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

function observation(sessionId: string, dispatchId: string, child: ChildFile, turns: Turns, summary: Verdict | null): ReturnObservation {
    const returned = turns.final === null ? null : assessReturn(turns.final);
    // Sin bloque el texto puede ser intermedio: no fija todavía ningún final.
    const concluded = returned !== null && returned.kind !== 'none';
    const pending: PendingTranscript = {
        file: child.file, dev: child.dev, ino: child.ino, prefixBytes: turns.bytes, prefixDigest: sha256(child.content.subarray(0, turns.bytes)),
        summary: summary === null ? null : JSON.stringify(summary), sessionId,
    };
    return {
        provider: 'cursor', sessionId, dispatchId, identity: childIdentity('cursor', sessionId, child.file),
        physical: `file:${sha256(`${child.dev}:${child.ino}:${child.born}`)}`, source: 'cursor-subagent-stop', returned,
        fingerprint: concluded ? messageDigest(turns.final!) : null,
        conflict: concluded && summary !== null && !sameVerdict(summary, returned.verdict), interrupted: false,
        pending: concluded ? null : pending,
    };
}

export function captureCursorStop(input: { cwds: readonly string[]; value: unknown; home: string }): VerdictView | null {
    const stop = parseCursorStop(input.value);
    if (!stop) return null;
    const run = resolveRun([...stop.workspaces, ...input.cwds], 'cursor', stop.conversationId);
    if (!run || !readDispatch(run.cwd, run.runId, stop.dispatchId)) return null;
    const child = childTranscript(input.home, stop);
    if (!child) return null;
    const turns = readTurns(child.content);
    // El encargo inicial del archivo es el que liga: la cabecera de `task` sola no basta.
    if (dispatchIdOf(turns.prompt) !== stop.dispatchId) return null;
    const seen = observation(stop.conversationId, stop.dispatchId, child, turns, summaryBlock(stop.summary));
    return settleReturn(run.cwd, run.runId, stop.completed ? seen : { ...seen, interrupted: true, pending: null });
}

/**
 * Al consumir: si el final aún no estaba escrito, relee el mismo archivo. Exige la
 * misma identidad física y el prefijo ya verificado; otra cosa invalida la reserva.
 */
export function refreshPendingCursor(cwd: string, runId: string, dispatchId: string): void {
    const record = readDispatch(cwd, runId, dispatchId);
    const pending = record?.state === 'pending' ? record.pending : null;
    if (!record || record.provider !== 'cursor' || !pending) return;
    let child: ChildFile | null = null;
    try { child = readStored(pending.file); } catch { child = null; }
    const summary = pending.summary === null ? null : JSON.parse(pending.summary) as Verdict;
    const intact = child !== null && child.dev === pending.dev && child.ino === pending.ino && child.content.length >= pending.prefixBytes
        && sha256(child.content.subarray(0, pending.prefixBytes)) === pending.prefixDigest;
    if (!intact) {
        settleReturn(cwd, runId, {
            provider: 'cursor', sessionId: pending.sessionId, dispatchId, identity: record.identity!, physical: record.physical,
            source: 'cursor-subagent-stop', returned: null, fingerprint: null, conflict: true, interrupted: false,
        });
        return;
    }
    // La identidad ya quedó fijada en el cierre; releer el mismo archivo no la cambia.
    settleReturn(cwd, runId, { ...observation(pending.sessionId, dispatchId, child!, readTurns(child!.content), summary), physical: record.physical });
}
