// `awm cycle abandon`: releases the checkout of an unsealed run without ever certifying its work.
import fs from 'fs';
import path from 'path';
import { runChangeNew, runChangeValidate } from '../../../src/commands/change';
import type { CommandResult } from '../../../src/core/command-result';
import { sealCycle } from '../../../src/core/evidence/approval';
import { branchCycle } from '../../../src/core/evidence/finish';
import { launchHold, readPhaseState } from '../../../src/core/evidence/phase-state';
import { openOptions, auditLines, commonCycleDir } from '../../helpers/audit-fixture';
import { accreditReviews, installRegistry, makeNativeRepo, makeSealedRepo, openCycle, runCli, type NativeRepo } from '../../helpers/native-fixture';
import { bindRun, openRun } from '../../../src/core/audit/binding';

let repo: NativeRepo;
afterEach(() => { repo.cleanup(); });

const make = (options: Parameters<typeof makeNativeRepo>[0] = {}): NativeRepo => (repo = makeNativeRepo({ negotiated: true, ...options }));

const abandon = (cwd: string, ...args: string[]) => {
    const result = runCli(['cycle', 'abandon', ...args], cwd);
    return { status: result.status, stderr: result.stderr, body: result.stdout.trim() === '' ? {} : JSON.parse(result.stdout) as Record<string, any> };
};
const dropped = (cwd = repo.root, runId = repo.runId) => {
    const result = abandon(cwd, '--run', runId, '--reason', 'superseded by another approach');
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
    return result.body;
};

const commit = (file: string, message = `feat: ${file}`): void => {
    fs.writeFileSync(path.join(repo.root, file), `${file}\n`);
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', message);
};
const create = (base = 'main'): CommandResult => runChangeNew(repo.root, 'feature', { base });
const requiresSeal = (result: CommandResult): void => {
    expect(result.stderr).toMatch(/^cycle-not-sealed: .*abandoned.*\n {2}remedy: .*awm cycle open.*Change-Record: none.*\n$/);
    expect(result.stderr).toContain(repo.runId);
};
/** No cycle governs the branch: the historic rules apply. */
const free = (result: CommandResult): void => { expect(result.stderr).toMatch(/^receipt-missing:/); };
const abandonments = () => auditLines(repo.root, repo.runId).filter((event) => event.type === 'run.abandon');

describe('what abandoning records and releases', () => {
    test('records it once in the audit, keeps the run directory and the reason out of Git, and frees the checkout', () => {
        make();
        const next = openRun(repo.root, openOptions()).runId;
        expect(() => bindRun(repo.root, next, repo.root)).toThrow(`awm cycle abandon --run ${repo.runId} --reason <text>`);

        expect(dropped()).toMatchObject({ runId: repo.runId, status: 'abandoned', repeated: false, recorded: 'audit' });

        expect(abandonments()).toEqual([expect.objectContaining({ data: { reasonDigest: expect.stringMatching(/^sha256:[0-9a-f]{64}$/) } })]);
        const owner = JSON.parse(fs.readFileSync(path.join(commonCycleDir(repo.root, repo.runId), 'owner.json'), 'utf8'));
        expect(owner).toMatchObject({ state: 'closed', abandoned: { reason: 'superseded by another approach' } });
        expect(fs.readFileSync(path.join(repo.root, 'docs', 'awm', 'audit', `${repo.runId}.jsonl`), 'utf8')).not.toContain('superseded');

        const again = abandon(repo.root, '--run', repo.runId, '--reason', 'another reason');
        expect(again.body).toMatchObject({ status: 'abandoned', repeated: true });
        expect(again.body).not.toHaveProperty('recorded');
        expect(abandonments()).toHaveLength(1);

        expect(bindRun(repo.root, next, repo.root).state).toBe('bound');
    });

    test('needs an explicit run and a reason of one non-blank line', () => {
        make();
        for (const args of [['--reason', 'x'], ['--run', repo.runId], ['--run', repo.runId, '--reason', '  '], ['--run', repo.runId, '--reason', 'a\nb'],
            ['--run', repo.runId, '--reason', 'x'.repeat(501)]]) {
            expect(abandon(repo.root, ...args).status).toBe(1);
        }
        expect(abandonments()).toEqual([]);
    });

    test('refuses a sealed run and a closed one, which keep their own paths', () => {
        const sealed = makeSealedRepo({ negotiated: true, branch: 'feat/x' });
        repo = sealed;

        const refused = abandon(repo.root, '--run', repo.runId, '--reason', 'x');
        expect(refused.status).toBe(1);
        expect(refused.stderr).toContain(`awm cycle reopen --run ${repo.runId}`);

        expect(runCli(['cycle', 'finish', '--phase', 'close', '--run', repo.runId], repo.root).status).toBe(0);
        const closed = abandon(repo.root, '--run', repo.runId, '--reason', 'x');
        expect(closed.status).toBe(1);
        expect(closed.stderr).toContain('closed');
        expect(abandonments()).toEqual([]);
    });

    test('accepts a run whose seal was reopened', () => {
        repo = makeSealedRepo({ negotiated: true, branch: 'feat/x' });
        expect(runCli(['cycle', 'reopen', '--run', repo.runId], repo.root).status).toBe(0);

        expect(dropped()).toMatchObject({ status: 'abandoned' });
        expect(fs.existsSync(path.join(repo.root, '.awm', 'evidence', 'cycles', repo.runId, 'state.json'))).toBe(true);
    });

    test('refuses a run of another checkout while that checkout exists', () => {
        make({ linked: true });

        const refused = abandon(repo.root, '--run', repo.runId, '--reason', 'x');
        expect(refused.status).toBe(1);
        expect(refused.stderr).toContain('wrong-root');

        repo.git('worktree', 'remove', '--force', repo.bound);
        expect(dropped()).toMatchObject({ status: 'abandoned', recorded: 'local' });
    });

    test('works while the pinned pair is suspended, and on a run that was never bound', () => {
        repo = makeNativeRepo({ negotiated: true }) as NativeRepo & { registry?: ReturnType<typeof installRegistry> };
        const owner = path.join(commonCycleDir(repo.root, repo.runId), 'owner.json');
        const changed = JSON.parse(fs.readFileSync(owner, 'utf8'));
        changed.pair.cli = '0.0.1';
        fs.writeFileSync(owner, JSON.stringify(changed));
        expect(dropped()).toMatchObject({ status: 'abandoned' });

        const pending = openCycle(repo.root).runId;
        // Never bound: no work to lose track of, so a dirty tree does not matter.
        fs.writeFileSync(path.join(repo.root, 'loose.txt'), 'loose\n');
        expect(dropped(repo.root, pending)).toMatchObject({ status: 'abandoned', branches: [] });
        // It was never bound, so it carried no work and leaves none to hold.
        const record = JSON.parse(fs.readFileSync(path.join(commonCycleDir(repo.root, pending), 'owner.json'), 'utf8'));
        expect(record.abandoned.tips).toEqual([]);
    });

    test('stops holding explicit launches the unsealed run was holding', () => {
        make({ branch: 'feat/x' });
        const plan = path.join(repo.root, 'docs', 'plans', 'work.md');
        fs.mkdirSync(path.dirname(plan), { recursive: true });
        fs.writeFileSync(plan, '# work\n<!-- AWM:PROTOCOL quality-evidence/v1 -->\n<!-- awm-qa-complete: 2026-12-25 -->\n');
        repo.git('add', '-A');
        repo.git('commit', '-q', '-m', 'docs: plan');
        expect(launchHold(repo.root)).toMatchObject({ state: 'recovery' });

        dropped();

        expect(launchHold(repo.root)).toBeNull();
    });

    test('is named by the refusals that name a stuck run', () => {
        make({ branch: 'feat/x' });
        commit('work.txt');
        expect(create().stderr).toContain(`awm cycle abandon --run ${repo.runId} --reason <text>`);

        const state = path.join(repo.root, '.awm', 'evidence', 'cycles', repo.runId, 'state.json');
        fs.mkdirSync(path.dirname(state), { recursive: true });
        fs.writeFileSync(state, 'broken');
        expect((readPhaseState(repo.root) as { remedy?: string }).remedy).toContain(`awm cycle abandon --run ${repo.runId} --reason <text>`);
    });
});

describe('abandoned work is never certified by the historic rules', () => {
    test('on the branch of the run, however long it goes on', () => {
        make({ branch: 'feat/x' });
        commit('work.txt');
        dropped();
        requiresSeal(create());

        commit('more.txt');
        requiresSeal(create());
        const verdict = runChangeValidate(repo.root, undefined, { base: 'main', json: true });
        expect(verdict.code).toBe(2);
        expect(verdict.stdout).toContain('cycle-not-sealed');

        repo.git('commit', '-q', '--allow-empty', '-m', 'chore: declared\n\nChange-Record: none');
        expect(runChangeValidate(repo.root, undefined, { base: 'main', json: true }).stdout).toContain('"exempt"');
    });

    test('on a branch cut after bind, and on what is cut or renamed from it', () => {
        make();
        repo.git('checkout', '-q', '-b', 'feat/y');
        commit('work.txt');
        dropped();
        requiresSeal(create());

        repo.git('branch', '-m', 'feat/renamed');
        requiresSeal(create());
        repo.git('checkout', '-q', '-b', 'feat/stacked');
        commit('more.txt');
        requiresSeal(create());
    });

    // Uncommitted changes belong to no branch yet: they could be committed anywhere afterwards.
    test('cannot leave the run uncommitted: it is committed or discarded first', () => {
        make();
        fs.writeFileSync(path.join(repo.root, 'work.txt'), 'not committed yet\n');

        const refused = abandon(repo.root, '--run', repo.runId, '--reason', 'x');
        expect(refused.status).toBe(1);
        expect(refused.stderr).toContain('commit');
        expect(abandonments()).toEqual([]);

        repo.git('checkout', '-q', '-b', 'feat/y');
        repo.git('add', '-A');
        repo.git('commit', '-q', '-m', 'feat: work');
        dropped();
        requiresSeal(create());
    });

    test('of a removed worktree, on its branch checked out elsewhere', () => {
        make({ linked: true });
        fs.writeFileSync(path.join(repo.bound, 'work.txt'), 'work\n');
        repo.git('-C', repo.bound, 'add', '-A');
        repo.git('-C', repo.bound, 'commit', '-q', '-m', 'feat: work');
        repo.git('worktree', 'remove', '--force', repo.bound);
        dropped();

        repo.git('checkout', '-q', 'feature');

        requiresSeal(create());
    });

    test('while unrelated branches are free', () => {
        make({ beforeOpen: (before) => {
            before.git('checkout', '-q', '-b', 'feat/older');
            before.commit({ 'older.txt': 'older\n' }, 'feat: older');
            before.git('checkout', '-q', 'main');
            // The run is bound past the commit that branch was cut from.
            before.commit({ 'main.txt': 'main\n' }, 'feat: main moves on');
        } });
        // Abandoned from a clean branch with nothing of its own: the run's untracked record is not work of it.
        repo.git('checkout', '-q', '-b', 'feat/idle');
        expect(dropped().branches).toEqual(['main']);
        repo.git('clean', '-qfd', '--', 'docs/awm/audit');

        repo.git('checkout', '-q', 'feat/older');
        free(create());
        // Nothing of its own yet: the historic rules answer, as for any empty branch.
        repo.git('checkout', '-q', 'feat/idle');
        expect(create().stderr).toMatch(/^no-commits:/);
        repo.git('checkout', '-q', '-b', 'feat/new', 'main');
        commit('new.txt');
        free(create());
    });

    // Git cannot tell it from the branch of the work: the documented cost of holding the latter.
    test('but not a branch with commits of its own that descends from the bound commit', () => {
        make();
        repo.git('checkout', '-q', '-b', 'feat/other');
        commit('other.txt');
        repo.git('checkout', '-q', 'main');
        expect(dropped().branches).toEqual(['main']);
        repo.git('checkout', '-q', 'feat/other');

        requiresSeal(create());
    });

    test('until a sealed run of the branch covers it', () => {
        make({ branch: 'feat/x' });
        // No run record reaches the base: one that did would release the branch by itself.
        fs.appendFileSync(path.join(repo.root, '.git', 'info', 'exclude'), 'docs/awm/audit/\n');
        fs.mkdirSync(path.join(repo.root, '.awm'), { recursive: true });
        fs.writeFileSync(path.join(repo.root, '.awm', 'sensors.json'), JSON.stringify({ schemaVersion: 3, mode: 'opt-out', reason: 'declared' }));
        repo.git('add', '-f', '.awm/sensors.json');
        commit('work.txt');
        dropped();

        const { runId } = openCycle(repo.root);
        bindRun(repo.root, runId, repo.root);
        requiresSealOrOpen(create(), runId);
        accreditReviews(repo.root, runId);
        expect(sealCycle(repo.root, runId)).toMatchObject({ status: 'sealed' });

        const base = repo.git('merge-base', 'main', 'HEAD');
        expect(branchCycle(repo.root, base, repo.git('rev-parse', 'HEAD'))).toMatchObject({ kind: 'sealed', runId });
        // The new run governs: it is limited, so no record, and the abandoned one no longer speaks.
        expect(create().stderr).toMatch(/^cycle-not-closed:/);

        // Once that sealed work is in the base, the abandoned run holds nothing of the branch.
        expect(runCli(['cycle', 'finish', '--phase', 'close', '--run', runId], repo.root).status).toBe(0);
        repo.git('branch', '-f', 'main', 'HEAD');
        commit('after.txt');
        expect(branchCycle(repo.root, repo.git('rev-parse', 'main'), repo.git('rev-parse', 'HEAD'))).toEqual({ kind: 'none' });
    });
});

/** A new unsealed run on the branch is what speaks while it is open. */
function requiresSealOrOpen(result: CommandResult, runId: string): void {
    expect(result.stderr).toMatch(/^cycle-not-sealed:/);
    expect(result.stderr).toContain(runId);
}
