import fs from 'fs';
import path from 'path';
import { cloneRepo, makeRepo, type TestRepo } from '../../core/changes/helpers';
import { runChangeNew, runChangeValidate, type ValidateOpts } from '../../../src/commands/change';
import { computeReceiptDigest, writeReceipt, type SensorReceiptMeasurement, type SensorReceiptV2 } from '../../../src/core/changes/receipt';
import { PENDING_MARKER } from '../../../src/core/changes/types';
import type { CommandResult } from '../../../src/core/command-result';
import * as gitModule from '../../../src/core/changes/git';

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
