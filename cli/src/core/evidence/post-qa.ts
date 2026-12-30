// cli/src/core/evidence/post-qa.ts
//
// Las únicas escrituras que el CLI hace por las fases posteriores a QA (diseño §6.3): un destino
// exacto de la política sellada, o la marca de la fase en el plan vinculado. Cada una comprueba antes
// que la entrega sigue intacta. Nada aquí borra, mueve ni ejecuta.
import path from 'path';
import { appendRunEvents } from '../audit/binding';
import { checkoutAt } from '../audit/custody';
import { operationOf } from '../audit/events';
import { readBounded, replaceFile } from '../audit/store';
import { isRegularFileInside } from '../changes/fs-safe';
import { externalCompleted } from './external-progress';
import { appendMarker, sealLocked } from './approval';
import { readApproval, readPhaseName, writePhase } from './approval-record';
import { verifyDelivery } from './delivery';
import { detailsFor, type ReasonDetail } from './reasons';
import { markerPhases, markersIn } from './plan-markers';
import { policyAt, writableBy, writeAuthorized, type WritePhase } from './write-policy';

/** `path` es `null` en una fase terminada de una ejecución sin plan. */
export type PostQaOutcome = { status: 'applied'; path: string | null } | { status: 'rejected'; reasons: string[]; details?: ReasonDetail[] };

const MAX_PLAN_BYTES = 1024 * 1024;

interface Patch { path: string; priorDigest: string | null; content: string; }

export function parsePatch(raw: unknown): Patch {
    const value = raw as Partial<Patch> | null;
    const keys = value && typeof value === 'object' ? Object.keys(value).sort().join(',') : '';
    if (keys !== 'content,path,priorDigest' || typeof value!.path !== 'string' || typeof value!.content !== 'string'
        || (value!.priorDigest !== null && typeof value!.priorDigest !== 'string')) {
        throw new Error('invalid patch: it takes exactly path, priorDigest (or null) and content');
    }
    return value as Patch;
}

/** Sustituye un destino autorizado para `phase` por la política que regía en el commit sellado. */
export function applyPatch(cwd: string, runId: string, phase: WritePhase, raw: unknown): PostQaOutcome {
    const patch = parsePatch(raw);
    const delivery = verifyDelivery(cwd, runId);
    if (!delivery.canDeliver) return { status: 'rejected', reasons: delivery.reasons, details: delivery.details };
    const root = checkoutAt(cwd).root.path;
    if (readPhaseName(root, runId) === 'closed') return closedRejection(runId, [patch.path]);
    writeAuthorized(root, writableBy(policyAt(root, delivery.commit!), phase), patch.path, patch.content, patch.priorDigest);
    return { status: 'applied', path: patch.path };
}

/** Cerrada la ejecución, su entrega ya no admite más escrituras de fase. */
export function closedRejection(runId: string, paths: string[] = []): PostQaOutcome & { status: 'rejected' } {
    return { status: 'rejected', reasons: ['cycle-closed'], details: detailsFor(['cycle-closed'], new Map([['cycle-closed', new Set(paths)]]), runId, true) };
}

/**
 * Cierra una fase sin más trabajo que su marca; sin plan no hay marca que poner. La retro tiene su
 * propia transición (`ledger/retro`).
 */
export function finishPhase(cwd: string, runId: string, phase: 'docs', now: () => Date = () => new Date()): PostQaOutcome {
    const marked = insertMarker(cwd, runId, phase, now);
    if (marked.status === 'rejected') return marked;
    const root = checkoutAt(cwd).root.path;
    if (readPhaseName(root, runId) !== 'closed') {
        try {
            appendRunEvents(root, runId, 'cli', [{ type: 'phase.end', phase, operationId: operationOf(`${phase}-finish`, readApproval(root, runId)!.digest), data: { outcome: 'completed' } }]);
        } catch { /* un registro perdido lo avisa la retro; la fase no depende de la auditoría */ }
    }
    return marked;
}

/** Inserta la marca exacta de la fase en el plan sellado, una sola vez. */
export function insertMarker(
    cwd: string, runId: string, phase: 'docs' | 'retro', now: () => Date = () => new Date(), tolerated: readonly string[] = [],
): PostQaOutcome {
    const delivery = verifyDelivery(cwd, runId);
    if (!delivery.reasons.every((reason) => tolerated.includes(reason))) return { status: 'rejected', reasons: delivery.reasons, details: delivery.details };
    const root = checkoutAt(cwd).root.path;
    const approval = readApproval(root, runId)!;
    if (!approval.plan || approval.plan.bundleDigest) {
        if (phase === 'retro') return { status: 'applied', path: null };
        return sealLocked(root, runId, (): PostQaOutcome => {
            if (readApproval(root, runId)?.digest !== approval.digest) return { status: 'rejected', reasons: ['seal-lost'] };
            if (!approval.plan && readPhaseName(root, runId) === 'closed') return { status: 'applied', path: null };
            if (!externalCompleted(root, approval).includes('docs')) writePhase(root, runId, 'sealed', undefined, approval.digest);
            return { status: 'applied', path: null };
        });
    }
    const ref = approval.plan?.ref;
    if (ref === undefined) return { status: 'rejected', reasons: ['no-bound-plan'] };
    if (!isRegularFileInside(root, ref)) return { status: 'rejected', reasons: ['plan-changed'] };
    const file = path.join(root, ...ref.split('/'));
    const current = readBounded(file, MAX_PLAN_BYTES)!.toString('utf8');
    if (!markersIn(current).qa) return { status: 'rejected', reasons: ['qa-marker-missing'] };
    if (markerPhases(current).includes(phase)) return { status: 'applied', path: ref };
    if (readPhaseName(root, runId) === 'closed') return closedRejection(runId, [ref]);
    const marked = appendMarker(current, phase, now().toISOString().slice(0, 10));
    if (!markerPhases(marked).includes(phase)) return { status: 'rejected', reasons: ['plan-unwritable'] };
    replaceFile(file, marked, 0o644);
    return { status: 'applied', path: ref };
}
