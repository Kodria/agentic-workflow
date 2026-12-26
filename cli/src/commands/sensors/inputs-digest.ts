// Repo-relative path rules shared by command preparation and receipt reading. The file keeps its
// name: it held the input digest of the sensor result cache, retired when results stopped being
// reused (amendment 24-12-2026).
import fs from 'fs';
import path from 'path';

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
    // Empty means the same path; package roots used here are always nested or equal.
    if (rel === '') return '';
    if (path.win32.isAbsolute(rel) || path.posix.isAbsolute(rel) || rel.startsWith('..') || /^[A-Za-z]:/.test(rel)) {
        throw new Error(`${label} must resolve under gitRoot`);
    }
    return requireSafeRepoRel(rel, label);
}
