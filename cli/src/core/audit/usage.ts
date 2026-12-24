// cli/src/core/audit/usage.ts
//
// Cuentas sobre los eventos de una ejecución (LED-03, EJE-02). Puro: no toca disco,
// no estima ni rellena. Lo que ningún registro expone queda desconocido (`null`),
// que no es lo mismo que cero.
import type { AuditEvent } from './schema';

/** `total` es null cuando falta algún sumando; `known` es lo que sí se expuso. */
export interface Metric { total: number | null; known: number; unknown: number; }

export interface UsageAccount {
    calls: Metric;
    inputTokens: Metric;
    outputTokens: Metric;
    cacheReadTokens: Metric;
    cacheWriteTokens: Metric;
    cost: Metric & { currency: string | null };
    /** Suma de la duración de cada llamada: lo que corrió en paralelo cuenta una vez por llamada. */
    busyMs: Metric;
    /** Unión de los intervalos de un mismo reloj monotónico; null si alguno falta o hay varios relojes. */
    elapsedMs: number | null;
    /** Registros distintos tras unir los repetidos. */
    records: number;
    /** Registros que dicen cosas distintas de la misma llamada, o cuya jerarquía es circular. */
    conflicts: number;
}

const COUNTERS = ['calls', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'cost'] as const;
type Counter = typeof COUNTERS[number];

interface Node {
    values: Partial<Record<Counter | 'durationMs' | 'startedMs' | 'endedMs', number>>;
    clock?: string;
    currency?: string;
    parentId?: string;
    conflicting: Set<string>;
    children: string[];
}

const FIELDS = [...COUNTERS, 'durationMs', 'startedMs', 'endedMs'] as const;

function collect(events: readonly AuditEvent[]): Map<string, Node> {
    const nodes = new Map<string, Node>();
    for (const event of events) {
        if (event.type !== 'usage') continue;
        const data = event.data as Record<string, unknown>;
        // Sin callId no hay forma de saber si otro registro cuenta lo mismo.
        const key = typeof data.callId === 'string' ? data.callId : `event:${event.eventId}`;
        const node = nodes.get(key) ?? { values: {}, conflicting: new Set<string>(), children: [] };
        nodes.set(key, node);
        for (const field of FIELDS) {
            const value = data[field];
            if (typeof value !== 'number') continue;
            if (node.values[field] !== undefined && node.values[field] !== value) node.conflicting.add(field);
            node.values[field] = value;
        }
        for (const field of ['clock', 'currency', 'parentId'] as const) {
            const value = data[field];
            if (typeof value !== 'string') continue;
            if (node[field] !== undefined && node[field] !== value) node.conflicting.add(field);
            node[field] = value;
        }
    }
    return nodes;
}

interface Sum { known: number; unknown: number; }
const add = (left: Sum, right: Sum): Sum => ({ known: left.known + right.known, unknown: left.unknown + right.unknown });
const metric = (sum: Sum, records: number): Metric => ({ total: records > 0 && sum.unknown === 0 ? sum.known : null, known: sum.known, unknown: sum.unknown });

/** El agregado que trae el dato ya contiene a sus hijos; si no lo trae, se suman ellos. */
function valueOf(nodes: Map<string, Node>, key: string, field: Counter): Sum {
    const node = nodes.get(key)!;
    if (node.conflicting.has(field)) return { known: 0, unknown: 1 };
    const own = node.values[field];
    if (own !== undefined) return { known: own, unknown: 0 };
    if (node.children.length === 0) return { known: 0, unknown: 1 };
    const sum = node.children.reduce<Sum>((total, child) => add(total, valueOf(nodes, child, field)), { known: 0, unknown: 0 });
    // El agregado dice cuántas llamadas hubo: con alguna ausente, o dos cuentas distintas,
    // lo presente no es su total.
    const short = node.conflicting.has('calls') || (node.values.calls !== undefined && node.values.calls > calls(nodes, node));
    return field !== 'calls' && short ? add(sum, { known: 0, unknown: 1 }) : sum;
}

const calls = (nodes: Map<string, Node>, node: Node): number => node.children.reduce((sum, child) => sum + valueOf(nodes, child, 'calls').known, 0);

const TIME_FIELDS = ['durationMs', 'startedMs', 'endedMs', 'clock'];
const timeConflict = (node: Node): boolean => TIME_FIELDS.some((field) => node.conflicting.has(field));

const durationOf = (node: Node): number | null => {
    const { durationMs, startedMs, endedMs } = node.values;
    if (durationMs !== undefined) return durationMs;
    return startedMs !== undefined && endedMs !== undefined && endedMs >= startedMs ? endedMs - startedMs : null;
};

/** La duración propia de un agregado ya contiene la de sus hijos; si no la trae, se suman ellos. */
function busyOf(nodes: Map<string, Node>, key: string): Sum {
    const node = nodes.get(key)!;
    if (timeConflict(node)) return { known: 0, unknown: 1 };
    const own = durationOf(node);
    if (own !== null) return { known: own, unknown: 0 };
    if (node.children.length === 0) return { known: 0, unknown: 1 };
    return node.children.reduce<Sum>((sum, child) => add(sum, busyOf(nodes, child)), { known: 0, unknown: 0 });
}

interface Interval { clock: string; from: number; to: number; }

function intervalsOf(nodes: Map<string, Node>, key: string): Interval[] | null {
    const node = nodes.get(key)!;
    if (timeConflict(node)) return null;
    const { startedMs, endedMs } = node.values;
    if (node.clock !== undefined && startedMs !== undefined && endedMs !== undefined) {
        return endedMs >= startedMs ? [{ clock: node.clock, from: startedMs, to: endedMs }] : null;
    }
    if (node.children.length === 0) return null;
    const parts = node.children.map((child) => intervalsOf(nodes, child));
    return parts.every((part) => part !== null) ? (parts as Interval[][]).flat() : null;
}

function elapsed(nodes: Map<string, Node>, roots: string[]): number | null {
    const parts = roots.map((root) => intervalsOf(nodes, root));
    if (roots.length === 0 || parts.some((part) => part === null)) return null;
    const intervals = (parts as Interval[][]).flat();
    if (new Set(intervals.map((interval) => interval.clock)).size !== 1) return null;
    let total = 0;
    let end = -Infinity;
    for (const { from, to } of intervals.sort((a, b) => a.from - b.from)) {
        total += Math.max(0, to - Math.max(from, end));
        end = Math.max(end, to);
    }
    return total;
}

export function accountUsage(events: readonly AuditEvent[]): UsageAccount {
    if (!Array.isArray(events)) throw new Error('usage accounting takes the events of one run');
    const nodes = collect(events);
    const roots: string[] = [];
    for (const [key, node] of nodes) {
        const parent = node.parentId !== undefined && node.parentId !== key ? nodes.get(node.parentId) : undefined;
        if (parent) parent.children.push(key);
        else roots.push(key);
    }
    // Un ciclo de padres no cuelga de ninguna raíz: se declara desconocido, no se recorre.
    const reached = new Set<string>();
    const pending = [...roots];
    while (pending.length > 0) {
        const key = pending.pop()!;
        reached.add(key);
        pending.push(...nodes.get(key)!.children.filter((child) => !reached.has(child)));
    }
    const lost = nodes.size - reached.size;
    const total = (field: Counter): Sum =>
        roots.reduce<Sum>((sum, root) => add(sum, valueOf(nodes, root, field)), { known: 0, unknown: lost });
    const busy = roots.reduce<Sum>((sum, root) => add(sum, busyOf(nodes, root)), { known: 0, unknown: lost });
    const currencies = new Set([...nodes.values()].filter((node) => node.values.cost !== undefined).map((node) => node.currency));
    const currency = currencies.size === 1 ? [...currencies][0] ?? null : null;
    const cost = metric(total('cost'), nodes.size);
    return {
        calls: metric(total('calls'), nodes.size),
        inputTokens: metric(total('inputTokens'), nodes.size),
        outputTokens: metric(total('outputTokens'), nodes.size),
        cacheReadTokens: metric(total('cacheReadTokens'), nodes.size),
        cacheWriteTokens: metric(total('cacheWriteTokens'), nodes.size),
        // Importes en monedas distintas o sin moneda no se suman.
        cost: currency === null ? { total: null, known: 0, unknown: cost.unknown, currency } : { ...cost, currency },
        busyMs: metric(busy, nodes.size),
        elapsedMs: lost > 0 ? null : elapsed(nodes, roots),
        records: nodes.size,
        conflicts: [...nodes.values()].filter((node) => node.conflicting.size > 0).length + lost,
    };
}

export interface ModelAttribution { reviewId: string; requestedModel: string | null; observedModel: string | null; }

/** Modelo solicitado y observado por revisión, sin mezclarlos: lo que el host no expone es null. */
export function modelAttribution(events: readonly AuditEvent[]): ModelAttribution[] {
    const rows = new Map<string, ModelAttribution>();
    for (const event of events) {
        if (event.type !== 'review.start' && event.type !== 'review.end') continue;
        const data = event.data as { reviewId: string; requestedModel?: string; observedModel?: string };
        const row = rows.get(data.reviewId) ?? { reviewId: data.reviewId, requestedModel: null, observedModel: null };
        rows.set(data.reviewId, row);
        row.requestedModel = data.requestedModel ?? row.requestedModel;
        // Solo lo que informó el host; una declaración del agente no es una observación.
        if (event.origin === 'provider') row.observedModel = data.observedModel ?? row.observedModel;
    }
    return [...rows.values()];
}
