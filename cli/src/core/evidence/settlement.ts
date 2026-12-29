// cli/src/core/evidence/settlement.ts
//
// Cruza cada retorno verificado por un adaptador con su reserva y decide su estado
// (diseño §3.2). Toda mutación ocurre bajo el lock del run: dos hooks concurrentes
// no se pisan. Lo que añade al registro de la ejecución se escribe fuera de él.
import { assertRootPresent, checkoutAt, lockedRun } from '../audit/custody';
import { contextDelivered, contextRequested, reviewEnded, roleUsage, type ObservedContext, type ObservedRole } from '../audit/events';
import type { SessionProvider } from '../audit/schema';
import { sanitized } from '../audit/store';
import {
    assertRunId, candidateNow, hasVerdict, listRecords, readDispatch, readRecord, recordDir, refusal, saveRecord, sessionRef, unknownCodexIdentity, view,
    type DispatchRecord, type DispatchState, type PendingTranscript, type ReturnSource, type VerdictView,
} from './dispatch-record';
import type { ReturnSummary, VerdictResult } from './native-verdict';
import { childUnderLock } from './child-state';
import { dropReceipt, publishReceipt } from './verdict-receipt';

/** Lo que un adaptador de proveedor verificó sobre un retorno. */
export interface ReturnObservation {
    provider: SessionProvider;
    sessionId: string;
    dispatchId: string;
    /** Referencia opaca del hijo que identifica el host; `null` solo en una interrupción sin transcript legible. */
    identity: string | null;
    /** Identidad física del archivo del hijo, donde el host solo da un archivo. */
    physical: string | null;
    codexThread?: string;
    source: ReturnSource | 'agent-declared';
    returned: ReturnSummary | null;
    /** Huella del retorno para reconocer un duplicado; `null` si no hubo retorno. */
    fingerprint: string | null;
    conflict: boolean;
    interrupted: boolean;
    observedModel?: string | null;
    usage?: ObservedRole | null;
    context?: ObservedContext | null;
    hostVersion?: string | null;
    pending?: PendingTranscript | null;
}

interface Settled { view: VerdictView; record: DispatchRecord | null; effects: Effects; }

/** Lo que este retorno añade al registro de la ejecución, decidido bajo el lock y escrito fuera. */
interface Effects {
    /** `observedModel: null` cuando quien volvió no hizo esta revisión. */
    end: { outcome: VerdictResult | 'no-response' | 'unknown'; ordinal: number; findingIds: string[] | null; observedModel?: null } | null;
    /** Ordinal del nivel de rol cuando hay consumo que anotar. */
    usage: number | null;
    context: boolean;
    request: number | null;
}

const NOTHING: Effects = { end: null, usage: null, context: false, request: null };
const untouched = (view: VerdictView): Settled => ({ view, record: null, effects: NOTHING });

/** Cómo termina una revisión en cada estado; los que faltan no la han terminado. */
const OUTCOME: Partial<Record<DispatchState, 'interrupted' | 'no-response' | 'unknown' | 'result'>> = {
    declared: 'result', accredited: 'result', interrupted: 'interrupted', 'presence-only': 'no-response', rejected: 'unknown', invalidated: 'unknown',
};

function endOf(record: DispatchRecord, outcome: VerdictResult | 'no-response' | 'unknown'): NonNullable<Effects['end']> {
    const findingIds = hasVerdict(record) ? record.findingIds : null;
    return { outcome, ordinal: record.ends++, findingIds };
}

/**
 * Compara el registro antes y después de un retorno: un cambio de estado es un
 * hecho nuevo, y repetir el mismo retorno no añade ninguno.
 */
function effectsOf(record: DispatchRecord, before: { state: DispatchState; reason: string | null; fingerprint: string | null }, observation: ReturnObservation): Effects {
    const effects: Effects = { ...NOTHING };
    const changed = record.state !== before.state || record.reason !== before.reason;
    const terminal = OUTCOME[record.state];
    if (changed && terminal !== undefined && record.kind === 'review') {
        effects.end = endOf(record, terminal === 'result' ? record.result! : terminal);
    }
    if (changed && record.state !== 'pending' && observation.usage) effects.usage = effects.end?.ordinal ?? 0;
    if (observation.context && !record.delivered) { record.delivered = true; effects.context = true; }
    if (record.reason === 'needs-context' && record.fingerprint !== before.fingerprint) effects.request = record.contextRequests++;
    return effects;
}

function apply(record: DispatchRecord, observation: ReturnObservation, current: string | null, publish: (record: DispatchRecord) => boolean, invalidate: (reason: string) => void): void {
    if (observation.interrupted) {
        if (record.state === 'accredited') return invalidate('interrupted');
        record.state = 'interrupted';
        record.reason = 'interrupted';
        record.pending = null;
        return;
    }
    if (observation.conflict) return invalidate('conflicting-final');
    // Un NEEDS_CONTEXT no es un final: el mismo hijo puede responder después.
    if (observation.fingerprint !== null && record.fingerprint !== null && observation.fingerprint !== record.fingerprint && record.reason !== 'needs-context') {
        return invalidate('conflicting-final');
    }
    if (record.state === 'accredited') return;
    const returned = observation.returned;
    const settle = (state: DispatchState, reason: string | null): void => {
        record.state = state;
        record.reason = reason;
        record.pending = state === 'pending' ? observation.pending ?? null : null;
    };
    record.fingerprint = observation.fingerprint ?? record.fingerprint;
    // Sin versión del host no se sabe qué contrato cumplió el evento ni el transcript.
    if (observation.provider === 'cursor' && observation.source !== 'agent-declared' && !observation.hostVersion) return settle('rejected', 'unknown-host-version');
    // La petición de contexto sigue pendiente hasta que un retorno nuevo la sustituya.
    if (record.reason === 'needs-context' && observation.fingerprint === null) {
        record.pending = observation.pending ?? record.pending;
        return;
    }
    if (returned?.issue === 'needs-context') return settle('pending', 'needs-context');
    if (!returned || returned.kind === 'none') return observation.pending ? settle('pending', 'final-not-observed') : settle('presence-only', 'no-verdict');
    if (returned.kind === 'invalid' || !returned.verdict) return settle('rejected', 'invalid-block');
    const verdict = returned.verdict;
    if (verdict.dispatchId !== record.dispatchId) return settle('rejected', 'foreign-dispatch');
    if (returned.issue === 'contradiction') return settle('rejected', 'contradiction');
    if (current !== record.candidateDigest) return settle('rejected', 'stale-candidate');
    record.result = verdict.result;
    record.findingIds = verdict.findingIds;
    if (observation.source === 'agent-declared') return settle('declared', 'native-capture-unavailable');
    settle('accredited', null);
    if (!publish(record)) invalidate('conflicting-receipt');
}

/**
 * Cruza un retorno verificado por un adaptador con su reserva. Idempotente para el
 * mismo retorno; un retorno distinto, una correlación ambigua o una interrupción
 * del host lo cierran sin vuelta atrás.
 */
export function settleReturn(cwd: string, runId: string, observation: ReturnObservation): VerdictView {
    const started = process.hrtime.bigint();
    const settled = sanitized(() => {
        assertRunId(runId);
        const { dispatchId } = observation;
        const reserved = readDispatch(cwd, runId, dispatchId);
        if (!reserved) return untouched(refusal(dispatchId, 'unknown-dispatch'));
        // El candidato se calcula fuera del lock: git no puede bloquear a otros hooks.
        const current = reserved.kind === 'review' ? candidateNow(cwd, runId) : null;
        const checkout = checkoutAt(cwd);
        return lockedRun(checkout, runId, ({ owner }, assertHeld): Settled => {
            const directory = recordDir(checkout, runId, false);
            const record = readRecord(directory, runId, dispatchId);
            if (!record || directory === null) return untouched(refusal(dispatchId, 'unknown-dispatch'));
            if (record.provider !== observation.provider || record.session !== sessionRef(observation.provider, observation.sessionId)) {
                return untouched(refusal(dispatchId, 'foreign-session'));
            }
            if (record.managed !== undefined ? record.managed !== 'started' || observation.source !== 'codex-exec' : observation.source === 'codex-exec') {
                return untouched(refusal(dispatchId, 'foreign-transport'));
            }
            // A declaration only fills an untouched reservation. It cannot replace a native result or pending capture.
            if (observation.source === 'agent-declared' && (record.state !== 'reserved' || record.reason !== null || record.reuseRefused || !observation.identity)) {
                return untouched(refusal(dispatchId, 'declaration-not-eligible'));
            }
            // Claude Handback may already be durable even with SubagentStop missing.
            // Check it under the writer's lock before taking the controller's account.
            if (observation.source === 'agent-declared' && observation.provider === 'claude-code' && observation.identity) {
                const child = childUnderLock<{ handbackConflict: boolean; handback: { fingerprint: string } | null }>(
                    directory, observation.identity.slice('child:'.length));
                if (child && (child.handbackConflict !== false || (child.handback !== null && child.handback?.fingerprint !== observation.fingerprint))) {
                    return untouched(refusal(dispatchId, 'conflicting-handback'));
                }
            }
            if (owner.state !== 'bound') return untouched(refusal(dispatchId, 'run-not-bound'));
            assertRootPresent(owner.root);
            const persist = (result: Settled): Settled => { assertHeld(); saveRecord(directory, record); return result; };
            // Invalidado o interrumpido es definitivo: nada posterior lo reabre.
            if (record.state === 'invalidated' || record.state === 'interrupted') return untouched(view(record));
            const { identity, physical, codexThread } = observation;
            // Un hijo, un encargo: ni el implementador como revisor ni un revisor reutilizado.
            const siblings = listRecords(directory, runId);
            if (codexThread && !observation.interrupted && siblings.some(other => unknownCodexIdentity(other, record.session))) {
                return untouched(refusal(dispatchId, 'legacy-identity-unverified'));
            }
            const reused = identity !== null && (record.implementers.includes(identity) || siblings
                .some((other) => other.dispatchId !== dispatchId && (other.identity === identity
                    || (codexThread !== undefined && (other.codexThread === codexThread || other.session === codexThread))
                    || (physical !== null && other.physical === physical))));
            if (reused && !observation.interrupted) {
                const refused = refusal(dispatchId, 'identity-reused');
                if (record.kind !== 'review' || record.reuseRefused) return untouched(refused);
                record.reuseRefused = true;
                return persist({ view: refused, record, effects: { ...NOTHING, end: { ...endOf(record, 'unknown'), observedModel: null } } });
            }
            record.hostVersion = observation.hostVersion ?? record.hostVersion;
            const before = { state: record.state, reason: record.reason, fingerprint: record.fingerprint };
            const settledNow = (): Settled => {
                const effects = effectsOf(record, before, observation);
                return persist({ view: view(record), record, effects });
            };
            const invalidate = (reason: string): void => {
                record.state = 'invalidated';
                record.reason = reason;
                record.pending = null;
                record.receiptDigest = null;
                dropReceipt(owner.root.path, record);
            };
            if (!observation.interrupted && record.identity !== null && (record.identity !== identity || record.physical !== physical)) {
                invalidate('ambiguous-correlation');
                return settledNow();
            }
            if (identity !== null && !reused) {
                if (codexThread !== undefined) record.codexThread = codexThread;
                record.identity = identity;
                record.physical = physical;
            }
            if (record.kind === 'implementation') {
                if (identity === null) return untouched(view(record));
                record.state = 'implementer-registered';
                return settledNow();
            }
            const publish = (accepted: DispatchRecord): boolean => observation.source !== 'agent-declared'
                && publishReceipt(owner.root.path, accepted, observation.source, assertHeld);
            apply(record, observation, current, publish, invalidate);
            return settledNow();
        });
    });
    writeFacts(cwd, settled, observation, Number((process.hrtime.bigint() - started) / 1_000_000n));
    return settled.view;
}

/** Los hechos del retorno en el registro de la ejecución, de mejor esfuerzo (OBS-02). */
function writeFacts(cwd: string, { record: dispatch, effects }: Settled, observation: ReturnObservation, captureMs: number): void {
    if (!dispatch) return;
    const { sessionId } = observation;
    const observedModel = observation.observedModel ?? null;
    if (effects.context) contextDelivered(cwd, dispatch, sessionId, observation.context!, observedModel, captureMs);
    if (effects.request !== null) contextRequested(cwd, dispatch, sessionId, observation.returned?.missingSources ?? [], effects.request, captureMs);
    if (effects.end) reviewEnded(cwd, dispatch, sessionId, { declared: observation.source === 'agent-declared', observedModel, ...effects.end, hostVersion: dispatch.hostVersion, captureMs });
    if (effects.usage !== null) roleUsage(cwd, dispatch, sessionId, observation.usage!, { ordinal: effects.usage, observedModel, captureMs });
}
