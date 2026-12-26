// Amendment A1 (25-12-2026): a certified Change Record exists only behind a seal. Which branches carry the work of a run
// is never deduced from Git, so whatever no sealed run covers is refused.
import fs from 'fs';
import path from 'path';
import { runChangeNew, runChangeValidate } from '../../../src/commands/change';
import { bindRun } from '../../../src/core/audit/binding';
import { sealCycle } from '../../../src/core/evidence/approval';
import { readApproval } from '../../../src/core/evidence/approval-record';
import { bytesDigest } from '../../../src/core/evidence/write-policy';
import { PENDING_MARKER } from '../../../src/core/changes/types';
import type { CommandResult } from '../../../src/core/command-result';
import { makeAuditRepo, type AuditRepo } from '../../helpers/audit-fixture';
import { accreditReviews, applyCli, closeCycle, installRegistry, makeSealedRepo, openCycle, runCli, type SealedRepo } from '../../helpers/native-fixture';

let repo: AuditRepo;
afterEach(() => { repo.cleanup(); });

const now = () => new Date('2026-10-17T12:00:00.000Z');
const record = 'docs/changes/2026-10-17-feature.md';

const git = (...args: string[]): string => repo.git(...args);
const put = (file: string, content = `${file}\n`): void => {
    fs.mkdirSync(path.dirname(path.join(repo.root, file)), { recursive: true });
    fs.writeFileSync(path.join(repo.root, file), content);
};
const commit = (file: string, message = `feat: ${file}`): void => { put(file); git('add', '--', file); git('commit', '-q', '-m', message); };
const uncertified = (result: CommandResult, code = 'cycle-not-sealed'): void => {
    expect({ code: result.code, stdout: result.stdout }).toEqual({ code: 2, stdout: '' });
    expect(result.stderr).toMatch(new RegExp(`^${code}: .*\\n  remedy: .+\\n$`));
};

const sealed = (options: Parameters<typeof makeSealedRepo>[0] = {}): SealedRepo => {
    const made = makeSealedRepo({ certified: true, negotiated: true, branch: 'feat/x', ...options });
    repo = made;
    return made;
};

/** Replaces the pending narrative of the record, as `cycle apply --phase record` receives it. */
const applyNarrative = (made: SealedRepo, ...flags: string[]) => {
    const file = path.join(made.root, ...record.split('/'));
    const text = fs.readFileSync(file, 'utf8');
    return applyCli(made, 'record', { path: record, priorDigest: bytesDigest(Buffer.from(text)), content: text.split(PENDING_MARKER).join('filled') }, ...flags);
};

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
