// cli/src/core/evidence/capsule-text.ts
//
// Cómo se escribe una cápsula: los campos del contrato normativo, en su orden.

/**
 * Nombres, rutas, refs y texto de documentos son entrada no confiable. Todo lo que parte una
 * línea o no se ve se escribe escapado, para que nada pueda pasar por un campo de la cápsula.
 */
const printable = (text: string): string => text.replace(/[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** Un nombre así no se pone en una orden: escapado ya no nombraría su archivo. */
export const UNNAMEABLE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

export const shellQuoted = (value: string): string => `'${value.replace(/'/g, "'\\''")}'`;

/** Las líneas con contenido de un texto, sangradas. */
export const indented = (text: string): string[] => text.split('\n').filter((row) => row.trim() !== '').map((row) => `  ${row}`);

const field = (name: string, lines: readonly string[], empty: string): string =>
    (lines.length === 0 ? `${name}: ${empty}` : `${name}:\n${lines.map(printable).join('\n')}`);

export function capsuleText(fields: {
    role: string; scope: string; requirements: readonly string[]; surfaces: readonly string[]; sources: readonly string[];
    retrieved: readonly string[]; evidence: readonly string[]; history: readonly string[]; fallback: string;
}): string {
    const { role, scope, requirements, surfaces, sources, retrieved, evidence, history, fallback } = fields;
    return [
        '## Evidence Capsule v1',
        `role: ${role}`,
        `scope: ${printable(scope)}`,
        field('requirements', requirements, 'n/a'),
        field('surfaces', surfaces, 'none'),
        field('sources', [...sources, ...(retrieved.length === 0 ? [] : ['retrieved:', ...retrieved])], 'none'),
        field('evidence', evidence, 'none'),
        field('retrieval history', history, 'none'),
        `fallback: ${fallback}`,
        '',
    ].join('\n');
}
