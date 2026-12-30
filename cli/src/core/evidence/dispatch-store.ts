import { externalVersion, loadExternal } from './external-snapshot';
// cli/src/core/evidence/dispatch-store.ts
//
// Lo que usa el controlador (diseño §3.2): reservar una obligación y consumir su
// dictamen. La autoridad es el registro privado; el recibo publicado solo vale si
// coincide con él y el candidato sigue siendo el revisado.
import crypto from 'crypto';
import path from 'path';
import { checkoutAt, locked } from '../audit/custody';
import { reviewStarted } from '../audit/events';
import { samePlace } from '../audit/owner';
import { AuditError, REVIEW_LENSES, REVIEW_ROLES, SESSION_PROVIDERS, isPhaseRef, isSafeId, sha256, type SessionProvider } from '../audit/schema';
import { bindSession } from '../audit/sessions';
import { readBounded, sanitized, toLf } from '../audit/store';
import { isRegularFileInside } from '../changes/fs-safe';
import { executionPlanDigest } from '../plan/identity';
import { reviewCandidateDigest } from './candidate';
import {
    DISPATCH_SCHEMA, MAX_DISPATCHES, MAX_RECORD_BYTES, assertRunId, boundRun, listRecords, parentIdentity, readDispatch, readRecord, recordDir,
    hasVerdict, refusal, saveRecord, sessionRef, view, type DispatchKind, type DispatchRecord, type VerdictView,
} from './dispatch-record';
import { dispatchHeader } from './native-verdict';
import { receiptFile } from './verdict-receipt';

export type { DispatchKind } from './dispatch-record';

const MAX_IMPLEMENTERS = 16;

export interface ReservationInput {
    managed?: boolean; kind: DispatchKind; provider: SessionProvider; sessionId: string; scope: string;
    phase?: string; role?: string; lens?: string; round?: number; implementers?: readonly string[]; planRef?: string; requestedModel?: string;
}

export interface Reservation {
    taskName?: string;
    dispatchId: string; header: string; kind: DispatchKind; reviewId: string | null; candidateDigest: string | null;
    implementers: number; assurance: 'local-bound';
}

const ENUM = <T extends string>(values: readonly T[], value: unknown, flag: string): T => {
    if (!values.includes(value as T)) throw new AuditError('invalid-event', `${flag} is not an accepted value`);
    return value as T;
};

function reservedPlan(root: string, planRef: string | undefined): { digest: string; version: string | null } | null {
    if (planRef === undefined) return null;
    if (!/^docs\/plans\/[A-Za-z0-9._/-]{1,200}\.md$/.test(planRef) || !isRegularFileInside(root, planRef)) {
        throw new AuditError('invalid-event', '--plan must name a plan file of the bound checkout');
    }
    const content = readBounded(path.join(root, planRef), 4 * 1024 * 1024)!;
    let version: string | null = null;
    // Un plan sin identidad de ejecución (demasiado grande, con NUL) tampoco puede entregarse en una cápsula.
    try { version = executionPlanDigest(content.toString('utf8')); } catch { /* sin versión que comparar */ }
    return { digest: `sha256:${sha256(content)}`, version };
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

        if (input.managed && (!input.sessionId || process.env.CODEX_THREAD_ID !== input.sessionId)) {
            throw new AuditError('invalid-event', 'managed review requires the current CODEX_THREAD_ID as --session');
        }
        if (input.managed && (process.platform === 'win32' || provider !== 'codex' || !review || !input.planRef || input.requestedModel
            || !(input.scope === 'branch'
                ? input.phase === 'qa' && (role === 'quality-lens' ? lens !== null : role === 'fidelity' && lens === null)
                : input.phase === 'build' && (role === 'specification' || role === 'code-quality')))) {
            throw new AuditError('invalid-event', '--managed requires a POSIX Codex review with a plan, supported role and default model');
        }
        const bound = boundRun(cwd, runId);
        const candidateDigest = review ? reviewCandidateDigest(bound.root, bound.base, bound.auditExclude) : null;
        const external = loadExternal(bound.root, runId);
        if (external && input.planRef && input.planRef !== external.planPath) throw new AuditError('invalid-event', 'plan differs from bound plan');
        const plan = external ? {digest: 'sha256:' + sha256(external.plan), version: externalVersion(external.plan, external.bundleDigest)}
            : reservedPlan(bound.root, input.planRef);
        const session = sessionRef(provider, input.sessionId);
        bindSession(cwd, runId, provider, input.sessionId);

        const checkout = checkoutAt(cwd);
        const dispatchId = crypto.randomUUID();
        const record = locked(checkout, runId, ({ owner }, assertHeld) => {
            if (!samePlace(checkout.root, owner.root) && !samePlace(checkout.root, owner.emitter)) throw new AuditError('wrong-root', 'this checkout is neither the emitter nor the bound root of the run');
            const directory = recordDir(checkout, runId, true)!;
            const existing = listRecords(directory, runId);
            if (existing.length >= MAX_DISPATCHES) throw new AuditError('limit-exceeded', 'too many dispatches for one run');
            if (existing.some(previous => (input.managed || previous.managed) && previous.phase === input.phase && previous.scope === input.scope
                && previous.role === role && previous.lens === lens && previous.candidateDigest === candidateDigest && previous.round >= round)) {
                throw new AuditError('invalid-event', 'use a higher round for this review obligation');
            }
            const implementers = declared.map((value) => {
                if (value === 'parent') return parentIdentity(session);
                const implementation = readRecord(directory, runId, value);
                if (!implementation || implementation.kind !== 'implementation' || implementation.identity === null) {
                    throw new AuditError('invalid-state', 'implementer identity is unknown: that dispatch has not been observed to finish');
                }
                return implementation.identity;
            });
            const created: DispatchRecord = {
                ...(provider === 'codex' && !input.managed ? { taskName: 'awm_' + crypto.randomBytes(16).toString('hex') } : {}),
                ...(input.managed ? { managed: 'ready' as const } : {}),
                schema: DISPATCH_SCHEMA, dispatchId, runId, kind, provider, session, scope: input.scope, role, lens, round, phase: input.phase ?? null,
                candidateDigest, planDigest: plan?.digest ?? null, planRef: external?.planPath ?? input.planRef ?? null, planVersion: plan?.version ?? null, requestedModel: input.requestedModel ?? null, implementers: [...new Set(implementers)],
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
            ...(record.taskName ? { taskName: record.taskName } : {}),
            dispatchId, header: dispatchHeader(dispatchId), kind, reviewId: review ? dispatchId : null, candidateDigest,
            implementers: record.implementers.length, assurance: 'local-bound',
        };
    });
}

/**
 * El consumidor: solo da por acreditado un recibo que coincide byte a byte con el
 * registro privado y cuyo candidato sigue siendo el actual.
 */
export function consumeVerdict(cwd: string, runId: string, dispatchId: string): VerdictView {
    return sanitized(() => {
        const record = readDispatch(cwd, runId, dispatchId);
        if (!record) return refusal(dispatchId, 'unknown-dispatch');
        if (!hasVerdict(record)) return view(record);
        const bound = boundRun(cwd, runId);
        let external;
        try { external = loadExternal(bound.root, runId); }
        catch { return view(record, 'unverified', 'external-plan-unavailable'); }
        if ((!external && record.planRef?.startsWith('.awm/')) || (external && (record.planRef !== external.planPath || record.planVersion !== externalVersion(external.plan, external.bundleDigest)))) {
            return view(record, 'unverified', 'receipt-mismatch');
        }
        if (record.state === 'accredited') {
            const file = receiptFile(bound.root, runId, dispatchId, false);
            const content = file === null ? null : readBounded(file, MAX_RECORD_BYTES);
            if (content === null || sha256(toLf(content)) !== record.receiptDigest) return view(record, 'unverified', 'receipt-mismatch');
        }
        if (reviewCandidateDigest(bound.root, bound.base, bound.auditExclude) !== record.candidateDigest) return view(record, 'stale-candidate', 'candidate-changed');
        return view(record);
    });
}
