// cli/src/core/evidence/verdict-receipt.ts
//
// El recibo del dictamen en la raíz vinculada (diseño §3.2). Solo vale si coincide
// con el registro privado; aquí se compone, se publica sin sobrescribir y se retira.
import fs from 'fs';
import path from 'path';
import { sha256 } from '../audit/schema';
import { publishExclusive, readBounded, safeDirectory, toLf } from '../audit/store';
import { parseJsonNoDuplicate } from '../plan/json';
import { ignoreEvidence } from './approval-record';
import { MAX_RECORD_BYTES, type DispatchRecord, type ReturnSource } from './dispatch-record';

export const RECEIPT_SCHEMA = 'awm-verdict-receipt/v1';

const receiptSegments = (runId: string): string[] => ['.awm', 'evidence', 'cycles', runId, 'verdicts'];

export function receiptFile(root: string, runId: string, dispatchId: string, create: boolean): string | null {
    if (create) ignoreEvidence(root);
    const directory = safeDirectory(root, receiptSegments(runId), create);
    return directory === null ? null : path.join(directory, `${dispatchId}.json`);
}

function receiptContent(record: DispatchRecord, source: ReturnSource, receivedAt: string): string {
    return `${JSON.stringify({
        schema: RECEIPT_SCHEMA, runId: record.runId, dispatchId: record.dispatchId, reviewId: record.dispatchId, scope: record.scope,
        role: record.role, lens: record.lens, round: record.round, phase: record.phase, provider: record.provider, sessionRef: `sha256:${record.session}`,
        hostVersion: record.hostVersion,
        candidateDigest: record.candidateDigest, planDigest: record.planDigest, implementers: record.implementers,
        reviewerId: record.identity, result: record.result, findingIds: record.findingIds, receivedAt,
        assurance: 'local-bound', source,
    })}\n`;
}

/**
 * El recibo que dejó un intento que murió antes de guardar el registro: vale solo
 * si dice exactamente lo que se iba a publicar, salvo cuándo se recibió.
 */
function adoptableReceipt(file: string, record: DispatchRecord, source: ReturnSource): string | null {
    const found = readBounded(file, MAX_RECORD_BYTES);
    if (found === null) return null;
    const content = toLf(found).toString('utf8');
    let receivedAt: unknown;
    try { receivedAt = (parseJsonNoDuplicate(content) as { receivedAt?: unknown } | null)?.receivedAt; } catch { return null; }
    const dated = typeof receivedAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(receivedAt);
    return dated && content === receiptContent(record, source, receivedAt as string) ? content : null;
}

export function dropReceipt(root: string, record: DispatchRecord): void {
    const file = receiptFile(root, record.runId, record.dispatchId, false);
    if (file !== null) fs.rmSync(file, { force: true });
}

/**
 * Publica el recibo de una reserva acreditada en la raíz vinculada. `false` cuando
 * ya hay uno que dice otra cosa.
 */
export function publishReceipt(root: string, record: DispatchRecord, source: ReturnSource, assertHeld: () => void): boolean {
    const content = receiptContent(record, source, new Date().toISOString());
    const file = receiptFile(root, record.runId, record.dispatchId, true)!;
    assertHeld();
    if (publishExclusive(file, Buffer.from(content, 'utf8'), 0o644) === 'exists') {
        const orphan = adoptableReceipt(file, record, source);
        if (orphan === null) return false;
        record.receiptDigest = sha256(orphan);
        return true;
    }
    record.receiptDigest = sha256(content);
    return true;
}
