// cli/src/core/evidence/native-verdict.ts
//
// Dictamen nativo sin journal (diseño §3.2): la línea terminal `AWM-VERDICT/1`, el
// encabezado `AWM-DISPATCH/1` y el contraste con el cuerpo del rol. Puro: no toca disco.
//
// El mensaje del revisor es entrada no confiable. Nada de él se devuelve salvo
// campos validados y cerrados; los motivos de rechazo son enums, nunca su texto.
import { parseJsonNoDuplicate } from '../plan/json';
import { isSourceId, sha256 } from '../audit/schema';

export const VERDICT_PREFIX = 'AWM-VERDICT/';
export const VERDICT_TAG = 'AWM-VERDICT/1';
export const DISPATCH_TAG = 'AWM-DISPATCH/1';
export const MAX_VERDICT_LINE_BYTES = 4096;
export const MAX_VERDICT_FINDINGS = 32;
const MAX_REQUESTED_SOURCES = 64;
/** Cota del mensaje examinado: un informe de revisión es compacto. */
export const MAX_RETURN_BYTES = 1024 * 1024;

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const FINDING = /^[A-Za-z0-9._:-]{1,96}$/;

export type VerdictResult = 'clean' | 'changes-requested' | 'interrupted';
export interface Verdict { dispatchId: string; result: VerdictResult; findingIds: string[]; }
export type InvalidReason = 'multiple' | 'not-terminal' | 'malformed' | 'oversized';
export type NativeReturn =
    | { kind: 'none'; body: string }
    | { kind: 'verdict'; body: string; verdict: Verdict }
    | { kind: 'invalid'; body: string; reason: InvalidReason };
export type BodyIssue = 'contradiction' | 'needs-context' | null;

/** Todos los ID de fuente de las líneas `missing-source:`, separados por coma o espacio; el resto es texto libre. */
function requestedSources(body: string): string[] {
    const named = [...body.matchAll(/^[ \t]*missing-source:(.*)$/gm)].flatMap((match) => match[1].split(/[\s,]+/));
    return [...new Set(named.filter(isSourceId))].slice(0, MAX_REQUESTED_SOURCES);
}

/** Lo único del retorno que se conserva: campos cerrados y una huella. */
export interface ReturnSummary {
    kind: NativeReturn['kind'];
    verdict: Verdict | null;
    reason: InvalidReason | null;
    issue: BodyIssue;
    /** Las fuentes que pide un `NEEDS_CONTEXT`, en un único lote; solo las que son ID de fuente. */
    missingSources: string[];
}

export const dispatchHeader = (dispatchId: string): string => `${DISPATCH_TAG} ${dispatchId}`;

/** Lo entregado en un encargo: su tamaño y las fuentes que nombra, nunca sus palabras. */
export function observedContext(prompt: string): { bytes: number; sourceIds: string[] } {
    const sourceIds = [...new Set(prompt.split(/[^A-Za-z0-9-]+/).filter(isSourceId))].slice(0, 64);
    return { bytes: Buffer.byteLength(prompt, 'utf8'), sourceIds };
}

/** El ID del encargo si la PRIMERA línea es exactamente `AWM-DISPATCH/1 <uuid v4>`. */
export function dispatchIdOf(text: unknown): string | null {
    if (typeof text !== 'string') return null;
    const end = text.indexOf('\n');
    const first = (end < 0 ? text : text.slice(0, end)).replace(/\r$/, '');
    const tag = `${DISPATCH_TAG} `;
    if (!first.startsWith(tag)) return null;
    const id = first.slice(tag.length);
    return UUID_V4.test(id) ? id : null;
}

/**
 * Saltos normalizados y sin blanco final: dos entregas del mismo mensaje comparan
 * igual. `trimEnd` y no `\s+$`, que es cuadrático en una racha de blancos ajena al final.
 */
export const normalizeMessage = (message: string): string => message.replace(/\r\n/g, '\n').trimEnd();

/** Un mensaje fuera de cota nunca acredita: basta su tamaño y su comienzo para reconocerlo. */
export function messageDigest(message: string): string {
    const bytes = Buffer.byteLength(message, 'utf8');
    return sha256(bytes > MAX_RETURN_BYTES ? `oversized\0${bytes}\0${message.slice(0, MAX_RETURN_BYTES)}` : normalizeMessage(message));
}

function parseVerdictLine(line: string): Verdict | InvalidReason {
    if (Buffer.byteLength(line, 'utf8') > MAX_VERDICT_LINE_BYTES) return 'oversized';
    if (!line.startsWith(`${VERDICT_TAG} `)) return 'malformed';
    let raw: unknown;
    try { raw = parseJsonNoDuplicate(line.slice(VERDICT_TAG.length + 1)); } catch { return 'malformed'; }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'malformed';
    const value = raw as Record<string, unknown>;
    if (Object.keys(value).length !== 3 || !['dispatchId', 'result', 'findingIds'].every((key) => Object.prototype.hasOwnProperty.call(value, key))) return 'malformed';
    return checkedVerdict(value.dispatchId, value.result, value.findingIds);
}

/** Same result and finding constraints for the terminal line and a durable declaration. */
export function checkedVerdict(dispatchId: unknown, result: unknown, findingIds: unknown): Verdict | InvalidReason {
    if (typeof dispatchId !== 'string' || !UUID_V4.test(dispatchId)) return 'malformed';
    if (result !== 'clean' && result !== 'changes-requested' && result !== 'interrupted') return 'malformed';
    if (!Array.isArray(findingIds) || findingIds.length > MAX_VERDICT_FINDINGS
        || !findingIds.every((id) => typeof id === 'string' && FINDING.test(id)) || new Set(findingIds).size !== findingIds.length) return 'malformed';
    if (result === 'clean' && findingIds.length > 0) return 'malformed';
    if (result === 'changes-requested' && findingIds.length === 0) return 'malformed';
    return { dispatchId, result, findingIds: [...findingIds] as string[] };
}

/**
 * Separa la línea terminal del cuerpo. Toda línea que empiece (con o sin sangría)
 * por `AWM-VERDICT/` cuenta como bloque: más de una, o una que no sea la última
 * línea con contenido, se rechaza.
 */
export function parseNativeReturn(message: unknown): NativeReturn {
    if (typeof message !== 'string') throw new Error('return message must be a string');
    if (Buffer.byteLength(message, 'utf8') > MAX_RETURN_BYTES) return { kind: 'invalid', body: '', reason: 'oversized' };
    const lines = normalizeMessage(message).split('\n');
    const marked = lines.map((line, index) => (line.trimStart().startsWith(VERDICT_PREFIX) ? index : -1)).filter((index) => index >= 0);
    if (marked.length === 0) return { kind: 'none', body: lines.join('\n') };
    const at = marked[marked.length - 1];
    const body = lines.slice(0, at).join('\n').trimEnd();
    if (marked.length > 1) return { kind: 'invalid', body, reason: 'multiple' };
    if (at !== lines.length - 1) return { kind: 'invalid', body, reason: 'not-terminal' };
    const parsed = parseVerdictLine(lines[at]);
    return typeof parsed === 'string' ? { kind: 'invalid', body, reason: parsed } : { kind: 'verdict', body, verdict: parsed };
}

/** Lo que el propio cuerpo dice del resultado, en los formatos de los roles de AWM. */
interface BodyClaim { needsContext: boolean; approves: boolean | null; broken: boolean; }

function jsonBody(body: string): { findings: unknown[] } | 'broken' | null {
    const fenced = /^```(?:json)?\n([\s\S]*)\n```$/.exec(body.trim());
    const text = (fenced ? fenced[1] : body).trim();
    if (!text.startsWith('{')) return null;
    let raw: unknown;
    try { raw = parseJsonNoDuplicate(text); } catch { return 'broken'; }
    const findings = (raw as Record<string, unknown> | null)?.findings;
    return Array.isArray(findings) ? { findings } : null;
}

function bodyClaim(body: string): BodyClaim {
    const lines = body.split('\n').map((line) => line.trim());
    if (lines.some((line) => /^status:\s*NEEDS_CONTEXT$/.test(line))) return { needsContext: true, approves: null, broken: false };
    const json = jsonBody(body);
    if (json === 'broken') return { needsContext: false, approves: null, broken: true };
    const claims: boolean[] = [];
    if (json) claims.push(!json.findings.some((finding) => {
        const severity = (finding as Record<string, unknown> | null)?.severity;
        return severity === 'blocker' || severity === 'important';
    }));
    for (const line of lines) {
        const verdict = /^verdict:\s*(compliant|approved|issues)$/.exec(line);
        if (verdict) claims.push(verdict[1] !== 'issues');
        const totals = /^totals:\s*(\d+) critical \/ (\d+) important \/ \d+ minor$/.exec(line);
        if (totals && (Number(totals[1]) > 0 || Number(totals[2]) > 0)) claims.push(false);
    }
    if (claims.length === 0) return { needsContext: false, approves: null, broken: false };
    if (claims.some((claim) => claim !== claims[0])) return { needsContext: false, approves: null, broken: true };
    return { needsContext: false, approves: claims[0], broken: false };
}

/** Separa, interpreta el cuerpo y contrasta: no conserva ni una palabra del mensaje. */
export function assessReturn(message: unknown): ReturnSummary {
    const parsed = parseNativeReturn(message);
    const claim = bodyClaim(parsed.body);
    const verdict = parsed.kind === 'verdict' ? parsed.verdict : null;
    let issue: BodyIssue = null;
    if (claim.needsContext) issue = 'needs-context';
    else if (verdict && verdict.result !== 'interrupted'
        && (claim.broken || (claim.approves !== null && claim.approves !== (verdict.result === 'clean')))) issue = 'contradiction';
    return { kind: parsed.kind, verdict, reason: parsed.kind === 'invalid' ? parsed.reason : null, issue, missingSources: issue === 'needs-context' ? requestedSources(parsed.body) : [] };
}

export const sameVerdict = (left: Verdict | null, right: Verdict | null): boolean =>
    JSON.stringify(left) === JSON.stringify(right);
