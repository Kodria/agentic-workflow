// cli/src/core/evidence/claude-verdict.ts
//
// Adaptador de Claude Code (diseño §3.2). Empareja inicio, Handback y cierre por
// sesión e hijo; el encargo inicial del transcript del hijo dice a qué reserva
// responde; el mensaje final (o el informe entregado por Handback) es la fuente.
import { parseClaudeCyclePayload, type ClaudeCycleEvent } from '../model-policy/claude-hook-events';
import { readClaudeDispatchTranscript, type ClaudeDispatchTranscript } from '../model-policy/native-claude-transcript';
import { monotonicNow, type Instant, type ObservedRole } from '../audit/events';
import { sha256 } from '../audit/schema';
import { resolveRun } from './host-run';
import { readChildState, updateChildState } from './child-state';
import { childIdentity, type ReturnSource, type VerdictView } from './dispatch-record';
import { settleReturn } from './settlement';
import { assessReturn, messageDigest, sameVerdict, type ReturnSummary } from './native-verdict';

/** Lo que se recuerda de un hijo entre eventos: campos validados y huellas, nunca texto. */
interface ChildState {
    schema: 'awm-claude-child/v1';
    /** Inicio observado por el hook, sobre el reloj monotónico del equipo. */
    started: Instant | null;
    handback: { fingerprint: string; summary: ReturnSummary; toolUse: string } | null;
    handbackConflict: boolean;
    /** Huella del cierre del turno que pidió contexto; `null` mientras no haya terminado. */
    closedBy?: string | null;
}

const fresh = (started: Instant | null): ChildState => ({ schema: 'awm-claude-child/v1', started, handback: null, handbackConflict: false });

/** El intervalo entre el inicio observado y ahora, solo si ambos son del mismo arranque. */
function interval(started: Instant | null): Pick<ObservedRole, 'durationMs' | 'startedMs' | 'endedMs' | 'clock'> {
    const now = monotonicNow();
    if (!started || started.clock !== now.clock || now.ms < started.ms) return { durationMs: null, startedMs: null, endedMs: null, clock: null };
    return { durationMs: now.ms - started.ms, startedMs: started.ms, endedMs: now.ms, clock: now.clock };
}

export interface ClaudeCaptureInput { cwds: readonly string[]; event: 'start' | 'stop' | 'handback'; value: unknown; configDir: string; }

/** `null` cuando no hay un ciclo de AWM para esa sesión o el hijo no es de un encargo. */
export function captureClaudeEvent(input: ClaudeCaptureInput): VerdictView | null {
    const payload = parseClaudeCyclePayload(input.value, input.event);
    if (!payload) return null;
    const run = resolveRun(input.cwds, 'claude-code', payload.sessionId);
    if (!run) return null;
    const key = sha256(`claude-code\0${payload.sessionId}\0${payload.agentId}`);
    if (payload.kind === 'start') {
        updateChildState<ChildState>(run.cwd, run.runId, key, (previous) => previous ?? fresh(monotonicNow()));
        return null;
    }
    if (payload.kind === 'handback') {
        const fingerprint = messageDigest(payload.message);
        const summary = assessReturn(payload.message);
        const toolUse = sha256(payload.toolUseId);
        updateChildState<ChildState>(run.cwd, run.runId, key, (previous) => {
            const state = previous ?? fresh(null);
            if (state.handback?.fingerprint === fingerprint) return state;
            // Un NEEDS_CONTEXT no es un final: la respuesta posterior lo sustituye.
            if (!state.handback || state.handback.summary.issue === 'needs-context') return { ...state, handback: { fingerprint, summary, toolUse }, closedBy: null };
            return { ...state, handbackConflict: true };
        });
        return null;
    }
    return settleStop(run, key, payload, input.configDir);
}

function settleStop(
    run: { cwd: string; runId: string }, key: string, stop: Extract<ClaudeCycleEvent, { kind: 'stop' }>, configDir: string,
): VerdictView | null {
    // Sin el inicio emparejado no hay hijo observado.
    const state = readChildState<ChildState>(run.cwd, run.runId, key);
    if (!state) return null;
    let transcript: ClaudeDispatchTranscript;
    try {
        transcript = readClaudeDispatchTranscript({
            configDir, transcriptPath: stop.transcriptPath, childPath: stop.childTranscriptPath, sessionId: stop.sessionId, agentId: stop.agentId,
        });
    } catch {
        return null;
    }
    if (transcript.dispatchId === null) return null;
    const closing = stop.message === null ? null : assessReturn(stop.message);
    const asked = state.handback?.summary.issue === 'needs-context';
    const turn = sha256(stop.message ?? '');
    // Cerrado el turno que pidió contexto, un retorno posterior del hijo es la respuesta.
    const answered = asked && typeof state.closedBy === 'string' && state.closedBy !== turn
        && closing !== null && (closing.kind !== 'none' || closing.issue === 'needs-context');
    const handback = answered ? null : state.handback;
    let source: ReturnSource = 'claude-subagent-stop';
    let returned = closing;
    let fingerprint = stop.message === null ? null : messageDigest(stop.message);
    let conflict = false;
    if (handback) {
        source = 'claude-handback';
        returned = handback.summary;
        fingerprint = handback.fingerprint;
        // El cierre tras un Handback puede no llevar bloque; uno distinto sí contradice.
        const contradicts = (other: ReturnSummary | null): boolean => other !== null && other.kind !== 'none' && !sameVerdict(other.verdict, handback.summary.verdict);
        conflict = state.handbackConflict || contradicts(closing) || contradicts(transcript.final === null ? null : assessReturn(transcript.final));
    } else if (returned !== null && transcript.final !== null) {
        // Que el transcript siga en la petición de contexto es una escritura diferida.
        conflict = messageDigest(transcript.final) !== fingerprint && assessReturn(transcript.final).issue !== 'needs-context';
    }
    const view = settleReturn(run.cwd, run.runId, {
        provider: 'claude-code', sessionId: stop.sessionId, dispatchId: transcript.dispatchId,
        identity: childIdentity('claude-code', stop.sessionId, stop.agentId), physical: null, source, returned, fingerprint, conflict,
        interrupted: false, observedModel: transcript.model, context: transcript.context,
        usage: { source: 'provider', calls: transcript.calls, ...interval(state.started ?? null) },
    });
    if (asked && !answered && typeof state.closedBy !== 'string') {
        const asking = state.handback!.fingerprint;
        updateChildState<ChildState>(run.cwd, run.runId, key, (previous) =>
            (previous?.handback?.fingerprint === asking ? { ...previous, closedBy: turn } : previous!));
    }
    return view;
}
