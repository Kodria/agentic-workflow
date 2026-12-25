// cli/src/core/changes/disk.ts
//
// Lo que hay de verdad en el disco frente a lo que hay en un commit. `git status` no basta para
// certificar: deja de mirar lo que se le indique (assume-unchanged, skip-worktree, un filtro, un
// sparse checkout). Aquí se leen los bytes y se comparan con los objetos, sin reemplazos ni cachés.
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { toLf } from '../audit/store';
import { isSpelledAsListed, type Listings } from './fs-safe';
import { runGit, runGitBytes } from './git';
import { execGit } from './git-env';
import { RUNTIME_STATE_EXCLUDES } from './worktree';

export interface Entry { mode: string; oid: string; stage: string; }

/** Git sin reemplazos de objetos ni ayudas de caché: cada objeto es el que se escribió. */
export const plainGit = (args: string[]): string[] => ['--no-replace-objects', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', ...args];

export const isRuntimeState = (file: string): boolean => RUNTIME_STATE_EXCLUDES.some((excluded) => file === excluded || file.startsWith(`${excluded}/`));

/** Un listado del checkout entero crece con el repositorio: un árbol de cientos de miles de entradas pasa de 16 MiB. */
export const MAX_LISTING = 256 * 1024 * 1024;

export function listed(root: string, args: string[]): string[] {
    let out: string;
    try {
        out = execGit(root, plainGit(args), { maxBuffer: MAX_LISTING });
    } catch (error) {
        // No saber qué hay no es que no haya nada. El código del fallo no cita rutas.
        const { code, status } = error as { code?: string; status?: number };
        throw new Error(`git ${args[0]} failed (${code ?? `exit ${status}`})`);
    }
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
export const indexEntries = (root: string): Map<string, Entry> => entries(listed(root, ['ls-files', '-s', '-z', '--full-name']), true);

const digest = (content: Buffer | string): string => crypto.createHash('sha256').update(content).digest('hex');

/** Hay algo, pero el directorio lo lista con otro nombre: no es esa ruta y tampoco está ausente. */
export const MISSPELLED = 'misspelled';

/**
 * Lo que hay en esa ruta del disco, o `null` si no hay nada. Lo que solo responde a ella porque el
 * sistema de archivos no distingue mayúsculas es `MISSPELLED`. Los enlaces no se siguen.
 * `listings` ahorra volver a listar cada directorio durante una misma pasada.
 */
export function diskState(root: string, file: string, listings: Listings = new Map()): { mode: string; digest: string; content: Buffer | null } | null {
    const full = path.join(root, ...file.split('/'));
    let stat: fs.Stats;
    try {
        stat = fs.lstatSync(full);
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'ENOTDIR') return null;
        throw error;
    }
    // Un sistema de archivos que no distingue mayúsculas abre igual el archivo que se renombró.
    if (!isSpelledAsListed(root, file, listings)) return { mode: MISSPELLED, digest: '', content: null };
    if (stat.isSymbolicLink()) {
        const target = fs.readlinkSync(full);
        // Git guarda el destino con barras normales; Windows lo devuelve con las suyas.
        const content = Buffer.from(process.platform === 'win32' ? target.replace(/\\/g, '/') : target, 'utf8');
        return { mode: '120000', digest: digest(content), content };
    }
    if (stat.isDirectory()) {
        // Un submódulo: su revisión y lo que tenga sin confirmar. Sin repositorio dentro, un directorio.
        if (!fs.existsSync(path.join(full, '.git'))) return { mode: '040000', digest: '', content: null };
        return { mode: '160000', digest: digest(`${runGit(full, ['rev-parse', 'HEAD'])}\0${runGit(full, ['status', '--porcelain'])}`), content: null };
    }
    if (!stat.isFile()) return { mode: '000001', digest: '', content: null };
    const content = fs.readFileSync(full);
    // Como Git: ejecutable es el permiso del propietario; los de grupo y otros solos no lo hacen.
    const executable = process.platform !== 'win32' && (stat.mode & 0o100) !== 0;
    return { mode: executable ? '100755' : '100644', digest: digest(content), content };
}

const LFS_POINTER = /^version https:\/\/git-lfs\.github\.com\/spec\/v1\noid sha256:([0-9a-f]{64})\nsize \d+\n$/;
const MAX_POINTER_BYTES = 1024;

/** El nombre que Git le da a un blob con ese contenido, en el formato de objetos del `oid` dado. */
const blobOid = (content: Buffer, like: string): string =>
    crypto.createHash(like.length === 64 ? 'sha256' : 'sha1').update(`blob ${content.length}\0`).update(content).digest('hex');

/**
 * El contenido del blob, su forma con CRLF si es un texto sin nulos, o el objeto que nombra si es
 * un puntero de Git LFS. Otros filtros de contenido no se reproducen: ahí el archivo difiere.
 * El caso corriente se decide sin lanzar un proceso: se compara el nombre del objeto.
 */
export function holdsBlob(root: string, entry: Entry, content: Buffer): boolean {
    if (blobOid(content, entry.oid) === entry.oid || (!content.includes(0) && blobOid(toLf(content), entry.oid) === entry.oid)) return true;
    const blob = runGitBytes(root, plainGit(['cat-file', 'blob', entry.oid]));
    if (blob === null) return false;
    const pointer = blob.length <= MAX_POINTER_BYTES ? LFS_POINTER.exec(blob.toString('utf8')) : null;
    return pointer !== null && digest(content) === pointer[1];
}

export interface Divergence { changed: string[]; absent: string[]; }

/**
 * Las rutas de `commit` cuyo contenido o tipo en el disco no es el suyo, y las que no están. El bit
 * de ejecución no se juzga: hay sistemas de archivos que no lo guardan. Con `flaggedOnly`, solo las
 * que el índice marca para que Git no las mire.
 */
export function diskDivergence(root: string, commit: string, options: { flaggedOnly?: boolean; skip?: readonly string[] } = {}): Divergence {
    // `ls-files -v`: minúscula es assume-unchanged; `S`, skip-worktree.
    const flagged = options.flaggedOnly === true
        ? listed(root, ['ls-files', '-v', '-z', '--full-name']).filter((line) => /^(?:[a-z]|S) /.test(line)).map((line) => line.slice(2))
        : null;
    const found: Divergence = { changed: [], absent: [] };
    const listings: Listings = new Map();
    // Sin ninguna marca no hay nada oculto: el árbol no se lee.
    if (flagged !== null && flagged.length === 0) return found;
    const tree = treeEntries(root, commit);
    const files = flagged ?? [...tree.keys()];
    for (const file of files) {
        const entry = tree.get(file);
        if (entry === undefined || isRuntimeState(file) || options.skip?.includes(file)) continue;
        const now = diskState(root, file, listings);
        if (now?.mode === MISSPELLED) { found.changed.push(file); continue; }
        if (entry.mode === '160000') {
            // Un submódulo sin inicializar no oculta nada; inicializado, debe ser su revisión.
            if (now?.mode !== '160000') continue;
            const inner = path.join(root, ...file.split('/'));
            const within = diskDivergence(inner, entry.oid, { flaggedOnly: options.flaggedOnly });
            if (runGit(inner, ['rev-parse', 'HEAD'])?.trim() !== entry.oid || within.changed.length > 0) found.changed.push(file);
            continue;
        }
        if (now === null) { found.absent.push(file); continue; }
        // Sin enlaces simbólicos en el sistema, Git deja uno como archivo con su destino.
        const sameType = entry.mode === '120000' ? now.content !== null : now.mode === '100644' || now.mode === '100755';
        if (!sameType || now.content === null || !holdsBlob(root, entry, now.content)) found.changed.push(file);
    }
    return found;
}

/** Si el disco es `commit` entero, sin mirar lo que Git dice de él. */
export function matchesCommit(root: string, commit: string, skip: readonly string[] = []): boolean {
    const found = diskDivergence(root, commit, { skip });
    return found.changed.length === 0 && found.absent.length === 0;
}
