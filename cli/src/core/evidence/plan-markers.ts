// cli/src/core/evidence/plan-markers.ts
//
// Las marcas de un plan, tal como las leen la congelación, el sello y la entrega.

/** Una línea de marca de fase, exacta. */
export const MARKER_LINE = /^\s*<!--\s*awm-(qa|docs|retro)-complete(?:\s*-->\s*$|\s*:[^\r\n]*?-->\s*$)/;
export const QA_MARKER = /^\s*<!--\s*awm-qa-complete(?:\s*-->\s*$|\s*:[^\r\n]*?-->\s*$)/;
export const PROTOCOL_MARKER = /^\s*<!--\s*AWM:PROTOCOL quality-evidence\/v1\s*-->\s*$/;

/** Las marcas en líneas que no están citadas dentro de un bloque de código. */
export function markersIn(text: string): { qa: boolean; protocol: boolean } {
    let fenced = false;
    const found = { qa: false, protocol: false };
    for (const line of text.split(/\r?\n/)) {
        if (/^\s*(?:```|~~~)/.test(line)) { fenced = !fenced; continue; }
        if (fenced) continue;
        found.qa ||= QA_MARKER.test(line);
        found.protocol ||= PROTOCOL_MARKER.test(line);
    }
    return found;
}

/** El texto sin las líneas de marca de esas fases. Las citadas en un bloque de código y los finales de línea quedan como están. */
export function withoutMarkers(text: string, phases: readonly string[]): string {
    let fenced = false;
    return text.split(/(?<=\n)/).filter((line) => {
        const body = line.replace(/\r?\n$/, '');
        if (/^\s*(?:```|~~~)/.test(body)) { fenced = !fenced; return true; }
        return fenced || !phases.includes(MARKER_LINE.exec(body)?.[1] ?? '');
    }).join('');
}

/** Las fases marcadas, una por línea de marca fuera de los bloques de código. */
export function markerPhases(text: string): string[] {
    let fenced = false;
    const phases: string[] = [];
    for (const line of text.split(/\r?\n/)) {
        if (/^\s*(?:```|~~~)/.test(line)) { fenced = !fenced; continue; }
        const found = fenced ? null : MARKER_LINE.exec(line);
        if (found) phases.push(found[1]);
    }
    return phases;
}

/** La línea exacta que escribe AWM: la fase y la fecha, nada más. */
export const markerLine = (phase: 'qa' | 'docs' | 'retro', date: string): string => `<!-- awm-${phase}-complete: ${date} -->`;

/**
 * El plan sellado con nada más que las marcas de AWM añadidas al final, como mucho una de cada:
 * primero la de QA, exactamente `qa` (obligatoria si el sello la escribió), y las de docs y retro.
 */
export function markedPlanProblem(sealed: string, current: string, qa: string | null): 'plan-changed' | 'qa-marker-missing' | null {
    const lines = (text: string): string[] => text.replace(/\n$/, '').split('\n');
    const [before, now] = [lines(sealed), lines(current)];
    const removed = qa !== null && !now.includes(qa);
    if (before.some((line, index) => now[index] !== line)) return 'plan-changed';
    let added = now.slice(before.length);
    if (qa !== null) {
        if (removed) return 'qa-marker-missing';
        if (added[0] !== qa) return 'plan-changed';
        added = added.slice(1);
    }
    // Docs y retro, una de cada como mucho y en el orden en que se terminaron.
    const pending = new Set(['docs', 'retro']);
    while (pending.delete(/^<!-- awm-(docs|retro)-complete: \d{4}-\d{2}-\d{2} -->$/.exec(added[0] ?? '')?.[1] ?? '')) added = added.slice(1);
    return added.length === 0 ? null : 'plan-changed';
}
