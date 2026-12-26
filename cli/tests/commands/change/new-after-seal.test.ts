import fs from 'fs';
import path from 'path';
import { runChangeNew, type NewOpts, runChangeValidate } from '../../../src/commands/change';
import { loadFrontmatter, splitRecord } from '../../../src/core/changes/parse';
import type { CommandResult } from '../../../src/core/command-result';
import { closeCycle, cycleCli, makeNativeRepo, makeSealedRepo, type NativeRepo, type SealedRepo } from '../../helpers/native-fixture';
import { auditLines } from '../../helpers/audit-fixture';
import { deriveFields } from '../../../src/core/changes/derive';

const REAL_CHANGES_DIR = path.resolve(__dirname, '..', '..', '..', '..', 'docs', 'changes');
const listReal = (): string[] | null => { try { return fs.readdirSync(REAL_CHANGES_DIR).sort(); } catch { return null; } };
const realBefore = listReal();

const now = () => new Date('2026-10-17T12:00:00.000Z');

afterEach(() => expect(listReal()).toEqual(realBefore));
afterAll(() => expect(listReal()).toEqual(realBefore));

const frontmatter = (text: string): Record<string, unknown> => {
    const split = splitRecord(text);
    if (!split.ok) throw new Error('not a record');
    const loaded = loadFrontmatter(split.frontmatterText);
    if (!loaded.ok) throw new Error('bad yaml');
    return loaded.value as Record<string, unknown>;
};
describe('awm change new after the QA seal', () => {
    let cycle: SealedRepo;
    afterEach(() => { jest.restoreAllMocks(); cycle.cleanup(); });
    const make = (options: Parameters<typeof makeSealedRepo>[0] = {}): SealedRepo => (
        cycle = makeSealedRepo({ certified: true, negotiated: true, branch: 'feat/x', ...options }));
    const create = (opts: NewOpts = {}) => runChangeNew(cycle.root, 'feature', { base: 'main', ...opts }, { now });
    const recordRel = 'docs/changes/2026-10-17-feature.md';
    const record = () => fs.readFileSync(path.join(cycle.root, ...recordRel.split('/')), 'utf8');
    const meta = () => frontmatter(record()) as { verification: { commit: string }; modules: string[]; risks: string[] };
    const audit = () => `docs/awm/audit/${cycle.runId}.jsonl`;
    const notice = () => `AWM: the execution record ${audit()} was missing, empty or unavailable during this cycle.`;

    /** No run speaks for the branch: refused all the same, without naming one. */
    const unsealed = (result: CommandResult): void => {
        refusal(result, 'cycle-not-sealed');
        expect(result.stderr).not.toContain(cycle.runId);
    };

    /** Every refusal of the closure names its next step. */
    const refusal = (result: CommandResult, code: string): void => {
        expect({ code: result.code, stdout: result.stdout }).toEqual({ code: 2, stdout: '' });
        expect(result.stderr).toMatch(new RegExp(`^${code}: .*\\n  remedy: .+\\n$`));
    };

    test('derives on the administrative commit, keeps the sealed receipt and launches nothing', () => {
        make();
        const launched = cycle.spawned();
        const { qa, audit: administrative, closure } = closeCycle(cycle);
        expect(closure).toMatchObject({ status: 'applied', phase: 'closed', level: 'certified', commit: qa, overall: 'pass', audit: audit(), warnings: [] });

        expect(create()).toMatchObject({ code: 0 });

        const derived = deriveFields(cycle.root, cycle.git('merge-base', 'main', 'HEAD'), administrative);
        expect(derived.ok && derived.fields.modules).toContain('docs/awm/audit');
        expect(meta().modules).toEqual(derived.ok && derived.fields.modules);
        expect(meta().verification.commit).toBe(qa);
        expect(meta().risks).not.toContain(notice());
        expect(cycle.spawned() - launched).toBe(0);
        expect(auditLines(cycle.root, cycle.runId).at(-1)).toMatchObject({ type: 'run.close', data: { decision: 'unknown' } });
    });

    test('waits for the closure and then for the complete record to be committed', () => {
        make();
        const early = create();
        refusal(early, 'cycle-not-closed');
        expect(early.stderr).toContain(`awm cycle finish --run ${cycle.runId} --phase close`);

        expect(cycleCli(cycle, 'finish', '--phase', 'close').status).toBe(0);
        cycle.git('add', '--', 'docs/plans/feature.md');
        cycle.git('commit', '-q', '--allow-empty', '-m', 'docs: marks');
        const uncommitted = create();
        refusal(uncommitted, 'cycle-not-deliverable');
        expect(uncommitted.stderr).toContain('audit-uncommitted');
        expect(uncommitted.stderr).toContain(audit());
        expect(fs.existsSync(path.join(cycle.root, 'docs', 'changes'))).toBe(false);
    });

    test('carries the single notice of a missing record, however often it resumes and refreshes', () => {
        make({ untrackedRecord: true });
        fs.rmSync(path.join(cycle.root, ...audit().split('/')));
        expect(cycleCli(cycle, 'finish', '--phase', 'retro').body).toMatchObject({ warnings: ['audit-missing'] });
        expect(cycleCli(cycle, 'finish', '--phase', 'retro').status).toBe(0);
        cycle.git('add', '--', 'docs/plans/feature.md');
        cycle.git('commit', '-q', '-m', 'docs: marks');
        const closure = cycleCli(cycle, 'finish', '--phase', 'close').body;
        expect(closure).toMatchObject({ status: 'applied', audit: null });

        expect(create()).toMatchObject({ code: 0, stderr: '' });
        expect(meta().risks.filter((risk) => risk === notice())).toHaveLength(1);
        expect(create({ refresh: true }).code).toBe(0);
        expect(meta().risks.filter((risk) => risk === notice())).toHaveLength(1);

        const narrative = record().split('\n').filter((entry) => !entry.includes('AWM: the execution record')).join('\n');
        expect(narrative).not.toBe(record());
        fs.writeFileSync(path.join(cycle.root, ...recordRel.split('/')), narrative);
        expect(create({ refresh: true }).code).toBe(0);
        expect(meta().risks.filter((risk) => risk === notice())).toHaveLength(1);
    });

    test('a limited cycle closes as not_certified and writes no record and no opt-out', () => {
        make({ certified: false });
        const { closure } = closeCycle(cycle);
        expect(closure).toMatchObject({ level: 'limited', overall: 'not_certified' });

        const refused = create();
        refusal(refused, 'not-certified');
        expect(fs.existsSync(path.join(cycle.root, 'docs', 'changes'))).toBe(false);
        expect(cycle.git('log', '--format=%B', 'main..HEAD')).not.toContain('Change-Record');
        expect(cycle.spawned()).toBe(0);
    });

    test.each([['closed', true], ['open', false]])('never falls back to a receipt for HEAD once history drops the sealed commit of a %s run', (_state, closed) => {
        make();
        if (closed) {
            closeCycle(cycle);
            cycle.git('reset', '-q', '--soft', 'main');
            cycle.git('commit', '-q', '-m', 'feat: squashed');
        } else cycle.git('commit', '-q', '--amend', '--allow-empty', '-m', 'feat: amended');

        const refused = create();

        refusal(refused, 'history-rewritten');
        expect(refused.stderr).toContain(closed ? 'awm cycle open' : `awm cycle reopen --run ${cycle.runId}`);
    });

    test('keeps the whole next step of a refusal, however many reasons it has', () => {
        make();
        closeCycle(cycle);
        cycle.git('reset', '-q', 'HEAD~1');
        cycle.put('src/app.ts', 'export const app = 2;\n');
        fs.rmSync(path.join(cycle.root, 'docs', 'guide.md'));

        const refused = create();

        refusal(refused, 'cycle-not-deliverable');
        const remedy = refused.stderr.split('\n')[1];
        expect(remedy.length).toBeGreaterThan(300);
        expect(remedy).not.toContain('…');
        expect(remedy).toContain(`git add -f -- ${audit()}`);
        expect(remedy.match(/take the change through QA again/g)).toHaveLength(2);
    });

    test('refuses a closed run whose record was never committed once history drops its commit', () => {
        make({ untrackedRecord: true });
        fs.appendFileSync(path.join(cycle.root, '.git', 'info', 'exclude'), 'docs/awm/audit/\n');
        for (const phase of ['docs', 'retro']) expect(cycleCli(cycle, 'finish', '--phase', phase).status).toBe(0);
        cycle.git('add', '--', 'docs/plans/feature.md');
        cycle.git('commit', '-q', '-m', 'docs: marks');
        expect(cycleCli(cycle, 'finish', '--phase', 'close').status).toBe(0);
        cycle.git('reset', '-q', '--soft', 'main');
        cycle.git('commit', '-q', '-m', 'feat: squashed');

        const refused = create();

        refusal(refused, 'history-rewritten');
        expect(refused.stderr).toContain('awm cycle open');
        expect(refused.stderr).toContain(`.awm/evidence/cycles/${cycle.runId}`);
        // Another branch is not held by it: it only lacks a sealed run of its own, as the protocol asks of any.
        cycle.git('checkout', '-q', '-b', 'feat/other');
        unsealed(create());
        cycle.git('checkout', '-q', 'feat/x');
        // The run was dropped on purpose: with its local state gone nothing of it speaks for the branch.
        fs.rmSync(path.join(cycle.root, '.awm', 'evidence', 'cycles', cycle.runId), { recursive: true });
        unsealed(create());
    });

    test('a later branch is not held by a cycle that was already merged by squash', () => {
        make();
        closeCycle(cycle);
        cycle.git('checkout', '-q', 'main');
        cycle.git('merge', '-q', '--squash', 'feat/x');
        cycle.git('commit', '-q', '-m', 'feat: delivered');
        cycle.git('checkout', '-q', '-B', 'feat/x');
        cycle.put('src/next.ts', 'export const next = 1;\n');
        cycle.git('add', '--', 'src/next.ts');
        cycle.git('commit', '-q', '-m', 'feat: next');

        // The delivered cycle does not govern this branch, and the protocol asks for one that does.
        unsealed(create());
        // Without the protocol the historic rules apply.
        cycle.registry!.remove();
        expect(create().stderr).toMatch(/^receipt-missing: no valid sensor receipt for HEAD/);
    });

    test('never falls back to a receipt for HEAD while the seal of the branch is lost or missing', () => {
        make();
        closeCycle(cycle);
        fs.rmSync(path.join(cycle.root, '.awm', 'evidence', 'cycles', cycle.runId, 'approval.json'));
        const lost = create();
        refusal(lost, 'seal-lost');
        expect(lost.stderr).not.toContain('sensors run');
    });

    test('never falls back to a receipt for HEAD while the run of the branch is not sealed', () => {
        cycle = makeNativeRepo({ negotiated: true, branch: 'feat/x' }) as unknown as SealedRepo;
        fs.writeFileSync(path.join(cycle.root, 'a.txt'), 'a\n');
        cycle.git('add', '-A');
        cycle.git('commit', '-q', '-m', 'feat: a');

        const refused = create();

        refusal(refused, 'cycle-not-sealed');
        expect(refused.stderr).toContain(`awm cycle seal --run ${cycle.runId}`);
    });

    describe('a base branch that moved on under the branch of the cycle', () => {
        const commit = (file: string, message: string): void => {
            fs.mkdirSync(path.dirname(path.join(cycle.root, file)), { recursive: true });
            fs.writeFileSync(path.join(cycle.root, file), `${message}\n`);
            cycle.git('add', '--', file);
            cycle.git('commit', '-q', '-m', message);
        };
        const advanceMain = (): void => {
            const branch = cycle.git('branch', '--show-current');
            cycle.git('checkout', '-q', 'main');
            commit('src/upstream.ts', 'feat: upstream');
            cycle.git('checkout', '-q', branch);
        };
        const bring = { merge: () => cycle.git('merge', '-q', '--no-edit', 'main'), rebase: () => cycle.git('rebase', '-q', 'main') };
        const openRunOnBranch = (ownCommitFirst: boolean): void => {
            cycle = makeNativeRepo({
                negotiated: true, branch: 'feat/x',
                beforeOpen: (repo) => {
                    if (!ownCommitFirst) return;
                    fs.writeFileSync(path.join(repo.root, 'first.txt'), 'first\n');
                    repo.git('add', '--', 'first.txt');
                    repo.git('commit', '-q', '-m', 'feat: first');
                },
            }) as unknown as SealedRepo;
            commit('a.txt', 'feat: a');
            cycle.git('add', '-A');
            cycle.git('commit', '-q', '--allow-empty', '-m', 'chore: rest');
        };

        test.each([
            ['merge', 'at branch creation', false], ['rebase', 'at branch creation', false],
            ['merge', 'after a commit of the branch', true], ['rebase', 'after a commit of the branch', true],
        ] as const)('keeps holding the unsealed run after a %s of it (opened %s)', (how, _when, ownCommitFirst) => {
            openRunOnBranch(ownCommitFirst);
            advanceMain();
            bring[how]();

            const refused = create();

            refusal(refused, 'cycle-not-sealed');
            expect(refused.stderr).toContain(cycle.runId);
        });

        test.each([['merge', true], ['rebase', true], ['merge', false]] as const)('keeps holding a lost seal after a %s (closed: %s)', (how, closed) => {
            make();
            if (closed) closeCycle(cycle);
            fs.rmSync(path.join(cycle.root, '.awm', 'evidence', 'cycles', cycle.runId, 'approval.json'));
            cycle.git('add', '-A');
            cycle.git('commit', '-q', '--allow-empty', '-m', 'chore: rest');
            advanceMain();
            bring[how]();

            const refused = create();

            refusal(refused, 'seal-lost');
            // A closed run is not reopened.
            expect(refused.stderr).toContain(closed ? 'awm cycle open' : `awm cycle reopen --run ${cycle.runId}`);
            expect(refused.stderr.includes('cycle reopen')).toBe(!closed);
        });

        /** Design 4: opened on main, main moves on, and only then is the branch of the work cut from the new tip and bound. */
        const bindBranchCutLater = (linked: boolean): void => {
            const repo = makeNativeRepo({
                negotiated: true,
                beforeBind: (before) => {
                    fs.writeFileSync(path.join(before.root, 'later.txt'), 'later\n');
                    before.git('add', '--', 'later.txt');
                    before.git('commit', '-q', '-m', 'feat: later');
                    if (linked) return before.worktree('feat/y');
                    before.git('checkout', '-q', '-b', 'feat/y');
                },
            });
            // Everything below happens in the bound checkout.
            cycle = { ...repo, root: repo.bound, git: (...args: string[]) => repo.git('-C', repo.bound, ...args) } as unknown as SealedRepo;
            commit('a.txt', 'feat: a');
            cycle.git('add', '-A');
            cycle.git('commit', '-q', '--allow-empty', '-m', 'chore: rest');
        };

        test.each([
            ['its own checkout', false, undefined], ['its own checkout', false, 'merge'], ['its own checkout', false, 'rebase'],
            ['a linked worktree', true, undefined], ['a linked worktree', true, 'merge'], ['a linked worktree', true, 'rebase'],
        ] as const)('holds the unsealed run bound in %s to a branch cut after main moved (linked: %s, then: %s)', (_where, linked, how) => {
            bindBranchCutLater(linked);
            if (how !== undefined) {
                // In a linked worktree main stays checked out in the first one.
                if (linked) {
                    const main = path.dirname(path.resolve(cycle.root, cycle.git('rev-parse', '--git-common-dir')));
                    fs.writeFileSync(path.join(main, 'upstream.txt'), 'upstream\n');
                    cycle.git('-C', main, 'add', '--', 'upstream.txt');
                    cycle.git('-C', main, 'commit', '-q', '-m', 'feat: upstream');
                } else advanceMain();
                bring[how]();
            }

            const refused = create();

            refusal(refused, 'cycle-not-sealed');
            expect(refused.stderr).toContain(cycle.runId);
        });

        // The run speaks for the branch and checkout its record names; ancestry ties it to no other.
        test('speaks for the branch its record names, recreated or not, and for no other that descends from it', () => {
            bindBranchCutLater(false);
            advanceMain();

            cycle.git('checkout', '-q', '-b', 'feat/other', 'main');
            commit('other.txt', 'feat: other');
            unsealed(create());

            cycle.git('branch', '-q', '-D', 'feat/y');
            cycle.git('checkout', '-q', '-b', 'feat/y', 'main');
            commit('again.txt', 'feat: again');
            const reused = create();
            refusal(reused, 'cycle-not-sealed');
            expect(reused.stderr).toContain(cycle.runId);
        });
    });

    describe('a branch cut after bind', () => {
        const commit = (root: string, file: string): void => {
            fs.writeFileSync(path.join(root, file), `${file}\n`);
            cycle.git('-C', root, 'add', '-A');
            cycle.git('-C', root, 'commit', '-q', '-m', `feat: ${file}`);
        };
        const bound = (options: Parameters<typeof makeNativeRepo>[0] = {}): NativeRepo => {
            const repo = makeNativeRepo({ negotiated: true, ...options });
            cycle = repo as unknown as SealedRepo;
            return repo;
        };

        test('from main, where the run was opened and bound, is not certified without the seal', () => {
            bound();
            cycle.git('checkout', '-q', '-b', 'feat/y');
            commit(cycle.root, 'work.txt');

            unsealed(create());
            // Validation asks for no local QA state: it reports the record the branch lacks.
            const verdict = runChangeValidate(cycle.root, undefined, { base: 'main', json: true });
            expect(verdict.code).toBe(2);
            expect(verdict.stdout).toContain('record-missing');
        });

        test('stacked on the branch of the run is refused, and so is a detached HEAD there', () => {
            bound({ branch: 'feat/x', beforeOpen: (repo) => { repo.commit({ 'first.txt': 'first\n' }, 'feat: first'); } });
            cycle.git('checkout', '-q', '-b', 'feat/stacked');
            commit(cycle.root, 'work.txt');
            unsealed(create());

            // No branch to compare: the checkout of the run is enough for it to speak.
            cycle.git('checkout', '-q', '--detach');
            const detached = create();
            refusal(detached, 'cycle-not-sealed');
            expect(detached.stderr).toContain(cycle.runId);
        });

        test('in a repository with no detectable default branch is refused all the same', () => {
            bound({ beforeOpen: (repo) => { repo.git('branch', '-m', 'main', 'trunk'); } });
            cycle.git('checkout', '-q', '-b', 'feat/y');
            commit(cycle.root, 'work.txt');

            expect(create({ base: undefined }).stderr).toMatch(/^base-unresolved:/);
            unsealed(create({ base: 'trunk' }));
        });

        test('that carries the work of a run bound in a linked worktree is refused in every checkout', () => {
            const repo = bound({ linked: true });
            commit(repo.bound, 'work.txt');

            cycle.git('checkout', '-q', '-b', 'feat/copy', 'feature');
            unsealed(create());

            // The worktree goes away: its branch, checked out here, is still not sealed.
            cycle.git('worktree', 'remove', '--force', repo.bound);
            cycle.git('checkout', '-q', 'feature');
            unsealed(create());
        });
    });

});
