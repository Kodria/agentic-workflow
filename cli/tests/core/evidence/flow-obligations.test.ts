// Amendment A1, point 3: what the seal demands follows the flow frozen at `open`. Only an admitted flow that
// declares no applicable QA step asks for less than both QA tracks, and no declaration of the agent gets there.
import fs from 'fs';
import path from 'path';
import { runChangeNew } from '../../../src/commands/change';
import { sealCycle } from '../../../src/core/evidence/approval';
import { flowFromEvents } from '../../../src/core/audit/flow-events';
import { readRun } from '../../../src/core/audit/read';
import { buildEvent, serializeEvent } from '../../../src/core/audit/schema';
import { acceptPolicy, proposePolicy } from '../../../src/core/evidence/write-policy';
import { flowDigest, validateFlowDefinition } from '../../../src/core/process/flow-index';
import { FLOW_SNAPSHOT_SCHEMA, flowStepStatus, projectFlow } from '../../../src/core/process/flow-selection';
import {
    accreditReview, accreditReviews, closeCycle, makeNativeRepo, makeSealedRepo, runCli, type NativeRepo, type TestFlow,
} from '../../helpers/native-fixture';
import { PLAN, PLAN_FILES } from '../../helpers/capsule-fixture';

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

    it('is not covered by a review of one slice of the plan', () => {
        candidate(full);
        for (const [file, content] of Object.entries(PLAN_FILES)) {
            fs.mkdirSync(path.dirname(path.join(repo.root, file)), { recursive: true });
            fs.writeFileSync(path.join(repo.root, file), content);
        }
        repo.git('add', '-A', '--', 'docs', 'src');
        repo.git('commit', '-q', '-m', 'docs: plan');
        // The implementation moved what a source of the plan points at: the plan still declares its slices.
        fs.writeFileSync(path.join(repo.root, 'src', 'dep.ts'), 'export const renamed = 1;\n');
        repo.git('commit', '-q', '-m', 'refactor: rename', '--', 'src/dep.ts');
        const planned = (): unknown => {
            const outcome = sealCycle(repo.root, repo.runId, { plan: PLAN });
            return outcome.status === 'sealed' ? 'sealed' : outcome.reasons;
        };
        track('fidelity', { scope: 'S1' });
        track('quality-lens', { scope: 'S2' });
        expect(planned()).toEqual(['verdicts-missing']);
        // A slice is the same slice however its id is typed.
        track('fidelity', { scope: 's1' });
        track('quality-lens', { scope: 's2' });
        expect(planned()).toEqual(['verdicts-missing']);
        track('fidelity', { scope: 'branch' });
        track('quality-lens', { scope: 'branch' });
        expect(planned()).toBe('sealed');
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
