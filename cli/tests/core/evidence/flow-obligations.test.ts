// Amendment A1, point 3: what the seal demands follows the flow frozen at `open`. Only an admitted flow that
// declares no applicable QA step asks for less than both QA tracks, and no declaration of the agent gets there.
import fs from 'fs';
import path from 'path';
import { runChangeNew } from '../../../src/commands/change';
import { sealCycle } from '../../../src/core/evidence/approval';
import { buildCapsule } from '../../../src/core/evidence/capsule';
import { readJournal, writeJournal } from '../../../src/core/journal/store';
import { validatePlanFile } from '../../../src/core/plan/validate';
import { initWatch } from '../../../src/commands/watch/init';
import { flowFromEvents } from '../../../src/core/audit/flow-events';
import { readRun } from '../../../src/core/audit/read';
import { buildEvent, serializeEvent } from '../../../src/core/audit/schema';
import { acceptPolicy, proposePolicy } from '../../../src/core/evidence/write-policy';
import { flowDigest, validateFlowDefinition } from '../../../src/core/process/flow-index';
import { FLOW_SNAPSHOT_SCHEMA, flowStepStatus, projectFlow } from '../../../src/core/process/flow-selection';
import {
    accreditReview, accreditReviews, closeCycle, makeNativeRepo, makeSealedRepo, runCli, type NativeRepo, type TestFlow,
} from '../../helpers/native-fixture';
import { planText, PLAN, PLAN_FILES } from '../../helpers/capsule-fixture';

let repo: NativeRepo;
afterEach(() => { repo.cleanup(); });

const step = (id: string, phase: string, extra: Record<string, unknown> = {}) =>
    ({ id, phase, after: [], alternatives: [], repeat: 'once', when: 'always', kind: 'required', ...extra });
const debugging: TestFlow = {
    id: 'systematic-debugging',
    steps: [step('diagnose', 'debugging'), step('tdd', 'execution', { after: ['diagnose'], when: 'change.required', kind: 'conditional' })],
};
const withQa = (when: string): TestFlow => ({
    id: 'reviewed-fix',
    steps: [step('diagnose', 'debugging'), step('check', 'qa', { after: ['diagnose'], when, kind: when === 'always' ? 'required' : 'conditional' })],
});
/** The one review a debugging flow produces: of the code, outside the QA phase. */
const oneReview = (root: string, runId: string): void => accreditReview(root, runId, { role: 'code-quality', phase: 'debugging', scope: 'fix' });

/** A run of `flow` with its candidate committed, under a declared sensor opt-out; not reviewed. */
function candidate(flow: TestFlow, beforeOpen?: NonNullable<Parameters<typeof makeNativeRepo>[0]>['beforeOpen']): NativeRepo {
    repo = makeNativeRepo({ negotiated: true, branch: 'fix/x', flow, ...(beforeOpen ? { beforeOpen } : {}) });
    fs.mkdirSync(path.join(repo.root, '.awm'), { recursive: true });
    fs.writeFileSync(path.join(repo.root, '.awm', 'sensors.json'), JSON.stringify({ schemaVersion: 3, mode: 'opt-out', reason: 'declared' }));
    fs.writeFileSync(path.join(repo.root, 'fix.txt'), 'fixed\n');
    repo.git('add', '-f', '.awm/sensors.json');
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'fix: the bug');
    return repo;
}
const seal = (): unknown => {
    const outcome = sealCycle(repo.root, repo.runId);
    return outcome.status === 'sealed' ? 'sealed' : outcome.reasons;
};

describe('a flow without an applicable QA step', () => {
    it('is sealed, certified and closed on one independent review, without the phases of the full cycle', () => {
        const made = makeSealedRepo({ certified: true, negotiated: true, branch: 'fix/x', flow: debugging, reviews: oneReview });
        repo = made;
        const launched = made.spawned();

        closeCycle(made);

        expect(runChangeNew(repo.root, 'fix', { base: 'main' })).toMatchObject({ code: 0, stderr: '' });
        expect(made.spawned()).toBe(launched);
    });

    it('still needs a review', () => {
        candidate(debugging);

        expect(seal()).toEqual(['review-missing']);
    });

    it('still stops at a blocker', () => {
        candidate(debugging);
        oneReview(repo.root, repo.runId);
        accreditReview(repo.root, repo.runId, { role: 'security', phase: 'debugging', scope: 'fix', result: 'changes-requested' });

        expect(seal()).toEqual(['verdict-blocker']);
    });

    it('still needs a review of this candidate, not of an earlier one', () => {
        candidate(debugging);
        oneReview(repo.root, repo.runId);
        fs.writeFileSync(path.join(repo.root, 'fix.txt'), 'changed after the review\n');
        repo.git('commit', '-q', '-am', 'fix: again');

        expect(seal()).toEqual(['review-missing']);
    });

    it('is asked for one only when its QA step is ruled out', () => {
        candidate(withQa('qa.required'));
        oneReview(repo.root, repo.runId);

        // Nobody has said whether QA applies: unknown demands both tracks.
        expect(seal()).toEqual(['verdicts-missing']);
    });
});

describe('both QA tracks stay required', () => {
    it('when an approved project exception takes the QA step off the route', () => {
        // A flow exception is an observation: it never alters an operative obligation (design §7).
        candidate(withQa('always'), (before) => {
            before.git('config', 'user.name', 'test');
            before.git('config', 'user.email', 'test@example.invalid');
            const raw = {
                schema: 'awm-workflow/v1', docs: [], retro: [], technical: [],
                flows: [{ id: 'reviewed-fix', revision: 1, stepException: 'check', reason: 'not-needed' }],
            };
            acceptPolicy(before.root, raw, proposePolicy(before.root, raw).digest);
        });
        const flow = flowFromEvents(readRun(repo.root, repo.runId).events)!;
        expect(flowStepStatus(projectFlow(flow), 'check').status).toBe('excepted');
        oneReview(repo.root, repo.runId);

        expect(seal()).toEqual(['verdicts-missing']);
    });


    it.each<[string, TestFlow]>([
        ['development-process, whatever its steps', { id: 'development-process' }],
        ['development-process installed without a QA step', { id: 'development-process', steps: debugging.steps }],
        ['a flow with a QA step that applies', withQa('always')],
        ['a flow whose QA step may apply', withQa('qa.required')],
        ['a flow that could not be reconstructed (not installed)', { id: 'never-installed' }],
    ])('for %s', (_name, flow) => {
        candidate(flow);
        oneReview(repo.root, repo.runId);
        // Only a reconstructed flow could be mistaken for one without QA.
        if (flow.steps !== undefined) expect(flowFromEvents(readRun(repo.root, repo.runId).events)).toMatchObject({ state: 'selected', flowId: flow.id });

        expect(seal()).toEqual(['verdicts-missing']);

        accreditReviews(repo.root, repo.runId, 2);
        expect(seal()).toBe('sealed');
    });

    it('when the agent declares that QA does not apply', () => {
        candidate(withQa('qa.required'));
        const declared = runCli(['cycle', 'observe', '--run', repo.runId], repo.root, JSON.stringify({ type: 'route', operationId: 'r1', data: { fact: 'qa.required', value: false } }));
        expect(declared.status).toBe(0);
        repo.git('add', '-A');
        repo.git('commit', '-q', '--allow-empty', '-m', 'chore: record');
        oneReview(repo.root, repo.runId);

        expect(seal()).toEqual(['verdicts-missing']);
    });

    it('when the flow in the record of the run is rewritten into one without a QA step', () => {
        candidate({ id: 'development-process' });
        const audit = path.join(repo.root, 'docs', 'awm', 'audit', `${repo.runId}.jsonl`);
        const forged = validateFlowDefinition({ flowId: debugging.id, revision: 1, steps: debugging.steps }).flow!;
        const lines = fs.readFileSync(audit, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as { type: string; data: Record<string, any> });
        const open = lines.find((line) => line.type === 'run.open')!;
        open.data.parts = 1;
        open.data.steps = forged.steps;
        open.data.flow = {
            schema: FLOW_SNAPSHOT_SCHEMA, flowId: forged.flowId, state: 'selected', revision: forged.revision, digest: flowDigest(forged),
            source: 'registry', exceptions: [], decisions: [], diagnostics: [],
        };
        fs.writeFileSync(audit, lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
        // The forged record reads as a flow that would ask for one review only.
        expect(flowFromEvents(readRun(repo.root, repo.runId).events)!.flowId).toBe(debugging.id);
        repo.git('commit', '-q', '-am', 'chore: record');
        oneReview(repo.root, repo.runId);

        expect(seal()).toEqual(['verdicts-missing']);
    });

    // Guard: a route fact appended after open cannot take the step off either.
    it('never seals when a line forged into the record of the run rules the QA step out', () => {
        candidate(withQa('qa.required'));
        const audit = path.join(repo.root, 'docs', 'awm', 'audit', `${repo.runId}.jsonl`);
        // A route that claims to come from the CLI, which the flow would otherwise believe.
        const seq = readRun(repo.root, repo.runId).events.length + 1;
        const forged = buildEvent(repo.runId, 'cli', { type: 'route', producer: 'cli', operationId: 'forged', data: { fact: 'qa.required', value: false } },
            { ts: new Date().toISOString(), branch: 'fix/x', commit: null, seq });
        fs.appendFileSync(audit, serializeEvent(forged));
        const flow = flowFromEvents(readRun(repo.root, repo.runId).events)!;
        expect(flowStepStatus(projectFlow(flow), 'check').status).toBe('not-applicable');
        repo.git('add', '-A');
        repo.git('commit', '-q', '-m', 'chore: record');
        oneReview(repo.root, repo.runId);

        expect(seal()).not.toBe('sealed');
    });
});

// S9 (QA-05, VAL-03): an obligation is of one phase. Only a review of the QA phase over the whole branch covers QA.
describe('the phase and scope of a QA obligation', () => {
    const full = { id: 'development-process' };
    const track = (role: string, over: Partial<Parameters<typeof accreditReview>[2]> = {}): void => accreditReview(repo.root, repo.runId, { role, ...over });

    it('is not covered by reviews of the build phase, whatever scope they name', () => {
        candidate(full);
        for (const [scope, round] of [['S1', 1], ['qa', 2]] as const) {
            for (const role of ['fidelity', 'quality-lens', 'security']) track(role, { phase: 'build', scope, round });
            expect(seal()).toEqual(['verdicts-missing']);
        }
        track('fidelity');
        expect(seal()).toEqual(['verdicts-missing']);
        track('quality-lens');
        expect(seal()).toBe('sealed');
    });

    const OTHER = 'docs/plans/other.md';
    const SECOND = 'docs/plans/second-plan.md';
    /** A compact plan with slices S1 and S2, another one like it and a plan without slices, all committed. */
    const commitPlans = (): void => {
        const second = planText().replaceAll('capsule-fixture', 'second-fixture');
        for (const [file, content] of Object.entries({ ...PLAN_FILES, [OTHER]: '# Other\n\n- [x] work\n', [SECOND]: second })) {
            fs.mkdirSync(path.dirname(path.join(repo.root, file)), { recursive: true });
            fs.writeFileSync(path.join(repo.root, file), content);
        }
        repo.git('add', '-A', '--', 'docs', 'src');
        repo.git('commit', '-q', '-m', 'docs: plan');
    };
    const sealWith = (plan?: string): unknown => {
        const outcome = sealCycle(repo.root, repo.runId, plan === undefined ? {} : { plan });
        return outcome.status === 'sealed' ? outcome.approval.plan?.ref ?? 'sealed without a plan' : outcome.reasons;
    };
    const both = (over: Partial<Parameters<typeof accreditReview>[2]>): void => { track('fidelity', over); track('quality-lens', over); };

    it('is not covered by a review of one slice, on any attempt, with or without the plan the reviews name', () => {
        candidate(full);
        commitPlans();
        // The implementation moved what a source of the plan points at: the plan still declares its slices.
        fs.writeFileSync(path.join(repo.root, 'src', 'dep.ts'), 'export const renamed = 1;\n');
        repo.git('commit', '-q', '-m', 'refactor: rename', '--', 'src/dep.ts');
        both({ scope: 'S1', planRef: PLAN });

        expect(sealWith(PLAN)).toEqual(['verdicts-missing']);
        // Leaving the argument out changes nothing: the reviews name the plan.
        expect(sealWith()).toEqual(['verdicts-missing']);
        expect(sealWith(OTHER)).toContain('plan-mismatch');
        // Nor does typing the slice in another case, or reserving it again without the plan.
        both({ scope: 's1' });
        both({ scope: 'S1', round: 2 });
        expect(sealWith()).toEqual(['verdicts-missing']);

        both({ scope: 'branch' });
        expect(sealWith()).toBe(PLAN);
    });

    it('is only covered by a review reserved for the branch, also when nobody ever names a plan', () => {
        candidate(full);
        commitPlans();
        for (const scope of ['S1', 's1', 'qa']) both({ scope });

        expect(sealWith()).toEqual(['verdicts-missing']);
        expect(sealWith()).toEqual(['verdicts-missing']);

        // A plan only a build review named is not dropped either.
        accreditReview(repo.root, repo.runId, { phase: 'build', scope: 'S1', role: 'specification', planRef: PLAN });
        both({ scope: 'branch' });
        expect(sealWith()).toBe(PLAN);
    });

    it('takes one plan from the reviews, and refuses two or one that is gone', () => {
        candidate(full);
        commitPlans();
        // One names a plan, the other none.
        track('fidelity', { planRef: PLAN });
        track('quality-lens', { planRef: OTHER });
        expect(sealWith()).toEqual(['plan-mismatch']);
        expect(sealWith(PLAN)).toEqual(['plan-mismatch']);
        // A later round of the same review replaces the plan it named; one without a plan does not remove it.
        track('quality-lens', { planRef: PLAN, round: 2 });
        track('quality-lens', { round: 3 });
        expect(sealWith(OTHER)).toEqual(['plan-mismatch']);
        // An earlier review of a slice does not decide the plan once the QA reviews name one.
        accreditReview(repo.root, repo.runId, { phase: 'build', scope: 'S1', role: 'specification', planRef: OTHER });
        expect(sealWith(OTHER)).toEqual(['plan-mismatch']);

        repo.git('mv', PLAN, 'docs/plans/renamed.md');
        repo.git('commit', '-q', '-m', 'docs: rename the plan');
        both({ round: 4 });
        expect(sealWith()).toContain('plan-invalid');
        both({ round: 5, planRef: 'docs/plans/renamed.md' });
        expect(sealWith()).toBe('docs/plans/renamed.md');
    });

    /** The capsule of `plan` for one reservation of the branch. */
    const capsule = (role: string, plan: string) => (dispatch: string): void => {
        buildCapsule(repo.root, repo.runId, { role, branch: true, plan, dispatch });
    };
    const handed = (plan: string, over: Partial<Parameters<typeof accreditReview>[2]> = {}): void => {
        for (const role of ['fidelity', 'quality-lens']) track(role, { ...over, before: capsule(role, plan) });
    };
    const delivered = (): number => readRun(repo.root, repo.runId).events.filter((event) => event.type === 'context').length;

    it('seals the plan whose capsule its reviews were handed', () => {
        candidate(full);
        commitPlans();
        handed(PLAN, { planRef: PLAN });

        expect(sealWith(PLAN)).toBe(PLAN);
    });

    it('refuses, before delivering it, a capsule of a plan other than the one the review was reserved with', () => {
        candidate(full);
        commitPlans();
        track('fidelity', { planRef: PLAN, before: (dispatch) => {
            expect(() => capsule('fidelity', SECOND)(dispatch)).toThrow(/reserved for another plan/);
            // Nothing was delivered, so nothing was noted: the right one is still taken.
            expect(delivered()).toBe(0);
            capsule('fidelity', PLAN)(dispatch);
        } });
        track('quality-lens', { planRef: PLAN });

        expect(delivered()).toBe(1);
        expect(sealWith(PLAN)).toBe(PLAN);
    });

    it('holds a review reserved without a plan to the one it was handed, until a new round', () => {
        candidate(full);
        commitPlans();
        for (const role of ['fidelity', 'quality-lens']) {
            track(role, { before: (dispatch) => {
                capsule(role, SECOND)(dispatch);
                expect(() => capsule(role, PLAN)(dispatch)).toThrow(/another plan was already delivered/);
            } });
        }

        expect(sealWith(PLAN)).toEqual(['plan-mismatch']);
        expect(sealWith(PLAN)).toEqual(['plan-mismatch']);
        expect(runChangeNew(repo.root, 'fix', { base: 'main' }).stderr).toContain('cycle-not-sealed');
        handed(PLAN, { round: 2 });
        expect(sealWith(PLAN)).toBe(PLAN);
    });

    it('takes the plan a single independent review was handed when nothing else names one', () => {
        candidate(debugging);
        commitPlans();
        accreditReview(repo.root, repo.runId, { role: 'quality-lens', phase: 'debugging', scope: 'fix', before: capsule('quality-lens', SECOND) });

        expect(sealWith(PLAN)).toEqual(['plan-mismatch']);
        expect(sealWith()).toBe(SECOND);
    });

    const offered = (plan: string): unknown => buildCapsule(repo.root, repo.runId, { role: 'fidelity', branch: true, plan });
    const rewrite = (change: (text: string) => string): void =>
        fs.writeFileSync(path.join(repo.root, PLAN), change(fs.readFileSync(path.join(repo.root, PLAN), 'utf8')));

    it('refuses, before delivering it, a capsule of a plan other than the one the journal of the branch is bound to', () => {
        candidate(full);
        commitPlans();
        rewrite((text) => `**Modo de ejecución:** desatendido\n\n${text}\n- [ ] work\n`);
        repo.git('commit', '-q', '-m', 'docs: unattended', '--', PLAN);
        initWatch(repo.root, 'fix/x', { path: PLAN, report: validatePlanFile(PLAN, repo.root) });
        track('fidelity', { before: (dispatch) => {
            expect(() => capsule('fidelity', SECOND)(dispatch)).toThrow(/journal of this branch/);
            expect(() => offered(SECOND)).toThrow(/journal of this branch/);
            expect(delivered()).toBe(0);
            capsule('fidelity', PLAN)(dispatch);
        } });

        // Progress is not another version; a change of the work is.
        rewrite((text) => text.replace('- [ ] work', '- [x] work'));
        offered(PLAN);
        rewrite((text) => text.replace('Build First.', 'Build something else.'));
        expect(() => offered(PLAN)).toThrow(/journal of this branch/);

        // A completed journal is of an earlier cycle: the seal does not follow it, nor does the capsule.
        const state = readJournal(repo.root, 'fix/x').state!;
        writeJournal(repo.root, 'fix/x', { ...state, cycle: { ...state.cycle, status: 'COMPLETE', completedAt: new Date().toISOString() } });
        offered(SECOND);
        expect(delivered()).toBe(3);
    });

    it('refuses, before delivering it to a review, a plan the seal cannot take', () => {
        candidate(full);
        commitPlans();
        const outside = 'plans/outside-plan.md';
        fs.mkdirSync(path.join(repo.root, 'plans'), { recursive: true });
        fs.writeFileSync(path.join(repo.root, outside), planText());
        track('fidelity', { before: (dispatch) => {
            expect(() => capsule('fidelity', outside)(dispatch)).toThrow(/under docs\/plans/);
            expect(delivered()).toBe(0);
        } });
    });

    it('keeps a rejection until a review of the same obligation resolves it', () => {
        candidate(full);
        track('fidelity');
        track('quality-lens', { result: 'changes-requested' });
        // Same role, lens, scope and candidate, another phase.
        track('quality-lens', { phase: 'build', round: 2 });
        expect(seal()).toEqual(['verdict-blocker', 'verdicts-missing']);
        track('quality-lens', { round: 3 });
        expect(seal()).toBe('sealed');
    });
});
