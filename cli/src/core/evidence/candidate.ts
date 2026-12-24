// cli/src/core/evidence/candidate.ts
//
// Identidad del candidato que revisa un dictamen nativo (diseño §3.2): base, árbol
// de HEAD, índice y cambios sin confirmar. El estado local de AWM no cuenta, y el
// archivo de auditoría del propio run solo cuando quien llama ya verificó que su
// contenido es exactamente el que escribió AWM (§9).
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { AUDIT_DIR } from '../audit/schema';
import { execGit } from '../changes/git-env';
import { RUNTIME_STATE_EXCLUDES } from '../changes/worktree';

const MAX_GIT_OUTPUT = 64 * 1024 * 1024;
const NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;

const excluded = (file: string, extra: string | null): boolean =>
    file === extra || RUNTIME_STATE_EXCLUDES.some((prefix) => file === prefix || file.startsWith(`${prefix}/`));

const git = (root: string, args: string[]): string => execGit(root, args, { stderr: 'ignore', maxBuffer: MAX_GIT_OUTPUT });

function fileDigest(file: string): string {
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(file, fs.constants.O_RDONLY | NOFOLLOW);
    try {
        const buffer = Buffer.alloc(64 * 1024);
        for (let read = fs.readSync(fd, buffer, 0, buffer.length, null); read > 0; read = fs.readSync(fd, buffer, 0, buffer.length, null)) {
            hash.update(buffer.subarray(0, read));
        }
    } finally { fs.closeSync(fd); }
    return hash.digest('hex');
}

function worktreeEntry(root: string, file: string): string {
    const full = path.join(root, file);
    let stats: fs.Stats;
    try { stats = fs.lstatSync(full); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent';
        throw error;
    }
    if (stats.isSymbolicLink()) return `link:${fs.readlinkSync(full)}`;
    if (stats.isFile()) return `file:${stats.mode & 0o111 ? 'x' : '-'}:${fileDigest(full)}`;
    // Un submódulo: su commit y lo que tenga sin confirmar también son el candidato.
    if (stats.isDirectory() && fs.existsSync(path.join(full, '.git'))) {
        return `module:${git(full, ['rev-parse', 'HEAD']).trim()}:${crypto.createHash('sha256').update(git(full, ['diff', '--no-ext-diff', '--no-textconv', '--binary', 'HEAD'])).update(git(full, ['status', '--porcelain', '-z'])).digest('hex')}`;
    }
    return `other:${stats.isDirectory() ? 'directory' : 'special'}`;
}

/**
 * What the candidate changes against `base` (staged, unstaged and new files), each path with a
 * digest of its index entry and worktree content, so two candidates can be compared file by
 * file. The record of a run is never an input.
 */
export function candidateChanges(root: string, base: string): Record<string, string> {
    if (!/^[0-9a-f]{40,64}$/.test(base)) throw new Error('candidate base must be a commit id');
    const diff = ['-c', 'diff.relative=false', 'diff', '--name-only', '--no-renames', '--ignore-submodules=none', '-z'];
    const names = [
        ...git(root, [...diff, base, '--']).split('\0'),
        ...git(root, [...diff, '--cached', base, '--']).split('\0'),
        ...git(root, ['ls-files', '-o', '--exclude-standard', '-z', '--full-name']).split('\0'),
    ].filter((file) => file && !excluded(file, null) && !file.startsWith(`${AUDIT_DIR}/`));
    const index = new Map<string, string>();
    for (const record of git(root, ['ls-files', '-s', '-z', '--full-name']).split('\0')) {
        const tab = record.indexOf('\t');
        if (tab >= 0) index.set(record.slice(tab + 1), `${index.get(record.slice(tab + 1)) ?? ''}${record.slice(0, tab)};`);
    }
    const changes: Record<string, string> = Object.create(null) as Record<string, string>;
    for (const file of [...new Set(names)].sort()) {
        changes[file] = crypto.createHash('sha256').update(`${index.get(file) ?? ''}\0${worktreeEntry(root, file)}`).digest('hex');
    }
    return changes;
}

/** Huella `sha256:` del candidato en `root`. Lanza si git no puede enumerarlo: nunca adivina. */
export function reviewCandidateDigest(root: string, base: string, auditExclude: string | null): string {
    if (typeof root !== 'string' || root.length === 0) throw new Error('candidate root is required');
    if (!/^[0-9a-f]{40,64}$/.test(base)) throw new Error('candidate base must be a commit id');
    const hash = crypto.createHash('sha256');
    const add = (kind: string, value: string): void => { hash.update(`${kind}\0${value}\0`); };
    add('base', base);
    const listed = (kind: string, output: string): void => {
        for (const record of output.split('\0')) {
            const tab = record.indexOf('\t');
            if (tab >= 0 && !excluded(record.slice(tab + 1), auditExclude)) add(kind, record);
        }
    };
    listed('head', git(root, ['ls-tree', '-r', '-z', '--full-tree', 'HEAD']));
    listed('index', git(root, ['ls-files', '-s', '-z', '--full-name']));
    const files = git(root, ['ls-files', '-co', '--exclude-standard', '-z', '--full-name']).split('\0').filter((file) => file && !excluded(file, auditExclude));
    for (const file of [...new Set(files)].sort()) add('work', `${file}\0${worktreeEntry(root, file)}`);
    return `sha256:${hash.digest('hex')}`;
}
