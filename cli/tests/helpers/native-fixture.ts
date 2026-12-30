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
import { sealCycle } from '../../src/core/evidence/approval';
import { acceptPolicy, proposePolicy } from '../../src/core/evidence/write-policy';

export const CLI = path.resolve(__dirname, '../../dist/src/index.js');

export interface NativeRepo extends AuditRepo {
    runId: string;
    /** Root that holds custody: the repository itself unless `worktree` was asked for. */
    bound: string;
}

export const PROTOCOL = 'quality-evidence/v1';

export interface InstalledRegistry {
    dir: string;
    /** Rewrites the manifest, commits it and returns the new commit. */
    publish: (manifest: Record<string, unknown>) => string;
    head: () => string;
    /** Puts the registry checkout back on `commit`. */
    restore: (commit: string) => void;
    remove: () => void;
}

/** A content registry of the isolated AWM_HOME: a real git checkout with its manifest, listed in registries.json. */
export function installRegistry(repo: Pick<AuditRepo, 'git'>, manifest: Record<string, unknown> = { protocols: [PROTOCOL] }): InstalledRegistry {
    const awm = process.env.AWM_HOME!;
    const dir = path.join(awm, 'registries', 'baseline');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(awm, 'registries.json'), JSON.stringify([{ name: 'baseline', remote: 'https://example.invalid/baseline.git' }]));
    const git = (...args: string[]): string => repo.git('-C', dir, ...args);
    git('init', '-q', '-b', 'main');
    const publish = (next: Record<string, unknown>): string => {
        fs.writeFileSync(path.join(dir, 'awm-registry.json'), JSON.stringify(next));
        git('add', '-A');
        git('commit', '-q', '--allow-empty', '-m', 'chore: manifest');
        return git('rev-parse', 'HEAD');
    };
    publish(manifest);
    return {
        dir, publish,
        head: () => git('rev-parse', 'HEAD'),
        restore: (commit) => { git('reset', '-q', '--hard', commit); },
        remove: () => { fs.renameSync(dir, `${dir}.gone`); },
    };
}

/** A flow the baseline registry declares for a test, on top of the stub every run already has. */
export interface TestFlow { id: string; steps?: unknown[]; }

function installFlow(registry: InstalledRegistry, flow: TestFlow): void {
    if (flow.steps === undefined) return;
    const skill = path.join(registry.dir, 'skills', flow.id);
    fs.mkdirSync(skill, { recursive: true });
    fs.writeFileSync(path.join(skill, 'SKILL.md'), `---\nname: ${flow.id}\ndescription: flow\n---\n\n<!-- AWM:FLOW v1 -->\n`
        + `${JSON.stringify({ flowId: flow.id, revision: 1, steps: flow.steps })}\n<!-- /AWM:FLOW -->\n`);
    registry.publish({ protocols: [PROTOCOL] });
}

/** `awm cycle open` as the controller runs it. */
export function openCycle(root: string, flow = 'development-process'): { runId: string; protocol: string | null } {
    const opened = runCli(['cycle', 'open', '--flow', flow], root);
    if (opened.status !== 0) throw new Error(`open failed: ${opened.stderr}`);
    return JSON.parse(opened.stdout) as { runId: string; protocol: string | null };
}

/**
 * Isolated repository with a run bound to the main checkout or to a linked worktree. `negotiated` installs a registry
 * that declares the protocol and opens the run through the CLI, which pins the pair.
 */
export function makeNativeRepo(options: { linked?: boolean; negotiated?: boolean; branch?: string; flow?: TestFlow; beforeOpen?: (repo: ReturnType<typeof makeAuditRepo>) => void;
    /** Runs between `open` and `bind`; a path it returns is bound instead of the main checkout. */
    beforeBind?: (repo: ReturnType<typeof makeAuditRepo>) => string | void;
} = {}): NativeRepo & { registry?: InstalledRegistry } {
    const repo = makeAuditRepo();
    // The run records its branch when it opens.
    if (options.branch) repo.git('checkout', '-q', '-b', options.branch);
    options.beforeOpen?.(repo);
    const registry = options.negotiated ? installRegistry(repo) : undefined;
    if (registry && options.flow) installFlow(registry, options.flow);
    const { runId } = registry ? openCycle(repo.root, options.flow?.id) : openRun(repo.root, openOptions());
    const chosen = options.beforeBind?.(repo);
    const bound = chosen ?? (options.linked ? repo.worktree('feature') : repo.root);
    bindRun(repo.root, runId, bound);
    return { ...repo, runId, bound, ...(registry ? { registry } : {}) };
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

/** Both QA tracks over the current candidate, accredited through the real reservation and settlement path. */
export function accreditReviews(root: string, runId: string, round = 1): void {
    for (const role of ['fidelity', 'quality-lens']) accreditReview(root, runId, { role, round });
}

/** One review of the current candidate, accredited through the real reservation and settlement path. */
export function accreditReview(root: string, runId: string, review: {
    role: string; phase?: string; scope?: string; round?: number; implementers?: string[]; result?: 'clean' | 'changes-requested'; planRef?: string;
    /** What the controller does between the reservation and the return, such as asking for the capsule. */
    before?: (dispatchId: string) => void;
}): void {
    const { role, phase = 'qa', scope = 'branch', round = 1, implementers = ['parent'], result = 'clean', planRef } = review;
    const dispatchId = reserveDispatch(root, runId, { kind: 'review', provider: 'codex', sessionId: 'controller', scope, phase, role, implementers, round, planRef }).dispatchId;
    review.before?.(dispatchId);
    const returned = block(dispatchId, result, result === 'clean' ? [] : ['F-1']);
    settleReturn(root, runId, {
        provider: 'codex', sessionId: 'controller', dispatchId, identity: childIdentity('codex', dispatchId), physical: null,
        source: 'codex-thread-read', returned: assessReturn(returned), fingerprint: messageDigest(returned),
        conflict: false, interrupted: false,
    });
}

export const SEALED_PLAN = 'docs/plans/feature.md';
export interface SealedRepo extends NativeRepo {
    put(file: string, content: string): void;
    snapshot(message: string): void;
    registry?: InstalledRegistry;
    /** How many times a sensor command actually ran (certified fixtures). */
    spawned: () => number;
}

/**
 * A repository sealed through the real path: a bound plan, a declared sensor opt-out, one source file,
 * a user guide and, unless `policy` is false, an approved write policy that names that guide.
 */
export function makeSealedRepo(options: {
    external?: boolean; policy?: boolean; files?: Record<string, string>; beforeSeal?: (repo: SealedRepo) => void;
    /** A configured sensor with a real receipt bound to the run, instead of the declared opt-out. */
    certified?: boolean;
    negotiated?: boolean;
    /** Feature branch the candidate is committed on, so the cycle has a base to deliver against. */
    branch?: string;
    /** Leaves the run record untracked until the closure, as a controller that commits exact paths does. */
    untrackedRecord?: boolean;
    flow?: TestFlow;
    beforeOpen?: NonNullable<Parameters<typeof makeNativeRepo>[0]>['beforeOpen'];
    /** The reviews of the candidate; both QA tracks unless replaced. */
    reviews?: (root: string, runId: string) => void;
} = {}): SealedRepo {
    const repo = makeNativeRepo({ negotiated: options.negotiated, branch: options.branch, flow: options.flow, beforeOpen: options.beforeOpen });
    const counter = path.join(repo.home, 'sensor-launches');
    const write = (file: string, content: string): void => {
        fs.mkdirSync(path.dirname(path.join(repo.root, file)), { recursive: true });
        fs.writeFileSync(path.join(repo.root, file), content);
    };
    const everything = options.untrackedRecord ? ['-A', '--', '.', ':(exclude)docs/awm/audit'] : ['-A'];
    const commit = (message: string): void => { repo.git('add', ...everything); repo.git('commit', '-q', '-m', message); };
    if (!options.external) write(SEALED_PLAN, '# Feature\n\n- [x] work\n');
    write('.awm/sensors.json', JSON.stringify(options.certified ? {
        schemaVersion: 3, mode: 'project-sensors', sensors: {
            unit: {
                source: 'project', enabled: true, fast: true, formatter: 'exit-code',
                command: { executable: 'node', resolution: 'path', args: ['-e', `require('fs').appendFileSync(${JSON.stringify(counter)}, 'x')`] },
            },
        },
    } : { schemaVersion: 3, mode: 'opt-out', reason: 'documentation only' }));
    write('src/app.ts', 'export const app = 1;\n');
    write('docs/guide.md', '# Guide\n');
    for (const [file, content] of Object.entries(options.files ?? {})) write(file, content);
    repo.git('add', '-f', '.awm/sensors.json');
    commit('feat: candidate');
    if (options.policy !== false) {
        repo.git('config', 'user.name', 'test');
        repo.git('config', 'user.email', 'test@example.invalid');
        repo.git('config', 'commit.gpgsign', 'false');
        const raw = { schema: 'awm-workflow/v1', docs: ['docs/guide.md'], retro: ['AGENTS.md'], technical: [], flows: [] };
        acceptPolicy(repo.root, raw, proposePolicy(repo.root, raw).digest);
        if (repo.git('status', '--porcelain', '--', 'docs/awm/workflow.json') !== '') commit('chore: policy');
    }
    const spawned = (): number => (fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8').length : 0);
    const built = Object.assign(repo, { put: write, snapshot: commit, spawned });
    options.beforeSeal?.(built);
    if (options.certified) {
        const run = runCli(['sensors', 'run'], repo.root);
        if (run.status !== 0 || JSON.parse(run.stdout).overall !== 'pass') throw new Error(`no receipt: ${run.stdout}${run.stderr}`);
    }
    (options.reviews ?? accreditReviews)(repo.root, repo.runId);
    const sealed = sealCycle(repo.root, repo.runId, options.external ? {} : { plan: SEALED_PLAN });
    if (sealed.status !== 'sealed') throw new Error(`fixture not sealed: ${sealed.reasons.join(', ')}`);
    return built;
}

/** Rework after a closed run: a new run on the same branch, opened, bound, reviewed and sealed again. */
export function sealRework(repo: SealedRepo, change: () => void = () => undefined): SealedRepo {
    const { runId } = openCycle(repo.root);
    bindRun(repo.root, runId, repo.root);
    change();
    repo.put(SEALED_PLAN, '# Feature\n\n- [x] work\n- [x] rework\n');
    repo.snapshot('fix: rework');
    const run = runCli(['sensors', 'run'], repo.root);
    if (run.status !== 0 || JSON.parse(run.stdout).overall !== 'pass') throw new Error(`no receipt: ${run.stdout}${run.stderr}`);
    accreditReviews(repo.root, runId);
    const sealed = sealCycle(repo.root, runId, { plan: SEALED_PLAN });
    if (sealed.status !== 'sealed') throw new Error(`rework not sealed: ${sealed.reasons.join(', ')}`);
    return { ...repo, runId };
}

/** `awm cycle <args> --run <id>` as the controller runs it; a rejection is returned, not thrown. */
export function cycleCli(repo: SealedRepo, ...args: string[]): { status: number | null; stderr: string; body: Record<string, any> } {
    const result = runCli(['cycle', ...args, '--run', repo.runId], repo.root);
    const body = result.stdout.trim() === '' ? {} : JSON.parse(result.stdout) as Record<string, any>;
    return { status: result.status, stderr: result.stderr, body };
}

/** Submits `patch` to `awm cycle apply --phase <phase>`. */
export function applyCli(repo: SealedRepo, phase: string, patch: { path: string; priorDigest: string | null; content: string }, ...flags: string[]) {
    const file = path.join(repo.home, `patch-${phase}.json`);
    fs.writeFileSync(file, JSON.stringify(patch));
    return cycleCli(repo, 'apply', '--phase', phase, '--file', file, ...flags);
}

const must = (step: ReturnType<typeof cycleCli>): Record<string, any> => {
    if (step.status !== 0) throw new Error(`cycle step failed: ${JSON.stringify(step.body)}${step.stderr}`);
    return step.body;
};

/**
 * The post-QA path of design 6.4: the docs and retro marks, their commit, the closure and the commit of the run record.
 * Returns the sealed commit, the administrative commit and what the closure reported.
 */
export function closeCycle(repo: SealedRepo, options: { delivery?: string; external?: boolean } = {}): { qa: string; audit: string; closure: Record<string, any> } {
    const qa = repo.git('rev-parse', 'HEAD');
    must(cycleCli(repo, 'finish', '--phase', 'docs'));
    must(cycleCli(repo, 'finish', '--phase', 'retro'));
    if (!options.external) {
        repo.git('add', '--', SEALED_PLAN);
        repo.git('commit', '-q', '-m', 'docs: phase marks');
    }
    const closure = must(cycleCli(repo, 'finish', '--phase', 'close', ...(options.delivery ? ['--delivery', options.delivery] : [])));
    if (closure.audit) {
        repo.git('add', '-f', '--', closure.audit as string);
        repo.git('commit', '-q', '-m', 'chore: run record');
    }
    return { qa, audit: repo.git('rev-parse', 'HEAD'), closure };
}
