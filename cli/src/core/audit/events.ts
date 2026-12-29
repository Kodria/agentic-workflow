// cli/src/core/audit/events.ts
//
// Productores tipados del archivo de auditoría. Todos son de mejor esfuerzo: un
// sumidero que falla devuelve `false` y nunca cambia la salida ni el código de la
// operación que observa (OBS-02). No añaden llamadas a modelos ni controles (OBS-04).
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { journalDeclaresAuditRecord } from '../journal/fingerprint';
import { appendRunEvents } from './binding';
import { AUDIT_SEGMENTS } from './custody';
import { boundRunsAt } from './read';
import { isModelId, isSafeId, opaqueRef, sha256, type AuditOrigin, type SessionProvider } from './schema';
import { appendSessionEvents, resolveSession } from './sessions';

/** Calls of one role recorded one by one; past this the role states how many and its totals stay unknown. */
const MAX_CALL_RECORDS = 256;
/** What one append takes. */
const BATCH = 64;

/** Lo que identifica una revisión reservada; lo demás queda en el registro privado. */
export interface ReviewRef {
    dispatchId: string; provider: SessionProvider; role: string; lens: string | null; round: number; scope: string; phase: string | null;
    candidateDigest: string | null; requestedModel: string | null;
}

/** Contadores de una llamada tal como el host los expone. `null` es desconocido, no cero. */
export interface ObservedCall {
    /** Identificador de la llamada en el host; solo entra como huella. */
    key: string;
    model: string | null;
    inputTokens: number | null; outputTokens: number | null; cacheReadTokens: number | null; cacheWriteTokens: number | null;
}

/** Lo que se observó de la ejecución de un rol. Nada se suma ni se infiere. */
export interface ObservedRole {
    source: 'provider' | 'host';
    /** `null` cuando el host no expone sus llamadas. */
    calls: ObservedCall[] | null;
    durationMs: number | null;
    /** Intervalo sobre un reloj monotónico, cuando se observaron inicio y fin en él. */
    startedMs: number | null; endedMs: number | null; clock: string | null;
}

/** Lo entregado a un rol: tamaño y fuentes que nombra, nunca su texto. */
export interface ObservedContext { bytes: number; sourceIds: string[]; }

export interface Instant { ms: number; clock: string; }

/**
 * Reloj monotónico del equipo, común a los procesos de un mismo arranque. El
 * nombre del reloj identifica ese arranque sin publicar su identificador.
 */
export function monotonicNow(): Instant {
    let boot: string;
    try { boot = operationOf('boot', fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()); }
    catch { boot = `boot-${Math.round((Date.now() / 1000 - os.uptime()) / 60)}`; }
    return { ms: Number(process.hrtime.bigint() / 1_000_000n), clock: boot };
}

function bestEffort(write: () => unknown): boolean {
    try { write(); return true; } catch { return false; }
}

const known = (value: unknown): string | undefined => (isModelId(value) ? value : undefined);
const orUnknown = <T>(value: T | null): T | undefined => value ?? undefined;

function emit(cwd: string, provider: SessionProvider, sessionId: string, origin: AuditOrigin, inputs: Record<string, unknown>[]): boolean {
    return bestEffort(() => appendSessionEvents(cwd, provider, sessionId, origin, inputs));
}

/** Sobre común de un hecho de un encargo observado en el host. */
function fact(review: ReviewRef, sessionId: string, type: string, operationId: string, ordinal: number, data: Record<string, unknown>): Record<string, unknown> {
    return {
        type, operationId, ordinal, phase: orUnknown(review.phase), candidate: orUnknown(review.candidateDigest),
        ids: { dispatch: review.dispatchId, session: opaqueRef(sessionId) }, data,
    };
}

export function reviewStarted(cwd: string, review: ReviewRef, sessionId: string): boolean {
    return emit(cwd, review.provider, sessionId, 'cli', [fact(review, sessionId, 'review.start', review.dispatchId, 0, {
        reviewId: review.dispatchId, role: review.role, lens: orUnknown(review.lens), round: review.round,
        candidateDigest: orUnknown(review.candidateDigest), scope: review.scope, requestedModel: known(review.requestedModel),
    })]);
}

export function reviewEnded(
    cwd: string, review: ReviewRef, sessionId: string,
    end: {
        declared?: boolean; outcome: 'clean' | 'changes-requested' | 'interrupted' | 'no-response' | 'unknown'; ordinal: number; findingIds: string[] | null;
        observedModel: string | null; hostVersion: string | null; captureMs: number;
    },
): boolean {
    return emit(cwd, review.provider, sessionId, end.declared ? 'agent' : 'provider', [fact(review, sessionId, 'review.end', review.dispatchId, end.ordinal, {
        reviewId: review.dispatchId, outcome: end.outcome,
        findingCount: end.findingIds === null ? undefined : end.findingIds.length,
        findingIds: end.findingIds === null || end.findingIds.length === 0 ? undefined : end.findingIds,
        observedModel: known(end.observedModel), hostVersion: orUnknown(end.hostVersion), captureMs: end.captureMs,
    })]);
}

/**
 * El nivel del rol, sin contadores propios, y debajo cada llamada con su `parentId`.
 * El rol declara cuántas llamadas hubo: si alguna falta, quien cuente no toma lo
 * presente por el total.
 */
export function roleUsage(
    cwd: string, review: ReviewRef, sessionId: string, role: ObservedRole,
    end: { ordinal: number; observedModel: string | null; captureMs: number },
): boolean {
    let written = emit(cwd, review.provider, sessionId, 'provider', [fact(review, sessionId, 'usage', review.dispatchId, end.ordinal, {
        calls: role.calls === null ? undefined : role.calls.length, durationMs: orUnknown(role.durationMs),
        startedMs: orUnknown(role.startedMs), endedMs: orUnknown(role.endedMs), clock: orUnknown(role.clock),
        source: role.source, level: 'role', callId: review.dispatchId,
        requestedModel: known(review.requestedModel), observedModel: known(end.observedModel), captureMs: end.captureMs,
    })]);
    if (role.calls === null || role.calls.length > MAX_CALL_RECORDS) return written;
    const calls = role.calls.map((call) => {
        const callId = operationOf(`call ${review.dispatchId}`, call.key);
        // Sin tiempo de captura: la misma llamada vista otra vez es el mismo hecho.
        return fact(review, sessionId, 'usage', callId, 0, {
            calls: 1, inputTokens: orUnknown(call.inputTokens), outputTokens: orUnknown(call.outputTokens),
            cacheReadTokens: orUnknown(call.cacheReadTokens), cacheWriteTokens: orUnknown(call.cacheWriteTokens),
            source: role.source, level: 'call', callId, parentId: review.dispatchId, observedModel: known(call.model),
        });
    });
    for (let at = 0; at < calls.length; at += BATCH) {
        const batch = calls.slice(at, at + BATCH);
        // Una llamada ya registrada con otros valores no puede arrastrar a las demás.
        if (emit(cwd, review.provider, sessionId, 'provider', batch)) continue;
        for (const call of batch) written = emit(cwd, review.provider, sessionId, 'provider', [call]) && written;
    }
    return written;
}

export function contextDelivered(
    cwd: string, review: ReviewRef, sessionId: string, context: ObservedContext, observedModel: string | null, captureMs: number,
): boolean {
    return emit(cwd, review.provider, sessionId, 'provider', [fact(review, sessionId, 'context', review.dispatchId, 0, {
        sourceIds: context.sourceIds, bytes: context.bytes, model: known(observedModel), captureMs,
    })]);
}

/** El rol pidió más contexto. Solo entran los ID de fuente; su explicación es texto libre. */
export function contextRequested(cwd: string, review: ReviewRef, sessionId: string, sourceIds: string[], ordinal: number, captureMs: number): boolean {
    return emit(cwd, review.provider, sessionId, 'provider', [fact(review, sessionId, 'context', operationOf('context request', review.dispatchId), ordinal, {
        sourceIds: sourceIds.length === 0 ? undefined : sourceIds, expansions: ordinal + 1, reason: 'needs-context', captureMs,
    })]);
}

/** Una cápsula entregada a un rol: identidades y decisiones, nunca su texto (diseño §9). */
export interface CapsuleFact {
    slice: string | null; dispatchId: string | null; candidateDigest: string;
    /** ID de fuente entregados de entrada y por recuperación; una ruta solo entra como huella. */
    sourceIds: string[]; retrievedIds: string[];
    bytes: number; expansions: number; policy: string; reused: boolean; reason: 'needs-context' | 'repair' | 'cached' | null; captureMs: number;
}

export function capsuleDelivered(cwd: string, runId: string, delivered: CapsuleFact): boolean {
    const { slice, dispatchId, candidateDigest, sourceIds, retrievedIds, reason, ...data } = delivered;
    return recordLocalFacts(cwd, () => [{
        type: 'context', operationId: crypto.randomUUID(), candidate: candidateDigest,
        ids: { slice: slice !== null && isSafeId(slice) ? slice : null, dispatch: dispatchId },
        data: { ...data, sourceIds: sourceIds.slice(0, 64), retrievedIds: retrievedIds.slice(0, 64), reason: reason ?? undefined },
    }], { env: { AWM_RUN_ID: runId } });
}

export interface LocalFactsOptions {
    env?: NodeJS.ProcessEnv;
    /** `cli` para lo que el CLI ejecutó o decidió; `agent` para lo que solo le declararon. */
    origin?: 'cli' | 'agent';
    /** Reloj monotónico en milisegundos. */
    clock?: () => number;
    /** Retener en estado local hasta el siguiente anexado, sin tocar el árbol. */
    held?: boolean;
    /** Sin sesión ni pista, atribuir a la única ejecución que este checkout custodia: cualquier host o una consola. */
    custody?: boolean;
}

/**
 * Un checkout vinculado tiene el registro de su ejecución en el árbol: sin él no hay a quién
 * atribuir, y se sabe sin lanzar Git (el hook por edición pregunta en cada archivo).
 */
function holdsRunRecord(cwd: string): boolean {
    for (let directory = path.resolve(cwd); ; directory = path.dirname(directory)) {
        if (fs.existsSync(path.join(directory, ...AUDIT_SEGMENTS))) return true;
        if (directory === path.dirname(directory)) return false;
    }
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
    if (!sessionId && !hint && !options.custody) return false;
    return bestEffort(() => {
        const started = clock();
        const session = sessionId && resolveSession(cwd, 'claude-code', sessionId).ok ? sessionId : null;
        const bound = session === null && !hint && options.custody && holdsRunRecord(cwd) ? boundRunsAt(cwd) : [];
        const runId = hint ?? (bound.length === 1 ? bound[0].runId : undefined);
        if (session === null && runId === undefined) throw new Error('no run to record in');
        // Retenido no toca el archivo, así que no puede invalidar la evidencia de quien lo declare.
        if (!options.held && journalDeclaresAuditRecord(cwd)) {
            // Escribir invalidaría la evidencia de quien lo declara: la captura se degrada, no se excluye su insumo.
            process.stderr.write('awm: the run record is a declared input of this journal, so the fact was not recorded in it\n');
            throw new Error('the run record is a declared input');
        }
        const inputs = build(() => Math.max(0, Math.round(clock() - started)));
        if (session !== null) appendSessionEvents(cwd, 'claude-code', session, origin, inputs, { held: options.held });
        else appendRunEvents(cwd, runId!, origin, inputs, { held: options.held });
    });
}

/** Quién pidió el control. */
export type CheckRequester = 'sensors-run' | 'baseline' | 'preflight' | 'admission' | 'hook' | 'evidence-run' | 'evidence-verify';

/** Lo que pasó con un control solicitado: nunca se reutiliza, así que o se ejecutó o se difirió. */
export interface RequestedCheck {
    name: string;
    result: 'pass' | 'fail' | 'error' | 'skipped' | 'unknown';
    reason: 'unknown-inputs' | 'deferred';
    detail?: 'arbitrary-command' | 'inputs-not-enumerable' | 'no-input-contract' | 'generation-bound' | 'frozen';
    /** Si la solicitud llegó a iniciar un proceso. */
    process: boolean;
    scope?: 'slice' | 'changed' | 'full' | 'unknown';
    durationMs?: number;
}

/** Una solicitud: un hecho por control, con causa y origen (CAC-02, CAC-05, OBS-03). Mejor esfuerzo. */
export function checksRequested(cwd: string, command: CheckRequester, checks: readonly RequestedCheck[]): boolean {
    const request = crypto.randomUUID();
    let written = true;
    for (let at = 0; at < checks.length; at += BATCH) {
        written = recordLocalFacts(cwd, (captureMs) => checks.slice(at, at + BATCH).map(({ name, durationMs, ...check }, index) => ({
            type: 'check.result', operationId: request, ordinal: at + index,
            data: {
                ...check, command, captureMs: captureMs(),
                checkId: isSafeId(name) ? name : operationOf('check', String(name)),
                durationMs: Number.isFinite(durationMs) && durationMs! >= 0 ? Math.round(durationMs!) : undefined,
            },
        })), { held: true, custody: true }) && written;
    }
    return written;
}

/** ID estable en la forma que admite la auditoría, para identificadores locales de cualquier forma. */
export function operationOf(kind: string, key: string): string {
    const hex = sha256(`${kind}\0${key}`);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
