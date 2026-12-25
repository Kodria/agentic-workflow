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
import { readPhaseState } from '../../../src/core/evidence/phase-state';
import type { CommandResult } from '../../../src/core/command-result';
import { makeAuditRepo, commonCycleDir, type AuditRepo } from '../../helpers/audit-fixture';
import {
    accreditReviews, closeCycle, installRegistry, makeNativeRepo, makeSealedRepo, openCycle, PROTOCOL, runCli, SEALED_PLAN, sealRework,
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

        const runId = sealOver('--base', 'trunk');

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
    /** The base changes `shared.txt` after `open` and the branch merges it; `then` runs before the candidate is sealed. */
    const merged = (then: (built: SealedRepo, upstream: string) => void = () => undefined): SealedRepo => {
        const made = sealed({
            beforeSeal: (built) => {
                built.git('checkout', '-q', 'main');
                built.put('shared.txt', 'upstream\n');
                built.snapshot('feat: upstream');
                const upstream = built.git('rev-parse', 'HEAD');
                built.git('checkout', '-q', 'feat/x');
                built.git('merge', '-q', '--no-edit', 'main');
                then(built, upstream);
            },
        });
        closeCycle(made);
        return made;
    };
    const undone = (): SealedRepo => merged((built, upstream) => { built.git('revert', '--no-edit', upstream); });

    it('certifies a branch that merged the base', () => {
        const made = merged();

        expect(runChangeNew(made.root, 'feature', { base: 'main' }, { now })).toMatchObject({ code: 0, stderr: '' });
    });

    it('refuses one that undid what the base brought: the file is not in what QA read, and the refusal names it', () => {
        const made = undone();
        const mergeBase = made.git('merge-base', 'main', 'HEAD');
        const approval = readApproval(made.root, made.runId)!;
        expect(Object.keys(candidateChanges(made.root, approval.base))).not.toContain('shared.txt');

        for (const refresh of [false, true]) {
            const refused = runChangeNew(made.root, 'feature', { base: 'main', ...(refresh ? { refresh: true } : {}) }, { now });
            uncertified(refused);
            expect(refused.stderr).toContain('shared.txt');
            expect(refused.stderr).toContain(`awm cycle open --flow <id> --base ${mergeBase}`);
        }
        const verdict = runChangeValidate(made.root, undefined, { base: 'main', json: true });
        expect(verdict.code).toBe(2);
        expect(verdict.stdout).toContain('shared.txt');
    });

    it('still refuses it after the base moves again and is merged after the seal with only an authorized document', () => {
        const made = undone();
        made.git('checkout', '-q', 'main');
        made.put('AGENTS.md', '# Agents, upstream\n');
        made.snapshot('docs: upstream notes');
        made.git('checkout', '-q', 'feat/x');
        made.git('merge', '-q', '--no-edit', 'main');

        const refused = runChangeNew(made.root, 'feature', { base: 'main' }, { now });
        uncertified(refused);
        expect(refused.stderr).toContain('shared.txt');
        expect(refused.stderr).not.toContain('AGENTS.md');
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
