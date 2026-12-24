import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn, spawnSync } from 'child_process';
import { approvePolicy } from '../../../src/core/model-policy/store';
import { canonicalPolicyDigest } from '../../../src/core/model-policy/canonical';
import { ensureMachineKey } from '../../../src/core/model-policy/machine-key';
import { readStoredEventReceipt } from '../../../src/core/model-policy/event-store';
import { auditLines } from '../../helpers/audit-fixture';
import { readRun } from '../../../src/core/audit/read';
import { accountUsage } from '../../../src/core/audit/usage';
import { block, CLI, cliEnv, implementationArgs, makeNativeRepo, receiptsAt, reserve, reviewArgs, runCli, tempConfig, verdictOf, writtenState, type NativeRepo } from '../../helpers/native-fixture';

describe('Claude hook to event receipt integration', () => {
    it('captures a real-format hook pair and assistant trace without paid inference', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-claude-hook-flow-'));
        const previous = { home: process.env.HOME, awm: process.env.AWM_HOME, config: process.env.CLAUDE_CONFIG_DIR };
        const awmHome = path.join(root, 'awm'); const project = path.join(root, 'project'); const configDir = path.join(root, 'claude'); const bin = path.join(root, 'bin');
        fs.mkdirSync(awmHome); fs.mkdirSync(project); fs.mkdirSync(configDir); fs.mkdirSync(bin);
        process.env.HOME = root; process.env.AWM_HOME = awmHome; process.env.CLAUDE_CONFIG_DIR = configDir;
        try {
            ensureMachineKey(awmHome);
            const selected = { selector: { kind: 'model' as const, id: 'claude-sonnet-4-6' }, effort: { kind: 'runtime-default' as const } };
            const content = { schema: 'model-policy/v1' as const, mappings: [{ target: 'claude-code' as const, runtimeKind: 'native',
                profiles: { mechanical: selected, integration: selected, judgment: selected }, fullCapability: selected,
                degradation: { allowMissingModelOverride: false, allowMissingEffortOverride: false, allowMissingObservedIdentity: false } }],
                implementationBudget: { maxAttempts: 3 as const, escalation: ['mechanical', 'integration', 'judgment'] as ['mechanical', 'integration', 'judgment'], judgmentEfforts: ['medium', 'high'] as ['medium', 'high'] } };
            fs.writeFileSync(path.join(project, 'candidate.json'), JSON.stringify(content));
            approvePolicy({ file: 'candidate.json', scope: 'project', cwd: project, expectedDigest: canonicalPolicyDigest(content) });
            const executable = path.join(bin, process.platform === 'win32' ? 'claude.exe' : 'claude');
            const authResponse = { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'anthropic', email: 'test@example.invalid', orgId: 'org-test' };
            let preload: string | undefined;
            if (process.platform === 'win32') {
                // A Unix shebang cannot be launched by CreateProcess. Use a real
                // .exe and intercept only its auth-status invocation in Node.
                fs.copyFileSync(process.execPath, executable);
                preload = path.join(root, 'claude-preload.cjs');
                fs.writeFileSync(preload, `if (require('path').basename(process.execPath).toLowerCase() === 'claude.exe' && require('path').basename(process.argv[1] || '') === 'auth') { process.stdout.write(${JSON.stringify(JSON.stringify(authResponse))}); process.exit(0); }\n`);
            } else {
                fs.writeFileSync(executable, `#!${process.execPath}\nif (process.argv[2] === '--version') process.stdout.write('2.1.263\\n');\nelse if (process.argv[2] === 'auth') process.stdout.write(${JSON.stringify(JSON.stringify(authResponse))});\n`, { mode: 0o755 });
            }
            const timestamp = new Date().toISOString();
            const transcript = path.join(configDir, 'projects', 'p', 's', 'subagents', 'agent-agent-1.jsonl');
            fs.mkdirSync(path.dirname(transcript), { recursive: true });
            fs.writeFileSync(transcript, `${JSON.stringify({ type: 'assistant', timestamp, message: { model: 'claude-sonnet-4-6', content: [] } })}\n`);
            fs.mkdirSync(path.join(configDir, 'agents'));
            fs.writeFileSync(path.join(configDir, 'agents', 'awm-integration.md'), '---\nname: awm-integration\ndescription: AWM integration agent\nmodel: claude-sonnet-4-6\n---\nPerform integration work.\n');
            const start = { hook_event_name: 'SubagentStart', session_id: 'session-1', agent_id: 'agent-1', agent_type: 'awm-integration' };
            const stop = { ...start, hook_event_name: 'SubagentStop', agent_transcript_path: transcript, stop_hook_active: false };
            const cli = path.resolve(__dirname, '../../../dist/src/index.js');
            const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` };
            if (preload) env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --require=${JSON.stringify(preload)}`;
            const authProbe = spawnSync(executable, ['auth', 'status'], { env, encoding: 'utf8' });
            expect(authProbe.status).toBe(0);
            expect(JSON.parse(authProbe.stdout)).toMatchObject(authResponse);
            const versionProbe = spawnSync(executable, ['--version'], { env, encoding: 'utf8' });
            expect(versionProbe.status).toBe(0);
            expect(versionProbe.stdout).toMatch(/\d+\.\d+\.\d+/);
            const first = spawnSync(process.execPath, [cli, 'model-policy', 'hook-event', '--event', 'start', '--cwd', project], { cwd: project, env, input: JSON.stringify(start), encoding: 'utf8' });
            expect(first.status).toBe(0); expect(first.stdout).toBe('');
            const second = spawnSync(process.execPath, [cli, 'model-policy', 'hook-event', '--event', 'stop', '--cwd', project], { cwd: project, env, input: JSON.stringify(stop), encoding: 'utf8' });
            expect(second.status).toBe(0); expect(second.stdout).toBe(''); expect(second.stderr).toBe('');
            const files = fs.readdirSync(path.join(awmHome, 'routing-capabilities-v2', 'claude-code'));
            expect(files).toEqual(['native.json']);
            const raw = fs.readFileSync(path.join(awmHome, 'routing-capabilities-v2', 'claude-code', 'native.json'), 'utf8');
            expect(raw).not.toContain('test@example.invalid');
            const persisted = JSON.parse(raw);
            expect(readStoredEventReceipt(persisted.receipt.runtime)).toMatchObject({ state: 'present', receipt: { claims: [expect.objectContaining({ selection: selected, nativeAgentType: 'awm-integration', actualModel: expect.objectContaining({ id: 'claude-sonnet-4-6' }), tokenUsage: 'unknown' })] } });
            const generic = { ...start, agent_id: 'other-agent', agent_type: 'general-purpose' };
            const ignored = spawnSync(process.execPath, [cli, 'model-policy', 'hook-event', '--event', 'start', '--cwd', project, '--json'], { cwd: project, env, input: JSON.stringify(generic), encoding: 'utf8' });
            expect(ignored.status).toBe(0); expect(JSON.parse(ignored.stdout)).toMatchObject({ state: 'ignored' });
            expect(fs.readFileSync(path.join(awmHome, 'routing-capabilities-v2', 'claude-code', 'native.json'), 'utf8')).toBe(raw);
        } finally {
            if (previous.home === undefined) delete process.env.HOME; else process.env.HOME = previous.home;
            if (previous.awm === undefined) delete process.env.AWM_HOME; else process.env.AWM_HOME = previous.awm;
            if (previous.config === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previous.config;
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});

describe('Claude native verdict capture (no journal)', () => {
    const SESSION = 'b1946ac9-2492-4d7e-8f5a-7c9d0e1f2a3b';
    let repo: NativeRepo;
    let configDir: string;
    let counter = 0;
    let previousConfig: string | undefined;

    beforeEach(() => {
        repo = makeNativeRepo();
        configDir = tempConfig('awm-claude-config-');
        previousConfig = process.env.CLAUDE_CONFIG_DIR;
        process.env.CLAUDE_CONFIG_DIR = configDir;
    });
    afterEach(() => {
        if (previousConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previousConfig;
        fs.rmSync(configDir, { recursive: true, force: true });
        repo.cleanup();
    });

    const project = () => path.join(configDir, 'projects', 'p');
    const childPath = (agent: string, session = SESSION) => path.join(project(), session, 'subagents', `agent-${agent}.jsonl`);
    const nextAgent = () => `a${(counter++).toString(16).padStart(8, '0')}`;
    const at = () => new Date().toISOString();

    const userLine = (agent: string, content: string) =>
        JSON.stringify({ type: 'user', isSidechain: true, agentId: agent, sessionId: SESSION, timestamp: at(), message: { role: 'user', content } });
    const assistantLine = (agent: string, content: unknown[], stopReason: string | null, id = 'msg_1') =>
        JSON.stringify({ type: 'assistant', isSidechain: true, agentId: agent, sessionId: SESSION, timestamp: at(),
            message: { id, role: 'assistant', model: 'claude-sonnet-4-6', content, stop_reason: stopReason,
                usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 0 } } });
    const finalLine = (agent: string, text: string) => assistantLine(agent, [{ type: 'text', text }], 'end_turn');

    function transcript(agent: string, lines: string[], session = SESSION): string {
        const file = childPath(agent, session);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, lines.map((line) => `${line}\n`).join(''));
        return file;
    }

    const payload = (event: string, agent: string, extra: Record<string, unknown> = {}) => ({
        session_id: SESSION, agent_id: agent, agent_type: 'general-purpose', hook_event_name: event, cwd: repo.root,
        transcript_path: path.join(project(), `${SESSION}.jsonl`), ...extra,
    });

    function hook(event: 'start' | 'stop' | 'handback', value: unknown, cwd = repo.root, args: string[] = ['--cwd', cwd], env: Record<string, string> = {}) {
        const result = runCli(['model-policy', 'hook-event', '--event', event, ...args], cwd, JSON.stringify(value), { CLAUDE_CONFIG_DIR: configDir, ...env });
        expect(result.status).toBe(0);
        expect(result.stdout).toBe('');
        return result;
    }
    const start = (agent: string) => hook('start', payload('SubagentStart', agent));
    const stop = (agent: string, message: string | undefined, file = childPath(agent)) =>
        hook('stop', payload('SubagentStop', agent, { agent_transcript_path: file, stop_hook_active: false, ...(message === undefined ? {} : { last_assistant_message: message }) }));
    const handback = (agent: string, message: string, toolUseId = 'toolu_01') =>
        hook('handback', payload('PostToolUse', agent, { tool_name: 'SubagentHandback', tool_use_id: toolUseId, tool_input: { message }, tool_response: {} }));

    /** A fresh review reservation and a started child whose transcript carries its prompt. */
    function review(implementer = 'parent') {
        const reserved = reserve(repo.root, repo.runId, 'claude-code', SESSION, reviewArgs(implementer));
        const agent = nextAgent();
        start(agent);
        const prompt = userLine(agent, `${reserved.header}\nReview slice S5.`);
        return { reserved, agent, prompt, seen: () => verdictOf(repo.root, repo.runId, reserved.dispatchId) };
    }

    it('loses no verdict or event when the hooks of many children run at once', async () => {
        const runs = Array.from({ length: 6 }, () => {
            const run = review();
            transcript(run.agent, [run.prompt]);
            return run;
        });
        const launch = (value: unknown) => new Promise<{ status: number | null; stderr: string }>((resolve) => {
            const child = spawn(process.execPath, [CLI, 'model-policy', 'hook-event', '--event', 'stop', '--cwd', repo.root],
                { cwd: repo.root, env: cliEnv({ CLAUDE_CONFIG_DIR: configDir }) });
            let stderr = '';
            child.stderr.on('data', (chunk) => { stderr += chunk; });
            child.on('close', (status) => resolve({ status, stderr }));
            child.stdin.end(JSON.stringify(value));
        });
        // Every stop twice: a host may deliver the same event again.
        const stops = runs.flatMap((run) => {
            const value = payload('SubagentStop', run.agent, { agent_transcript_path: childPath(run.agent), stop_hook_active: false, last_assistant_message: block(run.reserved.dispatchId) });
            return [launch(value), launch(value)];
        });
        for (const outcome of await Promise.all(stops)) expect(outcome).toEqual({ status: 0, stderr: '' });
        expect(receiptsAt(repo.root, repo.runId)).toHaveLength(6);
        const events = auditLines(repo.bound, repo.runId);
        expect(events.filter((event) => event.type === 'review.end')).toHaveLength(6);
        for (const run of runs) expect(run.seen().acceptedAsVerdict).toBe(true);
    });

    it('says before dispatching whether this installation can capture the verdict', () => {
        const capability = () => (reserve(repo.root, repo.runId, 'claude-code', SESSION, reviewArgs()) as unknown as { capture: string }).capture;
        // The isolated CLAUDE_CONFIG_DIR of this test.
        const settings = path.join(configDir, 'settings.json');
        fs.writeFileSync(settings, '{}');
        expect(capability()).toBe('missing');
        const entry = (event: string, matcher: string) => [{ matcher, hooks: [{ type: 'command', command: `awm model-policy hook-event --event ${event}`, async: false }] }];
        fs.writeFileSync(settings, JSON.stringify({ hooks: {
            SubagentStart: entry('start', '.+'), SubagentStop: entry('stop', '.+'), PostToolUse: entry('handback', '^SubagentHandback$'),
        } }));
        expect(capability()).toBe('installed');
    });

    it('accredits only the reserved child whose terminal block matches the dispatch', () => {
        const implementation = reserve(repo.root, repo.runId, 'claude-code', SESSION, implementationArgs);
        expect(implementation.header).toBe(`AWM-DISPATCH/1 ${implementation.dispatchId}`);
        const implementer = nextAgent();
        start(implementer);
        transcript(implementer, [userLine(implementer, `${implementation.header}\nImplement S5.`), finalLine(implementer, 'status: DONE')]);
        stop(implementer, 'status: DONE');
        expect(verdictOf(repo.root, repo.runId, implementation.dispatchId)).toMatchObject({ status: 'implementer-registered', acceptedAsVerdict: false });
        expect(receiptsAt(repo.bound, repo.runId)).toEqual([]);

        const withVerdict = review(implementation.dispatchId);
        const report = `verdict: approved\ntotals: 0 critical / 0 important / 0 minor\n${block(withVerdict.reserved.dispatchId)}`;
        transcript(withVerdict.agent, [withVerdict.prompt, finalLine(withVerdict.agent, report)]);
        stop(withVerdict.agent, report);
        const claudeStopWithVerdict = withVerdict.seen();

        const silent = review(implementation.dispatchId);
        transcript(silent.agent, [silent.prompt, finalLine(silent.agent, 'Looks fine to me.')]);
        stop(silent.agent, 'Looks fine to me.');
        const claudeStopWithoutVerdictOrHandback = silent.seen();

        const foreign = review(implementation.dispatchId);
        const elsewhere = block(withVerdict.reserved.dispatchId);
        transcript(foreign.agent, [foreign.prompt, finalLine(foreign.agent, elsewhere)]);
        stop(foreign.agent, elsewhere);
        const claudeStopOtherDispatch = foreign.seen();

        // The implementer's identity presents a valid review prompt and block.
        const self = reserve(repo.root, repo.runId, 'claude-code', SESSION, reviewArgs(implementation.dispatchId));
        transcript(implementer, [userLine(implementer, `${self.header}\nReview.`), finalLine(implementer, block(self.dispatchId))]);
        stop(implementer, block(self.dispatchId));
        const claudeStopImplementer = verdictOf(repo.root, repo.runId, self.dispatchId);

        expect(claudeStopWithVerdict.acceptedAsVerdict).toBe(true);
        expect(claudeStopWithVerdict).toMatchObject({ status: 'accredited', result: 'clean', findingCount: 0, assurance: 'local-bound' });
        expect(claudeStopWithoutVerdictOrHandback.acceptedAsVerdict).toBe(false);
        expect(claudeStopWithoutVerdictOrHandback.status).toBe('presence-only');
        expect(claudeStopOtherDispatch.acceptedAsVerdict).toBe(false);
        expect(claudeStopImplementer.acceptedAsVerdict).toBe(false);
        expect(receiptsAt(repo.bound, repo.runId)).toEqual([`${withVerdict.reserved.dispatchId}.json`]);

        const events = auditLines(repo.bound, repo.runId);
        expect(events.filter((event) => event.type === 'review.end' && (event.data as Record<string, unknown>).reviewId === withVerdict.reserved.reviewId))
            .toEqual([expect.objectContaining({ origin: 'provider', data: expect.objectContaining({ outcome: 'clean', findingCount: 0, observedModel: 'claude-sonnet-4-6' }) })]);
        const used = events.filter((event) => event.type === 'usage' && (event.ids as Record<string, unknown>).dispatch === withVerdict.reserved.dispatchId);
        expect(used.map((event) => event.data)).toEqual([
            expect.objectContaining({ level: 'role', calls: 1, inputTokens: null, source: 'provider' }),
            expect.objectContaining({ level: 'call', inputTokens: 10, outputTokens: 5, cacheReadTokens: 100, source: 'provider' }),
        ]);
    });

    it('is idempotent for an identical stop and invalidates a later different final', () => {
        const run = review();
        const report = `verdict: approved\n${block(run.reserved.dispatchId)}`;
        transcript(run.agent, [run.prompt, finalLine(run.agent, report)]);
        stop(run.agent, report);
        stop(run.agent, report);
        expect(run.seen().acceptedAsVerdict).toBe(true);
        expect(receiptsAt(repo.bound, repo.runId)).toHaveLength(1);
        const other = block(run.reserved.dispatchId, 'changes-requested', ['F1']);
        transcript(run.agent, [run.prompt, finalLine(run.agent, other)]);
        stop(run.agent, other);
        expect(run.seen()).toMatchObject({ status: 'invalidated', acceptedAsVerdict: false });
        expect(receiptsAt(repo.bound, repo.runId)).toEqual([]);
        stop(run.agent, report);
        expect(run.seen().acceptedAsVerdict).toBe(false);
    });

    it('accredits with a delayed transcript but not against a visible conflict or a foreign prompt', () => {
        const attempt = (lines: (run: ReturnType<typeof review>) => string[], file?: (agent: string) => string) => {
            const run = review();
            const report = `verdict: approved\n${block(run.reserved.dispatchId)}`;
            const written = transcript(run.agent, lines(run));
            stop(run.agent, report, file ? file(run.agent) : written);
            return run.seen();
        };
        const claudeDelayedTranscript = attempt((run) => [run.prompt]);
        const claudePendingTool = attempt((run) => [run.prompt, assistantLine(run.agent, [{ type: 'text', text: 'Reading the diff.' }], null),
            assistantLine(run.agent, [{ type: 'tool_use', id: 'toolu_9', name: 'Read', input: {} }], 'tool_use')]);
        const claudeConflictingFinal = attempt((run) => [run.prompt, finalLine(run.agent, block(run.reserved.dispatchId, 'changes-requested', ['F1']))]);
        const differentWithoutBlock = attempt((run) => [run.prompt, finalLine(run.agent, 'Actually I found a problem.')]);
        const noPrompt = attempt((run) => [userLine(run.agent, 'Review slice S5.')]);
        const foreignFile = attempt((run) => [run.prompt], () => {
            const other = nextAgent();
            return transcript(other, [userLine(other, 'something else')]);
        });
        const partialLine = review();
        const partialReport = block(partialLine.reserved.dispatchId);
        const file = transcript(partialLine.agent, [partialLine.prompt]);
        fs.appendFileSync(file, finalLine(partialLine.agent, block(partialLine.reserved.dispatchId, 'changes-requested', ['F1'])).slice(0, 40));
        stop(partialLine.agent, partialReport);

        expect(claudeDelayedTranscript.acceptedAsVerdict).toBe(true);
        expect(claudePendingTool.acceptedAsVerdict).toBe(true);
        expect(partialLine.seen().acceptedAsVerdict).toBe(true);
        expect(claudeConflictingFinal.acceptedAsVerdict).toBe(false);
        expect(differentWithoutBlock.acceptedAsVerdict).toBe(false);
        expect(noPrompt.acceptedAsVerdict).toBe(false);
        expect(foreignFile.acceptedAsVerdict).toBe(false);
    });

    it('accredits before the routing name filter, with an approved policy and a generic agent type', () => {
        const selected = { selector: { kind: 'model' as const, id: 'claude-sonnet-4-6' }, effort: { kind: 'runtime-default' as const } };
        const content = { schema: 'model-policy/v1' as const, mappings: [{ target: 'claude-code' as const, runtimeKind: 'native',
            profiles: { mechanical: selected, integration: selected, judgment: selected }, fullCapability: selected,
            degradation: { allowMissingModelOverride: false, allowMissingEffortOverride: false, allowMissingObservedIdentity: false } }],
            implementationBudget: { maxAttempts: 3 as const, escalation: ['mechanical', 'integration', 'judgment'] as ['mechanical', 'integration', 'judgment'], judgmentEfforts: ['medium', 'high'] as ['medium', 'high'] } };
        fs.writeFileSync(path.join(repo.root, 'candidate.json'), JSON.stringify(content));
        approvePolicy({ file: 'candidate.json', scope: 'project', cwd: repo.root, expectedDigest: canonicalPolicyDigest(content) });
        const run = review();
        const report = block(run.reserved.dispatchId);
        transcript(run.agent, [run.prompt]);
        stop(run.agent, report);
        expect(run.seen().acceptedAsVerdict).toBe(true);
    });

    it('accredits a Handback report only once its stop confirms it', () => {
        const run = review();
        const report = `verdict: approved\n${block(run.reserved.dispatchId)}`;
        transcript(run.agent, [run.prompt]);
        handback(run.agent, report);
        expect(run.seen().acceptedAsVerdict).toBe(false);
        expect(receiptsAt(repo.bound, repo.runId)).toEqual([]);
        stop(run.agent, 'I delivered my report to the caller.');
        expect(run.seen()).toMatchObject({ acceptedAsVerdict: true, result: 'clean' });
        expect(receiptsAt(repo.bound, repo.runId)).toEqual([`${run.reserved.dispatchId}.json`]);

        const silent = review();
        transcript(silent.agent, [silent.prompt]);
        handback(silent.agent, `verdict: approved\n${block(silent.reserved.dispatchId)}`);
        stop(silent.agent, undefined);
        expect(silent.seen().acceptedAsVerdict).toBe(true);

        const clash = review();
        transcript(clash.agent, [clash.prompt]);
        handback(clash.agent, block(clash.reserved.dispatchId));
        stop(clash.agent, block(clash.reserved.dispatchId, 'changes-requested', ['F1']));
        expect(clash.seen().acceptedAsVerdict).toBe(false);

        const twice = review();
        transcript(twice.agent, [twice.prompt]);
        handback(twice.agent, block(twice.reserved.dispatchId, 'changes-requested', ['F1']), 'toolu_01');
        handback(twice.agent, block(twice.reserved.dispatchId), 'toolu_02');
        stop(twice.agent, 'done');
        expect(twice.seen().acceptedAsVerdict).toBe(false);
    });

    it('lets the answer given after a NEEDS_CONTEXT supersede it, by Handback or by final message', () => {
        const needs = 'status: NEEDS_CONTEXT\nmissing-source: SRC-S5\nreason: not delivered';
        const answer = (id: string) => `verdict: approved\n${block(id)}`;
        const asked = () => {
            const run = review();
            transcript(run.agent, [run.prompt]);
            handback(run.agent, needs, 'toolu_01');
            stop(run.agent, 'I asked for context.');
            expect(run.seen()).toMatchObject({ status: 'pending', reason: 'needs-context' });
            return run;
        };
        const byHandback = asked();
        handback(byHandback.agent, answer(byHandback.reserved.dispatchId), 'toolu_02');
        stop(byHandback.agent, 'Delivered.');
        expect(byHandback.seen()).toMatchObject({ status: 'accredited', result: 'clean' });

        const byMessage = asked();
        // A redelivery of the first stop changes nothing.
        stop(byMessage.agent, 'I asked for context.');
        expect(byMessage.seen()).toMatchObject({ status: 'pending', reason: 'needs-context' });
        stop(byMessage.agent, answer(byMessage.reserved.dispatchId));
        expect(byMessage.seen()).toMatchObject({ status: 'accredited', result: 'clean' });

        // A block in the very turn that asked for context still contradicts it.
        const sameTurn = review();
        transcript(sameTurn.agent, [sameTurn.prompt]);
        handback(sameTurn.agent, needs);
        stop(sameTurn.agent, block(sameTurn.reserved.dispatchId));
        expect(sameTurn.seen().acceptedAsVerdict).toBe(false);

        // The transcript still ending in the request is a delayed write, not a second final.
        const delayed = review();
        transcript(delayed.agent, [delayed.prompt, finalLine(delayed.agent, needs)]);
        stop(delayed.agent, needs);
        expect(delayed.seen()).toMatchObject({ status: 'pending', reason: 'needs-context' });
        stop(delayed.agent, answer(delayed.reserved.dispatchId));
        expect(delayed.seen()).toMatchObject({ status: 'accredited', result: 'clean' });
    });

    it('keeps NEEDS_CONTEXT pending and never stores the report text or the prompt', () => {
        const run = review();
        const secret = 'zebra-private-sentence';
        transcript(run.agent, [userLine(run.agent, `${run.reserved.header}\n${secret}`)]);
        stop(run.agent, `status: NEEDS_CONTEXT\nmissing-source: ${secret}\nreason: ${secret}`);
        expect(run.seen()).toMatchObject({ status: 'pending', reason: 'needs-context', acceptedAsVerdict: false });
        const report = `${secret}\nverdict: approved\n${block(run.reserved.dispatchId)}`;
        const result = stop(run.agent, report);
        expect(run.seen().acceptedAsVerdict).toBe(true);
        expect(writtenState(repo.root, repo.bound)).not.toContain(secret);
        expect(result.stderr).not.toContain(secret);
    });

    it('writes the receipt only at the bound worktree, from the origin checkout without --cwd', () => {
        const linked = makeNativeRepo({ linked: true });
        try {
            fs.writeFileSync(path.join(linked.bound, 'change.txt'), 'candidate only in the worktree');
            const reserved = reserve(linked.bound, linked.runId, 'claude-code', SESSION, reviewArgs());
            const agent = nextAgent();
            const value = (event: string, extra: Record<string, unknown> = {}) => ({ ...payload(event, agent, extra), cwd: linked.root });
            const file = transcript(agent, [userLine(agent, `${reserved.header}\nReview.`)]);
            hook('start', value('SubagentStart'), linked.root, []);
            const report = block(reserved.dispatchId);
            const stopValue = value('SubagentStop', { agent_transcript_path: file, last_assistant_message: report });
            const clone = path.join(tempConfig('awm-clone-'), 'clone');
            linked.git('clone', '-q', linked.root, clone);
            hook('stop', stopValue, clone, []);
            expect(receiptsAt(linked.bound, linked.runId)).toEqual([]);
            hook('stop', stopValue, linked.root, []);
            expect(receiptsAt(linked.bound, linked.runId)).toEqual([`${reserved.dispatchId}.json`]);
            expect(receiptsAt(linked.root, linked.runId)).toEqual([]);
            expect(receiptsAt(clone, linked.runId)).toEqual([]);
            expect(verdictOf(linked.bound, linked.runId, reserved.dispatchId).acceptedAsVerdict).toBe(true);
            fs.rmSync(path.dirname(clone), { recursive: true, force: true });
            // A correction after the verdict makes it stale: the candidate is no longer the reviewed one.
            fs.writeFileSync(path.join(linked.bound, 'change.txt'), 'corrected');
            expect(verdictOf(linked.bound, linked.runId, reserved.dispatchId)).toMatchObject({ status: 'stale-candidate', acceptedAsVerdict: false });
        } finally { linked.cleanup(); }
    });

    /** Every recorded event of one type that belongs to a dispatch. */
    const eventsOf = (type: string, dispatchId: string) => readRun(repo.bound, repo.runId).events
        .filter((event) => event.type === type && event.ids.dispatch === dispatchId);

    it('records phase, role and round, and one review.end for every distinct way a review ends', () => {
        const withoutPhase = reviewArgs().filter((value, index, all) => value !== '--phase' && all[index - 1] !== '--phase');
        const refused = runCli(['cycle', 'reserve', '--run', repo.runId, '--session', SESSION, ...withoutPhase], repo.root);
        expect(refused).toMatchObject({ status: 1, stdout: '' });
        expect(refused.stderr).toContain('--phase');

        const silent = review();
        transcript(silent.agent, [silent.prompt]);
        stop(silent.agent, 'Finished, nothing to add.');
        stop(silent.agent, 'Finished, nothing to add.');
        const id = silent.reserved.dispatchId;
        expect(eventsOf('review.start', id)).toEqual([expect.objectContaining({ phase: 'build', data: expect.objectContaining({ role: 'code-quality', round: 1 }) })]);
        const ends = () => eventsOf('review.end', id).map((event) => [event.phase, event.data.outcome, event.candidate]);
        expect(ends()).toEqual([['build', 'no-response', silent.reserved.candidateDigest]]);

        const other = review();
        const wrong = review();
        transcript(wrong.agent, [wrong.prompt]);
        stop(wrong.agent, block(other.reserved.dispatchId));
        expect(eventsOf('review.end', wrong.reserved.dispatchId).map((event) => event.data.outcome)).toEqual(['unknown']);

        const implementation = reserve(repo.root, repo.runId, 'claude-code', SESSION, implementationArgs);
        const implementer = nextAgent();
        start(implementer);
        transcript(implementer, [userLine(implementer, `${implementation.header}\nImplement.`)]);
        stop(implementer, 'status: DONE');
        const own = reserve(repo.root, repo.runId, 'claude-code', SESSION, reviewArgs(implementation.dispatchId));
        transcript(implementer, [userLine(implementer, `${own.header}\nReview.`)]);
        stop(implementer, block(own.dispatchId));
        stop(implementer, block(own.dispatchId));
        expect(eventsOf('review.end', own.dispatchId).map((event) => event.data.outcome)).toEqual(['unknown']);

        // A later, different final closes it for good: a second end, never a rewrite of the first.
        transcript(silent.agent, [silent.prompt]);
        stop(silent.agent, block(id));
        expect(ends().map(([, outcome]) => outcome)).toEqual(['no-response', 'unknown']);
        expect(silent.seen()).toMatchObject({ status: 'invalidated', reason: 'conflicting-final', acceptedAsVerdict: false });
    });

    it('records the usage of every call under its role, on a monotonic interval, without adding anything up', () => {
        const run = review();
        const id = run.reserved.dispatchId;
        const report = block(id);
        transcript(run.agent, [run.prompt,
            assistantLine(run.agent, [{ type: 'tool_use', id: 'toolu_9', name: 'Read', input: {} }], 'tool_use', 'msg_1'),
            assistantLine(run.agent, [{ type: 'text', text: report }], 'end_turn', 'msg_2')]);
        stop(run.agent, report);
        const usage = eventsOf('usage', id);
        const role = usage.filter((event) => event.data.level === 'role');
        const calls = usage.filter((event) => event.data.level === 'call');
        expect(role).toHaveLength(1);
        expect(role[0]).toMatchObject({ origin: 'provider', data: { callId: id, calls: 2, inputTokens: null, outputTokens: null, source: 'provider' } });
        expect(role[0].data).toMatchObject({ durationMs: expect.any(Number), startedMs: expect.any(Number), endedMs: expect.any(Number), clock: expect.any(String), captureMs: expect.any(Number) });
        expect(role[0].data).not.toHaveProperty('parentId');
        expect(calls.map((event) => event.data)).toEqual([1, 2].map(() => expect.objectContaining({
            parentId: id, calls: 1, inputTokens: 10, outputTokens: 5, cacheReadTokens: 100, cacheWriteTokens: 0, observedModel: 'claude-sonnet-4-6', cost: null,
        })));
        expect(new Set(calls.map((event) => event.data.callId)).size).toBe(2);
        const account = accountUsage(usage);
        expect(account.inputTokens).toEqual({ total: 20, known: 20, unknown: 0 });
        expect(account.calls.total).toBe(2);
        expect(account.busyMs.total).toBe(role[0].data.durationMs);
        expect(account.elapsedMs).toBe(role[0].data.durationMs);
        expect(account.cost.total).toBeNull();
    });

    it('records the sources and bytes delivered to a child, and each request for more context', () => {
        const run = review();
        const id = run.reserved.dispatchId;
        const prompt = `${run.reserved.header}\nReview slice S5.\nsources: SRC-S5, SRC-D4, CTX-PROCESS-001, SRC-S5\nprivate-briefing-words`;
        transcript(run.agent, [userLine(run.agent, prompt)]);
        stop(run.agent, 'status: NEEDS_CONTEXT\nmissing-source: SRC-NATIVE\nreason: private-reason-words');
        const report = block(id);
        stop(run.agent, report);
        const context = eventsOf('context', id).map((event) => event.data);
        expect(context).toEqual(expect.arrayContaining([
            expect.objectContaining({ sourceIds: ['SRC-S5', 'SRC-D4', 'CTX-PROCESS-001'], bytes: Buffer.byteLength(prompt, 'utf8'), retrievedIds: null, captureMs: expect.any(Number) }),
            expect.objectContaining({ sourceIds: ['SRC-NATIVE'], expansions: 1, bytes: null }),
        ]));
        expect(context).toHaveLength(2);
        expect(writtenState(repo.root, repo.bound)).not.toMatch(/private-briefing-words|private-reason-words/);
    });

    it('records nothing when two checkouts answer for one session, or when the index is stale', () => {
        const other = makeNativeRepo();
        try {
            reserve(other.root, other.runId, 'claude-code', SESSION, reviewArgs());
            const run = review();
            transcript(run.agent, [run.prompt]);
            const value = payload('SubagentStop', run.agent, { agent_transcript_path: childPath(run.agent), stop_hook_active: false, last_assistant_message: block(run.reserved.dispatchId) });
            hook('stop', value, repo.root, [], { CLAUDE_PROJECT_DIR: other.root });
            expect(receiptsAt(repo.root, repo.runId)).toEqual([]);
            expect(receiptsAt(other.root, other.runId)).toEqual([]);

            const sessions = path.join(repo.root, '.git', 'awm', 'cycles', 'sessions');
            const [pointer] = fs.readdirSync(sessions);
            const file = path.join(sessions, pointer);
            const valid = fs.readFileSync(file, 'utf8');
            const parsed = JSON.parse(valid) as { generation: number };
            fs.writeFileSync(file, JSON.stringify({ ...parsed, generation: parsed.generation - 1 }));
            hook('stop', value, repo.root, []);
            expect(receiptsAt(repo.root, repo.runId)).toEqual([]);

            // Control: the same event, once the index is current and only one checkout answers.
            fs.writeFileSync(file, valid);
            hook('stop', value, repo.root, []);
            expect(receiptsAt(repo.root, repo.runId)).toEqual([`${run.reserved.dispatchId}.json`]);
        } finally { other.cleanup(); }
    });

    it('accredits once a Handback confirmed by the normalized report, launching nothing but git and adding no dispatch', () => {
        const run = review();
        const id = run.reserved.dispatchId;
        transcript(run.agent, [run.prompt]);
        const log = path.join(configDir, 'launched.log');
        const preload = path.join(configDir, 'record-launches.cjs');
        fs.writeFileSync(preload, `
const fs = require('fs'); const childProcess = require('child_process'); const net = require('net');
const note = (value) => fs.appendFileSync(${JSON.stringify(log)}, value + '\\n');
// The program's name, not its path: on Windows the CLI launches git.exe by full path, which may hold spaces.
for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
    const real = childProcess[name];
    childProcess[name] = function (...args) {
        const launched = name === 'exec' || name === 'execSync' ? String(args[0]).split(' ')[0] : String(args[0]);
        note('process ' + require('path').win32.basename(launched).replace(/\\.(exe|com|cmd|bat)$/i, ''));
        return real.apply(this, args);
    };
}
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) { note('network'); return connect.apply(this, args); };
`);
        const env = { NODE_OPTIONS: `--require=${JSON.stringify(preload)}` };
        const records = () => fs.readdirSync(path.join(repo.root, '.git', 'awm', 'cycles', repo.runId, 'native')).filter((name) => name.startsWith('dispatch-')).sort();
        const before = records();
        const report = `verdict: approved\n${block(id)}`;
        hook('handback', payload('PostToolUse', run.agent, { tool_name: 'SubagentHandback', tool_use_id: 'toolu_01', tool_input: { message: report }, tool_response: {} }), repo.root, ['--cwd', repo.root], env);
        hook('stop', payload('SubagentStop', run.agent, { agent_transcript_path: childPath(run.agent), stop_hook_active: false, last_assistant_message: `Report delivered to the caller.\n\n${report}\n` }), repo.root, ['--cwd', repo.root], env);
        expect(run.seen()).toMatchObject({ acceptedAsVerdict: true, result: 'clean' });
        expect(receiptsAt(repo.bound, repo.runId)).toEqual([`${id}.json`]);
        expect(eventsOf('review.end', id).map((event) => event.data.outcome)).toEqual(['clean']);
        expect(records()).toEqual(before);
        const launched = fs.readFileSync(log, 'utf8').trim().split('\n');
        expect([...new Set(launched)]).toEqual(['process git']);
    });
});
