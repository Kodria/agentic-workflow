// cli/src/core/evidence/write-policy.ts
//
// La política de escritura de un proyecto, `docs/awm/workflow.json` (diseño §6.1 y §6.3): las rutas
// exactas que las fases posteriores a QA pueden tocar. Sin una versión aprobada no hay destinos; la
// ubicación, el plan o la extensión no conceden permiso.
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { leafStat, readBounded, replaceFile, safeDirectory } from '../audit/store';
import { execGit } from '../changes/git-env';
import { repoIdentity, repoRoot, runGit, runGitBytes } from '../changes/git';
import { parseJsonNoDuplicate } from '../plan/json';

export const POLICY_PATH = 'docs/awm/workflow.json';
export const POLICY_SCHEMA = 'awm-workflow/v1';
export const MAX_POLICY_BYTES = 64 * 1024;
/** Lo más que un parche autorizado puede publicar. */
export const MAX_WRITE_BYTES = 1024 * 1024;

const MAX_ENTRIES = 64;
const MAX_PATH = 300;
const TOKEN = /^[a-z][a-z0-9.-]{0,63}$/;
/** Raíces que ninguna política puede abrir: estado, ejecución de agentes, registro, planes y CI. */
const PROTECTED = ['.awm/', '.git/', '.github/', '.gitlab/', '.claude/', '.cursor/', '.codex/', 'docs/awm/', 'docs/plans/', 'docs/changes/'];

export interface FlowException { id: string; revision: number; stepException: string; reason: string; }
export interface WorkflowPolicy { schema: typeof POLICY_SCHEMA; docs: string[]; retro: string[]; technical: string[]; flows: FlowException[]; }
export type PolicyReading =
    | { state: 'absent' }
    | { state: 'invalid'; reason: string }
    | { state: 'approved'; policy: WorkflowPolicy; digest: string };
export type WritePhase = 'docs' | 'retro';

const invalid = (why: string): Error => new Error(`invalid workflow policy: ${why}`);

/** Una ruta relativa exacta, igual de interpretable en las tres plataformas: sin patrones ni rodeos. */
export function isExactPath(value: unknown): value is string {
    if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH) return false;
    if (/[\u0000-\u001f\u007f\\:*?[\]{}<>|"!]/.test(value)) return false;
    return value.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..' && !/[. ]$/.test(segment));
}

const isDestination = (value: string): boolean => {
    const lower = value.toLowerCase();
    return lower.endsWith('.md') && !PROTECTED.some((prefix) => lower.startsWith(prefix));
};

function pathList(value: unknown, name: string, destination: boolean): string[] {
    if (!Array.isArray(value) || value.length > MAX_ENTRIES) throw invalid(`${name} must be a list of at most ${MAX_ENTRIES} paths`);
    const seen = new Set<string>();
    for (const entry of value) {
        if (!isExactPath(entry)) throw invalid(`${name} takes exact repository-relative paths`);
        if (destination && !isDestination(entry)) throw invalid(`${name} takes Markdown documents outside protected directories`);
        const folded = entry.normalize('NFC').toLowerCase();
        if (seen.has(folded)) throw invalid(`${name} has colliding paths`);
        seen.add(folded);
    }
    return [...(value as string[])].sort();
}

function hasExactly(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    const found = Object.keys(value);
    return found.length === keys.length && keys.every((key) => found.includes(key));
}

function flowList(value: unknown): FlowException[] {
    if (!Array.isArray(value) || value.length > MAX_ENTRIES) throw invalid('flows must be a bounded list');
    return value.map((flow) => {
        if (!hasExactly(flow, ['id', 'revision', 'stepException', 'reason'])) throw invalid('a flow takes id, revision, stepException and reason');
        const { id, revision, stepException, reason } = flow;
        if (![id, stepException, reason].every((text) => typeof text === 'string' && TOKEN.test(text))
            || !Number.isSafeInteger(revision) || (revision as number) < 1) throw invalid('a flow has an unaccepted value');
        return { id, revision, stepException, reason } as FlowException;
    });
}

const BODY_KEYS = ['schema', 'docs', 'retro', 'technical', 'flows'] as const;

/** Una política propuesta, sin aprobación: validada entera y con sus listas en orden canónico. */
export function parseProposal(raw: unknown): WorkflowPolicy {
    if (!hasExactly(raw, BODY_KEYS)) throw invalid(`it takes exactly ${BODY_KEYS.join(', ')}`);
    if (raw.schema !== POLICY_SCHEMA) throw invalid(`schema must be ${POLICY_SCHEMA}`);
    return {
        schema: POLICY_SCHEMA, docs: pathList(raw.docs, 'docs', true), retro: pathList(raw.retro, 'retro', true),
        technical: pathList(raw.technical, 'technical', false), flows: flowList(raw.flows),
    };
}

/** `owner/repo` del remoto, o el commit raíz: lo que ata una aprobación a este repositorio y no a otro. */
export function repositoryIdentity(root: string): string {
    const remote = repoIdentity(root);
    if (remote !== null) return `remote:${remote.split('/').slice(-2).join('/').toLowerCase()}`;
    const roots = runGit(root, ['rev-list', '--max-parents=0', 'HEAD'])?.split('\n').filter(Boolean).sort();
    if (!roots?.length) throw invalid('the repository has no commit to identify it');
    return `root:${roots[0]}`;
}

export const contentDigest = (policy: WorkflowPolicy, repository: string): string =>
    `sha256:${crypto.createHash('sha256').update(JSON.stringify({ repository, policy: parseProposal(policy) })).digest('hex')}`;

/** El texto de una política aprobada, o su problema. */
function approvedFrom(root: string, text: string): PolicyReading {
    try {
        const raw = parseJsonNoDuplicate(text);
        if (!hasExactly(raw, [...BODY_KEYS, 'approval'])) return { state: 'invalid', reason: 'not-approved' };
        const { approval, ...body } = raw;
        const policy = parseProposal(body);
        const digest = contentDigest(policy, repositoryIdentity(root));
        if (!hasExactly(approval, ['digest', 'approvedAt']) || approval.digest !== digest) return { state: 'invalid', reason: 'approval-mismatch' };
        return { state: 'approved', policy, digest };
    } catch {
        return { state: 'invalid', reason: 'unreadable' };
    }
}

/** La política versionada en `revision`: la única que autoriza escrituras. */
export function policyAt(root: string, revision: string): PolicyReading {
    const listed = runGit(root, ['--no-replace-objects', 'ls-tree', '--full-tree', '-z', revision, '--', POLICY_PATH]);
    if (listed === null) return { state: 'invalid', reason: 'unreadable' };
    if (listed === '') return { state: 'absent' };
    const [mode, type, object] = listed.split(/[\t ]+/);
    const content = mode === '100644' && type === 'blob' ? runGitBytes(root, ['--no-replace-objects', 'cat-file', 'blob', object]) : null;
    if (content === null || content.length > MAX_POLICY_BYTES) return { state: 'invalid', reason: 'unreadable' };
    return approvedFrom(root, content.toString('utf8'));
}

/** Las excepciones aprobadas con la forma que lee la selección de flujo; sin aprobación, ninguna. */
export function flowExceptions(reading: PolicyReading): Array<{ flowId: string; revision: number; stepId: string; reason: string; source: string }> {
    return reading.state !== 'approved' ? [] : reading.policy.flows.map(({ id, revision, stepException, reason }) => (
        { flowId: id, revision, stepId: stepException, reason, source: POLICY_PATH }));
}

/** Destinos de una fase. Una entrada técnica gana a cualquier permiso. */
export function writableBy(reading: PolicyReading, phase: WritePhase): string[] {
    if (reading.state !== 'approved') return [];
    const technical = new Set(reading.policy.technical.map((entry) => entry.toLowerCase()));
    return reading.policy[phase].filter((entry) => !technical.has(entry.toLowerCase()));
}

export interface PolicyDifference { docs: string[]; retro: string[]; technical: string[]; flows: string[]; }
export interface PolicyProposal { repository: string; digest: string; added: PolicyDifference; removed: PolicyDifference; policy: WorkflowPolicy; }

const EMPTY: WorkflowPolicy = { schema: POLICY_SCHEMA, docs: [], retro: [], technical: [], flows: [] };
const flowKey = (flow: FlowException): string => `${flow.id}@${flow.revision}:${flow.stepException}(${flow.reason})`;
function difference(from: WorkflowPolicy, to: WorkflowPolicy): PolicyDifference {
    const missing = (left: string[], right: string[]): string[] => left.filter((entry) => !right.includes(entry));
    return {
        docs: missing(to.docs, from.docs), retro: missing(to.retro, from.retro), technical: missing(to.technical, from.technical),
        flows: missing(to.flows.map(flowKey), from.flows.map(flowKey)),
    };
}

function rootOf(cwd: string): string {
    const top = repoRoot(cwd);
    if (top === null) throw invalid('not inside a git repository');
    return fs.realpathSync.native(top);
}

/** La diferencia exacta frente a lo aprobado, sin escribir nada: proponer no concede permisos. */
export function proposePolicy(cwd: string, raw: unknown): PolicyProposal {
    const root = rootOf(cwd);
    const policy = parseProposal(raw);
    const current = policyAt(root, 'HEAD');
    const before = current.state === 'approved' ? current.policy : EMPTY;
    const repository = repositoryIdentity(root);
    return { repository, digest: contentDigest(policy, repository), added: difference(before, policy), removed: difference(policy, before), policy };
}

export interface AcceptedPolicy { digest: string; path: string; committed: boolean; }

/** Escribe y versiona la política aprobada. `approved` es la huella que el dueño vio en la propuesta. */
export function acceptPolicy(cwd: string, raw: unknown, approved: string): AcceptedPolicy {
    const root = rootOf(cwd);
    const { digest, policy } = proposePolicy(root, raw);
    if (approved !== digest) throw invalid('the approval does not match this content and repository');
    const directory = safeDirectory(root, ['docs', 'awm'], true)!;
    const file = path.join(directory, 'workflow.json');
    leafStat(file);
    replaceFile(file, `${JSON.stringify({ ...policy, approval: { digest, approvedAt: new Date().toISOString() } }, null, 2)}\n`, 0o644);
    let committed = true;
    try {
        execGit(root, ['add', '--', POLICY_PATH], { stderr: 'ignore' });
        execGit(root, ['commit', '-q', '-m', 'chore(awm): approve the workflow write policy', '--only', '--', POLICY_PATH], { stderr: 'ignore' });
    } catch {
        committed = false;
    }
    return { digest, path: POLICY_PATH, committed };
}

export const bytesDigest = (content: Buffer): string => `sha256:${crypto.createHash('sha256').update(content).digest('hex')}`;

/**
 * Publica `content` en un destino autorizado: la ruta exacta, sin enlaces en ningún tramo, sobre un
 * archivo corriente no ejecutable y solo si sigue teniendo el contenido del que partió la propuesta
 * (`null`: no existía). Nunca borra ni mueve.
 */
export function writeAuthorized(root: string, destinations: readonly string[], relative: string, content: string, prior: string | null): void {
    if (!destinations.includes(relative) || !isExactPath(relative)) throw new Error('not an authorized destination');
    if (typeof content !== 'string' || content.includes('\0') || Buffer.byteLength(content, 'utf8') > MAX_WRITE_BYTES) throw new Error('the content is not bounded text');
    const segments = relative.split('/');
    const name = segments.pop()!;
    let directory: string;
    let existing: fs.BigIntStats | null;
    try {
        directory = safeDirectory(root, segments, true)!;
        existing = leafStat(path.join(directory, name));
    } catch {
        throw new Error('unsafe destination: a link or a special file');
    }
    const file = path.join(directory, name);
    const mode = existing === null ? 0o644 : Number(existing.mode) & 0o777;
    if (process.platform !== 'win32' && (mode & 0o111) !== 0) throw new Error('unsafe destination: an executable file');
    const current = existing === null ? null : readBounded(file, MAX_WRITE_BYTES);
    if ((current === null ? null : bytesDigest(current)) !== prior) throw new Error('the destination changed since the proposal');
    replaceFile(file, content, mode);
}
