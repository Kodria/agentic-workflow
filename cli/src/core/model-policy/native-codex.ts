import { linkStartedActivity, type DispatchLink } from './codex-dispatch-link';
import type { Selection } from './types';
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import os from 'os';
import { programLaunch, programPath, type ProgramHost } from '../program-path';
import { readCodexRolloutSelection } from './native-codex-rollout';
import type { ObservedContext } from '../audit/events';
import { assessReturn, dispatchIdOf, observedContext } from '../evidence/native-verdict';
export { normalizeCodexRolloutSelection } from './native-codex-rollout';

export type CodexCatalogDiscovery = {
    provenance: 'native-catalog';
    selections: Selection[];
    nativeDispatchVerified: false;
    actualModelVerified: false;
};

export type CodexChildThreadObservation = {
    provenance: 'codex-app-server-thread-read';
    parentThreadId: string;
    childThreadId: string;
    turnId: string;
    nativeDispatchVerified: true;
    configuredSelection: Selection;
    acceptedSelectionVerified: boolean;
    childRuntimeVersion?: string;
    observedAt?: string;
    actualModelVerified: false;
    tokenUsage: 'unknown';
};

const nativeChildObservations = new WeakMap<object, string>();
export function isNativeCodexChildObservation(value: unknown): value is CodexChildThreadObservation {
    return !!value && typeof value === 'object' && nativeChildObservations.get(value) === JSON.stringify(value);
}

function record(value: unknown, name: string): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name} must be an object`);
    return value as Record<string, unknown>;
}

function boundedText(value: unknown, name: string): string {
    if (typeof value !== 'string' || value.length === 0 || value.length > 128 || /[\u0000-\u001f\u007f-\u009f]/.test(value)) throw new Error(`${name} is invalid`);
    return value;
}

/** Only call on a result obtained from native `thread/read` with includeTurns.
 * A child with a completed turn proves native child execution and exposes its
 * persisted configuration, but not the accepted per-turn or backend model. */
export function normalizeCodexChildThreadObservation(value: unknown, expectedParentThreadId: string): CodexChildThreadObservation {
    const parent = boundedText(expectedParentThreadId, 'expected parent thread id');
    const response = record(value, 'Codex thread/read response');
    const thread = record(response.thread, 'Codex child thread');
    const childThreadId = boundedText(thread.id, 'Codex child thread id');
    const parentThreadId = boundedText(thread.parentThreadId, 'Codex parent thread id');
    if (parentThreadId !== parent || childThreadId === parent) throw new Error('Codex child parent thread mismatch');
    const model = boundedText(thread.model, 'Codex child configured model');
    const effort = boundedText(thread.reasoningEffort, 'Codex child configured effort');
    if (!Array.isArray(thread.turns) || thread.turns.length === 0 || thread.turns.length > 256) throw new Error('Codex child turns are invalid');
    const completed = thread.turns.find((raw: unknown) => {
        const turn = record(raw, 'Codex child turn');
        boundedText(turn.id, 'Codex child turn id');
        if (!Array.isArray(turn.items) || turn.items.length > 4096) throw new Error('Codex child turn items are invalid');
        if (typeof turn.status !== 'string') throw new Error('Codex child turn status is invalid');
        return turn.status === 'completed';
    });
    if (!completed) throw new Error('Codex child has no completed turn');
    return { provenance: 'codex-app-server-thread-read', parentThreadId, childThreadId, turnId: completed.id,
        nativeDispatchVerified: true, configuredSelection: { selector: { kind: 'model', id: model }, effort: { kind: 'explicit', value: effort } },
        acceptedSelectionVerified: false, actualModelVerified: false, tokenUsage: 'unknown' };
}

/** Normalize only the provider's catalog. This cannot attest dispatch or actual backend identity. */
export function normalizeCodexModelCatalog(value: unknown): CodexCatalogDiscovery {
    const response = record(value, 'Codex model/list response');
    if (!Array.isArray(response.data) || response.data.length > 256) throw new Error('Codex model catalog is invalid');
    const selections: Selection[] = [];
    const modelIds = new Set<string>();
    const selectionKeys = new Set<string>();
    for (const [index, raw] of response.data.entries()) {
        const model = record(raw, `Codex model[${index}]`);
        const catalogId = boundedText(model.id, `Codex model[${index}].id`);
        const slug = boundedText(model.model, `Codex model[${index}].model`);
        if (modelIds.has(catalogId)) throw new Error(`Codex catalog contains duplicate model id ${catalogId}`);
        modelIds.add(catalogId);
        if (typeof model.hidden !== 'boolean') throw new Error(`Codex model[${index}].hidden is invalid`);
        if (!Array.isArray(model.supportedReasoningEfforts) || model.supportedReasoningEfforts.length > 20) throw new Error(`Codex model[${index}] supported efforts are invalid`);
        if (model.hidden) continue;
        for (const [effortIndex, rawEffort] of model.supportedReasoningEfforts.entries()) {
            const option = record(rawEffort, `Codex model[${index}] effort[${effortIndex}]`);
            const effort = boundedText(option.reasoningEffort, `Codex model[${index}] effort[${effortIndex}]`);
            boundedText(option.description, `Codex model[${index}] effort description`);
            const key = `${slug}\0${effort}`;
            if (selectionKeys.has(key)) throw new Error(`Codex catalog contains duplicate selection ${slug}/${effort}`);
            selectionKeys.add(key);
            selections.push({ selector: { kind: 'model', id: slug }, effort: { kind: 'explicit', value: effort } });
        }
    }
    return { provenance: 'native-catalog', selections, nativeDispatchVerified: false, actualModelVerified: false };
}

export type CodexCatalogQuery = { command: string; args: string[]; timeoutMs: number; host?: ProcessHost };

export type CodexChildThreadQuery = CodexCatalogQuery & { parentThreadId: string; childThreadId: string; codexHome?: string };

/** Explicit, read-only native observation of an existing child. It never starts
 * a thread or turn, and only returns the bounded normalized fields. */
export function queryCodexChildThreadObservation(input: CodexChildThreadQuery): Promise<CodexChildThreadObservation> {
    if (!input || typeof input !== 'object' || typeof input.command !== 'string' || input.command.length === 0 || input.command.length > 4096
        || !Array.isArray(input.args) || input.args.length > 16 || input.args.some(arg => typeof arg !== 'string' || arg.length > 65536)
        || !Number.isInteger(input.timeoutMs) || input.timeoutMs < 1 || input.timeoutMs > 30000) throw new Error('Codex child thread query is invalid');
    const parentThreadId = boundedText(input.parentThreadId, 'parent thread id');
    const childThreadId = boundedText(input.childThreadId, 'child thread id');
    if (parentThreadId === childThreadId) throw new Error('Codex child and parent thread ids must differ');
    return new Promise((resolve, reject) => {
        const { child, end } = launcher(input.command, input.args, input.host ?? thisHost(), DIRECT)();
        let settled = false;
        let buffer = '';
        let expectedId = 1;
        const finish = (error?: Error, observed?: CodexChildThreadObservation): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            end();
            if (error) reject(error);
            else { nativeChildObservations.set(observed!, JSON.stringify(observed!)); resolve(observed!); }
        };
        const send = (request: unknown): void => { if (!settled) child.stdin.write(`${JSON.stringify(request)}\n`); };
        const timer = setTimeout(() => finish(new Error('Codex child thread query timed out')), input.timeoutMs);
        child.on('error', () => finish(new Error('Codex app-server could not be started')));
        child.stdin.on('error', () => finish(new Error('Codex app-server input failed')));
        child.on('exit', () => finish(new Error('Codex app-server exited before thread/read response')));
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk: string) => {
            if (settled) return;
            buffer += chunk;
            if (buffer.length > 2 * 1024 * 1024) return finish(new Error('Codex thread/read response exceeds 2 MiB'));
            for (;;) {
                const end = buffer.indexOf('\n');
                if (end < 0 || settled) break;
                const line = buffer.slice(0, end).trim();
                buffer = buffer.slice(end + 1);
                if (!line) continue;
                let message: Record<string, unknown>;
                try { message = record(JSON.parse(line), 'Codex protocol response'); }
                catch { return finish(new Error('Codex protocol returned invalid JSON')); }
                if (message.id === undefined) continue;
                if (message.id !== expectedId) return finish(new Error('Codex protocol response id mismatch'));
                if (message.error !== undefined) return finish(new Error('Codex app-server rejected thread/read request'));
                if (expectedId === 1) {
                    try { record(message.result, 'Codex initialize result'); }
                    catch { return finish(new Error('Codex protocol initialize response is invalid')); }
                    send({ method: 'initialized' });
                    expectedId = 2;
                    send({ id: expectedId, method: 'thread/read', params: { threadId: childThreadId, includeTurns: true } });
                    continue;
                }
                try {
                    const result = normalizeCodexChildThreadObservation(message.result, parentThreadId);
                    if (result.childThreadId !== childThreadId) throw new Error('Codex child thread id mismatch');
                    if (input.codexHome === undefined) { finish(undefined, result); continue; }
                    const response = record(message.result, 'Codex thread/read result');
                    const thread = record(response.thread, 'Codex child thread');
                    if (typeof thread.path !== 'string') throw new Error('Codex child rollout path is unavailable');
                    const turn = readCodexRolloutSelection({ codexHome: input.codexHome, file: thread.path,
                        expected: { parentThreadId, childThreadId, turnId: result.turnId } });
                    if (turn.configuredSelection.selector.id !== result.configuredSelection.selector.id
                        || turn.configuredSelection.effort.kind !== result.configuredSelection.effort.kind
                        || (turn.configuredSelection.effort.kind === 'explicit' && result.configuredSelection.effort.kind === 'explicit'
                            && turn.configuredSelection.effort.value !== result.configuredSelection.effort.value)) throw new Error('Codex child selection changed after the observed turn');
                    finish(undefined, { ...result, configuredSelection: turn.configuredSelection, acceptedSelectionVerified: true, childRuntimeVersion: turn.cliVersion, observedAt: turn.observedAt });
                } catch (error) { finish(error as Error); }
            }
        });
        send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'awm', title: 'AWM native observation', version: '1.0.0' } } });
    });
}

/** A controller thread carries its whole history; a child turn does not. */
const MAX_THREAD_RESPONSE = 32 * 1024 * 1024;

/** How processes are started and ended, and on what machine; injected to exercise another platform. */
export interface ProcessHost extends ProgramHost { platform: NodeJS.Platform; spawn: typeof spawn; execFileSync: typeof execFileSync; }

const thisHost = (): ProcessHost => ({ platform: os.platform(), spawn, execFileSync });

export type CodexDispatchQuery = CodexCatalogQuery & { parentThreadId: string; dispatchId: string; taskName?: string; implementation?: boolean };

export type CodexDispatchReturn =
    /** No single parent-child-turn relation can be established for the dispatch. */
    | { status: 'unlinked' | 'ambiguous' | 'unavailable' }
    /** `text` is the final agent message of the completed reserved turn, never a concatenation. */
    | {
        status: 'pending' | 'interrupted' | 'final'; childThreadId: string; turnId: string | null; text: string | null;
        /** Size and sources of the turn's prompt, and how long the server says the turn took. */
        context: ObservedContext | null; durationMs: number | null;
    };

type Row = Record<string, unknown>;

function turnsOf(thread: Row): Array<Row & { id: string; items: Row[] }> {
    if (!Array.isArray(thread.turns) || thread.turns.length > 4096) throw new Error('Codex thread turns are invalid');
    return thread.turns.map((raw: unknown) => {
        const turn = record(raw, 'Codex turn');
        boundedText(turn.id, 'Codex turn id');
        if (!Array.isArray(turn.items) || turn.items.length > 16384) throw new Error('Codex turn items are invalid');
        return { ...turn, id: turn.id as string, items: turn.items.map((item: unknown) => record(item, 'Codex thread item')) };
    });
}

/** The single child the parent's tool calls handed this dispatch to. */
export function linkCodexDispatch(value: unknown, parentThreadId: string, dispatchId: string, taskName?: string): DispatchLink {
    const thread = record(record(value, 'Codex thread/read response').thread, 'Codex parent thread');
    if (thread.id !== parentThreadId) throw new Error('Codex parent thread id mismatch');
    const turns = turnsOf(thread);
    const items = turns.flatMap(turn => turn.items);
    const assignments = items.filter(item => item.type === 'collabAgentToolCall'
        && (item.tool === 'spawnAgent' || item.tool === 'sendInput')
        && item.status === 'completed' && item.senderThreadId === parentThreadId);
    const legacy = linkLegacyCalls(assignments, parentThreadId, dispatchId);
    const link = linkStartedActivity(thread.path, turns, parentThreadId, dispatchId, legacy, assignments, taskName);
    if (link.status !== 'linked') return link;
    // Check the receiver in both formats, even when the competing header
    // belongs to another reservation and was filtered out of the lookup.
    for (const call of assignments) {
        const other = dispatchIdOf(call.prompt);
        if (other && other !== dispatchId && Array.isArray(call.receiverThreadIds) && call.receiverThreadIds.includes(link.childThreadId)) {
            return { status: 'ambiguous' };
        }
    }
    return link;
}

function linkLegacyCalls(items: Row[], parentThreadId: string, dispatchId: string): DispatchLink {
    const calls = items.filter(item => dispatchIdOf(item.prompt) === dispatchId);
    if (calls.length === 0) return { status: 'unlinked' };
    const receivers = new Set<unknown>();
    for (const call of calls) {
        if (!Array.isArray(call.receiverThreadIds) || call.receiverThreadIds.length !== 1) return { status: 'ambiguous' };
        receivers.add(call.receiverThreadIds[0]);
    }
    if (receivers.size !== 1) return { status: 'ambiguous' };
    const childThreadId = boundedText([...receivers][0], 'Codex child thread id');
    if (childThreadId === parentThreadId) return { status: 'unlinked' };
    return { status: 'linked', childThreadId, spawned: calls.every((call) => call.tool === 'spawnAgent') };
}

/** The exact turn of the child that received the dispatch, and its final answer. */
export function readCodexDispatchTurn(value: unknown, input: { parentThreadId: string; childThreadId: string; dispatchId: string; spawned: boolean; rootTurnId?: string; agentPath?: string; implementation?: boolean }): CodexDispatchReturn {
    const thread = record(record(value, 'Codex thread/read response').thread, 'Codex child thread');
    if (thread.id !== input.childThreadId || thread.parentThreadId !== input.parentThreadId) return { status: 'unlinked' };
    const source = thread.source as { subAgent?: { thread_spawn?: Row } } | undefined;
    const spawnOrigin = source?.subAgent?.thread_spawn;
    if (spawnOrigin?.parent_thread_id !== undefined && spawnOrigin.parent_thread_id !== input.parentThreadId) return { status: 'unlinked' };
    if (input.agentPath || (typeof spawnOrigin?.agent_path === 'string' && /\/awm_[a-f0-9]{32}$/.test(spawnOrigin.agent_path))) {
        if (!input.agentPath || spawnOrigin?.parent_thread_id !== input.parentThreadId || spawnOrigin.agent_path !== input.agentPath) return { status: 'unlinked' };
    }
    const turns = turnsOf(thread);
    // V2 proves the spawn, never a later task on the same child.
    if (input.rootTurnId !== undefined && turns.length > 0) {
        if (turns.length !== 1 && !input.implementation) return { status: 'ambiguous' };
        if (turns[0].rootTurnId !== input.rootTurnId || turns[0].itemsView !== 'full') return { status: 'unlinked' };
    }
    const prompt = (turn: { items: Row[] }): Row | undefined => turn.items.find((item) => item.type === 'userMessage');
    const header = (turn: { items: Row[] }): string | null => {
        const content = prompt(turn)?.content;
        const first = Array.isArray(content) ? content.find((part: Row) => part?.type === 'text') as Row | undefined : undefined;
        return dispatchIdOf(first?.text);
    };
    /** The closing answer of a completed turn, when it can be told apart. */
    const ambiguousAnswer = (turn: { items: Row[] }): boolean => {
        const messages = turn.items.filter(item => item.type === 'agentMessage');
        return messages.slice(0, -1).some(item => item.phase === 'final_answer'
            || (typeof item.text === 'string' && /^AWM-VERDICT\//m.test(item.text)));
    };
    const answer = (turn: { items: Row[] }): string | null => {
        const items = turn.items.filter((item) => item.type !== 'reasoning');
        const last = items.filter((item) => item.type === 'agentMessage').pop();
        // Without a declared phase only the closing item of the turn can be its answer.
        const final = last && (last.phase === 'final_answer' || ((last.phase === null || last.phase === undefined) && items[items.length - 1] === last));
        return final && typeof last.text === 'string' ? last.text : null;
    };
    const asksForContext = (turn: Row & { items: Row[] }): boolean => {
        const text = turn.status === 'completed' ? answer(turn) : null;
        return text !== null && assessReturn(text).issue === 'needs-context';
    };
    // Implementation only identifies the author of the original spawn. Do not
    // consume a later answer as the verdict of that assignment.
    if (input.implementation && input.rootTurnId !== undefined) {
        if (!turns.length || (prompt(turns[0]) && header(turns[0]) !== input.dispatchId)) return { status: 'unlinked' };
        return { status: 'pending', childThreadId: input.childThreadId, turnId: null, text: null, context: null, durationMs: null };
    }
    let matching = turns.filter((turn) => header(turn) === input.dispatchId);
    // A spawned child whose only turn exposes no prompt is still the turn the parent opened.
    if (matching.length === 0 && input.spawned && turns.length === 1 && !prompt(turns[0])) matching = turns;
    const observed = (status: 'pending' | 'interrupted' | 'final', origin: (Row & { id: string; items: Row[] }) | null, text: string | null,
        ran: Row | null): CodexDispatchReturn => {
        const content = origin ? prompt(origin)?.content : undefined;
        const briefing = Array.isArray(content) ? content.filter((part: Row) => part?.type === 'text' && typeof part.text === 'string').map((part: Row) => part.text as string).join('') : '';
        const durationMs = ran && Number.isSafeInteger(ran.durationMs) && (ran.durationMs as number) >= 0 ? ran.durationMs as number : null;
        return { status, childThreadId: input.childThreadId, turnId: origin?.id ?? null, text, context: briefing === '' ? null : observedContext(briefing), durationMs };
    };
    if (matching.length === 0) return turns.length === 0 ? observed('pending', null, null, null) : { status: 'unlinked' };
    // A request for context is not a final: the answer comes in a later turn of the same child.
    const chain = [matching[0]];
    for (const next of turns.slice(turns.indexOf(matching[0]) + 1)) {
        const addressed = header(next);
        if (!asksForContext(chain[chain.length - 1]) || (addressed !== null && addressed !== input.dispatchId)) break;
        chain.push(next);
    }
    if (chain.some(ambiguousAnswer) || matching.some((turn) => !chain.includes(turn))) return { status: 'ambiguous' };
    if (chain.some((turn) => turn.itemsView !== undefined && turn.itemsView !== 'full')) return { status: 'unlinked' };
    // The turn that received the dispatch identifies it; the last one of the exchange answers it.
    const origin = chain[0];
    const turn = chain[chain.length - 1];
    // One turn's duration is not that of the whole exchange.
    const ran = chain.length === 1 ? turn : null;
    if (turn.status === 'interrupted' || turn.status === 'failed') return observed('interrupted', origin, null, ran);
    if (turn.status !== 'completed') return observed('pending', origin, null, ran);
    return observed('final', origin, answer(turn), ran);
}

/** `ownGroup`: on POSIX, end its descendants with it. `stderr`: what becomes of the child's. */
type LaunchMode = { ownGroup: boolean; stderr: 'pipe' | 'ignore' };
const DIRECT: LaunchMode = { ownGroup: false, stderr: 'pipe' };

/**
 * Starts the app-server and knows how to end everything it started. On Windows programLaunch decides what runs
 * (maybe the npm `.cmd` shim through `cmd.exe`), so the whole tree is ended with `taskkill`. The app-server reads
 * threads from its own home and needs no checkout.
 */
function launcher(command: string, args: string[], host: ProcessHost, mode: LaunchMode): () => { child: ChildProcessWithoutNullStreams; end: () => void } {
    const windows = host.platform === 'win32';
    const launch = programLaunch(command, args, host);
    return () => {
        const child = host.spawn(launch.file, launch.args, {
            stdio: ['pipe', 'pipe', mode.stderr], shell: false, windowsHide: true, detached: !windows && mode.ownGroup, ...launch.options,
        }) as ChildProcessWithoutNullStreams;
        const end = (): void => {
            try {
                if (child.pid !== undefined) {
                    if (windows) host.execFileSync(programPath('taskkill', host), ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
                    else if (mode.ownGroup) process.kill(-child.pid, 'SIGKILL');
                }
            } catch { /* already gone */ }
            child.kill();
        };
        return { child, end };
    };
}

/** Read-only: initialize, read the parent, then the one child it names. Never starts a thread or turn. */
export function queryCodexDispatchReturn(input: CodexDispatchQuery): Promise<CodexDispatchReturn> {
    if (!input || typeof input !== 'object' || typeof input.command !== 'string' || input.command.length === 0 || input.command.length > 4096
        || !Array.isArray(input.args) || input.args.length > 16 || input.args.some(arg => typeof arg !== 'string' || arg.length > 65536)
        || !Number.isInteger(input.timeoutMs) || input.timeoutMs < 1 || input.timeoutMs > 30000) throw new Error('Codex dispatch query is invalid');
    const parentThreadId = boundedText(input.parentThreadId, 'parent thread id');
    const dispatchId = boundedText(input.dispatchId, 'dispatch id');
    const launch = launcher(input.command, input.args, input.host ?? thisHost(), { ownGroup: true, stderr: 'ignore' });
    return new Promise((resolve, reject) => {
        const { child, end } = launch();
        let settled = false;
        let chunks: string[] = [];
        let size = 0;
        let expectedId = 1;
        let link: Extract<DispatchLink, { status: 'linked' }> | null = null;
        const finish = (error?: Error, result?: CodexDispatchReturn): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            end();
            if (error) reject(error);
            else resolve(result!);
        };
        const send = (request: unknown): void => { if (!settled) child.stdin.write(`${JSON.stringify(request)}\n`); };
        const readThread = (threadId: string): void => send({ id: ++expectedId, method: 'thread/read', params: { threadId, includeTurns: true } });
        const receive = (line: string): void => {
            const message = record(JSON.parse(line), 'Codex protocol response');
            if (message.id === undefined) return;
            if (message.id !== expectedId) throw new Error('Codex protocol response id mismatch');
            // Only an inaccessible parent is a missing transport. A missing child, malformed
            // response or ambiguous link cannot downgrade a review.
            if (expectedId === 2 && message.error !== undefined) {
                const error = record(message.error, 'Codex parent query error');
                if (error.code === -32600 && typeof error.message === 'string' && /^thread not loaded(?:$|:| )/i.test(error.message)) {
                    return finish(undefined, { status: 'unavailable' });
                }
            }
            if (message.error !== undefined) throw new Error('Codex app-server rejected thread/read request');
            if (expectedId === 1) {
                record(message.result, 'Codex initialize result');
                send({ method: 'initialized' });
                readThread(parentThreadId);
                return;
            }
            if (!link) {
                const found = linkCodexDispatch(message.result, parentThreadId, dispatchId, input.taskName);
                if (found.status !== 'linked') return finish(undefined, { status: found.status });
                link = found;
                readThread(found.childThreadId);
                return;
            }
            finish(undefined, readCodexDispatchTurn(message.result, { parentThreadId, dispatchId, implementation: input.implementation, ...link }));
        };
        const timer = setTimeout(() => finish(new Error('Codex dispatch query timed out')), input.timeoutMs);
        child.on('error', () => finish(new Error('Codex app-server could not be started')));
        child.stdin.on('error', () => finish(new Error('Codex app-server input failed')));
        child.on('close', () => finish(new Error('Codex app-server exited before thread/read response')));
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk: string) => {
            if (settled) return;
            size += chunk.length;
            if (size > MAX_THREAD_RESPONSE) return finish(new Error('Codex thread/read response exceeds 32 MiB'));
            chunks.push(chunk);
            if (!chunk.includes('\n')) return;
            const lines = chunks.join('').split('\n');
            chunks = [lines.pop()!];
            try {
                for (const line of lines) if (!settled && line.trim()) receive(line);
            } catch (error) {
                // A parse error may quote the response: only a static message leaves this function.
                finish(new Error(error instanceof SyntaxError ? 'Codex protocol returned invalid JSON' : (error as Error).message));
            }
        });
        send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'awm', title: 'AWM native observation', version: '1.0.0' } } });
    });
}

/** Explicit no-inference App Server discovery. Never invoked by doctor/preflight. */
export function queryCodexModelCatalog(input: CodexCatalogQuery): Promise<CodexCatalogDiscovery> {
    if (!input || typeof input !== 'object'
        || typeof input.command !== 'string' || input.command.length === 0 || input.command.length > 4096
        || !Array.isArray(input.args) || input.args.length > 16
        || input.args.some(arg => typeof arg !== 'string' || arg.length > 65536)
        || !Number.isInteger(input.timeoutMs) || input.timeoutMs < 1 || input.timeoutMs > 30000) {
        throw new Error('Codex catalog query is invalid');
    }
    return new Promise((resolve, reject) => {
        const { child, end: stop } = launcher(input.command, input.args, input.host ?? thisHost(), DIRECT)();
        let settled = false;
        let buffer = '';
        let nextRequestId = 2;
        let pendingRequestId = 1;
        let pages = 0;
        const models: unknown[] = [];
        const finish = (error?: Error, result?: CodexCatalogDiscovery): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            stop();
            if (error) reject(error);
            else resolve(result!);
        };
        const send = (message: unknown): void => {
            if (settled) return;
            child.stdin.write(`${JSON.stringify(message)}\n`);
        };
        const timer = setTimeout(() => finish(new Error('Codex catalog query timed out')), input.timeoutMs);
        child.on('error', () => finish(new Error('Codex app-server could not be started')));
        child.stdin.on('error', () => finish(new Error('Codex app-server input failed')));
        child.on('exit', () => finish(new Error('Codex app-server exited before catalog response')));
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk: string) => {
            if (settled) return;
            buffer += chunk;
            if (buffer.length > 2 * 1024 * 1024) return finish(new Error('Codex protocol response exceeds 2 MiB'));
            for (;;) {
                const end = buffer.indexOf('\n');
                if (end < 0 || settled) break;
                const line = buffer.slice(0, end).trim();
                buffer = buffer.slice(end + 1);
                if (!line) continue;
                let message: Record<string, unknown>;
                try { message = record(JSON.parse(line), 'Codex protocol response'); }
                catch { return finish(new Error('Codex protocol returned invalid JSON')); }
                if (message.id === undefined) continue; // asynchronous notification
                if (message.id !== pendingRequestId) return finish(new Error('Codex protocol response id mismatch'));
                if (message.error !== undefined) return finish(new Error('Codex app-server rejected catalog request'));
                if (pendingRequestId === 1) {
                    try { record(message.result, 'Codex initialize result'); }
                    catch { return finish(new Error('Codex protocol initialize response is invalid')); }
                    send({ method: 'initialized' });
                    pendingRequestId = nextRequestId++;
                    send({ id: pendingRequestId, method: 'model/list', params: { includeHidden: false, limit: 100 } });
                    continue;
                }
                let page: Record<string, unknown>;
                try { page = record(message.result, 'Codex model/list result'); }
                catch { return finish(new Error('Codex protocol model/list response is invalid')); }
                if (!Array.isArray(page.data)) return finish(new Error('Codex protocol model/list data is invalid'));
                models.push(...page.data);
                pages += 1;
                if (models.length > 256 || pages > 8) return finish(new Error('Codex model catalog exceeds discovery limit'));
                if (page.nextCursor === null || page.nextCursor === undefined) {
                    try { finish(undefined, normalizeCodexModelCatalog({ data: models })); }
                    catch (error) { finish(error as Error); }
                    continue;
                }
                if (typeof page.nextCursor !== 'string' || page.nextCursor.length === 0 || page.nextCursor.length > 1024) return finish(new Error('Codex protocol cursor is invalid'));
                pendingRequestId = nextRequestId++;
                send({ id: pendingRequestId, method: 'model/list', params: { includeHidden: false, limit: 100, cursor: page.nextCursor } });
            }
        });
        send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'awm', title: 'AWM discovery', version: '1.0.0' } } });
    });
}
