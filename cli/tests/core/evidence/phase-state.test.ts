import fs from 'fs';
import path from 'path';
import { appendRunEvents, bindRun, closeRun, openRun } from '../../../src/core/audit/binding';
import { writeApproval } from '../../helpers/approval-fixture';
import { launchBlock, readPhaseState } from '../../../src/core/evidence/phase-state';
import * as planMarkers from '../../../src/core/evidence/plan-markers';
import * as disk from '../../../src/core/changes/disk';
import { makeAuditRepo, openOptions, type AuditRepo } from '../../helpers/audit-fixture';
import { bad, posixOnly, spyOnGit } from '../changes/helpers';
import { runCli } from '../../helpers/native-fixture';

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
    ])('%s is recovery, naming what could not be read and what to do', (_name, damage) => {
        damage();
        const reading = phase() as { remedy?: string };
        expect(reading).toMatchObject({ frozen: true, state: 'recovery' });
        expect(reading.remedy).toMatch(new RegExp(`^\\.awm/evidence/cycles/${OLD}: [^/]+; .*without deleting it.*awm cycle reopen --run ${OLD}`));
        expect(reading.remedy).not.toMatch(/remove|<id>/);
        expect(reading.remedy).not.toContain(repo.root);
    });

    // A project may keep `.awm` elsewhere: a link with no cycle behind it holds nothing.
    const linked = (at: string): void => {
        const target = fs.mkdtempSync(path.join(repo.home, 'elsewhere-'));
        fs.mkdirSync(path.dirname(path.join(repo.root, at)), { recursive: true });
        fs.symlinkSync(target, path.join(repo.root, at), 'junction');
    };

    it.each(['.awm', '.awm/evidence', '.awm/evidence/cycles'])('a linked %s with no cycle behind it does not freeze', (at) => {
        linked(at);
        expect(phase()).toEqual({ frozen: false });
    });

    it.each(['.awm', '.awm/evidence'])('a linked %s with a cycle behind it is recovery, naming the link', (at) => {
        linked(at);
        state('sealed');
        const reading = phase() as { remedy?: string };
        expect(reading).toMatchObject({ frozen: true, state: 'recovery' });
        expect(reading.remedy).toMatch(/^\.awm\/evidence\/cycles: .*link.*; .*without deleting it/);
        expect(reading.remedy).not.toMatch(/remove|<id>/);
    });

    // The reservation is what cannot be read: advising anything about the local seals would lose them and keep the damage.
    it('names the damaged reservation itself, with its run, and never the seal state', () => {
        const reservation = path.join(repo.root, '.git', 'awm', 'cycles', OLD);
        fs.mkdirSync(reservation, { recursive: true });
        fs.writeFileSync(path.join(reservation, 'owner.json'), '{');
        fs.mkdirSync(path.join(repo.root, 'docs', 'plans'), { recursive: true });
        fs.writeFileSync(path.join(repo.root, 'docs', 'plans', 'x.md'), plan(PROTOCOL, QA));

        const reading = phase() as { remedy?: string };

        expect(reading).toMatchObject({ frozen: true, state: 'recovery' });
        expect(reading.remedy!.startsWith(`<git-common-dir>/awm/cycles/${OLD}/owner.json: `)).toBe(true);
        expect(reading.remedy).toContain(`move <git-common-dir>/awm/cycles/${OLD} aside`);
        expect(reading.remedy).not.toMatch(/remove|delete|\.awm\/evidence|<id>/);
        expect(reading.remedy).not.toContain(repo.root);
    });

    it('a failure no path can be given for does not advise removing anything', () => {
        fs.mkdirSync(path.join(repo.root, 'docs', 'plans'), { recursive: true });
        fs.writeFileSync(path.join(repo.root, 'docs', 'plans', 'x.md'), plan(QA));
        jest.spyOn(planMarkers, 'markersIn').mockImplementation(() => { throw new Error('boom'); });
        try {
            const reading = phase() as { remedy?: string };
            expect(reading).toMatchObject({ frozen: true, state: 'recovery' });
            expect(reading.remedy).toContain('keep `.awm/evidence`');
            expect(reading.remedy).not.toMatch(/remove that|<id>/);
        } finally { jest.restoreAllMocks(); }
    });

    it('sensors run through a linked `.awm/evidence` leave their receipt, and a damaged cycle state says what to repair', () => {
        linked('.awm/evidence');
        fs.writeFileSync(path.join(repo.root, '.awm', 'sensors.json'), JSON.stringify({ schemaVersion: 3, mode: 'project-sensors', sensors: {
            unit: { source: 'project', enabled: true, fast: true, formatter: 'exit-code', command: { executable: 'node', resolution: 'path', args: ['-e', 'process.exit(0)'] } },
        } }));
        fs.writeFileSync(path.join(repo.root, '.gitignore'), '.awm/*\n');
        repo.git('add', '.gitignore'); repo.git('commit', '-q', '-m', 'ignore');

        const run = runCli(['sensors', 'run'], repo.root);

        expect(JSON.parse(run.stdout)).toMatchObject({ overall: 'pass' });
        expect(fs.existsSync(path.join(repo.root, '.awm', 'sensors', 'runs', `${repo.git('rev-parse', 'HEAD')}.json`))).toBe(true);

        write('state.json', '{');
        const skipped = JSON.parse(runCli(['sensors', 'run'], repo.root).stdout);
        expect(skipped).toMatchObject({ overall: 'skipped', reason: 'quality-cycle-recovery' });
        expect(skipped.remedy).toContain('.awm/evidence/cycles');
    });

    posixOnly('a linked cycle directory is recovery, not followed', () => {
        fs.mkdirSync(path.dirname(directory()), { recursive: true });
        fs.symlinkSync(repo.home, directory());
        expect(phase()).toMatchObject({ frozen: true, state: 'recovery' });
    });

    const mark = (file: string, ...lines: string[]) => {
        fs.mkdirSync(path.join(repo.root, 'docs', 'plans'), { recursive: true });
        fs.writeFileSync(path.join(repo.root, file), plan(...lines));
    };
    const commitAll = (message: string) => { repo.git('add', '-A'); repo.git('commit', '-q', '-m', message); };
    /** An explicit execution of this checkout, naming `planRef` when given (the plan has to exist by then). */
    const execute = (planRef?: string): string => {
        const { runId } = openRun(repo.root, openOptions());
        bindRun(repo.root, runId, '.');
        if (planRef !== undefined) {
            if (!fs.existsSync(path.join(repo.root, planRef))) mark(planRef, 'work');
            appendRunEvents(repo.root, runId, 'cli', [{ type: 'plan.bound', producer: 'cli', operationId: 'plan', data: { planRef } }]);
        }
        return runId;
    };
    const RECOVERY = { frozen: true, state: 'recovery' };
    /** Recovery from an uncommitted mark alone: nothing ties it to a quality cycle. */
    const UNPROVEN = { ...RECOVERY, unproven: true };
    const NEW = 'docs/plans/new-plan.md';

    describe('a plan marked complete with no state record and no run', () => {
        beforeEach(() => {
            repo.commit({ 'docs/plans/old-plan.md': plan('work', QA) }, 'docs: an earlier cycle');
            repo.git('checkout', '-q', '-b', 'feat/next');
        });

        it('completed on an earlier cycle does not silence this one, even when its text is edited', () => {
            expect(phase()).toEqual({ frozen: false });
            mark('docs/plans/old-plan.md', 'work, reworded', QA);
            expect(phase()).toEqual({ frozen: false });
        });

        it('committed on this branch is legacy-complete', () => {
            mark(NEW, QA);
            commitAll('docs: qa');
            expect(phase()).toEqual({ frozen: true, state: 'legacy-complete' });
        });

        it('present in no commit has no proven provenance', () => {
            mark(NEW, QA);
            expect(phase()).toEqual(UNPROVEN);
        });

        // A fresh clone or a CI checkout of a sealed branch: nothing here can tell whether the seal was lost.
        it('that declares the new protocol, where no cycle was ever held, leaves explicit verification possible', () => {
            mark(NEW, PROTOCOL, QA);
            commitAll('docs: qa');
            expect(phase()).toEqual(UNPROVEN);
            expect(launchBlock(repo.root)).toBeNull();
        });

        it.each([
            ['an emptied cycle directory', () => fs.mkdirSync(path.join(repo.root, '.awm', 'evidence', 'cycles'), { recursive: true })],
            ['a cycle directory that lost its records', () => fs.mkdirSync(directory(), { recursive: true })],
            ['only the reservation of a closed run', () => {
                closeRun(repo.root, execute());
                fs.rmSync(path.join(repo.root, '.awm', 'evidence'), { recursive: true, force: true });
            }],
        ])('that declares the new protocol has lost its seal where %s remains', (_name, leave) => {
            leave();
            mark(NEW, PROTOCOL, QA);
            commitAll('docs: qa');
            expect(phase()).toEqual(RECOVERY);
            expect(launchBlock(repo.root)).toBe('recovery');
        });

        it('only quoting the marker inside a fence is not complete', () => {
            mark(NEW, '```markdown', QA, '```');
            expect(phase()).toEqual({ frozen: false });
        });
    });

    describe('under an open run', () => {
        beforeEach(() => { repo.git('checkout', '-q', '-b', 'feat/next'); });

        it.each([['naming the plan', NEW], ['naming no plan', undefined]])('%s, a marker of this cycle with no seal is recovery, committed or not', (_name, planRef) => {
            execute(planRef);
            expect(phase()).toEqual({ frozen: false });
            mark(NEW, QA);
            expect(phase()).toEqual(RECOVERY);
            commitAll('docs: qa');
            expect(phase()).toEqual(RECOVERY);
        });

        it.each([['naming another plan', 'docs/plans/next-plan.md'], ['naming no plan', undefined]])('a later execution %s does not inherit the silence', (_name, planRef) => {
            const earlier = execute(NEW);
            mark(NEW, QA);
            commitAll('docs: qa');
            expect(phase()).toEqual(RECOVERY);

            closeRun(repo.root, earlier);
            execute(planRef);
            expect(phase()).toEqual({ frozen: false });
        });

        it('a later execution of a plan whose earlier cycle closed starts unfrozen', () => {
            const earlier = execute(NEW);
            mark(NEW, PROTOCOL, QA);
            commitAll('docs: qa');
            state('closed', earlier);
            closeRun(repo.root, earlier);
            expect(phase()).toEqual({ frozen: true, state: 'closed' });

            execute(NEW);
            expect(phase()).toEqual({ frozen: false });
        });

        it('a run opened but never bound does not lift what the bound one freezes', () => {
            execute(NEW);
            mark(NEW, QA);
            commitAll('docs: qa');
            openRun(repo.root, openOptions());
            expect(phase()).toEqual(RECOVERY);
        });

        it('an audit file that is not in the checkout does not decide the state by itself', () => {
            const runId = execute(NEW);
            fs.rmSync(path.join(repo.root, 'docs', 'awm', 'audit', `${runId}.jsonl`));
            expect(phase()).toEqual({ frozen: false });
            mark(NEW, QA);
            expect(phase()).toEqual(RECOVERY);
        });

        it('an unrelated closed cycle does not stand for the seal of this plan', () => {
            state('closed');
            execute(NEW);
            mark(NEW, PROTOCOL, QA);
            commitAll('docs: qa');
            expect(phase()).toEqual(RECOVERY);
        });
    });

    it('an unrelated closed cycle does not hide a lost seal when no run is open', () => {
        repo.git('checkout', '-q', '-b', 'feat/next');
        state('closed');
        mark(NEW, PROTOCOL, QA);
        commitAll('docs: qa');
        expect(phase()).toEqual(RECOVERY);
    });

    it('is recovery when git cannot list what the branch changed', () => {
        repo.git('checkout', '-q', '-b', 'feat/next');
        mark(NEW, QA);
        commitAll('docs: qa');
        fs.writeFileSync(path.join(repo.root, '.git', 'index'), 'not an index');
        expect(phase()).toMatchObject(RECOVERY);
    });

    it('finds a marked plan however many unmarked plans sort before it', () => {
        repo.git('checkout', '-q', '-b', 'feat/next');
        for (let index = 0; index < 64; index++) mark(`docs/plans/a-${String(index).padStart(2, '0')}.md`, 'work');
        mark('docs/plans/z-marked.md', QA);
        expect(phase()).toEqual(UNPROVEN);
    });

    it('stays frozen on the base branch after the marker is committed while a run names the plan', () => {
        execute(NEW);
        mark(NEW, QA);
        commitAll('docs: qa');
        expect(phase()).toEqual(RECOVERY);
    });

    it('a marker committed straight to the base branch, with no run or state, is the documented limit', () => {
        mark(NEW, QA);
        commitAll('docs: qa');
        expect(phase()).toEqual({ frozen: false });
    });

    // S9: gaps of the basic reader.
    it.each(['sealed', 'sealing'] as const)('a %s run that was never closed does not silence work on another branch', (name) => {
        repo.git('checkout', '-q', '-b', 'feat/first');
        const earlier = execute(NEW);
        state(name, earlier);
        expect(phase()).toEqual({ frozen: true, state: name });

        repo.git('checkout', '-q', '-b', 'feat/unrelated');
        expect(phase()).toEqual({ frozen: false });
        repo.git('checkout', '-q', 'feat/first');
        expect(phase()).toEqual({ frozen: true, state: name });
    });

    it('a completed plan that arrives by merging the base does not freeze a run that names none', () => {
        const base = repo.git('rev-parse', '--abbrev-ref', 'HEAD');
        repo.git('checkout', '-q', '-b', 'feat/next');
        repo.git('commit', '-q', '--allow-empty', '-m', 'work');
        execute();
        repo.git('checkout', '-q', base);
        mark('docs/plans/theirs.md', 'other work', QA);
        repo.git('add', 'docs/plans/theirs.md');
        repo.git('commit', '-q', '-m', 'docs: another cycle');
        repo.git('checkout', '-q', 'feat/next');
        repo.git('merge', '-q', '--no-edit', base);

        expect(phase()).toEqual({ frozen: false });
        mark(NEW, QA);
        expect(phase()).toEqual(RECOVERY);
    });

    it.each(['uncommitted', 'committed'])('moving the bound plan after its QA marker does not lift the freeze (%s)', (how) => {
        repo.git('checkout', '-q', '-b', 'feat/next');
        execute(NEW);
        mark(NEW, QA);
        commitAll('docs: qa');
        fs.renameSync(path.join(repo.root, NEW), path.join(repo.root, 'docs', 'plans', 'moved.md'));
        if (how === 'committed') commitAll('docs: move');

        expect(phase()).toEqual(RECOVERY);
    });

    it('lists each plan directory once however many plans changed', () => {
        repo.git('checkout', '-q', '-b', 'feat/next');
        for (let index = 0; index < 8; index++) mark(`docs/plans/a-${index}.md`, 'work', QA);
        const listed = jest.spyOn(fs, 'readdirSync');
        try {
            expect(phase()).toEqual(UNPROVEN);
            const plans = listed.mock.calls.filter(([target]) => String(target).endsWith(path.join('docs', 'plans')));
            expect(plans.length).toBeLessThanOrEqual(2);
        } finally { listed.mockRestore(); }
    });

    it('a mark with no run, seal or protocol silences the hook but blocks no explicit request', () => {
        repo.git('checkout', '-q', '-b', 'feat/next');
        mark(NEW, 'work', QA);
        expect(phase()).toEqual(UNPROVEN);
        expect(launchBlock(repo.root)).toBeNull();
    });

    // The reader runs after every edit: runs of other work must not each cost a git process.
    describe('its cost does not grow with the runs of other branches', () => {
        const foreign = (name: string, ending: 'closed' | 'sealed'): void => {
            repo.git('checkout', '-q', '-b', name);
            const runId = execute('docs/plans/foreign.md');
            repo.git('add', '-A'); repo.git('commit', '-q', '-m', name);
            closeRun(repo.root, runId);
            state(ending, runId);
            repo.git('checkout', '-q', 'main');
            repo.git('branch', '-q', '-D', name);
        };
        const spawns = (): number => {
            const git = spyOnGit();
            try { phase(); return git.calls.length; } finally { git.restore(); }
        };

        it.each([
            ['nothing marked', 'closed' as const, false], ['a marked plan', 'closed' as const, true], ['seals of deleted branches', 'sealed' as const, false],
        ])('with %s', (_name, ending, marked) => {
            foreign('feat/one', ending);
            if (marked) mark('docs/plans/here.md', QA, PROTOCOL);
            const one = spawns();
            for (const name of ['feat/two', 'feat/three', 'feat/four', 'feat/five']) {
                // The marked plan is this branch's own and stays out of the foreign commits.
                if (marked) fs.rmSync(path.join(repo.root, 'docs', 'plans', 'here.md'));
                foreign(name, ending);
                if (marked) mark('docs/plans/here.md', QA, PROTOCOL);
            }

            expect(spawns()).toBeLessThanOrEqual(one);
        });
    });

    describe('the branch of a sealed run', () => {
        const sealedRun = (worktree = false): string => {
            repo.git('checkout', '-q', '-b', 'feat/sealed');
            repo.git('commit', '-q', '--allow-empty', '-m', 'work');
            const runId = execute();
            writeApproval(repo.root, runId, repo.git('rev-parse', 'HEAD'), undefined, { worktree });
            state('sealed', runId);
            return runId;
        };
        const put = (file: string, content: string): void => fs.writeFileSync(path.join(repo.root, file), content);

        it('keeps its freeze when it is renamed', () => {
            sealedRun();
            repo.git('branch', '-m', 'feat/renamed');
            expect(phase()).toEqual({ frozen: true, state: 'sealed' });
            expect(launchBlock(repo.root)).toBe('sealed');
        });

        it.each([['its local seal', false], ['only its reservation', true]])(
            'still blocks a branch stacked on it that carries the plan it sealed, known by %s', (_name, lost) => {
                repo.git('checkout', '-q', '-b', 'feat/sealed');
                mark(NEW, PROTOCOL, QA);
                commitAll('docs: qa');
                const runId = execute();
                writeApproval(repo.root, runId, repo.git('rev-parse', 'HEAD'), NEW);
                state('sealed', runId);
                appendRunEvents(repo.root, runId, 'cli', [{ type: 'plan.bound', producer: 'cli', operationId: 'plan', data: { planRef: NEW } }]);
                if (lost) fs.rmSync(path.join(repo.root, '.awm', 'evidence'), { recursive: true, force: true });
                repo.git('checkout', '-q', '-b', 'feat/stacked');
                expect(launchBlock(repo.root)).toBe('recovery');
            });

        it('does not freeze new work on a branch cut from it', () => {
            sealedRun(true);
            repo.git('checkout', '-q', '-b', 'feat/other');
            expect(phase()).toEqual({ frozen: true, state: 'sealed' });
            put('new-work.ts', 'export {};\n');
            expect(phase()).toEqual({ frozen: false });
        });

        it('asks git what moved before reading the files of the checkout', () => {
            put('app.ts', 'export const app = 1;\n');
            put('other.ts', 'export const other = 1;\n');
            repo.git('add', 'app.ts', 'other.ts');
            repo.git('commit', '-q', '-m', 'feat: app');
            sealedRun(true);
            repo.git('checkout', '-q', '-b', 'feat/cut');
            const read = jest.spyOn(disk, 'diskState');
            try {
                // A file that was only touched has not changed.
                fs.utimesSync(path.join(repo.root, 'app.ts'), new Date(), new Date());
                expect(phase()).toEqual({ frozen: true, state: 'sealed' });
                expect(read.mock.calls.map((call) => call[1])).not.toContain('other.ts');
                put('app.ts', 'export const app = 2;\n');
                expect(phase()).toEqual({ frozen: false });
            } finally { read.mockRestore(); }
        });

        it.each([
            ['state.json', 'garbage'], ['approval.json', 'garbage'], ['worktree.json', 'garbage'], ['approval.json', null], ['worktree.json', null],
        ])('stays in recovery on a branch cut from a seal whose %s holds %s, and not on an unrelated one', (file, content) => {
            const trunk = repo.git('rev-parse', '--abbrev-ref', 'HEAD');
            const runId = sealedRun(true);
            const damaged = path.join(repo.root, '.awm', 'evidence', 'cycles', runId, file);
            if (content === null) fs.rmSync(damaged);
            else fs.writeFileSync(damaged, content);

            repo.git('checkout', '-q', '-b', 'feat/cut');
            expect(phase()).toMatchObject(RECOVERY);
            expect(launchBlock(repo.root)).toBe('recovery');

            // A branch that carries none of that work is not held by it.
            repo.git('checkout', '-q', '-b', 'feat/unrelated', trunk);
            expect(phase()).toEqual({ frozen: false });
        });

        it('never judges a seal that a nearer one has replaced', () => {
            // The older seal has no manifest left: judging it would end in recovery.
            const older = sealedRun();
            closeRun(repo.root, older);
            state('closed', older);
            repo.git('commit', '-q', '--allow-empty', '-m', 'more work');
            const runId = execute();
            writeApproval(repo.root, runId, repo.git('rev-parse', 'HEAD'), undefined, { worktree: true });
            state('sealed', runId);
            repo.git('checkout', '-q', '-b', 'feat/cut');

            expect(phase()).toEqual({ frozen: true, state: 'sealed' });
            put('new-work.ts', 'export {};\n');
            expect(phase()).toEqual({ frozen: false });
        });

        it.each(['merge', 'squash'])('does not freeze the base once it arrived by %s and the branch is gone', (how) => {
            const base = repo.git('rev-parse', '--abbrev-ref', 'HEAD');
            sealedRun();
            repo.git('checkout', '-q', base);
            if (how === 'merge') repo.git('merge', '-q', '--no-ff', '-m', 'merge', 'feat/sealed');
            else repo.git('commit', '-q', '--allow-empty', '-m', 'squashed');
            repo.git('branch', '-q', '-D', 'feat/sealed');
            expect(phase()).toEqual({ frozen: false });
            repo.git('checkout', '-q', '-b', 'feat/after');
            expect(phase()).toEqual({ frozen: false });
        });
    });

    it('works outside a repository and rejects a non-directory argument', () => {
        expect(readPhaseState(repo.home)).toEqual({ frozen: false });
        expect(() => readPhaseState(bad(''))).toThrow(/directory/);
    });
});
