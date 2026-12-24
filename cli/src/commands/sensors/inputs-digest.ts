/// <reference path="../../types/picomatch-posix.d.ts" />
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import picomatch from 'picomatch/posix';
import { execGit } from '../../core/changes/git-env';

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
     * Empty when the digest covers every input. Otherwise it names why not (git-ignored,
     * oversize, a link that leaves the repository, a submodule, an unreadable or undecodable
     * name; `..` for a package below the repository root), not every such input: scanning
     * stops once one is known. The digest still identifies the measurement, but proves no
     * equivalence (CAC-01).
     */
    unobserved: string[];
};

export type CacheInputDigestResult = CacheInputDigestOk | { ok: false; reason: 'git-failed' | 'git-listing-too-large' };

/** The most a git file list may weigh before the inputs are reported as unmeasurable. */
export const MAX_LISTING_BYTES = 16 * 1024 * 1024;

type ListingFailure = { ok: false; reason: 'git-failed' | 'git-listing-too-large' };
type GitListing = { ok: true; entries: string[] } | ListingFailure;
/** What git ignores: its files, and the entries that are (or link to) directories. */
type IgnoredScan = { ok: true; files: string[]; directories: string[] } | ListingFailure;

/**
 * What one look at the tree found, for the digests taken at that same moment. Never carry
 * one past anything that can write files: it would hide what appeared since.
 */
export type ScanMemo = {
    ignored: Map<string, IgnoredScan>;
    /** Per directory: whether each name in it is a directory, or a link to one. */
    directories: Map<string, Map<string, boolean>>;
};

export function newScanMemo(): ScanMemo {
    return { ignored: new Map(), directories: new Map() };
}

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

function listFiles(gitRoot: string, args: string[]): GitListing {
    try {
        const out = execGit(gitRoot, ['ls-files', '-z', ...args], { maxBuffer: MAX_LISTING_BYTES });
        return { ok: true, entries: out.split('\0').filter((p) => p.length > 0) };
    } catch (error) {
        const overflow = (error as NodeJS.ErrnoException).code === 'ENOBUFS';
        return { ok: false, reason: overflow ? 'git-listing-too-large' : 'git-failed' };
    }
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
 * Whether the globs can reach into a directory the digest would see as one entry: a
 * submodule, a nested repository or a linked directory.
 */
function reachOf(inputGlobs: string[]): (entry: string) => boolean {
    const globs = inputGlobs.map((glob) => ({ base: picomatch.scan(glob).base, deep: glob.includes('/') || glob.includes('**') }));
    return (entry) => globs.some(({ base, deep }) => (base === ''
        ? deep
        : base === entry || base.startsWith(`${entry}/`) || entry.startsWith(`${base}/`)));
}

/**
 * What git ignores is on disk all the same, and a tool reads it. Two trees are left out:
 * installed dependencies, identified by the lockfile, and `.awm`, the CLI's own runtime state.
 */
const IGNORED_LISTING = [
    '-o', '-i', '--exclude-standard', '--',
    '.', ':(exclude,glob)**/node_modules', ':(exclude,glob)**/node_modules/**', ':(exclude,glob)**/.awm/**',
];

function isDirectoryAt(abs: string): boolean {
    try {
        return fs.statSync(abs).isDirectory();
    } catch {
        return false;
    }
}

/** Everything here is independent of the globs, so one scan serves every sensor of a moment. */
function scanIgnored(gitRoot: string): IgnoredScan {
    const listing = listFiles(gitRoot, IGNORED_LISTING);
    if (!listing.ok) return listing;
    const files = listing.entries.filter((entry) => !entry.endsWith('/'));
    const directories = listing.entries.filter((entry) => entry.endsWith('/')).map((entry) => entry.slice(0, -1));
    // A linked directory is listed as a file. Reading each parent once finds them without one stat per file.
    const links: string[] = [];
    for (const parent of new Set(files.map((file) => file.slice(0, file.lastIndexOf('/') + 1)))) {
        try {
            for (const entry of fs.readdirSync(path.join(gitRoot, parent), { withFileTypes: true })) {
                if (entry.isSymbolicLink() && isDirectoryAt(path.join(gitRoot, parent, entry.name))) links.push(parent + entry.name);
            }
        } catch { /* gone since it was listed */ }
    }
    if (links.length > 0) {
        // NFC on both sides: a file system may spell a name differently from git.
        const listed = new Set(files.map((file) => file.normalize('NFC')));
        directories.push(...links.filter((link) => listed.has(link.normalize('NFC'))));
    }
    return { ok: true, files, directories };
}

/** Directory, or link to one. Reads each parent once instead of one stat per entry. */
function directoryProbe(gitRoot: string, memo: ScanMemo): (repoRel: string) => boolean {
    return (repoRel) => {
        const abs = path.join(gitRoot, repoRel);
        const parent = path.dirname(abs);
        let names = memo.directories.get(parent);
        if (!names) {
            names = new Map();
            try {
                for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
                    names.set(entry.name, entry.isSymbolicLink() ? isDirectoryAt(path.join(parent, entry.name)) : entry.isDirectory());
                }
            } catch { /* gone or unreadable: each name is asked for on its own */ }
            memo.directories.set(parent, names);
        }
        // A file system may spell a name differently from git; then ask for that one entry.
        return names.get(path.basename(abs)) ?? isDirectoryAt(abs);
    };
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
    /** Shared by the digests taken at one moment; omit to look at the tree afresh. */
    scan?: ScanMemo;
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

    const listing = listFiles(gitRootReal, ['-co', '--exclude-standard']);
    if (!listing.ok) return listing;

    const matchers = opts.inputGlobs.map((glob) => picomatch(glob, { ...PICOMATCH_DIGEST_OPTIONS }));
    const reaches = reachOf(opts.inputGlobs);
    const matched = new Set<string>();
    const unmatched: string[] = [];
    // Once one input is unobserved the digest proves nothing, so the later scans are skipped.
    const unobserved = new Set<string>();
    // A tool run below the root reads parent configuration and sibling sources the globs cannot name.
    if (packageRootRel !== '') unobserved.add('..');
    const nested = listing.entries.find((entry) => entry.endsWith('/') && reaches(entry.slice(0, -1)));
    if (packageRootRel === '' && nested !== undefined) unobserved.add(nested.slice(0, -1));
    for (const repoRel of listing.entries) {
        if (repoRel.endsWith('/')) continue;
        const norm = repoRel.split(path.sep).join('/');
        if (isExcludedFromCacheDigest(norm)) continue;
        if (!matchGlobs(norm, packageRootRel, matchers)) {
            unmatched.push(norm);
            continue;
        }
        // A name git reports but we cannot use as a path (undecodable bytes, odd characters) hides its content.
        if (!isSafeRepoRel(norm) || norm.includes('\uFFFD')) unobserved.add(norm);
        if (isSafeRepoRel(norm)) matched.add(norm);
    }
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

    const memo = opts.scan ?? newScanMemo();
    const isDirectory = directoryProbe(gitRootReal, memo);
    if (unobserved.size === 0) {
        const found = unmatched.find((entry) => reaches(entry) && isDirectory(entry));
        if (found !== undefined) unobserved.add(found);
    }
    if (unobserved.size === 0) {
        const ignored = memo.ignored.get(gitRootReal) ?? scanIgnored(gitRootReal);
        memo.ignored.set(gitRootReal, ignored);
        if (!ignored.ok) return ignored;
        // An ignored file that matches is effective input nobody listed, unless it is read above anyway.
        const found = ignored.files.find((file) => matchGlobs(file, packageRootRel, matchers)
            && !matched.has(file) && !isExcludedFromCacheDigest(file))
            ?? ignored.directories.find(reaches);
        if (found !== undefined) unobserved.add(found);
    }
    const contributions = hashed.map(({ entry }) => entry);
    const canonical = contributions.map((c) => `${c.path}\0${c.kind}\0${c.hash}`).join('\n');
    const digest = `sha256:${crypto.createHash('sha256').update(canonical).digest('hex')}`;
    return { ok: true, digest, matchedPaths, contributions, unobserved: [...unobserved].sort() };
}
