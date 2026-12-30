// cli/src/core/evidence/approval-record.ts
//
// El sello local de QA en `.awm/evidence/cycles/<runId>/` (diseño §6.1 y §6.2): su forma, cómo se
// lee y cómo se escribe la fase. `approval.json` se publica una vez y no cambia; quien lo lee
// comprueba su huella antes de creerle.
import crypto from 'crypto';
import path from 'path';
import { AuditError, isRunId } from '../audit/schema';
import { publishExclusive, leafStat, readBounded, replaceFile, safeDirectory } from '../audit/store';
import { parseJsonNoDuplicate } from '../plan/json';
import { MAX_MANIFEST_BYTES, WORKTREE_SCHEMA, type WorktreeManifest } from './worktree-manifest';

export const APPROVAL_SCHEMA = 'awm-approval/v1';
export const PHASE_SCHEMA = 'awm-phase-state/v1';
export const SEAL_PROTOCOL = 'quality-evidence/v1';
export const BINDING_SCHEMA = 'awm-receipt-binding/v1';
const MAX_APPROVAL_BYTES = 256 * 1024;
export const MAX_STATE_BYTES = 4096;

export type SealLevel = 'certified' | 'declared' | 'limited';
export type PhaseName = 'active' | 'sealing' | 'sealed' | 'closed';

export interface SealedPlan { alias?: string; bundleDigest?: string; ref: string; executionDigest: string; planDigest: string; marked: boolean; }
export interface SealedVerdict {
    dispatchId: string; role: string; lens: string | null; scope: string; round: number; identity: string; receiptDigest: string | null; candidateDigest: string;
}
export type SealedSensors =
    | { level: 'certified'; overall: 'pass'; receiptDigest: string; observed: Record<string, string> }
    | { level: 'limited'; overall: 'not_certified'; receiptDigest: null; mode: 'native-gate' | 'opt-out'; reason: string; manifestDigest: string };

export interface Approval {
    schema: typeof APPROVAL_SCHEMA; protocol: typeof SEAL_PROTOCOL;
    runId: string; level: SealLevel;
    /** Huella de la raíz: el sello no acredita otro checkout. */
    rootDigest: string;
    base: string; commit: string; tree: string; candidateDigest: string; policyDigest: string | null;
    plan: SealedPlan | null;
    flow: { id: string; revision: number; digest: string } | null;
    verdicts: SealedVerdict[];
    journalRevision: number | null;
    sensors: SealedSensors;
    /** Huella de `worktree.json`: cómo estaba el disco al sellar. */
    worktreeDigest: string;
    sealedAt: string; captureMs: number;
    digest: string;
}

/**
 * El estado local no viaja en un commit, haya o no escrito alguien el ignore administrado:
 * `.awm/evidence` se ignora a sí mismo, sin tocar ningún archivo versionado.
 */
export function ignoreEvidence(root: string): void {
    const file = path.join(safeDirectory(root, ['.awm', 'evidence'], true)!, '.gitignore');
    if (!leafStat(file)) publishExclusive(file, Buffer.from('*\n'));
}

export function cycleDir(root: string, runId: string, create: boolean): string | null {
    if (!isRunId(runId)) throw new AuditError('invalid-run', 'runId must be a lowercase UUID v4');
    if (create) ignoreEvidence(root);
    return safeDirectory(root, ['.awm', 'evidence', 'cycles', runId], create);
}

export const rootDigest = (root: string): string => `sha256:${crypto.createHash('sha256').update(root).digest('hex')}`;

export function approvalDigest(body: Omit<Approval, 'digest'>): string {
    return `sha256:${crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex')}`;
}

/** `null` si no hay sello; lanza si lo que hay no es el sello que se escribió. */
export function readApproval(root: string, runId: string): Approval | null {
    const directory = cycleDir(root, runId, false);
    const content = directory === null ? null : readBounded(path.join(directory, 'approval.json'), MAX_APPROVAL_BYTES);
    if (content === null) return null;
    const raw = parseJsonNoDuplicate(content.toString('utf8')) as Approval | null;
    if (!raw || typeof raw !== 'object' || raw.schema !== APPROVAL_SCHEMA || raw.protocol !== SEAL_PROTOCOL || raw.runId !== runId
        || (raw.level !== 'certified' && raw.level !== 'declared' && raw.level !== 'limited') || !Array.isArray(raw.verdicts) || !raw.sensors || typeof raw.commit !== 'string') {
        throw new AuditError('invalid-state', 'the approval record is not valid');
    }
    const { digest, ...body } = raw;
    if (digest !== approvalDigest(body)) throw new AuditError('invalid-state', 'the approval record was altered');
    return raw;
}

const bytes = (content: string | Buffer): string => `sha256:${crypto.createHash('sha256').update(content).digest('hex')}`;

/** Se escribe antes de publicar el sello, que fija su huella. */
export function writeWorktree(root: string, runId: string, manifest: WorktreeManifest): string {
    const content = `${JSON.stringify(manifest)}\n`;
    if (Buffer.byteLength(content, 'utf8') > MAX_MANIFEST_BYTES) throw new AuditError('limit-exceeded', 'the checkout is too large to seal');
    replaceFile(path.join(cycleDir(root, runId, true)!, 'worktree.json'), content);
    return bytes(content);
}

/** El manifiesto que el sello fijó, o `null` si falta o no es ese. */
export function readWorktree(root: string, approval: Approval): WorktreeManifest | null {
    const directory = cycleDir(root, approval.runId, false);
    const content = directory === null ? null : readBounded(path.join(directory, 'worktree.json'), MAX_MANIFEST_BYTES);
    if (content === null || bytes(content) !== approval.worktreeDigest) return null;
    const manifest = JSON.parse(content.toString('utf8')) as WorktreeManifest;
    return manifest.schema === WORKTREE_SCHEMA ? manifest : null;
}

/** Publica el sello una sola vez: nunca sustituye uno existente. */
export function publishApproval(root: string, approval: Approval): void {
    const directory = cycleDir(root, approval.runId, true)!;
    if (publishExclusive(path.join(directory, 'approval.json'), Buffer.from(`${JSON.stringify(approval)}\n`, 'utf8'), 0o600) !== 'created') {
        throw new AuditError('invalid-state', 'this run already has an approval record');
    }
}

/** Conserva los hitos al publicar otra fase. Reabrir descarta los del sello anterior. */
function keptProgress(file: string): { retro?: unknown; docsSeal?: unknown } {
    const value = parseJsonNoDuplicate(readBounded(file, MAX_STATE_BYTES)?.toString('utf8') ?? '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AuditError('invalid-state', 'invalid phase progress');
    return value;
}

/** Escribe la fase. El registro de la retro (`retro`, o el que hubiera) viaja con ella hasta el cierre. */
export function writePhase(root: string, runId: string, state: PhaseName, retro?: unknown, docsSeal?: string): void {
    const file = path.join(cycleDir(root, runId, true)!, 'state.json');
    const prior = state === 'active' ? {} : keptProgress(file);
    replaceFile(file, `${JSON.stringify({ schema: PHASE_SCHEMA, runId, state, docsSeal: docsSeal ?? prior.docsSeal, retro: retro ?? prior.retro })}\n`);
}

export function readDocsSeal(root: string, runId: string): string | undefined {
    const directory = cycleDir(root, runId, false);
    if (!directory) return undefined;
    const { docsSeal } = keptProgress(path.join(directory, 'state.json'));
    if (docsSeal !== undefined && (typeof docsSeal !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(docsSeal))) {
        throw new AuditError('invalid-state', 'invalid docs progress');
    }
    return docsSeal;
}

const PHASES: readonly PhaseName[] = ['active', 'sealing', 'sealed', 'closed'];

/**
 * La fase que guarda el directorio de un ciclo, `null` sin ninguna. Lanza si el archivo no es el de
 * esta ejecución o contradice al sello publicado. Es el único lector de `state.json`.
 */
export function phaseIn(directory: string, runId: string): PhaseName | null {
    const approved = leafStat(path.join(directory, 'approval.json')) !== null;
    const content = readBounded(path.join(directory, 'state.json'), MAX_STATE_BYTES);
    if (content === null) {
        if (approved) throw new AuditError('invalid-state', 'approval without a phase state');
        return null;
    }
    const raw = JSON.parse(content.toString('utf8')) as { schema?: unknown; runId?: unknown; state?: unknown } | null;
    if (raw?.schema !== PHASE_SCHEMA || raw.runId !== runId || !PHASES.includes(raw.state as PhaseName)) {
        throw new AuditError('invalid-state', 'invalid phase state');
    }
    if (raw.state === 'active' && approved) throw new AuditError('invalid-state', 'approved cycle still marked active');
    return raw.state as PhaseName;
}

export function readPhaseName(root: string, runId: string): PhaseName | null {
    const directory = cycleDir(root, runId, false);
    return directory === null ? null : phaseIn(directory, runId);
}

export interface ReceiptBinding { schema: typeof BINDING_SCHEMA; runId: string; phase: 'qa'; commit: string; receiptDigest: string; }

export function writeReceiptBinding(root: string, binding: ReceiptBinding): void {
    const directory = safeDirectory(cycleDir(root, binding.runId, true)!, ['receipts'], true)!;
    replaceFile(path.join(directory, `${binding.commit}.json`), `${JSON.stringify(binding)}\n`);
}

export function readReceiptBinding(root: string, runId: string, commit: string): ReceiptBinding | null {
    if (!/^[0-9a-f]{40,64}$/.test(commit)) return null;
    const cycle = cycleDir(root, runId, false);
    const directory = cycle === null ? null : safeDirectory(cycle, ['receipts'], false);
    const content = directory === null ? null : readBounded(path.join(directory, `${commit}.json`), 4096);
    if (content === null) return null;
    const raw = JSON.parse(content.toString('utf8')) as ReceiptBinding | null;
    return raw?.schema === BINDING_SCHEMA && raw.runId === runId && raw.phase === 'qa' && raw.commit === commit ? raw : null;
}
