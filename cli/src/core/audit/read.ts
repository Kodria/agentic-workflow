// cli/src/core/audit/read.ts
//
// Lectura de una ejecución. Sin custodia local solo se lee el archivo versionado.
import fs from 'fs';
import path from 'path';
import { AUDIT_SEGMENTS, assertRootPresent, auditFileAt, checkoutAt, lockedRun } from './custody';
import { verifiesPrefix } from './cursor';
import { readOwner, samePlace, type RunState } from './owner';
import { AUDIT_DIR, AuditError, MAX_AUDIT_BYTES, auditRelativePath, isRunId, type AuditEvent } from './schema';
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

/**
 * Los archivos de auditoría de este checkout que su escritor puede atribuirse byte a
 * byte (diseño §9): una huella de evidencia puede descontarlos. Se comprueba archivo
 * por archivo; uno editado por fuera, ajeno o ilegible no aparece.
 */
export function attributableAuditFiles(root: string): string[] {
    let names: string[];
    try { names = fs.readdirSync(path.join(root, ...AUDIT_SEGMENTS)).slice(0, 256); } catch { return []; }
    return names.filter((name) => name.endsWith('.jsonl') && isRunId(name.slice(0, -'.jsonl'.length))).filter((name) => {
        const runId = name.slice(0, -'.jsonl'.length);
        try {
            const checkout = checkoutAt(root);
            return lockedRun(checkout, runId, ({ owner }) => {
                if (!samePlace(owner.root, checkout.root)) return false;
                const file = auditFileAt(owner.root, runId, false);
                const content = file === null ? null : readBounded(file, MAX_AUDIT_BYTES);
                if (content === null) return false;
                const normalized = toLf(content);
                return normalized.length === owner.cursor.bytes && verifiesPrefix(normalized, owner.cursor);
            });
        } catch {
            return false;
        }
    }).sort().map((name) => `${AUDIT_DIR}/${name}`);
}
