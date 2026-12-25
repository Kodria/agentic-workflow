// Amendment A1 (25-12-2026): a certified Change Record exists only behind a seal. Which branches carry the work of a run
// is never deduced from Git, so whatever no sealed run covers is refused.
import fs from 'fs';
import path from 'path';
import { runChangeNew, runChangeValidate } from '../../../src/commands/change';
import { buildReceipt, writeReceipt } from '../../../src/core/changes/receipt';
import type { CommandResult } from '../../../src/core/command-result';
import { makeAuditRepo, commonCycleDir, type AuditRepo } from '../../helpers/audit-fixture';
import {
    closeCycle, installRegistry, makeNativeRepo, makeSealedRepo, PROTOCOL, runCli, type InstalledRegistry, type NativeRepo, type SealedRepo,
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
