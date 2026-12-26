import fs from 'fs';
import path from 'path';
import type { ContextEntryV1, ContextIndexV1, ContextKernelInspection, ContextTier } from './types';

const INDEX_PATH = ['.awm', 'context', 'index.json'];
const ROOT_CONTEXT_FILES = ['AGENTS.md', 'CONSTITUTION.md', 'CLAUDE.md'];
const START_MARKER = '<!-- AWM:CONTEXT-KERNEL:START v1 -->';
const END_MARKER = '<!-- AWM:CONTEXT-KERNEL:END v1 -->';
const ANCHOR_MARKER_PREFIX = '<!-- awm-context:';
const KERNEL_MARKER_PREFIX = '<!-- AWM:CONTEXT-KERNEL:';
const TOP_LEVEL_FIELDS = ['schema', 'kernelFiles', 'maxFixedBytes', 'entries'];
const ENTRY_FIELDS = ['id', 'tier', 'path', 'anchor', 'when'];
const REMEDY = 'run project-context-init and review the Context Kernel v1 artifacts';
const MIGRATION = 'run project-context-init and review the generated rule trace; AWM never rewrites project files';
const CARDS_DIR = ['docs', 'awm', 'context'];
const ANCHOR_LINE = /^<!-- (awm-context:CTX-[A-Z0-9]+(?:-[A-Z0-9]+)*) -->$/;
const MAX_CARD_FILES = 500;
const MAX_CONTEXT_BYTES = 4 * 1024 * 1024;

function invalid(detail: string): ContextKernelInspection {
    return { state: 'invalid', detail, remedy: REMEDY };
}

function within(root: string, candidate: string): boolean {
    const relative = path.relative(root, candidate);
    return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

type Line = { text: string; offset: number };

/**
 * The lines outside closed code fences, where a marker can be: a documented example inside a fence
 * is never one. An unclosed fence hides nothing.
 */
function markerLines(contents: string): Line[] {
    const lines: Line[] = [];
    let offset = 0;
    for (const raw of contents.split('\n')) {
        lines.push({ text: raw.trimEnd(), offset });
        offset += raw.length + 1;
    }
    if (lines[0].text.startsWith('\uFEFF')) lines[0] = { text: lines[0].text.slice(1), offset: 1 };
    const found: Line[] = [];
    for (let index = 0; index < lines.length; index++) {
        const open = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/.exec(lines[index].text)?.[1];
        if (open) {
            const closing = new RegExp(`^ {0,3}${open[0]}{${open.length},}$`);
            const end = lines.findIndex((line, at) => at > index && closing.test(line.text));
            if (end !== -1) { index = end; continue; }
        }
        found.push(lines[index]);
    }
    return found;
}

/** An inline code span on one line. */
const CODE_SPAN = /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g;

/**
 * Where a marker is. With a line of its own, those lines and nothing else: a mention beside them is
 * prose. Without one, every occurrence outside inline code, so an indented or inline marker counts.
 */
function markerOffsets(lines: Line[], marker: string): number[] {
    const own = lines.filter((line) => line.text === marker);
    if (own.length > 0) return own.map((line) => line.offset);
    return lines.flatMap(({ text, offset }) => {
        if (!text.includes(marker)) return [];
        const unquoted = text.replace(CODE_SPAN, (span) => ' '.repeat(span.length));
        const found: number[] = [];
        for (let at = unquoted.indexOf(marker); at !== -1; at = unquoted.indexOf(marker, at + marker.length)) found.push(offset + at);
        return found;
    });
}

/** Nothing tells which mention is the marker: say how to single it out instead of only counting. */
function ownLineHint(lines: Line[], ...markers: string[]): string {
    const misplaced = markers.filter((marker) => markerOffsets(lines, marker).length !== 1
        && lines.some((line) => line.text !== marker && line.text.includes(marker))
        && !lines.some((line) => line.text === marker));
    return misplaced.length === 0 ? '' : `; put ${misplaced.join(' and ')} on its own line, with no indentation or other text`;
}

/** Bounded, guarded read of a project context file. */
function readContext(file: string): { contents?: string; detail?: string } {
    try {
        const stat = fs.statSync(file);
        if (!stat.isFile()) return { detail: 'must be a regular file' };
        if (stat.size > MAX_CONTEXT_BYTES) return { detail: `exceeds ${MAX_CONTEXT_BYTES} bytes` };
        return { contents: fs.readFileSync(file, 'utf8') };
    } catch (error) {
        return { detail: `cannot be read: ${error instanceof Error ? error.message : String(error)}` };
    }
}

const isMissing = (error: unknown): boolean => {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR';
};

function exactFields(raw: Record<string, unknown>, fields: string[]): boolean {
    const keys = Object.keys(raw);
    return keys.length === fields.length && fields.every((field) => Object.prototype.hasOwnProperty.call(raw, field));
}

function isNormalizedRelative(value: unknown): value is string {
    if (typeof value !== 'string' || value.length === 0 || path.isAbsolute(value) || path.win32.isAbsolute(value)) return false;
    if (value.includes('\\') || value.split('/').some((part) => part === '.' || part === '..' || part === '')) return false;
    return path.posix.normalize(value) === value;
}

function resolveRegularInside(root: string, relative: unknown): { file?: string; detail?: string } {
    if (!isNormalizedRelative(relative)) return { detail: `invalid repository-relative path ${JSON.stringify(relative)}` };
    const candidate = path.join(root, relative);
    try {
        const stat = fs.statSync(candidate);
        if (!stat.isFile()) return { detail: `${relative} must resolve to a regular file` };
        const real = fs.realpathSync(candidate);
        if (!within(root, real)) return { detail: `${relative} resolves outside the project root` };
        return { file: real };
    } catch (error) {
        return { detail: `${relative} cannot be read: ${error instanceof Error ? error.message : String(error)}` };
    }
}

function parseEntry(raw: unknown): { entry?: ContextEntryV1; detail?: string } {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw) || !exactFields(raw as Record<string, unknown>, ENTRY_FIELDS)) {
        return { detail: 'each index entry must contain exactly id, tier, path, anchor, when' };
    }
    const value = raw as Record<string, unknown>;
    if (typeof value.id !== 'string' || !/^CTX-[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(value.id) || Buffer.byteLength(value.id, 'utf8') > 80) {
        return { detail: 'entry id must match CTX-[A-Z0-9-]+ and be at most 80 bytes' };
    }
    if (value.tier !== 'kernel' && value.tier !== 'selective') return { detail: 'entry tier must be kernel or selective' };
    if (!isNormalizedRelative(value.path)) return { detail: `invalid repository-relative path ${JSON.stringify(value.path)}` };
    for (const field of ['anchor', 'when']) {
        if (typeof value[field] !== 'string' || value[field].length === 0 || Buffer.byteLength(value[field], 'utf8') > 500) {
            return { detail: `entry ${field} must be a non-empty string of at most 500 bytes` };
        }
    }
    return { entry: { id: value.id, tier: value.tier as ContextTier, path: value.path, anchor: value.anchor as string, when: value.when as string } };
}

function parseIndex(contents: string): { index?: ContextIndexV1; detail?: string } {
    let raw: unknown;
    try { raw = JSON.parse(contents); } catch (error) { return { detail: `index is not valid JSON: ${error instanceof Error ? error.message : String(error)}` }; }
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw) || !exactFields(raw as Record<string, unknown>, TOP_LEVEL_FIELDS)) {
        return { detail: 'index must contain exactly schema, kernelFiles, maxFixedBytes, entries' };
    }
    const value = raw as Record<string, unknown>;
    if (value.schema !== 1 || !Number.isSafeInteger(value.schema)) return { detail: 'index schema must be exactly 1' };
    if (!Array.isArray(value.kernelFiles) || value.kernelFiles.length === 0 || value.kernelFiles.some((file) => !isNormalizedRelative(file)) || new Set(value.kernelFiles).size !== value.kernelFiles.length) {
        return { detail: 'kernelFiles must be a non-empty unique normalized path array' };
    }
    if ((value.kernelFiles as string[]).some((file) => file.includes('/'))) return { detail: 'kernelFiles must name root context files' };
    if (!Number.isSafeInteger(value.maxFixedBytes) || (value.maxFixedBytes as number) < 1) return { detail: 'maxFixedBytes must be a positive integer' };
    if (!Array.isArray(value.entries) || value.entries.length === 0) return { detail: 'entries must be a non-empty array' };
    const entries: ContextEntryV1[] = [];
    for (const rawEntry of value.entries) {
        const parsed = parseEntry(rawEntry);
        if (!parsed.entry) return { detail: parsed.detail };
        entries.push(parsed.entry);
    }
    if (new Set(entries.map((entry) => entry.id)).size !== entries.length) return { detail: 'entry ids must be unique' };
    if (new Set(entries.map((entry) => entry.anchor)).size !== entries.length) return { detail: 'entry anchors must be unique' };
    return { index: { schema: 1, kernelFiles: value.kernelFiles as string[], maxFixedBytes: value.maxFixedBytes as number, entries } };
}

function markerBounds(lines: Line[]): { start: number; end: number } | null {
    const starts = markerOffsets(lines, START_MARKER);
    const ends = markerOffsets(lines, END_MARKER);
    if (starts.length !== 1 || ends.length !== 1) return null;
    const start = starts[0] + START_MARKER.length;
    const end = ends[0];
    return start < end ? { start, end } : null;
}

/** A link to a plain file that is not Markdown cannot hold a card; anything else might. */
function harmlessLink(name: string, file: string): boolean {
    if (name.endsWith('.md')) return false;
    try { return fs.statSync(file).isFile(); } catch { return false; }
}

/** Markdown cards under docs/awm/context; a detail when the set cannot be proven complete. */
function cardFiles(root: string): { files: string[] } | { detail: string } {
    const base = CARDS_DIR.join('/');
    try {
        if (fs.lstatSync(path.join(root, base)).isSymbolicLink()) return { detail: `${base} is a symbolic link` };
    } catch (error) {
        return isMissing(error) ? { files: [] } : { detail: `${base} cannot be inspected` };
    }
    const files: string[] = [];
    const pending = [base];
    while (pending.length > 0) {
        const directory = pending.pop()!;
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(path.join(root, directory), { withFileTypes: true });
        } catch (error) {
            if (isMissing(error)) continue;
            return { detail: `${directory} cannot be read` };
        }
        for (const entry of entries) {
            const relative = `${directory}/${entry.name}`;
            if (entry.isSymbolicLink()) {
                if (!harmlessLink(entry.name, path.join(root, relative))) return { detail: `${relative} is a symbolic link` };
            } else if (entry.isDirectory()) pending.push(relative);
            else if (entry.isFile() && entry.name.endsWith('.md')) files.push(relative);
            if (files.length + pending.length > MAX_CARD_FILES) return { detail: `${base} holds too many files` };
        }
    }
    return { files };
}

/** Which file this is, independent of how its path is spelled. */
function fileIdentity(file: string): string {
    const stat = fs.statSync(file, { bigint: true });
    return `${stat.dev}:${stat.ino}`;
}

/**
 * A partial index would let a selection silently skip rules that exist in the project: every
 * anchored rule must be listed, and every marked root file must be a kernel file.
 */
function partialIndex(root: string, index: ContextIndexV1): string | null {
    const cards = cardFiles(root);
    if ('detail' in cards) return `${cards.detail}, so the index cannot be proven complete`;
    const indexed = new Set(index.entries.map((entry) => `${entry.path}#${entry.anchor}`));
    const kernelByIdentity = new Map(index.kernelFiles.map((file) => [fileIdentity(path.join(root, file)), file]));
    for (const relative of new Set([...ROOT_CONTEXT_FILES, ...index.kernelFiles, ...index.entries.map((entry) => entry.path), ...cards.files])) {
        try {
            fs.statSync(path.join(root, relative));
        } catch (error) {
            if (isMissing(error)) continue;
            return `${relative}: cannot be inspected`;
        }
        const target = resolveRegularInside(root, relative);
        if (!target.file) return `${relative}: ${target.detail}`;
        const read = readContext(target.file);
        if (read.contents === undefined) return `${relative}: ${read.detail}`;
        const lines = markerLines(read.contents);
        const anchors = lines.flatMap((line) => ANCHOR_LINE.exec(line.text)?.[1] ?? []);
        // A root file may be a link to a kernel file: its anchors are indexed under that name.
        const rootFile = ROOT_CONTEXT_FILES.includes(relative);
        const listedAs = rootFile ? kernelByIdentity.get(fileIdentity(target.file)) : relative;
        if (listedAs === undefined) {
            if (anchors.length > 0 || lines.some((line) => line.text === START_MARKER)) return `${relative} carries Context Kernel markers but is not in kernelFiles`;
            continue;
        }
        const orphan = anchors.find((anchor) => !indexed.has(`${listedAs}#${anchor}`));
        if (orphan) return `${relative}: anchor ${orphan} is not indexed`;
    }
    return null;
}

/** Inspects project-owned Context Kernel v1 artifacts. Invalid project artifacts are
 * classified explicitly; only invalid public input throws. */
export function inspectContextKernel(cwd: string): ContextKernelInspection {
    if (typeof cwd !== 'string' || cwd.length === 0) throw new Error('cwd must be a non-empty directory path');
    let root: string;
    try {
        root = fs.realpathSync(cwd);
        if (!fs.statSync(root).isDirectory()) throw new Error('not a directory');
    } catch (error) {
        throw new Error(`cwd must resolve to an existing directory: ${error instanceof Error ? error.message : String(error)}`);
    }

    const indexFile = path.join(root, ...INDEX_PATH);
    let indexExists: boolean;
    try {
        fs.lstatSync(indexFile);
        indexExists = true;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return invalid(`${indexFile} cannot be inspected`);
        indexExists = false;
    }
    if (!indexExists) {
        for (const name of ROOT_CONTEXT_FILES) {
            const candidate = path.join(root, name);
            try {
                if (!fs.statSync(candidate).isFile()) continue;
            } catch (error) {
                if (isMissing(error)) continue;
                return invalid(`${name} cannot be inspected: ${error instanceof Error ? error.message : String(error)}`);
            }
            const read = readContext(candidate);
            if (read.contents === undefined) return invalid(`${name} ${read.detail}`);
            const marked = markerLines(read.contents).some((line) => line.text.endsWith('-->')
                && (line.text.startsWith(KERNEL_MARKER_PREFIX) || line.text.startsWith(ANCHOR_MARKER_PREFIX)));
            if (marked) return invalid(`${name} contains Context Kernel markers but ${INDEX_PATH.join('/')} is missing`);
        }
        return { state: 'legacy', remedy: MIGRATION };
    }

    const indexTarget = resolveRegularInside(root, INDEX_PATH.join('/'));
    if (!indexTarget.file) return invalid(`${INDEX_PATH.join('/')}: ${indexTarget.detail}`);
    let parsed: { index?: ContextIndexV1; detail?: string };
    try { parsed = parseIndex(fs.readFileSync(indexTarget.file, 'utf8')); } catch (error) { return invalid(`${INDEX_PATH.join('/')}: cannot be read: ${error instanceof Error ? error.message : String(error)}`); }
    if (!parsed.index) return invalid(`${INDEX_PATH.join('/')}: ${parsed.detail}`);
    const index = parsed.index;

    const files = new Map<string, Line[]>();
    for (const kernelFile of index.kernelFiles) {
        const target = resolveRegularInside(root, kernelFile);
        if (!target.file) return invalid(`${kernelFile}: ${target.detail}`);
        const read = readContext(target.file);
        if (read.contents === undefined) return invalid(`${kernelFile}: ${read.detail}`);
        const lines = markerLines(read.contents);
        if (!markerBounds(lines)) return invalid(`${kernelFile}: requires exactly one ordered Context Kernel v1 marker pair${ownLineHint(lines, START_MARKER, END_MARKER)}`);
        files.set(kernelFile, lines);
    }

    for (const entry of index.entries) {
        const target = resolveRegularInside(root, entry.path);
        if (!target.file) return invalid(`${entry.path}: ${target.detail}`);
        let lines = files.get(entry.path);
        if (!lines) {
            const read = readContext(target.file);
            if (read.contents === undefined) return invalid(`${entry.path}: ${read.detail}`);
            lines = markerLines(read.contents);
        }
        const marker = `<!-- ${entry.anchor} -->`;
        const anchored = markerOffsets(lines, marker);
        if (anchored.length !== 1) return invalid(`${entry.path}: anchor ${entry.anchor} must appear exactly once${ownLineHint(lines, marker)}`);
        const anchor = anchored[0];
        const bounds = files.has(entry.path) ? markerBounds(lines) : null;
        if (entry.tier === 'kernel') {
            if (!files.has(entry.path)) return invalid(`${entry.path}: kernel entry must point to a kernel file`);
            if (!bounds || anchor < bounds.start || anchor >= bounds.end) return invalid(`${entry.path}: kernel anchor ${entry.anchor} must be inside the protected region`);
        } else if (bounds && anchor >= bounds.start && anchor < bounds.end) {
            return invalid(`${entry.path}: selective anchor ${entry.anchor} must be outside the protected region`);
        }
    }

    let fixedBytes = 0;
    for (const name of ROOT_CONTEXT_FILES) {
        const candidate = path.join(root, name);
        if (!fs.existsSync(candidate)) continue;
        const target = resolveRegularInside(root, name);
        if (!target.file) return invalid(`${name}: ${target.detail}`);
        fixedBytes += fs.statSync(target.file).size;
    }
    if (fixedBytes > index.maxFixedBytes) return invalid(`fixed context bytes ${fixedBytes} exceed maxFixedBytes ${index.maxFixedBytes}`);
    const missing = partialIndex(root, index);
    if (missing) return invalid(`partial index: ${missing}`);
    return { state: 'valid', schema: 1, index, fixedBytes };
}

export interface ContextSelection {
    state: ContextKernelInspection['state'];
    /** `CTX-ID | path | anchor` of the entries that demonstrably apply, in index order. */
    references: string[];
    /** Every reference of a valid index, for full context. */
    all: string[];
    /** A selective card was neither shown to apply nor declared not to. */
    uncertain: boolean;
}

const referenceLine = (entry: ContextEntryV1): string => `${entry.id} | ${entry.path} | ${entry.anchor}`;

/**
 * Compact references for a role capsule. Kernel entries always apply. A selective one applies
 * only when `paths` (the plan's own sources) names its card or the controller chose it; `none`
 * declares that no other card applies. A choice that the index does not hold is an error.
 */
export function selectContextReferences(cwd: string, options: { paths: readonly string[]; chosen: readonly string[] }): ContextSelection {
    const inspection = inspectContextKernel(cwd);
    if (inspection.state !== 'valid') return { state: inspection.state, references: [], all: [], uncertain: false };
    const { entries } = inspection.index;
    const chosen = options.chosen.filter((id) => id !== 'none');
    if (chosen.some((id) => !entries.some((entry) => entry.id === id))) throw new Error('a chosen CTX id is not in the Context Kernel index');
    const applies = entries.filter((entry) => entry.tier === 'kernel' || chosen.includes(entry.id) || options.paths.includes(entry.path));
    return {
        state: 'valid', references: applies.map(referenceLine), all: entries.map(referenceLine),
        uncertain: options.chosen.length === 0 && applies.length < entries.length,
    };
}
