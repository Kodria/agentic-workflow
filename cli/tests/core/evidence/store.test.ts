import fs from 'fs';
import os from 'os';
import path from 'path';
import { cycleEvidenceFixture } from '../../helpers/evidence-fixtures';
import { writeCycleEvidence } from '../../../src/core/evidence/store';
import { posixOnly } from '../../helpers/platform';
import { assessReturn, messageDigest, parseNativeReturn } from '../../../src/core/evidence/native-verdict';
import { childIdentity } from '../../../src/core/evidence/dispatch-record';
import { consumeVerdict, reserveDispatch } from '../../../src/core/evidence/dispatch-store';
import { settleReturn, type ReturnObservation } from '../../../src/core/evidence/settlement';
import * as auditStore from '../../../src/core/audit/store';
import { block as verdictBlock, makeNativeRepo, receiptsAt, type NativeRepo } from '../../helpers/native-fixture';

describe('cycle evidence store', () => {
  let root: string;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-evidence-')); });
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

  test('durably replaces one observation for the same opaque cycle id', () => {
    const evidence = cycleEvidenceFixture();
    writeCycleEvidence(root, evidence);
    writeCycleEvidence(root, { ...evidence, qa: { ...evidence.qa, fixes: 0 } });
    const dir = path.join(root, '.awm', 'evidence', 'cycles');
    expect(fs.readdirSync(dir)).toEqual([`${evidence.cycleId}.json`]);
    expect(JSON.parse(fs.readFileSync(path.join(dir, `${evidence.cycleId}.json`), 'utf8')).qa.fixes).toBe(0);
  });

  posixOnly('rejects symlinked evidence ancestors without writing outside root', () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-evidence-outside-'));
    fs.symlinkSync(outside, path.join(root, '.awm'));
    expect(() => writeCycleEvidence(root, cycleEvidenceFixture())).toThrow(/symlink/);
    expect(fs.readdirSync(outside)).toEqual([]);
    fs.rmSync(outside, { recursive: true, force: true });
  });
});

describe('native verdict envelope (design 3.2)', () => {
  const id = '3f1c2b9a-7d4e-4c1a-9b2f-0a1b2c3d4e5f';
  const block = (verdict: unknown = { dispatchId: id, result: 'clean', findingIds: [] }) => `AWM-VERDICT/1 ${JSON.stringify(verdict)}`;

  test('separates the terminal line from the role body before reading it', () => {
    const parsed = parseNativeReturn(`verdict: compliant\n${block()}\n`);
    expect(parsed).toMatchObject({ kind: 'verdict', body: 'verdict: compliant', verdict: { dispatchId: id, result: 'clean', findingIds: [] } });
  });

  test('keeps a QA JSON body valid JSON', () => {
    const report = JSON.stringify({ findings: [], ledgerEntries: [], summary: 'ok' });
    const parsed = parseNativeReturn(`${report}\n${block()}`);
    expect(parsed.kind).toBe('verdict');
    expect(JSON.parse(parsed.body)).toEqual(JSON.parse(report));
    expect(assessReturn(`${report}\n${block()}`).issue).toBeNull();
  });

  test('a plain claim is not a verdict', () => {
    expect(parseNativeReturn('The review is clean, everything passes.').kind).toBe('none');
    expect(parseNativeReturn(`I will end with AWM-VERDICT/1 once done`).kind).toBe('none');
  });

  test.each([
    ['two blocks', `${block()}\n${block()}`],
    ['text after the block', `${block()}\nthanks`],
    ['truncated JSON', `AWM-VERDICT/1 {"dispatchId":"${id}","result":"cle`],
    ['unknown key', block({ dispatchId: id, result: 'clean', findingIds: [], note: 'x' })],
    ['missing key', block({ dispatchId: id, result: 'clean' })],
    ['duplicate key', `AWM-VERDICT/1 {"dispatchId":"${id}","result":"changes-requested","result":"clean","findingIds":[]}`],
    ['over 4096 bytes', `AWM-VERDICT/1 {"dispatchId":"${id}","result":"clean",${' '.repeat(4096)}"findingIds":[]}`],
    ['indented block', `  ${block()}`],
    ['clean with findings', block({ dispatchId: id, result: 'clean', findingIds: ['F1'] })],
    ['changes without findings', block({ dispatchId: id, result: 'changes-requested', findingIds: [] })],
    ['33 findings', block({ dispatchId: id, result: 'changes-requested', findingIds: Array.from({ length: 33 }, (_, i) => `F${i}`) })],
    ['repeated finding', block({ dispatchId: id, result: 'changes-requested', findingIds: ['F1', 'F1'] })],
    ['finding with spaces', block({ dispatchId: id, result: 'changes-requested', findingIds: ['a secret phrase'] })],
    ['unknown result', block({ dispatchId: id, result: 'approved', findingIds: [] })],
    ['foreign dispatch id form', block({ dispatchId: 'other', result: 'clean', findingIds: [] })],
  ])('rejects %s', (_name, message) => {
    expect(parseNativeReturn(message).kind).toBe('invalid');
  });

  test.each([
    ['spec issues', 'verdict: issues\n- missing — R1 — a.ts:1 — gap', 'clean', 'contradiction'],
    ['quality totals', 'verdict: approved\ntotals: 0 critical / 1 important / 0 minor', 'clean', 'contradiction'],
    ['QA important finding', JSON.stringify({ findings: [{ id: 'A1', severity: 'important' }] }), 'clean', 'contradiction'],
    ['fenced QA blocker', `\`\`\`json\n${JSON.stringify({ findings: [{ id: 'A1', severity: 'blocker' }] })}\n\`\`\``, 'clean', 'contradiction'],
    ['broken QA JSON', '{"findings": [', 'clean', 'contradiction'],
    ['approved but changes', 'verdict: compliant', 'changes-requested', 'contradiction'],
    ['needs context', 'status: NEEDS_CONTEXT\nmissing-source: x\nreason: y', 'clean', 'needs-context'],
    ['minor observations only', 'verdict: approved\ntotals: 0 critical / 0 important / 2 minor', 'clean', null],
    ['QA minor only', JSON.stringify({ findings: [{ id: 'A1', severity: 'minor' }] }), 'clean', null],
  ])('contrasts the body: %s', (_name, body, result, issue) => {
    const findingIds = result === 'clean' ? [] : ['F1'];
    expect(assessReturn(`${body}\n${block({ dispatchId: id, result, findingIds })}`).issue).toBe(issue);
  });

  test('a NEEDS_CONTEXT response without a block stays a three-line request, never a verdict', () => {
    const assessed = assessReturn('status: NEEDS_CONTEXT\nmissing-source: x\nreason: y');
    expect(assessed).toMatchObject({ kind: 'none', issue: 'needs-context' });
  });
});

describe('untrusted return messages', () => {
  const id = '3f1c2b9a-7d4e-4c1a-9b2f-0a1b2c3d4e5f';
  const elapsed = (work: () => void) => {
    const started = process.hrtime.bigint();
    work();
    return Number((process.hrtime.bigint() - started) / 1_000_000n);
  };

  test('stays linear on the whitespace runs a reviewer can choose', () => {
    const gap = ' '.repeat(200_000);
    const messages = [`a${gap}a`, `a${gap}a\n${verdictBlock(id)}`, `${'\n'.repeat(200_000)}a`];
    expect(elapsed(() => { for (const message of messages) { assessReturn(message); messageDigest(message); } })).toBeLessThan(2000);
  }, 120_000);

  test('digests an oversized message only up to its bound, and still tells sizes apart', () => {
    const head = 'a'.repeat(1024 * 1024);
    expect(messageDigest(`${head}one`)).toBe(messageDigest(`${head}two`));
    expect(messageDigest(`${head}one`)).not.toBe(messageDigest(`${head}three`));
  });
});

describe('receipt publication (design 3.2)', () => {
  let repo: NativeRepo;
  beforeEach(() => { repo = makeNativeRepo(); });
  afterEach(() => { jest.restoreAllMocks(); repo.cleanup(); });

  const reserve = () => reserveDispatch(repo.root, repo.runId, {
    kind: 'review', provider: 'codex', sessionId: 'controller', scope: 'S5', phase: 'build', role: 'code-quality', implementers: ['parent'],
  }).dispatchId;
  const observation = (dispatchId: string): ReturnObservation => ({
    provider: 'codex', sessionId: 'controller', dispatchId, identity: childIdentity('codex', dispatchId), physical: null,
    source: 'codex-thread-read', returned: assessReturn(verdictBlock(dispatchId)), fingerprint: messageDigest(verdictBlock(dispatchId)),
    conflict: false, interrupted: false,
  });
  /** The receipt is out and the process dies before the record is saved. */
  const publishThenFailToSave = (dispatchId: string) => {
    const save = auditStore.replaceFile;
    const spy = jest.spyOn(auditStore, 'replaceFile').mockImplementation((file, content) => {
      if (file.endsWith(`dispatch-${dispatchId}.json`)) throw new Error('no space left on device');
      return save(file, content);
    });
    expect(() => settleReturn(repo.root, repo.runId, observation(dispatchId))).toThrow();
    spy.mockRestore();
    expect(receiptsAt(repo.root, repo.runId)).toContain(`${dispatchId}.json`);
  };
  const receipt = (dispatchId: string) => path.join(repo.root, '.awm', 'evidence', 'cycles', repo.runId, 'verdicts', `${dispatchId}.json`);

  test('adopts its own orphan receipt on redelivery, and refuses one that says something else', () => {
    const own = reserve();
    publishThenFailToSave(own);
    const published = fs.readFileSync(receipt(own), 'utf8');
    expect(settleReturn(repo.root, repo.runId, observation(own))).toMatchObject({ status: 'accredited', acceptedAsVerdict: true });
    expect(fs.readFileSync(receipt(own), 'utf8')).toBe(published);
    expect(consumeVerdict(repo.root, repo.runId, own).acceptedAsVerdict).toBe(true);

    const undated = reserve();
    publishThenFailToSave(undated);
    fs.writeFileSync(receipt(undated), fs.readFileSync(receipt(undated), 'utf8').replace(/"receivedAt":"[^"]*"/, '"receivedAt":"whenever"'));
    expect(settleReturn(repo.root, repo.runId, observation(undated))).toMatchObject({ status: 'invalidated', reason: 'conflicting-receipt' });

    const forged = reserve();
    publishThenFailToSave(forged);
    fs.writeFileSync(receipt(forged), fs.readFileSync(receipt(forged), 'utf8').replace('"result":"clean"', '"result":"changes-requested"'));
    expect(settleReturn(repo.root, repo.runId, observation(forged))).toMatchObject({ status: 'invalidated', reason: 'conflicting-receipt', acceptedAsVerdict: false });
    expect(receiptsAt(repo.root, repo.runId)).toEqual([`${own}.json`]);
  });
});
