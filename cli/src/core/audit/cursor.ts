// cli/src/core/audit/cursor.ts
//
// Cursor operativo de un log JSONL: recorre solo lo que hace falta. Puro.
// `chain` encadena las huellas de las líneas, así que un prefijo alterado no se
// puede confundir con el verificado; `keys` evita releer el historial para
// reconocer un reintento. Un cursor perdido o atrasado se reconstruye desde el
// archivo, y solo si el prefijo que ya conocía sigue intacto.
import { AuditError, MAX_EVENTS, contentDigest, parseAuditEvent, sha256, type AuditEvent } from './schema';

export interface AuditCursor {
    seq: number;
    bytes: number;
    chain: string;
    /** Última línea, para comprobar la cola sin leer el archivo entero. */
    tail: { offset: number; digest: string } | null;
    /** Identidad bigint del archivo publicado. */
    file: { dev: string; ino: string } | null;
    /** eventId → huella del contenido. */
    keys: Record<string, string>;
}

export const emptyCursor = (): AuditCursor => ({ seq: 0, bytes: 0, chain: sha256(''), tail: null, file: null, keys: {} });

/** Avanza el cursor con una línea ya validada (incluido su salto). `keys` se muta: el cursor es del llamador. */
export function advanceCursor(cursor: AuditCursor, event: AuditEvent, line: Buffer): AuditCursor {
    const digest = sha256(line);
    cursor.keys[event.eventId] = contentDigest(event);
    return {
        seq: event.seq, bytes: cursor.bytes + line.length, chain: sha256(cursor.chain + digest),
        tail: { offset: cursor.bytes, digest }, file: cursor.file, keys: cursor.keys,
    };
}

export interface Recovery {
    cursor: AuditCursor;
    /** Bytes tras la última línea completa: un corte a medio escribir. */
    partial: Buffer | null;
}

/**
 * Reconstruye el cursor desde el contenido. Falla cerrado si el prefijo que
 * `known` ya había verificado cambió, o si una línea completa no es el siguiente
 * evento de esta ejecución. Una cola sin salto se devuelve aparte, sin tocarla.
 */
export function recoverCursor(content: Buffer, known: AuditCursor, runId: string): Recovery {
    const divergent = (): AuditError => new AuditError('log-divergent', 'audit log diverges from the verified prefix');
    let cursor = emptyCursor();
    let offset = 0;
    for (let end = content.indexOf(0x0a, offset); end >= 0; end = content.indexOf(0x0a, offset)) {
        const line = content.subarray(offset, end + 1);
        let raw: unknown;
        try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(line)) as unknown; } catch { throw divergent(); }
        const event = parseAuditEvent(raw);
        if (!event || event.runId !== runId || event.seq !== cursor.seq + 1 || event.seq > MAX_EVENTS || Object.prototype.hasOwnProperty.call(cursor.keys, event.eventId)) throw divergent();
        cursor = advanceCursor(cursor, event, line);
        offset = end + 1;
        if (cursor.seq === known.seq && (cursor.chain !== known.chain || cursor.bytes !== known.bytes)) throw divergent();
    }
    if (cursor.seq < known.seq) throw divergent();
    return { cursor: { ...cursor, file: known.file }, partial: offset < content.length ? content.subarray(offset) : null };
}

const HEX = /^[0-9a-f]{64}$/;
const DECIMAL = /^-?[0-9]{1,40}$/;
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isPlain = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

export function parseCursor(raw: unknown): AuditCursor | undefined {
    if (!isPlain(raw)) return undefined;
    const { seq, bytes, chain, tail, file, keys } = raw;
    if (!isCount(seq) || !isCount(bytes) || typeof chain !== 'string' || !HEX.test(chain) || !isPlain(keys)) return undefined;
    if (tail !== null && (!isPlain(tail) || !isCount(tail.offset) || typeof tail.digest !== 'string' || !HEX.test(tail.digest))) return undefined;
    if (file !== null && (!isPlain(file) || typeof file.dev !== 'string' || !DECIMAL.test(file.dev) || typeof file.ino !== 'string' || !DECIMAL.test(file.ino))) return undefined;
    if (!Object.entries(keys).every(([key, value]) => /^[0-9a-f]{32}$/.test(key) && typeof value === 'string' && HEX.test(value))) return undefined;
    return { seq, bytes, chain, tail: tail as AuditCursor['tail'], file: file as AuditCursor['file'], keys: keys as Record<string, string> };
}
