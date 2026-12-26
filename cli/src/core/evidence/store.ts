import path from 'path';
import fs from 'fs';
import { writeFileAtomicDurable } from '../atomic-file';
import { validateCycleEvidence, type CycleEvidenceV1 } from './types';
import { AuditError } from '../audit/schema';
import { readBounded } from '../audit/store';
import { MAX_STATE_BYTES, cycleDir, readPhaseName, writePhase } from './approval-record';

/** Por qué el archivo de auditoría no sirve como presente: solo informa. */
export type AuditWarning = 'audit-missing' | 'audit-empty' | 'audit-unavailable';
const AUDIT_WARNINGS: readonly unknown[] = ['audit-missing', 'audit-empty', 'audit-unavailable'];

/**
 * El estado operativo de la retro de una ejecución, guardado en su `state.json` y no en la auditoría:
 * el sello para el que rige, la rama de su ledger, los avisos y si terminó.
 */
export interface RetroRecord { seal: string; branch: string; warnings: AuditWarning[]; complete: boolean; }

export function writeCycleEvidence(root: string, evidence: unknown): CycleEvidenceV1 {
  if (typeof root !== 'string' || root.length === 0) throw new Error('evidence root must be a non-empty string');
  const valid = validateCycleEvidence(evidence);
  const safeRoot = safeDirectory(root, 'root');
  let directory = safeRoot;
  for (const segment of ['.awm', 'evidence', 'cycles']) {
    directory = path.join(directory, segment);
    if (!fs.existsSync(directory)) fs.mkdirSync(directory, { mode: 0o700 });
    directory = safeDirectory(directory, `evidence ${segment}`);
  }
  const file = path.join(directory, `${valid.cycleId}.json`);
  writeFileAtomicDurable(file, JSON.stringify(valid, null, 2) + '\n', 0o600);
  return valid;
}

function safeDirectory(directory: string, label: string): string {
  const stat = fs.lstatSync(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`unsafe evidence ${label} directory symlink or non-directory`);
  return fs.realpathSync(directory);
}

/** `null` si la retro no ha empezado; lo que hay y no es el registro se rechaza. */
export function readRetroRecord(root: string, runId: string): RetroRecord | null {
  const directory = cycleDir(root, runId, false);
  const content = directory === null ? null : readBounded(path.join(directory, 'state.json'), MAX_STATE_BYTES);
  if (content === null) return null;
  const retro = (JSON.parse(content.toString('utf8')) as { retro?: unknown } | null)?.retro;
  if (retro === undefined) return null;
  const value = retro as Partial<RetroRecord> | null;
  if (!value || typeof value.seal !== 'string' || typeof value.branch !== 'string' || typeof value.complete !== 'boolean'
    || !Array.isArray(value.warnings) || !value.warnings.every((warning) => AUDIT_WARNINGS.includes(warning))) {
    throw new AuditError('invalid-state', `the retro record in .awm/evidence/cycles/${runId}/state.json is not valid: remove its "retro" entry and finish again`);
  }
  return { seal: value.seal, branch: value.branch, warnings: [...value.warnings], complete: value.complete };
}

/** Guarda el registro junto a la fase vigente, sin cambiarla. */
export function writeRetroRecord(root: string, runId: string, record: RetroRecord): void {
  const state = readPhaseName(root, runId);
  if (state === null) throw new AuditError('invalid-state', `run ${runId} has no phase state to record the retro in`);
  writePhase(root, runId, state, record);
}
