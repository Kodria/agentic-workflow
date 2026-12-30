// cli/src/core/ledger/retro.ts
//
// La transición de la retro (diseño §6.3): consultar la auditoría por sus metadatos, registrar la
// intención y el aviso, archivar el ledger de la rama bajo la ejecución y solo entonces marcar el
// plan. Repetirla reconcilia con lo ya hecho. No lanza ningún sensor ni prueba.
import fs from 'fs';
import path from 'path';
import { appendRunEvents } from '../audit/binding';
import { AUDIT_SEGMENTS, checkoutAt } from '../audit/custody';
import { operationOf } from '../audit/events';
import { leafStat, safeDirectory } from '../audit/store';
import { sealLocked } from '../evidence/approval';
import { externalCompleted } from '../evidence/external-progress';
import { readApproval, readPhaseName } from '../evidence/approval-record';
import { verifyDelivery } from '../evidence/delivery';
import { closedRejection, insertMarker } from '../evidence/post-qa';
import { detailsFor, type ReasonDetail } from '../evidence/reasons';
import { readRetroRecord, writeRetroRecord, type AuditWarning, type RetroRecord } from '../evidence/store';
import { reviewsIn, type ReviewStatus } from './reviews';
import { archiveRunLedger, detectBranch, entriesIn, ledgerPath, runArchivePath, runPendingPath } from './store';

/** Solo metadatos: que haya un archivo corriente y no vacío. No se abre ni se interpreta. */
export function probeAudit(root: string, runId: string): AuditWarning | null {
    try {
        const directory = safeDirectory(root, AUDIT_SEGMENTS, false);
        const stats = directory === null ? null : leafStat(path.join(directory, `${runId}.jsonl`));
        if (stats === null) return 'audit-missing';
        return stats.size > BigInt(0) ? null : 'audit-empty';
    } catch {
        return 'audit-unavailable';
    }
}

/** Lo que dice el ledger antes de archivarse. Una revisión limpia cuenta aparte de una sin resultado. */
export interface LedgerFacts { findings: number; wins: number; deferredOpen: number; reviews: Record<ReviewStatus, number>; }

/** Con `runId`, incluye lo que esa ejecución ya archivó. */
export function ledgerFacts(cwd: string, branch: string, runId?: string): LedgerFacts {
    const files = [...(runId === undefined ? [] : [runArchivePath(cwd, branch, runId)]), ledgerPath(cwd, branch)];
    const entries = entriesIn(files);
    const reviews: Record<ReviewStatus, number> = {
        clean: 0, 'changes-requested': 0, interrupted: 0, 'no-response': 0, unknown: 0, incomplete: 0, conflicting: 0,
    };
    for (const review of reviewsIn(files)) reviews[review.status] += 1;
    return {
        findings: entries.filter((entry) => entry.polarity === 'finding').length,
        wins: entries.filter((entry) => entry.polarity === 'win').length,
        deferredOpen: entries.filter((entry) => entry.deferred !== undefined && entry.resolved === undefined).length,
        reviews,
    };
}

/** Lo único que la entrega rechaza y la retro deja pasar con un aviso: no escribe en ese registro. */
const TOLERATED: readonly string[] = ['audit-unreadable'];

export type RetroOutcome = { archiveCount: number; warnings: AuditWarning[] } & (
    /** `ledger` es `null` si no pudo leerse; `path` es el plan marcado, `null` sin plan. */
    | { status: 'applied'; retroComplete: true; ledger: LedgerFacts | null; archive: string | null; path: string | null }
    | { status: 'rejected'; retroComplete: false; reasons: string[]; details: ReasonDetail[] }
);

const relative = (root: string, file: string): string => path.relative(root, file).split(path.sep).join('/');

const archiveCount = (root: string, branch: string, runId: string): number => (fs.existsSync(runArchivePath(root, branch, runId)) ? 1 : 0);

/** Un paso fallido: las rutas que lo sostienen, el paso siguiente y la causa sin rutas absolutas. */
function failure(runId: string, reason: string, paths: string[], error?: unknown): { reasons: string[]; details: ReasonDetail[] } {
    const [detail] = detailsFor([reason], new Map([[reason, new Set(paths)]]), runId);
    const { code, message } = (error ?? {}) as NodeJS.ErrnoException;
    const cause = code ?? message;
    return { reasons: [reason], details: [{ ...detail, ...(cause === undefined ? {} : { next: `${detail.next} (cause: ${cause})` }) }] };
}

/** El hecho de la retro en la auditoría, una sola vez. No se recrea una auditoría perdida. */
function recordPhase(root: string, runId: string, seal: string): AuditWarning | null {
    const unusable = probeAudit(root, runId);
    if (unusable !== null) return unusable;
    try {
        appendRunEvents(root, runId, 'cli', [{ type: 'phase.end', phase: 'retro', operationId: operationOf('retro-finish', seal), data: { outcome: 'completed' } }]);
        return null;
    } catch {
        return 'audit-unavailable';
    }
}

const including = (warnings: readonly AuditWarning[], found: AuditWarning | null): AuditWarning[] =>
    [...new Set([...warnings, ...(found === null ? [] : [found])])];

function transition(root: string, runId: string, now: () => Date, unreadable: AuditWarning | null): RetroOutcome {
    const approval = readApproval(root, runId)!;
    const prior = readRetroRecord(root, runId);
    // La intención ya registrada para este sello fija la rama y los avisos; otro sello empieza otra retro.
    let record: RetroRecord = prior?.seal === approval.digest ? prior : {
        seal: approval.digest, branch: detectBranch(root),
        warnings: including(prior?.warnings ?? [], probeAudit(root, runId)), complete: false,
    };
    record = { ...record, warnings: including(record.warnings, unreadable) };
    const { branch } = record;
    const [active, archive, pending] = [ledgerPath(root, branch), runArchivePath(root, branch, runId), runPendingPath(root, branch, runId)]
        .map((file) => relative(root, file));
    const rejected = (refusal: { reasons: string[]; details: ReasonDetail[] }): RetroOutcome => (
        { status: 'rejected', retroComplete: false, archiveCount: archiveCount(root, branch, runId), warnings: record.warnings, ...refusal }
    );

    if (approval.plan?.bundleDigest && !externalCompleted(root, approval).includes('docs')) {
        return rejected({ reasons: ['docs-pending'], details: detailsFor(['docs-pending'], new Map(), runId) });
    }
    writeRetroRecord(root, runId, record);
    // También al repetir una retro terminada: lo anotado después entra en el archivo de la ejecución.
    try {
        archiveRunLedger(root, branch, runId);
    } catch (error) {
        return rejected(failure(runId, 'ledger-archive-failed', [active, archive, pending], error));
    }
    let facts: LedgerFacts | null = null;
    try { facts = ledgerFacts(root, branch, runId); } catch { /* archivado, pero ilegible: no se inventan cuentas */ }

    const plan = approval.plan?.bundleDigest ? null : approval.plan?.ref ?? null;
    if (plan !== null) {
        try {
            const marked = insertMarker(root, runId, 'retro', now, TOLERATED);
            if (marked.status === 'rejected') return rejected({ reasons: marked.reasons, details: marked.details ?? detailsFor(marked.reasons, new Map([[marked.reasons[0], new Set([plan])]]), runId) });
        } catch (error) {
            return rejected(failure(runId, 'plan-write-failed', [plan], error));
        }
    }

    if (!record.complete) {
        record = { ...record, warnings: including(record.warnings, recordPhase(root, runId, approval.digest)), complete: true };
        writeRetroRecord(root, runId, record);
    }
    const archives = archiveCount(root, branch, runId);
    return {
        status: 'applied', retroComplete: true, archiveCount: archives, warnings: record.warnings,
        ledger: facts, archive: archives === 0 ? null : archive, path: plan,
    };
}

/**
 * Cierra la retro de una ejecución sellada: un archivo operativo por ejecución y una marca. Sin una
 * entrega intacta no se escribe nada; un registro de auditoría que no se lee solo se avisa (RET-06).
 */
export function finishRetro(cwd: string, runId: string, now: () => Date = () => new Date()): RetroOutcome {
    const delivery = verifyDelivery(cwd, runId);
    const root = checkoutAt(cwd).root.path;
    if (!delivery.reasons.every((reason) => TOLERATED.includes(reason))) {
        const known = delivery.approved ? readRetroRecord(root, runId) : null;
        return {
            status: 'rejected', retroComplete: false, archiveCount: known === null ? 0 : archiveCount(root, known.branch, runId),
            warnings: known?.warnings ?? [], reasons: delivery.reasons, details: delivery.details,
        };
    }
    // Una retro que no llegó a terminar antes del cierre ya no se hace: la entrega está fijada.
    if (readPhaseName(root, runId) === 'closed' && readRetroRecord(root, runId)?.complete !== true) {
        const { reasons, details } = closedRejection(runId);
        return { status: 'rejected', retroComplete: false, archiveCount: 0, warnings: readRetroRecord(root, runId)?.warnings ?? [], reasons, details: details! };
    }
    const unreadable = delivery.reasons.length === 0 ? null : 'audit-unavailable';
    return sealLocked(root, runId, () => transition(root, runId, now, unreadable));
}
