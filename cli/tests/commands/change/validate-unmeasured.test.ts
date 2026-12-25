import fs from 'fs';
import path from 'path';
import { cloneRepo, makeRepo, type TestRepo } from '../../core/changes/helpers';
import { runChangeNew, runChangeValidate, type ValidateOpts } from '../../../src/commands/change';
import { computeReceiptDigest, writeReceipt, type SensorReceiptMeasurement, type SensorReceiptV2 } from '../../../src/core/changes/receipt';
import { PENDING_MARKER } from '../../../src/core/changes/types';
import type { CommandResult } from '../../../src/core/command-result';
import * as gitModule from '../../../src/core/changes/git';
import * as bindingModule from '../../../src/core/audit/binding';
import { finishClose } from '../../../src/core/evidence/finish';
import { sealCycle } from '../../../src/core/evidence/approval';
import { bytesDigest } from '../../../src/core/evidence/write-policy';
import { accreditReviews, applyCli, cycleCli, makeNativeRepo, makeSealedRepo, type SealedRepo } from '../../helpers/native-fixture';
import { auditLines, commonCycleDir } from '../../helpers/audit-fixture';
import { verifyDelivery } from '../../../src/core/evidence/delivery';
import { readApproval } from '../../../src/core/evidence/approval-record';
import { appendRunEvents } from '../../../src/core/audit/binding';
import { operationOf } from '../../../src/core/audit/events';
import * as auditRead from '../../../src/core/audit/read';
import { AuditError } from '../../../src/core/audit/schema';

const REAL_CHANGES_DIR = path.resolve(__dirname, '..', '..', '..', '..', 'docs', 'changes');
const listReal = (): string[] | null => { try { return fs.readdirSync(REAL_CHANGES_DIR).sort(); } catch { return null; } };
const realBefore = listReal();
afterEach(() => expect(listReal()).toEqual(realBefore));

interface Diag { code: string; message: string; field?: string }
interface Rec { path: string; state: string; diagnostics: Diag[] }
interface Report { state: string; records: Rec[] }

let repo: TestRepo;
let template: TestRepo;
const now = () => new Date('2026-10-17T12:00:00.000Z');
const REL = 'docs/changes/2026-10-17-rec.md';
const abs = (rel: string) => path.join(repo.root, ...rel.split('/'));

beforeAll(() => {
    template = makeRepo();
    template.git('checkout', '-q', '-b', 'feat/x');
    // Track sensors.json / baseline for RF-4.5 always-measured late-path cases (default makeRepo ignores `.awm/`).
    template.commit({
        '.gitignore': 'node_modules\n.awm/sensors/runs\n.awm/journal\n.awm/ledger\n.awm/evidence\n',
        'cli/src/a.ts': '1',
        'cli/package.json': '{"name":"cli"}',
        'cli/package-lock.json': '{"lockfileVersion":3}',
        '.awm/sensors.json': '{"schemaVersion":2,"pack":"js-ts","sensors":{}}',
        '.awm/sensors.baseline.json': '{}',
        'README.md': '# root\n',
    }, 'feat(changes): a');
});
afterAll(() => template.cleanup());
beforeEach(() => { repo = cloneRepo(template); });
afterEach(() => { jest.restoreAllMocks(); repo.cleanup(); });

const DIGEST = `sha256:${'a'.repeat(64)}`;
const FINGERPRINT = `sha256:${'b'.repeat(64)}`;

function measurement(overrides: Partial<SensorReceiptMeasurement> = {}): SensorReceiptMeasurement {
    return {
        inputs: ['src/**/*.ts'],
        packageRootRel: 'cli',
        inputDigest: DIGEST,
        sensorFingerprint: FINGERPRINT,
        measuredPaths: ['cli/src/a.ts', '.awm/sensors.json', 'cli/package.json', 'cli/package-lock.json'],
        ...overrides,
    };
}

/** A schema-2 receipt as an earlier CLI wrote it, measurements and all. */
function writeSchema2Receipt(args: {
    sensors: string[];
    measurements?: Record<string, SensorReceiptMeasurement>;
}): void {
    const body: Omit<SensorReceiptV2, 'digest'> = {
        schema: 2,
        commit: repo.git('rev-parse', 'HEAD'),
        ranAt: '2026-10-17T11:00:00.000Z',
        cliVersion: '9.21.0',
        overall: 'pass',
        sensors: Object.fromEntries(args.sensors.map((name) => [name, 'pass' as const])),
        measurements: Object.fromEntries(Object.entries(args.measurements ?? {}).map(([name, m]) => [name, { ...m, measuredPaths: [...m.measuredPaths].sort() }])),
        alwaysMeasuredPaths: ['.awm/sensors.baseline.json', '.awm/sensors.json', 'cli/package-lock.json', 'cli/package.json'],
    };
    writeReceipt(repo.root, { ...body, digest: computeReceiptDigest(body) });
}

function commitRecord(slug = 'rec', receipt: () => void = () => writeSchema2Receipt({
    sensors: ['lint', 'typecheck'],
    measurements: { lint: measurement(), typecheck: measurement({ inputs: ['src/**/*.ts'] }) },
})): string {
    receipt();
    expect(runChangeNew(repo.root, slug, {}, { now }).code).toBe(0);
    const rel = `docs/changes/2026-10-17-${slug}.md`;
    fs.writeFileSync(abs(rel), fs.readFileSync(abs(rel), 'utf8').split(PENDING_MARKER).join('filled'));
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', `docs(changes): ${slug}`);
    return rel;
}

const run = (target: string | undefined = undefined, opts: ValidateOpts = {}): CommandResult =>
    runChangeValidate(repo.root, target, { json: true, ...opts });
const report = (r: CommandResult): Report => JSON.parse(r.stdout) as Report;
const diagsOf = (r: CommandResult, index = 0): Diag[] => report(r).records[index].diagnostics;
const codesOf = (r: CommandResult, index = 0): string[] => diagsOf(r, index).map((d) => d.code);
function diag(r: CommandResult, code: string, field: string | undefined): Diag {
    const found = diagsOf(r).filter((d) => d.code === code);
    expect(found).toHaveLength(1);
    expect(found[0].field).toBe(field);
    return found[0];
}

describe('VAL-05 late paths under a schema-2 receipt from an earlier CLI', () => {
    test('README-only after verify fails even when every sensor had authored inputs', () => {
        commitRecord();
        expect(report(run()).state).toBe('valid');
        repo.commit({ 'README.md': '# docs only\n' }, 'docs: readme');
        expect(diag(run(), 'code-changed-after-verification', undefined).message).toContain('README.md');
    });

    test('RF-4.6: a sensor without a measurement changes nothing: README fails', () => {
        commitRecord('rec', () => writeSchema2Receipt({
            sensors: ['lint', 'test'],
            measurements: { lint: measurement() }, // test has no measurement / no authored inputs
        }));
        repo.commit({ 'README.md': '# docs only\n' }, 'docs: readme');
        expect(codesOf(run())).toContain('code-changed-after-verification');
        expect(diag(run(), 'code-changed-after-verification', undefined).message).toContain('README.md');
    });

    test('a measured path changed late fails', () => {
        commitRecord();
        repo.commit({ 'cli/src/a.ts': '2' }, 'fix: measured');
        expect(codesOf(run())).toContain('code-changed-after-verification');
        expect(diag(run(), 'code-changed-after-verification', undefined).message).toContain('cli/src/a.ts');
    });

    test('a new source file after verify fails', () => {
        commitRecord('rec', () => writeSchema2Receipt({
            sensors: ['lint'],
            measurements: {
                lint: measurement({
                    inputs: ['src/**/*.ts'],
                    packageRootRel: 'cli',
                    measuredPaths: ['cli/src/a.ts', '.awm/sensors.json', 'cli/package.json', 'cli/package-lock.json'],
                }),
            },
        }));
        repo.commit({ 'cli/src/brand-new.ts': 'export const x = 1;\n' }, 'feat: new matching source');
        expect(codesOf(run())).toContain('code-changed-after-verification');
        expect(diag(run(), 'code-changed-after-verification', undefined).message).toContain('cli/src/brand-new.ts');
    });

    test('sensors.json changed late fails', () => {
        commitRecord();
        repo.commit({ '.awm/sensors.json': '{"schemaVersion":2,"pack":"js-ts","sensors":{"lint":{"enabled":false}}}' }, 'chore: sensors');
        expect(codesOf(run())).toContain('code-changed-after-verification');
        expect(diag(run(), 'code-changed-after-verification', undefined).message).toContain('.awm/sensors.json');
    });

    test('a lockfile changed late fails', () => {
        commitRecord();
        repo.commit({ 'cli/package-lock.json': '{"lockfileVersion":3,"x":1}' }, 'chore: lock');
        expect(codesOf(run())).toContain('code-changed-after-verification');
        expect(diag(run(), 'code-changed-after-verification', undefined).message).toContain('cli/package-lock.json');
    });

    test('the baseline changed late fails', () => {
        commitRecord();
        repo.commit({ '.awm/sensors.baseline.json': '{"lint":[]}' }, 'chore: baseline');
        expect(codesOf(run())).toContain('code-changed-after-verification');
        expect(diag(run(), 'code-changed-after-verification', undefined).message).toContain('.awm/sensors.baseline.json');
    });

    test('RF-4.8: monorepo packageRoot paths compare as repo-root POSIX', () => {
        commitRecord('rec', () => writeSchema2Receipt({
            sensors: ['lint'],
            measurements: {
                lint: measurement({
                    inputs: ['src/**/*.ts'],
                    measuredPaths: ['cli/src/a.ts', '.awm/sensors.json', 'cli/package.json', 'cli/package-lock.json'],
                }),
            },
        }));
        repo.commit({ 'cli/src/a.ts': 'changed' }, 'fix: under packageRoot');
        const d = diag(run(), 'code-changed-after-verification', undefined);
        expect(d.message).toContain('cli/src/a.ts');
        expect(d.message).not.toMatch(/(^|[^/])src\/a\.ts/);
    });

    test('schema 1 receipts keep strict late rules (only docs/changes carved out)', () => {
        const head = repo.git('rev-parse', 'HEAD');
        const body = {
            schema: 1 as const,
            commit: head,
            ranAt: '2026-10-17T11:00:00.000Z',
            cliVersion: '9.20.0',
            overall: 'pass' as const,
            sensors: { lint: 'pass' as const },
        };
        writeReceipt(repo.root, { ...body, digest: computeReceiptDigest(body) });
        expect(runChangeNew(repo.root, 'rec', {}, { now }).code).toBe(0);
        fs.writeFileSync(abs(REL), fs.readFileSync(abs(REL), 'utf8').split(PENDING_MARKER).join('filled'));
        repo.git('add', '-A');
        repo.git('commit', '-q', '-m', 'docs(changes): rec');
        repo.commit({ 'README.md': '# docs\n' }, 'docs: readme');
        expect(codesOf(run())).toContain('code-changed-after-verification');
    });

    test('RF-E.2: git failure listing late files is git-failed (fail closed)', () => {
        commitRecord();
        const verified = repo.git('rev-parse', 'HEAD~1');
        const real = gitModule.changedFiles;
        jest.spyOn(gitModule, 'changedFiles').mockImplementation((root, from, to) => (from === verified ? null : real(root, from, to)));
        const r = run();
        expect(r.code).toBe(2);
        expect(diag(r, 'git-failed', undefined).message).toContain('git could not list the files changed since');
    });
});

describe('RF-4.7 change new remedy honesty', () => {
    test('missing HEAD receipt remedy names full-gate sensors run and promises no reuse', () => {
        const r = runChangeNew(repo.root, 'rec', {}, { now });
        expect(r.code).toBe(2);
        expect(r.stderr).toMatch(/^receipt-missing: /);
        expect(r.stderr).toMatch(/full-gate awm sensors run/);
        expect(r.stderr.toLowerCase()).not.toMatch(/cache|reuse/);
    });
});

// S11 (VAL-06, PRO-01): every route closes on the sealed version, with what it can honestly claim.
describe('cycle finish --phase close on every route', () => {
    let cycle: SealedRepo;
    afterEach(() => { jest.restoreAllMocks(); cycle.cleanup(); });
    const make = (options: Parameters<typeof makeSealedRepo>[0] = {}): SealedRepo => (cycle = makeSealedRepo({ negotiated: true, branch: 'feat/x', ...options }));
    const close = (...args: string[]) => cycleCli(cycle, 'finish', '--phase', 'close', ...args);
    const closes = () => auditLines(cycle.root, cycle.runId).filter((event) => event.type === 'run.close');
    const guide = () => fs.readFileSync(path.join(cycle.root, 'docs', 'guide.md'), 'utf8');

    const record = () => `docs/awm/audit/${cycle.runId}.jsonl`;
    const commitRecord = () => { cycle.git('add', '-f', '--', record()); cycle.git('commit', '-q', '-m', 'chore: run record'); };

    test('repeating the closure of a limited run checks that HEAD holds the whole record and nothing else moved', () => {
        make();
        const first = close();
        expect(first.body.next).toContain(`awm cycle finish --run ${cycle.runId} --phase close`);

        const uncommitted = close();
        expect(uncommitted.status).toBe(1);
        expect(uncommitted.body).toMatchObject({ status: 'rejected', reasons: ['audit-uncommitted'], details: [{ paths: [record()] }] });
        expect(uncommitted.body.details[0].next).toContain(`git add -f -- ${record()}`);

        commitRecord();
        expect(close().body).toMatchObject({ status: 'applied', level: 'limited', overall: 'not_certified' });

        cycle.put('src/app.ts', 'export const app = 4;\n');
        cycle.git('commit', '-q', '-m', 'feat: later', '--', 'src/app.ts');
        const moved = close();
        expect(moved.body).toMatchObject({ status: 'rejected', reasons: ['technical-change'], details: [{ paths: ['src/app.ts'] }] });
        expect(closes()).toHaveLength(1);
    });

    test('a closed run keeps delivering after the CLI or the registry is updated', () => {
        make({ certified: true });
        expect(close().status).toBe(0);
        commitRecord();

        cycle.registry!.publish({ protocols: ['quality-evidence/v1'], minCliVersion: '1.0.0' });
        const owner = path.join(commonCycleDir(cycle.root, cycle.runId), 'owner.json');
        const changed = JSON.parse(fs.readFileSync(owner, 'utf8'));
        changed.pair.cli = '0.0.1';
        fs.writeFileSync(owner, JSON.stringify(changed));

        expect(verifyDelivery(cycle.root, cycle.runId, { committed: true })).toMatchObject({ canDeliver: true, reasons: [] });
        expect(close().body).toMatchObject({ status: 'applied' });
    });

    test('retrying a cut closure with another delivery decision adds nothing and warns of nothing', () => {
        make({ certified: true });
        // The cut: the closing event was appended and the run never got closed.
        appendRunEvents(cycle.root, cycle.runId, 'cli', [{
            type: 'run.close', operationId: operationOf('cycle-close', readApproval(cycle.root, cycle.runId)!.digest), data: { decision: 'merged' },
        }]);

        const retried = close('--delivery', 'kept');

        expect(retried.body).toMatchObject({ status: 'applied', warnings: [] });
        expect(closes()).toHaveLength(1);
    });

    test.each([['before', false], ['after', true]])('a record that cannot be read %s it is committed says so, not that lines are lost', (_when, committed) => {
        make({ certified: true });
        expect(close().status).toBe(0);
        if (committed) commitRecord();
        const busy = () => { throw new AuditError('busy', 'cycle lock is held; retry'); };
        jest.spyOn(auditRead, 'auditCopy').mockImplementation(busy);
        jest.spyOn(auditRead, 'writtenContent').mockImplementation(busy);

        const delivery = verifyDelivery(cycle.root, cycle.runId, { committed: true });

        expect(delivery.reasons).toEqual(['audit-unreadable']);
        expect(delivery.details[0]).toMatchObject({ paths: [record()] });
        expect(delivery.details[0].next).toContain('cycle lock is held; retry');
        expect(delivery.details[0].next).not.toContain('awm cycle open');
    });

    test('a lost seal of a closed run is answered with a new run, which works, and not with a reopening', () => {
        make();
        expect(close().status).toBe(0);
        fs.rmSync(path.join(cycle.root, '.awm', 'evidence', 'cycles', cycle.runId, 'approval.json'));

        const delivery = verifyDelivery(cycle.root, cycle.runId);

        expect(delivery.reasons).toEqual(['seal-lost']);
        expect(delivery.details[0].next).toContain('awm cycle open');
        expect(delivery.details[0].next).not.toContain('cycle reopen');
    });

    test.each(['opt-out', 'native-gate'])('a %s project closes as not_certified', (mode) => {
        make({ files: { '.awm/sensors.json': JSON.stringify({ schemaVersion: 3, mode, reason: 'declared' }) } });

        const closure = close();

        expect(closure.body).toMatchObject({ status: 'applied', phase: 'closed', level: 'limited', overall: 'not_certified' });
        expect(closure.body.next).toContain('not_certified');
        expect(fs.existsSync(path.join(cycle.root, 'docs', 'changes'))).toBe(false);
        expect(cycle.spawned()).toBe(0);
    });

    test.each([['pull-request'], ['merged'], ['kept']])('records the chosen delivery: %s', (delivery) => {
        make();

        expect(close('--delivery', delivery).status).toBe(0);

        expect(closes()).toEqual([expect.objectContaining({ data: { decision: delivery } })]);
    });

    test('refuses a delivery it does not know, and repeating the closure adds nothing', () => {
        make();
        const unknown = close('--delivery', 'shipped');
        expect(unknown.status).toBe(1);
        expect(unknown.stderr).toContain('pull-request');

        expect(close().body).toMatchObject({ status: 'applied' });
        commitRecord();
        expect(close('--delivery', 'merged').body).toMatchObject({ status: 'applied', phase: 'closed', warnings: [] });
        expect(closes()).toEqual([expect.objectContaining({ data: { decision: 'unknown' } })]);
    });

    test('closes with a warning when the last event cannot be written, and keeps what the record had', () => {
        make();
        const before = auditLines(cycle.root, cycle.runId);
        jest.spyOn(bindingModule, 'appendRunEvents').mockImplementation(() => { throw new Error('disk full'); });

        const closure = finishClose(cycle.root, cycle.runId);

        expect(closure).toMatchObject({ status: 'applied', warnings: ['audit-unavailable'] });
        expect(auditLines(cycle.root, cycle.runId)).toEqual(before);
    });

    test.each([
        ['a technical change', 'technical-change', () => cycle.put('src/app.ts', 'export const app = 3;\n')],
        ['a rewritten history', 'history-rewritten', () => { cycle.git('commit', '-q', '--amend', '--allow-empty', '-m', 'feat: rewritten'); }],
        ['a changed registry', 'protocol-pair-mismatch', () => { cycle.registry!.publish({ protocols: ['quality-evidence/v1'], minCliVersion: '1.0.0' }); }],
    ])('does not close over %s', (_name, reason, spoil) => {
        make();
        spoil();

        const refused = close();

        expect(refused.status).toBe(1);
        expect(refused.body).toMatchObject({ status: 'rejected', reasons: expect.arrayContaining([reason]) });
        expect(closes()).toEqual([]);
    });

    test('after the closure nothing else is written, and the next step is a new run', () => {
        make();
        const before = guide();
        expect(close().status).toBe(0);

        const patch = applyCli(cycle, 'docs', { path: 'docs/guide.md', priorDigest: bytesDigest(Buffer.from(before)), content: `${before}more\n` });
        const docs = cycleCli(cycle, 'finish', '--phase', 'docs');
        const retro = cycleCli(cycle, 'finish', '--phase', 'retro');

        for (const refused of [patch, docs, retro]) {
            expect(refused.status).toBe(1);
            expect(refused.body).toMatchObject({ status: 'rejected', reasons: ['cycle-closed'] });
            expect(refused.body.details[0].next).toContain('awm cycle open');
        }
        expect(guide()).toBe(before);
        expect(cycleCli(cycle, 'reopen').status).toBe(1);
    });

    test('a run without a plan finishes its documentation and closes without a mark', () => {
        cycle = makeNativeRepo({ negotiated: true, branch: 'feat/x' }) as unknown as SealedRepo;
        fs.mkdirSync(path.join(cycle.root, '.awm'), { recursive: true });
        fs.writeFileSync(path.join(cycle.root, '.awm', 'sensors.json'), JSON.stringify({ schemaVersion: 3, mode: 'opt-out', reason: 'declared' }));
        cycle.git('add', '-f', '.awm/sensors.json');
        cycle.git('commit', '-q', '-m', 'chore: declare');
        accreditReviews(cycle.root, cycle.runId);
        expect(sealCycle(cycle.root, cycle.runId)).toMatchObject({ status: 'sealed' });

        expect(cycleCli(cycle, 'finish', '--phase', 'docs').body).toEqual({ status: 'applied', path: null });
        expect(close().body).toMatchObject({ status: 'applied' });
        expect(auditLines(cycle.root, cycle.runId)).toContainEqual(expect.objectContaining({ type: 'phase.end', phase: 'docs' }));
    });
});
