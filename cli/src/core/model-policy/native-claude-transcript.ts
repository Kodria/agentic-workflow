import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { ObservedCall, ObservedContext } from '../audit/events';
import { dispatchIdOf, observedContext } from '../evidence/native-verdict';
import { readGuardedFile } from '../guarded-read';
import { secureFs } from '../secure-fs/native-bridge';

const MAX_BYTES = 16 * 1024 * 1024;
const ASSISTANT_LINE = /"type"\s*:\s*"assistant"/;
export type ClaudeTranscriptObservation = { provenance: 'claude-subagent-transcript'; agentId: string; actualModel: string; observedAt: string; evidenceDigest: string; tokenUsage: 'unknown' };
const observedTranscripts = new WeakMap<object, string>();
export function isNativeClaudeTranscriptObservation(value: unknown): value is ClaudeTranscriptObservation {
    return !!value && typeof value === 'object' && observedTranscripts.get(value) === JSON.stringify(value);
}

/** Private JSONL format: any format change or mixed-model trace fails closed.
 * Usage is deliberately unknown because repeated assistant chunks can duplicate
 * the provider usage object. No prompt or transcript text is returned. */
export function readClaudeSubagentTranscript(input: { configDir: string; file: string; agentId: string }): ClaudeTranscriptObservation {
    if (!input || typeof input !== 'object' || typeof input.configDir !== 'string' || typeof input.file !== 'string'
        || !path.isAbsolute(input.configDir) || !path.isAbsolute(input.file) || path.normalize(input.configDir) !== input.configDir
        || path.normalize(input.file) !== input.file || input.configDir.includes('\0') || input.file.includes('\0')
        || typeof input.agentId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.agentId)) throw new Error('Claude transcript identity or paths are invalid');
    const relative = path.relative(input.configDir, input.file);
    const segments = relative.split(path.sep);
    if (segments.length < 5 || segments[0] !== 'projects' || segments[segments.length - 2] !== 'subagents'
        || segments[segments.length - 1] !== `agent-${input.agentId}.jsonl`
        || segments.some(segment => segment === '..' || segment === '')) throw new Error('Claude transcript is outside the native subagents tree');
    for (let dir = path.dirname(input.file); ; dir = path.dirname(dir)) {
        const stat = fs.lstatSync(dir);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Claude transcript has an unsafe or symlinked ancestor');
        if (dir === input.configDir) break;
        if (dir === path.dirname(dir)) throw new Error('Claude config root is invalid');
    }
    const stat = fs.lstatSync(input.file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Claude transcript is unsafe or symlinked');
    const bytes = secureFs.readRegularFile(input.file, MAX_BYTES).bytes;
    const lines = new TextDecoder('utf-8', { fatal: true }).decode(bytes).split('\n');
    let actualModel: string | undefined;
    let observedAt: string | undefined;
    let count = 0;
    for (const line of lines) {
        if (!ASSISTANT_LINE.test(line)) continue;
        if (line.length > 256 * 1024 || ++count > 10000) throw new Error('Claude transcript assistant metadata exceeds limit');
        const event = JSON.parse(line) as unknown;
        if (!event || typeof event !== 'object' || Array.isArray(event)) throw new Error('Claude transcript assistant event is invalid');
        const item = event as Record<string, unknown>;
        if (item.type !== 'assistant' || !item.message || typeof item.message !== 'object' || Array.isArray(item.message)) throw new Error('Claude transcript assistant event is invalid');
        const model = (item.message as Record<string, unknown>).model;
        if (typeof model !== 'string' || model.length === 0 || model.length > 128 || /[\u0000-\u001f\u007f-\u009f]/.test(model)) throw new Error('Claude transcript model is invalid');
        if (actualModel !== undefined && actualModel !== model) throw new Error('Claude transcript contains mixed or multiple models');
        if (typeof item.timestamp !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(item.timestamp)
            || !Number.isFinite(Date.parse(item.timestamp))) throw new Error('Claude transcript timestamp is invalid');
        actualModel = model;
        const time = new Date(item.timestamp).toISOString();
        if (!observedAt || time > observedAt) observedAt = time;
    }
    if (!actualModel || !observedAt) throw new Error('Claude transcript has no assistant model evidence');
    const result: ClaudeTranscriptObservation = { provenance: 'claude-subagent-transcript', agentId: input.agentId, actualModel, observedAt,
        evidenceDigest: createHash('sha256').update(bytes).digest('hex'), tokenUsage: 'unknown' };
    observedTranscripts.set(result, JSON.stringify(result));
    return result;
}

// ---------------------------------------------------------------------------
// Transcript del hijo de un encargo de AWM (diseño §3.2): encargo inicial y final.

export interface ClaudeDispatchTranscript {
    /** ID del encabezado del encargo inicial; `null` si no empieza por él. */
    dispatchId: string | null;
    /** Texto del final identificable; `null` si todavía no está escrito. Nunca se persiste. */
    final: string | null;
    model: string | null;
    /** Tamaño y fuentes del encargo inicial. */
    context: ObservedContext | null;
    /** Cada llamada del hijo; `null` mientras su final no esté escrito. */
    calls: ObservedCall[] | null;
}

const USAGE_FIELDS = [
    ['inputTokens', 'input_tokens'], ['outputTokens', 'output_tokens'],
    ['cacheReadTokens', 'cache_read_input_tokens'], ['cacheWriteTokens', 'cache_creation_input_tokens'],
] as const;

const expandHome = (file: string): string => (file === '~' || file.startsWith('~/') || file.startsWith('~\\') ? path.join(os.homedir(), file.slice(1)) : file);

/** El texto de una entrada; bloques `system-reminder` completos, que inyecta el host, no cuentan. */
function textOf(content: unknown): string | null {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return null;
    const texts = content.filter((block) => block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text as string).filter((text) => !/^<system-reminder>[\s\S]*<\/system-reminder>\s*$/.test(text));
    return texts.length === 0 ? null : texts.join('');
}

/**
 * La ruta del hijo tiene que ser exactamente la de ese agente en esa sesión, junto
 * al transcript principal, dentro de `<config>/projects`, sin enlaces.
 */
function childFile(input: { configDir: string; transcriptPath: string; childPath: string; sessionId: string; agentId: string }): string {
    const parent = path.resolve(expandHome(input.transcriptPath));
    const child = path.resolve(expandHome(input.childPath));
    const project = path.dirname(parent);
    if (!/^[A-Za-z0-9._-]{1,256}$/.test(input.sessionId) || input.sessionId.startsWith('.') || path.basename(parent) !== `${input.sessionId}.jsonl`
        || child !== path.join(project, input.sessionId, 'subagents', `agent-${input.agentId}.jsonl`)) throw new Error('Claude child transcript does not belong to this session and agent');
    const config = path.resolve(input.configDir);
    const relative = path.relative(path.join(config, 'projects'), child);
    if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Claude child transcript is outside the native projects tree');
    // La raíz de configuración puede ser un enlace legítimo (o `/var` en macOS); nada por debajo lo es.
    return path.join(fs.realpathSync.native(config), 'projects', relative);
}

export function readClaudeDispatchTranscript(input: { configDir: string; transcriptPath: string; childPath: string; sessionId: string; agentId: string }): ClaudeDispatchTranscript {
    const bytes = readGuardedFile(childFile(input), (descriptor, size) => {
        const content = Buffer.alloc(Number(size));
        for (let offset = 0; offset < content.length;) {
            const read = fs.readSync(descriptor, content, offset, content.length - offset, offset);
            if (read === 0) throw new Error('Claude child transcript changed while being read');
            offset += read;
        }
        return content;
    }, MAX_BYTES);
    if (bytes === null) throw new Error('Claude child transcript is absent');
    const lines = bytes.toString('utf8').split('\n');
    // Lo que sigue al último salto es una línea a medio escribir: no es un final.
    lines.pop();
    let prompt: string | null | undefined;
    let turn: Array<{ id: unknown; text: string | null; tool: boolean; stop: unknown }> = [];
    let model: string | null | undefined;
    const seen = new Map<string, { model: unknown; usage: Record<string, unknown> }>();
    for (const [index, line] of lines.entries()) {
        if (line === '') continue;
        const entry = JSON.parse(line) as Record<string, unknown> | null;
        if (!entry || typeof entry !== 'object') throw new Error('Claude child transcript line is invalid');
        if ((entry.agentId !== undefined && entry.agentId !== input.agentId) || (entry.sessionId !== undefined && entry.sessionId !== input.sessionId)) {
            throw new Error('Claude child transcript belongs to another agent');
        }
        const message = entry.message as Record<string, unknown> | undefined;
        if (entry.type === 'user' && entry.isMeta !== true && message) {
            if (prompt === undefined) prompt = textOf(message.content);
            turn = [];
        } else if (entry.type === 'assistant' && message) {
            const blocks = Array.isArray(message.content) ? message.content : [];
            turn.push({ id: message.id, text: textOf(message.content), tool: blocks.some((block) => block && block.type === 'tool_use'), stop: message.stop_reason });
            if (typeof message.model === 'string' && message.model !== '<synthetic>') model = model === undefined || model === message.model ? message.model : null;
            // Los trozos de una respuesta repiten su ID: es una llamada, con sus últimos contadores.
            if (message.model !== '<synthetic>') {
                const key = String(message.id ?? entry.uuid ?? `line-${index}`);
                const usage = message.usage && typeof message.usage === 'object' ? message.usage as Record<string, unknown> : seen.get(key)?.usage ?? {};
                seen.set(key, { model: message.model, usage });
            }
        }
    }
    const last = turn[turn.length - 1];
    let final: string | null = null;
    if (last) {
        const group = turn.filter((part) => part === last || (last.id !== undefined && part.id === last.id));
        const text = group.map((part) => part.text ?? '').join('');
        const ended = group.some((part) => part.stop === 'end_turn' || part.stop === 'stop_sequence') || /(^|\n)AWM-VERDICT\/1 .*\}\s*$/.test(text);
        if (text !== '' && ended && !group.some((part) => part.tool)) final = text;
    }
    const counter = (value: unknown): number | null => (Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : null);
    return {
        dispatchId: dispatchIdOf(prompt), final, model: model ?? null,
        context: typeof prompt === 'string' ? observedContext(prompt) : null,
        // Las llamadas solo son las del rol completo cuando el final ya está escrito.
        calls: final === null ? null : [...seen].map(([key, call]) => ({
            key, model: typeof call.model === 'string' ? call.model : null,
            ...Object.fromEntries(USAGE_FIELDS.map(([name, field]) => [name, counter(call.usage[field])])),
        }) as ObservedCall),
    };
}
