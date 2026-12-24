// Shared fixtures for the native-verdict tests: a bound run and the real CLI entry points.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { bindRun, openRun } from '../../src/core/audit/binding';
import { openOptions, makeAuditRepo, type AuditRepo } from './audit-fixture';
import { assessReturn, messageDigest } from '../../src/core/evidence/native-verdict';
import { childIdentity } from '../../src/core/evidence/dispatch-record';
import { reserveDispatch } from '../../src/core/evidence/dispatch-store';
import { settleReturn } from '../../src/core/evidence/settlement';

export const CLI = path.resolve(__dirname, '../../dist/src/index.js');

export interface NativeRepo extends AuditRepo {
    runId: string;
    /** Root that holds custody: the repository itself unless `worktree` was asked for. */
    bound: string;
}

/** Isolated repository with a run bound to the main checkout or to a linked worktree. */
export function makeNativeRepo(options: { linked?: boolean } = {}): NativeRepo {
    const repo = makeAuditRepo();
    const { runId } = openRun(repo.root, openOptions());
    const bound = options.linked ? repo.worktree('feature') : repo.root;
    bindRun(repo.root, runId, bound);
    return { ...repo, runId, bound };
}

/** The process environment of a CLI child: isolated HOME and no host session leaking in from the test runner. */
export function cliEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
    for (const name of ['CLAUDE_CODE_SESSION_ID', 'CURSOR_VERSION', 'CURSOR_PROJECT_DIR', 'CLAUDE_PROJECT_DIR', 'AWM_RUN_ID']) {
        if (extra[name] === undefined) delete env[name];
    }
    // Windows resolves the home directory from USERPROFILE, not HOME: without this
    // the child would read the machine's own host store instead of the isolated one.
    if (env.HOME && extra.USERPROFILE === undefined) env.USERPROFILE = env.HOME;
    return env;
}

export function runCli(args: string[], cwd: string, input?: string, extra: Record<string, string> = {}) {
    return spawnSync(process.execPath, [CLI, ...args], { cwd, env: cliEnv(extra), input, encoding: 'utf8', timeout: 60_000 });
}

export interface Reserved { dispatchId: string; header: string; reviewId: string | null; candidateDigest: string | null; assurance: string; }

export function reserve(cwd: string, runId: string, provider: string, session: string, args: string[]): Reserved {
    const result = runCli(['cycle', 'reserve', '--run', runId, '--provider', provider, '--session', session, ...args], cwd);
    if (result.status !== 0) throw new Error(`reserve failed: ${result.stderr}`);
    return JSON.parse(result.stdout) as Reserved;
}

export const reviewArgs = (implementer = 'parent') =>
    ['--kind', 'review', '--scope', 'S5', '--phase', 'build', '--role', 'code-quality', '--lens', 'robustness', '--round', '1', '--implementer', implementer];
export const implementationArgs = ['--kind', 'implementation', '--scope', 'S5'];

export interface VerdictView {
    dispatchId: string; status: string; acceptedAsVerdict: boolean; result: string | null; findingIds: string[]; findingCount: number | null; assurance: string | null; reason: string | null;
}

/** The real consumer of the controller store. */
export function verdictOf(cwd: string, runId: string, dispatchId: string, args: string[] = [], extra: Record<string, string> = {}): VerdictView {
    const result = runCli(['cycle', 'verdict', '--run', runId, '--dispatch', dispatchId, ...args], cwd, undefined, extra);
    if (result.status !== 0) throw new Error(`verdict failed: ${result.stderr}`);
    return JSON.parse(result.stdout) as VerdictView;
}

export function receiptsAt(root: string, runId: string): string[] {
    const directory = path.join(root, '.awm', 'evidence', 'cycles', runId, 'verdicts');
    return fs.existsSync(directory) ? fs.readdirSync(directory).sort() : [];
}

export const block = (dispatchId: string, result: 'clean' | 'changes-requested' | 'interrupted' = 'clean', findingIds: string[] = []): string =>
    `AWM-VERDICT/1 ${JSON.stringify({ dispatchId, result, findingIds })}`;

/** Every byte the capture may have written: the controller store, the receipts and the audit record. */
export function writtenState(repoRoot: string, bound: string): string {
    const out: string[] = [];
    const walk = (directory: string): void => {
        if (!fs.existsSync(directory)) return;
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
            const file = path.join(directory, entry.name);
            if (entry.isDirectory()) walk(file);
            else if (entry.isFile()) out.push(fs.readFileSync(file, 'utf8'));
        }
    };
    walk(path.join(repoRoot, '.git', 'awm'));
    for (const root of new Set([repoRoot, bound])) {
        walk(path.join(root, '.awm'));
        walk(path.join(root, 'docs', 'awm'));
    }
    return out.join('\n');
}

export function tempConfig(prefix: string): string {
    return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

/** Both reviews of the current candidate, accredited through the real reservation and settlement path. */
export function accreditReviews(root: string, runId: string, round = 1): void {
    for (const role of ['specification', 'code-quality']) {
        const dispatchId = reserveDispatch(root, runId, {
            kind: 'review', provider: 'codex', sessionId: 'controller', scope: 'qa', phase: 'qa', role, implementers: ['parent'], round,
        }).dispatchId;
        settleReturn(root, runId, {
            provider: 'codex', sessionId: 'controller', dispatchId, identity: childIdentity('codex', dispatchId), physical: null,
            source: 'codex-thread-read', returned: assessReturn(block(dispatchId)), fingerprint: messageDigest(block(dispatchId)),
            conflict: false, interrupted: false,
        });
    }
}
