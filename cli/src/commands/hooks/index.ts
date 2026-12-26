import { Command } from 'commander';
import os from 'os';
import { pendingTrustGuidance } from './trust-guidance';
import pc from 'picocolors';
import { confirm, isCancel } from '@clack/prompts';
import { getPreferences } from '../../utils/config';
import { installHook } from './install';
import { uninstallHook } from './uninstall';
import { computeHookStatus } from './status';
import { AGENT_TARGETS, AgentTarget, getHookConfig, providerFor } from '../../providers';
import { capabilityRoot } from '../../core/registries';
import { MAX_HOST_EVENT_BYTES, recordHostEntry } from './entry';
import { captureCursorStop } from '../../core/evidence/cursor-verdict';
import { parseJsonNoDuplicate } from '../../core/plan/json';

/** Cota del evento de cierre de un subagente. */
const MAX_STOP_EVENT_BYTES = 2 * 1024 * 1024;

const HOOK_TARGETS = AGENT_TARGETS.filter((a) => getHookConfig(a));

/**
 * `hooks` nacio con `-t, --target` y el resto del CLI (`add`, `remove`, `sync`,
 * `update`, `doctor`) usa `-a, --agent`. La asimetria se cobro una corrida real del
 * playbook: `awm hooks status --agent codex` fallaba con `unknown option`. Se acepta
 * `--agent` como alias en vez de renombrar, para no romper a quien ya scriptea
 * `--target`. Ver D-010.
 */
function resolveHookTarget(options: { target?: string; agent?: string }): AgentTarget {
    return (options.agent ?? options.target ?? 'claude-code') as AgentTarget;
}

function targetOptionDescription(): string {
    return `Target harness (${HOOK_TARGETS.join('|')})`;
}

async function readHostEvent(): Promise<string> {
    if (process.stdin.isTTY) throw new Error('entry-receipt reads the host startup event on stdin');
    let content = '';
    for await (const chunk of process.stdin) {
        content += String(chunk);
        if (content.length > MAX_HOST_EVENT_BYTES) throw new Error('host startup event is too large');
    }
    return content;
}

/**
 * Una sola lectura acotada de stdin y siempre `{}`: el hook es observación, nunca
 * pide un `followup_message` ni bloquea al host.
 */
async function cursorSubagentStop(): Promise<void> {
    try {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of process.stdin) {
            const bytes = Buffer.from(chunk as Buffer | string);
            size += bytes.length;
            if (size > MAX_STOP_EVENT_BYTES) throw new Error('subagent event is too large');
            chunks.push(bytes);
        }
        const value = parseJsonNoDuplicate(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
        const cwds = [process.env.CURSOR_PROJECT_DIR, process.cwd()].filter((dir): dir is string => typeof dir === 'string' && dir.length > 0);
        captureCursorStop({ cwds, value, home: os.homedir() });
    } catch {
        process.stderr.write('AWM cycle capture: the event was not recorded\n');
    }
    process.stdout.write('{}\n');
}

export function registerHooksCommand(program: Command): void {
    const hooks = program.command('hooks').description('Manage SessionStart bootstrap hooks');

    hooks.command('cursor-subagent-stop')
        .description('record the verdict of a reserved Cursor subagent (run by the host hook, not by the agent)')
        .action(cursorSubagentStop);

    // Host channel only. Silent on stdout unless --json: a SessionStart hook's stdout is added to
    // the model context, and the launch acknowledgement belongs to the controller.
    hooks.command('entry-receipt')
        .description('record the startup receipt of a new host session (run by the host hook, not by the agent)')
        .requiredOption('--agent <agent>', 'host that emitted the event (claude-code|codex|cursor)')
        .option('--json', 'emit the outcome as JSON')
        .action(async (options: { agent: string; json?: boolean }) => {
            try {
                const result = recordHostEntry(options.agent as AgentTarget, await readHostEvent());
                if (options.json) process.stdout.write(`${JSON.stringify(result)}\n`);
                // Cursor reads JSON from its hooks; Claude and Codex add any stdout to the context.
                else if (options.agent === 'cursor') process.stdout.write('{}\n');
                if (result.status !== 'rejected') return;
                process.stderr.write(`awm: session receipt rejected: ${result.reason}\n`);
            } catch (error) {
                process.stderr.write(`awm: session receipt not recorded: ${error instanceof Error ? error.message : String(error)}\n`);
            }
            process.exitCode = 1;
        });

    hooks.command('install')
        .description('Install the AWM bootstrap hook into the target harness')
        .option('-t, --target <target>', targetOptionDescription(), 'claude-code')
        .option('-a, --agent <agent>', 'Alias de --target, por simetria con el resto del CLI')
        .option('-y, --yes', 'Skip interactive confirmations', false)
        .action(async (options: { target?: string; agent?: string; yes?: boolean }) => {
            const agent = resolveHookTarget(options);
            const prefs = getPreferences();

            const hooksRoot = capabilityRoot('hooks');
            if (!hooksRoot) {
                console.error(pc.red('No configured registry provides hooks/ — run `awm update` first.'));
                process.exit(1);
            }

            try {
                const result = installHook({
                    agent,
                    registryRoot: hooksRoot,
                    installMethod: prefs.installMethod
                });

                if (result.status === 'already-up-to-date') {
                    console.log(pc.green('✓ Hook already installed and up-to-date.'));
                    return;
                }

                console.log('');
                console.log(pc.green('✓ AWM bootstrap hook installed.'));
                console.log('');
                console.log(`  Scripts:        ${result.scriptsDir}/session-start`);
                if (agent === 'claude-code') {
                    console.log(`                  ${result.scriptsDir}/run-hook.cmd`);
                    console.log(`                  ${result.scriptsDir}/using-awm.md (composed context, written)`);
                }
                console.log('');
                console.log(`  Settings file:  ${result.settingsPath}`);
                if (result.backupPath) {
                    console.log(`  Backup:         ${result.backupPath}`);
                }
                console.log('');
                console.log('  Active on:      startup | /clear | /compact');
                console.log('');
                console.log(`  Verify:         ${pc.cyan('awm hooks status')}`);
                console.log(`  Remove:         ${pc.cyan('awm hooks uninstall')}`);
                console.log('');
                console.log(pc.yellow(`  ⚠ Restart ${providerFor(agent).label} to activate the hook in existing sessions.`));
            } catch (e: any) {
                console.error(pc.red(`✗ ${e.message}`));
                process.exit(1);
            }
        });

    hooks.command('uninstall')
        .description('Remove the AWM bootstrap hook')
        .option('-t, --target <target>', targetOptionDescription(), 'claude-code')
        .option('-a, --agent <agent>', 'Alias de --target, por simetria con el resto del CLI')
        .option('-y, --yes', 'Skip interactive confirmations', false)
        .action(async (options: { target?: string; agent?: string; yes?: boolean }) => {
            const agent = resolveHookTarget(options);

            if (!options.yes && process.stdin.isTTY) {
                const ok = await confirm({ message: 'Remove AWM bootstrap hook from settings.json?' });
                if (isCancel(ok) || ok !== true) {
                    console.log('Cancelled.');
                    return;
                }
            }

            try {
                const result = uninstallHook({ agent });
                if (result.status === 'not-installed') {
                    console.log(pc.yellow('No AWM hook entry found. Nothing to uninstall.'));
                    return;
                }
                console.log(pc.green('✓ AWM bootstrap hook removed.'));
                if (result.backupPath) {
                    console.log(`  Backup: ${result.backupPath}`);
                }
            } catch (e: any) {
                console.error(pc.red(`✗ ${e.message}`));
                process.exit(1);
            }
        });

    hooks.command('status')
        .description('Check the bootstrap hook installation status')
        .option('-t, --target <target>', targetOptionDescription(), 'claude-code')
        .option('-a, --agent <agent>', 'Alias de --target, por simetria con el resto del CLI')
        .action((options: { target?: string; agent?: string }) => {
            const agent = resolveHookTarget(options);
            try {
                const result = computeHookStatus(agent);
                const symbol = (ok: boolean) => ok ? pc.green('✓') : pc.red('✗');
                console.log('');
                if (result.checks.bootstrapSkill) {
                    console.log(`  Bootstrap skill:    ${symbol(result.checks.bootstrapSkill.ok)} ${result.checks.bootstrapSkill.detail}`);
                }
                console.log(`  Session-start:      ${symbol(result.checks.sessionStartScript.ok)} ${result.checks.sessionStartScript.detail}`);
                if (result.checks.runHookWrapper) {
                    console.log(`  Run-hook wrapper:   ${symbol(result.checks.runHookWrapper.ok)} ${result.checks.runHookWrapper.detail}`);
                }
                console.log(`  Settings entry:     ${symbol(result.checks.settingsEntry.ok)} ${result.checks.settingsEntry.detail}`);
                if (result.checks.entryCapture) {
                    console.log(`  Session receipt:    ${symbol(result.checks.entryCapture.ok)} ${result.checks.entryCapture.detail}`);
                }
                if (result.trust) {
                    const trustSymbol = result.trust === 'healthy' ? pc.green('✓') : result.trust === 'stale' ? pc.red('✗') : pc.yellow('…');
                    console.log(`  Trust:              ${trustSymbol} ${result.trust}`);
                }
                console.log('');
                const overall = result.overall === 'HEALTHY' ? pc.green(result.overall) :
                                result.overall === 'NOT_INSTALLED' || result.overall === 'PENDING_TRUST'
                                    ? pc.yellow(result.overall)
                                    : pc.red(result.overall);
                console.log(`  Status: ${overall}`);
                if (result.overall === 'PENDING_TRUST') {
                    for (const line of pendingTrustGuidance(agent)) console.log(pc.dim(`  ${line}`));
                }
                // PENDING_TRUST no sale 1: no hay nada roto que arreglar, y salir 1 en
                // toda instalacion recien hecha convertiria el comando en ruido.
                if (result.overall !== 'HEALTHY' && result.overall !== 'PENDING_TRUST') {
                    process.exit(1);
                }
            } catch (e: any) {
                console.error(pc.red(`✗ ${e.message}`));
                process.exit(1);
            }
        });
}
