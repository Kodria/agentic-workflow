import type { PlanDiagnostic, PlanSlice, SupportedPlanManifest } from './types';

/**
 * Optional authoring contract for new compact plans. A plan opts in with a
 * standalone document mark; plans without it keep their original
 * interpretation. Only shape and cross-references are checked here: whether a
 * declared failure really discriminates a defect stays with the reviewers.
 */
export const AUTHORING_MARK = '<!-- AWM:AUTHORING v1 -->';

export type AuthoringCheck =
    | { state: 'unmarked' }
    | { state: 'valid'; version: 'v1' }
    | { state: 'invalid'; diagnostic: PlanDiagnostic };

interface Line { text: string; hidden: boolean; commented: boolean; }
interface Declaration { line: number; subsection: string | undefined; fields: string[]; }
/** A block comment starts its line; an inline one starts inside a paragraph. */
type Comment = 'block' | 'inline' | undefined;
interface Declarations { impacts: Declaration[]; proofs: Declaration[]; }

/** Words that fill a field without saying anything. */
const EMPTY_VALUES = new Set(['n/a', 'na', 'none', 'ninguno', 'ninguna', 'nadie', 'tbd', 'pendiente']);

/** Comment state after one line. `<!--` counts only outside code spans and
 * when not escaped. One pass over the line's tokens, linear in its length. */
function commentAfter(line: string, comment: Comment): Comment {
    const tokens = Array.from(line.matchAll(/\\+|`+|<!--|-->/g));
    const runs = new Map<number, { at: number[]; next: number }>();
    tokens.forEach(([token], position) => {
        if (token[0] !== '`') return;
        const same = runs.get(token.length) ?? { at: [], next: 0 };
        same.at.push(position);
        runs.set(token.length, same);
    });
    let open = comment;
    for (let position = 0; position < tokens.length; position += 1) {
        const { 0: token, index = 0 } = tokens[position];
        if (open) { if (token === '-->') open = undefined; continue; }
        if (token[0] === '\\' || token === '-->') continue;
        const before = tokens[position - 1];
        const escaped = before !== undefined && before[0][0] === '\\' && before[0].length % 2 === 1 && before.index! + before[0].length === index;
        if (token[0] === '`') {
            const same = runs.get(token.length - (escaped ? 1 : 0));
            if (!same) continue;
            while (same.next < same.at.length && same.at[same.next] <= position) same.next += 1;
            if (same.next < same.at.length) position = same.at[same.next];
            continue;
        }
        // `<!-->` and `<!--->` are complete comments.
        if (escaped || line.startsWith('>', index + 4) || line.startsWith('->', index + 4)) continue;
        open = index <= 3 && line.slice(0, index).trim() === '' ? 'block' : 'inline';
    }
    return open;
}

/** CommonMark fence rules: a closer carries no info string, and a backtick info
 * string cannot contain a backtick. Fences are inert inside a block comment;
 * an inline comment ends at a blank line, a heading or a fence. */
function classifyLines(text: string): Line[] {
    let fence: { character: string; length: number } | undefined;
    let comment: Comment;
    return text.replace(/^\uFEFF/, '').split('\n').map((line) => {
        // The info string is sliced, not captured: an end anchor would backtrack over the run.
        const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line);
        const info = marker ? line.slice(marker[0].length) : '';
        if (fence) {
            if (marker && marker[1][0] === fence.character && marker[1].length >= fence.length && info.trim() === '') fence = undefined;
            return { text: line, hidden: true, commented: false };
        }
        const opensFence = marker !== null && (marker[1][0] !== '`' || !info.includes('`'));
        const heading = /^ {0,3}#{1,6}(?=[ \t]|$)/.test(line);
        if (comment === 'inline' && (opensFence || heading || line.trim() === '')) comment = undefined;
        if (opensFence && comment !== 'block') {
            fence = { character: marker![1][0], length: marker![1].length };
            return { text: line, hidden: true, commented: false };
        }
        const commented = comment !== undefined;
        comment = commentAfter(line, comment);
        if (heading && comment === 'inline') comment = undefined;
        return { text: line, hidden: false, commented };
    });
}

function fieldsOf(line: string): string[] {
    return line.trim().split(/(?<!\\)\|/).map((field) => {
        const value = field.trim();
        return value.length >= 2 && value.startsWith('`') && value.endsWith('`') ? value.slice(1, -1).trim() : value;
    });
}

function normalized(value: string): string {
    let end = value.length;
    while (end > 0 && value[end - 1] === '.') end -= 1;
    return value.slice(0, end).trim().toLowerCase();
}

function meaningful(value: string): boolean {
    return /[\p{L}\p{N}]/u.test(value) && !EMPTY_VALUES.has(normalized(value));
}

function declarationsBySlice(lines: Line[], slices: PlanSlice[]): Map<string, Declarations> {
    const found = new Map<string, Declarations>(slices.map((slice) => [slice.id, { impacts: [], proofs: [] }]));
    const headings = new Map(slices.map((slice) => [`### Slice ${slice.id}: ${slice.title}`, slice.id]));
    let current: Declarations | undefined;
    let subsection: string | undefined;
    for (const [position, line] of lines.entries()) {
        if (line.hidden || line.commented) continue;
        const heading = /^ {0,3}(#{1,6})(?=[ \t]|$)/.exec(line.text);
        if (heading) {
            const level = heading[1].length;
            if (level <= 3) { current = found.get(headings.get(line.text) ?? ''); subsection = undefined; }
            else if (level === 4) subsection = line.text.trim().slice(level).trim();
            continue;
        }
        const declaration = current && /^ {0,3}(Impacto|Prueba)[ \t]*\|/.exec(line.text);
        if (!current || !declaration) continue;
        (declaration[1] === 'Impacto' ? current.impacts : current.proofs).push({ line: position + 1, subsection, fields: fieldsOf(line.text) });
    }
    return found;
}

function impactProblem(slice: PlanSlice, impacts: Declaration[]): string | undefined {
    if (impacts.length !== 1 || impacts[0].subsection !== 'Surfaces') return 'needs exactly one "Impacto | boundary | interface | consumers" line, under Surfaces';
    if (impacts[0].fields.length !== 4) return 'impact line must have exactly the boundary, interface and consumers fields';
    const [, boundary, contract, consumers] = impacts[0].fields;
    const internal = normalized(contract) === 'interno';
    if (!meaningful(boundary)) return 'impact line must state the boundary';
    if (slice.risk === 'full-context' && normalized(boundary) === 'interno') return 'full-context risk must explain what exceeds the boundary';
    if (!meaningful(contract)) return 'impact line must name the interface, or "interno" for a private one';
    if (internal && slice.fallback.some((trigger) => trigger.trim().toLowerCase() === 'public-contract')) return 'public-contract fallback must name the public interface and its consumers';
    if (internal) return /[\p{L}\p{N}]/u.test(consumers) ? undefined : 'impact line must state the consumers, or "interno"';
    return meaningful(consumers) && normalized(consumers) !== 'interno' ? undefined : 'a public interface must name its consumers';
}

function proofProblem(slice: PlanSlice, proofs: Declaration[], manifest: SupportedPlanManifest): string | undefined {
    const owned = new Set(slice.requirements);
    const executed = new Set([...slice.redCommands, ...slice.greenCommands]);
    const commands = new Map(manifest.commands.map((command) => [command.id, command]));
    const proven = new Set<string>();
    for (const proof of proofs) {
        const [, requirement, failure, commandId] = proof.fields;
        // Only manifest identifiers are echoed back, never arbitrary plan text.
        const at = `proof on line ${proof.line}${manifest.requirements.includes(requirement) ? ` (${requirement})` : ''}`;
        if (proof.subsection !== 'Evidence') return `${at} must be under Evidence`;
        if (proof.fields.length !== 4) return `${at} must have exactly the requirement, observable failure and command fields`;
        if (!owned.has(requirement)) return `${at} names a requirement this slice does not own`;
        if (proven.has(requirement)) return `requirement ${requirement} has more than one proof line`;
        if (!meaningful(failure) || normalized(failure) === 'interno') return `proof for ${requirement} must describe an observable failure`;
        const command = commands.get(commandId);
        if (!command) return `proof for ${requirement} must name one command id from the manifest`;
        if (!executed.has(command.id)) return `proof for ${requirement} points to ${command.id}, which this slice does not run`;
        if (!command.covers.includes(requirement)) return `proof for ${requirement} points to ${command.id}, which does not cover it`;
        proven.add(requirement);
    }
    const missing = slice.requirements.find((requirement) => !proven.has(requirement));
    return missing === undefined ? undefined : `requirement ${missing} needs a "Prueba | ID | observable failure | command" line under Evidence`;
}

function invalid(code: string, message: string, field?: string): AuthoringCheck {
    return { state: 'invalid', diagnostic: { code, message, ...(field ? { field } : {}) } };
}

/** `text` and `manifest` must come from the same already validated snapshot
 * (normalized line endings, resolved manifest references). Never reads files. */
export function checkAuthoring(text: string, manifest: SupportedPlanManifest): AuthoringCheck {
    if (typeof text !== 'string') throw new Error('plan text must be a string');
    if (!manifest || !Array.isArray(manifest.slices) || !Array.isArray(manifest.commands) || !Array.isArray(manifest.requirements)) throw new Error('manifest must be a validated compact plan manifest');
    const lines = classifyLines(text);
    // A commented or malformed mark still counts: an attempt to opt in must not be skipped silently.
    const marks = lines.filter((line) => !line.hidden && /^ {0,3}<!--[\W_]*awm[\W_]*authoring/i.test(line.text));
    if (marks.length === 0) return { state: 'unmarked' };
    if (marks.length > 1 || marks[0].text.trim() !== AUTHORING_MARK) return invalid('PLAN_AUTHORING', `the authoring mark must occur once, exactly as ${AUTHORING_MARK}`);
    const declarations = declarationsBySlice(lines, manifest.slices);
    for (const slice of manifest.slices) {
        const found = declarations.get(slice.id)!;
        const impact = impactProblem(slice, found.impacts);
        if (impact) return invalid('PLAN_IMPACT', `slice ${slice.id}: ${impact}`, `${slice.id}/Surfaces`);
        const proof = proofProblem(slice, found.proofs, manifest);
        if (proof) return invalid('PLAN_PROOF', `slice ${slice.id}: ${proof}`, `${slice.id}/Evidence`);
    }
    return { state: 'valid', version: 'v1' };
}
