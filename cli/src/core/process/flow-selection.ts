// cli/src/core/process/flow-selection.ts
// Resolución de un flujo como función pura: sin disco, sin almacenamiento y sin
// bloquear fases. El snapshot conserva la definición completa (ramas incluidas),
// así que una revisión posterior del índice instalado no reinterpreta el pasado.
// Las decisiones solo se añaden. La proyección usa la última de `cli` o `provider`
// para cada hecho; una declaración de `agent` nunca la sustituye ni relaja un paso.
//
// Lo que no se sabe es `unknown`: ni se inventa una ruta ni se impone el ciclo largo.
// Ningún hecho se deduce de otro (p. ej. `plan.present` no implica `plan.required`).
import {
    FLOW_FACTS, boundedDiagnostic, deepFreeze, flowDigest, hasExactKeys, isFlowFact, isFlowId, isFlowStepId, validateFlowDefinition,
    type FlowCondition, type FlowFact, type FlowIndex, type FlowKind, type FlowRejection, type FlowRepeat, type FlowStep,
} from './flow-index';

export const FLOW_SNAPSHOT_SCHEMA = 'awm-flow-snapshot/v1';
const MAX_DECISIONS = 4096;
const MAX_EXCEPTIONS = 256;
const MAX_TEXT = 256;
const ORIGINS = ['cli', 'provider', 'agent'] as const;
const UNAVAILABLE: readonly unknown[] = ['source-unavailable', 'flow-not-found', 'invalid-flow', 'duplicate-flow'];

export type FlowTruth = boolean | 'unknown';
export type FlowDecisionOrigin = typeof ORIGINS[number];
export interface FlowDecision { readonly fact: Exclude<FlowFact, 'always'>; readonly value: boolean; readonly origin: FlowDecisionOrigin; }
/** Excepción de proyecto a un paso de una revisión concreta, con razón tipada y procedencia. */
export interface FlowException {
    readonly flowId: string;
    readonly revision: number;
    readonly stepId: string;
    readonly reason: string;
    readonly source: string;
}
export type FlowUnavailableReason = 'source-unavailable' | 'flow-not-found' | FlowRejection;
export interface FlowSnapshot {
    readonly schema: typeof FLOW_SNAPSHOT_SCHEMA;
    readonly flowId: string;
    readonly state: 'selected' | 'unknown';
    /** Solo si `state` es `unknown`. */
    readonly reason?: FlowUnavailableReason;
    readonly revision?: number;
    readonly digest?: string;
    readonly source?: string;
    readonly steps: readonly FlowStep[];
    readonly exceptions: readonly FlowException[];
    readonly decisions: readonly FlowDecision[];
    readonly diagnostics: readonly string[];
}
export type FlowStepStatus = 'required' | 'optional' | 'not-applicable' | 'excepted' | 'unknown';
export type FlowStepReason =
    | 'condition-false' | 'condition-unknown' | 'project-exception' | 'exception-revision-mismatch'
    | 'step-not-declared' | FlowUnavailableReason;
export interface FlowStepProjection {
    readonly id: string;
    readonly phase: string;
    readonly kind: FlowKind;
    readonly repeat: FlowRepeat;
    readonly status: FlowStepStatus;
    readonly reason?: FlowStepReason;
    /** Orígenes de los hechos que decidieron la condición; vacío si ninguno. */
    readonly decidedBy: readonly FlowDecisionOrigin[];
    /** Hechos de la condición aún sin observar. */
    readonly unknownFacts?: readonly FlowFact[];
    readonly exception?: FlowException;
    /** Predecesores que siguen en la ruta elegida. */
    readonly predecessors: readonly string[];
}
export interface FlowProjection {
    readonly flowId: string;
    readonly state: 'selected' | 'unknown';
    readonly reason?: FlowUnavailableReason;
    readonly revision?: number;
    readonly digest?: string;
    readonly steps: readonly FlowStepProjection[];
}

/** Lógica de tres valores: en `all` domina falso, en `any` verdadero, `not` conserva unknown. */
export function evaluateFlowCondition(when: FlowCondition, facts: ReadonlyMap<string, boolean>): FlowTruth {
    if (typeof when === 'string') return when === 'always' ? true : facts.get(when) ?? 'unknown';
    if ('not' in when) {
        const operand = evaluateFlowCondition(when.not, facts);
        return operand === 'unknown' ? 'unknown' : !operand;
    }
    const dominant = 'any' in when;
    const results = ('all' in when ? when.all : when.any).map((operand) => evaluateFlowCondition(operand, facts));
    if (results.includes(dominant)) return dominant;
    return results.includes('unknown') ? 'unknown' : !dominant;
}

function referencedFacts(when: FlowCondition, into: Set<FlowFact>): Set<FlowFact> {
    if (typeof when === 'string') into.add(when);
    else if ('not' in when) referencedFacts(when.not, into);
    else for (const operand of 'all' in when ? when.all : when.any) referencedFacts(operand, into);
    return into;
}

type FlowView = ReadonlyMap<string, FlowDecision>;
const STRICTNESS = (truth: FlowTruth): number => (truth === false ? 0 : truth === 'unknown' ? 1 : 2);

/**
 * Lecturas posibles de los hechos. La primera solo tiene lo que decidieron `cli` o
 * `provider`; las demás añaden, prefijo a prefijo, lo que el agente declaró sobre
 * hechos que nadie más decidió. Cada paso toma la más exigente, así que el agente
 * puede añadir obligaciones pero nunca retirarlas, ni siquiera las que él añadió.
 */
function factViews(decisions: readonly FlowDecision[]): FlowView[] {
    const authoritative = new Map(decisions.filter((d) => d.origin !== 'agent').map((d) => [d.fact as string, d]));
    const views: FlowView[] = [authoritative];
    const current = new Map(authoritative);
    const seen = new Set<string>();
    for (const decision of decisions) {
        if (decision.origin !== 'agent' || authoritative.has(decision.fact)) continue;
        current.set(decision.fact, decision);
        const key = FLOW_FACTS.map((fact) => current.get(fact)?.value ?? '').join('|');
        if (!seen.has(key)) {
            seen.add(key);
            views.push(new Map(current));
        }
    }
    return views;
}

function parseDecision(raw: unknown): FlowDecision | undefined {
    if (!hasExactKeys(raw, ['fact', 'value', 'origin'])) return undefined;
    const { fact, value, origin } = raw;
    if (!isFlowFact(fact) || fact === 'always' || typeof value !== 'boolean' || !(ORIGINS as readonly unknown[]).includes(origin)) return undefined;
    return { fact, value, origin: origin as FlowDecisionOrigin };
}

function isBoundedText(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= MAX_TEXT && !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value);
}

function parseException(raw: unknown): FlowException | undefined {
    if (!hasExactKeys(raw, ['flowId', 'revision', 'stepId', 'reason', 'source'])) return undefined;
    const { flowId, revision, stepId, reason, source } = raw;
    // La razón es un código, con la misma forma que un ID de paso: nunca prosa libre.
    if (!isFlowId(flowId) || !Number.isSafeInteger(revision) || (revision as number) < 1
        || !isFlowStepId(stepId) || !isFlowStepId(reason) || !isBoundedText(source)) return undefined;
    return { flowId, revision: revision as number, stepId, reason, source };
}

/** Una excepción solo relaja: ante cualquier duda se descarta y el paso sigue previsto. */
function applicableExceptions(raw: unknown, flowId: string, revision: number | undefined, steps: readonly FlowStep[]): { exceptions: FlowException[]; diagnostics: string[] } {
    const exceptions: FlowException[] = [];
    const diagnostics: string[] = [];
    if (raw === undefined) return { exceptions, diagnostics };
    if (!Array.isArray(raw) || raw.length > MAX_EXCEPTIONS) {
        return { exceptions, diagnostics: [`exceptions must be a list of at most ${MAX_EXCEPTIONS} entries; none applied`] };
    }
    const declared = new Set(steps.map((step) => step.id));
    for (const [position, candidate] of raw.entries()) {
        const exception = parseException(candidate);
        if (!exception) diagnostics.push(`exception ${position + 1} is malformed; not applied`);
        else if (exception.flowId !== flowId) continue;
        else if (exception.revision === revision && !declared.has(exception.stepId)) {
            diagnostics.push(boundedDiagnostic(`exception ${position + 1} names undeclared step ${exception.stepId}; not applied`));
        } else exceptions.push(exception);
    }
    return { exceptions, diagnostics };
}

export interface OpenFlowOptions {
    /** Hechos ya observados al abrir: `FlowDecision` validados en runtime. */
    readonly facts?: readonly unknown[];
    /** Excepciones de proyecto sin validar (p. ej. `flows[]` de la política). */
    readonly exceptions?: unknown;
}

/** Añade una decisión sin reescribir las anteriores. Lanza ante una entrada no reconocida. */
export function addFlowDecision(snapshot: FlowSnapshot, decision: unknown): FlowSnapshot {
    const parsed = parseDecision(decision);
    if (!parsed) throw new Error('flow decision must be exactly { fact, value: boolean, origin: cli|provider|agent } with a declared fact');
    if (snapshot.decisions.length >= MAX_DECISIONS) throw new Error('flow decision limit reached');
    return deepFreeze({ ...snapshot, decisions: [...snapshot.decisions, parsed] });
}

/** Fija las expectativas aplicables de un flujo. Un flujo ausente o roto queda `unknown`. */
export function openFlowSelection(index: FlowIndex, flowId: string, options: OpenFlowOptions = {}): FlowSnapshot {
    if (!isFlowId(flowId)) throw new Error('flowId must be a lowercase slug of at most 64 characters');
    const unavailable: FlowUnavailableReason | undefined = index.unavailable
        ? 'source-unavailable'
        : index.rejected.find((entry) => entry.flowId === flowId)?.reason;
    const flow = unavailable ? undefined : index.flows.find((entry) => entry.flowId === flowId);
    const { exceptions, diagnostics } = applicableExceptions(options.exceptions, flowId, flow?.revision, flow?.steps ?? []);
    const base = { schema: FLOW_SNAPSHOT_SCHEMA, flowId } as const;
    const snapshot: FlowSnapshot = flow
        // Copia: el snapshot no comparte estructura con el índice del que salió.
        ? { ...base, state: 'selected', revision: flow.revision, digest: flow.digest, source: flow.source, steps: structuredClone(flow.steps), exceptions, decisions: [], diagnostics }
        : { ...base, state: 'unknown', reason: unavailable ?? 'flow-not-found', steps: [], exceptions, decisions: [], diagnostics };
    return (options.facts ?? []).reduce<FlowSnapshot>(addFlowDecision, deepFreeze(snapshot));
}

export function projectFlow(snapshot: FlowSnapshot): FlowProjection {
    const views = factViews(snapshot.decisions).map((decided) => ({
        decided,
        values: new Map(Array.from(decided, ([fact, decision]) => [fact, decision.value])),
    }));
    const resolved = snapshot.steps.map((step) => {
        let chosen = views[0];
        let truth = evaluateFlowCondition(step.when, chosen.values);
        for (const view of views.slice(1)) {
            const candidate = evaluateFlowCondition(step.when, view.values);
            if (STRICTNESS(candidate) > STRICTNESS(truth)) [chosen, truth] = [view, candidate];
        }
        const referenced = [...referencedFacts(step.when, new Set())].filter((fact) => fact !== 'always');
        const decidedBy = [...new Set(referenced.flatMap((fact) => chosen.decided.get(fact)?.origin ?? []))];
        const matching = snapshot.exceptions.filter((exception) => exception.stepId === step.id);
        const exact = matching.find((exception) => exception.revision === snapshot.revision);
        let status: FlowStepStatus = step.kind === 'optional' ? 'optional' : 'required';
        let extra: Pick<FlowStepProjection, 'reason' | 'unknownFacts' | 'exception'> = {};
        if (truth === false) {
            status = 'not-applicable';
            extra = { reason: 'condition-false' };
        } else if (exact) {
            status = 'excepted';
            extra = { reason: 'project-exception', exception: exact };
        } else if (matching.length > 0) {
            status = 'unknown';
            extra = { reason: 'exception-revision-mismatch', exception: matching[0] };
        } else if (truth === 'unknown') {
            status = 'unknown';
            extra = { reason: 'condition-unknown', unknownFacts: referenced.filter((fact) => !chosen.values.has(fact)) };
        }
        return { step, status, decidedBy, extra };
    });
    const offRoute = new Set(resolved.filter((r) => r.status === 'not-applicable' || r.status === 'excepted').map((r) => r.step.id));
    return deepFreeze({
        flowId: snapshot.flowId,
        state: snapshot.state,
        ...(snapshot.reason ? { reason: snapshot.reason } : {}),
        ...(snapshot.revision !== undefined ? { revision: snapshot.revision, digest: snapshot.digest } : {}),
        steps: resolved.map(({ step, status, decidedBy, extra }) => ({
            id: step.id, phase: step.phase, kind: step.kind, repeat: step.repeat, status, decidedBy, ...extra,
            predecessors: step.after.filter((id) => !offRoute.has(id)),
        })),
    });
}

/** Veredicto de un paso; uno no declarado, o de un flujo no disponible, es `unknown`. */
export function flowStepStatus(projection: FlowProjection, stepId: string): FlowStepProjection | { id: string; status: 'unknown'; reason: FlowStepReason } {
    return projection.steps.find((step) => step.id === stepId)
        ?? { id: stepId, status: 'unknown', reason: projection.reason ?? 'step-not-declared' };
}

const BASE_KEYS = ['schema', 'flowId', 'state', 'steps', 'exceptions', 'decisions', 'diagnostics'];

function parseList<T>(raw: unknown, max: number, parse: (item: unknown) => T | undefined): T[] | undefined {
    if (!Array.isArray(raw) || raw.length > max) return undefined;
    const parsed = raw.map(parse);
    return parsed.every((item) => item !== undefined) ? parsed as T[] : undefined;
}

/**
 * Restaura un snapshot persistido. Se revalida entero y el digest debe
 * corresponder a sus pasos: detecta corrupción, no autentica el origen.
 */
export function parseFlowSnapshot(raw: unknown): { snapshot?: FlowSnapshot; diagnostics: string[] } {
    const reject = (message: string): { diagnostics: string[] } => ({ diagnostics: [`invalid flow snapshot: ${message}`] });
    const selected = hasExactKeys(raw, [...BASE_KEYS, 'revision', 'digest', 'source']) && raw.state === 'selected';
    const unknown = hasExactKeys(raw, [...BASE_KEYS, 'reason']) && raw.state === 'unknown';
    if (!selected && !unknown) return reject('unrecognized shape or state');
    const value = raw as Record<string, unknown>;
    const { flowId } = value;
    if (value.schema !== FLOW_SNAPSHOT_SCHEMA || !isFlowId(flowId)) return reject('unrecognized schema or flowId');
    const decisions = parseList(value.decisions, MAX_DECISIONS, parseDecision);
    const exceptions = parseList(value.exceptions, MAX_EXCEPTIONS, (item) => {
        const exception = parseException(item);
        return exception?.flowId === flowId ? exception : undefined;
    });
    const diagnostics = parseList(value.diagnostics, MAX_EXCEPTIONS, (item) => (typeof item === 'string' && item.length <= 1024 ? item : undefined));
    if (!decisions || !exceptions || !diagnostics) return reject('decisions, exceptions or diagnostics are malformed');
    const base = { schema: FLOW_SNAPSHOT_SCHEMA, flowId } as const;
    if (unknown) {
        if (!UNAVAILABLE.includes(value.reason) || !Array.isArray(value.steps) || value.steps.length !== 0) return reject('unknown snapshot cannot carry steps');
        return { snapshot: deepFreeze({ ...base, state: 'unknown', reason: value.reason as FlowUnavailableReason, steps: [], exceptions, decisions, diagnostics }), diagnostics: [] };
    }
    const { flow } = validateFlowDefinition({ flowId, revision: value.revision, steps: value.steps });
    if (!flow) return reject('steps are outside the flow grammar');
    if (flowDigest(flow) !== value.digest) return reject('digest does not match the steps');
    if (!isBoundedText(value.source)) return reject('source is malformed');
    return {
        snapshot: deepFreeze({ ...base, state: 'selected', revision: flow.revision, digest: value.digest as string, source: value.source, steps: flow.steps, exceptions, decisions, diagnostics }),
        diagnostics: [],
    };
}
