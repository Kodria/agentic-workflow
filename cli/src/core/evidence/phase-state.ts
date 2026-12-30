// cli/src/core/evidence/phase-state.ts
//
// Lector básico de la congelación de un ciclo (diseño §6.2). Solo lee: la fase vive en
// `.awm/evidence/cycles/<runId>/state.json`; la publicación y la recuperación de ese
// estado las escribe el sello, no este lector. Ante la duda no se ejecuta nada.
import fs from 'fs';
import path from 'path';
import { checkoutAt, cyclesDir, lockedRun, runDir } from '../audit/custody';
import { neverBound, readOwner, samePlace, type Checkout } from '../audit/owner';
import { readRun } from '../audit/read';
import { AuditError, isRunId } from '../audit/schema';
import { readBounded, safeDirectory } from '../audit/store';
import { isRegularFileInside, type Listings } from '../changes/fs-safe';
import { currentBranch, headSha, isAncestor, mergeBase, repoRoot, resolveBaseCommit, runGit } from '../changes/git';
import { phaseIn, readApproval, readPhaseName, readWorktree, rootDigest, type Approval, type PhaseName } from './approval-record';
import { keepsCandidate } from './delivery';
import { recordsOf, sameReservations, slicesReviewed } from './approval';
import { loadExternal } from './external-snapshot';
import { agreesWithSeal, externalCompleted, sameJournal } from './external-progress';
import { readJournal } from '../journal/store';
import { validateExternalSnapshot } from '../plan/validate';
import { markerPhases, markersIn } from './plan-markers';

export type FrozenState = 'sealing' | 'sealed' | 'closed' | 'legacy-complete' | 'recovery';
/**
 * `unproven`: una marca que nada de este checkout puede probar. Calla el hook, no una petición explícita.
 * `remedy`: cuando la recuperación viene de algo que no se pudo leer, qué ruta, por qué y qué hacer.
 */
export type PhaseReading = { frozen: false } | { frozen: true; state: FrozenState; unproven?: true; remedy?: string };

type StoredState = PhaseName;

const CYCLES = ['.awm', 'evidence', 'cycles'];
const PLANS = 'docs/plans';
const RESERVATIONS = '<git-common-dir>/awm/cycles';
const MAX_PLAN_BYTES = 1024 * 1024;
/** Más atrás la entrega tampoco compara nada (`too-many-commits`): basta para buscar el commit sellado. */
const MAX_HISTORY = 201;
const frozen = (state: FrozenState): PhaseReading => ({ frozen: true, state });

class ReadFailure extends Error {
    constructor(readonly where: string, readonly why: unknown) { super(where); }
}

/** Anota en qué ruta, relativa al checkout, falló una lectura. */
function reading<T>(where: string, read: () => T): T {
    try {
        return read();
    } catch (error) {
        throw error instanceof ReadFailure ? error : new ReadFailure(where, error);
    }
}

/** La causa sin rutas absolutas ni contenido del archivo. */
function causeOf(error: unknown): string {
    if (error instanceof AuditError) return error.message;
    if (error instanceof SyntaxError) return 'not valid JSON';
    const code = (error as { code?: unknown } | null)?.code;
    return typeof code === 'string' && /^E[A-Z0-9]+$/.test(code) ? `reading it failed with ${code}` : 'it could not be read';
}

/**
 * El remedio nombra lo que falló y nunca manda quitar estado del sello: borrarlo pierde la aprobación
 * y deja intacto lo dañado.
 */
function unreadable(error: unknown): PhaseReading {
    const failed = error instanceof ReadFailure ? error : null;
    const cause = causeOf(failed === null ? error : failed.why);
    const where = failed?.where;
    const runId = where?.split('/').find(isRunId);
    let next: string;
    if (where === undefined) next = 'fix what stops the read, then try again; keep `.awm/evidence`, it holds the seals';
    else if (where.startsWith(RESERVATIONS)) {
        next = runId === undefined ? 'repair that path, then try again'
            : `repair that file, or move ${RESERVATIONS}/${runId} aside, then try again`;
    } else if (where.startsWith(CYCLES.join('/'))) {
        next = 'repair that path without deleting it, it holds the seals, then try again'
            + (runId === undefined ? '' : `; a lost seal goes back to QA with \`awm cycle reopen --run ${runId}\``
                + `, and a run that stays unsealed can be released with \`awm cycle abandon --run ${runId} --reason <text>\``);
    } else next = 'repair that path, then try again';
    return { frozen: true, state: 'recovery', remedy: `${where === undefined ? 'the freeze state' : where}: ${cause}; ${next}` };
}

/**
 * El directorio de estados, o `null` si no hay ningún ciclo detrás de esa ruta. Un enlace en el camino
 * (un proyecto puede guardar `.awm` en otro sitio) solo detiene si lo enlazado tiene estados.
 */
function cycleStates(root: string): string | null {
    try {
        return safeDirectory(root, CYCLES, false);
    } catch (error) {
        try {
            if (!fs.readdirSync(path.join(root, ...CYCLES)).some(isRunId)) return null;
        } catch (absent) {
            const code = (absent as { code?: unknown }).code;
            if (code === 'ENOENT' || code === 'ENOTDIR') return null;
        }
        throw error;
    }
}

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

/** Lo que se pregunta a Git una sola vez por lectura: el lector corre tras cada edición. */
interface Git { checkout: () => Checkout; heads: () => Set<string>; head: () => string | null; }

function once<T>(ask: () => T): () => T {
    let answer: { value: T } | undefined;
    return () => (answer ??= { value: ask() }).value;
}

const gitAt = (root: string): Git => ({
    checkout: once(() => checkoutAt(root)),
    heads: once(() => new Set((runGit(root, ['for-each-ref', '--format=%(refname)', 'refs/heads']) ?? '').split('\n'))),
    head: once(() => headSha(root)),
});

/**
 * Un sello cuya rama ya no existe sigue siendo de este checkout si es la misma línea renombrada:
 * HEAD contiene el commit sellado y todavía no ha llegado a la base. Entregado (por merge o squash)
 * o ajeno, es historia de otro trabajo. Sin sello legible con que comprobarlo, sigue rigiendo.
 */
function renamedSeal(root: string, runId: string, branch: string, git: Git): boolean {
    const gone = (): boolean => !git.heads().has(`refs/heads/${branch}`);
    const directory = safeDirectory(root, [...CYCLES, runId], false);
    if (directory === null) return false;
    let commit: string | undefined;
    try {
        // Primero el estado: un ciclo cerrado o activo no necesita preguntar nada.
        const state = phaseIn(directory, runId);
        if ((state !== 'sealing' && state !== 'sealed') || !gone()) return false;
        commit = readApproval(root, runId)?.commit;
    } catch {
        return gone();
    }
    const head = git.head();
    if (commit === undefined || head === null) return true;
    if (!isAncestor(root, commit, head)) return false;
    const base = resolveBaseCommit(root);
    return base === null || (currentBranch(root) !== base.base.replace(/^origin\//, '') && !isAncestor(root, commit, base.sha));
}

/** Una ejecución abierta en otra rama. */
interface Elsewhere { runId: string; branch: string; }

/** Un sello de otra rama, o por qué no se pudo leer la aprobación que debería tener. */
type Seal = Elsewhere & ({ approval: Approval } | { approval: null; damage: unknown });

/** `null`: esa ejecución no tiene sello. */
function sealOf(root: string, one: Elsewhere): Seal | null {
    try {
        const approval = readApproval(root, one.runId);
        if (approval !== null) return { ...one, approval };
        const phase = readPhaseName(root, one.runId);
        if (phase !== 'sealed' && phase !== 'closed') return null;
        return { ...one, approval: null, damage: new AuditError('invalid-state', 'a sealed phase without its approval') };
    } catch (damage) {
        return { ...one, approval: null, damage };
    }
}

/** El sello que no se puede leer, con la ruta que el remedio nombra. */
const damagedSeal = (runId: string, why: unknown): ReadFailure => new ReadFailure(`${CYCLES.join('/')}/${runId}`, why);

/**
 * Las ejecuciones de otra rama que continúan en esta: su candidato sellado es lo que hay ahora, no se ha
 * entregado y nada técnico cambió desde el sello. Una rama cortada para documentar o aprender no es trabajo
 * nuevo. Solo se juzga el sello más cercano a HEAD: desde los anteriores cambió al menos lo mismo, y juzgar
 * cada uno costaría preguntas por cada ciclo pasado. Lanza si un sello que podría ser el de aquí no se lee.
 */
function continuedRuns(root: string, elsewhere: readonly Elsewhere[], git: Git): string[] {
    const seals = elsewhere.flatMap((one) => sealOf(root, one) ?? []);
    const head = git.head();
    if (seals.length === 0 || head === null) return [];
    // Sin `--topo-order`, que recorre toda la historia: lo que puede continuar llega a HEAD sin merges, y
    // esa cadena Git la entrega primero y en orden.
    const commits = (range: string): string[] => (runGit(root, ['rev-list', `--max-count=${MAX_HISTORY}`, range]) ?? '').split('\n').filter(Boolean);
    const base = resolveBaseCommit(root);
    // Entregado es estar ya en la base; en el tronco la base es donde se trabaja y eso no dice nada.
    const trunk = base?.base.replace(/^origin\//, '');
    const undelivered = base === null ? null : new Set(commits(`${base.sha}..${head}`));
    // Sin aprobación no hay commit que mirar: puede ser de aquí lo que comparte trabajo sin entregar.
    for (const one of seals) {
        // Una rama que ya no existe no comparte nada; la que sigue sellada y se renombró la retiene `renamedSeal`.
        if (one.approval !== null || !git.heads().has(`refs/heads/${one.branch}`)) continue;
        if (undelivered === null || one.branch === trunk || commits(`${base!.sha}..refs/heads/${one.branch}`).some((commit) => undelivered.has(commit))) {
            throw damagedSeal(one.runId, one.damage);
        }
    }
    const history = commits(head);
    const live = seals.flatMap((one) => (one.approval !== null && history.includes(one.approval.commit)
        && (undelivered === null || one.branch === trunk || undelivered.has(one.approval.commit)) ? [{ runId: one.runId, approval: one.approval }] : []));
    const nearest = history.find((commit) => live.some((one) => one.approval.commit === commit));
    if (nearest === undefined) return [];
    const fork = base === null ? null : mergeBase(root, base.sha);
    return live.filter((one) => one.approval.commit === nearest).filter((one) => {
        try {
            const phase = readPhaseName(root, one.runId);
            return phase !== 'active' && phase !== null && keepsCandidate(root, one.approval, fork);
        } catch (damage) {
            throw damagedSeal(one.runId, damage);
        }
    }).map((one) => one.runId);
}

/**
 * Las ejecuciones reservadas en este checkout que no gobiernan lo que hay ahora: las de otra rama (su fase
 * es de aquel trabajo, salvo que su candidato sellado siga aquí) y las abandonadas, que no retienen ya el checkout. Sin rama en alguno de los dos
 * lados, o sin reserva legible, no se descarta ninguna.
 */
function inactiveRuns(root: string, git: Git): { others: Set<string>; abandoned: Set<string>; elsewhere: Elsewhere[] } {
    const others = new Set<string>();
    const abandoned = new Set<string>();
    const elsewhere: Elsewhere[] = [];
    // Una ejecución vinculada en esta rama es trabajo nuevo: gobierna ella y ningún sello de otra continúa. La que
    // solo se abrió (`pending`) no tiene aún checkout en el que trabajar y no releva a nadie.
    let started = false;
    try {
        const branch = currentBranch(root);
        const checkout = git.checkout();
        const cycles = cyclesDir(checkout, false);
        if (cycles === null) return { others, abandoned, elsewhere };
        for (const runId of fs.readdirSync(cycles).filter(isRunId)) {
            try {
                const owner = readOwner(runDir(checkout, runId), runId);
                if (owner === null) continue;
                if (owner.abandoned !== undefined) { abandoned.add(runId); continue; }
                if (branch === null || owner.branch === null || !samePlace(owner.root, checkout.root)) continue;
                if (owner.branch === branch) started ||= owner.state !== 'closed' && !neverBound(owner);
                else if (!renamedSeal(root, runId, owner.branch, git)) elsewhere.push({ runId, branch: owner.branch });
            } catch { /* una reserva ilegible no descarta nada */ }
        }
        for (const { runId } of elsewhere) others.add(runId);
    } catch { /* fuera de un repositorio no hay reservas */ }
    return { others, abandoned, elsewhere: started ? [] : elsewhere };
}

function storedStates(root: string, others: ReadonlySet<string>): Map<string, StoredState> {
    const states = new Map<string, StoredState>();
    const where = CYCLES.join('/');
    const cycles = reading(where, () => cycleStates(root));
    if (cycles === null) return states;
    for (const name of reading(where, () => fs.readdirSync(cycles))) {
        if (!isRunId(name) || others.has(name)) continue;
        const state = reading(`${where}/${name}`, () => {
            const directory = safeDirectory(cycles, [name], false);
            return directory === null ? null : phaseIn(directory, name);
        });
        if (state !== null) states.set(name, state);
    }
    return states;
}

interface OpenRun { runId: string; base: string | null; pending: boolean; }

/** Las ejecuciones reservadas en este checkout, sin cerrar y sin un estado que ya las dé por cerradas. */
function openRuns(states: Map<string, StoredState>, others: ReadonlySet<string>, git: Git): OpenRun[] {
    try {
        const checkout = git.checkout();
        const cycles = cyclesDir(checkout, false);
        if (cycles === null) return [];
        return fs.readdirSync(cycles).flatMap((runId) => {
            if (!isRunId(runId) || others.has(runId) || states.get(runId) === 'closed') return [];
            try {
                const owner = readOwner(runDir(checkout, runId), runId);
                return owner !== null && owner.state !== 'closed' && samePlace(owner.root, checkout.root) ? [{ runId, base: owner.openedAt ?? owner.base, pending: owner.state === 'pending' }] : [];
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
function namedPlan(root: string, runId: string, git: Git): string | null {
    try {
        const bound = [...readRun(root, runId, git.checkout()).events].reverse().find((event) => event.type === 'plan.bound');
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
function currentRun(root: string, states: Map<string, StoredState>, others: ReadonlySet<string>, git: Git): (OpenRun & { plan: string | null }) | null {
    const open = openRuns(states, others, git);
    if (open.length === 0) {
        const active = [...states].find(([, state]) => state === 'active');
        return active ? { runId: active[0], base: null, pending: false, plan: null } : null;
    }
    const opened = (run: OpenRun): string => String(readRun(root, run.runId, git.checkout()).events[0]?.ts);
    const run = open.find((one) => !one.pending) ?? [...open].sort((left, right) => opened(right).localeCompare(opened(left)))[0];
    return { ...run, plan: namedPlan(root, run.runId, git) };
}

/** Las marcas de un plan en el árbol, o `null` si no es un archivo legible dentro del checkout. */
function markersOf(root: string, name: string, listings?: Listings): { qa: boolean; protocol: boolean } | null {
    if (!isRegularFileInside(root, name, listings)) return null;
    const file = path.join(root, ...name.split('/'));
    return fs.statSync(file).size > MAX_PLAN_BYTES ? null : markersIn(fs.readFileSync(file, 'utf8'));
}

function markedAt(root: string, revision: string | null, name: string): boolean {
    const content = revision === null ? null : runGit(root, ['show', '--no-show-signature', `${revision}:${name}`]);
    return content !== null && markersIn(content).qa;
}

/** Los planes marcados ahora y sin marca en `from`: los que se completaron desde esa revisión. */
function markedSince(root: string, from: string | null, listings: Listings = new Map()): string[] {
    if (!fs.existsSync(path.join(root, ...PLANS.split('/')))) return [];
    const list = (args: string[]): string => {
        const out = runGit(root, args);
        // No saber qué cambió no es que no haya cambiado nada.
        if (out === null) throw new ReadFailure(PLANS, new AuditError('io', 'git could not list the plans'));
        return out;
    };
    const listed = [
        from === null ? '' : list(['-c', 'diff.relative=false', 'diff', '--no-renames', '--name-only', '-z', from, '--', PLANS]),
        list(['ls-files', '--others', '--exclude-standard', '-z', '--full-name', '--', PLANS]),
    ].join('').split('\0').filter((name) => name.endsWith('.md'));
    // Un solo listado por directorio para todos los planes cambiados.
    return [...new Set(listed)].filter((name) => markersOf(root, name, listings)?.qa === true && !markedAt(root, from, name));
}

function branchBase(root: string): string | null {
    const base = resolveBaseCommit(root);
    return (base === null ? null : mergeBase(root, base.sha)) ?? headSha(root);
}

/** Si alguna ejecución con sello guardado nombra el plan: el sello vale para su ciclo, no para otro. */
function sealedFor(root: string, states: Map<string, StoredState>, plan: string, git: Git): boolean {
    return [...states].some(([runId, state]) => {
        return state !== 'active' && (sealedPlan(root, runId) === plan || namedPlan(root, runId, git) === plan);
    });
}

/** El plan que fija la aprobación publicada: no depende de que el registro de la ejecución se escribiera. */
function sealedPlan(root: string, runId: string): string | null {
    try { return readApproval(root, runId)?.plan?.ref ?? null; } catch { return null; }
}

/** El ciclo ya cerrado que selló este plan: cerrada la ejecución, es su sello el que responde. */
export function closedCycleOf(root: string, plan: string): string | null {
    const states = storedStates(root, new Set());
    return [...states].find(([runId, state]) => state === 'closed' && sealedPlan(root, runId) === plan)?.[0] ?? null;
}

/** La punta de la rama base, salvo que se esté en ella: lo que llega mezclando la base ya es de otro ciclo. */
function baseTip(root: string): string | null {
    const base = resolveBaseCommit(root);
    return base === null || currentBranch(root) === base.base.replace(/^origin\//, '') ? null : base.sha;
}

/**
 * Con una ejecución abierta gobierna el plan que nombra (sin nombre, los marcados desde que se
 * abrió). Cualquier marca suya sin sello es `recovery`: no se ha probado de dónde salió.
 */
function underRun(root: string, states: Map<string, StoredState>, run: OpenRun & { plan: string | null }, git: Git): PhaseReading {
    const since = (): string[] => markedSince(root, run.base ?? branchBase(root));
    if (run.plan === null) {
        const tip = baseTip(root);
        return since().some((name) => tip === null || !markedAt(root, tip, name)) ? frozen('recovery') : { frozen: false };
    }
    const markers = markersOf(root, run.plan);
    // El plan nombrado ya no está donde estaba: si llevaba la marca, moverlo no la retira.
    if (markers === null) return (markedAt(root, 'HEAD', run.plan) && !markedAt(root, run.base, run.plan)) || since().length > 0 ? frozen('recovery') : { frozen: false };
    if (!markers.qa) return { frozen: false };
    // Marca heredada de un ciclo que ya cerró con su sello, anterior a esta ejecución.
    return markedAt(root, run.base, run.plan) && sealedFor(root, states, run.plan, git) ? { frozen: false } : frozen('recovery');
}

/**
 * Si este checkout guarda, o guardó, un ciclo al que pueda pertenecer el plan: un directorio de ciclo
 * o una reserva suya que no sea de otra rama, o de cualquier rama si sella o nombra ese plan.
 */
function holdsCycle(root: string, others: ReadonlySet<string>, abandoned: ReadonlySet<string>, plan: string, git: Git): boolean {
    const names = (runId: string): boolean => sealedPlan(root, runId) === plan || namedPlan(root, runId, git) === plan;
    const local = CYCLES.join('/');
    const cycles = reading(local, () => cycleStates(root));
    if (cycles !== null) {
        const found = reading(local, () => fs.readdirSync(cycles));
        if (found.length === 0 || found.some((name) => !abandoned.has(name) && (!others.has(name) || names(name)))) return true;
    }
    const checkout = git.checkout();
    const reservations = reading(RESERVATIONS, () => cyclesDir(checkout, false));
    if (reservations === null) return false;
    return reading(RESERVATIONS, () => fs.readdirSync(reservations)).filter((name) => isRunId(name) && !abandoned.has(name)).some((runId) => {
        const owner = reading(`${RESERVATIONS}/${runId}/owner.json`, () => readOwner(runDir(checkout, runId), runId));
        // Una reserva que no se lee cuenta como propia.
        if (owner === null) return !others.has(runId);
        return samePlace(owner.root, checkout.root) && (!others.has(runId) || names(runId));
    });
}

/**
 * Sin ejecución abierta gobiernan los planes que la rama marcó desde su base. Una marca de protocolo
 * sin sello es `recovery` donde hubo un ciclo; donde nunca lo hubo (un clon, CI) no hay sello perdido
 * que proteger: calla el hook y deniega la entrega, pero deja pedir la verificación.
 */
function withoutRun(root: string, states: Map<string, StoredState>, others: ReadonlySet<string>, abandoned: ReadonlySet<string>, git: Git): PhaseReading {
    let legacy = false;
    let unproven = false;
    const listings: Listings = new Map();
    for (const plan of repoRoot(root) === null ? [] : markedSince(root, branchBase(root), listings)) {
        if (sealedFor(root, states, plan, git)) continue;
        // El protocolo nuevo registra el sello antes de marcar, y una marca sin commit no acredita procedencia.
        if (markersOf(root, plan, listings)?.protocol === true) {
            if (holdsCycle(root, others, abandoned, plan, git)) return frozen('recovery');
            unproven = true;
        } else if (markedAt(root, 'HEAD', plan)) legacy = true;
        else unproven = true;
    }
    if (unproven) return { frozen: true, state: 'recovery', unproven: true };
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
        const git = gitAt(root);
        const { others, abandoned, elsewhere } = inactiveRuns(root, git);
        for (const runId of continuedRuns(root, elsewhere, git)) others.delete(runId);
        const states = storedStates(root, new Set([...others, ...abandoned]));
        const stored = new Set(states.values());
        if (stored.has('sealing')) return frozen('sealing');
        if (stored.has('sealed')) return frozen('sealed');
        const run = currentRun(root, states, others, git);
        return run === null ? withoutRun(root, states, others, abandoned, git) : underRun(root, states, run, git);
    } catch (error) {
        return unreadable(error);
    }
}

/**
 * La fase que impide que AWM lance un sensor o una prueba aunque se lo pidan: sellando, sellado o por
 * diagnosticar (diseño §6.2). Un ciclo cerrado o histórico no: lo que se pida ahí es trabajo nuevo.
 */
export function launchBlock(cwd: string): FrozenState | null {
    return launchHold(cwd)?.state ?? null;
}

/** Como `launchBlock`, con el remedio cuando lo hay. */
export function launchHold(cwd: string): Extract<PhaseReading, { frozen: true }> | null {
    // Un directorio que no existe lo diagnostica quien iba a usarlo.
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return null;
    const phase = readPhaseState(cwd);
    return phase.frozen && !phase.unproven && phase.state !== 'closed' && phase.state !== 'legacy-complete' ? phase : null;
}

/** Consulta administrativa. No llama a resumeRun ni registra sesión, tampoco refresca retornos. */
export function cycleStatus(cwd: string, runId: string) {
    const checkout = checkoutAt(cwd);
    const root = checkout.root.path;
    const owner = lockedRun(checkout, runId, run => run.owner);
    if (!samePlace(owner.root, checkout.root) || owner.abandoned || (owner.state !== 'bound' && owner.state !== 'closed')) {
        throw new AuditError('wrong-root', 'this run must be bound to this checkout');
    }
    const phase = readPhaseName(root, runId);
    const approval = readApproval(root, runId);
    const ext = loadExternal(root, runId);
    if (phase === 'sealing' || (owner.state === 'closed') !== (phase === 'closed')
        || !!approval !== (phase === 'sealed' || phase === 'closed')
        || (approval && (approval.rootDigest !== rootDigest(root) || !agreesWithSeal(root, approval) || !readWorktree(root, approval)))) {
        throw new AuditError('invalid-state', 'recover the approval and its matching phase state');
    }
    const header = { runId, generation: owner.generation, state: owner.state };
    if (approval && !approval.plan) {
        const completed = externalCompleted(root, approval);
        return { ...header, planKind: 'none', planPath: null, bundleDigest: null,
            completed, next: phase === 'closed' ? 'done' : completed.includes('retro') ? 'close' : completed.includes('docs') ? 'retro' : 'docs' };
    }
    if (ext && approval) {
        const completed = externalCompleted(root, approval);
        return { ...header, planKind: 'external', planPath: ext.planPath, bundleDigest: ext.bundleDigest,
            completed, next: ['qa', 'docs', 'retro', 'close', 'done'][completed.length] };
    }
    const events = approval ? [] : readRun(root, runId, checkout).events;
    const binding = [...events].reverse().find(event => event.type === 'plan.bound')?.data;
    const branch = currentBranch(root);
    const read = branch ? readJournal(root, branch) : null;
    const journal = read?.state;
    const records = approval ? [] : recordsOf(root, runId);
    if (ext) {
        const report = validateExternalSnapshot(root, ext);
        if (report.state !== 'valid' || !sameReservations(records, ext) || read?.corrupt
            || (phase === null && events.some(event => event.type === 'qa.approved'))
            || (binding && (binding.planRef !== ext.planRef || binding.planDigest !== 'sha256:' + ext.bundleDigest))
            || (journal && journal.cycle.status !== 'COMPLETE' && !sameJournal(journal, ext))) {
            throw new AuditError('invalid-state', 'recover the approved external plan, journal and reservations');
        }
        const ids = report.manifest.slices.map(slice => slice.id);
        const ready = journal && sameJournal(journal, ext)
            ? journal.cycle.status === 'COMPLETE' || (journal.cycle.status === 'IN_PROGRESS'
                && ids.every(id => journal.tasks.some(task => task.id === id && task.status === 'done')))
            : slicesReviewed(root, ext, records, ids);
        return { ...header, planKind: 'external', planPath: ext.planPath, bundleDigest: ext.bundleDigest, completed: [],
            ...(ready ? { next: 'qa' } : { next: 'execution', reason: 'reconcile outstanding slice obligations' }) };
    }
    const planPath = approval ? approval.plan?.ref ?? null
        : binding?.planRef as string | undefined ?? records.find(record => record.planRef)?.planRef ?? (journal?.cycle.status === 'COMPLETE' ? null : journal?.planBinding?.path ?? null);
    if (planPath && !planPath.startsWith('docs/plans/')) throw new AuditError('invalid-state', 'recover the approved plan');
    const completed: string[] = approval ? ['qa'] : [];
    if (approval && planPath && isRegularFileInside(root, planPath)) {
        const markers = markerPhases(readBounded(path.join(root, planPath), MAX_PLAN_BYTES)?.toString('utf8') ?? '');
        for (const marker of ['docs', 'retro']) if (markers.includes(marker)) completed.push(marker);
    }
    if (phase === 'closed') completed.push('close');
    return { ...header, planKind: planPath ? 'local' : 'none', planPath, bundleDigest: null, completed,
        next: phase === 'closed' ? 'done' : !approval ? 'execution' : !completed.includes('docs') ? 'docs' : !completed.includes('retro') ? 'retro' : 'close' };
}
