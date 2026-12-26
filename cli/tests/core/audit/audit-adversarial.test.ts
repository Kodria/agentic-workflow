import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { symlinkTest } from '../../helpers/platform';
import { appendRunEvents, bindRun, closeRun, observeEvent, openRun, resumeRun } from '../../../src/core/audit/binding';
import { flowFromEvents } from '../../../src/core/audit/flow-events';
import { appendSessionEvents, bindSession, resolveSession } from '../../../src/core/audit/sessions';
import { attributableAuditFiles, readRun } from '../../../src/core/audit/read';
import * as custody from '../../../src/core/audit/custody';
import { checksRequested } from '../../../src/core/audit/events';
import { spyOnGit } from '../changes/helpers';
import { makeNativeRepo } from '../../helpers/native-fixture';
import { MAX_EVENTS, looksSecret, sanitizeBranch } from '../../../src/core/audit/schema';
import { withLock } from '../../../src/core/audit/store';
import { projectFlow } from '../../../src/core/process/flow-selection';
import type { FlowDefinition } from '../../../src/core/process/flow-index';
import {
    FLOW, auditFile, auditLines, check, commonCycleDir, flowSnapshot, makeAuditRepo, openOptions, type AuditRepo,
} from '../../helpers/audit-fixture';

let repo: AuditRepo; let outside: string;
beforeEach(() => { repo = makeAuditRepo(); outside = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'awm-out-'))); });
afterEach(() => { jest.restoreAllMocks(); fs.rmSync(outside, { recursive: true, force: true }); repo.cleanup(); });

const bound = (): string => {
    const run = openRun(repo.root, openOptions());
    bindRun(repo.root, run.runId, repo.root);
    return run.runId;
};
const read = (runId: string): string => fs.readFileSync(auditFile(repo.root, runId), 'utf8');

describe('links', () => {
    symlinkTest('a symlinked audit leaf is never followed', () => {
        const runId = bound();
        const victim = path.join(outside, 'victim');
        fs.copyFileSync(auditFile(repo.root, runId), victim);
        const content = fs.readFileSync(victim, 'utf8');
        fs.rmSync(auditFile(repo.root, runId));
        fs.symlinkSync(victim, auditFile(repo.root, runId), 'file');
        expect(() => observeEvent(repo.root, runId, check('a'))).toThrow(/link/);
        expect(() => readRun(repo.root, runId)).toThrow(/link/);
        expect(fs.readFileSync(victim, 'utf8')).toBe(content);
    });

    symlinkTest.each(['docs', path.join('docs', 'awm'), path.join('docs', 'awm', 'audit')])('a symlinked %s parent in the destination is refused before writing', (link) => {
        const run = openRun(repo.root, openOptions());
        fs.mkdirSync(path.join(repo.root, path.dirname(link)), { recursive: true });
        fs.symlinkSync(outside, path.join(repo.root, link), 'dir');
        expect(() => bindRun(repo.root, run.runId, repo.root)).toThrow(/link/);
        expect(fs.readdirSync(outside)).toEqual([]);
    });

    symlinkTest('a symlinked state directory in the git common dir is refused', () => {
        fs.symlinkSync(outside, path.join(repo.root, '.git', 'awm'), 'dir');
        expect(() => openRun(repo.root, openOptions())).toThrow(/link/);
        expect(fs.readdirSync(outside)).toEqual([]);
    });
});

describe('cuts and damaged content', () => {
    test('a partial trailing line is quarantined in local state and the verified prefix survives', () => {
        const runId = bound();
        const prefix = read(runId);
        fs.appendFileSync(auditFile(repo.root, runId), '{"schema":"awm-au');
        observeEvent(repo.root, runId, check('after-cut'));
        expect(read(runId).startsWith(prefix)).toBe(true);
        expect(auditLines(repo.root, runId).map((e) => e.type)).toEqual(['run.open', 'custody.transfer', 'check.result']);
        const kept = fs.readdirSync(commonCycleDir(repo.root, runId)).filter((name) => name.startsWith('partial-'));
        expect(kept).toHaveLength(1);
        expect(fs.readFileSync(path.join(commonCycleDir(repo.root, runId), kept[0]), 'utf8')).toBe('{"schema":"awm-au');
    });

    test('a line appended before the cursor was confirmed is adopted and its retry is a duplicate', () => {
        const runId = bound();
        const real = fs.renameSync;
        const spy = jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
            if (String(to).endsWith('owner.json')) throw Object.assign(new Error('cut'), { code: 'EIO' });
            real(from, to);
        });
        expect(() => observeEvent(repo.root, runId, check('crashed'))).toThrow(/EIO/);
        spy.mockRestore();
        expect(observeEvent(repo.root, runId, check('crashed')).duplicate).toBe(true);
        expect(auditLines(repo.root, runId).filter((e) => e.operationId === 'crashed')).toHaveLength(1);
    });

    /** run.open, custody.transfer and two check results: there is history before the last line. */
    const history = (): string => {
        const runId = bound();
        observeEvent(repo.root, runId, check('first', 'fail'));
        observeEvent(repo.root, runId, check('second', 'fail'));
        return runId;
    };

    test.each([
        ['a same-length edit of an earlier result (fail to pass)', (text: string) => text.replace('"result":"fail"', '"result":"pass"')],
        ['a same-length edit of the first line', (text: string) => text.replace('"flowId":"development-process"', '"flowId":"development-procesz"')],
        ['a same-length edit of the last line', (text: string) => text.replace(/"result":"fail"(?![\s\S]*"result":"fail")/, '"result":"pass"')],
        ['two earlier lines swapped', (text: string) => { const l = text.split('\n'); [l[1], l[2]] = [l[2], l[1]]; return l.join('\n'); }],
        ['truncation to a shorter prefix', (text: string) => text.slice(0, text.indexOf('\n') + 1)],
        ['foreign complete line', (text: string) => `${text}{"hello":1}\n`],
    ])('%s is detected by append, resume and read, and left as found', (_name, damage) => {
        const runId = history();
        const damaged = damage(read(runId));
        expect(damaged).not.toBe(read(runId));
        fs.writeFileSync(auditFile(repo.root, runId), damaged);
        expect(() => observeEvent(repo.root, runId, check('x'))).toThrow(/diverg/);
        expect(() => resumeRun(repo.root, runId)).toThrow(/diverg/);
        expect(readRun(repo.root, runId).diagnostics.join(' ')).toMatch(/diverg|not a valid/);
        expect(read(runId)).toBe(damaged);
    });

    test('an earlier line of the provisional queue cannot be rewritten before the transfer', () => {
        const run = openRun(repo.root, openOptions());
        observeEvent(repo.root, run.runId, check('first', 'fail'));
        observeEvent(repo.root, run.runId, check('second', 'fail'));
        const queue = path.join(commonCycleDir(repo.root, run.runId), 'queue.jsonl');
        fs.writeFileSync(queue, fs.readFileSync(queue, 'utf8').replace('"result":"fail"', '"result":"pass"'));
        expect(readRun(repo.root, run.runId).diagnostics.join(' ')).toMatch(/diverg/);
        expect(() => bindRun(repo.root, run.runId, repo.root)).toThrow(/diverg/);
        expect(fs.existsSync(auditFile(repo.root, run.runId))).toBe(false);
    });

    test('a deleted audit file is not silently recreated', () => {
        const runId = bound();
        fs.rmSync(auditFile(repo.root, runId));
        expect(() => observeEvent(repo.root, runId, check('x'))).toThrow(/missing/);
        expect(fs.existsSync(auditFile(repo.root, runId))).toBe(false);
    });

    test('the same identity with another content diagnoses and writes nothing', () => {
        const runId = bound();
        observeEvent(repo.root, runId, check('op', 'pass'));
        const before = read(runId);
        expect(() => observeEvent(repo.root, runId, check('op', 'fail'))).toThrow(/different content/);
        expect(() => appendRunEvents(repo.root, runId, 'cli', [{ ...check('fresh'), producer: 'cli' }, { ...check('op', 'fail'), producer: 'agent' }])).toThrow(/different content/);
        expect(read(runId)).toBe(before);
        // A CLI event has its own producer: the agent cannot take its identity first.
        expect(appendRunEvents(repo.root, runId, 'cli', [check('op', 'fail')])[0].duplicate).toBe(false);
    });

    test('reading untrusted content reports bad, duplicated, conflicting and incomplete lines without echoing them', () => {
        const runId = bound();
        const [first, second] = read(runId).split('\n');
        const conflicting = second.replace('"toBranch":"main"', '"toBranch":"evil"');
        fs.writeFileSync(auditFile(repo.root, runId), [first, second, second, conflicting, 'SECRET garbage', `{"a":${'['.repeat(20000)}`, ''].join('\r\n') + '{"cut');
        const result = readRun(repo.root, runId);
        expect(result.events.map((e) => e.type)).toEqual(['run.open', 'custody.transfer']);
        expect(result.diagnostics).toHaveLength(5);
        expect(result.diagnostics.join(' ')).not.toMatch(/SECRET|evil|cut\b/);
    });

    test('an oversized file is refused before it is read into memory', () => {
        const runId = bound();
        fs.truncateSync(auditFile(repo.root, runId), 17 * 1024 * 1024);
        expect(() => readRun(repo.root, runId)).toThrow(/limit/);
        expect(() => observeEvent(repo.root, runId, check('x'))).toThrow(/limit/);
    });

    test('a corrupt cycle record is preserved and blocks instead of being rebuilt', () => {
        const runId = bound();
        const record = path.join(commonCycleDir(repo.root, runId), 'owner.json');
        fs.writeFileSync(record, '{"schema":"awm-cycle-owner/v1"');
        expect(() => resumeRun(repo.root, runId)).toThrow(/invalid/);
        expect(fs.readFileSync(record, 'utf8')).toBe('{"schema":"awm-cycle-owner/v1"');
    });

    test('a cut while opening leaves no run behind', () => {
        jest.spyOn(fs, 'renameSync').mockImplementation(() => { throw Object.assign(new Error('cut'), { code: 'EIO' }); });
        expect(() => openRun(repo.root, openOptions())).toThrow(/EIO/);
        jest.restoreAllMocks();
        const cycles = path.join(repo.root, '.git', 'awm', 'cycles');
        for (const name of fs.readdirSync(cycles)) expect(() => resumeRun(repo.root, name)).toThrow(/not found/);
        expect(() => bindRun(repo.root, openRun(repo.root, openOptions()).runId, repo.root)).not.toThrow();
    });
});

describe('concurrency and locks', () => {
    const lockOf = (runId: string): string => path.join(commonCycleDir(repo.root, runId), 'lock');

    test('a lock left by a dead process or cut before being written is reclaimed', () => {
        const runId = bound();
        fs.writeFileSync(lockOf(runId), JSON.stringify({ pid: 2 ** 22 + 12345, host: os.hostname(), nonce: 'dead' }));
        observeEvent(repo.root, runId, check('after-dead'));
        fs.writeFileSync(lockOf(runId), '');
        const old = new Date(Date.now() - 120_000);
        fs.utimesSync(lockOf(runId), old, old);
        observeEvent(repo.root, runId, check('after-empty'));
        expect(fs.existsSync(lockOf(runId))).toBe(false);
    });

    test('a lock of a live process or another host is respected', () => {
        const file = path.join(outside, 'lock');
        for (const holder of [{ pid: process.pid, host: os.hostname(), nonce: 'a' }, { pid: 1, host: 'elsewhere', nonce: 'b' }]) {
            fs.writeFileSync(file, JSON.stringify(holder));
            expect(() => withLock(file, () => 'entered', 60)).toThrow(/lock is held/);
            expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(holder);
        }
    });

    test('a writer whose lock was taken away does not publish', () => {
        const file = path.join(outside, 'lock');
        expect(() => withLock(file, (assertHeld) => { fs.writeFileSync(file, 'someone else'); assertHeld(); })).toThrow(/lock was lost/);
        expect(fs.readFileSync(file, 'utf8')).toBe('someone else');
    });

    test('concurrent processes append to one run without losing, mixing or repeating lines', async () => {
        const runId = bound();
        const script = `
            require('ts-node').register({ transpileOnly: true });
            const { observeEvent } = require(${JSON.stringify(path.resolve(__dirname, '../../../src/core/audit/binding'))});
            for (let i = 0; i < 8; i++) observeEvent(${JSON.stringify(repo.root)}, ${JSON.stringify(runId)}, { type: 'check.result', operationId: process.argv[1] + '-' + i, data: { checkId: 'c', result: 'pass' } });
        `;
        await Promise.all(['w1', 'w2', 'w3', 'w4'].map((worker) => new Promise<void>((resolve, reject) => {
            const child = spawn(process.execPath, ['-e', script, worker], { cwd: path.resolve(__dirname, '../../..'), stdio: ['ignore', 'ignore', 'pipe'] });
            let stderr = '';
            child.stderr.on('data', (chunk) => { stderr += chunk; });
            child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(stderr))));
        })));
        const events = auditLines(repo.root, runId);
        expect(events).toHaveLength(2 + 32);
        expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
        expect(new Set(events.map((e) => e.eventId)).size).toBe(events.length);
        expect(readRun(repo.root, runId).diagnostics).toEqual([]);
    }, 120_000);
});

describe('branches, sizes and the frozen flow', () => {
    test('a branch that looks like a credential is persisted as an opaque reference', () => {
        const token = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
        repo.git('checkout', '-q', '-b', `feat/${token}`);
        const runId = bound();
        expect(read(runId)).not.toContain(token);
        expect(auditLines(repo.root, runId).every((e) => String(e.branch).startsWith('redacted:'))).toBe(true);
        expect(sanitizeBranch('claude/keen-allen-dp8erb')).toBe('claude/keen-allen-dp8erb');
        expect(sanitizeBranch('feature/añadir-autenticación')).toBe('feature/añadir-autenticación');
        expect(looksSecret('PostImplementationQualityAssuranceReview')).toBe(false);
    });

    test('a large flow is split into numbered run.open events under 64 KiB and reassembled', () => {
        const names = Array.from({ length: 200 }, (_, i) => `step-${String(i).padStart(3, '0')}-${'x'.repeat(40)}`);
        const large: FlowDefinition = {
            flowId: 'large', revision: 3,
            steps: names.map((id, i) => ({ id, phase: 'build', after: names.slice(Math.max(0, i - 8), i), alternatives: [], repeat: 'once', when: { all: ['plan.required', { not: 'ui.changed' }] }, kind: 'required' })),
        };
        const run = openRun(repo.root, { flow: flowSnapshot(large), cliVersion: '9.24.3', indexDigest: null });
        bindRun(repo.root, run.runId, repo.root);
        const lines = read(run.runId).split('\n').filter(Boolean);
        expect(lines.filter((line) => line.includes('"run.open"')).length).toBeGreaterThan(1);
        expect(Math.max(...lines.map((line) => Buffer.byteLength(line)))).toBeLessThanOrEqual(64 * 1024);
        expect(flowFromEvents(readRun(repo.root, run.runId).events)?.steps).toEqual(large.steps);
    });

    test('the frozen flow is rebuilt from the file and an agent route never relaxes an obligation', () => {
        const runId = bound();
        appendRunEvents(repo.root, runId, 'cli', [{ type: 'route', operationId: 'r1', data: { fact: 'fix.requested', value: true } }]);
        observeEvent(repo.root, runId, { type: 'route', operationId: 'r2', data: { fact: 'fix.requested', value: false } });
        const snapshot = flowFromEvents(readRun(repo.root, runId).events)!;
        expect(snapshot.digest).toBe(flowSnapshot(FLOW).digest);
        expect(projectFlow(snapshot).steps.find((step) => step.id === 'tdd')?.status).toBe('required');
    });

    test('a flow exception whose provenance is a path is rejected at open', () => {
        const exception = { flowId: FLOW.flowId, revision: 1, stepId: 'tdd', reason: 'team-policy', source: '/home/alice/policy.json' };
        expect(() => openRun(repo.root, { flow: flowSnapshot(FLOW, [exception]), cliVersion: '9.24.3', indexDigest: null })).toThrow(/flow/);
    });

    test('a closed run frees its root and accepts nothing else', () => {
        const runId = bound();
        closeRun(repo.root, runId);
        closeRun(repo.root, runId);
        expect(() => observeEvent(repo.root, runId, check('x'))).toThrow(/closed/);
        expect(() => resumeRun(repo.root, runId)).toThrow(/closed/);
        expect(() => bound()).not.toThrow();
    });

    test('destinations must be the root of a registered worktree that descends from the base', () => {
        const run = openRun(repo.root, openOptions());
        fs.mkdirSync(path.join(repo.root, 'sub'));
        const unrelated = repo.worktree('feat/unrelated');
        repo.git('-C', unrelated, 'checkout', '-q', '--orphan', 'orphan');
        repo.git('-C', unrelated, 'commit', '-q', '-m', 'chore: orphan');
        for (const target of ['sub', outside, path.join(repo.root, '.git'), 'missing', unrelated]) {
            expect(() => bindRun(repo.root, run.runId, target)).toThrow(/destination/);
        }
    });
});

describe('self-review regressions', () => {
    test('a lowercase credential cannot travel as a phase, step or plan slug', () => {
        const runId = bound();
        const before = read(runId);
        for (const field of ['phase', 'step']) {
            expect(() => observeEvent(repo.root, runId, { ...check(field), [field]: 'sk-ant-api03-zq9xyt7abcdef123456789' })).toThrow(/not an accepted value/);
        }
        expect(read(runId)).toBe(before);
    });

    test('a relative --worktree is resolved from the directory the command runs in', () => {
        const run = openRun(repo.root, openOptions());
        const destination = repo.worktree('feat/relative');
        const sub = path.join(repo.root, 'nested', 'deeper');
        fs.mkdirSync(sub, { recursive: true });
        expect(bindRun(sub, run.runId, path.relative(sub, destination)).root).toBe(destination);
    });

    test('a run whose root was removed does not own the directory that reuses its identity', () => {
        const first = openRun(repo.root, openOptions());
        const gone = repo.worktree('feat/gone');
        bindRun(repo.root, first.runId, gone);
        const moved = `${gone}-moved`;
        // Same directory identity under another path: what inode reuse looks like.
        fs.renameSync(gone, moved);
        repo.git('worktree', 'repair', moved);
        const second = openRun(repo.root, openOptions());
        expect(bindRun(repo.root, second.runId, moved).state).toBe('bound');
    });

    test('temporary files left by a cut publication do not stay next to the versioned record', () => {
        const run = openRun(repo.root, openOptions());
        const directory = path.join(repo.root, 'docs', 'awm', 'audit');
        fs.mkdirSync(directory, { recursive: true });
        for (const name of [`${run.runId}.jsonl.1.abcd.tmp`, `.${run.runId}.jsonl.1.abcd.tmp`, 'unrelated.tmp']) fs.writeFileSync(path.join(directory, name), 'x');
        bindRun(repo.root, run.runId, repo.root);
        expect(fs.readdirSync(directory).sort()).toEqual([`${run.runId}.jsonl`, 'unrelated.tmp'].sort());
    });

    test('a flood of agent routes neither breaks the reconstruction nor hides what the CLI decided', () => {
        const events = readRun(repo.root, bound()).events;
        const route = (origin: 'agent' | 'cli', value: boolean) => ({ ...events[0], type: 'route' as const, origin, data: { fact: 'fix.requested', value } });
        const flood = [...Array.from({ length: 5000 }, (_, i) => route('agent', i % 2 === 0)), route('cli', true)];
        const snapshot = flowFromEvents([...events, ...flood])!;
        expect(projectFlow(snapshot).steps.find((step) => step.id === 'tdd')).toMatchObject({ status: 'required', decidedBy: ['cli'] });
    });
});

test('a CRLF checkout of the verified record is restored and keeps accepting events; an edited one does not', () => {
    const runId = bound();
    const crlf = read(runId).replace(/\n/g, '\r\n');
    fs.writeFileSync(auditFile(repo.root, runId), crlf);
    observeEvent(repo.root, runId, check('after-checkout'));
    expect(read(runId)).not.toContain('\r');
    expect(readRun(repo.root, runId).diagnostics).toEqual([]);
    const edited = read(runId).replace('custody.transfer', 'custody.tampered').replace(/\n/g, '\r\n');
    fs.writeFileSync(auditFile(repo.root, runId), edited);
    expect(() => observeEvent(repo.root, runId, check('y'))).toThrow(/diverg/);
    expect(read(runId)).toBe(edited);
});

describe('custody records and verifies the branch (design section 4)', () => {
    const record = (runId: string): { branch: string | null } =>
        JSON.parse(fs.readFileSync(path.join(commonCycleDir(repo.root, runId), 'owner.json'), 'utf8'));

    test('owner.json keeps the emitter branch and then the bound branch', () => {
        const run = openRun(repo.root, openOptions());
        expect(record(run.runId).branch).toBe('main');
        bindRun(repo.root, run.runId, repo.worktree('feat/owned'));
        expect(record(run.runId).branch).toBe('feat/owned');
    });

    test('bind is refused once the emitter left the branch the run was opened from', () => {
        const run = openRun(repo.root, openOptions());
        const destination = repo.worktree('feat/dest');
        repo.git('checkout', '-q', '-b', 'other-work');
        expect(() => bindRun(repo.root, run.runId, destination)).toThrow(/branch/);
        expect(fs.existsSync(auditFile(destination, run.runId))).toBe(false);
        repo.git('checkout', '-q', 'main');
        expect(bindRun(repo.root, run.runId, destination).state).toBe('bound');
    });

    test('the current checkout binds after the execution branch is created, and the new branch is recorded', () => {
        const run = openRun(repo.root, openOptions());
        repo.git('checkout', '-q', '-b', 'feat/execution');
        expect(bindRun(repo.root, run.runId, repo.root).state).toBe('bound');
        expect(record(run.runId).branch).toBe('feat/execution');
        const transfer = auditLines(repo.root, run.runId).find((event) => event.type === 'custody.transfer')!;
        expect(transfer.data).toMatchObject({ fromBranch: 'main', toBranch: 'feat/execution' });
        expect(bindRun(repo.root, run.runId, repo.root).state).toBe('bound');
    });

    test('a run opened on a detached HEAD moves elsewhere only while the emitter stays detached', () => {
        repo.git('checkout', '-q', '--detach');
        const run = openRun(repo.root, openOptions());
        expect(record(run.runId).branch).toBeNull();
        const destination = repo.worktree('feat/elsewhere');
        repo.git('checkout', '-q', 'main');
        expect(() => bindRun(repo.root, run.runId, destination)).toThrow(/branch/);
        expect(bindRun(repo.root, run.runId, repo.root).state).toBe('bound');
        expect(record(run.runId).branch).toBe('main');
    });

    test('an interrupted transfer and a repeated bind require the recorded destination branch', () => {
        const run = openRun(repo.root, openOptions());
        const destination = repo.worktree('feat/moving');
        jest.spyOn(fs, 'linkSync').mockImplementationOnce(() => { throw Object.assign(new Error('cut'), { code: 'EIO' }); });
        expect(() => bindRun(repo.root, run.runId, destination)).toThrow(/EIO/);
        repo.git('-C', destination, 'checkout', '-q', '-b', 'feat/switched');
        expect(() => resumeRun(destination, run.runId)).toThrow(/branch/);
        expect(() => bindRun(repo.root, run.runId, destination)).toThrow(/branch/);
        expect(fs.existsSync(auditFile(destination, run.runId))).toBe(false);
        repo.git('-C', destination, 'checkout', '-q', 'feat/moving');
        expect(bindRun(repo.root, run.runId, destination).state).toBe('bound');
        repo.git('-C', destination, 'checkout', '-q', 'feat/switched');
        expect(() => bindRun(repo.root, run.runId, destination)).toThrow(/branch/);
    });
});

test.each(['dev', '9.25.0-rc.1+build.5', ''])('a CLI version outside the semver shape (%p) is recorded as unknown, not a reason to fail open', (cliVersion) => {
    const run = openRun(repo.root, { ...openOptions(), cliVersion });
    bindRun(repo.root, run.runId, repo.root);
    expect((auditLines(repo.root, run.runId)[0].data as { cliVersion: unknown }).cliVersion).toBeNull();
});

test.each(['mi registro/skills/development-process', 'equipo-ñandú/skills/development-process'])(
    'a source label outside the safe shape (%s) is kept as a digest and the run still opens and reads back', (source) => {
        const options = openOptions();
        const run = openRun(repo.root, { ...options, flow: { ...options.flow, source } });
        bindRun(repo.root, run.runId, repo.root);
        expect(fs.readFileSync(auditFile(repo.root, run.runId), 'utf8')).not.toContain(source.split('/')[0]);
        expect(flowFromEvents(readRun(repo.root, run.runId).events)?.source).toMatch(/^sha256:[0-9a-f]{64}$/);
    },
);

describe('reads that collide with a writer', () => {
    /** Another process atomically replaces the file between its inspection and its open. */
    const replaceOnOpen = (match: (file: string) => boolean): void => {
        const open = fs.openSync;
        let done = false;
        jest.spyOn(fs, 'openSync').mockImplementation((file, flags, mode) => {
            if (!done && typeof flags === 'number' && (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR)) === 0 && match(String(file))) {
                done = true;
                fs.writeFileSync(`${String(file)}.swap`, fs.readFileSync(file));
                fs.renameSync(`${String(file)}.swap`, file);
            }
            return open(file, flags, mode);
        });
    };
    const session = (): string => {
        const runId = bound();
        bindSession(repo.root, runId, 'claude-code', 'session-1');
        return runId;
    };

    test.each([
        ['the session index', (file: string) => file.includes(`${path.sep}sessions${path.sep}`)],
        ['the custody record', (file: string) => file.endsWith('owner.json')],
    ])('a replaced %s is read again instead of losing the hook event', (_name, match) => {
        session();
        replaceOnOpen(match);
        expect(resolveSession(repo.root, 'claude-code', 'session-1').ok).toBe(true);
        jest.restoreAllMocks();
        replaceOnOpen(match);
        expect(appendSessionEvents(repo.root, 'claude-code', 'session-1', 'provider', [check('hook')])).toHaveLength(1);
    });

    test.each([['owner.json'], ['.jsonl']])('reading a run survives a replaced %s', (suffix) => {
        const runId = session();
        replaceOnOpen((file) => file.endsWith(suffix));
        expect(readRun(repo.root, runId)).toMatchObject({ runId, diagnostics: [] });
    });

    test('concurrent hook writers and a reader lose no event and see no spurious problem', async () => {
        const runId = session();
        const root = path.resolve(__dirname, '../../..');
        const load = (name: string): string => `require(${JSON.stringify(path.join(root, 'src/core/audit', name))})`;
        const setup = "require('ts-node').register({ transpileOnly: true });";
        const writer = `${setup}
            const { appendSessionEvents } = ${load('sessions')};
            for (let i = 0; i < 20; i++) appendSessionEvents(${JSON.stringify(repo.root)}, 'claude-code', 'session-1', 'provider',
                [{ type: 'check.result', operationId: process.argv[1] + '-' + i, data: { checkId: 'unit', result: 'pass' } }]);
        `;
        const reader = `${setup}
            const { resolveSession } = ${load('sessions')};
            const { readRun } = ${load('read')};
            const stop = ${JSON.stringify(path.join(repo.root, '.stop-reader'))};
            for (let i = 0; i < 2000 && !require('fs').existsSync(stop); i++) {
                const resolved = resolveSession(${JSON.stringify(repo.root)}, 'claude-code', 'session-1');
                if (!resolved.ok) throw new Error('unresolved ' + resolved.reason);
                const read = readRun(${JSON.stringify(repo.root)}, ${JSON.stringify(runId)});
                if (read.diagnostics.length) throw new Error(read.diagnostics.join(';'));
            }
        `;
        const run = (script: string, name: string) => new Promise<void>((resolve, reject) => {
            const child = spawn(process.execPath, ['-e', script, name], { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] });
            let stderr = '';
            child.stderr.on('data', (chunk) => { stderr += chunk; });
            child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(stderr))));
        });
        const reading = run(reader, 'reader');
        await Promise.all(['w1', 'w2', 'w3', 'w4'].map((name) => run(writer, name)));
        fs.writeFileSync(path.join(repo.root, '.stop-reader'), '');
        await reading;
        expect(auditLines(repo.root, runId)).toHaveLength(2 + 80);
    }, 180_000);
});

test('a 16 MiB file of empty lines is reported without parsing all of it', () => {
    const runId = '11111111-1111-4111-8111-111111111111';
    fs.mkdirSync(path.dirname(auditFile(repo.root, runId)), { recursive: true });
    fs.writeFileSync(auditFile(repo.root, runId), Buffer.alloc(16 * 1024 * 1024, 0x0a));
    const started = Date.now();
    const result = readRun(repo.root, runId);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(result.diagnostics).toHaveLength(51);
    expect(result.diagnostics.at(-1)).toMatch(/not checked/);
}, 120_000);

describe('another run with an unreadable custody record', () => {
    const corrupt = (runId: string, change: (text: string) => string): void => {
        const file = path.join(commonCycleDir(repo.root, runId), 'owner.json');
        fs.writeFileSync(file, change(fs.readFileSync(file, 'utf8')));
    };
    const elsewhere = (): string => {
        const other = openRun(repo.root, openOptions());
        bindRun(repo.root, other.runId, repo.worktree('feat/other'));
        return other.runId;
    };

    test('does not block a destination it provably does not claim', () => {
        const other = elsewhere();
        corrupt(other, (text) => text.replace('awm-cycle-owner/v1', 'awm-cycle-owner/v9'));
        expect(() => bound()).not.toThrow();
    });

    test.each([
        ['truncated', (text: string) => text.slice(0, 40)],
        ['without a root', (text: string) => text.replace('"root":', '"toor":')],
    ])('%s blocks the bind and names the run', (_name, change) => {
        const other = elsewhere();
        corrupt(other, change);
        expect(() => bound()).toThrow(other);
    });

    test('that claims the destination blocks the bind and names the run', () => {
        const other = openRun(repo.root, openOptions());
        const destination = repo.worktree('feat/claimed');
        bindRun(repo.root, other.runId, destination);
        corrupt(other.runId, (text) => text.replace('awm-cycle-owner/v1', 'awm-cycle-owner/v9'));
        const run = openRun(repo.root, openOptions());
        expect(() => bindRun(repo.root, run.runId, destination)).toThrow(other.runId);
        expect(() => resumeRun(destination, other.runId)).toThrow(other.runId);
    });
});

test('a clone with no cursor rejects a stored finding id that is not in its canonical form', () => {
    const runId = bound();
    observeEvent(repo.root, runId, { type: 'finding', operationId: 'f1', data: { reviewId: 'r1', findingId: 'F1', severity: 'minor' } });
    fs.writeFileSync(auditFile(repo.root, runId), read(runId).replace('"findingId":"F1"', '"findingId":"9f8c2a7b4d1e6f3a5c0b9d8e7f6a5b4c"'));
    fs.rmSync(path.join(repo.root, '.git', 'awm'), { recursive: true, force: true });
    const result = readRun(repo.root, runId);
    expect(result.custody).toBe('none');
    expect(result.diagnostics.join(' ')).toMatch(/not a valid/);
    expect(JSON.stringify(result.events)).not.toContain('findingId');
});

describe('the audit files a fingerprint may discount (design 9)', () => {
    let repo: ReturnType<typeof makeNativeRepo>;
    let audit: string;
    const name = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
    beforeEach(() => { repo = makeNativeRepo(); audit = path.join(repo.root, 'docs', 'awm', 'audit'); });
    afterEach(() => { jest.restoreAllMocks(); repo.cleanup(); });
    const current = () => `docs/awm/audit/${repo.runId}.jsonl`;

    it('keeps the current run among hundreds of records from elsewhere, resolving the checkout once', () => {
        for (let index = 0; index < 300; index++) fs.writeFileSync(path.join(audit, `${name(index)}.jsonl`), '{}\n');
        const resolved = jest.spyOn(custody, 'checkoutAt');
        expect(attributableAuditFiles(repo.root)).toEqual([current()]);
        expect(resolved).toHaveBeenCalledTimes(1);
    });

    it('caps only what it may discount, and never drops the open run of this checkout', () => {
        const cycles = path.join(repo.root, '.git', 'awm', 'cycles');
        const owner = JSON.parse(fs.readFileSync(path.join(cycles, repo.runId, 'owner.json'), 'utf8'));
        const content = fs.readFileSync(path.join(audit, `${repo.runId}.jsonl`));
        for (let index = 0; index < 270; index++) {
            fs.mkdirSync(path.join(cycles, name(index)));
            fs.writeFileSync(path.join(cycles, name(index), 'owner.json'), JSON.stringify({ ...owner, runId: name(index), state: 'closed' }));
            fs.writeFileSync(path.join(audit, `${name(index)}.jsonl`), content);
        }
        const old = new Date(Date.now() - 3_600_000);
        fs.utimesSync(path.join(audit, `${repo.runId}.jsonl`), old, old);
        const files = attributableAuditFiles(repo.root);
        expect(files).toHaveLength(256);
        expect(files).toContain(current());
    });
});

describe('held records stay inside the log cap', () => {
    const facts = (batch: number) => Array.from({ length: 64 }, (_, index) => check(`held-${batch}-${index}`));
    const heldPath = (runId: string): string => path.join(commonCycleDir(repo.root, runId), 'held.jsonl');
    const count = (file: string): number => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length;

    test('recording is refused before the pending facts can fill the log', () => {
        const runId = bound();
        let refused: unknown;
        for (let batch = 0; batch < 157 && refused === undefined; batch++) {
            try { appendRunEvents(repo.root, runId, 'cli', facts(batch), { held: true }); } catch (error) { refused = error; }
        }
        expect(refused).toMatchObject({ code: 'limit-exceeded' });
        const held = count(heldPath(runId));

        resumeRun(repo.root, runId);
        observeEvent(repo.root, runId, check('ordinary'));

        expect(fs.existsSync(heldPath(runId))).toBe(false);
        expect(count(auditFile(repo.root, runId))).toBeGreaterThan(held);
        expect(count(auditFile(repo.root, runId))).toBeLessThan(MAX_EVENTS);
    }, 120_000);

    test('a pending file already over the cap drains what fits and never fails an ordinary event', () => {
        const runId = bound();
        appendRunEvents(repo.root, runId, 'cli', [check('seed')], { held: true });
        const line = fs.readFileSync(heldPath(runId), 'utf8');
        fs.writeFileSync(heldPath(runId), Array.from({ length: MAX_EVENTS + 48 }, (_, index) => line.replace('seed', `seed-${index}`)).join(''));

        resumeRun(repo.root, runId);
        const first = count(auditFile(repo.root, runId));
        observeEvent(repo.root, runId, check('ordinary-1'));
        resumeRun(repo.root, runId);
        closeRun(repo.root, runId);

        expect(first).toBeLessThan(MAX_EVENTS);
        expect(count(auditFile(repo.root, runId))).toBe(first + 2);
        // What did not fit is not lost: it stays pending and visible.
        const pending = count(heldPath(runId));
        expect(pending).toBeGreaterThan(48);
        expect(readRun(repo.root, runId).events).toHaveLength(first + 2 + pending);
    }, 120_000);
});

// The per-edit hook asks for its checks to be recorded: where no run ever wrote a record, that costs no process.
describe('attribution by local custody', () => {
    it('asks Git nothing in a checkout that holds no run record', () => {
        fs.mkdirSync(path.join(repo.root, 'src'));
        const saved = { run: process.env.AWM_RUN_ID, session: process.env.CLAUDE_CODE_SESSION_ID };
        delete process.env.AWM_RUN_ID;
        delete process.env.CLAUDE_CODE_SESSION_ID;
        const git = spyOnGit();
        try {
            expect(checksRequested(path.join(repo.root, 'src'), 'hook', [{ name: 'unit', result: 'pass', reason: 'unknown-inputs', process: true }])).toBe(false);
            expect(git.calls).toEqual([]);
        } finally {
            git.restore();
            if (saved.run !== undefined) process.env.AWM_RUN_ID = saved.run;
            if (saved.session !== undefined) process.env.CLAUDE_CODE_SESSION_ID = saved.session;
        }
    });
});
