import fs from 'fs';
import path from 'path';
import { awmHome } from '../../core/paths';
import { readStrictJson } from '../hooks/shared';
import { writeFileAtomic } from '../../core/atomic-file';
import { getSettingsMergeHookConfig } from '../../providers';

const POST_TOOL_USE_EVENT = 'PostToolUse';
const POST_TOOL_USE_MATCHER = 'Write|Edit|MultiEdit';
const AWM_SENSOR_CMD = 'awm sensors hook-fast';
/** What AWM installed before; still recognised so it can be migrated and removed. */
const LEGACY_SENSOR_CMD = 'awm sensors run --fast';

type HookEntry = { type: 'command'; command: string; };
type HookMatcher = { matcher: string; hooks: HookEntry[]; };

function defaultSettingsPath(): string {
    // Se toma de la config del provider, no de una ruta hardcodeada: era la
    // cuarta copia de este path en el codigo.
    return getSettingsMergeHookConfig('claude-code').settingsPath;
}

/** Lectura ESTRICTA, compartida con los demas escritores de este archivo.
 *
 *  Antes esto era `try { JSON.parse(...) } catch { return {} }` y el `{}` se
 *  escribia de vuelta — asi que un JSON malformado (una coma de mas, el error
 *  de edicion a mano mas comun) BORRABA el settings.json entero del usuario y
 *  la operacion reportaba exito. Verificado destruyendo `model`, `permissions`
 *  y el propio hook SessionStart de AWM. El escritor hermano
 *  (`installClaudeHook`) ya se negaba correctamente ante el mismo archivo.
 *
 *  AWM hace MERGE sobre archivos que son del usuario; nunca los clobberea. Ante
 *  un archivo que no se puede parsear, la unica accion segura es negarse. */
function readSettings(p: string): any {
    return readStrictJson(p);
}

const isManagedCommand = (command: unknown): boolean => command === AWM_SENSOR_CMD || command === LEGACY_SENSOR_CMD;

/** The matcher entry AWM writes its command into; foreign hooks may share it. */
function isAwmMatcher(entry: HookMatcher): boolean {
    return entry?.matcher === POST_TOOL_USE_MATCHER && Array.isArray(entry.hooks);
}

const holds = (entries: HookMatcher[], command: string): boolean =>
    entries.some(entry => isAwmMatcher(entry) && entry.hooks.some(hook => hook?.command === command));

/** The historical command becomes the current one (or goes, if that one is already there). Nothing else changes. */
function migrated(entries: HookMatcher[]): HookMatcher[] | null {
    if (!holds(entries, LEGACY_SENSOR_CMD)) return null;
    let present = holds(entries, AWM_SENSOR_CMD);
    return entries.flatMap(entry => {
        if (!isAwmMatcher(entry)) return [entry];
        const hooks = entry.hooks.flatMap(hook => {
            if (hook?.command !== LEGACY_SENSOR_CMD) return [hook];
            if (present) return [];
            present = true;
            return [{ ...hook, command: AWM_SENSOR_CMD }];
        });
        return hooks.length === 0 ? [] : [{ ...entry, hooks }];
    });
}

function writeEntries(settingsPath: string, settings: any, entries: HookMatcher[]): void {
    const updated = { ...settings, hooks: { ...(settings.hooks ?? {}), [POST_TOOL_USE_EVENT]: entries } };
    if (entries.length === 0) delete updated.hooks[POST_TOOL_USE_EVENT];
    if (Object.keys(updated.hooks).length === 0) delete updated.hooks;
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    writeFileAtomic(settingsPath, `${JSON.stringify(updated, null, 2)}\n`);
}

function backupSettings(settingsPath: string): string | undefined {
    if (!fs.existsSync(settingsPath)) return undefined;
    const backupDir = path.join(awmHome(), 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const ts = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '-').slice(0, 19);
    const backupPath = path.join(backupDir, `settings.json.${ts}.sensor.bak`);
    fs.copyFileSync(settingsPath, backupPath);
    return backupPath;
}

export function installSensorHook(settingsPath: string = defaultSettingsPath()): { status: 'installed' | 'migrated' | 'already-installed'; backupPath?: string } {
    const settings = readSettings(settingsPath);
    const entries: HookMatcher[] = settings?.hooks?.[POST_TOOL_USE_EVENT] ?? [];

    const replaced = migrated(entries);
    if (!replaced && holds(entries, AWM_SENSOR_CMD)) return { status: 'already-installed' };

    const backupPath = backupSettings(settingsPath);
    writeEntries(settingsPath, settings, replaced ?? [...entries, {
        matcher: POST_TOOL_USE_MATCHER,
        hooks: [{ type: 'command', command: AWM_SENSOR_CMD }],
    }]);
    return { status: replaced ? 'migrated' : 'installed', backupPath };
}

/** For synchronisation: brings an installed entry up to date and installs nothing where there is none. */
export function migrateSensorHook(configured: string = defaultSettingsPath()): { status: 'migrated' | 'not-needed'; backupPath?: string } {
    if (!fs.existsSync(configured)) return { status: 'not-needed' };
    // A dotfile-managed settings.json is a link: write its target, as hook resync does, and keep the link.
    const settingsPath = fs.realpathSync(configured);
    const settings = readSettings(settingsPath);
    const replaced = migrated(settings?.hooks?.[POST_TOOL_USE_EVENT] ?? []);
    if (!replaced) return { status: 'not-needed' };
    const backupPath = backupSettings(settingsPath);
    writeEntries(settingsPath, settings, replaced);
    return { status: 'migrated', backupPath };
}

export function uninstallSensorHook(settingsPath: string = defaultSettingsPath()): { status: 'removed' | 'not-found' } {
    if (!fs.existsSync(settingsPath)) return { status: 'not-found' };
    const settings = readSettings(settingsPath);
    const entries: HookMatcher[] = settings?.hooks?.[POST_TOOL_USE_EVENT] ?? [];
    if (!holds(entries, AWM_SENSOR_CMD) && !holds(entries, LEGACY_SENSOR_CMD)) return { status: 'not-found' };

    writeEntries(settingsPath, settings, entries.flatMap(entry => {
        if (!isAwmMatcher(entry)) return [entry];
        const hooks = entry.hooks.filter(hook => !isManagedCommand(hook?.command));
        return hooks.length === 0 ? [] : [{ ...entry, hooks }];
    }));
    return { status: 'removed' };
}
