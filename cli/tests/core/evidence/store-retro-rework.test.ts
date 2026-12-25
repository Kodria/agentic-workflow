import fs from 'fs';
import os from 'os';
import path from 'path';
import { symlinkTest } from '../../helpers/platform';
import { finishRetro } from '../../../src/core/ledger/retro';
import { addEntry, detectBranch, ledgerPath, runArchivePath } from '../../../src/core/ledger/store';
import { readRetroRecord } from '../../../src/core/evidence/store';
import { appendRunEvents, bindRun, closeRun, openRun } from '../../../src/core/audit/binding';
import { reopenCycle, sealCycle } from '../../../src/core/evidence/approval';
import { readPhaseName, writePhase } from '../../../src/core/evidence/approval-record';
import { verifyDelivery } from '../../../src/core/evidence/delivery';
import { finishPhase } from '../../../src/core/evidence/post-qa';
import { accreditReviews, makeNativeRepo } from '../../helpers/native-fixture';
import { auditFile, auditLines, openOptions } from '../../helpers/audit-fixture';
import { makeSealedRepo, SEALED_PLAN, type SealedRepo } from '../../helpers/native-fixture';

// S10 (VAL-07): the audit check only informs; a failed operational archive blocks the marker.
describe('retro transition: warning vs error', () => {
  let repo: SealedRepo;
  let branch: string;
  // As in a real cycle, the record is not committed yet at retro time (design 6.4).
  const untracked = (): SealedRepo => makeSealedRepo({
    beforeSeal: (built) => { built.git('rm', '-q', '--cached', `docs/awm/audit/${built.runId}.jsonl`); built.git('commit', '-q', '-m', 'chore: untrack'); },
  });
  beforeEach(() => { repo = untracked(); branch = detectBranch(repo.root); });
  afterEach(() => { jest.restoreAllMocks(); repo.cleanup(); });

  const plan = (): string => fs.readFileSync(path.join(repo.root, SEALED_PLAN), 'utf8');
  const markers = (): number => plan().split('\n').filter((line) => line.includes('awm-retro-complete')).length;
  const audit = (): string => auditFile(repo.root, repo.runId);
  const finish = () => finishRetro(repo.root, repo.runId, () => new Date('2026-12-24T12:00:00.000Z'));
  const finding = (signature = 'sig-1'): void => addEntry(repo.root, {
    ts: '2026-12-24T11:00:00.000Z', branch, phase: 'retro', source_skill: 'harness-retro', polarity: 'finding',
    class: 'logica', signature, severity: 'important', desc: 'an operational finding',
  });
  const retroEvents = () => auditLines(repo.root, repo.runId).filter((event) => event.type === 'phase.end' && event.phase === 'retro');
  const runArchive = (): string => runArchivePath(repo.root, branch, repo.runId);

  const archivedSignatures = (): string[] => fs.readFileSync(runArchive(), 'utf8').split('\n').filter(Boolean)
    .map((line) => (JSON.parse(line) as { signature: string }).signature);

  test('repeating a completed retro reconciles the findings added since', () => {
    finding();
    finish();
    finding('later');

    expect(finish()).toMatchObject({ status: 'applied', archiveCount: 1, ledger: { findings: 2 } });
    expect(archivedSignatures()).toEqual(['sig-1', 'later']);
    expect(retroEvents()).toHaveLength(1);
    expect(markers()).toBe(1);
  });

  test('a set-aside file that cannot be merged is named in the refusal', () => {
    finding();
    const pending = `.awm/ledger/${branch.replace(/\//g, '__')}-${repo.runId}.pending`;
    fs.mkdirSync(path.join(repo.root, pending), { recursive: true });

    const result = finish();

    expect(result).toMatchObject({ status: 'rejected', retroComplete: false, reasons: ['ledger-archive-failed'] });
    expect(result.status === 'rejected' && result.details[0].paths).toContain(pending);
    expect(markers()).toBe(0);
  });

  symlinkTest('an archive directory that escapes the project is refused and nothing is written outside', () => {
    finding();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-evidence-outside-'));
    try {
      fs.symlinkSync(outside, path.dirname(runArchive()), 'dir');

      expect(finish()).toMatchObject({ status: 'rejected', retroComplete: false, reasons: ['ledger-archive-failed'] });
      expect(fs.readdirSync(outside)).toEqual([]);
      expect(markers()).toBe(0);
    } finally { fs.rmSync(outside, { recursive: true, force: true }); }
  });

  test('before the seal, and after a technical change, nothing is archived', () => {
    finding();
    repo.put('src/app.ts', 'export const app = 2;\n');

    expect(finish()).toMatchObject({ status: 'rejected', retroComplete: false, archiveCount: 0, reasons: ['technical-change'], details: [{ paths: ['src/app.ts'] }] });
    reopenCycle(repo.root, repo.runId);
    expect(finish()).toMatchObject({ status: 'rejected', reasons: ['not-sealed'] });
    expect(fs.existsSync(ledgerPath(repo.root, branch))).toBe(true);
    expect(markers()).toBe(0);
  });

  test('without a bound plan the findings are archived and no marker is written', () => {
    const bare = makeNativeRepo();
    try {
      fs.mkdirSync(path.join(bare.root, '.awm'), { recursive: true });
      fs.writeFileSync(path.join(bare.root, '.awm', 'sensors.json'), JSON.stringify({ schemaVersion: 3, mode: 'opt-out', reason: 'documentation only' }));
      bare.git('add', '-f', '.awm/sensors.json');
      bare.git('commit', '-q', '-m', 'chore: sensors');
      accreditReviews(bare.root, bare.runId);
      expect(sealCycle(bare.root, bare.runId)).toMatchObject({ status: 'sealed' });
      addEntry(bare.root, {
        ts: '2026-12-24T11:00:00.000Z', branch: detectBranch(bare.root), phase: 'retro', source_skill: 'harness-retro', polarity: 'win',
        class: 'proceso', signature: 'ok', severity: 'info', desc: 'worked without a plan',
      });

      expect(finishRetro(bare.root, bare.runId)).toMatchObject({ status: 'applied', retroComplete: true, archiveCount: 1, path: null });
    } finally { bare.cleanup(); }
  });

  test('the notice stays with the run when it closes', () => {
    fs.rmSync(audit());
    finish();

    writePhase(repo.root, repo.runId, 'closed');

    expect(readRetroRecord(repo.root, repo.runId)).toMatchObject({ warnings: ['audit-missing'], complete: true });
    expect(readPhaseName(repo.root, repo.runId)).toBe('closed');
  });

  // Removing or emptying a committed record stays an unauthorized change: only the delivery check refuses it.
  test.each([
    ['deleted', (file: string) => fs.rmSync(file), 'forbidden-change'],
    ['emptied', (file: string) => fs.writeFileSync(file, ''), 'audit-foreign'],
  ])('a committed record that is %s is refused by name', (_name, damage, reason) => {
    repo.cleanup();
    repo = makeSealedRepo();
    damage(audit());

    expect(finish()).toMatchObject({ status: 'rejected', reasons: [reason], details: [{ paths: [`docs/awm/audit/${repo.runId}.jsonl`] }] });
    expect(markers()).toBe(0);
  });

  test('after rework the same run does a new retro into the same archive, with no manual step', () => {
    finding();
    finish();
    reopenCycle(repo.root, repo.runId);
    accreditReviews(repo.root, repo.runId, 2);
    repo.snapshot('docs: rework');
    accreditReviews(repo.root, repo.runId, 3);
    expect(sealCycle(repo.root, repo.runId, { plan: SEALED_PLAN })).toMatchObject({ status: 'sealed' });
    finding('after-rework');

    expect(finish()).toMatchObject({ status: 'applied', retroComplete: true, archiveCount: 1, ledger: { findings: 2 } });
    expect(archivedSignatures()).toEqual(['sig-1', 'after-rework']);
    expect(markers()).toBe(1);
  });

  // Item: a reopened round is not complete. Routing reads the markers, so all three go.
  test('reopen removes the markers of the round, keeping quoted examples and line endings', () => {
    const original = ['# Feature', '', '```markdown', '<!-- awm-docs-complete: 2000-01-01 -->', '<!-- awm-retro-complete: 2000-01-01 -->', '```', '', '- [x] work', ''].join('\r\n');
    reopenCycle(repo.root, repo.runId);
    repo.put(SEALED_PLAN, original);
    repo.snapshot('docs: crlf plan');
    accreditReviews(repo.root, repo.runId, 2);
    expect(sealCycle(repo.root, repo.runId, { plan: SEALED_PLAN })).toMatchObject({ status: 'sealed' });
    finishPhase(repo.root, repo.runId, 'docs');
    finish();
    expect(plan().split('\r\n').filter((line) => line.startsWith('<!-- awm-'))).toHaveLength(5);

    expect(reopenCycle(repo.root, repo.runId)).toEqual({ state: 'active', markerRemoved: true });

    expect(plan()).toBe(original);
  });

  test('a marker that came from the base is not removed by reopen', () => {
    const bare = makeNativeRepo();
    try {
      fs.mkdirSync(path.join(bare.root, 'docs', 'plans'), { recursive: true });
      const inherited = '# Old\n<!-- awm-docs-complete: 2026-01-01 -->\n';
      fs.writeFileSync(path.join(bare.root, 'docs', 'plans', 'feature.md'), inherited);
      bare.git('add', '-A');
      bare.git('commit', '-q', '-m', 'docs: inherited plan');
      const { runId } = openRun(bare.root, openOptions());
      closeRun(bare.root, bare.runId);
      bindRun(bare.root, runId, bare.root);
      appendRunEvents(bare.root, runId, 'cli', [{ type: 'plan.bound', producer: 'cli', operationId: 'plan', data: { planRef: SEALED_PLAN } }]);
      fs.appendFileSync(path.join(bare.root, SEALED_PLAN), '<!-- awm-retro-complete: 2026-12-24 -->\n');

      expect(reopenCycle(bare.root, runId)).toEqual({ state: 'active', markerRemoved: true });

      expect(fs.readFileSync(path.join(bare.root, SEALED_PLAN), 'utf8')).toBe(inherited);
    } finally { bare.cleanup(); }
  });

  // Item: an unreadable record is an operational warning for the retro; delivery still refuses it.
  const unreadable = (): void => {
    const target = path.join('docs', 'awm', 'audit', `${repo.runId}.jsonl`);
    const denied = () => Object.assign(new Error('permission denied'), { code: 'EACCES' });
    for (const method of ['readFileSync', 'openSync', 'accessSync'] as const) {
      const real = fs[method] as (...args: unknown[]) => unknown;
      jest.spyOn(fs, method).mockImplementation(((file: unknown, ...rest: unknown[]) => {
        if (typeof file === 'string' && file.endsWith(target)) throw denied();
        return real(file, ...rest);
      }) as never);
    }
  };

  test.each([['uncommitted', false], ['committed', true]])('an unreadable %s record warns and the retro completes; delivery refuses it by name', (_name, committed) => {
    if (committed) { repo.cleanup(); repo = makeSealedRepo(); branch = detectBranch(repo.root); }
    finding();
    unreadable();

    const result = finish();
    const delivery = verifyDelivery(repo.root, repo.runId);
    const docs = finishPhase(repo.root, repo.runId, 'docs');

    expect(result).toMatchObject({ status: 'applied', retroComplete: true, archiveCount: 1, warnings: ['audit-unavailable'] });
    expect(delivery).toMatchObject({
      canDeliver: false, reasons: ['audit-unreadable'],
      details: [{ paths: [`docs/awm/audit/${repo.runId}.jsonl`], next: expect.stringContaining('read') }],
    });
    expect(docs).toMatchObject({ status: 'rejected', reasons: ['audit-unreadable'] });
    expect(markers()).toBe(1);
  });

  test('an unreadable record does not excuse a technical change', () => {
    repo.put('src/app.ts', 'export const app = 2;\n');
    unreadable();

    expect(finish()).toMatchObject({ status: 'rejected', retroComplete: false, reasons: ['audit-unreadable', 'technical-change'] });
    expect(markers()).toBe(0);
  });

  test('finishing docs after the retro keeps the delivery intact', () => {
    finish();

    expect(finishPhase(repo.root, repo.runId, 'docs')).toMatchObject({ status: 'applied' });
    expect(verifyDelivery(repo.root, repo.runId)).toMatchObject({ canDeliver: true });
  });
});
