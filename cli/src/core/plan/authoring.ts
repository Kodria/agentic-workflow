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
interface Declaration { subsection: string | undefined; fields: string[]; }
interface Declarations { impacts: Declaration[]; proofs: Declaration[]; }

/** Words that fill a field without saying anything. */
const EMPTY_VALUES = new Set(['n/a', 'na', 'none', 'ninguno', 'ninguna', 'nadie', 'tbd', 'pendiente']);

/** CommonMark fence rules: a closer carries no info string, and a backtick info
 * string cannot contain a backtick. Fences inside HTML comment blocks are inert. */
function classifyLines(text: string): Line[] {
    let fence: { character: string; length: number } | undefined;
    let comment = false;
    return text.replace(/^\uFEFF/, '').split('\n').map((line) => {
        const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
        if (fence) {
            if (marker && marker[1][0] === fence.character && marker[1].length >= fence.length && marker[2].trim() === '') fence = undefined;
            return { text: line, hidden: true, commented: false };
        }
        if (comment) {
            if (line.includes('-->')) comment = false;
            return { text: line, hidden: false, commented: true };
        }
        if (marker && (marker[1][0] !== '`' || !marker[2].includes('`'))) {
            fence = { character: marker[1][0], length: marker[1].length };
            return { text: line, hidden: true, commented: false };
        }
        comment = /^ {0,3}<!--/.test(line) && !line.includes('-->');
        return { text: line, hidden: false, commented: comment };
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
    for (const line of lines) {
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
        (declaration[1] === 'Impacto' ? current.impacts : current.proofs).push({ subsection, fields: fieldsOf(line.text) });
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
        if (proof.subsection !== 'Evidence') return 'proof lines must be under Evidence';
        if (proof.fields.length !== 4) return 'proof line must have exactly the requirement, observable failure and command fields';
        const [, requirement, failure, commandId] = proof.fields;
        if (!owned.has(requirement)) return 'proof line names a requirement this slice does not own';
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
    if (!manifest || !Array.isArray(manifest.slices) || !Array.isArray(manifest.commands)) throw new Error('manifest must be a validated compact plan manifest');
    const lines = classifyLines(text);
    // A commented or malformed mark still counts: an attempt to opt in must not be skipped silently.
    const marks = lines.filter((line) => !line.hidden && /^ {0,3}<!--\s*awm:authoring/i.test(line.text));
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
