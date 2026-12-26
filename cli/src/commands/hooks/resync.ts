import fs from 'fs';
import path from 'path';
import { AGENT_TARGETS, AgentTarget, getHookConfig } from '../../providers';
import { computeHookStatus } from './status';
import { claudeResyncSourcesExist, installClaudeHook } from './claude';
import { codexResyncSourcesExist, mergeCodexEntryCommand, resyncCodexHookFiles } from './codex';
import { cursorResyncSourcesExist, mergeCursorEntryCommand, resyncCursorHookFiles } from './cursor';

export type ResyncAction = 'resynced' | 'not-installed' | 'registry-missing';

export type ResyncResult = {
    agent: AgentTarget;
    action: ResyncAction;
};

function detectInstallMethod(scriptsDir: string): 'symlink' | 'copy' {
    try {
        return fs.lstatSync(path.join(scriptsDir, 'session-start')).isSymbolicLink() ? 'symlink' : 'copy';
    } catch {
        return 'copy';
    }
}

export function resyncInstalledHooks(
    registryRoot: string,
    targets: AgentTarget[] = [...AGENT_TARGETS],
): ResyncResult[] {
    const results: ResyncResult[] = [];

    for (const agent of targets) {
        const config = getHookConfig(agent);
        if (!config) continue;

        // The receipt command needs no registry file, and a Cursor install without the deferred
        // events does not pass the settings gate below: merge it first (no-op without AWM's hook).
        if (config.type === 'codex-hooks-json') mergeCodexEntryCommand(config);
        if (config.type === 'cursor-hooks-json') mergeCursorEntryCommand(config);

        const status = computeHookStatus(agent);
        if (!status.checks.settingsEntry.ok) {
            results.push({ agent, action: 'not-installed' });
            continue;
        }

        const method = detectInstallMethod(config.scriptsDir);

        switch (config.type) {
            case 'cc-settings-merge': {
                if (!claudeResyncSourcesExist(registryRoot)) {
                    results.push({ agent, action: 'registry-missing' });
                    continue;
                }
                installClaudeHook({ agent: 'claude-code', registryRoot, installMethod: method });
                results.push({ agent, action: 'resynced' });
                break;
            }
            case 'codex-hooks-json': {
                if (!codexResyncSourcesExist(registryRoot)) {
                    results.push({ agent, action: 'registry-missing' });
                    continue;
                }
                resyncCodexHookFiles(config, registryRoot, method);
                results.push({ agent, action: 'resynced' });
                break;
            }
            case 'cursor-hooks-json': {
                if (!cursorResyncSourcesExist(registryRoot)) {
                    results.push({ agent, action: 'registry-missing' });
                    continue;
                }
                resyncCursorHookFiles(config, registryRoot, method);
                results.push({ agent, action: 'resynced' });
                break;
            }
            /* istanbul ignore next -- HookConfig['type'] is exhaustively handled above */
            default: {
                const exhaustive: never = config.type;
                throw new Error(`Unknown hook config type: ${String(exhaustive)}`);
            }
        }
    }

    return results;
}
