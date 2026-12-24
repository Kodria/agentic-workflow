// cli/src/core/audit/cursor.ts
//
// Cursor operativo de un log JSONL. Puro.
// `digest` cubre todo el prefijo verificado: cualquier byte alterado, aunque no
// cambie el tamaño, se detecta antes de anexar, reanudar o leer. Comprobarlo es
// solo hashear; el historial no se vuelve a interpretar, porque `keys` basta para
// reconocer un reintento. Un cursor atrasado avanza con las líneas posteriores al
// prefijo, y solo si el prefijo que ya conocía sigue intacto.
import { AuditError, MAX_EVENTS, contentDigest, parseAuditEvent, sha256, type AuditEvent } from './schema';

export interface AuditCursor {
    seq: number;
    bytes: number;
    /** sha256 de los primeros `bytes` bytes. */
    digest: string;
    /** eventId → huella del contenido. */
    keys: Record<string, string>;
}

export const emptyCursor = (): AuditCursor => ({ seq: 0, bytes: 0, digest: sha256(''), keys: {} });

/** Suma una línea ya validada; `digest` se sella después sobre el contenido completo. `keys` se muta. */
export function advanceCursor(cursor: AuditCursor, event: AuditEvent, lineBytes: number): AuditCursor {
    cursor.keys[event.eventId] = contentDigest(event);
    return { seq: event.seq, bytes: cursor.bytes + lineBytes, digest: cursor.digest, keys: cursor.keys };
}

export const verifiesPrefix = (content: Buffer, cursor: AuditCursor): boolean =>
    content.length >= cursor.bytes && sha256(content.subarray(0, cursor.bytes)) === cursor.digest;

export interface Recovery {
    cursor: AuditCursor;
    /** Bytes tras la última línea completa: un corte a medio escribir. */
    partial: Buffer | null;
}

/**
 * Comprueba el prefijo de `known` y avanza con las líneas posteriores. Falla
 * cerrado si el prefijo cambió o si una línea completa no es el siguiente evento
 * de esta ejecución. Una cola sin salto se devuelve aparte, sin tocarla.
 */
export function recoverCursor(content: Buffer, known: AuditCursor, runId: string): Recovery {
    const divergent = (): AuditError => new AuditError('log-divergent', 'audit log diverges from the verified prefix');
    if (!verifiesPrefix(content, known)) throw divergent();
    let cursor: AuditCursor = { ...known, keys: { ...known.keys } };
    let offset = known.bytes;
    for (let end = content.indexOf(0x0a, offset); end >= 0; end = content.indexOf(0x0a, offset)) {
        const line = content.subarray(offset, end + 1);
        let raw: unknown;
        try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(line)) as unknown; } catch { throw divergent(); }
        const event = parseAuditEvent(raw);
        if (!event || event.runId !== runId || event.seq !== cursor.seq + 1 || event.seq > MAX_EVENTS || Object.prototype.hasOwnProperty.call(cursor.keys, event.eventId)) throw divergent();
        cursor = advanceCursor(cursor, event, line.length);
        offset = end + 1;
    }
    cursor.digest = sha256(content.subarray(0, cursor.bytes));
    return { cursor, partial: offset < content.length ? content.subarray(offset) : null };
}

const HEX = /^[0-9a-f]{64}$/;
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isPlain = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

export function parseCursor(raw: unknown): AuditCursor | undefined {
    if (!isPlain(raw)) return undefined;
    const { seq, bytes, digest, keys } = raw;
    if (!isCount(seq) || !isCount(bytes) || typeof digest !== 'string' || !HEX.test(digest) || !isPlain(keys)) return undefined;
    if (!Object.entries(keys).every(([key, value]) => /^[0-9a-f]{32}$/.test(key) && typeof value === 'string' && HEX.test(value))) return undefined;
    return { seq, bytes, digest, keys: keys as Record<string, string> };
}
