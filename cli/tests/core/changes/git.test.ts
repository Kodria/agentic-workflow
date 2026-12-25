import fs from 'fs';
import os from 'os';
import path from 'path';
import { bad, expectLinearScaling, branchOff, makeHiddenSubmodule, cloneRepo, makeRepo, nonRepoDir as plainDir, spyOnGit, withEnv, type TestRepo } from './helpers';
import crypto from 'crypto';
import { appendRunEvents, bindRun, closeRun, openRun } from '../../../src/core/audit/binding';
import { ownAuditDelta } from '../../../src/core/audit/read';
import { computeCandidateContentDigest } from '../../../src/core/evidence/mechanical-run';
import { check, makeAuditRepo, openOptions, type AuditRepo } from '../../helpers/audit-fixture';
import { LOG_SAFETY_ARGS, isSafeRef, isSafeRevision, resolveBaseCommit, mergeBase, isAncestor, changedFiles, addedFilesUnder, isCommittedClean, isDirtyOutside, repoRoot, headSha, identityFromUrl, repoIdentity, runGit, trimSlashes, commonGitDir, currentBranch, listWorktreeRoots } from '../../../src/core/changes/git';
import { verifyDelivery } from '../../../src/core/evidence/delivery';
import { makeSealedRepo, SEALED_PLAN, type SealedRepo } from '../../helpers/native-fixture';
import { approvalDigest, type Approval } from '../../../src/core/evidence/approval-record';
import { captureWorktree } from '../../../src/core/evidence/worktree-manifest';
import { symlinkTest } from '../../helpers/platform';

const ANY_DIR = os.tmpdir();
const NOT_STRINGS = [undefined, null, 7, {}, ['main'], true];
const UNSAFE_REFS = ['--upload-pack=x', '-x', '-', 'a..b', 'a b', 'main\n', 'x\ny', 'a\u0000b', 'a;b', '$(id)', 'a`b`', 'main^', 'HEAD~1', 'a:b', '', 'a'.repeat(300), 'ma\u0301in'];

/** The base ref `resolveBaseCommit` picks (R3.1), or null. */
const baseOf = (root: string, explicit?: string): string | null => resolveBaseCommit(root, explicit)?.base ?? null;

describe('ref and revision predicates (no repository)', () => {
    test('isSafeRef accepts plain ref names only', () => {
        for (const ok of ['main', 'refs/remotes/origin/HEAD', 'feat/x-1.2', 'a'.repeat(40), '.hidden']) expect(isSafeRef(ok)).toBe(true);
        for (const no of ['', '-x', '--a', 'a..b', 'a b', 'a\nb', 'a^', 'a~1', 'a@{1}', 'a:b', 'a'.repeat(256), 7, null, undefined, {}]) expect(isSafeRef(no)).toBe(false);
    });
    test('isSafeRevision accepts a ref or a two-sided range', () => {
        for (const ok of ['main', 'a..b', 'a...b', 'refs/heads/x..HEAD']) expect(isSafeRevision(ok)).toBe(true);
        for (const no of ['', '..', 'a..', '..b', 'a..b..c', '-x..b', 'a..-x', 'a b..c', 7, null]) expect(isSafeRevision(no)).toBe(false);
    });
    test('LOG_SAFETY_ARGS switches signature display off and fixes the encoding', () => {
        expect([...LOG_SAFETY_ARGS]).toEqual(['--no-show-signature', '--encoding=UTF-8']);
    });
    test.each(NOT_STRINGS)('returns null for a non-string cwd (%p)', (cwd) => {
        expect(runGit(bad(cwd), ['status'])).toBeNull();
    });
    test('returns null for a non-array args value', () => {
        expect(runGit(ANY_DIR, bad('status'))).toBeNull();
    });
    test('returns null when an argument is not a string or holds a NUL', () => {
        expect(runGit(ANY_DIR, bad(['status', 7]))).toBeNull();
        expect(runGit(ANY_DIR, ['status', 'a\u0000b'])).toBeNull();
    });
});

describe('git functions in a repository', () => {
    let repo: TestRepo;
    let template: TestRepo;
    beforeAll(() => { template = makeRepo(); });
    afterAll(() => template.cleanup());
    beforeEach(() => { repo = cloneRepo(template); });
    afterEach(() => repo.cleanup());
    const branch = () => branchOff(repo);
    const noNewFile = (name: string) => expect(fs.existsSync(path.join(repo.root, name))).toBe(false);
    const nonRepoDir = () => plainDir(repo);

    test('returns the output of a successful command', () => {
        expect(runGit(repo.root, ['rev-parse', '--is-inside-work-tree'])?.trim()).toBe('true');
    });
    test('reads output above Node\'s 1 MB default and gives up (null) above 16 MB', () => {
        const blob = (megabytes: number) => {
            const file = path.join(repo.home, `blob-${megabytes}`);
            fs.writeFileSync(file, 'x'.repeat(megabytes * 1024 * 1024));
            return repo.git('hash-object', '-w', file);
        };
        expect(runGit(repo.root, ['cat-file', 'blob', blob(2)])?.length).toBe(2 * 1024 * 1024);
        expect(runGit(repo.root, ['cat-file', 'blob', blob(17)])).toBeNull();
    });
    test('returns null when git fails', () => {
        expect(runGit(repo.root, ['rev-parse', '--verify', '--quiet', 'nope-ref'])).toBeNull();
    });
    test('returns null for a directory that does not exist', () => {
        expect(runGit(path.join(repo.home, 'missing'), ['status'])).toBeNull();
    });
    test('R3.1 resolves base: explicit, origin/HEAD, origin/main, origin/master, main, master', () => {
        branch();
        expect(baseOf(repo.root)).toBe('main');
        expect(baseOf(repo.root, 'main')).toBe('main');
        repo.git('update-ref', 'refs/remotes/origin/main', 'main');
        repo.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
        expect(baseOf(repo.root)).toBe('refs/remotes/origin/HEAD');
    });
    test('R3.1 without origin/HEAD, origin/main wins over a local main', () => {
        branch();
        repo.git('update-ref', 'refs/remotes/origin/main', 'main');
        expect(baseOf(repo.root)).toBe('refs/remotes/origin/main');
    });
    test('R3.1 origin/master is used when there is no origin/HEAD nor origin/main, before a local main', () => {
        branch();
        repo.git('update-ref', 'refs/remotes/origin/master', 'main');
        expect(baseOf(repo.root)).toBe('refs/remotes/origin/master');
    });
    test('R3.1 with origin/main and origin/master on different commits and no origin/HEAD, origin/main is the base', () => {
        branch();
        repo.commit({ 'a.ts': '1' }, 'feat: a');
        repo.git('update-ref', 'refs/remotes/origin/master', 'main');
        repo.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
        expect(repo.git('rev-parse', 'refs/remotes/origin/main')).not.toBe(repo.git('rev-parse', 'refs/remotes/origin/master'));
        expect(resolveBaseCommit(repo.root)).toEqual({ base: 'refs/remotes/origin/main', sha: repo.git('rev-parse', 'refs/remotes/origin/main') });
    });
    test('R3.1 origin/HEAD still wins over origin/main', () => {
        branch();
        repo.git('update-ref', 'refs/remotes/origin/main', 'main');
        repo.git('update-ref', 'refs/remotes/origin/trunk', 'main');
        repo.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
        expect(baseOf(repo.root)).toBe('refs/remotes/origin/HEAD');
    });
    test('R3.1 a local branch named origin/main is not taken for the remote candidate', () => {
        repo.git('branch', 'origin/main');
        expect(baseOf(repo.root)).toBe('main');
    });
    test('R3.1 an explicit base never falls back to origin/main', () => {
        repo.git('update-ref', 'refs/remotes/origin/main', 'main');
        expect(baseOf(repo.root, 'nope')).toBeNull();
    });
    test('R3.1 an explicit base wins over origin/HEAD and main', () => {
        branch();
        repo.git('branch', 'release');
        repo.git('update-ref', 'refs/remotes/origin/main', 'main');
        repo.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
        expect(baseOf(repo.root, 'release')).toBe('release');
    });
    test('R3.1 main wins over master and master is the last resort', () => {
        repo.git('branch', 'master');
        expect(baseOf(repo.root)).toBe('main');
        repo.git('branch', '-m', 'main', 'trunk');
        expect(baseOf(repo.root)).toBe('master');
    });
    test.each(['main', 'master'])('R3.1 (Q10) a tag named %s does not redirect the local default, and the base keeps its short name', (name) => {
        branch();
        if (name === 'master') repo.git('branch', '-m', 'main', 'master');
        const tagged = repo.commit({ 'tagged.ts': '1' }, 'feat: tagged');
        repo.git('tag', name, tagged);
        expect(repo.git('rev-parse', name)).toBe(tagged); // git alone prefers the tag
        expect(resolveBaseCommit(repo.root)).toEqual({ base: name, sha: repo.git('rev-parse', `refs/heads/${name}`) });
    });
    test('R3.1 a tag literally named refs/heads/main is not the absent branch main: the base is master', () => {
        branch();
        repo.git('branch', '-m', 'main', 'master');
        const tagged = repo.commit({ 'tagged.ts': '1' }, 'feat: tagged');
        repo.git('tag', 'refs/heads/main', tagged);
        expect(repo.git('rev-parse', 'refs/heads/main')).toBe(tagged); // git alone falls through to refs/tags/refs/heads/main
        expect(resolveBaseCommit(repo.root)).toEqual({ base: 'master', sha: repo.git('rev-parse', 'refs/heads/master') });
    });
    test('R3.1 a tag literally named refs/remotes/origin/main is not the absent remote branch: the base is main', () => {
        branch();
        const tagged = repo.commit({ 'tagged.ts': '1' }, 'feat: tagged');
        repo.git('tag', 'refs/remotes/origin/main', tagged);
        expect(repo.git('rev-parse', 'refs/remotes/origin/main')).toBe(tagged);
        expect(resolveBaseCommit(repo.root)).toEqual({ base: 'main', sha: repo.git('rev-parse', 'refs/heads/main') });
    });
    test('R3.1 only an exact refname counts: a branch main/x does not make refs/heads/main exist (a tag of that name is not it)', () => {
        branch();
        repo.git('branch', '-m', 'main', 'master');
        repo.git('branch', 'main/x', 'master'); // `for-each-ref refs/heads/main` lists refs/heads/main/x
        const tagged = repo.commit({ 'tagged.ts': '1' }, 'feat: tagged');
        repo.git('tag', 'refs/heads/main', tagged);
        expect(repo.git('for-each-ref', '--format=%(refname)', 'refs/heads/main')).toBe('refs/heads/main/x');
        expect(resolveBaseCommit(repo.root)).toEqual({ base: 'master', sha: repo.git('rev-parse', 'refs/heads/master') });
    });
    test('R3.1 when git cannot list the default refs, no default is taken (fail closed)', () => {
        const git = spyOnGit((args) => { if (args.includes('for-each-ref')) throw new Error('boom'); });
        try {
            expect(resolveBaseCommit(repo.root)).toBeNull();
        } finally { git.restore(); }
    });
    test('R3.1 an explicit base keeps git\'s own resolution (a tag counts)', () => {
        branch();
        const tagged = repo.commit({ 'tagged.ts': '1' }, 'feat: tagged');
        repo.git('tag', 'v1', tagged);
        expect(resolveBaseCommit(repo.root, 'v1')).toEqual({ base: 'v1', sha: tagged });
    });
    test('R3.1 origin/HEAD that points nowhere is skipped', () => {
        repo.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/gone');
        expect(baseOf(repo.root)).toBe('main');
    });
    test('R3.2 unresolvable base returns null', () => {
        repo.git('branch', '-m', 'main', 'trunk');
        expect(baseOf(repo.root)).toBeNull();
        expect(baseOf(repo.root, 'nope')).toBeNull();
    });
    test.each(UNSAFE_REFS)('R3.2 unsafe explicit base %j returns null without falling back to main', (ref) => {
        repo.commit({ 'second.ts': '1' }, 'feat: second');
        expect(baseOf(repo.root, ref)).toBeNull();
        noNewFile('x');
    });
    test.each(NOT_STRINGS.filter((v) => v !== undefined))('R3.2 non-string explicit base (%p) returns null', (ref) => {
        expect(baseOf(repo.root, bad(ref))).toBeNull();
    });
    test('R3.2 a non-string root returns null', () => {
        expect(baseOf(bad(null))).toBeNull();
        expect(baseOf(nonRepoDir())).toBeNull();
    });
    test('R3.1 a ref that names a tree rather than a commit is not a base', () => {
        const tree = repo.git('rev-parse', 'HEAD^{tree}');
        repo.git('update-ref', 'refs/tags/treeish', tree);
        expect(baseOf(repo.root, 'treeish')).toBeNull();
    });

    test('mergeBase returns the fork point, not the tip of the base', () => {
        const fork = branch();
        repo.commit({ 'a.ts': '1' }, 'feat: a');
        repo.git('checkout', '-q', 'main');
        repo.commit({ 'm.ts': '1' }, 'feat: moves main');
        repo.git('checkout', '-q', 'feat/x');
        expect(mergeBase(repo.root, 'main')).toBe(fork);
        expect(mergeBase(repo.root, 'main')).not.toBe(repo.git('rev-parse', 'main'));
    });
    test('mergeBase returns null for unrelated histories, unknown, unsafe or non-string refs', () => {
        repo.git('checkout', '-q', '--orphan', 'orphan');
        repo.commit({ 'o.ts': '1' }, 'feat: orphan');
        expect(mergeBase(repo.root, 'main')).toBeNull();
        expect(mergeBase(repo.root, 'nope')).toBeNull();
        expect(mergeBase(repo.root, '--output=x')).toBeNull();
        expect(mergeBase(repo.root, 'a..b')).toBeNull();
        repo.commit({ 'second.ts': '1' }, 'feat: second');
        expect(mergeBase(repo.root, 'HEAD~1')).toBeNull();
        expect(mergeBase(repo.root, bad(7))).toBeNull();
        expect(mergeBase(bad(undefined), 'main')).toBeNull();
        noNewFile('x');
    });

    test('ancestry', () => {
        const base = branch();
        const c1 = repo.commit({ 'src/a.ts': '1' }, 'feat: a');
        expect(isAncestor(repo.root, base, c1)).toBe(true);
        expect(isAncestor(repo.root, c1, base)).toBe(false);
        expect(isAncestor(repo.root, 'f'.repeat(40), c1)).toBe(false);
    });
    test('ancestry is false for unsafe or non-string arguments', () => {
        const base = branch();
        repo.commit({ 'second.ts': '1' }, 'feat: second');
        expect(isAncestor(repo.root, 'HEAD~1', 'HEAD')).toBe(false);
        expect(isAncestor(repo.root, 'main', 'HEAD^')).toBe(false);
        expect(isAncestor(repo.root, '--help', 'HEAD')).toBe(false);
        expect(isAncestor(repo.root, base, '-x')).toBe(false);
        expect(isAncestor(repo.root, 'a..b', 'HEAD')).toBe(false);
        expect(isAncestor(repo.root, bad(null), 'HEAD')).toBe(false);
        expect(isAncestor(repo.root, base, bad(7))).toBe(false);
        expect(isAncestor(bad({}), base, 'HEAD')).toBe(false);
    });

    test('changedFiles lists the files of the range', () => {
        const base = branch();
        repo.commit({ 'src/a.ts': '1' }, 'feat: a');
        expect(changedFiles(repo.root, base, 'HEAD')).toEqual(['src/a.ts']);
    });
    test('changedFiles reports a rename as the old and the new path', () => {
        repo.commit({ 'old.ts': 'same content, long enough to be detected as a rename\n'.repeat(5) }, 'feat: old');
        const base = branch();
        repo.git('mv', 'old.ts', 'new.ts');
        repo.git('commit', '-q', '-m', 'refactor: rename');
        expect(changedFiles(repo.root, base)?.slice().sort()).toEqual(['new.ts', 'old.ts']);
    });
    test('changedFiles returns paths verbatim: spaces, unicode and (off Windows) a newline', () => {
        const base = branch();
        const names = ['dir with space/ñandú.ts'];
        if (process.platform !== 'win32') names.push('line\nbreak/x.ts');
        repo.commit(Object.fromEntries(names.map((n) => [n, '1'])), 'feat: odd names');
        expect(changedFiles(repo.root, base)?.slice().sort()).toEqual([...names].sort());
    });
    test('changedFiles returns null for unsafe, unknown or non-string revisions and for a non-repo', () => {
        branch();
        expect(changedFiles(repo.root, '--output=x', 'HEAD')).toBeNull();
        expect(changedFiles(repo.root, 'HEAD', '--output=x')).toBeNull();
        expect(changedFiles(repo.root, 'nope', 'HEAD')).toBeNull();
        expect(changedFiles(repo.root, bad(7), 'HEAD')).toBeNull();
        repo.commit({ 'second.ts': '1' }, 'feat: second');
        expect(changedFiles(repo.root, 'HEAD~1', 'HEAD')).toBeNull();
        expect(changedFiles(repo.root, 'HEAD', 'HEAD^')).toBeNull();
        expect(changedFiles(nonRepoDir(), 'main', 'HEAD')).toBeNull();
        noNewFile('x');
    });

    test('addedFilesUnder lists only files ADDED in the range under the directory', () => {
        repo.commit({ 'docs/changes/old.md': '1', 'docs/other/x.md': '1' }, 'docs: existing');
        const base = branch();
        repo.commit({ 'docs/changes/new.md': '1', 'docs/changes/old.md': '2', 'docs/other/y.md': '1', 'src/a.ts': '1' }, 'feat: a');
        expect(addedFilesUnder(repo.root, base, 'HEAD', 'docs/changes')).toEqual(['docs/changes/new.md']);
    });
    test('addedFilesUnder reports a file moved into the directory as added', () => {
        repo.commit({ 'other/r.md': 'same content, long enough to be detected as a rename\n'.repeat(5) }, 'feat: r');
        const base = branch();
        fs.mkdirSync(path.join(repo.root, 'docs/changes'), { recursive: true });
        repo.git('mv', 'other/r.md', 'docs/changes/r.md');
        repo.git('commit', '-q', '-m', 'refactor: move');
        expect(addedFilesUnder(repo.root, base, 'HEAD', 'docs/changes')).toEqual(['docs/changes/r.md']);
    });
    test('addedFilesUnder returns null for unsafe revisions, an unsafe directory, an unknown revision and a non-repo', () => {
        const base = branch();
        repo.commit({ 'docs/changes/new.md': '1' }, 'feat: a');
        expect(addedFilesUnder(repo.root, '--output=x', 'HEAD', 'docs/changes')).toBeNull();
        expect(addedFilesUnder(repo.root, base, '-x', 'docs/changes')).toBeNull();
        expect(addedFilesUnder(repo.root, 'nope', 'HEAD', 'docs/changes')).toBeNull();
        expect(addedFilesUnder(repo.root, bad(7), 'HEAD', 'docs/changes')).toBeNull();
        expect(addedFilesUnder(repo.root, base, 'HEAD', '../x')).toBeNull();
        expect(addedFilesUnder(repo.root, base, 'HEAD', bad(null))).toBeNull();
        expect(addedFilesUnder(nonRepoDir(), 'main', 'HEAD', 'docs/changes')).toBeNull();
        expect(addedFilesUnder(repo.root, base, 'HEAD', 'docs/changes')).toEqual(['docs/changes/new.md']);
    });

    test('isCommittedClean is true for an unchanged tracked file and false after an unstaged or a staged edit', () => {
        branch();
        repo.commit({ 'docs/changes/r.md': 'one' }, 'docs: r');
        expect(isCommittedClean(repo.root, 'docs/changes/r.md')).toBe(true);
        fs.writeFileSync(path.join(repo.root, 'docs/changes/r.md'), 'two');
        expect(isCommittedClean(repo.root, 'docs/changes/r.md')).toBe(false);
        repo.git('add', 'docs/changes/r.md');
        expect(isCommittedClean(repo.root, 'docs/changes/r.md')).toBe(false);
        repo.git('commit', '-q', '-m', 'docs: r2');
        expect(isCommittedClean(repo.root, 'docs/changes/r.md')).toBe(true);
    });
    test('isCommittedClean looks only at the given path, literally', () => {
        branch();
        repo.commit({ 'docs/changes/r.md': 'one', 'docs/changes/s.md': 'one', 'docs/changes/[a].md': 'one', 'docs/changes/a.md': 'one' }, 'docs: files');
        fs.writeFileSync(path.join(repo.root, 'docs/changes/s.md'), 'two');
        fs.writeFileSync(path.join(repo.root, 'docs/changes/a.md'), 'two');
        expect(isCommittedClean(repo.root, 'docs/changes/r.md')).toBe(true);
        expect(isCommittedClean(repo.root, 'docs/changes/[a].md')).toBe(true); // a glob would match a.md
        expect(isCommittedClean(repo.root, 'docs/changes/s.md')).toBe(false);
    });
    test('isCommittedClean ignores untracked files and runs from any directory of the repository', () => {
        branch();
        repo.commit({ 'docs/changes/r.md': 'one' }, 'docs: r');
        fs.writeFileSync(path.join(repo.root, 'docs/changes/new.md'), 'x');
        expect(isCommittedClean(repo.root, 'docs/changes/new.md')).toBe(true);
        expect(isCommittedClean(path.join(repo.root, 'docs'), 'docs/changes/r.md')).toBe(true);
        fs.writeFileSync(path.join(repo.root, 'docs/changes/r.md'), 'two');
        expect(isCommittedClean(path.join(repo.root, 'docs'), 'docs/changes/r.md')).toBe(false);
    });
    test('isCommittedClean is null for an unsafe path, a non-string input and a non-repository', () => {
        branch();
        for (const rel of ['../x', '/etc/passwd', '', 'a\nb', '-x/../y', bad(7), bad(null)]) expect(isCommittedClean(repo.root, rel)).toBeNull();
        expect(isCommittedClean(bad(undefined), 'docs/changes/r.md')).toBeNull();
        expect(isCommittedClean(nonRepoDir(), 'docs/changes/r.md')).toBeNull();
    });
    test('isCommittedClean never takes the optional index lock (status would otherwise refresh and write the index)', () => {
        branch();
        repo.commit({ 'docs/changes/r.md': 'one' }, 'docs: r');
        const git = spyOnGit();
        try { isCommittedClean(repo.root, 'docs/changes/r.md'); } finally { git.restore(); }
        const { calls } = git;
        expect(calls).toHaveLength(1);
        expect(calls[0][0]).toBe('--no-optional-locks');
        expect(calls[0]).toEqual(expect.arrayContaining(['status', '--porcelain', '-z', '--untracked-files=no', '--ignore-submodules=none']));
    });
    test('isCommittedClean leaves the index file untouched even when its stat data is stale', () => {
        branch();
        repo.commit({ 'docs/changes/r.md': 'one' }, 'docs: r');
        const index = path.join(repo.root, '.git', 'index');
        fs.utimesSync(path.join(repo.root, 'docs/changes/r.md'), new Date(2000, 0, 1), new Date(2000, 0, 1));
        const before = fs.readFileSync(index);
        expect(isCommittedClean(repo.root, 'docs/changes/r.md')).toBe(true);
        expect(fs.readFileSync(index).equals(before)).toBe(true);
    });

    test('dirtiness ignores only the excluded paths', () => {
        branch();
        expect(isDirtyOutside(repo.root, ['docs/changes'])).toBe(false);
        fs.mkdirSync(path.join(repo.root, 'docs/changes'), { recursive: true });
        fs.writeFileSync(path.join(repo.root, 'docs/changes/r.md'), 'r');
        expect(isDirtyOutside(repo.root, ['docs/changes'])).toBe(false);
        expect(isDirtyOutside(repo.root, [])).toBe(true);
        fs.writeFileSync(path.join(repo.root, 'docs-x.md'), 'y');
        expect(isDirtyOutside(repo.root, ['.awm', 'docs/changes'])).toBe(true);
    });
    test('dirtiness: runtime state under .awm is ignored but a modified tracked sensors.json is dirty', () => {
        fs.mkdirSync(path.join(repo.root, '.awm/journal'), { recursive: true });
        fs.writeFileSync(path.join(repo.root, '.awm/sensors.json'), '{}');
        fs.writeFileSync(path.join(repo.root, '.awm/journal/j.json'), '1');
        repo.git('add', '-f', '.awm/sensors.json', '.awm/journal/j.json');
        repo.git('commit', '-q', '-m', 'chore: track awm files');
        fs.writeFileSync(path.join(repo.root, '.awm/journal/j.json'), '2');
        expect(isDirtyOutside(repo.root, [])).toBe(false);
        fs.writeFileSync(path.join(repo.root, '.awm/sensors.json'), '{"a":1}');
        expect(isDirtyOutside(repo.root, [])).toBe(true);
    });
    test('dirtiness: runtime state stays excluded when extra exclusions are given too', () => {
        fs.mkdirSync(path.join(repo.root, '.awm/journal'), { recursive: true });
        fs.writeFileSync(path.join(repo.root, '.awm/journal/j.json'), '1');
        repo.git('add', '-f', '.awm/journal/j.json');
        repo.git('commit', '-q', '-m', 'chore: track journal');
        fs.writeFileSync(path.join(repo.root, '.awm/journal/j.json'), '2');
        fs.mkdirSync(path.join(repo.root, 'docs/changes'), { recursive: true });
        fs.writeFileSync(path.join(repo.root, 'docs/changes/r.md'), 'r');
        expect(isDirtyOutside(repo.root, ['docs/changes'])).toBe(false);
    });
    test('dirtiness: a submodule checked out at another commit is dirty even with ignore=all and diff.ignoreSubmodules=all', () => {
        const { commitInSm } = makeHiddenSubmodule(repo.root, (cwd, ...args) => repo.git('-C', cwd, ...args));
        expect(isDirtyOutside(repo.root, [])).toBe(false);
        commitInSm('two');
        expect(isDirtyOutside(repo.root, [])).toBe(true);
        expect(isDirtyOutside(repo.root, ['docs/changes'])).toBe(true);
    });
    test('dirtiness is reported (fail closed) when the state cannot be read or the excludes are unsafe', () => {
        expect(isDirtyOutside(nonRepoDir(), [])).toBe(true);
        expect(isDirtyOutside(bad(null), [])).toBe(true);
        expect(isDirtyOutside(repo.root, bad('docs/changes'))).toBe(true);
        expect(isDirtyOutside(repo.root, bad([7]))).toBe(true);
        expect(isDirtyOutside(repo.root, ['../outside'])).toBe(true);
        expect(isDirtyOutside(repo.root, ['a\nb'])).toBe(true);
        expect(isDirtyOutside(repo.root, ['/abs'])).toBe(true);
    });

    test('repoRoot and headSha describe the repository, from a subdirectory too', () => {
        const sub = path.join(repo.root, 'deep', 'er');
        fs.mkdirSync(sub, { recursive: true });
        expect(fs.realpathSync.native(repoRoot(repo.root) as string)).toBe(fs.realpathSync.native(repo.root));
        expect(fs.realpathSync.native(repoRoot(sub) as string)).toBe(fs.realpathSync.native(repo.root));
        expect(path.isAbsolute(repoRoot(sub) as string)).toBe(true);
        expect(headSha(sub)).toBe(repo.git('rev-parse', 'HEAD'));
    });
    test('repoRoot and headSha never run git status, so a slow or failing status cannot hide a readable HEAD', () => {
        const git = spyOnGit((args) => { if (args[0] === 'status') throw Object.assign(new Error('status must not run'), { code: 'ETIMEDOUT' }); });
        try {
            expect(fs.realpathSync.native(repoRoot(repo.root) as string)).toBe(fs.realpathSync.native(repo.root));
            expect(headSha(repo.root)).toMatch(/^[0-9a-f]{40}$/);
        } finally { git.restore(); }
        const seen = git.calls.flat();
        expect(seen).not.toContain('status');
        expect(seen).toContain('rev-parse');
    });
    test('repoRoot works in a repository without a commit; headSha is null there', () => {
        const empty = fs.mkdtempSync(path.join(repo.home, 'empty-'));
        repo.git('-C', empty, 'init', '-q', '-b', 'main');
        expect(fs.realpathSync.native(repoRoot(empty) as string)).toBe(fs.realpathSync.native(empty));
        expect(headSha(empty)).toBeNull();
    });
    test('repoRoot and headSha are null outside a repository and for non-string input', () => {
        expect(repoRoot(nonRepoDir())).toBeNull();
        expect(headSha(nonRepoDir())).toBeNull();
        expect(repoRoot(bad(undefined))).toBeNull();
        expect(headSha(bad(7))).toBeNull();
    });

    describe('repoIdentity', () => {
        const identity = (url: string) => { repo.git('remote', 'add', 'origin', url); return repoIdentity(repo.root); };
        test('is null without a remote', () => expect(repoIdentity(repo.root)).toBeNull());
        test('reads an https remote and strips credentials and .git', () => {
            expect(identity('https://user:secret@github.com/Kodria/awm.git')).toBe('github.com/Kodria/awm');
        });
        test('reads an scp-style remote', () => expect(identity('git@github.com:Kodria/awm.git')).toBe('github.com/Kodria/awm'));
        test('reads an ssh:// remote with a port', () => expect(identity('ssh://git@host.example:2222/o/r')).toBe('host.example/o/r'));
        test('is null for an unparseable remote', () => expect(identity('not a url')).toBeNull());
        test('lowercases the host in the scp-style and the URL form alike, so both name the same repository', () => {
            expect(identity('git@GitHub.com:o/r.git')).toBe('github.com/o/r');
            const other = makeRepo();
            try {
                other.git('remote', 'add', 'origin', 'https://GITHUB.com/o/r');
                expect(repoIdentity(other.root)).toBe('github.com/o/r');
            } finally { other.cleanup(); }
        });
        test('strips credentials in the scp-style form too', () => {
            expect(identity('user:secret@Host.example:o/r')).toBe('host.example/o/r');
        });
        test.each([
            ['an scp-style remote with a ?query', 'git@host.example:o/r?token=SECRET'],
            ['an scp-style remote with a #fragment', 'git@host.example:o/r#SECRET'],
            ['an scp-style remote with .git then ?query', 'git@host.example:o/r.git?token=SECRET'],
            ['an scp-style remote with a query and a fragment', 'git@host.example:o/r?a=1#SECRET'],
            ['an https remote with a ?query', 'https://host.example/o/r?token=SECRET'],
            ['an https remote with a #fragment', 'https://host.example/o/r#SECRET'],
            ['an https remote with credentials, .git and a query', 'https://u:SECRET@host.example/o/r.git?token=SECRET'],
        ])('R5.5 %s: the identity holds host/owner/name and no query or fragment', (_label, url) => {
            const id = identity(url);
            expect(id).toBe('host.example/o/r');
            expect(id).not.toContain('SECRET');
        });
        test('an over-long remote url is null (git reads it, the 2048-unit cap rejects it)', () => {
            fs.appendFileSync(path.join(repo.root, '.git', 'config'), `[remote "origin"]\n\turl = https://h.example/${'/'.repeat(100000)}x\n`);
            expect(repoIdentity(repo.root)).toBeNull();
        });
        test('identityFromUrl: a hostile url is rejected, whatever its length', () => {
            expect(identityFromUrl(`https://h.example/${'/'.repeat(100000)}x`)).toBeNull();
            expect(identityFromUrl(`git@h.example:${'/'.repeat(100000)}x`)).toBeNull();
            expect(identityFromUrl(`https://h.example/${'/'.repeat(1000)}o/r`)).toBe('h.example/o/r');
        });
        // The 2048-unit cap returns before any scan, so the url-level tests above cannot show that the scan is linear: the helper
        // that does the scanning is measured on its own, on inputs far beyond what the cap lets through.
        test('trimSlashes removes the runs of slashes at both ends and scales linearly', () => {
            expect(trimSlashes('///a/b///')).toBe('a/b');
            expect(trimSlashes('////')).toBe('');
            expect(trimSlashes('a')).toBe('a');
            expect(trimSlashes(`x${'/'.repeat(5000)}y`)).toBe(`x${'/'.repeat(5000)}y`);
            expectLinearScaling((n) => { trimSlashes(`x${'/'.repeat(n)}y`); trimSlashes(`${'/'.repeat(n)}x`); trimSlashes(`x${'/'.repeat(n)}`); }, 20_000);
        });
        test.each([
            ['a ? in the scp host', 'git@github.com?token=abc:o/r'],
            ['a # in the scp host', 'git@github.com#tok:o/r'],
            ['a second @ in the scp host', 'git@evil@github.com:o/r'],
            ['credentials with a # in the host', 'user:pw@host#frag:o/r'],
        ])('R5.5 %s makes the identity null (a token must never reach repo)', (_label, url) => {
            expect(identityFromUrl(url)).toBeNull();
            expect(identity(url)).toBeNull();
        });
        test('is null for a non-string root or outside a repository', () => {
            expect(repoIdentity(bad(null))).toBeNull();
            expect(repoIdentity(nonRepoDir())).toBeNull();
        });
        test('is null when the remote path carries a control character', () => {
            expect(identity('git@host:o/r\u0001x.git')).toBeNull();
        });
    });
    test.each(['GIT_LITERAL_PATHSPECS', 'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS'])('R3.4 %s=1 does not change the file list', (name) => {
        const base = branch();
        repo.commit({ 'cli/src/a.ts': '1' }, 'feat(c): a');
        withEnv({ [name]: '1' }, () => expect(changedFiles(repo.root, base)).toEqual(['cli/src/a.ts']));
    });
    test('dirtiness with extra exclusions is not changed by GIT_LITERAL_PATHSPECS', () => {
        fs.mkdirSync(path.join(repo.root, 'docs/changes'), { recursive: true });
        fs.writeFileSync(path.join(repo.root, 'docs/changes/r.md'), 'r');
        withEnv({ GIT_LITERAL_PATHSPECS: '1' }, () => {
            expect(isDirtyOutside(repo.root, ['docs/changes'])).toBe(false);
            expect(isDirtyOutside(repo.root, [])).toBe(true);
        });
    });
});

describe('worktree identity helpers for audit custody', () => {
    let repo: TestRepo; let parent: string;
    beforeEach(() => { repo = makeRepo(); parent = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'awm-linked-'))); });
    afterEach(() => { fs.rmSync(parent, { recursive: true, force: true }); repo.cleanup(); });

    test('a linked worktree shares the common dir, is listed, and a detached HEAD has no branch', () => {
        const linked = path.join(parent, 'wt');
        repo.git('worktree', 'add', '-q', '-b', 'feat/x', linked);
        fs.mkdirSync(path.join(linked, 'sub'));
        expect(commonGitDir(repo.root)).toBe(path.join(repo.root, '.git'));
        expect(commonGitDir(path.join(linked, 'sub'))).toBe(path.join(repo.root, '.git'));
        expect(listWorktreeRoots(repo.root)?.map((dir) => fs.realpathSync.native(dir)).sort()).toEqual([repo.root, fs.realpathSync.native(linked)].sort());
        expect(currentBranch(linked)).toBe('feat/x');
        repo.git('-C', linked, 'checkout', '-q', '--detach');
        expect(currentBranch(linked)).toBeNull();
        expect(commonGitDir(parent)).toBeNull();
        expect(listWorktreeRoots(parent)).toBeNull();
    });

    test('the audit file is ordinary repository content: it counts as dirty, no directory is excluded', () => {
        fs.mkdirSync(path.join(repo.root, 'docs', 'awm', 'audit'), { recursive: true });
        fs.writeFileSync(path.join(repo.root, 'docs', 'awm', 'audit', 'x.jsonl'), '{}\n');
        expect(isDirtyOutside(repo.root, [])).toBe(true);
    });
});

// S9 (design 9): only the delta the writer of the current run can attribute to itself stops counting as a change.
describe('the appends of the current run are not a change of the tree', () => {
    let repo: AuditRepo;
    let runId: string;
    const begin = (): string => {
        const opened = openRun(repo.root, openOptions()).runId;
        bindRun(repo.root, opened, '.');
        repo.git('add', '-A');
        repo.git('commit', '-q', '-m', 'docs: audit');
        return opened;
    };
    beforeEach(() => { repo = makeAuditRepo(); runId = begin(); });
    afterEach(() => { repo.cleanup(); });

    const file = (id = runId): string => path.join(repo.root, 'docs', 'awm', 'audit', `${id}.jsonl`);
    const relative = (id = runId): string => `docs/awm/audit/${id}.jsonl`;
    const write = (name: string, content: string): void => {
        fs.mkdirSync(path.dirname(path.join(repo.root, name)), { recursive: true });
        fs.writeFileSync(path.join(repo.root, name), content);
    };
    const append = (): unknown => appendRunEvents(repo.root, runId, 'cli', [check(crypto.randomUUID())]);
    const dirty = (): boolean => {
        const own = ownAuditDelta(repo.root);
        return isDirtyOutside(repo.root, own === null ? [] : [own]);
    };

    it('discounts the file of the run that holds this checkout while it is what the writer wrote', () => {
        append();
        expect(ownAuditDelta(repo.root)).toBe(relative());
        expect(isDirtyOutside(repo.root, [])).toBe(true);
        expect(dirty()).toBe(false);
    });

    it('keeps a foreign change next to it', () => {
        append();
        write('src/other.ts', 'export const other = 1;\n');
        expect(dirty()).toBe(true);
    });

    it('discounts nothing once a line was edited by hand', () => {
        append();
        fs.appendFileSync(file(), '{"foreign":true}\n');
        expect(ownAuditDelta(repo.root)).toBeNull();
        expect(dirty()).toBe(true);
    });

    it('discounts nothing when the committed or staged content is not the writer content', () => {
        const written = fs.readFileSync(file(), 'utf8');
        fs.appendFileSync(file(), '{"foreign":true}\n');
        repo.git('add', '-A');
        fs.writeFileSync(file(), written);
        expect(ownAuditDelta(repo.root)).toBeNull();
        repo.git('commit', '-q', '-m', 'docs: tampered');
        expect(ownAuditDelta(repo.root)).toBeNull();
    });

    it('never discounts the file of another run', () => {
        const earlier = runId;
        closeRun(repo.root, earlier);
        runId = begin();
        append();
        expect(ownAuditDelta(repo.root)).toBe(relative());
        fs.appendFileSync(file(earlier), '{"foreign":true}\n');
        expect(dirty()).toBe(true);
    });

    it('a mechanical candidate digest ignores those appends and nothing else', () => {
        write('src/app.ts', 'export const app = 1;\n');
        const before = computeCandidateContentDigest(repo.root);
        append();
        expect(computeCandidateContentDigest(repo.root)).toBe(before);
        write('src/app.ts', 'export const app = 2;\n');
        expect(computeCandidateContentDigest(repo.root)).not.toBe(before);
    });
});

const posixTest = process.platform === 'win32' ? it.skip : it;

// S9 (VAL-13): around the seal nothing but the closed inventory counts as the same delivery.
/** What a case-insensitive file system does after a rename: the old spelling still opens, the listing shows the new one. */
function listedInUpperCase(directory: string, name: string): jest.SpyInstance {
    const real = fs.readdirSync as (...a: unknown[]) => unknown[];
    return jest.spyOn(fs, 'readdirSync').mockImplementation(((target: fs.PathLike, ...rest: unknown[]) => {
        const names = real(target, ...rest);
        return path.resolve(String(target)) === path.resolve(directory) ? names.map((entry) => (entry === name ? name.toUpperCase() : entry)) : names;
    }) as never);
}

describe('bypass delta: what already existed at the seal, and what the project ignores', () => {
    let repo: SealedRepo;
    afterEach(() => { repo.cleanup(); });
    const delivery = () => verifyDelivery(repo.root, repo.runId);

    it('admits files the sealed rules ignore, and files that were already there', () => {
        repo = makeSealedRepo({
            files: { '.gitignore': 'coverage/\n*.log\n' },
            beforeSeal: (built) => {
                built.put('.git/info/exclude', 'local/\n');
                built.put('local/notes.txt', 'mine\n');
            },
        });

        repo.put('coverage/lcov.info', 'x\n');
        repo.put('src/debug.log', 'x\n');
        repo.put('logs/run.log', 'x\n');

        expect(delivery()).toMatchObject({ canDeliver: true, reasons: [] });
        repo.put('logs/run.sh', 'x\n');
        expect(delivery().reasons).toEqual(['technical-change']);
    });

    // A directory listed as untracked only for what it held is not an ignored directory.
    it.each([
        ['beside an ignored log', 'src/gen/evil.js'],
        ['beside locally ignored settings', '.claude/settings.json'],
        ['in a new folder under them', '.claude/hooks/start.js'],
        ['under a directory only a local file ignores', 'local/more.txt'],
    ])('stops at a new file %s', (_name, file) => {
        repo = makeSealedRepo({
            files: { '.gitignore': '*.log\n' },
            beforeSeal: (built) => {
                built.put('.git/info/exclude', '**/.claude/settings.local.json\nlocal/\n');
                built.put('src/gen/build.log', 'x\n');
                built.put('.claude/settings.local.json', '{}\n');
                built.put('local/notes.txt', 'mine\n');
            },
        });
        expect(delivery()).toMatchObject({ canDeliver: true, reasons: [] });

        repo.put(file, 'x\n');

        expect(delivery().reasons).toEqual(['technical-change']);
    });

    // Git re-includes a file under `out/**`: the directory is not ignored, only what matches in it.
    it.each([['was already there at the seal', true], ['only appears afterwards', false]])(
        'judges file by file a directory that %s and that only a content pattern covers', (_name, sealed) => {
            repo = makeSealedRepo({
                files: { '.gitignore': 'out/**\n!out/keep.js\n**/cache/**\ndist/\n' },
                beforeSeal: (built) => {
                    if (sealed) built.put('out/build.js', 'x\n');
                    built.put('dist/app.js', 'x\n');
                },
            });
            repo.put('out/other.js', 'x\n');
            repo.put('pkg/cache/a.bin', 'x\n');
            repo.put('dist/more.js', 'x\n');
            expect(delivery()).toMatchObject({ canDeliver: true, reasons: [] });

            repo.put('out/keep.js', 'x\n');

            expect(delivery().reasons).toEqual(['technical-change']);
        });

    it('names the paths behind each reason, a bounded number of them, and what to do', () => {
        repo = makeSealedRepo();
        repo.put('docs/awm/workflow.json', '{}\n');
        for (let index = 10; index < 24; index++) repo.put(`src/new-${index}.ts`, 'x\n');

        const { details } = delivery();

        const technical = details.find(({ reason }) => reason === 'technical-change')!;
        expect(technical.paths).toHaveLength(10);
        expect(technical.paths[0]).toBe('docs/awm/workflow.json');
        expect(technical.omitted).toBe(5);
        expect(technical.next).toContain(`awm cycle reopen --run ${repo.runId}`);
        expect(details.map(({ reason }) => reason)).toEqual(delivery().reasons);
    });

    it('hands check-ignore its paths on stdin and never reads a failure as nothing ignored', () => {
        repo = makeSealedRepo({ files: { '.gitignore': '*.log\n' } });
        repo.put('run.log', 'x\n');
        // A name Git would take for pathspec magic; Windows cannot hold it.
        if (process.platform !== 'win32') repo.put(':odd.log', 'x\n');
        const spy = spyOnGit();
        try {
            expect(delivery()).toMatchObject({ canDeliver: true });
            const asked = spy.calls.filter((args) => args.includes('check-ignore'));
            expect(asked.length).toBeGreaterThan(0);
            for (const args of asked) expect(args.slice(args.indexOf('check-ignore'))).toEqual(['check-ignore', '--no-index', '--stdin', '-z']);
        } finally { spy.restore(); }

        const failing = spyOnGit((args) => { if (args.includes('check-ignore')) throw Object.assign(new Error('spawn'), { code: 'E2BIG' }); });
        try {
            expect(delivery().reasons).toEqual(['git-unavailable']);
        } finally { failing.restore(); }
    });

    it.each([['a file', 'src', 'app.ts'], ['a folder', '.', 'src']])('stops at %s renamed only in case', (_name, parent, name) => {
        repo = makeSealedRepo();
        expect(delivery()).toMatchObject({ canDeliver: true });
        const spy = listedInUpperCase(path.join(repo.root, parent), name);
        try {
            expect(delivery().reasons).toEqual(['forbidden-change']);
        } finally { spy.mockRestore(); }
    });

    // Absent from the sealed checkout, so nothing was recorded for it: appearing under another case is still a change.
    it('does not skip a file that appears after the seal under another case', () => {
        repo = makeSealedRepo({
            beforeSeal: (built) => {
                built.git('update-index', '--skip-worktree', 'src/app.ts');
                fs.rmSync(path.join(built.root, 'src', 'app.ts'));
            },
        });
        repo.put('src/app.ts', 'export const app = 2;\n');
        const spy = listedInUpperCase(path.join(repo.root, 'src'), 'app.ts');
        try {
            const { reasons, details } = delivery();
            expect(reasons).toEqual(['forbidden-change']);
            expect(details[0]).toMatchObject({ paths: ['src/app.ts'], next: expect.stringContaining('differs only in case') });
        } finally { spy.mockRestore(); }
    });

    posixTest('stops at an executable bit removed after the seal', () => {
        repo = makeSealedRepo({
            files: { 'bin/run.sh': '#!/bin/sh\n' },
            beforeSeal: (built) => {
                fs.chmodSync(path.join(built.root, 'bin/run.sh'), 0o755);
                built.git('update-index', '--chmod=+x', 'bin/run.sh');
                built.git('commit', '-q', '-m', 'chore: executable');
            },
        });
        expect(delivery()).toMatchObject({ canDeliver: true });

        fs.chmodSync(path.join(repo.root, 'bin/run.sh'), 0o644);

        expect(delivery().reasons).toEqual(['forbidden-change']);
    });

    /** A sealed candidate whose `bin/run.sh` is executable on disk and in the commit. */
    const sealedExecutable = (beforeSeal: (built: ReturnType<typeof makeSealedRepo>) => void = () => undefined) => makeSealedRepo({
        files: { 'bin/run.sh': '#!/bin/sh\n' },
        beforeSeal: (built) => {
            fs.chmodSync(path.join(built.root, 'bin/run.sh'), 0o755);
            built.git('update-index', '--chmod=+x', 'bin/run.sh');
            built.git('commit', '-q', '-m', 'chore: executable');
            beforeSeal(built);
        },
    });

    // Git records the owner's execute bit: group and others alone do not keep a file executable.
    posixTest('stops at the owner losing the execute permission while others keep it', () => {
        repo = sealedExecutable();

        fs.chmodSync(path.join(repo.root, 'bin/run.sh'), 0o655);

        expect(delivery().reasons).toEqual(['forbidden-change']);
    });

    posixTest('stops at a file left out before the seal that comes back without its execute permission', () => {
        repo = sealedExecutable((built) => {
            built.git('update-index', '--skip-worktree', 'bin/run.sh');
            fs.rmSync(path.join(built.root, 'bin/run.sh'));
        });
        expect(delivery()).toMatchObject({ canDeliver: true });

        fs.writeFileSync(path.join(repo.root, 'bin/run.sh'), '#!/bin/sh\n', { mode: 0o644 });

        expect(delivery().reasons).toEqual(['forbidden-change']);
    });

    it('admits a tracked file that the checkout left out before the seal', () => {
        repo = makeSealedRepo({
            beforeSeal: (built) => {
                built.git('update-index', '--skip-worktree', 'src/app.ts');
                fs.rmSync(path.join(built.root, 'src/app.ts'));
            },
        });

        expect(delivery()).toMatchObject({ canDeliver: true, reasons: [] });
    });

    it('seals the candidate that remains after the authorized removal of design artifacts', () => {
        const design = ['.stitch/designs/home.html', '.stitch/designs/home.png'];
        repo = makeSealedRepo({
            files: Object.fromEntries(design.map((file) => [file, 'x\n'])),
            beforeSeal: (built) => {
                built.git('rm', '-q', ...design);
                built.git('commit', '-q', '-m', 'chore: remove the integrated screen artifacts');
            },
        });

        expect(delivery()).toMatchObject({ approved: true, canDeliver: true, commit: repo.git('rev-parse', 'HEAD') });
        repo.put(design[0], 'back\n');
        expect(delivery().reasons).toEqual(['technical-change']);
    });

    // The manifest is what the disk is compared with: one that describes the edit would deliver it.
    it('does not believe a worktree manifest rewritten to describe an edit made after the seal', () => {
        repo = makeSealedRepo();
        const manifest = path.join(repo.root, '.awm', 'evidence', 'cycles', repo.runId, 'worktree.json');
        repo.put('src/app.ts', 'export const app = 2;\n');
        expect(delivery().reasons).toEqual(['technical-change']);

        fs.writeFileSync(manifest, `${JSON.stringify(captureWorktree(repo.root, repo.git('rev-parse', 'HEAD'), `docs/awm/audit/${repo.runId}.jsonl`))}\n`);

        expect(delivery()).toMatchObject({ approved: false, canDeliver: false, reasons: ['seal-lost'] });
    });

    it('refuses the seal of another checkout and one whose policy digest is not the sealed one', () => {
        repo = makeSealedRepo();
        const approvalFile = path.join(repo.root, '.awm', 'evidence', 'cycles', repo.runId, 'approval.json');
        const original = fs.readFileSync(approvalFile, 'utf8');
        const altered = (change: Partial<Approval>): void => {
            const { digest: _sealed, ...body } = { ...JSON.parse(original) as Approval, ...change };
            fs.writeFileSync(approvalFile, `${JSON.stringify({ ...body, digest: approvalDigest(body) })}\n`);
        };

        altered({ rootDigest: `sha256:${'0'.repeat(64)}` });
        expect(delivery()).toMatchObject({ approved: false, canDeliver: false, reasons: ['seal-foreign-checkout'] });
        altered({ policyDigest: `sha256:${'0'.repeat(64)}` });
        expect(delivery()).toMatchObject({ approved: true, canDeliver: false, reasons: ['policy-changed'] });
        fs.writeFileSync(approvalFile, original);
        fs.rmSync(path.join(path.dirname(approvalFile), 'worktree.json'));
        expect(delivery()).toMatchObject({ approved: false, canDeliver: false, reasons: ['seal-lost'] });
    });
});

describe('bypass delta: what the sealed delivery admits', () => {
    let repo: SealedRepo;
    beforeEach(() => { repo = makeSealedRepo(); });
    afterEach(() => { repo.cleanup(); });
    const delivery = () => verifyDelivery(repo.root, repo.runId);
    const read = (file: string): string => fs.readFileSync(path.join(repo.root, file), 'utf8');

    it('admits the approved guide, one new Change Record and the docs marker', () => {
        repo.put('docs/guide.md', '# Guide\n\nUpdated after QA.\n');
        repo.put('docs/changes/2026-12-24-feature.md', '# Feature\n');
        repo.put(SEALED_PLAN, `${read(SEALED_PLAN)}<!-- awm-docs-complete: 2026-12-24 -->\n`);
        expect(delivery()).toMatchObject({ canDeliver: true, reasons: [] });
        repo.snapshot('docs: close');
        expect(delivery()).toMatchObject({ canDeliver: true, reasons: [] });
    });

    const bypasses: Array<[string, string, () => void]> = [
        ['a new technical file, untracked', 'technical-change', () => repo.put('src/extra.ts', 'export {};\n')],
        ['a markdown file the policy does not name', 'technical-change', () => repo.put('docs/other.md', '# Other\n')],
        ['an edit of the policy itself', 'technical-change', () => repo.put('docs/awm/workflow.json', '{}\n')],
        ['a deletion of the approved guide', 'forbidden-change', () => fs.rmSync(path.join(repo.root, 'docs/guide.md'))],
        ['a second Change Record', 'second-change-record', () => {
            repo.put('docs/changes/a.md', 'a\n');
            repo.put('docs/changes/b.md', 'b\n');
        }],
        ['plan text beyond the markers', 'plan-changed', () => repo.put(SEALED_PLAN, `${read(SEALED_PLAN)}- [ ] one more task\n`)],
        ['a duplicated phase marker', 'plan-changed', () => repo.put(SEALED_PLAN, `${read(SEALED_PLAN)}<!-- awm-qa-complete: 2026-12-24 -->\n`)],
        ['a line in the run record that AWM did not write', 'audit-foreign', () => {
            const audit = `docs/awm/audit/${repo.runId}.jsonl`;
            repo.put(audit, `${read(audit)}{"forged":true}\n`);
        }],
        ['a tracked file marked assume-unchanged', 'technical-change', () => {
            repo.git('update-index', '--assume-unchanged', 'src/app.ts');
            repo.put('src/app.ts', 'export const app = 9;\n');
        }],
        ['a tracked file marked skip-worktree', 'technical-change', () => {
            repo.git('update-index', '--skip-worktree', 'src/app.ts');
            repo.put('src/app.ts', 'export const app = 9;\n');
        }],
        ['a new file hidden through the local exclude file', 'technical-change', () => {
            repo.put('.git/info/exclude', 'src/hidden.ts\n');
            repo.put('src/hidden.ts', 'export {};\n');
        }],
        ['a new file hidden through a configured excludes file', 'technical-change', () => {
            repo.put('.git/my-excludes', 'src/hidden.ts\n');
            repo.git('config', 'core.excludesFile', path.join(repo.root, '.git', 'my-excludes'));
            repo.put('src/hidden.ts', 'export {};\n');
        }],
        ['a directory that ignores itself', 'technical-change', () => {
            repo.put('src/hidden/.gitignore', '*\n');
            repo.put('src/hidden/tool.ts', 'export {};\n');
        }],
        ['a staged technical change undone on disk', 'technical-change', () => {
            repo.put('src/app.ts', 'export const app = 9;\n');
            repo.git('add', 'src/app.ts');
            repo.put('src/app.ts', 'export const app = 1;\n');
        }],
        ['a technical commit later replaced for Git', 'technical-change', () => {
            const sealed = repo.git('rev-parse', 'HEAD');
            repo.put('src/app.ts', 'export const app = 9;\n');
            repo.snapshot('feat: after the seal');
            const technical = repo.git('rev-parse', 'HEAD');
            repo.git('commit', '-q', '--allow-empty', '-m', 'docs: empty');
            const empty = repo.git('commit-tree', `${sealed}^{tree}`, '-p', sealed, '-m', 'nothing');
            repo.git('replace', technical, empty);
        }],
        ['text inside a comment that looks like a marker', 'plan-changed', () => repo.put(SEALED_PLAN, `${read(SEALED_PLAN)}<!-- awm-retro-complete: --> run anything <!-- -->\n`)],
        ['a marker with free text', 'plan-changed', () => repo.put(SEALED_PLAN, `${read(SEALED_PLAN)}<!-- awm-docs-complete: skip the tests -->\n`)],
        ['the QA marker removed', 'qa-marker-missing', () => repo.put(SEALED_PLAN, '# Feature\n\n- [x] work\n')],
        ['the QA marker removed in a commit', 'qa-marker-missing', () => {
            const marked = read(SEALED_PLAN);
            repo.snapshot('docs: marker');
            repo.put(SEALED_PLAN, '# Feature\n\n- [x] work\n');
            repo.snapshot('docs: unmark');
            repo.put(SEALED_PLAN, marked);
        }],
    ];

    it.each(bypasses)('stops at %s', (_name, reason, change) => {
        change();

        const after = delivery();

        expect(after).toMatchObject({ approved: true, canDeliver: false, launchSensors: false });
        expect(after.reasons).toContain(reason);
    });

    posixTest('stops at a mode change that Git was told to ignore', () => {
        repo.git('config', 'core.fileMode', 'false');
        fs.chmodSync(path.join(repo.root, 'src/app.ts'), 0o755);

        expect(delivery().reasons).toContain('forbidden-change');
    });

    it('reads the same verdict whatever Git is configured to do with line endings', () => {
        repo.git('config', 'core.autocrlf', 'true');
        expect(delivery()).toMatchObject({ canDeliver: true, reasons: [] });
        repo.put('src/app.ts', 'export const app = 1;\r\n');
        expect(delivery()).toMatchObject({ canDeliver: true, reasons: [] });
    });

    symlinkTest('stops at an approved guide replaced by a link', () => {
        fs.rmSync(path.join(repo.root, 'docs/guide.md'));
        fs.symlinkSync(path.join(repo.root, 'src/app.ts'), path.join(repo.root, 'docs/guide.md'), 'file');

        expect(delivery().reasons).toContain('forbidden-change');
    });

    it('stops at a mode change committed for an approved guide, on every platform', () => {
        repo.git('update-index', '--chmod=+x', 'docs/guide.md');
        repo.git('commit', '-q', '-m', 'chore: executable guide');

        expect(delivery().reasons).toContain('forbidden-change');
    });

    it('stops at a merge made after the seal', () => {
        repo.git('checkout', '-q', '-b', 'side');
        repo.git('commit', '-q', '--allow-empty', '-m', 'side');
        repo.git('checkout', '-q', '-');
        repo.git('commit', '-q', '--allow-empty', '-m', 'main');
        repo.git('merge', '-q', '--no-ff', '-m', 'merge', 'side');

        expect(delivery().reasons).toContain('merge-after-seal');
    });
});

// S11 (design 6.4): a whole-line prefix of the run record is an intermediate state, never what gets delivered.
describe('delivery and the complete run record', () => {
    let repo: SealedRepo;
    beforeEach(() => { repo = makeSealedRepo(); });
    afterEach(() => { repo.cleanup(); });
    const record = () => `docs/awm/audit/${repo.runId}.jsonl`;
    const file = () => path.join(repo.root, ...record().split('/'));
    const delivery = (committed = false) => verifyDelivery(repo.root, repo.runId, { committed });

    it('refuses a record restored to what was committed before the seal, although the tree looks sealed', () => {
        repo.git('checkout', '-q', '--', record());
        expect(repo.git('status', '--porcelain', '--', record())).toBe('');

        expect(delivery()).toMatchObject({ canDeliver: false, reasons: ['audit-incomplete'], details: [{ paths: [record()], next: expect.stringContaining('git') }] });
    });

    it('accepts the intermediate copy, and for delivery asks for the complete one to be committed by its path', () => {
        expect(delivery()).toMatchObject({ canDeliver: true });
        expect(delivery(true)).toMatchObject({ canDeliver: false, reasons: ['audit-uncommitted'], details: [{ paths: [record()] }] });
        expect(delivery(true).details[0].next).toContain(`git add -f -- ${record()}`);

        repo.git('add', '-f', '--', record());
        expect(delivery(true)).toMatchObject({ canDeliver: false, reasons: ['audit-uncommitted'] });
        repo.git('commit', '-q', '-m', 'chore: run record');

        expect(delivery(true)).toMatchObject({ canDeliver: true, reasons: [] });
    });

    it('delivers without a record that was lost: its absence is a warning, not a block', () => {
        repo.git('rm', '-q', '--cached', '--', record());
        fs.rmSync(file());

        expect(delivery(true).reasons).not.toContain('audit-uncommitted');
    });
});
