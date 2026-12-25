// cli/src/core/evidence/finish.ts
//
// El cierre de la ejecución sellada (diseño §6.3 y §6.4): el último hecho en la auditoría y el paso a
// `closed`; qué ciclo gobierna el Change Record de una rama; y la única escritura que admite ese
// registro. Nada aquí ejecuta sensores, pruebas ni contenido.
import fs from 'fs';
import path from 'path';
import { isDeepStrictEqual } from 'util';
import { appendRunEvents, closeRun } from '../audit/binding';
import { checkoutAt, runDir } from '../audit/custody';
import { operationOf } from '../audit/events';
import { readOwner, samePlace } from '../audit/owner';
import { boundRunsAt } from '../audit/read';
import { AUDIT_DIR, AuditError, isRunId } from '../audit/schema';
import { changedFiles, currentBranch, isAncestor, runGit } from '../changes/git';
import { loadFrontmatter, RECORD_FILE_RE, splitRecord } from '../changes/parse';
import { isRegularFileInside } from '../changes/fs-safe';
import { readRecord, replaceRecord, unchangedSince } from '../changes/record-io';
import { isObj } from '../changes/text-safety';
import { BODY_HEADINGS, MAX_RECORD_BYTES, RECORD_DIR, type ChangeRecord, type Diagnostic } from '../changes/types';
import { validateRecordShape } from '../changes/validate-shape';
import { detectBranch } from '../ledger/store';
import { probeAudit } from '../ledger/retro';
import { sealLocked } from './approval';
import { readApproval, readPhaseName, rootDigest, type Approval, type SealLevel } from './approval-record';
import { branchRecord, forkPoint, verifyDelivery } from './delivery';
import { parsePatch, type PostQaOutcome } from './post-qa';
import { pinnedPair } from './protocol';
import { detailsFor, type ReasonDetail } from './reasons';
import { readRetroRecord, writeRetroRecord, type AuditWarning } from './store';
import { bytesDigest } from './write-policy';

export const DELIVERY_DECISIONS = ['merged', 'pull-request', 'kept', 'discarded', 'unknown'] as const;
export type DeliveryDecision = (typeof DELIVERY_DECISIONS)[number];

const auditPath = (runId: string): string => `${AUDIT_DIR}/${runId}.jsonl`;

/** El único aviso de auditoría que lleva el registro del cambio (PRO-02). */
export const auditNotice = (runId: string): string => `AWM: the execution record ${auditPath(runId)} was missing, empty or unavailable during this cycle.`;

/** Lo que guardaron la retro y el cierre, más lo que el archivo muestra ahora. */
function cycleWarnings(root: string, runId: string): AuditWarning[] {
    const now = probeAudit(root, runId);
    return [...new Set([...(readRetroRecord(root, runId)?.warnings ?? []), ...(now === null ? [] : [now])])];
}

// ---------------------------------------------------------------------------
// Cierre

export type CloseOutcome =
    | { status: 'applied'; phase: 'closed'; level: SealLevel; commit: string; overall: 'pass' | 'not_certified'; audit: string | null; warnings: AuditWarning[]; next: string }
    | { status: 'rejected'; reasons: string[]; details: ReasonDetail[] };

/** El último hecho observable. Un registro que no se puede escribir se avisa; no se recrea. */
function appendClose(root: string, runId: string, seal: string, decision: DeliveryDecision): AuditWarning | null {
    const unusable = probeAudit(root, runId);
    if (unusable !== null) return unusable;
    try {
        appendRunEvents(root, runId, 'cli', [{ type: 'run.close', operationId: operationOf('cycle-close', seal), data: { decision } }]);
        return null;
    } catch (error) {
        // El mismo cierre ya anotado con otra decisión: un corte anterior lo dejó escrito.
        return error instanceof AuditError && error.code === 'event-conflict' ? null : 'audit-unavailable';
    }
}

/**
 * Termina la captura y cierra la ejecución, solo si lo sellado sigue siendo entregable. Repetirlo
 * completa un cierre a medias sin añadir hechos.
 */
export function finishClose(cwd: string, runId: string, options: { decision?: string } = {}): CloseOutcome {
    const decision = (options.decision ?? 'unknown') as DeliveryDecision;
    if (!DELIVERY_DECISIONS.includes(decision)) throw new AuditError('invalid-event', `--delivery must be one of ${DELIVERY_DECISIONS.join(', ')}`);
    const root = checkoutAt(cwd).root.path;
    // Sobre una ejecución ya cerrada comprueba la entrega confirmada: es lo único que la mira en una limitada.
    const repeated = readPhaseName(root, runId) === 'closed';
    const delivery = verifyDelivery(cwd, runId, { committed: repeated });
    if (!delivery.canDeliver) return { status: 'rejected', reasons: delivery.reasons, details: delivery.details };
    const level = delivery.level!;
    return sealLocked(root, runId, (): CloseOutcome => {
        let warnings = cycleWarnings(root, runId);
        if (readPhaseName(root, runId) !== 'closed') {
            const seal = readApproval(root, runId)!.digest;
            const failed = appendClose(root, runId, seal, decision);
            if (failed !== null && !warnings.includes(failed)) warnings = [...warnings, failed];
            const prior = readRetroRecord(root, runId);
            writeRetroRecord(root, runId, {
                seal, branch: prior?.branch ?? detectBranch(root), warnings, complete: prior?.seal === seal && prior.complete,
            });
        }
        closeRun(root, runId);
        const audit = probeAudit(root, runId) === null ? auditPath(runId) : null;
        const commit = audit === null || repeated ? '' : `commit the run record with \`git add -f -- ${audit}\` and \`git commit\`, then `;
        const check = repeated ? '' : `check the delivery with \`awm cycle finish --run ${runId} --phase close\`, then `;
        const next = level === 'certified' ? `${commit}create the Change Record with \`awm change new <slug>\``
            : `${commit}${check}deliver without a Change Record: a not_certified cycle has no certified record`;
        return {
            status: 'applied', phase: 'closed', level, commit: delivery.commit!, overall: level === 'certified' ? 'pass' : 'not_certified',
            audit, warnings, next,
        };
    });
}

// ---------------------------------------------------------------------------
// El ciclo de una rama

export type BranchCycle =
    | { kind: 'none' }
    | { kind: 'unsealed'; runId: string }
    | { kind: 'lost'; runId: string; closed: boolean }
    | { kind: 'rewritten'; runId: string; approval: Approval; closed: boolean; unrecorded: boolean }
    | { kind: 'sealed'; runId: string; approval: Approval; closed: boolean };

/** El commit pertenece a `mergeBase..head` (el propio merge-base cuenta: una corrida se abre sobre él). */
const openedInRange = (root: string, base: string, mergeBase: string, head: string): boolean => (
    isAncestor(root, mergeBase, base) && isAncestor(root, base, head));

/** Los commits por los que pasó la rama desde que existe: borrada y vuelta a crear, empieza de nuevo. */
const branchTips = (root: string, branch: string): string[] => (
    runGit(root, ['log', '-g', '--format=%H', `refs/heads/${branch}`, '--'])?.split('\n').filter(Boolean) ?? []);

/**
 * La corrida sigue siendo de esta rama. Abierta o vinculada dentro de `mergeBase..head` lo es sin más.
 * Si la base avanzó por debajo (merge o rebase), lo es mientras su registro no esté en la base, la
 * nombre la rama actual y esta encarnación de la rama haya pasado por el commit donde se vinculó (una
 * rama puede cortarse después de abrir). Sin reflog no se descarta.
 */
function stillOnBranch(
    root: string, runId: string, owner: { branch: string | null; base: string; boundAt?: string }, mergeBase: string, head: string,
): boolean {
    const at = owner.boundAt ?? owner.base;
    if (openedInRange(root, owner.base, mergeBase, head) || openedInRange(root, at, mergeBase, head)) return true;
    if (runGit(root, ['cat-file', '-e', `${mergeBase}:${auditPath(runId)}`]) !== null) return false;
    const own = (): boolean => isAncestor(root, at, head) && !isAncestor(root, at, mergeBase);
    const branch = currentBranch(root);
    // Sin nombre que comparar solo se reconoce un commit propio de la rama.
    if (owner.branch === null || branch === null) return own();
    if (owner.branch !== branch) return false;
    const tips = branchTips(root, branch);
    return tips.length === 0 || tips.includes(at) || own();
}

/** La corrida custodiada por este checkout y su rama cuyo sello o estado no se puede leer. */
function ownsBroken(root: string, runId: string, mergeBase: string, head: string): boolean {
    try {
        const checkout = checkoutAt(root);
        const owner = readOwner(runDir(checkout, runId), runId);
        return owner !== null && owner !== undefined && samePlace(owner.root, checkout.root)
            && (owner.branch === null || owner.branch === currentBranch(root)) && stillOnBranch(root, runId, owner, mergeBase, head);
    } catch {
        return false;
    }
}

/**
 * El commit sellado ya no está en la historia, pero el trabajo de la ejecución sigue en esta rama:
 * sigue abierta aquí, o la rama añade su registro. Tras fundirlo en la base ya no la retiene.
 */
function carriedWithoutItsCommit(root: string, runId: string, mergeBase: string, head: string): boolean {
    const present = (commit: string): boolean => runGit(root, ['cat-file', '-e', `${commit}:${auditPath(runId)}`]) !== null;
    return boundRunsAt(root).some((run) => run.runId === runId) || (present(head) && !present(mergeBase));
}

/**
 * Cerrada en esta rama sin que ninguna referencia contenga su registro: nada prueba que se entregó,
 * así que perder el commit sellado no la suelta. Una ejecución sin rama no retiene a ninguna.
 */
function closedUnrecorded(root: string, runId: string): boolean {
    try {
        const checkout = checkoutAt(root);
        const owner = readOwner(runDir(checkout, runId), runId);
        if (!owner || !samePlace(owner.root, checkout.root) || owner.branch === null || owner.branch !== currentBranch(root)) return false;
    } catch {
        return false;
    }
    const recorded = runGit(root, ['log', '--all', '-1', '--format=%H', '--', `:(literal)${auditPath(runId)}`]);
    return recorded === null || recorded.trim() === '';
}

/** `false` si ni el estado se puede leer: se ofrece reabrir, y la negativa de `reopen` dirá lo demás. */
function isClosed(root: string, runId: string): boolean {
    try { return readPhaseName(root, runId) === 'closed'; } catch { return false; }
}

/**
 * Qué ejecución gobierna la entrega de la rama `mergeBase..head` en este checkout: la sellada más
 * reciente cuyo commit está en el rango; si no, una cuyo commit sellado se perdió de la historia o
 * con el sello perdido; si no, una abierta bajo el protocolo y aún sin sellar. Sin estado local no hay ninguna (límite local de §6.4).
 */
export function branchCycle(checkout: string, mergeBase: string, head: string): BranchCycle {
    // La ruta con la que se selló: Git puede escribir la misma carpeta de otra forma.
    const root = checkoutAt(checkout).root.path;
    const cycles = path.join(root, '.awm', 'evidence', 'cycles');
    const names = fs.existsSync(cycles) ? fs.readdirSync(cycles).filter(isRunId).sort() : [];
    const sealed: Array<{ runId: string; approval: Approval; closed: boolean }> = [];
    let lost: { runId: string; closed: boolean } | null = null;
    let rewritten: { runId: string; approval: Approval; closed: boolean; unrecorded: boolean } | null = null;
    for (const runId of names) {
        try {
            const phase = readPhaseName(root, runId);
            const approval = readApproval(root, runId);
            if (approval === null) {
                if ((phase === 'sealed' || phase === 'closed') && ownsBroken(root, runId, mergeBase, head)) lost = { runId, closed: phase === 'closed' };
                continue;
            }
            if (approval.rootDigest !== rootDigest(root)) continue;
            const found = { runId, approval, closed: phase === 'closed' };
            if (!isAncestor(root, approval.commit, head)) {
                if (carriedWithoutItsCommit(root, runId, mergeBase, head)) rewritten = { ...found, unrecorded: false };
                else if (found.closed && closedUnrecorded(root, runId)) rewritten = { ...found, unrecorded: true };
            } else if (!isAncestor(root, approval.commit, mergeBase)) sealed.push(found);
        } catch {
            if (ownsBroken(root, runId, mergeBase, head)) lost = { runId, closed: isClosed(root, runId) };
        }
    }
    const newest = sealed.sort((left, right) => left.approval.sealedAt.localeCompare(right.approval.sealedAt)).at(-1);
    if (newest !== undefined) return { kind: 'sealed', ...newest };
    if (rewritten !== null) return { kind: 'rewritten', ...rewritten };
    if (lost !== null) return { kind: 'lost', ...lost };
    const open = boundRunsAt(root).find((run) => pinnedPair(root, run.runId) !== null && stillOnBranch(root, run.runId, run, mergeBase, head));
    return open === undefined ? { kind: 'none' } : { kind: 'unsealed', runId: open.runId };
}

export type Closure =
    | { ok: true; runId: string; verified: string; notices: string[] }
    | { ok: false; code: string; message: string; remedy: string };

/** Lo que el Change Record de la rama puede certificar; `null` sin ejecución bajo el protocolo. */
export function branchClosure(root: string, mergeBase: string, head: string): Closure | null {
    const cycle = branchCycle(root, mergeBase, head);
    if (cycle.kind === 'none') return null;
    const { runId } = cycle;
    const close = `\`awm cycle finish --run ${runId} --phase close\``;
    const refused = (code: string, message: string, remedy: string): Closure => ({ ok: false, code, message, remedy });
    if (cycle.kind === 'unsealed') {
        return refused('cycle-not-sealed', `run ${runId} of this branch is not sealed`,
            `complete its QA, seal it with \`awm cycle seal --run ${runId}\` and close it with ${close}`);
    }
    if (cycle.kind === 'lost') {
        const [{ next }] = detailsFor(['seal-lost'], new Map(), runId, cycle.closed);
        return refused('seal-lost', `the seal of run ${runId} is lost or unreadable`, next!);
    }
    if (cycle.kind === 'rewritten') {
        return refused('history-rewritten', `the commit run ${runId} sealed (${cycle.approval.commit.slice(0, 12)}) is no longer part of this branch`,
            cycle.closed ? `open a new run with \`awm cycle open --flow <id>\` and take the change through QA again${cycle.unrecorded
                ? `; if this branch no longer carries that work (a reused branch name), delete \`.awm/evidence/cycles/${runId}\`` : ''}`
                : `run \`awm cycle reopen --run ${runId}\` to return to execution and QA`);
    }
    if (!cycle.closed) return refused('cycle-not-closed', `run ${runId} is not closed`, `run ${close}, commit the run record, then try again`);
    const delivery = verifyDelivery(root, runId, { committed: true, base: mergeBase });
    if (!delivery.canDeliver) {
        const found = delivery.details.map((d) => (d.paths.length === 0 ? d.reason : `${d.reason} (${d.paths.join(', ')})`)).join('; ');
        return refused('cycle-not-deliverable', `${found} [run ${runId}]`, delivery.details.map((d) => d.next).filter(Boolean).join('; '));
    }
    if (cycle.approval.level === 'limited') {
        return refused('not-certified', `run ${runId} was sealed with the limitation not_certified, so there is no certified record`,
            'deliver without a Change Record; do not add Change-Record: none, which would hide the limitation');
    }
    return { ok: true, runId, verified: cycle.approval.commit, notices: cycleWarnings(root, runId).length === 0 ? [] : [auditNotice(runId)] };
}

/** Las rutas de `from..to` fuera del directorio de registros, o `null` si Git no puede decirlo. */
function outsideRecords(root: string, from: string, to: string): string[] | null {
    return changedFiles(root, from, to)?.filter((file) => !file.startsWith(`${RECORD_DIR}/`)) ?? null;
}

/**
 * Lo que un registro de un ciclo cerrado debe cumplir además de su forma (diseño §6.4): verifica el
 * commit sellado, entra solo en un commit, nada cambia después y lleva el aviso una vez. La entrega
 * sellada ya la juzgó `branchClosure`.
 */
export function closedRecordProblems(
    root: string, rel: string, record: ChangeRecord, closure: Closure & { ok: true }, mergeBase: string, head: string,
): Diagnostic[] {
    const out: Diagnostic[] = [];
    const listed = (files: string[]): string => files.slice(0, 20).join(', ');
    if (record.verification.commit !== closure.verified) {
        out.push({
            code: 'verification-not-sealed-commit', field: 'verification.commit',
            message: `${record.verification.commit.slice(0, 12)} is not the commit run ${closure.runId} sealed (${closure.verified.slice(0, 12)}); run \`awm change new <slug> --refresh\``,
        });
    }
    const added = runGit(root, ['log', '-1', '--format=%H', `${mergeBase}..${head}`, '--', `:(literal)${rel}`])?.trim();
    if (added === undefined) out.push({ code: 'git-failed', message: `git could not find the commit of ${rel}` });
    else if (added !== '') {
        const parent = runGit(root, ['rev-parse', '--verify', `${added}^`])?.trim();
        const carried = parent === undefined ? null : outsideRecords(root, parent, added);
        const later = outsideRecords(root, added, head);
        if (carried === null || later === null) out.push({ code: 'git-failed', message: `git could not list the files around the commit of ${rel}` });
        else {
            if (carried.length > 0) out.push({ code: 'record-commit-not-exclusive', message: `the commit of the record also changes ${listed(carried)}; commit the record alone` });
            if (later.length > 0) out.push({ code: 'changes-after-record', message: `${listed(later)} changed after the record; prepare it again with \`awm change new <slug> --refresh\`` });
        }
    }
    const [notice] = closure.notices;
    if (notice !== undefined && record.risks.filter((risk) => risk === notice).length !== 1) {
        out.push({ code: 'audit-notice', field: 'risks', message: `risks must hold exactly once: ${notice}` });
    }
    return out;
}

// ---------------------------------------------------------------------------
// La narrativa del registro

/** Lo único del encabezado que escribe el rol de cierre; identidad, procedencia y derivados no. */
const NARRATIVE: readonly string[] = ['title', 'summary_short', 'manual_validation', 'risks', 'rollback'];

interface Parsed { front: Record<string, unknown>; body: string }

function parsed(text: string): Parsed | null {
    const split = splitRecord(text);
    if (!split.ok) return null;
    const loaded = loadFrontmatter(split.frontmatterText);
    return loaded.ok && isObj(loaded.value) ? { front: loaded.value as Record<string, unknown>, body: split.body } : null;
}

/** Qué protege el patch: las claves que no son narrativa y todo cuerpo fuera de las cuatro secciones. */
function touched(before: Parsed, after: Parsed): string[] {
    const keys = [...new Set([...Object.keys(before.front), ...Object.keys(after.front)])]
        .filter((key) => !NARRATIVE.includes(key) && !isDeepStrictEqual(before.front[key], after.front[key]));
    const lines = after.body.split('\n').map((line) => line.trimEnd());
    const first = lines.findIndex((line) => line.startsWith('## '));
    const headings = lines.filter((line) => line.startsWith('## '));
    const sections = isDeepStrictEqual(headings, [...BODY_HEADINGS]) && lines.slice(0, Math.max(first, 0)).every((line) => line === '');
    return [...keys, ...(sections ? [] : ['body'])];
}

/** `cycle apply --phase record`: sustituye la narrativa del único Change Record nuevo de un ciclo certificado y cerrado. */
export function applyRecord(cwd: string, runId: string, raw: unknown): PostQaOutcome {
    const patch = parsePatch(raw);
    const rejected = (reason: string, paths: string[] = [], more?: string): PostQaOutcome => {
        const [detail] = detailsFor([reason], new Map([[reason, new Set(paths)]]), runId);
        return { status: 'rejected', reasons: [reason], details: [more === undefined ? detail : { ...detail, next: `${detail.next}: ${more}` }] };
    };
    const delivery = verifyDelivery(cwd, runId);
    if (!delivery.approved) return { status: 'rejected', reasons: delivery.reasons, details: delivery.details };
    if (delivery.level === 'limited') return rejected('not-certified', [patch.path]);
    const root = checkoutAt(cwd).root.path;
    if (readPhaseName(root, runId) !== 'closed') return rejected('cycle-not-closed', [patch.path]);
    const committed = verifyDelivery(cwd, runId, { committed: true });
    if (!committed.canDeliver) return { status: 'rejected', reasons: committed.reasons, details: committed.details };

    const name = path.posix.basename(patch.path);
    if (patch.path !== `${RECORD_DIR}/${name}` || !RECORD_FILE_RE.test(name) || !isRegularFileInside(root, patch.path)
        || !branchRecord(root, delivery.commit!, forkPoint(root), patch.path)) return rejected('record-not-authorized', [patch.path]);
    const target = path.join(root, ...patch.path.split('/'));
    const current = readRecord(target, name);
    if (!current.ok || bytesDigest(Buffer.from(current.text, 'utf8')) !== patch.priorDigest) return rejected('record-changed', [patch.path]);
    if (Buffer.byteLength(patch.content, 'utf8') > MAX_RECORD_BYTES) return rejected('record-invalid', [patch.path], 'record-too-large');
    const before = parsed(current.text);
    const after = parsed(patch.content);
    if (before === null || after === null) return rejected('record-invalid', [patch.path], 'unreadable frontmatter');
    const protectedParts = touched(before, after);
    if (protectedParts.length > 0) return rejected('record-protected-field', [patch.path], protectedParts.join(', '));
    const problems = validateRecordShape(name, patch.content, { root }).diagnostics.filter((d) => d.code !== 'pending-content');
    if (problems.length > 0) return rejected('record-invalid', [patch.path], [...new Set(problems.map((d) => d.code))].join(', '));
    const risks = after.front.risks;
    if (cycleWarnings(root, runId).length > 0 && (!Array.isArray(risks) || risks.filter((risk) => risk === auditNotice(runId)).length !== 1)) {
        return rejected('audit-notice', [patch.path], auditNotice(runId));
    }
    if (!unchangedSince(target, current.snapshot)) return rejected('record-changed', [patch.path]);
    const written = replaceRecord(target, patch.content);
    if (!written.ok) throw new AuditError('io', `the record could not be written (${written.code})`);
    return { status: 'applied', path: patch.path };
}
