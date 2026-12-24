import fs from 'fs';
import os from 'os';
import path from 'path';
import { cycleEvidenceFixture } from '../../helpers/evidence-fixtures';
import { writeCycleEvidence } from '../../../src/core/evidence/store';
import { posixOnly } from '../../helpers/platform';
import { assessReturn, parseNativeReturn } from '../../../src/core/evidence/native-verdict';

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
