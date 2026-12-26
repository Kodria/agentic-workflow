import { admitPlan, sanitizeAdmissionReport } from '../../../src/core/admission';
import { admitRegistryPlan } from '../../../src/core/admission/registry-contracts';
import { verifyDelivery } from '../../../src/core/evidence/delivery';
import { sealCycle } from '../../../src/core/evidence/approval';
import { policyAt, writableBy } from '../../../src/core/evidence/write-policy';
import { accreditReviews, installRegistry, makeNativeRepo, makeSealedRepo, openCycle, PROTOCOL, runCli, SEALED_PLAN, type InstalledRegistry, type NativeRepo, type SealedRepo } from '../../helpers/native-fixture';
import { bindRun, closeRun } from '../../../src/core/audit/binding';
import { initJournal } from '../../../src/core/journal/store';
import fs from 'fs';
import path from 'path';
import { makeRequestRepo } from '../../helpers/request-fixture';
import { commonCycleDir, makeAuditRepo } from '../../helpers/audit-fixture';
import type { PlanValidationReport } from '../../../src/core/plan/types';
import { emptyState } from '../../../src/core/journal/types';
import type { ApprovedPolicy, CapabilityReceipt, RuntimeKey } from '../../../src/core/model-policy/types';
import { selectionPolicyDigest } from '../../../src/core/model-policy/selection-policy-digest';
import type { EventReceipt } from '../../../src/core/model-policy/capabilities-v2';

const valid: Extract<PlanValidationReport, { state: 'valid' }> = {
    state: 'valid', schema: 'compact-slices/v1', planDigest: 'a'.repeat(64),
    manifest: {
        schema: 'compact-slices/v1', planId: 'admission-fixture', requirements: ['RF-2.2'],
        sources: [], commands: [], closureCommands: [],
        slices: [{ id: 'S1', title: 'one', requirements: ['RF-2.2'], dependsOn: [], sectionAnchor: 's1', sources: [], redCommands: [], greenCommands: [], reviewEvidence: ['specification', 'code-quality'], risk: 'bounded', fallback: [] }],
    },
};

describe('admitPlan', () => {
    const sha = 'a'.repeat(64);
    const routing = () => ({
        now: new Date('2026-09-17T12:00:00.000Z'),
        runtime: { target: 'codex', kind: 'native', version: '1.0.0', accountScopeDigest: sha } as RuntimeKey,
        policy: { schema: 'approved-model-policy/v1', content: { schema: 'model-policy/v1', mappings: [{ target: 'codex', runtimeKind: 'native', profiles: { mechanical: { selector: { kind: 'model', id: 'm' }, effort: { kind: 'explicit', value: 'low' } }, integration: { selector: { kind: 'model', id: 'i' }, effort: { kind: 'explicit', value: 'medium' } }, judgment: { selector: { kind: 'model', id: 'j' }, effort: { kind: 'explicit', value: 'medium' } } }, fullCapability: { selector: { kind: 'model', id: 'f' }, effort: { kind: 'explicit', value: 'high' } }, degradation: { allowMissingModelOverride: false, allowMissingEffortOverride: false, allowMissingObservedIdentity: false } }], implementationBudget: { maxAttempts: 3, escalation: ['mechanical', 'integration', 'judgment'], judgmentEfforts: ['medium', 'high'] } }, contentDigest: sha, approval: { approvedAt: '2026-09-17T00:00:00.000Z', approvalId: 'approval' }, lineage: { previousDigest: null } } as ApprovedPolicy,
        capabilities: { schema: 'routing-capabilities/v1', runtime: { target: 'codex', kind: 'native', version: '1.0.0', accountScopeDigest: sha }, recordedAt: '2026-09-17T00:00:00.000Z', expiresAt: '2026-09-18T00:00:00.000Z', capabilities: { artifactDelivery: 'unverified', interactiveExecution: 'supported', unattendedController: 'supported', nativeSubagents: 'unverified', modelOverride: 'supported', effortOverride: 'supported', observedModelEvidence: 'supported', durableResume: 'unverified' }, availableSelections: ['m', 'i', 'j', 'f'].map((id, n) => ({ selector: { kind: 'model' as const, id }, effort: { kind: 'explicit' as const, value: n === 0 ? 'low' : n === 3 ? 'high' : 'medium' } })), evidence: ['interactiveExecution', 'unattendedController', 'modelOverride', 'effortOverride', 'observedModelEvidence'].map(capability => ({ capability: capability as any, kind: 'native-control' as const, receiptDigest: sha })), approval: { approvalId: 'approval', snapshotDigest: sha } } as CapabilityReceipt,
    });
    const v2 = (profile: 'mechanical' | 'integration' | 'judgment' = 'mechanical') => ({ ...valid, schema: 'compact-slices/v2' as const, manifest: { ...valid.manifest, schema: 'compact-slices/v2' as const, slices: valid.manifest.slices.map(slice => ({ ...slice, implementerProfile: profile })) } }) as PlanValidationReport;
    it('blocks v2 routing only after existing sensors pass when routing facts are absent', async () => {
        const report = await admitPlan({ plan: v2(), provider: 'codex', cwd: process.cwd(), enabledAgents: ['codex'], verifySensors: true, sensors: { overall: 'pass', sensors: [] } as any });
        expect(report).toMatchObject({ state: 'blocked', sensors: 'pass' });
        expect(report.diagnostics[0].code).toBe('ADMISSION_ROUTING_FACTS_REQUIRED');
    });
    it.each([
        ['journal', { provider: 'codex', executionMode: 'desatendido' as const }],
        ['provider capability', { provider: 'copilot', executionMode: 'interactivo' as const }],
    ])('does not invoke deferred v2 routing facts when %s gate blocks', async (_name, fields) => {
        const reader = jest.fn(() => { throw new Error('routing reader must not run'); });
        const report = await admitPlan({ plan: v2(), cwd: process.cwd(), enabledAgents: [fields.provider as any], routingReader: reader, ...fields });
        expect(report.state).toBe('blocked'); expect(reader).not.toHaveBeenCalled();
    });
    it.each(['fail', 'not_certified'] as const)('does not invoke deferred v2 routing facts when sensors are %s', async overall => {
        const reader = jest.fn(() => { throw new Error('routing reader must not run'); });
        const report = await admitPlan({ plan: v2(), provider: 'codex', cwd: process.cwd(), enabledAgents: ['codex'], verifySensors: true, sensors: { overall, sensors: [] } as any, routingReader: reader });
        expect(report).toMatchObject({ state: 'blocked', sensors: overall === 'not_certified' ? 'not-certified' : 'fail' }); expect(reader).not.toHaveBeenCalled();
    });
    it('does not invoke deferred v2 routing facts when compatibility blocks', async () => {
        const reader = jest.fn(() => { throw new Error('routing reader must not run'); });
        const currentness = { checkedAt: 'x', compatibility: { status: 'not-checked' as const }, components: [{ component: 'cli', installed: '1', latest: '1', channel: 'stable' as const, source: 'x', checkedAt: 'x', status: 'current' as const, detail: 'x', remedy: 'none' as const }] };
        const report = await admitPlan({ plan: v2(), provider: 'codex', cwd: process.cwd(), enabledAgents: ['codex'], requireCurrent: true, provenance: 'proven', currentness, compatibilityDiagnostics: [{ code: 'COMPAT', message: 'blocked' }], routingReader: reader });
        expect(report).toMatchObject({ state: 'blocked', diagnostics: [expect.objectContaining({ code: 'COMPAT' })] }); expect(reader).not.toHaveBeenCalled();
    });
    it.each(['mechanical', 'integration', 'judgment'] as const)('admits v2 %s with policy and capability evidence and an honest unknown forecast', async profile => {
        const report = await admitPlan({ plan: v2(profile), provider: 'codex', cwd: process.cwd(), enabledAgents: ['codex'], routing: routing() });
        expect(report).toMatchObject({ state: 'admitted', routingForecast: { implementerProfiles: { [profile]: 1 }, trackB: { state: 'unavailable', lowerBound: 1 }, controller: { state: 'unavailable', lowerBound: 0 } } });
    });
    it('awaits read-only routing evidence only after earlier admission gates pass', async () => {
        const reader = jest.fn(async () => routing());
        expect(await admitPlan({ plan: v2(), provider: 'codex', cwd: process.cwd(), enabledAgents: ['codex'], routingReader: reader })).toMatchObject({ state: 'admitted' });
        expect(reader).toHaveBeenCalledTimes(1);
    });
    it('admits a +25h event-scoped Codex enrollment only when the full fallback is independently proved', async () => {
        const evidence = routing(); evidence.policy.content.mappings[0].degradation.allowMissingObservedIdentity = true;
        const mapping = evidence.policy.content.mappings[0];
        const eventScope = { runtime: evidence.runtime, binaryDigest: 'b'.repeat(64), configDigest: 'c'.repeat(64) };
        const claimed = [mapping.profiles.mechanical, mapping.fullCapability];
        const eventReceipt: EventReceipt = { schema: 'routing-capabilities/v2', ...eventScope, recordedAt: '2026-09-17T00:00:00.000Z', claims: claimed.map(selection => ({ selection,
            mappingDigest: selectionPolicyDigest(mapping, selection), eventDigest: sha, source: 'codex-turn-context', observedAt: '2026-09-17T00:00:00.000Z', actualModel: 'unverified', tokenUsage: 'unknown' })) };
        const routingFacts = { runtime: evidence.runtime, policy: evidence.policy, eventReceipt, eventScope, now: new Date('2026-09-18T01:00:00.000Z') };
        expect(await admitPlan({ plan: v2(), provider: 'codex', cwd: process.cwd(), enabledAgents: ['codex'], routing: routingFacts })).toMatchObject({ state: 'admitted' });
        expect(await admitPlan({ plan: v2(), provider: 'codex', cwd: process.cwd(), enabledAgents: ['codex'], routing: { ...routingFacts,
            eventReceipt: { ...eventReceipt, claims: [eventReceipt.claims[1]] } } })).toMatchObject({ state: 'admitted' });
        expect(await admitPlan({ plan: v2(), provider: 'codex', cwd: process.cwd(), enabledAgents: ['codex'], routing: { ...routingFacts,
            eventReceipt: { ...eventReceipt, claims: [eventReceipt.claims[0]] } } })).toMatchObject({ state: 'blocked', diagnostics: [{ code: 'ROUTING_SELECTION_UNENROLLED' }] });
    });
    it('blocks a valid cross-provider policy and receipt instead of admitting codex under another runtime target', async () => {
        const evidence = routing();
        const foreign = structuredClone(evidence);
        foreign.runtime.target = 'cursor';
        foreign.policy.content.mappings[0].target = 'cursor';
        foreign.capabilities.runtime.target = 'cursor';
        const report = await admitPlan({ plan: v2(), provider: 'codex', cwd: process.cwd(), enabledAgents: ['codex'], routing: foreign });
        expect(report).toMatchObject({ state: 'blocked', provider: 'codex', diagnostics: [expect.objectContaining({ code: 'ADMISSION_ROUTING_PROVIDER_MISMATCH' })] });
    });
    it('rejects a forecast whose total or role topology does not match its slices', () => {
        const forecast = { kind: 'topology', slices: 2, roles: { implementer: 2, 'specification-reviewer': 2, 'code-quality-reviewer': 2, 'final-reviewer': 1, 'track-a-qa': 1, 'track-b-qa': 1, documentation: 1, retro: 1, finishing: 1 }, total: 99 };
        expect(() => sanitizeAdmissionReport({ state: 'admitted', planState: 'valid', journal: 'not-required', currentness: 'not-checked', sensors: 'not-required', diagnostics: [], forecast })).toThrow(/invalid report/);
        forecast.total = 12;
        forecast.roles.implementer = 1;
        expect(() => sanitizeAdmissionReport({ state: 'admitted', planState: 'valid', journal: 'not-required', currentness: 'not-checked', sensors: 'not-required', diagnostics: [], forecast })).toThrow(/invalid report/);
    });
    it('rejects forged routing forecast role keys and profile totals at the public sanitizer', () => {
        const base = { kind: 'routing-v1', slices: 1, implementerProfiles: { mechanical: 1, integration: 0, judgment: 0 }, roles: { 'specification-reviewer': 1, 'code-quality-reviewer': 1, 'final-reviewer': 1, 'track-a-qa': 1, documentation: 1, retro: 1, finishing: 1 }, trackB: { state: 'unavailable', lowerBound: 1 }, controller: { state: 'unavailable', lowerBound: 0 } };
        expect(() => sanitizeAdmissionReport({ state: 'admitted', planState: 'valid', journal: 'not-required', currentness: 'not-checked', sensors: 'not-required', diagnostics: [], routingForecast: { ...base, roles: { ...base.roles, architecture: 1 } } })).toThrow(/invalid report/);
        expect(() => sanitizeAdmissionReport({ state: 'admitted', planState: 'valid', journal: 'not-required', currentness: 'not-checked', sensors: 'not-required', diagnostics: [], routingForecast: { ...base, implementerProfiles: { ...base.implementerProfiles, mechanical: 0 } } })).toThrow(/invalid report/);
    });
    it('preserves the distinct unsupported plan state and bounded validator diagnostic', async () => {
        const report = await admitPlan({ plan: { state: 'unsupported', schema: 'compact-slices/v9', diagnostics: [{ code: 'PLAN_UNSUPPORTED_SCHEMA', message: `future\u001b${'x'.repeat(5000)}` }] }, provider: 'codex', cwd: process.cwd() });
        expect(report).toMatchObject({ state: 'blocked', planState: 'unsupported', currentness: 'not-checked', sensors: 'not-required' });
        expect(report.diagnostics.map(diagnostic => diagnostic.code)).toEqual(['ADMISSION_PLAN_UNSUPPORTED', 'PLAN_UNSUPPORTED_SCHEMA']);
        expect(report.diagnostics[1].message).toHaveLength(4096);
        expect(report.diagnostics[1].message).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    });

    it('does not block a private registry only when declared plan provenance proves it unconsumed', async () => {
        const report = await admitPlan({
            plan: valid, provider: 'codex', cwd: process.cwd(), enabledAgents: ['codex'], requireCurrent: true,
            currentness: { checkedAt: '2026-01-01T00:00:00.000Z', compatibility: { status: 'not-checked' }, components: [
                { component: 'cli', installed: '1.0.0', latest: '1.0.0', channel: 'stable', source: 'npm', checkedAt: '2026-01-01T00:00:00.000Z', status: 'current', detail: 'ok', remedy: 'none' },
                { component: 'registry:private', installed: null, latest: null, channel: 'stable', source: 'private', checkedAt: '2026-01-01T00:00:00.000Z', status: 'unverifiable', detail: 'no', remedy: 'none' },
            ] },
            consumedRegistryComponents: [], provenance: 'proven',
        } as any);
        expect(report).toMatchObject({ state: 'admitted', currentness: 'current', sensors: 'not-required' });
    });

    it('blocks currentness when registry-contract provenance is not sufficient to prove irrelevance', async () => {
        const report = await admitPlan({ plan: valid, provider: 'codex', cwd: process.cwd(), enabledAgents: ['codex'], requireCurrent: true, currentness: { checkedAt: 'x', compatibility: { status: 'not-checked' }, components: [] } } as any);
        expect(report).toMatchObject({ state: 'blocked', currentness: 'unverifiable', sensors: 'not-required' });
        expect(report.diagnostics[0].code).toBe('ADMISSION_CURRENTNESS_PROVENANCE_REQUIRED');
    });
    it('blocks when a proven consumed registry has no currentness component', async () => {
        const report = await admitPlan({ plan: valid, provider: 'codex', cwd: process.cwd(), enabledAgents: ['codex'], requireCurrent: true, provenance: 'proven', consumedRegistryComponents: ['registry:private'], currentness: { checkedAt: 'x', compatibility: { status: 'not-checked' }, components: [{ component: 'cli', installed: '1.0.0', latest: '1.0.0', channel: 'stable', source: 'npm', checkedAt: 'x', status: 'current', detail: 'ok', remedy: 'none' }] } });
        expect(report).toMatchObject({ state: 'blocked', currentness: 'unverifiable' });
        expect(report.diagnostics[0].code).toBe('ADMISSION_CURRENTNESS_MISSING_COMPONENT');
    });
    it('blocks a bogus execution mode instead of treating it as interactive', async () => {
        const report = await admitPlan({ plan: valid, provider: 'codex', cwd: process.cwd(), enabledAgents: ['codex'], executionMode: 'background' as any });
        expect(report).toMatchObject({ state: 'blocked', executionMode: 'interactivo' });
        expect(report.diagnostics[0].code).toBe('ADMISSION_EXECUTION_MODE_INVALID');
    });
    it('stops at an unmarked plan before checking any later boundary', async () => {
        const report = await admitPlan({ plan: { state: 'migration-required', reason: 'unmarked-plan' }, provider: 'codex', cwd: process.cwd() });
        expect(report).toMatchObject({ state: 'blocked', planState: 'migration-required', journal: 'not-required' });
        expect(report.diagnostics[0].code).toBe('ADMISSION_PLAN_MIGRATION_REQUIRED');
        expect(report.currentness).toBe('not-checked');
        expect(report.sensors).toBe('not-required');
    });

    it('blocks a disabled provider before remote currentness or sensors', async () => {
        const report = await admitPlan({ plan: valid, provider: 'codex', cwd: process.cwd(), enabledAgents: ['claude-code'] });
        expect(report).toMatchObject({ state: 'blocked', planDigest: valid.planDigest, provider: 'codex' });
        expect(report.diagnostics[0].code).toBe('ADMISSION_PROVIDER_DISABLED');
        expect(report.currentness).toBe('not-checked');
    });

    it('does not let an unverified execution capability admit interactive work', async () => {
        const report = await admitPlan({ plan: valid, provider: 'copilot', cwd: process.cwd(), enabledAgents: ['copilot'] });
        expect(report).toMatchObject({ state: 'blocked', executionMode: 'interactivo', provider: 'copilot', journal: 'not-required' });
        expect(report.diagnostics[0].code).toBe('ADMISSION_CAPABILITY_UNVERIFIED');
    });

    it('admits Cursor interactive work once Plan C marks interactiveExecution supported', async () => {
        const report = await admitPlan({ plan: valid, provider: 'cursor', cwd: process.cwd(), enabledAgents: ['cursor'] });
        expect(report).toMatchObject({ state: 'admitted', executionMode: 'interactivo', provider: 'cursor', journal: 'not-required' });
        expect(report.capabilityResolution).toMatchObject({ outcome: 'native', capabilities: { interactiveExecution: 'supported' } });
    });

    it('admits Cursor journal-less unattended v1 with an explicit autonomy posture', async () => {
        const unattended = { ...valid, manifest: { ...valid.manifest, executionMode: 'desatendido' } } as unknown as PlanValidationReport;
        const report = await admitPlan({
            plan: unattended, provider: 'cursor', cwd: process.cwd(), enabledAgents: ['cursor'],
            planPath: 'docs/plan.md', controllerAutonomy: 'approval-free',
        });
        expect(report).toMatchObject({ state: 'admitted', executionMode: 'desatendido', provider: 'cursor', journal: 'not-required' });
        expect(report.capabilityResolution).toMatchObject({ outcome: 'native', capabilities: { unattendedController: 'supported' } });
    });

    it('still requires the autonomy posture for Cursor unattended work', async () => {
        const unattended = { ...valid, manifest: { ...valid.manifest, executionMode: 'desatendido' } } as unknown as PlanValidationReport;
        const report = await admitPlan({
            plan: unattended, provider: 'cursor', cwd: process.cwd(), enabledAgents: ['cursor'], planPath: 'docs/plan.md',
        });
        expect(report.state).toBe('blocked');
        expect(report.diagnostics[0]).toMatchObject({ code: 'ADMISSION_CONTROLLER_AUTONOMY_REQUIRED' });
    });

    // The durable controller (journal + awm watch + jobs) is opt-in again for
    // native v1 dispatch, as it was before 9.8.0: a v1 unattended plan with no
    // journal on its branch runs as one native provider session. Creating a
    // journal (awm watch --init) is the opt-in, after which it must be current.
    // v2 routing custody lives in the journal, so awm-routed still requires it.
    describe('the durable journal is opt-in for native v1 unattended work', () => {
        const unattended = () => ({ ...valid, manifest: { ...valid.manifest, executionMode: 'desatendido' } } as unknown as PlanValidationReport);
        const base = () => ({ plan: unattended(), provider: 'codex' as const, cwd: process.cwd(), enabledAgents: ['codex'] as const, planPath: 'docs/plan.md', controllerAutonomy: 'approval-free' as const });

        it('admits a v1 unattended plan with no journal as journal not-required', async () => {
            const report = await admitPlan(base());
            expect(report).toMatchObject({ state: 'admitted', executionMode: 'desatendido', journal: 'not-required' });
            expect(report.diagnostics.map(d => d.code)).not.toContain('ADMISSION_JOURNAL_BINDING_REQUIRED');
        });

        it('keeps a journal that exists (the opt-in) fail-closed when it is corrupt or stale', async () => {
            const corrupt = await admitPlan({ ...base(), journalCorrupt: true });
            expect(corrupt).toMatchObject({ state: 'blocked', journal: 'corrupt' });
            expect(corrupt.diagnostics[0]).toMatchObject({ code: 'ADMISSION_JOURNAL_BINDING_REQUIRED' });
            const stale = await admitPlan({ ...base(), journalState: { ...emptyState('main'), schema: 2 as const, planBinding: { path: 'docs/plan.md', digest: 'b'.repeat(64), schema: 'compact-slices/v1' as const, executionMode: 'desatendido' as const, boundAt: '2026-09-15T00:00:00.000Z' } } });
            expect(stale).toMatchObject({ state: 'blocked', journal: 'stale' });
            const legacy = await admitPlan({ ...base(), journalState: emptyState('main') });
            expect(legacy).toMatchObject({ state: 'blocked', journal: 'stale' });
        });

        it('still requires the journal for awm-routed v2 unattended work', async () => {
            const v2Unattended = { ...valid, schema: 'compact-slices/v2' as const, manifest: { ...valid.manifest, executionMode: 'desatendido', schema: 'compact-slices/v2' as const, slices: valid.manifest.slices.map(slice => ({ ...slice, implementerProfile: 'mechanical' })) } } as unknown as PlanValidationReport;
            const report = await admitPlan({ ...base(), plan: v2Unattended });
            expect(report).toMatchObject({ state: 'blocked', executionMode: 'desatendido', journal: 'missing' });
            expect(report.diagnostics[0]).toMatchObject({ code: 'ADMISSION_JOURNAL_BINDING_REQUIRED' });
            expect(report.forecast).toBeUndefined();
        });

        it('keeps the controller posture gate for journal-less unattended work', async () => {
            const report = await admitPlan({ ...base(), controllerAutonomy: undefined });
            expect(report.state).toBe('blocked');
            expect(report.diagnostics[0]).toMatchObject({ code: 'ADMISSION_CONTROLLER_AUTONOMY_REQUIRED' });
        });

        // While Camino B is suspended, a leftover journal on the branch must not
        // trap native v1 unattended admission. Jest sets AWM_ALLOW_DURABLE_CUSTODY=1
        // for the rest of the suite; this case restores the operator default.
        it('ignores leftover journals for native v1 while durable custody is suspended', async () => {
            const previous = process.env.AWM_ALLOW_DURABLE_CUSTODY;
            delete process.env.AWM_ALLOW_DURABLE_CUSTODY;
            try {
                const corrupt = await admitPlan({ ...base(), journalCorrupt: true });
                expect(corrupt).toMatchObject({ state: 'admitted', executionMode: 'desatendido', journal: 'not-required' });
                const stale = await admitPlan({ ...base(), journalState: { ...emptyState('main'), schema: 2 as const, planBinding: { path: 'docs/plan.md', digest: 'b'.repeat(64), schema: 'compact-slices/v1' as const, executionMode: 'desatendido' as const, boundAt: '2026-09-15T00:00:00.000Z' } } });
                expect(stale).toMatchObject({ state: 'admitted', journal: 'not-required' });
            } finally {
                if (previous === undefined) delete process.env.AWM_ALLOW_DURABLE_CUSTODY;
                else process.env.AWM_ALLOW_DURABLE_CUSTODY = previous;
            }
        });
    });

    // R8: a content registry whose sensors are ALL deliberately disabled may close
    // work; its release proof lives in CI. The local verdict stays not-certified —
    // never reported as pass — and the exception is named in the evidence.
    describe('the R8 registry opt-out closure exception', () => {
        const optOut = { overall: 'not_certified', sensors: [], mode: 'opt-out', reason: 'opt-out-declared', projectRoot: '/r', manifestPath: '/r/.awm/sensors.json' } as any;
        const unattended = () => ({ ...valid, manifest: { ...valid.manifest, executionMode: 'desatendido' } } as unknown as PlanValidationReport);
        const base = () => ({ plan: valid as PlanValidationReport, provider: 'codex' as const, cwd: process.cwd(), enabledAgents: ['codex'] as const, verifySensors: true, sensors: optOut, sensorClosurePolicy: 'r8-registry-opt-out' as const });

        it('admits interactive work without reporting the opt-out as a pass', async () => {
            const report = await admitPlan(base());
            expect(report).toMatchObject({ state: 'admitted', sensors: 'not-certified', sensorEvidence: 'r8-registry-opt-out' });
        });

        it('admits journal-less unattended work under the same exception', async () => {
            const report = await admitPlan({ ...base(), plan: unattended(), planPath: 'docs/plan.md', controllerAutonomy: 'approval-free' });
            expect(report).toMatchObject({ state: 'admitted', executionMode: 'desatendido', journal: 'not-required', sensors: 'not-certified', sensorEvidence: 'r8-registry-opt-out' });
        });

        it('reports the preserved verdict when a later gate blocks', async () => {
            const report = await admitPlan({ ...base(), plan: unattended(), planPath: 'docs/plan.md' });
            expect(report).toMatchObject({ state: 'blocked', sensors: 'not-certified', sensorEvidence: 'r8-registry-opt-out' });
            expect(report.diagnostics[0]).toMatchObject({ code: 'ADMISSION_CONTROLLER_AUTONOMY_REQUIRED' });
        });

        it.each([
            ['no declared policy', { sensorClosurePolicy: undefined }],
            ['a failing sensor', { sensors: { ...optOut, overall: 'fail', mode: 'project-sensors' } }],
            ['an absent manifest', { sensors: { ...optOut, mode: 'missing', reason: 'manifest-absent' } }],
            ['a native gate', { sensors: { ...optOut, mode: 'native-gate', reason: 'native-gate-declared' } }],
            ['an unavailable sensor source', { sensors: { ...optOut, mode: 'source-unavailable' } }],
            ['all-disabled legacy sensors', { sensors: { ...optOut, overall: 'skipped', mode: 'project-sensors' } }],
        ])('keeps blocking with %s', async (_name, fields) => {
            const report = await admitPlan({ ...base(), ...fields } as any);
            expect(report.state).toBe('blocked');
            expect(report.diagnostics[0]).toMatchObject({ code: 'ADMISSION_SENSORS_BLOCKED' });
            expect(report.sensorEvidence).toBeUndefined();
        });

        it('accepts only the known sensor evidence values at the public sanitizer', () => {
            const report = { state: 'admitted', planState: 'valid', journal: 'not-required', currentness: 'not-checked', sensors: 'not-certified', diagnostics: [] };
            expect(sanitizeAdmissionReport({ ...report, sensorEvidence: 'r8-registry-opt-out' }).sensorEvidence).toBe('r8-registry-opt-out');
            expect(() => sanitizeAdmissionReport({ ...report, sensorEvidence: 'opt-out' })).toThrow('invalid report');
        });
    });

    describe('the sensor-blocked diagnostic', () => {
        const base = () => ({ plan: valid as PlanValidationReport, provider: 'codex' as const, cwd: process.cwd(), enabledAgents: ['codex'] as const, verifySensors: true });

        it('carries the sensor reason and remedy when the verdict is not-certified', async () => {
            const report = await admitPlan({ ...base(), sensors: {
                overall: 'not_certified', sensors: [], mode: 'invalid', reason: 'read-only-observation-unavailable',
                remedy: 'declare heavy directories in .awm/admission.json.', projectRoot: '/r', manifestPath: '/r/.awm/sensors.json',
            } as any });

            expect(report.diagnostics[0]).toEqual({
                code: 'ADMISSION_SENSORS_BLOCKED',
                message: 'Sensor verdict is not-certified (read-only-observation-unavailable): declare heavy directories in .awm/admission.json.',
            });
            expect(report.diagnostics[0].message.match(/ADMISSION_[A-Z_]+/g)).toBeNull();
        });

        it('keeps the reason alone when the run has no remedy', async () => {
            const report = await admitPlan({ ...base(), sensors: {
                overall: 'not_certified', sensors: [], mode: 'native-gate', reason: 'native-gate-declared', projectRoot: '/r', manifestPath: '/r/.awm/sensors.json',
            } as any });

            expect(report.diagnostics[0].message).toBe('Sensor verdict is not-certified (native-gate-declared).');
        });

        it.each([
            ['remedy', { reason: 'admission-config-invalid', remedy: 'repair .awm/admission.json: ADMISSION_FOO is not a known field' }, 'ADMISSION-FOO'],
            ['reason', { reason: 'ADMISSION_X-unavailable', remedy: 'fix it' }, 'ADMISSION-X'],
        ])('leaves the diagnostic code as the only ADMISSION_ token when the %s echoes one', async (_name, fields, neutralized) => {
            const report = await admitPlan({ ...base(), sensors: {
                overall: 'not_certified', sensors: [], mode: 'invalid', ...fields, projectRoot: '/r', manifestPath: '/r/.awm/sensors.json',
            } as any });

            expect(report.diagnostics[0].code).toBe('ADMISSION_SENSORS_BLOCKED');
            expect(report.diagnostics[0].message).toContain(neutralized);
            expect(`${report.diagnostics[0].code} ${report.diagnostics[0].message}`.match(/ADMISSION_[A-Z_]+/g)).toEqual(['ADMISSION_SENSORS_BLOCKED']);
        });

        it.each([
            ['trims a padded reason and remedy', '  read-only-observation-unavailable  ', '  declare it in .awm/admission.json.  ', 'Sensor verdict is not-certified (read-only-observation-unavailable): declare it in .awm/admission.json.'],
            ['drops a whitespace-only reason', '   ', 'declare it in .awm/admission.json.', 'Sensor verdict is not-certified.'],
            ['drops a whitespace-only remedy', 'some-reason', '   ', 'Sensor verdict is not-certified (some-reason).'],
        ])('%s', async (_name, reason, remedy, message) => {
            const report = await admitPlan({ ...base(), sensors: {
                overall: 'not_certified', sensors: [], mode: 'invalid', reason, remedy, projectRoot: '/r', manifestPath: '/r/.awm/sensors.json',
            } as any });

            expect(report.diagnostics[0]).toEqual({ code: 'ADMISSION_SENSORS_BLOCKED', message });
        });

        it('neutralizes every ADMISSION_ token when several are echoed in the reason and the remedy', async () => {
            const report = await admitPlan({ ...base(), sensors: {
                overall: 'not_certified', sensors: [], mode: 'invalid',
                reason: 'admission-config-invalid ADMISSION_BAZ ADMISSION_QUX',
                remedy: 'repair .awm/admission.json: ADMISSION_FOO is not allowed, ADMISSION_BAR neither',
                projectRoot: '/r', manifestPath: '/r/.awm/sensors.json',
            } as any });

            const { code, message } = report.diagnostics[0];
            expect(code).toBe('ADMISSION_SENSORS_BLOCKED');
            for (const token of ['ADMISSION-FOO', 'ADMISSION-BAR', 'ADMISSION-BAZ', 'ADMISSION-QUX']) expect(message).toContain(token);
            expect(`${code} ${message}`.match(/ADMISSION_[A-Z_]+/g)).toEqual(['ADMISSION_SENSORS_BLOCKED']);
        });

        it('keeps the bare verdict for a failing run', async () => {
            const report = await admitPlan({ ...base(), sensors: {
                overall: 'fail', sensors: [], mode: 'project-sensors', reason: 'configured-v3', projectRoot: '/r', manifestPath: '/r/.awm/sensors.json',
            } as any });

            expect(report.diagnostics[0]).toEqual({ code: 'ADMISSION_SENSORS_BLOCKED', message: 'Sensor verdict is fail.' });
        });
    });

    it('admits unattended work only with an exact schema-2 plan binding', async () => {
        const unattended = { ...valid, manifest: { ...valid.manifest, executionMode: 'desatendido' } } as unknown as PlanValidationReport;
        const journal = { ...emptyState('main'), schema: 2 as const, planBinding: { path: 'docs/plan.md', digest: 'a'.repeat(64), schema: 'compact-slices/v1' as const, executionMode: 'desatendido' as const, boundAt: '2026-09-15T00:00:00.000Z' } };
        // #168: the posture is now part of what makes unattended work admissible,
        // so this case declares it; the cases below pin what happens without it.
        const base = { plan: unattended, cwd: process.cwd(), enabledAgents: ['claude-code'] as const, planPath: 'docs/plan.md', controllerAutonomy: 'approval-free' as const };
        const admitted = await admitPlan({ ...base, provider: 'claude-code', journalState: journal });
        expect(admitted).toMatchObject({ state: 'admitted', journal: 'current', executionMode: 'desatendido' });
        const stale = await admitPlan({ ...base, provider: 'claude-code', journalState: { ...journal, planBinding: { ...journal.planBinding, digest: 'b'.repeat(64) } } });
        expect(stale).toMatchObject({ state: 'blocked', journal: 'stale' });
    });

    describe('unattended dispatch needs a controller that can actually act (#168)', () => {
        const unattended = () => ({ ...valid, manifest: { ...valid.manifest, executionMode: 'desatendido' } } as unknown as PlanValidationReport);
        const journal = () => ({ ...emptyState('main'), schema: 2 as const, planBinding: { path: 'docs/plan.md', digest: 'a'.repeat(64), schema: 'compact-slices/v1' as const, executionMode: 'desatendido' as const, boundAt: '2026-09-15T00:00:00.000Z' } });

        it('blocks claude-code when the operator declared no posture', async () => {
            const report = await admitPlan({ plan: unattended(), provider: 'claude-code', cwd: process.cwd(), enabledAgents: ['claude-code'], journalState: journal(), planPath: 'docs/plan.md' });
            expect(report.state).toBe('blocked');
            expect(report.diagnostics[0]).toMatchObject({ code: 'ADMISSION_CONTROLLER_AUTONOMY_REQUIRED' });
            expect(report.capabilityResolution?.capabilities.unattendedController).toBe('unverified');
        });

        it('blocks codex too when no posture was declared', async () => {
            const report = await admitPlan({ plan: unattended(), provider: 'codex', cwd: process.cwd(), enabledAgents: ['codex'], journalState: journal(), planPath: 'docs/plan.md' });
            expect(report.state).toBe('blocked');
            expect(report.diagnostics[0]).toMatchObject({ code: 'ADMISSION_CONTROLLER_AUTONOMY_REQUIRED' });
        });

        it('admits codex on the declaration alone, since AWM cannot verify its posture either way', async () => {
            const report = await admitPlan({ plan: unattended(), provider: 'codex', cwd: process.cwd(), enabledAgents: ['codex'], journalState: journal(), planPath: 'docs/plan.md', controllerAutonomy: 'approval-free' });
            expect(report.state).toBe('admitted');
        });

        it('keeps the original diagnostic for a provider that never had the capability', async () => {
            const report = await admitPlan({ plan: unattended(), provider: 'copilot', cwd: process.cwd(), enabledAgents: ['copilot'], journalState: journal(), planPath: 'docs/plan.md', controllerAutonomy: 'approval-free' });
            expect(report.state).toBe('blocked');
            expect(report.diagnostics[0]).toMatchObject({ code: 'ADMISSION_CAPABILITY_UNVERIFIED' });
        });

        it('admits claude-code once the posture is declared', async () => {
            const report = await admitPlan({ plan: unattended(), provider: 'claude-code', cwd: process.cwd(), enabledAgents: ['claude-code'], journalState: journal(), planPath: 'docs/plan.md', controllerAutonomy: 'approval-free' });
            expect(report.state).toBe('admitted');
            expect(report.capabilityResolution?.outcome).toBe('native');
        });
    });
});

// Un CLI atrasado detenia el ciclo entero: como cada merge a main publica, cualquier
// maquina quedaba bloqueada minutos despues de un release con todo lo demas en verde.
// El gate ahora mide los contratos consumidos (los registries, de donde salen las
// skills y los packs que el plan ejecuta) y reporta el CLI sin bloquear.
describe('admitPlan: el CLI atrasado avisa, los contratos consumidos bloquean', () => {
    const component = (name: string, status: 'current' | 'stale' | 'unverifiable') => ({
        component: name, installed: '1.0.0', latest: status === 'current' ? '1.0.0' : '2.0.0',
        channel: 'stable' as const, source: 'npm', checkedAt: 'x', status, detail: 'd', remedy: 'r',
    });
    const admit = (components: ReturnType<typeof component>[], consumed: string[] = ['registry:baseline']) => admitPlan({
        plan: valid, provider: 'codex', cwd: process.cwd(), enabledAgents: ['codex'],
        requireCurrent: true, provenance: 'proven', consumedRegistryComponents: consumed,
        currentness: { checkedAt: 'x', compatibility: { status: 'not-checked' }, components } as any,
    });

    it('admite con el CLI stale cuando el registry consumido esta current', async () => {
        const report = await admit([component('cli', 'stale'), component('registry:baseline', 'current')]);
        expect(report.state).toBe('admitted');
        expect(report.currentness).toBe('current');
        expect(report.cliCurrentness).toBe('stale');
    });

    it('admite con el CLI inverificable: no haber podido consultar npm no es un defecto del ciclo', async () => {
        const report = await admit([component('cli', 'unverifiable'), component('registry:baseline', 'current')]);
        expect(report.state).toBe('admitted');
        expect(report.cliCurrentness).toBe('unverifiable');
    });

    it('bloquea con un registry consumido stale, y ahi el CLI no lo salva', async () => {
        const report = await admit([component('cli', 'current'), component('registry:baseline', 'stale')]);
        expect(report.state).toBe('blocked');
        expect(report.currentness).toBe('stale');
        expect(report.diagnostics[0].code).toBe('ADMISSION_CURRENTNESS_BLOCKED');
        expect(report.cliCurrentness).toBe('current');
    });

    it('bloquea cuando falta la evidencia de un registry consumido', async () => {
        const report = await admit([component('cli', 'current')]);
        expect(report.state).toBe('blocked');
        expect(report.diagnostics[0].code).toBe('ADMISSION_CURRENTNESS_MISSING_COMPONENT');
    });

    it('reporta el CLI tambien cuando el bloqueo lo produjo otro gate', async () => {
        const report = await admitPlan({
            plan: valid, provider: 'codex', cwd: process.cwd(), enabledAgents: ['codex'],
            requireCurrent: true, provenance: 'proven', consumedRegistryComponents: [],
            currentness: { checkedAt: 'x', compatibility: { status: 'not-checked' }, components: [component('cli', 'stale')] } as any,
            verifySensors: true, sensors: { overall: 'fail', sensors: [] } as any,
        });
        expect(report).toMatchObject({ state: 'blocked', sensors: 'fail', cliCurrentness: 'stale' });
    });
});

describe('registry admission keeps the cause of its sensor request (CAC-05)', () => {
    const plan: PlanValidationReport = {
        state: 'valid', schema: 'compact-slices/v1', planDigest: 'a'.repeat(64),
        manifest: { schema: 'compact-slices/v1', planId: 'cause', requirements: [], sources: [], commands: [], closureCommands: [], slices: [] },
    };

    it('runs read-only as its own request and leaves the observed tree untouched', async () => {
        const repo = makeRequestRepo();
        try {
            await admitRegistryPlan({ plan, provider: 'codex', cwd: repo.root, enabledAgents: ['codex'], verifySensors: true }, { listRegistries: () => [] });

            expect(repo.records()).toMatchObject([{ checkId: 'unit', command: 'admission', result: 'pass', reason: 'unknown-inputs', process: true }]);
            expect(repo.status()).toBe('');
        } finally { repo.cleanup(); }
    });
});

// S9 (CAC-06): after QA the delivery is judged from the seal and what really changed, never by re-running.
describe('frozen delta: delivery after the QA seal', () => {
    let repo: SealedRepo;
    beforeEach(() => { repo = makeSealedRepo(); });
    afterEach(() => { repo.cleanup(); });
    const cycle = (...parts: string[]) => path.join(repo.root, '.awm', 'evidence', 'cycles', repo.runId, ...parts);
    const delivery = () => verifyDelivery(repo.root, repo.runId);

    it('delivers what was sealed, with its QA marker and record still uncommitted', () => {
        expect(delivery()).toEqual({ approved: true, canDeliver: true, level: 'limited', commit: repo.git('rev-parse', 'HEAD'), reasons: [], details: [], launchSensors: false });
        repo.snapshot('docs: QA marker and audit');
        expect(delivery()).toMatchObject({ canDeliver: true, reasons: [] });
    });

    it('keeps the approval when a verdict cache is lost', () => {
        fs.rmSync(cycle('verdicts'), { recursive: true, force: true });

        const afterCacheEviction = delivery();

        expect(afterCacheEviction.approved).toBe(true);
        expect(afterCacheEviction.canDeliver).toBe(true);
    });

    it('stops at a lost or altered seal without launching anything', () => {
        const approval = fs.readFileSync(cycle('approval.json'), 'utf8');
        fs.writeFileSync(cycle('approval.json'), approval.replace('"level":"limited"', '"level":"certified"'));
        const altered = delivery();
        fs.rmSync(cycle('approval.json'));
        const lostSeal = delivery();

        expect(altered).toMatchObject({ approved: false, canDeliver: false, reasons: ['seal-lost'] });
        expect(lostSeal).toMatchObject({ approved: false, canDeliver: false, reasons: ['seal-lost'], launchSensors: false });
    });

    it('stops at a technical change, committed or not, and even when a later commit reverts it', () => {
        repo.put('src/app.ts', 'export const app = 2;\n');
        const withTechnicalDelta = delivery();
        repo.snapshot('fix: after QA');
        repo.put('src/app.ts', 'export const app = 1;\n');
        repo.snapshot('revert: back to the sealed content');

        expect(withTechnicalDelta.canDeliver).toBe(false);
        expect(withTechnicalDelta.approved).toBe(true);
        expect(delivery()).toMatchObject({ canDeliver: false, reasons: ['technical-change'] });
    });

    it('stops when the sealed commit is no longer part of the history', () => {
        repo.git('commit', '-q', '--amend', '-m', 'rewritten');

        expect(delivery().reasons).toContain('history-rewritten');
    });

    it('stops when the declared sensor policy changes after the seal', () => {
        repo.put('.awm/sensors.json', JSON.stringify({ schemaVersion: 3, mode: 'native-gate', reason: 'something else' }));

        expect(delivery()).toMatchObject({ canDeliver: false, reasons: expect.arrayContaining(['sensors-policy-changed']) });
    });
});

// S9 (QA-06): a declared sensor limitation admits protocol v1 work and is never reported as a pass.
describe('bound approval: declared-limited admission', () => {
    const plan: PlanValidationReport = {
        state: 'valid', schema: 'compact-slices/v1', planDigest: 'a'.repeat(64),
        manifest: { schema: 'compact-slices/v1', planId: 'limited', requirements: [], sources: [], commands: [], closureCommands: [], slices: [] },
    };
    const declared = (mode: string) => ({ overall: 'not_certified', sensors: [], mode, reason: `${mode}-declared`, projectRoot: '/r', manifestPath: '/r/.awm/sensors.json' } as any);

    it.each(['opt-out', 'native-gate'])('admits a verified %s declaration as not certified', async (mode) => {
        const base = { plan, provider: 'codex', cwd: process.cwd(), enabledAgents: ['codex'] as const, verifySensors: true, sensors: declared(mode) };

        const report = await admitPlan({ ...base, sensorClosurePolicy: 'declared-limited' });

        expect(report).toMatchObject({ state: 'admitted', sensors: 'not-certified', sensorEvidence: 'declared-limited' });
        expect(sanitizeAdmissionReport(report).sensorEvidence).toBe('declared-limited');
        expect((await admitPlan(base)).state).toBe('blocked');
    });

    it('never applies the limitation to an invalid, missing or failing configuration', async () => {
        for (const sensors of [declared('missing'), declared('invalid'), { ...declared('opt-out'), overall: 'fail' }]) {
            const report = await admitPlan({ plan, provider: 'codex', cwd: process.cwd(), enabledAgents: ['codex'], verifySensors: true, sensors, sensorClosurePolicy: 'declared-limited' });
            expect(report.state).toBe('blocked');
            expect(report.sensorEvidence).toBeUndefined();
        }
    });

    describe('through the registry admission authority', () => {
        let repo: NativeRepo;
        const manifest = { schemaVersion: 3, mode: 'native-gate', reason: 'compiler is the gate' };
        const put = (file: string, content: string) => {
            fs.mkdirSync(path.dirname(path.join(repo.root, file)), { recursive: true });
            fs.writeFileSync(path.join(repo.root, file), content);
        };
        const admit = (planPath?: string) => admitRegistryPlan(
            { plan, provider: 'codex', cwd: repo.root, enabledAgents: ['codex'], verifySensors: true, ...(planPath ? { planPath } : {}) },
            { listRegistries: () => [] },
        );
        afterEach(() => { repo.cleanup(); });

        it('requires a run that negotiated the protocol, or a plan that declares it, and the versioned manifest', async () => {
            repo = makeNativeRepo({ negotiated: true });
            put('.awm/sensors.json', JSON.stringify(manifest));
            expect((await admit()).state).toBe('blocked');   // declared, but not versioned
            repo.git('add', '-f', '.awm/sensors.json');
            repo.git('commit', '-q', '-m', 'chore: declare');
            expect(await admit()).toMatchObject({ state: 'admitted', sensors: 'not-certified', sensorEvidence: 'declared-limited' });

            closeRun(repo.root, repo.runId);
            put('docs/plans/new.md', '# New\n');
            expect((await admit('docs/plans/new.md')).state).toBe('blocked');   // no run, no protocol
            put('docs/plans/new.md', '# New\n\n<!-- AWM:PROTOCOL quality-evidence/v1 -->\n');
            expect(await admit('docs/plans/new.md')).toMatchObject({ state: 'admitted', sensorEvidence: 'declared-limited' });
        });
    });

    it('a run that negotiated nothing keeps the historic gate: the declaration limits nothing', async () => {
        const repo = makeNativeRepo();
        try {
            fs.writeFileSync(path.join(repo.root, '.gitignore'), '');
            fs.mkdirSync(path.join(repo.root, '.awm'), { recursive: true });
            fs.writeFileSync(path.join(repo.root, '.awm', 'sensors.json'), JSON.stringify({ schemaVersion: 3, mode: 'native-gate', reason: 'compiler is the gate' }));
            repo.git('add', '-A');
            repo.git('commit', '-q', '-m', 'chore: declare');

            const report = await admitRegistryPlan({ plan, provider: 'codex', cwd: repo.root, enabledAgents: ['codex'], verifySensors: true }, { listRegistries: () => [] });

            expect(report.state).toBe('blocked');
            expect(report.sensorEvidence).toBeUndefined();
        } finally {
            repo.cleanup();
        }
    });

    it('a mark with no run, seal or protocol changes nothing for admission', async () => {
        const repo = makeAuditRepo();
        try {
            repo.git('checkout', '-q', '-b', 'feat/next');
            fs.mkdirSync(path.join(repo.root, 'docs', 'plans'), { recursive: true });
            fs.writeFileSync(path.join(repo.root, 'docs', 'plans', 'x.md'), '# Plan\n<!-- awm-qa-complete: 2026-12-24 -->\n');
            const launched = jest.fn(async () => ({ sensors: [], overall: 'pass' as const }));
            await admitRegistryPlan(
                { plan, provider: 'codex', cwd: repo.root, enabledAgents: ['codex'], verifySensors: true },
                { listRegistries: () => [], runSensors: launched },
            );
            expect(launched).toHaveBeenCalledTimes(1);
        } finally {
            repo.cleanup();
        }
    });

    describe('after the seal', () => {
        let repo: SealedRepo;
        beforeEach(() => { repo = makeSealedRepo(); });
        afterEach(() => { repo.cleanup(); });
        const admit = async () => {
            const runSensors = jest.fn();
            const report = await admitRegistryPlan(
                { plan, provider: 'codex', cwd: repo.root, enabledAgents: ['codex'], verifySensors: true },
                { listRegistries: () => [], runSensors },
            );
            return { report, spawned: runSensors.mock.calls.length };
        };

        it('admits from the verified seal without launching sensors', async () => {
            expect(await admit()).toMatchObject({ spawned: 0, report: { state: 'admitted', sensors: 'not-certified', sensorEvidence: 'declared-limited' } });
        });

        it('after the close still answers for the sealed plan from the seal, and leaves other work alone', async () => {
            closeRun(repo.root, repo.runId);
            const launched = jest.fn(async () => ({ sensors: [], overall: 'pass' as const }));
            const of = (planPath: string) => admitRegistryPlan(
                { plan, provider: 'codex', cwd: repo.root, enabledAgents: ['codex'], verifySensors: true, planPath },
                { listRegistries: () => [], runSensors: launched },
            );

            expect(await of(SEALED_PLAN)).toMatchObject({ state: 'admitted', sensorEvidence: 'declared-limited' });
            expect(launched).not.toHaveBeenCalled();
            await of('docs/plans/next.md');
            expect(launched).toHaveBeenCalledTimes(1);
        });

        it('blocks a lost seal or a technical delta, still without launching sensors', async () => {
            repo.put('src/app.ts', 'export const app = 2;\n');
            const denied = await admit();
            expect(denied).toMatchObject({ spawned: 0, report: { state: 'blocked', diagnostics: [{ code: 'ADMISSION_SENSORS_BLOCKED' }] } });
            expect(JSON.stringify(denied.report)).toContain('technical-change (src/app.ts)');
            fs.rmSync(path.join(repo.root, '.awm', 'evidence', 'cycles', repo.runId, 'approval.json'));
            expect(await admit()).toMatchObject({ spawned: 0, report: { state: 'blocked' } });
        });

        it('with a journal too, a lost seal does not fall back to launching sensors', async () => {
            initJournal(repo.root, 'main');
            fs.rmSync(path.join(repo.root, '.awm', 'evidence', 'cycles', repo.runId, 'approval.json'));

            expect(await admit()).toMatchObject({ spawned: 0, report: { state: 'blocked' } });
        });
    });
});

// S9 (PEN-02): the path policy is local and strict; capture time is recorded, with no threshold.
describe('offline policy at the seal', () => {
    let repo: NativeRepo;
    const put = (file: string, content: string) => {
        fs.mkdirSync(path.dirname(path.join(repo.root, file)), { recursive: true });
        fs.writeFileSync(path.join(repo.root, file), content);
    };
    const commit = () => { repo.git('add', '-A'); repo.git('commit', '-q', '--allow-empty', '-m', 'candidate'); };
    beforeEach(() => {
        repo = makeNativeRepo();
        put('.awm/sensors.json', JSON.stringify({ schemaVersion: 3, mode: 'opt-out', reason: 'documentation only' }));
        repo.git('add', '-f', '.awm/sensors.json');
        commit();
    });
    afterEach(() => { repo.cleanup(); });

    it.each([
        ['partial', JSON.stringify({ schema: 'awm-workflow/v1', docs: [] })],
        ['unapproved', JSON.stringify({ schema: 'awm-workflow/v1', docs: ['docs/a.md'], retro: [], technical: [], flows: [] })],
        ['unreadable', '{'],
    ])('a %s policy file grants nothing and denies the seal', (_name, content) => {
        put('docs/awm/workflow.json', content);
        commit();
        accreditReviews(repo.root, repo.runId);

        expect(sealCycle(repo.root, repo.runId)).toEqual({ status: 'rejected', reasons: ['policy-invalid'], details: expect.any(Array) });
        expect(writableBy(policyAt(repo.root, 'HEAD'), 'docs')).toEqual([]);
    });

    it('seals with no policy and no remote, and records how long capture took', () => {
        accreditReviews(repo.root, repo.runId);

        const outcome = sealCycle(repo.root, repo.runId);

        expect(outcome).toMatchObject({ status: 'sealed', approval: { policyDigest: null } });
        if (outcome.status === 'sealed') expect(Number.isSafeInteger(outcome.approval.captureMs)).toBe(true);
    });
});

// S11 (VAL-06, design 7): the run pins the CLI and registry pair that negotiated the protocol; nothing falls back.
describe('quality-evidence/v1 negotiation and reversion', () => {
    const plan: PlanValidationReport = {
        state: 'valid', schema: 'compact-slices/v1', planDigest: 'a'.repeat(64),
        manifest: { schema: 'compact-slices/v1', planId: 'pair', requirements: [], sources: [], commands: [], closureCommands: [] , slices: [] },
    };
    const owner = (repo: NativeRepo) => path.join(commonCycleDir(repo.root, repo.runId), 'owner.json');
    const pinned = (repo: NativeRepo) => JSON.parse(fs.readFileSync(owner(repo), 'utf8')).pair;
    const admit = async (repo: NativeRepo) => {
        const runSensors = jest.fn(async () => ({ sensors: [], overall: 'pass' as const }));
        const report = await admitRegistryPlan({ plan, provider: 'codex', cwd: repo.root, enabledAgents: ['codex'], verifySensors: true }, { runSensors });
        return { report, launched: runSensors.mock.calls.length };
    };

    it('pins the CLI version and the registry commit when the registry declares the protocol', () => {
        const repo = makeNativeRepo({ negotiated: true });
        try {
            expect(pinned(repo)).toEqual({ protocol: PROTOCOL, cli: require('../../../package.json').version, registry: { name: 'baseline', commit: repo.registry!.head() } });
        } finally { repo.cleanup(); }
    });

    it.each([
        ['no registry at all', undefined],
        ['a registry that declares nothing', {}],
        ['a registry that declares another protocol', { protocols: ['quality-evidence/v9'] }],
    ])('with %s the run stays on the historic flow and cannot seal', async (_name, manifest) => {
        const audit = makeAuditRepo();
        try {
            if (manifest !== undefined) installRegistry(audit, manifest);
            const opened = openCycle(audit.root);
            expect(opened.protocol).toBeNull();
            bindRun(audit.root, opened.runId, audit.root);
            accreditReviews(audit.root, opened.runId);

            const sealed = runCli(['cycle', 'seal', '--run', opened.runId], audit.root);

            expect({ status: sealed.status, reasons: JSON.parse(sealed.stdout).reasons }).toEqual({ status: 1, reasons: ['protocol-not-negotiated'] });
            expect(JSON.parse(sealed.stdout).details[0].next).toContain('awm cycle open');
            expect(fs.existsSync(path.join(audit.root, '.awm', 'evidence', 'cycles', opened.runId, 'approval.json'))).toBe(false);
        } finally { audit.cleanup(); }
    });

    it('refuses to open against a registry whose declaration cannot be read, naming it and the field', () => {
        const audit = makeAuditRepo();
        try {
            installRegistry(audit, { protocols: PROTOCOL });

            const opened = runCli(['cycle', 'open', '--flow', 'development-process'], audit.root);

            expect(opened.status).toBe(1);
            expect(opened.stderr).toMatch(/incompatible-pair: .*baseline.*"protocols" must be an array of strings/);
        } finally { audit.cleanup(); }
    });

    it('refuses to open against a registry that needs a newer CLI, naming it', () => {
        const audit = makeAuditRepo();
        try {
            installRegistry(audit, { protocols: [PROTOCOL], minCliVersion: '999.0.0' });

            const opened = runCli(['cycle', 'open', '--flow', 'development-process'], audit.root);

            expect(opened.status).toBe(1);
            expect(opened.stderr).toMatch(/incompatible-pair: .*baseline.*999\.0\.0/);
        } finally { audit.cleanup(); }
    });

    const reversions: Array<[string, (repo: NativeRepo & { registry?: InstalledRegistry }) => () => void]> = [
        ['registry commit', (repo) => {
            const before = repo.registry!.head();
            repo.registry!.publish({ protocols: [PROTOCOL], note: 'updated' });
            return () => repo.registry!.restore(before);
        }],
        ['registry capability', (repo) => {
            const before = repo.registry!.head();
            repo.registry!.publish({});
            return () => repo.registry!.restore(before);
        }],
        ['removed registry', (repo) => {
            repo.registry!.remove();
            return () => fs.renameSync(`${repo.registry!.dir}.gone`, repo.registry!.dir);
        }],
        ['CLI version', (repo) => {
            const before = fs.readFileSync(owner(repo), 'utf8');
            const changed = JSON.parse(before);
            changed.pair.cli = '0.0.1';
            fs.writeFileSync(owner(repo), JSON.stringify(changed));
            return () => fs.writeFileSync(owner(repo), before);
        }],
    ];

    it.each(reversions)('a reverted %s suspends the sealed cycle without dispatch or sensors, and the same run resumes', async (_name, revert) => {
        const repo = makeSealedRepo({ negotiated: true });
        try {
            expect((await admit(repo)).report.state).toBe('admitted');
            const restore = revert(repo);

            const suspended = await admit(repo);
            const delivery = verifyDelivery(repo.root, repo.runId);

            expect(suspended).toMatchObject({ launched: 0, report: { state: 'blocked', diagnostics: [{ code: 'ADMISSION_PROTOCOL_PAIR_MISMATCH' }] } });
            expect(delivery).toMatchObject({ approved: true, canDeliver: false, reasons: ['protocol-pair-mismatch'] });
            expect(delivery.details[0].next).toContain('same run');
            expect(fs.existsSync(path.join(repo.root, '.awm', 'evidence', 'cycles', repo.runId, 'approval.json'))).toBe(true);
            for (const verb of [['resume'], ['reopen'], ['reserve', '--provider', 'codex', '--session', 's', '--kind', 'implementation', '--scope', 'S1']]) {
                const refused = runCli(['cycle', verb[0], '--run', repo.runId, ...verb.slice(1)], repo.root);
                expect(refused.status).toBe(1);
                expect(refused.stderr).toContain('incompatible-pair');
            }

            restore();

            expect((await admit(repo)).report.state).toBe('admitted');
            expect(verifyDelivery(repo.root, repo.runId)).toMatchObject({ canDeliver: true });
            expect(runCli(['cycle', 'resume', '--run', repo.runId], repo.root).status).toBe(0);
        } finally { repo.cleanup(); }
    });

    // Design 7 gates resume, dispatch and empirical admission. What a person or the edit hook asks for is not the cycle.
    it('a suspended unsealed run leaves explicit sensors and the edit hook running', () => {
        const repo = makeNativeRepo({ negotiated: true });
        const counter = path.join(repo.home, 'sensor-launches');
        try {
            fs.mkdirSync(path.join(repo.root, '.awm'), { recursive: true });
            fs.writeFileSync(path.join(repo.root, '.awm', 'sensors.json'), JSON.stringify({ schemaVersion: 3, mode: 'project-sensors', sensors: { unit: {
                source: 'project', enabled: true, fast: true, formatter: 'exit-code',
                command: { executable: 'node', resolution: 'path', args: ['-e', `require('fs').appendFileSync(${JSON.stringify(counter)}, 'x')`] },
            } } }));
            repo.registry!.publish({ protocols: [PROTOCOL], note: 'updated' });

            for (const args of [['sensors', 'hook-fast'], ['sensors', 'run']]) runCli(args, repo.root);

            expect(fs.readFileSync(counter, 'utf8')).toHaveLength(2);
        } finally { repo.cleanup(); }
    });

    it('suspends an unsealed run too, with or without a journal, before any sensor runs', async () => {
        const repo = makeNativeRepo({ negotiated: true });
        try {
            repo.registry!.publish({ protocols: [PROTOCOL], note: 'updated' });
            const without = await admit(repo);
            initJournal(repo.root, 'main');
            const withJournal = await admit(repo);

            for (const outcome of [without, withJournal]) {
                expect(outcome).toMatchObject({ launched: 0, report: { state: 'blocked', diagnostics: [{ code: 'ADMISSION_PROTOCOL_PAIR_MISMATCH' }] } });
            }
        } finally { repo.cleanup(); }
    });
});
