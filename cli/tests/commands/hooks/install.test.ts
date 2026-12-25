import fs from 'fs';
import path from 'path';
import os from 'os';

describe('installHook (happy path + merge)', () => {
    let tmpHome: string;
    let tmpRegistry: string;
    let originalHome: string | undefined;
    let originalAwmHome: string | undefined;

    beforeEach(() => {
        tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-install-'));
        tmpRegistry = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-registry-'));

        // Mock registry layout (content root — no registry/ prefix)
        const regHooks = path.join(tmpRegistry, 'hooks');
        const regSkill = path.join(tmpRegistry, 'skills/using-awm');
        fs.mkdirSync(regHooks, { recursive: true });
        fs.mkdirSync(regSkill, { recursive: true });
        fs.writeFileSync(path.join(regHooks, 'session-start'), '#!/usr/bin/env bash\necho "{}"', { mode: 0o755 });
        fs.writeFileSync(path.join(regHooks, 'run-hook.cmd'), '#!/usr/bin/env bash\nexec bash "$1"', { mode: 0o755 });
        fs.writeFileSync(path.join(regSkill, 'SKILL.md'), '---\nname: using-awm\n---\nMUST invoke skills.');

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

    it('installs on a clean system, creating settings.json with the AWM entry', () => {
        const { installHook } = require('../../../src/commands/hooks/install');
        const result = installHook({
            agent: 'claude-code',
            registryRoot: tmpRegistry,
            installMethod: 'symlink'
        });

        expect(result.status).toBe('installed');

        const scriptsDir = path.join(tmpHome, '.awm/hooks');
        expect(fs.existsSync(path.join(scriptsDir, 'session-start'))).toBe(true);
        expect(fs.existsSync(path.join(scriptsDir, 'run-hook.cmd'))).toBe(true);
        // Task 6: using-awm.md is now a materialized file (buildContext's output), not a
        // symlink to the raw SKILL.md — so declared orchestrators actually reach Claude Code.
        expect(fs.lstatSync(path.join(scriptsDir, 'using-awm.md')).isSymbolicLink()).toBe(false);
        expect(fs.readFileSync(path.join(scriptsDir, 'using-awm.md'), 'utf-8')).toContain('MUST invoke skills.');

        const settings = JSON.parse(fs.readFileSync(path.join(tmpHome, '.claude/settings.json'), 'utf-8'));
        expect(settings.hooks.SessionStart).toHaveLength(1);
        expect(settings.hooks.SessionStart[0].matcher).toBe('startup|clear|compact');
        expect(settings.hooks.SessionStart[0].hooks[0].command).toContain('run-hook.cmd');
        expect(settings.hooks.SubagentStart[0].hooks[0].command).toBe('awm model-policy hook-event --event start');
        expect(settings.hooks.SubagentStop[0].hooks[0].command).toBe('awm model-policy hook-event --event stop');
        expect(settings.hooks.SubagentStart[0].hooks[0].async).toBe(false);
        expect(settings.hooks.SubagentStop[0].hooks[0].async).toBe(false);

        expect(result.backupPath).toBeNull();
    });

    it('merges with pre-existing SessionStart entry from another plugin', () => {
        const claudeDir = path.join(tmpHome, '.claude');
        fs.mkdirSync(claudeDir, { recursive: true });
        const preExisting = {
            theme: 'dark',
            hooks: {
                SessionStart: [{
                    matcher: 'startup',
                    hooks: [{ type: 'command', command: '/some/other/plugin/hook' }]
                }]
            }
        };
        fs.writeFileSync(path.join(claudeDir, 'settings.json'), JSON.stringify(preExisting, null, 2));

        const { installHook } = require('../../../src/commands/hooks/install');
        const result = installHook({
            agent: 'claude-code',
            registryRoot: tmpRegistry,
            installMethod: 'symlink'
        });

        expect(result.status).toBe('installed');
        expect(result.backupPath).not.toBeNull();
        expect(fs.existsSync(result.backupPath!)).toBe(true);

        const settings = JSON.parse(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf-8'));
        expect(settings.theme).toBe('dark');
        expect(settings.hooks.SessionStart).toHaveLength(2);
        expect(settings.hooks.SessionStart[0].hooks[0].command).toBe('/some/other/plugin/hook');
        expect(settings.hooks.SessionStart[1].hooks[0].command).toContain('run-hook.cmd');
    });

    it('is idempotent — second install does not duplicate', () => {
        const { installHook } = require('../../../src/commands/hooks/install');
        installHook({ agent: 'claude-code', registryRoot: tmpRegistry, installMethod: 'symlink' });
        const result2 = installHook({ agent: 'claude-code', registryRoot: tmpRegistry, installMethod: 'symlink' });

        expect(result2.status).toBe('already-up-to-date');

        const settings = JSON.parse(fs.readFileSync(path.join(tmpHome, '.claude/settings.json'), 'utf-8'));
        expect(settings.hooks.SessionStart).toHaveLength(1);
        expect(settings.hooks.SubagentStart).toHaveLength(1);
        expect(settings.hooks.SubagentStop).toHaveLength(1);
    });

    it('replaces a stale AWM entry when paths change', () => {
        const claudeDir = path.join(tmpHome, '.claude');
        fs.mkdirSync(claudeDir, { recursive: true });
        const scriptsDir = path.join(tmpHome, '.awm/hooks');
        fs.writeFileSync(path.join(claudeDir, 'settings.json'), JSON.stringify({
            hooks: {
                SessionStart: [{
                    matcher: 'startup|clear|compact',
                    hooks: [{ type: 'command', command: `${scriptsDir}/old-script session-start`, async: true }]
                }]
            }
        }, null, 2));

        const { installHook } = require('../../../src/commands/hooks/install');
        const result = installHook({ agent: 'claude-code', registryRoot: tmpRegistry, installMethod: 'symlink' });

        expect(result.status).toBe('installed');
        const settings = JSON.parse(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf-8'));
        expect(settings.hooks.SessionStart).toHaveLength(1);
        expect(settings.hooks.SessionStart[0].hooks[0].command).toContain('run-hook.cmd');
        expect(settings.hooks.SessionStart[0].hooks[0].async).toBe(false);
    });

    it('aborts and backs up when settings.json is invalid JSON', () => {
        const claudeDir = path.join(tmpHome, '.claude');
        fs.mkdirSync(claudeDir, { recursive: true });
        fs.writeFileSync(path.join(claudeDir, 'settings.json'), '{ this is not json');

        const { installHook } = require('../../../src/commands/hooks/install');
        expect(() => installHook({ agent: 'claude-code', registryRoot: tmpRegistry, installMethod: 'symlink' }))
            .toThrow(/not valid JSON/);

        // Original file untouched
        expect(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf-8')).toBe('{ this is not json');
        // Backup created
        const backups = fs.readdirSync(path.join(tmpHome, '.awm/backups'));
        expect(backups.length).toBeGreaterThan(0);
    });

    it('fails fast when registry is missing', () => {
        fs.rmSync(path.join(tmpRegistry, 'hooks'), { recursive: true });

        const { installHook } = require('../../../src/commands/hooks/install');
        expect(() => installHook({ agent: 'claude-code', registryRoot: tmpRegistry, installMethod: 'symlink' }))
            .toThrow(/registry not found/);

        // Did not create settings.json
        expect(fs.existsSync(path.join(tmpHome, '.claude/settings.json'))).toBe(false);
    });

    // Task 6: using-awm.md is materialized (buildContext's composed output), never a
    // symlink, regardless of installMethod — superseding the pre-Task-6 "UX choice" of
    // always symlinking this one file even under installMethod 'copy'.
    it('materializes using-awm.md (never a symlink) even when installMethod is copy', () => {
        const { installHook } = require('../../../src/commands/hooks/install');
        installHook({ agent: 'claude-code', registryRoot: tmpRegistry, installMethod: 'copy' });
        const skillPath = path.join(tmpHome, '.awm/hooks/using-awm.md');
        expect(fs.lstatSync(skillPath).isSymbolicLink()).toBe(false);
        expect(fs.readFileSync(skillPath, 'utf-8')).toContain('MUST invoke skills.');
    });

    // Non-regression net (Task 5, Step 1): fixes the hook's observable
    // contract before Task 6 replaces the symlink with a materialized
    // file write in claude.ts. Verifies R6.1.
    it('el hook queda apuntando a un archivo legible con el contenido de using-awm', () => {
        const { installHook } = require('../../../src/commands/hooks/install');
        installHook({ agent: 'claude-code', registryRoot: tmpRegistry, installMethod: 'symlink' });

        const skillDest = path.join(tmpHome, '.awm/hooks/using-awm.md');
        expect(fs.existsSync(skillDest)).toBe(true);
        const content = fs.readFileSync(skillDest, 'utf-8');
        expect(content).toContain('MUST invoke skills.');
    });

    // Task 6, Step 1: closes the bypass — everything buildContext composes (declared
    // orchestrators, Tasks 1-4) must actually reach Claude Code's using-awm.md, not just
    // the raw SKILL.md. Verifies R1.1.
    //
    // Investigation note: the plan's literal sample writes `awm-registry.json` straight
    // into `tmpRegistry` and expects `collectAndWarn()` to pick it up via `listRegistries()`
    // — but `listRegistries()` reads registries.json under AWM_HOME, and `tmpRegistry` here
    // is a bare mkdtemp dir, never registered there via `awm registry add`. Writing the
    // manifest into an unregistered dir would leave `declared` empty and this test green
    // for the wrong reason (or red for the wrong reason, pre-fix). Instead this test
    // registers a REAL listed registry via `writeRegistriesConfig` + `registryContentRoot`
    // (the same pattern `tests/core/context/orchestrator.test.ts` already uses for this
    // exact situation) and installs FROM that registry, so `options.registryRoot` and the
    // one entry `listRegistries()` returns are the same directory — exercising the real
    // collection path end to end.
    it('el hook recibe los orquestadores declarados, no el SKILL.md crudo', () => { // verifies R1.1
        const { installHook } = require('../../../src/commands/hooks/install');
        const { writeRegistriesConfig, registryContentRoot } = require('../../../src/core/registries');

        writeRegistriesConfig([{ name: 'declaring-test', remote: 'unused' }]);
        const registryRoot = registryContentRoot('declaring-test');
        const regHooks = path.join(registryRoot, 'hooks');
        const regSkill = path.join(registryRoot, 'skills/using-awm');
        fs.mkdirSync(regHooks, { recursive: true });
        fs.mkdirSync(regSkill, { recursive: true });
        fs.writeFileSync(path.join(regHooks, 'session-start'), '#!/usr/bin/env bash\necho "{}"', { mode: 0o755 });
        fs.writeFileSync(path.join(regHooks, 'run-hook.cmd'), '#!/usr/bin/env bash\nexec bash "$1"', { mode: 0o755 });
        fs.writeFileSync(path.join(regSkill, 'SKILL.md'), '---\nname: using-awm\n---\nMUST invoke skills.');
        fs.mkdirSync(path.join(registryRoot, 'skills', 'mi-proceso'), { recursive: true });
        fs.writeFileSync(path.join(registryRoot, 'skills', 'mi-proceso', 'SKILL.md'), '---\nname: mi-proceso\n---\n');
        fs.writeFileSync(
            path.join(registryRoot, 'awm-registry.json'),
            JSON.stringify({ orchestrator: { name: 'mi-proceso', appliesWhen: 'al arrancar', terminatesTo: 'development-process' } }),
        );

        installHook({ agent: 'claude-code', registryRoot, installMethod: 'symlink' });

        const content = fs.readFileSync(path.join(tmpHome, '.awm', 'hooks', 'using-awm.md'), 'utf-8');
        expect(content).toContain('mi-proceso');            // la composicion LLEGA a Claude Code
        expect(content).toContain('MUST invoke skills.');   // y el skill sigue entero
    });

    // Finding 2 (code quality review, Task 6): regression-locks what the reviewer verified
    // by hand — a pre-Task-6 install left using-awm.md as a REAL symlink to the registry's
    // raw SKILL.md. writeMaterializedSkill() must fs.unlinkSync() that symlink (removing
    // only the directory entry) before writing the materialized file, never dereference it
    // and clobber the registry's own SKILL.md.
    it('migrates a pre-Task-6 symlinked using-awm.md to a materialized file without touching the registry SKILL.md', () => {
        const scriptsDir = path.join(tmpHome, '.awm/hooks');
        fs.mkdirSync(scriptsDir, { recursive: true });
        const skillDest = path.join(scriptsDir, 'using-awm.md');
        const registrySkillPath = path.join(tmpRegistry, 'skills/using-awm/SKILL.md');
        const originalSkillContent = fs.readFileSync(registrySkillPath, 'utf-8');
        fs.symlinkSync(registrySkillPath, skillDest, 'file');
        expect(fs.lstatSync(skillDest).isSymbolicLink()).toBe(true);

        const { installHook } = require('../../../src/commands/hooks/install');
        installHook({ agent: 'claude-code', registryRoot: tmpRegistry, installMethod: 'symlink' });

        expect(fs.lstatSync(skillDest).isSymbolicLink()).toBe(false);
        expect(fs.readFileSync(skillDest, 'utf-8')).toContain('MUST invoke skills.');
        // The registry's own SKILL.md must be untouched — proves unlinkSync removed only
        // the directory entry and never dereferenced/deleted the symlink's target.
        expect(fs.existsSync(registrySkillPath)).toBe(true);
        expect(fs.readFileSync(registrySkillPath, 'utf-8')).toBe(originalSkillContent);
    });

    // Finding 2 (post-implementation-qa, Release 2): R5.1's fail-safe guarantee (a broken
    // declaration in one registry never blocks context construction for the others) was
    // already regression-tested for the generic InjectionOrchestrator/opencode path
    // (tests/core/context/orchestrator.test.ts, 'installContext still succeeds when a
    // DIFFERENT installed registry has a broken declaration') but not through
    // installClaudeHook/resyncClaudeHookFiles — Task 6's own highest-risk change. Mirrors
    // that test's two-registries setup (one valid orchestrator declaration, one broken
    // JSON) via writeRegistriesConfig/registryContentRoot, same as 'el hook recibe los
    // orquestadores declarados...' above, but installs from the VALID registry and asserts
    // the broken sibling never surfaces as a thrown error.
    it('installHook succeeds and materializes the valid registry\'s orchestrator when a sibling registry has a broken declaration', () => { // verifies R5.1
        const { installHook } = require('../../../src/commands/hooks/install');
        const { writeRegistriesConfig, registryContentRoot } = require('../../../src/core/registries');

        writeRegistriesConfig([
            { name: 'broken-sibling', remote: 'unused' },
            { name: 'valid-declaring', remote: 'unused' },
        ]);

        // Broken sibling: unparsable awm-registry.json. No hooks/skill content needed —
        // it is never the registryRoot passed to installHook, only a sibling
        // collectAndWarn() walks while gathering declared orchestrators.
        const brokenRoot = registryContentRoot('broken-sibling');
        fs.mkdirSync(brokenRoot, { recursive: true });
        fs.writeFileSync(path.join(brokenRoot, 'awm-registry.json'), '{ not json');

        // Valid registry: the one actually installed from.
        const registryRoot = registryContentRoot('valid-declaring');
        const regHooks = path.join(registryRoot, 'hooks');
        const regSkill = path.join(registryRoot, 'skills/using-awm');
        fs.mkdirSync(regHooks, { recursive: true });
        fs.mkdirSync(regSkill, { recursive: true });
        fs.writeFileSync(path.join(regHooks, 'session-start'), '#!/usr/bin/env bash\necho "{}"', { mode: 0o755 });
        fs.writeFileSync(path.join(regHooks, 'run-hook.cmd'), '#!/usr/bin/env bash\nexec bash "$1"', { mode: 0o755 });
        fs.writeFileSync(path.join(regSkill, 'SKILL.md'), '---\nname: using-awm\n---\nMUST invoke skills.');
        fs.mkdirSync(path.join(registryRoot, 'skills', 'proceso-valido'), { recursive: true });
        fs.writeFileSync(path.join(registryRoot, 'skills', 'proceso-valido', 'SKILL.md'), '---\nname: proceso-valido\n---\n');
        fs.writeFileSync(
            path.join(registryRoot, 'awm-registry.json'),
            JSON.stringify({ orchestrator: { name: 'proceso-valido', appliesWhen: 'al arrancar', terminatesTo: 'development-process' } }),
        );

        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

        let result: any;
        expect(() => {
            result = installHook({ agent: 'claude-code', registryRoot, installMethod: 'symlink' });
        }).not.toThrow();

        expect(result.status).toBe('installed');
        const content = fs.readFileSync(path.join(tmpHome, '.awm', 'hooks', 'using-awm.md'), 'utf-8');
        expect(content).toContain('proceso-valido');       // valid registry's declared orchestrator reached Claude Code
        expect(content).toContain('MUST invoke skills.');  // and the skill body is intact
        expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('warning:')); // broken sibling warned, not thrown

        warnSpy.mockRestore();
    });

    it('throws for unsupported agent target', () => {
        const { installHook } = require('../../../src/commands/hooks/install');
        expect(() => installHook({ agent: 'antigravity', registryRoot: tmpRegistry, installMethod: 'symlink' }))
            .toThrow(/hooks not supported/);
    });

    // Characterization test (Task 7, Step 1): freezes the Claude adapter's
    // observable contract — matcher, ordering, and untouched unrelated
    // settings/hooks keys — before the Claude-specific logic moves into
    // claude.ts. Verifies R19.
    it('keeps the Claude SessionStart matcher and unrelated settings unchanged', () => {
        const claudeDir = path.join(tmpHome, '.claude');
        fs.mkdirSync(claudeDir, { recursive: true });
        const settingsPath = path.join(claudeDir, 'settings.json');
        fs.writeFileSync(settingsPath, JSON.stringify({
            permissions: { allow: ['Read'] },
            hooks: { SessionEnd: [{ hooks: [{ type: 'command', command: 'echo bye' }] }] },
        }));

        const { installHook } = require('../../../src/commands/hooks/install');
        installHook({ agent: 'claude-code', registryRoot: tmpRegistry, installMethod: 'copy' });

        const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
        expect(settings.permissions).toEqual({ allow: ['Read'] });
        expect(settings.hooks.SessionEnd).toHaveLength(1);
        expect(settings.hooks.SessionStart[0].matcher).toBe('startup|clear|compact');
    });
});

describe('Claude verdict capture hooks', () => {
    const { entryFixture } = require('../../helpers/entry-fixture');
    let f: ReturnType<typeof import('../../helpers/entry-fixture').entryFixture>;
    const handback = { matcher: '^SubagentHandback$', hooks: [{ type: 'command', command: 'awm model-policy hook-event --event handback', async: false }] };
    const sensor = { matcher: 'Write|Edit|MultiEdit', hooks: [{ type: 'command', command: 'awm sensors run --fast' }] };
    const foreign = { matcher: '^SubagentHandback$', hooks: [{ type: 'command', command: 'third-party-audit' }] };

    beforeEach(() => {
        jest.resetModules();
        f = entryFixture();
        fs.mkdirSync(path.join(f.registry, 'hooks'), { recursive: true });
        for (const name of ['session-start', 'run-hook.cmd']) fs.writeFileSync(path.join(f.registry, 'hooks', name), '#!/bin/sh\n', { mode: 0o755 });
        fs.mkdirSync(path.join(f.registry, 'skills', 'using-awm'), { recursive: true });
        fs.writeFileSync(path.join(f.registry, 'skills', 'using-awm', 'SKILL.md'), '---\nname: using-awm\n---\nbody');
    });
    afterEach(() => f.cleanup());

    it('installs start, stop and the Handback matcher without policy, once, beside other entries, and removes only its own', () => {
        const settingsPath = path.join(f.home, '.claude', 'settings.json');
        fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
        fs.writeFileSync(settingsPath, JSON.stringify({ hooks: { PostToolUse: [sensor, foreign] } }));
        const { installHook } = require('../../../src/commands/hooks/install');
        const { computeHookStatus } = require('../../../src/commands/hooks/status');
        const { uninstallHook } = require('../../../src/commands/hooks/uninstall');
        const options = { agent: 'claude-code', registryRoot: f.registry, installMethod: 'copy' };
        const read = () => JSON.parse(fs.readFileSync(settingsPath, 'utf8'));

        expect(installHook(options).status).toBe('installed');
        expect(installHook(options).status).toBe('already-up-to-date');
        expect(read().hooks.PostToolUse).toEqual([sensor, foreign, handback]);
        expect(read().hooks.SubagentStart).toHaveLength(1);
        expect(read().hooks.SubagentStop).toHaveLength(1);
        expect(computeHookStatus('claude-code').checks.routingCapture).toMatchObject({ ok: true });

        const settings = read();
        settings.hooks.PostToolUse = [sensor, foreign];
        fs.writeFileSync(settingsPath, JSON.stringify(settings));
        expect(computeHookStatus('claude-code').checks.routingCapture).toMatchObject({ ok: false });
        expect(installHook(options).status).toBe('installed');
        expect(read().hooks.PostToolUse).toEqual([sensor, foreign, handback]);

        expect(uninstallHook({ agent: 'claude-code' }).status).toBe('uninstalled');
        expect(read().hooks).toEqual({ PostToolUse: [sensor, foreign] });
    });
});

describe('entry receipt hook adapters (ENT-02)', () => {
    const { entryFixture } = require('../../helpers/entry-fixture');
    let f: ReturnType<typeof import('../../helpers/entry-fixture').entryFixture>;

    beforeEach(() => { jest.resetModules(); f = entryFixture(); });
    afterEach(() => f.cleanup());

    const record = (agent: string, event: unknown, env: NodeJS.ProcessEnv) =>
        require('../../../src/commands/hooks/entry').recordHostEntry(agent, JSON.stringify(event), env);
    const verify = (activeSessionId: string | undefined, provider = 'claude-code') =>
        require('../../../src/core/currentness/entry').verifyEntry({ cwd: f.root, provider, activeSessionId });

    it('fresh session: installs the receipt command beside the existing SessionStart script, once', () => {
        fs.mkdirSync(path.join(f.registry, 'hooks'), { recursive: true });
        fs.writeFileSync(path.join(f.registry, 'hooks', 'session-start'), '#!/bin/sh\n', { mode: 0o755 });
        fs.writeFileSync(path.join(f.registry, 'hooks', 'run-hook.cmd'), '#!/bin/sh\n', { mode: 0o755 });
        fs.mkdirSync(path.join(f.registry, 'skills', 'using-awm'), { recursive: true });
        fs.writeFileSync(path.join(f.registry, 'skills', 'using-awm', 'SKILL.md'), '---\nname: using-awm\n---\nbody');
        const { installHook } = require('../../../src/commands/hooks/install');
        const { computeHookStatus } = require('../../../src/commands/hooks/status');
        const options = { agent: 'claude-code', registryRoot: f.registry, installMethod: 'copy' };
        expect(installHook(options).status).toBe('installed');
        expect(installHook(options).status).toBe('already-up-to-date');
        const settingsPath = path.join(f.home, '.claude', 'settings.json');
        const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
        expect(settings.hooks.SessionStart).toHaveLength(1);
        expect(settings.hooks.SessionStart[0].hooks.map((hook: { command: string }) => hook.command)).toEqual([
            expect.stringContaining('run-hook.cmd session-start'), 'awm hooks entry-receipt --agent claude-code',
        ]);
        expect(computeHookStatus('claude-code').checks.entryCapture).toMatchObject({ ok: true });

        settings.hooks.SessionStart[0].hooks.pop();
        fs.writeFileSync(settingsPath, JSON.stringify(settings));
        expect(computeHookStatus('claude-code').checks.entryCapture).toMatchObject({ ok: false });
    });

    it('fresh session: an event that would be accepted is refused once it is over the size limit', () => {
        const env = f.hookEnv('session-a');
        const { MAX_HOST_EVENT_BYTES } = require('../../../src/commands/hooks/entry');
        const padded = { ...f.event('session-a'), padding: 'x'.repeat(MAX_HOST_EVENT_BYTES) };
        expect(record('claude-code', padded, env)).toEqual({ status: 'rejected', reason: 'host event is not bounded JSON' });
        expect(verify('session-a')).toMatchObject({ accepted: false, reason: 'receipt-missing' });
    });

    it('fresh session: neither resuming nor exporting a variable renews the receipt', () => {
        const env = f.hookEnv('session-a');
        expect(record('claude-code', f.event('session-a'), env).status).toBe('issued');
        const launchId = require('../../../src/core/currentness/entry').readEntryReceipt('claude-code', 'session-a').receipt.launchId;
        f.edit();
        for (const source of ['resume', 'compact', 'fork']) {
            expect(record('claude-code', f.event('session-a', source), env).status).toBe('preserved');
            expect(record('claude-code', f.event('session-new', source), f.hookEnv('session-new')).status).toBe('preserved');
        }
        expect(require('../../../src/core/currentness/entry').readEntryReceipt('claude-code', 'session-a').receipt.launchId).toBe(launchId);
        expect(verify('session-a').accepted).toBe(false);
        // Changing the active identity (an exported variable) has no receipt behind it.
        expect(verify('exported-by-agent')).toMatchObject({ accepted: false, reason: 'receipt-missing' });
        // Event identity and host environment must agree.
        expect(record('claude-code', f.event('session-other'), env).status).toBe('rejected');
        // Cursor also runs Claude settings hooks: it is not a Claude session.
        expect(record('claude-code', f.event('session-c'), { ...f.hookEnv('session-c'), CURSOR_VERSION: '1' }).status).toBe('ignored');
    });

    it('fresh session: Cursor conversation_id is contrasted by its adapter', () => {
        const cursorEvent = { hook_event_name: 'sessionStart', conversation_id: 'conv-1', workspace_roots: [f.root] };
        expect(record('cursor', cursorEvent, {}).status).toBe('rejected');
        expect(record('cursor', cursorEvent, { CURSOR_VERSION: '2.0' }).status).toBe('issued');
        expect(verify('conv-1', 'cursor')).toMatchObject({ accepted: false, reason: 'delivery-unprovable' });
        expect(verify('conv-2', 'cursor')).toMatchObject({ accepted: false });
    });

    it('fresh session: Codex records its SessionStart event under the thread identity shell commands see', () => {
        const event = (sessionId: string, source = 'startup') => ({ hook_event_name: 'SessionStart', session_id: sessionId, source, cwd: f.root, transcript_path: null });
        const { activeSessionId } = require('../../../src/core/currentness/entry');
        expect(activeSessionId('codex', { CODEX_THREAD_ID: 'thread-1' })).toBe('thread-1');
        expect(activeSessionId('cursor', { CODEX_THREAD_ID: 'thread-1' })).toBeUndefined();
        expect(record('codex', event('thread-1'), {}).status).toBe('issued');
        expect(verify('thread-1', 'codex')).toMatchObject({ accepted: false, reason: 'delivery-unprovable' });
        for (const source of ['resume', 'compact', 'fork']) expect(record('codex', event('thread-2', source), {}).status).toBe('preserved');
        expect(record('codex', { ...event('thread-3'), hook_event_name: 'SubagentStart' }, {}).status).toBe('rejected');
    });

    it('fresh session: refuses a receipt for a session that already has model turns, wherever the event points', () => {
        const turn = { type: 'assistant', message: { role: 'assistant', content: [] } };
        const notTurns = [{ type: 'user', message: { role: 'user', content: 'mentions "assistant"' } }, { type: 'attachment' }];
        const receipt = (id: string) => require('../../../src/core/currentness/entry').readEntryReceipt('claude-code', id).state;

        f.claudeTranscript('fresh', notTurns);
        expect(record('claude-code', f.event('fresh'), f.hookEnv('fresh')).status).toBe('issued');

        // No transcript_path at all: the CLI finds the transcript by session id.
        f.claudeTranscript('running', [...notTurns, turn]);
        expect(() => record('claude-code', f.event('running', 'startup'), f.hookEnv('running'))).toThrow(/model turns/);
        expect(() => record('claude-code', f.event('running', 'clear'), f.hookEnv('running'))).toThrow(/model turns/);
        expect(receipt('running')).toBe('missing');
        // Redirecting the config dir does not hide the default location.
        process.env.CLAUDE_CONFIG_DIR = `${f.base}/empty`;
        try {
            expect(() => record('claude-code', f.event('running'), f.hookEnv('running'))).toThrow(/model turns/);
        } finally { delete process.env.CLAUDE_CONFIG_DIR; }
        // A supplied path is one more place to look, never a replacement for the lookup.
        const elsewhere = f.claudeTranscript('pointed', [turn], `${f.base}/elsewhere/pointed.jsonl`);
        expect(() => record('claude-code', { ...f.event('pointed'), transcript_path: elsewhere }, f.hookEnv('pointed'))).toThrow(/model turns/);
        expect(() => record('claude-code', { ...f.event('running'), transcript_path: `${f.base}/nowhere/running.jsonl` }, f.hookEnv('running'))).toThrow(/model turns/);
        expect(record('claude-code', { ...f.event('other'), transcript_path: elsewhere }, f.hookEnv('other')).status).toBe('rejected');
        // A truncated assistant line still counts.
        f.claudeTranscript('cut', []);
        fs.writeFileSync(`${f.home}/.claude/projects/-project/cut.jsonl`, '{"type":"assistant","mess');
        expect(() => record('claude-code', f.event('cut'), f.hookEnv('cut'))).toThrow(/model turns/);

        // A session that was delivered its instructions keeps that receipt.
        f.claudeTranscript('fresh', [turn]);
        expect(record('claude-code', f.event('fresh'), f.hookEnv('fresh')).status).toBe('preserved');

        const codexEvent = (id: string) => ({ hook_event_name: 'SessionStart', session_id: id, source: 'startup', cwd: f.root, transcript_path: null });
        f.codexRollout('thread-new', [{ type: 'session_meta', payload: {} }, { type: 'response_item', payload: { type: 'message', role: 'user' } }]);
        expect(record('codex', codexEvent('thread-new'), {}).status).toBe('issued');
        for (const [id, payload] of [['thread-said', { type: 'message', role: 'assistant' }], ['thread-called', { type: 'function_call' }]] as const) {
            f.codexRollout(id, [{ type: 'response_item', payload }]);
            expect(() => record('codex', codexEvent(id), {})).toThrow(/model turns/);
        }
    });

    it('fresh session: hooks install, status and remove manage the Codex and Cursor receipt commands', () => {
        const hooksDir = path.join(f.registry, 'hooks');
        fs.mkdirSync(hooksDir, { recursive: true });
        for (const name of ['codex-session-start', 'cursor-session-start', 'cursor-pre-compact', 'cursor-post-tool-use']) {
            fs.writeFileSync(path.join(hooksDir, name), '#!/bin/sh\n', { mode: 0o755 });
        }
        fs.mkdirSync(path.join(f.registry, 'skills', 'using-awm'), { recursive: true });
        fs.writeFileSync(path.join(f.registry, 'skills', 'using-awm', 'SKILL.md'), '---\nname: using-awm\n---\nbody');
        const { installHook } = require('../../../src/commands/hooks/install');
        const { computeHookStatus } = require('../../../src/commands/hooks/status');
        const { uninstallHook } = require('../../../src/commands/hooks/uninstall');
        const commands: Record<string, (file: any) => string[]> = {
            codex: (file) => file.hooks.SessionStart.flatMap((group: any) => group.hooks.map((hook: any) => hook.command)),
            cursor: (file) => file.hooks.sessionStart.map((hook: any) => hook.command),
        };
        for (const agent of ['codex', 'cursor']) {
            const options = { agent, registryRoot: f.registry, installMethod: 'copy', baselineRegistryVersion: '4.9.0' };
            const settingsPath = path.join(f.home, `.${agent}`, 'hooks.json');
            const command = `awm hooks entry-receipt --agent ${agent}`;
            expect(installHook(options).status).toBe('installed');
            expect(installHook(options).status).toBe('already-up-to-date');
            const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
            expect(commands[agent](settings).filter((each) => each === command)).toHaveLength(1);
            expect(computeHookStatus(agent).checks.entryCapture).toMatchObject({ ok: true });

            fs.writeFileSync(settingsPath, JSON.stringify(settings).replace(command, 'echo gone'));
            expect(computeHookStatus(agent).checks.entryCapture).toMatchObject({ ok: false });
            expect(computeHookStatus(agent).overall).toBe('DEGRADED');
            fs.writeFileSync(settingsPath, JSON.stringify(settings));

            expect(uninstallHook({ agent }).status).toBe('uninstalled');
            expect(fs.readFileSync(settingsPath, 'utf8')).not.toContain(command);
        }
    });

    it('fresh session: rejects malformed or oversized host events', () => {
        const { recordHostEntry } = require('../../../src/commands/hooks/entry');
        for (const raw of ['', 'null', '[]', '{"hook_event_name":"SessionStart"}', '{"a":1,"a":2}', 'x'.repeat(70_000)]) {
            expect(recordHostEntry('claude-code', raw, f.hookEnv('s')).status).toBe('rejected');
        }
    });
});
