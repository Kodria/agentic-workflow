// cli/src/core/evidence/abandon.ts
//
// Soltar una ejecución que nunca se selló (diseño §6.2). Libera su checkout y no certifica nada: deja
// anotado qué ramas y commits llevaban su trabajo para que sigan exigiendo un sello. No borra la ejecución
// ni su estado.
import fs from 'fs';
import { checkoutAt, hold, locked, lockedRun, placeOf, stillThere, write } from '../audit/custody';
import { samePlace, saveOwner, type Abandonment, type Checkout, type Owner, type Place } from '../audit/owner';
import { AUDIT_DIR, AuditError, sha256 } from '../audit/schema';
import { dropPointers } from '../audit/sessions';
import { sanitized } from '../audit/store';
import { commitSha, currentBranch, headSha, isAncestor, isDirtyOutside, runGit } from '../changes/git';
import { isSingleLine } from '../changes/text-safety';
import { sealLocked } from './approval';
import { readApproval, readPhaseName } from './approval-record';

const MAX_REASON = 500;

export interface AbandonOutcome {
    runId: string;
    status: 'abandoned';
    repeated: boolean;
    /** `local`: la auditoría de la ejecución no se pudo escribir. Ausente al repetir: no se volvió a escribir nada. */
    recorded?: 'audit' | 'local';
    /** Ramas que llevaban el trabajo: siguen exigiendo un sello. */
    branches: string[];
    next: string;
}

const custodianOf = (owner: Owner): Place => owner.transfer?.target ?? owner.root;

function isAt(worktree: string, place: Place): boolean {
    try { return samePlace(placeOf(worktree), place); } catch { return false; }
}

/** La carpeta de un worktree que ya no existe no reclama su rama. */
const elsewhere = (worktree: string, here: Place): boolean => worktree !== '' && fs.existsSync(worktree) && !isAt(worktree, here);

/**
 * El trabajo que la ejecución deja: con su checkout presente, lo que desciende del commit vinculado y no
 * está en otro worktree; sin él, lo que su rama alcanza. Una ejecución sin vincular no deja ninguno.
 */
function workOf(checkout: Checkout, owner: Owner, present: boolean): { branches: string[]; tips: string[] } {
    if (owner.state === 'pending') return { branches: [], tips: [] };
    const root = checkout.root.path;
    const at = owner.boundAt ?? owner.base;
    const branch = owner.transfer === null ? owner.branch : owner.transfer.branch;
    const own = branch === null ? null : commitSha(root, `refs/heads/${branch}`);
    let descendants: Array<[string, string, string]> = [];
    if (commitSha(root, at) !== null) {
        const listed = runGit(root, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(worktreepath)', `--contains=${at}`, 'refs/heads']);
        if (listed === null) throw new AuditError('io', 'git could not list the branches that carry the work of the run');
        descendants = listed.split('\n').filter(Boolean).map((line) => line.split('\0') as [string, string, string]);
    }
    const tips = new Set([at, ...(own === null ? [] : [own])]);
    const branches = new Set(branch === null ? [] : [branch]);
    for (const [ref, sha, worktree] of descendants) {
        const mine = ref === `refs/heads/${branch}`;
        if (present ? mine || !elsewhere(worktree, checkout.root) : own === null) tips.add(sha);
    }
    const head = headSha(root);
    if (present && head !== null && isAncestor(root, at, head)) {
        tips.add(head);
        const current = currentBranch(root);
        if (current !== null && head !== at) branches.add(current);
    }
    return { branches: [...branches], tips: [...tips] };
}

/** Sellada, sellando o cerrada se continúa por su camino; un estado que no se lee se repara antes. */
function assertUnsealed(root: string, runId: string): void {
    let unsealed: boolean;
    try {
        const phase = readPhaseName(root, runId);
        unsealed = (phase === null || phase === 'active') && readApproval(root, runId) === null;
    } catch {
        unsealed = false;
    }
    if (!unsealed) {
        throw new AuditError('invalid-state', 'the run is sealed or its seal state cannot be read: close it with '
            + `\`awm cycle finish --run ${runId} --phase close\`, or return it to execution with \`awm cycle reopen --run ${runId}\` and abandon it then`);
    }
}

/** El hecho entra en la auditoría de la ejecución; sin donde escribirla, queda retenido o solo en el registro local. */
function record(directory: string, owner: Owner, reason: string, present: boolean, assertHeld: () => void): 'audit' | 'local' {
    const inputs = [{ type: 'run.abandon', producer: 'cli', operationId: 'abandon', data: { reasonDigest: `sha256:${sha256(reason)}` } }];
    for (const append of present ? [write, hold] : [hold]) {
        try {
            append(directory, owner, 'cli', inputs, assertHeld);
            // En una ejecución sin vincular queda en su cola, que ya no llegará a la auditoría.
            return append === write && owner.state === 'bound' ? 'audit' : 'local';
        } catch (error) {
            // Un intento cortado ya lo dejó anotado.
            if (error instanceof AuditError && error.code === 'event-conflict') return 'audit';
        }
    }
    return 'local';
}

export function abandonRun(cwd: string, runId: string, reason: string): AbandonOutcome {
    if (typeof reason !== 'string' || reason.trim() === '' || reason.length > MAX_REASON || !isSingleLine(reason)) {
        throw new AuditError('invalid-event', `--reason must be one non-blank line of at most ${MAX_REASON} characters`);
    }
    return sanitized(() => {
        const checkout = checkoutAt(cwd);
        const root = checkout.root.path;
        const assertMine = (owner: Owner): boolean => {
            const custodian = custodianOf(owner);
            const present = stillThere(custodian);
            if (present && !samePlace(custodian, checkout.root)) {
                throw new AuditError('wrong-root', 'the run belongs to another checkout of this repository: abandon it from there');
            }
            return present;
        };
        const outcome = (owner: Owner, abandoned: Abandonment, recorded?: 'audit' | 'local'): AbandonOutcome => {
            const file = `${AUDIT_DIR}/${owner.runId}.jsonl`;
            const commit = fs.existsSync(`${root}/${file}`) ? ` Commit \`${file}\` before sealing another run.` : '';
            return {
                runId, status: 'abandoned', repeated: recorded === undefined, ...(recorded === undefined ? {} : { recorded }), branches: abandoned.branches,
                next: 'the checkout is free: open and bind a new run with `awm cycle open --flow <id>` and `awm cycle bind`. '
                    + `The work of this run still needs a sealed run, or the \`Change-Record: none\` trailer.${commit}`,
            };
        };
        const before = lockedRun(checkout, runId, ({ owner }) => owner);
        if (before.abandoned !== undefined) return outcome(before, before.abandoned);
        const present = assertMine(before);
        const abandon = (): AbandonOutcome => locked(checkout, runId, ({ directory, owner }, assertHeld) => {
            if (owner.abandoned !== undefined) return outcome(owner, owner.abandoned);
            if (owner.state === 'closed') throw new AuditError('closed', 'run is already closed: a closed run is not abandoned');
            if (assertMine(owner)) {
                assertUnsealed(root, runId);
                // Lo que aún no está en un commit no es de ninguna rama: podría confirmarse luego en cualquiera.
                if (owner.state !== 'pending' && isDirtyOutside(root, [AUDIT_DIR])) {
                    throw new AuditError('invalid-state', 'the working tree has uncommitted changes: commit them on the branch that carries this work '
                        + '(it will still need a seal) or discard them, then abandon the run');
                }
            }
            const abandoned: Abandonment = { at: new Date().toISOString(), reason, ...workOf(checkout, owner, present) };
            const recorded = record(directory, owner, reason, present, assertHeld);
            assertHeld();
            Object.assign(owner, { state: 'closed', transfer: null, abandoned });
            saveOwner(directory, owner);
            dropPointers(checkout, owner);
            return outcome(owner, abandoned, recorded);
        });
        // Bajo el lock del sello: un sellado concurrente no se cruza con el abandono.
        return present ? sealLocked(root, runId, abandon) : abandon();
    });
}
