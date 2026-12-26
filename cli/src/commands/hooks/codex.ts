// cli/src/commands/hooks/codex.ts
//
// Codex hook adapter: merges a single AWM SessionStart entry into
// ~/.codex/hooks.json. Unlike Claude's wrapper-script model, the Codex
// SessionStart entry invokes the installed script directly (no run-hook.cmd
// indirection, no bootstrap-skill symlink).

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { getHookConfig } from '../../providers';
import { isDeadAwmHookEntry, backupManagedFile, syncExecutable, readStrictJson, checkExecutable } from './shared';
import { writeFileAtomic } from '../../core/atomic-file';
import { isSessionId, type HostEventOutcome } from '../../core/currentness/entry';
import type { InstallOptions, InstallResult, UninstallResult, HookStatus, CheckResult } from './shared';

/** Command the SessionStart group runs beside the bootstrap script (ENT-02). Silent on stdout. */
export const CODEX_ENTRY_COMMAND = 'awm hooks entry-receipt --agent codex';

/**
 * Codex `SessionStart` -> launch. `session_id` is the thread id that Codex exports to shell
 * commands as CODEX_THREAD_ID (a root thread and its session share one id); subagents get
 * SubagentStart instead. The same hook fires for CLI and App Server threads. Resume, compact and
 * fork keep an earlier delivery, so they never count as a new reading.
 * Codex runs this hook with the first turn, after it read its instructions, so the receipt only
 * ever detects later changes: a Codex session is never `current` (design §3.1).
 */
export function codexEntryEvent(raw: unknown): HostEventOutcome {
    const event = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    if (event.hook_event_name !== 'SessionStart' || !isSessionId(event.session_id) || typeof event.source !== 'string'
        || typeof event.cwd !== 'string' || !path.isAbsolute(event.cwd)) {
        return { kind: 'rejected', reason: 'not a Codex SessionStart event' };
    }
    const transcript = event.transcript_path ?? undefined;
    if (transcript !== undefined && (typeof transcript !== 'string' || !path.isAbsolute(transcript)
        || !path.basename(transcript).includes(event.session_id))) {
        return { kind: 'rejected', reason: 'transcript_path does not belong to this session' };
    }
    if (event.source !== 'startup' && event.source !== 'clear') return { kind: 'preserved', reason: `${event.source} keeps the session identity` };
    return {
        kind: 'launch',
        launch: { provider: 'codex', sessionId: event.session_id, cwd: event.cwd, ...(transcript === undefined ? {} : { transcriptPath: transcript }) },
    };
}

function codexMatcher(): string {
    const config = getHookConfig('codex');
    if (!config || config.type !== 'codex-hooks-json') {
        throw new Error('Codex hook configuration is unavailable');
    }
    return config.matcher;
}

export function awmCodexEntry(scriptsDir: string): object {
    return {
        matcher: codexMatcher(),
        hooks: [{
            type: 'command',
            command: path.join(scriptsDir, 'session-start'),
            statusMessage: 'Loading AWM session state',
        }, {
            type: 'command',
            command: CODEX_ENTRY_COMMAND,
        }],
    };
}

/**
 * Una entrada NUESTRA en `SessionStart` de Codex que ya no es la canonica (#184).
 *
 * Medido en una Mac real: `hooks.json` con dos entradas de AWM cuyos matchers se
 * solapan en startup/clear/compact, o sea el hook corre dos veces por sesion y el
 * contexto se inyecta dos veces. Ninguna de las dos vias existentes la alcanzaba:
 * `isAwmCodexEntry` exige el matcher ACTUAL, e `isDeadAwmHookEntry` compara el
 * basename del ejecutable contra 'session-start' cuando aca el ejecutable es
 * `run-hook.cmd`. Y no es "muerta": el wrapper existe porque Claude Code si lo usa,
 * asi que ninguna prueba de vivencia puede alcanzarla.
 *
 * Se reconoce por PROCEDENCIA y no-canonicidad, en dos formas:
 *
 *  - `run-hook.cmd session-start`: el contrato de wrapper que escribe el adapter de
 *    Claude (claude.ts) y que este adapter declara no usar. En el archivo de Codex
 *    solo puede ser un resto de una version anterior.
 *  - nuestro propio script con el matcher viejo: misma ruta exacta que instalamos,
 *    pero el matcher cambio, asi que el instalador la ignoraba y AGREGABA otra.
 *
 * Deliberadamente fuera: una instalacion paralela VIVA de otro AWM_HOME, que usa la
 * forma nativa con su propia ruta. `isDeadAwmHookEntry` la preserva a proposito y
 * esta funcion no revierte esa decision.
 */
export function isStaleAwmCodexEntry(entry: unknown, scriptsDir: string, canonicalMatcher: string): boolean {
    const candidate = entry as { matcher?: unknown; hooks?: unknown };
    if (!Array.isArray(candidate?.hooks)) return false;
    const ours = path.join(scriptsDir, 'session-start');
    return candidate.hooks.some((hook: unknown) => {
        const command = (hook as { command?: unknown })?.command;
        if (typeof command !== 'string' || command.length === 0) return false;
        const [executable, ...args] = command.split(' ');
        if (path.basename(executable) === 'run-hook.cmd' && args.join(' ') === 'session-start') return true;
        return executable === ours && candidate.matcher !== canonicalMatcher;
    });
}

function isAwmCodexEntry(entry: any, scriptsDir: string): boolean {
    return (
        entry?.matcher === codexMatcher() &&
        Array.isArray(entry?.hooks) &&
        entry.hooks.some((h: any) => typeof h?.command === 'string' && h.command.includes(scriptsDir))
    );
}

export function installCodexHook(options: InstallOptions): InstallResult {
    const config = getHookConfig('codex');
    if (!config || config.type !== 'codex-hooks-json') {
        throw new Error('Codex hook configuration is unavailable');
    }

    const source = path.join(options.registryRoot, 'hooks/codex-session-start');
    if (!fs.existsSync(source)) {
        throw new Error(`Codex hook source missing: ${source}. Run 'awm update' first.`);
    }

    const current = readStrictJson(config.settingsPath);
    const hooks = current.hooks && typeof current.hooks === 'object'
        ? current.hooks as Record<string, unknown>
        : {};
    const raw: any[] = Array.isArray(hooks.SessionStart) ? hooks.SessionStart : [];
    // Se podan primero las entradas nuestras que apuntan a un script inexistente: son
    // restos de otro AWM_HOME ya borrado, y el agente las intenta ejecutar cada sesion.
    // Una instalacion paralela VIVA no se toca — su script existe. Ver isDeadAwmHookEntry.
    const entries = raw.filter((entry) => !isDeadAwmHookEntry(entry, codexMatcher(), 'session-start', config.scriptsDir)
        && !isStaleAwmCodexEntry(entry, config.scriptsDir, codexMatcher()));
    const matches = entries.filter((entry) => isAwmCodexEntry(entry, config.scriptsDir));
    if (matches.length > 1) {
        throw new Error('multiple AWM SessionStart entries in Codex hooks.json');
    }

    const newEntry = awmCodexEntry(config.scriptsDir);

    // `pruned` gana sobre el early-return: si se saco basura hay que ESCRIBIRLA, aunque
    // nuestra entrada ya este identica. Sin esto la poda se calculaba y se tiraba, y el
    // archivo quedaba igual — lo detecto su propio test.
    const pruned = raw.length !== entries.length;
    if (!pruned && matches.length === 1 && JSON.stringify(matches[0]) === JSON.stringify(newEntry)) {
        return { status: 'already-up-to-date', scriptsDir: config.scriptsDir, settingsPath: config.settingsPath, backupPath: null };
    }

    const nextEntries = matches.length === 1
        ? entries.map((entry) => isAwmCodexEntry(entry, config.scriptsDir) ? newEntry : entry)
        : [...entries, newEntry];

    const merged = { ...current, hooks: { ...hooks, SessionStart: nextEntries } };
    const backupPath = backupManagedFile(config.settingsPath);
    syncExecutable(source, path.join(config.scriptsDir, 'session-start'), options.installMethod);
    writeFileAtomic(config.settingsPath, JSON.stringify(merged, null, 2) + '\n');

    return { status: 'installed', scriptsDir: config.scriptsDir, settingsPath: config.settingsPath, backupPath };
}

function checkCodexSettingsEntry(settingsPath: string, scriptsDir: string, matcher: string, eventName: string): CheckResult {
    if (!fs.existsSync(settingsPath)) {
        return { ok: false, detail: `hooks.json not found: ${settingsPath}` };
    }
    let parsed: any;
    try {
        parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
    } catch {
        return { ok: false, detail: 'hooks.json is not valid JSON' };
    }
    const entries: any[] = parsed?.hooks?.[eventName] ?? [];
    const awmEntry = entries.find((e) =>
        e?.matcher === matcher &&
        (e?.hooks ?? []).some((h: any) => typeof h?.command === 'string' && h.command.includes(scriptsDir))
    );
    if (!awmEntry) {
        return { ok: false, detail: `no AWM SessionStart entry in ${settingsPath}` };
    }
    return { ok: true, detail: settingsPath };
}

function checkCodexEntryCapture(settingsPath: string, scriptsDir: string, matcher: string, eventName: string): CheckResult {
    try {
        const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
        const entries: any[] = parsed?.hooks?.[eventName] ?? [];
        if (entries.some((entry) => entry?.matcher === matcher
            && (entry?.hooks ?? []).some((hook: any) => typeof hook?.command === 'string' && hook.command.includes(scriptsDir))
            && entry.hooks.some((hook: any) => hook?.command === CODEX_ENTRY_COMMAND))) return { ok: true, detail: settingsPath };
    } catch { /* missing or invalid hooks.json cannot capture the session start */ }
    return { ok: false, detail: 'AWM session receipt hook is missing; rerun awm hooks install --agent codex' };
}

function hashFile(file: string): string {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/**
 * Trust derives from ~/.awm/hooks/codex/heartbeat.json, a small file the
 * running session-start hook is expected to write (out of scope for this
 * task — we only read it here). No heartbeat yet => pending-trust (hook
 * installed but never confirmed running). Heartbeat present but its stored
 * hash doesn't match the currently installed script => stale (resynced or
 * tampered with since the last confirmed run). Hash matches => healthy.
 */
function computeCodexTrust(scriptCheck: CheckResult, scriptPath: string, heartbeatPath: string): HookStatus['trust'] {
    if (!scriptCheck.ok) return undefined;
    if (!fs.existsSync(heartbeatPath)) return 'pending-trust';
    let heartbeat: any;
    try {
        heartbeat = JSON.parse(fs.readFileSync(heartbeatPath, 'utf-8'));
    } catch {
        return 'stale';
    }
    return heartbeat?.hash === hashFile(scriptPath) ? 'healthy' : 'stale';
}

export function computeCodexHookStatus(agent: 'codex'): HookStatus {
    const config = getHookConfig(agent);
    if (!config || config.type !== 'codex-hooks-json') {
        throw new Error('Codex hook configuration is unavailable');
    }

    const scriptPath = path.join(config.scriptsDir, 'session-start');
    const heartbeatPath = path.join(config.scriptsDir, 'heartbeat.json');

    const sessionStartScript = checkExecutable(scriptPath);
    const settingsEntry = checkCodexSettingsEntry(config.settingsPath, config.scriptsDir, config.matcher, config.eventName);

    const entryCapture = checkCodexEntryCapture(config.settingsPath, config.scriptsDir, config.matcher, config.eventName);

    const allOk = sessionStartScript.ok && settingsEntry.ok && entryCapture.ok;
    const settingsOnlyMissing = !settingsEntry.ok && sessionStartScript.ok;

    // Trust only makes sense once the AWM entry is actually present in
    // hooks.json — otherwise there's nothing installed to trust.
    const trust = settingsEntry.ok
        ? computeCodexTrust(sessionStartScript, scriptPath, heartbeatPath)
        : undefined;

    // `overall` IGNORABA `trust` por completo, asi que `awm hooks status` imprimia
    // `Status: HEALTHY` dos lineas debajo de `Trust: … pending-trust`. Una corrida real
    // del playbook leyo esa salida y concluyo que el hook andaba. `doctor --json` decia
    // la verdad; la vista humana, no — y es la que mira una persona. Ver D-010.
    let overall: HookStatus['overall'];
    if (!allOk) overall = settingsOnlyMissing ? 'NOT_INSTALLED' : 'DEGRADED';
    else if (trust === 'stale') overall = 'DEGRADED';
    else if (trust === 'pending-trust') overall = 'PENDING_TRUST';
    else overall = 'HEALTHY';

    return {
        overall,
        trust,
        checks: { sessionStartScript, settingsEntry, entryCapture },
    };
}

export function uninstallCodexHook(agent: 'codex'): UninstallResult {
    const config = getHookConfig(agent);
    if (!config || config.type !== 'codex-hooks-json') {
        throw new Error('Codex hook configuration is unavailable');
    }

    if (!fs.existsSync(config.settingsPath)) {
        return { status: 'not-installed', backupPath: null };
    }

    const current = readStrictJson(config.settingsPath);
    const hooks = current.hooks && typeof current.hooks === 'object'
        ? current.hooks as Record<string, unknown>
        : {};
    const entries: any[] = Array.isArray(hooks.SessionStart) ? hooks.SessionStart : [];
    const beforeLength = entries.length;
    const filtered = entries.filter((e) => !isAwmCodexEntry(e, config.scriptsDir));

    if (filtered.length === beforeLength) {
        return { status: 'not-installed', backupPath: null };
    }

    const backupPath = backupManagedFile(config.settingsPath);

    const nextHooks: Record<string, unknown> = { ...hooks };
    if (filtered.length === 0) {
        delete nextHooks.SessionStart;
    } else {
        nextHooks.SessionStart = filtered;
    }
    const nextConfig: Record<string, unknown> = { ...current, hooks: nextHooks };
    if (Object.keys(nextHooks).length === 0) {
        delete nextConfig.hooks;
    }

    writeFileAtomic(config.settingsPath, JSON.stringify(nextConfig, null, 2) + '\n');

    return { status: 'uninstalled', backupPath };
}

/**
 * Adds the receipt command to an installed AWM SessionStart group that lacks it (used by resync,
 * so `awm update` reaches installations older than the command). No AWM group, no change.
 */
export function mergeCodexEntryCommand(config: { settingsPath: string; scriptsDir: string }): void {
    let current: Record<string, any>;
    try { current = readStrictJson(config.settingsPath); } catch { return; }
    const entries: any[] = Array.isArray(current?.hooks?.SessionStart) ? current.hooks.SessionStart : [];
    const group = entries.find((entry) => isAwmCodexEntry(entry, config.scriptsDir));
    if (!group || group.hooks.some((hook: any) => hook?.command === CODEX_ENTRY_COMMAND)) return;
    group.hooks.push({ type: 'command', command: CODEX_ENTRY_COMMAND });
    backupManagedFile(config.settingsPath);
    writeFileAtomic(config.settingsPath, JSON.stringify(current, null, 2) + '\n');
}

/** Refresh the Codex hook's script file in place (used by resync). Assumes the caller has verified the settings entry is already present. */
export function resyncCodexHookFiles(config: { scriptsDir: string }, registryRoot: string, method: 'symlink' | 'copy'): void {
    const source = path.join(registryRoot, 'hooks/codex-session-start');
    syncExecutable(source, path.join(config.scriptsDir, 'session-start'), method);
}

/** True when the registry has everything needed to resync the Codex hook files. */
export function codexResyncSourcesExist(registryRoot: string): boolean {
    return fs.existsSync(path.join(registryRoot, 'hooks/codex-session-start'));
}
