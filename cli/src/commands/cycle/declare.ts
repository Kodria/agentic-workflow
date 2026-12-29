// A controller may report an actual return when its host cannot expose it.
// The result never produces a native receipt. The original text stays in memory.
import type { Readable } from 'stream';
import { AuditError, MAX_EVENT_BYTES } from '../../core/audit/schema';
import { collectCodexVerdict } from '../../core/evidence/codex-verdict';
import { childIdentity, readDispatch, refusal, reservedIn, sessionRef, type VerdictView } from '../../core/evidence/dispatch-record';
import { assessReturn, messageDigest } from '../../core/evidence/native-verdict';
import { settleReturn } from '../../core/evidence/settlement';
import { computeHookStatus } from '../hooks/status';

async function readResult(stdin: Readable): Promise<string> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of stdin) {
        const bytes = Buffer.from(chunk as Buffer | string);
        size += bytes.length;
        if (size > MAX_EVENT_BYTES) throw new AuditError('limit-exceeded', 'review exceeds 64 KiB');
        chunks.push(bytes);
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
}

export async function declareReturn(cwd: string, runId: string, dispatchId: string, child: string,
    session: string | undefined, stdin: () => Readable): Promise<VerdictView> {
    const record = readDispatch(cwd, runId, dispatchId);
    if (!record || record.managed || record.state !== 'reserved' || record.reuseRefused) return refusal(dispatchId, 'declaration-not-eligible');
    const { provider } = record;
    const current = provider === 'codex' ? process.env.CODEX_THREAD_ID : provider === 'claude-code' ? process.env.CLAUDE_CODE_SESSION_ID : session;
    if (!current || (session && session !== current) || !reservedIn(record, current)) return refusal(dispatchId, 'foreign-session');
    if (!/^[\w./:@-]{1,160}$/.test(child) || [current, 'parent', '/root', dispatchId, record.taskName].includes(child)) {
        return refusal(dispatchId, 'invalid-child');
    }
    if (provider === 'codex') {
        const native = await collectCodexVerdict(cwd, runId, dispatchId, current);
        if (native.reason !== 'native-capture-unavailable') return native;
    } else {
        const { checks } = computeHookStatus(provider);
        const capture = provider === 'cursor' ? checks.verdictCapture : checks.routingCapture;
        if (!capture || capture.ok) return refusal(dispatchId, 'use-native-capture');
    }
    const text = record.kind === 'review' ? await readResult(stdin()) : null;
    const returned = text === null ? null : assessReturn(text);
    if (returned && (returned.kind !== 'verdict' || returned.issue || returned.verdict?.dispatchId !== dispatchId)) {
        return refusal(dispatchId, 'invalid-declared-verdict');
    }
    return settleReturn(cwd, runId, {
        provider, dispatchId, sessionId: current, identity: childIdentity(provider, current, child),
        codexThread: provider === 'codex' ? sessionRef(provider, child) : undefined,
        source: 'agent-declared', physical: null, returned, fingerprint: text === null ? null : messageDigest(text),
        conflict: false, interrupted: false,
    });
}
