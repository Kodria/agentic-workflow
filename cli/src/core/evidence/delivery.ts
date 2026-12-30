// cli/src/core/evidence/delivery.ts
//
// ¿Sigue siendo entregable lo que se selló? (diseño §6.2 y §6.3). Se lee el sello, no los caches, y
// se compara todo lo ocurrido desde el commit sellado: cada commit, el índice, el árbol y lo no
// versionado. Nunca se lanza un sensor ni una prueba: si algo no cuadra, la entrega se detiene.
import fs from 'fs';
import path from 'path';
import { checkoutAt, runDir } from '../audit/custody';
import { readOwner } from '../audit/owner';
import { auditCopy, writtenContent, type AuditCopy } from '../audit/read';
import { AUDIT_DIR, AuditError, sha256 } from '../audit/schema';
import { readBounded, toLf } from '../audit/store';
import { diskState, isRuntimeState, plainGit } from '../changes/disk';
import { isRegularFileInside, type Listings } from '../changes/fs-safe';
import { isRecordPath } from '../changes/parse';
import { RECORD_DIR } from '../changes/types';
import { headSha, isAncestor, mergeBase, resolveBaseCommit, runGit, runGitBytes } from '../changes/git';
import { readReceipt } from '../changes/receipt';
import { readApproval, readPhaseName, readWorktree, rootDigest, type Approval, type SealLevel } from './approval-record';
import { agreesWithSeal } from './external-progress';
import { markedPlanProblem, markerLine } from './plan-markers';
import { suspension } from './protocol';
import { detailsFor, notePaths, type ReasonDetail, type ReasonPaths } from './reasons';
import { uncommittedChanges, UNREADABLE, type Change, type WorktreeManifest } from './worktree-manifest';
import { POLICY_PATH, policyAt, writableBy, type PolicyReading } from './write-policy';

export interface Delivery {
    /** El sello existe, está entero y es de este checkout. */
    approved: boolean;
    /** Además, desde el sello solo ocurrió lo que el inventario permite. */
    canDeliver: boolean;
    level: SealLevel | null;
    commit: string | null;
    reasons: string[];
    /** Por cada motivo, en el mismo orden: las rutas que lo causan y el paso siguiente. */
    details: ReasonDetail[];
    /** Después del sello AWM no lanza sensores ni pruebas, tampoco para recuperar. */
    launchSensors: false;
}

const MAX_COMMITS = 200;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const RECORD = /^docs\/changes\/[^/]+\.md$/;
const RAW = ['--raw', '-z', '--no-renames', '--ignore-submodules=none', '--no-ext-diff', '--no-textconv', '--abbrev=40'];

/** `diff --raw -z`: `:modoViejo modoNuevo objetoViejo objetoNuevo estado\0ruta\0`. */
function rawChanges(out: string, source: string | null): Change[] {
    const fields = out.split('\0');
    const changes: Change[] = [];
    for (let i = 0; i + 1 < fields.length; i += 2) {
        const [oldMode, newMode] = fields[i].replace(/^:+/, '').split(' ');
        changes.push({ file: fields[i + 1], oldMode, newMode, source });
    }
    return changes;
}

/** Cada commit posterior al sellado, o `null` si no puede saberse. */
function committedSince(root: string, approval: Approval): { changes: Change[]; reasons: string[] } | null {
    const listed = runGit(root, plainGit(['rev-list', '--parents', `${approval.commit}..HEAD`]));
    if (listed === null) return null;
    const commits = listed.split('\n').filter(Boolean).map((line) => line.split(' '));
    if (commits.length > MAX_COMMITS) return { changes: [], reasons: ['too-many-commits'] };
    if (commits.some((entry) => entry.length > 2)) return { changes: [], reasons: ['merge-after-seal'] };
    const changes: Change[] = [];
    // Commit por commit: un cambio intermedio que después se revierte también cuenta.
    for (const [sha] of commits) {
        const out = runGit(root, plainGit(['diff-tree', '-r', '--no-commit-id', ...RAW, sha]));
        if (out === null) return null;
        changes.push(...rawChanges(out, sha));
    }
    return { changes, reasons: [] };
}

/** Todo lo ocurrido desde el commit sellado, o `null` si no puede saberse. */
function changesSince(root: string, approval: Approval, manifest: WorktreeManifest, audit: string): { changes: Change[]; reasons: string[] } | null {
    const committed = committedSince(root, approval);
    if (committed === null || committed.reasons.length > 0) return committed;
    try {
        return { changes: [...committed.changes, ...uncommittedChanges(root, approval.commit, manifest, audit)], reasons: [] };
    } catch {
        return null;
    }
}

/** El texto de `file` tal como quedó en `source`. */
function versionOf(root: string, change: Change): string | null {
    if (change.source === null) {
        const content = readBounded(path.join(root, ...change.file.split('/')), MAX_FILE_BYTES);
        return content === null ? null : toLf(content).toString('utf8');
    }
    const content = runGitBytes(root, plainGit(['show', '--no-show-signature', '--no-textconv', `${change.source}:${change.file}`]));
    return content === null ? null : toLf(content).toString('utf8');
}

/** Qué tiene de distinto de lo permitido una versión del plan vinculado. */
function planProblem(root: string, approval: Approval, change: Change): string | null {
    const sealed = versionOf(root, { ...change, source: approval.commit });
    const current = versionOf(root, change);
    if (sealed === null || current === null) return 'plan-changed';
    const qa = approval.plan!.marked ? null : markerLine('qa', approval.sealedAt.slice(0, 10));
    return markedPlanProblem(sealed, current, qa);
}

/** Hasta dónde llegaba el registro al sellar: el final del evento que aprobó ese commit. */
function sealedLength(written: string, commit: string): number {
    let end = 0;
    for (const line of written.split(/(?<=\n)/)) {
        end += line.length;
        const event = JSON.parse(line) as { type?: string; data?: { identity?: string } };
        if (event.type === 'qa.approved' && event.data?.identity === commit) return end;
    }
    // Un sello que no pudo anotarse no fija más suelo que no estar vacío.
    return 1;
}

/**
 * Una copia indexada o confirmada del registro: líneas enteras de lo que el CLI escribió, hasta el
 * sello al menos y sin acortar la copia anterior. Puede ir por detrás del disco: el CLI sigue anexando.
 */
function isRecordCopy(root: string, change: Change, written: string, floor: number): boolean {
    const current = versionOf(root, change);
    const previous = change.oldMode === '000000' ? ''
        : versionOf(root, { ...change, source: change.source === '' ? 'HEAD' : `${change.source}^` });
    return current !== null && previous !== null && current.endsWith('\n') && current.length >= floor && written.startsWith(current)
        && !(written.startsWith(previous) && current.length < previous.length);
}

/**
 * Por qué no se pudo leer el registro (un lock ocupado, sus permisos), o `null` si lo que falta es la
 * custodia, que ya no vuelve: lo primero se reintenta, lo segundo no da el registro por completo.
 */
function unreadableCause(error: unknown): string | null {
    const code = (error as { code?: unknown }).code;
    if (code === 'run-not-found' || code === 'ENOENT') return null;
    if (error instanceof AuditError) return error.message;
    return typeof code === 'string' && /^E[A-Z0-9]+$/.test(code) ? `reading it failed with ${code}` : 'reading it failed';
}

/** La base de entrega entera: donde la rama se separó de ella y su punta, que puede haber seguido. */
export interface DeliveryRange { mergeBase: string | null; tip: string | null; }

/** La de por defecto: la que resuelven `change new` y `change validate` sin `--base`. */
function defaultRange(root: string): DeliveryRange {
    const base = resolveBaseCommit(root);
    return base === null ? { mergeBase: null, tip: null } : { mergeBase: mergeBase(root, base.sha), tip: base.sha };
}

/**
 * De qué entrega es un Change Record. `own`: de esta. `inherited`: la rama ya partió con él. `delivered` y
 * `divergent`: llegó después a la punta de la base (un squash, un cherry-pick) y la rama lo lleva igual o distinto.
 */
export type RecordStanding = 'own' | 'inherited' | 'delivered' | 'divergent';

/** Los registros que `revision` tiene, con el objeto de cada uno. */
function recordsAt(root: string, revision: string): Map<string, string> {
    const out = runGit(root, plainGit(['ls-tree', '-z', '--full-name', revision, '--', `${RECORD_DIR}/`]));
    if (out === null) throw new AuditError('io', 'git could not list the Change Records');
    return new Map(out.split('\0').filter(Boolean).map((entry): [string, string] => {
        const tab = entry.indexOf('\t');
        return [entry.slice(tab + 1), entry.slice(0, tab).split(' ')[2]];
    }));
}

/** Las versiones que los commits de `range` dieron a cada registro. */
function recordsWritten(root: string, range: string): Map<string, Set<string>> {
    const out = runGit(root, plainGit(['log', '--full-history', '--format=', ...RAW, range, '--', `${RECORD_DIR}/`]));
    if (out === null) throw new AuditError('io', 'git could not list the Change Records');
    const written = new Map<string, Set<string>>();
    const fields = out.split('\0');
    // `:modoViejo modoNuevo objetoViejo objetoNuevo estado` y la ruta; entre commits puede quedar un salto de línea.
    for (let i = 0; i + 1 < fields.length; i += 1) {
        const change = /^\n*:\d{6} (\d{6}) [0-9a-f]+ ([0-9a-f]+) [A-Z]$/.exec(fields[i]);
        if (change === null || change[1] === '000000') continue;
        written.set(fields[i + 1], (written.get(fields[i + 1]) ?? new Set()).add(change[2]));
    }
    return written;
}

/** Si hay algo en el disco con ese nombre, sea lo que sea. */
function onDisk(root: string, file: string): boolean {
    try { fs.lstatSync(path.join(root, ...file.split('/'))); return true; } catch { return false; }
}

/** El objeto que Git haría de `file` tal como está en el disco; `null` si no está. */
function diskObject(root: string, file: string): string | null {
    if (!onDisk(root, file)) return null;
    // Un enlace o lo que no sea un archivo no es el registro entregado.
    return (isRegularFileInside(root, file) ? runGit(root, ['hash-object', '--', file])?.trim() : undefined) ?? 'not-a-file';
}

/** El criterio de pertenencia, con lo que hace falta para explicarlo. */
export interface Standings {
    (file: string): RecordStanding;
    /**
     * Si la rama tuvo en esa ruta una versión que la base también tuvo: es el mismo registro. Si no, a lo sumo
     * comparten el nombre.
     */
    held(file: string): boolean;
    /** Los registros entregados que la rama tuvo y ya no están. */
    removed(): string[];
}

/**
 * El único criterio de pertenencia de un registro a la entrega (diseño §6.3): con él se crea, se refresca, se escribe
 * la narrativa y se valida. Se juzga por ruta y contenido, contra el merge-base y la punta de la base de entrega.
 */
export function recordStandings(root: string, sealed: string | null, range: DeliveryRange): Standings {
    const cached = <T>(read: (revision: string) => T): ((revision: string) => T) => {
        const found = new Map<string, T>();
        return (revision) => {
            if (!found.has(revision)) found.set(revision, read(revision));
            return found.get(revision)!;
        };
    };
    const at = cached((revision) => recordsAt(root, revision));
    const written = cached((revisions) => recordsWritten(root, revisions));
    const since = (revision: string): string => (range.mergeBase === null ? revision : `${range.mergeBase}..${revision}`);
    // Una punta que ya contiene HEAD (el tronco) no tiene historia aparte con la que comparar. Se pregunta si decide algo.
    let separate: boolean | undefined;
    const ahead = (): boolean => (separate ??= range.tip !== null && !isAncestor(root, 'HEAD', range.tip));
    const atSeal = (file: string): boolean => sealed !== null && at(sealed).has(file);
    const held = (file: string): boolean => {
        const mine = range.tip === null ? undefined : written(since('HEAD')).get(file);
        return mine !== undefined && [...written(since(range.tip!)).get(file) ?? []].some((object) => mine.has(object));
    };
    const standing = (file: string): RecordStanding => {
        // En el tronco el merge-base es HEAD: ahí es historia solo lo que además ya estaba al sellar.
        if (range.mergeBase !== null && at(range.mergeBase).has(file)) return sealed === null || atSeal(file) || ahead() ? 'inherited' : 'own';
        const delivered = range.tip === null ? undefined : at(range.tip).get(file);
        if (delivered !== undefined && ahead()) {
            const disk = diskObject(root, file);
            // Quitarlo tampoco es llevarlo igual; uno que la rama nunca tuvo no está quitado.
            if (disk === null) return held(file) ? 'divergent' : 'delivered';
            const head = at('HEAD').get(file);
            return disk === delivered && (head === undefined || head === delivered) ? 'delivered' : 'divergent';
        }
        return range.mergeBase === null && atSeal(file) ? 'inherited' : 'own';
    };
    // Solo los que faltan en el disco se juzgan: los demás ya los ve quien mira lo que hay.
    const removed = (): string[] => (range.tip === null ? [] : [...at(range.tip).keys()]
        .filter((file) => isRecordPath(file) && !onDisk(root, file) && standing(file) === 'divergent').sort());
    return Object.assign(standing, { held, removed });
}

function authorized(
    root: string, approval: Approval, policy: PolicyReading, records: Set<string>, unreadable: (cause: string) => void, range: DeliveryRange,
): (change: Change) => string | null {
    const standingOf = recordStandings(root, approval.commit, range);
    const plan = approval.plan?.ref ?? null;
    const audit = `${AUDIT_DIR}/${approval.runId}.jsonl`;
    let written: string | null = null;
    let floor = 1;
    let blocked = false;
    try {
        written = writtenContent(checkoutAt(root), approval.runId);
        if (written !== null) floor = sealedLength(written, approval.commit);
    } catch (error) {
        // Sin lo escrito por el CLI no se descuenta nada; si solo no se pudo leer, se dice.
        const cause = unreadableCause(error);
        if (cause !== null) { blocked = true; unreadable(cause); }
    }
    return (change) => {
        // Lo que no se lee no se puede dar por bueno: se rechaza con su propio motivo.
        if (change.file === audit && (change.newMode === UNREADABLE || blocked)) return 'audit-unreadable';
        // Ni borrados, ni cambios de modo, ni enlaces o submódulos: solo archivos corrientes.
        const regular = change.newMode === '100644' || change.newMode === '100755';
        if (!regular || (change.oldMode === '000000' ? change.newMode !== '100644' : change.oldMode !== change.newMode)) return 'forbidden-change';
        if (change.file === plan) return planProblem(root, approval, change);
        if (change.file === audit) {
            if (change.source !== null) return written !== null && isRecordCopy(root, change, written, floor) ? null : 'audit-foreign';
            const current = versionOf(root, change);
            // Vacío y sin versionar no aporta nada: es un registro perdido, que la retro avisa.
            const lost = current === '' && change.oldMode === '000000';
            return lost || (current !== null && written !== null && written.startsWith(current)) ? null : 'audit-foreign';
        }
        const standing = RECORD.test(change.file) ? standingOf(change.file) : null;
        if (standing === 'own') {
            records.add(change.file);
            return records.size > 1 ? 'second-change-record' : null;
        }
        // Lo que la rama lleva igual que la base lo entregó no es un cambio suyo.
        if (standing === 'delivered') return null;
        if (policy.state === 'approved' && (writableBy(policy, 'docs').includes(change.file) || writableBy(policy, 'retro').includes(change.file))) return null;
        return 'technical-change';
    };
}

/** Lo que hace de lo que hay en el checkout otro candidato: el registro de la ejecución y el Change Record no lo hacen. */
const MOVES_CANDIDATE = ['technical-change', 'forbidden-change', 'plan-changed'];

/**
 * Lo que el disco tiene de distinto del sello, según Git: compara por stat y solo lo que señala se lee y se
 * coteja con lo sellado. Lo que a Git se le oculte no se ve aquí, y eso deja el sello puesto.
 */
function diskMoved(root: string, commit: string, manifest: WorktreeManifest, moved: (changes: Change[]) => boolean): boolean {
    const tracked = runGit(root, plainGit(['diff', ...RAW, commit]));
    const untracked = runGit(root, plainGit(['ls-files', '-z', '--full-name', '--others', '--exclude-standard']));
    if (tracked === null || untracked === null) return false;
    const known = new Set(manifest.untracked);
    const directories = manifest.untracked.filter((entry) => entry.endsWith('/'));
    const fresh = untracked.split('\0').filter((file) => file !== '' && !known.has(file) && !directories.some((directory) => file.startsWith(directory)))
        .map((file): Change => ({ file, oldMode: '000000', newMode: '100644', source: null }));
    const listings: Listings = new Map();
    return [...rawChanges(tracked, null), ...fresh].some((change) => {
        if (isRuntimeState(change.file)) return false;
        try {
            const now = diskState(root, change.file, listings);
            const then = Object.prototype.hasOwnProperty.call(manifest.files, change.file) ? manifest.files[change.file] : undefined;
            if (now === null ? then === undefined : then === `${now.mode} ${now.digest}`) return false;
            return moved([change.oldMode === '000000' && now !== null ? { ...change, newMode: now.mode } : change]);
        } catch {
            return false;
        }
    });
}

/**
 * Si el checkout sigue siendo el candidato que se selló: desde el commit sellado no ocurrió nada técnico.
 * HEAD tiene que contener ese commit; quien pregunta ya lo sabe. Corre tras cada edición: no lee el árbol
 * entero, como sí hace la entrega. Si Git no puede responder, se da por el mismo (ante la duda no se lanza
 * nada). Lanza si el manifiesto del sello no se puede leer: no hay con qué probarlo.
 */
export function keepsCandidate(root: string, approval: Approval, base: string | null): boolean {
    const manifest = readWorktree(root, approval);
    if (manifest === null) throw new AuditError('invalid-state', 'the sealed worktree manifest is missing or altered');
    // Solo se pregunta qué mueve el candidato: la punta de la base no lo cambia.
    const judge = authorized(root, approval, policyAt(root, approval.commit), new Set(), () => undefined, { mergeBase: base, tip: null });
    const moved = (changes: Change[]): boolean => changes.some((change) => MOVES_CANDIDATE.includes(judge(change) ?? ''));
    // De lo más barato a lo que cuesta una pregunta por commit: el neto confirmado, el disco y cada commit.
    const net = runGit(root, plainGit(['diff', ...RAW, approval.commit, 'HEAD']));
    if (net !== null && moved(rawChanges(net, 'HEAD'))) return false;
    if (diskMoved(root, approval.commit, manifest, moved)) return false;
    const since = committedSince(root, approval);
    return since === null || (since.reasons.length === 0 && !moved(since.changes));
}

/** Por qué no se admitiría `file` como registro de la rama, con las rutas que lo causan. */
export interface RecordRefusal {
    reason: 'seal-lost' | 'git-unavailable' | 'technical-change' | 'second-change-record' | 'delivered-record-changed';
    paths: string[];
    /** Con `delivered-record-changed`: si son registros que la rama tuvo, y no propios que solo comparten nombre. */
    held?: boolean;
}

/** Los registros que hay en el disco, vengan del sello que vengan. */
function recordsOnDisk(root: string): string[] {
    const directory = path.join(root, ...RECORD_DIR.split('/'));
    const names = fs.existsSync(directory) ? fs.readdirSync(directory) : [];
    return names.map((name) => `${RECORD_DIR}/${name}`).filter(isRecordPath);
}

/**
 * Antes de escribir `file`: un registro que la base ya tiene es un cambio técnico, uno entregado que la rama lleva
 * distinto lo rechazaría `change validate`, y junto a otro cambiado desde el sello la entrega lo daría por el segundo.
 * Crear uno nuevo mira además los propios que la rama ya lleva de sellos anteriores: la entrega no los cuenta, pero
 * `change validate` sí. Refrescar uno existente no añade ninguno.
 */
export function recordRefusal(cwd: string, runId: string, file: string, range: DeliveryRange): RecordRefusal | null {
    const root = checkoutAt(cwd).root.path;
    const approval = readApproval(root, runId);
    const manifest = approval === null ? null : readWorktree(root, approval);
    if (approval === null || manifest === null) return { reason: 'seal-lost', paths: [] };
    const standingOf = recordStandings(root, approval.commit, range);
    const own = (other: string): boolean => RECORD.test(other) && standingOf(other) === 'own';
    const changedRecords = (files: readonly string[]): RecordRefusal => {
        const unheld = files.filter((other) => !standingOf.held(other));
        return { reason: 'delivered-record-changed', paths: (unheld.length > 0 ? unheld : [...files]).sort(), held: unheld.length === 0 };
    };
    if (standingOf(file) === 'divergent') return changedRecords([file]);
    if (!own(file)) return { reason: 'technical-change', paths: [file] };
    const since = changesSince(root, approval, manifest, `${AUDIT_DIR}/${runId}.jsonl`);
    if (since === null) return { reason: 'git-unavailable', paths: [] };
    const present = recordsOnDisk(root);
    const divergent = [...new Set([...present.filter((other) => standingOf(other) === 'divergent'), ...standingOf.removed()])];
    if (divergent.length > 0) return changedRecords(divergent);
    const carried = fs.existsSync(path.join(root, ...file.split('/'))) ? [] : present.filter(own);
    const changed = since.changes.map((change) => change.file).filter(own);
    const others = [...new Set([...changed, ...carried])].filter((other) => other !== file);
    return others.length === 0 ? null : { reason: 'second-change-record', paths: others.sort() };
}

/** La prueba de sensores que el sello consumió sigue siendo la que era. */
function sensorEvidence(root: string, approval: Approval): string | null {
    if (approval.sensors.level === 'certified') {
        const read = readReceipt(root, approval.commit);
        return read.ok && read.receipt.overall === 'pass' && read.receipt.digest === approval.sensors.receiptDigest ? null : 'sensors-receipt-changed';
    }
    const manifest = readBounded(path.join(root, '.awm', 'sensors.json'), MAX_FILE_BYTES);
    return manifest !== null && `sha256:${sha256(toLf(manifest).toString('utf8'))}` === approval.sensors.manifestDigest ? null : 'sensors-policy-changed';
}

/**
 * Que el registro no haya perdido líneas y, para entregar (`committed`), que HEAD lo lleve entero
 * (diseño §6.4). Un registro ausente o vacío solo se avisa; sin custodia no se da por completo.
 */
function recordProblem(root: string, runId: string, committed: boolean, unreadable: (cause: string) => void): string | null {
    let copy: AuditCopy | null;
    try {
        copy = auditCopy(checkoutAt(root), runId);
    } catch (error) {
        const cause = unreadableCause(error);
        if (committed && cause !== null) { unreadable(cause); return 'audit-unreadable'; }
        copy = committed ? 'incomplete' : null;
    }
    if (copy === 'incomplete') return 'audit-incomplete';
    return committed && copy === 'uncommitted' ? 'audit-uncommitted' : null;
}

/** Abandonada es terminal aunque su checkout y su sello reaparezcan. Sin custodia legible lo juzga lo que sigue. */
function isAbandoned(root: string, runId: string): boolean {
    try { return readOwner(runDir(checkoutAt(root), runId), runId)?.abandoned !== undefined; } catch { return false; }
}

/**
 * `committed` es la comprobación de entrega: además, el registro completo tiene que estar confirmado.
 * `range` es la base de entrega cuando quien pregunta ya la fijó.
 */
export function verifyDelivery(cwd: string, runId: string, options: { committed?: boolean; range?: DeliveryRange } = {}): Delivery {
    const root = checkoutAt(cwd).root.path;
    let phase: string | null = null;
    // Una ejecución cerrada no se reabre: su paso siguiente es otra.
    const refused = (...reasons: string[]): Delivery => ({
        approved: false, canDeliver: false, level: null, commit: null, reasons,
        details: detailsFor(reasons, new Map(), runId, phase === 'closed'), launchSensors: false,
    });
    let approval: Approval | null = null;
    let unreadable: string | null = null;
    const noteUnreadable = (cause: string): void => { unreadable = cause; };
    if (isAbandoned(root, runId)) return refused('run-abandoned');
    try {
        phase = readPhaseName(root, runId);
        approval = readApproval(root, runId);
    } catch {
        return refused('seal-lost');
    }
    if (approval === null) return refused(phase === null || phase === 'active' ? 'not-sealed' : 'seal-lost');
    if (phase !== 'sealed' && phase !== 'closed') return refused('seal-incomplete');
    if (!agreesWithSeal(root, approval)) return refused('plan-changed');
    if (approval.rootDigest !== rootDigest(root)) return refused('seal-foreign-checkout');
    const manifest = readWorktree(root, approval);
    if (manifest === null) return refused('seal-lost');

    const reasons = new Set<string>();
    const paths: ReasonPaths = new Map();
    const add = (reason: string, ...files: string[]): void => { reasons.add(reason); notePaths(paths, reason, ...files); };
    const head = headSha(root);
    if (head === null || !isAncestor(root, approval.commit, head)) reasons.add('history-rewritten');
    else {
        const policy = policyAt(root, approval.commit);
        if ((policy.state === 'approved' ? policy.digest : null) !== approval.policyDigest) add('policy-changed', POLICY_PATH);
        const since = changesSince(root, approval, manifest, `${AUDIT_DIR}/${runId}.jsonl`);
        if (since === null) reasons.add('git-unavailable');
        else {
            since.reasons.forEach((reason) => reasons.add(reason));
            const records = new Set<string>();
            const judge = authorized(root, approval, policy, records, noteUnreadable, options.range ?? defaultRange(root));
            for (const change of since.changes) {
                const reason = judge(change);
                if (reason !== null) add(reason, change.file);
            }
            if (reasons.has('second-change-record')) add('second-change-record', ...records);
            // El plan se mira además en el disco: quitar la marca lo devuelve al estado sellado.
            if (approval.plan !== null && !approval.plan.bundleDigest) {
                const reason = planProblem(root, approval, { file: approval.plan.ref, oldMode: '100644', newMode: '100644', source: null });
                if (reason !== null) add(reason, approval.plan.ref);
            }
        }
    }
    // Aparte de lo que ya se le haya reprochado: restaurar el registro a un commit anterior no deja cambio que juzgar.
    const audit = `${AUDIT_DIR}/${runId}.jsonl`;
    if (![...paths.values()].some((files) => files.has(audit))) {
        const problem = recordProblem(root, runId, options.committed === true, noteUnreadable);
        if (problem !== null) add(problem, audit);
    }
    // La pareja se exige hasta el cierre: actualizar después no invalida lo ya cerrado (diseño §7).
    const suspended = phase === 'closed' ? null : suspension(root, runId);
    if (suspended !== null) reasons.add('protocol-pair-mismatch');
    const sensors = sensorEvidence(root, approval);
    if (sensors !== null) add(sensors, sensors === 'sensors-receipt-changed' ? `.awm/sensors/runs/${approval.commit}.json` : '.awm/sensors.json');
    const sorted = [...reasons].sort();
    return {
        approved: true, canDeliver: sorted.length === 0, level: approval.level, commit: approval.commit, reasons: sorted,
        details: detailsFor(sorted, paths, runId, phase === 'closed').map((detail) => {
            const cause = detail.reason === 'protocol-pair-mismatch' ? suspended : detail.reason === 'audit-unreadable' ? unreadable : null;
            return cause === null ? detail : { ...detail, next: `${detail.next}: ${cause}` };
        }),
        launchSensors: false,
    };
}
