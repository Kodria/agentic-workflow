import fs from 'fs';
import path from 'path';
import os from 'os';
import { initJournal, readJournal, writeJournal, appendEvent } from '../../../src/core/journal/store';
import { statePath, journalDir, requestsDir, acksDir, logsDir, exportDir, eventsPath } from '../../../src/core/journal/paths';
import { runExecWrapper } from '../../../src/commands/job/exec-wrapper';
import { computeFingerprint } from '../../../src/core/journal/fingerprint';
import { consumePendingRequests } from '../../../src/commands/watch/apply';
import { emitRequest } from '../../../src/core/journal/requests';
import { gateCheckResult } from '../../../src/commands/job/gate';
import { observeEvent } from '../../../src/core/audit/binding';
import { recordLocalFacts } from '../../../src/core/audit/events';
import { readRun } from '../../../src/core/audit/read';
import { accountUsage } from '../../../src/core/audit/usage';
import { makeNativeRepo, type NativeRepo } from '../../helpers/native-fixture';
import { programName } from '../../helpers/program-name';

describe('journal store', () => {
    let repo: string;
    beforeEach(() => { repo = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-store-')); });
    afterEach(() => { fs.rmSync(repo, { recursive: true, force: true }); });

    test('initJournal crea 0700/0600 y estado inicial valido (R1.2)', () => {  // verifies R1.2
        initJournal(repo, 'rama');
        const dir = journalDir(repo, 'rama');
        // Windows fs.chmod can only toggle the read-only attribute, not set granular
        // POSIX bits -- see tests/core/atomic-file.test.ts (files, confirmed against
        // real windows-latest CI) and tests/core/install-transaction.test.ts
        // (directories, same reasoning) for the 0o666/0o777 shapes.
        // Confirmed against real windows-latest CI (2026-08-08): directories get the same
        // 0o666 shape as files there, not 0o777 as first reasoned.
        expect(fs.statSync(dir).mode & 0o777).toBe(process.platform === 'win32' ? 0o666 : 0o700);
        expect(fs.statSync(statePath(repo, 'rama')).mode & 0o777).toBe(process.platform === 'win32' ? 0o666 : 0o600);
        const r = readJournal(repo, 'rama');
        expect(r.corrupt).toBe(false);
        expect(r.state!.revision).toBe(0);
    });

    test('initJournal es idempotente cuando el arbol de journal ya existe', () => {
        initJournal(repo, 'rama');

        expect(() => initJournal(repo, 'rama')).not.toThrow();
        expect(readJournal(repo, 'rama')).toMatchObject({ corrupt: false, state: { revision: 0 } });
    });

    test('writeJournal incrementa revision y rechaza revision vieja (R1.2)', () => {  // verifies R1.2
        initJournal(repo, 'rama');
        const s1 = readJournal(repo, 'rama').state!;
        writeJournal(repo, 'rama', s1);                       // rev 0 -> 1
        const s2 = readJournal(repo, 'rama').state!;
        expect(s2.revision).toBe(1);
        expect(() => writeJournal(repo, 'rama', s1)).toThrow(/revision/);  // CAS: s1 quedo vieja
    });

    test('nextAction persiste estructurado (R1.5)', () => {                // verifies R1.5
        initJournal(repo, 'rama');
        const s = readJournal(repo, 'rama').state!;
        s.cycle.nextAction = { actionId: 'a1', type: 'implement-task', target: 'T1', preconditions: [], attempt: 1, state: 'pending' };
        writeJournal(repo, 'rama', s);
        expect(readJournal(repo, 'rama').state!.cycle.nextAction!.actionId).toBe('a1');
    });

    test('estado corrupto se reporta, jamas se descarta en silencio (R1.6)', () => {  // verifies R1.6
        initJournal(repo, 'rama');
        fs.writeFileSync(statePath(repo, 'rama'), 'null');    // JSON valido, shape invalido
        const r = readJournal(repo, 'rama');
        expect(r.corrupt).toBe(true);
        expect(r.state).toBeNull();
        fs.writeFileSync(statePath(repo, 'rama'), '{roto');   // sintaxis invalida
        expect(readJournal(repo, 'rama').corrupt).toBe(true);
    });

    test('rechaza un state.json symlink sin leer el destino externo', () => {
        initJournal(repo, 'rama');
        const outside = path.join(repo, 'outside.json');
        fs.writeFileSync(outside, fs.readFileSync(statePath(repo, 'rama')));
        fs.rmSync(statePath(repo, 'rama'));
        fs.symlinkSync(outside, statePath(repo, 'rama'));
        expect(readJournal(repo, 'rama')).toMatchObject({ state: null, corrupt: true });
    });

    test('initJournal rechaza un padre .awm symlink sin crear journal fuera del repo', () => {
        const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-store-outside-'));
        try {
            fs.symlinkSync(outside, path.join(repo, '.awm'));
            expect(() => initJournal(repo, 'rama')).toThrow(/symlink/i);
            expect(fs.existsSync(path.join(outside, 'journal'))).toBe(false);
        } finally { fs.rmSync(outside, { recursive: true, force: true }); }
    });

    test.each([
        ['.awm', (root: string) => path.join(root, '.awm')],
        ['journal', (root: string) => path.join(root, '.awm', 'journal')],
        ['branch', (root: string) => journalDir(root, 'rama')],
        ['requests', (root: string) => requestsDir(root, 'rama')],
        ['acks', (root: string) => acksDir(root, 'rama')],
        ['logs', (root: string) => logsDir(root, 'rama')],
        ['export', (root: string) => exportDir(root, 'rama')],
    ])('initJournal rechaza el segmento symlink %s', (_name, segment) => {
        const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-store-outside-'));
        const target = segment(repo);
        try {
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.symlinkSync(outside, target);

            expect(() => initJournal(repo, 'rama')).toThrow(/symlink/i);
            expect(fs.readdirSync(outside)).toEqual([]);
        } finally { fs.rmSync(outside, { recursive: true, force: true }); }
    });

    test('normaliza campos aditivos de snapshots schema 1 sin certificar evidencia legacy', () => {
        initJournal(repo, 'rama');
        const legacy = readJournal(repo, 'rama').state! as unknown as Record<string, unknown>;
        delete legacy.requestProblems;
        delete legacy.custodyDecisions;
        delete (legacy.cycle as Record<string, unknown>).nextAction;
        (legacy.verdicts as unknown[]).push({ id: 'v-old', obligationId: 'o-old', result: 'pass', detail: 'legacy', receivedAt: new Date().toISOString() });
        fs.writeFileSync(statePath(repo, 'rama'), JSON.stringify(legacy));
        const read = readJournal(repo, 'rama');
        expect(read.corrupt).toBe(false);
        expect(read.state!.requestProblems).toEqual([]);
        expect(read.state!.cycle.nextAction?.actionId).toBe('bootstrap-cycle');
        expect(read.state!.verdicts[0]).toEqual(expect.objectContaining({ fingerprint: '', argv: [], paths: [], cwd: '.' }));
    });

    test('appendEvent agrega lineas de auditoria best-effort (R4.6)', () => {  // verifies R4.6
        initJournal(repo, 'rama');
        appendEvent(repo, 'rama', { kind: 'generation-launched', n: 1 });
        appendEvent(repo, 'rama', { kind: 'request-rejected-stale' });
        const lines = fs.readFileSync(eventsPath(repo, 'rama'), 'utf8').trim().split('\n');
        expect(lines).toHaveLength(2);
        expect(JSON.parse(lines[0]).kind).toBe('generation-launched');
        expect(typeof JSON.parse(lines[0]).at).toBe('string');
    });

    test('appendEvent no sigue un events.jsonl symlink externo', () => {
        initJournal(repo, 'rama');
        const outside = path.join(repo, 'outside-events.jsonl');
        fs.writeFileSync(outside, 'outside\n');
        fs.symlinkSync(outside, eventsPath(repo, 'rama'));
        appendEvent(repo, 'rama', { kind: 'must-not-escape' });
        expect(fs.readFileSync(outside, 'utf8')).toBe('outside\n');
    });

    test('writeJournal rechaza un estado propuesto con forma invalida, nunca lo persiste (R1.6)', () => {  // verifies R1.6
        initJournal(repo, 'rama');
        const s = readJournal(repo, 'rama').state!;
        const malformed = { ...s } as unknown as Record<string, unknown>;
        delete malformed.tasks;
        expect(() => writeJournal(repo, 'rama', malformed as any)).toThrow(/forma invalida/);
        // el journal sigue intacto y legible tras el intento rechazado
        const after = readJournal(repo, 'rama');
        expect(after.corrupt).toBe(false);
        expect(after.state!.revision).toBe(s.revision);
    });

    test('writeJournal rechaza un estado cuyo branch no coincide con el branch destino (R1.2)', () => {  // verifies R1.2
        initJournal(repo, 'rama');
        const s = readJournal(repo, 'rama').state!;
        const wrongBranch = { ...s, branch: 'otra-rama' };
        expect(() => writeJournal(repo, 'rama', wrongBranch)).toThrow(/branch/);
    });

    test('schema 1 legacy recibe journalId determinista sin perder evidencia (R9.3)', () => {  // verifies R9.3
        initJournal(repo, 'legacy');
        const legacy = readJournal(repo, 'legacy').state! as unknown as Record<string, unknown>;
        delete legacy.journalId;
        fs.writeFileSync(statePath(repo, 'legacy'), JSON.stringify(legacy));
        const first = readJournal(repo, 'legacy').state!;
        const second = readJournal(repo, 'legacy').state!;
        expect(first.journalId).toBe(second.journalId);
        expect(first.journalId).toMatch(/^legacy-[0-9a-f]{32}$/);
    });

    test('journalId legacy materializado se persiste en la siguiente escritura CAS normal (R9.3)', () => {  // verifies R9.3
        initJournal(repo, 'legacy2');
        const legacy = readJournal(repo, 'legacy2').state! as unknown as Record<string, unknown>;
        delete legacy.journalId;
        fs.writeFileSync(statePath(repo, 'legacy2'), JSON.stringify(legacy));
        const read = readJournal(repo, 'legacy2').state!;
        // la lectura por si sola sigue siendo read-only: el disco AUN no tiene journalId
        expect(JSON.parse(fs.readFileSync(statePath(repo, 'legacy2'), 'utf8')).journalId).toBeUndefined();
        writeJournal(repo, 'legacy2', read);
        const onDisk = JSON.parse(fs.readFileSync(statePath(repo, 'legacy2'), 'utf8'));
        expect(onDisk.journalId).toBe(read.journalId);
    });

    test('normalizeSchemaOne no inventa tracks/trackContext para un journal legacy que nunca los tuvo (R9.2)', () => {
        initJournal(repo, 'legacy3');
        const read = readJournal(repo, 'legacy3').state!;
        expect(read.tracks).toBeUndefined();
        expect(read.trackContext).toBeUndefined();
    });
});

describe('usage accounting and capture overhead (LED-03, OBS-04)', () => {
    let repo: NativeRepo;
    let saved: Record<string, string | undefined>;
    beforeEach(() => {
        repo = makeNativeRepo();
        saved = { AWM_RUN_ID: process.env.AWM_RUN_ID, CLAUDE_CODE_SESSION_ID: process.env.CLAUDE_CODE_SESSION_ID };
        delete process.env.CLAUDE_CODE_SESSION_ID;
        delete process.env.AWM_RUN_ID;
    });
    afterEach(() => {
        for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
        repo.cleanup();
    });

    let sequence = 0;
    const usage = (data: Record<string, unknown>) => observeEvent(repo.root, repo.runId, { type: 'usage', operationId: `usage-${sequence++}`, data: { source: 'host', ...data } });
    const account = () => accountUsage(readRun(repo.root, repo.runId).events);
    const events = (type: string) => readRun(repo.root, repo.runId).events.filter((event) => event.type === type);

    test('accounting: an aggregate does not repeat its children, parallel time is a union and unknown tokens stay unknown', () => {
        usage({ callId: 'role-1', level: 'role', inputTokens: 100, calls: 2 });
        usage({ callId: 'call-1', parentId: 'role-1', level: 'call', inputTokens: 60, outputTokens: 5, calls: 1, startedMs: 0, endedMs: 100, clock: 'host' });
        usage({ callId: 'call-2', parentId: 'role-1', level: 'call', inputTokens: 40, calls: 1, startedMs: 50, endedMs: 200, clock: 'host' });
        // The same call reported again is one call.
        usage({ callId: 'call-2', parentId: 'role-1', level: 'call', inputTokens: 40, calls: 1, startedMs: 50, endedMs: 200, clock: 'host' });
        const totals = account();
        expect(totals.inputTokens).toEqual({ total: 100, known: 100, unknown: 0 });
        expect(totals.calls.total).toBe(2);
        // Only one child exposes output tokens: the sum of the others is not zero, it is unknown.
        expect(totals.outputTokens).toEqual({ total: null, known: 5, unknown: 1 });
        expect(totals.busyMs.total).toBe(250);
        expect(totals.elapsedMs).toBe(200);
        usage({ callId: 'call-3', level: 'call', inputTokens: 1, calls: 1, durationMs: 10 });
        expect(account().elapsedMs).toBeNull();
        usage({ callId: 'call-3', level: 'call', inputTokens: 2, calls: 1, durationMs: 10 });
        expect(account().inputTokens).toEqual({ total: null, known: 100, unknown: 1 });
        expect(account().conflicts).toBe(1);
    });

    /** Every process started and every connection opened while `action` runs. */
    async function launchedBy(action: () => unknown): Promise<{ processes: string[]; connections: number }> {
        const childProcess = require('child_process');
        const net = require('net');
        const processes: string[] = [];
        const spies = (['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork'] as const).map((name) => {
            const real = childProcess[name];
            return jest.spyOn(childProcess, name).mockImplementation((...args: unknown[]) => {
                // `exec` and `execSync` take a command line; the others take the program, whose path may hold spaces.
                processes.push(programName(name === 'exec' || name === 'execSync' ? String(args[0]).split(' ')[0] : args[0]));
                return real.apply(childProcess, args);
            });
        });
        const connect = jest.spyOn(net.Socket.prototype, 'connect');
        const fetch = jest.spyOn(globalThis, 'fetch');
        try {
            await action();
            return { processes, connections: connect.mock.calls.length + fetch.mock.calls.length };
        } finally { for (const spy of [...spies, connect, fetch]) spy.mockRestore(); }
    }
    /** Git is how the writer reads branch and commit; the rest would be a new step or a provider call. */
    const beyondGit = (launched: { processes: string[] }) => launched.processes.filter((name) => name !== 'git');

    test('capture overhead: a job and a gate record their time with an injected clock and add no process or connection', async () => {
        const marker = path.join(repo.root, 'executions');
        const script = `require('fs').appendFileSync(${JSON.stringify(marker)}, 'x'); process.exit(3)`;
        const job = (jobId: string) => runExecWrapper({ logsRoot: path.join(repo.home, 'logs'), repoRoot: repo.root, cwd: '.', jobId, nonce: 'n1', argv: [process.execPath, '-e', script] });
        // The same job with nothing to record it in is what the run would do without capture.
        const without = await launchedBy(() => job('job-0'));
        process.env.AWM_RUN_ID = repo.runId;
        let result: { exitCode: number } | undefined;
        const captured = await launchedBy(async () => { result = await job('job-1'); });
        expect(result!.exitCode).toBe(3);
        expect(fs.readFileSync(marker, 'utf8')).toBe('xx');
        expect(beyondGit(without).length).toBeGreaterThan(0);
        expect(beyondGit(captured)).toEqual(beyondGit(without));
        expect([without.connections, captured.connections]).toEqual([0, 0]);
        const [check] = events('check.result');
        expect(check).toMatchObject({ origin: 'cli', data: { result: 'fail', exitCode: 3 } });
        expect(check.data.durationMs).toEqual(expect.any(Number));
        expect(check.data.captureMs).toEqual(expect.any(Number));

        let now = 1000;
        const clock = () => (now += 7);
        let recorded: boolean | undefined;
        const gate = await launchedBy(() => {
            recorded = recordLocalFacts(repo.root, (captureMs) => [gateCheckResult({ pass: true, reasons: [] }, 'gate-1', captureMs())], { clock });
        });
        expect(recorded).toBe(true);
        expect(beyondGit(gate)).toEqual([]);
        expect(gate.connections).toBe(0);
        expect(events('check.result')[1].data).toMatchObject({ result: 'pass', captureMs: 7 });
    });

    test('accounting: an aggregate keeps its own duration, and a role missing calls has no total', () => {
        usage({ callId: 'role-1', level: 'role', calls: 2, durationMs: 500, startedMs: 100, endedMs: 600, clock: 'host' });
        usage({ callId: 'call-1', parentId: 'role-1', level: 'call', inputTokens: 60, calls: 1 });
        // The second call never arrived: what is there is not the role's total.
        expect(account().inputTokens).toEqual({ total: null, known: 60, unknown: 1 });
        usage({ callId: 'call-2', parentId: 'role-1', level: 'call', inputTokens: 40, calls: 1 });
        expect(account().inputTokens).toEqual({ total: 100, known: 100, unknown: 0 });
        expect(account().busyMs.total).toBe(500);
        expect(account().elapsedMs).toBe(500);
        // The role later claims far more calls than are recorded: two accounts of it, so no total.
        usage({ callId: 'role-1', level: 'role', calls: 300 });
        expect(account().inputTokens).toEqual({ total: null, known: 100, unknown: 1 });
    });

    test('a job that declares the run record as an input sees it change, and records nothing into it', async () => {
        process.env.AWM_RUN_ID = repo.runId;
        const record = `docs/awm/audit/${repo.runId}.jsonl`;
        const whole = () => computeFingerprint(repo.root, ['npm', 'test'], [], '.').fingerprint;
        const declared = () => computeFingerprint(repo.root, ['npm', 'test'], ['docs/awm'], '.').fingerprint;
        const before = [whole(), declared()];
        observeEvent(repo.root, repo.runId, { type: 'usage', operationId: 'declared-input', data: { source: 'host', calls: 1 } });
        expect(whole()).toBe(before[0]);
        expect(declared()).not.toBe(before[1]);

        initJournal(repo.root, 'main');
        emitRequest(repo.root, 'main', { kind: 'job-request', generationToken: 'g1', idempotencyKey: 'j1', payload: {
            argv: ['npm', 'test'], paths: [record], cwd: '.', fingerprint: 'f', commandDigest: 'c',
        } });
        expect(consumePendingRequests(repo.root, 'main', 'g1')).toMatchObject({ applied: 1 });
        const recorded = events('check.result').length;
        const warnings = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
        try {
            const result = await runExecWrapper({ logsRoot: path.join(repo.home, 'logs'), repoRoot: repo.root, cwd: '.', jobId: 'job-4', nonce: 'n1', argv: [process.execPath, '-e', 'process.exit(0)'] });
            expect(result.exitCode).toBe(0);
            expect(warnings.mock.calls.map((call) => String(call[0])).join('')).toContain('not recorded');
        } finally { warnings.mockRestore(); }
        expect(events('check.result')).toHaveLength(recorded);
    });

    test('recording a fact does not make the job evidence stale; an unattributed edit of the record does', async () => {
        process.env.AWM_RUN_ID = repo.runId;
        const fingerprint = () => computeFingerprint(repo.root, ['npm', 'test'], [], '.').fingerprint;
        const before = fingerprint();
        const result = await runExecWrapper({ logsRoot: path.join(repo.home, 'logs'), repoRoot: repo.root, cwd: '.', jobId: 'job-3', nonce: 'n1', argv: [process.execPath, '-e', 'process.exit(0)'] });
        expect(result.exitCode).toBe(0);
        expect(events('check.result')).toHaveLength(1);
        expect(fingerprint()).toBe(before);
        fs.appendFileSync(path.join(repo.root, 'docs', 'awm', 'audit', `${repo.runId}.jsonl`), 'edited by hand\n');
        expect(fingerprint()).not.toBe(before);
    });

    test('a journal verdict applied by the supervisor is recorded as the declaration it is', () => {
        process.env.AWM_RUN_ID = repo.runId;
        initJournal(repo.root, 'main');
        const request = (idempotencyKey: string, kind: 'register-entity' | 'verdict', payload: Record<string, unknown>) =>
            emitRequest(repo.root, 'main', { kind, generationToken: 'g1', idempotencyKey, payload });
        request('e1', 'register-entity', { entity: 'task', taskId: 'T1', title: 't', verificationPlan: [], reviewObligations: [{ id: 'o1', kind: 'spec' }] });
        request('v1', 'verdict', { verdictId: 'verdict-1', obligationId: 'o1', fingerprint: 'fp', cwd: '.', argv: ['a'], paths: ['b'], result: 'fail', detail: 'PRIVATE-DETAIL' });
        expect(consumePendingRequests(repo.root, 'main', 'g1')).toMatchObject({ applied: 2 });
        const [ended] = events('review.end');
        expect(ended).toMatchObject({ origin: 'agent', data: { outcome: 'changes-requested' } });
        expect(JSON.stringify(ended)).not.toContain('PRIVATE-DETAIL');
    });

    test('a failing sink changes neither the job result nor the gate', async () => {
        process.env.AWM_RUN_ID = '00000000-0000-4000-8000-000000000000';
        const result = await runExecWrapper({ logsRoot: path.join(repo.home, 'logs'), repoRoot: repo.root, cwd: '.', jobId: 'job-2', nonce: 'n1', argv: [process.execPath, '-e', 'process.exit(0)'] });
        expect(result.exitCode).toBe(0);
        expect(recordLocalFacts(repo.root, (captureMs) => [gateCheckResult({ pass: true, reasons: [] }, 'gate-2', captureMs())])).toBe(false);
        expect(events('check.result')).toEqual([]);
    });
});
