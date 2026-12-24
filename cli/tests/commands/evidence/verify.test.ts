import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { execFileSync } from 'child_process';
import { runEvidenceRun, runEvidenceVerify } from '../../../src/commands/evidence';
import { decideMechanicalReuse, sealMechanicalRunEvidence, writeMechanicalRunEvidence } from '../../../src/core/evidence/mechanical-run';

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
    const verifyRun = async (argv: string[], extra: { declaredScope?: string[]; expectScope?: string[] } = {}) => {
      const run = await runEvidenceRun({ root, argv, ...(extra.declaredScope ? { declaredScope: extra.declaredScope } : {}) });
      return runEvidenceVerify({ root, receiptPath: run.receiptPath!, expectArgv: argv, ...(extra.expectScope ? { expectScope: extra.expectScope } : {}) });
    };
    const statusOf = (result: { stdout: string }) => JSON.parse(result.stdout) as { status: string };

    test('CAC-03 match failure: an intact receipt with exit 1 still matches and is not reusable as success', async () => {
      const matchWithExitOne = await verifyRun(node('process.exit(1)'));
      expect(statusOf(matchWithExitOne)).toEqual({ status: 'match' });
      expect(matchWithExitOne.code).toBe(0);
      expect(matchWithExitOne.reuse).toEqual({ reusable: false, reason: 'invalid-result', detail: 'outcome' });
    });

    // Nothing the CLI observes bounds what an arbitrary command reads, so no run is eligible.
    const unbounded = { reusable: false, reason: 'unknown-inputs', detail: 'environment-unknown' };

    test('CAC-03: a clean run over an unchanged tree matches and is still not reusable', async () => {
      const result = await verifyRun(node('process.exit(0)'));
      expect(statusOf(result)).toEqual({ status: 'match' });
      expect(result.reuse).toEqual(unbounded);
    });

    test('CAC-01: a script outside the checkout changes, so the receipt does not stand for a new run', async () => {
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-verify-script-'));
      try {
        const script = path.join(outside, 'check.js');
        fs.writeFileSync(script, 'process.exit(0)\n');
        const argv = [process.execPath, script];
        const run = await runEvidenceRun({ root, argv });
        fs.writeFileSync(script, 'process.exit(1)\n');
        const result = runEvidenceVerify({ root, receiptPath: run.receiptPath!, expectArgv: argv });
        expect(statusOf(result)).toEqual({ status: 'match' });
        expect(result.reuse).toEqual(unbounded);
      } finally {
        fs.rmSync(outside, { recursive: true, force: true });
      }
    });

    test('CAC-01: --paths narrows the digest, not what executes', async () => {
      fs.writeFileSync(path.join(root, 'check.js'), 'process.exit(0)\n');
      const argv = [process.execPath, 'check.js'];
      const run = await runEvidenceRun({ root, argv, declaredScope: ['tracked.txt'] });
      fs.writeFileSync(path.join(root, 'check.js'), 'process.exit(1)\n');
      const result = runEvidenceVerify({ root, receiptPath: run.receiptPath!, expectArgv: argv, expectScope: ['tracked.txt'] });
      expect(statusOf(result)).toEqual({ status: 'match' });
      expect(result.reuse).toEqual(unbounded);
    });

    test('CAC-01: a command that depends on a service is not reusable', async () => {
      const server = http.createServer((_request, response) => response.end('ok'));
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      try {
        const { port } = server.address() as { port: number };
        const argv = node(`require('http').get('http://127.0.0.1:${port}', (r) => { r.resume(); r.on('end', () => process.exit(0)); })`);
        const result = await verifyRun(argv);
        expect(statusOf(result)).toEqual({ status: 'match' });
        expect(result.reuse).toEqual(unbounded);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });

    test('CAC-03: a command that changed an input while running has no read guarantee', async () => {
      // Writes the same bytes back after the run would still be a mutation; this one appends.
      const argv = node("require('fs').appendFileSync('tracked.txt', 'x')");
      const run = await runEvidenceRun({ root, argv });
      // Restore the tree: the receipt corresponds again, but the run was not a read.
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'alpha\n');
      const result = runEvidenceVerify({ root, receiptPath: run.receiptPath!, expectArgv: argv });
      expect(statusOf(result)).toEqual({ status: 'match' });
      expect(result.reuse).toEqual({ reusable: false, reason: 'inputs-changed', detail: 'changed-during-run' });
    });

    const posixTest = process.platform === 'win32' ? test.skip : test;
    posixTest('CAC-03: a run ended by a signal is not reusable', async () => {
      const result = await verifyRun(node("process.kill(process.pid, 'SIGKILL')"));
      expect(statusOf(result)).toEqual({ status: 'match' });
      expect(result.reuse).toMatchObject({ reusable: false, reason: 'invalid-result' });
    });

    test('CAC-03: a timed out run is not reusable', async () => {
      const argv = node('setTimeout(() => {}, 60000)');
      const run = await runEvidenceRun({ root, argv, timeoutMs: 200 });
      const result = runEvidenceVerify({ root, receiptPath: run.receiptPath!, expectArgv: argv });
      expect(result.reuse).toMatchObject({ reusable: false, reason: 'invalid-result' });
    });

    posixTest('CAC-03: a run that trapped the deadline and exited 0 did not finish', async () => {
      const argv = node("process.on('SIGTERM', () => process.exit(0)); setTimeout(() => {}, 60000)");
      const run = await runEvidenceRun({ root, argv, timeoutMs: 1000 });
      expect(run.code).toBe(0);
      const result = runEvidenceVerify({ root, receiptPath: run.receiptPath!, expectArgv: argv });
      expect(statusOf(result)).toEqual({ status: 'match' });
      expect(result.reuse).toEqual({ reusable: false, reason: 'invalid-result', detail: 'termination' });
    });

    test('CAC-04: asking from a directory outside the checkout never matches the checkout root', async () => {
      const argv = node('process.exit(0)');
      const run = await runEvidenceRun({ root, argv });
      const evidence = JSON.parse(fs.readFileSync(run.receiptPath!, 'utf8'));
      const decision = decideMechanicalReuse(root, evidence, { argv, cwd: os.tmpdir(), scope: [] });
      expect(decision).toEqual({ reusable: false, reason: 'scope-mismatch', detail: 'cwd' });
    });

    test('CAC-04: a receipt over part of the tree does not cover the full obligation', async () => {
      const partialForFull = (await verifyRun(node('process.exit(0)'), { declaredScope: ['*.txt'] })).reuse!;
      expect(partialForFull).toEqual({ reusable: false, reason: 'scope-mismatch', detail: 'coverage' });
      const sameSelection = await verifyRun(node('process.exit(0)'), { declaredScope: ['*.txt'], expectScope: ['*.txt'] });
      expect(sameSelection.reuse).toEqual(unbounded);
    });

    test('the receipt records how the run ended and the inputs after it, and no tool identity', async () => {
      const run = await runEvidenceRun({ root, argv: node('process.exit(0)') });
      const receipt = JSON.parse(fs.readFileSync(run.receiptPath!, 'utf8'));
      expect(receipt.observed).toEqual({ termination: 'exited', contentDigestAfter: receipt.candidate.contentDigest });
    });

    test('a receipt written without run observations stays readable and earns no new guarantee', async () => {
      const argv = node('process.exit(0)');
      const run = await runEvidenceRun({ root, argv });
      const { observed: _observed, integrityDigest: _digest, id: _id, ...body } = JSON.parse(fs.readFileSync(run.receiptPath!, 'utf8'));
      const legacy = writeMechanicalRunEvidence(root, sealMechanicalRunEvidence(body));
      const result = runEvidenceVerify({ root, receiptPath: legacy, expectArgv: argv });
      expect(statusOf(result)).toEqual({ status: 'match' });
      expect(result.reuse).toEqual({ reusable: false, reason: 'ineligible', detail: 'unobserved-run' });
    });

    test('a receipt whose cwd is outside this checkout is not this obligation', async () => {
      const argv = node('process.exit(0)');
      const run = await runEvidenceRun({ root, argv });
      const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-evidence-elsewhere-'));
      try {
        const { integrityDigest: _digest, id: _id, ...body } = JSON.parse(fs.readFileSync(run.receiptPath!, 'utf8'));
        const moved = writeMechanicalRunEvidence(root, sealMechanicalRunEvidence({ ...body, cwd: fs.realpathSync(elsewhere) }));
        const result = runEvidenceVerify({ root, receiptPath: moved, expectArgv: argv });
        expect(result.reuse).toMatchObject({ reusable: false, reason: 'scope-mismatch', detail: 'cwd' });
      } finally {
        fs.rmSync(elsewhere, { recursive: true, force: true });
      }
    });
  });
});
