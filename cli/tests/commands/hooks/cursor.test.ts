import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { canCreateSymlinks } from '../../helpers/platform';
import { readRun } from '../../../src/core/audit/read';
import { captureCursorStop, refreshPendingCursor } from '../../../src/core/evidence/cursor-verdict';
import { block, implementationArgs, makeNativeRepo, receiptsAt, reserve, reviewArgs, runCli, tempConfig, verdictOf, type NativeRepo, type Reserved } from '../../helpers/native-fixture';

describe('installHook / computeHookStatus / uninstallHook — Cursor adapter', () => {
    let tmpHome: string;
    let tmpRegistry: string;
    let hooksJson: string;
    let cursorScriptsDir: string;
    let originalHome: string | undefined;
    let originalAwmHome: string | undefined;

    beforeEach(() => {
        tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-cursor-hooks-'));
        tmpRegistry = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-cursor-registry-'));
        hooksJson = path.join(tmpHome, '.cursor/hooks.json');
        cursorScriptsDir = path.join(tmpHome, '.awm/hooks/cursor');

        originalHome = process.env.HOME;
        originalAwmHome = process.env.AWM_HOME;
        process.env.HOME = tmpHome;
        process.env.AWM_HOME = path.join(tmpHome, '.awm');
        jest.resetModules();
    });

    afterEach(() => {
        fs.rmSync(tmpHome, { recursive: true, force: true });
        fs.rmSync(tmpRegistry, { recursive: true, force: true });
        if (originalHome === undefined) delete process.env.HOME;
        else process.env.HOME = originalHome;
        if (originalAwmHome === undefined) delete process.env.AWM_HOME;
        else process.env.AWM_HOME = originalAwmHome;
    });

    function writeRegistry(content = '#!/usr/bin/env node\nconsole.log("{}")') {
        const regHooks = path.join(tmpRegistry, 'hooks');
        const regSkill = path.join(tmpRegistry, 'skills/using-awm');
        fs.mkdirSync(regHooks, { recursive: true });
        fs.mkdirSync(regSkill, { recursive: true });
        for (const name of ['cursor-session-start', 'cursor-pre-compact', 'cursor-post-tool-use']) {
            fs.writeFileSync(path.join(regHooks, name), content, { mode: 0o755 });
        }
        fs.writeFileSync(path.join(regSkill, 'SKILL.md'), '---\nname: using-awm\n---\nMUST invoke skills.\n');
    }

    function installOpts(over: Record<string, unknown> = {}) {
        return {
            agent: 'cursor' as const,
            registryRoot: tmpRegistry,
            installMethod: 'copy' as const,
            baselineRegistryVersion: '4.9.0',
            ...over,
        };
    }

    function awmEntries() {
        return {
            sessionStart: [
                { command: path.join(cursorScriptsDir, 'session-start') },
                { command: 'awm hooks entry-receipt --agent cursor' },
            ],
            preCompact: [{ command: path.join(cursorScriptsDir, 'pre-compact') }],
            postToolUse: [{ command: path.join(cursorScriptsDir, 'post-tool-use') }],
            subagentStop: [{ command: 'awm hooks cursor-subagent-stop' }],
        };
    }

    it('merges three AWM events and preserves non-AWM entries', () => {
        fs.mkdirSync(path.dirname(hooksJson), { recursive: true });
        fs.writeFileSync(hooksJson, JSON.stringify({
            version: 1,
            hooks: {
                sessionStart: [{ command: '/user/custom-start' }],
                stop: [{ command: 'echo stop' }],
            },
        }));
        writeRegistry();

        const { installHook } = require('../../../src/commands/hooks/install');
        installHook(installOpts());

        const cfg = JSON.parse(fs.readFileSync(hooksJson, 'utf8'));
        expect(cfg.version).toBe(1);
        expect(cfg.hooks.stop).toEqual([{ command: 'echo stop' }]);
        expect(cfg.hooks.sessionStart).toEqual([
            { command: '/user/custom-start' },
            { command: path.join(cursorScriptsDir, 'session-start') },
            { command: 'awm hooks entry-receipt --agent cursor' },
        ]);
        expect(cfg.hooks.preCompact).toEqual([{ command: path.join(cursorScriptsDir, 'pre-compact') }]);
        expect(cfg.hooks.postToolUse).toEqual([{ command: path.join(cursorScriptsDir, 'post-tool-use') }]);
        expect(fs.existsSync(path.join(cursorScriptsDir, 'session-start'))).toBe(true);
        expect(fs.readFileSync(path.join(cursorScriptsDir, 'using-awm.md'), 'utf8')).toContain('MUST invoke skills.');
    });

    it('installs cleanly with no pre-existing hooks.json and backs up on replace', () => {
        writeRegistry();
        const { installHook } = require('../../../src/commands/hooks/install');
        const first = installHook(installOpts({ installMethod: 'symlink' }));
        expect(first.status).toBe('installed');
        expect(first.backupPath).toBeNull();

        const cfg = JSON.parse(fs.readFileSync(hooksJson, 'utf8'));
        expect(cfg).toEqual({ version: 1, hooks: awmEntries() });
        expect(fs.lstatSync(path.join(cursorScriptsDir, 'session-start')).isSymbolicLink()).toBe(true);

        fs.writeFileSync(hooksJson, JSON.stringify({ version: 1, hooks: { sessionStart: [] } }, null, 2));
        const second = installHook(installOpts());
        expect(second.status).toBe('installed');
        expect(second.backupPath).toMatch(/hooks\.json\..*\.bak$/);
    });

    it('fails when registry lacks cursor-session-start', () => {
        const regHooks = path.join(tmpRegistry, 'hooks');
        fs.mkdirSync(regHooks, { recursive: true });
        fs.writeFileSync(path.join(regHooks, 'cursor-pre-compact'), 'x', { mode: 0o755 });
        fs.writeFileSync(path.join(regHooks, 'cursor-post-tool-use'), 'x', { mode: 0o755 });
        fs.mkdirSync(path.join(tmpRegistry, 'skills/using-awm'), { recursive: true });
        fs.writeFileSync(path.join(tmpRegistry, 'skills/using-awm/SKILL.md'), '---\nname: using-awm\n---\n');

        const { installHook } = require('../../../src/commands/hooks/install');
        expect(() => installHook(installOpts())).toThrow(/Cursor hook source missing/);
        expect(fs.existsSync(hooksJson)).toBe(false);
    });

    it('refuses invalid JSON, unknown version, and duplicate AWM entries without writing', () => {
        writeRegistry();
        fs.mkdirSync(path.dirname(hooksJson), { recursive: true });

        fs.writeFileSync(hooksJson, '{not json');
        const beforeBad = fs.readFileSync(hooksJson, 'utf8');
        const { installHook } = require('../../../src/commands/hooks/install');
        expect(() => installHook(installOpts())).toThrow(/not valid JSON/);
        expect(fs.readFileSync(hooksJson, 'utf8')).toBe(beforeBad);

        fs.writeFileSync(hooksJson, JSON.stringify({ version: 2, hooks: {} }));
        const beforeVer = fs.readFileSync(hooksJson, 'utf8');
        expect(() => installHook(installOpts())).toThrow(/unsupported hooks\.json version/);
        expect(fs.readFileSync(hooksJson, 'utf8')).toBe(beforeVer);

        const dup = {
            version: 1,
            hooks: {
                sessionStart: [
                    { command: path.join(cursorScriptsDir, 'session-start') },
                    { command: path.join(cursorScriptsDir, 'session-start') },
                ],
            },
        };
        fs.writeFileSync(hooksJson, JSON.stringify(dup, null, 2));
        const beforeDup = fs.readFileSync(hooksJson, 'utf8');
        expect(() => installHook(installOpts())).toThrow(/multiple AWM sessionStart/);
        expect(fs.readFileSync(hooksJson, 'utf8')).toBe(beforeDup);
        expect(fs.existsSync(path.join(tmpHome, '.awm/backups'))).toBe(false);
    });

    it('aborts when an event key is present but not an array', () => {
        writeRegistry();
        fs.mkdirSync(path.dirname(hooksJson), { recursive: true });
        fs.writeFileSync(hooksJson, JSON.stringify({ version: 1, hooks: { sessionStart: { command: 'x' } } }));
        const before = fs.readFileSync(hooksJson, 'utf8');
        const { installHook } = require('../../../src/commands/hooks/install');
        expect(() => installHook(installOpts())).toThrow(/must be an array/);
        expect(fs.readFileSync(hooksJson, 'utf8')).toBe(before);
    });

    it('prunes dead AWM entries from another AWM_HOME and preserves live parallels', () => {
        writeRegistry();
        const dead = '/tmp/awm-gone-never/hooks/cursor/session-start';
        const liveOther = path.join(tmpHome, '.awm-other/hooks/cursor/session-start');
        fs.mkdirSync(path.dirname(liveOther), { recursive: true });
        fs.writeFileSync(liveOther, '#!/usr/bin/env node\n', { mode: 0o755 });

        fs.mkdirSync(path.dirname(hooksJson), { recursive: true });
        fs.writeFileSync(hooksJson, JSON.stringify({
            version: 1,
            hooks: {
                sessionStart: [
                    { command: dead },
                    { command: liveOther },
                ],
            },
        }, null, 2));

        const { installHook } = require('../../../src/commands/hooks/install');
        installHook(installOpts());

        const cfg = JSON.parse(fs.readFileSync(hooksJson, 'utf8'));
        expect(cfg.hooks.sessionStart.map((e: { command: string }) => e.command)).toEqual([
            liveOther,
            path.join(cursorScriptsDir, 'session-start'),
            'awm hooks entry-receipt --agent cursor',
        ]);
    });

    it('is idempotent when nothing changed', () => {
        writeRegistry();
        const { installHook } = require('../../../src/commands/hooks/install');
        const first = installHook(installOpts());
        expect(first.status).toBe('installed');
        const contentBefore = fs.readFileSync(hooksJson, 'utf8');
        const mtimeBefore = fs.statSync(hooksJson).mtimeMs;
        const second = installHook(installOpts());
        expect(second.status).toBe('already-up-to-date');
        expect(second.backupPath).toBeNull();
        expect(fs.readFileSync(hooksJson, 'utf8')).toBe(contentBefore);
        expect(fs.statSync(hooksJson).mtimeMs).toBe(mtimeBefore);
    });

    it.each([
        [false, 'pending-first-run'],
        [true, 'healthy'],
    ])('derives trust from heartbeat (present=%s → %s)', (heartbeat, expected) => {
        fs.mkdirSync(cursorScriptsDir, { recursive: true });
        const scriptPath = path.join(cursorScriptsDir, 'session-start');
        fs.writeFileSync(scriptPath, '#!/usr/bin/env node\n', { mode: 0o755 });
        fs.writeFileSync(path.join(cursorScriptsDir, 'using-awm.md'), '# using-awm\n');
        fs.mkdirSync(path.dirname(hooksJson), { recursive: true });
        fs.writeFileSync(hooksJson, JSON.stringify({ version: 1, hooks: awmEntries() }, null, 2));
        if (heartbeat) {
            fs.writeFileSync(
                path.join(cursorScriptsDir, 'heartbeat.json'),
                JSON.stringify({ hash: crypto.createHash('sha256').update(fs.readFileSync(scriptPath)).digest('hex') }),
            );
        }
        const { computeHookStatus } = require('../../../src/commands/hooks/status');
        expect(computeHookStatus('cursor').trust).toBe(expected);
    });

    it('reports stale trust when heartbeat hash mismatches', () => {
        fs.mkdirSync(cursorScriptsDir, { recursive: true });
        const scriptPath = path.join(cursorScriptsDir, 'session-start');
        fs.writeFileSync(scriptPath, '#!/usr/bin/env node\n', { mode: 0o755 });
        fs.writeFileSync(path.join(cursorScriptsDir, 'using-awm.md'), '# using-awm\n');
        fs.writeFileSync(path.join(cursorScriptsDir, 'heartbeat.json'), JSON.stringify({ hash: 'deadbeef' }));
        fs.mkdirSync(path.dirname(hooksJson), { recursive: true });
        fs.writeFileSync(hooksJson, JSON.stringify({ version: 1, hooks: awmEntries() }, null, 2));
        const { computeHookStatus } = require('../../../src/commands/hooks/status');
        const status = computeHookStatus('cursor');
        expect(status.trust).toBe('stale');
        expect(status.overall).toBe('DEGRADED');
    });

    it('refuses install when baseline registry is below 4.9.0 and accepts 4.9.0', () => {
        writeRegistry();
        const { installHook } = require('../../../src/commands/hooks/install');
        expect(() => installHook(installOpts({ baselineRegistryVersion: '4.8.1' })))
            .toThrow("Cursor hooks require baseline registry >= 4.9.0; installed is 4.8.1. Run 'awm update -y'.");
        expect(fs.existsSync(hooksJson)).toBe(false);
        expect(installHook(installOpts({ baselineRegistryVersion: '4.9.0' })).status).toBe('installed');
    });

    it('shouldDisableDeferredReanchor follows R16.2 thresholds', () => {
        const { shouldDisableDeferredReanchor } = require('../../../src/commands/hooks/cursor');
        expect(shouldDisableDeferredReanchor({ deliveryVerified: false, p95Ms: 10 })).toBe(true);
        expect(shouldDisableDeferredReanchor({ deliveryVerified: true, p95Ms: 51 })).toBe(true);
        expect(shouldDisableDeferredReanchor({ deliveryVerified: true, p95Ms: 50 })).toBe(false);
    });

    it('omits deferred events when disableDeferredReanchor is set', () => {
        writeRegistry();
        const { installHook } = require('../../../src/commands/hooks/install');
        installHook(installOpts({ disableDeferredReanchor: true }));
        const cfg = JSON.parse(fs.readFileSync(hooksJson, 'utf8'));
        expect(cfg.hooks.sessionStart).toEqual(awmEntries().sessionStart);
        expect(cfg.hooks.preCompact).toBeUndefined();
        expect(cfg.hooks.postToolUse).toBeUndefined();
        expect(fs.existsSync(path.join(cursorScriptsDir, 'session-start'))).toBe(true);
        expect(fs.existsSync(path.join(cursorScriptsDir, 'pre-compact'))).toBe(false);
    });

    it('uninstall removes only AWM Cursor entries', () => {
        writeRegistry();
        const { installHook } = require('../../../src/commands/hooks/install');
        const { uninstallHook } = require('../../../src/commands/hooks/uninstall');
        installHook(installOpts());
        const current = JSON.parse(fs.readFileSync(hooksJson, 'utf8'));
        current.hooks.sessionStart.unshift({ command: '/user/keep' });
        fs.writeFileSync(hooksJson, JSON.stringify(current, null, 2));

        const result = uninstallHook({ agent: 'cursor' });
        expect(result.status).toBe('uninstalled');
        const cfg = JSON.parse(fs.readFileSync(hooksJson, 'utf8'));
        expect(cfg.hooks.sessionStart).toEqual([{ command: '/user/keep' }]);
        expect(cfg.hooks.preCompact).toBeUndefined();
        expect(cfg.hooks.postToolUse).toBeUndefined();
    });
});

describe('Cursor IDE subagentStop verdict capture', () => {
    const CONVERSATION = '5f0c2a7e-1b7d-4a53-9d0c-2f4b8e6a1c90';
    let repo: NativeRepo;
    let command: string[];
    let project: string;
    let counter = 0;

    beforeEach(() => {
        jest.resetModules();
        repo = makeNativeRepo();
        const registry = path.join(repo.home, 'registry');
        fs.mkdirSync(path.join(registry, 'hooks'), { recursive: true });
        for (const name of ['cursor-session-start', 'cursor-pre-compact', 'cursor-post-tool-use']) fs.writeFileSync(path.join(registry, 'hooks', name), '#!/bin/sh\n', { mode: 0o755 });
        fs.mkdirSync(path.join(registry, 'skills', 'using-awm'), { recursive: true });
        fs.writeFileSync(path.join(registry, 'skills', 'using-awm', 'SKILL.md'), '---\nname: using-awm\n---\nbody');
        const { installHook } = require('../../../src/commands/hooks/install');
        installHook({ agent: 'cursor', registryRoot: registry, installMethod: 'copy', baselineRegistryVersion: '4.9.0' });
        const hooks = JSON.parse(fs.readFileSync(path.join(repo.home, '.cursor', 'hooks.json'), 'utf8')).hooks;
        expect(hooks.subagentStop).toEqual([{ command: 'awm hooks cursor-subagent-stop' }]);
        command = (hooks.subagentStop[0].command as string).split(' ').slice(1);
        project = path.join(repo.home, '.cursor', 'projects', 'repo', 'agent-transcripts', CONVERSATION);
        fs.mkdirSync(path.join(project, 'subagents'), { recursive: true });
        fs.writeFileSync(path.join(project, `${CONVERSATION}.jsonl`), '');
    });
    afterEach(() => repo.cleanup());

    const parentFile = () => path.join(project, `${CONVERSATION}.jsonl`);
    const childFile = () => path.join(project, 'subagents', `${CONVERSATION.slice(0, 8)}-${counter++}.jsonl`);
    const user = (text: string) => JSON.stringify({ role: 'user', message: { content: [{ type: 'text', text: `<user_query>\n${text}\n</user_query>` }] } });
    const assistant = (text: string) => JSON.stringify({ role: 'assistant', message: { content: [{ type: 'text', text }] } });
    const write = (file: string, lines: string[]) => fs.writeFileSync(file, lines.map((line) => `${line}\n`).join(''));

    const review = (implementer = 'parent') => reserve(repo.root, repo.runId, 'cursor', CONVERSATION, reviewArgs(implementer));
    const event = (header: string, file: string, extra: Record<string, unknown> = {}) => ({
        hook_event_name: 'subagentStop', conversation_id: CONVERSATION, task: `${header}\nReview slice S5.`, status: 'completed',
        summary: 'Reviewed the slice.', agent_transcript_path: file, transcript_path: parentFile(), cursor_version: '2.4.0',
        workspace_roots: [repo.root], ...extra,
    });
    function stop(value: unknown, cwd = repo.root, env: Record<string, string> = { CURSOR_VERSION: '2.4.0' }) {
        const result = runCli(command, cwd, JSON.stringify(value), env);
        expect({ status: result.status, stdout: result.stdout }).toEqual({ status: 0, stdout: '{}\n' });
        return result;
    }
    const seen = (dispatchId: string) => verdictOf(repo.root, repo.runId, dispatchId);

    it('accredits only a completed child whose task, initial prompt and terminal block match', () => {
        const attempt = (child: (header: string, id: string) => string, task?: (header: string) => string, summary?: (id: string) => string) => {
            const reserved = review();
            const file = childFile();
            write(file, [user(`${reserved.header}\nReview.`), assistant(child(reserved.header, reserved.dispatchId))]);
            stop(event(task ? task(reserved.header) : reserved.header, file, summary ? { summary: summary(reserved.dispatchId) } : {}));
            return seen(reserved.dispatchId);
        };
        const other = review();
        const cursorStops = [
            attempt((_header, id) => `verdict: approved\n${block(id)}`),
            attempt(() => 'Looks good.', undefined, (id) => `clean ${block(id)}`.slice(0, 5)),
            attempt((_header, id) => block(id), () => other.header),
            attempt(() => block(other.dispatchId)),
        ];
        expect(cursorStops.map(item => item.acceptedAsVerdict)).toEqual([true, false, false, false]);
        expect(cursorStops[0]).toMatchObject({ status: 'accredited', assurance: 'local-bound', findingCount: 0 });
        expect(receiptsAt(repo.root, repo.runId)).toEqual([`${cursorStops[0].dispatchId}.json`]);
    });

    it('rejects the implementer transcript even with a valid review prompt and block', () => {
        const implementation = reserve(repo.root, repo.runId, 'cursor', CONVERSATION, implementationArgs);
        const file = childFile();
        write(file, [user(`${implementation.header}\nImplement.`), assistant('status: DONE')]);
        stop(event(implementation.header, file));
        expect(seen(implementation.dispatchId).status).toBe('implementer-registered');
        const reserved = review(implementation.dispatchId);
        write(file, [user(`${reserved.header}\nReview.`), assistant(block(reserved.dispatchId))]);
        stop(event(reserved.header, file));
        expect(seen(reserved.dispatchId).acceptedAsVerdict).toBe(false);
        expect(receiptsAt(repo.root, repo.runId)).toEqual([]);
    });

    it('rejects the parent file, aliases, a missing path, an unknown transcript format, an error status and a contradicting summary', () => {
        const attempt = (prepare: (reserved: Reserved, file: string) => Record<string, unknown> | void) => {
            const reserved = review();
            const file = childFile();
            write(file, [user(`${reserved.header}\nReview.`), assistant(block(reserved.dispatchId))]);
            const extra = prepare(reserved, file) ?? {};
            stop(event(reserved.header, file, extra));
            return seen(reserved.dispatchId).acceptedAsVerdict;
        };
        // Control: the same setup without any alteration does accredit.
        expect(attempt(() => {})).toBe(true);
        const parent = attempt((reserved) => {
            write(parentFile(), [user(`${reserved.header}\nReview.`), assistant(block(reserved.dispatchId))]);
            return { agent_transcript_path: parentFile() };
        });
        const hardLink = attempt((_reserved, file) => { fs.linkSync(file, `${file}.alias.jsonl`); });
        const missing = attempt((_reserved, file) => ({ agent_transcript_path: `${file}.none` }));
        const outside = attempt((_reserved, file) => {
            const copy = path.join(repo.home, `outside-${CONVERSATION}.jsonl`);
            fs.copyFileSync(file, copy);
            return { agent_transcript_path: copy };
        });
        const unknownFormat = attempt((reserved, file) => { write(file, [JSON.stringify({ kind: 'turn', text: reserved.header }), JSON.stringify({ kind: 'reply', text: block(reserved.dispatchId) })]); });
        const unknownProtocol = attempt((reserved) => ({ task: `AWM-DISPATCH/2 ${reserved.dispatchId}\nReview.` }));
        const errored = attempt(() => ({ status: 'error' }));
        const contradicting = attempt((reserved) => ({ summary: block(reserved.dispatchId, 'changes-requested', ['F1']) }));
        const otherConversation = attempt(() => ({ conversation_id: 'another-conversation' }));
        expect([parent, hardLink, missing, outside, unknownFormat, unknownProtocol, errored, contradicting, otherConversation])
            .toEqual(Array.from({ length: 9 }, () => false));
        expect(receiptsAt(repo.root, repo.runId)).toHaveLength(1);
    });

    it('rejects a symlinked child and a second dispatch over an already accredited file', () => {
        const first = review();
        const file = childFile();
        write(file, [user(`${first.header}\nReview.`), assistant(block(first.dispatchId))]);
        stop(event(first.header, file));
        expect(seen(first.dispatchId).acceptedAsVerdict).toBe(true);
        const second = review();
        write(file, [user(`${second.header}\nReview.`), assistant(block(second.dispatchId))]);
        stop(event(second.header, file));
        expect(seen(second.dispatchId).acceptedAsVerdict).toBe(false);
        const third = review();
        const link = childFile();
        write(`${link}.target`, [user(`${third.header}\nReview.`), assistant(block(third.dispatchId))]);
        if (canCreateSymlinks) {
            fs.symlinkSync(`${link}.target`, link);
            stop(event(third.header, link));
            expect(seen(third.dispatchId).acceptedAsVerdict).toBe(false);
        }
    });

    it('re-reads a delayed final at consumption, bound to the same file, prefix and candidate', () => {
        const delayed = (mutate?: (file: string, reserved: Reserved) => void) => {
            const reserved = review();
            const file = childFile();
            write(file, [user(`${reserved.header}\nReview.`)]);
            stop(event(reserved.header, file));
            expect(seen(reserved.dispatchId)).toMatchObject({ status: 'pending', acceptedAsVerdict: false });
            if (mutate) mutate(file, reserved);
            else fs.appendFileSync(file, `${assistant(block(reserved.dispatchId))}\n`);
            return { reserved, file, view: seen(reserved.dispatchId) };
        };
        const completed = delayed();
        expect(completed.view.acceptedAsVerdict).toBe(true);
        expect(seen(completed.reserved.dispatchId).acceptedAsVerdict).toBe(true);
        expect(receiptsAt(repo.root, repo.runId)).toEqual([`${completed.reserved.dispatchId}.json`]);
        const full = (reserved: Reserved, prompt = 'Review.') => `${user(`${reserved.header}\n${prompt}`)}\n${assistant(block(reserved.dispatchId))}\n`;
        const replaced = delayed((file, reserved) => { fs.writeFileSync(`${file}.new`, full(reserved)); fs.renameSync(`${file}.new`, file); });
        const rewritten = delayed((file, reserved) => fs.writeFileSync(file, full(reserved, 'Rewritten prompt.')));
        const changedCandidate = delayed((file, reserved) => {
            fs.appendFileSync(file, `${assistant(block(reserved.dispatchId))}\n`);
            fs.writeFileSync(path.join(repo.root, 'late-change.txt'), 'x');
        });
        expect([replaced.view, rewritten.view, changedCandidate.view].map((item) => item.acceptedAsVerdict)).toEqual([false, false, false]);
        expect(receiptsAt(repo.root, repo.runId)).toEqual([`${completed.reserved.dispatchId}.json`]);
    });

    const pendingChild = () => {
        const reserved = review();
        const file = childFile();
        write(file, [user(`${reserved.header}\nReview.`)]);
        stop(event(reserved.header, file));
        expect(seen(reserved.dispatchId)).toMatchObject({ status: 'pending' });
        return { reserved, file, finish: () => fs.appendFileSync(file, `${assistant(block(reserved.dispatchId))}\n`) };
    };
    /** Runs `once` right before the child file is first opened: between its inspection and its read. */
    const beforeOpening = (file: string, once: () => void) => {
        const open = fs.openSync;
        let pending = true;
        return jest.spyOn(fs, 'openSync').mockImplementation(((target: fs.PathLike, ...rest: [any, any?]) => {
            // By name: the adapter opens the canonical path, which on macOS is spelled differently.
            if (pending && path.basename(String(target)) === path.basename(file)) { pending = false; once(); }
            return open(target, ...rest);
        }) as typeof fs.openSync);
    };

    it('keeps a delayed final pending while its file cannot be read or is still being written', () => {
        const run = pendingChild();
        const id = run.reserved.dispatchId;
        const status = () => {
            refreshPendingCursor(repo.root, repo.runId, id);
            jest.restoreAllMocks();
            return JSON.parse(fs.readFileSync(path.join(repo.root, '.git', 'awm', 'cycles', repo.runId, 'native', `dispatch-${id}.json`), 'utf8')).state;
        };
        fs.renameSync(run.file, `${run.file}.away`);
        expect(status()).toBe('pending');
        fs.renameSync(`${run.file}.away`, run.file);
        beforeOpening(run.file, () => { throw Object.assign(new Error('too many open files'), { code: 'EMFILE' }); });
        expect(status()).toBe('pending');
        run.finish();
        beforeOpening(run.file, () => fs.appendFileSync(run.file, '{"role":"assist'));
        expect(status()).toBe('accredited');
    });

    it('retries the stop itself when the child file grows while being read', () => {
        const reserved = review();
        const file = childFile();
        write(file, [user(`${reserved.header}\nReview.`), assistant(block(reserved.dispatchId))]);
        beforeOpening(file, () => fs.appendFileSync(file, '{"role":"assist'));
        try {
            expect(captureCursorStop({ cwds: [repo.root], value: event(reserved.header, file), home: repo.home }))
                .toMatchObject({ status: 'accredited' });
        } finally { jest.restoreAllMocks(); }
    });

    it('keeps NEEDS_CONTEXT pending until a completed stop brings the answer, and records the request', () => {
        const reserved = review();
        const id = reserved.dispatchId;
        const file = childFile();
        const needs = assistant('status: NEEDS_CONTEXT\nmissing-source: SRC-S5\nreason: absent');
        write(file, [user(`${reserved.header}\nReview.`), needs]);
        stop(event(reserved.header, file));
        expect(seen(id)).toMatchObject({ status: 'pending', reason: 'needs-context' });
        // The resumed child has written its answer but has not been reported finished.
        write(file, [user(`${reserved.header}\nReview.`), needs, user('Here is SRC-S5.'), assistant(block(id))]);
        expect(seen(id)).toMatchObject({ status: 'pending', acceptedAsVerdict: false });
        stop(event(reserved.header, file));
        expect(seen(id)).toMatchObject({ status: 'accredited', result: 'clean' });
        expect(readRun(repo.root, repo.runId).events.filter((item) => item.type === 'context' && item.ids.dispatch === id).map((item) => item.data))
            .toEqual(expect.arrayContaining([expect.objectContaining({ sourceIds: ['SRC-S5'], expansions: 1 })]));
    });

    it('works from the user hook directory and writes only at the bound worktree', () => {
        const linked = makeNativeRepo({ linked: true });
        try {
            const cursorHome = path.join(linked.home, '.cursor');
            const conversationDir = path.join(cursorHome, 'projects', 'repo', 'agent-transcripts', CONVERSATION, 'subagents');
            fs.mkdirSync(conversationDir, { recursive: true });
            fs.writeFileSync(path.join(linked.bound, 'change.txt'), 'worktree only');
            const reserved = reserve(linked.bound, linked.runId, 'cursor', CONVERSATION, reviewArgs());
            const file = path.join(conversationDir, 'child.jsonl');
            write(file, [user(`${reserved.header}\nReview.`), assistant(block(reserved.dispatchId))]);
            const value = { ...event(reserved.header, file), workspace_roots: [linked.root], transcript_path: null };
            stop(value, cursorHome);
            expect(receiptsAt(linked.bound, linked.runId)).toEqual([`${reserved.dispatchId}.json`]);
            expect(receiptsAt(linked.root, linked.runId)).toEqual([]);
        } finally { linked.cleanup(); }
    });

    const events = (type: string, dispatchId: string) => readRun(repo.root, repo.runId).events
        .filter((event) => event.type === type && event.ids.dispatch === dispatchId);
    /** A reservation, its child file and one stop event for it. */
    const child = (implementer = 'parent') => {
        const reserved = review(implementer);
        const file = childFile();
        write(file, [user(`${reserved.header}\nReview.`), assistant(block(reserved.dispatchId))]);
        return { reserved, file, value: event(reserved.header, file) };
    };

    it('never accredits a dispatch the host reported as failed or aborted, even if it later says completed', () => {
        const attempts = [
            { status: 'error' },
            { status: 'aborted' },
            { status: 'aborted', agent_transcript_path: null },
        ].map((extra) => {
            const run = child();
            stop({ ...run.value, ...extra });
            stop(run.value);
            expect(events('review.end', run.reserved.dispatchId).map((item) => item.data.outcome)).toEqual(['interrupted']);
            return seen(run.reserved.dispatchId);
        });
        expect(attempts.map((view) => [view.status, view.acceptedAsVerdict])).toEqual([1, 2, 3].map(() => ['interrupted', false]));
        expect(receiptsAt(repo.root, repo.runId)).toEqual([]);

        // An interruption reported after the accreditation withdraws it, transcript or not.
        const late = child();
        stop(late.value);
        expect(seen(late.reserved.dispatchId).acceptedAsVerdict).toBe(true);
        stop({ ...late.value, status: 'error', agent_transcript_path: null });
        expect(seen(late.reserved.dispatchId)).toMatchObject({ status: 'invalidated', reason: 'interrupted', acceptedAsVerdict: false });
        expect(receiptsAt(repo.root, repo.runId)).toEqual([]);
    });

    it('never accredits from a host that reports no usable version, and records the version it observed', () => {
        const refused = [undefined, '', 'latest', 172, '1.7.2; rm'].map((version) => {
            const run = child();
            stop({ ...run.value, cursor_version: version });
            return seen(run.reserved.dispatchId);
        });
        expect(refused.map((view) => [view.status, view.reason])).toEqual(refused.map(() => ['rejected', 'unknown-host-version']));
        expect(receiptsAt(repo.root, repo.runId)).toEqual([]);

        const run = child();
        stop({ ...run.value, cursor_version: '1.7.2' });
        const id = run.reserved.dispatchId;
        expect(seen(id).acceptedAsVerdict).toBe(true);
        const receipt = JSON.parse(fs.readFileSync(path.join(repo.root, '.awm', 'evidence', 'cycles', repo.runId, 'verdicts', `${id}.json`), 'utf8'));
        expect(receipt.hostVersion).toBe('1.7.2');
        expect(events('review.end', id)[0].data).toMatchObject({ outcome: 'clean', hostVersion: '1.7.2' });
    });

    it('does not lend the version of an earlier stop to one that reports none', () => {
        const run = child();
        write(run.file, [user(`${run.reserved.header}\nReview.`)]);
        stop(run.value);
        expect(seen(run.reserved.dispatchId).status).toBe('pending');
        write(run.file, [user(`${run.reserved.header}\nReview.`), assistant(block(run.reserved.dispatchId))]);
        stop({ ...run.value, cursor_version: undefined });
        expect(seen(run.reserved.dispatchId)).toMatchObject({ status: 'rejected', reason: 'unknown-host-version', acceptedAsVerdict: false });
        expect(receiptsAt(repo.root, repo.runId)).toEqual([]);
    });

    it('records the duration and the delivered prompt the event exposes, and no call or token counter', () => {
        const run = child();
        stop({ ...run.value, duration_ms: 1500, message_count: 9, tool_call_count: 4 });
        expect(events('usage', run.reserved.dispatchId).map((item) => item.data)).toEqual([expect.objectContaining({
            level: 'role', durationMs: 1500, calls: null, inputTokens: null, outputTokens: null, source: 'host',
        })]);
        expect(events('context', run.reserved.dispatchId).map((item) => item.data.bytes)).toEqual([Buffer.byteLength(`${run.reserved.header}\nReview.`, 'utf8')]);
    });

    it('requires the child transcript to sit in the project of the session transcript', () => {
        const move = (directory: string[]) => {
            const run = child();
            const file = path.join(repo.home, '.cursor', ...directory, path.basename(run.file));
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.renameSync(run.file, file);
            return { run, file };
        };
        const otherProject = move(['projects', 'another', 'agent-transcripts', CONVERSATION, 'subagents']);
        stop({ ...otherProject.run.value, agent_transcript_path: otherProject.file });
        expect(seen(otherProject.run.reserved.dispatchId).acceptedAsVerdict).toBe(false);
        const noProject = move(['elsewhere', CONVERSATION]);
        stop({ ...noProject.run.value, agent_transcript_path: noProject.file, transcript_path: null });
        expect(seen(noProject.run.reserved.dispatchId).acceptedAsVerdict).toBe(false);
        expect(receiptsAt(repo.root, repo.runId)).toEqual([]);
    });

    it('records nothing from another clone, from two checkouts for one conversation or with a stale index', () => {
        const other = makeNativeRepo();
        const clone = path.join(tempConfig('awm-cursor-clone-'), 'clone');
        try {
            const run = child();
            const id = run.reserved.dispatchId;
            repo.git('clone', '-q', repo.root, clone);
            const from = (roots: string[], cwd: string) => {
                // The second repository moved HOME: the hook keeps reading this user's Cursor store.
                stop({ ...run.value, workspace_roots: roots }, cwd, { CURSOR_VERSION: '2.4.0', HOME: repo.home, USERPROFILE: repo.home });
                return receiptsAt(repo.root, repo.runId);
            };
            expect(from([clone], clone)).toEqual([]);
            expect(receiptsAt(clone, repo.runId)).toEqual([]);
            reserve(other.root, other.runId, 'cursor', CONVERSATION, reviewArgs());
            expect(from([repo.root, other.root], repo.root)).toEqual([]);
            expect(receiptsAt(other.root, other.runId)).toEqual([]);

            const sessions = path.join(repo.root, '.git', 'awm', 'cycles', 'sessions');
            const [pointer] = fs.readdirSync(sessions);
            const file = path.join(sessions, pointer);
            const valid = fs.readFileSync(file, 'utf8');
            fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(valid), generation: JSON.parse(valid).generation - 1 }));
            expect(from([repo.root], repo.root)).toEqual([]);
            // Control: the same event once the index is current and one checkout answers.
            fs.writeFileSync(file, valid);
            expect(from([repo.root], repo.root)).toEqual([`${id}.json`]);
        } finally {
            fs.rmSync(path.dirname(clone), { recursive: true, force: true });
            other.cleanup();
        }
    });

    it('status requires the capture entry and uninstall removes it', () => {
        const hooksJson = path.join(repo.home, '.cursor', 'hooks.json');
        const { computeHookStatus } = require('../../../src/commands/hooks/status');
        expect(computeHookStatus('cursor').checks.verdictCapture).toMatchObject({ ok: true });
        const parsed = JSON.parse(fs.readFileSync(hooksJson, 'utf8'));
        parsed.hooks.subagentStop = [{ command: 'third-party-audit' }];
        fs.writeFileSync(hooksJson, JSON.stringify(parsed));
        expect(computeHookStatus('cursor').checks.verdictCapture).toMatchObject({ ok: false });
        expect(computeHookStatus('cursor').overall).toBe('DEGRADED');
        const { mergeCursorEntryCommand } = require('../../../src/commands/hooks/cursor');
        mergeCursorEntryCommand({ settingsPath: hooksJson, scriptsDir: path.join(repo.home, '.awm', 'hooks', 'cursor') });
        expect(JSON.parse(fs.readFileSync(hooksJson, 'utf8')).hooks.subagentStop).toEqual([{ command: 'third-party-audit' }, { command: 'awm hooks cursor-subagent-stop' }]);
        const { uninstallHook } = require('../../../src/commands/hooks/uninstall');
        uninstallHook({ agent: 'cursor' });
        expect(JSON.parse(fs.readFileSync(hooksJson, 'utf8')).hooks.subagentStop).toEqual([{ command: 'third-party-audit' }]);
    });
});
