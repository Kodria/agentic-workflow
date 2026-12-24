/**
 * MechanicalRunEvidence — integrity-bound command-run receipts (RF-3.1+).
 *
 * Distinct from CycleEvidenceV1 (`awm evidence capture`): this schema records
 * argv/cwd/exit/duration for reviewer contrast via `awm evidence run` /
 * `awm evidence verify`. Sensors never write this format (RF-3.2).
 *
 * Equivalence contract (RF-3.4 / RF-3.9): candidate contentDigest + recorded
 * argv/cwd/scope. Environment variables that affect tool output are **out of
 * band** — they are not hashed into contentDigest and are not compared by
 * verify. Controllers that need env-sensitive gates MUST re-execute or pass
 * env via explicit argv.
 *
 * Reuse (CAC-01/03): a match says the receipt corresponds to the current tree, not that
 * it may stand for a new run. `decideMechanicalReuse` asks that of the common rule, with
 * what `evidence run` observed; a receipt without observations earns no guarantee.
 *
 * Scope (S4-BQ-1): `--paths` patterns are picomatch globs expanded once via
 * `resolveScopePaths` against the candidate worktree; digests then use exact
 * Set membership over those literals (never re-picomatch). An empty expansion
 * (vacuous scope) fails closed — never an empty-set SHA-256 that would
 * false-match after edits.
 */
/// <reference path="../../types/picomatch-posix.d.ts" />
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import picomatch from 'picomatch/posix';
import { dependencyFileRels } from '../../commands/sensors/inputs-digest';
import { writeFileAtomicDurable } from '../atomic-file';
import { sameExistingPath } from '../paths';
import { execGit } from '../changes/git-env';
import { redactArgv, redactText } from '../journal/redact';
import { decideReuse, observedEnvironment, type ReuseDecision, type ReuseReceipt } from './eligibility';

/** Same picomatch options as sensor input digests (`dot` + POSIX classes). */
const SCOPE_MATCH_OPTIONS = { dot: true, posix: true } as const;

export const MECHANICAL_RUN_SCHEMA = 'mechanical-run-evidence/v1' as const;
export const RESULT_SUMMARY_MAX_BYTES = 4096;
const DIGEST_HEX = /^[a-f0-9]{64}$/;
const DIGEST_SHA = /^sha256:[a-f0-9]{64}$/;
const COMMIT_OR_EMPTY = /^(?:[a-f0-9]{40}|)$/;
const ISO_Z = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const MAX_ARGV = 256;
const MAX_ARGV_BYTES = 1024 * 1024;
/** Paths under this prefix never enter candidate contentDigest (runtime evidence). */
const EVIDENCE_RUNTIME_PREFIX = '.awm/evidence';

export type MechanicalRunScope = {
  declared: string[];
  resolved: string[];
};

export type MechanicalRunCandidate = {
  headCommit: string;
  contentDigest: string;
};

/** What the CLI saw of the run itself. Absent on receipts written before it was recorded. */
export type MechanicalRunObservation = {
  termination: NonNullable<ReuseReceipt['termination']>;
  /** Digest of the same scope after the process ended; null when it could not be measured. */
  contentDigestAfter: string | null;
  /** Lockfiles and manifests from the repository root down to `cwd`, measured before the run. */
  dependencyDigest: string;
  /** Identity of what executed the command; null when the CLI cannot know it. */
  environment: string | null;
};

export type MechanicalRunEvidence = {
  schema: typeof MECHANICAL_RUN_SCHEMA;
  id: string;
  ranAt: string;
  durationMs: number;
  candidate: MechanicalRunCandidate;
  argv: string[];
  cwd: string;
  exitCode: number;
  resultSummary: string;
  scope: MechanicalRunScope;
  observed?: MechanicalRunObservation;
  integrityDigest: string;
};

export type MechanicalRunBody = Omit<MechanicalRunEvidence, 'integrityDigest'>;

function record(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function keys(value: Record<string, unknown>, label: string, allowed: readonly string[]): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) throw new Error(`${label} has unsupported fields`);
}

function sha256Prefixed(payload: string): string {
  return `sha256:${crypto.createHash('sha256').update(payload, 'utf8').digest('hex')}`;
}

function canonicalBody(body: MechanicalRunBody): string {
  return JSON.stringify({
    schema: body.schema,
    id: body.id,
    ranAt: body.ranAt,
    durationMs: body.durationMs,
    candidate: {
      headCommit: body.candidate.headCommit,
      contentDigest: body.candidate.contentDigest,
    },
    argv: body.argv,
    cwd: body.cwd,
    exitCode: body.exitCode,
    resultSummary: body.resultSummary,
    scope: {
      declared: [...body.scope.declared],
      resolved: [...body.scope.resolved],
    },
    ...(body.observed === undefined ? {} : {
      observed: {
        termination: body.observed.termination,
        contentDigestAfter: body.observed.contentDigestAfter,
        dependencyDigest: body.observed.dependencyDigest,
        environment: body.observed.environment,
      },
    }),
  });
}

/** Integrity digest over the canonical payload excluding integrityDigest (RF-3.7). */
export function computeIntegrityDigest(body: MechanicalRunBody): string {
  if (!body || typeof body !== 'object') throw new Error('integrity body must be an object');
  return sha256Prefixed(canonicalBody(body));
}

/** Safe repo-relative path (no abs, drive, `..`, empty segments). Used for sealed scope + run preflight.
 * Leading `./` (and other `.` segments) are normalized away so declared globs like `./hello.txt` work. */
export function assertSafeRepoRel(value: string, label: string): string {
  if (typeof value !== 'string' || value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) {
    throw new Error(`${label} must be a safe relative path`);
  }
  const parts: string[] = [];
  for (const part of value.split('/')) {
    if (part === '' || part === '..') throw new Error(`${label} must be a safe relative path`);
    if (part === '.') continue;
    parts.push(part);
  }
  if (parts.length === 0) throw new Error(`${label} must be a safe relative path`);
  return parts.join('/');
}

function validateScope(value: unknown): MechanicalRunScope {
  const scope = record(value, 'scope');
  keys(scope, 'scope', ['declared', 'resolved']);
  if (!Array.isArray(scope.declared) || !Array.isArray(scope.resolved)) throw new Error('scope paths must be arrays');
  if (scope.declared.length > 4096 || scope.resolved.length > 4096) throw new Error('scope is unbounded');
  const declared = scope.declared.map((p, i) => {
    if (typeof p !== 'string') throw new Error(`scope.declared[${i}] must be a string`);
    return assertSafeRepoRel(p, `scope.declared[${i}]`);
  });
  const resolved = scope.resolved.map((p, i) => {
    if (typeof p !== 'string') throw new Error(`scope.resolved[${i}] must be a string`);
    return assertSafeRepoRel(p, `scope.resolved[${i}]`);
  });
  return { declared, resolved };
}

function validateObserved(value: unknown): MechanicalRunObservation {
  const observed = record(value, 'observed');
  keys(observed, 'observed', ['termination', 'contentDigestAfter', 'dependencyDigest', 'environment']);
  const { termination, contentDigestAfter, dependencyDigest, environment } = observed;
  if (termination !== 'exited' && termination !== 'signal' && termination !== 'timeout' && termination !== 'spawn-failed') {
    throw new Error('observed.termination is invalid');
  }
  if (contentDigestAfter !== null && (typeof contentDigestAfter !== 'string' || !DIGEST_SHA.test(contentDigestAfter))) {
    throw new Error('observed.contentDigestAfter must be sha256:<hex> or null');
  }
  if (typeof dependencyDigest !== 'string' || !DIGEST_SHA.test(dependencyDigest)) {
    throw new Error('observed.dependencyDigest must be sha256:<hex>');
  }
  if (environment !== null && (typeof environment !== 'string' || environment.length > 512 || /[\r\n\0]/.test(environment))) {
    throw new Error('observed.environment is invalid');
  }
  return { termination, contentDigestAfter, dependencyDigest, environment };
}

/** Strict durable-boundary validator (RF-3.1 / RF-3.6 / RF-3.7 / RF-E.1). */
export function validateMechanicalRunEvidence(input: unknown): MechanicalRunEvidence {
  const value = record(input, 'mechanical run evidence');
  keys(value, 'mechanical run evidence', [
    'schema', 'id', 'ranAt', 'durationMs', 'candidate', 'argv', 'cwd', 'exitCode', 'resultSummary', 'scope', 'observed', 'integrityDigest',
  ]);
  if (value.schema !== MECHANICAL_RUN_SCHEMA) throw new Error('mechanical run evidence schema must be mechanical-run-evidence/v1');
  if (typeof value.id !== 'string' || !DIGEST_HEX.test(value.id)) throw new Error('id must be a SHA-256 hex digest');
  if (typeof value.ranAt !== 'string' || !ISO_Z.test(value.ranAt) || Number.isNaN(Date.parse(value.ranAt)) || new Date(value.ranAt).toISOString() !== value.ranAt) {
    throw new Error('ranAt must be a canonical ISO timestamp');
  }
  if (typeof value.durationMs !== 'number' || !Number.isSafeInteger(value.durationMs) || value.durationMs < 0) {
    throw new Error('durationMs must be a non-negative integer');
  }
  const candidate = record(value.candidate, 'candidate');
  keys(candidate, 'candidate', ['headCommit', 'contentDigest']);
  if (typeof candidate.headCommit !== 'string' || !COMMIT_OR_EMPTY.test(candidate.headCommit)) {
    throw new Error('candidate.headCommit must be a 40-hex commit or empty');
  }
  if (typeof candidate.contentDigest !== 'string' || !DIGEST_SHA.test(candidate.contentDigest)) {
    throw new Error('candidate.contentDigest must be sha256:<hex>');
  }
  if (!Array.isArray(value.argv) || value.argv.length === 0 || value.argv.length > MAX_ARGV
    || value.argv.some((a) => typeof a !== 'string' || a.includes('\0') || a.length > 65536)
    || value.argv.reduce((n, a) => n + Buffer.byteLength(a, 'utf8'), 0) > MAX_ARGV_BYTES) {
    throw new Error('argv is invalid or unbounded');
  }
  if (typeof value.cwd !== 'string' || value.cwd.length === 0 || value.cwd.length > 4096 || /[\r\n\0]/.test(value.cwd)) {
    throw new Error('cwd is invalid');
  }
  if (typeof value.exitCode !== 'number' || !Number.isSafeInteger(value.exitCode) || value.exitCode < 0 || value.exitCode > 255) {
    throw new Error('exitCode must be an integer 0–255');
  }
  if (typeof value.resultSummary !== 'string') throw new Error('resultSummary must be a string');
  if (Buffer.byteLength(value.resultSummary, 'utf8') > RESULT_SUMMARY_MAX_BYTES) {
    throw new Error('resultSummary exceeds size bound');
  }
  const scope = validateScope(value.scope);
  if (typeof value.integrityDigest !== 'string' || !DIGEST_SHA.test(value.integrityDigest)) {
    throw new Error('integrityDigest must be sha256:<hex>');
  }
  const body: MechanicalRunBody = {
    schema: MECHANICAL_RUN_SCHEMA,
    id: value.id,
    ranAt: value.ranAt,
    durationMs: value.durationMs,
    candidate: { headCommit: candidate.headCommit, contentDigest: candidate.contentDigest },
    argv: [...value.argv] as string[],
    cwd: value.cwd,
    exitCode: value.exitCode,
    resultSummary: value.resultSummary,
    scope,
    ...(value.observed === undefined ? {} : { observed: validateObserved(value.observed) }),
  };
  const expected = computeIntegrityDigest(body);
  if (value.integrityDigest !== expected) throw new Error('integrityDigest mismatch (tampered or corrupt receipt)');
  return { ...body, integrityDigest: expected };
}

const AUTHORIZATION_TOKEN = /^(authorization)$/i;
const AUTHORIZATION_INLINE = /^(authorization\s*[:=]\s*)(.+)$/i;
const BEARER_TOKEN = /^bearer$/i;

/**
 * Redact secret-shaped argv for durable receipts (RF-3.4).
 * Reuses journal redactArgv for --token=/--password=/--api-key= family, then
 * additionally blanks AUTHORIZATION-like header tokens — including the split
 * three-token form `Authorization` / `Bearer` / `<secret>`.
 */
export function redactMechanicalArgv(argv: string[]): string[] {
  if (!Array.isArray(argv) || argv.some((a) => typeof a !== 'string')) throw new Error('argv must be string[]');
  const base = redactArgv(argv);
  const out: string[] = [];
  for (let i = 0; i < base.length; i++) {
    const arg = base[i]!;
    const inline = AUTHORIZATION_INLINE.exec(arg);
    if (inline) {
      out.push(`${inline[1]}[REDACTED]`);
      continue;
    }
    if (AUTHORIZATION_TOKEN.test(arg) && i + 1 < base.length) {
      out.push(arg);
      const next = base[i + 1]!;
      if (BEARER_TOKEN.test(next) && i + 2 < base.length) {
        // Authorization Bearer <token> across three argv slots
        out.push('[REDACTED]');
        out.push('[REDACTED]');
        i += 2;
        continue;
      }
      out.push('[REDACTED]');
      i++;
      continue;
    }
    // Header form often arrives as a single `-H` value: "Authorization: Bearer …"
    if (/authorization\s*[:=]/i.test(arg)) {
      out.push(arg.replace(/(authorization\s*[:=]\s*)(.+)$/i, '$1[REDACTED]'));
      continue;
    }
    out.push(arg);
  }
  return out;
}

export function boundResultSummary(stdout: string, stderr: string): string {
  const merged = [stdout, stderr].filter((s) => s.length > 0).join('\n');
  const redacted = redactText(merged);
  const bytes = Buffer.from(redacted, 'utf8');
  if (bytes.length <= RESULT_SUMMARY_MAX_BYTES) return redacted;
  return bytes.subarray(0, RESULT_SUMMARY_MAX_BYTES).toString('utf8');
}

function isEvidenceRuntimePath(repoRel: string): boolean {
  const norm = repoRel.split(path.sep).join('/');
  return norm === EVIDENCE_RUNTIME_PREFIX || norm.startsWith(`${EVIDENCE_RUNTIME_PREFIX}/`);
}

function listCandidatePaths(root: string): string[] {
  try {
    const out = execGit(root, ['ls-files', '-co', '--exclude-standard', '-z'], { stderr: 'ignore' });
    return out.split('\0').filter((p) => p.length > 0 && !isEvidenceRuntimePath(p));
  } catch {
    throw new Error('candidate contentDigest unavailable: git enumeration failed');
  }
}

function hashFileStreaming(abs: string): string {
  // Stream so oversized fixtures still contribute content (not size-only) to digests.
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

function hashPathContribution(root: string, repoRel: string): string {
  const abs = path.join(root, repoRel);
  try {
    const st = fs.lstatSync(abs);
    if (st.isSymbolicLink()) {
      return `symlink:${fs.readlinkSync(abs)}`;
    }
    if (!st.isFile()) return `special:${st.mode}`;
    // Prefer streaming content hash over size-only `oversize:` tokens (A3): two
    // >1MiB files of equal size but different bytes must not collide.
    return `file:${hashFileStreaming(abs)}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent';
    throw error;
  }
}

/**
 * Expand declared scope patterns (exact paths and/or picomatch globs) to real
 * repo-relative candidate paths. Fails closed when the expansion is empty (S4-BQ-1).
 */
export function resolveScopePaths(root: string, patterns: readonly string[]): string[] {
  if (typeof root !== 'string' || root.length === 0) throw new Error('scope root must be a non-empty string');
  if (!Array.isArray(patterns) || patterns.length === 0) {
    throw new Error('scope patterns must be a non-empty string[]');
  }
  if (patterns.some((p) => typeof p !== 'string' || p.length === 0 || p.includes('\0'))) {
    throw new Error('scope patterns must be non-empty strings');
  }
  // Fail closed on traversal before any glob expansion or child exec (RF robustness).
  for (let i = 0; i < patterns.length; i++) {
    assertSafeRepoRel(patterns[i]!.split(path.sep).join('/'), `scope.declared[${i}]`);
  }
  const rootReal = fs.realpathSync(root);
  const candidates = listCandidatePaths(rootReal).map((p) => p.split(path.sep).join('/'));
  const matchers = patterns.map((pattern) => {
    const norm = pattern.split(path.sep).join('/');
    return picomatch(norm, { ...SCOPE_MATCH_OPTIONS });
  });
  const matched = new Set<string>();
  for (const repoRel of candidates) {
    if (matchers.some((m) => m(repoRel))) matched.add(repoRel);
  }
  if (matched.size === 0) {
    throw new Error('scope expansion is empty (vacuous/unresolved --paths); refusing empty-set contentDigest');
  }
  return [...matched].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Worktree content digest for candidate identity (RF-3.6). Shared by
 * `evidence run` (seal) and `evidence verify` (recompute). Env is intentionally
 * excluded (see module header).
 *
 * When `scopePaths` is provided it MUST be already-resolved repo-rel literals
 * (exact Set membership — never re-picomatch; `file[1].txt` ≠ `file1.txt`).
 * Expand globs only via `resolveScopePaths` at the resolve entry. Empty scope
 * fails closed (S4-BQ-1).
 */
export function computeCandidateContentDigest(root: string, scopePaths?: readonly string[]): string {
  if (typeof root !== 'string' || root.length === 0) throw new Error('contentDigest root must be a non-empty string');
  const rootReal = fs.realpathSync(root);
  let paths: string[];
  if (scopePaths === undefined) {
    paths = listCandidatePaths(rootReal).map((p) => p.split(path.sep).join('/'));
  } else {
    if (!Array.isArray(scopePaths) || scopePaths.length === 0) {
      throw new Error('scope expansion is empty (vacuous/unresolved --paths); refusing empty-set contentDigest');
    }
    const unique = new Set<string>();
    for (let i = 0; i < scopePaths.length; i++) {
      const raw = scopePaths[i];
      if (typeof raw !== 'string') throw new Error(`scope.resolved[${i}] must be a string`);
      unique.add(assertSafeRepoRel(raw.split(path.sep).join('/'), `scope.resolved[${i}]`));
    }
    paths = [...unique];
  }
  paths = [...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const hash = crypto.createHash('sha256');
  for (const repoRel of paths) {
    hash.update(`${repoRel}\0${hashPathContribution(rootReal, repoRel)}\0`);
  }
  return `sha256:${hash.digest('hex')}`;
}

export function resolveHeadCommit(root: string): string {
  try {
    const commit = execGit(root, ['rev-parse', 'HEAD'], { stderr: 'ignore' }).trim();
    return /^[a-f0-9]{40}$/.test(commit) ? commit : '';
  } catch {
    return '';
  }
}

function safeDirectory(directory: string, label: string): string {
  const stat = fs.lstatSync(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`unsafe evidence ${label} directory symlink or non-directory`);
  return fs.realpathSync(directory);
}

function assertNoSymlinkChain(root: string): void {
  let current = root;
  for (const segment of ['.awm', 'evidence', 'runs']) {
    current = path.join(current, segment);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) throw new Error(`refusing to use symlinked evidence store path ${current}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
  }
}

function ensureRunsIgnore(runsDir: string): void {
  const file = path.join(runsDir, '.gitignore');
  try {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) throw new Error('refusing to use symlinked evidence runs .gitignore');
    if (stat.isFile() && fs.readFileSync(file, 'utf8') === '*\n') return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  writeFileAtomicDurable(file, '*\n', 0o644);
}

/** Seal + persist under `.awm/evidence/runs/` (0600, self-ignored `*`) — RF-3.4. */
export function writeMechanicalRunEvidence(root: string, evidence: unknown): string {
  if (typeof root !== 'string' || root.length === 0) throw new Error('evidence root must be a non-empty string');
  const valid = validateMechanicalRunEvidence(evidence);
  const safeRoot = safeDirectory(root, 'root');
  assertNoSymlinkChain(safeRoot);
  let directory = safeRoot;
  for (const segment of ['.awm', 'evidence', 'runs']) {
    directory = path.join(directory, segment);
    if (!fs.existsSync(directory)) fs.mkdirSync(directory, { mode: 0o700 });
    directory = safeDirectory(directory, segment);
  }
  assertNoSymlinkChain(safeRoot);
  ensureRunsIgnore(directory);
  const file = path.join(directory, `${valid.id}.json`);
  writeFileAtomicDurable(file, JSON.stringify(valid, null, 2) + '\n', 0o600);
  fs.chmodSync(file, 0o600);
  return file;
}

export function sealMechanicalRunEvidence(input: Omit<MechanicalRunBody, 'id' | 'schema'> & { schema?: typeof MECHANICAL_RUN_SCHEMA }): MechanicalRunEvidence {
  const withoutId: Omit<MechanicalRunBody, 'id'> = {
    schema: MECHANICAL_RUN_SCHEMA,
    ranAt: input.ranAt,
    durationMs: input.durationMs,
    candidate: input.candidate,
    argv: input.argv,
    cwd: input.cwd,
    exitCode: input.exitCode,
    resultSummary: input.resultSummary,
    scope: input.scope,
    ...(input.observed === undefined ? {} : { observed: input.observed }),
  };
  const id = crypto.createHash('sha256').update(JSON.stringify(withoutId)).digest('hex');
  const body: MechanicalRunBody = { ...withoutId, id };
  return { ...body, integrityDigest: computeIntegrityDigest(body) };
}

export function readMechanicalRunEvidenceFile(filePath: string): MechanicalRunEvidence {
  if (typeof filePath !== 'string' || filePath.length === 0) throw new Error('receipt path is required');
  const stat = fs.lstatSync(filePath);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('receipt path must be a regular file (symlink refused)');
  const raw = fs.readFileSync(filePath);
  if (raw.length > 1024 * 1024) throw new Error('receipt exceeds size bound');
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  } catch {
    throw new Error('receipt is not valid UTF-8 JSON');
  }
  return validateMechanicalRunEvidence(parsed);
}

export function mechanicalDependencyDigest(root: string, cwd: string): string {
  const rootReal = fs.realpathSync(root);
  const relative = path.relative(rootReal, fs.realpathSync(cwd));
  const inside = !relative.startsWith('..') && !path.isAbsolute(relative);
  return computeCandidateContentDigest(rootReal, dependencyFileRels(inside ? relative.split(path.sep).join('/') : '', true));
}

/**
 * Identity of what executes `argv`, or null when the CLI cannot know it. Only this very
 * Node runtime is identifiable: any other executable may change behaviour with no file in
 * the tree changing. Redacted argv cannot tell two commands apart, so it has none either.
 */
export function mechanicalEnvironment(argv: readonly string[]): string | null {
  if (!Array.isArray(argv) || argv.some((a) => typeof a !== 'string')) throw new Error('argv must be string[]');
  if (argv.length === 0 || !path.isAbsolute(argv[0]!)) return null;
  if (redactMechanicalArgv([...argv]).some((token, i) => token !== argv[i])) return null;
  if (!sameExistingPath(argv[0]!, process.execPath)) return null;
  return `node@${process.versions.node} ${observedEnvironment()}`;
}

/**
 * Whether the tree holds something whose content the digest does not cover: a submodule or
 * nested repository (one entry, not its files), a link to a directory or out of the
 * checkout, or a selected link to a file outside the selection. The whole tree is checked,
 * because a command can read past the selection it declared.
 */
function candidateHidesContent(rootReal: string, selected: readonly string[] | undefined): boolean {
  const all = listCandidatePaths(rootReal);
  const covered = new Set(selected ?? all);
  return all.some((repoRel) => {
    const abs = path.join(rootReal, repoRel);
    try {
      const stat = fs.lstatSync(abs);
      if (!stat.isSymbolicLink()) return !stat.isFile();
      const target = fs.realpathSync(abs);
      const relative = path.relative(rootReal, target);
      if (!fs.statSync(target).isFile() || relative.startsWith('..') || path.isAbsolute(relative)) return true;
      return covered.has(repoRel) && !covered.has(relative.split(path.sep).join('/'));
    } catch (error) {
      // A listed file that was deleted is part of the identity as `absent`. A dangling link
      // or anything unreadable is not.
      const gone = (error as NodeJS.ErrnoException).code === 'ENOENT';
      let link = false;
      try { link = fs.lstatSync(abs).isSymbolicLink(); } catch { /* the entry itself is gone */ }
      return !gone || link;
    }
  });
}

/**
 * Whether a receipt may stand for running `expected` now (design §5.3). `expected.scope`
 * is the declared selection the caller asks for; empty asks for the whole tree.
 */
export function decideMechanicalReuse(
  root: string,
  evidence: MechanicalRunEvidence,
  expected: { argv: string[]; cwd: string; scope: string[] },
): ReuseDecision {
  if (typeof root !== 'string' || root.length === 0) throw new Error('reuse root must be a non-empty string');
  if (!expected || !Array.isArray(expected.argv) || !Array.isArray(expected.scope) || typeof expected.cwd !== 'string') {
    throw new Error('reuse requires the expected argv, cwd and scope');
  }
  const rootReal = fs.realpathSync(root);
  const inside = (cwd: string): string | null => {
    const relative = path.relative(rootReal, fs.realpathSync(cwd));
    return relative.startsWith('..') || path.isAbsolute(relative) ? null : relative.split(path.sep).join('/') || '.';
  };
  const selection = (patterns: readonly string[]): string => (patterns.length === 0 ? 'full' : JSON.stringify([...patterns].sort()));
  const declared = expected.scope.map((p, i) => assertSafeRepoRel(p, `expected.scope[${i}]`));
  let inputs: string | null = null;
  try {
    const paths = declared.length === 0 ? undefined : resolveScopePaths(rootReal, declared);
    if (!candidateHidesContent(rootReal, paths)) {
      inputs = `${computeCandidateContentDigest(rootReal, paths)} ${mechanicalDependencyDigest(rootReal, expected.cwd)}`;
    }
  } catch { /* unobservable now: never equal */ }
  const observed = evidence.observed;
  const identity = (content: string): string => (observed ? `${content} ${observed.dependencyDigest}` : content);
  return decideReuse(
    { command: JSON.stringify(redactMechanicalArgv(expected.argv)), cwd: inside(expected.cwd) ?? '<outside the expected checkout>', scope: selection(declared), guarantee: 'mechanical' },
    { environment: mechanicalEnvironment(expected.argv), inputs, baseline: null },
    {
      command: JSON.stringify(evidence.argv),
      cwd: inside(evidence.cwd) ?? '<outside this checkout>',
      // Literals sealed without patterns are still a selection, not the whole tree.
      scope: selection(evidence.scope.declared.length > 0 ? evidence.scope.declared : evidence.scope.resolved),
      guarantee: 'mechanical',
      environment: observed?.environment ?? null,
      inputsBefore: identity(evidence.candidate.contentDigest),
      inputsAfter: observed?.contentDigestAfter ? identity(observed.contentDigestAfter) : null,
      baseline: null,
      termination: observed?.termination ?? null,
      outcome: evidence.exitCode === 0 ? 'success' : 'error',
      ran: true,
    },
  );
}
