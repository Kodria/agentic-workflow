// cli/src/core/evidence/abandon.ts
//
// Soltar una ejecución para siempre (diseño §6.2): desde su checkout solo una sin sellar; sin checkout,
// con `--checkout-lost`, también una sellada. No certifica nada y no borra la ejecución ni su estado.
import fs from 'fs';
import path from 'path';
import { checkoutAt, hold, locked, lockedRun, placeOf, write } from '../audit/custody';
import { neverBound, samePlace, saveOwner, type Abandonment, type Checkout, type Owner, type Place } from '../audit/owner';
import { AUDIT_DIR, AuditError, sha256 } from '../audit/schema';
import { dropPointers } from '../audit/sessions';
import { sanitized } from '../audit/store';
import { isDirtyOutside, listWorktreeRoots } from '../changes/git';
import { isSingleLine } from '../changes/text-safety';
import { protocolRequired } from './protocol';
import { sealLocked } from './approval';
import { readApproval, readPhaseName } from './approval-record';

const MAX_REASON = 500;

export interface AbandonOutcome {
    runId: string;
    status: 'abandoned';
    repeated: boolean;
    /** `local`: la auditoría de la ejecución no se pudo escribir. Ausente al repetir: no se volvió a escribir nada. */
    recorded?: 'audit' | 'local';
    next: string;
}

const custodianOf = (owner: Owner): Place => owner.transfer?.target ?? owner.root;

/** La salida cuando otro directorio ocupa la ruta del checkout: ninguna de las dos órdenes sirve mientras siga ahí. */
const MOVE_FIRST = 'move that directory elsewhere (or remove it) first, then run `awm cycle abandon` with --checkout-lost';

/** Si lo que hay en esa ruta es el checkout registrado. */
function isAt(directory: string, place: Place): boolean {
    try { return samePlace(placeOf(directory), place); } catch { return false; }
}

const absentCode = (error: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');

/** Si hay algo en esa ruta, sin seguir enlaces. Lo que no se puede mirar lanza: no es que no esté. */
function present(target: string, refused: (why: string) => AuditError): boolean {
    try {
        fs.lstatSync(target);
        return true;
    } catch (error) {
        if (absentCode(error)) return false;
        throw refused('the path of the checkout or of its cycle state cannot be inspected');
    }
}

/**
 * `--checkout-lost` (enmienda A1, punto 7): el checkout de la ejecución se da por desaparecido solo si su
 * ruta no existe, ningún worktree registrado le corresponde y ningún checkout conserva su estado. Ante
 * cualquier duda se rechaza.
 */
function assertLost(checkout: Checkout, owner: Owner): void {
    const refused = (why: string): AuditError => new AuditError('checkout-present', `--checkout-lost is refused: ${why}`);
    // `prune` pasa por alto una entrada bloqueada: hay que desbloquearla antes.
    const stale = 'run `git worktree repair` or `git worktree prune` (`git worktree unlock <path>` first if it is locked), then try again';
    const custodian = custodianOf(owner);
    if (samePlace(custodian, checkout.root)) throw refused('this is the checkout of the run: abandon it without --checkout-lost');
    if (present(custodian.path, refused)) {
        throw refused(isAt(custodian.path, custodian)
            ? 'the path of the checkout still exists: abandon the run from there without --checkout-lost'
            : `what stands at the path of that checkout is not it: ${MOVE_FIRST}`);
    }
    const worktrees = listWorktreeRoots(checkout.root.path);
    if (worktrees === null) throw refused(`the registered worktrees cannot be listed: ${stale}`);
    for (const worktree of worktrees) {
        let place: Place;
        try { place = placeOf(worktree); } catch { throw refused(`a registered worktree has a missing or unreadable directory: ${stale}`); }
        if (samePlace(place, custodian)) throw refused('a registered worktree is that checkout, moved or renamed: abandon the run from there');
    }
    for (const worktree of [checkout.root.path, ...worktrees]) {
        if (present(path.join(worktree, '.awm', 'evidence', 'cycles', owner.runId), refused)) {
            throw refused('a checkout of this repository still holds the local state of the run: it may be a copy or the checkout itself');
        }
    }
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
function record(directory: string, owner: Owner, reason: string, here: boolean, assertHeld: () => void): 'audit' | 'local' {
    const inputs = [{ type: 'run.abandon', producer: 'cli', operationId: 'abandon', data: { reasonDigest: `sha256:${sha256(reason)}` } }];
    for (const append of here ? [write, hold] : [hold]) {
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

export function abandonRun(cwd: string, runId: string, reason: string, options: { checkoutLost?: boolean } = {}): AbandonOutcome {
    if (typeof reason !== 'string' || reason.trim() === '' || reason.length > MAX_REASON || !isSingleLine(reason)) {
        throw new AuditError('invalid-event', `--reason must be one non-blank line of at most ${MAX_REASON} characters`);
    }
    const lost = options.checkoutLost === true;
    return sanitized(() => {
        const checkout = checkoutAt(cwd);
        const root = checkout.root.path;
        const assertMay = (owner: Owner): void => {
            if (owner.state === 'closed') throw new AuditError('closed', 'run is already closed: a closed run is not abandoned');
            if (lost) return assertLost(checkout, owner);
            // La identidad, no la ruta: un checkout movido o renombrado sigue siendo el suyo.
            const custodian = custodianOf(owner);
            if (!samePlace(custodian, checkout.root)) {
                throw new AuditError('wrong-root', custodian.path === checkout.root.path
                    ? `this directory replaced the checkout of the run at its path: ${MOVE_FIRST} from another checkout`
                    : 'the run belongs to another checkout of this repository: abandon it from there, '
                        + 'or, only if that checkout is gone for good, use --checkout-lost');
            }
            assertUnsealed(root, runId);
            // Lo que aún no está en un commit no es de ninguna rama: podría confirmarse luego en cualquiera.
            if (owner.state !== 'pending' && isDirtyOutside(root, [AUDIT_DIR])) {
                throw new AuditError('invalid-state', 'the working tree has uncommitted changes: commit them on the branch that carries this work '
                    + '(it will still need a seal) or discard them, then abandon the run');
            }
        };
        const outcome = (owner: Owner, recorded?: 'audit' | 'local'): AbandonOutcome => {
            const file = `${AUDIT_DIR}/${owner.runId}.jsonl`;
            if (!protocolRequired(root)) {
                return {
                    runId, status: 'abandoned', repeated: recorded === undefined, ...(recorded === undefined ? {} : { recorded }),
                    next: 'this run is terminal and certifies nothing. Continue with the historical Change Record rules for this repository.',
                };
            }
            const branch = neverBound(owner)
                ? 'it was never bound, so a seal of another run that covers the branch stays in force; without one, the branch needs a sealed run of its own'
                : 'its branch needs a sealed run of its own';
            const commit = fs.existsSync(`${root}/${file}`) ? ` Commit \`${file}\` before sealing another run.` : '';
            return {
                runId, status: 'abandoned', repeated: recorded === undefined, ...(recorded === undefined ? {} : { recorded }),
                next: 'the run is terminal and certifies nothing, even if its checkout reappears: open and bind a new run with '
                    + `\`awm cycle open --flow <id>\` and \`awm cycle bind\`; ${branch}.${commit}`,
            };
        };
        const before = lockedRun(checkout, runId, ({ owner }) => owner);
        if (before.abandoned !== undefined) return outcome(before);
        // Antes del lock del sello, que crea estado local de la ejecución en este checkout.
        assertMay(before);
        const abandon = (): AbandonOutcome => locked(checkout, runId, ({ directory, owner }, assertHeld) => {
            if (owner.abandoned !== undefined) return outcome(owner);
            assertMay(owner);
            // El mismo directorio en otra ruta (movido o renombrado): el registro se escribe donde está ahora.
            if (!lost && samePlace(owner.root, checkout.root)) owner.root = checkout.root;
            const recorded = record(directory, owner, reason, !lost, assertHeld);
            assertHeld();
            const abandoned: Abandonment = { at: new Date().toISOString(), reason, ...(lost ? { checkoutLost: true } : {}) };
            Object.assign(owner, { state: 'closed', transfer: null, abandoned });
            saveOwner(directory, owner);
            dropPointers(checkout, owner);
            return outcome(owner, recorded);
        });
        // Bajo el lock del sello: un sellado concurrente no se cruza con el abandono. Sin checkout no hay con quién.
        return lost ? abandon() : sealLocked(root, runId, abandon);
    });
}
