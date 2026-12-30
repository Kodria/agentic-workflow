import * as custody from '../../../src/core/audit/custody';
import { cycleStatus } from '../../../src/core/evidence/phase-state';
import fs from 'fs';
import path from 'path';
import { runEvidenceCapture } from '../../../src/commands/evidence';
import { reopenCycle, sealCycle } from '../../../src/core/evidence/approval';
import { finishClose } from '../../../src/core/evidence/finish';
import { finishPhase } from '../../../src/core/evidence/post-qa';
import { finishRetro } from '../../../src/core/ledger/retro';
import { importPackage, previewPackage, externalVersion } from '../../../src/core/evidence/external-plan';
import { initJournal, readJournal, writeJournal } from '../../../src/core/journal/store';
import { emptyState } from '../../../src/core/journal/types';
import { fullPlanDigest } from '../../../src/core/plan/identity';
import { accreditReview, makeNativeRepo, runCli, writtenState } from '../../helpers/native-fixture';

import { PLAN, PLAN_FILES } from '../../helpers/capsule-fixture';

const document = { path: 'docs/design.md', text: PLAN_FILES['docs/design.md'] };
const plan = PLAN_FILES[PLAN] + '\n- [ ] work\n';
const pkg = { plan, documents: [document] };

describe('external lifecycle', () => {
    let repo: ReturnType<typeof makeNativeRepo>;
    beforeEach(() => {
        repo = makeNativeRepo({ negotiated: true, branch: 'feature' });
        repo.commit({ 'src/dep.ts': PLAN_FILES['src/dep.ts'], 'docs/history/unrelated-history.md': 'unrelated history\n' }, 'feat: dependency');
        const counter = path.join(repo.home, 'launches');
        const probe = `require('fs').appendFileSync(${JSON.stringify(counter)},'x')`;
        fs.writeFileSync(path.join(repo.root, 'probe.js'), probe);
        fs.writeFileSync(path.join(repo.root, 'package.json'), JSON.stringify({ scripts: { test: 'node probe.js' } }));
        fs.mkdirSync(path.join(repo.root, '.awm'), { recursive: true });
        fs.writeFileSync(path.join(repo.root, '.awm/sensors.json'), JSON.stringify({ schemaVersion: 3, mode: 'project-sensors',
            sensors: { unit: { source: 'project', enabled: true, fast: true, formatter: 'exit-code',
                command: { executable: 'node', resolution: 'path', args: ['probe.js'] } } } }));
        repo.git('add', '-f', '.awm/sensors.json', 'probe.js', 'package.json');
        repo.git('commit', '-qm', 'feat: totals');
    });
    afterEach(() => repo.cleanup());

    function prepare() {
        const { root, runId } = repo;
        const ext = importPackage(root, runId, 'helix:p@1', previewPackage(pkg).bundleDigest, pkg);
        expect(runCli(['sensors', 'run'], root).status).toBe(0);
        for (const role of ['fidelity', 'quality-lens']) accreditReview(root, runId, { role, planRef: ext.planPath });
        return ext;
    }

    it('counts earlier slice pairs as history but requires a current final pair', () => {
        const { root, runId } = repo;
        const ext = importPackage(root, runId, 'example', previewPackage(pkg).bundleDigest, pkg);
        for (const scope of ['S1', 'S2']) {
            repo.commit({[scope + '.ts']: 'export const n = 1;'}, 'feat: ' + scope);
            for (const role of ['specification', 'code-quality']) accreditReview(root, runId, { role, scope, phase: 'build', planRef: ext.planPath });
        }
        expect(cycleStatus(root, runId).next).toBe('qa');
        repo.commit({'S2.ts': 'export const n = 2;'}, 'fix: pending review');
        expect(cycleStatus(root, runId).next).toBe('execution');
    });

    it('resumes branch QA after a correction without repeating the last slice', () => {
        const { root, runId } = repo;
        const {planPath: planRef} = importPackage(root, runId, 'example', previewPackage(pkg).bundleDigest, pkg);
        for (const scope of ['S1', 'S2']) {
            repo.commit({[scope + '.ts']: 'export const n = 1;'}, 'feat: ' + scope);
            for (const role of ['specification', 'code-quality']) accreditReview(root, runId, { role, scope, phase: 'build', planRef });
        }
        accreditReview(root, runId, {role: 'fidelity', planRef});
        accreditReview(root, runId, {role: 'quality-lens', planRef, result: 'changes-requested'});
        expect(cycleStatus(root, runId).next).toBe('qa');
        repo.commit({'S2.ts': 'export const n = 2;'}, 'fix: QA finding');
        expect(cycleStatus(root, runId).next).toBe('qa');
        expect(runCli(['sensors', 'run'], root).status).toBe(0);
        expect(sealCycle(root, runId).status).toBe('rejected');
        for (const role of ['fidelity', 'quality-lens']) accreditReview(root, runId, {role, round: 2, planRef});
        expect(cycleStatus(root, runId).next).toBe('qa');
        expect(sealCycle(root, runId).status).toBe('sealed');
    }, 60000);

    it('publishes the descriptor only after recording the binding and allows retry', () => {
        const { root, runId } = repo;
        const bind = () => importPackage(root, runId, 'example', previewPackage(pkg).bundleDigest, pkg);
        const broken = jest.spyOn(custody, 'write').mockImplementationOnce(() => { throw new Error('interrupted'); });
        try { expect(bind).toThrow('interrupted'); } finally { broken.mockRestore(); }
        expect(() => cycleStatus(root, runId)).toThrow();
        bind();
        expect(cycleStatus(root, runId).next).toBe('execution');
    });

    it('ignores completed journals from an earlier cycle without inheriting their plan', () => {
        const {root, runId} = repo;
        initJournal(root, 'feature');
        const journal = readJournal(root, 'feature').state!;
        journal.schema = 2;
        journal.cycle.status = 'COMPLETE';
        journal.cycle.completedAt = journal.cycle.startedAt;
        journal.planBinding = {path: PLAN, digest: fullPlanDigest(plan), executionDigest: '0'.repeat(64),
            executionIdentitySchema: 'awm-plan-execution/v1', executionMode: 'desatendido', boundAt: journal.cycle.startedAt, schema: 'compact-slices/v1'};
        writeJournal(root, 'feature', journal);
        expect(cycleStatus(root, runId)).toMatchObject({planKind:'none', planPath:null});
    });

    it('reconciles slice reviews, resumes each phase read-only and projects captures without launching quality processes', () => {
        const { root, runId } = repo;
        const { planPath, bundleDigest, alias } = prepare();
        const progress = (next: string, completed: string[]) => {
            const before = writtenState(root, root);
            const result = runCli(['cycle', 'resume', '--status-only', '--run', runId], root, undefined, { CODEX_THREAD_ID: 'another-session' });
            expect(result.stderr).toBe('');
            expect(JSON.parse(result.stdout)).toMatchObject({ runId, generation: expect.any(Number), state: next === 'done' ? 'closed' : 'bound',
                planKind: 'external', planPath, bundleDigest, next, completed });
            expect(writtenState(root, root)).toBe(before);
        };
        progress('execution', []);
        expect(runEvidenceCapture(root, planPath, { repositoryIdentity: 'fixture' })).toMatchObject({ code: 2, error: expect.stringMatching(/journal/) });
        for (const scope of ['S1', 'S2']) {
            for (const role of ['specification', 'code-quality']) accreditReview(root, runId, { role, scope, phase: 'build', planRef: planPath });
        }
        progress('qa', []);
        expect(sealCycle(root, runId)).toMatchObject({ status: 'sealed', approval: { plan: { ref: planPath, bundleDigest, alias } } });
        const count = fs.readFileSync(path.join(repo.home, 'launches'), 'utf8');
        expect(count.length).toBeGreaterThan(0);
        const journal = emptyState('feature');
        journal.schema = 2;
        journal.planBinding = { path: planPath, digest: fullPlanDigest(plan), executionDigest: externalVersion(plan, bundleDigest),
            executionIdentitySchema: 'awm-plan-execution/v1', executionMode: 'desatendido', boundAt: journal.cycle.startedAt, schema: 'compact-slices/v1' };
        journal.cycle.status = 'COMPLETE';
        journal.cycle.completedAt = journal.cycle.startedAt;
        const capture = () => runEvidenceCapture(root, planPath, { repositoryIdentity: 'fixture', journal, ledger: [] });
        const readCapture = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8')).plan.state;
        let index = 0;
        function projected(expected: string) {
            journal.cycle.startedAt = journal.cycle.completedAt = new Date(++index * 1000).toISOString();
            const saved = capture();
            expect(saved).toMatchObject({ code: 0 });
            const file = path.join(root, '.awm/evidence/cycles', saved.stdout.trim() + '.json');
            expect(readCapture(file)).toBe(expected);
            return file;
        }
        progress('docs', ['qa']);
        const first = projected('retro_pending');
        expect(finishRetro(root, runId).status).toBe('rejected');
        expect(finishClose(root, runId).status).toBe('rejected');
        for (let n = 0; n < 2; n++) expect(finishPhase(root, runId, 'docs').status).toBe('applied');
        progress('retro', ['qa', 'docs']);
        projected('retro_pending');
        expect(finishClose(root, runId).status).toBe('rejected');
        for (let n = 0; n < 2; n++) expect(finishRetro(root, runId).status).toBe('applied');
        progress('close', ['qa', 'docs', 'retro']);
        projected('executed');
        expect(readCapture(first)).toBe('retro_pending');
        expect(finishClose(root, runId).status).toBe('applied');
        repo.git('add', '-f', '--', 'docs/awm/audit/' + runId + '.jsonl');
        repo.git('commit', '-qm', 'chore: audit');
        expect(finishClose(root, runId).status).toBe('applied');
        progress('done', ['qa', 'docs', 'retro', 'close']);
        projected('executed');
        fs.writeFileSync(path.join(root, 'local.md'), '# Other plan\n<!-- awm-qa-complete -->\n');
        journal.cycle.startedAt = journal.cycle.completedAt = new Date(++index * 1000).toISOString();
        expect(runEvidenceCapture(root, 'local.md', { repositoryIdentity: 'fixture', journal, ledger: [] }).code).toBe(2);
        journal.cycle.status = 'BLOCKED';
        projected('blocked');
        journal.planBinding.executionDigest = '0'.repeat(64);
        expect(capture().code).toBe(2);
        expect(fs.readFileSync(path.join(root, planPath), 'utf8')).toBe(plan);
        expect(repo.git('ls-files', '.awm/evidence', document.path)).toBe('');
        expect(fs.readFileSync(path.join(repo.home, 'launches'), 'utf8')).toBe(count);
    }, 90000);

    it('refuses a contradictory active journal even when --plan is omitted', () => {
        const { root, runId } = repo;
        const ext = prepare();
        initJournal(root, 'feature');
        const journal = readJournal(root, 'feature').state!;
        journal.schema = 2;
        journal.planBinding = { path: ext.planPath, digest: fullPlanDigest(plan), executionDigest: '0'.repeat(64),
            executionIdentitySchema: 'awm-plan-execution/v1', executionMode: 'desatendido', boundAt: journal.cycle.startedAt, schema: 'compact-slices/v1' };
        writeJournal(root, 'feature', journal);
        expect(sealCycle(root, runId)).toMatchObject({ status: 'rejected', reasons: expect.arrayContaining(['plan-mismatch']) });
        expect(runCli(['cycle', 'resume', '--status-only', '--run', runId], root).status).not.toBe(0);
    }, 60000);

    it('rejects changed bytes before seal, invalidates progress on reopen and fails closed on lost seal', () => {
        const { root, runId } = repo;
        const ext = prepare();
        const source = path.join(root, ext.documents.get(document.path)!.path);
        fs.appendFileSync(source, ' ');
        expect(sealCycle(root, runId)).toMatchObject({ status: 'rejected' });
        fs.writeFileSync(source, document.text);
        expect(sealCycle(root, runId, { plan: ext.planPath }).status).toBe('sealed');
        expect(finishPhase(root, runId, 'docs').status).toBe('applied');
        reopenCycle(root, runId);
        expect(sealCycle(root, runId).status).toBe('sealed');
        expect(finishRetro(root, runId).status).toBe('rejected');
        fs.appendFileSync(source, ' ');
        expect(finishPhase(root, runId, 'docs').status).toBe('rejected');
        fs.writeFileSync(source, document.text);
        fs.unlinkSync(path.join(root, path.dirname(ext.planPath), 'approval.json'));
        expect(runCli(['cycle', 'resume', '--status-only', '--run', runId], root).status).not.toBe(0);
    }, 60000);
});
