import { cycleStatus } from '../../../src/core/evidence/phase-state';
import fs from 'fs';
import path from 'path';
import { finishRetro, probeAudit } from '../../../src/core/ledger/retro';
import { addEntry, detectBranch, ledgerPath, runArchivePath } from '../../../src/core/ledger/store';
import { readRetroRecord } from '../../../src/core/evidence/store';
import { verifyDelivery } from '../../../src/core/evidence/delivery';
import * as auditStore from '../../../src/core/audit/store';
import { auditFile, auditLines } from '../../helpers/audit-fixture';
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

  test('a present audit: archive, one retro event, one marker, delivery intact', () => {
    finding();

    const first = finish();
    expect(cycleStatus(repo.root, repo.runId).next).toBe('docs');
    const second = finish();

    expect(first).toMatchObject({ status: 'applied', retroComplete: true, archiveCount: 1, warnings: [], path: SEALED_PLAN, ledger: { findings: 1 } });
    expect(second).toMatchObject({ status: 'applied', retroComplete: true, archiveCount: 1, warnings: [] });
    expect(plan().endsWith('<!-- awm-retro-complete: 2026-12-24 -->\n')).toBe(true);
    expect(markers()).toBe(1);
    expect(retroEvents()).toHaveLength(1);
    expect(verifyDelivery(repo.root, repo.runId)).toMatchObject({ canDeliver: true });
  });

  test('a missing audit warns once, is not recreated and does not block', () => {
    fs.rmSync(audit());

    const missingAudit = finish();
    const again = finish();

    expect(missingAudit.warnings).toEqual(['audit-missing']);
    expect(missingAudit).toMatchObject({ status: 'applied', retroComplete: true, archiveCount: 0, archive: null });
    expect(again.warnings).toEqual(['audit-missing']);
    expect(readRetroRecord(repo.root, repo.runId)).toMatchObject({ warnings: ['audit-missing'], complete: true });
    expect(fs.existsSync(audit())).toBe(false);
    expect(markers()).toBe(1);
  });

  test('an empty audit warns and does not block the retro or the delivery', () => {
    fs.writeFileSync(audit(), '');
    finding();

    expect(finish()).toMatchObject({ status: 'applied', retroComplete: true, warnings: ['audit-empty'], archiveCount: 1 });
    expect(fs.readFileSync(audit(), 'utf8')).toBe('');
    expect(verifyDelivery(repo.root, repo.runId)).toMatchObject({ canDeliver: true });
  });

  // Item: only an empty record that is not versioned is a lost one. Staging or committing it is a write.
  test.each([
    ['staged', () => { repo.git('add', '-f', audit()); }],
    ['committed', () => { repo.git('add', '-f', audit()); repo.git('commit', '-q', '-m', 'chore: emptied record'); }],
  ])('a record truncated and then %s is refused by name', (_name, record) => {
    fs.writeFileSync(audit(), '');
    record();

    const refusal = { reasons: ['audit-foreign'], details: [{ paths: [`docs/awm/audit/${repo.runId}.jsonl`] }] };
    expect(verifyDelivery(repo.root, repo.runId)).toMatchObject({ canDeliver: false, ...refusal });
    expect(finish()).toMatchObject({ status: 'rejected', retroComplete: false, ...refusal });
    expect(markers()).toBe(0);
  });

  // Item: with the record intact on disk, what gets versioned must still be a copy the CLI left after the seal.
  const linesOf = (content: string): string[] => content.split(/(?<=\n)/);
  const beforeSeal = (content: string): string => {
    const lines = linesOf(content);
    return lines.slice(0, lines.findIndex((line) => line.includes('"qa.approved"'))).join('');
  };
  /** Versions `copy` as the record and puts the real one back on disk. */
  const version = (copy: string, how: 'staged' | 'committed'): void => {
    const intact = fs.readFileSync(audit(), 'utf8');
    fs.writeFileSync(audit(), copy);
    repo.git('add', '-f', audit());
    if (how === 'committed') repo.git('commit', '-q', '-m', 'chore: record');
    fs.writeFileSync(audit(), intact);
  };
  const foreign = () => ({ canDeliver: false, reasons: ['audit-foreign'], details: [{ paths: [`docs/awm/audit/${repo.runId}.jsonl`] }] });

  const copies: Array<[string, (content: string) => string]> = [
    ['empty', () => ''],
    ['cut inside a line', (content) => content.slice(0, -10)],
    ['cut before the seal', beforeSeal],
  ];
  describe.each(['staged', 'committed'] as const)('a %s copy of an intact record', (how) => {
    test.each(copies)('%s is refused by name', (_name, cut) => {
      const copy = cut(fs.readFileSync(audit(), 'utf8'));
      version(copy, how);

      expect(verifyDelivery(repo.root, repo.runId)).toMatchObject(foreign());
      expect(finish()).toMatchObject({ status: 'rejected', retroComplete: false });
      expect(markers()).toBe(0);
    });

    test('left behind by later events of the CLI is accepted', () => {
      version(fs.readFileSync(audit(), 'utf8'), how);

      expect(finish()).toMatchObject({ status: 'applied', retroComplete: true });
      expect(retroEvents()).toHaveLength(1);
      expect(verifyDelivery(repo.root, repo.runId)).toMatchObject({ canDeliver: true });
    });

    test('shorter than the copy already committed is refused', () => {
      const earlier = fs.readFileSync(audit(), 'utf8');
      finish();
      version(fs.readFileSync(audit(), 'utf8'), 'committed');
      version(earlier, how);

      expect(verifyDelivery(repo.root, repo.runId)).toMatchObject(foreign());
    });
  });

  test('an audit path that cannot be used warns as unavailable', () => {
    fs.rmSync(audit());
    fs.mkdirSync(audit());

    expect(finish()).toMatchObject({ status: 'applied', warnings: ['audit-unavailable'] });
  });

  test('presence is read from metadata alone: any non-empty file passes it, and only it', () => {
    fs.writeFileSync(audit(), 'not an audit record');
    const reads = jest.spyOn(fs, 'readFileSync');
    const opens = jest.spyOn(fs, 'openSync');

    expect(probeAudit(repo.root, repo.runId)).toBeNull();

    expect(reads).not.toHaveBeenCalled();
    expect(opens).not.toHaveBeenCalled();
    jest.restoreAllMocks();
    // Foreign content is still an unauthorized write: the delivery check of S9 refuses it by name.
    expect(finish()).toMatchObject({
      status: 'rejected', retroComplete: false, reasons: ['audit-foreign'],
      details: [{ paths: [`docs/awm/audit/${repo.runId}.jsonl`], next: expect.any(String) }],
    });
    expect(markers()).toBe(0);
  });

  test('a failed operational archive prevents the marker; the retry archives once', () => {
    finding();
    const real = fs.renameSync;
    jest.spyOn(fs, 'renameSync').mockImplementation(((from: fs.PathLike, to: fs.PathLike) => {
      if (String(from).endsWith(`${path.basename(ledgerPath(repo.root, branch))}`)) throw Object.assign(new Error('denied'), { code: 'EACCES' });
      return real(from, to);
    }) as never);

    const archiveError = finish();

    expect(archiveError.retroComplete).toBe(false);
    expect(archiveError).toMatchObject({
      status: 'rejected', reasons: ['ledger-archive-failed'], archiveCount: 0,
      details: [{ next: expect.stringContaining('EACCES') }],
    });
    expect(markers()).toBe(0);
    expect(retroEvents()).toHaveLength(0);

    jest.restoreAllMocks();
    const retry = finish();

    expect(retry).toMatchObject({ status: 'applied', retroComplete: true });
    expect(retry.archiveCount).toBe(1);
    expect(markers()).toBe(1);
  });

  test('interrupted between archive and marker, the retry reuses the archive and the warning', () => {
    finding();
    fs.rmSync(audit());
    const real = auditStore.replaceFile;
    jest.spyOn(auditStore, 'replaceFile').mockImplementation((file, content, mode) => {
      if (file.endsWith('feature.md')) throw Object.assign(new Error('denied'), { code: 'EDQUOT' });
      return real(file, content, mode);
    });

    expect(finish()).toMatchObject({
      status: 'rejected', retroComplete: false, archiveCount: 1, warnings: ['audit-missing'], reasons: ['plan-write-failed'],
      details: [{ paths: [SEALED_PLAN], next: expect.stringContaining('--phase retro') }],
    });
    expect(markers()).toBe(0);
    const archived = fs.readFileSync(runArchive(), 'utf8');

    jest.restoreAllMocks();
    expect(finish()).toMatchObject({ status: 'applied', retroComplete: true, archiveCount: 1, warnings: ['audit-missing'], ledger: { findings: 1 } });
    expect(fs.readFileSync(runArchive(), 'utf8')).toBe(archived);
    expect(markers()).toBe(1);
  });

  const archivedSignatures = (): string[] => fs.readFileSync(runArchive(), 'utf8').split('\n').filter(Boolean)
    .map((line) => (JSON.parse(line) as { signature: string }).signature);

  test('findings added after an interrupted archive join it and are reported', () => {
    finding();
    const real = auditStore.replaceFile;
    jest.spyOn(auditStore, 'replaceFile').mockImplementation((file, content, mode) => {
      if (file.endsWith('feature.md')) throw new Error('interrupted');
      return real(file, content, mode);
    });
    finish();
    jest.restoreAllMocks();
    finding('later');

    expect(finish()).toMatchObject({ status: 'applied', retroComplete: true, archiveCount: 1, ledger: { findings: 2 } });
    expect(archivedSignatures()).toEqual(['sig-1', 'later']);
    expect(fs.existsSync(ledgerPath(repo.root, branch))).toBe(false);
    expect(markers()).toBe(1);
  });

});
