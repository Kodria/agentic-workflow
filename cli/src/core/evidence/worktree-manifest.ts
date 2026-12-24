// cli/src/core/evidence/worktree-manifest.ts
//
// Cómo estaba el disco cuando se selló, y en qué difiere ahora (diseño §6.2 y §6.3). La entrega no
// puede depender de lo que Git haya sido configurado para no mirar: no se usan sus diferencias del
// árbol de trabajo, ni los indicadores del índice, ni exclusiones locales o globales, ni
// `core.fileMode` o la conversión de fines de línea. Se leen los bytes, el modo y los nombres reales
// del disco y se comparan con los del sello y con los objetos del commit sellado. Las únicas reglas
// de ignorado que cuentan son los `.gitignore` versionados en ese commit.
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { toLf } from '../audit/store';
import { runGit, runGitBytes } from '../changes/git';
import { RUNTIME_STATE_EXCLUDES } from '../changes/worktree';

export const WORKTREE_SCHEMA = 'awm-worktree/v1';
export const MAX_MANIFEST_BYTES = 64 * 1024 * 1024;
const MAX_NEW_FILES = 10_000;
const CHUNK = 200;

/** `files`: `modo huella` de cada ruta rastreada presente; `untracked`: lo no rastreado que ya estaba. */
export interface WorktreeManifest { schema: typeof WORKTREE_SCHEMA; files: Record<string, string>; untracked: string[]; }

/** `source` es la revisión, `''` el índice o `null` el árbol de trabajo. */
export interface Change { file: string; oldMode: string; newMode: string; source: string | null; }

interface Entry { mode: string; oid: string; stage: string; }

/** Git sin reemplazos de objetos ni ayudas de caché: cada objeto es el que se escribió. */
export const plainGit = (args: string[]): string[] => ['--no-replace-objects', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', ...args];

const runtime = (file: string): boolean => RUNTIME_STATE_EXCLUDES.some((excluded) => file === excluded || file.startsWith(`${excluded}/`));

function listed(root: string, args: string[]): string[] {
    const out = runGit(root, plainGit(args));
    // No saber qué hay no es que no haya nada.
    if (out === null) throw new Error('git could not list the checkout');
    return out.split('\0').filter(Boolean);
}

function entries(lines: readonly string[], staged: boolean): Map<string, Entry> {
    const found = new Map<string, Entry>();
    for (const line of lines) {
        const tab = line.indexOf('\t');
        const fields = line.slice(0, tab).split(' ');
        const file = line.slice(tab + 1);
        const [mode, oid, stage] = staged ? fields : [fields[0], fields[2], '0'];
        // Un conflicto deja varias etapas: basta una para que no sea una entrada corriente.
        if (!found.has(file) || stage !== '0') found.set(file, { mode, oid, stage });
    }
    return found;
}

export const treeEntries = (root: string, revision: string): Map<string, Entry> => entries(listed(root, ['ls-tree', '-r', '-z', '--full-tree', revision]), false);
const indexEntries = (root: string): Map<string, Entry> => entries(listed(root, ['ls-files', '-s', '-z', '--full-name']), true);

const digest = (content: Buffer | string): string => crypto.createHash('sha256').update(content).digest('hex');

/** Lo que hay en esa ruta del disco, o `null` si no hay nada. Los enlaces no se siguen. */
export function diskState(root: string, file: string): { mode: string; digest: string; content: Buffer | null } | null {
    const full = path.join(root, ...file.split('/'));
    let stat: fs.Stats;
    try {
        stat = fs.lstatSync(full);
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'ENOTDIR') return null;
        throw error;
    }
    if (stat.isSymbolicLink()) return { mode: '120000', digest: digest(fs.readlinkSync(full)), content: null };
    if (stat.isDirectory()) {
        // Un submódulo: su revisión y lo que tenga sin confirmar. Sin repositorio dentro, un directorio.
        if (!fs.existsSync(path.join(full, '.git'))) return { mode: '040000', digest: '', content: null };
        return { mode: '160000', digest: digest(`${runGit(full, ['rev-parse', 'HEAD'])}\0${runGit(full, ['status', '--porcelain'])}`), content: null };
    }
    if (!stat.isFile()) return { mode: '000001', digest: '', content: null };
    const content = fs.readFileSync(full);
    const executable = process.platform !== 'win32' && (stat.mode & 0o111) !== 0;
    return { mode: executable ? '100755' : '100644', digest: digest(content), content };
}

/** Lo no rastreado sin aplicar ninguna regla de ignorado; un directorio entero va como una entrada. */
function untrackedEntries(root: string, audit: string): string[] {
    const found = listed(root, ['ls-files', '-z', '--full-name', '--others', '--directory', '--no-empty-directory']);
    // El directorio que contiene el registro de la ejecución se enumera: dentro no basta con haber estado.
    return found.flatMap((entry) => entry.endsWith('/') && audit.startsWith(entry)
        ? listed(root, ['ls-files', '-z', '--full-name', '--others', '--', `:(literal)${entry}`]) : [entry])
        .filter((entry) => entry !== audit && !runtime(entry.replace(/\/$/, '')));
}

export function captureWorktree(root: string, commit: string, audit: string): WorktreeManifest {
    const files: Record<string, string> = {};
    for (const file of new Set([...treeEntries(root, commit).keys(), ...indexEntries(root).keys()])) {
        const now = runtime(file) ? null : diskState(root, file);
        if (now !== null) files[file] = `${now.mode} ${now.digest}`;
    }
    return { schema: WORKTREE_SCHEMA, files, untracked: untrackedEntries(root, audit) };
}

/** Los bytes del blob sellado, o su forma con CRLF de un texto sin nulos: nada más es el mismo archivo. */
function sealedBytes(root: string, entry: Entry, content: Buffer): boolean {
    const blob = runGitBytes(root, plainGit(['cat-file', 'blob', entry.oid]));
    return blob !== null && (content.equals(blob) || (!content.includes(0) && toLf(content).equals(blob)));
}

/** Lo ignorado por los `.gitignore` del commit sellado, evaluado en un repositorio vacío aparte. */
function sealedRules(root: string, tree: Map<string, Entry>): { ignored: (files: readonly string[]) => Set<string>; dispose: () => void } {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-rules-'));
    const dispose = (): void => fs.rmSync(scratch, { recursive: true, force: true });
    const work = path.join(scratch, 'work');
    const template = path.join(scratch, 'template');
    fs.mkdirSync(work);
    fs.mkdirSync(template);
    fs.writeFileSync(path.join(scratch, 'none'), '');
    if (runGit(work, ['init', '-q', `--template=${template}`]) === null) throw new Error('git could not prepare the ignore rules');
    for (const [file, entry] of tree) {
        if (path.posix.basename(file) !== '.gitignore' || entry.mode !== '100644') continue;
        const content = runGitBytes(root, plainGit(['cat-file', 'blob', entry.oid]));
        if (content === null) throw new Error('git could not read the ignore rules');
        const target = path.join(work, ...file.split('/'));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content);
    }
    const ignored = (files: readonly string[]): Set<string> => {
        const found = new Set<string>();
        for (let start = 0; start < files.length; start += CHUNK) {
            const chunk = files.slice(start, start + CHUNK);
            for (const file of chunk) if (file.endsWith('/')) fs.mkdirSync(path.join(work, ...file.split('/')), { recursive: true });
            // Sale con error cuando nada está ignorado.
            const out = runGit(work, ['-c', `core.excludesFile=${path.join(scratch, 'none')}`, '-c', 'core.quotePath=false', 'check-ignore', '--no-index', '--', ...chunk]);
            for (const line of (out ?? '').split('\n').filter(Boolean)) found.add(line);
        }
        return found;
    };
    return { ignored, dispose };
}

/** Lo no rastreado que no estaba al sellar y que las reglas selladas no ignoran. */
function newFiles(root: string, tree: Map<string, Entry>, manifest: WorktreeManifest, audit: string): string[] {
    const known = new Set(manifest.untracked);
    const directories = manifest.untracked.filter((entry) => entry.endsWith('/'));
    const already = (entry: string): boolean => known.has(entry) || directories.some((directory) => entry.startsWith(directory));
    const fresh = untrackedEntries(root, audit).filter((entry) => !already(entry));
    // El registro de la ejecución se juzga siempre que no esté rastreado.
    const record = listed(root, ['ls-files', '-z', '--full-name', '--others', '--', `:(literal)${audit}`]);
    if (fresh.length === 0) return record;
    const rules = sealedRules(root, tree);
    try {
        const whole = rules.ignored(fresh);
        const files = fresh.filter((entry) => !whole.has(entry)).flatMap((entry) => entry.endsWith('/')
            ? listed(root, ['ls-files', '-z', '--full-name', '--others', '--', `:(literal)${entry}`]).filter((file) => !already(file)) : [entry]);
        if (files.length > MAX_NEW_FILES) return [...record, fresh[0]];
        const ignored = rules.ignored(files);
        return [...record, ...files.filter((file) => !ignored.has(file) && !runtime(file))];
    } finally {
        rules.dispose();
    }
}

/**
 * Lo que el índice y el disco tienen hoy y el sello no: el índice contra `HEAD`, cada ruta
 * rastreada contra lo que había al sellar (o contra el commit sellado) y lo nuevo sin rastrear.
 * Los commits posteriores se juzgan aparte.
 */
export function uncommittedChanges(root: string, commit: string, manifest: WorktreeManifest, audit: string): Change[] {
    const tree = treeEntries(root, commit);
    const head = treeEntries(root, 'HEAD');
    const index = indexEntries(root);
    const changes: Change[] = [];
    for (const file of new Set([...head.keys(), ...index.keys()])) {
        const [from, to] = [head.get(file), index.get(file)];
        if (runtime(file) || (from && to && to.stage === '0' && from.mode === to.mode && from.oid === to.oid)) continue;
        changes.push({ file, oldMode: from?.mode ?? '000000', newMode: to === undefined ? '000000' : to.stage === '0' ? to.mode : 'conflict', source: '' });
    }
    for (const file of new Set([...Object.keys(manifest.files), ...tree.keys(), ...index.keys()])) {
        if (runtime(file)) continue;
        const then = Object.prototype.hasOwnProperty.call(manifest.files, file) ? manifest.files[file] : undefined;
        const now = diskState(root, file);
        const oldMode = then?.split(' ')[0] ?? '000000';
        if (now === null) {
            if (then !== undefined) changes.push({ file, oldMode, newMode: '000000', source: null });
            continue;
        }
        if (then === `${now.mode} ${now.digest}`) continue;
        const sealed = tree.get(file);
        if (sealed && now.content !== null && (now.mode === sealed.mode || now.mode === '100644') && sealedBytes(root, sealed, now.content)) continue;
        changes.push({ file, oldMode, newMode: now.mode, source: null });
    }
    for (const file of newFiles(root, tree, manifest, audit)) {
        const now = diskState(root, file.replace(/\/$/, ''));
        if (now !== null) changes.push({ file, oldMode: '000000', newMode: now.mode, source: null });
    }
    return changes;
}
