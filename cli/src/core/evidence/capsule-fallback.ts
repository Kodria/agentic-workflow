// cli/src/core/evidence/capsule-fallback.ts
//
// Cuándo una cápsula deja de ser selectiva. Cada disparador sale de un hecho ya establecido; si
// concurren varios se nombra el más determinante.
import type { PlanSlice } from '../plan/types';
import type { RetrievalEntry } from './capsule-state';

/** Disparadores exactos de contexto completo, del más al menos determinante. */
const TRIGGERS = [
    'second-context-request', 'malformed-or-missing-evidence', 'missing-or-invalid-indexed-source', 'security-or-robustness', 'root-configuration',
    'public-contract', 'uncertain-cross-cutting-impact', 'ambiguous', 'legacy-metadata', 'selection-uncertain',
] as const;
export type Trigger = typeof TRIGGERS[number];

const ROOT_CONFIGURATION = /^(?:AGENTS\.md|CONSTITUTION\.md|CLAUDE\.md|\.awm\/.*|\.github\/.*)$|(?:^|\/)(?:package(?:-lock)?\.json|tsconfig[^/]*\.json)$/;

export interface FallbackFacts {
    /** Lotes pedidos en la invocación, y peticiones observadas en las reservas. */
    requests: number; observed: number;
    history: readonly RetrievalEntry[];
    /** Un artefacto o archivo recuperado sin huella. */
    unreadableEvidence: boolean;
    /** Una fuente del plan o una tarjeta del índice sin huella. */
    unreadableSource: boolean;
    selection: { state: string; uncertain?: boolean };
    slices: readonly PlanSlice[];
    changed: readonly string[];
    /** Solo en los roles que revisan un diff. */
    review: {
        /** Hay que nombrar los archivos y alguno no cabe en una línea. */
        unnameable: boolean;
        emptyDiff: boolean;
        /** Sin base declarada no se sabe qué parte es del slice. */
        unknownBoundary: boolean;
    } | null;
    repairWidens: boolean;
    unresolvedClauses: boolean;
    /** Una sección del plan que el rol debía recibir salió vacía. */
    emptySection: boolean;
    missingReport: boolean;
}

export function fallbackOf(facts: FallbackFacts): Trigger | undefined {
    const { selection, review } = facts;
    const triggers = new Set<Trigger>();
    const when = (met: boolean, trigger: Trigger): void => { if (met) triggers.add(trigger); };
    when(facts.requests >= 2 || facts.observed >= 2, 'second-context-request');
    when(facts.history.some((entry) => entry.result === 'not-found') || facts.unreadableEvidence || facts.unresolvedClauses
        || facts.emptySection || facts.missingReport || review?.unnameable === true || review?.emptyDiff === true, 'malformed-or-missing-evidence');
    when(facts.unreadableSource || selection.state === 'invalid', 'missing-or-invalid-indexed-source');
    when(selection.state === 'legacy', 'legacy-metadata');
    when(selection.state === 'valid' && selection.uncertain === true, 'selection-uncertain');
    for (const slice of facts.slices.filter((item) => item.risk === 'full-context')) {
        triggers.add(TRIGGERS.find((trigger) => slice.fallback.includes(trigger)) ?? 'uncertain-cross-cutting-impact');
    }
    when(facts.changed.some((file) => ROOT_CONFIGURATION.test(file)), 'root-configuration');
    when(facts.repairWidens || review?.unknownBoundary === true, 'uncertain-cross-cutting-impact');
    return TRIGGERS.find((trigger) => triggers.has(trigger));
}
