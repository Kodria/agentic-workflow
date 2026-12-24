import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { fingerprint as findingFingerprint } from '../../../src/commands/sensors/baseline';

const mockRunStructuredCommand = jest.fn();
const mockRunCommand = jest.fn();
jest.mock('../../../src/commands/sensors/exec', () => ({
    runCommand: (...args: unknown[]) => mockRunCommand(...args),
    runStructuredCommand: (...args: unknown[]) => mockRunStructuredCommand(...args),
}));

const { ok, exited } = require('./exec-fixtures');

function git(cwd: string, args: string[]): string {
    return execFileSync('git', ['-c', 'user.email=t@t.t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
    });
}

// Repeated requests under the conditions the retired result cache used to answer: every one executes (CAC-01).
describe('runSensors never answers from an earlier result (CAC-01, VAL-05)', () => {
    let project: string;
    let home: string;
    const version = '10.0.0';
    const eslintFinding = [{
        filePath: 'src/a.ts',
        messages: [{ line: 1, column: 1, message: 'no-x', ruleId: 'no-x', severity: 2 }],
    }];

    beforeEach(() => {
        jest.resetModules();
        mockRunStructuredCommand.mockReset();
        mockRunCommand.mockReset();
        project = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-run-cache-'));
        home = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-run-cache-home-'));
        process.env.AWM_HOME = home;
        const registry = path.join(home, 'registries', 'baseline', 'sensor-packs', 'js-ts');
        fs.mkdirSync(registry, { recursive: true });
        fs.writeFileSync(path.join(registry, 'eslint.config.awm.mjs'), 'export default []');
        fs.writeFileSync(path.join(home, 'registries.json'), JSON.stringify([{ name: 'baseline', remote: 'https://example.test/baseline.git' }]));
        fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ scripts: { lint: 'eslint .' }, devDependencies: { eslint: '^10.0.0' } }));
        fs.mkdirSync(path.join(project, 'node_modules', 'eslint'), { recursive: true });
        fs.writeFileSync(path.join(project, 'node_modules', 'eslint', 'package.json'), JSON.stringify({ version }));
        fs.mkdirSync(path.join(project, 'src'), { recursive: true });
        fs.writeFileSync(path.join(project, 'src', 'a.ts'), 'export const a = 1;\n');
        fs.writeFileSync(path.join(registry, 'pack.json'), JSON.stringify({
            schemaVersion: 2, name: 'js-ts', description: 'fixture', detects: ['package.json'],
            coverage: { schemaVersion: 1, classes: { lint: { description: 'lint', detectors: [{ sensor: 'lint' }], remedy: { summary: 'fix', command: 'awm sensors init' } } } },
            sensors: {
                lint: {
                    fast: true,
                    applicability: { allFiles: ['package.json'] },
                    variants: [{
                        id: 'eslint-10', priority: 1, certifiedRange: '>=10 <11',
                        requirements: { tool: 'eslint', toolRange: '>=10 <11', runtime: 'node', runtimeRange: '>=0' },
                        assets: ['eslint.config.awm.mjs'], formatter: 'eslint-llm',
                        probe: { kind: 'package-script-present', script: 'lint' },
                        command: { executable: 'live-eslint', resolution: 'node-modules-bin', args: ['.'] },
                        inputs: ['src/**/*.ts'],
                    }],
                },
            },
        }));
        fs.mkdirSync(path.join(project, '.awm'), { recursive: true });
        fs.writeFileSync(path.join(project, '.awm', 'sensors.json'), JSON.stringify({
            schemaVersion: 2, pack: 'js-ts', registryRoot: path.join(home, 'registries', 'baseline'), sensors: {
                lint: {
                    enabled: true, fast: true, variantId: 'eslint-10',
                    command: { executable: 'stale-eslint', resolution: 'node-modules-bin', args: ['.'] },
                    assets: ['eslint.config.awm.mjs'],
                    inputs: ['src/**/*.ts'],
                    initializedCompatibility: {
                        state: 'certified', reason: 'range-and-probe', variantId: 'eslint-10',
                        toolVersion: version, runtimeVersion: process.versions.node, certifiedRange: '>=10 <11', evidence: [],
                    },
                },
            },
        }));
        git(project, ['init', '-q', '-b', 'main']);
        git(project, ['add', '-A']);
        git(project, ['commit', '-qm', 'init']);
        mockRunStructuredCommand.mockResolvedValue(ok());
    });

    afterEach(() => {
        delete process.env.AWM_HOME;
        fs.rmSync(project, { recursive: true, force: true });
        fs.rmSync(home, { recursive: true, force: true });
    });

    const load = () => require('../../../src/commands/sensors/run');
    const run = (opts: Record<string, unknown> = {}) => load().runSensors({ cwd: project, ...opts });
    const manifestFile = () => path.join(project, '.awm', 'sensors.json');
    const packFile = () => path.join(home, 'registries', 'baseline', 'sensor-packs', 'js-ts', 'pack.json');
    const edit = (file: string, change: (content: any) => void) => {
        const content = JSON.parse(fs.readFileSync(file, 'utf8'));
        change(content);
        fs.writeFileSync(file, JSON.stringify(content));
    };
    const runFiles = () => {
        const directory = path.join(project, '.awm', 'sensors', 'runs');
        return fs.existsSync(directory) ? fs.readdirSync(directory) : [];
    };
    const NOT_ENUMERABLE = { reusable: false, reason: 'unknown-inputs', detail: 'inputs-not-enumerable' };
    const NO_CONTRACT = { reusable: false, reason: 'unknown-inputs', detail: 'no-input-contract' };

    it.each([
        ['a full run', {}],
        ['a --changed run', { changed: true }],
        ['a baseline capture', { ignoreBaseline: true }],
        ['a read-only run', { readOnly: true }],
    ])('%s repeated executes both times and writes no result file', async (_name, opts) => {
        fs.writeFileSync(path.join(project, 'src', 'a.ts'), 'export const a = 2;\n');
        for (const attempt of [1, 2]) {
            const out = await run(opts);
            expect(out.sensors[0]).toMatchObject({ name: 'lint', status: 'pass', reuse: NOT_ENUMERABLE });
            expect(mockRunStructuredCommand).toHaveBeenCalledTimes(attempt);
        }
        expect(runFiles()).toEqual([]);
    });

    it.each([
        ['the live tool version changes', () => fs.writeFileSync(path.join(project, 'node_modules', 'eslint', 'package.json'), JSON.stringify({ version: '10.9.0' }))],
        ['a matched file changes', () => fs.writeFileSync(path.join(project, 'src', 'a.ts'), 'export const a = 42;\n')],
        ['the declared patterns change', () => edit(manifestFile(), (m) => { m.sensors.lint.inputs = ['src/**/*.ts', 'lib/**/*.ts']; })],
        ['an ignored file appears', () => {
            fs.writeFileSync(path.join(project, '.gitignore'), 'generated\n');
            fs.mkdirSync(path.join(project, 'generated'));
            fs.writeFileSync(path.join(project, 'generated', 'rules.json'), '{}');
        }],
    ])('when %s the next request is judged by its own execution', async (_name, change) => {
        await run();
        change();
        mockRunStructuredCommand.mockClear();
        mockRunStructuredCommand.mockResolvedValue(exited(1, JSON.stringify(eslintFinding)));

        const out = await run();

        expect(mockRunStructuredCommand).toHaveBeenCalledTimes(1);
        expect(out.sensors[0]).toMatchObject({ status: 'fail', failureKind: 'findings' });
    });

    it('applies the current baseline to the findings of each execution', async () => {
        mockRunStructuredCommand.mockResolvedValue(exited(1, JSON.stringify(eslintFinding)));
        const { writeBaseline } = require('../../../src/commands/sensors/baseline');
        const err = { file: 'src/a.ts', line: 1, column: 1, message: 'no-x', rule: 'no-x' };

        writeBaseline(project, { lint: [findingFingerprint('lint', err)] });
        expect((await run()).sensors[0]).toMatchObject({ status: 'pass', baselineCount: 1 });
        writeBaseline(project, {});
        expect((await run()).sensors[0]).toMatchObject({ status: 'fail', failureKind: 'findings' });
        expect(mockRunStructuredCommand).toHaveBeenCalledTimes(2);
    });

    it('a project-declared sensor with patterns executes each time and records no measurement', async () => {
        fs.writeFileSync(manifestFile(), JSON.stringify({
            schemaVersion: 3,
            mode: 'project-sensors',
            pack: null,
            sensors: {
                custom: {
                    source: 'project',
                    enabled: true,
                    fast: true,
                    command: { executable: 'node', resolution: 'path', args: ['-e', 'process.exit(0)'] },
                    formatter: 'exit-code',
                    inputs: ['src/**/*.ts'],
                },
            },
        }));
        for (const attempt of [1, 2]) {
            const out = await run();
            expect(out.sensors[0]).toMatchObject({ name: 'custom', status: 'pass', reuse: NOT_ENUMERABLE });
            expect(out.sensors[0].measurement).toBeUndefined();
            expect(mockRunStructuredCommand).toHaveBeenCalledTimes(attempt);
        }
    });

    it('a sensor without authored patterns names the missing contract (RF-1.4)', async () => {
        edit(manifestFile(), (m) => { delete m.sensors.lint.inputs; });
        edit(packFile(), (p) => { delete p.sensors.lint.variants[0].inputs; });

        expect((await run()).sensors[0].reuse).toEqual(NO_CONTRACT);
        expect((await run()).sensors[0].reuse).toEqual(NO_CONTRACT);
        expect(mockRunStructuredCommand).toHaveBeenCalledTimes(2);
    });

    it('a disabled sensor is deferred, whatever an earlier run found (RF-6.1)', async () => {
        await run();
        edit(manifestFile(), (m) => { m.sensors.lint.enabled = false; });
        mockRunStructuredCommand.mockClear();

        const skipped = await run();

        expect(mockRunStructuredCommand).not.toHaveBeenCalled();
        expect(skipped.sensors[0]).toMatchObject({ status: 'skipped', skipReason: 'disabled', reuse: { reusable: false, reason: 'deferred' } });
    });

    it.each([
        ['an exit-code failure', 'exit-code', () => exited(1, 'policy drift')],
        ['a missing binary', 'eslint-llm', () => exited(127, '', 'command not found')],
    ])('%s is measured again on the next request', async (_name, formatter, outcome) => {
        edit(packFile(), (p) => { p.sensors.lint.variants[0].formatter = formatter; });
        mockRunStructuredCommand.mockResolvedValue(outcome());

        for (const attempt of [1, 2]) {
            const out = await run();
            expect(out.sensors[0].status).not.toBe('pass');
            expect(out.overall).not.toBe('pass');
            expect(mockRunStructuredCommand).toHaveBeenCalledTimes(attempt);
        }
    });

    it('one sensor that passed before cannot carry a later run in which another fails (RF-E.3)', async () => {
        edit(packFile(), (p) => {
            p.sensors.typecheck = {
                fast: true,
                applicability: { allFiles: ['package.json'] },
                variants: [{
                    id: 'tsc', priority: 1, certifiedRange: '>=0',
                    requirements: { tool: 'eslint', toolRange: '>=10 <11', runtime: 'node', runtimeRange: '>=0' },
                    assets: ['eslint.config.awm.mjs'], formatter: 'exit-code',
                    probe: { kind: 'package-script-present', script: 'lint' },
                    command: { executable: 'live-tsc', resolution: 'node-modules-bin', args: ['.'] },
                    inputs: ['src/**/*.ts'],
                }],
            };
        });
        edit(manifestFile(), (m) => {
            m.sensors.typecheck = {
                enabled: true, fast: true, variantId: 'tsc',
                command: { executable: 'stale-tsc', resolution: 'node-modules-bin', args: ['.'] },
                assets: ['eslint.config.awm.mjs'],
                inputs: ['src/**/*.ts'],
                initializedCompatibility: {
                    state: 'certified', reason: 'range-and-probe', variantId: 'tsc',
                    toolVersion: version, runtimeVersion: process.versions.node, certifiedRange: '>=0', evidence: [],
                },
            };
        });
        await run();
        mockRunStructuredCommand.mockReset();
        mockRunStructuredCommand.mockImplementation(async (cmd: { executable?: string }) =>
            (String(cmd?.executable ?? '').includes('tsc') ? exited(1, 'tsc fail') : ok()));

        const mixed = await run();

        const byName = Object.fromEntries(mixed.sensors.map((s: { name: string }) => [s.name, s]));
        expect(byName.lint).toMatchObject({ status: 'pass', reuse: NOT_ENUMERABLE });
        expect(byName.typecheck).toMatchObject({ status: 'fail' });
        expect(mockRunStructuredCommand).toHaveBeenCalledTimes(2);
        expect(mixed.overall).not.toBe('pass');
    });
});
