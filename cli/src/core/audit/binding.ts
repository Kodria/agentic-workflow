import { loadExternal } from '../evidence/external-snapshot';
// cli/src/core/audit/binding.ts
//
// Ciclo de vida de la custodia y escritura de eventos.
//
//   pending ──bind──▶ moving ──(prefijo materializado)──▶ bound ──▶ closed
//
// Nada del estado local se versiona; lo único que entra en Git es
// `docs/awm/audit/<runId>.jsonl`.
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { readApproval, readPhaseName, writePhase } from '../evidence/approval-record';
import { currentBranch, headSha, isAncestor, isSafeRef, listWorktreeRoots } from '../changes/git';
import { deliveryBase } from '../changes/range';
import { emptyCursor, recoverCursor } from './cursor';
import {
    assertBatch, assertBranch, assertCustody, assertOpen, assertRootPresent, auditFileAt, checkoutAt, cyclesDir, environment,
    hasHeld, hold, locked, lockedRun, placeOf, stillThere, withProducer, write,
} from './custody';
import { asksForQa, openingEvents, type OpenRunOptions } from './flow-events';
import { OWNER_SCHEMA, claimsOnlyOthers, handle, isPlain, readOwner, samePlace, saveOwner, type Checkout, type Owner, type Place, type RunHandle } from './owner';
import {
    AuditError, CYCLE_PROTOCOL, MAX_AUDIT_BYTES, OBSERVABLE_TYPES, buildEvent, isRunId, sanitizeBranch, serializeEvent, sha256, type AuditOrigin,
} from './schema';
import { dropPointers, publishPointer } from './sessions';
import { leafStat, publishExclusive, readBounded, replaceFile, safeDirectory, sanitized, syncLog, type AppendResult } from './store';

export type { OpenRunOptions } from './flow-events';
export type { RunHandle, RunState } from './owner';

/** Reserva el runId en Git común. No escribe nada en el árbol de trabajo. */
export function openRun(cwd: string, options: OpenRunOptions): RunHandle {
    return sanitized(() => {
        const checkout = checkoutAt(cwd);
        const openedAt = headSha(checkout.root.path);
        if (openedAt === null) throw new AuditError('not-repository', 'the repository has no commit to anchor the run');
        // QA revisa desde el merge-base con la base de entrega, resuelta como lo hace `change new`; sin resolverla, desde HEAD.
        if (options.baseRef !== undefined && !isSafeRef(options.baseRef)) {
            throw new AuditError('invalid-event', '--base does not accept revision syntax or option-like names: pass a branch, a tag or a commit id');
        }
        const delivery = deliveryBase(checkout.root.path, options.baseRef);
        if (delivery === null && options.baseRef !== undefined) {
            throw new AuditError('invalid-event', '--base must name a commit that shares history with HEAD');
        }
        const base = delivery?.mergeBase ?? openedAt;
        const inputs = openingEvents(options, base);
        const runId = crypto.randomUUID();
        // Se valida entero antes de reservar nada en disco.
        inputs.forEach((input, index) => serializeEvent(buildEvent(runId, 'cli', input, { ...environment(checkout.root.path), seq: index + 1 })));
        const directory = path.join(cyclesDir(checkout, true)!, runId);
        fs.mkdirSync(directory, { mode: 0o700 });
        const owner: Owner = {
            schema: OWNER_SCHEMA, protocol: CYCLE_PROTOCOL, runId, repository: checkout.repository, emitter: checkout.root, base, openedAt,
            branch: currentBranch(checkout.root.path), generation: 1, state: 'pending', root: checkout.root, transfer: null, sessions: [], cursor: emptyCursor(),
            ...(options.pair === undefined ? {} : { pair: options.pair }),
            ...(delivery === null ? {} : { baseRef: delivery.ref }),
            // Lo que relaja se decide aquí, en la custodia local: el registro versionado lo puede editar cualquiera.
            ...(asksForQa(options.flow) ? {} : { withoutQa: true as const }),
        };
        // La cola se escribe antes que owner.json: sin él, el directorio no es una ejecución.
        write(directory, owner, 'cli', inputs, () => {});
        return handle(owner);
    });
}

// ---------------------------------------------------------------------------
// Traspaso

function destination(checkout: Checkout, cwd: string, worktree: string): Checkout {
    const invalid = new AuditError('invalid-destination', 'destination must be the root of a registered worktree of this repository');
    if (typeof worktree !== 'string' || worktree.length === 0 || worktree.includes('\0')) throw invalid;
    let target: Checkout;
    let requested: Place;
    try {
        requested = placeOf(path.resolve(cwd, worktree));
        target = checkoutAt(requested.path);
    } catch { throw invalid; }
    const registered = (listWorktreeRoots(checkout.root.path) ?? []).some((root) => {
        try { return samePlace(placeOf(root), target.root); } catch { return false; }
    });
    if (!registered || !samePlace(requested, target.root) || !samePlace(target.repository, checkout.repository)) throw invalid;
    return target;
}

function assertUnowned(checkout: Checkout, runId: string, target: Place): void {
    const cycles = cyclesDir(checkout, true)!;
    for (const name of fs.readdirSync(cycles)) {
        if (!isRunId(name) || name === runId) continue;
        let other: Owner | null;
        try {
            const directory = safeDirectory(cycles, [name], false);
            other = directory === null ? null : readOwner(directory, name);
        } catch {
            // Un registro ilegible ajeno solo se pasa por alto si consta que reclama otro lugar.
            if (claimsOnlyOthers(path.join(cycles, name), target)) continue;
            throw new AuditError('invalid-state', `cycle record of run ${name} is invalid and may own this destination; check <git-common-dir>/awm/cycles/${name} and move it aside`);
        }
        if (!other || other.state === 'pending' || other.state === 'closed') continue;
        const root = other.transfer?.target ?? other.root;
        // Una raíz que ya no está en su ruta no posee nada: su identidad puede haberse reutilizado.
        if (samePlace(root, target) && stillThere(root)) {
            throw new AuditError('destination-occupied', `destination is owned by another run, ${name}, which is not closed (<git-common-dir>/awm/cycles/${name}): `
                + `continue it with \`awm cycle resume --run ${name}\` and close it with \`awm cycle finish --run ${name} --phase close\` once sealed, `
                + `bind this run to another worktree (\`git worktree add\`), or, if that run is stuck and unsealed, release this checkout with \`awm cycle abandon --run ${name} --reason <text>\``);
        }
    }
}

/** Temporales de una publicación cortada junto al archivo versionado: no deben acabar en un commit. */
function removeLeftovers(file: string): void {
    const name = path.basename(file);
    for (const entry of fs.readdirSync(path.dirname(file))) {
        const own = entry.startsWith(`${name}.`) || entry.startsWith(`.${name}.`);
        if (own && entry.endsWith('.tmp')) fs.rmSync(path.join(path.dirname(file), entry), { force: true });
    }
}

/** `moving` → `bound`: materializa exactamente el prefijo registrado y confirma la custodia. */
function completeTransfer(checkout: Checkout, directory: string, owner: Owner, assertHeld: () => void): void {
    const { target, branch, line, prefix } = owner.transfer!;
    assertRootPresent(target);
    assertBranch(target.path, branch);
    const queue = readBounded(path.join(directory, 'queue.jsonl'), MAX_AUDIT_BYTES);
    const expected = Buffer.concat([queue ?? Buffer.alloc(0), Buffer.from(line, 'utf8')]);
    if (sha256(expected) !== prefix) throw new AuditError('destination-divergent', 'provisional queue diverges from the recorded transfer');
    const file = auditFileAt(target, owner.runId, true)!;
    assertHeld();
    removeLeftovers(file);
    if (!leafStat(file)) publishExclusive(file, expected);
    const current = readBounded(file, MAX_AUDIT_BYTES)!;
    if (!current.equals(expected)) {
        // Solo un prefijo estricto de lo esperado es una escritura propia cortada.
        if (current.length >= expected.length || !expected.subarray(0, current.length).equals(current)) {
            throw new AuditError('destination-divergent', 'destination audit file diverges from the transfer; it is preserved');
        }
        replaceFile(file, expected.toString('utf8'), 0o644);
    }
    const { cursor } = recoverCursor(expected, emptyCursor(), owner.runId);
    assertHeld();
    Object.assign(owner, { state: 'bound', generation: owner.generation + 1, root: target, branch, transfer: null, cursor });
    saveOwner(directory, owner);
}

/** Tras confirmar la custodia: retira la cola y repunta las sesiones a la generación vigente. */
function settle(checkout: Checkout, directory: string, owner: Owner): void {
    fs.rmSync(path.join(directory, 'queue.jsonl'), { force: true });
    for (const key of owner.sessions) publishPointer(checkout, key, owner);
}

/**
 * Transfiere la custodia una sola vez a `worktree` (o la vincula al checkout
 * actual). Repetirlo no duplica eventos y completa un traspaso interrumpido.
 */
export function bindRun(cwd: string, runId: string, worktree: string): RunHandle {
    return sanitized(() => {
        const checkout = checkoutAt(cwd);
        return locked(checkout, runId, ({ directory, owner }, assertHeld) => {
            assertOpen(owner);
            const target = destination(checkout, cwd, worktree);
            if (owner.state === 'bound' || owner.state === 'moving') {
                const current = owner.transfer?.target ?? owner.root;
                if (!samePlace(current, target.root)) throw new AuditError('already-bound', 'run is already bound to another destination');
                if (!samePlace(checkout.root, owner.emitter) && !samePlace(checkout.root, target.root)) throw new AuditError('wrong-root', 'this checkout is neither the emitter nor the bound root of the run');
                if (owner.state === 'moving') completeTransfer(checkout, directory, owner, assertHeld);
                else assertBranch(target.root.path, owner.branch);
                settle(checkout, directory, owner);
                return handle(owner);
            }
            if (!samePlace(checkout.root, owner.emitter)) throw new AuditError('wrong-root', 'bind runs from the checkout that opened the run, not from another root');
            // Vincular el propio checkout admite la rama de ejecución creada tras `open` (diseño §4).
            if (!samePlace(target.root, checkout.root)) assertBranch(checkout.root.path, owner.branch);
            const head = headSha(target.root.path);
            if (head === null || !isAncestor(target.root.path, owner.openedAt ?? owner.base, head)) {
                throw new AuditError('invalid-destination', 'destination does not descend from the commit the run was opened at');
            }
            assertUnowned(checkout, runId, target.root);
            const existing = auditFileAt(target.root, runId, false);
            if (existing !== null && leafStat(existing)) throw new AuditError('destination-occupied', 'destination already has an audit file for this run');

            const synced = syncLog(path.join(directory, 'queue.jsonl'), owner.cursor, runId, directory);
            owner.cursor = synced.cursor;
            const to = environment(target.root.path);
            const generation = owner.generation + 1;
            const line = serializeEvent(buildEvent(runId, 'cli', {
                type: 'custody.transfer', producer: 'cli', operationId: `bind-${generation}`,
                data: { fromBranch: sanitizeBranch(owner.branch), toBranch: to.branch, fromCommit: headSha(checkout.root.path), toCommit: head, generation },
            }, { ...to, seq: owner.cursor.seq + 1 }));
            owner.state = 'moving';
            owner.boundAt = head;
            owner.transfer = {
                target: target.root, branch: currentBranch(target.root.path), line,
                prefix: sha256(Buffer.concat([synced.content, Buffer.from(line, 'utf8')])),
            };
            assertHeld();
            saveOwner(directory, owner);
            completeTransfer(checkout, directory, owner, assertHeld);
            settle(checkout, directory, owner);
            return handle(owner);
        });
    });
}

/**
 * Continúa en la raíz vinculada. No transfiere permisos: lo único que completa es
 * un traspaso ya registrado, y solo desde su destino.
 */
export function resumeRun(cwd: string, runId: string): RunHandle {
    return sanitized(() => {
        const checkout = checkoutAt(cwd);
        return locked(checkout, runId, ({ directory, owner }, assertHeld) => {
            assertOpen(owner);
            if (owner.state === 'moving' && samePlace(checkout.root, owner.transfer!.target)) {
                completeTransfer(checkout, directory, owner, assertHeld);
            }
            assertCustody(owner, checkout);
            if (owner.state === 'bound') {
                loadExternal(checkout.root.path, runId);
                settle(checkout, directory, owner);
            }
            write(directory, owner, 'cli', [{ type: 'run.resume', producer: 'cli', operationId: crypto.randomUUID(), data: { generation: owner.generation } }], assertHeld);
            return handle(owner);
        });
    });
}

/** El paso `sealed → closed` (diseño §6.2). Una ejecución sin sello publicado no gana ninguno al cerrar. */
function closePhase(root: string, runId: string): void {
    let published: boolean;
    try {
        const phase = readPhaseName(root, runId);
        published = phase === 'sealed' || (phase === 'sealing' && readApproval(root, runId) !== null);
    } catch {
        return; // Un estado ilegible ya se diagnostica como recuperación; cerrar no lo reescribe.
    }
    if (published) writePhase(root, runId, 'closed');
}

export function closeRun(cwd: string, runId: string): void {
    sanitized(() => {
        const checkout = checkoutAt(cwd);
        locked(checkout, runId, ({ directory, owner }, assertHeld) => {
            // Repetir el cierre completa la fase si el primero se interrumpió.
            if (owner.state === 'closed') return closePhase(owner.root.path, runId);
            assertCustody(owner, checkout);
            // Lo retenido entra antes de cerrar; si no puede, queda en el estado local y `readRun` lo sigue mostrando.
            if (owner.state === 'bound' && hasHeld(directory)) {
                try { write(directory, owner, 'cli', [], assertHeld); } catch { /* cerrar no depende de la telemetría */ }
            }
            assertHeld();
            closePhase(owner.root.path, runId);
            owner.state = 'closed';
            saveOwner(directory, owner);
            dropPointers(checkout, owner);
        });
    });
}

// ---------------------------------------------------------------------------
// Eventos

/** Escritor interno (CLI o adaptador de proveedor) desde la raíz vinculada. */
export function appendRunEvents(
    cwd: string, runId: string, origin: AuditOrigin, inputs: readonly unknown[], options: { generation?: number; held?: boolean } = {},
): AppendResult[] {
    return sanitized(() => {
        assertBatch(inputs);
        const checkout = checkoutAt(cwd);
        return lockedRun(checkout, runId, ({ directory, owner }, assertHeld) => {
            assertCustody(owner, checkout);
            if (options.generation !== undefined && options.generation !== owner.generation) {
                throw new AuditError('stale-generation', 'writer generation is stale');
            }
            return (options.held ? hold : write)(directory, owner, origin, withProducer(inputs, origin), assertHeld);
        });
    });
}

/** Declaración externa: siempre origen y productor `agent`, y sin tipos de custodia ni de aprobación. */
export function observeEvent(cwd: string, runId: string, input: unknown): AppendResult {
    if (!isPlain(input) || Object.prototype.hasOwnProperty.call(input, 'producer') || Object.prototype.hasOwnProperty.call(input, 'origin')) {
        throw new AuditError('invalid-event', 'an observation is one object without origin or producer');
    }
    if (!(OBSERVABLE_TYPES as readonly unknown[]).includes(input.type)) throw new AuditError('invalid-event', 'event.type cannot be observed externally');
    return appendRunEvents(cwd, runId, 'agent', [{ ...input, producer: 'agent' }])[0];
}
