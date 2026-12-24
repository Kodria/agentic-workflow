/// <reference path="../../types/picomatch-posix.d.ts" />
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import picomatch from 'picomatch/posix';
import { runGit } from '../../core/changes/git';

/**
 * Picomatch options for sensor input digests (RF-1.5 / RF-1.6).
 * `dot: true` so patterns like `*` match `.env`; `posix: true` enables POSIX
 * character classes. No `nocase` — paths come from `git ls-files` (already
 * normalized). Callers force POSIX path separators via `picomatch/posix`.
 */
export const PICOMATCH_DIGEST_OPTIONS = { dot: true, posix: true } as const;

/** Explicit marker contributed when a listed path is gone (ENOENT on lstat). */
export const ABSENT_MARKER = 'ABSENT';

/** Hard ceiling on file content hashed into a digest contribution (QA-6). */
export const MAX_DIGEST_FILE_BYTES = 1024 * 1024;

/** Lockfiles routinely pass that size and are what pins the dependencies, so they get their own ceiling. */
export const MAX_DIGEST_LOCKFILE_BYTES = 32 * 1024 * 1024;

// Baseline is re-applied every run (RF-2.13) and must never enter the cache
// digest (RF-2.12), even when authored globs like **/*.json would match it.
/** Repo-root-relative path of the baseline file (never cache-digest measured). */
export const CACHE_DIGEST_BASELINE_REL = '.awm/sensors.baseline.json';

function isExcludedFromCacheDigest(repoRel: string): boolean {
    const norm = repoRel.split(path.sep).join('/');
    return norm === CACHE_DIGEST_BASELINE_REL || norm.endsWith('/' + CACHE_DIGEST_BASELINE_REL);
}

const LOCKFILE_NAMES = [
    'package-lock.json',
    'pnpm-lock.yaml',
    'yarn.lock',
    'bun.lockb',
    'Pipfile.lock',
    'poetry.lock',
    'uv.lock',
    'npm-shrinkwrap.json',
] as const;

export type DigestContribution = {
    path: string;
    kind: 'file' | 'symlink' | 'absent';
    hash: string;
    marker?: typeof ABSENT_MARKER;
};

export type CacheInputDigestOk = {
    ok: true;
    digest: string;
    matchedPaths: string[];
    contributions: DigestContribution[];
    /**
     * Inputs whose content the digest does not cover (git-ignored, oversize, a link that
     * leaves the repository, a submodule, an unreadable or undecodable name; `..` for a
     * package below the repository root). A digest with any of these still identifies the
     * measurement, but proves no equivalence (CAC-01).
     */
    unobserved: string[];
};

export type CacheInputDigestResult = CacheInputDigestOk | { ok: false; reason: 'git-failed' };

export type AlwaysMeasuredInput = {
    sensorsJsonRel: string;
    assetRels: string[];
    configFileRels: string[];
    includePackageJson: boolean;
    /** Repo-root-relative package directory (empty string for root, `cli` for monorepo). */
    packageRootRel: string;
};

/**
 * Repo-root-relative path safety (QA-2): nonempty POSIX segments, no `.` / `..`,
 * no absolute / drive / backslash forms.
 */
export function isSafeRepoRel(repoRel: string): boolean {
    if (typeof repoRel !== 'string' || repoRel.length === 0 || repoRel !== repoRel.trim()) return false;
    if (repoRel.includes('\\') || repoRel.startsWith('/') || /^[A-Za-z]:/.test(repoRel)) return false;
    return repoRel.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

function requireSafeRepoRel(repoRel: string, label: string): string {
    const norm = repoRel.split(path.sep).join('/');
    if (!isSafeRepoRel(norm)) throw new Error(`${label} must be a safe relative path (no ., .., absolute, or escape)`);
    return norm;
}

function resolveRealPath(p: string): string {
    const resolved = path.resolve(p);
    try {
        return fs.realpathSync.native(resolved);
    } catch {
        try {
            return fs.realpathSync(resolved);
        } catch {
            return resolved;
        }
    }
}

function posixRel(from: string, to: string): string {
    return path.relative(from, to).split(path.sep).join('/');
}

/**
 * Repo-root-relative POSIX path from an absolute (or cwd-relative) path.
 * Realpaths both sides before `path.relative` so Windows drive-letter / casing /
 * separator mismatches (git toplevel vs Node paths) cannot yield an absolute
 * relative string that later fails `isSafeRepoRel`.
 */
export function toSafeRepoRel(gitRoot: string, absolutePath: string, label = 'path'): string {
    if (typeof gitRoot !== 'string' || gitRoot.trim() === '') throw new Error('gitRoot must be a nonempty string');
    if (typeof absolutePath !== 'string' || absolutePath.trim() === '') {
        throw new Error(`${label} must be a nonempty string`);
    }
    const from = resolveRealPath(gitRoot);
    const to = resolveRealPath(absolutePath);
    const rel = posixRel(from, to);
    // Empty means the same path; sensors.json / package roots used here are always nested or equal.
    // Equal packageRoot → '' is allowed only when callers opt in via allowEmpty.
    if (rel === '') return '';
    if (path.win32.isAbsolute(rel) || path.posix.isAbsolute(rel) || rel.startsWith('..') || /^[A-Za-z]:/.test(rel)) {
        throw new Error(`${label} must resolve under gitRoot`);
    }
    return requireSafeRepoRel(rel, label);
}

function staysUnderRoot(rootReal: string, candidate: string): boolean {
    const rel = path.relative(rootReal, candidate);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function joinRepoRel(packageRootRel: string, file: string): string {
    if (typeof packageRootRel !== 'string') throw new Error('packageRootRel must be a string');
    if (typeof file !== 'string' || file.length === 0) throw new Error('file must be a nonempty string');
    const cleaned = requireSafeRepoRel(file.replace(/^\/+/, ''), 'path');
    if (packageRootRel === '') return cleaned;
    const rootRel = requireSafeRepoRel(packageRootRel.replace(/\/+$/, ''), 'packageRootRel');
    return `${rootRel}/${cleaned}`;
}

/**
 * Lockfiles (and `package.json`) that pin the dependencies of `directoryRel` and of every
 * directory above it: a workspace resolves them from its root, not from the package.
 */
function dependencyFileRels(directoryRel: string, includePackageJson: boolean): string[] {
    if (typeof directoryRel !== 'string') throw new Error('directoryRel must be a string');
    const segments = directoryRel === '' ? [] : directoryRel.replace(/\/+$/, '').split('/');
    const names = includePackageJson ? ['package.json', ...LOCKFILE_NAMES] : [...LOCKFILE_NAMES];
    const out: string[] = [];
    for (let depth = 0; depth <= segments.length; depth++) {
        const directory = segments.slice(0, depth).join('/');
        for (const name of names) out.push(joinRepoRel(directory, name));
    }
    return out;
}

/** Build the always-measured path set for the *cache* digest (RF-2.12). Never includes baseline.json. */
export function buildAlwaysMeasuredPaths(input: AlwaysMeasuredInput): string[] {
    if (!input || typeof input !== 'object') throw new Error('always-measured input must be an object');
    if (typeof input.includePackageJson !== 'boolean') throw new Error('includePackageJson must be a boolean');
    if (typeof input.packageRootRel !== 'string') throw new Error('packageRootRel must be a string');
    if (!Array.isArray(input.assetRels) || !Array.isArray(input.configFileRels)) {
        throw new Error('assetRels and configFileRels must be arrays');
    }

    const out = new Set<string>();
    out.add(requireSafeRepoRel(input.sensorsJsonRel.split(path.sep).join('/'), 'sensorsJsonRel'));
    for (const asset of input.assetRels) {
        if (typeof asset !== 'string' || asset.length === 0) throw new Error('asset path must be a nonempty string');
        out.add(joinRepoRel(input.packageRootRel, asset));
    }
    for (const config of input.configFileRels) {
        if (typeof config !== 'string' || config.length === 0) throw new Error('configFile path must be a nonempty string');
        out.add(joinRepoRel(input.packageRootRel, config));
    }
    for (const file of dependencyFileRels(input.packageRootRel, input.includePackageJson)) out.add(file);
    return [...out].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function listGitFiles(gitRoot: string): string[] | null {
    const out = runGit(gitRoot, ['ls-files', '-co', '--exclude-standard', '-z']);
    if (out === null) return null;
    return out.split('\0').filter((p) => p.length > 0);
}

function matchGlobs(repoRel: string, packageRootRel: string, matchers: Array<(p: string) => boolean>): boolean {
    let packageRel = repoRel;
    if (packageRootRel) {
        const prefix = packageRootRel.endsWith('/') ? packageRootRel : `${packageRootRel}/`;
        if (repoRel !== packageRootRel && !repoRel.startsWith(prefix)) return false;
        packageRel = repoRel === packageRootRel ? '' : repoRel.slice(prefix.length);
    }
    if (packageRel.length === 0) return false;
    return matchers.some((m) => m(packageRel));
}

/**
 * Whether a repo-root POSIX path matches authored sensor `inputs` globs under
 * `packageRootRel` (RF-1.5 picomatch options). Used by receipt late-path validate
 * so new files matching inputs count as measured (RF-4.5), not only the frozen list.
 */
export function repoPathMatchesInputGlobs(
    repoRel: string,
    packageRootRel: string,
    inputGlobs: string[],
): boolean {
    if (typeof repoRel !== 'string' || typeof packageRootRel !== 'string') return false;
    if (!Array.isArray(inputGlobs) || inputGlobs.some((g) => typeof g !== 'string')) return false;
    const norm = repoRel.split(path.sep).join('/');
    if (!isSafeRepoRel(norm)) return false;
    if (packageRootRel !== '' && !isSafeRepoRel(packageRootRel)) return false;
    const matchers = inputGlobs.map((glob) => picomatch(glob, { ...PICOMATCH_DIGEST_OPTIONS }));
    return matchGlobs(norm, packageRootRel, matchers);
}

function absentContribution(repoRel: string, reason: string): DigestContribution {
    return {
        path: repoRel,
        kind: 'absent',
        marker: ABSENT_MARKER,
        hash: crypto.createHash('sha256').update(`ABSENT:${reason}:${repoRel}`).digest('hex'),
    };
}

type Contribution = { entry: DigestContribution; observed: boolean };

/**
 * A link whose target is a regular file inside the repository: the tool reads that
 * content, so it is part of the input. Anything else behind a link is not observed.
 */
function linkContribution(gitRootReal: string, repoRel: string, abs: string): Contribution {
    const target = fs.readlinkSync(abs);
    const hash = crypto.createHash('sha256').update(`symlink:${target}`);
    let observed = false;
    try {
        const real = fs.realpathSync(abs);
        const stats = fs.statSync(real);
        if (staysUnderRoot(gitRootReal, real) && stats.isFile() && stats.size <= MAX_DIGEST_FILE_BYTES) {
            hash.update(`\0${crypto.createHash('sha256').update(fs.readFileSync(real)).digest('hex')}`);
            observed = true;
        }
    } catch { /* dangling or unreadable: not observed */ }
    return { entry: { path: repoRel, kind: 'symlink', hash: hash.digest('hex') }, observed };
}

/**
 * Hash one matched path without following intermediate symlinks (QA-1) and
 * without reading files that escape gitRoot or exceed the size cap (QA-2/QA-6).
 */
function hashContribution(gitRootReal: string, repoRel: string): Contribution {
    const unseen = (reason: string): Contribution => ({ entry: absentContribution(repoRel, reason), observed: false });
    const seen = (reason: string): Contribution => ({ entry: absentContribution(repoRel, reason), observed: true });
    if (!isSafeRepoRel(repoRel)) return unseen('unsafe-rel');

    const segments = repoRel.split('/');
    let current = gitRootReal;
    for (let i = 0; i < segments.length; i++) {
        current = path.join(current, segments[i]!);
        if (!staysUnderRoot(gitRootReal, current)) return unseen('escape');

        const isLast = i === segments.length - 1;
        try {
            const st = fs.lstatSync(current);
            if (st.isSymbolicLink()) {
                // Intermediate symlink → fail closed (never read through redirected parents).
                return isLast ? linkContribution(gitRootReal, repoRel, current) : unseen('intermediate-symlink');
            }
            if (!isLast) {
                if (!st.isDirectory()) return seen('not-dir');
                continue;
            }
            // A directory here is a gitlink or a nested repository: its content is not listed.
            if (!st.isFile()) return unseen('not-file');
            // Sensor cache inputs fail-closed on oversize (bounded cache keys). Mechanical
            // run evidence streams large files instead (A3) — different threat/budget model.
            const cap = (LOCKFILE_NAMES as readonly string[]).includes(segments[i]!) ? MAX_DIGEST_LOCKFILE_BYTES : MAX_DIGEST_FILE_BYTES;
            if (st.size > cap) return unseen('oversize');
            const content = fs.readFileSync(current);
            return { entry: { path: repoRel, kind: 'file', hash: crypto.createHash('sha256').update(content).digest('hex') }, observed: true };
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === 'ENOENT') return seen('enoent');
            return unseen('unreadable');
        }
    }
    return unseen('empty');
}

/**
 * Submodules and nested repositories are listed as one entry, never file by file. One
 * that the globs can reach into is an input whose content nobody observed.
 */
function reachedRepositories(entries: string[], packageRootRel: string, inputGlobs: string[]): string[] {
    const globs = inputGlobs.map((glob) => ({ base: picomatch.scan(glob).base, deep: glob.includes('/') || glob.includes('**') }));
    const prefix = packageRootRel === '' ? '' : `${packageRootRel}/`;
    return entries.filter((entry) => {
        if (!entry.startsWith(prefix)) return false;
        const relative = entry.slice(prefix.length);
        return globs.some(({ base, deep }) => (base === ''
            ? deep
            : base === relative || base.startsWith(`${relative}/`) || relative.startsWith(`${base}/`)));
    });
}

/**
 * What git ignores is on disk all the same, and a tool reads it. Two trees are left out:
 * installed dependencies, identified by the lockfile, and `.awm`, the CLI's own runtime state.
 */
function listIgnoredFiles(gitRoot: string): string[] | null {
    const out = runGit(gitRoot, [
        'ls-files', '-o', '-i', '--exclude-standard', '-z', '--',
        '.', ':(exclude,glob)**/node_modules', ':(exclude,glob)**/node_modules/**', ':(exclude,glob)**/.awm/**',
    ]);
    if (out === null) return null;
    return out.split('\0').filter((p) => p.length > 0);
}

/** A link to a directory is one entry too: a tool walks through it into files the digest never lists. */
function isLinkedDirectory(abs: string): boolean {
    try {
        return fs.lstatSync(abs).isSymbolicLink() && fs.statSync(abs).isDirectory();
    } catch {
        return false;
    }
}

function listNestedRepositories(gitRoot: string, listed: string[]): string[] | null {
    const staged = runGit(gitRoot, ['ls-files', '-s', '-z']);
    if (staged === null) return null;
    const gitlinks = staged.split('\0').filter((line) => line.startsWith('160000 ')).map((line) => line.slice(line.indexOf('\t') + 1));
    const untracked = listed.filter((entry) => entry.endsWith('/')).map((entry) => entry.slice(0, -1));
    return [...new Set([...gitlinks, ...untracked])];
}

/**
 * Compute the cache input digest (RF-2.1 / RF-2.12): git enumeration, picomatch
 * filter, symlink readlink / ABSENT / file content hashing. Never follows links.
 */
export function computeCacheInputDigest(opts: {
    gitRoot: string;
    packageRoot: string;
    inputGlobs: string[];
    alwaysMeasuredRepoRels: string[];
}): CacheInputDigestResult {
    if (!opts || typeof opts !== 'object') throw new Error('digest options must be an object');
    if (typeof opts.gitRoot !== 'string' || opts.gitRoot.trim() === '') throw new Error('gitRoot must be a nonempty string');
    if (typeof opts.packageRoot !== 'string' || opts.packageRoot.trim() === '') throw new Error('packageRoot must be a nonempty string');
    if (!Array.isArray(opts.inputGlobs) || opts.inputGlobs.some((g) => typeof g !== 'string')) {
        throw new Error('inputGlobs must be an array of strings');
    }
    if (!Array.isArray(opts.alwaysMeasuredRepoRels) || opts.alwaysMeasuredRepoRels.some((p) => typeof p !== 'string')) {
        throw new Error('alwaysMeasuredRepoRels must be an array of strings');
    }

    // Prefer realpathSync.native (same as toSafeRepoRel / run.ts). Mixing native vs
    // non-native on Windows yields drive-absolute path.relative results and false
    // "packageRoot must be inside gitRoot" after the sensorsJsonRel fix.
    let gitRootReal: string;
    try {
        gitRootReal = fs.realpathSync.native(path.resolve(opts.gitRoot));
    } catch {
        try {
            gitRootReal = fs.realpathSync(path.resolve(opts.gitRoot));
        } catch {
            return { ok: false, reason: 'git-failed' };
        }
    }
    let packageRootRel: string;
    try {
        packageRootRel = toSafeRepoRel(gitRootReal, opts.packageRoot, 'packageRoot');
    } catch {
        throw new Error('packageRoot must be inside gitRoot');
    }

    const listed = listGitFiles(gitRootReal);
    if (listed === null) return { ok: false, reason: 'git-failed' };

    const repositories = listNestedRepositories(gitRootReal, listed);
    const ignored = listIgnoredFiles(gitRootReal);
    if (repositories === null || ignored === null) return { ok: false, reason: 'git-failed' };
    const matchers = opts.inputGlobs.map((glob) => picomatch(glob, { ...PICOMATCH_DIGEST_OPTIONS }));
    const matched = new Set<string>();
    const unobserved = new Set<string>(reachedRepositories(repositories, packageRootRel, opts.inputGlobs));
    for (const repoRel of listed) {
        const norm = repoRel.split(path.sep).join('/');
        if (isExcludedFromCacheDigest(norm)) continue;
        if (!matchGlobs(norm, packageRootRel, matchers)) {
            if (reachedRepositories([norm], packageRootRel, opts.inputGlobs).length > 0 && isLinkedDirectory(path.join(gitRootReal, norm))) unobserved.add(norm);
            continue;
        }
        // A name git reports but we cannot use as a path (undecodable bytes, odd characters) hides its content.
        if (!isSafeRepoRel(norm) || norm.includes('\uFFFD')) unobserved.add(norm);
        if (isSafeRepoRel(norm)) matched.add(norm);
    }
    // An ignored file that matches is effective input nobody listed, unless it is read below anyway.
    const readAnyway = new Set(opts.alwaysMeasuredRepoRels.map((p) => p.split(path.sep).join('/')));
    for (const entry of ignored) {
        const norm = entry.replace(/\/$/, '');
        if (isExcludedFromCacheDigest(norm) || readAnyway.has(norm)) continue;
        const reachedAsDirectory = (entry.endsWith('/') || isLinkedDirectory(path.join(gitRootReal, norm)))
            && reachedRepositories([norm], packageRootRel, opts.inputGlobs).length > 0;
        if (reachedAsDirectory || matchGlobs(norm, packageRootRel, matchers)) unobserved.add(norm);
    }
    // A tool run below the root reads parent configuration and sibling sources the globs cannot name.
    if (packageRootRel !== '') unobserved.add('..');
    for (const always of opts.alwaysMeasuredRepoRels) {
        const norm = always.split(path.sep).join('/');
        if (!isSafeRepoRel(norm)) {
            throw new Error(`alwaysMeasuredRepoRels entry must be a safe relative path (no ., .., absolute, or escape): ${norm}`);
        }
        if (isExcludedFromCacheDigest(norm)) continue;
        matched.add(norm);
    }

    const matchedPaths = [...matched].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const hashed = matchedPaths.map((p) => hashContribution(gitRootReal, p));
    for (const { entry, observed } of hashed) if (!observed) unobserved.add(entry.path);
    const contributions = hashed.map(({ entry }) => entry);
    const canonical = contributions.map((c) => `${c.path}\0${c.kind}\0${c.hash}`).join('\n');
    const digest = `sha256:${crypto.createHash('sha256').update(canonical).digest('hex')}`;
    return { ok: true, digest, matchedPaths, contributions, unobserved: [...unobserved].sort() };
}
