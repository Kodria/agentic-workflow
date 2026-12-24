import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { writeFileAtomic } from '../../core/atomic-file';
import { esc, isSingleLine } from '../../core/changes/text-safety';
import { decideReuse, observedEnvironment, type ReuseDecision, type ReuseReceipt } from '../../core/evidence/eligibility';
import type { SensorError, SensorResult } from './types';

const MAX_CACHE_BYTES = 1024 * 1024;
const CACHE_SCHEMA = 1 as const;

export type ResultCacheRaw = {
    name: string;
    status: 'pass' | 'fail';
    errors: SensorError[];
    failureKind?: 'findings' | 'missing-binary' | 'exit-code';
    incomplete?: string;
    certification?: SensorResult['certification'];
    skipReason?: string;
};

export type ResultCacheRecord = {
    schema: typeof CACHE_SCHEMA;
    sensorId: string;
    projectKey: string;
    sensorFingerprint: string;
    inputDigest: string;
    originCommit: string | null;
    originDirty: boolean;
    raw: ResultCacheRaw;
    /** Digest of the rest of the entry, added on write. An entry without it is never reused. */
    integrity?: string;
};

export type ResultCacheLookup = {
    sensorId: string;
    projectKey: string;
    sensorFingerprint: string;
    inputDigest: string;
    /** The guarantee the live preparation gives this sensor; a result obtained under another one does not answer. */
    certification?: SensorResult['certification'];
};

function runsDir(root: string): string {
    return path.join(root, '.awm', 'sensors', 'runs');
}

function assertNoSymlinkChain(root: string): void {
    let current = root;
    for (const segment of ['.awm', 'sensors', 'runs']) {
        current = path.join(current, segment);
        try {
            if (fs.lstatSync(current).isSymbolicLink()) throw new Error(`refusing to use symlinked path ${esc(current)}`);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
            throw error;
        }
    }
}

function ensureRunsIgnore(root: string): void {
    const file = path.join(runsDir(root), '.gitignore');
    try {
        const stat = fs.lstatSync(file);
        if (stat.isFile() && fs.readFileSync(file, 'utf8') === '*\n') return;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    writeFileAtomic(file, '*\n', 0o644);
}

function cacheKeyHash(lookup: ResultCacheLookup): string {
    return crypto.createHash('sha256')
        .update([lookup.projectKey, lookup.sensorId, lookup.sensorFingerprint, lookup.inputDigest].join('\0'))
        .digest('hex');
}

export function cacheFileName(lookup: ResultCacheLookup): string {
    return `cache-${cacheKeyHash(lookup)}.json`;
}

/** RF-2.4: store only clean pass, or fail+findings with errors.length > 0 (and not incomplete). */
export function canCacheRawResult(result: SensorResult): boolean {
    if (!result || typeof result !== 'object') return false;
    if (result.incomplete) return false;
    if (!Array.isArray(result.errors)) return false;
    if (result.status === 'pass') {
        // Planted pass+errors / pass+failureKind must never cache (or read as a hit).
        return result.errors.length === 0 && result.failureKind === undefined;
    }
    if (result.status !== 'fail') return false;
    if (result.failureKind !== 'findings') return false;
    return result.errors.length > 0;
}

function hashExistingSliceFile(root: string, repoRel: string): string {
    const abs = path.join(root, repoRel);
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(abs, 'r');
    try {
        const buf = Buffer.alloc(64 * 1024);
        let bytesRead = 0;
        while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
            hash.update(buf.subarray(0, bytesRead));
        }
    } finally {
        fs.closeSync(fd);
    }
    return hash.digest('hex');
}

/**
 * Digest of resolved slice paths for scoped fingerprint (RF-2.1 / RF-2.2 / RF-1.8).
 *
 * When `root` is set: hashes content of existing paths plus `deleted:` name markers
 * so content edits under slice scope miss cache even outside `inputs`, and deletes
 * contribute to the digest without entering tool argv.
 *
 * Without `root` (unit fingerprint key-space checks): name-only join of paths
 * (and deleted markers when provided).
 */
export function digestSortedSlicePaths(
    paths: string[],
    opts?: { root?: string; deletedPaths?: string[] },
): string {
    if (!Array.isArray(paths) || paths.some((p) => typeof p !== 'string')) {
        throw new Error('slice paths must be string[]');
    }
    const deleted = Array.isArray(opts?.deletedPaths) ? opts!.deletedPaths! : [];
    if (deleted.some((p) => typeof p !== 'string')) {
        throw new Error('deletedPaths must be string[]');
    }
    const sorted = [...paths].map((p) => p.split(path.sep).join('/')).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const sortedDeleted = [...deleted].map((p) => p.split(path.sep).join('/')).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const hash = crypto.createHash('sha256');
    const root = opts?.root;
    if (typeof root === 'string' && root.trim() !== '') {
        for (const repoRel of sorted) {
            try {
                const st = fs.statSync(path.join(root, repoRel));
                if (!st.isFile()) {
                    hash.update(`${repoRel}\0absent\0`);
                    continue;
                }
                hash.update(`${repoRel}\0file:${hashExistingSliceFile(root, repoRel)}\0`);
            } catch {
                hash.update(`${repoRel}\0absent\0`);
            }
        }
        for (const repoRel of sortedDeleted) {
            hash.update(`deleted:${repoRel}\0`);
        }
    } else {
        hash.update(sorted.join('\0'));
        if (sortedDeleted.length > 0) {
            hash.update(`\0${sortedDeleted.map((p) => `deleted:${p}`).join('\0')}`);
        }
    }
    return `sha256:${hash.digest('hex')}`;
}

export function computeSensorFingerprint(parts: {
    variantId: string | null;
    command: unknown;
    changedCommand?: unknown;
    cliVersion: string;
    inputs: string[];
    toolVersion: string | null | undefined;
    runtimeVersion: string | null | undefined;
    /**
     * Cache key space marker. `'slice'` entries MUST also carry `sliceCommand` and
     * `slicePathsDigest` so a scoped hit can never collide with a full-gate key (RF-2.2).
     */
    cacheMode?: 'full' | 'slice';
    sliceCommand?: unknown;
    slicePathsDigest?: string;
    /** The parser that turns the tool output into the verdict. */
    formatter?: string | null;
}, opts?: { allowMissingLiveVersions?: boolean }): string | null {
    if (!parts || typeof parts !== 'object') throw new Error('fingerprint parts must be an object');
    if (typeof parts.cliVersion !== 'string' || parts.cliVersion.length === 0) throw new Error('cliVersion must be a nonempty string');
    if (!Array.isArray(parts.inputs) || parts.inputs.some((g) => typeof g !== 'string')) throw new Error('inputs must be string[]');
    const mode = parts.cacheMode ?? 'full';
    if (mode !== 'full' && mode !== 'slice') throw new Error('cacheMode must be "full" or "slice"');
    if (mode === 'slice') {
        if (parts.sliceCommand === undefined || parts.sliceCommand === null) {
            throw new Error('slice fingerprint requires sliceCommand');
        }
        if (typeof parts.slicePathsDigest !== 'string' || !parts.slicePathsDigest.startsWith('sha256:')) {
            throw new Error('slice fingerprint requires slicePathsDigest');
        }
    }
    const allowMissing = opts?.allowMissingLiveVersions === true;
    const toolOk = typeof parts.toolVersion === 'string' && parts.toolVersion.length > 0;
    const runtimeOk = typeof parts.runtimeVersion === 'string' && parts.runtimeVersion.length > 0;
    if (!allowMissing && (!toolOk || !runtimeOk)) return null;
    const canonical = JSON.stringify({
        variantId: parts.variantId,
        command: parts.command,
        changedCommand: parts.changedCommand ?? null,
        cliVersion: parts.cliVersion,
        inputs: [...parts.inputs].sort(),
        toolVersion: toolOk ? parts.toolVersion : null,
        runtimeVersion: runtimeOk ? parts.runtimeVersion : null,
        formatter: parts.formatter ?? null,
        environment: observedEnvironment(),
        ...(mode === 'slice'
            ? {
                cacheMode: 'slice' as const,
                sliceCommand: parts.sliceCommand,
                slicePathsDigest: parts.slicePathsDigest,
            }
            : {}),
    });
    return `sha256:${crypto.createHash('sha256').update(canonical).digest('hex')}`;
}

function isSensorError(value: unknown): value is SensorError {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    const e = value as Record<string, unknown>;
    if (typeof e.message !== 'string' || !isSingleLine(e.message)) return false;
    if (e.file !== undefined && (typeof e.file !== 'string' || !isSingleLine(e.file))) return false;
    if (e.line !== undefined && (!Number.isSafeInteger(e.line) || (e.line as number) < 0)) return false;
    if (e.column !== undefined && (!Number.isSafeInteger(e.column) || (e.column as number) < 0)) return false;
    if (e.rule !== undefined && typeof e.rule !== 'string') return false;
    return true;
}

function validateRaw(raw: unknown): string | null {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return 'raw must be an object';
    const r = raw as Record<string, unknown>;
    if (typeof r.name !== 'string' || r.name.length === 0) return 'raw.name invalid';
    if (r.status !== 'pass' && r.status !== 'fail') return 'raw.status invalid';
    if (!Array.isArray(r.errors) || !r.errors.every(isSensorError)) return 'raw.errors invalid';
    if (r.failureKind !== undefined
        && r.failureKind !== 'findings'
        && r.failureKind !== 'missing-binary'
        && r.failureKind !== 'exit-code') return 'raw.failureKind invalid';
    if (r.status === 'pass') {
        if (r.errors.length !== 0) return 'raw.pass must have errors.length===0';
        if (r.failureKind !== undefined) return 'raw.pass must not carry failureKind';
    }
    if (r.incomplete !== undefined && typeof r.incomplete !== 'string') return 'raw.incomplete invalid';
    if (r.skipReason !== undefined && typeof r.skipReason !== 'string') return 'raw.skipReason invalid';
    if (r.certification !== undefined
        && r.certification !== 'certified'
        && r.certification !== 'operational-unverified'
        && r.certification !== 'project-declared') return 'raw.certification invalid';
    return null;
}

function cacheProblem(x: unknown): string | null {
    if (x === null || typeof x !== 'object' || Array.isArray(x)) return 'cache must be an object';
    const r = x as Record<string, unknown>;
    if (r.schema !== CACHE_SCHEMA) return 'schema must be 1';
    if (typeof r.sensorId !== 'string' || r.sensorId.length === 0) return 'sensorId invalid';
    if (typeof r.projectKey !== 'string' || r.projectKey.length === 0) return 'projectKey invalid';
    if (typeof r.sensorFingerprint !== 'string' || !r.sensorFingerprint.startsWith('sha256:')) return 'sensorFingerprint invalid';
    if (typeof r.inputDigest !== 'string' || !r.inputDigest.startsWith('sha256:')) return 'inputDigest invalid';
    if (r.originCommit !== null && (typeof r.originCommit !== 'string' || !/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(r.originCommit))) {
        return 'originCommit invalid';
    }
    if (typeof r.originDirty !== 'boolean') return 'originDirty invalid';
    return validateRaw(r.raw);
}

export function toCacheRaw(result: SensorResult): ResultCacheRaw {
    if (!result || typeof result !== 'object') throw new Error('cache raw requires a sensor result');
    if (result.status !== 'pass' && result.status !== 'fail') {
        throw new Error(`toCacheRaw refuses non-pass/fail status (${result.status}); only pass|fail may be cached`);
    }
    if (!canCacheRawResult(result)) {
        throw new Error('toCacheRaw refuses uncacheable raw (RF-2.4)');
    }
    return {
        name: result.name,
        status: result.status,
        errors: result.errors,
        ...(result.failureKind ? { failureKind: result.failureKind } : {}),
        ...(result.incomplete ? { incomplete: result.incomplete } : {}),
        ...(result.certification ? { certification: result.certification } : {}),
        ...(result.skipReason ? { skipReason: result.skipReason } : {}),
    };
}

function integrityOf(record: ResultCacheRecord): string {
    const canonical = JSON.stringify([
        record.schema, record.sensorId, record.projectKey, record.sensorFingerprint, record.inputDigest, record.originCommit, record.originDirty,
        record.raw,
    ]);
    return `sha256:${crypto.createHash('sha256').update(canonical).digest('hex')}`;
}

/** The entry as it goes to disk. Unkeyed: it detects corruption and partial edits, not an author. */
export function sealResultCacheRecord(record: ResultCacheRecord): ResultCacheRecord {
    const { integrity: _previous, ...body } = record;
    return { ...body, integrity: integrityOf(body) };
}

export function writeResultCache(gitRoot: string, record: ResultCacheRecord): string {
    if (typeof gitRoot !== 'string' || gitRoot.length === 0) throw new Error('cache root must be a nonempty string');
    const problem = cacheProblem(record);
    if (problem !== null) throw new Error(`invalid result cache: ${problem}`);
    if (record.raw.name !== record.sensorId) {
        throw new Error('refusing to write result cache: raw.name must match sensorId');
    }
    const asResult: SensorResult = {
        name: record.raw.name,
        status: record.raw.status,
        errors: record.raw.errors,
        ...(record.raw.failureKind ? { failureKind: record.raw.failureKind } : {}),
        ...(record.raw.incomplete ? { incomplete: record.raw.incomplete } : {}),
        ...(record.raw.certification ? { certification: record.raw.certification } : {}),
        ...(record.raw.skipReason ? { skipReason: record.raw.skipReason } : {}),
    };
    if (!canCacheRawResult(asResult)) {
        throw new Error('refusing to write uncacheable result cache entry (RF-2.4)');
    }
    const lookup: ResultCacheLookup = {
        sensorId: record.sensorId,
        projectKey: record.projectKey,
        sensorFingerprint: record.sensorFingerprint,
        inputDigest: record.inputDigest,
    };
    const content = JSON.stringify(sealResultCacheRecord(record), null, 2) + '\n';
    if (Buffer.byteLength(content) > MAX_CACHE_BYTES) throw new Error('invalid result cache: larger than the size read accepts');
    assertNoSymlinkChain(gitRoot);
    fs.mkdirSync(runsDir(gitRoot), { recursive: true, mode: 0o700 });
    assertNoSymlinkChain(gitRoot);
    ensureRunsIgnore(gitRoot);
    const file = path.join(runsDir(gitRoot), cacheFileName(lookup));
    writeFileAtomic(file, content, 0o600);
    fs.chmodSync(file, 0o600);
    return file;
}

export type CachedResult = { decision: ReuseDecision; record: ResultCacheRecord | null };

/** Why an entry could not be turned into a result to compare: absent, or present and not trustworthy. */
function loadEntry(gitRoot: string, lookup: ResultCacheLookup): ResultCacheRecord | 'corrupt' | null {
    let bytes: Buffer;
    try {
        assertNoSymlinkChain(gitRoot);
        const file = path.join(runsDir(gitRoot), cacheFileName(lookup));
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.size > MAX_CACHE_BYTES) return 'corrupt';
        bytes = fs.readFileSync(file);
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'corrupt';
    }
    let parsed: unknown;
    try { parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { return 'corrupt'; }
    if (cacheProblem(parsed) !== null) return 'corrupt';
    const record = parsed as ResultCacheRecord;
    if (record.sensorId !== lookup.sensorId
        || record.projectKey !== lookup.projectKey
        || record.sensorFingerprint !== lookup.sensorFingerprint
        || record.inputDigest !== lookup.inputDigest) return 'corrupt';
    if (record.raw.name !== record.sensorId) return 'corrupt';
    if (record.integrity !== undefined && record.integrity !== integrityOf(record)) return 'corrupt';
    // RF-2.15/2.4: structural validity is not enough — reject uncacheable raw payloads.
    if (!canCacheRawResult(record.raw as SensorResult)) return 'corrupt';
    return record;
}

/** What the entry records, in the terms of the common rule. An entry is only written for a run whose inputs did not move. */
function receiptOf(record: ResultCacheRecord): ReuseReceipt {
    const observed = record.integrity !== undefined;
    return {
        command: record.sensorFingerprint,
        cwd: record.projectKey,
        scope: record.sensorFingerprint,
        guarantee: record.raw.certification ?? 'none',
        environment: record.sensorFingerprint,
        inputsBefore: record.inputDigest,
        inputsAfter: observed ? record.inputDigest : null,
        baseline: null,
        termination: observed ? 'exited' : null,
        outcome: record.raw.status === 'pass' ? 'success' : 'findings',
        ran: true,
    };
}

/**
 * Validated cache read (RF-2.15) under the common equivalence rule. The entry holds the raw
 * measurement: the caller applies the current baseline to it. The fingerprint covers command,
 * selection, tool, runtime, platform and formatter, so it stands for all of them here.
 */
export function decideCachedResult(gitRoot: string, lookup: ResultCacheLookup): CachedResult {
    const invalid = typeof gitRoot !== 'string' || gitRoot.length === 0 || !lookup || typeof lookup !== 'object'
        || [lookup.sensorId, lookup.projectKey, lookup.sensorFingerprint, lookup.inputDigest].some((v) => typeof v !== 'string');
    if (invalid) throw new Error('cache lookup requires a root, sensorId, projectKey, sensorFingerprint and inputDigest');
    const entry = loadEntry(gitRoot, lookup);
    const decision = decideReuse(
        {
            command: lookup.sensorFingerprint,
            cwd: lookup.projectKey,
            scope: lookup.sensorFingerprint,
            guarantee: lookup.certification ?? 'none',
            accepts: 'findings',
        },
        { environment: lookup.sensorFingerprint, inputs: lookup.inputDigest, baseline: null },
        entry === null || entry === 'corrupt' ? entry : receiptOf(entry),
    );
    if (!decision.reusable || entry === null || entry === 'corrupt') return { decision, record: null };
    const { integrity: _integrity, ...record } = entry;
    return { decision, record };
}

export function readResultCache(gitRoot: string, lookup: ResultCacheLookup): ResultCacheRecord | null {
    return decideCachedResult(gitRoot, lookup).record;
}
