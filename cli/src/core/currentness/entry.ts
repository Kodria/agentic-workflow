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
// Default-deny: `accepted` is true only for a well-formed receipt of this very session and root
// whose every digest and version is observable and unchanged.
//
// Trust boundary: the receipt is local state. It presumes the integrity of the local host and
// proves delivery of the sources, never that the model understood them.

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { providerFor, getHookConfig } from '../../providers';
import { awmHome } from '../paths';
import { cliVersion } from '../cli-version';
import { listRegistries, type RegistrySource } from '../registries';
import { execGit } from '../changes/git-env';

export const ENTRY_PROVIDERS = ['claude-code', 'codex', 'cursor'] as const;
export type EntryProvider = typeof ENTRY_PROVIDERS[number];

const SCHEMA = 'awm-entry-receipt/v1';
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const DIGEST = /^([0-9a-f]{64}|absent)$/;
const COMMIT = /^([0-9a-f]{40,64}|absent)$/;
const MAX_RESOURCE_BYTES = 4 * 1024 * 1024;
const MAX_RECEIPT_BYTES = 64 * 1024;
const RECEIPT_FIELDS = ['schema', 'sessionId', 'launchId', 'provider', 'rootId', 'cliVersion', 'registryCommits', 'resourceDigests', 'issuedAt', 'assurance'];

/** A new-session event observed by a host adapter. Never built from agent input. */
export type HostLaunch = { provider: EntryProvider; sessionId: string; cwd: string };
export type HostEventOutcome =
    | { kind: 'launch'; launch: HostLaunch }
    | { kind: 'preserved' | 'ignored' | 'rejected'; reason: string };

export type EntryReceipt = {
    schema: typeof SCHEMA;
    sessionId: string;
    launchId: string;
    provider: EntryProvider;
    rootId: string;
    cliVersion: string;
    registryCommits: Record<string, string>;
    resourceDigests: Record<string, string>;
    issuedAt: string;
    assurance: 'host-event';
};

export type EntryState = 'current' | 'reload-required' | 'unverified';
export type EntryReason =
    | 'current' | 'contracts-changed' | 'provider-unsupported' | 'active-session-unobservable' | 'identity-invalid'
    | 'receipt-missing' | 'receipt-invalid' | 'identity-mismatch' | 'root-mismatch' | 'current-state-unobservable';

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

/**
 * The identity the current process can observe without being told by the agent. Only Claude
 * Code exposes it to commands. For Codex and Cursor the controlled launcher supplies it.
 */
export function activeSessionId(provider: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
    return provider === 'claude-code' ? env.CLAUDE_CODE_SESSION_ID || undefined : undefined;
}

const sha256 = (value: string | Buffer): string => crypto.createHash('sha256').update(value).digest('hex');

function projectRoot(cwd: string): string {
    if (typeof cwd !== 'string' || cwd.length === 0) throw new Error('entry cwd must be a non-empty directory path');
    const start = fs.realpathSync(cwd);
    if (!fs.statSync(start).isDirectory()) throw new Error('entry cwd must be a directory');
    for (let current = start; ;) {
        if (fs.existsSync(path.join(current, '.git'))) return current;
        const parent = path.dirname(current);
        if (parent === current) return start;
        current = parent;
    }
}

/** Instruction sources each host supplies at startup, as label -> absolute file. */
function resourceFiles(provider: EntryProvider, root: string): Array<[string, string]> {
    const project = ['AGENTS.md', 'CLAUDE.md', 'CONSTITUTION.md', '.awm/context/index.json'];
    const userHome = providerFor(provider).configHome.resolved;
    const bootstrap = getHookConfig(provider);
    const files: Array<[string, string]> = [];
    if (provider === 'claude-code') project.push('CLAUDE.local.md', '.claude/CLAUDE.md');
    if (provider === 'codex') project.push('AGENTS.override.md');
    for (const name of project) files.push([name, path.join(root, name)]);
    if (provider === 'claude-code') files.push(['user:CLAUDE.md', path.join(userHome, 'CLAUDE.md')]);
    if (provider === 'codex') files.push(['user:AGENTS.md', path.join(userHome, 'AGENTS.md')]);
    if (provider !== 'codex' && bootstrap) files.push(['awm:using-awm', path.join(bootstrap.scriptsDir, 'using-awm.md')]);
    return files;
}

/** `absent` is an observation; `null` means the file exists but cannot be read as bounded text. */
function fileDigest(file: string): string | null {
    try {
        const stat = fs.statSync(file);
        if (!stat.isFile() || stat.size > MAX_RESOURCE_BYTES) return null;
        return sha256(fs.readFileSync(file));
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        return code === 'ENOENT' || code === 'ENOTDIR' ? 'absent' : null;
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

function snapshot(provider: EntryProvider, root: string, deps: EntryDeps): { value?: Snapshot; unobservable?: string } {
    const resourceDigests: Record<string, string> = {};
    for (const [label, file] of resourceFiles(provider, root)) {
        const digest = fileDigest(file);
        if (digest === null) return { unobservable: label };
        resourceDigests[label] = digest;
    }
    let registries: RegistrySource[];
    try {
        registries = (deps.listRegistries ?? listRegistries)();
    } catch {
        return { unobservable: 'registry inventory' };
    }
    const registryCommits: Record<string, string> = {};
    for (const registry of registries) {
        const commit = registryCommit(registry.contentRoot);
        if (commit === null) return { unobservable: `registry:${registry.name}` };
        registryCommits[registry.name] = commit;
    }
    return { value: { cliVersion: (deps.cliVersion ?? cliVersion)(), registryCommits, resourceDigests } };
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

    const observed = snapshot(launch.provider, root, deps);
    if (!observed.value) throw new Error(`entry receipt not issued: ${observed.unobservable} cannot be observed`);
    const receipt: EntryReceipt = {
        schema: SCHEMA,
        sessionId: launch.sessionId,
        launchId: crypto.randomUUID(),
        provider: launch.provider,
        rootId: sha256(root),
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

function differing(before: Record<string, string>, after: Record<string, string>, prefix = ''): string[] {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])]
        .filter((key) => before[key] !== after[key])
        .sort()
        .map((key) => `${prefix}${key}`);
}

const NEW_SESSION = 'Start a new session so the host delivers the current instructions; do not edit the receipt.';
const NO_CHANNEL = 'Run `awm hooks install`, then start a new session through a host or launcher that reports it. Until then keep the work as a draft.';

function unverified(provider: string, reason: EntryReason, detail: string): EntryVerdict {
    return { accepted: false, state: 'unverified', reloadRequired: false, reason, provider, changed: [], detail, remedy: NO_CHANNEL };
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
    const root = projectRoot(input.cwd);
    if (receipt.rootId !== sha256(root)) return unverified(provider, 'root-mismatch', 'the active session started in another project root');

    const observed = snapshot(provider, root, deps);
    if (!observed.value) return unverified(provider, 'current-state-unobservable', `${observed.unobservable} cannot be observed`);
    const changed = [
        ...(observed.value.cliVersion === receipt.cliVersion ? [] : ['cli']),
        ...differing(receipt.registryCommits, observed.value.registryCommits, 'registry:'),
        ...differing(receipt.resourceDigests, observed.value.resourceDigests),
    ];
    if (changed.length > 0) {
        return {
            accepted: false, state: 'reload-required', reloadRequired: true, reason: 'contracts-changed', provider, changed,
            launchId: receipt.launchId, detail: `changed since this session started: ${changed.join(', ')}`, remedy: NEW_SESSION,
        };
    }
    return {
        accepted: true, state: 'current', reloadRequired: false, reason: 'current', provider, changed: [],
        launchId: receipt.launchId, detail: `session instructions match launch ${receipt.launchId}`, remedy: 'No action required.',
    };
}
