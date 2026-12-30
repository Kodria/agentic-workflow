import { AuditError } from '../audit/schema';
import type { JournalState } from '../journal/types';
import { fullPlanDigest } from '../plan/identity';
import { readDocsSeal, readPhaseName, type Approval, type SealedPlan } from './approval-record';
import { externalVersion, loadExternal, type ExternalPlan } from './external-snapshot';
import { readRetroRecord } from './store';

export function externalIdentity(ext: ExternalPlan): SealedPlan {
    return {
        ref: ext.planPath, alias: ext.alias, bundleDigest: ext.bundleDigest, marked: false,
        executionDigest: externalVersion(ext.plan, ext.bundleDigest), planDigest: fullPlanDigest(ext.plan),
    };
}

export function sameJournal(journal: JournalState, ext: ExternalPlan): boolean {
    const plan = externalIdentity(ext);
    const binding = journal.planBinding;
    return binding?.path === plan.ref && binding.digest === plan.planDigest && binding.executionDigest === plan.executionDigest;
}

export function agreesWithSeal(root: string, approval: Approval): boolean {
    try {
        const ext = loadExternal(root, approval.runId);
        const plan = approval.plan;
        if (!ext) return plan?.bundleDigest === undefined && plan?.alias === undefined && !plan?.ref.startsWith('.awm/');
        const expected = externalIdentity(ext);
        return plan?.ref === expected.ref && plan.alias === expected.alias && plan.bundleDigest === expected.bundleDigest
            && plan.executionDigest === expected.executionDigest && plan.planDigest === expected.planDigest;
    } catch { return false; }
}

/** Docs y retro son hitos de este sello. Solo cuenta una retro cuyo archivo ya se reconcilió. */
export function externalCompleted(root: string, approval: Approval): string[] {
    const { runId, digest } = approval;
    const phase = readPhaseName(root, runId);
    const docs = readDocsSeal(root, runId);
    const retro = readRetroRecord(root, runId);
    if ((phase !== 'sealed' && phase !== 'closed') || (docs !== undefined && docs !== digest)
        || (retro && (retro.seal !== digest || (approval.plan && !docs))) || (phase === 'closed' && approval.plan && !retro?.complete)) {
        throw new AuditError('invalid-state', 'recover the progress of this seal before continuing');
    }
    // Planless legacy cycles could finish without markers or skip optional phases.
    if (!approval.plan && phase === 'closed') return ['qa', ...(docs ? ['docs'] : []), ...(retro?.complete ? ['retro'] : []), 'close'];
    return ['qa', ...(docs ? ['docs'] : []), ...(retro?.complete ? ['retro'] : []), ...(phase === 'closed' ? ['close'] : [])];
}
