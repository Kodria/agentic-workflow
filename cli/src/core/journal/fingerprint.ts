import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import { execFileSync } from 'child_process';
import { EXEC_STDIO } from './process';
import type { JournalState, PlanBinding } from './types';
import { attributableAuditFiles } from '../audit/read';
import { AUDIT_DIR } from '../audit/schema';
import { readJournal } from './store';
import { programPath } from '../program-path';

function sha(parts: string[]): string {
    return crypto.createHash('sha256').update(parts.join('\0')).digest('hex');
}
// Sin ceiling de maxBuffer: repos grandes (`ls-files` / `ls-files --stage` en
// miles de archivos) pueden superar el default de Node (1MB) y abortar con ENOBUFS.
// stdio explicito (ver EXEC_STDIO en process.ts): sin esto, execFileSync relayea
// el stderr de git hacia el stderr DEL SUPERVISOR — si ese fd es un pipe roto, el
// relay dispara un EPIPE no catcheable que crashea el proceso ENTERO (este helper
// backea computeFingerprint, invocado en CADA tick via FingerprintNow/computeGate).
/** Git's textual plumbing is hashed, never streamed to a terminal. Keep its
 * memory bounded even for hostile repositories; an incomplete listing must
 * fail recovery rather than certify a partial fingerprint. */
const MAX_GIT_OUTPUT_BYTES = 16 * 1024 * 1024;

function git(cwd: string, args: string[]): string {
    try {
        return execFileSync(programPath('git'), args, { cwd, encoding: 'utf8', maxBuffer: MAX_GIT_OUTPUT_BYTES, stdio: EXEC_STDIO });
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOBUFS' || (error as Error).message.includes('maxBuffer')) {
            throw new Error(`git fingerprint output exceeded ${MAX_GIT_OUTPUT_BYTES} bytes`);
        }
        throw error;
    }
}

export interface FingerprintResult {
    fingerprint: string;
    commandDigest: string;
    expandedPaths: string[];
}

/** Read-only, deterministic recovery classification for an unattended cycle.
 * Observers provide bounded status facts; this reducer never reads prompts or
 * source bodies and never creates a duplicate durable obligation. */
export type UnattendedRecoveryInput = Readonly<{
    journal: JournalState | null;
    journalCorrupt: boolean;
    plan: PlanBinding;
    git: 'current' | 'changed';
    activeJobIds: readonly string[];
    tests: 'pass' | 'fail' | 'missing';
    sensors: 'pass' | 'fail' | 'missing';
    verdicts: 'current' | 'stale' | 'missing';
}>;
export type UnattendedRecoveryResult = Readonly<{
    state: 'ready' | 'blocked';
    nextAction: 'reconcile-active-jobs' | 'repair-journal' | 'rebind-plan' | 'reconcile-git' | 'run-tests' | 'run-sensors' | 'repair-verdicts' | 'select-work';
    activeJobIds: string[];
    diagnostics: string[];
}>;

export function reconcileUnattendedRecovery(input: UnattendedRecoveryInput): UnattendedRecoveryResult {
    const activeJobIds = [...new Set(input.activeJobIds)].sort();
    const result = (state: UnattendedRecoveryResult['state'], nextAction: UnattendedRecoveryResult['nextAction'], diagnostics: string[]): UnattendedRecoveryResult => ({ state, nextAction, activeJobIds, diagnostics });
    if (input.journalCorrupt || input.journal === null) return result('blocked', 'repair-journal', ['journal-corrupt-or-missing']);
    const binding = input.journal.schema === 2 ? input.journal.planBinding : undefined;
    if (!binding || binding.path !== input.plan.path || binding.digest !== input.plan.digest || binding.schema !== input.plan.schema || binding.executionMode !== 'desatendido') return result('blocked', 'rebind-plan', ['journal-plan-binding-stale']);
    if (input.git !== 'current') return result('blocked', 'reconcile-git', ['git-fingerprint-changed']);
    if (activeJobIds.length > 0) return result('ready', 'reconcile-active-jobs', []);
    if (input.verdicts !== 'current') return result('blocked', 'repair-verdicts', [`verdicts-${input.verdicts}`]);
    if (input.tests !== 'pass') return result('blocked', 'run-tests', [`tests-${input.tests}`]);
    if (input.sensors !== 'pass') return result('blocked', 'run-sensors', [`sensors-${input.sensors}`]);
    return result('ready', 'select-work', []);
}

export function resolveWorkingDirectory(repoRoot: string, cwdRel: string): { relative: string; absolute: string } {
    if (typeof cwdRel !== 'string' || cwdRel.length === 0) throw new Error('cwd relativo requerido');
    const relative = path.normalize(cwdRel);
    if (path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)) {
        throw new Error(`cwd fuera del repo: ${JSON.stringify(cwdRel)}`);
    }
    const root = fs.realpathSync(repoRoot);
    let cursor = root;
    for (const segment of relative.split(path.sep).filter((part) => part !== '.')) {
        cursor = path.join(cursor, segment);
        const stat = fs.lstatSync(cursor);
        if (stat.isSymbolicLink()) throw new Error(`cwd contiene symlink no permitido: ${JSON.stringify(cwdRel)}`);
    }
    const absolute = fs.realpathSync(path.join(root, relative));
    if (absolute !== root && !absolute.startsWith(`${root}${path.sep}`)) throw new Error(`cwd fuera del repo: ${JSON.stringify(cwdRel)}`);
    if (!fs.statSync(absolute).isDirectory()) throw new Error(`cwd no es directorio: ${JSON.stringify(cwdRel)}`);
    return { relative: relative.split(path.sep).join('/'), absolute };
}

/** El journal jamás invalida evidencia: .awm/ queda fuera de toda expansión. */
const EXCLUDE_JOURNAL = ':(exclude).awm';

/** The files that declared path globs reach; none when the whole tree is the default. */
function declaredFiles(repoRoot: string, pathGlobs: string[]): string[] {
    if (pathGlobs.length === 0) return [];
    return git(repoRoot, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...pathGlobs]).split('\0').filter(Boolean);
}

/**
 * Whether a job or a verdict of this branch's journal declares the run record as
 * an input (design §8): writing to it would then change what they observe.
 */
export function journalDeclaresAuditRecord(repoRoot: string): boolean {
    const journal = readJournal(repoRoot, git(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']).trim()).state;
    if (journal === null) return false;
    const declared = [...Object.values(journal.jobs), ...Object.values(journal.verdicts ?? {})]
        .map((item) => item.paths ?? []).filter((paths) => paths.length > 0);
    return [...new Map(declared.map((paths) => [JSON.stringify(paths), paths])).values()]
        .some((paths) => declaredFiles(repoRoot, paths).some((file) => file.startsWith(`${AUDIT_DIR}/`)));
}

/** Componentes SEPARADOS (design R3.4, bloqueador 7 de la review):
 *  argv exacto + cwd relativo REAL + HEAD + índice real (`ls-files --stage`
 *  hasheado) + digest de contenido por archivo tracked/untracked/deleted. */
export function computeFingerprint(repoRoot: string, argv: string[], pathGlobs: string[], cwdRel: string): FingerprintResult {
    if (!Array.isArray(argv) || argv.length === 0) throw new Error('argv vacio');
    return treeFingerprinter(repoRoot, pathGlobs, cwdRel)(argv);
}

/** El argv con el que el journal sella un dictamen de revisión: identifica la obligación. */
export const reviewArgv = (obligationId: string): string[] => ['awm-review', obligationId];

/** El árbol se lee una vez; la huella de cada argv sobre él sale sin volver a leerlo. */
export function treeFingerprinter(repoRoot: string, pathGlobs: string[], cwdRel: string): (argv: string[]) => FingerprintResult {
    const cwdNorm = resolveWorkingDirectory(repoRoot, cwdRel).relative;
    const head = git(repoRoot, ['rev-parse', 'HEAD']).trim();
    const pathspecs = pathGlobs.length > 0 ? pathGlobs : ['.'];
    // Los hechos que el propio CLI anota tampoco invalidan evidencia (OBS-02), pero
    // solo el archivo exacto que su escritor puede atribuirse, nunca el directorio, y
    // nunca uno que las rutas declaradas alcancen: ahí es un insumo real.
    const attributable = attributableAuditFiles(repoRoot);
    const declared = new Set(attributable.length === 0 ? [] : declaredFiles(repoRoot, pathGlobs));
    const excluded = [EXCLUDE_JOURNAL, ...attributable.filter((file) => !declared.has(file)).map((file) => `:(top,exclude,literal)${file}`)];
    // Índice REAL: modos + blobs + stages + paths — un cambio staged-only con
    // worktree idéntico produce salida distinta aquí. Sin -z a propósito: esta
    // salida se hashea completa como texto opaco, nunca se separa en paths
    // individuales, así que el quoting de core.quotePath es inofensivo aquí
    // (a diferencia de expandedPaths abajo, cuyos paths SÍ se re-extraen para
    // pasarlos a `hash-object` — por eso ese caso sí necesita -z).
    const indexRaw = git(repoRoot, ['ls-files', '--stage', '--', ...pathspecs, ...excluded]);
    const indexDigest = sha([indexRaw]);
    const expandedPaths = git(repoRoot, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...pathspecs, ...excluded])
        .split('\0').filter(Boolean).sort();
    const perFile = expandedPaths.map((p) => {
        try {
            return `${p}:${git(repoRoot, ['hash-object', '--', p]).trim()}`;
        } catch {
            return `${p}:deleted`;   // listado pero ilegible/borrado del worktree: cuenta como cambio
        }
    });
    const declaredPaths = pathGlobs.length > 0 ? pathGlobs : ['.'];
    const tree = [`cwd:${cwdNorm}`, `paths:${JSON.stringify(declaredPaths)}`, `head:${head}`, `index:${indexDigest}`, ...perFile];
    return (argv) => {
        const commandDigest = sha(argv);
        return { fingerprint: sha([commandDigest, ...tree]), commandDigest, expandedPaths };
    };
}
