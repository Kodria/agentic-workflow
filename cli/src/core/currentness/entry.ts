// cli/src/core/currentness/entry.ts
//
// Entry currentness (ENT-02): which instructions did THIS session actually start with?
//
// A host adapter (commands/hooks/{claude,codex,cursor}.ts) turns a host startup event into a
// HostLaunch; `issueEntryReceipt` records, once per session and never overwritten, the digests
// of the instruction sources and the CLI/registry versions supplied at that launch.
// `verifyEntry` compares that record with the active session identity and the current sources.
// Nothing here runs sensors or calls a model, and nothing writes into the project.
//
// Default-deny: `accepted` is true only for a well-formed receipt of this very Claude Code session
// and root whose every digest and version is observable and unchanged. Codex and Cursor receipts
// only ever prove staleness (design §3.1): their channels cannot prove what was delivered.
//
// Trust boundary: the receipt is local state. It presumes the integrity of the local host and
// proves delivery of the sources, never that the model understood them.

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { awmHome } from '../paths';
import { cliVersion } from '../cli-version';
import { listRegistries, type RegistrySource } from '../registries';
import { execGit } from '../changes/git-env';
import { hostHistory } from './history';
import { instructionDigests } from './sources';

export const ENTRY_PROVIDERS = ['claude-code', 'codex', 'cursor'] as const;
export type EntryProvider = typeof ENTRY_PROVIDERS[number];

const SCHEMA = 'awm-entry-receipt/v1';
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const DIGEST = /^([0-9a-f]{64}|absent)$/;
const COMMIT = /^([0-9a-f]{40,64}|absent)$/;
const MAX_RECEIPT_BYTES = 512 * 1024;
const RECEIPT_FIELDS = ['schema', 'sessionId', 'launchId', 'provider', 'rootId', 'launchDir', 'cliVersion', 'registryCommits', 'resourceDigests', 'issuedAt', 'assurance'];

/** A new-session event observed by a host adapter. Never built from agent input. */
export type HostLaunch = { provider: EntryProvider; sessionId: string; cwd: string; transcriptPath?: string };
export type HostEventOutcome =
    | { kind: 'launch'; launch: HostLaunch }
    | { kind: 'preserved' | 'ignored' | 'rejected'; reason: string };

export type EntryReceipt = {
    schema: typeof SCHEMA;
    sessionId: string;
    launchId: string;
    provider: EntryProvider;
    rootId: string;
    /** Directory the session started in: instruction sources are re-read from there. */
    launchDir: string;
    cliVersion: string;
    registryCommits: Record<string, string>;
    resourceDigests: Record<string, string>;
    issuedAt: string;
    assurance: 'host-event';
};

export type EntryState = 'current' | 'reload-required' | 'unverified';
export type EntryReason =
    | 'current' | 'contracts-changed' | 'provider-unsupported' | 'active-session-unobservable' | 'identity-invalid'
    | 'receipt-missing' | 'receipt-invalid' | 'identity-mismatch' | 'root-mismatch' | 'current-state-unobservable'
    | 'delivery-unprovable';

export type EntryVerdict = {
    accepted: boolean;
    state: EntryState;
    reloadRequired: boolean;
    reason: EntryReason;
    provider: string;
    /** Sources or versions that differ from the launch: file labels, `cli`, `registry:<name>`. */
    changed: string[];
    launchId?: string;
    detail: string;
    remedy: string;
};

export type EntryDeps = {
    cliVersion?: () => string;
    listRegistries?: () => RegistrySource[];
    now?: () => number;
};

export function isEntryProvider(value: unknown): value is EntryProvider {
    return typeof value === 'string' && (ENTRY_PROVIDERS as readonly string[]).includes(value);
}

export function isSessionId(value: unknown): value is string {
    return typeof value === 'string' && SESSION_ID.test(value);
}

/** Variables the host itself sets for the commands it runs. */
const SESSION_VARIABLE: Partial<Record<EntryProvider, string>> = { 'claude-code': 'CLAUDE_CODE_SESSION_ID', codex: 'CODEX_THREAD_ID' };

/**
 * The identity the current process can observe without being told by the agent. Claude Code and
 * Codex export it to shell commands. Cursor documents no such variable (the hook `env` output
 * reaches later hooks only), so its sessions are never accredited from a command.
 */
export function activeSessionId(provider: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
    const variable = isEntryProvider(provider) ? SESSION_VARIABLE[provider] : undefined;
    return variable === undefined ? undefined : env[variable] || undefined;
}

const sha256 = (value: string): string => crypto.createHash('sha256').update(value).digest('hex');

function directoryPath(cwd: string): string {
    if (typeof cwd !== 'string' || cwd.length === 0) throw new Error('entry cwd must be a non-empty directory path');
    const directory = fs.realpathSync(cwd);
    if (!fs.statSync(directory).isDirectory()) throw new Error('entry cwd must be a directory');
    return directory;
}

function projectRoot(cwd: string): string {
    const start = directoryPath(cwd);
    for (let current = start; ;) {
        if (fs.existsSync(path.join(current, '.git'))) return current;
        const parent = path.dirname(current);
        if (parent === current) return start;
        current = parent;
    }
}

function registryCommit(root: string): string | null {
    if (!fs.existsSync(root)) return 'absent';
    try {
        const commit = execGit(root, ['rev-parse', 'HEAD'], { stderr: 'ignore' }).trim();
        return COMMIT.test(commit) ? commit : null;
    } catch {
        return null;
    }
}

type Snapshot = Pick<EntryReceipt, 'cliVersion' | 'registryCommits' | 'resourceDigests'>;

/** Everything observable now, plus what could not be observed. */
function snapshot(provider: EntryProvider, launchDir: string, deps: EntryDeps): { value: Snapshot; unobservable: string[] } {
    let resourceDigests: Record<string, string> = {};
    const unobservable: string[] = [];
    try {
        const directory = directoryPath(launchDir);
        const observed = instructionDigests(provider, directory, projectRoot(directory));
        resourceDigests = observed.digests;
        unobservable.push(...observed.unobservable);
    } catch {
        unobservable.push('launch directory');
    }
    const registryCommits: Record<string, string> = {};
    try {
        for (const registry of (deps.listRegistries ?? listRegistries)()) {
            const commit = registryCommit(registry.contentRoot);
            if (commit === null) unobservable.push(`registry:${registry.name}`);
            else registryCommits[registry.name] = commit;
        }
    } catch {
        unobservable.push('registry inventory');
    }
    return { value: { cliVersion: (deps.cliVersion ?? cliVersion)(), registryCommits, resourceDigests }, unobservable };
}

/** The private state file of one session. The id is hashed: it never becomes a path component. */
export function entryReceiptPath(provider: EntryProvider, sessionId: string): string {
    if (!isEntryProvider(provider)) throw new Error('entry provider is not supported');
    if (!isSessionId(sessionId)) throw new Error('entry session id is invalid');
    return path.join(awmHome(), 'state', 'entry', provider, `${sha256(sessionId)}.json`);
}

function stringMap(value: unknown, pattern: RegExp): value is Record<string, string> {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        && Object.values(value).every((item) => typeof item === 'string' && pattern.test(item));
}

function parseReceipt(text: string): EntryReceipt | null {
    let raw: unknown;
    try { raw = JSON.parse(text); } catch { return null; }
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const value = raw as Record<string, unknown>;
    const keys = Object.keys(value);
    if (keys.length !== RECEIPT_FIELDS.length || !RECEIPT_FIELDS.every((field) => keys.includes(field))) return null;
    const valid = value.schema === SCHEMA && value.assurance === 'host-event'
        && isSessionId(value.sessionId) && isEntryProvider(value.provider)
        && typeof value.launchId === 'string' && /^[0-9a-f-]{36}$/.test(value.launchId)
        && typeof value.rootId === 'string' && /^[0-9a-f]{64}$/.test(value.rootId)
        && typeof value.launchDir === 'string' && value.launchDir.length <= 4096 && path.isAbsolute(value.launchDir)
        && typeof value.cliVersion === 'string' && value.cliVersion.length > 0 && value.cliVersion.length <= 128
        && typeof value.issuedAt === 'string' && !Number.isNaN(Date.parse(value.issuedAt))
        && stringMap(value.registryCommits, COMMIT) && stringMap(value.resourceDigests, DIGEST);
    return valid ? value as unknown as EntryReceipt : null;
}

export function readEntryReceipt(provider: EntryProvider, sessionId: string): { state: 'present'; receipt: EntryReceipt } | { state: 'missing' | 'invalid' } {
    const file = entryReceiptPath(provider, sessionId);
    try {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.size > MAX_RECEIPT_BYTES) return { state: 'invalid' };
        const receipt = parseReceipt(fs.readFileSync(file, 'utf8'));
        return receipt ? { state: 'present', receipt } : { state: 'invalid' };
    } catch (error) {
        return { state: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'invalid' };
    }
}

/**
 * Records the launch of a new host session. A session that already has a receipt keeps it:
 * re-reading the disk never renews what that session was given (ENT-02).
 */
export function issueEntryReceipt(launch: HostLaunch, deps: EntryDeps = {}): { status: 'issued' | 'preserved'; receipt: EntryReceipt } {
    if (!launch || !isEntryProvider(launch.provider)) throw new Error('entry launch requires a supported provider');
    if (!isSessionId(launch.sessionId)) throw new Error('entry launch requires a valid session id');
    const root = projectRoot(launch.cwd);
    const file = entryReceiptPath(launch.provider, launch.sessionId);
    const existing = (): { status: 'preserved'; receipt: EntryReceipt } => {
        const stored = readEntryReceipt(launch.provider, launch.sessionId);
        if (stored.state !== 'present') throw new Error(`entry receipt is unreadable and will not be overwritten: ${file}`);
        return { status: 'preserved', receipt: stored.receipt };
    };
    if (fs.existsSync(file)) return existing();

    // A new session has no model turns yet; one that has them did not just start (history.ts).
    const history = hostHistory(launch.provider, launch.sessionId, launch.transcriptPath);
    if (history === 'model-turns') throw new Error('entry receipt not issued: this session already has model turns');
    if (history === 'unobservable') throw new Error('entry receipt not issued: the session history cannot be observed');

    const launchDir = directoryPath(launch.cwd);
    const observed = snapshot(launch.provider, launchDir, deps);
    if (observed.unobservable.length > 0) throw new Error(`entry receipt not issued: ${observed.unobservable.join(', ')} cannot be observed`);
    const receipt: EntryReceipt = {
        schema: SCHEMA,
        sessionId: launch.sessionId,
        launchId: crypto.randomUUID(),
        provider: launch.provider,
        rootId: sha256(root),
        launchDir,
        ...observed.value,
        issuedAt: new Date((deps.now ?? Date.now)()).toISOString(),
        assurance: 'host-event',
    };
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    try {
        fs.writeFileSync(file, `${JSON.stringify(receipt)}\n`, { flag: 'wx', mode: 0o600 });
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') return existing();
        throw error;
    }
    return { status: 'issued', receipt };
}

/** Keys that differ. A key missing now counts only when everything could be observed. */
function differing(before: Record<string, string>, after: Record<string, string>, complete: boolean, prefix = ''): string[] {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])]
        .filter((key) => before[key] !== after[key] && (complete || after[key] !== undefined))
        .sort()
        .map((key) => `${prefix}${key}`);
}

const NEW_SESSION = 'Start a new session so the host delivers the current instructions; do not edit the receipt.';
const NO_CHANNEL = 'Run `awm hooks install`, then start a new session through a host or launcher that reports it. Until then keep the work as a draft.';
const NEVER_CURRENT = 'Only a Claude Code session can be accredited. Keep the work as a draft without claiming a reload.';

/** Why a host's startup channel cannot prove delivery; a host listed here is never `current`. */
const UNPROVABLE: Partial<Record<EntryProvider, string>> = {
    codex: 'Codex reports SessionStart with the first turn, after it read its instructions, so the receipt cannot prove what was delivered',
    cursor: 'Cursor exposes no conversation identity to commands, so a receipt cannot be tied to this session',
};

function unverified(provider: string, reason: EntryReason, detail: string): EntryVerdict {
    const remedy = isEntryProvider(provider) && UNPROVABLE[provider] !== undefined ? NEVER_CURRENT : NO_CHANNEL;
    return { accepted: false, state: 'unverified', reloadRequired: false, reason, provider, changed: [], detail, remedy };
}

/** Static, read-only comparison of receipt, active session and current sources. */
export function verifyEntry(input: { cwd: string; provider: string; activeSessionId?: string }, deps: EntryDeps = {}): EntryVerdict {
    if (typeof input?.cwd !== 'string' || input.cwd.length === 0) throw new Error('entry cwd must be a non-empty directory path');
    const provider = input.provider;
    if (!isEntryProvider(provider)) return unverified(String(provider), 'provider-unsupported', 'no verifiable startup channel for this provider');
    const active = input.activeSessionId;
    if (active === undefined) return unverified(provider, 'active-session-unobservable', 'the active session identity is not observable here');
    if (!isSessionId(active)) return unverified(provider, 'identity-invalid', 'the active session identity is malformed');
    const stored = readEntryReceipt(provider, active);
    if (stored.state !== 'present') {
        return stored.state === 'missing'
            ? unverified(provider, 'receipt-missing', 'no startup receipt for the active session')
            : unverified(provider, 'receipt-invalid', 'the startup receipt is not a readable receipt');
    }
    const receipt = stored.receipt;
    if (receipt.sessionId !== active || receipt.provider !== provider) return unverified(provider, 'identity-mismatch', 'the receipt belongs to another session');
    let root: string | undefined;
    try { root = projectRoot(input.cwd); } catch { /* reported after the launch sources are compared */ }

    // Versions and the launch's own sources are compared wherever the command runs from: a
    // change there always demands a new session, whatever else cannot be observed.
    const observed = snapshot(provider, receipt.launchDir, deps);
    const complete = observed.unobservable.length === 0;
    const changed = [
        ...(observed.value.cliVersion === receipt.cliVersion ? [] : ['cli']),
        ...differing(receipt.registryCommits, observed.value.registryCommits, complete, 'registry:'),
        ...differing(receipt.resourceDigests, observed.value.resourceDigests, complete),
    ];
    if (changed.length > 0) {
        return {
            accepted: false, state: 'reload-required', reloadRequired: true, reason: 'contracts-changed', provider, changed,
            launchId: receipt.launchId, detail: `changed since this session started: ${changed.join(', ')}`, remedy: NEW_SESSION,
        };
    }
    if (!complete) return unverified(provider, 'current-state-unobservable', `${observed.unobservable.join(', ')} cannot be observed`);
    if (root === undefined) return unverified(provider, 'current-state-unobservable', 'cwd cannot be observed as a directory');
    if (receipt.rootId !== sha256(root)) return unverified(provider, 'root-mismatch', 'the active session started in another project root');
    const unprovable = UNPROVABLE[provider];
    if (unprovable !== undefined) return unverified(provider, 'delivery-unprovable', unprovable);
    return {
        accepted: true, state: 'current', reloadRequired: false, reason: 'current', provider, changed: [],
        launchId: receipt.launchId, detail: `session instructions match launch ${receipt.launchId}`, remedy: 'No action required.',
    };
}

/**
 * The entry verdict a command reports. Every session the host exposes to this process is
 * evaluated, whatever provider the caller names, so naming another one cannot hide a stale
 * session. A reload demand wins; otherwise the requested provider answers; otherwise the first
 * observed session that is not accepted. No observation at all is `unverified`, never silence.
 */
export function verifyObservedEntry(input: { cwd: string; requested?: string; env?: NodeJS.ProcessEnv }, deps: EntryDeps = {}): EntryVerdict {
    const env = input.env ?? process.env;
    const verdict = (provider: string): EntryVerdict =>
        verifyEntry({ cwd: input.cwd, provider, activeSessionId: activeSessionId(provider, env) }, deps);
    const observed = ENTRY_PROVIDERS.filter((provider) => activeSessionId(provider, env) !== undefined);
    const requested = input.requested === undefined ? undefined : verdict(input.requested);
    const verdicts = observed.filter((provider) => provider !== input.requested).map(verdict);
    return [...(requested ? [requested] : []), ...verdicts].find((each) => each.reloadRequired)
        ?? requested
        ?? verdicts.find((each) => !each.accepted)
        ?? verdicts[0]
        ?? unverified('unknown', 'active-session-unobservable', 'no agent session is observable here');
}
