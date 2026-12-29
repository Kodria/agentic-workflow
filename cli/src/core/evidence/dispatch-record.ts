// cli/src/core/evidence/dispatch-record.ts
//
// El registro privado de reservas en `<git-common-dir>/awm/cycles/<runId>/native/`
// (diseño §3.2): su forma, cómo se lee y se guarda, la ejecución vinculada a la que
// pertenece y la vista que se publica de él. Aquí no entra ni una palabra del
// mensaje, el encargo o una ruta, salvo la referencia del plan que la reserva nombra
// y la privada a un transcript aún incompleto.
import fs from 'fs';
import path from 'path';
import { auditFileAt, assertRootPresent, checkoutAt, lockedRun } from '../audit/custody';
import { verifiesPrefix } from '../audit/cursor';
import type { Checkout, Owner } from '../audit/owner';
import { AuditError, MAX_AUDIT_BYTES, isRunId, sha256, type SessionProvider } from '../audit/schema';
import { readBounded, replaceFile, safeDirectory, sanitized, toLf } from '../audit/store';
import { parseJsonNoDuplicate } from '../plan/json';
import { commitSha, headSha, mergeBase } from '../changes/git';
import { reviewCandidateDigest } from './candidate';
import { checkedVerdict, type VerdictResult } from './native-verdict';

export const DISPATCH_SCHEMA = 'awm-dispatch/v1';
export const MAX_RECORD_BYTES = 64 * 1024;
export const MAX_DISPATCHES = 512;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export type DispatchKind = 'implementation' | 'review';
export type ReturnSource = 'claude-subagent-stop' | 'claude-handback' | 'codex-thread-read' | 'codex-exec' | 'cursor-subagent-stop';
export type DispatchState = 'declared' | 'reserved' | 'implementer-registered' | 'presence-only' | 'pending' | 'accredited' | 'rejected' | 'invalidated' | 'interrupted';

/** Transcript de Cursor aún sin final: ruta privada y prefijo ya verificado. Se borra al resolver. */
export interface PendingTranscript {
    file: string; dev: string; ino: string; prefixBytes: number; prefixDigest: string; summary: string | null; sessionId: string; durationMs: number | null;
}

/** Un plan y su versión efectiva: `executionPlanDigest`, a la que las marcas de avance no cambian. */
export interface DeliveredPlan { ref: string; version: string; }

export interface DispatchRecord {
    schema: typeof DISPATCH_SCHEMA;
    dispatchId: string; runId: string; kind: DispatchKind; provider: SessionProvider; session: string;
    scope: string; role: string; lens: string | null; round: number; phase: string | null;
    candidateDigest: string | null; planDigest: string | null; requestedModel: string | null;
    /** El plan que nombra la reserva (`reserve --plan`): el sello lo toma sin que haya que repetirlo. */
    planRef?: string | null;
    /** La versión efectiva de ese plan al reservar. */
    planVersion?: string | null;
    /** El plan de la cápsula que el CLI entregó a esta reserva (`capsule --dispatch`): el sello exige que sea el suyo. */
    capsulePlan?: DeliveredPlan | null;
    implementers: string[];
    /** Provider thread identity, independent of controller and observation channel. */
    codexThread?: string;
    taskName?: string;
    managed?: 'ready' | 'started';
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

export interface VerdictView {
    dispatchId: string; status: string; acceptedAsVerdict: boolean; result: VerdictResult | null; findingIds: string[];
    findingCount: number | null; assurance: 'local-bound' | 'declared' | null; reason: string | null; next?: string;
}

export const sessionRef = (provider: SessionProvider, sessionId: string): string => sha256(`${provider}\0${sessionId}`);

/** Whether `sessionId` is the host session the dispatch was reserved in. */
export const reservedIn = (record: DispatchRecord, sessionId: string): boolean => record.session === sessionRef(record.provider, sessionId);
// Legacy child identities include the parent. Without a provider thread ref,
// a different parent cannot prove the child has not already been used.
export const unknownCodexIdentity = (other: DispatchRecord, session: string): boolean =>
    other.provider === 'codex' && other.session !== session && other.identity !== null && other.codexThread === undefined;

/** Identidad de la sesión principal cuando ella misma implementó. */
export const parentIdentity = (session: string): string => `parent:${session}`;
export const childIdentity = (provider: SessionProvider, ...parts: string[]): string => `child:${sha256([provider, ...parts].join('\0'))}`;

const nativeSegments = (runId: string): string[] => ['awm', 'cycles', runId, 'native'];

export function recordDir(checkout: Checkout, runId: string, create: boolean): string | null {
    return safeDirectory(checkout.commonDir, nativeSegments(runId), create);
}

function parseRecord(content: Buffer, runId: string): DispatchRecord {
    let raw: unknown;
    try { raw = parseJsonNoDuplicate(content.toString('utf8')); } catch { raw = null; }
    const record = raw as DispatchRecord | null;
    if (!record || typeof record !== 'object' || record.schema !== DISPATCH_SCHEMA || record.runId !== runId || !UUID.test(record.dispatchId)
        || (record.state === 'declared' && (record.receiptDigest !== null || record.kind !== 'review'
            || record.managed !== undefined || !record.candidateDigest || typeof record.identity !== 'string'
            || !/^child:[0-9a-f]{64}$/.test(record.identity)
            || typeof checkedVerdict(record.dispatchId, record.result, record.findingIds) === 'string'))
        || (record.codexThread !== undefined && (record.provider !== 'codex' || typeof record.codexThread !== 'string' || !/^[0-9a-f]{64}$/.test(record.codexThread)))
        || (record.taskName !== undefined && (record.provider !== 'codex' || record.managed !== undefined
            || typeof record.taskName !== 'string' || !/^awm_[a-f0-9]{32}$/.test(record.taskName)))
        || (record.managed !== undefined && ((record.managed !== 'ready' && record.managed !== 'started')
            || record.provider !== 'codex' || record.kind !== 'review' || typeof record.planRef !== 'string'))
        || !Array.isArray(record.implementers) || !Array.isArray(record.findingIds)) {
        throw new AuditError('invalid-state', 'a dispatch record is not valid');
    }
    return record;
}

export function readRecord(directory: string | null, runId: string, dispatchId: string): DispatchRecord | null {
    if (directory === null || !UUID.test(dispatchId)) return null;
    const content = readBounded(path.join(directory, `dispatch-${dispatchId}.json`), MAX_RECORD_BYTES);
    if (content === null) return null;
    const record = parseRecord(content, runId);
    if (record.dispatchId !== dispatchId) throw new AuditError('invalid-state', 'a dispatch record is not valid');
    return record;
}

export function listRecords(directory: string, runId: string): DispatchRecord[] {
    return fs.readdirSync(directory).filter((name) => /^dispatch-.*\.json$/.test(name))
        .map((name) => readRecord(directory, runId, name.slice('dispatch-'.length, -'.json'.length)))
        .filter((record): record is DispatchRecord => record !== null);
}

export const saveRecord = (directory: string, record: DispatchRecord): void =>
    replaceFile(path.join(directory, `dispatch-${record.dispatchId}.json`), `${JSON.stringify(record)}\n`);

export function assertRunId(runId: string): void {
    if (!isRunId(runId)) throw new AuditError('invalid-run', 'runId must be a lowercase UUID v4');
}

export interface Bound { root: string; base: string; openedAt: string; auditExclude: string | null; withoutQa: boolean; }

/**
 * Desde dónde se mide el candidato de QA ahora: donde `HEAD` se separa de la base de entrega. Si la ref guardada
 * la sigue, QA lee el diff que se entrega; si `HEAD` no va por delante de ella (el tronco), rige la base de la ejecución.
 */
function candidateBase(owner: Owner): string {
    if (owner.baseRef === undefined) return owner.base;
    const root = owner.root.path;
    const tip = commitSha(root, owner.baseRef);
    const shared = tip === null ? null : mergeBase(root, tip);
    return shared === null || shared === headSha(root) ? owner.base : shared;
}

/**
 * Raíz, base y si el archivo de auditoría del run es atribuible byte a byte al
 * cursor. Se lee bajo el lock para no ver un anexado a medias.
 */
export function boundRun(cwd: string, runId: string): Bound {
    const checkout = checkoutAt(cwd);
    return lockedRun(checkout, runId, ({ owner }) => boundUnderLock(owner, runId));
}

/** Caller must already hold this run's custody lock. */
export function boundUnderLock(owner: Owner, runId: string): Bound {
    if (owner.state !== 'bound') throw new AuditError('invalid-state', 'the run is not bound to a worktree');
    assertRootPresent(owner.root);
    const file = auditFileAt(owner.root, runId, false);
    const content = file === null ? null : readBounded(file, MAX_AUDIT_BYTES);
    const normalized = content === null ? null : toLf(content);
    const attributable = normalized === null || (normalized.length === owner.cursor.bytes && verifiesPrefix(normalized, owner.cursor));
    return {
        root: owner.root.path, base: candidateBase(owner), openedAt: owner.openedAt ?? owner.base,
        auditExclude: attributable ? `docs/awm/audit/${runId}.jsonl` : null, withoutQa: owner.withoutQa === true,
    };
}

export function candidateNow(cwd: string, runId: string): string {
    const bound = boundRun(cwd, runId);
    return reviewCandidateDigest(bound.root, bound.base, bound.auditExclude);
}

export function readDispatch(cwd: string, runId: string, dispatchId: string): DispatchRecord | null {
    return sanitized(() => {
        assertRunId(runId);
        const checkout = checkoutAt(cwd);
        return lockedRun(checkout, runId, () => readRecord(recordDir(checkout, runId, false), runId, dispatchId));
    });
}

export const hasVerdict = (record: DispatchRecord): boolean => record.state === 'accredited' || record.state === 'declared';

export function view(record: DispatchRecord, status: string = record.state, reason: string | null = record.reason): VerdictView {
    const accepted = status === 'accredited' || status === 'declared';
    return {
        dispatchId: record.dispatchId, status, acceptedAsVerdict: accepted, result: accepted ? record.result : null,
        findingIds: accepted ? record.findingIds : [], findingCount: accepted ? record.findingIds.length : null,
        assurance: status === 'declared' ? 'declared' : accepted ? 'local-bound' : null, reason,
    };
}

export const refusal = (dispatchId: string, reason: string): VerdictView =>
    ({ dispatchId, status: 'refused', acceptedAsVerdict: false, result: null, findingIds: [], findingCount: null, assurance: null, reason });
