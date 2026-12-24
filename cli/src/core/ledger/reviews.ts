// cli/src/core/ledger/reviews.ts
//
// Línea de tiempo de revisiones (LED-01) y atribución de hallazgos (LED-02). Las
// revisiones son líneas añadidas al ledger de la rama: nunca se reescriben, y una
// revisión limpia o interrumpida queda registrada igual que una con hallazgos.
import fs from 'fs';
import { appendLedgerLine, archivedLedgers, ledgerPath } from './store';
import { LEDGER_REVIEW_KIND, parseLedgerReviewRecord, type LedgerEntry, type LedgerReviewRecord, type ReviewResult } from './types';

const MAX_LEDGER_BYTES = 4 * 1024 * 1024;

export type ReviewStatus = ReviewResult | 'incomplete' | 'conflicting';

export interface LedgerReview {
    reviewId: string;
    status: ReviewStatus;
    runId: string | null;
    phase: string | null;
    scope: string | null;
    role: string | null;
    lens: string | null;
    round: number | null;
    version: string | null;
    /** `null` is unknown; a clean review found zero. */
    findingCount: number | null;
    requestedModel: string | null;
    observedModel: string | null;
    startedAt: string | null;
    endedAt: string | null;
}

export function addReviewRecord(cwd: string, branch: string, input: Record<string, unknown>): LedgerReviewRecord {
    const record = parseLedgerReviewRecord({ ...input, kind: LEDGER_REVIEW_KIND });
    if (!record) throw new Error('invalid ledger review: check the identifiers, round, version, result and finding count');
    appendLedgerLine(cwd, ledgerPath(cwd, branch), `${JSON.stringify(record)}\n`);
    return record;
}

function readRecords(file: string): LedgerReviewRecord[] {
    let stat: fs.Stats;
    try { stat = fs.lstatSync(file); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
    }
    if (!stat.isFile() || stat.size > MAX_LEDGER_BYTES) throw new Error('unsafe ledger source');
    return fs.readFileSync(file, 'utf-8').split('\n').flatMap((line) => {
        let value: unknown;
        try { value = JSON.parse(line); } catch { return []; }
        const record = parseLedgerReviewRecord(value);
        return record ? [record] : [];
    });
}

const START_FIELDS = ['runId', 'phase', 'scope', 'role', 'lens', 'round', 'version', 'requestedModel'] as const;

/** What a repeated line must agree on to be the same event. */
const meaning = (record: LedgerReviewRecord): string => JSON.stringify(record.event === 'start'
    ? START_FIELDS.map((field) => record[field] ?? null)
    : [record.result, record.findingCount ?? (record.result === 'clean' ? 0 : null), record.observedModel ?? null]);

function fold(records: LedgerReviewRecord[]): LedgerReview {
    const start = records.find((record) => record.event === 'start');
    const end = records.find((record) => record.event === 'end');
    const conflicting = records.some((record) => meaning(record) !== meaning(record.event === 'start' ? start! : end!));
    const result = end?.result ?? null;
    return {
        reviewId: records[0].reviewId,
        status: conflicting ? 'conflicting' : result ?? 'incomplete',
        runId: start?.runId ?? end?.runId ?? null, phase: start?.phase ?? null, scope: start?.scope ?? null, role: start?.role ?? null,
        lens: start?.lens ?? null, round: start?.round ?? null, version: start?.version ?? null,
        findingCount: conflicting ? null : end?.findingCount ?? (result === 'clean' ? 0 : null),
        requestedModel: start?.requestedModel ?? null, observedModel: end?.observedModel ?? null,
        startedAt: start?.at ?? null, endedAt: end?.at ?? null,
    };
}

/** One row per review, in order of first appearance; `archived` also reads the rotated ledgers. */
export function listReviews(cwd: string, branch: string, options: { archived?: boolean } = {}): LedgerReview[] {
    const files = [...(options.archived ? archivedLedgers(cwd, branch) : []), ledgerPath(cwd, branch)];
    const byId = new Map<string, LedgerReviewRecord[]>();
    for (const record of files.flatMap(readRecords)) byId.set(record.reviewId, [...(byId.get(record.reviewId) ?? []), record]);
    return [...byId.values()].map(fold);
}

export interface Attribution {
    cause: string;
    exposure: string | null;
    /** `coincident` and `exclusive` need a shared version; otherwise nothing is claimed. */
    kind: 'coincident' | 'exclusive' | 'unattributed';
    reviewIds: string[];
    entryIds: string[];
}

const COMPLETED: readonly ReviewStatus[] = ['clean', 'changes-requested'];

/**
 * Agrupa los hallazgos con causa confirmada por causa y versión expuesta. Dos
 * revisiones con la misma causa sobre la misma versión coinciden; una sola es
 * exclusiva solo si otra revisión completada del mismo alcance vio esa versión y
 * no la reportó. Una línea de archivo compartida no dice nada.
 */
export function attribute(entries: readonly LedgerEntry[], reviews: readonly LedgerReview[]): Attribution[] {
    const groups = new Map<string, LedgerEntry[]>();
    for (const entry of entries) {
        if (entry.polarity !== 'finding' || !entry.resolved?.cause) continue;
        const key = JSON.stringify([entry.resolved.cause, entry.exposure ?? null]);
        groups.set(key, [...(groups.get(key) ?? []), entry]);
    }
    return [...groups.values()].map((group) => {
        const cause = group[0].resolved!.cause!;
        const exposure = group[0].exposure ?? null;
        const reviewIds = [...new Set(group.flatMap((entry) => (entry.reviewId ? [entry.reviewId] : [])))].sort();
        const scopes = new Set(reviews.filter((review) => reviewIds.includes(review.reviewId)).map((review) => review.scope));
        const silent = exposure !== null && reviews.some((review) => !reviewIds.includes(review.reviewId) && review.version === exposure
            && scopes.has(review.scope) && COMPLETED.includes(review.status));
        const kind = exposure === null || reviewIds.length === 0 ? 'unattributed' as const
            : reviewIds.length > 1 ? 'coincident' as const : silent ? 'exclusive' as const : 'unattributed' as const;
        return { cause, exposure, kind, reviewIds, entryIds: group.flatMap((entry) => (entry.id ? [entry.id] : [])) };
    });
}
