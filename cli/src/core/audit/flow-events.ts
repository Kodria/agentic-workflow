// cli/src/core/audit/flow-events.ts
//
// El flujo seleccionado al abrir entra en el registro y se reconstruye desde él. Puro.
import { addFlowDecision, parseFlowSnapshot, projectFlow, type FlowSnapshot } from '../process/flow-selection';
import { AuditError, CYCLE_PROTOCOL, MAX_FLOW_BYTES, isCliVersion, sourceLabel, type AuditEvent, type AuditEventInput } from './schema';

const FLOW_CHUNK_BYTES = 40 * 1024;
const MAX_DECISIONS = 4096;

const isPlain = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

import type { ProtocolPair } from './owner';

export interface OpenRunOptions {
    flow: FlowSnapshot; cliVersion: string; indexDigest: string | null; pair?: ProtocolPair;
    /** Base de entrega distinta de la predeterminada (`cycle open --base`). */
    baseRef?: string;
}

/**
 * Si el flujo exige las dos pistas de QA (enmienda A1, punto 3). Solo las relaja un flujo admitido distinto de
 * `development-process` sin ningún paso de fase `qa` aplicable ni de aplicabilidad desconocida.
 */
export function asksForQa(flow: FlowSnapshot | undefined): boolean {
    if (flow === undefined || flow.state !== 'selected' || flow.flowId === 'development-process') return true;
    // Una excepción del flujo es una observación: no quita ninguna obligación operativa (diseño §7).
    return projectFlow(flow).steps.some((step) => step.phase === 'qa' && step.status !== 'not-applicable');
}

/** El flujo completo entra en `run.open`, en partes numeradas si no cabe en un evento. */
export function openingEvents(options: OpenRunOptions, base: string): AuditEventInput[] {
    const { snapshot } = parseFlowSnapshot(structuredClone(options.flow));
    if (!snapshot) throw new AuditError('invalid-event', 'flow snapshot is invalid');
    const { steps, ...header } = snapshot;
    const flow = {
        ...header,
        ...(header.source === undefined ? {} : { source: sourceLabel(header.source) }),
        diagnostics: [],
    };
    if (Buffer.byteLength(JSON.stringify(snapshot), 'utf8') > MAX_FLOW_BYTES) throw new AuditError('limit-exceeded', 'flow snapshot exceeds 1 MiB');
    const chunks: unknown[][] = [[]];
    let size = Buffer.byteLength(JSON.stringify(flow), 'utf8');
    for (const step of steps) {
        const bytes = Buffer.byteLength(JSON.stringify(step), 'utf8');
        if (size + bytes > FLOW_CHUNK_BYTES && (chunks.length === 1 || chunks[chunks.length - 1].length > 0)) {
            chunks.push([]);
            size = 0;
        }
        chunks[chunks.length - 1].push(step);
        size += bytes;
    }
    return chunks.map((chunk, part) => ({
        type: 'run.open', producer: 'cli', operationId: 'open', ordinal: part,
        data: part === 0
            ? { part, parts: chunks.length, steps: chunk, flow, protocol: CYCLE_PROTOCOL, cliVersion: isCliVersion(options.cliVersion) ? options.cliVersion : null, indexDigest: options.indexDigest, base }
            : { part, parts: chunks.length, steps: chunk },
    }));
}

/** Reconstruye el flujo congelado al abrir y le añade las rutas observadas, con su origen. */
export function flowFromEvents(events: readonly AuditEvent[]): FlowSnapshot | undefined {
    const parts = events.filter((event) => event.type === 'run.open').sort((left, right) => left.ordinal - right.ordinal);
    const head = parts[0]?.data;
    if (!head || !isPlain(head.flow) || parts.length !== head.parts) return undefined;
    const header = Object.fromEntries(Object.entries(head.flow).filter(([, value]) => value !== null));
    const { snapshot } = parseFlowSnapshot({ ...header, steps: parts.flatMap((part) => part.data.steps as unknown[]) });
    if (!snapshot) return undefined;
    const routes = events.filter((event) => event.type === 'route')
        .map((event) => ({ fact: event.data.fact as string, value: event.data.value as boolean, origin: event.origin }));
    // Lo de `cli`/`provider` se reduce a la última por hecho y entra siempre; el exceso
    // de declaraciones del agente solo podía añadir obligaciones y se recorta.
    const authoritative = [...new Map(routes.filter((route) => route.origin !== 'agent').map((route) => [route.fact, route])).values()];
    const room = Math.max(0, MAX_DECISIONS - snapshot.decisions.length - authoritative.length);
    return [...authoritative, ...routes.filter((route) => route.origin === 'agent').slice(0, room)].reduce<FlowSnapshot>(addFlowDecision, snapshot);
}
