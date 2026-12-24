// cli/src/core/process/flow-index.ts
// Índice de flujos `AWM:FLOW v1`: extracción de bloques delimitados, validación de
// la gramática cerrada compartida con el registry y composición del índice.
//
// Puro: recibe texto y devuelve datos; quien lee del disco es core/orchestrators.ts.
// Un bloque es contenido no confiable de un registry y nunca se evalúa ni se
// interpreta más allá de la gramática. Todo lo no reconocido deja el flujo fuera
// del índice (el consumidor lo ve como `unknown`), sin añadir bloqueos de fase.
import crypto from 'crypto';
import { parseJsonNoDuplicate } from '../plan/json';
import { sanitizeDiagnosticText } from '../text';

export const FLOW_OPEN = '<!-- AWM:FLOW v1 -->';
export const FLOW_CLOSE = '<!-- /AWM:FLOW -->';

/** Vocabulario cerrado de hechos booleanos de v1. `always` es constante. */
export const FLOW_FACTS = [
    'always', 'route.development', 'route.debugging', 'change.required', 'plan.required', 'plan.present', 'slice.created',
    'fix.requested', 'review.required', 'qa.required', 'ui.changed', 'design.available',
    'journal.present', 'docs.required', 'retro.required', 'delivery.integrate', 'record.required', 'policy.approved',
] as const;
export type FlowFact = typeof FLOW_FACTS[number];
export const FLOW_REPEATS = ['once', 'slice', 'round'] as const;
export type FlowRepeat = typeof FLOW_REPEATS[number];
export const FLOW_KINDS = ['required', 'conditional', 'optional'] as const;
export type FlowKind = typeof FLOW_KINDS[number];

/** `depth` cuenta operadores anidados; un hecho suelto tiene profundidad 0. */
export const FLOW_LIMITS = Object.freeze({
    steps: 256, depth: 8, operands: 32, blockBytes: 128 * 1024, blocksPerDocument: 16,
});
const MAX_DIAGNOSTICS = 50;
const MAX_PROBLEMS = 10;
const MAX_DIAGNOSTIC_LENGTH = 300;

export type FlowCondition =
    | FlowFact
    | { readonly all: readonly FlowCondition[] }
    | { readonly any: readonly FlowCondition[] }
    | { readonly not: FlowCondition };

export interface FlowStep {
    readonly id: string;
    readonly phase: string;
    /** Predecesores permitidos. */
    readonly after: readonly string[];
    /** Sucesores alternativos; cada uno debe declarar este paso en su `after`. */
    readonly alternatives: readonly string[];
    readonly repeat: FlowRepeat;
    readonly when: FlowCondition;
    readonly kind: FlowKind;
}
export interface FlowDefinition { readonly flowId: string; readonly revision: number; readonly steps: readonly FlowStep[]; }
export interface FlowEntry extends FlowDefinition { readonly digest: string; readonly source: string; }
export type FlowRejection = 'invalid-flow' | 'duplicate-flow';
export interface FlowIndex {
    readonly flows: readonly FlowEntry[];
    readonly rejected: readonly { readonly flowId: string; readonly reason: FlowRejection }[];
    /** Alguna fuente presente no se pudo leer, admitir o interpretar: no se sabe qué revisión rige. */
    readonly unavailable: boolean;
    readonly diagnostics: readonly string[];
}
/** Documento ya leído; `source` es una etiqueta portable, nunca una ruta absoluta. */
export interface FlowSource { readonly source: string; readonly text: string; }

const FLOW_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const STEP_ID = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;

export function isFlowId(value: unknown): value is string {
    return typeof value === 'string' && value.length <= 64 && FLOW_ID.test(value);
}
export function isFlowStepId(value: unknown): value is string {
    return typeof value === 'string' && value.length <= 64 && STEP_ID.test(value);
}
export function isFlowFact(value: unknown): value is FlowFact {
    return (FLOW_FACTS as readonly unknown[]).includes(value);
}

/** Objeto con exactamente esas claves propias; `__proto__` cuenta como clave ajena. */
export function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        && Object.keys(value).length === keys.length
        && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

export function deepFreeze<T>(value: T): T {
    if (value !== null && typeof value === 'object') {
        for (const child of Object.values(value)) deepFreeze(child);
        Object.freeze(value);
    }
    return value;
}

export function boundedDiagnostic(text: string): string {
    const clean = sanitizeDiagnosticText(text);
    return clean.length > MAX_DIAGNOSTIC_LENGTH ? `${clean.slice(0, MAX_DIAGNOSTIC_LENGTH)}…` : clean;
}

function parseCondition(raw: unknown, depth: number): FlowCondition | undefined {
    if (typeof raw === 'string') return isFlowFact(raw) ? raw : undefined;
    if (depth >= FLOW_LIMITS.depth) return undefined;
    if (hasExactKeys(raw, ['not'])) {
        const operand = parseCondition(raw.not, depth + 1);
        return operand === undefined ? undefined : { not: operand };
    }
    const operator = hasExactKeys(raw, ['all']) ? 'all' : hasExactKeys(raw, ['any']) ? 'any' : undefined;
    if (!operator) return undefined;
    const operands = (raw as Record<string, unknown>)[operator];
    if (!Array.isArray(operands) || operands.length === 0 || operands.length > FLOW_LIMITS.operands) return undefined;
    const parsed: FlowCondition[] = [];
    for (const operand of operands) {
        const condition = parseCondition(operand, depth + 1);
        if (condition === undefined) return undefined;
        parsed.push(condition);
    }
    return operator === 'all' ? { all: parsed } : { any: parsed };
}

function parseReferences(raw: unknown): string[] | undefined {
    if (!Array.isArray(raw) || raw.length > FLOW_LIMITS.steps || !raw.every(isFlowStepId)) return undefined;
    return new Set(raw).size === raw.length ? [...raw] : undefined;
}

function parseStep(raw: unknown): FlowStep | string {
    if (!hasExactKeys(raw, ['id', 'phase', 'after', 'alternatives', 'repeat', 'when', 'kind'])) {
        return 'must have exactly id, phase, after, alternatives, repeat, when and kind';
    }
    if (!isFlowStepId(raw.id)) return 'has an invalid id';
    if (!isFlowStepId(raw.phase)) return 'has an invalid phase';
    const after = parseReferences(raw.after);
    const alternatives = parseReferences(raw.alternatives);
    if (!after || !alternatives) return 'has invalid or repeated references';
    if (!(FLOW_REPEATS as readonly unknown[]).includes(raw.repeat)) return 'has an invalid repeat';
    if (!(FLOW_KINDS as readonly unknown[]).includes(raw.kind)) return 'has an invalid kind';
    const when = parseCondition(raw.when, 0);
    if (when === undefined) return 'has a condition outside the closed grammar or its limits';
    return { id: raw.id, phase: raw.phase, after, alternatives, repeat: raw.repeat as FlowRepeat, when, kind: raw.kind as FlowKind };
}

/** Las aristas `after` deben formar un DAG: la repetición se declara con `repeat`, no con ciclos. */
function isAcyclic(steps: readonly FlowStep[]): boolean {
    const pending = new Map(steps.map((step) => [step.id, step.after.length]));
    const successors = new Map<string, string[]>(steps.map((step) => [step.id, []]));
    for (const step of steps) for (const before of step.after) successors.get(before)!.push(step.id);
    const ready = steps.filter((step) => step.after.length === 0).map((step) => step.id);
    for (let next = 0; next < ready.length; next += 1) {
        for (const id of successors.get(ready[next])!) {
            const left = pending.get(id)! - 1;
            pending.set(id, left);
            if (left === 0) ready.push(id);
        }
    }
    return ready.length === steps.length;
}

export interface FlowValidation {
    /** Presente solo si la definición completa es válida; en forma canónica. */
    readonly flow?: FlowDefinition;
    /** Presente si el ID es legible aunque el resto se rechace. */
    readonly flowId?: string;
    readonly problems: string[];
}

export function validateFlowDefinition(raw: unknown): FlowValidation {
    const claimed = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>).flowId : undefined;
    const flowId = isFlowId(claimed) ? claimed : undefined;
    const reject = (...problems: string[]): FlowValidation => ({ ...(flowId ? { flowId } : {}), problems: problems.slice(0, MAX_PROBLEMS) });
    if (!hasExactKeys(raw, ['flowId', 'revision', 'steps'])) return reject('flow must have exactly flowId, revision and steps');
    if (!flowId) return reject('flowId is invalid');
    if (!Number.isSafeInteger(raw.revision) || (raw.revision as number) < 1) return reject('revision must be a positive integer');
    if (!Array.isArray(raw.steps) || raw.steps.length === 0 || raw.steps.length > FLOW_LIMITS.steps) {
        return reject(`steps must list 1 to ${FLOW_LIMITS.steps} steps`);
    }
    const steps: FlowStep[] = [];
    const byId = new Map<string, FlowStep>();
    for (const [position, candidate] of raw.steps.entries()) {
        const step = parseStep(candidate);
        if (typeof step === 'string') return reject(`step ${position + 1} ${step}`);
        if (byId.has(step.id)) return reject(`duplicate step id ${step.id}`);
        byId.set(step.id, step);
        steps.push(step);
    }
    const problems: string[] = [];
    for (const step of steps) {
        for (const ref of [...step.after, ...step.alternatives]) {
            if (!byId.has(ref)) problems.push(`${step.id} references undeclared step ${ref}`);
            else if (ref === step.id) problems.push(`${step.id} references itself`);
        }
        for (const next of step.alternatives) {
            if (byId.has(next) && !byId.get(next)!.after.includes(step.id)) problems.push(`${step.id} offers ${next}, which does not allow it as predecessor`);
        }
    }
    if (problems.length > 0) return reject(...problems);
    if (!isAcyclic(steps)) return reject('step predecessors must be acyclic');
    return { flow: { flowId, revision: raw.revision as number, steps }, flowId, problems: [] };
}

/** Identidad del contenido; solo es estable sobre definiciones en forma canónica. */
export function flowDigest(flow: FlowDefinition): string {
    return crypto.createHash('sha256')
        .update(JSON.stringify({ flowId: flow.flowId, revision: flow.revision, steps: flow.steps }), 'utf8')
        .digest('hex');
}

const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF]/g;
/** Cualquier comentario que parezca un delimitador de flujo, bien escrito o no. */
const MARKERISH = /^<!?-+[ \t]*(?:\/[ \t]*)?AWM[ \t:_-]*FLOW/i;
const OPENER = /^ {0,3}<!-- AWM:FLOW v1 -->[ \t]*$/;
const CLOSER = /^ {0,3}<!-- \/AWM:FLOW -->[ \t]*$/;
/** Posible cerca anidada: en la línea de un ítem de lista, o sangrada 4 o más. */
const NESTED_FENCE = /^([ \t]*)((?:[-*+]|\d{1,9}[.)])[ \t]+)?(`{3,}|~{3,})/;
const NESTED_CLOSER = /^(`{3,}|~{3,})[ \t]*$/;

function columns(prefix: string): number {
    let column = 0;
    for (const character of prefix) column += character === '\t' ? 4 - (column % 4) : 1;
    return column;
}

interface Fence { character: string; length: number; hidMarker: boolean; }

function nestedFence(line: string): Fence & { column: number } | undefined {
    const match = NESTED_FENCE.exec(line);
    if (!match || (match[2] === undefined && columns(match[1]) < 4)) return undefined;
    if (match[3][0] === '`' && line.slice(match[0].length).includes('`')) return undefined;
    const column = columns(line.slice(0, match[0].length - match[3].length));
    return { character: match[3][0], length: match[3].length, column, hidMarker: false };
}

/**
 * Cuerpos de los bloques de un documento Markdown. Los delimitadores ocupan su
 * propia línea; dentro de cercas de código (también anidadas en listas) o en mitad
 * de la prosa son ejemplos.
 * Un delimitador casi correcto o desparejado invalida el documento entero.
 */
export function extractFlowBlocks(text: string): { blocks: string[]; problems: string[] } {
    const blocks: string[] = [];
    const problems: string[] = [];
    const problem = (line: number, message: string): void => {
        if (problems.length < MAX_PROBLEMS) problems.push(`line ${line}: ${message}`);
    };
    let fence: Fence | undefined;
    let nested: (Fence & { column: number }) | undefined;
    let body: string[] | undefined;
    const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
    for (const [position, line] of lines.entries()) {
        const markerish = MARKERISH.test(line.replace(INVISIBLE, '').trimStart());
        if (body) {
            if (CLOSER.test(line)) {
                const joined = body.join('\n');
                if (Buffer.byteLength(joined, 'utf8') > FLOW_LIMITS.blockBytes) problem(position + 1, 'flow block exceeds maximum size');
                else if (blocks.length >= FLOW_LIMITS.blocksPerDocument) problem(position + 1, 'too many flow blocks');
                else blocks.push(joined);
                body = undefined;
                continue;
            }
            if (markerish) problem(position + 1, 'nested or malformed marker inside a flow block');
            body.push(line);
            continue;
        }
        if (nested) {
            const content = line.trimStart();
            if (content === '') continue;
            if (columns(line.slice(0, line.length - content.length)) >= nested.column) {
                const closer = NESTED_CLOSER.exec(content);
                if (closer && closer[1][0] === nested.character && closer[1].length >= nested.length) nested = undefined;
                else if (markerish) nested.hidMarker = true;
                continue;
            }
            nested = undefined; // terminó el ítem: la línea se lee como de nivel superior
        }
        const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line);
        const info = marker ? line.slice(marker[0].length) : '';
        if (fence) {
            if (marker && marker[1][0] === fence.character && marker[1].length >= fence.length && info.trim() === '') fence = undefined;
            else if (markerish) fence.hidMarker = true;
            continue;
        }
        if (marker && (marker[1][0] !== '`' || !info.includes('`'))) {
            fence = { character: marker[1][0], length: marker[1].length, hidMarker: false };
            continue;
        }
        nested = nestedFence(line);
        if (nested || !markerish) continue;
        if (OPENER.test(line)) body = [];
        else if (CLOSER.test(line)) problem(position + 1, 'closing marker without an opening one');
        else problem(position + 1, `unrecognized flow marker; expected exactly "${FLOW_OPEN}" or "${FLOW_CLOSE}"`);
    }
    if (body) problem(lines.length, 'flow block is not closed');
    if (fence?.hidMarker || nested?.hidMarker) problem(lines.length, 'unclosed code fence hides a flow marker');
    return problems.length > 0 ? { blocks: [], problems } : { blocks, problems };
}

/** El cuerpo es el objeto JSON, solo o dentro de una única cerca `json`. */
function blockJson(body: string): string {
    const trimmed = body.trim();
    const opening = /^```(?:json)?[ \t]*\n/.exec(trimmed);
    return opening && trimmed.endsWith('\n```') ? trimmed.slice(opening[0].length, -4) : trimmed;
}

/**
 * Compone el índice. Un `flowId` roto o declarado con contenidos distintos queda
 * rechazado. Un delimitador anómalo, o un bloque ilegible o sin `flowId`, descarta
 * su documento y deja el índice entero como no disponible: no se puede saber qué
 * flujo declaraba.
 */
export function composeFlowIndex(sources: readonly FlowSource[], initialDiagnostics: readonly string[] = [], unavailable = false): FlowIndex {
    const diagnostics: string[] = [];
    const note = (message: string): void => {
        if (diagnostics.length < MAX_DIAGNOSTICS) diagnostics.push(boundedDiagnostic(message));
    };
    initialDiagnostics.forEach(note);
    const flows = new Map<string, FlowEntry>();
    const rejected = new Map<string, FlowRejection>();
    let broken = unavailable;
    for (const { source, text } of sources) {
        const extracted = extractFlowBlocks(text);
        for (const message of extracted.problems) note(`${source}: ${message}`);
        if (extracted.problems.length > 0) broken = true;
        const declared: FlowEntry[] = [];
        let unattributable = false;
        for (const body of extracted.blocks) {
            let raw: unknown;
            try {
                raw = parseJsonNoDuplicate(blockJson(body));
            } catch (error) {
                note(`${source}: flow block is not valid JSON without duplicate keys (${error instanceof Error ? error.message : String(error)})`);
                unattributable = true;
                continue;
            }
            const { flow, flowId, problems } = validateFlowDefinition(raw);
            if (!flow) {
                note(`${source}: invalid flow${flowId ? ` ${flowId}` : ''} — ${problems.join('; ')}`);
                if (flowId) rejected.set(flowId, 'invalid-flow');
                else unattributable = true;
                continue;
            }
            declared.push({ ...flow, digest: flowDigest(flow), source });
        }
        if (unattributable) {
            broken = true;
            continue;
        }
        for (const entry of declared) {
            const known = flows.get(entry.flowId);
            if (!known) flows.set(entry.flowId, entry);
            else if (known.digest !== entry.digest) {
                note(`${source}: flow ${entry.flowId} differs from the one declared by ${known.source}`);
                if (!rejected.has(entry.flowId)) rejected.set(entry.flowId, 'duplicate-flow');
            }
        }
    }
    return deepFreeze({
        flows: Array.from(flows.values()).filter((flow) => !rejected.has(flow.flowId)),
        rejected: Array.from(rejected, ([flowId, reason]) => ({ flowId, reason })),
        unavailable: broken,
        diagnostics,
    });
}
