// cli/src/commands/cycle/index.ts
//
// `awm cycle open|bind|resume|observe`. La custodia la decide el checkout desde el
// que se invoca (no hay `--cwd`) y los diagnósticos nunca repiten entrada ni rutas.
import { Command } from 'commander';
import type { Readable } from 'stream';
import { cliVersion } from '../../core/cli-version';
import { collectFlowIndex } from '../../core/orchestrators';
import { openFlowSelection } from '../../core/process/flow-selection';
import { isFlowId, type FlowIndex } from '../../core/process/flow-index';
import { bindRun, observeEvent, openRun, resumeRun, type RunHandle } from '../../core/audit/binding';
import { bindSession } from '../../core/audit/sessions';
import { AuditError, MAX_EVENT_BYTES, isRunId, sha256 } from '../../core/audit/schema';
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
}
