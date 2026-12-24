// cli/src/core/audit/read.ts
//
// Lectura de una ejecución. Sin custodia local solo se lee el archivo versionado.
import fs from 'fs';
import path from 'path';
import { AUDIT_SEGMENTS, assertRootPresent, auditFileAt, checkoutAt, heldEvents, lockedRun, runDir } from './custody';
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
            return { owner, content: file === null ? null : readBounded(file, MAX_AUDIT_BYTES), held: owner ? heldEvents(directory!, owner) : [] };
        };
        const { owner, content, held } = directory === null ? snapshot() : withLock(path.join(directory, 'lock'), snapshot);
        if (content === null) throw new AuditError('run-not-found', 'no audit record for this run in this checkout');
        const read = readAuditLog(content, runId);
        // Con custodia local, lo leído tiene que conservar el prefijo que el escritor verificó.
        if (owner && !verifiesPrefix(toLf(content), owner.cursor)) read.diagnostics.unshift('audit log diverges from the verified prefix');
        // Los controles anotados y aún no escritos también son localizables (OBS-03).
        read.events.push(...held);
        return { runId, ...read, custody: owner ? 'local' : 'none', state: owner?.state ?? null };
    });
}

/** Lo que una huella descuenta se pasa a git como argumentos: acotado. */
const MAX_ATTRIBUTABLE = 256;

/**
 * Los archivos de auditoría de este checkout que su escritor puede atribuirse byte a
 * byte (diseño §9): una huella de evidencia puede descontarlos. Se comprueba archivo
 * por archivo; uno editado por fuera, ajeno o ilegible no aparece. La cota se aplica
 * a los que este checkout custodia, con las ejecuciones abiertas primero.
 */
export function attributableAuditFiles(root: string): string[] {
    let checkout: ReturnType<typeof checkoutAt>;
    let names: string[];
    try {
        names = fs.readdirSync(path.join(root, ...AUDIT_SEGMENTS)).filter((name) => name.endsWith('.jsonl') && isRunId(name.slice(0, -'.jsonl'.length)));
        if (names.length === 0) return [];
        checkout = checkoutAt(root);
    } catch {
        return [];
    }
    const held = names.flatMap((name) => {
        const runId = name.slice(0, -'.jsonl'.length);
        try {
            const owner = readOwner(runDir(checkout, runId), runId);
            if (!owner || !samePlace(owner.root, checkout.root)) return [];
            return [{ runId, closed: owner.state === 'closed', written: fs.statSync(path.join(root, ...AUDIT_SEGMENTS, name)).mtimeMs }];
        } catch {
            return [];
        }
    }).sort((left, right) => Number(left.closed) - Number(right.closed) || right.written - left.written);
    const found: string[] = [];
    for (const { runId } of held) {
        if (found.length === MAX_ATTRIBUTABLE) break;
        try {
            const attributable = lockedRun(checkout, runId, ({ owner }) => {
                if (!samePlace(owner.root, checkout.root)) return false;
                const file = auditFileAt(owner.root, runId, false);
                const content = file === null ? null : readBounded(file, MAX_AUDIT_BYTES);
                if (content === null) return false;
                const normalized = toLf(content);
                return normalized.length === owner.cursor.bytes && verifiesPrefix(normalized, owner.cursor);
            });
            if (attributable) found.push(`${AUDIT_DIR}/${runId}.jsonl`);
        } catch {
            // Sin custodia comprobable no se descuenta.
        }
    }
    return found.sort();
}
