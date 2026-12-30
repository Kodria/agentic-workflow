import { operationOf } from '../audit/events';
import path from 'path';
import { assertBranch, assertCustody, checkoutAt, lockedRun, write } from '../audit/custody';
import { AuditError, sha256 } from '../audit/schema';
import { leafStat, publishExclusive, readBounded, safeDirectory } from '../audit/store';
import { currentBranch } from '../changes/git';
import { readJournal } from '../journal/store';
import { validateExternalSnapshot } from '../plan/validate';
import { cycleDir, readPhaseName } from './approval-record';
import { listRecords, recordDir } from './dispatch-record';
import { assertPair } from './protocol';
import { descriptor, ensure, packageOf, type ExternalPlan } from './external-snapshot';
export * from './external-snapshot';

export function previewPackage(input: unknown) {
    const ext = packageOf(input, 'preview', 'preview');
    ensure(validateExternalSnapshot(process.cwd(), ext, true).state === 'valid');
    return {bundleDigest: ext.bundleDigest, documents: [...ext.documents].map(([name, doc]) => ({path: name, digest: doc.digest}))};
}

function publish(file: string, text: string): void {
    const bytes = Buffer.from(text);
    if (publishExclusive(file, bytes, 0o600) === 'exists') ensure(leafStat(file)?.nlink === 1n && readBounded(file, bytes.length)?.equals(bytes));
}

export function importPackage(cwd: string, runId: string, alias: string, digest: string, input: unknown): ExternalPlan {
    const checkout = checkoutAt(cwd);
    const root = checkout.root.path;
    const ext = packageOf(input, runId, alias);
    if (digest !== ext.bundleDigest) throw new AuditError('invalid-state',
        `expected ${/^[0-9a-f]{64}$/.test(digest) ? digest : 'a SHA-256 digest'}, computed ${ext.bundleDigest}`);
    assertPair(root, runId);
    return lockedRun(checkout, runId, ({ directory, owner }, held) => {
        assertCustody(owner, checkout);
        assertBranch(root, owner.branch);
        ensure(owner.state === 'bound' && owner.pair);
        const phase = readPhaseName(root, runId);
        ensure(!phase || phase === 'active');
        const dispatches = recordDir(checkout, runId, false);
        ensure(!dispatches || !listRecords(dispatches, runId).length);
        const report = validateExternalSnapshot(root, ext);
        ensure(report.state === 'valid');
        const branch = currentBranch(root);
        const journal = branch && readJournal(root, branch);
        if (journal) {
            ensure(!journal.corrupt);
            if (journal.state && journal.state.cycle.status !== 'COMPLETE') {
                const binding = journal.state.planBinding;
                ensure(binding?.path === ext.planPath && binding.digest === report.planDigest && binding.executionDigest === report.executionDigest);
            }
        }
        const dir = cycleDir(root, runId, true)!;
        const meta = descriptor(root, ext);
        held();
        publish(path.join(directory, 'external-binding'), sha256(meta));
        publish(path.join(dir, 'external-plan.md'), ext.plan);
        const sources = safeDirectory(dir, ['external-sources'], true)!;
        for (const doc of ext.documents.values()) publish(path.join(sources, doc.digest), doc.text);
        held();
        write(directory, owner, 'cli', [{type:'plan.bound', producer:'cli', operationId: operationOf('import-plan', sha256(meta)),
            data: {planRef: ext.planRef, planDigest: 'sha256:' + digest}}], held);
        // Commit point: a partially written package must stay unusable until its audit binding exists.
        held();
        publish(path.join(dir, 'external-plan.json'), meta);
        return ext;
    });
}
