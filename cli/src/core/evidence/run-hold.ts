// cli/src/core/evidence/run-hold.ts
//
// Qué ejecución sin cerrar retiene la entrega de una rama. El nombre de la rama no basta: una rama cortada
// después de `bind` lleva el mismo trabajo con otro nombre. Git no distingue ese corte de una rama ajena
// cortada del mismo commit, así que se retienen las dos.
import fs from 'fs';
import { checkoutAt, cyclesDir, runDir } from '../audit/custody';
import { readOwner, samePlace, type Checkout, type Owner } from '../audit/owner';
import { AUDIT_DIR, isRunId } from '../audit/schema';
import { commitSha, currentBranch, isAncestor, runGit } from '../changes/git';
import { readApproval, type Approval } from './approval-record';

/** `branch`: la rama de la ejecución; `descends`: nacida de su commit vinculado; `elsewhere`: lleva trabajo de otro checkout. */
export type HeldVia = 'branch' | 'descends' | 'elsewhere';
export interface Held { runId: string; via: HeldVia; boundAt: string; }

const auditPath = (runId: string): string => `${AUDIT_DIR}/${runId}.jsonl`;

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
export function stillOnBranch(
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

/** La rama `mergeBase..head` contiene un commit que `tip` añadió desde `at` y que la base todavía no tiene. */
export function carriesWork(root: string, tip: string, at: string, mergeBase: string, head: string): boolean {
    const shared = runGit(root, ['merge-base', '--all', tip, head])?.split('\n').filter(Boolean) ?? [];
    return shared.some((commit) => isAncestor(root, at, commit) && !isAncestor(root, commit, mergeBase));
}

/** Las ejecuciones reservadas en el repositorio, desde cualquier checkout. Un registro ilegible no aparece. */
export function repositoryRuns(checkout: Checkout): Owner[] {
    const cycles = cyclesDir(checkout, false);
    if (cycles === null) return [];
    return fs.readdirSync(cycles).filter(isRunId).sort().flatMap((runId) => {
        try {
            const owner = readOwner(runDir(checkout, runId), runId);
            return owner !== null && samePlace(owner.repository, checkout.repository) ? [owner] : [];
        } catch {
            return [];
        }
    });
}

/** El sello de la ejecución ya llegó a la base: se entregó, aunque nadie la haya cerrado. */
function delivered(root: string, runId: string, mergeBase: string): boolean {
    try {
        const approval = readApproval(root, runId);
        return approval !== null && isAncestor(root, approval.commit, mergeBase);
    } catch {
        return false;
    }
}

function viaOf(checkout: Checkout, owner: Owner, mergeBase: string, head: string): HeldVia | null {
    const root = checkout.root.path;
    const custodian = owner.transfer?.target ?? owner.root;
    const branch = owner.transfer === null ? owner.branch : owner.transfer.branch;
    const at = owner.boundAt ?? owner.base;
    const here = samePlace(custodian, checkout.root);
    const current = currentBranch(root);
    if (here && (branch === null || current === null || branch === current)
        && stillOnBranch(root, owner.runId, { branch, base: owner.base, boundAt: owner.boundAt }, mergeBase, head)) return 'branch';
    if (delivered(root, owner.runId, mergeBase)) return null;
    if (here) return isAncestor(root, at, head) ? 'descends' : null;
    // En otro checkout solo retiene lo que su rama añadió. Sin rama que leer, todo lo que desciende.
    const tip = branch === null ? null : commitSha(root, `refs/heads/${branch}`);
    const carried = tip === null ? isAncestor(root, at, head) : carriesWork(root, tip, at, mergeBase, head);
    return carried ? 'elsewhere' : null;
}

/** La ejecución vinculada y sin cerrar, negociada bajo el protocolo, que retiene `mergeBase..head`; primero las de aquí. */
export function heldByOpenRun(cwd: string, mergeBase: string, head: string): Held | null {
    const checkout = checkoutAt(cwd);
    const held = repositoryRuns(checkout).flatMap((owner) => {
        if (owner.pair === undefined || (owner.state !== 'bound' && owner.state !== 'moving')) return [];
        const via = viaOf(checkout, owner, mergeBase, head);
        return via === null ? [] : [{ runId: owner.runId, via, boundAt: owner.boundAt ?? owner.base }];
    });
    const order: HeldVia[] = ['branch', 'descends', 'elsewhere'];
    return held.sort((left, right) => order.indexOf(left.via) - order.indexOf(right.via))[0] ?? null;
}

// ---------------------------------------------------------------------------
// Ejecuciones abandonadas

/** La base ya tiene un sello tomado después de soltar la ejecución y que contiene el commit donde se vinculó. */
function superseded(root: string, seals: readonly Approval[], at: string, since: string, mergeBase: string): boolean {
    return seals.some((seal) => Date.parse(seal.sealedAt) >= Date.parse(since)
        && isAncestor(root, at, seal.commit) && isAncestor(root, seal.commit, mergeBase));
}

/**
 * La ejecución abandonada cuyo trabajo está en `mergeBase..head`: la rama lo llevaba (mismo nombre y
 * encarnación) o contiene commits que existían al abandonarla. `seals` son los de este checkout.
 */
export function heldByAbandonedRun(cwd: string, mergeBase: string, head: string, seals: readonly Approval[]): string | null {
    const checkout = checkoutAt(cwd);
    const root = checkout.root.path;
    const current = currentBranch(root);
    const found = repositoryRuns(checkout).find((owner) => {
        const { abandoned, pair } = owner;
        if (abandoned === undefined || pair === undefined || abandoned.tips.length === 0) return false;
        const at = owner.boundAt ?? owner.base;
        if (superseded(root, seals, at, abandoned.at, mergeBase)) return false;
        const named = current === null || abandoned.branches.includes(current);
        if (named && stillOnBranch(root, owner.runId, { branch: current, base: owner.base, boundAt: owner.boundAt }, mergeBase, head)) return true;
        return abandoned.tips.some((tip) => carriesWork(root, tip, at, mergeBase, head));
    });
    return found?.runId ?? null;
}
