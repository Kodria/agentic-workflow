// cli/src/core/evidence/capsule-clauses.ts
//
// Las cláusulas de un requisito tal como las declaran los documentos fuente del plan:
// filas, viñetas completas y secciones tituladas. Una cláusula nunca se trunca, y
// cualquier mención que quede fuera de lo leído marca el resultado como parcial.

export interface SourceDocument { path: string; text: string; }
export interface Clause {
    id: string;
    /** Bloques completos, cada uno como sus líneas; vacío si ninguno lo declara. */
    blocks: Array<{ path: string; lines: string[] }>;
    /** Documentos que lo nombran fuera de esos bloques, o cuyo bloque puede continuar. */
    partialIn: string[];
}

const BLOCK_START = /^(?:[-*+]\s|\d+[.)]\s|#{1,6}(?:\s|$)|\||>|<a id=|<!--|```|~~~|(?:-{3,}|\*{3,}|_{3,})\s*$)/;
const FENCE = /^\s*(```|~~~)/;
const ORDERED = /^\s*(\d+)([.)])\s/;
const indentOf = (line: string): number => line.length - line.trimStart().length;

/** Qué líneas están dentro de un bloque de código: ahí no se declara nada. */
function fencedLines(lines: readonly string[]): boolean[] {
    let open: string | null = null;
    return lines.map((line) => {
        const mark = FENCE.exec(line)?.[1] ?? null;
        const inside = open !== null || mark !== null;
        if (mark !== null) open = open === null ? mark : open === mark ? null : open;
        return inside;
    });
}

/**
 * La última línea de un elemento de lista: su sangría, sus párrafos y sus continuaciones
 * perezosas. Una línea sin sangrar que empieza por un número puede ser otro elemento o el
 * texto cortado de este: salvo que siga la numeración, se toma y se avisa (`open`).
 */
function itemEnd(lines: readonly string[], start: number): { end: number; open: boolean } {
    const indent = indentOf(lines[start]);
    const own = ORDERED.exec(lines[start]);
    let end = start;
    let open = false;
    for (let next = start + 1; next < lines.length; next++) {
        const line = lines[next];
        if (line.trim() === '') {
            const resumed = lines.slice(next + 1).find((row) => row.trim() !== '');
            if (resumed === undefined || indentOf(resumed) <= indent) break;
            continue;
        }
        const nested = indentOf(line) > indent;
        const follows = lines[next - 1].trim() !== '';
        const numbered = ORDERED.exec(line);
        const sibling = numbered !== null && own !== null && numbered[2] === own[2] && [0, 1].includes(Number(numbered[1]) - Number(own[1]));
        const ambiguous = !nested && follows && numbered !== null && !sibling;
        const lazy = follows && !BLOCK_START.test(line.trimStart());
        if (!nested && !lazy && !ambiguous) break;
        open = open || ambiguous;
        end = next;
    }
    return { end, open };
}

function sectionEnd(lines: readonly string[], fenced: readonly boolean[], start: number, level: number): number {
    const next = lines.findIndex((line, at) => at > start && !fenced[at] && new RegExp(`^#{1,${level}}\\s`).test(line));
    return (next < 0 ? lines.length : next) - 1;
}

/** La última línea del bloque que declara `name` en `start`, o null si esa línea no lo declara. */
function declarationEnd(lines: readonly string[], fenced: readonly boolean[], start: number, name: string): { end: number; open: boolean } | null {
    const line = lines[start];
    const after = '(?![A-Za-z0-9-]|\\.[A-Za-z0-9])';
    if (new RegExp(`^\\s*\\|\\s*(?:\\*\\*|\`)?${name}(?:\\*\\*|\`)?\\s*\\|`).test(line)) {
        let end = start;
        // Una fila que no se cierra sigue en las líneas siguientes: se toman todas y se avisa.
        const open = !line.trimEnd().endsWith('|');
        while (open && end + 1 < lines.length && lines[end + 1].trim() !== '' && !lines[end + 1].trimStart().startsWith('|')) end++;
        return { end, open };
    }
    if (new RegExp(`^\\s*(?:[-*+]|\\d+[.)])\\s+(?:\\*\\*|\`)?${name}${after}`).test(line)) return itemEnd(lines, start);
    const heading = new RegExp(`^(#{1,6})\\s+(?:\\*\\*|\`)?${name}${after}`).exec(line);
    return heading ? { end: sectionEnd(lines, fenced, start, heading[1].length), open: false } : null;
}

export function clauseOf(id: string, documents: readonly SourceDocument[]): Clause {
    const name = id.replace(/\./g, '\\.');
    const mention = new RegExp(`(?<![A-Za-z0-9.-])${name}(?![A-Za-z0-9-]|\\.[A-Za-z0-9])`);
    const blocks: Clause['blocks'] = [];
    const partialIn = new Set<string>();
    const seen = new Set<string>();
    for (const document of documents) {
        const lines = document.text.split(/\r?\n/);
        const fenced = fencedLines(lines);
        const covered = new Set<number>();
        for (let start = 0; start < lines.length; start++) {
            const found = fenced[start] ? null : declarationEnd(lines, fenced, start, name);
            if (!found) continue;
            const block = lines.slice(start, found.end + 1).filter((line) => line.trim() !== '');
            for (let at = start; at <= found.end; at++) covered.add(at);
            // Lo que acaba en dos puntos anuncia algo que está fuera del bloque.
            if (found.open || block[block.length - 1].trimEnd().endsWith(':')) partialIn.add(document.path);
            const text = block.join('\n');
            if (!seen.has(text)) blocks.push({ path: document.path, lines: block });
            seen.add(text);
        }
        if (lines.some((line, at) => !covered.has(at) && mention.test(line))) partialIn.add(document.path);
    }
    return { id, blocks, partialIn: [...partialIn] };
}
