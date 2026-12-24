import fs from 'fs';
import os from 'os';
import path from 'path';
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

    test('CAC-03: a clean run over an unchanged tree is reusable', async () => {
      const result = await verifyRun(node('process.exit(0)'));
      expect(result.reuse).toEqual({ reusable: true, reason: 'hit', detail: 'equivalent' });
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

    test('CAC-01: a nested repository in the tree hides its content, so a match grants nothing', async () => {
      const nested = path.join(root, 'nested');
      fs.mkdirSync(nested);
      execFileSync('git', ['init', '-q'], { cwd: nested });
      fs.writeFileSync(path.join(nested, 'inner.txt'), 'a');
      const result = await verifyRun(node('process.exit(0)'));
      expect(statusOf(result)).toEqual({ status: 'match' });
      expect(result.reuse).toEqual({ reusable: false, reason: 'unknown-inputs', detail: 'inputs-unknown' });
    });

    test('CAC-01: a link that leaves the checkout hides its content, one to a candidate file does not', async () => {
      fs.symlinkSync('tracked.txt', path.join(root, 'inner-link'));
      expect((await verifyRun(node('process.exit(0)'))).reuse).toMatchObject({ reusable: true });
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-verify-outside-'));
      try {
        fs.writeFileSync(path.join(outside, 'target'), 'a');
        fs.symlinkSync(path.join(outside, 'target'), path.join(root, 'outer-link'));
        const result = await verifyRun(node('process.exit(0)'));
        expect(statusOf(result)).toEqual({ status: 'match' });
        expect(result.reuse).toMatchObject({ reusable: false, reason: 'unknown-inputs' });
      } finally {
        fs.rmSync(outside, { recursive: true, force: true });
      }
    });

    test('CAC-04: asking from a directory outside the checkout never matches the checkout root', async () => {
      const argv = node('process.exit(0)');
      const run = await runEvidenceRun({ root, argv });
      const evidence = JSON.parse(fs.readFileSync(run.receiptPath!, 'utf8'));
      const decision = decideMechanicalReuse(root, evidence, { argv, cwd: os.tmpdir(), scope: [] });
      expect(decision).toEqual({ reusable: false, reason: 'scope-mismatch', detail: 'cwd' });
    });

    test('CAC-03: a tool the CLI cannot identify grants nothing', async () => {
      const argv = ['git', 'status', '--porcelain'];
      const result = await verifyRun(argv);
      expect(statusOf(result)).toEqual({ status: 'match' });
      expect(result.reuse).toEqual({ reusable: false, reason: 'unknown-inputs', detail: 'environment-unknown' });
    });

    test('CAC-03: redacted argv cannot tell two commands apart, so it grants nothing', async () => {
      const argv = [...node('process.exit(0)'), '--', '--token=abc'];
      const result = await verifyRun(argv);
      expect(result.reuse).toMatchObject({ reusable: false, reason: 'unknown-inputs' });
    });

    test('CAC-04: a receipt over part of the tree does not cover the full obligation', async () => {
      const partialForFull = (await verifyRun(node('process.exit(0)'), { declaredScope: ['*.txt'] })).reuse!;
      expect(partialForFull).toEqual({ reusable: false, reason: 'scope-mismatch', detail: 'coverage' });
      const sameSelection = await verifyRun(node('process.exit(0)'), { declaredScope: ['*.txt'], expectScope: ['*.txt'] });
      expect(sameSelection.reuse).toMatchObject({ reusable: true, reason: 'hit' });
    });

    test('CAC-01: a lockfile outside the declared paths still changes the obligation', async () => {
      fs.writeFileSync(path.join(root, 'package-lock.json'), '{"v":1}\n');
      const argv = node('process.exit(0)');
      const run = await runEvidenceRun({ root, argv, declaredScope: ['tracked.txt'] });
      fs.writeFileSync(path.join(root, 'package-lock.json'), '{"v":2}\n');
      const result = runEvidenceVerify({ root, receiptPath: run.receiptPath!, expectArgv: argv, expectScope: ['tracked.txt'] });
      expect(statusOf(result)).toEqual({ status: 'match' });
      expect(result.reuse).toMatchObject({ reusable: false, reason: 'inputs-changed' });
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
