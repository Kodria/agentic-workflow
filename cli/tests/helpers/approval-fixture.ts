import { approvalDigest, publishApproval, writeWorktree, type Approval } from '../../src/core/evidence/approval-record';
import { captureWorktree } from '../../src/core/evidence/worktree-manifest';

/**
 * The minimum of a published seal that the freeze reader consults: which commit and plan it sealed and,
 * with `worktree`, the manifest of the checkout a real seal always writes first.
 */
export function writeApproval(root: string, runId: string, commit: string, planRef?: string, options: { worktree?: boolean } = {}): void {
    const worktreeDigest = options.worktree === true
        ? writeWorktree(root, runId, captureWorktree(root, commit, `docs/awm/audit/${runId}.jsonl`)) : undefined;
    const body = {
        schema: 'awm-approval/v1', protocol: 'quality-evidence/v1', runId, level: 'limited', commit, plan: planRef === undefined ? null : { ref: planRef }, verdicts: [], sensors: { level: 'limited' }, worktreeDigest,
    } as unknown as Omit<Approval, 'digest'>;
    publishApproval(root, { ...body, digest: approvalDigest(body) } as Approval);
}
