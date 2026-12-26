// S6/S9 (QA-05, VAL-03): the seal certifies from the QA base of the run, so that is the diff a branch review is handed.
import fs from 'fs';
import path from 'path';
import { buildCapsule } from '../../../src/core/evidence/capsule';
import { field, makeCapsuleRepo, PLAN, type CapsuleRepo } from '../../helpers/capsule-fixture';

let repo: CapsuleRepo;
afterEach(() => { repo.cleanup(); });

it('never replaces the diff of a branch QA review with one from another base', () => {
    repo = makeCapsuleRepo({ files: { 'README.md': 'shipped\n' } });
    const earlier = repo.git('rev-parse', `${repo.base}~1`);
    repo.git('checkout', '-q', '-b', 'feat/next');
    // Against an earlier base the revert and the deletion vanish from the diff; only the extra change is left to see.
    repo.write('README.md', 'x');
    fs.rmSync(path.join(repo.root, 'src', 'consumer.ts'));
    repo.write('src/feature.ts', 'export const feature = 2;\n');
    repo.git('add', '-A', '--', 'README.md', 'src');
    repo.git('commit', '-q', '-m', 'feat: revert, delete and change');
    const later = repo.git('rev-parse', 'HEAD');
    const capsule = (role: string, base?: string) =>
        buildCapsule(repo.root, repo.runId, { role, branch: true, plan: PLAN, context: [], ...(base === undefined ? {} : { base }) }).capsule;

    for (const role of ['fidelity', 'quality-lens']) {
        for (const other of [earlier, later]) expect(() => capsule(role, other)).toThrow(`--base: a branch review reads from the QA base of the run, ${repo.base}`);
        for (const view of [capsule(role), capsule(role, repo.base)]) {
            expect(field(view, 'surfaces').split('\n').map((line) => line.trim()).filter(Boolean)).toEqual(['README.md', 'src/consumer.ts', 'src/feature.ts']);
            expect(field(view, 'evidence')).toContain(`base: ${repo.base}`);
        }
    }
    // A slice still starts where the controller says, earlier than the run included.
    const slice = buildCapsule(repo.root, repo.runId, { role: 'code-quality', slice: 'S1', plan: PLAN, context: [], base: earlier }).capsule;
    expect(field(slice, 'evidence')).toContain(`base: ${earlier}`);
});
