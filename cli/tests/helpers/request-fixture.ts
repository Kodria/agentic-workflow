// A committed repository with one real project sensor and a bound audit run, for what each request records.
import fs from 'fs';
import path from 'path';
import { bindRun, openRun } from '../../src/core/audit/binding';
import { readRun } from '../../src/core/audit/read';
import { makeAuditRepo, openOptions, type AuditRepo } from './audit-fixture';

export interface RequestRepo extends AuditRepo {
    runId: string;
    /** The `check.result` data of the run, in order. */
    records: () => Array<Record<string, unknown>>;
    status: () => string;
}

export function makeRequestRepo(): RequestRepo {
    const repo = makeAuditRepo();
    const savedRunId = process.env.AWM_RUN_ID;
    repo.commit({ 'package.json': '{}' }, 'chore: package');
    fs.mkdirSync(path.join(repo.root, '.awm'), { recursive: true });
    fs.writeFileSync(path.join(repo.root, '.awm', 'sensors.json'), JSON.stringify({
        schemaVersion: 3, mode: 'project-sensors', pack: null, sensors: {
            unit: { source: 'project', enabled: true, fast: true, formatter: 'exit-code', command: { executable: 'node', resolution: 'path', args: ['-e', 'process.exit(0)'] } },
        },
    }));
    const { runId } = openRun(repo.root, openOptions());
    bindRun(repo.root, runId, '.');
    repo.git('add', '-A');
    repo.git('commit', '-q', '-m', 'chore: audit custody');
    process.env.AWM_RUN_ID = runId;
    const cleanup = () => {
        if (savedRunId === undefined) delete process.env.AWM_RUN_ID; else process.env.AWM_RUN_ID = savedRunId;
        repo.cleanup();
    };
    return {
        ...repo, runId, cleanup,
        records: () => readRun(repo.root, runId).events.filter((event) => event.type === 'check.result').map((event) => event.data as Record<string, unknown>),
        status: () => repo.git('status', '--porcelain', '--untracked-files=all'),
    };
}
