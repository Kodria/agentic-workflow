// cli/src/core/evidence/phase-state.ts
//
// Lector básico de la congelación de un ciclo (diseño §6.2). Solo lee: la fase vive en
// `.awm/evidence/cycles/<runId>/state.json`; la publicación y la recuperación de ese
// estado las escribe el sello, no este lector. Ante la duda no se ejecuta nada.
import fs from 'fs';
import path from 'path';
import { checkoutAt, cyclesDir, runDir } from '../audit/custody';
import { readOwner, samePlace } from '../audit/owner';
import { isRunId } from '../audit/schema';
import { leafStat, readBounded, safeDirectory } from '../audit/store';
import { headSha, mergeBase, repoRoot, resolveBaseCommit, runGit } from '../changes/git';

export type FrozenState = 'sealing' | 'sealed' | 'closed' | 'legacy-complete' | 'recovery';
export type PhaseReading = { frozen: false } | { frozen: true; state: FrozenState };

const SCHEMA = 'awm-phase-state/v1';
const STATES = ['active', 'sealing', 'sealed', 'closed'] as const;
type StoredState = (typeof STATES)[number];

const CYCLES = ['.awm', 'evidence', 'cycles'];
const PLANS = 'docs/plans';
const MAX_STATE_BYTES = 4096;
const MAX_PLAN_BYTES = 1024 * 1024;
const MAX_PLANS = 64;
const QA_MARKER = /^\s*<!--\s*awm-qa-complete(?:\s*-->\s*$|\s*:[^\r\n]*?-->\s*$)/;
const PROTOCOL_MARKER = /^\s*<!--\s*AWM:PROTOCOL quality-evidence\/v1\s*-->\s*$/;

const frozen = (state: FrozenState): PhaseReading => ({ frozen: true, state });

/** La raíz real por Git, sin depender de que el hook herede la ejecución; sin repositorio, la carpeta con `.awm`. */
function rootOf(cwd: string): string {
    const top = repoRoot(cwd);
    if (top !== null) return fs.realpathSync.native(top);
    const start = fs.realpathSync.native(cwd);
    for (let current = start; ; current = path.dirname(current)) {
        if (fs.existsSync(path.join(current, '.awm'))) return current;
        if (path.dirname(current) === current) return start;
    }
}

/** El estado guardado de una ejecución; `null` si su directorio no declara ninguna fase. Lanza ante lo incoherente. */
function storedState(directory: string, runId: string): StoredState | null {
    const approved = leafStat(path.join(directory, 'approval.json')) !== null;
    const content = readBounded(path.join(directory, 'state.json'), MAX_STATE_BYTES);
    if (content === null) {
        if (approved) throw new Error('approval without a phase state');
        return null;
    }
    const raw = JSON.parse(content.toString('utf8')) as { schema?: unknown; runId?: unknown; state?: unknown } | null;
    if (raw?.schema !== SCHEMA || raw.runId !== runId || !(STATES as readonly unknown[]).includes(raw.state)) throw new Error('invalid phase state');
    if (raw.state === 'active' && approved) throw new Error('approved cycle still marked active');
    return raw.state as StoredState;
}

function storedStates(root: string): Map<string, StoredState> {
    const states = new Map<string, StoredState>();
    const cycles = safeDirectory(root, CYCLES, false);
    if (cycles === null) return states;
    for (const name of fs.readdirSync(cycles)) {
        if (!isRunId(name)) continue;
        const directory = safeDirectory(cycles, [name], false);
        const state = directory === null ? null : storedState(directory, name);
        if (state !== null) states.set(name, state);
    }
    return states;
}

/** Una ejecución reservada en este checkout, sin cerrar y distinta de las ya cerradas: un ciclo explícito nuevo. */
function hasOpenRun(root: string, closed: Map<string, StoredState>): boolean {
    try {
        const checkout = checkoutAt(root);
        const cycles = cyclesDir(checkout, false);
        if (cycles === null) return false;
        return fs.readdirSync(cycles).some((runId) => {
            if (!isRunId(runId) || closed.has(runId)) return false;
            try {
                const owner = readOwner(runDir(checkout, runId), runId);
                return owner !== null && owner.state !== 'closed' && samePlace(owner.root, checkout.root);
            } catch {
                return false;
            }
        });
    } catch {
        return false;
    }
}

/** Las líneas de un plan que no están citadas dentro de un bloque de código. */
function markersIn(text: string): { qa: boolean; protocol: boolean } {
    let fenced = false;
    const found = { qa: false, protocol: false };
    for (const line of text.split(/\r?\n/)) {
        if (/^\s*(?:```|~~~)/.test(line)) { fenced = !fenced; continue; }
        if (fenced) continue;
        found.qa ||= QA_MARKER.test(line);
        found.protocol ||= PROTOCOL_MARKER.test(line);
    }
    return found;
}

/**
 * Los planes que ESTE ciclo marcó como completos: la marca de QA está en el árbol y no en
 * la revisión de la que partió la rama. Un plan histórico no silencia ciclos posteriores.
 */
function completedPlans(root: string): { legacy: boolean; protocol: boolean } {
    const found = { legacy: false, protocol: false };
    if (!fs.existsSync(path.join(root, ...PLANS.split('/')))) return found;
    const base = resolveBaseCommit(root);
    const from = (base === null ? null : mergeBase(root, base.sha)) ?? headSha(root);
    const listed = [
        from === null ? '' : runGit(root, ['-c', 'diff.relative=false', 'diff', '--no-renames', '--name-only', '-z', from, '--', PLANS]) ?? '',
        runGit(root, ['ls-files', '--others', '--exclude-standard', '-z', '--full-name', '--', PLANS]) ?? '',
    ].join('').split('\0').filter((name) => name.endsWith('.md'));
    for (const name of [...new Set(listed)].slice(0, MAX_PLANS)) {
        const file = path.join(root, ...name.split('/'));
        const stats = fs.existsSync(file) ? fs.lstatSync(file) : null;
        if (!stats?.isFile() || stats.size > MAX_PLAN_BYTES) continue;
        const now = markersIn(fs.readFileSync(file, 'utf8'));
        if (!now.qa) continue;
        const before = from === null ? null : runGit(root, ['show', '--no-show-signature', `${from}:${name}`]);
        if (before !== null && markersIn(before).qa) continue;
        if (now.protocol) found.protocol = true;
        else found.legacy = true;
    }
    return found;
}

/**
 * Si el ciclo de este checkout está congelado y por qué. Un estado ilegible o incoherente
 * es `recovery`; nunca degrada a «sin congelar».
 */
export function readPhaseState(cwd: string): PhaseReading {
    if (typeof cwd !== 'string' || cwd.trim() === '' || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
        throw new Error('phase state needs an existing directory');
    }
    try {
        const root = rootOf(cwd);
        const states = storedStates(root);
        const stored = new Set(states.values());
        if (stored.has('sealing')) return frozen('sealing');
        if (stored.has('sealed')) return frozen('sealed');
        const closed = new Map([...states].filter(([, state]) => state === 'closed'));
        const live = stored.has('active') || hasOpenRun(root, closed);
        if (closed.size > 0 && !live) return frozen('closed');
        const completed = repoRoot(root) === null ? { legacy: false, protocol: false } : completedPlans(root);
        // El protocolo nuevo registra el sello antes de marcar el plan: la marca sin registro lo ha perdido.
        if (completed.protocol && closed.size === 0) return frozen('recovery');
        if (completed.legacy && !live) return frozen('legacy-complete');
        return { frozen: false };
    } catch {
        return frozen('recovery');
    }
}
