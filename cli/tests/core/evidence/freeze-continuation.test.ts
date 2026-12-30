// S8/S9 (DOC-02, RET-02, PRO-01): while the sealed candidate is still what is checked out, the run is still the one
// that continues, under whatever branch name, and nothing is launched.
import fs from 'fs';
import path from 'path';
import { launchBlock, readPhaseState } from '../../../src/core/evidence/phase-state';
import { bindRun } from '../../../src/core/audit/binding';
import { sealCycle } from '../../../src/core/evidence/approval';
import {
    accreditReviews, cycleCli, makeNativeRepo, makeSealedRepo, openCycle, runCli, SEALED_PLAN, type SealedRepo,
} from '../../helpers/native-fixture';

let repo: SealedRepo;
afterEach(() => { repo.cleanup(); });

/** The automatic sensor run of an edit, and one asked for by name; returns how many sensors have run so far. */
const launch = (env: Record<string, string> = {}): number => {
    runCli(['sensors', 'hook-fast'], repo.root, undefined, env);
    runCli(['sensors', 'run'], repo.root, undefined, env);
    return repo.spawned();
};
const branch = (name: string): void => { repo.git('checkout', '-q', '-b', name); };
const frozen = () => readPhaseState(repo.root);

/** A sealed run of a branch with a real sensor and no plan: nothing but the run says what is frozen. */
function sealedWithoutPlan(): SealedRepo {
    const made = makeNativeRepo({ negotiated: true, branch: 'feat/a' });
    const counter = path.join(made.home, 'sensor-launches');
    const put = (file: string, content: string): void => {
        fs.mkdirSync(path.dirname(path.join(made.root, file)), { recursive: true });
        fs.writeFileSync(path.join(made.root, file), content);
    };
    put('.awm/sensors.json', JSON.stringify({ schemaVersion: 3, mode: 'project-sensors', sensors: { unit: {
        source: 'project', enabled: true, fast: true, formatter: 'exit-code',
        command: { executable: 'node', resolution: 'path', args: ['-e', `require('fs').appendFileSync(${JSON.stringify(counter)}, 'x')`] },
    } } }));
    put('src/app.ts', 'export const app = 1;\n');
    made.git('add', '-f', '.awm/sensors.json', 'src/app.ts');
    made.git('commit', '-q', '-m', 'feat: work');
    const spawned = (): number => (fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8').length : 0);
    expect(runCli(['sensors', 'run'], made.root).status).toBe(0);
    accreditReviews(made.root, made.runId);
    expect(sealCycle(made.root, made.runId)).toMatchObject({ status: 'sealed' });
    return Object.assign(made, { put, spawned, snapshot: () => undefined });
}

it('does not reopen a planless cycle when docs arrive after close', () => {
    repo = sealedWithoutPlan();
    expect(cycleCli(repo, 'finish', '--phase', 'close').status).toBe(0);
    expect(cycleCli(repo, 'finish', '--phase', 'docs').status).toBe(0);
    expect(cycleCli(repo, 'resume', '--status-only').body).toMatchObject({ state: 'closed', next: 'done' });
});

it('launches nothing on a branch cut from a seal without a plan, through docs, retro and close', () => {
    repo = sealedWithoutPlan();
    const once = repo.spawned();
    branch('feat/cut');
    expect(launch()).toBe(once);
    expect(frozen()).toEqual({ frozen: true, state: 'sealed' });

    expect(cycleCli(repo, 'finish', '--phase', 'docs').status).toBe(0);
    expect(cycleCli(repo, 'resume', '--status-only').body).toMatchObject({ planKind: 'none', next: 'retro' });
    branch('feat/between');
    // A run only opened here has no checkout to work in yet: it does not relieve the seal.
    const next = openCycle(repo.root).runId;
    expect(launch({ AWM_RUN_ID: repo.runId })).toBe(once);
    expect(frozen()).toEqual({ frozen: true, state: 'sealed' });
    expect(cycleCli(repo, 'finish', '--phase', 'retro').status).toBe(0);
    expect(cycleCli(repo, 'resume', '--status-only').body).toMatchObject({ planKind: 'none', next: 'close' });
    expect(launch({ AWM_RUN_ID: repo.runId })).toBe(once);
    expect(cycleCli(repo, 'finish', '--phase', 'close').body).toMatchObject({ status: 'applied', level: 'certified' });
    // Closed: the automatic run stays off; what is asked by name is new work.
    branch('feat/closed');
    expect(frozen()).toEqual({ frozen: true, state: 'closed' });
    runCli(['sensors', 'hook-fast'], repo.root);
    expect(repo.spawned()).toBe(once);
    // Bound, it is new work: its first sensors run before anything changes.
    bindRun(repo.root, next, repo.root);
    expect(frozen()).toEqual({ frozen: false });
    expect(launch({ AWM_RUN_ID: next })).toBeGreaterThan(once);
});

it('launches nothing on a branch cut from a seal with a plan, and launches again for new work there', () => {
    repo = makeSealedRepo({ certified: true, negotiated: true, branch: 'feat/a' });
    const once = repo.spawned();
    branch('feat/cut');
    expect(launch()).toBe(once);
    expect(frozen()).toEqual({ frozen: true, state: 'sealed' });
    // A guide the policy grants is not new work.
    repo.put('docs/guide.md', '# Guide\n\nmore\n');
    expect(launch()).toBe(once);

    // A technical change is: what is asked by name runs again (the inherited plan mark still keeps the hook quiet).
    repo.put('src/app.ts', 'export const app = 2;\n');
    expect(launchBlock(repo.root)).toBeNull();
    expect(launch()).toBe(once + 1);
    repo.put('src/app.ts', 'export const app = 1;\n');
    expect(frozen()).toEqual({ frozen: true, state: 'sealed' });
    // A run opened here and not bound is not, and a sealed run keeps the checkout from binding it.
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'chore: evidence');
    expect(launchBlock(repo.root)).toBe('sealed');
    const pending = openCycle(repo.root).runId;
    expect(launchBlock(repo.root)).toBe('sealed');
    expect(() => bindRun(repo.root, pending, repo.root)).toThrow('destination is owned by another run');
});

it('keeps the seal of a trunk on a branch cut from it, and drops it once the delivery base took the sealed branch', () => {
    repo = makeSealedRepo();
    branch('feat/cut');
    expect(launchBlock(repo.root)).toBe('sealed');
    repo.cleanup();

    repo = makeSealedRepo({ branch: 'feat/a' });
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'chore: evidence');
    expect(launchBlock(repo.root)).toBe('sealed');
    repo.git('checkout', '-q', 'main');
    repo.git('merge', '-q', '--ff-only', 'feat/a');
    expect(frozen()).toEqual({ frozen: false });
    expect(fs.existsSync(path.join(repo.root, SEALED_PLAN))).toBe(true);
    branch('feat/after');
    expect(frozen()).toEqual({ frozen: false });
});
