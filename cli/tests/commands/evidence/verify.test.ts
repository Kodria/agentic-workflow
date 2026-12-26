import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { execFileSync } from 'child_process';
import { runEvidenceRun, runEvidenceVerify } from '../../../src/commands/evidence';
import { makeRequestRepo } from '../../helpers/request-fixture';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-c', 'user.email=t@t.t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

describe('awm evidence verify (RF-3.9 / P7, RF-E.1)', () => {
  let root: string;
  const defaultArgv = () => [process.execPath, '-e', 'process.exit(0)'];

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-evidence-verify-'));
    git(root, ['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'alpha\n');
    git(root, ['add', 'tracked.txt']);
    git(root, ['commit', '-qm', 'init']);
  });

  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

  async function writeReceipt(argv: string[] = defaultArgv()): Promise<string> {
    const result = await runEvidenceRun({ root, argv });
    expect(result.receiptPath).toMatch(/\.json$/);
    return result.receiptPath!;
  }

  test('reports match on unchanged tree/cwd + matching expected argv and exits 0', async () => {
    const argv = defaultArgv();
    const receiptPath = await writeReceipt(argv);
    const verified = runEvidenceVerify({ root, receiptPath, expectArgv: argv });
    expect(verified.code).toBe(0);
    expect(JSON.parse(verified.stdout)).toEqual({ status: 'match' });
  });

  test('omit expected argv → mismatch fail-closed (never match on tree/cwd alone) (RF-3.9 / P7)', async () => {
    const receiptPath = await writeReceipt();
    const verified = runEvidenceVerify({ root, receiptPath });
    expect(verified.code).toBe(2);
    const body = JSON.parse(verified.stdout);
    expect(body.status).toBe('mismatch');
    expect(body.reason).toMatch(/argv|expected/i);
  });

  test('S4-NQ-2: empty expectArgv array → mismatch fail-closed', async () => {
    const receiptPath = await writeReceipt();
    const verified = runEvidenceVerify({ root, receiptPath, expectArgv: [] });
    expect(verified.code).toBe(2);
    expect(JSON.parse(verified.stdout)).toEqual(expect.objectContaining({
      status: 'mismatch',
      reason: expect.stringMatching(/argv|expected/i),
    }));
  });

  test('S4-BQ-1: glob --paths scope — edit under matched files → verify mismatch (not vacuous false-match)', async () => {
    const argv = defaultArgv();
    const run = await runEvidenceRun({ root, argv, declaredScope: ['*.txt'] });
    expect(run.code).toBe(0);
    expect(run.receiptPath).toBeDefined();
    const receipt = JSON.parse(fs.readFileSync(run.receiptPath!, 'utf8'));
    expect(receipt.scope.resolved.length).toBeGreaterThan(0);
    expect(receipt.scope.resolved).toEqual(expect.arrayContaining(['tracked.txt']));
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'changed-under-glob\n');
    const verified = runEvidenceVerify({ root, receiptPath: run.receiptPath!, expectArgv: argv });
    expect(verified.code).toBe(2);
    expect(JSON.parse(verified.stdout).reason).toMatch(/contentDigest|candidate/i);
  });

  test('A2: new file matching declared glob after seal → verify scope mismatch (not false match)', async () => {
    fs.mkdirSync(path.join(root, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(root, 'tests', 'a.test.ts'), 'export const t = 1;\n');
    git(root, ['add', 'tests']);
    git(root, ['commit', '-qm', 'tests']);
    const argv = defaultArgv();
    const run = await runEvidenceRun({ root, argv, declaredScope: ['tests/**'] });
    expect(run.code).toBe(0);
    expect(run.receiptPath).toBeDefined();
    fs.writeFileSync(path.join(root, 'tests', 'b.test.ts'), 'export const u = 2;\n');
    const verified = runEvidenceVerify({ root, receiptPath: run.receiptPath!, expectArgv: argv });
    expect(verified.code).toBe(2);
    expect(JSON.parse(verified.stdout)).toEqual(expect.objectContaining({
      status: 'mismatch',
      reason: 'scope',
    }));
  });

  test('S4-BQ-1: unresolved glob scope refuses the run (fail closed)', async () => {
    const run = await runEvidenceRun({
      root,
      argv: defaultArgv(),
      declaredScope: ['does-not-match-*.xyz'],
    });
    expect(run.code).toBe(2);
    expect(run.stderr).toMatch(/scope|empty|unresolved|vacuous/i);
    expect(fs.existsSync(path.join(root, '.awm', 'evidence', 'runs'))
      ? fs.readdirSync(path.join(root, '.awm', 'evidence', 'runs')).filter((n) => n.endsWith('.json'))
      : []).toEqual([]);
  });

  test('S4-NQ-1: run --cwd <sub> then verify without override matches via receipt cwd', async () => {
    const sub = path.join(root, 'pkg');
    fs.mkdirSync(sub);
    fs.writeFileSync(path.join(sub, 'nested.txt'), 'n\n');
    git(root, ['add', 'pkg']);
    git(root, ['commit', '-qm', 'nested']);
    const argv = defaultArgv();
    const run = await runEvidenceRun({ root, argv, cwd: 'pkg' });
    expect(run.code).toBe(0);
    const receipt = JSON.parse(fs.readFileSync(run.receiptPath!, 'utf8'));
    expect(fs.realpathSync(receipt.cwd)).toBe(fs.realpathSync(sub));
    const verified = runEvidenceVerify({ root, receiptPath: run.receiptPath!, expectArgv: argv });
    expect(verified.code).toBe(0);
    expect(JSON.parse(verified.stdout)).toEqual({ status: 'match' });
  });

  test('S4-NQ-1: verify --cwd override that disagrees with receipt → cwd mismatch', async () => {
    const sub = path.join(root, 'pkg');
    fs.mkdirSync(sub);
    const argv = defaultArgv();
    const run = await runEvidenceRun({ root, argv, cwd: 'pkg' });
    expect(run.code).toBe(0);
    const verified = runEvidenceVerify({
      root,
      receiptPath: run.receiptPath!,
      expectArgv: argv,
      expectCwd: '.',
    });
    expect(verified.code).toBe(2);
    expect(JSON.parse(verified.stdout).reason).toMatch(/cwd/i);
  });

  test('reports mismatch after a contentDigest-affecting edit', async () => {
    const argv = defaultArgv();
    const receiptPath = await writeReceipt(argv);
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'beta\n');
    const verified = runEvidenceVerify({ root, receiptPath, expectArgv: argv });
    expect(verified.code).toBe(2);
    const body = JSON.parse(verified.stdout);
    expect(body.status).toBe('mismatch');
    expect(body.reason).toMatch(/contentDigest|candidate/i);
  });

  test('reports mismatch when expected argv diverges from the receipt (RF-3.9)', async () => {
    const receiptPath = await writeReceipt([process.execPath, '-e', 'process.exit(0)', '--flag=a']);
    const verified = runEvidenceVerify({
      root,
      receiptPath,
      expectArgv: [process.execPath, '-e', 'process.exit(0)', '--flag=b'],
    });
    expect(verified.code).toBe(2);
    const body = JSON.parse(verified.stdout);
    expect(body.status).toBe('mismatch');
    expect(body.reason).toMatch(/argv/i);
  });

  test('tampered integrity is treated as absent/mismatch, never match (RF-E.1)', async () => {
    const argv = defaultArgv();
    const receiptPath = await writeReceipt(argv);
    const raw = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    raw.exitCode = 42; // break integrity without resealing
    fs.writeFileSync(receiptPath, JSON.stringify(raw, null, 2) + '\n');
    const verified = runEvidenceVerify({ root, receiptPath, expectArgv: argv });
    expect(verified.code).toBe(2);
    const body = JSON.parse(verified.stdout);
    expect(body.status).toBe('mismatch');
    expect(body.reason).toMatch(/integrity|absent|invalid|tamper/i);
  });

  test('symlink receipt path fails closed as mismatch/absent', async () => {
    const argv = defaultArgv();
    const receiptPath = await writeReceipt(argv);
    const link = path.join(root, 'receipt-link.json');
    fs.symlinkSync(receiptPath, link);
    const verified = runEvidenceVerify({ root, receiptPath: link, expectArgv: argv });
    expect(verified.code).toBe(2);
    const body = JSON.parse(verified.stdout);
    expect(body.status).toBe('mismatch');
    expect(body.reason).toMatch(/symlink|absent|invalid/i);
  });

  describe('match is correspondence, never success by itself (CAC-03)', () => {
    const node = (code: string) => [process.execPath, '-e', code];
    const verify = (argv: string[], receiptPath: string, expectCwd?: string) =>
      runEvidenceVerify({ root, receiptPath, expectArgv: argv, ...(expectCwd === undefined ? {} : { expectCwd }) });
    const statusOf = (result: { stdout: string }) => JSON.parse(result.stdout) as { status: string };
    const receiptOf = (receiptPath: string) => JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as Record<string, unknown>;
    // Nothing the CLI observes bounds what an arbitrary command reads, so no run is ever reused.
    const arbitrary = { reusable: false, reason: 'unknown-inputs', detail: 'arbitrary-command' };

    test('CAC-03 match failure: an intact receipt with exit 1 still matches and grants no success', async () => {
      const argv = node('process.exit(1)');
      const run = await runEvidenceRun({ root, argv });
      const matchWithExitOne = verify(argv, run.receiptPath!);
      expect(statusOf(matchWithExitOne)).toEqual({ status: 'match' });
      expect(matchWithExitOne.code).toBe(0);
      expect(matchWithExitOne.reuse).toEqual(arbitrary);
      expect(receiptOf(run.receiptPath!).exitCode).toBe(1);
      expect(run.code).toBe(1);
    });

    test('CAC-03: a clean run over an unchanged tree matches and is still not reused', async () => {
      const argv = node('process.exit(0)');
      const run = await runEvidenceRun({ root, argv });
      const result = verify(argv, run.receiptPath!);
      expect(statusOf(result)).toEqual({ status: 'match' });
      expect(result.reuse).toEqual(arbitrary);
    });

    test('CAC-01: a script outside the checkout changes, so only running it again says what it does now', async () => {
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-verify-script-'));
      try {
        const script = path.join(outside, 'check.js');
        fs.writeFileSync(script, 'process.exit(0)\n');
        const argv = [process.execPath, script];
        const run = await runEvidenceRun({ root, argv });
        fs.writeFileSync(script, 'process.exit(1)\n');
        const result = verify(argv, run.receiptPath!);
        expect(statusOf(result)).toEqual({ status: 'match' });
        expect(result.reuse).toEqual(arbitrary);
        expect((await runEvidenceRun({ root, argv })).code).toBe(1);
      } finally {
        fs.rmSync(outside, { recursive: true, force: true });
      }
    });

    test('CAC-01: a command that depends on a service is not reused', async () => {
      const server = http.createServer((_request, response) => response.end('ok'));
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      try {
        const { port } = server.address() as { port: number };
        const argv = node(`require('http').get('http://127.0.0.1:${port}', (r) => { r.resume(); r.on('end', () => process.exit(0)); })`);
        const run = await runEvidenceRun({ root, argv });
        const result = verify(argv, run.receiptPath!);
        expect(statusOf(result)).toEqual({ status: 'match' });
        expect(result.reuse).toEqual(arbitrary);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });

    test('CAC-04: a receipt over part of the tree keeps its selection and stands for no other run', async () => {
      const argv = node('process.exit(0)');
      const run = await runEvidenceRun({ root, argv, declaredScope: ['*.txt'] });
      const result = verify(argv, run.receiptPath!);
      expect(statusOf(result)).toEqual({ status: 'match' });
      expect(result.reuse).toEqual(arbitrary);
      expect(receiptOf(run.receiptPath!).scope).toEqual({ declared: ['*.txt'], resolved: ['tracked.txt'] });
    });

    test('CAC-04: asking from another directory never matches', async () => {
      const argv = node('process.exit(0)');
      fs.mkdirSync(path.join(root, 'sub'));
      const run = await runEvidenceRun({ root, argv });
      const result = verify(argv, run.receiptPath!, path.join(root, 'sub'));
      expect(result.code).toBe(2);
      expect(statusOf(result)).toMatchObject({ status: 'mismatch', reason: 'cwd' });
      expect(result.reuse).toBeUndefined();
    });

    const posixTest = process.platform === 'win32' ? test.skip : test;
    posixTest('CAC-03: a run ended by a signal is recorded as a failure', async () => {
      const argv = node("process.kill(process.pid, 'SIGKILL')");
      const run = await runEvidenceRun({ root, argv });
      expect(run.code).toBe(124);
      expect(receiptOf(run.receiptPath!).exitCode).toBe(124);
      expect(verify(argv, run.receiptPath!).reuse).toEqual(arbitrary);
    });

    test('CAC-03: a timed out run is recorded as a failure', async () => {
      const argv = node('setTimeout(() => {}, 60000)');
      const run = await runEvidenceRun({ root, argv, timeoutMs: 200 });
      expect(run.code).toBe(124);
      expect(receiptOf(run.receiptPath!).exitCode).toBe(124);
    });

    posixTest('CAC-03: a run that trapped the deadline and exited 0 did not finish, so it is not recorded as a success', async () => {
      const argv = node("process.on('SIGTERM', () => process.exit(0)); setTimeout(() => {}, 60000)");
      const run = await runEvidenceRun({ root, argv, timeoutMs: 1000 });
      expect(run.code).toBe(124);
      expect(receiptOf(run.receiptPath!).exitCode).toBe(124);
    });

    // A CLI released before this one rejects unknown keys: the receipt holds the released set and nothing else.
    test('the receipt carries no field an earlier CLI would refuse', async () => {
      const run = await runEvidenceRun({ root, argv: node('process.exit(0)') });
      expect(Object.keys(receiptOf(run.receiptPath!)).sort()).toEqual([
        'argv', 'candidate', 'cwd', 'durationMs', 'exitCode', 'id', 'integrityDigest', 'ranAt', 'resultSummary', 'schema', 'scope',
      ]);
    });
  });
});

describe('awm evidence requests keep their cause (CAC-02, CAC-05)', () => {
  test('a run and a verification are each recorded; match keeps its output and the tree stays clean', async () => {
    const repo = makeRequestRepo();
    try {
      const argv = [process.execPath, '-e', 'process.exit(3)'];
      const run = await runEvidenceRun({ root: repo.root, argv });
      const before = repo.status();
      const verified = runEvidenceVerify({ root: repo.root, receiptPath: run.receiptPath!, expectArgv: argv });

      expect(JSON.parse(verified.stdout)).toEqual({ status: 'match' });
      expect(repo.records()).toMatchObject([
        { checkId: 'evidence-run', command: 'evidence-run', result: 'fail', reason: 'unknown-inputs', detail: 'arbitrary-command', process: true },
        { checkId: 'evidence-verify', command: 'evidence-verify', result: 'skipped', reason: 'unknown-inputs', detail: 'arbitrary-command', process: false },
      ]);
      expect(repo.status()).toBe(before);
    } finally { repo.cleanup(); }
  });

  test('a mismatch and a run whose receipt cannot be written are still recorded', async () => {
    const repo = makeRequestRepo();
    try {
      const argv = [process.execPath, '-e', 'process.exit(0)'];
      const run = await runEvidenceRun({ root: repo.root, argv });
      expect(runEvidenceVerify({ root: repo.root, receiptPath: run.receiptPath!, expectArgv: [process.execPath, '-v'] }).code).toBe(2);
      expect(runEvidenceVerify({ root: repo.root, receiptPath: run.receiptPath! }).code).toBe(2);
      // Only the receipt store is broken: an unreadable cycle directory would stop the run before it starts.
      fs.rmSync(path.join(repo.root, '.awm', 'evidence', 'runs'), { recursive: true, force: true });
      fs.writeFileSync(path.join(repo.root, '.awm', 'evidence', 'runs'), 'not a directory');
      expect((await runEvidenceRun({ root: repo.root, argv })).code).toBe(2);
      expect((await runEvidenceRun({ root: repo.root, argv, declaredScope: ['nothing-matches-*'] })).code).toBe(2);

      expect(repo.records().map((r) => [r.checkId, r.result, r.process])).toEqual([
        ['evidence-run', 'pass', true],
        ['evidence-verify', 'fail', false],
        ['evidence-verify', 'fail', false],
        ['evidence-run', 'error', true],
        ['evidence-run', 'error', false],
      ]);
    } finally { repo.cleanup(); }
  });
});
