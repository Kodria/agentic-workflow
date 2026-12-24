// cli/src/core/evidence/delivery.ts
//
// ¿Sigue siendo entregable lo que se selló? (diseño §6.2 y §6.3). Se lee el sello, no los caches, y
// se compara todo lo ocurrido desde el commit sellado: cada commit, el índice, el árbol y lo no
// versionado. Nunca se lanza un sensor ni una prueba: si algo no cuadra, la entrega se detiene.
import fs from 'fs';
import path from 'path';
import { checkoutAt } from '../audit/custody';
import { writtenContent } from '../audit/read';
import { AUDIT_DIR, sha256 } from '../audit/schema';
import { readBounded, toLf } from '../audit/store';
import { headSha, isAncestor, runGit } from '../changes/git';
import { readReceipt } from '../changes/receipt';
import { RUNTIME_STATE_EXCLUDES } from '../changes/worktree';
import { readApproval, readPhaseName, rootDigest, type Approval, type SealLevel } from './approval-record';
import { contentAt } from './approval';
import { MARKER_LINE, markerPhases } from './plan-markers';
import { policyAt, writableBy, type PolicyReading } from './write-policy';

export interface Delivery {
    /** El sello existe, está entero y es de este checkout. */
    approved: boolean;
    /** Además, desde el sello solo ocurrió lo que el inventario permite. */
    canDeliver: boolean;
    level: SealLevel | null;
    commit: string | null;
    reasons: string[];
    /** Después del sello AWM no lanza sensores ni pruebas, tampoco para recuperar. */
    launchSensors: false;
}

const MAX_COMMITS = 200;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const RECORD = /^docs\/changes\/[^/]+\.md$/;

/** `source` es la revisión, `''` el índice o `null` el árbol de trabajo. */
interface Change { file: string; oldMode: string; newMode: string; source: string | null; }

/** `diff --raw -z`: `:modoViejo modoNuevo objetoViejo objetoNuevo estado\0ruta\0`. */
function rawChanges(out: string, source: string | null): Change[] {
    const fields = out.split('\0');
    const changes: Change[] = [];
    for (let i = 0; i + 1 < fields.length; i += 2) {
        const [oldMode, newMode] = fields[i].replace(/^:+/, '').split(' ');
        changes.push({ file: fields[i + 1], oldMode, newMode, source });
    }
    return changes;
}

function untrackedMode(root: string, file: string): string {
    const stat = fs.lstatSync(path.join(root, ...file.split('/')));
    if (stat.isSymbolicLink()) return '120000';
    if (!stat.isFile()) return '160000';
    return process.platform !== 'win32' && (stat.mode & 0o111) !== 0 ? '100755' : '100644';
}

/** Todo lo ocurrido desde el commit sellado, o `null` si no puede saberse. */
function changesSince(root: string, commit: string): { changes: Change[]; reasons: string[] } | null {
    const flags = ['--raw', '-z', '--no-renames', '--ignore-submodules=none', '--no-ext-diff', '--no-textconv', '--abbrev=40'];
    const listed = runGit(root, ['rev-list', '--parents', `${commit}..HEAD`]);
    if (listed === null) return null;
    const commits = listed.split('\n').filter(Boolean).map((line) => line.split(' '));
    if (commits.length > MAX_COMMITS) return { changes: [], reasons: ['too-many-commits'] };
    if (commits.some((entry) => entry.length > 2)) return { changes: [], reasons: ['merge-after-seal'] };
    const changes: Change[] = [];
    // Commit por commit: un cambio intermedio que después se revierte también cuenta.
    for (const [sha] of commits) {
        const out = runGit(root, ['diff-tree', '-r', '--no-commit-id', ...flags, sha]);
        if (out === null) return null;
        changes.push(...rawChanges(out, sha));
    }
    const staged = runGit(root, ['-c', 'diff.relative=false', 'diff', '--cached', ...flags, 'HEAD', '--']);
    const unstaged = runGit(root, ['-c', 'diff.relative=false', 'diff', ...flags, '--']);
    const untracked = runGit(root, ['ls-files', '-z', '--others', '--exclude-standard', '--full-name']);
    // Un archivo marcado para que Git no lo mire no puede darse por intacto.
    const flagged = runGit(root, ['ls-files', '-v', '-z']);
    if (staged === null || unstaged === null || untracked === null || flagged === null) return null;
    changes.push(...rawChanges(staged, ''), ...rawChanges(unstaged, null));
    for (const file of untracked.split('\0').filter(Boolean)) changes.push({ file, oldMode: '000000', newMode: untrackedMode(root, file), source: null });
    const hidden = flagged.split('\0').some((entry) => /^[a-z] /.test(entry));
    return { changes, reasons: hidden ? ['hidden-from-git'] : [] };
}

/** El texto de `file` tal como quedó en `source`. */
function versionOf(root: string, change: Change): string | null {
    if (change.source === null) {
        const content = readBounded(path.join(root, ...change.file.split('/')), MAX_FILE_BYTES);
        return content === null ? null : toLf(content).toString('utf8');
    }
    return contentAt(root, change.source, change.file);
}

/** El plan sin sus líneas de marca ni el vacío que las separa: lo que el sello fijó. */
const unmarked = (text: string): string => text.split('\n').filter((line) => !MARKER_LINE.test(line)).join('\n').replace(/\s+$/, '');

/** El plan vinculado solo admite las marcas de fase, una de cada una. */
function planKept(sealed: string, current: string): boolean {
    const phases = markerPhases(current);
    return unmarked(current) === unmarked(sealed) && new Set(phases).size === phases.length;
}

function authorized(root: string, approval: Approval, policy: PolicyReading, records: Set<string>): (change: Change) => string | null {
    const plan = approval.plan?.ref ?? null;
    const sealedPlan = plan === null ? null : contentAt(root, approval.commit, plan);
    const audit = `${AUDIT_DIR}/${approval.runId}.jsonl`;
    let written: string | null = null;
    try { written = writtenContent(checkoutAt(root), approval.runId); } catch { /* sin custodia no se descuenta */ }
    return (change) => {
        // Ni borrados, ni modos, enlaces o submódulos: solo archivos corrientes.
        if (change.newMode !== '100644' || (change.oldMode !== '000000' && change.oldMode !== '100644')) return 'forbidden-change';
        if (change.file === plan) {
            const current = versionOf(root, change);
            return current !== null && sealedPlan !== null && planKept(sealedPlan, current) ? null : 'plan-changed';
        }
        if (change.file === audit) {
            const current = versionOf(root, change);
            return current !== null && written !== null && written.startsWith(current) ? null : 'audit-foreign';
        }
        // Un solo Change Record, nuevo respecto del sello.
        if (RECORD.test(change.file) && runGit(root, ['cat-file', '-e', `${approval.commit}:${change.file}`]) === null) {
            records.add(change.file);
            return records.size > 1 ? 'second-change-record' : null;
        }
        if (policy.state === 'approved' && (writableBy(policy, 'docs').includes(change.file) || writableBy(policy, 'retro').includes(change.file))) return null;
        return 'technical-change';
    };
}

/** La prueba de sensores que el sello consumió sigue siendo la que era. */
function sensorEvidence(root: string, approval: Approval): string | null {
    if (approval.sensors.level === 'certified') {
        const read = readReceipt(root, approval.commit);
        return read.ok && read.receipt.overall === 'pass' && read.receipt.digest === approval.sensors.receiptDigest ? null : 'sensors-receipt-changed';
    }
    const manifest = readBounded(path.join(root, '.awm', 'sensors.json'), MAX_FILE_BYTES);
    return manifest !== null && `sha256:${sha256(toLf(manifest).toString('utf8'))}` === approval.sensors.manifestDigest ? null : 'sensors-policy-changed';
}

export function verifyDelivery(cwd: string, runId: string): Delivery {
    const root = checkoutAt(cwd).root.path;
    const refused = (...reasons: string[]): Delivery => ({ approved: false, canDeliver: false, level: null, commit: null, reasons, launchSensors: false });
    let approval: Approval | null = null;
    let phase: string | null = null;
    try {
        phase = readPhaseName(root, runId);
        approval = readApproval(root, runId);
    } catch {
        return refused('seal-lost');
    }
    if (approval === null) return refused(phase === null || phase === 'active' ? 'not-sealed' : 'seal-lost');
    if (phase !== 'sealed' && phase !== 'closed') return refused('seal-incomplete');
    if (approval.rootDigest !== rootDigest(root)) return refused('seal-foreign-checkout');

    const reasons = new Set<string>();
    const head = headSha(root);
    if (head === null || !isAncestor(root, approval.commit, head)) reasons.add('history-rewritten');
    else {
        const policy = policyAt(root, approval.commit);
        if ((policy.state === 'approved' ? policy.digest : null) !== approval.policyDigest) reasons.add('policy-changed');
        const since = changesSince(root, approval.commit);
        if (since === null) reasons.add('git-unavailable');
        else {
            since.reasons.forEach((reason) => reasons.add(reason));
            const judge = authorized(root, approval, policy, new Set());
            for (const change of since.changes) {
                if (RUNTIME_STATE_EXCLUDES.some((excluded) => change.file === excluded || change.file.startsWith(`${excluded}/`))) continue;
                const reason = judge(change);
                if (reason !== null) reasons.add(reason);
            }
        }
    }
    const sensors = sensorEvidence(root, approval);
    if (sensors !== null) reasons.add(sensors);
    return { approved: true, canDeliver: reasons.size === 0, level: approval.level, commit: approval.commit, reasons: [...reasons].sort(), launchSensors: false };
}
