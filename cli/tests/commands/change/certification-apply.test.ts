// Amendment A1 (25-12-2026): a certified Change Record exists only behind a seal. Which branches carry the work of a run
// is never deduced from Git, so whatever no sealed run covers is refused.
import fs from 'fs';
import path from 'path';
import { runChangeNew, runChangeValidate } from '../../../src/commands/change';
import { buildReceipt, writeReceipt } from '../../../src/core/changes/receipt';
import { bindRun } from '../../../src/core/audit/binding';
import { sealCycle } from '../../../src/core/evidence/approval';
import { bytesDigest } from '../../../src/core/evidence/write-policy';
import { PENDING_MARKER } from '../../../src/core/changes/types';
import type { CommandResult } from '../../../src/core/command-result';
import { makeAuditRepo, type AuditRepo } from '../../helpers/audit-fixture';
import { accreditReviews, applyCli, closeCycle, installRegistry, makeSealedRepo, openCycle, runCli, type InstalledRegistry, type SealedRepo } from '../../helpers/native-fixture';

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
const validate = (): { code: number; state: string; codes: string[] } => {
    const result = runChangeValidate(repo.root, undefined, { base: 'main', json: true });
    const report = JSON.parse(result.stdout) as { state: string; records: Array<{ diagnostics: Array<{ code: string }> }> };
    return { code: result.code, state: report.state, codes: report.records.flatMap((entry) => entry.diagnostics.map((d) => d.code)) };
};

/** A repository with the protocol installed and no run at all, on `feat/x` with one commit. */
function protocolInstalled(): InstalledRegistry {
    repo = makeAuditRepo();
    const registry = installRegistry(repo);
    git('checkout', '-q', '-b', 'feat/x');
    commit('a.txt');
    return registry;
}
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
