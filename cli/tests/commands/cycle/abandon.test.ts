// `awm cycle abandon`: releases the checkout of an unsealed run without ever certifying its work.
import fs from 'fs';
import path from 'path';
import { runChangeNew, runChangeValidate } from '../../../src/commands/change';
import type { CommandResult } from '../../../src/core/command-result';
import { sealCycle } from '../../../src/core/evidence/approval';
import { readApproval, writePhase } from '../../../src/core/evidence/approval-record';
import * as changesGit from '../../../src/core/changes/git';
import { candidateChanges } from '../../../src/core/evidence/candidate';
import { branchCycle } from '../../../src/core/evidence/finish';
import { launchHold, readPhaseState } from '../../../src/core/evidence/phase-state';
import { openOptions, auditLines, commonCycleDir } from '../../helpers/audit-fixture';
import { accreditReviews, installRegistry, makeNativeRepo, makeSealedRepo, openCycle, runCli, type NativeRepo } from '../../helpers/native-fixture';
import { bindRun, openRun } from '../../../src/core/audit/binding';
import { abandonRun } from '../../../src/core/evidence/abandon';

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
/** The abandonment speaks for this checkout and branch: only a new seal gets the work certified. */
const requiresSeal = (result: CommandResult): void => {
    expect(result.stderr).toMatch(/^cycle-not-sealed: .*abandoned.*\n {2}remedy: .*awm cycle open.*\n$/);
    expect(result.stderr).toContain(repo.runId);
};
/** No run is tied to this branch: the protocol still asks for one that covers it. */
const unsealed = (result: CommandResult): void => {
    expect(result.stderr).toMatch(/^cycle-not-sealed:/);
    expect(result.stderr).not.toContain(repo.runId);
};
const lost = (cwd = repo.root, runId = repo.runId) => abandon(cwd, '--run', runId, '--reason', 'the checkout was deleted', '--checkout-lost');
const ownerOf = (runId = repo.runId): Record<string, any> => JSON.parse(fs.readFileSync(path.join(commonCycleDir(repo.root, runId), 'owner.json'), 'utf8'));
/** Read where the run is bound; a checkout that is gone leaves no record to read. */
const abandonments = () => {
    const root = [repo.bound, repo.root].find((candidate) => fs.existsSync(path.join(candidate, 'docs', 'awm', 'audit', `${repo.runId}.jsonl`)));
    return root === undefined ? [] : auditLines(root, repo.runId).filter((event) => event.type === 'run.abandon');
};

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

    test.each<[string, (root: string, runId: string) => void]>([
        ['caught sealing, with no approval yet', (root, runId) => writePhase(root, runId, 'sealing')],
        ['whose seal state cannot be read', (root, runId) => {
            writePhase(root, runId, 'active');
            fs.writeFileSync(path.join(root, '.awm', 'evidence', 'cycles', runId, 'state.json'), 'broken');
        }],
    ])('refuses a run %s', (_name, tamper) => {
        make({ branch: 'feat/x' });
        tamper(repo.root, repo.runId);

        const refused = abandon(repo.root, '--run', repo.runId, '--reason', 'x');

        expect(refused.status).toBe(1);
        expect(refused.stderr).toContain('sealed or its seal state cannot be read');
        expect(ownerOf()).not.toHaveProperty('abandoned');
        expect(abandonments()).toEqual([]);
    });

    test('accepts a run whose seal was reopened', () => {
        repo = makeSealedRepo({ negotiated: true, branch: 'feat/x' });
        expect(runCli(['cycle', 'reopen', '--run', repo.runId], repo.root).status).toBe(0);

        expect(dropped()).toMatchObject({ status: 'abandoned' });
        expect(fs.existsSync(path.join(repo.root, '.awm', 'evidence', 'cycles', repo.runId, 'state.json'))).toBe(true);
    });

    test('refuses a run of another checkout, and a deleted one is only recovered explicitly', () => {
        make({ linked: true });

        const refused = abandon(repo.root, '--run', repo.runId, '--reason', 'x');
        expect(refused.status).toBe(1);
        expect(refused.stderr).toContain('wrong-root');

        const there = lost();
        expect(there.status).toBe(1);
        expect(there.stderr).toContain('checkout-present');

        repo.git('worktree', 'remove', '--force', repo.bound);
        const gone = abandon(repo.root, '--run', repo.runId, '--reason', 'x');
        expect(gone.status).toBe(1);
        expect(gone.stderr).toContain('--checkout-lost');
        expect(abandonments()).toEqual([]);

        expect(lost().body).toMatchObject({ status: 'abandoned', recorded: 'local' });
        expect(ownerOf()).toMatchObject({ state: 'closed', abandoned: { checkoutLost: true } });
    });

    test('the remedy follows the repository obligation, including on a repeated historical abandon', () => {
        make({ negotiated: false });
        const pending = openCycle(repo.root);
        expect(pending.protocol).toBeNull();
        const release = () => dropped(repo.root, pending.runId);
        expect(release().next).toContain('historical');
        expect(release()).toMatchObject({ repeated: true, next: expect.not.stringContaining('cycle open') });
        const registry = installRegistry(repo);
        openCycle(repo.root);
        registry.remove();
        expect(release().next).toContain('sealed run');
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
        expect(dropped(repo.root, pending)).toMatchObject({ status: 'abandoned' });
        // Nothing but why and when is kept: which branches carry the work is not tracked.
        expect(Object.keys(ownerOf(pending).abandoned).sort()).toEqual(['at', 'reason']);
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
    test('on the branch of the run, however long it goes on, trailer or not', () => {
        make({ branch: 'feat/x' });
        commit('work.txt');
        dropped();
        requiresSeal(create());

        commit('more.txt');
        requiresSeal(create());
        const verdict = runChangeValidate(repo.root, undefined, { base: 'main', json: true });
        expect(verdict.code).toBe(2);
        expect(verdict.stdout).toContain('cycle-not-sealed');

        repo.git('reset', '-q', '--hard', 'main');
        repo.git('commit', '-q', '--allow-empty', '-m', 'chore: declared\n\nChange-Record: none');
        expect(runChangeValidate(repo.root, undefined, { base: 'main', json: true })).toMatchObject({ code: 2 });
    });

    test.each([['abandoned', true], ['still open', false]])('until the record of the run, %s, reaches the base', (_name, drop) => {
        make({ branch: 'feat/x' });
        commit('work.txt');
        if (drop) dropped();
        repo.git('add', '-A', '--', 'docs/awm');
        repo.git('commit', '-q', '--allow-empty', '-m', 'chore: record');
        expect(create().stderr).toContain(repo.runId);

        // The base holds the record: that work was delivered, and what the branch does next is not tied to it.
        repo.git('branch', '-q', '-f', 'main', 'HEAD');
        commit('more.txt');

        unsealed(create());
    });

    test('on any other branch, which the protocol leaves without a seal', () => {
        make({ branch: 'feat/y' });
        commit('work.txt');
        dropped();
        requiresSeal(create());

        repo.git('branch', '-m', 'feat/renamed');
        unsealed(create());
        repo.git('checkout', '-q', '-b', 'feat/stacked');
        commit('more.txt');
        unsealed(create());
    });

    // Uncommitted changes belong to no branch yet: they could be committed anywhere afterwards.
    test('cannot leave the run uncommitted: it is committed or discarded first', () => {
        make();
        fs.writeFileSync(path.join(repo.root, 'work.txt'), 'not committed yet\n');

        const refused = abandon(repo.root, '--run', repo.runId, '--reason', 'x');
        expect(refused.status).toBe(1);
        expect(refused.stderr).toContain('commit');
        expect(abandonments()).toEqual([]);
    });

    test('of a deleted worktree, on its branch checked out elsewhere', () => {
        make({ linked: true });
        fs.writeFileSync(path.join(repo.bound, 'work.txt'), 'work\n');
        repo.git('-C', repo.bound, 'add', '-A');
        repo.git('-C', repo.bound, 'commit', '-q', '-m', 'feat: work');
        repo.git('worktree', 'remove', '--force', repo.bound);
        expect(lost().status).toBe(0);

        repo.git('checkout', '-q', 'feature');

        unsealed(create());
    });

    test('once the registry is uninstalled', () => {
        const made = make({ branch: 'feat/x' }) as NativeRepo & { registry: ReturnType<typeof installRegistry> };
        commit('work.txt');
        dropped();
        made.registry.remove();
        repo.git('add', '-A');
        repo.git('commit', '-q', '-m', 'chore: record of the dropped run');
        repo.git('checkout', '-q', '-b', 'feat/other', 'main');
        commit('other.txt');

        unsealed(create());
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
        // What the new run's QA read starts at the merge base: the work done for the abandoned run included.
        expect(readApproval(repo.root, runId)!.base).toBe(base);
        expect(Object.keys(candidateChanges(repo.root, base))).toContain('work.txt');
        expect(branchCycle(repo.root, base, repo.git('rev-parse', 'HEAD'))).toMatchObject({ kind: 'sealed', runId });
        // The new run governs: it is not closed yet, and the abandoned one no longer speaks.
        expect(create().stderr).toMatch(/^cycle-not-closed:/);

        // Once that sealed work is in the base, the superseded abandonment does not come back.
        expect(runCli(['cycle', 'finish', '--phase', 'close', '--run', runId], repo.root).status).toBe(0);
        repo.git('branch', '-f', 'main', 'HEAD');
        commit('after.txt');
        expect(branchCycle(repo.root, repo.git('rev-parse', 'main'), repo.git('rev-parse', 'HEAD'))).toEqual({ kind: 'none' });
    });

    test('by a later seal of another branch that reached the base', () => {
        make({ branch: 'feat/x' });
        commit('work.txt');
        dropped();
        repo.git('add', '-A');
        repo.git('commit', '-q', '-m', 'chore: record of the dropped run');

        repo.git('checkout', '-q', '-b', 'feat/other', 'main');
        fs.mkdirSync(path.join(repo.root, '.awm'), { recursive: true });
        fs.writeFileSync(path.join(repo.root, '.awm', 'sensors.json'), JSON.stringify({ schemaVersion: 3, mode: 'opt-out', reason: 'declared' }));
        repo.git('add', '-f', '.awm/sensors.json');
        commit('other.txt');
        const { runId } = openCycle(repo.root);
        bindRun(repo.root, runId, repo.root);
        accreditReviews(repo.root, runId);
        expect(sealCycle(repo.root, runId)).toMatchObject({ status: 'sealed' });
        repo.git('add', '-A');
        repo.git('commit', '-q', '-m', 'chore: record');
        repo.git('branch', '-f', 'main', 'HEAD');

        repo.git('checkout', '-q', 'feat/x');
        repo.git('merge', '-q', '--no-edit', 'main');

        requiresSeal(create());
    });
});

describe('a checkout counts as lost only when that is certain', () => {
    const elsewhere = (name: string): string => path.join(path.dirname(repo.bound), name);
    const stands = (result: ReturnType<typeof abandon>, detail: RegExp): void => {
        expect(result.status).toBe(1);
        expect(result.stderr).toMatch(detail);
        expect(ownerOf()).toMatchObject({ state: 'bound' });
        expect(abandonments()).toEqual([]);
    };

    test('not one moved with git worktree move: it abandons from where it is', () => {
        make({ linked: true });
        const moved = elsewhere('moved');
        repo.git('worktree', 'move', repo.bound, moved);

        stands(abandon(repo.root, '--run', repo.runId, '--reason', 'x'), /wrong-root/);
        stands(lost(), /checkout-present.*moved or renamed/);

        expect(dropped(moved)).toMatchObject({ status: 'abandoned', recorded: 'audit' });
    });

    test('not one renamed by hand, which Git has still registered at the old path', () => {
        make({ linked: true });
        const renamed = elsewhere('renamed');
        fs.renameSync(repo.bound, renamed);

        stands(lost(), /checkout-present.*git worktree repair/);
    });

    test('not while another directory stands at its path, and says to move it first', () => {
        make({ linked: true });
        const bound = repo.bound;
        // Renamed away, not removed: a new directory must not reuse its identity.
        fs.renameSync(bound, `${bound}.away`);
        repo.git('worktree', 'prune');
        repo.git('worktree', 'add', '-q', '--detach', bound);

        stands(lost(), /checkout-present.*move .* first.*--checkout-lost/);
        stands(abandon(bound, '--run', repo.runId, '--reason', 'x'), /wrong-root.*move .* first.*--checkout-lost/);

        repo.git('worktree', 'remove', '--force', bound);
        expect(lost().body).toMatchObject({ status: 'abandoned' });
    });

    test('not one whose state a registered checkout still holds', () => {
        make({ linked: true });
        const held = path.join(repo.root, '.awm', 'evidence', 'cycles', repo.runId);
        repo.git('worktree', 'remove', '--force', repo.bound);
        fs.mkdirSync(held, { recursive: true });

        stands(lost(), /checkout-present.*local state/);
    });

    test('not one whose state another registered worktree holds', () => {
        make({ linked: true });
        const other = elsewhere('other');
        repo.git('worktree', 'add', '-q', '--detach', other);
        repo.git('worktree', 'remove', '--force', repo.bound);
        fs.mkdirSync(path.join(other, '.awm', 'evidence', 'cycles', repo.runId), { recursive: true });

        stands(lost(), /checkout-present.*local state/);
    });

    test('not while the registered worktrees cannot be listed', () => {
        make({ linked: true });
        repo.git('worktree', 'remove', '--force', repo.bound);
        const spy = jest.spyOn(changesGit, 'listWorktreeRoots').mockReturnValue(null);
        try {
            expect(() => abandonRun(repo.root, repo.runId, 'x', { checkoutLost: true })).toThrow('cannot be listed');
        } finally { spy.mockRestore(); }
        expect(ownerOf()).toMatchObject({ state: 'bound' });
    });

    test('not a locked worktree whose directory is gone, and says how to unlock it', () => {
        make({ linked: true });
        const bound = repo.bound;
        repo.git('worktree', 'lock', bound);
        fs.rmSync(bound, { recursive: true, force: true });

        stands(lost(), /checkout-present.*git worktree unlock/);

        // The named remedy works.
        repo.git('worktree', 'unlock', bound);
        repo.git('worktree', 'prune');
        expect(lost().body).toMatchObject({ status: 'abandoned' });
    });

    test('not one that cannot be inspected', () => {
        make({ linked: true });
        const bound = fs.realpathSync.native(repo.bound);
        repo.git('worktree', 'remove', '--force', repo.bound);
        const real = fs.lstatSync;
        const spy = jest.spyOn(fs, 'lstatSync').mockImplementation(((target: fs.PathLike, ...rest: unknown[]) => {
            if (target === bound) throw Object.assign(new Error('denied'), { code: 'EACCES' });
            return (real as (...args: unknown[]) => fs.Stats)(target, ...rest);
        }) as typeof fs.lstatSync);
        try {
            expect(() => abandonRun(repo.root, repo.runId, 'x', { checkoutLost: true })).toThrow('cannot be inspected');
        } finally { spy.mockRestore(); }
        expect(ownerOf()).toMatchObject({ state: 'bound' });
    });
});

describe('a sealed run whose checkout was lost', () => {
    const sealedPlan = 'docs/plans/feature.md';
    /** A sealed linked worktree that disappears, is recovered, and comes back as it was. */
    function recoveredAndBack(): { checkout: string } {
        const made = makeNativeRepo({ negotiated: true, linked: true });
        repo = made;
        const checkout = fs.realpathSync.native(made.bound);
        const git = (...args: string[]): string => made.git('-C', checkout, ...args);
        fs.mkdirSync(path.join(checkout, '.awm'), { recursive: true });
        fs.mkdirSync(path.join(checkout, 'docs', 'plans'), { recursive: true });
        fs.writeFileSync(path.join(checkout, '.awm', 'sensors.json'), JSON.stringify({ schemaVersion: 3, mode: 'opt-out', reason: 'declared' }));
        fs.writeFileSync(path.join(checkout, sealedPlan), '# Feature\n\n- [x] work\n');
        git('add', '-f', '.awm/sensors.json');
        git('add', '-A');
        git('commit', '-q', '-m', 'feat: candidate');
        accreditReviews(checkout, made.runId);
        expect(sealCycle(checkout, made.runId, { plan: sealedPlan })).toMatchObject({ status: 'sealed' });

        // Away, administrative files included: nothing registered corresponds to it and nothing here holds its state.
        const admin = path.resolve(checkout, git('rev-parse', '--git-dir'));
        fs.cpSync(admin, `${checkout}.admin`, { recursive: true });
        fs.renameSync(checkout, `${checkout}.away`);
        made.git('worktree', 'prune');

        expect(lost().body).toMatchObject({ status: 'abandoned', recorded: 'local' });

        fs.renameSync(`${checkout}.away`, checkout);
        fs.cpSync(`${checkout}.admin`, admin, { recursive: true });
        fs.rmSync(`${checkout}.admin`, { recursive: true });
        return { checkout };
    }

    test('keeps its evidence and never completes anything afterwards', () => {
        const { checkout } = recoveredAndBack();
        expect(fs.existsSync(path.join(checkout, '.awm', 'evidence', 'cycles', repo.runId, 'approval.json'))).toBe(true);
        const cycle = (...args: string[]) => runCli(['cycle', ...args, '--run', repo.runId], checkout);

        for (const phase of ['docs', 'retro', 'close']) {
            const step = cycle('finish', '--phase', phase);
            expect([phase, step.status, step.stdout.includes('run-abandoned')]).toEqual([phase, 1, true]);
        }
        for (const verb of ['seal', 'reopen', 'resume']) {
            const step = cycle(verb);
            expect([verb, step.status, `${step.stdout}${step.stderr}`.includes('abandoned')]).toEqual([verb, 1, true]);
        }
        expect(fs.readFileSync(path.join(checkout, sealedPlan), 'utf8')).not.toContain('awm-docs-complete');

        const refused = runChangeNew(checkout, 'feature', { base: 'main' });
        expect(refused.stderr).toMatch(/^cycle-not-sealed: .*abandoned/);
    });
});

/** A new unsealed run on the branch is what speaks while it is open. */
function requiresSealOrOpen(result: CommandResult, runId: string): void {
    expect(result.stderr).toMatch(/^cycle-not-sealed:/);
    expect(result.stderr).toContain(runId);
}
