import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
const mockRunStructuredCommand = jest.fn();
const mockRunCommand = jest.fn();
jest.mock('../../../src/commands/sensors/exec', () => ({
    runCommand: (...args: unknown[]) => mockRunCommand(...args),
    runStructuredCommand: (...args: unknown[]) => mockRunStructuredCommand(...args),
}));

const mockChangedFiles = jest.fn();
const mockChangedDeletedFiles = jest.fn();
jest.mock('../../../src/commands/sensors/changed', () => {
    const actual = jest.requireActual('../../../src/commands/sensors/changed');
    return {
        ...actual,
        changedFiles: (...args: unknown[]) => mockChangedFiles(...args),
        changedDeletedFiles: (...args: unknown[]) => mockChangedDeletedFiles(...args),
    };
});

const { ok } = require('./exec-fixtures');

const SLICE_COMMAND = {
    executable: 'stryker-slice',
    resolution: 'node-modules-bin' as const,
    args: ['run', '--mutate', '{files}'],
    fileInput: { placeholder: '{files}' as const, extensions: ['.ts', '.tsx'] },
};

const FULL_COMMAND = {
    executable: 'stryker-full',
    resolution: 'node-modules-bin' as const,
    args: ['run'],
};

const INPUTS = ['src/**/*.ts', 'tests/**/*.ts'];

function git(cwd: string, args: string[]): string {
    return execFileSync('git', ['-c', 'user.email=t@t.t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
    });
}

// A slice and the full set are different requests, and neither is answered by an earlier run (CAC-04).
describe('a slice run does not answer a full request (CAC-01, CAC-04)', () => {
    let project: string;
    let home: string;
    const version = '10.0.0';
    const ENV_KEYS = ['HOME', 'AWM_HOME'] as const;
    const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};

    function writeFixture() {
        project = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-slice-full-'));
        home = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-slice-full-home-'));
        process.env.HOME = home;
        process.env.AWM_HOME = path.join(home, '.awm');
        fs.mkdirSync(process.env.AWM_HOME, { recursive: true });
        const registry = path.join(process.env.AWM_HOME, 'registries', 'baseline', 'sensor-packs', 'js-ts');
        fs.mkdirSync(registry, { recursive: true });
        fs.writeFileSync(path.join(registry, 'eslint.config.awm.mjs'), 'export default []');
        fs.writeFileSync(path.join(process.env.AWM_HOME, 'registries.json'), JSON.stringify([{ name: 'baseline', remote: 'https://example.test/baseline.git' }]));
        fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ scripts: { lint: 'eslint .' }, devDependencies: { eslint: '^10.0.0' } }));
        fs.mkdirSync(path.join(project, 'node_modules', 'eslint'), { recursive: true });
        fs.writeFileSync(path.join(project, 'node_modules', 'eslint', 'package.json'), JSON.stringify({ version }));
        for (const tool of ['stryker', 'jest']) {
            fs.mkdirSync(path.join(project, 'node_modules', tool), { recursive: true });
            fs.writeFileSync(path.join(project, 'node_modules', tool, 'package.json'), JSON.stringify({ version: '1.0.0' }));
        }
        fs.mkdirSync(path.join(project, 'src'), { recursive: true });
        fs.mkdirSync(path.join(project, 'tests'), { recursive: true });
        fs.writeFileSync(path.join(project, 'src', 'a.ts'), 'export const a = 1;\n');
        fs.writeFileSync(path.join(project, 'tests', 'a.test.ts'), 'export const t = 1;\n');

        fs.writeFileSync(path.join(registry, 'pack.json'), JSON.stringify({
            schemaVersion: 2, name: 'js-ts', description: 'fixture', detects: ['package.json'],
            coverage: {
                schemaVersion: 1,
                classes: {
                    lint: { description: 'lint', detectors: [{ sensor: 'lint' }], remedy: { summary: 'fix', command: 'awm sensors init' } },
                    mutation: { description: 'mutation', detectors: [{ sensor: 'mutation' }], remedy: { summary: 'fix', command: 'awm sensors init' } },
                },
            },
            sensors: {
                lint: {
                    fast: true,
                    applicability: { allFiles: ['package.json'] },
                    variants: [{
                        id: 'eslint-10', priority: 1, certifiedRange: '>=10 <11',
                        requirements: { tool: 'eslint', toolRange: '>=10 <11', runtime: 'node', runtimeRange: '>=0' },
                        assets: ['eslint.config.awm.mjs'], formatter: 'generic',
                        probe: { kind: 'package-script-present', script: 'lint' },
                        command: { executable: 'live-eslint', resolution: 'node-modules-bin', args: ['.'] },
                        inputs: ['src/**/*.ts'],
                    }],
                },
                mutation: {
                    fast: false,
                    closureOnly: true,
                    applicability: { allFiles: ['package.json'] },
                    variants: [{
                        id: 'stryker', priority: 1, certifiedRange: '>=0',
                        requirements: { tool: 'stryker', toolRange: '>=0', runtime: 'node', runtimeRange: '>=0' },
                        assets: [], formatter: 'generic',
                        probe: { kind: 'version' },
                        command: FULL_COMMAND,
                        sliceCommand: SLICE_COMMAND,
                        inputs: INPUTS,
                    }],
                },
            },
        }));

        const compat = (variantId: string, toolVersion: string, certifiedRange = '>=0') => ({
            state: 'certified',
            reason: 'range-and-probe',
            variantId,
            toolVersion,
            runtimeVersion: process.versions.node,
            certifiedRange,
            evidence: [],
        });
        fs.mkdirSync(path.join(project, '.awm'), { recursive: true });
        fs.writeFileSync(path.join(project, '.awm', 'sensors.json'), JSON.stringify({
            schemaVersion: 2, pack: 'js-ts', registryRoot: path.join(home, '.awm', 'registries', 'baseline'), sensors: {
                lint: {
                    enabled: true, fast: true, variantId: 'eslint-10',
                    command: { executable: 'stale', resolution: 'node-modules-bin', args: ['.'] },
                    assets: ['eslint.config.awm.mjs'],
                    inputs: ['src/**/*.ts'],
                    initializedCompatibility: compat('eslint-10', version, '>=10 <11'),
                },
                mutation: {
                    enabled: true, fast: false, variantId: 'stryker',
                    command: { executable: 'stale', resolution: 'node-modules-bin', args: ['run'] },
                    inputs: INPUTS,
                    initializedCompatibility: compat('stryker', '1.0.0'),
                },
            },
        }));
        git(project, ['init', '-q', '-b', 'main']);
        git(project, ['add', '-A']);
        git(project, ['commit', '-qm', 'init']);
    }

    beforeEach(() => {
        jest.resetModules();
        mockRunStructuredCommand.mockReset();
        mockRunCommand.mockReset();
        mockChangedFiles.mockReset();
        mockChangedDeletedFiles.mockReset();
        mockRunStructuredCommand.mockResolvedValue(ok());
        mockRunCommand.mockResolvedValue(ok());
        mockChangedFiles.mockReturnValue({ files: ['src/a.ts'] });
        mockChangedDeletedFiles.mockReturnValue({ files: [] });
        for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
        writeFixture();
    });

    afterEach(() => {
        for (const key of ENV_KEYS) {
            if (savedEnv[key] === undefined) delete process.env[key];
            else process.env[key] = savedEnv[key];
        }
        if (project) fs.rmSync(project, { recursive: true, force: true });
        if (home) fs.rmSync(home, { recursive: true, force: true });
    });

    const load = () => require('../../../src/commands/sensors/run');
    const byName = (out: { sensors: Array<{ name: string }> }) =>
        Object.fromEntries(out.sensors.map((s: { name: string }) => [s.name, s])) as Record<string, any>;
    const runs = () => {
        const directory = path.join(project, '.awm', 'sensors', 'runs');
        return fs.existsSync(directory) ? fs.readdirSync(directory) : [];
    };
    /** Real sensor executions of one executable; compatibility `--version` probes do not count. */
    const spawns = (executable: string) => mockRunStructuredCommand.mock.calls.filter(
        (c: unknown[]) => {
            const cmd = c[0] as { executable?: string; args?: string[] };
            return cmd?.executable === executable && !(Array.isArray(cmd.args) && cmd.args.length === 1 && cmd.args[0] === '--version');
        },
    ).length;
    const slice = () => load().runSensors({ cwd: project, slice: true, base: 'slice-base' });
    const full = () => load().runSensors({ cwd: project });
    const packFile = () => path.join(home, '.awm', 'registries', 'baseline', 'sensor-packs', 'js-ts', 'pack.json');
    const editPack = (edit: (pack: any) => void) => {
        const pack = JSON.parse(fs.readFileSync(packFile(), 'utf8'));
        edit(pack);
        fs.writeFileSync(packFile(), JSON.stringify(pack));
    };
    const NOT_ENUMERABLE = { reusable: false, reason: 'unknown-inputs', detail: 'inputs-not-enumerable' };

    it('full set: after a slice, the full request runs the full command and every sensor again', async () => {
        expect(byName(await slice()).mutation).toMatchObject({ status: 'pass', scope: 'slice' });
        expect(spawns('stryker-slice')).toBe(1);
        expect(spawns('stryker-full')).toBe(0);
        expect(spawns('live-eslint')).toBe(1);

        const after = byName(await full());

        expect(spawns('stryker-full')).toBe(1);
        expect(spawns('stryker-slice')).toBe(1);
        // lint ran a complete command during the slice and still runs again.
        expect(spawns('live-eslint')).toBe(2);
        expect(after.mutation).toMatchObject({ status: 'pass' });
        expect(after.mutation.scope).toBeUndefined();
        expect(after.mutation.reuse).toEqual(NOT_ENUMERABLE);
        expect(after.lint.reuse).toEqual(NOT_ENUMERABLE);
    });

    it('a control the slice omitted is deferred there and runs in the full request', async () => {
        editPack((pack) => { delete pack.sensors.mutation.variants[0].sliceCommand; });

        const partial = byName(await slice()).mutation;
        expect(partial.status).toBe('skipped');
        expect(partial.reuse).toEqual({ reusable: false, reason: 'deferred' });

        const complete = byName(await full()).mutation;
        expect(complete).toMatchObject({ status: 'pass' });
        expect(complete.reuse).toEqual(NOT_ENUMERABLE);
        expect(spawns('stryker-full')).toBe(1);
    });

    it('two identical slice requests each run, with the same drop diagnostics (RF-1.8)', async () => {
        mockChangedFiles.mockReturnValue({ files: ['src/a.ts', '../escape.ts', '/etc/passwd'] });
        const results = [byName(await slice()).mutation, byName(await slice()).mutation];

        expect(spawns('stryker-slice')).toBe(2);
        for (const result of results) {
            expect(result).toMatchObject({
                status: 'pass',
                scope: 'slice',
                execution: expect.objectContaining({
                    files: 1,
                    scopeReason: expect.stringMatching(/dropped \d+ path\(s\) outside packageRoot/i),
                    requestedScope: 'slice',
                    effectiveScope: 'slice',
                }),
            });
            expect(result.reuse).toEqual(NOT_ENUMERABLE);
        }
        expect(runs()).toEqual([]);
    });

    it('a slice that times out stays not passing on the next request', async () => {
        const { timedOut } = require('./exec-fixtures');
        expect((await slice()).overall).toBe('pass');
        mockRunStructuredCommand.mockImplementation(async (cmd: { executable?: string }) =>
            (cmd?.executable === 'stryker-slice' ? timedOut() : ok()));

        for (const output of [await slice(), await slice()]) {
            expect(byName(output).mutation.status).not.toBe('pass');
            expect(output.overall).not.toBe('pass');
        }
        expect(spawns('stryker-slice')).toBe(3);
    });
});
