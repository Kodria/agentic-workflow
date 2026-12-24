// cli/src/core/audit/read.ts
//
// Lectura de una ejecución. Sin custodia local solo se lee el archivo versionado.
import path from 'path';
import { AUDIT_SEGMENTS, assertRootPresent, auditFileAt, checkoutAt } from './custody';
import { verifiesPrefix } from './cursor';
import { readOwner, samePlace, type RunState } from './owner';
import { AuditError, MAX_AUDIT_BYTES, auditRelativePath, type AuditEvent } from './schema';
import { leafStat, readAuditLog, readBounded, safeDirectory, sanitized, toLf, withLock } from './store';

export interface RunRead {
    runId: string;
    events: AuditEvent[];
    diagnostics: string[];
    /** `none`: solo se leyó el archivo versionado; sin estado local no se certifica nada. */
    custody: 'local' | 'none';
    state: RunState | null;
}

/**
 * Registro y log se toman juntos bajo el lock de la ejecución, para no ver una
 * escritura a medias; el contenido se interpreta ya sin lock.
 */
export function readRun(cwd: string, runId: string): RunRead {
    return sanitized(() => {
        const relative = auditRelativePath(runId);
        const checkout = checkoutAt(cwd);
        const directory = safeDirectory(checkout.commonDir, ['awm', 'cycles', runId], false);
        const snapshot = () => {
            const record = directory === null ? null : readOwner(directory, runId);
            const owner = record && samePlace(record.repository, checkout.repository) ? record : null;
            let file: string | null = null;
            if (owner && (owner.state === 'pending' || owner.state === 'moving')) file = path.join(directory!, 'queue.jsonl');
            else if (owner) {
                try { assertRootPresent(owner.root); file = auditFileAt(owner.root, runId, false); } catch { file = null; }
            }
            if (file === null || !leafStat(file)) file = safeDirectory(checkout.root.path, AUDIT_SEGMENTS, false) === null ? null : path.join(checkout.root.path, relative);
            return { owner, content: file === null ? null : readBounded(file, MAX_AUDIT_BYTES) };
        };
        const { owner, content } = directory === null ? snapshot() : withLock(path.join(directory, 'lock'), snapshot);
        if (content === null) throw new AuditError('run-not-found', 'no audit record for this run in this checkout');
        const read = readAuditLog(content, runId);
        // Con custodia local, lo leído tiene que conservar el prefijo que el escritor verificó.
        if (owner && !verifiesPrefix(toLf(content), owner.cursor)) read.diagnostics.unshift('audit log diverges from the verified prefix');
        return { runId, ...read, custody: owner ? 'local' : 'none', state: owner?.state ?? null };
    });
}
