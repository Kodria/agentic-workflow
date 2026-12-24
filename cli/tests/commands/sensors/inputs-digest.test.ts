import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import picomatch from 'picomatch/posix';
import {
    ABSENT_MARKER,
    CACHE_DIGEST_BASELINE_REL,
    MAX_DIGEST_FILE_BYTES,
    PICOMATCH_DIGEST_OPTIONS,
    buildAlwaysMeasuredPaths,
    computeCacheInputDigest,
    newScanMemo,
    isSafeRepoRel,
    joinRepoRel,
    toSafeRepoRel,
} from '../../../src/commands/sensors/inputs-digest';

function git(cwd: string, args: string[]): string {
    return execFileSync('git', ['-c', 'user.email=t@t.t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
    });
}

function initRepo(): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-digest-'));
    git(root, ['init', '-q', '-b', 'main']);
    return root;
}

import * as gitEnv from '../../../src/core/changes/git-env';

describe('inputs digest (RF-2.1, RF-2.12, RF-1.6)', () => {
    const roots: string[] = [];
    afterEach(() => {
        for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
    });

    it('toSafeRepoRel realpaths both sides so nested .awm/sensors.json stays relative (Windows-safe)', () => {
        const root = initRepo();
        roots.push(root);
        fs.mkdirSync(path.join(root, '.awm'), { recursive: true });
        const manifest = path.join(root, '.awm', 'sensors.json');
        fs.writeFileSync(manifest, '{}');
        // Non-canonical roots (trailing `.`, resolve vs join) must still yield a POSIX repo-rel —
        // this is the class of git-toplevel vs Node path mismatch that broke win32 CI.
        expect(toSafeRepoRel(root, manifest, 'sensorsJsonRel')).toBe('.awm/sensors.json');
        expect(toSafeRepoRel(path.join(root, '.'), path.resolve(root, '.awm', 'sensors.json'), 'sensorsJsonRel')).toBe('.awm/sensors.json');
        expect(toSafeRepoRel(root, root, 'packageRoot')).toBe('');
        const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-digest-out-'));
        roots.push(outside);
        expect(() => toSafeRepoRel(root, outside, 'escape')).toThrow(/under gitRoot|safe relative/);
    });

    it('joinRepoRel builds baseline validate path without touching the filesystem (Windows-safe)', () => {
        // Missing .awm/sensors.baseline.json must not go through toSafeRepoRel(abs) — on win32
        // realpath fallback + path.relative yields a drive-absolute string.
        expect(CACHE_DIGEST_BASELINE_REL).toBe('.awm/sensors.baseline.json');
        expect(joinRepoRel('', CACHE_DIGEST_BASELINE_REL)).toBe('.awm/sensors.baseline.json');
        expect(joinRepoRel('cli', CACHE_DIGEST_BASELINE_REL)).toBe('cli/.awm/sensors.baseline.json');
    });

    it('computeCacheInputDigest accepts non-canonical gitRoot/packageRoot (Windows-safe)', () => {
        const root = initRepo();
        roots.push(root);
        fs.writeFileSync(path.join(root, 'src.ts'), 'export {}\n');
        git(root, ['add', 'src.ts']);
        git(root, ['commit', '-q', '-m', 'init']);
        // Same physical tree via join(root, '.') — mirrors mismatched forms that made
        // bare path.relative + path.isAbsolute reject packageRoot on win32.
        const messyRoot = path.join(root, '.');
        const digest = computeCacheInputDigest({
            gitRoot: messyRoot,
            packageRoot: path.resolve(root),
            inputGlobs: ['*.ts'],
            alwaysMeasuredRepoRels: [],
        });
        expect(digest.ok).toBe(true);
        if (!digest.ok) return;
        expect(digest.matchedPaths).toContain('src.ts');
        const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-digest-pkg-out-'));
        roots.push(outside);
        expect(() => computeCacheInputDigest({
            gitRoot: root,
            packageRoot: outside,
            inputGlobs: ['*.ts'],
            alwaysMeasuredRepoRels: [],
        })).toThrow(/packageRoot must be inside gitRoot/);
    });

    it('uses picomatch options that match dotfiles and stay case-sensitive (RF-1.5/1.6)', () => {
        const withOpts = picomatch('*', { ...PICOMATCH_DIGEST_OPTIONS });
        expect(withOpts('.env')).toBe(true);
        expect(withOpts('Env')).toBe(true);
        // Without dot:true, leading-dot files would not match `*`.
        expect(picomatch('*', { posix: true, dot: false })('.env')).toBe(false);
        // Without nocase, Abc and abc are distinct under a case-sensitive pattern.
        const caseSensitive = picomatch('Abc', { ...PICOMATCH_DIGEST_OPTIONS });
        expect(caseSensitive('Abc')).toBe(true);
        expect(caseSensitive('abc')).toBe(false);
        expect(PICOMATCH_DIGEST_OPTIONS).toEqual({ dot: true, posix: true });
    });

    it('enumerates via git ls-files, matches globs with dotfiles, hashes symlink readlink, and marks ABSENT (RF-2.1)', () => {
        const root = initRepo();
        roots.push(root);
        fs.writeFileSync(path.join(root, 'src.ts'), 'a');
        fs.writeFileSync(path.join(root, '.hidden.ts'), 'h');
        fs.writeFileSync(path.join(root, 'ignored.ts'), 'i');
        fs.writeFileSync(path.join(root, '.gitignore'), 'ignored.ts\n');
        fs.symlinkSync('src.ts', path.join(root, 'link.ts'));
        git(root, ['add', '-A']);
        git(root, ['commit', '-qm', 'init']);
        // Deleted but still listed if we force a stale index entry via ls-files after delete without refresh:
        // Prefer: path in globs that is untracked absent — RF says ENOENT on lstat of listed path.
        fs.writeFileSync(path.join(root, 'gone.ts'), 'g');
        git(root, ['add', 'gone.ts']);
        git(root, ['commit', '-qm', 'gone']);
        fs.unlinkSync(path.join(root, 'gone.ts'));

        const digest = computeCacheInputDigest({
            gitRoot: root,
            packageRoot: root,
            inputGlobs: ['**/*.ts'],
            alwaysMeasuredRepoRels: [],
        });
        expect(digest.ok).toBe(true);
        if (!digest.ok) return;
        expect(digest.matchedPaths).toEqual(expect.arrayContaining(['src.ts', '.hidden.ts', 'link.ts', 'gone.ts']));
        expect(digest.matchedPaths).not.toContain('ignored.ts');
        expect(digest.contributions.find((c) => c.path === 'link.ts')).toMatchObject({ kind: 'symlink' });
        expect(digest.contributions.find((c) => c.path === 'gone.ts')).toMatchObject({ kind: 'absent', marker: ABSENT_MARKER });
        expect(digest.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    });

    it('includes always-measured sensors.json, assets, configFiles, package.json, lockfiles — not baseline.json (RF-2.12)', () => {
        const root = initRepo();
        roots.push(root);
        fs.mkdirSync(path.join(root, '.awm'), { recursive: true });
        fs.writeFileSync(path.join(root, '.awm', 'sensors.json'), '{"pack":"js-ts"}');
        fs.writeFileSync(path.join(root, '.awm', 'sensors.baseline.json'), '{"lint":[]}');
        fs.writeFileSync(path.join(root, 'package.json'), '{"name":"x"}');
        fs.writeFileSync(path.join(root, 'package-lock.json'), '{}');
        fs.writeFileSync(path.join(root, 'eslint.config.awm.mjs'), 'export default []');
        fs.writeFileSync(path.join(root, 'tsconfig.json'), '{}');
        fs.writeFileSync(path.join(root, 'src.ts'), 'x');
        git(root, ['add', '-A']);
        git(root, ['commit', '-qm', 'init']);

        const always = buildAlwaysMeasuredPaths({
            sensorsJsonRel: '.awm/sensors.json',
            assetRels: ['eslint.config.awm.mjs'],
            configFileRels: ['tsconfig.json'],
            includePackageJson: true,
            packageRootRel: '',
        });
        expect(always).toEqual(expect.arrayContaining([
            '.awm/sensors.json',
            'eslint.config.awm.mjs',
            'tsconfig.json',
            'package.json',
            'package-lock.json',
        ]));
        expect(always).not.toContain('.awm/sensors.baseline.json');

        const withBaselinePoison = computeCacheInputDigest({
            gitRoot: root,
            packageRoot: root,
            inputGlobs: ['**/*.ts'],
            alwaysMeasuredRepoRels: always,
        });
        expect(withBaselinePoison.ok).toBe(true);
        if (!withBaselinePoison.ok) return;

        fs.writeFileSync(path.join(root, '.awm', 'sensors.baseline.json'), '{"lint":["changed"]}');
        const afterBaseline = computeCacheInputDigest({
            gitRoot: root,
            packageRoot: root,
            inputGlobs: ['**/*.ts'],
            alwaysMeasuredRepoRels: always,
        });
        expect(afterBaseline.ok).toBe(true);
        if (!afterBaseline.ok) return;
        expect(afterBaseline.digest).toBe(withBaselinePoison.digest);

        fs.writeFileSync(path.join(root, 'package.json'), '{"name":"y"}');
        const afterPkg = computeCacheInputDigest({
            gitRoot: root,
            packageRoot: root,
            inputGlobs: ['**/*.ts'],
            alwaysMeasuredRepoRels: always,
        });
        expect(afterPkg.ok).toBe(true);
        if (!afterPkg.ok) return;
        expect(afterPkg.digest).not.toBe(withBaselinePoison.digest);
    });

    it('hard-excludes .awm/sensors.baseline.json from cache digest even when globs match it (RF-2.12/2.13)', () => {
        const root = initRepo();
        roots.push(root);
        fs.mkdirSync(path.join(root, '.awm'), { recursive: true });
        fs.writeFileSync(path.join(root, '.awm', 'sensors.json'), '{"pack":"js-ts"}');
        fs.writeFileSync(path.join(root, '.awm', 'sensors.baseline.json'), '{"lint":["old"]}');
        fs.writeFileSync(path.join(root, 'other.json'), '{"x":1}');
        git(root, ['add', '-A']);
        git(root, ['commit', '-qm', 'init']);

        const before = computeCacheInputDigest({
            gitRoot: root,
            packageRoot: root,
            inputGlobs: ['**/*.json'],
            alwaysMeasuredRepoRels: ['.awm/sensors.json'],
        });
        expect(before.ok).toBe(true);
        if (!before.ok) return;
        expect(before.matchedPaths).not.toContain('.awm/sensors.baseline.json');
        expect(before.matchedPaths).toEqual(expect.arrayContaining(['.awm/sensors.json', 'other.json']));

        fs.writeFileSync(path.join(root, '.awm', 'sensors.baseline.json'), '{"lint":["new-fingerprint"]}');
        const afterBaselineEdit = computeCacheInputDigest({
            gitRoot: root,
            packageRoot: root,
            inputGlobs: ['**/*.json'],
            alwaysMeasuredRepoRels: ['.awm/sensors.json'],
        });
        expect(afterBaselineEdit.ok).toBe(true);
        if (!afterBaselineEdit.ok) return;
        expect(afterBaselineEdit.digest).toBe(before.digest);

        fs.writeFileSync(path.join(root, 'other.json'), '{"x":2}');
        const afterOther = computeCacheInputDigest({
            gitRoot: root,
            packageRoot: root,
            inputGlobs: ['**/*.json'],
            alwaysMeasuredRepoRels: ['.awm/sensors.json'],
        });
        expect(afterOther.ok).toBe(true);
        if (!afterOther.ok) return;
        expect(afterOther.digest).not.toBe(before.digest);
    });

    it('never follows symlinks when hashing file contents (RF-2.1 security)', () => {
        const root = initRepo();
        roots.push(root);
        const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-digest-out-'));
        roots.push(outside);
        fs.writeFileSync(path.join(outside, 'secret'), 'SECRET');
        fs.symlinkSync(path.join(outside, 'secret'), path.join(root, 'trap.ts'));
        git(root, ['add', '-A']);
        git(root, ['commit', '-qm', 'init']);

        const digest = computeCacheInputDigest({
            gitRoot: root,
            packageRoot: root,
            inputGlobs: ['**/*.ts'],
            alwaysMeasuredRepoRels: [],
        });
        expect(digest.ok).toBe(true);
        if (!digest.ok) return;
        const trap = digest.contributions.find((c) => c.path === 'trap.ts');
        expect(trap?.kind).toBe('symlink');
        expect(JSON.stringify(digest)).not.toContain('SECRET');
    });

    it('fails closed when git cannot list files (RF-E.2)', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-digest-nogit-'));
        roots.push(root);
        const digest = computeCacheInputDigest({
            gitRoot: root,
            packageRoot: root,
            inputGlobs: ['**/*.ts'],
            alwaysMeasuredRepoRels: [],
        });
        expect(digest).toEqual({ ok: false, reason: 'git-failed' });
    });

    it('matches globs relative to packageRoot in a monorepo layout', () => {
        const root = initRepo();
        roots.push(root);
        fs.mkdirSync(path.join(root, 'cli', 'src'), { recursive: true });
        fs.writeFileSync(path.join(root, 'cli', 'src', 'a.ts'), 'a');
        fs.writeFileSync(path.join(root, 'other.ts'), 'o');
        git(root, ['add', '-A']);
        git(root, ['commit', '-qm', 'init']);

        const digest = computeCacheInputDigest({
            gitRoot: root,
            packageRoot: path.join(root, 'cli'),
            inputGlobs: ['src/**/*.ts'],
            alwaysMeasuredRepoRels: [],
        });
        expect(digest.ok).toBe(true);
        if (!digest.ok) return;
        expect(digest.matchedPaths).toContain('cli/src/a.ts');
        expect(digest.matchedPaths).not.toContain('other.ts');
    });

    it('treats intermediate directory symlink escapes as ABSENT and never reads outside secrets (QA-1)', () => {
        const root = initRepo();
        roots.push(root);
        const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-digest-parent-esc-'));
        roots.push(outside);
        fs.writeFileSync(path.join(outside, 'secret.ts'), 'OUTSIDE_SECRET_CONTENT');
        fs.mkdirSync(path.join(root, 'nested'), { recursive: true });
        fs.writeFileSync(path.join(root, 'nested', 'ok.ts'), 'inside');
        git(root, ['add', '-A']);
        git(root, ['commit', '-qm', 'init']);
        // Replace parent dir with a symlink that redirects into OUTSIDE.
        fs.rmSync(path.join(root, 'nested'), { recursive: true, force: true });
        fs.symlinkSync(outside, path.join(root, 'nested'));

        const digest = computeCacheInputDigest({
            gitRoot: root,
            packageRoot: root,
            inputGlobs: ['nested/**/*.ts'],
            alwaysMeasuredRepoRels: ['nested/ok.ts'],
        });
        expect(digest.ok).toBe(true);
        if (!digest.ok) return;
        expect(JSON.stringify(digest)).not.toContain('OUTSIDE_SECRET_CONTENT');
        for (const c of digest.contributions.filter((x) => x.path.startsWith('nested/'))) {
            expect(c.kind).toBe('absent');
            expect(c.marker).toBe(ABSENT_MARKER);
        }
    });

    it('rejects unsafe repoRel shapes before join (QA-2)', () => {
        expect(isSafeRepoRel('src/a.ts')).toBe(true);
        expect(isSafeRepoRel('')).toBe(false);
        expect(isSafeRepoRel('.')).toBe(false);
        expect(isSafeRepoRel('..')).toBe(false);
        expect(isSafeRepoRel('../x')).toBe(false);
        expect(isSafeRepoRel('/abs')).toBe(false);
        expect(isSafeRepoRel('a/../b')).toBe(false);
        expect(isSafeRepoRel('a/./b')).toBe(false);
        expect(() => buildAlwaysMeasuredPaths({
            sensorsJsonRel: '../escape/sensors.json',
            assetRels: [],
            configFileRels: [],
            includePackageJson: false,
            packageRootRel: '',
        })).toThrow(/relative|contain|safe|escape|\.\./i);
        expect(() => buildAlwaysMeasuredPaths({
            sensorsJsonRel: '.awm/sensors.json',
            assetRels: ['../evil'],
            configFileRels: [],
            includePackageJson: false,
            packageRootRel: 'cli',
        })).toThrow(/relative|contain|safe|escape|\.\./i);
    });

    it('rejects unsafe alwaysMeasuredRepoRels loudly in computeCacheInputDigest', () => {
        const root = initRepo();
        roots.push(root);
        fs.writeFileSync(path.join(root, 'a.ts'), 'x');
        git(root, ['add', '-A']);
        git(root, ['commit', '-qm', 'init']);

        expect(() => computeCacheInputDigest({
            gitRoot: root,
            packageRoot: root,
            inputGlobs: ['**/*.ts'],
            alwaysMeasuredRepoRels: ['../escape'],
        })).toThrow(/alwaysMeasured|safe|relative|escape|\.\./i);

        expect(() => computeCacheInputDigest({
            gitRoot: root,
            packageRoot: root,
            inputGlobs: ['**/*.ts'],
            alwaysMeasuredRepoRels: ['a/../b.ts'],
        })).toThrow(/alwaysMeasured|safe|relative|escape|\.\./i);
    });

    it('caps hashed file size and fail-closes oversized inputs (QA-6)', () => {
        const root = initRepo();
        roots.push(root);
        const big = path.join(root, 'big.ts');
        const fd = fs.openSync(big, 'w');
        fs.writeSync(fd, Buffer.alloc(1, 0x61));
        fs.ftruncateSync(fd, MAX_DIGEST_FILE_BYTES + 1);
        fs.closeSync(fd);
        git(root, ['add', '-A']);
        git(root, ['commit', '-qm', 'big']);

        const digest = computeCacheInputDigest({
            gitRoot: root,
            packageRoot: root,
            inputGlobs: ['**/*.ts'],
            alwaysMeasuredRepoRels: [],
        });
        expect(digest.ok).toBe(true);
        if (!digest.ok) return;
        const contrib = digest.contributions.find((c) => c.path === 'big.ts');
        expect(contrib?.kind).toBe('absent');
        expect(contrib?.marker).toBe(ABSENT_MARKER);
    });

    describe('effective inputs (CAC-01)', () => {
        const commitAll = (root: string) => { git(root, ['add', '-A']); git(root, ['commit', '-qm', 'x']); };
        const digestOf = (root: string, globs: string[], packageRoot = root, always: string[] = []) => {
            const result = computeCacheInputDigest({ gitRoot: root, packageRoot, inputGlobs: globs, alwaysMeasuredRepoRels: always });
            if (!result.ok) throw new Error('digest failed');
            return result;
        };
        const write = (root: string, rel: string, content: string) => {
            fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
            fs.writeFileSync(path.join(root, rel), content);
        };

        it('a new, renamed or deleted file invalidates only the obligation that declares it', () => {
            const root = initRepo();
            roots.push(root);
            write(root, 'src/a.ts', 'a');
            write(root, 'docs/a.md', 'd');
            commitAll(root);
            const code = () => digestOf(root, ['src/**']).digest;
            const docs = () => digestOf(root, ['docs/**']).digest;
            const [code0, docs0] = [code(), docs()];
            write(root, 'src/b.ts', 'b');
            const code1 = code();
            expect(code1).not.toBe(code0);
            fs.renameSync(path.join(root, 'src', 'b.ts'), path.join(root, 'src', 'c.ts'));
            expect(code()).not.toBe(code1);
            fs.unlinkSync(path.join(root, 'src', 'a.ts'));
            fs.unlinkSync(path.join(root, 'src', 'c.ts'));
            expect(code()).not.toBe(code0);
            expect(docs()).toBe(docs0);
        });

        it('the lockfile of the workspace above the package is an input of the package', () => {
            const root = initRepo();
            roots.push(root);
            write(root, 'package-lock.json', '{"v":1}');
            write(root, 'packages/a/src/a.ts', 'a');
            commitAll(root);
            const packageRoot = path.join(root, 'packages', 'a');
            const always = buildAlwaysMeasuredPaths({
                sensorsJsonRel: '.awm/sensors.json', assetRels: [], configFileRels: [], includePackageJson: true, packageRootRel: 'packages/a',
            });
            expect(always).toEqual(expect.arrayContaining(['package-lock.json', 'package.json', 'packages/package-lock.json', 'packages/a/package-lock.json']));
            const before = digestOf(root, ['src/**'], packageRoot, always).digest;
            write(root, 'package-lock.json', '{"v":2}');
            expect(digestOf(root, ['src/**'], packageRoot, always).digest).not.toBe(before);
        });

        it('a lockfile larger than the input cap is still observed, so large projects keep their reuse', () => {
            const root = initRepo();
            roots.push(root);
            const lock = (tail: string) => 'x'.repeat(MAX_DIGEST_FILE_BYTES + 1) + tail;
            write(root, 'package-lock.json', lock('a'));
            commitAll(root);
            const before = digestOf(root, ['src/**'], root, ['package-lock.json']);
            expect(before.unobserved).toEqual([]);
            write(root, 'package-lock.json', lock('b'));
            expect(digestOf(root, ['src/**'], root, ['package-lock.json']).digest).not.toBe(before.digest);
        });

        it('follows a link to a regular file inside the repository, so its content counts', () => {
            const root = initRepo();
            roots.push(root);
            write(root, 'shared/config.json', '1');
            write(root, 'src/a.ts', 'a');
            fs.symlinkSync(path.join('..', 'shared', 'config.json'), path.join(root, 'src', 'config.json'));
            commitAll(root);
            const before = digestOf(root, ['src/**']);
            expect(before.unobserved).toEqual([]);
            write(root, 'shared/config.json', '2');
            expect(digestOf(root, ['src/**']).digest).not.toBe(before.digest);
        });

        it('declares what it cannot observe instead of hashing a constant for it', () => {
            const root = initRepo();
            roots.push(root);
            const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-digest-unseen-'));
            roots.push(outside);
            write(outside, 'target', 'x');
            write(root, 'src/a.ts', 'a');
            write(root, 'src/big.ts', 'x'.repeat(MAX_DIGEST_FILE_BYTES + 1));
            fs.symlinkSync(path.join(outside, 'target'), path.join(root, 'src', 'external.ts'));
            commitAll(root);
            // Created after the commit: git lists an untracked nested repository as one directory entry.
            fs.mkdirSync(path.join(root, 'src', 'nested'));
            git(path.join(root, 'src', 'nested'), ['init', '-q', '-b', 'main']);
            write(root, 'src/nested/inner.ts', 'i');
            expect(digestOf(root, ['src/**']).unobserved).toEqual(expect.arrayContaining(['src/big.ts', 'src/external.ts', 'src/nested']));
            // The nested repository is out of reach of these globs, so it is not their dependency.
            expect(digestOf(root, ['src/a.ts']).unobserved).toEqual([]);
        });

        it('a linked directory inside the declared inputs is unobserved: the tool reads files the digest never lists', () => {
            const root = initRepo();
            roots.push(root);
            write(root, 'shared/lib.ts', 'a');
            write(root, 'src/a.ts', 'a');
            fs.symlinkSync(path.join('..', 'shared'), path.join(root, 'src', 'lib'), 'dir');
            commitAll(root);
            expect(digestOf(root, ['src/**/*.ts']).unobserved).toEqual(['src/lib']);
            expect(digestOf(root, ['shared/**']).unobserved).toEqual([]);
        });

        it('a submodule gitlink inside the declared inputs is unobserved', () => {
            const root = initRepo();
            roots.push(root);
            write(root, 'src/a.ts', 'a');
            commitAll(root);
            const head = git(root, ['rev-parse', 'HEAD']).trim();
            git(root, ['update-index', '--add', '--cacheinfo', `160000,${head},vendor/lib`]);
            fs.mkdirSync(path.join(root, 'vendor', 'lib'), { recursive: true });
            expect(digestOf(root, ['vendor/**/*.ts']).unobserved).toEqual(['vendor/lib']);
            expect(digestOf(root, ['**/*.ts']).unobserved).toEqual(['vendor/lib']);
            expect(digestOf(root, ['src/**']).unobserved).toEqual([]);
        });

        it('a git-ignored file that matches the inputs is unobserved', () => {
            const root = initRepo();
            roots.push(root);
            write(root, '.gitignore', 'src/generated/\n*.local.ts\nnode_modules/\n.awm/\n');
            write(root, 'src/a.ts', 'a');
            commitAll(root);
            expect(digestOf(root, ['src/**/*.ts']).unobserved).toEqual([]);
            write(root, 'src/generated/types.ts', 'g');
            write(root, 'src/dev.local.ts', 'l');
            write(root, 'src/generated/readme.md', 'not an input');
            // One is enough to refuse reuse, so the scan stops at the first.
            expect(digestOf(root, ['src/**/*.ts']).unobserved).toEqual(['src/dev.local.ts']);
            // Installed dependencies are identified by the lockfile; `.awm` is the CLI's own runtime state.
            write(root, 'node_modules/pkg/index.ts', 'n');
            write(root, '.awm/sensors/runs/cache.ts', 'c');
            expect(digestOf(root, ['**/*.ts']).unobserved).toEqual(['src/dev.local.ts']);
            expect(digestOf(root, ['src/generated/**']).unobserved).toEqual(['src/generated/readme.md']);
            expect(digestOf(root, ['docs/**']).unobserved).toEqual([]);
        });

        /** Git calls that list what is ignored, made while `run` executes. */
        const ignoredListings = (run: () => void): number => {
            const spy = jest.spyOn(gitEnv, 'execGit');
            try {
                run();
                return spy.mock.calls.filter((call) => call[1].includes('-i')).length;
            } finally {
                spy.mockRestore();
            }
        };

        it('does not scan what git ignores once the digest already proves nothing', () => {
            const root = initRepo();
            roots.push(root);
            write(root, 'packages/a/src/a.ts', 'a');
            write(root, 'src/big.ts', 'x'.repeat(MAX_DIGEST_FILE_BYTES + 1));
            commitAll(root);
            expect(ignoredListings(() => digestOf(root, ['src/**'], path.join(root, 'packages', 'a')))).toBe(0);
            expect(ignoredListings(() => digestOf(root, ['src/**']))).toBe(0);
        });

        it('one scan serves the digests taken at the same moment', () => {
            const root = initRepo();
            roots.push(root);
            write(root, '.gitignore', 'out/\n');
            write(root, 'src/a.ts', 'a');
            commitAll(root);
            write(root, 'out/x.map', 'm');
            const scan = newScanMemo();
            const digest = (memo?: typeof scan) => computeCacheInputDigest({
                gitRoot: root, packageRoot: root, inputGlobs: ['**/*.ts'], alwaysMeasuredRepoRels: [], scan: memo,
            });
            expect(ignoredListings(() => { digest(scan); digest(scan); })).toBe(1);
            expect(ignoredListings(() => { digest(); digest(); })).toBe(2);
        });

        it('checks ignored entries without one stat each, and still sees an ignored link to a directory', () => {
            const root = initRepo();
            roots.push(root);
            write(root, '.gitignore', 'out/\nsrc/linked\n');
            write(root, 'src/a.ts', 'a');
            write(root, 'shared/lib.ts', 'l');
            commitAll(root);
            for (let i = 0; i < 20; i++) write(root, `out/f${i}.map`, 'm');
            const spy = jest.spyOn(fs, 'lstatSync');
            try {
                expect(digestOf(root, ['**/*.ts']).unobserved).toEqual([]);
                expect(spy.mock.calls.filter((call) => String(call[0]).endsWith('.map'))).toEqual([]);
            } finally {
                spy.mockRestore();
            }
            fs.symlinkSync(path.join('..', 'shared'), path.join(root, 'src', 'linked'), 'dir');
            expect(digestOf(root, ['src/**/*.ts']).unobserved).toEqual(['src/linked']);
        });

        /** Index entries without files: a large repository, cheaply. */
        const trackMany = (root: string, count: number, nameLength: number) => {
            const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: root, input: '', encoding: 'utf8' }).trim();
            const lines = Array.from({ length: count }, (_, i) => `100644 ${blob}\tbulk/${String(i).padStart(nameLength - 'bulk/'.length, '0')}\n`);
            execFileSync('git', ['update-index', '--index-info'], { cwd: root, input: lines.join('') });
        };

        it('a repository whose file list fits is still measured, whatever else git could print about it', () => {
            const root = initRepo();
            roots.push(root);
            write(root, 'src/a.ts', 'a');
            commitAll(root);
            // 13 MB of names; the staged listing of the same index would pass 16 MiB.
            trackMany(root, 130_000, 100);
            expect(digestOf(root, ['src/**']).unobserved).toEqual([]);
        }, 60_000);

        it('a file list over the limit says so, apart from a git failure', () => {
            const root = initRepo();
            roots.push(root);
            write(root, 'src/a.ts', 'a');
            commitAll(root);
            trackMany(root, 140_000, 125);
            expect(computeCacheInputDigest({ gitRoot: root, packageRoot: root, inputGlobs: ['src/**'], alwaysMeasuredRepoRels: [] }))
                .toEqual({ ok: false, reason: 'git-listing-too-large' });
        }, 60_000);

        it('an ignored file that is always measured is read, so it stays observed', () => {
            const root = initRepo();
            roots.push(root);
            write(root, '.gitignore', 'package-lock.json\n');
            write(root, 'package-lock.json', '{"v":1}');
            commitAll(root);
            const before = digestOf(root, ['**/*.json'], root, ['package-lock.json']);
            expect(before.unobserved).toEqual([]);
            write(root, 'package-lock.json', '{"v":2}');
            expect(digestOf(root, ['**/*.json'], root, ['package-lock.json']).digest).not.toBe(before.digest);
        });

        it('a package below the repository root is unobserved: its tool reads parent config and sibling sources', () => {
            const root = initRepo();
            roots.push(root);
            write(root, 'tsconfig.base.json', '{}');
            write(root, 'packages/shared/src/index.ts', 's');
            write(root, 'packages/a/tsconfig.json', '{"extends":"../../tsconfig.base.json"}');
            write(root, 'packages/a/src/a.ts', 'a');
            commitAll(root);
            expect(digestOf(root, ['src/**'], path.join(root, 'packages', 'a')).unobserved).toEqual(['..']);
        });

        const linuxOnly = process.platform === 'linux' ? it : it.skip;
        linuxOnly('a file name that is not valid UTF-8 is unobserved, never silently absent', () => {
            const root = initRepo();
            roots.push(root);
            write(root, 'src/a.ts', 'a');
            fs.writeFileSync(Buffer.concat([Buffer.from(path.join(root, 'src') + path.sep), Buffer.from([0xff, 0x2e, 0x74, 0x73])]), 'x');
            expect(digestOf(root, ['src/**']).unobserved).toHaveLength(1);
        });
    });
});
