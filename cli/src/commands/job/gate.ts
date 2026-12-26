// Interlock mecanico (design R3.2): falla CERRADO. Solo `pass` con fingerprint
// VIGENTE satisface (R1.4c, RF-2.8). Cada agujero del bloqueador 5 de la
// review tiene su categoria propia — nada aprueba por vacuidad ni por
// referencia falsa.
import { activeRequestProblems, type JournalState, type VerificationItem, type VerificationKind } from '../../core/journal/types';
import { ABSENT_JOURNAL_DETAIL } from '../../core/journal/store';
import { operationOf } from '../../core/audit/events';

export type GateCategory =
    | 'corrupt' | 'absent' | 'cycle-blocked' | 'live-job' | 'pending-task'
    | 'empty-cycle-plan' | 'missing-verifier' | 'dangling-reference'
    | 'unsatisfied-plan' | 'adverse-verdict' | 'stale-fingerprint'
    | 'open-obligation' | 'open-fix' | 'request-problem'
    | 'corrupt-state' | 'absent-state' | 'wrong-context' | 'foreign-task' | 'routing-evidence';
export interface GateReason { category: GateCategory; detail: string; }
export interface GateResult { pass: boolean; reasons: GateReason[]; }

/**
 * The audit fact of one gate evaluation. Observation only: it never changes the decision.
 * Only the outcome is recorded, never the free text of its reasons.
 */
export function gateCheckResult(result: GateResult, evaluationId: string, captureMs: number): Record<string, unknown> {
    return {
        type: 'check.result', operationId: operationOf('job-gate', evaluationId),
        data: { checkId: 'job-gate', result: result.pass ? 'pass' : 'fail', captureMs },
    };
}

/** Recomputo de vigencia inyectado: el CLI/supervisor pasan computeFingerprint
 *  real; null = no demostrable => NO certifica. */
export type FingerprintNow = (argv: string[], paths: string[], cwd: string) => string | null;

const LIVE = ['received', 'spawn-intent', 'claimed', 'running', 'cancel-requested'];
function sameSelection(left: { selector: { kind: string; id: string }; effort: { kind: string; value?: string } }, right: { selector: { kind: string; id: string }; effort: { kind: string; value?: string } }): boolean {
    return left.selector.kind === right.selector.kind && left.selector.id === right.selector.id && left.effort.kind === right.effort.kind && left.effort.value === right.effort.value;
}

/** Alcance de la evaluacion (C6): el gate global (computeGate) exige QA +
 *  interlock de ambito de ciclo y considera TODAS las tareas del journal; el
 *  gate local de un track (computeTrackGate) NO exige esa evidencia global —
 *  solo lo que el propio track declaro — pero SI exige lo demas: cero jobs
 *  vivos, cero tareas pendientes, verificadores mecanicos configurados,
 *  items satisfechos con fingerprint vigente, obligaciones spec/quality
 *  cerradas y fixes de veredictos adversos cerrados. `taskIds`, si se
 *  provee, acota los bucles de tareas al conjunto declarado (defensivo: para
 *  computeGate es `undefined` = todas las tareas del journal, exactamente
 *  el comportamiento previo a esta extraccion).
 */
interface EvidenceScope { requireGlobalKinds: boolean; taskIds?: Set<string>; }

function evaluateEvidence(state: JournalState, fingerprintNow: FingerprintNow, scope: EvidenceScope): GateResult {
    const reasons: GateReason[] = [];
    if (state.cycle.status === 'BLOCKED') {
        reasons.push({ category: 'cycle-blocked', detail: `ciclo BLOCKED: ${state.cycle.blockedReason ?? 'sin razon registrada'}` });
    }
    for (const problem of activeRequestProblems(state)) {
        reasons.push({ category: 'request-problem', detail: `request ${problem.kind} en ${problem.file}: ${problem.detail}` });
    }
    for (const j of Object.values(state.jobs)) {
        if (LIVE.includes(j.executionState) || j.executionState === 'orphaned') {
            reasons.push({ category: 'live-job', detail: `job ${j.id} en ${j.executionState}` });
        }
    }
    const tasksInScope = scope.taskIds === undefined ? state.tasks : state.tasks.filter((t) => scope.taskIds!.has(t.id));
    for (const t of tasksInScope) {
        if (t.status !== 'done') {
            reasons.push({ category: 'pending-task', detail: `task ${t.id} en ${t.status}` });
        }
    }
    const allPlans: VerificationItem[] = [...tasksInScope.flatMap((t) => t.verificationPlan), ...state.cycleVerificationPlan];
    const presentKinds = new Set<VerificationKind>(allPlans.map((i) => i.kind));
    if (scope.requireGlobalKinds) {
        if (state.cycleVerificationPlan.length === 0) {
            reasons.push({ category: 'empty-cycle-plan', detail: 'CycleVerificationPlan vacio: un ciclo sin plan de cierre jamas certifica (R1.4b)' });
        }
        for (const required of ['qa', 'interlock'] as const) {
            if (!state.cycleVerificationPlan.some((item) => item.kind === required)) {
                reasons.push({ category: 'missing-verifier', detail: `CycleVerificationPlan requiere '${required}'` });
            }
        }
        // R3.6 es una afirmación sobre la CONFIG DEL REPO ("este repo no tiene test/sensors,
        // así que no se certifica por ausencia"), y por eso vive del lado global del scope.
        //
        // Estaba afuera del guard, y eso hacía imposible que un track se congelara NUNCA:
        // `computeTrackGate` pasa `requireGlobalKinds: false` precisamente porque el journal
        // de un track no evalúa los kinds globales, pero heredaba igual esta exigencia — y
        // `requiredVerifiers` de un journal de track es SIEMPRE `[]`, porque
        // `initTrackJournal` llama a `initJournal` y no a `initWatch`, así que la detección
        // mecánica nunca corre ahí. Gate local rojo para siempre => `attemptFreeze` devolvía
        // `continue` en cada tick => la cohorte no podía congelarse => sin C3 no hay merge, y
        // por lo tanto no hay `COMPLETE`. Se observó en la certificación con supervisor vivo:
        // `alpha` con el freeze pedido, su worktree limpio, cero jobs vivos, y estas dos
        // razones como único motivo.
        for (const mechanical of ['test', 'sensors'] as const) {
            if (!state.requiredVerifiers.includes(mechanical)) {
                reasons.push({ category: 'missing-verifier', detail: `el repo no tiene '${mechanical}' configurado; no se certifica por ausencia (R3.6)` });
            }
        }
    }
    // Este otro sí es por scope: "lo que el repo exige tiene que estar en ALGÚN plan del
    // scope". En un journal de track es un no-op (`requiredVerifiers` vacío), y si algún día
    // se poblara, exigirlo sobre los planes del track es lo correcto.
    for (const required of state.requiredVerifiers) {
        if (!presentKinds.has(required)) {
            reasons.push({ category: 'missing-verifier', detail: `el repo exige verificador '${required}' y ningun plan lo contiene` });
        }
    }
    for (const item of allPlans) {
        if (item.satisfiedBy === undefined) {
            reasons.push({ category: 'unsatisfied-plan', detail: `item ${item.id} (${item.kind}) sin satisfacer` });
            continue;
        }
        if (item.kind === 'review') {
            const v = state.verdicts.find((x) => x.id === item.satisfiedBy);
            if (v === undefined) {
                reasons.push({ category: 'dangling-reference', detail: `item ${item.id} cita verdict inexistente ${item.satisfiedBy}` });
            } else if (v.result !== 'pass') {
                reasons.push({ category: 'adverse-verdict', detail: `item ${item.id} citado por verdict ${v.id} con result ${v.result}` });
            } else {
                const now = fingerprintNow(v.argv, v.paths, v.cwd);
                if (now === null || now !== v.fingerprint) {
                    reasons.push({ category: 'stale-fingerprint', detail: `verdict ${v.id} es historico y no certifica` });
                }
            }
            continue;
        }
        const j = state.jobs[item.satisfiedBy];
        if (j === undefined) {
            reasons.push({ category: 'dangling-reference', detail: `item ${item.id} cita job inexistente ${item.satisfiedBy}` });
            continue;
        }
        if (j.verdict !== 'pass') {
            reasons.push({ category: 'adverse-verdict', detail: `item ${item.id} citado por ${item.satisfiedBy} con verdict ${j.verdict ?? 'ausente'}` });
            continue;
        }
        // Vigencia (RF-2.8): recomputar con argv/paths/cwd del job y comparar.
        const now = fingerprintNow(j.argv, j.paths, j.cwd);
        if (now === null || now !== j.fingerprint) {
            reasons.push({ category: 'stale-fingerprint', detail: `item ${item.id}: la evidencia de ${j.id} es historica (fingerprint ${now === null ? 'no recomputable' : 'cambiado'}) — no certifica` });
        }
    }
    for (const t of tasksInScope) {
        for (const requiredKind of ['spec', 'quality'] as const) {
            if (!t.reviewObligations.some((o) => o.kind === requiredKind)) {
                reasons.push({ category: 'open-obligation', detail: `task ${t.id} carece de ReviewObligation ${requiredKind}` });
            }
        }
        for (const o of t.reviewObligations) {
            if (o.verdictId === undefined) {
                reasons.push({ category: 'open-obligation', detail: `obligacion ${o.id} sin verdict` });
                continue;
            }
            const v = state.verdicts.find((x) => x.id === o.verdictId);
            if (v === undefined) {
                reasons.push({ category: 'dangling-reference', detail: `obligacion ${o.id} cita verdict inexistente ${o.verdictId}` });
            } else if (v.result !== 'pass') {
                reasons.push({ category: 'adverse-verdict', detail: `obligacion ${o.id} citada por verdict ${v.id} con result ${v.result}` });
            } else {
                const now = fingerprintNow(v.argv, v.paths, v.cwd);
                if (now === null || now !== v.fingerprint) {
                    reasons.push({ category: 'stale-fingerprint', detail: `verdict ${v.id} de obligacion ${o.id} es historico y no certifica` });
                }
            }
        }
    }
    for (const v of state.verdicts) {
        if (v.routingAttemptId !== undefined) {
            const attempt = state.routingAttempts?.find((candidate) => candidate.id === v.routingAttemptId);
            const binding = state.planBinding;
            const bound = binding !== undefined && binding.digest === attempt?.envelope.planDigest && binding.executionDigest === attempt?.envelope.executionDigest;
            const observed = attempt?.observed;
            const selectionMatches = attempt !== undefined && observed !== undefined && sameSelection(observed, attempt.envelope.resolved);
            // A reported actual selection is authoritative: degradation may
            // explain absent observability, never excuse an observed mismatch.
            const nativeObservationValid = observed !== undefined
                ? selectionMatches
                : attempt?.envelope.outcome === 'degraded' && (attempt.envelope.unavailableEvidence.length ?? 0) > 0 && Boolean(attempt.reasonCode);
            if (attempt === undefined || !['active', 'complete'].includes(attempt.state) || !attempt.nativeAgentId || attempt.obligationId !== v.obligationId || attempt.fingerprint !== v.fingerprint || !bound || !nativeObservationValid) {
                reasons.push({ category: 'routing-evidence', detail: `verdict routed ${v.id} no tiene evidencia de intento observado, vigente y ligado` });
            }
        }
        if (v.result !== 'pass') {
            const fix = state.fixes.find((f) => f.verdictId === v.id);
            if (fix === undefined || !fix.closed) reasons.push({ category: 'open-fix', detail: `verdict adverso ${v.id} sin fix cerrado` });
        }
    }
    return { pass: reasons.length === 0, reasons };
}

/**
 * `absent` defaults to false so every existing caller keeps today's behaviour
 * exactly: an unreadable journal fails closed either way. What changes is the
 * REASON an absent one reports — it used to claim corruption, sending operators
 * to look for damage in a healthy repository (#173). The exit code does not
 * change: this interlock has no plan binding to read an execution mode from when
 * the journal is missing, so it stays fail-closed and names the remedy instead.
 */
export function computeGate(state: JournalState | null, corrupt: boolean, fingerprintNow: FingerprintNow, absent = false): GateResult {
    if (corrupt || state === null) {
        return absent && !corrupt
            ? { pass: false, reasons: [{ category: 'absent', detail: ABSENT_JOURNAL_DETAIL }] }
            : { pass: false, reasons: [{ category: 'corrupt', detail: 'state.json corrupto o ilegible: la corrupcion jamas certifica' }] };
    }
    return evaluateEvidence(state, fingerprintNow, { requireGlobalKinds: true });
}

/** Gate local de un track (C6, R3.5): NUNCA exige QA/interlock de ambito de
 *  plan — solo la evidencia que el propio track declaro. Antes de evaluar,
 *  exige `trackContext` (R3.2: la lista de tareas viene EXCLUSIVAMENTE de
 *  ahi) y rechaza cualquier tarea que aparezca en el journal pero no en la
 *  asignacion del track (R2.3) — nunca certifica por una tarea ajena que se
 *  haya colado. */
export function computeTrackGate(state: JournalState | null, corruptState: boolean, fingerprintNow: FingerprintNow, absent = false): GateResult {
    if (corruptState || state === null) {
        return absent && !corruptState
            ? { pass: false, reasons: [{ category: 'absent-state', detail: ABSENT_JOURNAL_DETAIL }] }
            : { pass: false, reasons: [{ category: 'corrupt-state', detail: 'journal corrupto o ilegible' }] };
    }
    if (state.trackContext === undefined) return { pass: false, reasons: [{ category: 'wrong-context', detail: 'gate local requiere trackContext' }] };
    const assigned = new Set(state.trackContext.taskIds);
    const foreign = state.tasks.filter((task) => !assigned.has(task.id));
    if (foreign.length > 0) return { pass: false, reasons: foreign.map((task) => ({ category: 'foreign-task', detail: `task ${task.id} fuera del track` })) };
    return evaluateEvidence(state, fingerprintNow, { requireGlobalKinds: false, taskIds: assigned });
}
