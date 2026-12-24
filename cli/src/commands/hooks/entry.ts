// cli/src/commands/hooks/entry.ts
//
// The host channel for startup receipts (ENT-02): `awm hooks entry-receipt --agent <host>` reads
// the host's startup event on stdin. It is invoked by the host hook, never by the agent: the
// per-host adapters refuse an event that does not carry that host's hook context.

import type { AgentTarget } from '../../providers';
import { parseJsonNoDuplicate } from '../../core/plan/json';
import { issueEntryReceipt, type EntryDeps, type HostEventOutcome } from '../../core/currentness/entry';
import { claudeEntryEvent } from './claude';
import { cursorEntryEvent } from './cursor';

export const MAX_HOST_EVENT_BYTES = 64 * 1024;

export type EntryRecordResult =
    | { status: 'issued' | 'preserved'; launchId?: string; reason?: string }
    | { status: 'ignored' | 'rejected'; reason: string };

function adapt(agent: AgentTarget, raw: unknown, env: NodeJS.ProcessEnv): HostEventOutcome {
    if (agent === 'claude-code') return claudeEntryEvent(raw, env);
    if (agent === 'cursor') return cursorEntryEvent(raw, env);
    if (agent === 'codex') {
        throw new Error('codex has no verifiable startup hook; its receipt comes from a controlled launcher (thread/started)');
    }
    throw new Error(`entry receipts are not supported for agent: ${agent}`);
}

export function recordHostEntry(agent: AgentTarget, text: string, env: NodeJS.ProcessEnv = process.env, deps: EntryDeps = {}): EntryRecordResult {
    let raw: unknown;
    try {
        if (Buffer.byteLength(text, 'utf8') > MAX_HOST_EVENT_BYTES) throw new Error('oversized');
        raw = parseJsonNoDuplicate(text);
    } catch {
        return { status: 'rejected', reason: 'host event is not bounded JSON' };
    }
    const outcome = adapt(agent, raw, env);
    if (outcome.kind !== 'launch') return { status: outcome.kind, reason: outcome.reason };
    const issued = issueEntryReceipt(outcome.launch, deps);
    return { status: issued.status, launchId: issued.receipt.launchId };
}
