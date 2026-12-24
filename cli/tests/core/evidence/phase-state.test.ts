import fs from 'fs';
import path from 'path';
import { bindRun, openRun } from '../../../src/core/audit/binding';
import { readPhaseState } from '../../../src/core/evidence/phase-state';
import { makeAuditRepo, openOptions, type AuditRepo } from '../../helpers/audit-fixture';
import { bad, posixOnly } from '../changes/helpers';

const OLD = '11111111-1111-4111-8111-111111111111';
const QA = '<!-- awm-qa-complete: 2026-12-24 -->';
const PROTOCOL = '<!-- AWM:PROTOCOL quality-evidence/v1 -->';

describe('cycle freeze reader (design 6.2)', () => {
    let repo: AuditRepo;
    beforeEach(() => { repo = makeAuditRepo(); });
    afterEach(() => { repo.cleanup(); });

    const directory = (runId = OLD) => path.join(repo.root, '.awm', 'evidence', 'cycles', runId);
    const write = (name: string, content: string, runId = OLD) => {
        fs.mkdirSync(directory(runId), { recursive: true });
        fs.writeFileSync(path.join(directory(runId), name), content);
    };
    const state = (name: string, runId = OLD) => write('state.json', JSON.stringify({ schema: 'awm-phase-state/v1', runId, state: name }), runId);
    const phase = () => readPhaseState(repo.root);
    const plan = (...lines: string[]) => ['# Plan', ...lines, ''].join('\n');

    it('an ordinary repository, or a cycle still active, is not frozen', () => {
        expect(phase()).toEqual({ frozen: false });
        state('active');
        expect(phase()).toEqual({ frozen: false });
    });

    it.each(['sealing', 'sealed', 'closed'] as const)('a %s cycle is frozen', (name) => {
        state(name);
        expect(phase()).toEqual({ frozen: true, state: name });
    });

    it('a new explicit run does not inherit the silence of a closed one, but never lifts a seal', () => {
        state('closed');
        const { runId } = openRun(repo.root, openOptions());
        bindRun(repo.root, runId, '.');
        expect(phase()).toEqual({ frozen: false });
        state('sealed', runId);
        expect(phase()).toEqual({ frozen: true, state: 'sealed' });
    });

    it.each([
        ['unreadable state', () => write('state.json', '{')],
        ['an unknown state', () => state('reopened')],
        ['a state of another run', () => write('state.json', JSON.stringify({ schema: 'awm-phase-state/v1', runId: 'other', state: 'active' }))],
        ['an approval with no state', () => write('approval.json', '{}')],
        ['an approval while still active', () => { state('active'); write('approval.json', '{}'); }],
        ['a state that is a directory', () => fs.mkdirSync(path.join(directory(), 'state.json'), { recursive: true })],
    ])('%s is recovery', (_name, damage) => {
        damage();
        expect(phase()).toEqual({ frozen: true, state: 'recovery' });
    });

    posixOnly('a linked cycle directory is recovery, not followed', () => {
        fs.mkdirSync(path.dirname(directory()), { recursive: true });
        fs.symlinkSync(repo.home, directory());
        expect(phase()).toEqual({ frozen: true, state: 'recovery' });
    });

    describe('a plan marked complete with no state record', () => {
        beforeEach(() => {
            repo.commit({ 'docs/plans/old-plan.md': plan('work', QA) }, 'docs: an earlier cycle');
            repo.git('checkout', '-q', '-b', 'feat/next');
        });

        it('completed on an earlier cycle does not silence this one, even when its text is edited', () => {
            expect(phase()).toEqual({ frozen: false });
            fs.writeFileSync(path.join(repo.root, 'docs/plans/old-plan.md'), plan('work, reworded', QA));
            expect(phase()).toEqual({ frozen: false });
        });

        it.each([
            ['uncommitted', () => fs.writeFileSync(path.join(repo.root, 'docs/plans/new-plan.md'), plan(QA))],
            ['committed on this branch', () => { repo.commit({ 'docs/plans/new-plan.md': plan(QA) }, 'docs: qa'); }],
        ])('completed by this cycle (%s) is legacy-complete', (_name, complete) => {
            complete();
            expect(phase()).toEqual({ frozen: true, state: 'legacy-complete' });
        });

        it('that declares the new protocol has lost its seal', () => {
            repo.commit({ 'docs/plans/new-plan.md': plan(PROTOCOL, QA) }, 'docs: qa');
            expect(phase()).toEqual({ frozen: true, state: 'recovery' });
        });

        it('only quoting the marker inside a fence is not complete', () => {
            fs.writeFileSync(path.join(repo.root, 'docs/plans/new-plan.md'), plan('```markdown', QA, '```'));
            expect(phase()).toEqual({ frozen: false });
        });
    });

    it('works outside a repository and rejects a non-directory argument', () => {
        expect(readPhaseState(repo.home)).toEqual({ frozen: false });
        expect(() => readPhaseState(bad(''))).toThrow(/directory/);
    });
});
