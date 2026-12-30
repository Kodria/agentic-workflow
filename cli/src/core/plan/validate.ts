import { loadExternal, externalRunId, externalVersion, type ExternalPlan } from '../evidence/external-snapshot';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { parseJsonNoDuplicate } from './json';
import type { CompactPlanManifest, CompactPlanV2, PlanSlice, PlanValidationReport } from './types';
import { isObservableInode } from '../fs-identity';
import { executionPlanDigest } from './identity';
import { checkAuthoring } from './authoring';

const START = '<!-- AWM:COMPACT-SLICES:START v1 -->';
const END = '<!-- AWM:COMPACT-SLICES:END v1 -->';
const START_V2 = '<!-- AWM:COMPACT-SLICES:START v2 -->';
const END_V2 = '<!-- AWM:COMPACT-SLICES:END v2 -->';
const MAX_PLAN = 1024 * 1024;
const MAX_MANIFEST = 256 * 1024;
const MAX_SOURCE = 1024 * 1024;
const MAX_STRING = 4096;
const ENTITY_ID = /^[A-Z][A-Z0-9-]{0,63}$/;
const REQUIREMENT_ID = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*(?:\.[A-Z0-9]+(?:-[A-Z0-9]+)*)*$/;
const PLAN_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SHELL = new Set([
    'sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'cmd', 'powershell', 'pwsh',
    'env', 'busybox', 'node', 'nodejs', 'deno', 'bun', 'python', 'python3', 'ruby', 'perl', 'php', 'lua',
]);
const verifiedValidReports = new WeakSet<object>();
const verifiedSnapshots = new WeakMap<object, string>();

function freezeJson(value: unknown): void {
    if (value === null || typeof value !== 'object') return;
    for (const child of Object.values(value)) freezeJson(child);
    Object.freeze(value);
}

/** Require a process-local, immutable report issued by successful core validation. */
export function assertVerifiedValidPlanReport(report: PlanValidationReport): void {
    if (!report || typeof report !== 'object' || report.state !== 'valid' || !verifiedValidReports.has(report)) {
        throw new Error('plan validator returned an invalid valid report');
    }
}

/** The exact immutable validator snapshot, never a later reopen of the path. */
export function verifiedPlanSnapshot(report: PlanValidationReport): string {
    assertVerifiedValidPlanReport(report);
    const snapshot = verifiedSnapshots.get(report);
    if (snapshot === undefined) throw new Error('verified plan snapshot unavailable');
    return snapshot;
}

function isLauncher(program: string): boolean {
    const base = path.posix.basename(program).toLowerCase();
    return SHELL.has(base.replace(/\.exe$/, '')) || /^(?:node(?:js)?|py(?:thon(?:w)?\d*(?:\.\d+)?)?|deno|bun|ruby(?:\d+(?:\.\d+)*)?|perl(?:\d+(?:\.\d+)*)?|(?:a|ba|c|tc|z|da|k)?sh|busybox|cmd|powershell|pwsh|wscript|cscript)(?:\.exe)?(?:[-.][a-z0-9][a-z0-9.-]*)?$/i.test(base);
}

function diagnostic(code: string, message: string, field?: string): PlanValidationReport { return { state: 'invalid', diagnostics: [{ code, message, ...(field ? { field } : {}) }] }; }
function unsupported(schema: string): PlanValidationReport { return { state: 'unsupported', schema, diagnostics: [{ code: 'PLAN_UNSUPPORTED_SCHEMA', message: 'unsupported compact plan schema; update the CLI' }] }; }
function schemaClassification(candidate: unknown): PlanValidationReport | undefined {
    if (!object(candidate) || !Object.prototype.hasOwnProperty.call(candidate, 'schema')) return undefined;
    if (typeof candidate.schema !== 'string') return diagnostic('PLAN_MARKERS', 'compact markers must occur once in order');
    if (Buffer.byteLength(candidate.schema, 'utf8') > MAX_STRING) return diagnostic('PLAN_LIMIT', 'schema exceeds maximum string size');
    if (candidate.schema.startsWith('compact-slices/') && candidate.schema !== 'compact-slices/v1') return unsupported(candidate.schema);
    return diagnostic('PLAN_MARKERS', 'compact markers must occur once in order');
}
function embeddedJsonObjects(text: string): string[] {
    const outer: string[] = []; const nested: string[] = []; const starts: number[] = [];
    let quoted = false; let escaped = false;
    for (let index = 0; index < text.length; index += 1) {
        const character = text[index];
        if (starts.length === 0) { if (character === '{') starts.push(index); continue; }
        if (quoted) {
            if (character === '\n') { quoted = false; escaped = false; }
            else if (escaped) escaped = false;
            else if (character === '\\') escaped = true;
            else if (character === '"') quoted = false;
            continue;
        }
        if (character === '"') { quoted = true; continue; }
        if (character === '{') { starts.push(index); continue; }
        if (character !== '}') continue;
        const start = starts.pop();
        if (start === undefined || index - start > MAX_MANIFEST) continue;
        const found = starts.length === 0 ? outer : nested;
        if (found.length < 64) found.push(text.slice(start, index + 1));
    }
    return [...outer, ...nested].slice(0, 64);
}
function markerlessSchemaClassification(text: string): PlanValidationReport | undefined {
    const candidates = [text.trim(), ...embeddedJsonObjects(text)];
    for (const source of candidates) {
        try { const classification = schemaClassification(parseJsonNoDuplicate(source)); if (classification) return classification; } catch { /* try the next bounded JSON object */ }
    }
    return undefined;
}
function count(text: string, token: string): number { return text.split(token).length - 1; }
function object(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function jsonStringAt(text: string, start: number): { value: string; end: number } | undefined {
    if (text[start] !== '"') return undefined;
    for (let end = start + 1; end < text.length && end - start <= MAX_STRING; end += 1) {
        if (text[end] === '\\') { end += 1; continue; }
        if (text[end] !== '"') continue;
        try { const value = JSON.parse(text.slice(start, end + 1)); return typeof value === 'string' ? { value, end: end + 1 } : undefined; } catch { return undefined; }
    }
    return undefined;
}
function compactSchemaSignal(text: string): boolean {
    for (let start = text.indexOf('"'); start >= 0; start = text.indexOf('"', start + 1)) {
        const key = jsonStringAt(text, start); if (!key) continue;
        if (key.value !== 'schema') { start = key.end - 1; continue; }
        const colon = text.slice(key.end).match(/^\s*:/); if (!colon) continue;
        const value = jsonStringAt(text, key.end + colon[0].length); if (value?.value.startsWith('compact-slices/')) return true;
    }
    return false;
}
function executionModeFromValidatedText(text: string): 'interactivo' | 'desatendido' {
    const raw = /^\s*\*\*Modo de ejecución:\*\*\s*([^\r\n]+)\s*$/mi.exec(text)?.[1]?.trim().replace(/^`|`$/g, '');
    return raw === 'desatendido' ? 'desatendido' : 'interactivo';
}
function exact(value: unknown, fields: string[]): value is Record<string, unknown> {
    return object(value) && Object.keys(value).length === fields.length && fields.every((field) => Object.prototype.hasOwnProperty.call(value, field));
}
function allStrings(value: unknown, max = MAX_STRING): value is string[] { return Array.isArray(value) && value.every((item) => typeof item === 'string' && Buffer.byteLength(item, 'utf8') <= max); }
function validId(value: unknown): value is string { return typeof value === 'string' && ENTITY_ID.test(value); }
function validRequirementId(value: unknown): value is string {
    return typeof value === 'string' && Buffer.byteLength(value, 'utf8') <= 64 && REQUIREMENT_ID.test(value);
}
function inside(root: string, candidate: string): boolean { const relative = path.relative(root, candidate); return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative)); }
function validRelative(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0 && Buffer.byteLength(value, 'utf8') <= MAX_STRING && !path.isAbsolute(value) && !path.win32.isAbsolute(value) && !value.includes('\\') && value.split('/').every((part) => part !== '' && part !== '.' && part !== '..') && path.posix.normalize(value) === value;
}
interface InspectedFile { path: string; stat: fs.BigIntStats; }
type InspectedRead = { state: 'ok'; bytes: Buffer } | { state: 'unsafe' } | { state: 'limit' } | { state: 'read' };
function regularInside(root: string, relative: string): InspectedFile | undefined {
    if (!validRelative(relative)) return undefined;
    const candidate = path.join(root, relative); if (!inside(root, candidate)) return undefined;
    const parts = relative.split('/'); let current = root; let stat: fs.BigIntStats | undefined;
    try {
        for (const part of parts) { current = path.join(current, part); stat = fs.lstatSync(current, { bigint: true }); if (stat.isSymbolicLink()) return undefined; }
        if (!stat?.isFile()) return undefined;
        const real = fs.realpathSync(candidate);
        return inside(root, real) ? { path: real, stat } : undefined;
    } catch { return undefined; }
}
function sameIdentity(inspected: fs.BigIntStats, opened: fs.BigIntStats): boolean {
    return typeof inspected.dev === 'bigint' && typeof inspected.ino === 'bigint' && isObservableInode(inspected.ino)
        && opened.isFile() && inspected.dev === opened.dev && inspected.ino === opened.ino;
}
function readInspected(file: InspectedFile, max: number): InspectedRead {
    if (file.stat.size > BigInt(max)) return { state: 'limit' };
    let descriptor: number | undefined;
    try {
        descriptor = fs.openSync(file.path, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
        const opened = fs.fstatSync(descriptor, { bigint: true });
        if (!sameIdentity(file.stat, opened)) return { state: 'unsafe' };
        if (opened.size > BigInt(max)) return { state: 'limit' };
        if (opened.size !== file.stat.size) return { state: 'unsafe' };
        const bytes = Buffer.alloc(Number(opened.size));
        let offset = 0;
        while (offset < bytes.length) {
            const read = fs.readSync(descriptor, bytes, offset, bytes.length - offset, offset);
            if (read <= 0) return { state: 'read' };
            offset += read;
        }
        const after = fs.fstatSync(descriptor, { bigint: true });
        if (!sameIdentity(file.stat, after)) return { state: 'unsafe' };
        if (after.size > BigInt(max) || bytes.length > max) return { state: 'limit' };
        if (after.size !== opened.size) return { state: 'unsafe' };
        return { state: 'ok', bytes };
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        return { state: code === 'ELOOP' || code === 'ENOENT' || code === 'ENOTDIR' ? 'unsafe' : 'read' };
    } finally {
        if (descriptor !== undefined) {
            try { fs.closeSync(descriptor); } catch { /* best-effort close after a failed inspected read */ }
        }
    }
}
function executableInside(root: string, relative: string): string | undefined {
    const file = regularInside(root, relative);
    return file && (process.platform === 'win32' ? /\.(?:exe|cmd|bat)$/i.test(file.path) : (file.stat.mode & 0o111n) !== 0n) ? file.path : undefined;
}
function refs(value: unknown, known: Set<string>): boolean { return allStrings(value) && value.every((id) => known.has(id)); }
function uniqueRefs(value: unknown, known: Set<string>): boolean { return refs(value, known) && new Set(value as string[]).size === (value as string[]).length; }
function unsafeCommand(value: string): boolean { return /[\0\r\n]|[`$]|\$\(|\$\{|[;&|<>*?\[\]{}()]/.test(value); }
function normalizeLineEndings(text: string): string { return text.replace(/\r\n?/g, '\n'); }
/** El mismo texto, línea por línea, con los bloques de código en blanco: ahí no hay estructura. */
export function withoutFencedCode(text: string): string {
    let fence: { character: string; length: number } | undefined;
    return text.split('\n').map((line) => {
        const marker = /^(?: {0,3})(`{3,}|~{3,})/.exec(line)?.[1];
        if (marker && (!fence || (marker[0] === fence.character && marker.length >= fence.length))) {
            fence = fence ? undefined : { character: marker[0], length: marker.length };
            return '';
        }
        return fence ? '' : line;
    }).join('\n');
}
function checkMarkdown(text: string, slices: PlanSlice[]): PlanValidationReport | undefined {
    const markdown = withoutFencedCode(text);
    const headingOffsets = new Set<number>();
    for (const slice of slices) {
    const anchor = `<a id="${slice.sectionAnchor}"></a>`;
        if (count(markdown, anchor) !== 1) return diagnostic('PLAN_MARKDOWN_ANCHOR', 'slice anchor must occur exactly once');
        const start = markdown.indexOf(anchor); const heading = `### Slice ${slice.id}: ${slice.title}`;
    const expectedHeading = start + anchor.length + 1;
        if (markdown[start + anchor.length] !== '\n') return diagnostic('PLAN_MARKDOWN_HEADING', 'slice heading must immediately follow anchor');
        const headingEnd = markdown.indexOf('\n', expectedHeading);
        if (markdown.slice(expectedHeading, headingEnd < 0 ? markdown.length : headingEnd) !== heading) return diagnostic('PLAN_MARKDOWN_HEADING', 'slice heading must exactly match manifest after anchor');
    const headingAt = expectedHeading;
        headingOffsets.add(headingAt);
    }
    for (const match of markdown.matchAll(/^### Slice .*$/gm)) {
        if (!headingOffsets.has(match.index ?? -1)) return diagnostic('PLAN_MARKDOWN_HEADING', 'slice headings must immediately follow declared anchors');
    }
    for (const slice of slices) {
        const anchor = `<a id="${slice.sectionAnchor}"></a>`;
        const start = markdown.indexOf(anchor); const heading = `### Slice ${slice.id}: ${slice.title}`;
        const headingAt = start + anchor.length + 1;
        const next = markdown.indexOf('\n### Slice ', headingAt + heading.length); const end = next < 0 ? markdown.length : next;
        const section = markdown.slice(start, end);
    for (const name of ['Surfaces', 'Implementation', 'Edge cases', 'Evidence', 'Fallback']) {
        if ((section.match(new RegExp(`^#### ${name}\\s*$`, 'gm')) ?? []).length !== 1) return diagnostic('PLAN_MARKDOWN_SECTION', 'each required slice subsection must occur exactly once');
        const match = new RegExp(`^#### ${name}\\s*\\n\\s*([^#\\s][\\s\\S]*?)(?=\\n#### |$)`, 'm').exec(section);
        if (!match || /\b(?:TODO|TBD|placeholder|draft)\b/i.test(match[1])) return diagnostic('PLAN_MARKDOWN_SECTION', 'slice section must contain complete prose');
    }
    }
    return undefined;
}

/** Shared parser. A supplied snapshot is already descriptor-anchored by its caller. */
const externalReports = new WeakMap<object, ExternalPlan>();
export function externalOf(report: PlanValidationReport): ExternalPlan | undefined { return externalReports.get(report); }

export function validateExternalSnapshot(root: string, ext: ExternalPlan, preview = false): PlanValidationReport {
    return validatePlan(ext.planPath, root, Buffer.from(ext.plan), ext, preview);
}

function validatePlan(planPath: string, cwd: string, snapshot?: Buffer, ext?: ExternalPlan, preview = false): PlanValidationReport {
    if (typeof planPath !== 'string' || planPath.length === 0) throw new Error('planPath must be a non-empty path');
    if (typeof cwd !== 'string' || cwd.length === 0) throw new Error('cwd must be a non-empty directory path');
    let root: string; try { root = fs.realpathSync(cwd); if (!fs.statSync(root).isDirectory()) throw new Error(); } catch { throw new Error('cwd must resolve to an existing directory'); }
    const candidate = path.resolve(root, planPath); if (!inside(root, candidate)) return diagnostic('PLAN_PATH_UNSAFE', 'plan path must be inside cwd');
    const relativePlan = path.relative(root, candidate).replace(/\\/g, '/');
    if (!ext && /^\.awm\/evidence\/cycles\/[^/]+\/external-plan\.md$/i.test(relativePlan)) {
        try {
            const id = externalRunId(relativePlan);
            ext = id ? loadExternal(root, id) : undefined;
            if (!ext || (snapshot && !snapshot.equals(Buffer.from(ext.plan)))) throw new Error();
            snapshot = Buffer.from(ext.plan);
        } catch { return diagnostic('PLAN_EXTERNAL', 'recover the approved external plan and documents'); }
    }
    let bytes: Buffer;
    if (snapshot) {
        if (snapshot.length > MAX_PLAN) return diagnostic('PLAN_LIMIT', 'plan exceeds maximum size');
        bytes = Buffer.from(snapshot);
    } else {
        const planFile = regularInside(root, relativePlan);
        if (!planFile) return diagnostic('PLAN_PATH_UNSAFE', 'plan path must be a contained regular non-symlink file');
        const planRead = readInspected(planFile, MAX_PLAN);
        if (planRead.state === 'unsafe') return diagnostic('PLAN_PATH_UNSAFE', 'plan path changed after inspection');
        if (planRead.state === 'limit') return diagnostic('PLAN_LIMIT', 'plan exceeds maximum size');
        if (planRead.state === 'read') return diagnostic('PLAN_READ', 'plan cannot be read');
        bytes = planRead.bytes;
    }
    let text: string; try { text = normalizeLineEndings(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)); } catch { return diagnostic('PLAN_ENCODING', 'plan must be valid UTF-8'); }
    const starts = count(text, START); const ends = count(text, END); const signaled = starts > 0 || ends > 0 || count(text, START_V2) > 0 || count(text, END_V2) > 0 || compactSchemaSignal(text);
    if (!signaled) return markerlessSchemaClassification(text) ?? { state: 'migration-required', reason: 'unmarked-plan' };
    const start = text.includes(START_V2) ? START_V2 : START;
    const end = start === START_V2 ? END_V2 : END;
    const startsForSchema = count(text, start); const endsForSchema = count(text, end);
    if (starts === 0 && ends === 0 && startsForSchema === 0 && endsForSchema === 0) return markerlessSchemaClassification(text) ?? diagnostic('PLAN_MARKERS', 'compact markers must occur once in order');
    if (startsForSchema !== 1 || endsForSchema !== 1 || text.indexOf(start) > text.indexOf(end) || (start === START && (count(text, START_V2) !== 0 || count(text, END_V2) !== 0)) || (start === START_V2 && (starts !== 0 || ends !== 0))) return diagnostic('PLAN_MARKERS', 'compact markers must occur once in order');
    const body = text.slice(text.indexOf(start) + start.length, text.indexOf(end)); if (Buffer.byteLength(body, 'utf8') > MAX_MANIFEST) return diagnostic('PLAN_LIMIT', 'manifest exceeds maximum size');
    let raw: unknown; try { raw = parseJsonNoDuplicate(body.trim()); } catch { return diagnostic('PLAN_JSON', 'manifest must be valid JSON without duplicate keys'); }
    if (!object(raw)) return diagnostic('PLAN_SHAPE', 'manifest must be an object');
    if (typeof raw.schema === 'string' && Buffer.byteLength(raw.schema, 'utf8') > MAX_STRING) return diagnostic('PLAN_LIMIT', 'schema exceeds maximum string size');
    if (typeof raw.schema === 'string' && raw.schema.startsWith('compact-slices/') && raw.schema !== 'compact-slices/v1' && !(raw.schema === 'compact-slices/v2' && start === START_V2)) return unsupported(raw.schema);
    if (!exact(raw, ['schema', 'planId', 'requirements', 'sources', 'commands', 'slices', 'closureCommands'])) return diagnostic(Object.keys(raw).some((key) => !['schema', 'planId', 'requirements', 'sources', 'commands', 'slices', 'closureCommands'].includes(key)) ? 'PLAN_UNKNOWN_FIELD' : 'PLAN_MISSING_FIELD', 'manifest fields must exactly match the contract');
    if (!Array.isArray(raw.requirements) || !Array.isArray(raw.sources) || !Array.isArray(raw.commands) || !Array.isArray(raw.slices) || !Array.isArray(raw.closureCommands)) return diagnostic('PLAN_SHAPE', 'manifest collections are invalid');
    if (raw.requirements.length > 256 || raw.sources.length > 256 || raw.commands.length > 512 || raw.slices.length > 64 || raw.closureCommands.length > 512) return diagnostic('PLAN_LIMIT', 'manifest exceeds collection limits');
    if (typeof raw.planId === 'string' && Buffer.byteLength(raw.planId, 'utf8') > MAX_STRING) return diagnostic('PLAN_LIMIT', 'plan id exceeds maximum string size');
    if ((raw.schema !== 'compact-slices/v1' && raw.schema !== 'compact-slices/v2') || (raw.schema === 'compact-slices/v1' && start !== START) || (raw.schema === 'compact-slices/v2' && start !== START_V2) || typeof raw.planId !== 'string' || !PLAN_ID.test(raw.planId) || !allStrings(raw.requirements) || new Set(raw.requirements).size !== raw.requirements.length) return diagnostic('PLAN_SHAPE', 'manifest scalar fields are invalid');
    const dispatchHeaders = Array.from(text.slice(0, text.indexOf(start)).matchAll(/^[ \t]*\*\*Modo de despacho:\*\*[ \t]*([^\r\n]*)$/gm), match => match[1].trim());
    if (dispatchHeaders.length > 1 || dispatchHeaders.some(value => value !== 'proveedor-nativo' && value !== 'awm-routed')) return diagnostic('PLAN_DISPATCH_MODE', 'dispatch mode must occur once and be proveedor-nativo or awm-routed');
    const dispatchMode = dispatchHeaders[0] as 'proveedor-nativo' | 'awm-routed' | undefined;
    if (dispatchMode && ((dispatchMode === 'proveedor-nativo') !== (raw.schema === 'compact-slices/v1'))) return diagnostic('PLAN_DISPATCH_MODE', 'dispatch mode does not match compact plan schema');
    if ((raw.requirements as string[]).some((id) => !validRequirementId(id)) || !allStrings(raw.closureCommands) || new Set(raw.closureCommands as string[]).size !== (raw.closureCommands as string[]).length) return diagnostic('PLAN_SHAPE', 'manifest arrays or identifiers are invalid');
    const sourceIds = new Set<string>();
    for (const source of raw.sources) {
        if (!exact(source, ['id', 'path', 'locator', 'fact']) || !validId(source.id) || sourceIds.has(source.id) || !validRelative(source.path) || typeof source.locator !== 'string' || source.locator.trim().length === 0 || /[\0\r\n]/.test(source.locator) || Buffer.byteLength(source.locator, 'utf8') > MAX_STRING || typeof source.fact !== 'string' || source.fact.trim().length === 0 || Buffer.byteLength(source.fact, 'utf8') > MAX_STRING) return diagnostic('PLAN_SOURCE_SHAPE', 'source fields are invalid');
        sourceIds.add(source.id);
        const name = source.path as string;
        const external = ext?.documents.get(name);
        if (external) {
            if (!external.text.includes(source.locator as string)) return diagnostic('PLAN_SOURCE_LOCATOR', 'locator absent from approved source');
            continue;
        }
        if (ext && /^(?:\.awm|\.git)(?:\/|$)/i.test(name)) return diagnostic('PLAN_SOURCE_UNSAFE', 'private source');
        if (preview) continue;
        const file = regularInside(root, name);
        if (!file) return diagnostic('PLAN_SOURCE_UNSAFE', 'source path must be a contained regular non-symlink file');
        const sourceRead = readInspected(file, MAX_SOURCE);
        if (sourceRead.state === 'unsafe') return diagnostic('PLAN_SOURCE_UNSAFE', 'source path changed after inspection');
        if (sourceRead.state === 'limit') return diagnostic('PLAN_SOURCE_LIMIT', 'source exceeds maximum size');
        if (sourceRead.state === 'read') return diagnostic('PLAN_SOURCE_UNSAFE', 'source cannot be read');
        let contents: string;
        try { contents = new TextDecoder('utf-8', { fatal: true }).decode(sourceRead.bytes); } catch { return diagnostic('PLAN_SOURCE_ENCODING', 'source must be valid UTF-8'); }
        if (!contents.includes(source.locator as string)) return diagnostic('PLAN_SOURCE_LOCATOR', 'source locator must occur in source file');
    }
    if (ext) {
        const declared = new Set((raw.sources as {path: string}[]).map(s => s.path));
        for (const name of ext.documents.keys()) {
            if (!declared.has(name)) return diagnostic('PLAN_SOURCE_SHAPE', 'undeclared external document');
        }
    }
    const commandIds = new Set<string>(); const closureIds = new Set(raw.closureCommands as string[]);
    for (const command of raw.commands) { if (!exact(command, ['id', 'program', 'args', 'covers']) || !validId(command.id) || commandIds.has(command.id) || typeof command.program !== 'string' || command.program.length === 0 || Buffer.byteLength(command.program, 'utf8') > MAX_STRING || !allStrings(command.args) || command.args.length > 128 || !allStrings(command.covers) || new Set(command.covers as string[]).size !== (command.covers as string[]).length || ((command.covers as string[]).length === 0 && !closureIds.has(command.id)) || (command.covers as string[]).some((id) => !validRequirementId(id) || !(raw.requirements as string[]).includes(id))) return diagnostic('PLAN_COMMAND_SHAPE', 'command fields are invalid'); commandIds.add(command.id); const program = command.program as string; if (isLauncher(program) || unsafeCommand(program) || program.includes('\\') || /^[a-zA-Z]:/.test(program) || /\s/.test(program) || (program.includes('/') && !(preview ? validRelative(program) : executableInside(root, program)))) return diagnostic('PLAN_COMMAND_UNSAFE', 'command program is not inert and safe'); if ((command.args as string[]).some(unsafeCommand)) return diagnostic('PLAN_COMMAND_UNSAFE', 'command arguments contain shell syntax'); }
    const sliceIds = new Set<string>(); const owners = new Map<string, number>();
    const sliceFields = ['id', 'title', 'requirements', 'dependsOn', 'sectionAnchor', 'sources', 'redCommands', 'greenCommands', 'reviewEvidence', 'risk', 'fallback'];
    for (const slice of raw.slices) { if (!exact(slice, raw.schema === 'compact-slices/v2' ? [...sliceFields, 'implementerProfile'] : sliceFields) || (raw.schema === 'compact-slices/v2' && !['mechanical', 'integration', 'judgment'].includes(slice.implementerProfile as string)) || !validId(slice.id) || sliceIds.has(slice.id) || typeof slice.title !== 'string' || slice.title.length === 0 || Buffer.byteLength(slice.title, 'utf8') > MAX_STRING || !allStrings(slice.requirements) || (slice.requirements as string[]).length === 0 || (slice.requirements as string[]).some((id) => !validRequirementId(id) || !(raw.requirements as string[]).includes(id)) || !allStrings(slice.dependsOn) || typeof slice.sectionAnchor !== 'string' || slice.sectionAnchor.length === 0 || Buffer.byteLength(slice.sectionAnchor, 'utf8') > MAX_STRING || !uniqueRefs(slice.sources, sourceIds) || !uniqueRefs(slice.redCommands, commandIds) || (slice.redCommands as string[]).length === 0 || !uniqueRefs(slice.greenCommands, commandIds) || (slice.greenCommands as string[]).length === 0 || !allStrings(slice.fallback) || (slice.fallback as string[]).length === 0 || (slice.fallback as string[]).some((item) => item.trim().length === 0) || slice.risk !== 'bounded' && slice.risk !== 'full-context') return diagnostic('PLAN_SLICE_SHAPE', 'slice fields are invalid'); sliceIds.add(slice.id); if (!Array.isArray(slice.reviewEvidence) || slice.reviewEvidence.length !== 2 || new Set(slice.reviewEvidence).size !== 2 || !slice.reviewEvidence.includes('specification') || !slice.reviewEvidence.includes('code-quality')) return diagnostic('PLAN_REVIEW_EVIDENCE', 'review evidence must be specification and code-quality'); for (const requirement of slice.requirements as string[]) owners.set(requirement, (owners.get(requirement) ?? 0) + 1); }
    if ((raw.requirements as string[]).some((requirement) => owners.get(requirement) !== 1)) return diagnostic('PLAN_REQUIREMENT_OWNER', 'each requirement must have exactly one owner');
    const slices = raw.slices as PlanSlice[]; for (const slice of slices) { if (new Set(slice.dependsOn).size !== slice.dependsOn.length || slice.dependsOn.includes(slice.id) || !slice.dependsOn.every((id) => sliceIds.has(id))) return diagnostic('PLAN_DEPENDENCY', 'slice dependencies must resolve and be non-self unique'); }
    const visited = new Set<string>(); const visiting = new Set<string>(); const byId = new Map(slices.map((slice) => [slice.id, slice])); const cycle = (id: string): boolean => { if (visiting.has(id)) return true; if (visited.has(id)) return false; visiting.add(id); const found = byId.get(id)!.dependsOn.some(cycle); visiting.delete(id); visited.add(id); return found; }; if (slices.some((slice) => cycle(slice.id))) return diagnostic('PLAN_DEPENDENCY', 'slice dependencies must be acyclic');
    for (const command of raw.commands as Array<Record<string, unknown>>) { const covers = command.covers as string[]; const references = slices.filter((slice) => slice.redCommands.includes(command.id as string) || slice.greenCommands.includes(command.id as string)); if (covers.length > 0 && !references.some((slice) => covers.some((requirement) => slice.requirements.includes(requirement)))) return diagnostic('PLAN_COMMAND_COVER', 'command coverage must relate to a referencing slice'); }
    for (const slice of slices) { for (const requirement of slice.requirements) { const covered = (raw.commands as Array<Record<string, unknown>>).some((command) => (command.covers as string[]).includes(requirement) && (slice.redCommands.includes(command.id as string) || slice.greenCommands.includes(command.id as string))); if (!covered) return diagnostic('PLAN_REQUIREMENT_COVER', 'each requirement must be covered by a command executed by its owning slice'); } }
    const usedSources = new Set(slices.flatMap((slice) => slice.sources)); const usedCommands = new Set([...slices.flatMap((slice) => [...slice.redCommands, ...slice.greenCommands]), ...(raw.closureCommands as string[])]); if (Array.from(sourceIds).some((id) => !usedSources.has(id)) || Array.from(commandIds).some((id) => !usedCommands.has(id)) || !refs(raw.closureCommands, commandIds)) return diagnostic('PLAN_ORPHAN', 'sources and commands must be referenced');
    if (raw.requirements.length === 0 || raw.sources.length === 0 || raw.commands.length === 0 || raw.slices.length === 0 || raw.closureCommands.length === 0) return diagnostic('PLAN_SHAPE', 'manifest collections must be nonempty');
    const markdown = checkMarkdown(text, slices); if (markdown) return markdown;
    const authoring = checkAuthoring(text, raw as unknown as CompactPlanManifest | CompactPlanV2);
    if (authoring.state === 'invalid') return { state: 'invalid', diagnostics: [authoring.diagnostic] };
    const report: PlanValidationReport = {
        state: 'valid', schema: raw.schema,
        planDigest: crypto.createHash('sha256').update(text, 'utf8').digest('hex'),
        executionDigest: ext ? externalVersion(text, ext.bundleDigest) : executionPlanDigest(text),
        manifest: raw as unknown as CompactPlanManifest | CompactPlanV2, executionMode: executionModeFromValidatedText(text),
        ...(dispatchMode ? { dispatchMode } : {}),
        ...(authoring.state === 'valid' ? { authoring: authoring.version } : {}),
    };
    freezeJson(report);
    verifiedValidReports.add(report);
    verifiedSnapshots.set(report, text);
    if (ext) externalReports.set(report, ext);
    return report;
}

/** Read-only validator for a bounded compact-slices/v1 Markdown plan. */
export function validatePlanFile(planPath: string, cwd = process.cwd()): PlanValidationReport {
    return validatePlan(planPath, cwd);
}

/** Validate an already-authenticated plan snapshot without reopening planPath. */
export function validatePlanSnapshot(planPath: string, cwd: string, text: string): PlanValidationReport {
    if (typeof text !== 'string') throw new Error('plan snapshot must be text');
    return validatePlan(planPath, cwd, Buffer.from(text, 'utf8'));
}
