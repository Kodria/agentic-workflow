import fs from 'fs';
import path from 'path';
import os from 'os';

describe('resyncInstalledHooks', () => {
    let tmpHome: string;
    let tmpRegistry: string;
    let originalHome: string | undefined;
    let originalAwmHome: string | undefined;

    function writeRegistry(sessionStartContent: string) {
        const regHooks = path.join(tmpRegistry, 'hooks');
        const regSkill = path.join(tmpRegistry, 'skills/using-awm');
        fs.mkdirSync(regHooks, { recursive: true });
        fs.mkdirSync(regSkill, { recursive: true });
        fs.writeFileSync(path.join(regHooks, 'session-start'), sessionStartContent, { mode: 0o755 });
        fs.writeFileSync(path.join(regHooks, 'run-hook.cmd'), '#!/usr/bin/env bash\nexec bash "$1"', { mode: 0o755 });
        fs.writeFileSync(path.join(regSkill, 'SKILL.md'), '---\nname: using-awm\n---\nMUST invoke skills.');
    }

    function writeSettingsWithAwmEntry(scriptsDir: string) {
        const settingsPath = path.join(tmpHome, '.claude/settings.json');
        fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
        fs.writeFileSync(settingsPath, JSON.stringify({
            hooks: {
                SessionStart: [{
                    matcher: 'startup|clear|compact',
                    hooks: [{ type: 'command', command: `${path.join(scriptsDir, 'run-hook.cmd')} session-start`, async: false }]
                }]
            }
        }, null, 2));
    }

    beforeEach(() => {
        tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-resync-'));
        tmpRegistry = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-resync-registry-'));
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

    it.each(['null', '{"hooks":null}'])('a hooks.json holding %s is not an installation: it is left alone', (content) => {
        writeRegistry('#!/usr/bin/env bash\n');
        const files = ['.codex', '.cursor'].map((directory) => path.join(tmpHome, directory, 'hooks.json'));
        for (const file of files) {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, content);
        }

        const { resyncInstalledHooks } = require('../../../src/commands/hooks/resync');
        const results = resyncInstalledHooks(tmpRegistry, ['codex', 'cursor']);

        expect(results).toEqual([{ agent: 'codex', action: 'not-installed' }, { agent: 'cursor', action: 'not-installed' }]);
        expect(files.map((file) => fs.readFileSync(file, 'utf8'))).toEqual([content, content]);
    });

    it('refreshes stale COPIED hook scripts when the settings entry is present', () => {
        writeRegistry('#!/usr/bin/env bash\necho "NEW VERSION"');
        const scriptsDir = path.join(tmpHome, '.awm/hooks');
        fs.mkdirSync(scriptsDir, { recursive: true });
        fs.writeFileSync(path.join(scriptsDir, 'session-start'), '#!/usr/bin/env bash\necho "OLD VERSION"', { mode: 0o755 });
        fs.writeFileSync(path.join(scriptsDir, 'run-hook.cmd'), '#!/usr/bin/env bash\nexec bash "$1"', { mode: 0o755 });
        writeSettingsWithAwmEntry(scriptsDir);

        const { resyncInstalledHooks } = require('../../../src/commands/hooks/resync');
        const results = resyncInstalledHooks(tmpRegistry);

        expect(results).toEqual([
            { agent: 'claude-code', action: 'resynced' },
            { agent: 'codex', action: 'not-installed' },
            { agent: 'cursor', action: 'not-installed' },
        ]);
        const settings = JSON.parse(fs.readFileSync(path.join(tmpHome, '.claude/settings.json'), 'utf8'));
        expect(settings.hooks.SubagentStart[0].hooks[0].command).toBe('awm model-policy hook-event --event start');
        expect(settings.hooks.SubagentStop[0].hooks[0].command).toBe('awm model-policy hook-event --event stop');
        const synced = fs.readFileSync(path.join(scriptsDir, 'session-start'), 'utf-8');
        expect(synced).toContain('NEW VERSION');
        expect(fs.lstatSync(path.join(scriptsDir, 'session-start')).isSymbolicLink()).toBe(false);
        expect(() => fs.accessSync(path.join(scriptsDir, 'session-start'), fs.constants.X_OK)).not.toThrow();
        // Task 6: using-awm.md is materialized (buildContext's output), not a symlink to the
        // raw SKILL.md — resync must not regress the install path back to a raw symlink.
        expect(fs.lstatSync(path.join(scriptsDir, 'using-awm.md')).isSymbolicLink()).toBe(false);
        expect(fs.readFileSync(path.join(scriptsDir, 'using-awm.md'), 'utf-8')).toContain('MUST invoke skills.');
    });

    it('does NOT touch anything when the hook was never installed (no settings entry)', () => {
        writeRegistry('#!/usr/bin/env bash\necho "NEW VERSION"');

        const { resyncInstalledHooks } = require('../../../src/commands/hooks/resync');
        const results = resyncInstalledHooks(tmpRegistry);

        expect(results).toEqual([
            { agent: 'claude-code', action: 'not-installed' },
            { agent: 'codex', action: 'not-installed' },
            { agent: 'cursor', action: 'not-installed' },
        ]);
        expect(fs.existsSync(path.join(tmpHome, '.awm/hooks/session-start'))).toBe(false);
    });

    // Task 6, Step 5 regression guard: the exact staleness the plan calls "el hallazgo mas
    // importante" — if resyncClaudeHookFiles ever regressed back to symlinking the raw
    // SKILL.md (instead of writing buildContext's materialized output, same as
    // installClaudeHook), `awm update` would silently strip declared orchestrators back
    // out of Claude Code's context on the very next resync after a correct install.
    it('re-materializes using-awm.md with declared orchestrators on resync, not a raw-SKILL.md symlink', () => {
        const { writeRegistriesConfig, registryContentRoot } = require('../../../src/core/registries');
        writeRegistriesConfig([{ name: 'declaring-resync-test', remote: 'unused' }]);
        const registryRoot = registryContentRoot('declaring-resync-test');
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

        const { installHook } = require('../../../src/commands/hooks/install');
        installHook({ agent: 'claude-code', registryRoot, installMethod: 'symlink' });

        const scriptsDir = path.join(tmpHome, '.awm/hooks');
        const skillDest = path.join(scriptsDir, 'using-awm.md');
        expect(fs.readFileSync(skillDest, 'utf-8')).toContain('mi-proceso');

        const { resyncInstalledHooks } = require('../../../src/commands/hooks/resync');
        const results = resyncInstalledHooks(registryRoot);

        expect(results).toEqual([
            { agent: 'claude-code', action: 'resynced' },
            { agent: 'codex', action: 'not-installed' },
            { agent: 'cursor', action: 'not-installed' },
        ]);
        expect(fs.lstatSync(skillDest).isSymbolicLink()).toBe(false);
        const content = fs.readFileSync(skillDest, 'utf-8');
        expect(content).toContain('mi-proceso');
        expect(content).toContain('MUST invoke skills.');
    });

    it('preserves symlink install method', () => {
        writeRegistry('#!/usr/bin/env bash\necho "V2"');
        const scriptsDir = path.join(tmpHome, '.awm/hooks');
        fs.mkdirSync(scriptsDir, { recursive: true });
        fs.symlinkSync(path.join(tmpRegistry, 'hooks/session-start'), path.join(scriptsDir, 'session-start'));
        fs.symlinkSync(path.join(tmpRegistry, 'hooks/run-hook.cmd'), path.join(scriptsDir, 'run-hook.cmd'));
        writeSettingsWithAwmEntry(scriptsDir);

        const { resyncInstalledHooks } = require('../../../src/commands/hooks/resync');
        const results = resyncInstalledHooks(tmpRegistry);

        expect(results).toEqual([
            { agent: 'claude-code', action: 'resynced' },
            { agent: 'codex', action: 'not-installed' },
            { agent: 'cursor', action: 'not-installed' },
        ]);
        expect(fs.lstatSync(path.join(scriptsDir, 'session-start')).isSymbolicLink()).toBe(true);
        // Task 6: using-awm.md is materialized regardless of the scripts' install method —
        // it was never governed by `method` in the first place, before or after this change.
        expect(fs.lstatSync(path.join(scriptsDir, 'using-awm.md')).isSymbolicLink()).toBe(false);
    });

    it('skips with registry-missing when the registry has no hooks dir', () => {
        const scriptsDir = path.join(tmpHome, '.awm/hooks');
        fs.mkdirSync(scriptsDir, { recursive: true });
        fs.writeFileSync(path.join(scriptsDir, 'session-start'), '#!/usr/bin/env bash\necho "OLD"', { mode: 0o755 });
        writeSettingsWithAwmEntry(scriptsDir);

        const { resyncInstalledHooks } = require('../../../src/commands/hooks/resync');
        const results = resyncInstalledHooks(tmpRegistry);

        expect(results).toEqual([
            { agent: 'claude-code', action: 'registry-missing' },
            { agent: 'codex', action: 'not-installed' },
            { agent: 'cursor', action: 'not-installed' },
        ]);
        expect(fs.readFileSync(path.join(scriptsDir, 'session-start'), 'utf-8')).toContain('OLD');
    });

    it('re-creates session-start as copy when scriptsDir exists but session-start is missing', () => {
        writeRegistry('#!/usr/bin/env bash\necho "FRESH"');
        const scriptsDir = path.join(tmpHome, '.awm/hooks');
        fs.mkdirSync(scriptsDir, { recursive: true });
        // session-start intentionally absent — only run-hook.cmd exists
        fs.writeFileSync(path.join(scriptsDir, 'run-hook.cmd'), '#!/usr/bin/env bash\nexec bash "$1"', { mode: 0o755 });
        writeSettingsWithAwmEntry(scriptsDir);

        const { resyncInstalledHooks } = require('../../../src/commands/hooks/resync');
        const results = resyncInstalledHooks(tmpRegistry);

        expect(results).toEqual([
            { agent: 'claude-code', action: 'resynced' },
            { agent: 'codex', action: 'not-installed' },
            { agent: 'cursor', action: 'not-installed' },
        ]);
        expect(fs.existsSync(path.join(scriptsDir, 'session-start'))).toBe(true);
        // detectInstallMethod fell back to copy since lstatSync threw
        expect(fs.lstatSync(path.join(scriptsDir, 'session-start')).isSymbolicLink()).toBe(false);
    });

    it('returns registry-missing when run-hook.cmd is absent from registry', () => {
        // Partial registry: only session-start present, run-hook.cmd absent
        const regHooks = path.join(tmpRegistry, 'hooks');
        const regSkill = path.join(tmpRegistry, 'skills/using-awm');
        fs.mkdirSync(regHooks, { recursive: true });
        fs.mkdirSync(regSkill, { recursive: true });
        fs.writeFileSync(path.join(regHooks, 'session-start'), '#!/usr/bin/env bash\necho "V2"', { mode: 0o755 });
        // run-hook.cmd intentionally NOT written
        fs.writeFileSync(path.join(regSkill, 'SKILL.md'), '---\nname: using-awm\n---');

        const scriptsDir = path.join(tmpHome, '.awm/hooks');
        fs.mkdirSync(scriptsDir, { recursive: true });
        fs.writeFileSync(path.join(scriptsDir, 'session-start'), '#!/usr/bin/env bash\necho "OLD"', { mode: 0o755 });
        writeSettingsWithAwmEntry(scriptsDir);

        const { resyncInstalledHooks } = require('../../../src/commands/hooks/resync');
        const results = resyncInstalledHooks(tmpRegistry);

        expect(results).toEqual([
            { agent: 'claude-code', action: 'registry-missing' },
            { agent: 'codex', action: 'not-installed' },
            { agent: 'cursor', action: 'not-installed' },
        ]);
        // old script left intact — never leave user without hook
        expect(fs.readFileSync(path.join(scriptsDir, 'session-start'), 'utf-8')).toContain('OLD');
    });

    it('refreshes an installed Codex hook script and skips the untouched Claude target', () => {
        const codexScriptsDir = path.join(tmpHome, '.awm/hooks/codex');
        fs.mkdirSync(codexScriptsDir, { recursive: true });
        fs.writeFileSync(path.join(codexScriptsDir, 'session-start'), '#!/usr/bin/env bash\necho "OLD CODEX"', { mode: 0o755 });

        const codexHooksPath = path.join(tmpHome, '.codex/hooks.json');
        fs.mkdirSync(path.dirname(codexHooksPath), { recursive: true });
        fs.writeFileSync(codexHooksPath, JSON.stringify({
            hooks: {
                SessionStart: [{
                    matcher: 'startup|resume|clear|compact',
                    hooks: [{
                        type: 'command',
                        command: path.join(codexScriptsDir, 'session-start'),
                        statusMessage: 'Loading AWM session state',
                    }],
                }],
            },
        }, null, 2));

        const regHooks = path.join(tmpRegistry, 'hooks');
        fs.mkdirSync(regHooks, { recursive: true });
        fs.writeFileSync(path.join(regHooks, 'codex-session-start'), '#!/usr/bin/env bash\necho "NEW CODEX"', { mode: 0o755 });

        const { resyncInstalledHooks } = require('../../../src/commands/hooks/resync');
        const results = resyncInstalledHooks(tmpRegistry);

        expect(results).toEqual([
            { agent: 'claude-code', action: 'not-installed' },
            { agent: 'codex', action: 'resynced' },
            { agent: 'cursor', action: 'not-installed' },
        ]);
        expect(fs.readFileSync(path.join(codexScriptsDir, 'session-start'), 'utf-8')).toContain('NEW CODEX');
    });

    it('adds the missing receipt command to installed Codex and Cursor hooks, once, and touches nothing else', () => {
        writeRegistry('#!/bin/sh\n');
        for (const name of ['codex-session-start', 'cursor-session-start', 'cursor-pre-compact', 'cursor-post-tool-use']) {
            fs.writeFileSync(path.join(tmpRegistry, 'hooks', name), '#!/bin/sh\n', { mode: 0o755 });
        }
        const { installHook } = require('../../../src/commands/hooks/install');
        const { resyncInstalledHooks } = require('../../../src/commands/hooks/resync');
        const { computeHookStatus } = require('../../../src/commands/hooks/status');
        const files = { codex: path.join(tmpHome, '.codex', 'hooks.json'), cursor: path.join(tmpHome, '.cursor', 'hooks.json') };
        for (const agent of ['codex', 'cursor'] as const) {
            installHook({ agent, registryRoot: tmpRegistry, installMethod: 'copy', baselineRegistryVersion: '4.9.0' });
        }
        const commandsOf = (agent: 'codex' | 'cursor'): string[] => {
            const file = JSON.parse(fs.readFileSync(files[agent], 'utf8'));
            return agent === 'codex'
                ? file.hooks.SessionStart.flatMap((group: any) => group.hooks.map((hook: any) => hook.command))
                : file.hooks.sessionStart.map((hook: any) => hook.command);
        };
        // What an installation from before the receipt command looks like, with a user's own hook.
        for (const agent of ['codex', 'cursor'] as const) {
            const file = JSON.parse(fs.readFileSync(files[agent], 'utf8'));
            if (agent === 'codex') {
                file.hooks.SessionStart[0].hooks.pop();
                file.hooks.SessionStart.push({ matcher: 'startup', hooks: [{ type: 'command', command: 'echo mine' }] });
            } else {
                file.hooks.sessionStart.pop();
                file.hooks.sessionStart.push({ command: 'echo mine' });
            }
            fs.writeFileSync(files[agent], JSON.stringify(file));
            expect(computeHookStatus(agent).overall).toBe('DEGRADED');
        }

        for (let run = 0; run < 2; run++) resyncInstalledHooks(tmpRegistry);

        for (const agent of ['codex', 'cursor'] as const) {
            expect(commandsOf(agent).filter((command) => command === `awm hooks entry-receipt --agent ${agent}`)).toHaveLength(1);
            expect(commandsOf(agent)).toContain('echo mine');
            expect(computeHookStatus(agent).checks.entryCapture).toMatchObject({ ok: true });
        }
    });

    it('never adds the receipt command where the AWM hook is not installed', () => {
        writeRegistry('#!/bin/sh\n');
        const file = path.join(tmpHome, '.cursor', 'hooks.json');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const own = JSON.stringify({ version: 1, hooks: { sessionStart: [{ command: 'echo mine' }] } });
        fs.writeFileSync(file, own);
        const { resyncInstalledHooks } = require('../../../src/commands/hooks/resync');
        resyncInstalledHooks(tmpRegistry);
        expect(fs.readFileSync(file, 'utf8')).toBe(own);
    });
});
