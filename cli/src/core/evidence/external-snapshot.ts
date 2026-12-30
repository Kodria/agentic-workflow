import path from 'path';
import { checkoutAt, runDir } from '../audit/custody';
import { isPlain, readOwner, samePlace } from '../audit/owner';
import { AuditError, isRunId, looksSecret, sha256 } from '../audit/schema';
import { leafStat, readBounded, safeDirectory } from '../audit/store';
import { executionPlanDigest, fullPlanDigest } from '../plan/identity';
import { parseJsonNoDuplicate } from '../plan/json';
import { cycleDir, rootDigest } from './approval-record';
import { markerPhases } from './plan-markers';

export const MAX_PACKAGE = 16 * 1024 * 1024;
const MAX_TEXT = 1024 * 1024;
export const externalPath = (id: string): string => `.awm/evidence/cycles/${id}/external-plan.md`;
export function externalRunId(ref: string): string | undefined {
    const id = ref.split('/')[3];
    return ref === externalPath(id) && isRunId(id) ? id : undefined;
}
export const externalVersion = (text: string, bundle: string): string =>
    sha256(JSON.stringify(['external/v1', executionPlanDigest(text), bundle]));

export interface ExternalPlan {
    plan: string; planPath: string; planRef: string; alias: string; bundleDigest: string; runId: string;
    documents: ReadonlyMap<string, { text: string; digest: string; path: string }>;
}

export function ensure(ok: unknown): asserts ok {
    if (!ok) throw new AuditError('invalid-state', 'invalid or incomplete external plan: recover the exact approved package');
}

function text(value: unknown): string {
    ensure(typeof value === 'string' && value.length && !value.includes('\0') && Buffer.byteLength(value) <= MAX_TEXT
        && Buffer.from(value).toString() === value);
    return value;
}

export function packageOf(input: unknown, runId: string, alias: string): ExternalPlan {
    ensure(isPlain(input) && Object.keys(input).length === 2 && Array.isArray(input.documents) && input.documents.length <= 256);
    ensure(/^[a-zA-Z0-9][\w.:@-]{0,159}$/.test(alias) && !looksSecret(alias));
    const plan = text(input.plan);
    ensure(!markerPhases(plan).length);
    const documents = new Map<string, {text: string; digest: string; path: string}>();
    const names = new Set<string>();
    const planPath = externalPath(runId);
    let size = Buffer.byteLength(plan);
    for (const doc of input.documents) {
        ensure(isPlain(doc) && Object.keys(doc).length === 2);
        const name = text(doc.path);
        const key = name.normalize('NFC').toLowerCase();
        ensure(!names.has(key) && Buffer.byteLength(name) <= 4096 && key.endsWith('.md') && !/[\\:\r\n]/.test(name)
            && key.split('/').every(p => !['', '.', '..', '.git', '.awm'].includes(p)));
        names.add(key);
        const content = text(doc.text);
        size += Buffer.byteLength(content);
        ensure(size <= MAX_PACKAGE);
        const digest = sha256(content);
        documents.set(name, {text: content, digest, path: path.posix.join(path.posix.dirname(planPath), 'external-sources', digest)});
    }
    const pairs = [...documents.keys()].sort().map(name => [name, documents.get(name)!.digest]);
    const bundleDigest = sha256(JSON.stringify(['external/v1', fullPlanDigest(plan), pairs]));
    return { plan, runId, alias, planPath, documents, bundleDigest, planRef: `external:${runId}:${alias}` };
}

export function descriptor(root: string, ext: ExternalPlan): string {
    const documents = [...ext.documents.keys()].sort().map(name => ({path: name, digest: ext.documents.get(name)!.digest}));
    return JSON.stringify({schema: 'external/v1', runId: ext.runId, alias: ext.alias, rootDigest: rootDigest(root),
        fullPlanDigest: fullPlanDigest(ext.plan), executionPlanDigest: executionPlanDigest(ext.plan), documents, bundleDigest: ext.bundleDigest});
}

function read(file: string, limit = MAX_TEXT): string {
    ensure(leafStat(file)?.nlink === 1n);
    const bytes = readBounded(file, limit);
    ensure(bytes);
    return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
}

export function loadExternal(root: string, runId: string): ExternalPlan | undefined {
    const checkout = checkoutAt(root);
    const directory = runDir(checkout, runId);
    const anchor = readBounded(path.join(directory, 'external-binding'), 64);
    let dir: string | null;
    try { dir = cycleDir(root, runId, false); } catch (error) {
        // Local capsules may ignore inaccessible state, but a bound snapshot must never fall back.
        if (anchor === null && error instanceof AuditError && error.code === 'unsafe-path') return undefined;
        throw error;
    }
    if (!dir) { ensure(!anchor); return undefined; }
    const file = path.join(dir, 'external-plan.json');
    const data = readBounded(file, 2 * MAX_TEXT);
    const planFile = path.join(dir, 'external-plan.md');
    if (!data) {
        ensure(!anchor && !readBounded(planFile, MAX_TEXT) && !safeDirectory(dir, ['external-sources'], false));
        return undefined;
    }
    ensure(leafStat(file)?.nlink === 1n);
    const owner = readOwner(directory, runId);
    ensure(owner && samePlace(owner.root, checkout.root) && !owner.abandoned && anchor?.toString() === sha256(data));
    const raw = parseJsonNoDuplicate(data.toString());
    ensure(isPlain(raw) && typeof raw.alias === 'string' && Array.isArray(raw.documents) && raw.documents.length <= 256);
    const sources = safeDirectory(dir, ['external-sources'], false);
    let remaining = MAX_PACKAGE;
    const documents = raw.documents.map((doc: unknown) => {
        ensure(sources && isPlain(doc) && typeof doc.digest === 'string' && /^[a-f0-9]{64}$/.test(doc.digest));
        const content = read(path.join(sources, doc.digest), Math.min(remaining, MAX_TEXT));
        remaining -= Buffer.byteLength(content);
        return {path: doc.path, text: content};
    });
    const ext = packageOf({plan: read(planFile), documents}, runId, raw.alias);
    ensure(descriptor(root, ext) === data.toString());
    return ext;
}
