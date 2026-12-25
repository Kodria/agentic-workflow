// Recording each sensor request must not break the delivery flow: sensors on a clean tree, receipt, record, validation.
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { bindRun, openRun } from '../../src/core/audit/binding';
import { readRun } from '../../src/core/audit/read';
import { openOptions } from '../helpers/audit-fixture';
import { makeRepo, type TestRepo } from '../core/changes/helpers';

const CLI = path.resolve(__dirname, '../../dist/src/index.js');

describe('request records and the clean tree', () => {
    let repo: TestRepo;

    beforeEach(() => {
        repo = makeRepo();
        repo.git('config', 'user.name', 't');
        repo.git('config', 'user.email', 't@t');
        repo.git('config', 'commit.gpgsign', 'false');
        repo.git('config', 'remote.origin.url', 'https://example.test/acme/flow.git');
        fs.mkdirSync(path.join(repo.root, '.awm'), { recursive: true });
        fs.writeFileSync(path.join(repo.root, '.awm', 'sensors.json'), JSON.stringify({
            schemaVersion: 3, mode: 'project-sensors', pack: null, sensors: {
                unit: { source: 'project', enabled: true, fast: true, formatter: 'exit-code', command: { executable: 'node', resolution: 'path', args: ['-e', 'process.exit(0)'] } },
            },
        }));
        repo.git('checkout', '-q', '-b', 'feat/flow');
    });
    afterEach(() => { repo.cleanup(); });

    const awm = (runId: string | undefined, ...args: string[]) => {
        const env: NodeJS.ProcessEnv = { ...process.env, USERPROFILE: repo.home };
        delete env.CLAUDE_CODE_SESSION_ID;
        if (runId === undefined) delete env.AWM_RUN_ID; else env.AWM_RUN_ID = runId;
        const result = spawnSync(process.execPath, [CLI, ...args], { cwd: repo.root, env, encoding: 'utf8' });
        return { code: result.status, text: `${result.stdout}${result.stderr}` };
    };
    const status = () => repo.git('status', '--porcelain', '--untracked-files=all');

    it.each([['outside', false, false], ['inside', true, true], ['from a plain shell in the checkout of', true, false]] as const)(
        '%s an open audit run: sensors, receipt, record and validation succeed', (_name, audited, hinted) => {
        let custody: string | undefined;
        if (audited) {
            custody = openRun(repo.root, openOptions()).runId;
            bindRun(repo.root, custody, '.');
        }
        const runId = hinted ? custody : undefined;
        repo.commit({ 'src/a.ts': 'export const a = 1;\n' }, 'feat: a');

        // Twice on the same commit: the second request still finds a clean tree and earns its own receipt.
        for (const args of [['sensors', 'run'], ['sensors', 'hook-fast'], ['sensors', 'run']]) {
            const run = awm(runId, ...args);
            expect({ args, code: run.code, text: run.text }).toMatchObject({ code: 0 });
            expect(run.text).not.toMatch(/no receipt|withheld/i);
            expect(status()).toBe('');
        }
        const created = awm(runId, 'change', 'new', 'flow');
        expect(created).toMatchObject({ code: 0 });
        // The narrative is the author's to write; validation rejects its placeholders.
        const record = path.join(repo.root, 'docs', 'changes', fs.readdirSync(path.join(repo.root, 'docs', 'changes'))[0]);
        fs.writeFileSync(record, fs.readFileSync(record, 'utf8').replace(/<!--\s*awm:pending[^>]*-->/g, 'none'));
        repo.git('add', 'docs/changes');
        repo.git('commit', '-q', '-m', 'docs: change record');
        const validated = awm(runId, 'change', 'validate', '--strict');
        expect({ code: validated.code, text: validated.text }).toEqual({ code: 0, text: expect.any(String) });

        if (custody !== undefined) {
            const records = readRun(repo.root, custody).events.filter((event) => event.type === 'check.result');
            expect(records.map((event) => event.data.command)).toEqual(['sensors-run', 'hook', 'sensors-run']);
            // Each cause says what capturing it cost.
            for (const record of records) expect(record.data.captureMs).toEqual(expect.any(Number));
        }
    });
});
