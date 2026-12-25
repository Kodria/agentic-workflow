// cli/src/core/evidence/worktree-manifest.ts
//
// Cómo estaba el disco cuando se selló, y en qué difiere ahora (diseño §6.2 y §6.3). La entrega no
// puede depender de lo que Git haya sido configurado para no mirar: no se usan sus diferencias del
// árbol de trabajo, ni los indicadores del índice, ni exclusiones locales o globales, ni
// `core.fileMode` o la conversión de fines de línea. Se leen los bytes, el modo y los nombres reales
// del disco y se comparan con los del sello y con los objetos del commit sellado. Las únicas reglas
// de ignorado que cuentan son los `.gitignore` versionados en ese commit.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { diskState, holdsBlob, indexEntries, isRuntimeState, listed, MAX_LISTING, plainGit, treeEntries, type Entry } from '../changes/disk';
import { runGit, runGitBytes } from '../changes/git';
import { execGitInput } from '../changes/git-env';
import type { Listings } from '../changes/fs-safe';

export const WORKTREE_SCHEMA = 'awm-worktree/v1';
export const MAX_MANIFEST_BYTES = 64 * 1024 * 1024;
const MAX_NEW_FILES = 10_000;

/** `files`: `modo huella` de cada ruta rastreada presente; `untracked`: lo no rastreado que ya estaba. */
export interface WorktreeManifest { schema: typeof WORKTREE_SCHEMA; files: Record<string, string>; untracked: string[]; }

/** `source` es la revisión, `''` el índice o `null` el árbol de trabajo. */
export interface Change { file: string; oldMode: string; newMode: string; source: string | null; }

export function captureWorktree(root: string, commit: string, audit: string): WorktreeManifest {
    const tree = treeEntries(root, commit);
    const files: Record<string, string> = {};
    const listings: Listings = new Map();
    for (const file of new Set([...tree.keys(), ...indexEntries(root).keys()])) {
        const now = isRuntimeState(file) ? null : diskState(root, file, listings);
        if (now !== null) files[file] = `${now.mode} ${now.digest}`;
    }
    return { schema: WORKTREE_SCHEMA, files, untracked: sealedUntracked(root, tree, audit) };
}

/** Lo no rastreado sin aplicar ninguna regla de ignorado; un directorio entero va como una entrada. */
function untrackedEntries(root: string, audit: string): string[] {
    return listed(root, ['ls-files', '-z', '--full-name', '--others', '--directory', '--no-empty-directory'])
        .filter((entry) => entry !== audit && !isRuntimeState(entry.replace(/\/$/, '')));
}

const filesUnder = (root: string, directory: string): string[] => listed(root, ['ls-files', '-z', '--full-name', '--others', '--', `:(literal)${directory}`]);

/**
 * Lo no rastreado al sellar. Solo un directorio que los `.gitignore` del commit ignoran queda como
 * tal; cualquier otro, aunque hoy no tenga más que ignorados, se anota archivo por archivo: lo que
 * aparezca después dentro de él es nuevo.
 */
function sealedUntracked(root: string, tree: Map<string, Entry>, audit: string): string[] {
    const found = untrackedEntries(root, audit);
    const directories = found.filter((entry) => entry.endsWith('/'));
    if (directories.length === 0) return found;
    const rules = sealedRules(root, tree);
    try {
        const whole = rules.wholeDirectories(directories);
        return found.flatMap((entry) => entry.endsWith('/') && !whole.has(entry) ? filesUnder(root, entry).filter((file) => file !== audit) : [entry]);
    } finally {
        rules.dispose();
    }
}

/** Lo ignorado por los `.gitignore` del commit sellado, evaluado en un repositorio vacío aparte. */
function sealedRules(root: string, tree: Map<string, Entry>) {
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
        if (files.length === 0) return new Set();
        for (const file of files) if (file.endsWith('/')) fs.mkdirSync(path.join(work, ...file.split('/')), { recursive: true });
        // Las rutas van por la entrada: no caben en una línea de órdenes. `./` impide que un nombre pase por magia de Git.
        try {
            const out = execGitInput(work, ['-c', `core.excludesFile=${path.join(scratch, 'none')}`, 'check-ignore', '--no-index', '--stdin', '-z'],
                files.map((file) => `./${file}\0`).join(''), { maxBuffer: MAX_LISTING });
            return new Set(out.split('\0').filter(Boolean).map((name) => name.slice(2)));
        } catch (error) {
            // Sale con 1 cuando nada está ignorado; cualquier otro fallo no responde a la pregunta.
            const { status, code } = error as { status?: number; code?: string };
            if (status === 1) return new Set();
            throw new Error(`git check-ignore failed (${code ?? `exit ${status}`})`);
        }
    };
    // Preguntado sin la barra final, solo responde que sí si la regla alcanza al directorio y no
    // únicamente a lo que hay dentro, donde una negación todavía puede salvar un archivo.
    const wholeDirectories = (entries: readonly string[]): Set<string> => {
        const directories = entries.filter((entry) => entry.endsWith('/'));
        for (const directory of directories) fs.mkdirSync(path.join(work, ...directory.split('/')), { recursive: true });
        return new Set([...ignored(directories.map((directory) => directory.slice(0, -1)))].map((name) => `${name}/`));
    };
    return { ignored, wholeDirectories, dispose };
}

/** Lo no rastreado que no estaba al sellar y que las reglas selladas no ignoran. */
function newFiles(root: string, tree: Map<string, Entry>, manifest: WorktreeManifest, audit: string): string[] {
    const known = new Set(manifest.untracked);
    const directories = manifest.untracked.filter((entry) => entry.endsWith('/'));
    const already = (entry: string): boolean => known.has(entry) || directories.some((directory) => entry.startsWith(directory));
    const fresh = untrackedEntries(root, audit).filter((entry) => !already(entry));
    // El registro de la ejecución se juzga siempre que no esté rastreado.
    const record = filesUnder(root, audit);
    if (fresh.length === 0) return record;
    const rules = sealedRules(root, tree);
    try {
        const whole = rules.wholeDirectories(fresh);
        const files = fresh.filter((entry) => !whole.has(entry)).flatMap((entry) => entry.endsWith('/')
            ? filesUnder(root, entry).filter((file) => !already(file) && file !== audit) : [entry]);
        if (files.length > MAX_NEW_FILES) return [...record, fresh[0]];
        const ignored = rules.ignored(files);
        return [...record, ...files.filter((file) => !ignored.has(file) && !isRuntimeState(file))];
    } finally {
        rules.dispose();
    }
}

/** El modo de una entrada que está en el disco y no se pudo leer. */
export const UNREADABLE = 'unreadable';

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
    const listings: Listings = new Map();
    // Que el registro de auditoría no se lea no impide mirar el resto: se anota como tal, con su ruta.
    const onDisk = (file: string): ReturnType<typeof diskState> => {
        try {
            return diskState(root, file, listings);
        } catch (error) {
            if (file !== audit) throw error;
            return { mode: UNREADABLE, digest: '', content: null };
        }
    };
    for (const file of new Set([...head.keys(), ...index.keys()])) {
        const [from, to] = [head.get(file), index.get(file)];
        if (isRuntimeState(file) || (from && to && to.stage === '0' && from.mode === to.mode && from.oid === to.oid)) continue;
        changes.push({ file, oldMode: from?.mode ?? '000000', newMode: to === undefined ? '000000' : to.stage === '0' ? to.mode : 'conflict', source: '' });
    }
    for (const file of new Set([...Object.keys(manifest.files), ...tree.keys(), ...index.keys()])) {
        if (isRuntimeState(file)) continue;
        const then = Object.prototype.hasOwnProperty.call(manifest.files, file) ? manifest.files[file] : undefined;
        const now = onDisk(file);
        const sealed = tree.get(file);
        // Lo ausente al sellar no dejó modo: rige el del commit donde el sistema de archivos expresa el permiso.
        const expected = process.platform !== 'win32' && sealed?.mode === '100755' ? '100755' : '000000';
        const oldMode = then?.split(' ')[0] ?? expected;
        if (now === null) {
            if (then !== undefined) changes.push({ file, oldMode, newMode: '000000', source: null });
            continue;
        }
        if (then === `${now.mode} ${now.digest}`) continue;
        // Un archivo que no es el del sello todavía puede ser el del commit, sin haber cambiado de modo.
        const sameMode = then === undefined ? now.mode === sealed?.mode || (now.mode === '100644' && expected !== '100755') : now.mode === oldMode;
        if (sealed && sameMode && now.content !== null && holdsBlob(root, sealed, now.content)) continue;
        changes.push({ file, oldMode, newMode: now.mode, source: null });
    }
    for (const file of newFiles(root, tree, manifest, audit)) {
        const now = onDisk(file.replace(/\/$/, ''));
        if (now !== null) changes.push({ file, oldMode: '000000', newMode: now.mode, source: null });
    }
    return changes;
}
