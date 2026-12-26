// cli/src/core/evidence/capsule-reviews.ts
//
// Lo que una cápsula sabe de las reservas y dictámenes del run: a cuál acompaña, qué
// corrección responde y cuántas veces se le pidió contexto.
import path from 'path';
import { checkoutAt, lockedRun } from '../audit/custody';
import { AuditError } from '../audit/schema';
import { currentBranch } from '../changes/git';
import { reviewArgv, treeFingerprinter } from '../journal/fingerprint';
import { readJournal } from '../journal/store';
import type { VerifiedPlan } from './capsule-plan';
import { usage, type CapsuleRequest, type CapsuleRole } from './capsule-request';
import { listRecords, readDispatch, readRecord, recordDir, saveRecord, type Bound, type DispatchRecord } from './dispatch-record';

const lensOf = (record: DispatchRecord): string | null => record.lens ?? (record.role === 'security' ? 'security' : null);
const sameRole = (record: DispatchRecord, role: CapsuleRole): boolean => record.role === role || (role === 'quality-lens' && record.role === 'security');
/** En Track B la perspectiva es la identidad del revisor; en los demás roles solo no puede contradecirse. */
function sameLens(record: DispatchRecord, role: CapsuleRole, lens: string | undefined): boolean {
    if (role !== 'quality-lens') return lens === undefined || record.lens === null || record.lens === lens;
    return lensOf(record) === (lens ?? null) || (record.lens === null && record.role === 'security' && lens === undefined);
}

/** La reserva a la que acompaña la cápsula: mismo rol, perspectiva, alcance y candidato. */
export function dispatchFor(run: Bound, runId: string, request: CapsuleRequest, role: CapsuleRole, slices: readonly string[], candidate: string): DispatchRecord | null {
    if (request.dispatch === undefined) return null;
    const record = readDispatch(run.root, runId, request.dispatch);
    if (!record) throw usage('--dispatch is not a reservation of this run');
    if (!sameRole(record, role)) throw usage('--dispatch was reserved for another role');
    if (!sameLens(record, role, request.lens)) throw usage('--dispatch was reserved for another lens');
    if (request.slice === undefined ? slices.includes(record.scope) : record.scope !== request.slice) throw usage('--dispatch was reserved for another scope');
    if (record.kind === 'review' && record.candidateDigest !== candidate) throw new AuditError('invalid-state', 'stale candidate: reserve the review again for the current candidate');
    return record;
}

/**
 * El plan que se entrega a una reserva: el que ella nombra y el que ya recibió tienen que ser ese mismo, en la misma
 * versión efectiva. Se llama bajo el lock del run, antes de preparar nada; devuelve cómo anotarlo al entregar.
 */
export function planDelivery(run: Bound, runId: string, dispatchId: string, plan: VerifiedPlan): () => void {
    const directory = recordDir(checkoutAt(run.root), runId, false);
    const record = readRecord(directory, runId, dispatchId);
    if (directory === null || record === null) throw usage('--dispatch is not a reservation of this run');
    const another = (ref: string, version: string | null): boolean => path.posix.normalize(ref) !== plan.path || (version !== null && version !== plan.executionDigest);
    if (typeof record.planRef === 'string' && another(record.planRef, record.planVersion ?? null)) {
        throw new AuditError('invalid-state', 'this dispatch was reserved for another plan or another version of it: ask for that one, or reserve a new round');
    }
    const given = record.capsulePlan ?? null;
    if (given !== null && another(given.ref, given.version)) {
        throw new AuditError('invalid-state', 'a capsule of another plan was already delivered for this dispatch: reserve a new round to review this one');
    }
    return () => { if (given === null) saveRecord(directory, { ...record, capsulePlan: { ref: plan.path, version: plan.executionDigest } }); };
}

/** La revisión nativa cuyos hallazgos se corrigieron, y que este rol puede conocer. */
export function repairedReview(run: Bound, runId: string, request: CapsuleRequest, role: CapsuleRole, slices: readonly string[]): DispatchRecord | null {
    if (request.repairs === undefined) return null;
    const record = readDispatch(run.root, runId, request.repairs);
    if (!record || record.kind !== 'review') throw usage('--repairs is not a review of this run');
    const own = sameRole(record, role) && sameLens(record, role, request.lens);
    const scoped = request.slice === undefined ? !slices.includes(record.scope) : record.scope === request.slice;
    if ((role !== 'implementer' && !own) || !scoped) throw usage('--repairs: a reviewer only receives the findings of its own role and scope');
    if (record.state !== 'accredited' || record.result !== 'changes-requested') throw new AuditError('invalid-state', '--repairs needs an accredited review that requested changes');
    return record;
}

/** Las reservas del run, en orden de creación. */
export function reservationsOf(run: Bound, runId: string): DispatchRecord[] {
    const checkout = checkoutAt(run.root);
    return lockedRun(checkout, runId, () => {
        const directory = recordDir(checkout, runId, false);
        return directory === null ? [] : listRecords(directory, runId).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    });
}

/**
 * De las reservas de este revisor y alcance: cuántos dictámenes se acreditaron y cuánto contexto
 * pidió, desde el último, para el candidato actual.
 */
export function reviewerHistory(records: readonly DispatchRecord[], reviewer: { scope: string; role: CapsuleRole; lens: string | undefined; candidate: string }):
    { verdicts: number; observed: number } {
    const { scope, role, lens, candidate } = reviewer;
    const reviews = records.filter((record) => record.kind === 'review' && record.scope === scope && sameRole(record, role) && sameLens(record, role, lens));
    const verdicts = reviews.filter((record) => record.state === 'accredited');
    const closed = verdicts.at(-1)?.createdAt ?? '';
    const observed = reviews.filter((record) => record.state !== 'accredited' && record.candidateDigest === candidate && record.createdAt > closed)
        .reduce((total, record) => total + record.contextRequests, 0);
    return { verdicts: verdicts.length, observed };
}

/** Las huellas con las que el journal sellaría ahora un dictamen de cada obligación: identifican el árbol juzgado. */
export function journalTrees(root: string): string[] {
    const branch = currentBranch(root);
    const journal = branch === null ? null : readJournal(root, branch).state;
    const obligations = journal?.tasks.flatMap((task) => task.reviewObligations) ?? [];
    if (obligations.length === 0) return [];
    try {
        const fingerprint = treeFingerprinter(root, [], '.');
        return obligations.map((obligation) => fingerprint(reviewArgv(obligation.id)).fingerprint);
    } catch {
        // Sin huella, una corrección posterior no sabrá qué se juzgó y ampliará.
        return [];
    }
}
