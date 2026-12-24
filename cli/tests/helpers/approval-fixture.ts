import { approvalDigest, publishApproval, type Approval } from '../../src/core/evidence/approval-record';

/** The minimum of a published seal that the freeze reader consults: which commit and plan it sealed. */
export function writeApproval(root: string, runId: string, commit: string, planRef?: string): void {
    const body = {
        schema: 'awm-approval/v1', protocol: 'quality-evidence/v1', runId, level: 'limited', commit, plan: planRef === undefined ? null : { ref: planRef }, verdicts: [], sensors: { level: 'limited' },
    } as unknown as Omit<Approval, 'digest'>;
    publishApproval(root, { ...body, digest: approvalDigest(body) } as Approval);
}
