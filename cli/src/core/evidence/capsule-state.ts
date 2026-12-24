// cli/src/core/evidence/capsule-state.ts
//
// Índice efímero y privado de las cápsulas de un run, en
// `<git-common-dir>/awm/cycles/<runId>/capsule/`: identidades, huellas y decisiones.
// Nunca guarda cláusulas, fuentes ni respuestas (Evidence Capsule v1: no persistir
// cuerpos); las cápsulas se recalculan en cada entrega.
import path from 'path';
import { checkoutAt, lockedRun } from '../audit/custody';
import { readBounded, replaceFile, safeDirectory } from '../audit/store';
import { parseJsonNoDuplicate } from '../plan/json';
import { AuditError } from '../audit/schema';

const STATE_SCHEMA = 'awm-capsule-state/v1';
const MAX_STATE_BYTES = 1024 * 1024;
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
const MAX_REMEMBERED = 256;
/** Una huella por obligación y entrega: cabe en el índice y lo olvidado solo amplía. */
const MAX_TREES = 2048;

export type RetrievalResult = 'resolved' | 'denied' | 'not-found';
export interface RetrievalEntry { ref: string; source: string; result: RetrievalResult; }
export interface ObligationState {
    /** Candidato de la última entrega. */
    candidate: string;
    /** Dictámenes acreditados de ese revisor al entregar: uno nuevo cierra la invocación. */
    verdicts: number;
    /** Un elemento por lote recuperado, en orden de petición. */
    batches: RetrievalEntry[][];
    /** Lotes pedidos en esta invocación, aunque su detalle ya no se guarde. */
    requests?: number;
}
export interface CapsuleState {
    schema: typeof STATE_SCHEMA;
    /** Bases de evidencia ya preparadas: identifica la reutilización (LED-04). */
    keys: string[];
    obligations: Record<string, ObligationState>;
    /** Huella con la que el journal sellaría un dictamen → candidato entregado con ese árbol. */
    judged: Record<string, string>;
    /** Base de cada slice que el controlador declaró antes del trabajo. */
    sliceBases: Record<string, string>;
    /** `alcance|huella del informe` → candidato para el que se entregó por primera vez. */
    reports: Record<string, string>;
}
/** Lo que un candidato cambiaba respecto a su base, para aislar el delta de una corrección. */
export interface CandidateManifest { base: string; changes: Record<string, string>; }

export interface CapsuleStore {
    state: CapsuleState;
    manifest: (candidate: string) => CandidateManifest | null;
    /** Publica el índice y el manifiesto del candidato entregado. */
    save: (candidate: string, manifest: CandidateManifest) => void;
}

const manifestName = (candidate: string): string => `candidate-${candidate.replace(/^sha256:/, '')}.json`;

function readJson<T>(file: string, limit: number): T | null {
    const content = readBounded(file, limit);
    if (content === null) return null;
    try { return parseJsonNoDuplicate(content.toString('utf8')) as T; }
    catch { throw new AuditError('invalid-state', 'the capsule index of the run is not valid'); }
}

const written = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8');

/**
 * Lo que no se podría volver a leer no se escribe. Si no cabe, se descarta el detalle de las
 * obligaciones más antiguas, conservando cuántas veces pidieron; en último término, ellas.
 */
function serialized(state: CapsuleState): string {
    let size = written(state) + 1;
    const oldest = Object.keys(state.obligations);
    for (const key of oldest) {
        if (size <= MAX_STATE_BYTES) break;
        const obligation = state.obligations[key];
        const stripped = { ...obligation, requests: obligation.requests ?? obligation.batches.length, batches: [] };
        size -= written(obligation) - written(stripped);
        state.obligations[key] = stripped;
    }
    for (const key of oldest) {
        if (size <= MAX_STATE_BYTES) break;
        size -= written({ [key]: state.obligations[key] }) - 1;
        delete state.obligations[key];
    }
    return `${JSON.stringify(state)}\n`;
}

const bounded = <T>(entries: Array<[string, T]>, limit = MAX_REMEMBERED): Record<string, T> => Object.fromEntries(entries.slice(-limit));

/** Lee y actualiza el índice bajo el lock del run: dos entregas simultáneas no se pisan. */
export function withCapsuleStore<T>(cwd: string, runId: string, use: (store: CapsuleStore) => T): T {
    const checkout = checkoutAt(cwd);
    return lockedRun(checkout, runId, (_run, assertHeld) => {
        const directory = safeDirectory(checkout.commonDir, ['awm', 'cycles', runId, 'capsule'], true)!;
        const file = path.join(directory, 'state.json');
        const stored = readJson<CapsuleState>(file, MAX_STATE_BYTES);
        if (stored !== null && stored.schema !== STATE_SCHEMA) throw new AuditError('invalid-state', 'the capsule index of the run is not valid');
        const state: CapsuleState = stored ?? { schema: STATE_SCHEMA, keys: [], obligations: {}, judged: {}, sliceBases: {}, reports: {} };
        return use({
            state,
            manifest: (candidate) => readJson<CandidateManifest>(path.join(directory, manifestName(candidate)), MAX_MANIFEST_BYTES),
            save: (candidate, manifest) => {
                state.keys = state.keys.slice(-MAX_REMEMBERED);
                state.reports = bounded(Object.entries(state.reports));
                state.judged = bounded(Object.entries(state.judged), MAX_TREES);
                const content = `${JSON.stringify(manifest)}\n`;
                assertHeld();
                // Sin manifiesto el siguiente delta es desconocido y amplía: nunca se recorta.
                if (Buffer.byteLength(content, 'utf8') <= MAX_MANIFEST_BYTES) replaceFile(path.join(directory, manifestName(candidate)), content);
                replaceFile(file, serialized(state));
            },
        });
    });
}
