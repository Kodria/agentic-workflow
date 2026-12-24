// cli/src/core/audit/events.ts
//
// Productores tipados del archivo de auditoría. Todos son de mejor esfuerzo: un
// sumidero que falla devuelve `false` y nunca cambia la salida ni el código de la
// operación que observa (OBS-02). No añaden llamadas a modelos ni controles (OBS-04).
import { appendRunEvents } from './binding';
import { isModelId, opaqueRef, sha256, type AuditOrigin, type SessionProvider } from './schema';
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

export interface LocalFactsOptions {
    env?: NodeJS.ProcessEnv;
    /** `cli` para lo que el CLI ejecutó o decidió; `agent` para lo que solo le declararon. */
    origin?: 'cli' | 'agent';
    /** Reloj monotónico en milisegundos. */
    clock?: () => number;
}

/**
 * Ejecución a la que pertenece lo que observa un productor local (job, gate,
 * supervisor): la sesión del host si la expone, si no la pista `AWM_RUN_ID`, que
 * solo vale desde la raíz vinculada. Sin ninguna, no se registra nada.
 * `build` recibe cuánto llevó la captura hasta ese momento.
 */
export function recordLocalFacts(
    cwd: string, build: (captureMs: () => number) => readonly Record<string, unknown>[], options: LocalFactsOptions = {},
): boolean {
    const env = options.env ?? process.env;
    const origin = options.origin ?? 'cli';
    const clock = options.clock ?? (() => Number(process.hrtime.bigint() / 1_000_000n));
    const sessionId = env.CLAUDE_CODE_SESSION_ID;
    const hint = env.AWM_RUN_ID;
    if (!sessionId && !hint) return false;
    return bestEffort(() => {
        const started = clock();
        const session = sessionId && resolveSession(cwd, 'claude-code', sessionId).ok ? sessionId : null;
        if (session === null && !hint) throw new Error('no run to record in');
        const inputs = build(() => Math.max(0, Math.round(clock() - started)));
        if (session !== null) appendSessionEvents(cwd, 'claude-code', session, origin, inputs);
        else appendRunEvents(cwd, hint!, origin, inputs);
    });
}

/** ID estable en la forma que admite la auditoría, para identificadores locales de cualquier forma. */
export function operationOf(kind: string, key: string): string {
    const hex = sha256(`${kind}\0${key}`);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
