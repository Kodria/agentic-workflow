import fs from 'fs';
import os from 'os';
import path from 'path';
import childProcess, { execFileSync } from 'child_process';
import { emptyGitConfig, makeHiddenSubmodule } from './helpers';
import { appendRunEvents, bindRun, openRun, resumeRun, observeEvent } from '../../../src/core/audit/binding';
import { readRun } from '../../../src/core/audit/read';
import { appendSessionEvents, bindSession, resolveSession } from '../../../src/core/audit/sessions';
import { auditFile, auditLines, check, commonCycleDir, makeAuditRepo, openOptions, type AuditRepo } from '../../helpers/audit-fixture';
import { REASON_GIT_FAILED, REASON_NOT_REPO, RUNTIME_STATE_EXCLUDES, gitState } from '../../../src/core/changes/worktree';
import { programName } from '../../helpers/program-name';
import { runCli } from '../../helpers/native-fixture';
import { symlinkTest } from '../../helpers/platform';
import { acceptPolicy, bytesDigest, parseProposal, policyAt, proposePolicy, writableBy, writeAuthorized } from '../../../src/core/evidence/write-policy';
import { verifyDelivery } from '../../../src/core/evidence/delivery';
import { applyPatch } from '../../../src/core/evidence/post-qa';
import { makeSealedRepo, type SealedRepo } from '../../helpers/native-fixture';

const posixTest = process.platform === 'win32' ? it.skip : it;

const ENV_KEYS = ['HOME', 'AWM_HOME', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM'];
const ORIGINAL = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
let saved: Record<string, string | undefined> = {};
let root: string; let home: string;
// Jest's sandboxed `process.env` is a copy that children do not see, so the child's environment is passed explicitly.
const gitEnv = () => ({ ...process.env, HOME: home, GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig'), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_NOSYSTEM: '1' });
const g = (...args: string[]) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8', env: gitEnv() }).trim();
const real = childProcess.execFileSync;
let spy: jest.SpyInstance | undefined;

beforeEach(() => {
    saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-home-'));
    Object.assign(process.env, { HOME: home, AWM_HOME: path.join(home, '.awm'), GIT_CONFIG_GLOBAL: emptyGitConfig(home), GIT_CONFIG_NOSYSTEM: '1' });
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'awm-wt-')));
    g('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(root, 'a.txt'), 'a');
    g('add', '.'); g('commit', '-q', '-m', 'feat: a');
});
afterEach(() => {
    spy?.mockRestore(); spy = undefined;
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(home, { recursive: true, force: true });
});

afterAll(() => {
    // The environment the suite started with is back, so nothing leaks into the next test file.
    for (const k of ENV_KEYS) expect(process.env[k]).toBe(ORIGINAL[k]);
});

/** Intercepts git invocations whose first argument is `first`; every other call reaches the real git. */
const intercept = (first: string, handler: (opts: Record<string, unknown>, args: string[]) => string | never) => {
    spy = jest.spyOn(childProcess, 'execFileSync').mockImplementation(((cmd: string, args: string[], opts: Record<string, unknown>) => {
        if (programName(cmd) === 'git' && args[0] === first) return handler(opts, args);
        return (real as (...a: unknown[]) => unknown)(cmd, args, opts);
    }) as never);
};
const fail = (code: string) => (): never => { throw Object.assign(new Error(`spawnSync git ${code}`), { code }); };

describe('worktree state', () => {
    test('R2.x isolation: HOME and AWM_HOME point at a throwaway directory, never the real ones', () => {
        expect(process.env.HOME).toBe(home);
        expect(process.env.HOME).not.toBe(ORIGINAL.HOME);
        expect(process.env.AWM_HOME).toBe(path.join(home, '.awm'));
        expect(process.env.AWM_HOME).not.toBe(ORIGINAL.AWM_HOME);
        expect(process.env.GIT_CONFIG_GLOBAL).toBe(path.join(home, 'gitconfig'));
        expect(fs.readFileSync(path.join(home, 'gitconfig'), 'utf8')).toBe('');
        expect(process.env.GIT_CONFIG_NOSYSTEM).toBe('1');
    });
    test('the runtime-state exclusion list is exactly the local state paths', () => {
        expect([...RUNTIME_STATE_EXCLUDES]).toEqual(['.awm/sensors/runs', '.awm/journal', '.awm/ledger', '.awm/evidence', '.awm/track.json']);
    });
    test('a clean repository reports its root, HEAD and a clean tree', () => {
        const state = gitState(root, true);
        expect(state.kind).toBe('ok');
        if (state.kind === 'ok') {
            expect(fs.realpathSync.native(state.root)).toBe(fs.realpathSync.native(root));
            expect(state.commit).toBe(g('rev-parse', 'HEAD'));
            expect(state.dirty).toBe(false);
        }
    });
    test('the root is normalized with native separators', () => {
        intercept('rev-parse', (opts, args) => (args[1] === '--show-toplevel' ? `${root}${path.sep}.${path.sep}\n` : (real as (...a: unknown[]) => string)('git', args, opts)));
        const state = gitState(root, true);
        expect(state.kind === 'ok' && state.root).toBe(path.resolve(root));
    });
    test('an untracked file is dirty for the pre-run measure and clean for the post-run recheck', () => {
        fs.writeFileSync(path.join(root, 'new.ts'), 'x');
        const pre = gitState(root, true); const post = gitState(root, false);
        expect(pre.kind === 'ok' && pre.dirty).toBe(true);
        expect(post.kind === 'ok' && post.dirty).toBe(false);
    });
    test('the pre-run measure sees untracked files even when status.showUntrackedFiles is no', () => {
        g('config', 'status.showUntrackedFiles', 'no');
        fs.writeFileSync(path.join(root, 'new.ts'), 'x');
        const pre = gitState(root, true);
        expect(pre.kind === 'ok' && pre.dirty).toBe(true);
    });
    test('a tracked change is dirty for both measures', () => {
        fs.writeFileSync(path.join(root, 'a.txt'), 'changed');
        const pre = gitState(root, true); const post = gitState(root, false);
        expect(pre.kind === 'ok' && pre.dirty).toBe(true);
        expect(post.kind === 'ok' && post.dirty).toBe(true);
    });
    test.each(RUNTIME_STATE_EXCLUDES.map((p) => [p]))('an untracked file at %s is not a change', (rel) => {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), 'x');
        const pre = gitState(root, true);
        expect(pre.kind === 'ok' && pre.dirty).toBe(false);
    });
    test('extra exclusions hide changes under them, on top of the runtime-state ones', () => {
        fs.mkdirSync(path.join(root, 'docs/changes'), { recursive: true });
        fs.writeFileSync(path.join(root, 'docs/changes/r.md'), 'r');
        const without = gitState(root, true); const withExtra = gitState(root, true, ['docs/changes']);
        expect(without.kind === 'ok' && without.dirty).toBe(true);
        expect(withExtra.kind === 'ok' && withExtra.dirty).toBe(false);
        fs.writeFileSync(path.join(root, 'other.ts'), 'x');
        const stillDirty = gitState(root, true, ['docs/changes']);
        expect(stillDirty.kind === 'ok' && stillDirty.dirty).toBe(true);
    });
    test('extra exclusions keep the runtime-state exclusions', () => {
        fs.mkdirSync(path.join(root, '.awm/journal'), { recursive: true });
        fs.writeFileSync(path.join(root, '.awm/journal/j.json'), 'x');
        const state = gitState(root, true, ['docs/changes']);
        expect(state.kind === 'ok' && state.dirty).toBe(false);
    });
    test.each([['docs/changes'], [[7]], [['../out']], [['a\nb']], [['/abs']], [[' pad']], [Array.from({ length: 65 }, (_, i) => `d${i}`)]])('unsafe extra exclusions %j are a failure, never a throw', (extra) => {
        expect(gitState(root, true, extra as never)).toEqual({ kind: 'failed' });
    });
    test('GIT_*_PATHSPECS variables in the environment do not change the exclusions', () => {
        fs.mkdirSync(path.join(root, 'docs/changes'), { recursive: true });
        fs.writeFileSync(path.join(root, 'docs/changes/r.md'), 'r');
        fs.mkdirSync(path.join(root, '.awm/journal'), { recursive: true });
        fs.writeFileSync(path.join(root, '.awm/journal/j.json'), 'x');
        const saved = process.env.GIT_LITERAL_PATHSPECS;
        process.env.GIT_LITERAL_PATHSPECS = '1';
        try {
            const state = gitState(root, true, ['docs/changes']);
            expect(state.kind === 'ok' && state.dirty).toBe(false);
        } finally { if (saved === undefined) delete process.env.GIT_LITERAL_PATHSPECS; else process.env.GIT_LITERAL_PATHSPECS = saved; }
    });
    describe('a submodule change is a change whatever the configuration says', () => {
        // Offline: vendor/sm is a nested repository registered as a gitlink, hidden by .gitmodules `ignore = all` and diff.ignoreSubmodules=all.
        let sm = ''; let commitInSm: (name: string) => string = () => '';
        const registerHiddenSubmodule = () => {
            const hidden = makeHiddenSubmodule(root, (cwd, ...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', env: gitEnv() }).trim());
            sm = hidden.dir; commitInSm = hidden.commitInSm;
        };
        test('a clean tree holding a submodule is clean', () => {
            registerHiddenSubmodule();
            const state = gitState(root, true);
            expect(state.kind === 'ok' && state.dirty).toBe(false);
        });
        test('an untracked file inside a clean submodule: the post-run recheck ignores it, the pre-run measure counts it', () => {
            registerHiddenSubmodule();
            fs.writeFileSync(path.join(sm, 'coverage.out'), 'x'); // what a sensor leaves behind
            const post = gitState(root, false); const pre = gitState(root, true);
            expect(post.kind === 'ok' && post.dirty).toBe(false);
            // git reports the submodule itself as modified (untracked content) in the normal-untracked mode, so the pre-run measure is dirty.
            expect(pre.kind === 'ok' && pre.dirty).toBe(true);
        });
        test.each([[true], [false]])('modified tracked content inside a submodule makes the tree dirty (untracked=%p)', (untracked) => {
            registerHiddenSubmodule();
            fs.writeFileSync(path.join(sm, 'one'), 'changed');
            const state = gitState(root, untracked);
            expect(state.kind === 'ok' && state.dirty).toBe(true);
        });
        test.each([[true], [false]])('a submodule checked out at another commit than the gitlink makes the tree dirty (untracked=%p)', (untracked) => {
            registerHiddenSubmodule();
            commitInSm('two');
            const state = gitState(root, untracked);
            expect(state.kind === 'ok' && state.dirty).toBe(true);
        });
    });
    test('a non-string or empty cwd is a failure, never a throw', () => {
        expect(gitState(undefined as never, true)).toEqual({ kind: 'failed' });
        expect(gitState('', true)).toEqual({ kind: 'failed' });
    });
    test('a directory outside git is not-repo', () => {
        const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-plain-'));
        try { expect(gitState(plain, true)).toEqual({ kind: 'not-repo' }); }
        finally { fs.rmSync(plain, { recursive: true, force: true }); }
    });
    test('a repository without a commit is not-repo', () => {
        const empty = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'awm-empty-')));
        try {
            execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: empty, env: gitEnv() });
            expect(gitState(empty, true)).toEqual({ kind: 'not-repo' });
        } finally { fs.rmSync(empty, { recursive: true, force: true }); }
    });
    test.each([['ENOBUFS'], ['ETIMEDOUT']])('a %s from git status is a failure, not a missing repository', (code) => {
        intercept('status', fail(code));
        expect(gitState(root, true)).toEqual({ kind: 'failed' });
    });
    test('git missing from PATH is a failure', () => {
        intercept('rev-parse', fail('ENOENT'));
        expect(gitState(root, true)).toEqual({ kind: 'failed' });
    });
    test('git status gets a 64 MiB buffer', () => {
        let seen: unknown;
        intercept('status', (opts) => { seen = opts.maxBuffer; throw Object.assign(new Error('stop'), { code: 'ENOBUFS' }); });
        gitState(root, true);
        expect(seen).toBeGreaterThanOrEqual(64 * 1024 * 1024);
    });
    test('the reasons are the stable user-facing strings', () => {
        expect(REASON_NOT_REPO).toBe('not inside a git repository with a commit');
        expect(REASON_GIT_FAILED).toBe('git command failed or timed out');
    });
});

describe('execution audit — custody between roots (VAL-09)', () => {
    let repo: AuditRepo;
    beforeEach(() => { repo = makeAuditRepo(); });
    afterEach(() => { jest.restoreAllMocks(); repo.cleanup(); });

    const owner = (runId: string): { state: string; generation: number } =>
        JSON.parse(fs.readFileSync(path.join(commonCycleDir(repo.root, runId), 'owner.json'), 'utf8'));

    test('clean checkout: open in the main checkout, bind, resume and observe in the worktree leave one history there', () => {
        const opened = openRun(repo.root, openOptions());
        observeEvent(repo.root, opened.runId, check('before'));
        const destination = repo.worktree('feat/x');
        bindRun(repo.root, opened.runId, destination);
        const resumed = resumeRun(destination, opened.runId);
        observeEvent(destination, opened.runId, check('after'));

        const events = auditLines(destination, opened.runId);
        expect(resumed.runId).toBe(opened.runId);
        expect(resumed.generation).toBe(2);
        expect(fs.existsSync(auditFile(repo.root, opened.runId))).toBe(false);
        expect(events.map((e) => e.type)).toEqual(['run.open', 'check.result', 'custody.transfer', 'run.resume', 'check.result']);
        expect(events.map((e) => e.branch)).toEqual(['main', 'main', 'feat/x', 'feat/x', 'feat/x']);
        expect(events[2].data).toMatchObject({ fromBranch: 'main', toBranch: 'feat/x', generation: 2 });
        expect(new Set(events.map((e) => e.eventId)).size).toBe(events.length);
        expect(events.every((e) => Object.hasOwn(e, 'branch'))).toBe(true);
        expect(fs.existsSync(path.join(commonCycleDir(repo.root, opened.runId), 'queue.jsonl'))).toBe(false);
    });

    test('clean checkout: a detached destination records a null branch and its commit', () => {
        const run = openRun(repo.root, openOptions());
        const destination = repo.worktree('feat/detached');
        repo.git('-C', destination, 'checkout', '-q', '--detach');
        bindRun(repo.root, run.runId, destination);
        const last = auditLines(destination, run.runId).at(-1)!;
        expect(last.branch).toBeNull();
        expect(last.commit).toBe(repo.git('rev-parse', 'HEAD'));
    });

    test.each([
        ['before materializing the prefix', 'linkSync', 1],
        ['after materializing and before confirming custody', 'renameSync', 2],
    ] as const)('a cut %s is resumed from the destination without duplicating events', (_name, method, call) => {
        const run = openRun(repo.root, openOptions());
        const destination = repo.worktree('feat/cut');
        const real = fs[method] as (from: string, to: string) => void;
        let seen = 0;
        const spy = jest.spyOn(fs, method).mockImplementation((from, to) => {
            const isTarget = method === 'linkSync' ? String(to).endsWith('.jsonl') : String(to).endsWith('owner.json');
            if (isTarget && ++seen === call) throw Object.assign(new Error('cut'), { code: 'EIO' });
            real(from as string, to as string);
        });
        expect(() => bindRun(repo.root, run.runId, destination)).toThrow();
        spy.mockRestore();
        expect(owner(run.runId).state).toBe('moving');
        expect(() => resumeRun(repo.root, run.runId)).toThrow(/transfer/);
        expect(() => observeEvent(repo.root, run.runId, check('x'))).toThrow(/transfer/);

        expect(resumeRun(destination, run.runId).runId).toBe(run.runId);
        expect(owner(run.runId)).toMatchObject({ state: 'bound', generation: 2 });
        const events = auditLines(destination, run.runId);
        expect(events.map((e) => e.type)).toEqual(['run.open', 'custody.transfer', 'run.resume']);
        expect(new Set(events.map((e) => e.eventId)).size).toBe(events.length);
    });

    test('a destination prefix that diverges from the interrupted transfer is preserved and refused', () => {
        const run = openRun(repo.root, openOptions());
        const destination = repo.worktree('feat/diverge');
        jest.spyOn(fs, 'linkSync').mockImplementationOnce(() => { throw Object.assign(new Error('cut'), { code: 'EIO' }); });
        expect(() => bindRun(repo.root, run.runId, destination)).toThrow();
        fs.writeFileSync(auditFile(destination, run.runId), 'foreign content\n');
        expect(() => resumeRun(destination, run.runId)).toThrow(/diverg/);
        expect(fs.readFileSync(auditFile(destination, run.runId), 'utf8')).toBe('foreign content\n');
    });

    test('repeating bind is idempotent; a second destination, the old checkout and a foreign root are refused', () => {
        const run = openRun(repo.root, openOptions());
        const destination = repo.worktree('feat/one');
        const other = repo.worktree('feat/two');
        bindRun(repo.root, run.runId, destination);
        const before = fs.readFileSync(auditFile(destination, run.runId), 'utf8');
        bindRun(repo.root, run.runId, destination);
        expect(fs.readFileSync(auditFile(destination, run.runId), 'utf8')).toBe(before);
        expect(() => bindRun(repo.root, run.runId, other)).toThrow(/already bound/);
        expect(() => observeEvent(repo.root, run.runId, check('old'))).toThrow(/bound root/);
        expect(() => observeEvent(other, run.runId, check('foreign'))).toThrow(/bound root/);
        expect(() => resumeRun(repo.root, run.runId)).toThrow(/bound root/);
        expect(() => appendRunEvents(destination, run.runId, 'cli', [check('stale')], { generation: 1 })).toThrow(/generation/);
        const second = openRun(repo.root, openOptions());
        expect(() => bindRun(repo.root, second.runId, destination)).toThrow(/another run/);
        expect(fs.readFileSync(auditFile(destination, run.runId), 'utf8')).toBe(before);
    });

    test('an independent clone and a copied repository are not authorized to write', () => {
        const run = openRun(repo.root, openOptions());
        bindRun(repo.root, run.runId, repo.root);
        const parent = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'awm-copy-')));
        try {
            const clone = path.join(parent, 'clone'); const copy = path.join(parent, 'copy');
            repo.git('clone', '-q', repo.root, clone);
            fs.cpSync(repo.root, copy, { recursive: true });
            expect(() => observeEvent(clone, run.runId, check('clone'))).toThrow(/not found/);
            expect(() => resumeRun(clone, run.runId)).toThrow(/not found/);
            expect(() => observeEvent(copy, run.runId, check('copy'))).toThrow(/different repository/);
            expect(() => bindRun(repo.root, run.runId, clone)).toThrow();
        } finally { fs.rmSync(parent, { recursive: true, force: true }); }
    });

    test('a session resolves from the original checkout only to the bound destination', () => {
        const run = openRun(repo.root, openOptions());
        const destination = repo.worktree('feat/hook');
        bindSession(repo.root, run.runId, 'claude-code', 'session-a');
        expect(resolveSession(repo.root, 'claude-code', 'session-a')).toMatchObject({ ok: false, reason: 'not-bound' });
        bindRun(repo.root, run.runId, destination);
        expect(resolveSession(repo.root, 'claude-code', 'session-a')).toMatchObject({ ok: true, runId: run.runId, generation: 2, root: destination });
        expect(resolveSession(repo.root, 'claude-code', 'session-b')).toMatchObject({ ok: false, reason: 'no-binding' });
        expect(resolveSession(repo.root, 'cursor', 'session-a')).toMatchObject({ ok: false, reason: 'no-binding' });
        appendSessionEvents(repo.root, 'claude-code', 'session-a', 'provider', [{ ...check('hook'), producer: 'hook' }]);
        expect(auditLines(destination, run.runId).at(-1)).toMatchObject({ origin: 'provider', producer: 'hook' });
        expect(fs.existsSync(auditFile(repo.root, run.runId))).toBe(false);
        expect(() => resumeRun(repo.root, run.runId)).toThrow(/bound root/);

        const second = openRun(repo.root, openOptions());
        expect(() => bindSession(repo.root, second.runId, 'claude-code', 'session-a')).toThrow(/another run/);

        const sessions = path.join(repo.root, '.git', 'awm', 'cycles', 'sessions');
        const pointer = path.join(sessions, fs.readdirSync(sessions)[0]);
        fs.writeFileSync(pointer, fs.readFileSync(pointer, 'utf8').replace('"generation":2', '"generation":1'));
        expect(resolveSession(repo.root, 'claude-code', 'session-a')).toMatchObject({ ok: false, reason: 'stale-generation' });
        expect(() => appendSessionEvents(repo.root, 'claude-code', 'session-a', 'provider', [check('late')])).toThrow(/stale-generation/);
        expect(readRun(destination, run.runId).state).toBe('bound');
    });
});

// S9 (design 6.1 and 6.3): without an approved policy there is no destination, and nothing is written outside it.
describe('workflow policy and write boundary (local markdown)', () => {
    let repo: AuditRepo;
    beforeEach(() => {
        repo = makeAuditRepo();
        repo.git('config', 'user.name', 't');
        repo.git('config', 'user.email', 't@t');
        repo.git('config', 'commit.gpgsign', 'false');
        repo.commit({ 'docs/guide.md': 'guide', 'docs/api.md': 'api', 'src/app.ts': 'x' }, 'docs: seed');
    });
    afterEach(() => { repo.cleanup(); });

    const proposal = (over: Record<string, unknown> = {}) =>
        ({ schema: 'awm-workflow/v1', docs: ['docs/guide.md'], retro: ['AGENTS.md'], technical: [] as string[], flows: [] as unknown[], ...over });
    const approve = (value = proposal()) => acceptPolicy(repo.root, value, proposePolicy(repo.root, value).digest);
    const read = (name: string) => fs.readFileSync(path.join(repo.root, name), 'utf8');
    const digest = (text: string) => `sha256:${require('crypto').createHash('sha256').update(text).digest('hex')}`;

    it('has no destinations without an approved policy', () => {
        const policy = policyAt(repo.root, 'HEAD');
        expect(policy.state).toBe('absent');
        expect(writableBy(policy, 'docs')).toEqual([]);
        expect(writableBy(policy, 'retro')).toEqual([]);
    });

    it('proposes the exact difference without writing anything', () => {
        const proposed = proposePolicy(repo.root, proposal());
        expect(proposed.added).toMatchObject({ docs: ['docs/guide.md'], retro: ['AGENTS.md'] });
        expect(proposed.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
        expect(repo.git('status', '--porcelain')).toBe('');
    });

    it('writes and versions the policy only with the approval of that exact content', () => {
        const { digest: approved } = proposePolicy(repo.root, proposal());
        expect(() => acceptPolicy(repo.root, proposal({ docs: ['docs/guide.md', 'docs/api.md'] }), approved)).toThrow(/approv/);
        expect(fs.existsSync(path.join(repo.root, 'docs', 'awm', 'workflow.json'))).toBe(false);

        expect(acceptPolicy(repo.root, proposal(), approved)).toMatchObject({ committed: true });
        expect(repo.git('status', '--porcelain')).toBe('');
        const policy = policyAt(repo.root, 'HEAD');
        expect(policy.state).toBe('approved');
        expect(writableBy(policy, 'docs')).toEqual(['docs/guide.md']);
    });

    it('stops honouring a policy that was edited after its approval', () => {
        approve();
        const file = 'docs/awm/workflow.json';
        repo.commit({ [file]: read(file).replace('docs/guide.md', 'docs/api.md') }, 'docs: widen');
        const policy = policyAt(repo.root, 'HEAD');
        expect(policy.state).toBe('invalid');
        expect(writableBy(policy, 'docs')).toEqual([]);
    });

    it('lets a technical entry win over the permission of the same extension', () => {
        approve(proposal({ docs: ['docs/guide.md', 'docs/api.md'], technical: ['docs/api.md'] }));
        expect(writableBy(policyAt(repo.root, 'HEAD'), 'docs')).toEqual(['docs/guide.md']);
    });

    it.each([
        '/etc/passwd.md', 'C:\\guide.md', 'docs/../guide.md', 'docs//guide.md', './docs/guide.md', 'docs\\guide.md', 'docs/*.md', 'docs/',
        'src/app.ts', '.awm/notes.md', '.github/workflows/x.md', '.claude/CLAUDE.md', 'docs/awm/notes.md', 'docs/plans/plan.md', 'docs/changes/c.md', '',
    ])('rejects %j as a destination', (entry) => {
        expect(() => parseProposal(proposal({ docs: [entry] }))).toThrow(/policy/);
    });

    it('rejects colliding entries, unbounded lists and unknown keys', () => {
        expect(() => parseProposal(proposal({ docs: ['docs/guide.md', 'docs/Guide.md'] }))).toThrow(/policy/);
        expect(() => parseProposal(proposal({ docs: Array.from({ length: 65 }, (_, index) => `docs/g${index}.md`) }))).toThrow(/policy/);
        expect(() => parseProposal({ ...proposal(), extra: true })).toThrow(/policy/);
        expect(() => parseProposal({ ...proposal(), approval: {} })).toThrow(/policy/);
        expect(() => parseProposal(null)).toThrow(/policy/);
    });

    it('writes an authorized destination only against the content it was proposed from', () => {
        expect(() => writeAuthorized(repo.root, ['docs/guide.md'], 'docs/guide.md', 'new', digest('stale'))).toThrow(/changed/);
        expect(() => writeAuthorized(repo.root, ['docs/guide.md'], 'docs/guide.md', 'new', null)).toThrow(/changed/);
        expect(read('docs/guide.md')).toBe('guide');
        writeAuthorized(repo.root, ['docs/guide.md'], 'docs/guide.md', 'new', digest('guide'));
        expect(read('docs/guide.md')).toBe('new');
    });

    posixTest('never rewrites an executable destination', () => {
        fs.chmodSync(path.join(repo.root, 'docs', 'guide.md'), 0o755);
        expect(() => writeAuthorized(repo.root, ['docs/guide.md'], 'docs/guide.md', 'new', digest('guide'))).toThrow(/executable/);
        expect(read('docs/guide.md')).toBe('guide');
    });

    it.each(['docs/api.md', 'src/app.ts', '../outside.md', 'docs/GUIDE.md'])('refuses %s, which is not a destination', (name) => {
        expect(() => writeAuthorized(repo.root, ['docs/guide.md'], name, 'new', null)).toThrow(/destination/);
        expect(repo.git('status', '--porcelain')).toBe('');
    });

    it('proposes and accepts through the CLI, and never accepts a policy once QA sealed', () => {
        const file = path.join(repo.home, 'proposal.json');
        fs.writeFileSync(file, JSON.stringify(proposal()));
        const proposed = runCli(['cycle', 'policy', 'propose', '--file', file], repo.root);
        expect(proposed.status).toBe(0);
        const approved = (JSON.parse(proposed.stdout) as { digest: string }).digest;
        expect(runCli(['cycle', 'policy', 'accept', '--file', file, '--approve', `sha256:${'0'.repeat(64)}`], repo.root).stderr).toMatch(/approval does not match/);

        const state = path.join(repo.root, '.awm', 'evidence', 'cycles', '11111111-1111-4111-8111-111111111111');
        fs.mkdirSync(state, { recursive: true });
        fs.writeFileSync(path.join(state, 'state.json'), JSON.stringify({ schema: 'awm-phase-state/v1', runId: '11111111-1111-4111-8111-111111111111', state: 'sealed' }));
        const late = runCli(['cycle', 'policy', 'accept', '--file', file, '--approve', approved], repo.root);
        expect(late.stderr).toMatch(/only be approved before QA/);
        expect(fs.existsSync(path.join(repo.root, 'docs', 'awm', 'workflow.json'))).toBe(false);

        fs.rmSync(state, { recursive: true });
        expect(runCli(['cycle', 'policy', 'accept', '--file', file, '--approve', approved], repo.root).status).toBe(0);
        expect(policyAt(repo.root, 'HEAD').state).toBe('approved');
    });

    symlinkTest('refuses a linked destination or parent before any mutation', () => {
        const outside = path.join(repo.home, 'outside');
        fs.mkdirSync(outside);
        fs.writeFileSync(path.join(outside, 'x.md'), 'keep');
        fs.symlinkSync(path.join(outside, 'x.md'), path.join(repo.root, 'docs', 'linked.md'));
        fs.symlinkSync(outside, path.join(repo.root, 'docs', 'dir'));
        expect(() => writeAuthorized(repo.root, ['docs/linked.md'], 'docs/linked.md', 'new', digest('keep'))).toThrow(/unsafe/);
        expect(() => writeAuthorized(repo.root, ['docs/dir/x.md'], 'docs/dir/x.md', 'new', digest('keep'))).toThrow(/unsafe/);
        expect(fs.readFileSync(path.join(outside, 'x.md'), 'utf8')).toBe('keep');
    });
});

// S9 (DOC-03, RET-03): after QA a guide is only writable if the approved policy of the sealed commit names it.
describe('local markdown after the seal', () => {
    let repo: SealedRepo;
    afterEach(() => { repo.cleanup(); });

    it('treats a guide as a technical input when no policy was approved', () => {
        repo = makeSealedRepo({ policy: false });
        repo.put('docs/guide.md', '# Guide\n\nchanged\n');

        const noPolicy = { writableGuides: writableBy(policyAt(repo.root, 'HEAD'), 'docs'), delivery: verifyDelivery(repo.root, repo.runId) };

        expect(noPolicy.writableGuides).toEqual([]);
        expect(noPolicy.delivery).toMatchObject({ canDeliver: false, reasons: ['technical-change'] });
    });

    it('does not let a policy edited after the seal widen what it admits', () => {
        repo = makeSealedRepo();
        repo.put('docs/other.md', '# Other\n');
        const policyFile = path.join(repo.root, 'docs/awm/workflow.json');
        const widened = JSON.parse(fs.readFileSync(policyFile, 'utf8'));
        widened.docs.push('docs/other.md');
        repo.put('docs/awm/workflow.json', JSON.stringify(widened));
        repo.snapshot('chore: widen after QA');

        expect(verifyDelivery(repo.root, repo.runId).reasons).toContain('technical-change');
    });
});

// S9 (RET-03): after QA the CLI writes only the exact destinations the sealed policy grants each phase.
describe('write boundary: apply after the seal', () => {
    let repo: SealedRepo;
    beforeEach(() => { repo = makeSealedRepo(); });
    afterEach(() => { repo.cleanup(); });
    const digest = (file: string): string => bytesDigest(fs.readFileSync(path.join(repo.root, file)));
    const apply = (phase: 'docs' | 'retro', patch: unknown) => applyPatch(repo.root, repo.runId, phase, patch);
    const patch = (file: string, prior: string | null) => ({ path: file, priorDigest: prior, content: 'updated\n' });

    it('writes the approved guide from the content the proposal started from', () => {
        expect(apply('docs', patch('docs/guide.md', digest('docs/guide.md')))).toEqual({ status: 'applied', path: 'docs/guide.md' });
        expect(fs.readFileSync(path.join(repo.root, 'docs/guide.md'), 'utf8')).toBe('updated\n');
        expect(apply('retro', patch('AGENTS.md', null))).toMatchObject({ status: 'applied' });
    });

    it.each([
        ['a source file', 'docs' as const, 'src/app.ts'],
        ['the bound plan', 'docs' as const, 'docs/plans/feature.md'],
        ['the policy', 'docs' as const, 'docs/awm/workflow.json'],
        ['a traversal', 'docs' as const, 'docs/../src/app.ts'],
        ['a destination of the other phase', 'retro' as const, 'docs/guide.md'],
    ])('rejects %s before writing anything', (_name, phase, file) => {
        const before = repo.git('status', '--porcelain');

        expect(() => apply(phase, patch(file, null))).toThrow(/destination/);
        expect(repo.git('status', '--porcelain')).toBe(before);
    });

    it('rejects a stale prior content, a malformed patch and any delivery that no longer holds', () => {
        expect(() => apply('docs', patch('docs/guide.md', null))).toThrow(/changed/);
        expect(() => apply('docs', { path: 'docs/guide.md', content: 'x' })).toThrow(/patch/);
        repo.put('src/app.ts', 'export const app = 2;\n');
        expect(apply('docs', patch('docs/guide.md', digest('docs/guide.md')))).toEqual({ status: 'rejected', reasons: ['technical-change'], details: expect.any(Array) });
        expect(fs.readFileSync(path.join(repo.root, 'docs/guide.md'), 'utf8')).toBe('# Guide\n');
    });

    symlinkTest('rejects a destination that became a link', () => {
        fs.rmSync(path.join(repo.root, 'docs/guide.md'));
        fs.symlinkSync(path.join(repo.root, 'src/app.ts'), path.join(repo.root, 'docs/guide.md'), 'file');

        expect(apply('docs', patch('docs/guide.md', null)).status).toBe('rejected');
        expect(fs.readFileSync(path.join(repo.root, 'src/app.ts'), 'utf8')).toBe('export const app = 1;\n');
    });

    it('is available from the command line', () => {
        const file = path.join(repo.home, 'patch.json');
        fs.writeFileSync(file, JSON.stringify(patch('docs/guide.md', digest('docs/guide.md'))));

        const applied = runCli(['cycle', 'apply', '--run', repo.runId, '--phase', 'docs', '--file', file], repo.root);

        expect({ status: applied.status, output: JSON.parse(applied.stdout) }).toEqual({ status: 0, output: { status: 'applied', path: 'docs/guide.md' } });
        expect(runCli(['cycle', 'apply', '--run', repo.runId, '--phase', 'close', '--file', file], repo.root).status).not.toBe(0);
    });
});
