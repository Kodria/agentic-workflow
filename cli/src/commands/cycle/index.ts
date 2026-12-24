// cli/src/commands/cycle/index.ts
//
// `awm cycle open|bind|resume|observe|reserve|verdict`. La custodia la decide el checkout desde el
// que se invoca (no hay `--cwd`) y los diagnósticos nunca repiten entrada ni rutas.
import { Command } from 'commander';
import type { Readable } from 'stream';
import { cliVersion } from '../../core/cli-version';
import { collectFlowIndex } from '../../core/orchestrators';
import { openFlowSelection } from '../../core/process/flow-selection';
import { isFlowId, type FlowIndex } from '../../core/process/flow-index';
import { bindRun, observeEvent, openRun, resumeRun, type RunHandle } from '../../core/audit/binding';
import { bindSession } from '../../core/audit/sessions';
import { AuditError, MAX_EVENT_BYTES, isRunId, sha256, type SessionProvider } from '../../core/audit/schema';
import { consumeVerdict, reserveDispatch, type DispatchKind } from '../../core/evidence/dispatch-store';
import { refreshPendingCursor } from '../../core/evidence/cursor-verdict';
import { computeHookStatus } from '../hooks/status';
import { collectCodexVerdict } from '../../core/evidence/codex-verdict';
import { parseJsonNoDuplicate } from '../../core/plan/json';

/** Sesión que Claude Code expone a sus comandos; solo enruta la observación, no otorga custodia. */
function registerSession(run: RunHandle): void {
    const sessionId = process.env.CLAUDE_CODE_SESSION_ID;
    if (!sessionId) return;
    try {
        bindSession(process.cwd(), run.runId, 'claude-code', sessionId);
    } catch (error) {
        process.stderr.write(`awm cycle: warning: session not indexed (${error instanceof AuditError ? error.code : 'unexpected'})\n`);
    }
}

function required(value: string | undefined, flag: string): string {
    if (value === undefined || value === '' || value.startsWith('--')) throw new AuditError('invalid-event', `${flag} requires a value`);
    return value;
}

function runId(value: string | undefined): string {
    const id = required(value, '--run');
    if (!isRunId(id)) throw new AuditError('invalid-run', '--run must be a lowercase UUID v4');
    return id;
}

function optional(value: string | undefined, flag: string): string | undefined {
    return value === undefined ? undefined : required(value, flag);
}

/** Las reglas de `required` para un flag repetible. */
const collect = (value: string, previous: string[]): string[] => [...previous, value];

interface ReserveOptions {
    run?: string; kind?: string; provider?: string; session?: string; scope?: string; phase?: string; role?: string; lens?: string; round?: string;
    implementer: string[]; plan?: string; requestedModel?: string;
}

/** La sesión que hará el despacho: la declarada o la que Claude Code expone a sus comandos. */
function reservationSession(options: ReserveOptions): { provider: SessionProvider; sessionId: string } {
    const provider = optional(options.provider, '--provider') ?? 'claude-code';
    const fromHost = provider === 'claude-code' ? process.env.CLAUDE_CODE_SESSION_ID : undefined;
    return { provider: provider as SessionProvider, sessionId: required(options.session ?? fromHost, '--session') };
}

async function readObservation(stdin: Readable): Promise<unknown> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of stdin) {
        const bytes = Buffer.from(chunk as Buffer | string);
        size += bytes.length;
        if (size > MAX_EVENT_BYTES) throw new AuditError('limit-exceeded', 'observation exceeds 64 KiB');
        chunks.push(bytes);
    }
    try {
        return parseJsonNoDuplicate(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    } catch {
        throw new AuditError('invalid-event', 'stdin must be one JSON object in UTF-8 without duplicate keys');
    }
}

const indexDigest = (index: FlowIndex): string | null =>
    index.unavailable ? null : sha256(JSON.stringify(index.flows.map((flow) => [flow.flowId, flow.revision, flow.digest])));

/**
 * Whether this installation can tie a child's identity to its verdict (design 3.2). Codex is
 * collected on demand through its app-server, so there is no hook to look for.
 */
function captureCapability(provider: SessionProvider): 'installed' | 'missing' | 'on-collection' | 'unknown' {
    if (provider === 'codex') return 'on-collection';
    try {
        const { checks } = computeHookStatus(provider);
        const check = provider === 'cursor' ? checks.verdictCapture : checks.routingCapture;
        return check === undefined ? 'unknown' : check.ok ? 'installed' : 'missing';
    } catch {
        return 'unknown';
    }
}

function emit(value: unknown): void {
    process.stdout.write(`${JSON.stringify(value)}\n`);
}

async function guarded(verb: string, action: () => void | Promise<void>): Promise<void> {
    try {
        await action();
    } catch (error) {
        // Solo un AuditError tiene un mensaje seguro; cualquier otro podría citar rutas o entrada.
        const detail = error instanceof AuditError ? `${error.code}: ${error.message}` : 'unexpected: the operation failed';
        process.stderr.write(`awm cycle ${verb}: ${detail}\n`);
        process.exitCode = 1;
    }
}

export function registerCycleCommand(program: Command, stdin: () => Readable = () => process.stdin): void {
    const cycle = program.command('cycle').description('execution record of one run: open, move its custody and observe facts');

    cycle
        .command('open')
        .description('reserve a run in this repository and freeze the expectations of a flow')
        .requiredOption('--flow <id>', 'flow declared by the installed skills')
        .action((options: { flow?: string }) => guarded('open', () => {
            const flowId = required(options.flow, '--flow');
            if (!isFlowId(flowId)) throw new AuditError('invalid-event', '--flow must be a lowercase slug');
            const index = collectFlowIndex();
            const flow = openFlowSelection(index, flowId);
            const run = openRun(process.cwd(), { flow, cliVersion: cliVersion(), indexDigest: indexDigest(index) });
            registerSession(run);
            emit({ runId: run.runId, generation: run.generation, state: run.state, flow: { id: flowId, state: flow.state, ...(flow.reason ? { reason: flow.reason } : {}) } });
        }));

    cycle
        .command('bind')
        .description('transfer custody once to a worktree of this repository (or to this checkout)')
        .requiredOption('--run <id>', 'run id returned by open')
        .requiredOption('--worktree <path>', 'root of the destination worktree')
        .action((options: { run?: string; worktree?: string }) => guarded('bind', () => {
            const run = bindRun(process.cwd(), runId(options.run), required(options.worktree, '--worktree'));
            registerSession(run);
            emit({ runId: run.runId, generation: run.generation, state: run.state });
        }));

    cycle
        .command('resume')
        .description('continue a run from its bound root')
        .requiredOption('--run <id>', 'run id returned by open')
        .action((options: { run?: string }) => guarded('resume', () => {
            const run = resumeRun(process.cwd(), runId(options.run));
            registerSession(run);
            emit({ runId: run.runId, generation: run.generation, state: run.state });
        }));

    cycle
        .command('observe')
        .description('record one typed fact from stdin as an agent declaration')
        .requiredOption('--run <id>', 'run id returned by open')
        .action((options: { run?: string }) => guarded('observe', async () => {
            const id = runId(options.run);
            emit(observeEvent(process.cwd(), id, await readObservation(stdin())));
        }));

    cycle
        .command('reserve')
        .description('reserve one delegated dispatch (implementation or review) and print its prompt header')
        .requiredOption('--run <id>', 'run id returned by open')
        .requiredOption('--scope <id>', 'slice or task the dispatch is about')
        .option('--kind <kind>', 'implementation | review', 'review')
        .option('--provider <provider>', 'claude-code | codex | cursor (default claude-code)')
        .option('--session <id>', 'host session, thread or conversation that will dispatch (default: CLAUDE_CODE_SESSION_ID)')
        .option('--phase <phase>', 'lifecycle phase of the dispatch (required for reviews)')
        .option('--role <role>', 'reviewer role (reviews only)')
        .option('--lens <lens>', 'review lens')
        .option('--round <n>', 'review round', '1')
        .option('--implementer <ref>', 'parent, or the dispatch id of an observed implementation (repeatable)', collect, [] as string[])
        .option('--plan <path>', 'plan the review is bound to')
        .option('--requested-model <id>', 'model asked for in the dispatch')
        .action((options: ReserveOptions) => guarded('reserve', () => {
            const round = required(options.round, '--round');
            if (!/^[0-9]{1,4}$/.test(round)) throw new AuditError('invalid-event', '--round must be an integer between 0 and 1000');
            const { provider, sessionId } = reservationSession(options);
            const reservation = reserveDispatch(process.cwd(), runId(options.run), {
                kind: required(options.kind, '--kind') as DispatchKind, provider, sessionId, scope: required(options.scope, '--scope'),
                phase: optional(options.phase, '--phase'), role: optional(options.role, '--role'), lens: optional(options.lens, '--lens'), round: Number(round),
                implementers: options.implementer.map((value) => required(value, '--implementer')), planRef: optional(options.plan, '--plan'),
                requestedModel: optional(options.requestedModel, '--requested-model'),
            });
            // Antes de despachar: sin captura el encargo puede hacerse, pero quedará pendiente.
            emit({ ...reservation, capture: captureCapability(provider) });
        }));

    cycle
        .command('verdict')
        .description('read what the controller accredited for one dispatch')
        .requiredOption('--run <id>', 'run id returned by open')
        .requiredOption('--dispatch <id>', 'dispatch id returned by reserve')
        .option('--parent-thread <id>', 'codex: controller thread of the reservation, to collect from the app-server')
        .action((options: { run?: string; dispatch?: string; parentThread?: string }) => guarded('verdict', async () => {
            const id = runId(options.run);
            const dispatch = required(options.dispatch, '--dispatch');
            const parent = optional(options.parentThread, '--parent-thread');
            if (parent !== undefined) return emit(await collectCodexVerdict(process.cwd(), id, dispatch, parent));
            refreshPendingCursor(process.cwd(), id, dispatch);
            emit(consumeVerdict(process.cwd(), id, dispatch));
        }));
}
