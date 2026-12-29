// cli/src/core/evidence/codex-verdict.ts
//
// Adaptador de Codex (diseño §3.2). Su `SubagentStop` no trae el encargo que liga al
// hijo con la reserva, así que la única vía es releer por App Server el hilo del
// controlador y el del hijo cuando se recoge la revisión. No depende de la política
// de modelos y no inicia hilos ni turnos.
import { checkoutAt, lockedRun } from '../audit/custody';
import { sanitized } from '../audit/store';
import { AuditError, sha256 } from '../audit/schema';
import { CodexReadLimit } from '../model-policy/codex-thread-stream';
import { queryCodexDispatchReturn, type CodexCatalogQuery, type CodexDispatchReturn } from '../model-policy/native-codex';
import { childIdentity, readDispatch, readRecord, recordDir, saveRecord, reservedIn, sessionRef, type DispatchRecord, type VerdictView } from './dispatch-record';
import { consumeVerdict } from './dispatch-store';
import { settleReturn } from './settlement';
import { assessReturn, messageDigest } from './native-verdict';

export const CODEX_APP_SERVER: CodexCatalogQuery = { command: 'codex', args: ['app-server', '--stdio'], timeoutMs: 30000 };

function observed(record: DispatchRecord, parentThreadId: string, found: Extract<CodexDispatchReturn, { childThreadId: string }>) {
    const returned = found.text === null ? null : assessReturn(found.text);
    return {
        provider: 'codex' as const, sessionId: parentThreadId, dispatchId: record.dispatchId,
        codexThread: sessionRef('codex', found.childThreadId),
        identity: childIdentity('codex', parentThreadId, found.childThreadId),
        physical: found.turnId === null ? null : `turn:${sha256(`${found.childThreadId}\0${found.turnId}`)}`,
        source: 'codex-thread-read' as const, returned, fingerprint: found.text === null ? null : messageDigest(found.text),
        conflict: false, interrupted: found.status === 'interrupted', context: found.context,
        usage: { source: 'provider' as const, calls: null, durationMs: found.durationMs, startedMs: null, endedMs: null, clock: null },
    };
}

// Losing the channel later cannot erase a pending turn or a conflicting link.
// Keep the reservation open for native recollection, with no transcript or receipt.
function rememberNative(cwd: string, runId: string, dispatchId: string, reason: string): void {
    sanitized(() => {
        const checkout = checkoutAt(cwd);
        lockedRun(checkout, runId, ({ owner }, assertHeld) => {
            if (owner.state !== 'bound') return;
            const dir = recordDir(checkout, runId, false);
            const record = readRecord(dir, runId, dispatchId);
            if (!dir || record?.state !== 'reserved' || record.reason === reason || record.reason === 'codex-link-ambiguous') return;
            record.reason = reason;
            assertHeld();
            saveRecord(dir, record);
        });
    });
}

/**
 * Recoge el retorno de un encargo de Codex y devuelve lo que el controlador acredita.
 * Un turno pendiente o un vínculo ambiguo impiden declarar, pero admiten otra consulta nativa.
 */
export async function collectCodexVerdict(cwd: string, runId: string, dispatchId: string, parentThreadId: string,
    server: CodexCatalogQuery = CODEX_APP_SERVER): Promise<VerdictView> {
    const record = readDispatch(cwd, runId, dispatchId);
    const open = record?.provider === 'codex' && (record.state === 'reserved' || record.state === 'pending');
    if (!record || !open) return consumeVerdict(cwd, runId, dispatchId);
    // El hilo declarado tiene que ser la sesión reservada antes de preguntar por él.
    if (!reservedIn(record, parentThreadId)) {
        return { ...consumeVerdict(cwd, runId, dispatchId), acceptedAsVerdict: false, reason: 'foreign-session' };
    }
    if (record.managed) return { ...consumeVerdict(cwd, runId, dispatchId), next: record.managed === 'ready'
        ? 'Run cycle review for this managed reservation.' : 'Await the running review. If it failed, reserve a new round.' };
    let found: CodexDispatchReturn;
    try {
        found = await queryCodexDispatchReturn({ ...server, parentThreadId, dispatchId, taskName: record.taskName, implementation: record.kind === 'implementation' });
    } catch (error) {
        if (error instanceof CodexReadLimit) {
            rememberNative(cwd, runId, dispatchId, 'codex-read-limit');
            throw new AuditError('limit-exceeded', `codex-read-limit: ${error.message}. Native evidence incomplete; declaration blocked. Recover the same dispatch.`);
        }
        // A failed read can occur after the host has already identified a child.
        // Only explicit loss of the parent channel authorizes a declaration.
        rememberNative(cwd, runId, dispatchId, 'codex-read-incomplete');
        throw new AuditError('io', 'codex-read-incomplete: the Codex app-server could not be read; collect again once it is available');
    }
    // El implementador queda identificado en cuanto el padre lo liga; no tiene dictamen que esperar.
    if ('childThreadId' in found && (found.status !== 'pending' || record.kind === 'implementation')) {
        const settled = settleReturn(cwd, runId, observed(record, parentThreadId, found));
        if (settled.status === 'refused') return settled;
        return consumeVerdict(cwd, runId, dispatchId);
    }
    if (found.status !== 'unavailable') {
        const reason = found.status === 'pending' ? 'codex-turn-pending'
            : found.status === 'ambiguous' ? 'codex-link-ambiguous' : 'codex-link-missing';
        rememberNative(cwd, runId, dispatchId, reason);
    }
    const current = consumeVerdict(cwd, runId, dispatchId);
    if (current.status !== 'reserved' && current.status !== 'pending') return current;
    if (found.status === 'unavailable' && (current.status === 'pending' || current.reason !== null)) {
        return { ...current, next: 'Recover the native result or reserve a fresh round.' };
    }
    if (found.status === 'unavailable') return { ...current, reason: 'native-capture-unavailable',
        next: 'After completion use cycle verdict --declare <child-id> with the original result. No new dispatch.' };
    if (found.status === 'pending') return { ...current, reason: 'codex-turn-pending',
        next: 'Wait for the child turn to finish, then collect this dispatch again.' };
    if (found.status === 'ambiguous') return { ...current, reason: 'codex-link-ambiguous',
        next: 'Conflicting dispatch evidence. Reserve a new round with a fresh child.' };
    return { ...current, reason: 'codex-link-missing',
        next: 'Check the original Codex home and parent history, then collect again. For encrypted or large histories use a fresh taskName reservation.' };
}
