// cli/src/core/evidence/dispatch-store.ts
//
// Registro privado de reservas y retornos, y el recibo del dictamen (diseño §3.2).
// La autoridad es el registro en `<git-common-dir>/awm/cycles/<runId>/native/`;
// el recibo publicado en la raíz vinculada solo vale si coincide con él y el
// candidato sigue siendo el revisado. Toda mutación ocurre bajo el lock del run:
// dos hooks concurrentes no se pisan. Aquí no entra ni una palabra del mensaje, el
// encargo o una ruta, salvo la referencia privada a un transcript aún incompleto.
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { auditFileAt, assertRootPresent, checkoutAt, locked, lockedRun } from '../audit/custody';
import { verifiesPrefix } from '../audit/cursor';
import { samePlace, type Checkout } from '../audit/owner';
import { AuditError, MAX_AUDIT_BYTES, REVIEW_LENSES, REVIEW_ROLES, SESSION_PROVIDERS, isPhaseRef, isRunId, isSafeId, sha256, type SessionProvider } from '../audit/schema';
import { bindSession } from '../audit/sessions';
import { publishExclusive, readBounded, replaceFile, safeDirectory, sanitized, toLf } from '../audit/store';
import { contextDelivered, contextRequested, reviewEnded, reviewStarted, roleUsage, type ObservedContext, type ObservedRole } from '../audit/events';
import { isRegularFileInside } from '../changes/fs-safe';
import { parseJsonNoDuplicate } from '../plan/json';
import { reviewCandidateDigest } from './candidate';
import { dispatchHeader, type ReturnSummary, type VerdictResult } from './native-verdict';

const DISPATCH_SCHEMA = 'awm-dispatch/v1';
export const RECEIPT_SCHEMA = 'awm-verdict-receipt/v1';
const MAX_RECORD_BYTES = 64 * 1024;
export const MAX_DISPATCHES = 512;
const MAX_IMPLEMENTERS = 16;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export type DispatchKind = 'implementation' | 'review';
export type ReturnSource = 'claude-subagent-stop' | 'claude-handback' | 'codex-thread-read' | 'cursor-subagent-stop';
type DispatchState = 'reserved' | 'implementer-registered' | 'presence-only' | 'pending' | 'accredited' | 'rejected' | 'invalidated' | 'interrupted';

/** Transcript de Cursor aún sin final: ruta privada y prefijo ya verificado. Se borra al resolver. */
export interface PendingTranscript {
    file: string; dev: string; ino: string; prefixBytes: number; prefixDigest: string; summary: string | null; sessionId: string; durationMs: number | null;
}

export interface DispatchRecord {
    schema: typeof DISPATCH_SCHEMA;
    dispatchId: string; runId: string; kind: DispatchKind; provider: SessionProvider; session: string;
    scope: string; role: string; lens: string | null; round: number; phase: string | null;
    candidateDigest: string | null; planDigest: string | null; requestedModel: string | null;
    implementers: string[];
    createdAt: string;
    identity: string | null; physical: string | null;
    state: DispatchState; reason: string | null; fingerprint: string | null; receiptDigest: string | null;
    result: VerdictResult | null; findingIds: string[];
    pending: PendingTranscript | null;
    /** Versión que informó el host, donde la acreditación la exige. */
    hostVersion: string | null;
    /** Cuántos cierres de revisión se han registrado: cada uno es un hecho distinto. */
    ends: number;
    delivered: boolean; contextRequests: number; reuseRefused: boolean;
}

export interface ReservationInput {
    kind: DispatchKind; provider: SessionProvider; sessionId: string; scope: string;
    phase?: string; role?: string; lens?: string; round?: number; implementers?: readonly string[]; planRef?: string; requestedModel?: string;
}

export interface Reservation {
    dispatchId: string; header: string; kind: DispatchKind; reviewId: string | null; candidateDigest: string | null;
    implementers: number; assurance: 'local-bound';
}

/** Lo que un adaptador de proveedor verificó sobre un retorno. */
export interface ReturnObservation {
    provider: SessionProvider;
    sessionId: string;
    dispatchId: string;
    /** Referencia opaca del hijo que identifica el host; `null` solo en una interrupción sin transcript legible. */
    identity: string | null;
    /** Identidad física del archivo del hijo, donde el host solo da un archivo. */
    physical: string | null;
    source: ReturnSource;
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

export interface VerdictView {
    dispatchId: string; status: string; acceptedAsVerdict: boolean; result: VerdictResult | null; findingIds: string[];
    findingCount: number | null; assurance: 'local-bound' | null; reason: string | null;
}

const sessionRef = (provider: SessionProvider, sessionId: string): string => sha256(`${provider}\0${sessionId}`);

/** Whether `sessionId` is the host session the dispatch was reserved in. */
export const reservedIn = (record: DispatchRecord, sessionId: string): boolean => record.session === sessionRef(record.provider, sessionId);
/** Identidad de la sesión principal cuando ella misma implementó. */
const parentIdentity = (session: string): string => `parent:${session}`;
export const childIdentity = (provider: SessionProvider, ...parts: string[]): string => `child:${sha256([provider, ...parts].join('\0'))}`;

const nativeSegments = (runId: string): string[] => ['awm', 'cycles', runId, 'native'];

function recordDir(checkout: Checkout, runId: string, create: boolean): string | null {
    return safeDirectory(checkout.commonDir, nativeSegments(runId), create);
}

function parseRecord(content: Buffer, runId: string): DispatchRecord {
    let raw: unknown;
    try { raw = parseJsonNoDuplicate(content.toString('utf8')); } catch { raw = null; }
    const record = raw as DispatchRecord | null;
    if (!record || typeof record !== 'object' || record.schema !== DISPATCH_SCHEMA || record.runId !== runId || !UUID.test(record.dispatchId)
        || !Array.isArray(record.implementers) || !Array.isArray(record.findingIds)) {
        throw new AuditError('invalid-state', 'a dispatch record is not valid');
    }
    return record;
}

function readRecord(directory: string | null, runId: string, dispatchId: string): DispatchRecord | null {
    if (directory === null || !UUID.test(dispatchId)) return null;
    const content = readBounded(path.join(directory, `dispatch-${dispatchId}.json`), MAX_RECORD_BYTES);
    if (content === null) return null;
    const record = parseRecord(content, runId);
    if (record.dispatchId !== dispatchId) throw new AuditError('invalid-state', 'a dispatch record is not valid');
    return record;
}

function listRecords(directory: string, runId: string): DispatchRecord[] {
    return fs.readdirSync(directory).filter((name) => /^dispatch-.*\.json$/.test(name))
        .map((name) => readRecord(directory, runId, name.slice('dispatch-'.length, -'.json'.length)))
        .filter((record): record is DispatchRecord => record !== null);
}

const saveRecord = (directory: string, record: DispatchRecord): void =>
    replaceFile(path.join(directory, `dispatch-${record.dispatchId}.json`), `${JSON.stringify(record)}\n`);

function assertRunId(runId: string): void {
    if (!isRunId(runId)) throw new AuditError('invalid-run', 'runId must be a lowercase UUID v4');
}

interface Bound { root: string; base: string; auditExclude: string | null; }

/**
 * Raíz, base y si el archivo de auditoría del run es atribuible byte a byte al
 * cursor. Se lee bajo el lock para no ver un anexado a medias.
 */
function boundRun(cwd: string, runId: string): Bound {
    const checkout = checkoutAt(cwd);
    return lockedRun(checkout, runId, ({ owner }) => {
        if (owner.state !== 'bound') throw new AuditError('invalid-state', 'the run is not bound to a worktree');
        assertRootPresent(owner.root);
        const file = auditFileAt(owner.root, runId, false);
        const content = file === null ? null : readBounded(file, MAX_AUDIT_BYTES);
        const normalized = content === null ? null : toLf(content);
        const attributable = normalized === null || (normalized.length === owner.cursor.bytes && verifiesPrefix(normalized, owner.cursor));
        return { root: owner.root.path, base: owner.base, auditExclude: attributable ? `docs/awm/audit/${runId}.jsonl` : null };
    });
}

export function candidateNow(cwd: string, runId: string): string {
    const bound = boundRun(cwd, runId);
    return reviewCandidateDigest(bound.root, bound.base, bound.auditExclude);
}

const ENUM = <T extends string>(values: readonly T[], value: unknown, flag: string): T => {
    if (!values.includes(value as T)) throw new AuditError('invalid-event', `${flag} is not an accepted value`);
    return value as T;
};

function planDigestAt(root: string, planRef: string | undefined): string | null {
    if (planRef === undefined) return null;
    if (!/^docs\/plans\/[A-Za-z0-9._/-]{1,200}\.md$/.test(planRef) || !isRegularFileInside(root, planRef)) {
        throw new AuditError('invalid-event', '--plan must name a plan file of the bound checkout');
    }
    return `sha256:${sha256(readBounded(path.join(root, planRef), 4 * 1024 * 1024)!)}`;
}

/** Reserva exactamente una obligación (o un encargo de implementación) y genera su encabezado. */
export function reserveDispatch(cwd: string, runId: string, input: ReservationInput): Reservation {
    return sanitized(() => {
        assertRunId(runId);
        const provider = ENUM(SESSION_PROVIDERS, input.provider, '--provider');
        const kind = ENUM(['implementation', 'review'] as const, input.kind, '--kind');
        if (!isSafeId(input.scope)) throw new AuditError('invalid-event', '--scope must be a short identifier');
        const review = kind === 'review';
        const role = review ? ENUM(REVIEW_ROLES, input.role, '--role') : 'implementer';
        const lens = input.lens === undefined ? null : ENUM(REVIEW_LENSES, input.lens, '--lens');
        const round = input.round ?? 1;
        if (!Number.isSafeInteger(round) || round < 0 || round > 1000) throw new AuditError('invalid-event', '--round must be an integer between 0 and 1000');
        if (review && input.phase === undefined) throw new AuditError('invalid-event', '--phase is required for a review');
        if (input.phase !== undefined && !isPhaseRef(input.phase)) throw new AuditError('invalid-event', '--phase must be a lowercase flow step');
        if (input.requestedModel !== undefined && !isSafeId(input.requestedModel)) throw new AuditError('invalid-event', '--requested-model is not an accepted value');
        const declared = [...(input.implementers ?? [])];
        if (review && (declared.length === 0 || declared.length > MAX_IMPLEMENTERS)) throw new AuditError('invalid-event', 'a review needs at least one --implementer (parent or an implementation dispatch id)');
        if (!review && declared.length > 0) throw new AuditError('invalid-event', '--implementer only applies to a review');

        const bound = boundRun(cwd, runId);
        const candidateDigest = review ? reviewCandidateDigest(bound.root, bound.base, bound.auditExclude) : null;
        const planDigest = planDigestAt(bound.root, input.planRef);
        const session = sessionRef(provider, input.sessionId);
        bindSession(cwd, runId, provider, input.sessionId);

        const checkout = checkoutAt(cwd);
        const dispatchId = crypto.randomUUID();
        const record = locked(checkout, runId, ({ owner }, assertHeld) => {
            if (!samePlace(checkout.root, owner.root) && !samePlace(checkout.root, owner.emitter)) throw new AuditError('wrong-root', 'this checkout is neither the emitter nor the bound root of the run');
            const directory = recordDir(checkout, runId, true)!;
            const existing = listRecords(directory, runId);
            if (existing.length >= MAX_DISPATCHES) throw new AuditError('limit-exceeded', 'too many dispatches for one run');
            const implementers = declared.map((value) => {
                if (value === 'parent') return parentIdentity(session);
                const implementation = readRecord(directory, runId, value);
                if (!implementation || implementation.kind !== 'implementation' || implementation.identity === null) {
                    throw new AuditError('invalid-state', 'implementer identity is unknown: that dispatch has not been observed to finish');
                }
                return implementation.identity;
            });
            const created: DispatchRecord = {
                schema: DISPATCH_SCHEMA, dispatchId, runId, kind, provider, session, scope: input.scope, role, lens, round, phase: input.phase ?? null,
                candidateDigest, planDigest, requestedModel: input.requestedModel ?? null, implementers: [...new Set(implementers)],
                createdAt: new Date().toISOString(), identity: null, physical: null, state: 'reserved', reason: null,
                fingerprint: null, receiptDigest: null, result: null, findingIds: [], pending: null,
                hostVersion: null, ends: 0, delivered: false, contextRequests: 0, reuseRefused: false,
            };
            assertHeld();
            saveRecord(directory, created);
            return created;
        });
        if (review) reviewStarted(cwd, record, input.sessionId);
        return {
            dispatchId, header: dispatchHeader(dispatchId), kind, reviewId: review ? dispatchId : null, candidateDigest,
            implementers: record.implementers.length, assurance: 'local-bound',
        };
    });
}

export function readDispatch(cwd: string, runId: string, dispatchId: string): DispatchRecord | null {
    return sanitized(() => {
        assertRunId(runId);
        const checkout = checkoutAt(cwd);
        return lockedRun(checkout, runId, () => readRecord(recordDir(checkout, runId, false), runId, dispatchId));
    });
}

// ---------------------------------------------------------------------------
// Recibo

const receiptSegments = (runId: string): string[] => ['.awm', 'evidence', 'cycles', runId, 'verdicts'];

function receiptFile(root: string, runId: string, dispatchId: string, create: boolean): string | null {
    const directory = safeDirectory(root, receiptSegments(runId), create);
    return directory === null ? null : path.join(directory, `${dispatchId}.json`);
}

function receiptContent(record: DispatchRecord, source: ReturnSource, receivedAt: string): string {
    return `${JSON.stringify({
        schema: RECEIPT_SCHEMA, runId: record.runId, dispatchId: record.dispatchId, reviewId: record.dispatchId, scope: record.scope,
        role: record.role, lens: record.lens, round: record.round, phase: record.phase, provider: record.provider, sessionRef: `sha256:${record.session}`,
        hostVersion: record.hostVersion,
        candidateDigest: record.candidateDigest, planDigest: record.planDigest, implementers: record.implementers,
        reviewerId: record.identity, result: record.result, findingIds: record.findingIds, receivedAt,
        assurance: 'local-bound', source,
    })}\n`;
}

/**
 * El recibo que dejó un intento que murió antes de guardar el registro: vale solo
 * si dice exactamente lo que se iba a publicar, salvo cuándo se recibió.
 */
function adoptableReceipt(file: string, record: DispatchRecord, source: ReturnSource): string | null {
    const found = readBounded(file, MAX_RECORD_BYTES);
    if (found === null) return null;
    const content = toLf(found).toString('utf8');
    let receivedAt: unknown;
    try { receivedAt = (parseJsonNoDuplicate(content) as { receivedAt?: unknown } | null)?.receivedAt; } catch { return null; }
    return typeof receivedAt === 'string' && content === receiptContent(record, source, receivedAt) ? content : null;
}

function dropReceipt(root: string, record: DispatchRecord): void {
    const file = receiptFile(root, record.runId, record.dispatchId, false);
    if (file !== null) fs.rmSync(file, { force: true });
}

// ---------------------------------------------------------------------------
// Consumo de un retorno

function view(record: DispatchRecord, status: string = record.state, reason: string | null = record.reason): VerdictView {
    const accepted = status === 'accredited';
    return {
        dispatchId: record.dispatchId, status, acceptedAsVerdict: accepted, result: accepted ? record.result : null,
        findingIds: accepted ? record.findingIds : [], findingCount: accepted ? record.findingIds.length : null,
        assurance: accepted ? 'local-bound' : null, reason,
    };
}

const refusal = (dispatchId: string, reason: string): VerdictView =>
    ({ dispatchId, status: 'refused', acceptedAsVerdict: false, result: null, findingIds: [], findingCount: null, assurance: null, reason });

interface Settled { view: VerdictView; record: DispatchRecord | null; effects: Effects; }

/** Lo que este retorno añade al registro de la ejecución, decidido bajo el lock y escrito fuera. */
interface Effects {
    end: { outcome: VerdictResult | 'no-response' | 'unknown'; ordinal: number; findingIds: string[] | null } | null;
    /** Ordinal del nivel de rol cuando hay consumo que anotar. */
    usage: number | null;
    context: boolean;
    request: number | null;
}

const NOTHING: Effects = { end: null, usage: null, context: false, request: null };
const untouched = (view: VerdictView): Settled => ({ view, record: null, effects: NOTHING });

/** Cómo termina una revisión en cada estado; los que faltan no la han terminado. */
const OUTCOME: Partial<Record<DispatchState, 'interrupted' | 'no-response' | 'unknown' | 'result'>> = {
    accredited: 'result', interrupted: 'interrupted', 'presence-only': 'no-response', rejected: 'unknown', invalidated: 'unknown',
};

function endOf(record: DispatchRecord, outcome: VerdictResult | 'no-response' | 'unknown'): NonNullable<Effects['end']> {
    const findingIds = record.state === 'accredited' ? record.findingIds : null;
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
    if (observation.provider === 'cursor' && !observation.hostVersion) return settle('rejected', 'unknown-host-version');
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
            if (owner.state !== 'bound') return untouched(refusal(dispatchId, 'run-not-bound'));
            assertRootPresent(owner.root);
            const persist = (result: Settled): Settled => { assertHeld(); saveRecord(directory, record); return result; };
            // Invalidado o interrumpido es definitivo: nada posterior lo reabre.
            if (record.state === 'invalidated' || record.state === 'interrupted') return untouched(view(record));
            const { identity, physical } = observation;
            // Un hijo, un encargo: ni el implementador como revisor ni un revisor reutilizado.
            const reused = identity !== null && (record.implementers.includes(identity) || listRecords(directory, runId)
                .some((other) => other.dispatchId !== dispatchId && (other.identity === identity || (physical !== null && other.physical === physical))));
            if (reused && !observation.interrupted) {
                const refused = refusal(dispatchId, 'identity-reused');
                if (record.kind !== 'review' || record.reuseRefused) return untouched(refused);
                record.reuseRefused = true;
                return persist({ view: refused, record, effects: { ...NOTHING, end: endOf(record, 'unknown') } });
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
                record.identity = identity;
                record.physical = physical;
            }
            if (record.kind === 'implementation') {
                if (identity === null) return untouched(view(record));
                record.state = 'implementer-registered';
                return settledNow();
            }
            const publish = (accepted: DispatchRecord): boolean => {
                const content = receiptContent(accepted, observation.source, new Date().toISOString());
                const file = receiptFile(owner.root.path, runId, dispatchId, true)!;
                assertHeld();
                if (publishExclusive(file, Buffer.from(content, 'utf8'), 0o644) === 'exists') {
                    const orphan = adoptableReceipt(file, accepted, observation.source);
                    if (orphan === null) return false;
                    accepted.receiptDigest = sha256(orphan);
                    return true;
                }
                accepted.receiptDigest = sha256(content);
                return true;
            };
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
    if (effects.request !== null) contextRequested(cwd, dispatch, sessionId, observation.returned?.missingSource ?? null, effects.request, captureMs);
    if (effects.end) reviewEnded(cwd, dispatch, sessionId, { ...effects.end, observedModel, hostVersion: dispatch.hostVersion, captureMs });
    if (effects.usage !== null) roleUsage(cwd, dispatch, sessionId, observation.usage!, { ordinal: effects.usage, observedModel, captureMs });
}

/**
 * El consumidor: solo da por acreditado un recibo que coincide byte a byte con el
 * registro privado y cuyo candidato sigue siendo el actual.
 */
export function consumeVerdict(cwd: string, runId: string, dispatchId: string): VerdictView {
    return sanitized(() => {
        const record = readDispatch(cwd, runId, dispatchId);
        if (!record) return refusal(dispatchId, 'unknown-dispatch');
        if (record.state !== 'accredited') return view(record);
        const bound = boundRun(cwd, runId);
        const file = receiptFile(bound.root, runId, dispatchId, false);
        const content = file === null ? null : readBounded(file, MAX_RECORD_BYTES);
        if (content === null || sha256(toLf(content)) !== record.receiptDigest) return view(record, 'unverified', 'receipt-mismatch');
        if (reviewCandidateDigest(bound.root, bound.base, bound.auditExclude) !== record.candidateDigest) return view(record, 'stale-candidate', 'candidate-changed');
        return view(record);
    });
}

// ---------------------------------------------------------------------------
// Estado por hijo mientras el host aún no permite ligarlo a una reserva

/** `key` es una huella de sesión e hijo; `update` recibe lo guardado y devuelve lo nuevo. */
export function updateChildState<T>(cwd: string, runId: string, key: string, update: (previous: T | null) => T): T {
    return sanitized(() => {
        assertRunId(runId);
        if (!/^[0-9a-f]{64}$/.test(key)) throw new AuditError('invalid-event', 'child key must be a digest');
        const checkout = checkoutAt(cwd);
        return lockedRun(checkout, runId, (_run, assertHeld) => {
            const directory = recordDir(checkout, runId, true)!;
            const file = path.join(directory, `child-${key}.json`);
            const content = readBounded(file, MAX_RECORD_BYTES);
            if (content === null && fs.readdirSync(directory).length >= MAX_DISPATCHES * 8) throw new AuditError('limit-exceeded', 'too many children for one run');
            let previous: T | null = null;
            if (content !== null) {
                try { previous = parseJsonNoDuplicate(content.toString('utf8')) as T; } catch { throw new AuditError('invalid-state', 'a child record is not valid'); }
            }
            const next = update(previous);
            if (next !== previous) { assertHeld(); replaceFile(file, `${JSON.stringify(next)}\n`); }
            return next;
        });
    });
}

export function readChildState<T>(cwd: string, runId: string, key: string): T | null {
    return updateChildState<T | null>(cwd, runId, key, (previous) => previous);
}
