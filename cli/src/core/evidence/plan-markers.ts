// cli/src/core/evidence/plan-markers.ts
//
// Las marcas de un plan, tal como las leen la congelación, el sello y la entrega.

/** Una línea de marca de fase, exacta. */
export const MARKER_LINE = /^\s*<!--\s*awm-(qa|docs|retro)-complete(?:\s*-->\s*$|\s*:[^\r\n]*?-->\s*$)/;
export const QA_MARKER = /^\s*<!--\s*awm-qa-complete(?:\s*-->\s*$|\s*:[^\r\n]*?-->\s*$)/;
export const PROTOCOL_MARKER = /^\s*<!--\s*AWM:PROTOCOL quality-evidence\/v1\s*-->\s*$/;

/**
 * Qué líneas están citadas en un bloque de código: cercado (lo cierra la misma marca, al menos igual
 * de larga y sin nada detrás) o sangrado cuatro columnas. Una cerca sin cerrar cita hasta el final.
 */
function quoted(lines: readonly string[]): boolean[] {
    let fence: { mark: string; length: number } | null = null;
    return lines.map((line) => {
        const body = line.replace(/\r?\n$/, '');
        const indented = /^(?: {4}| {0,3}\t)/.test(body);
        const [, mark, rest] = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(body) ?? [];
        if (fence !== null) {
            if (mark !== undefined && mark[0] === fence.mark && mark.length >= fence.length && rest.trim() === '') fence = null;
            return true;
        }
        if (mark === undefined || (mark[0] === '`' && rest.includes('`'))) return indented;
        fence = { mark: mark[0], length: mark.length };
        return true;
    });
}

/** Las líneas de `text` que pueden llevar una marca. */
function unquoted(text: string): string[] {
    const lines = text.split(/\r?\n/);
    const skip = quoted(lines);
    return lines.filter((_line, at) => !skip[at]);
}

/** Las marcas en líneas que no están citadas dentro de un bloque de código. */
export function markersIn(text: string): { qa: boolean; protocol: boolean } {
    const lines = unquoted(text);
    return { qa: lines.some((line) => QA_MARKER.test(line)), protocol: lines.some((line) => PROTOCOL_MARKER.test(line)) };
}

/** El texto sin las líneas de marca de esas fases. Las citadas en un bloque de código y los finales de línea quedan como están. */
export function withoutMarkers(text: string, phases: readonly string[]): string {
    const lines = text.split(/(?<=\n)/);
    const skip = quoted(lines);
    return lines.filter((line, at) => skip[at] || !phases.includes(MARKER_LINE.exec(line.replace(/\r?\n$/, ''))?.[1] ?? '')).join('');
}

/** Las fases marcadas, una por línea de marca fuera de los bloques de código. */
export function markerPhases(text: string): string[] {
    return unquoted(text).flatMap((line) => MARKER_LINE.exec(line)?.[1] ?? []);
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
