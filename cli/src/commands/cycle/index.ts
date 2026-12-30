import { previewPackage, importPackage, MAX_PACKAGE } from '../../core/evidence/external-plan';
// cli/src/commands/cycle/index.ts
//
// `awm cycle open|bind|resume|abandon|observe|reserve|capsule|verdict`. La custodia la decide el checkout desde el
// que se invoca (no hay `--cwd`) y los diagnósticos nunca repiten entrada ni rutas.
import { Command } from 'commander';
import type { Readable } from 'stream';
import { cliVersion } from '../../core/cli-version';
import { collectFlowIndex } from '../../core/orchestrators';
import { openFlowSelection } from '../../core/process/flow-selection';
import { flowExceptions, policyAt } from '../../core/evidence/write-policy';
import { isFlowId, type FlowIndex } from '../../core/process/flow-index';
import { bindRun, observeEvent, openRun, resumeRun, type RunHandle } from '../../core/audit/binding';
import { bindSession } from '../../core/audit/sessions';
import { AuditError, MAX_EVENT_BYTES, isRunId, sha256, type SessionProvider } from '../../core/audit/schema';
import { consumeVerdict, reserveDispatch, type DispatchKind } from '../../core/evidence/dispatch-store';
import { refreshPendingCursor } from '../../core/evidence/cursor-verdict';
import { computeHookStatus } from '../hooks/status';
import { managedReview } from '../../core/evidence/managed-codex';
import { collectCodexVerdict } from '../../core/evidence/codex-verdict';
import { parseJsonNoDuplicate } from '../../core/plan/json';
import { buildCapsule, type CapsuleRequest, type JournalRepair } from '../../core/evidence/capsule';
import { boundRun } from '../../core/evidence/dispatch-record';
import { currentBranch, repoRoot } from '../../core/changes/git';
import { treeFingerprinter } from '../../core/journal/fingerprint';
import { readJournal } from '../../core/journal/store';
import { affectedEvidence } from '../job/reconcile';
import { registerPolicyVerbs, registerSealVerbs } from './quality';
import { assertPair, negotiatePair } from '../../core/evidence/protocol';
import { declareReturn } from './declare';
import { cycleStatus } from '../../core/evidence/phase-state';
import { abandonRun } from '../../core/evidence/abandon';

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

/** El `--run` de un verbo que continúa la ejecución: con la pareja cambiada queda suspendida. */
function continuing(value: string | undefined): string {
    const id = runId(value);
    assertPair(process.cwd(), id);
    return id;
}

function optional(value: string | undefined, flag: string): string | undefined {
    return value === undefined ? undefined : required(value, flag);
}

/** Las reglas de `required` para un flag repetible. */
const collect = (value: string, previous: string[]): string[] => [...previous, value];

interface ReserveOptions {
    managed?: boolean;
    run?: string; kind?: string; provider?: string; session?: string; scope?: string; phase?: string; role?: string; lens?: string; round?: string;
    implementer: string[]; plan?: string; requestedModel?: string;
}

/**
 * The journal side of a correction: the finding's obligation and every obligation whose
 * evidence has to be renewed. A journal verdict is what the controller declared; it only
 * widens what gets examined, and never becomes a provider verdict.
 */
function journalRepair(run: string, verdictId: string): JournalRepair {
    const { root } = boundRun(process.cwd(), run);
    const branch = currentBranch(root);
    const state = branch === null ? null : readJournal(root, branch).state;
    const verdict = state?.verdicts.find((item) => item.id === verdictId);
    const task = state?.tasks.find((item) => item.reviewObligations.some((obligation) => obligation.id === verdict?.obligationId));
    const obligation = task?.reviewObligations.find((item) => item.id === verdict?.obligationId);
    if (!state || !verdict || !task || !obligation || verdict.result === 'pass') {
        throw new AuditError('invalid-event', '--repairs must name an adverse verdict of this journal or a review dispatch of this run');
    }
    // Un árbol por alcance: cada veredicto sobre el mismo se sella sin volver a leerlo.
    const trees = new Map<string, ReturnType<typeof treeFingerprinter>>();
    const affected = affectedEvidence(state, (argv, paths, cwd) => {
        const scope = JSON.stringify([paths, cwd]);
        try {
            const tree = trees.get(scope) ?? treeFingerprinter(root, paths, cwd);
            trees.set(scope, tree);
            return tree(argv).fingerprint;
        } catch { return null; }
    });
    return {
        verdictId, judged: verdict.fingerprint, obligationId: obligation.id, reviewer: obligation.kind === 'spec' ? 'specification' : 'code-quality',
        renew: affected.map((item) => item.obligationId), beyondTask: affected.some((item) => item.taskId !== task.id),
    };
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

    cycle.command('import-plan').description('preview or bind an approved external plan from stdin')
        .option('--preview').option('--run <id>').option('--ref <alias>').option('--digest <sha256>')
        .action((opts: {preview?: boolean; run?: string; ref?: string; digest?: string}) => guarded('import-plan', async () => {
            if (opts.preview && (opts.run || opts.ref || opts.digest)) throw new AuditError('invalid-event', '--preview takes no binding options');
            const binding = opts.preview ? null : {id: continuing(opts.run), alias: required(opts.ref, '--ref'), digest: required(opts.digest, '--digest')};
            const chunks: Buffer[] = [];
            let length = 0;
            for await (const chunk of stdin()) {
                const bytes = Buffer.from(chunk as Buffer);
                length += bytes.length;
                if (length > MAX_PACKAGE) throw new AuditError('limit-exceeded', 'package exceeds 16 MiB');
                chunks.push(bytes);
            }
            let input: unknown;
            try { input = parseJsonNoDuplicate(new TextDecoder('utf8', {fatal:true}).decode(Buffer.concat(chunks))); }
            catch { throw new AuditError('invalid-event', 'expected UTF-8 package JSON with unique keys'); }
            if (!binding) return emit(previewPackage(input));
            const ext = importPackage(process.cwd(), binding.id, binding.alias, binding.digest, input);
            emit({runId: ext.runId, planPath: ext.planPath, alias: ext.alias, bundleDigest: ext.bundleDigest,
                documents: [...ext.documents].map(([name, doc]) => ({path: name, digest: doc.digest}))});
        }));

    registerPolicyVerbs(cycle, { guarded, required, emit });
    registerSealVerbs(cycle, { guarded, required, emit });

    cycle
        .command('open')
        .description('reserve a run in this repository and freeze the expectations of a flow')
        .requiredOption('--flow <id>', 'flow declared by the installed skills')
        .option('--base <ref>', 'delivery base: QA reviews from its merge base with HEAD (default: the one `change new` resolves)')
        .action((options: { flow?: string; base?: string }) => guarded('open', () => {
            const flowId = required(options.flow, '--flow');
            if (!isFlowId(flowId)) throw new AuditError('invalid-event', '--flow must be a lowercase slug');
            const index = collectFlowIndex();
            // Solo la política confirmada y aprobada relaja un paso.
            const root = repoRoot(process.cwd());
            const flow = openFlowSelection(index, flowId, { exceptions: root === null ? [] : flowExceptions(policyAt(root, 'HEAD')) });
            // Antes del primer despacho: la pareja que negoció el protocolo rige hasta el cierre.
            const pair = negotiatePair();
            const baseRef = optional(options.base, '--base');
            const run = openRun(process.cwd(), {
                flow, cliVersion: cliVersion(), indexDigest: indexDigest(index), ...(pair ? { pair } : {}), ...(baseRef === undefined ? {} : { baseRef }),
            });
            registerSession(run);
            emit({ runId: run.runId, generation: run.generation, state: run.state, protocol: pair?.protocol ?? null, flow: { id: flowId, state: flow.state, ...(flow.reason ? { reason: flow.reason } : {}) } });
        }));

    cycle
        .command('bind')
        .description('transfer custody once to a worktree of this repository (or to this checkout)')
        .requiredOption('--run <id>', 'run id returned by open')
        .requiredOption('--worktree <path>', 'root of the destination worktree')
        .action((options: { run?: string; worktree?: string }) => guarded('bind', () => {
            const run = bindRun(process.cwd(), continuing(options.run), required(options.worktree, '--worktree'));
            registerSession(run);
            emit({ runId: run.runId, generation: run.generation, state: run.state });
        }));

    cycle
        .command('resume')
        .description('continue a run from its bound root')
        .requiredOption('--run <id>', 'run id returned by open')
        .option('--status-only', 'read progress without resuming or registering this session')
        .action((options: { run?: string; statusOnly?: boolean }) => guarded('resume', () => {
            const id = continuing(options.run);
            if (options.statusOnly) return emit(cycleStatus(process.cwd(), id));
            const run = resumeRun(process.cwd(), id);
            registerSession(run);
            emit({ runId: run.runId, generation: run.generation, state: run.state });
        }));

    cycle
        .command('abandon')
        .description('drop a run for good: an unsealed one from its checkout, or one whose checkout is gone; it certifies nothing')
        .requiredOption('--run <id>', 'run id returned by open')
        .requiredOption('--reason <text>', 'why it is dropped (one line)')
        .option('--checkout-lost', 'administrative recovery of a run whose checkout no longer exists; the only way out for a sealed one')
        .action((options: { run?: string; reason?: string; checkoutLost?: boolean }) => guarded('abandon', () => {
            // Sin `continuing`: una ejecución suspendida por su pareja también se puede soltar.
            emit(abandonRun(process.cwd(), runId(options.run), required(options.reason, '--reason'), { checkoutLost: options.checkoutLost === true }));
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
        .option('--managed', 'reserve a single direct Codex review via cycle review')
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
            const reservation = reserveDispatch(process.cwd(), continuing(options.run), {
                managed: options.managed, kind: required(options.kind, '--kind') as DispatchKind, provider, sessionId, scope: required(options.scope, '--scope'),
                phase: optional(options.phase, '--phase'), role: optional(options.role, '--role'), lens: optional(options.lens, '--lens'), round: Number(round),
                implementers: options.implementer.map((value) => required(value, '--implementer')), planRef: optional(options.plan, '--plan'),
                requestedModel: optional(options.requestedModel, '--requested-model'),
            });
            // Antes de despachar: sin captura el encargo puede hacerse, pero quedará pendiente.
            emit({ ...reservation, capture: options.managed ? 'managed' : captureCapability(provider) });
        }));

    cycle
        .command('capsule')
        .description('print the ephemeral Evidence Capsule v1 of one role for the current candidate')
        .requiredOption('--run <id>', 'run id returned by open')
        .requiredOption('--role <role>', 'implementer | specification | code-quality | fidelity | quality-lens | design-fidelity')
        .option('--slice <id>', 'slice the capsule is about')
        .option('--branch', 'branch-level scope (integration and QA)')
        .option('--plan <path>', 'verified plan (default: the plan bound to the run)')
        .option('--base <sha>', 'commit the diff starts from (default: base of the run)')
        .option('--lens <lens>', 'review lens')
        .option('--dispatch <id>', 'reservation this capsule accompanies')
        .option('--report <path>', 'implementer report (specification only)')
        .option('--design <path>', 'design artifact (repeatable)', collect, [] as string[])
        .option('--context <id>', 'selective CTX card that applies, or none (repeatable)', collect, [] as string[])
        .option('--retrieve <ref>', 'id or path a NEEDS_CONTEXT asked for; all of them in one call (repeatable)', collect, [] as string[])
        .option('--repairs <id>', 'review dispatch, or adverse journal verdict, that a correction answers')
        .action((options: CapsuleRequest & { run?: string }) => guarded('capsule', () => {
            const id = continuing(options.run);
            const repairs = optional(options.repairs, '--repairs');
            const journal = repairs?.startsWith('verd-') ? journalRepair(id, repairs) : undefined;
            emit(buildCapsule(process.cwd(), id, {
                ...options, role: required(options.role, '--role'), repairs: journal ? undefined : repairs, journal,
                slice: optional(options.slice, '--slice'), plan: optional(options.plan, '--plan'), base: optional(options.base, '--base'),
                lens: optional(options.lens, '--lens'), dispatch: optional(options.dispatch, '--dispatch'), report: optional(options.report, '--report'),
            }));
        }));

    cycle
        .command('review')
        .description('launch one read-only Codex reviewer for a managed reservation')
        .requiredOption('--run <id>', 'run id returned by open')
        .requiredOption('--dispatch <id>', 'managed review reservation')
        .requiredOption('--parent-thread <id>', 'controller thread that made the reservation')
        .action((options: { run?: string; dispatch?: string; parentThread?: string }) => guarded('review', async () => {
            const result = await managedReview(process.cwd(), continuing(options.run), required(options.dispatch, '--dispatch'),
                required(options.parentThread, '--parent-thread'));
            emit(result);
            if (!result.acceptedAsVerdict || result.result !== 'clean') process.exitCode = 1;
        }));

    cycle
        .command('verdict')
        .description('read what the controller accredited for one dispatch')
        .requiredOption('--run <id>', 'run id returned by open')
        .requiredOption('--dispatch <id>', 'dispatch id returned by reserve')
        .option('--parent-thread <id>', 'codex: controller thread of the reservation, to collect from the app-server')
        .option('--declare <child-id>', 'report the actual child return on stdin only when native capture is unavailable')
        .option('--session <id>', 'controller session for --declare (required for Cursor)')
        .action((options: { run?: string; dispatch?: string; parentThread?: string; declare?: string; session?: string }) => guarded('verdict', async () => {
            const id = continuing(options.run);
            const dispatch = required(options.dispatch, '--dispatch');
            const parent = optional(options.parentThread, '--parent-thread');
            if (options.declare !== undefined) {
                if (parent !== undefined) throw new AuditError('invalid-event', '--declare cannot be combined with --parent-thread');
                return emit(await declareReturn(process.cwd(), id, dispatch, required(options.declare, '--declare'), options.session, stdin));
            }
            if (parent !== undefined) return emit(await collectCodexVerdict(process.cwd(), id, dispatch, parent));
            refreshPendingCursor(process.cwd(), id, dispatch);
            emit(consumeVerdict(process.cwd(), id, dispatch));
        }));
}
