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
import { AuditError, MAX_AUDIT_BYTES, SESSION_PROVIDERS, isRunId, isSafeId, sha256, type SessionProvider } from '../audit/schema';
import { bindSession } from '../audit/sessions';
import { publishExclusive, readBounded, replaceFile, safeDirectory, sanitized, toLf } from '../audit/store';
import { reviewEnded, reviewStarted, roleUsage, type ObservedUsage } from '../audit/events';
import { isRegularFileInside } from '../changes/fs-safe';
import { parseJsonNoDuplicate } from '../plan/json';
import { reviewCandidateDigest } from './candidate';
import { dispatchHeader, type ReturnSummary, type Verdict, type VerdictResult } from './native-verdict';

const DISPATCH_SCHEMA = 'awm-dispatch/v1';
export const RECEIPT_SCHEMA = 'awm-verdict-receipt/v1';
const MAX_RECORD_BYTES = 64 * 1024;
export const MAX_DISPATCHES = 512;
const MAX_IMPLEMENTERS = 16;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const REVIEW_ROLES = ['specification', 'code-quality', 'fidelity', 'quality-lens', 'design-fidelity', 'security', 'controller', 'other'] as const;
export const REVIEW_LENSES = ['security', 'robustness', 'performance', 'maintainability', 'integration', 'testing', 'architecture', 'design', 'general', 'other'] as const;
export type DispatchKind = 'implementation' | 'review';
export type ReturnSource = 'claude-subagent-stop' | 'claude-handback' | 'codex-thread-read' | 'cursor-subagent-stop';
type DispatchState = 'reserved' | 'implementer-registered' | 'presence-only' | 'pending' | 'accredited' | 'rejected' | 'invalidated' | 'interrupted';

/** Transcript de Cursor aún sin final: ruta privada y prefijo ya verificado. Se borra al resolver. */
export interface PendingTranscript { file: string; dev: string; ino: string; prefixBytes: number; prefixDigest: string; summary: string | null; sessionId: string; }

export interface DispatchRecord {
    schema: typeof DISPATCH_SCHEMA;
    dispatchId: string; runId: string; kind: DispatchKind; provider: SessionProvider; session: string;
    scope: string; role: string; lens: string | null; round: number;
    candidateDigest: string | null; planDigest: string | null; requestedModel: string | null;
    implementers: string[];
    createdAt: string;
    identity: string | null; physical: string | null;
    state: DispatchState; reason: string | null; fingerprint: string | null; receiptDigest: string | null;
    result: VerdictResult | null; findingIds: string[];
    pending: PendingTranscript | null;
}

export interface ReservationInput {
    kind: DispatchKind; provider: SessionProvider; sessionId: string; scope: string;
    role?: string; lens?: string; round?: number; implementers?: readonly string[]; planRef?: string; requestedModel?: string;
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
    /** Referencia opaca del hijo que identifica el host. */
    identity: string;
    /** Identidad física del archivo del hijo, donde el host solo da un archivo. */
    physical: string | null;
    source: ReturnSource;
    returned: ReturnSummary | null;
    /** Huella del retorno para reconocer un duplicado; `null` si no hubo retorno. */
    fingerprint: string | null;
    conflict: boolean;
    interrupted: boolean;
    observedModel?: string | null;
    usage?: ObservedUsage | null;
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
                schema: DISPATCH_SCHEMA, dispatchId, runId, kind, provider, session, scope: input.scope, role, lens, round,
                candidateDigest, planDigest, requestedModel: input.requestedModel ?? null, implementers: [...new Set(implementers)],
                createdAt: new Date().toISOString(), identity: null, physical: null, state: 'reserved', reason: null,
                fingerprint: null, receiptDigest: null, result: null, findingIds: [], pending: null,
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
        role: record.role, lens: record.lens, round: record.round, provider: record.provider, sessionRef: `sha256:${record.session}`,
        candidateDigest: record.candidateDigest, planDigest: record.planDigest, implementers: record.implementers,
        reviewerId: record.identity, result: record.result, findingIds: record.findingIds, receivedAt,
        assurance: 'local-bound', source,
    })}\n`;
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

interface Settled { view: VerdictView; ended: { record: DispatchRecord; outcome: VerdictResult | 'unknown'; ordinal: number; verdict: Verdict | null } | null; }

function apply(record: DispatchRecord, observation: ReturnObservation, current: string | null, publish: (record: DispatchRecord) => boolean, invalidate: (reason: string) => Settled): Settled {
    const keep = (): Settled => ({ view: view(record), ended: null });
    if (observation.interrupted) {
        if (record.state === 'accredited') return invalidate('interrupted');
        record.state = 'interrupted';
        record.reason = 'interrupted';
        record.pending = null;
        return { view: view(record), ended: { record, outcome: 'interrupted', ordinal: 0, verdict: null } };
    }
    if (observation.conflict) return invalidate('conflicting-final');
    // Un NEEDS_CONTEXT no es un final: el mismo hijo puede responder después.
    if (observation.fingerprint !== null && record.fingerprint !== null && observation.fingerprint !== record.fingerprint && record.reason !== 'needs-context') {
        return invalidate('conflicting-final');
    }
    if (record.state === 'accredited') return keep();
    const returned = observation.returned;
    const settle = (state: DispatchState, reason: string | null): Settled => {
        record.state = state;
        record.reason = reason;
        record.pending = state === 'pending' ? observation.pending ?? null : null;
        return keep();
    };
    record.fingerprint = observation.fingerprint ?? record.fingerprint;
    if (returned?.issue === 'needs-context') return settle('pending', 'needs-context');
    if (!returned || returned.kind === 'none') return observation.pending ? settle('pending', 'final-not-observed') : settle('presence-only', 'no-verdict');
    if (returned.kind === 'invalid' || !returned.verdict) return settle('rejected', 'invalid-block');
    const verdict = returned.verdict;
    if (verdict.dispatchId !== record.dispatchId) return settle('rejected', 'foreign-dispatch');
    if (returned.issue === 'contradiction') return settle('rejected', 'contradiction');
    if (current !== record.candidateDigest) return settle('rejected', 'stale-candidate');
    record.result = verdict.result;
    record.findingIds = verdict.findingIds;
    record.state = 'accredited';
    record.reason = null;
    record.pending = null;
    if (!publish(record)) return invalidate('conflicting-receipt');
    return { view: view(record), ended: { record, outcome: verdict.result, ordinal: 0, verdict } };
}

/**
 * Cruza un retorno verificado por un adaptador con su reserva. Idempotente para el
 * mismo retorno; un retorno distinto, o una correlación ambigua, invalida sin
 * vuelta atrás.
 */
export function settleReturn(cwd: string, runId: string, observation: ReturnObservation): VerdictView {
    const started = process.hrtime.bigint();
    const settled = sanitized(() => {
        assertRunId(runId);
        const { dispatchId } = observation;
        const reserved = readDispatch(cwd, runId, dispatchId);
        if (!reserved) return { view: refusal(dispatchId, 'unknown-dispatch'), ended: null };
        // El candidato se calcula fuera del lock: git no puede bloquear a otros hooks.
        const current = reserved.kind === 'review' ? candidateNow(cwd, runId) : null;
        const checkout = checkoutAt(cwd);
        return lockedRun(checkout, runId, ({ owner }, assertHeld): Settled => {
            const directory = recordDir(checkout, runId, false);
            const record = readRecord(directory, runId, dispatchId);
            if (!record || directory === null) return { view: refusal(dispatchId, 'unknown-dispatch'), ended: null };
            if (record.provider !== observation.provider || record.session !== sessionRef(observation.provider, observation.sessionId)) {
                return { view: refusal(dispatchId, 'foreign-session'), ended: null };
            }
            if (owner.state !== 'bound') return { view: refusal(dispatchId, 'run-not-bound'), ended: null };
            assertRootPresent(owner.root);
            // Un hijo, un encargo: ni el implementador como revisor ni un revisor reutilizado.
            const taken = listRecords(directory, runId).some((other) => other.dispatchId !== dispatchId
                && (other.identity === observation.identity || (observation.physical !== null && other.physical === observation.physical)));
            if (taken || record.implementers.includes(observation.identity)) return { view: refusal(dispatchId, 'identity-reused'), ended: null };
            const persist = (result: Settled): Settled => { assertHeld(); saveRecord(directory, record); return result; };
            if (record.state === 'invalidated') return { view: view(record), ended: null };
            const invalidate = (reason: string): Settled => {
                const accredited = record.state === 'accredited';
                record.state = 'invalidated';
                record.reason = reason;
                record.pending = null;
                record.receiptDigest = null;
                dropReceipt(owner.root.path, record);
                return { view: view(record), ended: record.kind === 'review' ? { record, outcome: 'unknown', ordinal: accredited ? 1 : 0, verdict: null } : null };
            };
            if (record.identity !== null && (record.identity !== observation.identity || record.physical !== observation.physical)) {
                return persist(invalidate('ambiguous-correlation'));
            }
            record.identity = observation.identity;
            record.physical = observation.physical;
            if (record.kind === 'implementation') {
                record.state = 'implementer-registered';
                return persist({ view: view(record), ended: null });
            }
            const publish = (accepted: DispatchRecord): boolean => {
                const content = receiptContent(accepted, observation.source, new Date().toISOString());
                const file = receiptFile(owner.root.path, runId, dispatchId, true)!;
                assertHeld();
                if (publishExclusive(file, Buffer.from(content, 'utf8'), 0o644) === 'exists') return false;
                accepted.receiptDigest = sha256(content);
                return true;
            };
            return persist(apply(record, observation, current, publish, invalidate));
        });
    });
    if (settled.ended) {
        const captureMs = Number((process.hrtime.bigint() - started) / 1_000_000n);
        const { record, outcome, ordinal, verdict } = settled.ended;
        reviewEnded(cwd, record, observation.sessionId, { outcome, ordinal, findingIds: verdict?.findingIds ?? null, observedModel: observation.observedModel ?? null, captureMs });
        if (observation.usage && ordinal === 0) roleUsage(cwd, record, observation.sessionId, observation.usage, observation.observedModel ?? null);
    }
    return settled.view;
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
