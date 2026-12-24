// cli/src/core/evidence/capsule-repair.ts
//
// El delta de una corrección y lo que alcanza (EJE-06). Se compara lo que examinó el
// revisor con el candidato actual; ante cualquier cosa que no se pueda demostrar
// acotada, se amplía.
import fs from 'fs';
import path from 'path';
import { execGit } from '../changes/git-env';
import { isRegularFileInside, type Listings } from '../changes/fs-safe';
import { RUNTIME_STATE_EXCLUDES } from '../changes/worktree';
import type { PlanSlice, PlanSource } from '../plan/types';
import type { CandidateManifest } from './capsule-state';

const SCRIPT = /\.(?:[cm]?[jt]s|[jt]sx)$/;
/** Sin análisis de consumidores que hacer: datos y texto. */
const INERT = /\.(?:md|txt|json|snap)$/;
const SPECIFIER = /(?:\bfrom\s*|\brequire\(\s*|\bimport\(\s*|\bimport\s+)(['"`])(\.{1,2}(?:\/[^'"`\n]*)?)\1/g;
/** Un módulo que se arma al ejecutar (plantilla interpolada o concatenación): no se sabe cuál es. */
const COMPUTED = /\b(?:import|require)\(\s*(?:`[^`]*\$\{|(['"`])[^'"`\n]*\1\s*\+)/;
const EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'];
const MAX_SCRIPTS = 5000;
const MAX_SCRIPT_BYTES = 512 * 1024;
/** Configuración con la que un import no relativo puede llevar a un archivo del repo. */
const RESOLUTION_CONFIG = /(?:^|\/)(?:(?:ts|js)config[^/]*\.json|package\.json)$/;
const ALIASING = /"(?:paths|baseUrl|workspaces|imports)"\s*:/;

export interface Repair {
    delta: string[];
    /** Fuera de lo examinado: archivos que importan el delta y slices que lo usan como fuente. */
    consumers: string[];
    /** El riesgo supera el límite revisado: hay que ampliar el examen. */
    widen: boolean;
}

function targets(importer: string, specifier: string): string[] {
    const target = path.posix.join(path.posix.dirname(importer), specifier);
    const stem = target.replace(/\.[cm]?jsx?$/, '');
    return [target, ...EXTENSIONS.map((ext) => `${stem}${ext}`), ...EXTENSIONS.map((ext) => `${target}/index${ext}`)];
}

/**
 * Archivos JS/TS que importan algo del delta por ruta relativa; `complete` es falso si no se
 * pudieron leer todos, si alguno arma el módulo al ejecutar o si el proyecto declara alias que
 * este análisis no resuelve.
 */
function importers(root: string, delta: ReadonlySet<string>): { files: string[]; complete: boolean } {
    const files = execGit(root, ['ls-files', '-co', '--exclude-standard', '-z', '--full-name'], { stderr: 'ignore', maxBuffer: 64 * 1024 * 1024 })
        .split('\0').filter((file) => file !== '' && !RUNTIME_STATE_EXCLUDES.some((prefix) => file.startsWith(`${prefix}/`)));
    const scripts = files.filter((file) => SCRIPT.test(file));
    // Se corre bajo el lock del run: cada directorio se lista una sola vez.
    const listings: Listings = new Map();
    const aliased = files.filter((file) => RESOLUTION_CONFIG.test(file)).some((file) => {
        const full = path.join(root, file);
        if (!fs.existsSync(full)) return false;
        return !isRegularFileInside(root, file, listings) || fs.statSync(full).size > MAX_SCRIPT_BYTES || ALIASING.test(fs.readFileSync(full, 'utf8'));
    });
    let complete = scripts.length <= MAX_SCRIPTS && !aliased;
    const found = new Set<string>();
    for (const file of scripts.slice(0, MAX_SCRIPTS)) {
        const full = path.join(root, file);
        if (!isRegularFileInside(root, file, listings) || fs.statSync(full).size > MAX_SCRIPT_BYTES) {
            // Un archivo borrado ya está en el delta; lo demás que no se pueda leer deja el análisis incompleto.
            complete = complete && (delta.has(file) || !fs.existsSync(full));
            continue;
        }
        const source = fs.readFileSync(full, 'utf8');
        if (COMPUTED.test(source)) complete = false;
        for (const match of source.matchAll(SPECIFIER)) {
            if (targets(file, match[2]).some((target) => delta.has(target))) found.add(file);
        }
    }
    return { files: [...found].sort(), complete };
}

function existsAt(root: string, commit: string, file: string): boolean {
    try {
        execGit(root, ['cat-file', '-e', `${commit}:${file}`], { stderr: 'ignore' });
        return true;
    } catch {
        return false;
    }
}

export function repairDelta(input: {
    root: string; base: string; current: Record<string, string>; previous: CandidateManifest | null;
    scope: string; slices: readonly PlanSlice[]; sources: readonly PlanSource[];
}): Repair {
    const { root, base, current, scope, slices, sources } = input;
    const previous = input.previous?.base === base ? input.previous.changes : null;
    if (previous === null) return { delta: Object.keys(current), consumers: [], widen: true };
    const delta = [...new Set([...Object.keys(previous), ...Object.keys(current)])].filter((file) => previous[file] !== current[file]).sort();
    const reviewed = new Set([...Object.keys(previous), ...delta]);
    const changed = new Set(delta);
    const scan = importers(root, changed);
    const own = new Set(slices.find((slice) => slice.id === scope)?.sources ?? []);
    const dependents = slices.filter((slice) => slice.id !== scope
        && slice.sources.some((id) => !own.has(id) && changed.has(sources.find((source) => source.id === id)!.path)));
    const consumers = [...scan.files.filter((file) => !reviewed.has(file)), ...dependents.map((slice) => `slice ${slice.id}`)];
    const widen = consumers.length > 0 || !scan.complete
        // Algo que ya existía y que la revisión anterior no vio cambiar.
        || delta.some((file) => !Object.prototype.hasOwnProperty.call(previous, file) && existsAt(root, base, file))
        // Un lenguaje cuyos consumidores no se saben calcular.
        || delta.some((file) => !SCRIPT.test(file) && !INERT.test(file));
    return { delta, consumers, widen };
}
