// Amendment A1 (25-12-2026): a certified Change Record exists only behind a seal. Which branches carry the work of a run
// is never deduced from Git, so whatever no sealed run covers is refused.
import fs from 'fs';
import path from 'path';
import { runChangeNew, runChangeValidate } from '../../../src/commands/change';
import { buildReceipt, writeReceipt } from '../../../src/core/changes/receipt';
import { bindRun } from '../../../src/core/audit/binding';
import { reopenCycle, sealCycle } from '../../../src/core/evidence/approval';
import { readApproval } from '../../../src/core/evidence/approval-record';
import { candidateChanges } from '../../../src/core/evidence/candidate';
import { bytesDigest } from '../../../src/core/evidence/write-policy';
import { PENDING_MARKER } from '../../../src/core/changes/types';
import { readPhaseState } from '../../../src/core/evidence/phase-state';
import type { CommandResult } from '../../../src/core/command-result';
import { makeAuditRepo, commonCycleDir, type AuditRepo } from '../../helpers/audit-fixture';
import {
    accreditReviews, applyCli, closeCycle, installRegistry, makeNativeRepo, makeSealedRepo, openCycle, PROTOCOL, runCli, SEALED_PLAN, sealRework,
    type InstalledRegistry, type NativeRepo, type SealedRepo,
} from '../../helpers/native-fixture';

let repo: AuditRepo;
afterEach(() => { repo.cleanup(); });

const now = () => new Date('2026-10-17T12:00:00.000Z');
const pass = { overall: 'pass' as const, sensors: [{ name: 'lint', status: 'pass' as const, errors: [] }] };
const record = 'docs/changes/2026-10-17-feature.md';
const DECLARED = 'chore: declared\n\nChange-Record: none';

const git = (...args: string[]): string => repo.git(...args);
const put = (file: string, content = `${file}\n`): void => {
    fs.mkdirSync(path.dirname(path.join(repo.root, file)), { recursive: true });
    fs.writeFileSync(path.join(repo.root, file), content);
};
const commit = (file: string, message = `feat: ${file}`): void => { put(file); git('add', '--', file); git('commit', '-q', '-m', message); };
const declare = (): void => { git('commit', '-q', '--allow-empty', '-m', DECLARED); };
/** A passing full-gate receipt for HEAD: all the historic rules need to certify. */
const receiptForHead = (): void => {
    writeReceipt(repo.root, buildReceipt({ commit: git('rev-parse', 'HEAD'), ranAt: '2026-10-17T11:00:00.000Z', cliVersion: '9.20.0', output: pass as never }));
};
const create = (refresh = false): CommandResult => {
    receiptForHead();
    return runChangeNew(repo.root, 'feature', { base: 'main', ...(refresh ? { refresh: true } : {}) }, { now });
};
const uncertified = (result: CommandResult, code = 'cycle-not-sealed'): void => {
    expect({ code: result.code, stdout: result.stdout }).toEqual({ code: 2, stdout: '' });
    expect(result.stderr).toMatch(new RegExp(`^${code}: .*\\n  remedy: .+\\n$`));
};
const historic = (result: CommandResult): void => { expect(result).toMatchObject({ code: 0, stderr: '' }); };
const validate = (): { code: number; state: string; codes: string[] } => {
    const result = runChangeValidate(repo.root, undefined, { base: 'main', json: true });
    const report = JSON.parse(result.stdout) as { state: string; records: Array<{ diagnostics: Array<{ code: string }> }> };
    return { code: result.code, state: report.state, codes: report.records.flatMap((entry) => entry.diagnostics.map((d) => d.code)) };
};

/**
 * A run of the protocol bound on `feat/x` past a commit of its own, with another one after it: nothing cut from the base,
 * or copied onto it, descends from the commit the run was bound at.
 */
function openRunOnBranch(): NativeRepo & { registry?: InstalledRegistry } {
    const made = makeNativeRepo({
        negotiated: true, branch: 'feat/x', beforeOpen: (before) => { before.commit({ 'first.txt': 'first\n' }, 'feat: first'); },
    });
    repo = made;
    commit('a.txt');
    return made;
}
/** A repository with the protocol installed and no run at all, on `feat/x` with one commit. */
function protocolInstalled(): InstalledRegistry {
    repo = makeAuditRepo();
    const registry = installRegistry(repo);
    git('checkout', '-q', '-b', 'feat/x');
    commit('a.txt');
    return registry;
}
/** A repository without the protocol, on `feat/x` with one commit. */
function historicProject(): void {
    repo = makeAuditRepo();
    git('checkout', '-q', '-b', 'feat/x');
    commit('a.txt');
}
const sealed = (options: Parameters<typeof makeSealedRepo>[0] = {}): SealedRepo => {
    const made = makeSealedRepo({ certified: true, negotiated: true, branch: 'feat/x', ...options });
    repo = made;
    return made;
};

describe('a certified record needs a sealed run that covers the branch', () => {
    // None of these branches can be tied to the run by name, checkout or commit: the historic rules certified each.
    const elsewhere: Array<[string, () => void]> = [
        ['another branch cut from the base', () => { git('checkout', '-q', '-b', 'feat/other', 'main'); commit('other.txt'); }],
        ['a cherry-pick of the work onto the base', () => { git('checkout', '-q', '-b', 'feat/pick', 'main'); git('cherry-pick', 'feat/x'); }],
        ['a squash of the work onto the base', () => {
            git('checkout', '-q', '-b', 'feat/squash', 'main');
            git('merge', '-q', '--squash', 'feat/x');
            git('commit', '-q', '-m', 'feat: squashed');
        }],
        ['a rebase of a copy of the work onto a base that moved', () => {
            git('checkout', '-q', 'main');
            commit('upstream.txt');
            git('checkout', '-q', '-b', 'feat/rebased', 'feat/x');
            git('rebase', '-q', '--force-rebase', 'main');
        }],
    ];

    it.each(elsewhere)('refuses %s', (_name, reach) => {
        openRunOnBranch();
        reach();

        uncertified(create());

        expect(fs.existsSync(path.join(repo.root, 'docs', 'changes'))).toBe(false);
    });

    it('refuses work of another worktree', () => {
        const made = openRunOnBranch();
        const other = made.worktree('feat/elsewhere');
        git('-C', other, 'reset', '-q', '--hard', 'main');
        expect(git('-C', other, 'rev-parse', 'HEAD')).toBe(git('rev-parse', 'main'));
        fs.writeFileSync(path.join(other, 'w.txt'), 'w\n');
        git('-C', other, 'add', '-A');
        git('-C', other, 'commit', '-q', '-m', 'feat: w');
        const at = (file: string): string => path.join(other, file);
        writeReceipt(other, buildReceipt({ commit: git('-C', other, 'rev-parse', 'HEAD'), ranAt: '2026-10-17T11:00:00.000Z', cliVersion: '9.20.0', output: pass as never }));

        uncertified(runChangeNew(other, 'feature', { base: 'main' }, { now }));

        expect(fs.existsSync(at('docs/changes'))).toBe(false);
    });

    it('refuses a branch cut after bind from the base branch, and one cut from before the bound commit', () => {
        repo = makeNativeRepo({ negotiated: true, beforeOpen: (before) => { before.commit({ 'main.txt': 'main\n' }, 'feat: main moves on'); } });
        git('checkout', '-q', '-b', 'feat/y');
        commit('work.txt');
        uncertified(create());

        git('checkout', '-q', '-b', 'feat/older', 'main~1');
        git('branch', '-q', '-f', 'main', 'main~1');
        commit('older.txt');
        uncertified(create());
    });

    it('refuses when the protocol is installed and there is no run at all, and says how to deliver', () => {
        protocolInstalled();

        const refused = create();

        uncertified(refused);
        expect(refused.stderr).toContain('awm cycle open');
        expect(refused.stderr).toContain('every commit');
    });

    it.each<[string, (registry: InstalledRegistry) => void]>([
        ['disappears', (registry) => registry.remove()],
        ['stops declaring the protocol', (registry) => { registry.publish({}); }],
    ])('keeps requiring the seal when the registry %s during a run', (_name, spoil) => {
        const made = openRunOnBranch();
        spoil(made.registry!);
        git('checkout', '-q', '-b', 'feat/other', 'main');
        commit('other.txt');

        uncertified(create());
    });

    it('keeps requiring the seal while the record of a run cannot be read', () => {
        const made = openRunOnBranch();
        made.registry!.remove();
        fs.writeFileSync(path.join(commonCycleDir(repo.root, made.runId), 'owner.json'), 'broken');
        git('checkout', '-q', '-b', 'feat/other', 'main');
        commit('other.txt');

        uncertified(create());
    });

    it('names the registry and its repair when an unreadable manifest is what requires the seal', () => {
        historicProject();
        const registry = installRegistry(repo, {});
        fs.writeFileSync(path.join(registry.dir, 'awm-registry.json'), '{ broken');

        const refused = create();

        uncertified(refused);
        expect(refused.stderr).toContain('registry baseline has an unreadable awm-registry.json');
        expect(refused.stderr).toContain('awm update');
        // A declared change that the historic rules would exempt is held for the same reason, and says so.
        declare();
        const verdict = runChangeValidate(repo.root, undefined, { base: 'main', json: true });
        expect(verdict.code).toBe(2);
        expect(verdict.stdout).toContain('registry baseline has an unreadable awm-registry.json');
    });

    it('gives change new --refresh the same guarantee as change new', () => {
        historicProject();
        historic(create());
        git('add', '-A', '--', 'docs/changes');
        git('commit', '-q', '-m', 'docs(changes): feature');
        installRegistry(repo);
        commit('b.txt');
        const before = fs.readFileSync(path.join(repo.root, record), 'utf8');

        uncertified(create(true));

        expect(fs.readFileSync(path.join(repo.root, record), 'utf8')).toBe(before);
    });

    it('refuses to refresh a record the base already carries without a seal', () => {
        historicProject();
        historic(create());
        git('add', '-A', '--', 'docs/changes');
        git('commit', '-q', '-m', 'docs(changes): feature');
        git('branch', '-q', '-f', 'main', 'HEAD');
        installRegistry(repo);
        git('checkout', '-q', '-b', 'feat/next');
        commit('b.txt');

        uncertified(create(true));
    });

    it('rejects the seal of another run followed by technical changes of its own', () => {
        const made = sealed();
        closeCycle(made);
        git('checkout', '-q', '-b', 'feat/other');
        commit('src/own.ts');

        uncertified(create(), 'cycle-not-deliverable');
    });

    it('runs no sensor or test after the seal, whatever it answers', () => {
        const made = sealed();
        const launched = made.spawned();
        closeCycle(made);
        expect(runChangeNew(repo.root, 'feature', { base: 'main' }, { now })).toMatchObject({ code: 0 });
        validate();
        git('clean', '-qfd', '--', 'docs/changes');
        git('checkout', '-q', '-b', 'feat/other', 'main');
        commit('other.txt');
        uncertified(create());

        expect(made.spawned()).toBe(launched);
    });
});

describe('a seal certifies only what its QA reviewed', () => {
    /** A declared sensor opt-out, committed where the run can see it: its seal is limited. */
    const optOut = (): void => {
        put('.awm/sensors.json', JSON.stringify({ schemaVersion: 3, mode: 'opt-out', reason: 'declared' }));
        git('add', '-f', '.awm/sensors.json');
        git('commit', '-q', '-m', 'chore: sensors');
    };
    /** Opens (with `args`), binds, reviews and seals a run over whatever the branch holds now. */
    const sealOver = (...args: string[]): string => {
        const opened = runCli(['cycle', 'open', '--flow', 'development-process', ...args], repo.root);
        expect({ status: opened.status, stderr: opened.stderr }).toEqual({ status: 0, stderr: '' });
        const { runId } = JSON.parse(opened.stdout) as { runId: string };
        bindRun(repo.root, runId, repo.root);
        accreditReviews(repo.root, runId);
        expect(sealCycle(repo.root, runId)).toMatchObject({ status: 'sealed' });
        return runId;
    };
    const close = (runId: string): void => {
        expect(runCli(['cycle', 'finish', '--phase', 'close', '--run', runId], repo.root).status).toBe(0);
        git('add', '-A', '--', 'docs/awm');
        if (git('status', '--porcelain', '--', 'docs/awm') !== '') git('commit', '-q', '-m', 'chore: record');
    };
    /** `feat/x` with a design commit and the work, both made before any run exists. */
    function workBeforeOpen(base = 'main'): void {
        repo = makeAuditRepo();
        if (base !== 'main') git('branch', '-m', 'main', base);
        installRegistry(repo);
        git('checkout', '-q', '-b', 'feat/x');
        optOut();
        commit('docs/plans/design.md', 'docs: design');
        commit('work.txt');
    }

    it('takes the merge base with the delivery base as the run base, so QA reviews the work done before open', () => {
        workBeforeOpen();
        const mergeBase = git('merge-base', 'main', 'HEAD');

        const runId = sealOver();

        const approval = readApproval(repo.root, runId)!;
        expect(approval.base).toBe(mergeBase);
        expect(Object.keys(candidateChanges(repo.root, approval.base))).toEqual(expect.arrayContaining(['work.txt', 'docs/plans/design.md']));
        close(runId);
        // Limited by the opt-out: the only thing left against it is its level, not what it covers.
        uncertified(create(), 'not-certified');
    });

    it('takes --base for another delivery base, and refuses one it cannot resolve', () => {
        workBeforeOpen('trunk');
        const unknown = runCli(['cycle', 'open', '--flow', 'development-process', '--base', 'nowhere'], repo.root);
        expect(unknown.status).toBe(1);
        expect(unknown.stderr).toContain('--base');
        const syntax = runCli(['cycle', 'open', '--flow', 'development-process', '--base', 'HEAD~1'], repo.root);
        expect(syntax.status).toBe(1);
        expect(syntax.stderr).toContain('revision syntax');

        const runId = sealOver('--base', 'trunk');

        expect(readApproval(repo.root, runId)!.base).toBe(git('rev-parse', 'trunk'));
    });

    it('follows the --base ref given at open as it moves', () => {
        workBeforeOpen('trunk');
        const opened = runCli(['cycle', 'open', '--flow', 'development-process', '--base', 'trunk'], repo.root);
        const { runId } = JSON.parse(opened.stdout) as { runId: string };
        bindRun(repo.root, runId, repo.root);
        git('checkout', '-q', 'trunk');
        commit('upstream.txt');
        git('checkout', '-q', 'feat/x');
        git('merge', '-q', '--no-edit', 'trunk');
        accreditReviews(repo.root, runId);

        expect(sealCycle(repo.root, runId)).toMatchObject({ status: 'sealed' });
        expect(readApproval(repo.root, runId)!.base).toBe(git('rev-parse', 'trunk'));
    });

    it('refuses a run that started after the merge base, naming what was never reviewed, until one covers it', () => {
        // No default base resolves, so the run starts at HEAD: after the work, with nothing for QA to read.
        workBeforeOpen('trunk');
        const mergeBase = git('rev-parse', 'trunk');
        const missed = git('log', '--format=%h', `${mergeBase}..HEAD`).split('\n');
        const runId = sealOver();
        close(runId);
        const deliver = (refresh = false): CommandResult => {
            receiptForHead();
            return runChangeNew(repo.root, 'feature', { base: 'trunk', ...(refresh ? { refresh: true } : {}) }, { now });
        };

        for (const refresh of [false, true]) {
            const refused = deliver(refresh);
            uncertified(refused);
            expect(refused.stderr).toContain(`awm cycle open --flow <id> --base ${mergeBase}`);
            for (const commitId of missed) expect(refused.stderr).toContain(commitId);
        }
        const verdict = runChangeValidate(repo.root, undefined, { base: 'trunk', json: true });
        expect(verdict.code).toBe(2);
        expect(verdict.stdout).toContain('never reviewed');

        close(sealOver('--base', mergeBase));
        // Covered now; what remains is the level of the opt-out.
        uncertified(deliver(), 'not-certified');
    });

    it('binds only where the work at open is, however early the run base is', () => {
        workBeforeOpen();
        const { runId } = openCycle(repo.root);
        const audit = makeNativeWorktree('main');

        expect(() => bindRun(repo.root, runId, audit)).toThrow('destination does not descend');
    });
    const makeNativeWorktree = (at: string): string => {
        const other = (repo as AuditRepo).worktree('feat/behind');
        git('-C', other, 'reset', '-q', '--hard', at);
        return other;
    };

    it('keeps the marks an earlier closed run left on the branch: no recovery, no plan refusal, kept on reopen', () => {
        const made = sealed();
        closeCycle(made);
        const marked = fs.readFileSync(path.join(made.root, SEALED_PLAN), 'utf8');
        expect(marked).toContain('awm-qa-complete');

        const { runId } = openCycle(made.root);
        expect(readPhaseState(made.root)).toEqual({ frozen: false });

        bindRun(made.root, runId, made.root);
        made.put(SEALED_PLAN, `${marked}- [x] more\n`);
        made.snapshot('fix: more');
        expect(runCli(['sensors', 'run'], made.root).status).toBe(0);
        accreditReviews(made.root, runId);
        expect(sealCycle(made.root, runId, { plan: SEALED_PLAN })).toMatchObject({ status: 'sealed' });

        reopenCycle(made.root, runId);
        expect(fs.readFileSync(path.join(made.root, SEALED_PLAN), 'utf8')).toContain('awm-qa-complete');
    });

    it('certifies the rework after a closed run', () => {
        const made = sealed();
        closeCycle(made);
        const rework = sealRework(made);
        closeCycle(rework);

        expect(runChangeNew(rework.root, 'feature', { base: 'main' }, { now })).toMatchObject({ code: 0, stderr: '' });
    });
});

describe('what reaches the delivery base after the run opened', () => {
    /** The base changes `shared.txt` after `open` and the branch merges it; `then` runs before the candidate is reviewed. */
    const merged = (then: (built: SealedRepo, upstream: string) => void = () => undefined): SealedRepo & { upstream: string } => {
        let upstream = '';
        const made = sealed({
            beforeSeal: (built) => {
                built.git('checkout', '-q', 'main');
                built.put('shared.txt', 'upstream\n');
                built.snapshot('feat: upstream');
                upstream = built.git('rev-parse', 'HEAD');
                built.git('checkout', '-q', 'feat/x');
                built.git('merge', '-q', '--no-edit', 'main');
                then(built, upstream);
            },
        });
        closeCycle(made);
        return Object.assign(made, { upstream });
    };

    it.each<[string, (built: SealedRepo, upstream: string) => void]>([
        ['merged the base', () => undefined],
        ['partly undid what the base brought', (built) => { built.put('shared.txt', 'upstream, rewritten\n'); built.snapshot('fix: rewrite'); }],
        ['undid all of what the base brought', (built, upstream) => { built.git('revert', '--no-edit', upstream); }],
    ])('measures QA from the merge base of that moment for a branch that %s, and certifies what it read', (name, then) => {
        const made = merged(then);

        const { base } = readApproval(made.root, made.runId)!;
        expect(base).toBe(made.upstream);
        const read = Object.keys(candidateChanges(made.root, base));
        if (name === 'merged the base') expect(read).not.toContain('shared.txt');
        else expect(read).toContain('shared.txt');
        expect(runChangeNew(made.root, 'feature', { base: 'main' }, { now })).toMatchObject({ code: 0, stderr: '' });
    });

    it('asks for the reviews again when the delivery base moves over the branch between the verdicts and the seal', () => {
        const made = makeNativeRepo({ negotiated: true, branch: 'feat/x' });
        repo = made;
        put('.awm/sensors.json', JSON.stringify({ schemaVersion: 3, mode: 'opt-out', reason: 'declared' }));
        git('add', '-f', '.awm/sensors.json');
        git('add', '-A');
        git('commit', '-q', '-m', 'chore: sensors');
        const first = git('rev-parse', 'HEAD');
        commit('work.txt');
        accreditReviews(made.root, made.runId);
        git('branch', '-q', '-f', 'main', first);

        expect(sealCycle(made.root, made.runId)).toMatchObject({ status: 'rejected', reasons: ['verdict-stale'] });
    });

    it('refuses what the delivery base takes after the seal when the rest of the branch undid it', () => {
        // The first commit reaches the base after QA: against it the branch deletes a file QA saw neither added nor deleted.
        let partial = '';
        const made = sealed({
            beforeSeal: (built) => {
                built.put('half.txt', 'half\n');
                built.snapshot('feat: half');
                partial = built.git('rev-parse', 'HEAD');
                built.git('rm', '-q', 'half.txt');
                built.git('commit', '-q', '-m', 'fix: drop half');
            },
        });
        closeCycle(made);
        made.git('branch', '-q', '-f', 'main', partial);

        for (const refresh of [false, true]) {
            const refused = runChangeNew(made.root, 'feature', { base: 'main', ...(refresh ? { refresh: true } : {}) }, { now });
            uncertified(refused);
            expect(refused.stderr).toContain('half.txt');
            expect(refused.stderr).toContain(`awm cycle open --flow <id> --base ${partial}`);
        }
        const verdict = runChangeValidate(made.root, undefined, { base: 'main', json: true });
        expect(verdict.code).toBe(2);
        expect(verdict.stdout).toContain('half.txt');
    });

    it('keeps measuring from where the run started on a trunk whose remote already carries the work', () => {
        const published = (built: { git: (...args: string[]) => string }) => { built.git('update-ref', 'refs/remotes/origin/main', 'HEAD'); };
        // The remote exists at `open`, so it is the delivery ref the run follows; then it receives the work.
        const made = sealed({ branch: undefined, beforeOpen: published, beforeSeal: published });
        const start = made.git('rev-list', '--max-parents=0', 'HEAD');
        expect(JSON.parse(fs.readFileSync(path.join(commonCycleDir(made.root, made.runId), 'owner.json'), 'utf8')).baseRef).toBe('refs/remotes/origin/main');

        expect(readApproval(made.root, made.runId)!.base).toBe(start);
    });
});

/** Replaces the pending narrative of the record, as `cycle apply --phase record` receives it. */
const applyNarrative = (made: SealedRepo, ...flags: string[]) => {
    const file = path.join(made.root, ...record.split('/'));
    const text = fs.readFileSync(file, 'utf8');
    return applyCli(made, 'record', { path: record, priorDigest: bytesDigest(Buffer.from(text)), content: text.split(PENDING_MARKER).join('filled') }, ...flags);
};

describe('a run opened and never bound', () => {
    const abandon = (runId: string): { next: string } => {
        const dropped = runCli(['cycle', 'abandon', '--run', runId, '--reason', 'opened twice'], repo.root);
        expect({ status: dropped.status, stderr: dropped.stderr }).toEqual({ status: 0, stderr: '' });
        return JSON.parse(dropped.stdout) as { next: string };
    };

    it('blocks while it is open, names abandon, and once dropped leaves the covering seal in force', () => {
        const made = sealed();
        closeCycle(made);
        const { runId } = openCycle(made.root);

        const refused = runChangeNew(made.root, 'feature', { base: 'main' }, { now });

        uncertified(refused);
        expect(refused.stderr).toContain(`awm cycle abandon --run ${runId}`);
        expect(refused.stderr).toContain(`the seal of run ${made.runId} in force`);
        expect(abandon(runId).next).toContain('stays in force');
        expect(runChangeNew(made.root, 'feature', { base: 'main' }, { now })).toMatchObject({ code: 0, stderr: '' });
        expect(applyNarrative(made).body).toMatchObject({ status: 'applied' });
    });

    it('still counts once dropped where no seal covers the branch', () => {
        protocolInstalled();
        abandon(openCycle(repo.root).runId);

        const refused = create();

        uncertified(refused);
        expect(refused.stderr).toContain('was abandoned');
    });

    it('does not spare the seal from a run that was bound and then dropped', () => {
        const made = sealed();
        closeCycle(made);
        const { runId } = openCycle(made.root);
        bindRun(made.root, runId, made.root);
        expect(abandon(runId).next).toContain('needs a sealed run of its own');

        const refused = runChangeNew(made.root, 'feature', { base: 'main' }, { now });

        uncertified(refused);
        expect(refused.stderr).toContain('was abandoned');
    });

    /** A run opened with HEAD detached, so no branch name says where it belongs; `then` follows its opening. */
    const detached = (then: (runId: string) => void): void => {
        protocolInstalled();
        git('checkout', '-q', '--detach');
        const { runId } = openCycle(repo.root);
        then(runId);
        git('checkout', '-q', '-b', 'feat/declared', 'main');
        declare();
    };

    it('does not apply to any branch once dropped, having no branch to name it', () => {
        detached((runId) => { abandon(runId); });

        expect(validate()).toMatchObject({ code: 0, state: 'exempt' });
        git('checkout', '-q', 'feat/x');
        const refused = create();
        uncertified(refused);
        expect(refused.stderr).not.toContain('was abandoned');
    });

    it('keeps applying while it is open', () => {
        detached(() => undefined);

        expect(validate()).toMatchObject({ code: 2, codes: ['cycle-not-sealed'] });
    });
});

describe('cycle apply --phase record holds the coverage of change new --refresh', () => {
    it.each<[string, (made: SealedRepo, partial: string) => void]>([
        ['the delivery base took commits of the branch', (made, partial) => { made.git('branch', '-q', '-f', 'main', partial); }],
        ['another run of the branch is open', (made) => { openCycle(made.root); }],
    ])('refuses once %s', (_name, uncover) => {
        let partial = '';
        const made = sealed({
            beforeSeal: (built) => {
                built.put('half.txt', 'half\n');
                built.snapshot('feat: half');
                partial = built.git('rev-parse', 'HEAD');
                built.git('rm', '-q', 'half.txt');
                built.git('commit', '-q', '-m', 'fix: drop half');
            },
        });
        closeCycle(made);
        expect(runChangeNew(made.root, 'feature', { base: 'main' }, { now })).toMatchObject({ code: 0, stderr: '' });
        uncover(made, partial);
        uncertified(runChangeNew(made.root, 'feature', { base: 'main', refresh: true }, { now }));
        const before = fs.readFileSync(path.join(made.root, record), 'utf8');

        const refused = applyNarrative(made);

        expect(refused.status).toBe(1);
        expect(refused.body).toMatchObject({ status: 'rejected', reasons: ['cycle-not-sealed'], details: [{ paths: [record] }] });
        expect(fs.readFileSync(path.join(made.root, record), 'utf8')).toBe(before);
    });
});

/** On the branch in place: a run opened with `flags`, one commit of work, its QA, seal and closure. */
function cycleOn(made: SealedRepo, ...flags: string[]): SealedRepo {
    const opened = runCli(['cycle', 'open', '--flow', 'development-process', ...flags], repo.root);
    const { runId } = JSON.parse(opened.stdout) as { runId: string };
    bindRun(repo.root, runId, repo.root);
    commit('work.txt');
    expect(JSON.parse(runCli(['sensors', 'run'], repo.root).stdout)).toMatchObject({ overall: 'pass' });
    accreditReviews(repo.root, runId);
    expect(sealCycle(repo.root, runId)).toMatchObject({ status: 'sealed' });
    expect(runCli(['cycle', 'finish', '--phase', 'close', '--run', runId], repo.root).status).toBe(0);
    git('add', '-A', '--', 'docs/awm');
    git('commit', '-q', '-m', 'chore: record');
    return { ...made, runId };
}

/** `parent` carries one commit over `main`, and `feat/x` is cut from it. */
function stackedBranches(parentWork = true): SealedRepo {
    const made = sealed({ branch: undefined });
    closeCycle(made);
    git('checkout', '-q', '-b', 'parent');
    if (parentWork) commit('parent.txt');
    git('checkout', '-q', '-b', 'feat/x');
    return made;
}

describe('cycle apply --phase record takes --base as change new does', () => {
    const newRecord = (base?: string) => runChangeNew(repo.root, 'feature', base === undefined ? {} : { base }, { now });

    it.each<[string, () => string]>([
        ['a commit id', () => git('rev-parse', 'parent')],
        ['a tag', () => { git('tag', 'v-parent', 'parent'); return 'v-parent'; }],
    ])('applies on a stacked branch whose run was opened against %s', (_name, pinned) => {
        const made = stackedBranches();
        const base = pinned();
        const run = cycleOn(made, '--base', base);
        expect(newRecord(base)).toMatchObject({ code: 0, stderr: '' });

        // Without it the default base is `main`, which this run does not cover from: as change new --refresh.
        for (const refused of [applyNarrative(run), applyNarrative(run, '--base', 'main')]) {
            expect(refused.body).toMatchObject({ status: 'rejected', reasons: ['cycle-not-sealed'], details: [{ paths: [record] }] });
        }
        expect(applyNarrative(run, '--base', base).body).toEqual({ status: 'applied', path: record });
    });

    it('applies with a base other than the one the run was opened against', () => {
        const run = cycleOn(stackedBranches());
        expect(newRecord('parent')).toMatchObject({ code: 0, stderr: '' });

        expect(applyNarrative(run, '--base', 'parent').body).toEqual({ status: 'applied', path: record });
    });

    it('applies in a repository whose delivery branch is not a default one', () => {
        const made = sealed({ branch: undefined });
        closeCycle(made);
        git('branch', '-q', '-m', 'main', 'develop');
        git('checkout', '-q', '-b', 'feat/x');
        const run = cycleOn(made);
        expect(newRecord().stderr).toMatch(/^base-unresolved:/);
        expect(newRecord('develop')).toMatchObject({ code: 0, stderr: '' });

        const bare = applyNarrative(run);
        expect(bare.body).toMatchObject({ status: 'rejected', reasons: ['base-unresolved'] });
        expect(bare.body.details[0].next).toContain('--base <ref>');
        expect(applyNarrative(run, '--base', 'develop').body).toEqual({ status: 'applied', path: record });
    });

    it('validates it as change new does, and only for the record phase', () => {
        const run = cycleOn(stackedBranches(), '--base', 'parent');
        expect(newRecord('parent')).toMatchObject({ code: 0, stderr: '' });

        expect(applyNarrative(run, '--base', 'HEAD~1').body).toMatchObject({ status: 'rejected', reasons: ['invalid-input'] });
        expect(applyNarrative(run, '--base', 'no-such').body).toMatchObject({ status: 'rejected', reasons: ['base-unresolved'] });
        const docs = applyCli(run, 'docs', { path: 'docs/x.md', priorDigest: null, content: 'x' }, '--base', 'parent');
        expect(docs.status).toBe(1);
        expect(docs.stderr).toContain('--base only applies');
        openCycle(repo.root);
        expect(applyNarrative(run, '--base', 'parent').body).toMatchObject({ status: 'rejected', reasons: ['cycle-not-sealed'] });
    });
});

describe('a branch stacked on another', () => {
    /** The run of `feat/x` was opened with `--base parent`. */
    const stacked = (parentWork = true): SealedRepo => cycleOn(stackedBranches(parentWork), '--base', 'parent');

    it.each(['HEAD', 'feat/x'])('is not on the trunk because its run was opened against %s', (ref) => {
        const run = cycleOn(stackedBranches(), '--base', ref);
        const { base } = readApproval(repo.root, run.runId)!;

        const refused = runChangeNew(repo.root, 'feature', { base: 'main' }, { now });

        uncertified(refused);
        expect(refused.stderr).not.toContain(`\`--base ${base}\``);
        expect(refused.stderr).not.toContain('on this trunk');
    });

    it('names the base of the run first, which certifies with the seal it has', () => {
        const made = stacked();

        const refused = runChangeNew(made.root, 'feature', { base: 'main' }, { now });

        uncertified(refused);
        expect(refused.stderr).toContain('delivered onto parent');
        expect(refused.stderr.indexOf('`--base parent`')).toBeGreaterThan(-1);
        expect(refused.stderr.indexOf('`--base parent`')).toBeLessThan(refused.stderr.indexOf('awm cycle open'));
        const verdict = runChangeValidate(made.root, undefined, { base: 'main', json: true });
        expect(verdict.stdout).toContain('--base parent');
        expect(runChangeNew(made.root, 'feature', { base: 'parent' }, { now })).toMatchObject({ code: 0, stderr: '' });
        // What apply proposes is an option it has.
        const bare = applyNarrative(made);
        expect(bare.body).toMatchObject({ status: 'rejected', reasons: ['cycle-not-sealed'] });
        expect(bare.body.details[0].next).toContain('`--base parent`');
        expect(applyNarrative(made, '--base', 'parent').body).toMatchObject({ status: 'applied' });
    });

    it('never offers a ref that is behind the delivery base asked for', () => {
        // `parent` stayed where the run started while the delivery base took part of the branch.
        const made = stacked(false);
        git('branch', '-q', '-f', 'main', 'HEAD~1');

        const refused = runChangeNew(made.root, 'feature', { base: 'main' }, { now });

        uncertified(refused);
        expect(refused.stderr).not.toContain('--base parent');
    });

    it('does not offer it when it would not certify either', () => {
        const made = stacked();
        openCycle(made.root);
        // An open run holds the branch whatever the base.
        const refused = runChangeNew(made.root, 'feature', { base: 'main' }, { now });

        uncertified(refused);
        expect(refused.stderr).not.toContain('--base parent');
    });
});

describe('a delivery base that moved under a QA base that did not follow it', () => {
    const open = (args: string[]): string => {
        const opened = runCli(['cycle', 'open', '--flow', 'development-process', ...args], repo.root);
        expect({ status: opened.status, stderr: opened.stderr }).toEqual({ status: 0, stderr: '' });
        const { runId } = JSON.parse(opened.stdout) as { runId: string };
        bindRun(repo.root, runId, repo.root);
        return runId;
    };
    const qa = (runId: string): void => {
        expect(JSON.parse(runCli(['sensors', 'run'], repo.root).stdout)).toMatchObject({ overall: 'pass' });
        accreditReviews(repo.root, runId);
        expect(sealCycle(repo.root, runId)).toMatchObject({ status: 'sealed', approval: { level: 'certified' } });
    };
    const close = (runId: string): void => {
        expect(runCli(['cycle', 'finish', '--phase', 'close', '--run', runId], repo.root).status).toBe(0);
        git('add', '-A', '--', 'docs/awm');
        git('commit', '-q', '-m', 'chore: record');
    };
    const deliver = (): CommandResult => runChangeNew(repo.root, 'feature', { base: 'trunk' }, { now });

    /**
     * A repository whose base is no default candidate. After `open`, `trunk` changes two lines, the branch merges it
     * and puts one of them back; then the run is reviewed and sealed.
     */
    function undone(args: (fork: string) => string[]): { fork: string; runId: string } {
        repo = makeAuditRepo();
        installRegistry(repo);
        git('branch', '-m', 'main', 'trunk');
        put('.awm/sensors.json', JSON.stringify({
            schemaVersion: 3, mode: 'project-sensors', sensors: {
                unit: { source: 'project', enabled: true, fast: true, formatter: 'exit-code', command: { executable: 'node', resolution: 'path', args: ['-e', '0'] } },
            },
        }));
        put('shared.txt', 'one\ntwo\n');
        git('add', '-f', '.awm/sensors.json', 'shared.txt');
        git('commit', '-q', '-m', 'chore: base');
        const fork = git('rev-parse', 'HEAD');
        git('checkout', '-q', '-b', 'feat/x');
        const runId = open(args(fork));
        git('checkout', '-q', 'trunk');
        put('shared.txt', 'one upstream\ntwo upstream\n');
        git('commit', '-q', '-m', 'feat: upstream', 'shared.txt');
        git('checkout', '-q', 'feat/x');
        commit('work.txt');
        git('merge', '-q', '--no-edit', 'trunk');
        put('shared.txt', 'one\ntwo upstream\n');
        git('commit', '-q', '-m', 'fix: put one line back', 'shared.txt');
        qa(runId);
        return { fork, runId };
    }

    it.each<[string, (fork: string) => string[], boolean]>([
        ['a QA base pinned to a commit', (fork) => ['--base', fork], true],
        ['no delivery base to follow', () => [], true],
        ['a seal not closed yet', (fork) => ['--base', fork], false],
    ])('refuses a partial revert of what the base brought, with %s, and its remedy gets out', (_name, args, closed) => {
        const { fork, runId } = undone(args);
        expect(readApproval(repo.root, runId)!.base).toBe(fork);
        if (closed) close(runId);
        const mergeBase = git('merge-base', 'trunk', 'HEAD');

        const refused = deliver();

        uncertified(refused);
        expect(refused.stderr).toContain('shared.txt');
        expect(refused.stderr).not.toContain('work.txt');
        expect(refused.stderr).toContain(`also changed in the delivery base after ${fork.slice(0, 12)}`);
        const verdict = runChangeValidate(repo.root, undefined, { base: 'trunk', json: true });
        expect(verdict.code).toBe(2);
        expect(verdict.stdout).toContain('shared.txt');

        // Naming the older base would certify what the trunk already holds as part of this branch: never offered.
        expect(refused.stderr).not.toContain(`--base ${fork}`);
        // Exactly what the refusal prints: close first when it says so, then a run from the base it names.
        const closing = /awm cycle finish --run ([0-9a-f-]{36}) --phase close/.exec(refused.stderr);
        expect(closing?.[1]).toBe(closed ? undefined : runId);
        if (closing) close(closing[1]);
        const named = /awm cycle open --flow <id> --base ([0-9a-f]{40})/.exec(refused.stderr)?.[1];
        expect(named).toBe(mergeBase);
        const again = open(['--base', named!]);
        qa(again);
        close(again);

        expect(deliver()).toMatchObject({ code: 0, stderr: '' });
    });
});

describe('a trunk without a remote', () => {
    it('names --base when HEAD is the delivery base itself, and certifies from where the work starts', () => {
        const made = sealed({ branch: undefined });
        closeCycle(made);
        const start = made.git('rev-list', '--max-parents=0', 'HEAD');

        const refused = runChangeNew(made.root, 'feature', {}, { now });
        uncertified(refused);
        expect(refused.stderr).toMatch(/remedy: .*--base <ref>/);

        expect(runChangeNew(made.root, 'feature', { base: start }, { now })).toMatchObject({ code: 0, stderr: '' });
        expect(applyNarrative(made, '--base', start).body).toMatchObject({ status: 'applied' });
    });

    it('names where the run read from when a narrower --base leaves a file half seen', () => {
        let narrow = '';
        const made = sealed({
            branch: undefined,
            beforeSeal: (built) => {
                built.put('twice.txt', 'one\n');
                built.snapshot('feat: one');
                narrow = built.git('rev-parse', 'HEAD');
                built.put('twice.txt', 'two\n');
                built.snapshot('fix: two');
            },
        });
        closeCycle(made);
        const { base } = readApproval(made.root, made.runId)!;

        // On the trunk the default base is HEAD itself, which no seal can cover from: name where the seal does.
        expect(runChangeNew(made.root, 'feature', {}, { now }).stderr).toContain(`\`--base ${base}\``);
        const refused = runChangeNew(made.root, 'feature', { base: narrow }, { now });

        uncertified(refused);
        expect(refused.stderr.indexOf(`\`--base ${base}\``)).toBeGreaterThan(-1);
        expect(refused.stderr.indexOf(`\`--base ${base}\``)).toBeLessThan(refused.stderr.indexOf('awm cycle open'));
        expect(runChangeNew(made.root, 'feature', { base }, { now })).toMatchObject({ code: 0, stderr: '' });
    });
});

describe('a seal held by this checkout under another path', () => {
    it('neither certifies nor lets a trailer exempt the branch after the checkout is renamed', () => {
        const made = sealed({
            certified: false,
            beforeSeal: (built) => {
                const hook = path.join(built.root, '.git', 'hooks', 'commit-msg');
                fs.mkdirSync(path.dirname(hook), { recursive: true });
                fs.writeFileSync(hook, '#!/bin/sh\ngit interpret-trailers --in-place --trailer "Change-Record: none" "$1"\n', { mode: 0o755 });
                built.git('reset', '-q', '--soft', 'main');
                built.git('commit', '-q', '-m', 'feat: candidate');
            },
        });
        closeCycle(made);
        made.registry!.remove();
        const original = made.root;
        const renamed = `${original}-renamed`;
        fs.renameSync(original, renamed);
        try {
            const verdict = runChangeValidate(renamed, undefined, { base: 'main', json: true });
            expect(verdict.code).toBe(2);
            expect(verdict.stdout).toContain('cycle-not-deliverable');
            const refused = runChangeNew(renamed, 'feature', { base: 'main' }, { now });
            expect(refused.stderr).toMatch(/^cycle-not-deliverable: .*seal-foreign-checkout/);
        } finally { fs.renameSync(renamed, original); }
    });
});

describe('what cannot be read requires the seal or counts as lost', () => {
    it('requires the seal when the registry configuration cannot be read', () => {
        historicProject();
        fs.mkdirSync(process.env.AWM_HOME!, { recursive: true });
        fs.writeFileSync(path.join(process.env.AWM_HOME!, 'registries.json'), 'not json');

        const refused = create();

        uncertified(refused);
        expect(refused.stderr).toContain('the registry configuration cannot be read');
    });

    it.each(['state.json', 'approval.json'])('reports the seal of the branch as lost when its %s cannot be read', (file) => {
        const made = sealed();
        closeCycle(made);
        fs.writeFileSync(path.join(made.root, '.awm', 'evidence', 'cycles', made.runId, file), 'broken');

        const refused = runChangeNew(made.root, 'feature', { base: 'main' }, { now });

        expect(refused.stderr).toMatch(new RegExp(`^seal-lost: the seal of run ${made.runId}`));
    });
});

describe('projects without the protocol keep the historic rules', () => {
    it('certifies with a receipt for HEAD when no registry is configured', () => {
        historicProject();

        historic(create());
    });

    it('certifies with a receipt for HEAD when the configured registry does not declare the protocol', () => {
        historicProject();
        installRegistry(repo, {});

        historic(create());
    });

    it('keeps exempting on one commit with the trailer', () => {
        historicProject();
        declare();
        commit('b.txt');

        expect(validate()).toMatchObject({ code: 0, state: 'exempt' });
    });

    it('takes no obligation from a run that negotiated nothing and was abandoned', () => {
        historicProject();
        const { runId, protocol } = openCycle(repo.root);
        expect(protocol).toBeNull();
        bindRun(repo.root, runId, repo.root);
        expect(runCli(['cycle', 'abandon', '--run', runId, '--reason', 'wrong flow'], repo.root).status).toBe(0);
        git('add', '-A', '--', 'docs/awm');
        git('commit', '-q', '-m', 'chore: record');
        declare();

        expect(validate()).toMatchObject({ code: 0, state: 'exempt' });
        historic(create());
    });

    it('leaves a branch free once every run of the repository closed and the registry is gone', () => {
        const made = sealed();
        closeCycle(made);
        made.registry!.remove();
        git('checkout', '-q', '-b', 'feat/other', 'main');
        commit('other.txt');

        historic(create());
    });
});

describe('change validate keeps structure, certification and exemption apart', () => {
    it('asks for no local QA state to validate the record a branch adds', () => {
        historicProject();
        historic(create());
        const file = path.join(repo.root, record);
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').split('AWM-PENDING').join('filled'));
        git('add', '-A', '--', 'docs/changes');
        git('commit', '-q', '-m', 'docs(changes): feature');
        installRegistry(repo);

        const verdict = validate();

        expect(verdict.codes.filter((code) => code.startsWith('cycle-'))).toEqual([]);
    });

    it('exempts under the protocol only when every non-merge commit carries the trailer', () => {
        protocolInstalled();
        declare();

        expect(validate()).toMatchObject({ code: 2, state: 'invalid', codes: ['record-missing'] });

        git('reset', '-q', '--hard', 'main');
        git('commit', '-q', '--allow-empty', '-m', DECLARED);
        git('commit', '-q', '--allow-empty', '-m', 'chore: more\n\nChange-Record: none');
        git('checkout', '-q', '-b', 'side', 'main');
        commit('side.txt', 'feat: side\n\nChange-Record: none');
        git('checkout', '-q', 'feat/x');
        // The merge commit itself needs none: it is the documented limit of the rule.
        git('merge', '-q', '--no-ff', '--no-edit', 'side');

        expect(validate()).toMatchObject({ code: 0, state: 'exempt' });
    });

    it('never exempts a branch whose run is still open, even with the trailer on every commit', () => {
        const made = makeNativeRepo({ negotiated: true, branch: 'feat/x' });
        repo = made;
        declare();

        expect(validate()).toMatchObject({ code: 2, codes: ['cycle-not-sealed'] });
    });

    /** A sealed candidate whose every commit, the administrative ones too, carries the trailer. */
    const declaredCycle = (options: Parameters<typeof makeSealedRepo>[0] = {}): SealedRepo => sealed({
        ...options,
        beforeSeal: (built) => {
            const hook = path.join(built.root, '.git', 'hooks', 'commit-msg');
            fs.mkdirSync(path.dirname(hook), { recursive: true });
            fs.writeFileSync(hook, '#!/bin/sh\ngit interpret-trailers --in-place --trailer "Change-Record: none" "$1"\n', { mode: 0o755 });
            built.git('reset', '-q', '--soft', 'main');
            built.git('commit', '-q', '-m', 'feat: candidate');
        },
    });

    it.each<[string, Parameters<typeof makeSealedRepo>[0], boolean, string]>([
        ['limited', { certified: false }, true, 'not-certified'],
        ['sealed but not closed', {}, false, 'cycle-not-closed'],
    ])('never exempts a %s run, even with the trailer on every commit', (_name, options, close, code) => {
        const made = declaredCycle(options);
        if (close) closeCycle(made);

        expect(validate()).toMatchObject({ code: 2, codes: [code] });
    });

    it('exempts a certified, closed and deliverable run that adds no record when every commit declares it', () => {
        closeCycle(declaredCycle());

        expect(validate()).toMatchObject({ code: 0, state: 'exempt' });
    });
});

describe('the pair suspension names the way out of an unsealed run', () => {
    it('names cycle abandon with the run id', () => {
        const made = openRunOnBranch();
        made.registry!.publish({ protocols: [PROTOCOL], overrides: [] });

        const resumed = runCli(['cycle', 'resume', '--run', made.runId], repo.root);

        expect(resumed.status).toBe(1);
        expect(resumed.stderr).toContain(`awm cycle abandon --run ${made.runId} --reason <text>`);
    });
});
