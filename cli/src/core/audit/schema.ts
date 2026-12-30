// cli/src/core/audit/schema.ts
//
// Esquema cerrado `awm-audit/v1`. Puro: no toca disco.
//
// Default-deny (CTX-CONSTITUTION-009): no existe ningún campo de texto libre. Cada
// atributo es un ID de forma cerrada, un enum, un digest `sha256:`, un número, la
// ruta de un plan del repositorio o la estructura de flujo ya validada.
// Límite conocido: un ID sigue siendo un token corto elegido por quien escribe, y
// ninguna forma ni filtro reconoce todo secreto corto (p. ej. una contraseña que
// parece una palabra) ni impide cifrar unas pocas palabras en él. Lo no reconocido se rechaza, y el diagnóstico
// nombra solo campos del esquema: jamás repite el valor ni una clave recibida.
import crypto from 'crypto';
import { FLOW_FACTS, FLOW_KINDS, FLOW_REPEATS, isFlowFact, isFlowId, isFlowStepId } from '../process/flow-index';

export const AUDIT_SCHEMA = 'awm-audit/v1';
export const CYCLE_PROTOCOL = 'awm-cycle/v1';
export const AUDIT_DIR = 'docs/awm/audit';
export const MAX_EVENT_BYTES = 64 * 1024;
export const MAX_FLOW_BYTES = 1024 * 1024;
export const MAX_AUDIT_BYTES = 16 * 1024 * 1024;
export const MAX_EVENTS = 10000;
const MAX_LIST = 64;

export type AuditErrorCode =
    | 'invalid-event' | 'invalid-run' | 'run-not-found' | 'not-repository' | 'foreign-repository' | 'wrong-root'
    | 'stale-generation' | 'transfer-pending' | 'already-bound' | 'invalid-destination' | 'destination-occupied'
    | 'destination-divergent' | 'log-divergent' | 'log-missing' | 'event-conflict' | 'limit-exceeded' | 'unsafe-path'
    | 'branch-mismatch' | 'invalid-state' | 'busy' | 'session-collision' | 'invalid-session' | 'closed' | 'incompatible-pair' | 'checkout-present' | 'io';

/** Mensajes siempre estáticos o derivados del esquema: nunca llevan rutas ni valores recibidos. */
export class AuditError extends Error {
    constructor(readonly code: AuditErrorCode, message: string) {
        super(message);
        this.name = 'AuditError';
    }
}

export const AUDIT_ORIGINS = ['cli', 'provider', 'agent'] as const;
export type AuditOrigin = typeof AUDIT_ORIGINS[number];
export const SESSION_PROVIDERS = ['claude-code', 'codex', 'cursor'] as const;
export type SessionProvider = typeof SESSION_PROVIDERS[number];

export interface AuditIds { slice: string | null; dispatch: string | null; session: string | null; }

/** Lo que aporta quien observa; el origen, la secuencia, la hora y la rama los pone el escritor. */
export interface AuditEventInput {
    type: string;
    producer?: string;
    operationId: string;
    ordinal?: number;
    phase?: string | null;
    step?: string | null;
    candidate?: string | null;
    ids?: Partial<AuditIds>;
    data: Record<string, unknown>;
}

export interface AuditEvent {
    schema: typeof AUDIT_SCHEMA;
    runId: string;
    /** Rama efectiva saneada en ese instante; null con `commit` si HEAD está separado. */
    branch: string | null;
    commit: string | null;
    seq: number;
    eventId: string;
    ts: string;
    origin: AuditOrigin;
    producer: string;
    operationId: string;
    ordinal: number;
    type: AuditEventType;
    phase: string | null;
    step: string | null;
    candidate: string | null;
    ids: AuditIds;
    data: Record<string, unknown>;
}

const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** Tramos admitidos en un ID: palabra, número o palabra con un sufijo numérico corto (`S4`, `sha256`, `r1a`, `4o`). */
const ID_PART = /^(?:[a-z]{1,20}|[A-Z]{1,16}|[A-Z][a-z]{1,19}|[0-9]{1,10}|[a-z]{1,8}[0-9]{1,4}[a-z]?|[A-Z]{1,8}[0-9]{1,4}|[0-9]{1,2}[a-z]{1,2})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_ID = 64;
const MAX_ID_PARTS = 6;
const SAFE_LABEL = /^[A-Za-z0-9][A-Za-z0-9._@+-]{0,63}(?:\/[A-Za-z0-9][A-Za-z0-9._@+-]{0,127}){0,4}$/;
/** `CTX-PROCESS-001`, `SRC-S4`, `SRC-CURSOR-HOOK`: palabras y, al final, un número corto. */
const SOURCE_ID = /^(?:CTX|SRC)(?=-)(?:-[A-Z]{1,16}){0,3}(?:-[A-Z]{0,4}[0-9]{1,4})?$/;
const MODEL_PART = '(?:[a-z]{1,12}|[0-9]{1,8}|[0-9][a-z]|v[0-9]{1,2})';
const MODEL_ID = new RegExp(`^(?:claude|gpt|gemini|grok|composer|codex|o[0-9]|us\\.anthropic\\.claude)(?:[.:-]${MODEL_PART}){0,8}(?:\\[[0-9]{1,4}[km]\\])?$`);
/** ID de una entrada del ledger (`generateLedgerEntryId`). */
const LEDGER_ID = /^20[0-9]{6}T[0-9]{6}Z-[0-9a-f]{12}$/;
/** Forma con la que el diseño (§3.2) refiere un hallazgo. */
const FINDING_ID = /^[A-Za-z0-9._:-]{1,96}$/;
const PLAN_NAME = '[a-z0-9]{1,20}(?:[.-][a-z0-9]{1,20})*';
const PLAN_REF = new RegExp(`^docs/plans/(?:${PLAN_NAME}/){0,2}${PLAN_NAME}\\.md$`);
const SEMVER = /^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}(?:-[a-z]{1,12}(?:\.[0-9]{1,6})?)?$/;
export const isCliVersion = (value: unknown): value is string => typeof value === 'string' && SEMVER.test(value);
const SAFE_BRANCH = /^[\p{L}\p{N}._/@+#=,-]{1,255}$/u;
/** Git no admite `:` en un nombre de rama: la referencia opaca no puede chocar con una real. */
const REDACTED_BRANCH = /^redacted:[0-9a-f]{16}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const EVENT_ID = /^[0-9a-f]{32}$/;
const SECRET_PREFIX = /(?:^|[^A-Za-z0-9])(?:sk-|sk_live_|rk_live_|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|glpat-|xox[abposr]-)|AKIA[0-9A-Z]{12}|ASIA[0-9A-Z]{12}|AIza[0-9A-Za-z_-]{20}|eyJ[A-Za-z0-9_-]{8}/;

/** Forma de credencial: prefijo conocido, o un tramo largo que mezcla letras y dígitos sin ser hexadecimal. */
export function looksSecret(value: string): boolean {
    return SECRET_PREFIX.test(value) || value.split(/[^A-Za-z0-9]+/).some((part) =>
        part.length >= 24 && /[0-9]/.test(part) && /[A-Za-z]/.test(part) && !/^[0-9a-f]+$/.test(part));
}

export const isRunId = (value: unknown): value is string => typeof value === 'string' && RUN_ID.test(value);
/** UUID, o a lo sumo seis tramos cortos de forma conocida: lo demás (hex largo, mezcla aleatoria, frases) se rechaza. */
export function isSafeId(value: unknown): value is string {
    if (typeof value !== 'string' || value.length > MAX_ID || looksSecret(value)) return false;
    if (UUID.test(value)) return true;
    const parts = value.split(/[._:-]/);
    return parts.length <= MAX_ID_PARTS && parts.every((part) => ID_PART.test(part));
}
const isLabel = (value: unknown): value is string =>
    typeof value === 'string' && SAFE_LABEL.test(value) && !value.includes('..') && !looksSecret(value);
/**
 * Origen del flujo (nombre de registry, que el usuario no elige al abrir): la etiqueta si tiene
 * forma segura; si no, su huella. El de una excepción, que relaja una obligación, se rechaza.
 */
export const sourceLabel = (value: unknown): string => (isLabel(value) ? value : opaqueRef(String(value)));
/**
 * Referencia persistida de un hallazgo: tal cual si es un ID del ledger o de forma
 * segura; cualquier otro ID que admita el diseño entra solo como huella.
 */
export const findingRef = (value: string): string => (isDigest(value) || LEDGER_ID.test(value) || isSafeId(value) ? value : opaqueRef(value));
/** Solo la forma; que el plan exista lo comprueba el escritor contra el checkout. */
const isPlanRef = (value: unknown): value is string =>
    typeof value === 'string' && value.length <= 256 && (PLAN_REF.test(value) || /^external:[a-f0-9-]{36}:[a-zA-Z0-9][\w.:@-]{0,159}$/.test(value)) && !looksSecret(value);
const isDigest = (value: unknown): value is string => typeof value === 'string' && value.startsWith('sha256:') && HEX64.test(value.slice(7));

export function auditRelativePath(runId: string): string {
    if (!isRunId(runId)) throw new AuditError('invalid-run', 'runId must be a lowercase UUID v4');
    return `${AUDIT_DIR}/${runId}.jsonl`;
}

/** Referencia opaca para identificadores del proveedor que no deben persistirse tal cual. */
export function opaqueRef(value: string): string {
    return `sha256:${sha256(value)}`;
}

export function sha256(value: string | Buffer): string {
    return crypto.createHash('sha256').update(value).digest('hex');
}

/** Una rama con caracteres no admitidos o forma de credencial se persiste como referencia opaca. */
export function sanitizeBranch(branch: string | null): string | null {
    if (branch === null || REDACTED_BRANCH.test(branch)) return branch;
    return SAFE_BRANCH.test(branch) && !looksSecret(branch) ? branch : `redacted:${sha256(branch).slice(0, 16)}`;
}

// ---------------------------------------------------------------------------
// Validadores: devuelven el valor normalizado o `undefined` (rechazo).

type Check = (value: unknown) => unknown;
interface Field { check: Check; required: boolean; omit?: boolean; }
type Shape = Record<string, Field>;

const when = (predicate: (value: unknown) => boolean): Check => (value) => (predicate(value) ? value : undefined);
const id = when(isSafeId);
const oneOf = (...values: string[]): Check => when((value) => values.includes(value as string));
const int = (min: number, max: number): Check => when((value) => Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max);
const count = int(0, Number.MAX_SAFE_INTEGER);
const amount = when((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e12);
const bool = when((value) => typeof value === 'boolean');
const digest = when(isDigest);
const commit = when((value) => typeof value === 'string' && COMMIT.test(value));
const hex64 = when((value) => typeof value === 'string' && HEX64.test(value));
const slug = when((value) => isFlowStepId(value) && !looksSecret(value));
const flowName = when((value) => isFlowId(value) && !looksSecret(value));
const label = when((value) => isDigest(value) || isLabel(value));
const planPath = when(isPlanRef);
const findingId: Check = (value) => (typeof value === 'string' && FINDING_ID.test(value) ? findingRef(value) : undefined);
/** Fase y paso del sobre: slug de flujo y además forma de ID. */
const flowRef = when((value) => isPhaseRef(value));
/** Whether `value` can stand as the phase or step of an event. */
export function isPhaseRef(value: unknown): value is string {
    return isFlowStepId(value) && isSafeId(value);
}
const matching = (pattern: RegExp): Check => when((value) => typeof value === 'string' && value.length <= MAX_ID && pattern.test(value) && !looksSecret(value));
/** `CTX-…` or `SRC-…` as the plan and the constitution name a source. */
export const isSourceId = (value: unknown): value is string =>
    typeof value === 'string' && value.length <= MAX_ID && SOURCE_ID.test(value) && !looksSecret(value);
const sourceId = when((value) => isDigest(value) || isSourceId(value));
const defectClass = when((value) => isSafeId(value) && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value));
const branchName = when((value) => typeof value === 'string' && sanitizeBranch(value) === value);
const list = (item: Check, max = MAX_LIST): Check => (value) => {
    if (!Array.isArray(value) || value.length > max) return undefined;
    const items = value.map(item);
    return items.every((entry) => entry !== undefined) ? items : undefined;
};
const req = (check: Check): Field => ({ check, required: true });
/** Dato que puede desconocerse: la ausencia queda explícita como `null`. */
const opt = (check: Check): Field => ({ check, required: false });
/**
 * Atributo añadido a v1: ausente, no se escribe. Así una línea persistida antes de
 * que existiera se vuelve a construir byte a byte y su reintento sigue siendo el mismo.
 */
const added = (check: Check): Field => ({ check, required: false, omit: true });

const isPlain = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);

/** Valida contra `shape` en el orden del esquema; lanza nombrando solo claves del esquema. */
function record(value: unknown, shape: Shape, at: string): Record<string, unknown> {
    if (!isPlain(value)) throw new AuditError('invalid-event', `${at} must be an object`);
    if (Object.keys(value).some((key) => !Object.prototype.hasOwnProperty.call(shape, key))) {
        throw new AuditError('invalid-event', `${at} has an attribute outside the closed schema`);
    }
    const out: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(shape)) {
        const raw = Object.prototype.hasOwnProperty.call(value, key) ? value[key] : undefined;
        if (raw === undefined || raw === null) {
            if (field.required) throw new AuditError('invalid-event', `${at}.${key} is required`);
            if (!field.omit) out[key] = null;
            continue;
        }
        const parsed = field.check(raw);
        if (parsed === undefined) throw new AuditError('invalid-event', `${at}.${key} is not an accepted value`);
        out[key] = parsed;
    }
    return out;
}

const nested = (shape: Shape): Check => (value) => {
    try { return record(value, shape, 'data'); } catch { return undefined; }
};

function condition(value: unknown, depth: number): unknown {
    if (isFlowFact(value)) return value;
    if (!isPlain(value) || depth >= 8) return undefined;
    const keys = Object.keys(value);
    if (keys.length !== 1) return undefined;
    if (keys[0] === 'not') {
        const operand = condition(value.not, depth + 1);
        return operand === undefined ? undefined : { not: operand };
    }
    if (keys[0] !== 'all' && keys[0] !== 'any') return undefined;
    const operands = list((item) => condition(item, depth + 1), 32)(value[keys[0]]);
    return operands === undefined ? undefined : { [keys[0]]: operands };
}

const flowStep = nested({
    id: req(slug), phase: req(slug), after: req(list(slug, 256)), alternatives: req(list(slug, 256)),
    repeat: req(oneOf(...FLOW_REPEATS)), when: req((value) => condition(value, 0)), kind: req(oneOf(...FLOW_KINDS)),
});
const flowHeader = nested({
    schema: req(oneOf('awm-flow-snapshot/v1')), flowId: req(flowName), state: req(oneOf('selected', 'unknown')),
    reason: opt(oneOf('source-unavailable', 'flow-not-found', 'invalid-flow', 'duplicate-flow')),
    revision: opt(int(1, Number.MAX_SAFE_INTEGER)), digest: opt(hex64), source: opt(label),
    exceptions: req(list(nested({
        flowId: req(flowName), revision: req(int(1, Number.MAX_SAFE_INTEGER)), stepId: req(slug), reason: req(slug), source: req(label),
    }), 256)),
    decisions: req(list(nested({ fact: req(oneOf(...FLOW_FACTS.filter((fact) => fact !== 'always'))), value: req(bool), origin: req(oneOf(...AUDIT_ORIGINS)) }), 256)),
    // Los diagnósticos del índice son prosa y pueden citar rutas: no se persisten.
    diagnostics: req(list(() => undefined, 0)),
});

const severity = oneOf('blocker', 'important', 'minor', 'info');
const reasonCode = oneOf(
    'not-applicable', 'cached', 'timeout', 'missing-tool', 'not-configured', 'user-skip', 'policy', 'dependency-failed', 'interrupted', 'error', 'unknown',
    // Por qué se volvió a entregar contexto a un rol.
    'needs-context', 'repair',
    // Por qué se ejecutó (nunca se reutiliza) u omitió un control solicitado.
    'unknown-inputs', 'deferred',
);
const signalName = oneOf('SIGHUP', 'SIGINT', 'SIGQUIT', 'SIGABRT', 'SIGKILL', 'SIGSEGV', 'SIGPIPE', 'SIGTERM', 'other');
/** Identificador de modelo de forma conocida; lo demás se desconoce, no se persiste. */
export const isModelId = (value: unknown): value is string => typeof value === 'string' && value.length <= MAX_ID && MODEL_ID.test(value) && !looksSecret(value);
const model = when(isModelId);
const guarantee = oneOf('certified', 'not-certified', 'provider-bound', 'local-bound', 'presence-only', 'unverified', 'unknown');
const checkScope = oneOf('task', 'slice', 'branch', 'changed', 'full', 'unknown');
const checkProducer = oneOf('cli', 'provider', 'agent', 'controller', 'hook', 'unknown');
/** Vocabulario de una revisión: el registro, las reservas y el ledger admiten el mismo. */
export const REVIEW_ROLES = ['specification', 'code-quality', 'fidelity', 'quality-lens', 'design-fidelity', 'security', 'controller', 'other'] as const;
export const REVIEW_LENSES = ['security', 'robustness', 'performance', 'maintainability', 'integration', 'testing', 'architecture', 'design', 'general', 'other'] as const;
const reviewRole = oneOf('implementer', ...REVIEW_ROLES);
const reviewLens = oneOf(...REVIEW_LENSES);
/** `selective` o el disparador de contexto completo de Evidence Capsule v1. */
const contextPolicy = oneOf(
    'selective', 'ambiguous', 'security-or-robustness', 'root-configuration', 'public-contract', 'uncertain-cross-cutting-impact',
    'second-context-request', 'legacy-metadata', 'malformed-or-missing-evidence', 'selection-uncertain', 'missing-or-invalid-indexed-source', 'unknown',
);
const usageSource = oneOf('provider', 'host', 'cli', 'controller', 'owner', 'unobservable');
const usageLevel = oneOf('call', 'turn', 'role', 'session', 'run', 'aggregate');

const SHAPES = {
    'run.open': {
        part: req(int(0, 63)), parts: req(int(1, 64)), steps: req(list(flowStep, 256)), flow: opt(flowHeader),
        protocol: opt(oneOf(CYCLE_PROTOCOL)), cliVersion: opt(when(isCliVersion)), indexDigest: opt(hex64), base: opt(commit),
    },
    'run.resume': { generation: req(count) },
    // El motivo es texto libre: aquí solo su huella; el texto queda en el registro local de la ejecución.
    'run.abandon': { reasonDigest: req(digest) },
    'run.close': { decision: req(oneOf('merged', 'pull-request', 'kept', 'discarded', 'unknown')) },
    'custody.transfer': { fromBranch: opt(branchName), toBranch: opt(branchName), fromCommit: req(commit), toCommit: req(commit), generation: req(count) },
    route: { fact: req(oneOf(...FLOW_FACTS.filter((fact) => fact !== 'always'))), value: req(bool) },
    'plan.bound': { planRef: req(planPath), planDigest: opt(digest) },
    // Sin parámetros en claro: solo su huella.
    'check.request': {
        checkId: req(id), command: opt(id), paramsDigest: opt(digest), guarantee: opt(guarantee), scope: opt(checkScope),
        producer: opt(checkProducer), attempt: opt(int(1, 1000)),
    },
    'check.result': {
        checkId: req(id), result: req(oneOf('pass', 'fail', 'error', 'skipped', 'interrupted', 'unknown')), exitCode: opt(int(-(2 ** 31), 2 ** 32)),
        signal: opt(signalName), durationMs: opt(count), reason: opt(reasonCode), receiptRef: opt(digest), attempt: opt(int(1, 1000)),
        captureMs: added(count),
        // Una solicitud: por qué, quién la pidió, con qué alcance y si llegó a haber proceso.
        detail: added(oneOf('arbitrary-command', 'inputs-not-enumerable', 'no-input-contract', 'generation-bound', 'frozen')),
        process: added(bool), command: added(id), scope: added(checkScope),
    },
    'review.start': {
        reviewId: req(id), role: req(reviewRole), lens: opt(reviewLens), round: req(int(0, 1000)), candidateDigest: opt(digest),
        scope: added(id), requestedModel: added(model),
    },
    'review.end': {
        reviewId: req(id), outcome: req(oneOf('clean', 'changes-requested', 'interrupted', 'no-response', 'unknown')),
        findingCount: added(count), findingIds: added(list(findingId, 32)), observedModel: added(model), captureMs: added(count),
        hostVersion: added(when(isCliVersion)),
    },
    finding: { reviewId: req(id), findingId: req(findingId), severity: req(severity), defectClass: opt(defectClass), evidenceRef: opt(digest) },
    resolution: { findingId: req(findingId), how: req(oneOf('fixed', 'accepted', 'unresolved')), causeRef: opt(digest) },
    context: {
        sourceIds: opt(list(sourceId)), retrievedIds: opt(list(sourceId)), bytes: opt(count), expansions: opt(count), policy: opt(contextPolicy), model: opt(matching(MODEL_ID)),
        reused: added(bool), reason: added(reasonCode), captureMs: added(count),
    },
    usage: {
        calls: opt(count), inputTokens: opt(count), outputTokens: opt(count), cacheReadTokens: opt(count), cacheWriteTokens: opt(count),
        currency: opt(matching(/^[A-Z]{3}$/)), cost: opt(amount), durationMs: opt(count), source: req(usageSource), level: opt(usageLevel),
        // Jerarquía y tiempo de una llamada: sin ellos no se sabe si un agregado ya la contiene ni si corrió en paralelo.
        callId: added(id), parentId: added(id), requestedModel: added(model), observedModel: added(model),
        startedMs: added(count), endedMs: added(count), clock: added(id), captureMs: added(count),
    },
    // La identidad técnica puede ser un árbol de git o una huella del candidato.
    'qa.approved': { identity: req(when((value) => isDigest(value) || (typeof value === 'string' && COMMIT.test(value)))), result: req(oneOf('certified', 'declared', 'limited', 'rejected')) },
    'phase.end': { outcome: req(oneOf('completed', 'skipped', 'failed', 'interrupted', 'unknown')), reason: opt(reasonCode) },
} satisfies Record<string, Shape>;

export type AuditEventType = keyof typeof SHAPES;

/** Tipos que un declarante externo puede emitir: nunca custodia, apertura, cierre ni aprobación. */
export const OBSERVABLE_TYPES: readonly AuditEventType[] = [
    'route', 'plan.bound', 'check.request', 'check.result', 'review.start', 'review.end', 'finding', 'resolution', 'context', 'usage', 'phase.end',
];

const isType = (value: unknown): value is AuditEventType => typeof value === 'string' && Object.prototype.hasOwnProperty.call(SHAPES, value);

const INPUT_SHAPE: Shape = {
    type: req(when(isType)), producer: req(id), operationId: req(id), ordinal: opt(int(0, 1000000)),
    phase: opt(flowRef), step: opt(flowRef), candidate: opt(digest),
    ids: opt(nested({ slice: opt(id), dispatch: opt(id), session: opt(digest) })),
    data: req(when(isPlain)),
};

export function eventIdFor(runId: string, producer: string, operationId: string, type: string, ordinal: number): string {
    return sha256([runId, producer, operationId, type, String(ordinal)].join('\0')).slice(0, 32);
}

export interface EventEnvironment { seq: number; ts: string; branch: string | null; commit: string | null; }

/** Construye el evento canónico desde una entrada no confiable. */
export function buildEvent(runId: string, origin: AuditOrigin, input: unknown, env: EventEnvironment): AuditEvent {
    const parsed = record(input, INPUT_SHAPE, 'event');
    const type = parsed.type as AuditEventType;
    const producer = parsed.producer as string;
    const operationId = parsed.operationId as string;
    const ordinal = (parsed.ordinal as number | null) ?? 0;
    return {
        schema: AUDIT_SCHEMA, runId, branch: env.branch, commit: env.commit, seq: env.seq,
        eventId: eventIdFor(runId, producer, operationId, type, ordinal), ts: env.ts, origin, producer, operationId, ordinal, type,
        phase: parsed.phase as string | null, step: parsed.step as string | null, candidate: parsed.candidate as string | null,
        ids: (parsed.ids as AuditIds | null) ?? { slice: null, dispatch: null, session: null },
        data: record(parsed.data, SHAPES[type], 'data'),
    };
}

/** Línea JSONL del evento, con su salto; aplica el límite por evento. */
export function serializeEvent(event: AuditEvent): string {
    const line = `${JSON.stringify(event)}\n`;
    if (Buffer.byteLength(line, 'utf8') > MAX_EVENT_BYTES) throw new AuditError('limit-exceeded', 'event exceeds 64 KiB');
    return line;
}

/** Huella del contenido observado: hora, secuencia y rama son del instante de captura y no cuentan. */
export function contentDigest(event: AuditEvent): string {
    const { origin, type, phase, step, candidate, ids, data } = event;
    return sha256(JSON.stringify({ origin, type, phase, step, candidate, ids, data }));
}

const EVENT_KEYS = ['schema', 'runId', 'branch', 'commit', 'seq', 'eventId', 'ts', 'origin', 'producer', 'operationId', 'ordinal', 'type', 'phase', 'step', 'candidate', 'ids', 'data'];

/** Revalida una línea persistida completa; `undefined` si no es exactamente un evento v1. */
export function parseAuditEvent(raw: unknown): AuditEvent | undefined {
    if (!isPlain(raw) || Object.keys(raw).length !== EVENT_KEYS.length || !EVENT_KEYS.every((key) => Object.prototype.hasOwnProperty.call(raw, key))) return undefined;
    const { schema, runId, branch, commit: at, seq, eventId, ts, origin } = raw;
    if (schema !== AUDIT_SCHEMA || !isRunId(runId) || !Number.isSafeInteger(seq) || (seq as number) < 1
        || typeof eventId !== 'string' || !EVENT_ID.test(eventId) || !(AUDIT_ORIGINS as readonly unknown[]).includes(origin)
        || typeof ts !== 'string' || Number.isNaN(Date.parse(ts)) || new Date(ts).toISOString() !== ts
        || (branch !== null && (typeof branch !== 'string' || sanitizeBranch(branch) !== branch))
        || (at !== null && (typeof at !== 'string' || !COMMIT.test(at)))) return undefined;
    try {
        const { type, producer, operationId, ordinal, phase, step, candidate, ids, data } = raw;
        const event = buildEvent(runId, origin as AuditOrigin, { type, producer, operationId, ordinal, phase, step, candidate, ids, data },
            { seq: seq as number, ts, branch: branch as string | null, commit: at as string | null });
        // Una línea persistida es canónica: un ID que todavía habría que sustituir no lo es.
        if (isPlain(data) && data.findingId !== event.data.findingId) return undefined;
        return event.eventId === eventId ? event : undefined;
    } catch {
        return undefined;
    }
}
