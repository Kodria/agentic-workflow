// cli/src/core/evidence/phase-state.ts
//
// Lector básico de la congelación de un ciclo (diseño §6.2). Solo lee: la fase vive en
// `.awm/evidence/cycles/<runId>/state.json`; la publicación y la recuperación de ese
// estado las escribe el sello, no este lector. Ante la duda no se ejecuta nada.
import fs from 'fs';
import path from 'path';
import { checkoutAt, cyclesDir, runDir } from '../audit/custody';
import { readOwner, samePlace } from '../audit/owner';
import { readRun } from '../audit/read';
import { isRunId } from '../audit/schema';
import { leafStat, readBounded, safeDirectory } from '../audit/store';
import { isRegularFileInside } from '../changes/fs-safe';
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

interface OpenRun { runId: string; base: string | null; pending: boolean; }

/** Las ejecuciones reservadas en este checkout, sin cerrar y sin un estado que ya las dé por cerradas. */
function openRuns(root: string, states: Map<string, StoredState>): OpenRun[] {
    try {
        const checkout = checkoutAt(root);
        const cycles = cyclesDir(checkout, false);
        if (cycles === null) return [];
        return fs.readdirSync(cycles).flatMap((runId) => {
            if (!isRunId(runId) || states.get(runId) === 'closed') return [];
            try {
                const owner = readOwner(runDir(checkout, runId), runId);
                return owner !== null && owner.state !== 'closed' && samePlace(owner.root, checkout.root) ? [{ runId, base: owner.base, pending: owner.state === 'pending' }] : [];
            } catch {
                return [];
            }
        });
    } catch {
        return [];
    }
}

/**
 * El plan que la ejecución nombra: su último `plan.bound`. Si su auditoría no está aquí o no se
 * lee, no nombra ninguno: el archivo de auditoría no decide por sí mismo el estado.
 */
function namedPlan(root: string, runId: string): string | null {
    try {
        const bound = [...readRun(root, runId).events].reverse().find((event) => event.type === 'plan.bound');
        return (bound?.data.planRef as string | undefined) ?? null;
    } catch {
        return null;
    }
}

/**
 * La ejecución que gobierna el checkout: la vinculada, que es como mucho una; sin ella, la
 * abierta más reciente (abrir otra no levanta lo que la vinculada congela). Sin reserva
 * legible, el estado `active`.
 */
function currentRun(root: string, states: Map<string, StoredState>): (OpenRun & { plan: string | null }) | null {
    const open = openRuns(root, states);
    if (open.length === 0) {
        const active = [...states].find(([, state]) => state === 'active');
        return active ? { runId: active[0], base: null, pending: false, plan: null } : null;
    }
    const opened = (run: OpenRun): string => String(readRun(root, run.runId).events[0]?.ts);
    const run = open.find((one) => !one.pending) ?? [...open].sort((left, right) => opened(right).localeCompare(opened(left)))[0];
    return { ...run, plan: namedPlan(root, run.runId) };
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

/** Las marcas de un plan en el árbol, o `null` si no es un archivo legible dentro del checkout. */
function markersOf(root: string, name: string): { qa: boolean; protocol: boolean } | null {
    if (!isRegularFileInside(root, name)) return null;
    const file = path.join(root, ...name.split('/'));
    return fs.statSync(file).size > MAX_PLAN_BYTES ? null : markersIn(fs.readFileSync(file, 'utf8'));
}

function markedAt(root: string, revision: string | null, name: string): boolean {
    const content = revision === null ? null : runGit(root, ['show', '--no-show-signature', `${revision}:${name}`]);
    return content !== null && markersIn(content).qa;
}

/** Los planes marcados ahora y sin marca en `from`: los que se completaron desde esa revisión. */
function markedSince(root: string, from: string | null): string[] {
    if (!fs.existsSync(path.join(root, ...PLANS.split('/')))) return [];
    const list = (args: string[]): string => {
        const out = runGit(root, args);
        // No saber qué cambió no es que no haya cambiado nada.
        if (out === null) throw new Error('git could not list the plans');
        return out;
    };
    const listed = [
        from === null ? '' : list(['-c', 'diff.relative=false', 'diff', '--no-renames', '--name-only', '-z', from, '--', PLANS]),
        list(['ls-files', '--others', '--exclude-standard', '-z', '--full-name', '--', PLANS]),
    ].join('').split('\0').filter((name) => name.endsWith('.md'));
    return [...new Set(listed)].filter((name) => markersOf(root, name)?.qa === true && !markedAt(root, from, name));
}

function branchBase(root: string): string | null {
    const base = resolveBaseCommit(root);
    return (base === null ? null : mergeBase(root, base.sha)) ?? headSha(root);
}

/** Si alguna ejecución con sello guardado nombra el plan: el sello vale para su ciclo, no para otro. */
function sealedFor(root: string, states: Map<string, StoredState>, plan: string): boolean {
    return [...states].some(([runId, state]) => {
        return state !== 'active' && namedPlan(root, runId) === plan;
    });
}

/**
 * Con una ejecución abierta gobierna el plan que nombra (sin nombre, los marcados desde que se
 * abrió). Cualquier marca suya sin sello es `recovery`: no se ha probado de dónde salió.
 */
function underRun(root: string, states: Map<string, StoredState>, run: OpenRun & { plan: string | null }): PhaseReading {
    if (run.plan === null) return markedSince(root, run.base ?? branchBase(root)).length > 0 ? frozen('recovery') : { frozen: false };
    if (markersOf(root, run.plan)?.qa !== true) return { frozen: false };
    // Marca heredada de un ciclo que ya cerró con su sello, anterior a esta ejecución.
    return markedAt(root, run.base, run.plan) && sealedFor(root, states, run.plan) ? { frozen: false } : frozen('recovery');
}

/** Sin ejecución abierta gobiernan los planes que la rama marcó desde su base. */
function withoutRun(root: string, states: Map<string, StoredState>): PhaseReading {
    let legacy = false;
    for (const plan of repoRoot(root) === null ? [] : markedSince(root, branchBase(root))) {
        if (sealedFor(root, states, plan)) continue;
        // El protocolo nuevo registra el sello antes de marcar, y una marca sin commit no acredita procedencia.
        if (markersOf(root, plan)?.protocol === true || !markedAt(root, 'HEAD', plan)) return frozen('recovery');
        legacy = true;
    }
    if ([...states.values()].includes('closed')) return frozen('closed');
    return legacy ? frozen('legacy-complete') : { frozen: false };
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
        const run = currentRun(root, states);
        return run === null ? withoutRun(root, states) : underRun(root, states, run);
    } catch {
        return frozen('recovery');
    }
}
