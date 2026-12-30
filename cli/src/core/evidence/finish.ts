// cli/src/core/evidence/finish.ts
//
// El cierre de la ejecución sellada (diseño §6.3 y §6.4): el último hecho en la auditoría y el paso a
// `closed`; qué ciclo gobierna el Change Record de una rama; y la única escritura que admite ese
// registro. Nada aquí ejecuta sensores, pruebas ni contenido.
import fs from 'fs';
import path from 'path';
import { isDeepStrictEqual } from 'util';
import { appendRunEvents, closeRun } from '../audit/binding';
import { checkoutAt, cyclesDir, runDir } from '../audit/custody';
import { operationOf } from '../audit/events';
import { neverBound, readOwner, samePlace, type Checkout, type Owner } from '../audit/owner';
import { AUDIT_DIR, AuditError, isRunId } from '../audit/schema';
import { changedFiles, commitSha, currentBranch, headSha, isAncestor, isSafeRef, mergeBase as mergeBaseWith, runGit } from '../changes/git';
import { deriveFields } from '../changes/derive';
import { deliveryBase, resolveRange } from '../changes/range';
import { loadFrontmatter, RECORD_FILE_RE, splitRecord } from '../changes/parse';
import { isRegularFileInside } from '../changes/fs-safe';
import { readRecord, replaceRecord, unchangedSince } from '../changes/record-io';
import { esc, isObj } from '../changes/text-safety';
import { BODY_HEADINGS, DERIVED_KEYS, MAX_RECORD_BYTES, RECORD_DIR, type ChangeRecord, type Diagnostic } from '../changes/types';
import { validateRecordShape } from '../changes/validate-shape';
import { detectBranch } from '../ledger/store';
import { probeAudit } from '../ledger/retro';
import { externalCompleted } from './external-progress';
import { sealLocked } from './approval';
import { readApproval, readPhaseName, type Approval, type SealLevel } from './approval-record';
import { recordStandings, verifyDelivery, type DeliveryRange } from './delivery';
import { parsePatch, type PostQaOutcome } from './post-qa';
import { unreadableRegistry } from './protocol';
import { detailsFor, type ReasonDetail } from './reasons';
import { readRetroRecord, writeRetroRecord, type AuditWarning } from './store';
import { bytesDigest } from './write-policy';

export const DELIVERY_DECISIONS = ['merged', 'pull-request', 'kept', 'discarded', 'unknown'] as const;
export type DeliveryDecision = (typeof DELIVERY_DECISIONS)[number];

const auditPath = (runId: string): string => `${AUDIT_DIR}/${runId}.jsonl`;

/** El único aviso de auditoría que lleva el registro del cambio (PRO-02). */
const DECLARED_NOTICE = 'AWM: review outcome declared by the controller. Native reviewer provenance was not verified.';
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
        const approval = readApproval(root, runId)!;
        if (approval.plan?.bundleDigest && !externalCompleted(root, approval).includes('retro')) {
            return { status: 'rejected', reasons: ['retro-pending'], details: detailsFor(['retro-pending'], new Map(), runId) };
        }
        let warnings = cycleWarnings(root, runId);
        if (readPhaseName(root, runId) !== 'closed') {
            const seal = approval.digest;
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
        const next = level !== 'limited' ? `${commit}create the Change Record with \`awm change new <slug>\``
            : `${commit}${check}deliver without a Change Record: a not_certified cycle has no certified record`;
        return {
            status: 'applied', phase: 'closed', level, commit: delivery.commit!, overall: level !== 'limited' ? 'pass' : 'not_certified',
            audit, warnings, next,
        };
    });
}

// ---------------------------------------------------------------------------
// El ciclo de una rama

export type BranchCycle =
    | { kind: 'none' }
    | { kind: 'unsealed'; runId: string; unbound: boolean }
    | { kind: 'abandoned'; runId: string }
    | { kind: 'lost'; runId: string; closed: boolean }
    | { kind: 'rewritten'; runId: string; approval: Approval; closed: boolean; unrecorded: boolean }
    | { kind: 'sealed'; runId: string; approval: Approval; closed: boolean };

/** El registro de propietario nombra este checkout y esta rama; sin rama que comparar, basta el checkout. */
function namesHere(checkout: Checkout, owner: Owner, current: string | null): boolean {
    const custodian = owner.transfer?.target ?? owner.root;
    const branch = owner.transfer === null ? owner.branch : owner.transfer.branch;
    return samePlace(custodian, checkout.root) && (branch === null || current === null || branch === current);
}

/** Las ejecuciones que constan en el repositorio o en este checkout. */
function knownRuns(checkout: Checkout): string[] {
    const local = path.join(checkout.root.path, '.awm', 'evidence', 'cycles');
    const names = [cyclesDir(checkout, false), local].flatMap((directory) => (
        directory !== null && fs.existsSync(directory) ? fs.readdirSync(directory).filter(isRunId) : []));
    return [...new Set(names)].sort();
}

/**
 * El estado local que aplica a la rama `mergeBase..head` en este checkout (enmienda A1, punto 5). No se
 * deduce de la ascendencia, el reflog ni el contenido qué otras ramas llevan el trabajo de una ejecución:
 * lo que ningún sello cubre no se certifica. Sin estado local no hay nada que aplicar (límite de §6.4).
 *
 * Manda, en este orden: una ejecución sin sellar; una abandonada que no sustituye ningún sello posterior
 * (uno que cubre la rama, o tomado en este checkout y esta rama y presente en su historia); la sellada más
 * reciente cuyo commit está en el rango; un commit sellado que salió de la historia; un sello perdido.
 *
 * Una abandonada que nunca se vinculó no anula el sello que cubre la rama, y sin nombre de rama no es de
 * ninguna. `droppingUnbound` contesta lo que quedaría tras abandonar las abiertas sin vincular.
 */
export function branchCycle(cwd: string, mergeBase: string, head: string, options: { droppingUnbound?: boolean } = {}): BranchCycle {
    // La ruta con la que se selló: Git puede escribir la misma carpeta de otra forma.
    const checkout = checkoutAt(cwd);
    const root = checkout.root.path;
    const carries = (commit: string, runId: string): boolean => runGit(root, ['cat-file', '-e', `${commit}:${auditPath(runId)}`]) !== null;
    const current = currentBranch(root);
    let unsealed: { runId: string; unbound: boolean } | null = null;
    const abandoned: Array<{ runId: string; at: string; unbound: boolean }> = [];
    let superseding = 0;
    const sealed: Array<{ runId: string; approval: Approval; closed: boolean }> = [];
    let rewritten: Extract<BranchCycle, { kind: 'rewritten' }> | null = null;
    let lost: Extract<BranchCycle, { kind: 'lost' }> | null = null;
    for (const runId of knownRuns(checkout)) {
        let owner: Owner | null = null;
        try { owner = readOwner(runDir(checkout, runId), runId); } catch { /* sin custodia legible manda lo que haya aquí */ }
        const here = owner !== null && namesHere(checkout, owner, current);
        // Mientras su registro no esté en la base, la ejecución es de aquí si lo nombra o la rama lo añade.
        // Se pregunta a Git solo cuando decide algo: las ejecuciones ajenas, sin estado aquí, no cuestan un proceso.
        const pending = (): boolean => !carries(mergeBase, runId);
        const named = (): boolean => here && pending();
        const tied = (): boolean => pending() && (here || carries(head, runId));
        let closed = owner?.state === 'closed';
        let approval: Approval | null = null;
        let broken = false;
        try {
            const phase = readPhaseName(root, runId);
            if (phase !== null) closed = phase === 'closed';
            approval = readApproval(root, runId);
            broken = approval === null && (phase === 'sealed' || phase === 'closed');
        } catch {
            broken = true;
        }
        // Solo una ejecución que negoció el protocolo crea obligaciones; la otra ni siquiera se puede sellar.
        if (owner !== null && owner.pair === undefined && (approval === null || owner.abandoned !== undefined)) continue;
        // Todo sello leído vive en este checkout: tomado bajo otra ruta sigue aplicando, y la entrega lo rechaza.
        if (approval !== null) {
            const reachable = isAncestor(root, approval.commit, head);
            const inRange = reachable && !isAncestor(root, approval.commit, mergeBase);
            // Un sello de otra rama fundido en la base no sustituye el abandono de esta.
            if (owner?.abandoned === undefined && reachable && (inRange || here)) {
                superseding = Math.max(superseding, Date.parse(approval.sealedAt));
            }
            if (owner?.abandoned !== undefined) {
                if (inRange || named()) abandoned.push({ runId, at: owner.abandoned.at, unbound: false });
            } else if (inRange) sealed.push({ runId, approval, closed });
            else if (!reachable && tied()) rewritten = { kind: 'rewritten', runId, approval, closed, unrecorded: !carries(head, runId) };
        } else if (owner?.abandoned !== undefined) {
            const unbound = neverBound(owner);
            if (!(unbound && owner.branch === null) && named()) abandoned.push({ runId, at: owner.abandoned.at, unbound });
        } else if (broken) {
            if (tied()) lost = { kind: 'lost', runId, closed };
        } else if (owner !== null && owner.state !== 'closed' && named()) {
            const unbound = neverBound(owner);
            // Entre varias manda la vinculada: soltar la otra no cambia nada.
            if (!(unbound && options.droppingUnbound) && (unsealed === null || !unbound)) unsealed = { runId, unbound };
        }
    }
    if (unsealed !== null) return { kind: 'unsealed', ...unsealed };
    const newest = sealed.sort((left, right) => left.approval.sealedAt.localeCompare(right.approval.sealedAt)).at(-1);
    const dropped = abandoned.find((run) => superseding < Date.parse(run.at) && !(run.unbound && newest !== undefined));
    if (dropped !== undefined) return { kind: 'abandoned', runId: dropped.runId };
    if (newest !== undefined) return { kind: 'sealed', ...newest };
    return rewritten ?? lost ?? { kind: 'none' };
}

export type Closure =
    | { ok: true; runId: string; verified: string; notices: string[] }
    | { ok: false; code: string; message: string; remedy: string };

const OPEN_AND_SEAL = 'open a run with `awm cycle open --flow <id>`, bind it, take the change through QA, seal and close it';

/**
 * Lo que la rama cambia respecto de `mergeBase` y la base de entrega también cambió después del punto desde el
 * que midió QA: su diff lo mostraba contra lo de antes, así que no vio qué hace la rama con lo que la base tiene
 * ahora. Pasa con una base de QA que no siguió a la de entrega (`--base` a un commit, o ninguna que resolver) o
 * cuando esta tomó commits de la rama después del sello. `null` si Git no puede compararlos.
 */
function unseenPaths(root: string, approval: Approval, mergeBase: string): string[] | null {
    const from = runGit(root, ['merge-base', mergeBase, approval.commit])?.trim();
    const moved = from ? changedFiles(root, approval.base, from) : null;
    if (moved === null) return null;
    if (moved.length === 0) return [];
    const advanced = new Set(moved);
    return changedFiles(root, from!, approval.commit)?.filter((file) => advanced.has(file)) ?? null;
}

const listed = (items: readonly string[]): string => `${items.slice(0, 10).join(', ')}${items.length > 10 ? ', ...' : ''}`;

/**
 * Lo que el Change Record de la rama puede certificar. Sin estado aplicable es `null`, salvo que quien
 * pregunta exija el sello (`requireSeal`): entonces no encontrar la ejecución también es un rechazo.
 */
export function branchClosure(root: string, mergeBase: string, head: string, options: { requireSeal?: boolean; tip?: string | null } = {}): Closure | null {
    const closure = closureAt(root, mergeBase, head, options);
    if (closure === null || closure.ok) return closure;
    const other = otherBase(root, mergeBase, head);
    return other === null ? closure : {
        ...closure,
        remedy: `pass \`--base ${other.arg}\` ${other.when}: the seal of run ${other.closure.runId} covers the branch from there; otherwise ${closure.remedy}`,
    };
}

/**
 * Otra base de entrega desde la que un sello que este checkout ya tiene cubre la rama, comprobada con el mismo
 * juicio. Solo dos se proponen: la rama sobre la que se abrió la ejecución, si va por delante de la pedida
 * (ramas apiladas), y, con esa rama siendo la base de entrega por defecto y HEAD en ella (el tronco), el commit
 * desde el que QA leyó: `open --base` nombrando la rama propia no la convierte en tronco. Una base fijada a un
 * commit o atrasada no: es justo lo que `unseenPaths` rechaza.
 */
function otherBase(root: string, mergeBase: string, head: string): { arg: string; when: string; closure: Closure & { ok: true } } | null {
    const checkout = checkoutAt(root);
    const current = currentBranch(checkout.root.path);
    // El nombre de la rama a la que apunta `ref`; una etiqueta o un commit no siguen a la entrega.
    const branchOf = (ref: string): string | null => {
        const full = runGit(root, ['rev-parse', '--symbolic-full-name', ref])?.trim() ?? '';
        return /^refs\/(?:heads|remotes\/[^/]+)\/(.+)$/.exec(full)?.[1] ?? null;
    };
    const delivery = deliveryBase(root, undefined);
    const trunk = delivery === null ? null : branchOf(delivery.ref);
    for (const runId of knownRuns(checkout)) {
        let owner: Owner | null;
        let approval: Approval | null;
        try {
            owner = readOwner(runDir(checkout, runId), runId);
            approval = readApproval(checkout.root.path, runId);
        } catch { continue; }
        const ref = owner?.baseRef;
        if (owner === null || approval === null || ref === undefined || !isSafeRef(ref) || !namesHere(checkout, owner, current)) continue;
        const branch = branchOf(ref);
        if (branch === null) continue;
        const stacked = mergeBaseWith(root, ref);
        const candidates = [
            ...(stacked !== null && isAncestor(root, mergeBase, stacked) ? [{ from: stacked, arg: ref, when: `if this branch is delivered onto ${ref}` }] : []),
            ...(current === branch && current === trunk ? [{ from: approval.base, arg: approval.base, when: 'where QA read from on this trunk' }] : []),
        ];
        for (const { from, arg, when } of candidates) {
            if (from === mergeBase) continue;
            const closure = closureAt(root, from, head, { requireSeal: true, tip: commitSha(root, arg) });
            if (closure?.ok) return { arg, when, closure };
        }
    }
    return null;
}

/** El juicio de `branchClosure` desde una base concreta. */
function closureAt(root: string, mergeBase: string, head: string, options: { requireSeal?: boolean; tip?: string | null }): Closure | null {
    const cycle = branchCycle(root, mergeBase, head);
    const refused = (code: string, message: string, remedy: string): Closure => ({ ok: false, code, message, remedy });
    if (cycle.kind === 'none') {
        if (options.requireSeal !== true) return null;
        // Sin nada por delante de la base ninguna ejecución puede cubrir: lo que falta es decir desde dónde.
        const remedy = mergeBase === head
            ? 'HEAD is not ahead of the delivery base, so no run can cover anything here: pass `--base <ref>` naming the commit the work starts from'
            : `${OPEN_AND_SEAL} (with a registry that declares quality-evidence/v1 installed); `
                + 'or declare the change with the `Change-Record: none` trailer on every commit of the branch';
        const unreadable = unreadableRegistry();
        return refused('cycle-not-sealed', 'no sealed run of this checkout covers this branch', unreadable === null ? remedy : `${unreadable}; or ${remedy}`);
    }
    const { runId } = cycle;
    const close = `\`awm cycle finish --run ${runId} --phase close\``;
    // Cubrir el candidato (enmienda A1, punto 1): su QA leyó lo que cambió desde la base que anota el sello, y nada más.
    if (cycle.kind === 'sealed') {
        const reviewAgain = `${cycle.closed ? '' : `close this run with ${close}, then `}open a run with \`awm cycle open --flow <id> --base ${mergeBase}\`, `
            + 'bind it, take the change through QA, seal and close it';
        if (!isAncestor(root, cycle.approval.base, mergeBase)) {
            const missed = (runGit(root, ['rev-list', '--abbrev-commit', `${mergeBase}..${cycle.approval.base}`, '--']) ?? '').split('\n').filter(Boolean);
            const named = missed.length === 0 ? 'commits' : `${missed.length} commit(s) (${listed(missed)})`;
            return refused('cycle-not-sealed', `QA of run ${runId} read from ${cycle.approval.base.slice(0, 12)}, after the merge base ${mergeBase.slice(0, 12)} `
                + `with the delivery base: ${named} of this branch were never reviewed`, reviewAgain);
        }
        const unseen = unseenPaths(root, cycle.approval, mergeBase);
        if (unseen === null) return refused('cycle-not-deliverable', `what run ${runId} reviewed cannot be compared with this branch`, reviewAgain);
        if (unseen.length > 0) {
            return refused('cycle-not-sealed', `${unseen.length} path(s) this branch changes also changed in the delivery base after `
                + `${cycle.approval.base.slice(0, 12)}, where QA of run ${runId} read from, so it did not see what the branch does to what the base holds now: `
                + listed(unseen.map(esc)), reviewAgain);
        }
    }
    if (cycle.kind === 'abandoned') {
        return refused('cycle-not-sealed', `run ${runId} of this branch was abandoned and certifies nothing`, `${OPEN_AND_SEAL}: the new seal supersedes it`);
    }
    if (cycle.kind === 'unsealed') {
        const without = cycle.unbound ? branchCycle(root, mergeBase, head, { droppingUnbound: true }) : null;
        if (without?.kind === 'sealed') {
            return refused('cycle-not-sealed', `run ${runId} of this branch is not sealed`,
                `it was never bound: drop it with \`awm cycle abandon --run ${runId} --reason <text>\`, which leaves the seal of run ${without.runId} in force; `
                + `or take it through QA and seal it`);
        }
        return refused('cycle-not-sealed', `run ${runId} of this branch is not sealed`,
            `complete its QA, seal it with \`awm cycle seal --run ${runId}\` and close it with ${close}; `
            + `if the run is stuck, \`awm cycle abandon --run ${runId} --reason <text>\` releases the checkout, and this work then needs a sealed run of its own`);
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
    const delivery = verifyDelivery(root, runId, { committed: true, range: { mergeBase, tip: options.tip ?? null } });
    if (!delivery.canDeliver) {
        const found = delivery.details.map((d) => (d.paths.length === 0 ? d.reason : `${d.reason} (${d.paths.join(', ')})`)).join('; ');
        return refused('cycle-not-deliverable', `${found} [run ${runId}]`, delivery.details.map((d) => d.next).filter(Boolean).join('; '));
    }
    if (cycle.approval.level === 'limited') {
        return refused('not-certified', `run ${runId} was sealed with the limitation not_certified, so there is no certified record`,
            'deliver without a Change Record; do not add Change-Record: none, which would hide the limitation');
    }
    const notices = cycleWarnings(root, runId).length === 0 ? [] : [auditNotice(runId)];
    if (cycle.approval.level === 'declared') notices.push(DECLARED_NOTICE);
    return { ok: true, runId, verified: cycle.approval.commit, notices };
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
    for (const notice of closure.notices) {
        if (record.risks.filter((risk) => risk === notice).length === 1) continue;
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

/**
 * La cobertura que exige `change new --refresh` con el mismo `--base` (enmienda A1, punto 1). `null` cuando el
 * sello de `runId` es el que cubre la rama.
 */
function uncoveredBy(root: string, runId: string, range: DeliveryRange & { mergeBase: string }): (Closure & { ok: false }) | null {
    const head = headSha(root);
    if (head === null) throw new AuditError('io', 'git could not read HEAD');
    const closure = branchClosure(root, range.mergeBase, head, { requireSeal: true, tip: range.tip })!;
    if (!closure.ok) return closure;
    return closure.runId === runId ? null
        : { ok: false, code: 'cycle-not-sealed', message: `run ${closure.runId} is the one that covers this branch`, remedy: `apply the record with \`--run ${closure.runId}\`` };
}

/** `cycle apply --phase record`: sustituye la narrativa del único Change Record nuevo de un ciclo certificado y cerrado. */
export function applyRecord(cwd: string, runId: string, raw: unknown, base?: string): PostQaOutcome {
    const patch = parsePatch(raw);
    const rejected = (reason: string, paths: string[] = [], more?: string): PostQaOutcome => {
        const [detail] = detailsFor([reason], new Map([[reason, new Set(paths)]]), runId);
        return { status: 'rejected', reasons: [reason], details: [more === undefined ? detail : { ...detail, next: `${detail.next}: ${more}` }] };
    };
    /** Un rechazo con su propio texto, el mismo que daría `change new`. */
    const refused = (code: string, message: string, remedy?: string): PostQaOutcome => (
        { status: 'rejected', reasons: [code], details: [{ reason: code, paths: [patch.path], next: remedy === undefined ? message : `${message}; ${remedy}` }] });
    const root = checkoutAt(cwd).root.path;
    // `--base` se resuelve como en `change new`, y con él se juzgan la entrega y la cobertura.
    const range = resolveRange(root, base);
    if (!range.ok) return refused(range.failure.code, range.failure.message, range.failure.remedy);
    const { mergeBase } = range;
    const delivering = { mergeBase, tip: deliveryBase(root, base)?.ref ?? null };
    const delivery = verifyDelivery(cwd, runId, { range: delivering });
    if (!delivery.approved) return { status: 'rejected', reasons: delivery.reasons, details: delivery.details };
    if (delivery.level === 'limited') return rejected('not-certified', [patch.path]);
    if (readPhaseName(root, runId) !== 'closed') return rejected('cycle-not-closed', [patch.path]);
    const committed = verifyDelivery(cwd, runId, { committed: true, range: delivering });
    if (!committed.canDeliver) return { status: 'rejected', reasons: committed.reasons, details: committed.details };

    const name = path.posix.basename(patch.path);
    if (patch.path !== `${RECORD_DIR}/${name}` || !RECORD_FILE_RE.test(name) || !isRegularFileInside(root, patch.path)
        || recordStandings(root, delivery.commit!, delivering)(patch.path) !== 'own') return rejected('record-not-authorized', [patch.path]);
    const uncovered = uncoveredBy(root, runId, delivering);
    if (uncovered !== null) return refused(uncovered.code, uncovered.message, uncovered.remedy);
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
    // `change validate` exigirá con esta base lo que ella deriva: escribir la narrativa de otra solo aplazaría el rechazo.
    const derived = deriveFields(root, mergeBase, range.head);
    if (!derived.ok) return refused(derived.diagnostic.code, derived.diagnostic.message);
    const other = DERIVED_KEYS.filter((key) => JSON.stringify(after.front[key]) !== JSON.stringify(derived.fields[key]));
    if (other.length > 0) {
        const named = base === undefined ? '' : ` --base ${esc(base)}`;
        return refused('record-base-mismatch', `this delivery base derives another ${other.join(', ')} than the record holds`,
            `pass the \`--base\` the record was derived from, or refresh it first with \`awm change new ${name.slice(11, -3)} --refresh${named}\``);
    }
    const risks = after.front.risks;
    if (delivery.level === 'declared' && (!Array.isArray(risks) || risks.filter(risk => risk === DECLARED_NOTICE).length !== 1)) {
        return rejected('audit-notice', [patch.path], DECLARED_NOTICE);
    }
    if (cycleWarnings(root, runId).length > 0 && (!Array.isArray(risks) || risks.filter((risk) => risk === auditNotice(runId)).length !== 1)) {
        return rejected('audit-notice', [patch.path], auditNotice(runId));
    }
    if (!unchangedSince(target, current.snapshot)) return rejected('record-changed', [patch.path]);
    const written = replaceRecord(target, patch.content);
    if (!written.ok) throw new AuditError('io', `the record could not be written (${written.code})`);
    return { status: 'applied', path: patch.path };
}
