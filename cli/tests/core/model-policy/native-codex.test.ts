import fs from 'fs';
import os from 'os';
import path from 'path';
import { collectCodexVerdict } from '../../../src/core/evidence/codex-verdict';
import { sealCycle } from '../../../src/core/evidence/approval';
import { readRun } from '../../../src/core/audit/read';
import { block, implementationArgs, makeNativeRepo, receiptsAt, reserve, reviewArgs, runCli, verdictOf, writtenState, type NativeRepo, type Reserved } from '../../helpers/native-fixture';
import { normalizeCodexChildThreadObservation, normalizeCodexModelCatalog, normalizeCodexRolloutSelection, queryCodexChildThreadObservation, queryCodexDispatchReturn, queryCodexModelCatalog, type ProcessHost } from '../../../src/core/model-policy/native-codex';
import { EventEmitter } from 'events';
import { posixOnly } from '../../helpers/platform';

describe('Codex native model discovery', () => {
    const response = () => ({
        data: [
            { id: 'gpt-6-sol', model: 'gpt-6-sol', hidden: false, isDefault: true,
                defaultReasoningEffort: 'medium', supportedReasoningEfforts: [
                    { reasoningEffort: 'medium', description: 'balanced' },
                    { reasoningEffort: 'high', description: 'deep' },
                ] },
        ], nextCursor: null,
    });

    it('normalizes catalog selections without certifying dispatch or actual model identity', () => {
        expect(normalizeCodexModelCatalog(response())).toEqual({
            provenance: 'native-catalog',
            selections: [
                { selector: { kind: 'model', id: 'gpt-6-sol' }, effort: { kind: 'explicit', value: 'medium' } },
                { selector: { kind: 'model', id: 'gpt-6-sol' }, effort: { kind: 'explicit', value: 'high' } },
            ],
            nativeDispatchVerified: false,
            actualModelVerified: false,
        });
    });

    it('rejects malformed and duplicate native catalog data instead of inventing selections', () => {
        expect(() => normalizeCodexModelCatalog({ data: [{ ...response().data[0], model: '' }] })).toThrow(/model/i);
        expect(() => normalizeCodexModelCatalog({ data: [response().data[0], response().data[0]] })).toThrow(/duplicate/i);
        expect(() => normalizeCodexModelCatalog({ data: [
            { ...response().data[0], supportedReasoningEfforts: [{ reasoningEffort: 'medium' }] },
        ] })).toThrow(/effort/i);
    });

    it('reads the native model/list protocol without starting a model turn', async () => {
        const server = `
const readline = require('readline');
const input = readline.createInterface({ input: process.stdin });
input.on('line', line => {
  const request = JSON.parse(line);
  if (request.method === 'initialize') process.stdout.write(JSON.stringify({ id: request.id, result: { userAgent: 'fake' } }) + '\\n');
  if (request.method === 'model/list') process.stdout.write(JSON.stringify({ id: request.id, result: ${JSON.stringify(response())} }) + '\\n');
});`;
        const result = await queryCodexModelCatalog({ command: process.execPath, args: ['-e', server], timeoutMs: 5000 });
        expect(result.selections).toHaveLength(2);
        expect(result.nativeDispatchVerified).toBe(false);
    });

    it('fails closed on an invalid native response', async () => {
        const server = `process.stdin.on('data', () => process.stdout.write('not-json\\n'));`;
        await expect(queryCodexModelCatalog({ command: process.execPath, args: ['-e', server], timeoutMs: 5000 })).rejects.toThrow(/protocol|JSON/i);
    });

    it('separates real child dispatch from configured selection and backend identity', () => {
        const child = { thread: { id: 'child-1', parentThreadId: 'parent-1', model: 'gpt-6-sol', reasoningEffort: 'low', turns: [{ id: 'turn-1', status: 'completed', items: [] }] } };
        expect(normalizeCodexChildThreadObservation(child, 'parent-1')).toEqual({
            provenance: 'codex-app-server-thread-read', parentThreadId: 'parent-1', childThreadId: 'child-1', turnId: 'turn-1',
            nativeDispatchVerified: true, configuredSelection: { selector: { kind: 'model', id: 'gpt-6-sol' }, effort: { kind: 'explicit', value: 'low' } },
            acceptedSelectionVerified: false, actualModelVerified: false, tokenUsage: 'unknown',
        });
    });

    it('rejects a parent mismatch and refuses to promote a child with no turn', () => {
        const child = { thread: { id: 'child-1', parentThreadId: 'parent-1', model: 'gpt-6-sol', reasoningEffort: 'low', turns: [{ id: 'turn-1', status: 'completed', items: [] }] } };
        expect(() => normalizeCodexChildThreadObservation(child, 'parent-2')).toThrow(/parent/i);
        expect(() => normalizeCodexChildThreadObservation({ thread: { ...child.thread, turns: [] } }, 'parent-1')).toThrow(/turn/i);
        expect(() => normalizeCodexChildThreadObservation({ thread: { ...child.thread, model: null } }, 'parent-1')).toThrow(/model/i);
    });

    it('reads an actual child thread through native thread/read without sending a turn', async () => {
        const observed = { thread: { id: 'child-1', parentThreadId: 'parent-1', model: 'gpt-6-sol', reasoningEffort: 'low', turns: [{ id: 'turn-1', status: 'completed', items: [] }] } };
        const server = `
const readline = require('readline');
const input = readline.createInterface({ input: process.stdin });
input.on('line', line => {
  const request = JSON.parse(line);
  if (request.method === 'initialize') process.stdout.write(JSON.stringify({ id: request.id, result: { userAgent: 'fake' } }) + '\\n');
  if (request.method === 'thread/read') {
    if (request.params.threadId !== 'child-1' || request.params.includeTurns !== true) process.exit(13);
    process.stdout.write(JSON.stringify({ id: request.id, result: ${JSON.stringify(observed)} }) + '\\n');
  }
  if (request.method === 'turn/start' || request.method === 'thread/start') process.exit(14);
});`;
        const result = await queryCodexChildThreadObservation({ command: process.execPath, args: ['-e', server], timeoutMs: 5000, parentThreadId: 'parent-1', childThreadId: 'child-1' });
        expect(result).toMatchObject({ nativeDispatchVerified: true, acceptedSelectionVerified: false, actualModelVerified: false, configuredSelection: { selector: { id: 'gpt-6-sol' } } });
    });

    it('binds an immutable turn context to the observed child, parent and turn', () => {
        const events = [
            { type: 'session_meta', payload: { id: 'child-1', source: { subagent: { thread_spawn: { parent_thread_id: 'parent-1' } } }, cli_version: '0.156.1' } },
            { timestamp: '2026-09-23T20:00:00.000Z', type: 'turn_context', payload: { turn_id: 'turn-1', model: 'gpt-6-luna', effort: 'high' } },
        ];
        expect(normalizeCodexRolloutSelection(events, { parentThreadId: 'parent-1', childThreadId: 'child-1', turnId: 'turn-1' })).toEqual({
            provenance: 'codex-rollout-turn-context', cliVersion: '0.156.1', observedAt: '2026-09-23T20:00:00.000Z',
            configuredSelection: { selector: { kind: 'model', id: 'gpt-6-luna' }, effort: { kind: 'explicit', value: 'high' } },
            actualModelVerified: false,
        });
    });

    it('rejects unrelated parent, child and turn contexts', () => {
        const events = [
            { type: 'session_meta', payload: { id: 'child-1', source: { subagent: { thread_spawn: { parent_thread_id: 'parent-1' } } }, cli_version: '0.156.1' } },
            { timestamp: '2026-09-23T20:00:00.000Z', type: 'turn_context', payload: { turn_id: 'turn-1', model: 'gpt-6-luna', effort: 'high' } },
        ];
        expect(() => normalizeCodexRolloutSelection(events, { parentThreadId: 'other', childThreadId: 'child-1', turnId: 'turn-1' })).toThrow(/parent/i);
        expect(() => normalizeCodexRolloutSelection(events, { parentThreadId: 'parent-1', childThreadId: 'other', turnId: 'turn-1' })).toThrow(/child/i);
        expect(() => normalizeCodexRolloutSelection(events, { parentThreadId: 'parent-1', childThreadId: 'child-1', turnId: 'other' })).toThrow(/turn/i);
        expect(() => normalizeCodexRolloutSelection([...events, events[1]], { parentThreadId: 'parent-1', childThreadId: 'child-1', turnId: 'turn-1' })).toThrow(/duplicate/i);
        expect(() => normalizeCodexRolloutSelection([{ ...events[0] }, { ...events[1], timestamp: undefined }], { parentThreadId: 'parent-1', childThreadId: 'child-1', turnId: 'turn-1' })).toThrow(/timestamp/i);
    });

    it('attests the configured selection at the completed native turn only with matching rollout provenance', async () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-codex-observe-'));
        const file = path.join(home, 'sessions', 'rollout.jsonl');
        fs.mkdirSync(path.dirname(file));
        fs.writeFileSync(file, [
            { type: 'session_meta', payload: { id: 'child-1', source: { subagent: { thread_spawn: { parent_thread_id: 'parent-1' } } }, cli_version: '0.156.1' } },
            { timestamp: '2026-09-23T20:00:00.000Z', type: 'turn_context', payload: { turn_id: 'turn-1', model: 'gpt-6-luna', effort: 'high' } },
        ].map(value => JSON.stringify(value)).join('\n'));
        const observed = { thread: { id: 'child-1', parentThreadId: 'parent-1', model: 'gpt-6-luna', reasoningEffort: 'high', path: file, turns: [{ id: 'turn-1', status: 'completed', items: [] }] } };
        const server = `
const readline = require('readline');
const input = readline.createInterface({ input: process.stdin });
input.on('line', line => {
  const request = JSON.parse(line);
  if (request.method === 'initialize') process.stdout.write(JSON.stringify({ id: request.id, result: {} }) + '\\n');
  if (request.method === 'thread/read') process.stdout.write(JSON.stringify({ id: request.id, result: ${JSON.stringify(observed)} }) + '\\n');
});`;
        try {
            const result = await queryCodexChildThreadObservation({ command: process.execPath, args: ['-e', server], timeoutMs: 5000, parentThreadId: 'parent-1', childThreadId: 'child-1', codexHome: home });
            expect(result).toMatchObject({ acceptedSelectionVerified: true, childRuntimeVersion: '0.156.1', configuredSelection: { selector: { id: 'gpt-6-luna' }, effort: { value: 'high' } }, actualModelVerified: false });
        } finally { fs.rmSync(home, { recursive: true, force: true }); }
    });
});

describe('Codex verdict collection from App Server threads (design 3.2)', () => {
    const PARENT = 'thread-controller-1';
    let repo: NativeRepo;
    beforeEach(() => { repo = makeNativeRepo(); });
    afterEach(() => repo.cleanup());

    const userItem = (text: string) => ({ type: 'userMessage', id: 'u', content: [{ type: 'text', text }] });
    const agentItem = (text: string, phase: string | null = 'final_answer') => ({ type: 'agentMessage', id: 'a', text, phase });
    const turn = (id: string, items: unknown[], status = 'completed') => ({ id, status, itemsView: 'full', items });
    const spawned = (header: string, receivers: string[], extra: Record<string, unknown> = {}) => ({
        type: 'collabAgentToolCall', id: 'c', tool: 'spawnAgent', status: 'completed', senderThreadId: PARENT, receiverThreadIds: receivers, prompt: `${header}\nReview the slice.`, ...extra,
    });
    const thread = (id: string, parentThreadId: string | null, turns: unknown[]) => ({ thread: { id, parentThreadId, turns } });
    const parentWith = (...items: unknown[]) => thread(PARENT, null, [turn('p1', items, 'inProgress')]);
    const childWith = (reserved: Reserved, items: unknown[] = [agentItem(block(reserved.dispatchId))], status = 'completed', id = 'child-1') =>
        thread(id, PARENT, [turn('t1', [userItem(`${reserved.header}\nReview.`), ...items], status)]);

    /** A fake app-server that only answers initialize and thread/read. */
    const serverScript = (threads: Record<string, unknown>) => `
const threads = ${JSON.stringify(threads)};
require('readline').createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  const reply = body => process.stdout.write(JSON.stringify({ id: request.id, ...body }) + '\\n');
  if (request.method === 'initialize') return reply({ result: { userAgent: 'fake' } });
  if (request.method === 'initialized') return;
  if (request.method !== 'thread/read' || request.params.includeTurns !== true) process.exit(14);
  const found = threads[request.params.threadId];
  reply(found ? { result: found } : { error: { code: -1, message: 'unknown thread' } });
});`;
    const fake = (threads: Record<string, unknown>) => ({ command: process.execPath, args: ['-e', serverScript(threads)], timeoutMs: 10000 });

    const review = (implementer = 'parent') => reserve(repo.root, repo.runId, 'codex', PARENT, reviewArgs(implementer));
    const collect = (reserved: Reserved, parent: unknown, child?: unknown, parentThreadId = PARENT) =>
        collectCodexVerdict(repo.root, repo.runId, reserved.dispatchId, parentThreadId,
            fake({ [PARENT]: parent, ...(child ? { [(child as { thread: { id: string } }).thread.id]: child, 'child-1': child } : {}) }));

    test.each(['codex-turn-pending', 'codex-link-ambiguous', 'codex-link-missing'])('losing the channel preserves %s until native recollection', async reason => {
        const r = review();
        const parent = parentWith(spawned(r.header, ['child-1']));
        const first = reason === 'codex-link-missing'
            ? await collect(r, parent, thread('child-1', 'wrong-parent', childWith(r).thread.turns))
            : reason === 'codex-turn-pending'
            ? await collect(r, parent, childWith(r, [], 'inProgress'))
            : await collect(r, parentWith(spawned(r.header, ['child-1']), spawned(r.header, ['child-2'], { id: 'other' })));
        expect(first.reason).toBe(reason);
        const missing = { ...fake({}), args: ['-e', serverScript({}).replace("code: -1, message: 'unknown thread'", "code: -32600, message: 'thread not loaded: parent'")] };
        expect(await collectCodexVerdict(repo.root, repo.runId, r.dispatchId, PARENT, missing))
            .toMatchObject({ reason, acceptedAsVerdict: false });
        expect((await collect(r, parent, childWith(r))).status).toBe('accredited');
    });

    test('a corrupted missing-channel response cannot authorize a later declaration', async () => {
        const r = review();
        const lost = serverScript({}).replace("code: -1, message: 'unknown thread'", "code: -32600, message: 'thread not loaded'");
        const read = (script: string) => collectCodexVerdict(repo.root, repo.runId, r.dispatchId, PARENT,
            { command: process.execPath, args: ['-e', script], timeoutMs: 10000 });
        const broken = lost.replace("JSON.stringify({ id: request.id, ...body })", "JSON.stringify({ id: request.id, ...body }) + (request.id === 2 ? String.fromCharCode(11) : '')");
        await expect(read(broken)).rejects.toMatchObject({ code: 'io', message: expect.stringContaining('codex-read-incomplete') });
        expect(await read(lost)).toMatchObject({ reason: 'codex-read-incomplete', acceptedAsVerdict: false });
        expect(receiptsAt(repo.root, repo.runId)).toEqual([]);
    });

    test('only a missing parent channel permits a declared return, never an unreadable child', async () => {
        const r = review();
        const offline = (threads: Record<string, unknown>) => ({
            ...fake(threads),
            args: ['-e', serverScript(threads).replace("code: -1, message: 'unknown thread'", "code: -32600, message: 'thread not loaded: parent'")],
        });
        const read = (threads: Record<string, unknown>) =>
            collectCodexVerdict(repo.root, repo.runId, r.dispatchId, PARENT, offline(threads));
        expect(await read({})).toMatchObject({ reason: 'native-capture-unavailable', acceptedAsVerdict: false });
        await expect(read({ [PARENT]: parentWith(spawned(r.header, ['child-1'])) })).rejects.toThrow(/could not be read/);
        expect(receiptsAt(repo.root, repo.runId)).toEqual([]);
        expect((await read({})).reason).not.toBe('native-capture-unavailable');
        expect((await collect(r, parentWith(spawned(r.header, ['child-1'])), childWith(r))).status).toBe('accredited');
    });

    describe('multi_agent_v2 (#260)', () => {
        let file: string;
        const original = process.env.CODEX_HOME;
        const selectHome = () => {
            process.env.CODEX_HOME = path.join(repo.home, 'codex');
            file = path.join(process.env.CODEX_HOME, 'sessions', 'parent.jsonl');
            fs.mkdirSync(path.dirname(file), { recursive: true });
        };
        beforeEach(selectHome);
        afterEach(() => {
            if (original === undefined) delete process.env.CODEX_HOME;
            else process.env.CODEX_HOME = original;
        });
        const start = (agentThreadId = 'child-1', id = 'call1') => ({ type: 'subAgentActivity', kind: 'started', agentThreadId, id });
        const call = (header: string, id = 'call1', turnId = 'p1') => ({
            type: 'response_item', metadata: { client_authored: false }, payload: {
                type: 'function_call', namespace: 'collaboration', name: 'spawn_agent', call_id: id,
                arguments: JSON.stringify({ message: header + '\nPRIVATE-BRIEF', task_name: 'review' }),
                internal_chat_message_metadata_passthrough: { turn_id: turnId },
            },
        });
        const parent = (events: unknown[], items: unknown[] = [start()], session = PARENT) => {
            const rows = [{ type: 'session_meta', payload: { id: session } }, ...events];
            fs.writeFileSync(file, rows.map((e) => JSON.stringify(e)).join('\n') + '\n');
            return { thread: { ...parentWith(...items).thread, path: file } };
        };
        const child = (r: Reserved, id = 'child-1', status = 'completed', rootTurnId = 'p1') =>
            thread(id, PARENT, [{ ...turn('t1', [agentItem(block(r.dispatchId))], status), rootTurnId }]);

        // Generate the history in the server, never in argv or the Jest worker.
        function padded(threads: Record<string, unknown>, mib: number) {
            const script = serverScript(threads).replace("process.stdout.write(JSON.stringify({ id: request.id, ...body }) + '\\n')", `{
                const [head, tail] = JSON.stringify({ id: request.id, ...body }).split('HISTORY_HERE');
                process.stdout.write(head);
                if (tail !== undefined) {
                    const part = 'x'.repeat(65536);
                    for (let n = 0; n < ${mib} * 16; n++) process.stdout.write(part);
                    process.stdout.write(tail);
                }
                process.stdout.write('\\n');
            }`);
            expect(script).toContain("split('HISTORY_HERE')");
            return { command: process.execPath, args: ['-e', script], timeoutMs: 30000 };
        }

        test.each([1, 64, 128])('reads the original V2 verdict across a %i MiB parent', async mib => {
            const r = review() as Reserved & { taskName: string };
            const agentPath = '/root/' + r.taskName;
            const history = { type: 'agentMessage', text: 'HISTORY_HERE' };
            const c = child(r);
            Object.assign(c.thread, { source: { subAgent: { thread_spawn: { parent_thread_id: PARENT, agent_path: agentPath } } } });
            const server = padded({ [PARENT]: parentWith(history, { ...start(), agentPath }), 'child-1': c }, mib);
            expect(await collectCodexVerdict(repo.root, repo.runId, r.dispatchId, PARENT, server))
                .toMatchObject({ status: 'accredited', assurance: 'local-bound', result: 'clean' });
        }, 45000);

        it('rejects a competing assignment beyond the old cap instead of trusting the prefix', async () => {
            const r = review();
            const server = padded({ [PARENT]: parentWith(spawned(r.header, ['child-1']),
                { type: 'commandExecution', aggregatedOutput: 'HISTORY_HERE' }, spawned(r.header, ['child-2'])),
            'child-1': childWith(r) }, 33);
            expect(await collectCodexVerdict(repo.root, repo.runId, r.dispatchId, PARENT, server))
                .toMatchObject({ reason: 'codex-link-ambiguous', acceptedAsVerdict: false });
            expect(receiptsAt(repo.root, repo.runId)).toEqual([]);
        });

        it('streams child tool output and preserves the complete verdict including contradictory text', async () => {
            const r = review();
            const server = padded({ [PARENT]: parentWith(spawned(r.header, ['child-1'])),
                'child-1': childWith(r, [{ type: 'commandExecution', aggregatedOutput: 'HISTORY_HERE' },
                    agentItem('verdict: issues\n' + block(r.dispatchId))]) }, 34);
            expect(await collectCodexVerdict(repo.root, repo.runId, r.dispatchId, PARENT, server))
                .toMatchObject({ reason: 'contradiction', acceptedAsVerdict: false });
            expect(receiptsAt(repo.root, repo.runId)).toEqual([]);
        });

        it('keeps a resource refusal distinct from a missing channel and permits native retry', async () => {
            const r = review();
            const p = parentWith(spawned(r.header, ['child-1']));
            const server = padded({ [PARENT]: p, 'child-1': childWith(r, [agentItem('HISTORY_HERE')]) }, 9);
            const attempt = (query: typeof server) => collectCodexVerdict(repo.root, repo.runId, r.dispatchId, PARENT, query);
            await expect(attempt(server)).rejects.toMatchObject({ code: 'limit-exceeded', message: expect.stringContaining('codex-read-limit') });
            expect(receiptsAt(repo.root, repo.runId)).toEqual([]);
            const lost = serverScript({}).replace("code: -1, message: 'unknown thread'", "code: -32600, message: 'thread not loaded'");
            expect(await attempt({ ...server, args: ['-e', lost] })).toMatchObject({ reason: 'codex-read-limit', acceptedAsVerdict: false });
            expect((await collect(r, p, childWith(r))).status).toBe('accredited');
        });

        it('binds encrypted tasks without a readable rollout only through both native threads and the independent verdict ID', async () => {
            const r = review() as Reserved & { taskName: string };
            expect(r.taskName).toMatch(/^awm_[a-f0-9]{32}$/);
            expect(r.taskName).not.toContain(r.dispatchId.replace(/-/g, ''));
            const agentPath = '/root/' + r.taskName;
            const item = { ...start(), agentPath };
            const c = (path = agentPath, owner = PARENT, reservation = r) => {
                const response = child(reservation);
                Object.assign(response.thread, { source: { subAgent: { thread_spawn: { parent_thread_id: owner, agent_path: path } } } });
                return response;
            };
            const p = parent([call('encrypted')], [item]);
            fs.truncateSync(file, 17 * 1024 * 1024);
            const attempt = (a: unknown, b: unknown) => collect(r, a, b);
            for (const [a, b] of [
                [p, child(r)], [p, c('/root/other')], [p, c(agentPath, 'wrong')],
                [parentWith({ ...item, agentPath: '/root/unrelated' }), c()],
                [parentWith(item, { ...item, id: 'extra', agentThreadId: 'other' }), c()],
                [parentWith(item, start('child-1', 'extra')), c()],
                [parentWith(item, start('another')), c()],
                [parentWith(item, spawned(r.header, ['other'])), c()],
                [parentWith({ ...item, agentThreadId: PARENT }), c()],
                [thread(PARENT, null, [{ ...turn('p1', [item]), itemsView: 'summary' }]), c()],
            ]) expect((await attempt(a, b)).acceptedAsVerdict).toBe(false);
            expect(receiptsAt(repo.root, repo.runId)).toEqual([]);
            const contradictory = c();
            Object.assign(contradictory.thread.turns[0] as object, { items: [
                agentItem('AWM-VERDICT/1 ' + JSON.stringify({ dispatchId: r.dispatchId, result: 'changes-requested', findingIds: ['issue'] })),
                agentItem(block(r.dispatchId)),
            ] });
            expect(await attempt(p, contradictory)).toMatchObject({ acceptedAsVerdict: false, reason: 'codex-link-ambiguous' });
            expect((await attempt(p, c())).acceptedAsVerdict).toBe(true);
            const other = review() as typeof r;
            const otherPath = '/root/' + other.taskName;
            expect(await collect(other, parentWith({ ...item, agentPath: otherPath, agentThreadId: 'child-2' }),
                { thread: { ...c(otherPath).thread, id: 'child-2' } })).toMatchObject({ acceptedAsVerdict: false, reason: 'foreign-dispatch' });
        }, 30000);

        it('joins only the reserved call to its started activity and reads a promptless child once complete', async () => {
            const r = review();
            const p = parent([call('Other', 'call2'), call(r.header)], [
                start('decoy', 'call2'), start(), { ...start(), kind: 'completed', id: 'done' },
                spawned('', ['decoy'], { tool: 'wait', prompt: null }),
            ]);
            expect(await collect(r, p, child(r, 'child-1', 'inProgress'))).toMatchObject({
                status: 'reserved', acceptedAsVerdict: false, reason: 'codex-turn-pending', next: expect.any(String),
            });
            expect(receiptsAt(repo.root, repo.runId)).toEqual([]);
            expect(await collect(r, p, child(r))).toMatchObject({ status: 'accredited', result: 'clean' });
            expect(writtenState(repo.root, repo.bound)).not.toContain('PRIVATE-BRIEF');
        });

        it('keeps missing, conflicting or ambiguous evidence out of receipts', async () => {
            const r = review();
            const event = call(r.header);
            const missing = { acceptedAsVerdict: false, reason: 'codex-link-missing', next: expect.any(String) };
            const ambiguous = { acceptedAsVerdict: false, reason: 'codex-link-ambiguous', next: expect.any(String) };
            const attempt = (p: unknown, c: unknown = child(r)) => collect(r, p, c);
            const marked = { ...event, payload: { ...event.payload, arguments: JSON.stringify({ message: r.header, task_name: 'awm_' + 'a'.repeat(32) }) } };
            expect(await attempt(parent([marked]))).toMatchObject(ambiguous);
            expect(await attempt(parent([{ ...event, payload: { ...event.payload, encrypted_function_args: ['message'] } }]))).toMatchObject(missing);
            const different = child(r);
            Object.assign(different.thread, { source: { subAgent: { thread_spawn: { parent_thread_id: PARENT, agent_path: '/root/awm_' + 'a'.repeat(32) } } } });
            expect(await attempt(parent([event]), different)).toMatchObject(missing);
            const partial = child(r);
            Object.assign(partial.thread.turns[0] as object, { itemsView: 'summary' });
            expect(await attempt(parent([event]), partial)).toMatchObject(missing);
            expect(await attempt(parent([event, { type: 'session_meta', payload: { id: PARENT } }]))).toMatchObject(missing);
            expect(await attempt(parent([{ ...event, payload: { ...event.payload, namespace: 'other' } }]))).toMatchObject(missing);
            expect(await attempt(parent([event], [start(PARENT)]))).toMatchObject(missing);
            expect(await attempt(parent([event], [start(), start('child-1', 'other')]))).toMatchObject(ambiguous);
            expect(await attempt(parent([event], [start()], 'foreign'))).toMatchObject(missing);
            expect(await attempt(parent([call(r.header, 'call1', 'foreign')]))).toMatchObject(missing);
            expect(await attempt(parent([{ ...event, metadata: { client_authored: true } }]))).toMatchObject(missing);
            expect(await attempt(parent([event], [start(), spawned(r.header, ['other'])], 'foreign'))).toMatchObject(missing);
            expect(await attempt(parent([call('Other')]))).toMatchObject(missing);
            expect(await attempt(parent([event], [{ ...start(), kind: 'completed' }]))).toMatchObject(missing);
            expect(await attempt(parent([event, call('Other')]))).toMatchObject(ambiguous);
            expect(await attempt(parent([event, call(r.header, 'other')]))).toMatchObject(ambiguous);
            expect(await attempt(parent([event], [start(), start('other')]))).toMatchObject(ambiguous);
            const foreign = 'AWM-DISPATCH/1 0b8f6f55-6a43-4f7a-9f55-1c6a0f9a2a11';
            expect(await attempt(parent([event], [start(), spawned(foreign, ['other'], { id: 'call1' })]))).toMatchObject(ambiguous);
            expect(await attempt(parent([call(foreign)], [start(), spawned(r.header, ['other'], { id: 'call1' })]))).toMatchObject(ambiguous);
            expect(await attempt(parent([call(foreign)], [start(), spawned(r.header, ['child-1'])]))).toMatchObject(ambiguous);
            expect(await attempt(parent([event], [start(), spawned(foreign, ['child-1'])]))).toMatchObject(ambiguous);
            expect(await attempt(parent([event], [start(), spawned(r.header, ['other'])]))).toMatchObject(ambiguous);
            expect(await attempt(parent([event]), child(r, 'child-1', 'completed', 'other'))).toMatchObject(missing);
            const later = child(r);
            later.thread.turns.push({ ...turn('t2', [agentItem(block(r.dispatchId))]), rootTurnId: 'p1' });
            expect(await attempt(parent([event]), later)).toMatchObject(ambiguous);
            const wrong = child(r);
            wrong.thread.parentThreadId = 'foreign';
            expect(await attempt(parent([event]), wrong)).toMatchObject(missing);
            expect(await attempt(parent([event]), child(review()))).toMatchObject({ status: 'rejected', reason: 'foreign-dispatch' });
            expect(receiptsAt(repo.root, repo.runId)).toEqual([]);
        });

        it('rejects unsafe, malformed and incomplete sources and can recollect the same reservation', async () => {
            const r = review();
            const event = call(r.header);
            const p = parent([event]);
            const contents = fs.readFileSync(file, 'utf8');
            const refused = async () => {
                const view = await collect(r, p, child(r));
                expect(view).toMatchObject({ acceptedAsVerdict: false, reason: 'codex-link-missing' });
                expect(JSON.stringify(view)).not.toContain('PRIVATE-BRIEF');
                expect(receiptsAt(repo.root, repo.runId)).toEqual([]);
            };
            p.thread.path = path.join(repo.home, 'outside.jsonl');
            fs.writeFileSync(p.thread.path, contents);
            await refused();
            p.thread.path = file;
            fs.appendFileSync(file, '{"type":');
            await refused();
            fs.writeFileSync(file, contents.replace('"name":', '"name":"other","name":'));
            await refused();
            fs.writeFileSync(file, contents);
            expect((await collect(r, p, child(r))).acceptedAsVerdict).toBe(true);
        });

        it('binds an implementer, refuses reuse and requires both independent branch verdicts to seal', async () => {
            repo.cleanup();
            repo = makeNativeRepo({ negotiated: true });
            selectHome();
            fs.mkdirSync(path.join(repo.root, '.awm'), { recursive: true });
            fs.writeFileSync(path.join(repo.root, '.awm/sensors.json'), JSON.stringify({
                schemaVersion: 3, mode: 'project-sensors', sensors: { unit: {
                    source: 'project', enabled: true, fast: true, formatter: 'exit-code',
                    command: { executable: 'node', resolution: 'path', args: ['-e', 'process.exit(0)'] },
                } },
            }));
            repo.git('add', '-f', '.awm/sensors.json');
            repo.git('commit', '-qm', 'candidate');
            expect(runCli(['sensors', 'run'], repo.root).status).toBe(0);
            const impl = reserve(repo.root, repo.runId, 'codex', PARENT, implementationArgs);
            const deliver = (r: Reserved, id: string) => collect(r, parent([call(r.header)], [start(id)]), child(r, id));
            const author = child(impl, 'author');
            author.thread.turns.push(turn('fix', []));
            expect((await collect(impl, parent([call(impl.header)], [start('author')]), author)).status).toBe('implementer-registered');
            const qa = (role: string) => reserve(repo.root, repo.runId, 'codex', PARENT, [
                '--kind', 'review', '--scope', 'branch', '--phase', 'qa', '--role', role,
                '--round', '1', '--implementer', impl.dispatchId,
            ]);
            const first = qa('fidelity');
            expect(await deliver(first, 'author')).toMatchObject({ acceptedAsVerdict: false, reason: 'identity-reused' });
            expect((await deliver(first, 'fidelity')).acceptedAsVerdict).toBe(true);
            const second = qa('quality-lens');
            expect(await deliver(second, 'fidelity')).toMatchObject({ acceptedAsVerdict: false, reason: 'identity-reused' });
            const seal = () => sealCycle(repo.root, repo.runId, {});
            expect(seal()).toMatchObject({ status: 'rejected', reasons: expect.arrayContaining(['verdict-pending']) });
            expect((await deliver(second, 'quality')).acceptedAsVerdict).toBe(true);
            expect(seal().status).toBe('sealed');
        }, 30000);
    });

    it('accredits the completed reserved turn and leaves the backend model unknown', async () => {
        const reserved = review();
        const view = await collect(reserved, parentWith(spawned(reserved.header, ['child-1'])), childWith(reserved));
        expect(view).toMatchObject({ status: 'accredited', acceptedAsVerdict: true, result: 'clean', findingCount: 0, assurance: 'local-bound' });
        expect(receiptsAt(repo.root, repo.runId)).toEqual([`${reserved.dispatchId}.json`]);
        const ended = readRun(repo.root, repo.runId).events.filter((event) => event.type === 'review.end');
        expect(ended).toHaveLength(1);
        expect(ended[0].data).not.toHaveProperty('observedModel');
        expect(verdictOf(repo.root, repo.runId, reserved.dispatchId).acceptedAsVerdict).toBe(true);
    });

    it('records the turn duration and the delivered prompt, and leaves calls and tokens unknown', async () => {
        const reserved = review();
        const prompt = `${reserved.header}\nReview.\nsources: SRC-S5`;
        const child = thread('child-1', PARENT, [{ ...turn('t1', [userItem(prompt), agentItem(block(reserved.dispatchId))]), durationMs: 4200 }]);
        await collect(reserved, parentWith(spawned(reserved.header, ['child-1'])), child);
        const events = readRun(repo.root, repo.runId).events;
        expect(events.filter((event) => event.type === 'usage').map((event) => event.data)).toEqual([expect.objectContaining({
            level: 'role', callId: reserved.dispatchId, durationMs: 4200, calls: null, inputTokens: null, source: 'provider',
        })]);
        expect(events.find((event) => event.type === 'usage')!.data).not.toHaveProperty('startedMs');
        expect(events.filter((event) => event.type === 'context').map((event) => event.data)).toEqual([expect.objectContaining({
            sourceIds: ['SRC-S5'], bytes: Buffer.byteLength(prompt, 'utf8'),
        })]);
    });

    it('follows a NEEDS_CONTEXT turn to the answer given once the context is resent', async () => {
        const attempt = async (child: string, followUp: (reserved: Reserved) => string) => {
            const reserved = review();
            const needs = turn('t1', [userItem(`${reserved.header}\nReview.`), agentItem('status: NEEDS_CONTEXT\nmissing-source: SRC-S5\nreason: absent')]);
            const parent = parentWith(spawned(reserved.header, [child]));
            const answered = (status = 'completed') => thread(child, PARENT,
                [needs, turn('t2', [userItem(followUp(reserved)), agentItem(block(reserved.dispatchId))], status)]);
            expect(await collect(reserved, parent, thread(child, PARENT, [needs]))).toMatchObject({ status: 'pending', reason: 'needs-context' });
            expect(await collect(reserved, parent, answered('inProgress'))).toMatchObject({ status: 'pending' });
            return collect(reserved, parent, answered());
        };
        expect(await attempt('child-a', (reserved) => `${reserved.header}\nHere is SRC-S5.`)).toMatchObject({ status: 'accredited', result: 'clean' });
        expect(await attempt('child-b', () => 'Here is SRC-S5.')).toMatchObject({ status: 'accredited', result: 'clean' });
        // A follow-up addressed to another dispatch is not this one's answer.
        expect(await attempt('child-c', () => 'AWM-DISPATCH/1 0b8f6f55-6a43-4f7a-9f55-1c6a0f9a2a11\nSomething else.')).toMatchObject({ status: 'pending', acceptedAsVerdict: false });
    });

    it('takes only the reserved turn of a child with two turns and different results', async () => {
        const reserved = review();
        const child = thread('child-1', PARENT, [
            turn('t1', [userItem(`${reserved.header}\nReview.`), agentItem(block(reserved.dispatchId, 'changes-requested', ['F1']))]),
            turn('t2', [userItem('Unrelated follow-up.'), agentItem(block(reserved.dispatchId))]),
        ]);
        expect(await collect(reserved, parentWith(spawned(reserved.header, ['child-1'])), child))
            .toMatchObject({ status: 'accredited', result: 'changes-requested', findingIds: ['F1'] });
    });

    it('accredits nothing without the exact parent, child and turn', async () => {
        const attempt = async (parent: (reserved: Reserved) => unknown, child?: (reserved: Reserved) => unknown, parentThreadId = PARENT) => {
            const reserved = review();
            const view = await collect(reserved, parent(reserved), child ? child(reserved) : childWith(reserved), parentThreadId);
            return view.acceptedAsVerdict;
        };
        const linked = (reserved: Reserved) => parentWith(spawned(reserved.header, ['child-1']));
        const results = [
            await attempt(() => parentWith()),
            await attempt((r) => parentWith(spawned(r.header, ['child-1'], { status: 'failed' }))),
            await attempt((r) => parentWith(spawned(r.header, ['child-1'], { senderThreadId: 'thread-other' }))),
            await attempt((r) => parentWith(spawned(r.header, ['child-1', 'child-2']))),
            await attempt((r) => parentWith(spawned(r.header, ['child-1']), spawned(r.header, ['child-2']))),
            await attempt((r) => parentWith(spawned('Please review this slice', ['child-1']), { ...agentItem(r.header) })),
            await attempt(linked, (r) => ({ thread: { ...childWith(r).thread, parentThreadId: 'thread-other' } })),
            await attempt(linked, (r) => ({ thread: { ...childWith(r).thread, id: 'child-9' } })),
            await attempt(linked, (r) => thread('child-1', PARENT, [turn('t1', [userItem('AWM-DISPATCH/1 0b8f6f55-6a43-4f7a-9f55-1c6a0f9a2a11'), agentItem(block(r.dispatchId))])])),
            await attempt(linked, (r) => thread('child-1', PARENT, [...childWith(r).thread.turns, turn('t2', [userItem(r.header), agentItem(block(r.dispatchId))])])),
            await attempt(linked, (r) => thread('child-1', PARENT, [{ ...(childWith(r).thread.turns[0] as object), itemsView: 'summary' }])),
            await attempt(linked, undefined, 'thread-other'),
        ];
        expect(results).toEqual(results.map(() => false));
        expect(receiptsAt(repo.root, repo.runId)).toEqual([]);
        // Control: the same setup without any alteration does accredit.
        expect(await attempt(linked)).toBe(true);
    });

    it('does not accredit partial or interrupted output, and reads again once the turn completes', async () => {
        // One child per dispatch: a child already correlated cannot stand for another one.
        const attempt = async (id: string, reserved: Reserved, items: unknown[], status = 'completed') =>
            collect(reserved, parentWith(spawned(reserved.header, [id])), childWith(reserved, items, status, id));
        const partial = review();
        expect(await attempt('child-a', partial, [agentItem(block(partial.dispatchId), 'partial_answer')])).toMatchObject({ status: 'presence-only', acceptedAsVerdict: false });
        const commentary = review();
        expect(await attempt('child-b', commentary, [agentItem(block(commentary.dispatchId), 'commentary')])).toMatchObject({ status: 'presence-only', acceptedAsVerdict: false });
        const stopped = review();
        expect(await attempt('child-c', stopped, [agentItem(block(stopped.dispatchId))], 'interrupted')).toMatchObject({ status: 'interrupted', acceptedAsVerdict: false });
        const slow = review();
        expect(await attempt('child-d', slow, [agentItem('working', 'commentary')], 'inProgress')).toMatchObject({ status: 'reserved', acceptedAsVerdict: false });
        expect(receiptsAt(repo.root, repo.runId)).toEqual([]);
        expect(await attempt('child-d', slow, [agentItem(block(slow.dispatchId))])).toMatchObject({ status: 'accredited', acceptedAsVerdict: true });
    });

    it('registers a delegated implementer and refuses it as its own reviewer', async () => {
        const implementation = reserve(repo.root, repo.runId, 'codex', PARENT, implementationArgs);
        expect(await collect(implementation, parentWith(spawned(implementation.header, ['child-1'])), childWith(implementation, [agentItem('status: DONE')])))
            .toMatchObject({ status: 'implementer-registered', acceptedAsVerdict: false });
        const reserved = review(implementation.dispatchId);
        const own = thread('child-1', PARENT, [turn('t2', [userItem(reserved.header), agentItem(block(reserved.dispatchId))])]);
        expect(await collect(reserved, parentWith(spawned(reserved.header, ['child-1'], { tool: 'sendInput' })), own)).toMatchObject({ acceptedAsVerdict: false });
        expect(receiptsAt(repo.root, repo.runId)).toEqual([]);
    });

    it('a stop hook message without the parent-child link leaves no receipt', () => {
        const reserved = review();
        for (const event of ['start', 'stop']) {
            const result = runCli(['model-policy', 'hook-event', '--event', event, '--cwd', repo.root], repo.root, JSON.stringify({
                hook_event_name: event === 'start' ? 'SubagentStart' : 'SubagentStop', session_id: PARENT, agent_id: 'child-1', agent_type: 'general-purpose',
                last_assistant_message: block(reserved.dispatchId),
            }));
            expect(result.status).toBe(0);
        }
        expect(verdictOf(repo.root, repo.runId, reserved.dispatchId)).toMatchObject({ status: 'reserved', acceptedAsVerdict: false });
        expect(receiptsAt(repo.root, repo.runId)).toEqual([]);
    });

    it('reports an unreadable app-server with a fixed message and keeps the reservation open', async () => {
        const reserved = review();
        const broken = { command: process.execPath, args: ['-e', "process.stdin.once('data', () => process.stdout.write('PRIVATE-REVIEW-TEXT\\n'))"], timeoutMs: 10000 };
        await expect(collectCodexVerdict(repo.root, repo.runId, reserved.dispatchId, PARENT, broken))
            .rejects.toMatchObject({ code: 'io', message: 'codex-read-incomplete: the Codex app-server could not be read; collect again once it is available' });
        await expect(collectCodexVerdict(repo.root, repo.runId, reserved.dispatchId, PARENT, { ...broken, command: path.join(repo.home, 'no-such-codex'), args: [] }))
            .rejects.toMatchObject({ code: 'io' });
        expect(verdictOf(repo.root, repo.runId, reserved.dispatchId)).toMatchObject({ status: 'reserved' });
    });

    it('keeps the role text and the thread ids out of everything it writes', async () => {
        const reserved = review();
        await collect(reserved, parentWith(spawned(reserved.header, ['child-1'])), childWith(reserved, [agentItem(`PRIVATE-REVIEW-TEXT\n${block(reserved.dispatchId)}`)]));
        const written = writtenState(repo.root, repo.bound);
        for (const secret of ['PRIVATE-REVIEW-TEXT', 'child-1', PARENT, 'Review the slice']) expect(written).not.toContain(secret);
    });

    posixOnly('Codex CLI declares only after losing the parent, with no pending turn or foreign session', async () => {
        const r = review();
        const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-codex-declare-'));
        try {
            const script = serverScript({}).replace("code: -1, message: 'unknown thread'", "code: -32600, message: 'thread not loaded: parent'");
            fs.writeFileSync(path.join(bin, 'codex'), `#!/usr/bin/env node\n${script}`, { mode: 0o755 });
            const send = (id: string, session: string) => JSON.parse(runCli(['cycle', 'verdict', '--run', repo.runId,
                '--dispatch', id, '--declare', 'reported-child'], repo.root, block(id),
            { PATH: `${bin}${path.delimiter}${process.env.PATH}`, CODEX_THREAD_ID: session }).stdout);
            expect(send(r.dispatchId, 'foreign').reason).toBe('foreign-session');
            const pending = review();
            await collect(pending, parentWith(spawned(pending.header, ['child-1'])), childWith(pending, [], 'inProgress'));
            expect(send(pending.dispatchId, PARENT)).toMatchObject({ acceptedAsVerdict: false, reason: 'codex-turn-pending' });
            expect(send(r.dispatchId, PARENT)).toMatchObject({ status: 'declared', assurance: 'declared', result: 'clean' });
            expect(receiptsAt(repo.root, repo.runId)).toEqual([]);
        } finally { fs.rmSync(bin, { recursive: true, force: true }); }
    });

    // A POSIX executable on PATH stands in for `codex`; the collection itself is covered above on every platform.
    (process.platform === 'win32' ? it.skip : it)('awm cycle verdict collects a pending codex dispatch through `codex app-server`', () => {
        const reserved = review();
        const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-fake-codex-'));
        try {
            const threads = { [PARENT]: parentWith(spawned(reserved.header, ['child-1'])), 'child-1': childWith(reserved) };
            fs.writeFileSync(path.join(bin, 'codex'), `#!/usr/bin/env node\nif (process.argv[2] !== 'app-server') process.exit(15);${serverScript(threads)}`, { mode: 0o755 });
            const env = { PATH: `${bin}${path.delimiter}${process.env.PATH}` };
            expect(verdictOf(repo.root, repo.runId, reserved.dispatchId, [], env)).toMatchObject({ status: 'reserved' });
            expect(verdictOf(repo.root, repo.runId, reserved.dispatchId, ['--parent-thread', 'thread-other'], env)).toMatchObject({ acceptedAsVerdict: false });
            expect(verdictOf(repo.root, repo.runId, reserved.dispatchId, ['--parent-thread', PARENT], env)).toMatchObject({ status: 'accredited', acceptedAsVerdict: true });
        } finally { fs.rmSync(bin, { recursive: true, force: true }); }
    });
});

describe('launching the Codex app-server', () => {
    const base = { parentThreadId: 'parent-1', dispatchId: 'dispatch-1', timeoutMs: 50 };
    /** A child that never answers. */
    const silent = () => Object.assign(new EventEmitter(), {
        pid: 4242, kill: jest.fn(), stdin: Object.assign(new EventEmitter(), { write: jest.fn() }),
        stdout: Object.assign(new EventEmitter(), { setEncoding: jest.fn() }),
    });
    const host = (platform: NodeJS.Platform) => ({
        platform, spawn: jest.fn(() => silent()), execFileSync: jest.fn(),
        env: { PATH: 'C:\\npm', SystemRoot: 'D:\\Windows' },
        isFile: (file: string) => file.toLowerCase() === 'c:\\npm\\codex.cmd',
    });

    it('goes through the shell on Windows to reach the npm shim, resolving nothing from the checkout', async () => {
        const windows = host('win32');
        await expect(queryCodexDispatchReturn({ ...base, command: 'codex', args: ['app-server', '--stdio'], host: windows as unknown as ProcessHost })).rejects.toThrow(/timed out/);
        // cmd.exe looks in the current directory before PATH: neither there nor anywhere a repository can write.
        expect(windows.spawn).toHaveBeenCalledWith('"C:\\npm\\codex.cmd" app-server --stdio', [], expect.objectContaining({
            shell: 'D:\\Windows\\System32\\cmd.exe', cwd: os.homedir(), env: expect.objectContaining({ NoDefaultCurrentDirectoryInExePath: '1' }),
        }));
        expect(windows.execFileSync).toHaveBeenCalledWith('D:\\Windows\\System32\\taskkill.exe', ['/pid', '4242', '/T', '/F'], expect.anything());
    });

    it('never hands the shell anything it would interpret', () => {
        const windows = host('win32');
        for (const args of [['app-server', '& calc'], ['%PATH%'], ['a|b'], ['"quoted"']]) {
            expect(() => queryCodexDispatchReturn({ ...base, command: 'codex', args, host: windows as unknown as ProcessHost })).toThrow(/invalid/);
        }
        expect(windows.spawn).not.toHaveBeenCalled();
    });

    it('spawns an executable given by path without a shell', async () => {
        const windows = host('win32');
        await expect(queryCodexDispatchReturn({ ...base, command: process.execPath, args: ['-e', '1'], host: windows as unknown as ProcessHost })).rejects.toThrow(/timed out/);
        expect(windows.spawn).toHaveBeenCalledWith(process.execPath, ['-e', '1'], expect.objectContaining({ shell: false }));
    });

    it('launches the catalog and child queries the same way, and ends their whole tree', async () => {
        const catalog = host('win32');
        const child = host('win32');
        const query = { command: 'codex', args: ['app-server', '--stdio'], timeoutMs: 50 };
        await expect(queryCodexModelCatalog({ ...query, host: catalog as unknown as ProcessHost })).rejects.toThrow(/timed out/);
        await expect(queryCodexChildThreadObservation({ ...query, parentThreadId: 'p', childThreadId: 'c', host: child as unknown as ProcessHost })).rejects.toThrow(/timed out/);
        for (const windows of [catalog, child]) {
            expect(windows.spawn).toHaveBeenCalledWith('"C:\\npm\\codex.cmd" app-server --stdio', [], expect.objectContaining({
                cwd: os.homedir(), env: expect.objectContaining({ NoDefaultCurrentDirectoryInExePath: '1' }),
            }));
            expect(windows.execFileSync).toHaveBeenCalledWith('D:\\Windows\\System32\\taskkill.exe', ['/pid', '4242', '/T', '/F'], expect.anything());
        }
    });

    it('keeps the direct queries in the caller\'s process group on POSIX', async () => {
        const posix = host('linux');
        await expect(queryCodexModelCatalog({ command: 'codex', args: ['app-server', '--stdio'], timeoutMs: 50, host: posix as unknown as ProcessHost })).rejects.toThrow(/timed out/);
        expect(posix.spawn).toHaveBeenCalledWith('codex', ['app-server', '--stdio'], expect.objectContaining({ shell: false, detached: false }));
        expect(posix.execFileSync).not.toHaveBeenCalled();
    });

    posixOnly('leaves no grandchild behind when it times out', async () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-codex-tree-'));
        const file = path.join(directory, 'pid');
        const script = `const child = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
require('fs').writeFileSync(${JSON.stringify(file)}, String(child.pid)); setInterval(() => {}, 1000);`;
        const alive = (pid: number) => { try { process.kill(pid, 0); return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1][0] !== 'Z'; } catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' && process.platform !== 'linux'; } };
        let pid = 0;
        try {
            await expect(queryCodexDispatchReturn({ ...base, timeoutMs: 1500, command: process.execPath, args: ['-e', script] })).rejects.toThrow(/timed out/);
            pid = Number(fs.readFileSync(file, 'utf8'));
            for (let tries = 0; tries < 40 && alive(pid); tries++) await new Promise((resolve) => setTimeout(resolve, 50));
            expect(alive(pid)).toBe(false);
        } finally {
            if (pid > 0 && alive(pid)) process.kill(pid, 'SIGKILL');
            fs.rmSync(directory, { recursive: true, force: true });
        }
    });
});
