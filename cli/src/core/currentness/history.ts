// cli/src/core/currentness/history.ts
//
// Has the model already taken a turn in this session? A startup receipt is only honest before the
// first one: Claude Code sends the first prompt after its synchronous SessionStart hooks finish
// (code.claude.com/docs/en/hooks), so a "startup" event for a session with model turns did not come
// from that startup. This closes the casual forgery: an agent piping a made-up SessionStart for its
// own session into `awm hooks entry-receipt`.
//
// Limit, on purpose: the transcript and the environment are state of the same local user. A local
// process that deletes or rewrites host transcripts, redirects HOME and AWM_HOME, or invents a
// session id and exports it to later commands is outside what any local check can prove.

import fs from 'fs';
import path from 'path';
import { providerFor } from '../../providers';
import { homeDir } from '../paths';

const MAX_TRANSCRIPT_BYTES = 64 * 1024 * 1024;
const MAX_HISTORY_ENTRIES = 200_000;
const CODEX_TURN_ITEMS = new Set(['function_call', 'custom_tool_call', 'local_shell_call', 'web_search_call', 'reasoning', 'agent_message']);

export type HostHistory = 'none' | 'model-turns' | 'unobservable';

const record = (value: unknown): Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

function isModelTurn(line: string): boolean {
    let parsed: unknown;
    // The host writes asynchronously: a truncated line that names the assistant still counts.
    try { parsed = JSON.parse(line); } catch { return line.includes('"assistant"'); }
    const entry = record(parsed);
    const payload = record(entry.payload);
    return entry.type === 'assistant' || record(entry.message).role === 'assistant'
        || payload.role === 'assistant' || (typeof payload.type === 'string' && CODEX_TURN_ITEMS.has(payload.type));
}

function inspect(file: string): HostHistory {
    try {
        const stat = fs.statSync(file);
        if (!stat.isFile()) return 'unobservable';
        // Compressed or oversized history is history.
        if (!file.endsWith('.jsonl') || stat.size > MAX_TRANSCRIPT_BYTES) return 'model-turns';
        return fs.readFileSync(file, 'utf8').split('\n').some((line) => line.trim() !== '' && isModelTurn(line)) ? 'model-turns' : 'none';
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        return code === 'ENOENT' || code === 'ENOTDIR' ? 'none' : 'unobservable';
    }
}

function list(directory: string): fs.Dirent[] | null {
    try {
        return fs.readdirSync(directory, { withFileTypes: true });
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        return code === 'ENOENT' || code === 'ENOTDIR' ? [] : null;
    }
}

/** `<config>/projects/<project>/<sessionId>.jsonl`, in the configured and the default config dir. */
function claudeTranscripts(sessionId: string): string[] | null {
    const found: string[] = [];
    for (const config of new Set([providerFor('claude-code').configHome.resolved, path.join(homeDir(), '.claude')])) {
        const projects = path.join(config, 'projects');
        const entries = list(projects);
        if (entries === null || entries.length > MAX_HISTORY_ENTRIES) return null;
        for (const entry of entries) found.push(path.join(projects, entry.name, `${sessionId}.jsonl`));
    }
    return found;
}

/** `<codex home>/sessions/YYYY/MM/DD/rollout-<timestamp>-<threadId>.jsonl`, archived ones included. */
function codexRollouts(sessionId: string): string[] | null {
    const found: string[] = [];
    const pending: string[] = [];
    for (const home of new Set([providerFor('codex').configHome.resolved, path.join(homeDir(), '.codex')])) {
        pending.push(path.join(home, 'sessions'), path.join(home, 'archived_sessions'));
    }
    let seen = 0;
    while (pending.length > 0) {
        const directory = pending.pop()!;
        const entries = list(directory);
        if (entries === null || (seen += entries.length) > MAX_HISTORY_ENTRIES) return null;
        for (const entry of entries) {
            if (entry.isDirectory()) pending.push(path.join(directory, entry.name));
            else if (entry.name.startsWith('rollout-') && entry.name.includes(sessionId)) found.push(path.join(directory, entry.name));
        }
    }
    return found;
}

/**
 * `sessionId` must already be validated as a single path component. The CLI finds the history
 * itself; `supplied` (the event's transcript_path) is one more place to look, never a substitute.
 */
export function hostHistory(provider: 'claude-code' | 'codex' | 'cursor', sessionId: string, supplied?: string): HostHistory {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(sessionId)) throw new Error('entry session id is invalid');
    // Cursor exposes no session identity to commands, so its receipts never accredit a session.
    if (provider === 'cursor') return 'none';
    const located = provider === 'claude-code' ? claudeTranscripts(sessionId) : codexRollouts(sessionId);
    if (located === null) return 'unobservable';
    let result: HostHistory = 'none';
    for (const file of supplied === undefined ? located : [supplied, ...located]) {
        const observed = inspect(file);
        if (observed === 'model-turns') return observed;
        if (observed === 'unobservable') result = observed;
    }
    return result;
}
