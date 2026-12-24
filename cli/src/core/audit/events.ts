// cli/src/core/audit/events.ts
//
// Productores tipados del archivo de auditoría. Todos son de mejor esfuerzo: un
// sumidero que falla devuelve `false` y nunca cambia la salida ni el código de la
// operación que observa (OBS-02). No añaden llamadas a modelos ni controles (OBS-04).
import { appendRunEvents } from './binding';
import { isModelId, opaqueRef, type AuditOrigin, type SessionProvider } from './schema';
import { appendSessionEvents, resolveSession } from './sessions';

/** Lo que identifica una revisión reservada; lo demás queda en el registro privado. */
export interface ReviewRef {
    dispatchId: string; provider: SessionProvider; role: string; lens: string | null; round: number; scope: string;
    candidateDigest: string | null; requestedModel: string | null;
}

/** Contadores que el host expone para una llamada o un rol. `null` es desconocido, no cero. */
export interface ObservedUsage {
    inputTokens: number | null; outputTokens: number | null; cacheReadTokens: number | null; cacheWriteTokens: number | null; calls: number | null;
}

function bestEffort(write: () => unknown): boolean {
    try { write(); return true; } catch { return false; }
}

const known = (value: unknown): string | undefined => (isModelId(value) ? value : undefined);

function emit(cwd: string, provider: SessionProvider, sessionId: string, origin: AuditOrigin, input: Record<string, unknown>): boolean {
    return bestEffort(() => appendSessionEvents(cwd, provider, sessionId, origin, [input]));
}

export function reviewStarted(cwd: string, review: ReviewRef, sessionId: string): boolean {
    return emit(cwd, review.provider, sessionId, 'cli', {
        type: 'review.start', operationId: review.dispatchId, candidate: review.candidateDigest ?? undefined,
        ids: { dispatch: review.dispatchId, session: opaqueRef(sessionId) },
        data: {
            reviewId: review.dispatchId, role: review.role, lens: review.lens ?? undefined, round: review.round,
            candidateDigest: review.candidateDigest ?? undefined, scope: review.scope, requestedModel: known(review.requestedModel),
        },
    });
}

export function reviewEnded(
    cwd: string, review: ReviewRef, sessionId: string,
    end: { outcome: 'clean' | 'changes-requested' | 'interrupted' | 'no-response' | 'unknown'; ordinal: number; findingIds: string[] | null; observedModel: string | null; captureMs: number },
): boolean {
    return emit(cwd, review.provider, sessionId, 'provider', {
        type: 'review.end', operationId: review.dispatchId, ordinal: end.ordinal, candidate: review.candidateDigest ?? undefined,
        ids: { dispatch: review.dispatchId, session: opaqueRef(sessionId) },
        data: {
            reviewId: review.dispatchId, outcome: end.outcome,
            findingCount: end.findingIds === null ? undefined : end.findingIds.length,
            findingIds: end.findingIds === null || end.findingIds.length === 0 ? undefined : end.findingIds,
            observedModel: known(end.observedModel), captureMs: end.captureMs,
        },
    });
}

export function roleUsage(cwd: string, review: ReviewRef, sessionId: string, usage: ObservedUsage, observedModel: string | null): boolean {
    return emit(cwd, review.provider, sessionId, 'provider', {
        type: 'usage', operationId: review.dispatchId,
        ids: { dispatch: review.dispatchId, session: opaqueRef(sessionId) },
        data: {
            calls: usage.calls ?? undefined, inputTokens: usage.inputTokens ?? undefined, outputTokens: usage.outputTokens ?? undefined,
            cacheReadTokens: usage.cacheReadTokens ?? undefined, cacheWriteTokens: usage.cacheWriteTokens ?? undefined,
            source: 'provider', level: 'role', callId: review.dispatchId,
            requestedModel: known(review.requestedModel), observedModel: known(observedModel),
        },
    });
}

/**
 * Ejecución a la que pertenece lo que observa un productor local (job, gate,
 * supervisor): la sesión del host si la expone, si no la pista `AWM_RUN_ID`, que
 * solo vale desde la raíz vinculada. Sin ninguna, no se registra nada.
 */
export function recordLocalFacts(cwd: string, inputs: readonly Record<string, unknown>[], env: NodeJS.ProcessEnv = process.env): boolean {
    if (inputs.length === 0) return false;
    return bestEffort(() => {
        const sessionId = env.CLAUDE_CODE_SESSION_ID;
        if (sessionId && resolveSession(cwd, 'claude-code', sessionId).ok) {
            appendSessionEvents(cwd, 'claude-code', sessionId, 'cli', inputs);
            return;
        }
        if (!env.AWM_RUN_ID) throw new Error('no run to record in');
        appendRunEvents(cwd, env.AWM_RUN_ID, 'cli', inputs);
    });
}
