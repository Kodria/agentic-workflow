// No sensor result is ever reused (CAC-01, amendment 24-12-2026). There is no result cache: every
// request runs its control and declares, through the one rule in core/evidence/eligibility, why.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { Command } from 'commander';
import { fingerprint as findingFingerprint } from '../../../src/commands/sensors/baseline';
import { applyBaseline, interpretResult } from '../../../src/commands/sensors/result';
import { decideReuse, type ReuseSubject } from '../../../src/core/evidence/eligibility';

const mockRunStructuredCommand = jest.fn();
const mockRunCommand = jest.fn();
jest.mock('../../../src/commands/sensors/exec', () => ({
    runCommand: (...args: unknown[]) => mockRunCommand(...args),
    runStructuredCommand: (...args: unknown[]) => mockRunStructuredCommand(...args),
}));

const { ok, exited, timedOut, spawnFailed } = require('./exec-fixtures');

const NOT_ENUMERABLE = { reusable: false, reason: 'unknown-inputs', detail: 'inputs-not-enumerable' };
const NO_CONTRACT = { reusable: false, reason: 'unknown-inputs', detail: 'no-input-contract' };
const DEFERRED = { reusable: false, reason: 'deferred' };

const finding = JSON.stringify([{
    filePath: 'src/a.ts',
    messages: [{ line: 1, column: 1, message: 'no-x', ruleId: 'no-x', severity: 2 }],
}]);

function git(cwd: string, args: string[]): string {
    return execFileSync('git', ['-c', 'user.email=t@t.t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], {
        cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
}

describe('never reused (CAC-01, VAL-05)', () => {
    const version = '10.0.0';
    const ENV_KEYS = ['HOME', 'AWM_HOME'] as const;
    const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
    let project: string;
    let home: string;

    const packFile = () => path.join(home, '.awm', 'registries', 'baseline', 'sensor-packs', 'js-ts', 'pack.json');
    const manifestFile = () => path.join(project, '.awm', 'sensors.json');
    const runsDir = () => path.join(project, '.awm', 'sensors', 'runs');
    const listRuns = () => (fs.existsSync(runsDir()) ? fs.readdirSync(runsDir()).sort() : []);
    const editManifest = (edit: (manifest: any) => void) => {
        const manifest = JSON.parse(fs.readFileSync(manifestFile(), 'utf8'));
        edit(manifest);
        fs.writeFileSync(manifestFile(), JSON.stringify(manifest));
    };
    const load = () => require('../../../src/commands/sensors/run');
    const run = async (opts: Record<string, unknown> = {}) => load().runSensors({ cwd: project, ...opts });
    const byName = (output: { sensors: Array<{ name: string }> }) =>
        Object.fromEntries(output.sensors.map((s) => [s.name, s])) as Record<string, any>;
    /** Real sensor executions of one executable; compatibility `--version` probes do not count. */
    const spawns = (executable: string) => mockRunStructuredCommand.mock.calls.filter(([command]) =>
        command.executable === executable && !(command.args.length === 1 && command.args[0] === '--version')).length;

    beforeEach(() => {
        jest.resetModules();
        mockRunStructuredCommand.mockReset().mockResolvedValue(ok());
        mockRunCommand.mockReset().mockResolvedValue(ok());
        for (const key of ENV_KEYS) saved[key] = process.env[key];
        project = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-never-reused-'));
        home = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-never-reused-home-'));
        process.env.HOME = home;
        process.env.AWM_HOME = path.join(home, '.awm');
        const registry = path.dirname(packFile());
        fs.mkdirSync(registry, { recursive: true });
        fs.writeFileSync(path.join(registry, 'eslint.config.awm.mjs'), 'export default []');
        fs.writeFileSync(path.join(process.env.AWM_HOME, 'registries.json'), JSON.stringify([{ name: 'baseline', remote: 'https://example.test/baseline.git' }]));
        fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ scripts: { lint: 'eslint .' }, devDependencies: { eslint: '^10.0.0' } }));
        fs.mkdirSync(path.join(project, 'node_modules', 'eslint'), { recursive: true });
        fs.writeFileSync(path.join(project, 'node_modules', 'eslint', 'package.json'), JSON.stringify({ version }));
        fs.mkdirSync(path.join(project, 'src'), { recursive: true });
        fs.writeFileSync(path.join(project, 'src', 'a.ts'), 'export const a = 1;\n');
        const variant = (id: string, executable: string, extra: Record<string, unknown>) => ({
            id, priority: 1, certifiedRange: '>=10 <11',
            requirements: { tool: 'eslint', toolRange: '>=10 <11', runtime: 'node', runtimeRange: '>=0' },
            assets: ['eslint.config.awm.mjs'], formatter: 'eslint-llm',
            probe: { kind: 'package-script-present', script: 'lint' },
            command: { executable, resolution: 'node-modules-bin', args: ['.'] },
            ...extra,
        });
        const detector = (sensor: string) => ({ description: sensor, detectors: [{ sensor }], remedy: { summary: 'fix', command: 'awm sensors init' } });
        fs.writeFileSync(packFile(), JSON.stringify({
            schemaVersion: 2, name: 'js-ts', description: 'fixture', detects: ['package.json'],
            coverage: { schemaVersion: 1, classes: { lint: detector('lint'), loose: detector('loose') } },
            sensors: {
                lint: { fast: true, applicability: { allFiles: ['package.json'] }, variants: [variant('eslint-10', 'live-eslint', { inputs: ['src/**/*.ts'] })] },
                loose: { fast: true, applicability: { allFiles: ['package.json'] }, variants: [variant('loose-1', 'live-loose', {})] },
            },
        }));
        const entry = (variantId: string, extra: Record<string, unknown> = {}) => ({
            enabled: true, fast: true, variantId,
            command: { executable: 'stale', resolution: 'node-modules-bin', args: ['.'] },
            assets: ['eslint.config.awm.mjs'],
            initializedCompatibility: {
                state: 'certified', reason: 'range-and-probe', variantId,
                toolVersion: version, runtimeVersion: process.versions.node, certifiedRange: '>=10 <11', evidence: [],
            },
            ...extra,
        });
        fs.mkdirSync(path.join(project, '.awm'), { recursive: true });
        fs.writeFileSync(manifestFile(), JSON.stringify({
            schemaVersion: 2, pack: 'js-ts', registryRoot: path.join(home, '.awm', 'registries', 'baseline'),
            sensors: { lint: entry('eslint-10', { inputs: ['src/**/*.ts'] }), loose: entry('loose-1') },
        }));
        git(project, ['init', '-q', '-b', 'main']);
        git(project, ['add', '-A']);
        git(project, ['commit', '-qm', 'init']);
    });

    afterEach(() => {
        for (const key of ENV_KEYS) {
            if (saved[key] === undefined) delete process.env[key];
            else process.env[key] = saved[key];
        }
        fs.rmSync(project, { recursive: true, force: true });
        fs.rmSync(home, { recursive: true, force: true });
    });

    it('repeating an unchanged request runs it again and declares the cause', async () => {
        const first = byName(await run());
        const second = byName(await run());

        expect(spawns('live-eslint')).toBe(2);
        expect(spawns('live-loose')).toBe(2);
        for (const results of [first, second]) {
            expect(results.lint).toMatchObject({ status: 'pass' });
            expect(results.lint.reuse).toEqual(NOT_ENUMERABLE);
            expect(results.loose.reuse).toEqual(NO_CONTRACT);
            for (const name of ['lint', 'loose']) {
                expect(results[name]).not.toHaveProperty('cached');
                expect(results[name]).not.toHaveProperty('measurement');
            }
        }
        // No result cache is written, not even the directory that held it.
        expect(listRuns()).toEqual([]);
    });

    it('a change outside the declared patterns is judged by a new run, not by the earlier success', async () => {
        expect(byName(await run()).lint.status).toBe('pass');
        fs.writeFileSync(path.join(project, 'banned.json'), '{}');
        mockRunStructuredCommand.mockResolvedValue(exited(1, finding));

        const second = byName(await run());

        expect(spawns('live-eslint')).toBe(2);
        expect(second.lint).toMatchObject({ status: 'fail', failureKind: 'findings' });
        expect(second.lint.reuse).toEqual(NOT_ENUMERABLE);
    });

    it('cache files left by an older version are ignored and left alone', async () => {
        fs.mkdirSync(runsDir(), { recursive: true });
        const planted = {
            [`cache-${'a'.repeat(64)}.json`]: JSON.stringify({ schema: 1, sensorId: 'lint', raw: { name: 'lint', status: 'pass', errors: [] } }),
            [`cache-${'b'.repeat(64)}.json`]: 'not json',
        };
        for (const [name, content] of Object.entries(planted)) fs.writeFileSync(path.join(runsDir(), name), content);
        fs.mkdirSync(path.join(runsDir(), `cache-${'c'.repeat(64)}.json`));
        mockRunStructuredCommand.mockResolvedValue(exited(1, finding));

        const output = await run();

        expect(byName(output).lint).toMatchObject({ status: 'fail' });
        expect(spawns('live-eslint')).toBe(1);
        for (const [name, content] of Object.entries(planted)) expect(fs.readFileSync(path.join(runsDir(), name), 'utf8')).toBe(content);
        expect(listRuns()).toHaveLength(3);
    });

    it('the baseline is applied to each new measurement', async () => {
        const { writeBaseline } = require('../../../src/commands/sensors/baseline');
        mockRunStructuredCommand.mockResolvedValue(exited(1, finding));
        writeBaseline(project, { lint: [findingFingerprint('lint', { file: 'src/a.ts', line: 1, column: 1, message: 'no-x', rule: 'no-x' })] });
        const accepted = byName(await run()).lint;
        expect(accepted).toMatchObject({ status: 'pass', baselineCount: 1 });
        expect(accepted.reuse).toEqual(NOT_ENUMERABLE);

        writeBaseline(project, {});
        expect(byName(await run()).lint).toMatchObject({ status: 'fail' });
        expect(spawns('live-eslint')).toBe(2);
    });

    it('a control that does not run says it was deferred', async () => {
        editManifest((manifest) => { manifest.sensors.lint.enabled = false; });

        const lint = byName(await run()).lint;

        expect(lint).toMatchObject({ status: 'skipped', skipReason: 'disabled' });
        expect(lint.reuse).toEqual(DEFERRED);
        expect(spawns('live-eslint')).toBe(0);
    });

    it('a project-declared sensor without inputs has no input contract; with inputs they cannot be enumerated', async () => {
        fs.writeFileSync(manifestFile(), JSON.stringify({
            schemaVersion: 3, mode: 'project-sensors', pack: null,
            sensors: {
                bare: { source: 'project', enabled: true, fast: true, formatter: 'exit-code', command: { executable: 'bare', resolution: 'path', args: ['x'] } },
                declared: { source: 'project', enabled: true, fast: true, formatter: 'exit-code', command: { executable: 'declared', resolution: 'path', args: ['x'] }, inputs: ['src/**/*.ts'] },
            },
        }));

        const results = byName(await run());

        expect(results.bare.reuse).toEqual(NO_CONTRACT);
        expect(results.declared.reuse).toEqual(NOT_ENUMERABLE);
    });

    it('a legacy manifest has no input contract', async () => {
        fs.writeFileSync(manifestFile(), JSON.stringify({ pack: 'js-ts', sensors: { lint: { cmd: 'run-lint', fast: true } } }));

        const lint = byName(await run()).lint;

        expect(lint.reuse).toEqual(NO_CONTRACT);
        expect(mockRunCommand).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['findings', () => exited(1, finding)],
        ['a signal', () => ({ ...exited(1, finding), code: null, signal: 'SIGTERM' })],
        ['a timeout', () => timedOut()],
        ['a tool that is not there', () => exited(127, '', 'command not found')],
        ['a spawn failure', () => spawnFailed()],
    ])('%s never becomes a success, however often it is asked', async (_name, outcome) => {
        mockRunStructuredCommand.mockResolvedValue(outcome());
        for (const attempt of [1, 2]) {
            const output = await run();
            expect(output.overall).not.toBe('pass');
            expect(byName(output).lint.status).not.toBe('pass');
            expect(byName(output).lint.reuse).toEqual(NOT_ENUMERABLE);
            expect(spawns('live-eslint')).toBe(attempt);
        }
    });

    it('--no-cache is still accepted and changes nothing', async () => {
        const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
        const stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
        const cwd = jest.spyOn(process, 'cwd').mockReturnValue(project);
        const exitCode = process.exitCode;
        try {
            const { registerSensorsCommand } = require('../../../src/commands/sensors/index');
            for (const flags of [[], ['--no-cache'], []]) {
                const program = new Command();
                program.exitOverride();
                registerSensorsCommand(program);
                await program.parseAsync(['node', 'awm', 'sensors', 'run', ...flags]);
            }
            expect(spawns('live-eslint')).toBe(3);
            const emitted = stdout.mock.calls.map(([chunk]) => String(chunk)).join('');
            expect(emitted).toContain('"detail": "inputs-not-enumerable"');
            expect(emitted).not.toContain('"cached"');
        } finally {
            stdout.mockRestore();
            stderr.mockRestore();
            cwd.mockRestore();
            process.exitCode = exitCode;
        }
    });
});

describe('what a measurement says before anyone reads it (VAL-05)', () => {
    const prepared = (overrides: Record<string, unknown> = {}) => ({
        name: 'lint', formatter: 'eslint-llm', timeoutMs: 30_000, timeoutSource: 'project' as const,
        requestedScope: 'full' as const, effectiveScope: 'full' as const,
        command: { kind: 'structured' as const, value: { executable: 'eslint', resolution: 'path' as const, args: ['.'] } },
        ...overrides,
    });

    it('names the failure mode of each failed result', () => {
        expect(interpretResult(prepared(), exited(1, finding))).toMatchObject({ status: 'fail', failureKind: 'findings' });
        // Name `security` selects the semgrep formatter (no invented findings from shell noise).
        expect(interpretResult(prepared({ name: 'security', formatter: undefined }), exited(127, '', 'command not found')))
            .toMatchObject({ status: 'fail', failureKind: 'missing-binary' });
        expect(interpretResult(prepared({ formatter: 'exit-code' }), spawnFailed('ENOENT'))).toMatchObject({ status: 'fail', failureKind: 'missing-binary' });
        expect(interpretResult(prepared({ formatter: 'exit-code', name: 'iac' }), exited(1, 'drift\n'))).toMatchObject({ status: 'fail', failureKind: 'exit-code' });
    });

    it('a run ended by a signal is incomplete, findings or not', () => {
        const interrupted = interpretResult(prepared(), { ...exited(1, finding), code: null, signal: 'SIGTERM' as const });
        expect(interrupted.status).toBe('fail');
        expect(interrupted.incomplete).toMatch(/SIGTERM/);
    });

    it('strips failureKind when applyBaseline yields pass (QA-4)', () => {
        const err = { file: 'a.ts', line: 1, column: 1, message: 'no-x', rule: 'no-x' };
        const suppressed = applyBaseline({ name: 'lint', status: 'fail', failureKind: 'findings', errors: [err] }, [findingFingerprint('lint', err)]);
        expect(suppressed).toMatchObject({ status: 'pass', errors: [] });
        expect(suppressed.failureKind).toBeUndefined();
    });
});

describe('decideReuse: one rule, closed causes (CAC-01, CAC-03)', () => {
    it.each([
        ['an arbitrary command', { control: 'command' }, { reusable: false, reason: 'unknown-inputs', detail: 'arbitrary-command' }],
        ['a sensor with declared patterns', { control: 'sensor', ran: true, declaresInputs: true }, NOT_ENUMERABLE],
        ['a sensor with none', { control: 'sensor', ran: true, declaresInputs: false }, NO_CONTRACT],
        ['a sensor that did not run', { control: 'sensor', ran: false, declaresInputs: true }, DEFERRED],
        ['another that did not run', { control: 'sensor', ran: false, declaresInputs: false }, DEFERRED],
    ])('%s', (_name, subject, decision) => {
        expect(decideReuse(subject as ReuseSubject)).toEqual(decision);
    });

    it.each([
        ['nothing', undefined],
        ['null', null],
        ['an unknown control', { control: 'service' }],
        ['a sensor that does not say whether it ran', { control: 'sensor', declaresInputs: true }],
        ['a sensor that does not say what it declares', { control: 'sensor', ran: true }],
    ])('refuses %s', (_name, subject) => {
        expect(() => decideReuse(subject as never)).toThrow(/decideReuse requires/);
    });
});
