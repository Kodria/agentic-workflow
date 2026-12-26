import fs from 'fs';
import os from 'os';
import path from 'path';
import { preflight, type PreflightReport } from '../../../src/commands/preflight/checks';
import { exitCodeFor, formatReport } from '../../../src/commands/preflight';
import { computeSensorStatus } from '../../../src/commands/sensors/status';

/**
 * No result is reused (CAC-01), so preflight has nothing to ask a project about sensor `inputs`.
 * RF-3.1 `test-baseline-refresh` warnings share the status channel and are unaffected.
 */
describe('preflight asks for no sensor inputs', () => {
    const PROMISE_OF_REUSE = /sensors-inputs|cacheable|reuse|effective inputs|declare inputs/i;

    const dirs: string[] = [];
    const homes: string[] = [];
    let previousHome: string | undefined;

    beforeEach(() => {
        previousHome = process.env.AWM_HOME;
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-pf-inputs-home-'));
        homes.push(home);
        process.env.AWM_HOME = home;
        fs.writeFileSync(path.join(home, 'registries.json'), JSON.stringify([]));
    });

    afterEach(() => {
        if (previousHome === undefined) delete process.env.AWM_HOME;
        else process.env.AWM_HOME = previousHome;
    });

    afterAll(() => {
        for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
        for (const home of homes) fs.rmSync(home, { recursive: true, force: true });
    });

    function project(opts: {
        context?: string[];
        manifest?: unknown;
        bins?: string[];
    } = {}): string {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-pf-inputs-'));
        dirs.push(dir);
        for (const f of opts.context ?? ['AGENTS.md']) {
            fs.writeFileSync(path.join(dir, f), '# ctx\n');
        }
        for (const b of opts.bins ?? ['eslint']) {
            fs.mkdirSync(path.join(dir, 'node_modules', '.bin'), { recursive: true });
            fs.writeFileSync(path.join(dir, 'node_modules', '.bin', b), '');
        }
        if (opts.manifest !== undefined) {
            fs.mkdirSync(path.join(dir, '.awm'), { recursive: true });
            fs.writeFileSync(
                path.join(dir, '.awm', 'sensors.json'),
                typeof opts.manifest === 'string' ? opts.manifest : JSON.stringify(opts.manifest),
            );
        }
        return dir;
    }

    function check(report: PreflightReport, id: string) {
        return report.checks.find(c => c.id === id);
    }

    function onlyProjectSensor(extra: Record<string, unknown> = {}): Record<string, unknown> {
        return {
            schemaVersion: 3,
            mode: 'project-sensors',
            sensors: {
                custom: {
                    source: 'project',
                    enabled: true,
                    command: { executable: 'eslint', resolution: 'node-modules-bin', args: ['.'] },
                    formatter: 'exit-code',
                    ...extra,
                },
            },
        };
    }

    it.each([
        ['without patterns', {}],
        ['with patterns', { inputs: ['**/*.ts'] }],
        ['that is disabled', { enabled: false }],
    ])('adds no check or remedy for a sensor %s', async (_name, extra) => {
        const dir = project({ manifest: onlyProjectSensor(extra) });

        const report = await preflight(dir);

        expect(report.status).toBe('ready');
        expect(exitCodeFor(report)).toBe(0);
        expect(check(report, 'sensors-inputs')).toBeUndefined();
        expect(JSON.stringify(report.checks)).not.toMatch(PROMISE_OF_REUSE);
        expect(formatReport(report)).not.toMatch(PROMISE_OF_REUSE);
    });

    it.each([
        ['native-gate', 'CI is authoritative.', 'native_gate'],
        ['opt-out', 'No local gate.', 'ungated'],
    ] as const)('adds no check for v3 %s', async (mode, reason, status) => {
        const dir = project({
            manifest: { schemaVersion: 3, mode, reason },
        });

        const report = await preflight(dir);

        expect(report.status).toBe(status);
        expect(check(report, 'sensors-inputs')).toBeUndefined();
    });

    it('keeps the RF-3.1 test-baseline-refresh warning on status, without turning it into a preflight check', async () => {
        const dir = project({
            bins: ['jest'],
            manifest: {
                schemaVersion: 3,
                mode: 'project-sensors',
                sensors: {
                    test: {
                        source: 'project',
                        enabled: true,
                        command: { executable: 'jest', resolution: 'node-modules-bin', args: ['--json'] },
                        formatter: 'test',
                    },
                },
            },
        });

        const status = await computeSensorStatus(dir);
        expect(status.warnings).toEqual([expect.objectContaining({ sensor: 'test', kind: 'test-baseline-refresh' })]);

        const report = await preflight(dir);

        expect(report.status).toBe('ready');
        expect(exitCodeFor(report)).toBe(0);
        expect(check(report, 'sensors-inputs')).toBeUndefined();
        expect(formatReport(report)).not.toMatch(PROMISE_OF_REUSE);
    });
});
