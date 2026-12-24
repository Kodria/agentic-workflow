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
