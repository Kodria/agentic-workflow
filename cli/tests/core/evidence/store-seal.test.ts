import fs from 'fs';
import os from 'os';
import path from 'path';
import { assessReturn, messageDigest } from '../../../src/core/evidence/native-verdict';
import { childIdentity } from '../../../src/core/evidence/dispatch-record';
import { appendRunEvents, closeRun } from '../../../src/core/audit/binding';
import { reopenCycle, sealCycle } from '../../../src/core/evidence/approval';
import { readRun } from '../../../src/core/audit/read';
import * as approvalRecord from '../../../src/core/evidence/approval-record';
import { approvalDigest, readPhaseName, writePhase, type Approval } from '../../../src/core/evidence/approval-record';
import { verifyDelivery } from '../../../src/core/evidence/delivery';
import { finishPhase } from '../../../src/core/evidence/post-qa';
import { executionPlanDigest } from '../../../src/core/plan/identity';
import { launchBlock, readPhaseState } from '../../../src/core/evidence/phase-state';
import { reserveDispatch } from '../../../src/core/evidence/dispatch-store';
import { settleReturn, type ReturnObservation } from '../../../src/core/evidence/settlement';
import { block as verdictBlock, makeNativeRepo, runCli, type NativeRepo } from '../../helpers/native-fixture';
import { auditLines } from '../../helpers/audit-fixture';

// S9 (design 6.1, no journal): the seal consumes the S5 receipts through the real path and runs nothing.
describe('native seal', () => {
  const PLAN_FILE = 'docs/plans/feature.md';
  const SENSORS = '.awm/sensors.json';
  let repo: NativeRepo;
  beforeEach(() => {
    repo = makeNativeRepo({ negotiated: true });
    write(PLAN_FILE, '# Feature\n\n- [x] work\n');
    write(SENSORS, JSON.stringify({ schemaVersion: 3, mode: 'opt-out', reason: 'documentation only' }));
    write('src/app.ts', 'export const app = 1;\n');
    repo.git('add', '-f', SENSORS);
    commit('feat: candidate');
  });
  afterEach(() => { repo.cleanup(); });

  const write = (file: string, content: string): void => {
    fs.mkdirSync(path.dirname(path.join(repo.root, file)), { recursive: true });
    fs.writeFileSync(path.join(repo.root, file), content);
  };
  const commit = (message: string): void => { repo.git('add', '-A'); repo.git('commit', '-q', '-m', message); };
  const read = (file: string): string => fs.readFileSync(path.join(repo.root, file), 'utf8');
  const reserve = (role: string, round = 1): string => reserveDispatch(repo.root, repo.runId, {
    kind: 'review', provider: 'codex', sessionId: 'controller', scope: 'branch', phase: 'qa', role, implementers: ['parent'], round,
  }).dispatchId;
  const deliver = (dispatchId: string, over: Partial<ReturnObservation> & { result?: 'clean' | 'changes-requested' } = {}) => {
    const { result = 'clean', ...rest } = over;
    const message = verdictBlock(dispatchId, result, result === 'clean' ? [] : ['F1']);
    return settleReturn(repo.root, repo.runId, {
      provider: 'codex', sessionId: 'controller', dispatchId, identity: childIdentity('codex', dispatchId), physical: null,
      source: 'codex-thread-read', returned: assessReturn(message), fingerprint: messageDigest(message), conflict: false, interrupted: false, ...rest,
    });
  };
  const review = (role: string, over: Parameters<typeof deliver>[1] = {}, round = 1): string => {
    const dispatchId = reserve(role, round);
    deliver(dispatchId, over);
    return dispatchId;
  };
  const bothReviews = (): string[] => [review('fidelity'), review('quality-lens')];
  const seal = (options: { plan?: string } = { plan: PLAN_FILE }) => sealCycle(repo.root, repo.runId, options);
  const rejected = (...reasons: string[]) => ({ status: 'rejected', reasons: expect.arrayContaining(reasons), details: expect.any(Array) });
  const phaseIs = () => readPhaseState(repo.root);

  const cycleFile = (name: string): string => path.join(repo.root, '.awm', 'evidence', 'cycles', repo.runId, name);

  test('a failure while sealing leaves the run active and says what to do', () => {
    bothReviews();
    fs.mkdirSync(cycleFile('worktree.json/held'), { recursive: true });

    expect(() => seal()).toThrow(/nothing was sealed.*awm cycle seal --run/);
    expect(readPhaseName(repo.root, repo.runId)).toBe('active');
    expect(launchBlock(repo.root)).toBeNull();

    fs.rmSync(cycleFile('worktree.json'), { recursive: true });
    expect(seal()).toMatchObject({ status: 'sealed' });
  });

  test('a failure after publication keeps the seal and says how to finish it', () => {
    bothReviews();
    const real = fs.renameSync;
    const spy = jest.spyOn(fs, 'renameSync').mockImplementation(((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to).endsWith('feature.md')) throw Object.assign(new Error('denied'), { code: 'EDQUOT' });
      return real(from, to);
    }) as never);
    try {
      expect(() => seal()).toThrow(/published but not finished.*awm cycle seal --run/);
    } finally { spy.mockRestore(); }

    expect(seal()).toMatchObject({ status: 'sealed', recovered: true });
    expect(read(PLAN_FILE)).toContain('awm-qa-complete');
  });

  test('a published seal whose state says active is incoherent, and says how to get out', () => {
    bothReviews();
    seal();
    writePhase(repo.root, repo.runId, 'active');

    expect(seal({})).toMatchObject({
      status: 'rejected', reasons: ['seal-incoherent'],
      details: [{ reason: 'seal-incoherent', next: expect.stringContaining('awm cycle reopen') }],
    });
    expect(verifyDelivery(repo.root, repo.runId)).toMatchObject({ canDeliver: false, reasons: ['seal-lost'] });
  });

  // The fixture seals limited (opt-out): absent files are allowed there, a name spelled otherwise is not absent.
  test('a limited seal refuses a file the disk spells otherwise, and says how to rename it', () => {
    bothReviews();
    const real = fs.readdirSync as (...a: unknown[]) => unknown[];
    const spy = jest.spyOn(fs, 'readdirSync').mockImplementation(((target: fs.PathLike, ...rest: unknown[]) => {
      const names = real(target, ...rest);
      return path.resolve(String(target)) === path.resolve(repo.root, 'src') ? names.map((name) => (name === 'app.ts' ? 'App.ts' : name)) : names;
    }) as never);
    try {
      expect(seal()).toMatchObject({
        status: 'rejected', reasons: ['disk-differs-from-commit'],
        details: [{ paths: ['src/app.ts'], next: expect.stringContaining('git mv') }],
      });
    } finally { spy.mockRestore(); }
  });

  test('a held seal lock is named by its own path', () => {
    bothReviews();
    fs.mkdirSync(path.dirname(cycleFile('seal.lock')), { recursive: true });
    fs.writeFileSync(cycleFile('seal.lock'), JSON.stringify({ pid: process.pid, host: os.hostname(), nonce: 'other' }));

    expect(() => seal()).toThrow(`.awm/evidence/cycles/${repo.runId}/seal.lock`);
  }, 30_000);

  test('marks and reopens a CRLF plan without rewriting its lines or its quoted examples', () => {
    const original = ['# Feature', '', '```markdown', '<!-- awm-qa-complete: 2000-01-01 -->', '```', '', '- [x] work', ''].join('\r\n');
    write(PLAN_FILE, original);
    commit('docs: plan');
    bothReviews();
    const mark = (phase: string): string => `<!-- awm-${phase}-complete: ${new Date().toISOString().slice(0, 10)} -->\r\n`;

    expect(seal()).toMatchObject({ status: 'sealed' });
    expect(read(PLAN_FILE)).toBe(`${original}${mark('qa')}`);
    expect(finishPhase(repo.root, repo.runId, 'docs')).toMatchObject({ status: 'applied' });
    expect(read(PLAN_FILE)).toBe(`${original}${mark('qa')}${mark('docs')}`);

    expect(reopenCycle(repo.root, repo.runId)).toEqual({ state: 'active', markerRemoved: true });
    expect(read(PLAN_FILE)).toBe(original);
  });

  test('without any accredited return there is no seal, and nothing freezes', () => {
    expect(seal()).toEqual(rejected('verdicts-missing'));
    reserve('fidelity');
    expect(seal()).toEqual(rejected('verdict-pending'));
    expect(phaseIs()).toEqual({ frozen: false });
    expect(read(PLAN_FILE)).not.toContain('awm-qa-complete');
  });

  test('a claimed receipt, or presence without a verdict, does not accredit', () => {
    review('fidelity');
    const claimed = reserve('quality-lens');
    const forged = path.join(repo.root, '.awm', 'evidence', 'cycles', repo.runId, 'verdicts', `${claimed}.json`);
    fs.mkdirSync(path.dirname(forged), { recursive: true });
    fs.writeFileSync(forged, JSON.stringify({ schema: 'awm-verdict-receipt/v1', runId: repo.runId, dispatchId: claimed, result: 'clean' }));
    expect(seal()).toEqual(rejected('verdict-pending'));
    deliver(claimed, { returned: null, fingerprint: null });
    expect(seal()).toEqual(rejected('verdict-pending'));
  });

  test('the implementer, or one identity for both reviews, does not count', () => {
    const own = reserveDispatch(repo.root, repo.runId, { kind: 'implementation', provider: 'codex', sessionId: 'controller', scope: 'S9' }).dispatchId;
    const implementer = childIdentity('codex', 'implementer');
    settleReturn(repo.root, repo.runId, {
      provider: 'codex', sessionId: 'controller', dispatchId: own, identity: implementer, physical: null,
      source: 'codex-thread-read', returned: assessReturn('status: DONE'), fingerprint: messageDigest('status: DONE'), conflict: false, interrupted: false,
    });
    review('fidelity');
    const second = reserve('quality-lens');
    deliver(second, { identity: implementer });
    expect(seal().status).toBe('rejected');

    const shared = childIdentity('codex', 'one-reviewer');
    review('fidelity', { identity: shared }, 2);
    review('quality-lens', { identity: shared }, 2);
    expect(seal().status).toBe('rejected');
  });

  test.each([true, false])('parallel panel returns cannot supersede each other (clean first: %s)', cleanFirst => {
    review('fidelity');
    const first = reserve('quality-lens');
    const second = reserve('quality-lens');
    if (cleanFirst) {
      deliver(second);
      expect(seal()).toEqual(rejected('verdict-pending'));
    }
    deliver(first, { result: 'changes-requested' });
    if (!cleanFirst) deliver(second);
    expect(seal()).toEqual(rejected('verdict-blocker'));
    expect(fs.existsSync(cycleFile('approval.json'))).toBe(false);
    review('quality-lens', {}, 2);
    expect(seal().status).toBe('sealed');
  });

  test('an open blocker prevents the seal until a later round of the same obligation is clean', () => {
    review('fidelity');
    review('quality-lens', { result: 'changes-requested' });
    expect(seal()).toEqual(rejected('verdict-blocker'));
    review('quality-lens', {}, 2);
    expect(seal().status).toBe('sealed');
  });

  test.each([
    ['a clean round 1 supersedes an older blocked round 2', 'changes-requested', 'clean', 'sealed'],
    ['a blocked round 1 supersedes an older clean round 2', 'clean', 'changes-requested', 'rejected'],
  ] as const)('after a reopen restarts the rounds, %s', (_name, older, newer, status) => {
    review('fidelity');
    review('quality-lens', { result: older }, 2);
    review('quality-lens', { result: newer }, 1);
    expect(seal().status).toBe(status);
  });

  test('the cycle state ignores itself, so no commit carries it into a fresh clone', () => {
    // A repository where `sensors init` never wrote the managed ignore block.
    fs.writeFileSync(path.join(repo.root, '.gitignore'), 'node_modules/\n');
    repo.git('add', '.gitignore');
    repo.git('commit', '-q', '-m', 'chore: no awm ignore');
    const untracked = (): string => repo.git('status', '--porcelain', '--untracked-files=all', '--', '.awm/evidence');
    review('fidelity');
    expect(fs.existsSync(path.join(repo.root, '.awm', 'evidence', 'cycles', repo.runId, 'verdicts'))).toBe(true);
    expect(untracked()).toBe('');
    review('quality-lens');
    expect(seal().status).toBe('sealed');
    repo.git('add', '-A');
    expect(repo.git('ls-files', '--', '.awm/evidence')).toBe('');
  });

  test('a child refused for reuse leaves no model on the review it did not do', () => {
    const shared = childIdentity('codex', 'one-child');
    const first = review('fidelity', { identity: shared, observedModel: 'claude-opus-4-1' });
    const second = review('quality-lens', { identity: shared, observedModel: 'claude-sonnet-5-6' });

    const ended = (dispatch: string) => readRun(repo.root, repo.runId).events
      .filter((event) => event.type === 'review.end' && event.ids.dispatch === dispatch).map((event) => event.data);
    expect(ended(first)).toEqual([expect.objectContaining({ observedModel: 'claude-opus-4-1' })]);
    expect(ended(second)).toEqual([expect.objectContaining({ outcome: 'unknown' })]);
    expect(ended(second)[0]).not.toHaveProperty('observedModel');
  });

  describe('refusals that only a transaction caught halfway reaches', () => {
    const qa = (): void => { review('fidelity'); review('quality-lens'); };
    const altered = (change: Partial<Approval>): void => {
      const { digest: _digest, ...body } = { ...JSON.parse(fs.readFileSync(cycleFile('approval.json'), 'utf8')) as Approval, ...change };
      fs.writeFileSync(cycleFile('approval.json'), `${JSON.stringify({ ...body, digest: approvalDigest(body) })}\n`);
    };

    test('a plan other than the one the run is bound to', () => {
      qa();
      write('docs/plans/other.md', '# Other\n\n- [x] work\n');
      commit('docs: another plan');
      appendRunEvents(repo.root, repo.runId, 'cli', [{ type: 'plan.bound', producer: 'cli', operationId: 'bound', data: { planRef: PLAN_FILE } }]);

      expect(seal({ plan: 'docs/plans/other.md' })).toEqual(rejected('plan-mismatch'));
    });

    test('a candidate that moves while the seal is being taken', () => {
      qa();
      const real = approvalRecord.writePhase;
      const spy = jest.spyOn(approvalRecord, 'writePhase').mockImplementation((root, runId, phase) => {
        real(root, runId, phase);
        if (phase === 'sealing') write('src/late.ts', 'export const late = 1;\n');
      });
      try {
        const outcome = seal();
        expect(outcome).toEqual(rejected('candidate-changed'));
        expect((outcome as { details: Array<{ paths?: string[] }> }).details[0].paths).toContain('src/late.ts');
      } finally { spy.mockRestore(); }
      expect(readPhaseName(repo.root, repo.runId)).toBe('active');
      expect(fs.existsSync(cycleFile('approval.json'))).toBe(false);
    });

    test('a seal of another checkout is not resumed', () => {
      qa();
      expect(seal().status).toBe('sealed');
      writePhase(repo.root, repo.runId, 'sealing');
      altered({ rootDigest: `sha256:${'0'.repeat(64)}` });

      expect(seal()).toEqual(rejected('seal-foreign-checkout'));
      expect(readPhaseName(repo.root, repo.runId)).toBe('sealing');
    });

    test('a seal left in sealing does not deliver', () => {
      qa();
      expect(seal().status).toBe('sealed');
      writePhase(repo.root, repo.runId, 'sealing');

      expect(verifyDelivery(repo.root, repo.runId)).toMatchObject({ canDeliver: false, reasons: ['seal-incomplete'] });
    });

    test('more commits after the seal than delivery examines', () => {
      qa();
      expect(seal().status).toBe('sealed');
      for (let index = 0; index < 201; index++) repo.git('commit', '-q', '--allow-empty', '-m', `chore: ${index}`);

      expect(verifyDelivery(repo.root, repo.runId)).toMatchObject({ canDeliver: false, reasons: ['too-many-commits'] });
    }, 120_000);
  });

  test('slice reviews of the build phase are not the QA verdicts a seal needs', () => {
    for (const [role, scope] of [['specification', 'S1'], ['code-quality', 'S7']]) {
      deliver(reserveDispatch(repo.root, repo.runId, {
        kind: 'review', provider: 'codex', sessionId: 'controller', scope, phase: 'build', role, implementers: ['parent'], round: 1,
      }).dispatchId);
    }
    expect(seal()).toEqual(rejected('verdicts-missing'));
    review('fidelity');
    expect(seal()).toEqual(rejected('verdicts-missing'));
  });

  test('every QA obligation must judge the current candidate, whatever else is current', () => {
    review('security');
    write('src/app.ts', 'export const app = 2;\n');
    commit('fix: after security review');
    review('fidelity');
    review('quality-lens');
    expect(seal()).toEqual(rejected('verdict-stale'));
    review('security', {}, 2);
    expect(seal().status).toBe('sealed');
  });

  test('a slice whose quality review was asked before its specification review is out of order', () => {
    const slice = (role: string): string => reserveDispatch(repo.root, repo.runId, {
      kind: 'review', provider: 'codex', sessionId: 'controller', scope: 'S2', phase: 'build', role, implementers: ['parent'], round: 1,
    }).dispatchId;
    const quality = slice('code-quality');
    const until = Date.now() + 5;
    while (Date.now() < until) { /* two reservations need two instants */ }
    deliver(slice('specification'));
    deliver(quality);
    bothReviews();
    expect(seal()).toEqual(rejected('verdict-order'));
  });

  test('closing the run takes a sealed cycle to closed, even if the first attempt stopped half way', () => {
    const stored = (): string | null => readPhaseName(repo.root, repo.runId);
    bothReviews();
    expect(seal().status).toBe('sealed');
    closeRun(repo.root, repo.runId);
    expect(stored()).toBe('closed');
    expect(verifyDelivery(repo.root, repo.runId)).toMatchObject({ approved: true, canDeliver: true });
    writePhase(repo.root, repo.runId, 'sealed');
    closeRun(repo.root, repo.runId);
    expect(stored()).toBe('closed');
  });

  test('closing a run that was never sealed records no seal', () => {
    closeRun(repo.root, repo.runId);
    expect(readPhaseName(repo.root, repo.runId)).toBeNull();
  });

  test('a conflict observed after accreditation and before the seal denies it', () => {
    const [specification] = bothReviews();
    deliver(specification, { conflict: true, result: 'changes-requested' });
    expect(seal()).toEqual(rejected('verdict-pending'));
  });

  test('verdicts of an earlier candidate do not seal the current one', () => {
    bothReviews();
    write('src/app.ts', 'export const app = 2;\n');
    commit('fix: after review');
    expect(seal()).toEqual(rejected('verdict-stale'));
  });

  test('a dirty tree, or a QA marker no seal wrote, is refused', () => {
    bothReviews();
    write('src/app.ts', 'export const app = 3;\n');
    expect(seal()).toEqual({
      status: 'rejected', reasons: ['tree-dirty'],
      details: [{ reason: 'tree-dirty', paths: ['src/app.ts'], next: expect.stringContaining('commit') }],
    });
    write('src/app.ts', 'export const app = 1;\n');
    write(PLAN_FILE, `${read(PLAN_FILE)}\n<!-- awm-qa-complete: 2026-12-24 -->\n`);
    commit('docs: self marked');
    review('fidelity', {}, 2);
    review('quality-lens', {}, 2);
    expect(seal()).toEqual(rejected('plan-marker-unsealed'));
  });

  test('two valid identities seal a declared limitation: linked to run and plan, marked once, not certified', () => {
    bothReviews();
    const commitBefore = repo.git('rev-parse', 'HEAD');
    const outcome = seal();
    if (outcome.status !== 'sealed') throw new Error(JSON.stringify(outcome));
    const limited = outcome.approval.sensors;
    expect(limited.overall).toBe('not_certified');
    expect(limited.receiptDigest).toBeNull();
    expect(limited).toMatchObject({ level: 'limited', mode: 'opt-out', reason: 'documentation only' });
    expect(outcome.approval).toMatchObject({ commit: commitBefore, plan: { ref: PLAN_FILE, marked: false }, runId: repo.runId });
    expect(outcome.approval.verdicts.map((verdict) => verdict.role).sort()).toEqual(['fidelity', 'quality-lens']);
    expect(outcome.warnings.join(' ')).toMatch(/not certified/);
    expect(phaseIs()).toEqual({ frozen: true, state: 'sealed' });
    expect(read(PLAN_FILE).match(/awm-qa-complete/g)).toHaveLength(1);
    // The marker keeps the execution identity the admission bound.
    expect(executionPlanDigest(read(PLAN_FILE))).toBe(outcome.approval.plan!.executionDigest);
    const events = auditLines(repo.root, repo.runId);
    expect(events.filter((event) => event.type === 'plan.bound')).toHaveLength(1);
    expect(events.find((event) => event.type === 'qa.approved')).toMatchObject({ data: { identity: commitBefore, result: 'limited' } });

    // Running it again resumes the same seal: no second approval, marker or event.
    expect(seal({})).toMatchObject({ status: 'sealed', recovered: true });
    expect(read(PLAN_FILE).match(/awm-qa-complete/g)).toHaveLength(1);
    expect(auditLines(repo.root, repo.runId).filter((event) => event.type === 'qa.approved')).toHaveLength(1);
  });

  test('an interruption after the approval was published is recovered without judging again', () => {
    bothReviews();
    const outcome = seal();
    if (outcome.status !== 'sealed') throw new Error('not sealed');
    // The process died between publishing the approval and recording the phase and the marker.
    const state = path.join(repo.root, '.awm', 'evidence', 'cycles', repo.runId, 'state.json');
    fs.writeFileSync(state, JSON.stringify({ schema: 'awm-phase-state/v1', runId: repo.runId, state: 'sealing' }));
    write(PLAN_FILE, '# Feature\n\n- [x] work\n');
    expect(phaseIs()).toEqual({ frozen: true, state: 'sealing' });
    expect(seal({})).toMatchObject({ status: 'sealed', recovered: true, approval: { digest: outcome.approval.digest } });
    expect(phaseIs()).toEqual({ frozen: true, state: 'sealed' });
    expect(read(PLAN_FILE)).toContain('awm-qa-complete');
  });

  test('a lost approval is not remade from the marker: it takes an explicit reopen and a new QA', () => {
    bothReviews();
    expect(seal().status).toBe('sealed');
    fs.rmSync(path.join(repo.root, '.awm', 'evidence', 'cycles', repo.runId, 'approval.json'));
    expect(seal({})).toEqual({ status: 'rejected', reasons: ['seal-lost'], details: expect.any(Array) });
    expect(reopenCycle(repo.root, repo.runId)).toEqual({ state: 'active', markerRemoved: true });
    expect(read(PLAN_FILE)).not.toContain('awm-qa-complete');
    expect(phaseIs()).toEqual({ frozen: false });
  });

  test('an existing seal is resumed only for the history it sealed, and reports whether it still delivers', () => {
    bothReviews();
    expect(seal().status).toBe('sealed');

    write('src/app.ts', 'export const app = 9;\n');
    const changed = runCli(['cycle', 'seal', '--run', repo.runId], repo.root);
    expect(changed.status).toBe(1);
    expect(JSON.parse(changed.stdout)).toMatchObject({ status: 'sealed', recovered: true, delivery: { canDeliver: false, reasons: ['technical-change'] } });

    repo.git('checkout', '-q', '--', 'src/app.ts');
    repo.git('commit', '-q', '--amend', '--allow-empty', '-m', 'rewritten');
    expect(seal({})).toEqual({ status: 'rejected', reasons: ['history-rewritten'], details: expect.any(Array) });
  });

  test('without a plan no marker is written, and the CLI reports a rejection with a non-zero exit', () => {
    const rejectedRun = runCli(['cycle', 'seal', '--run', repo.runId], repo.root);
    expect(rejectedRun.status).toBe(1);
    expect(JSON.parse(rejectedRun.stdout)).toMatchObject({ status: 'rejected' });
    bothReviews();
    const sealed = runCli(['cycle', 'seal', '--run', repo.runId], repo.root);
    expect(sealed.status).toBe(0);
    expect(JSON.parse(sealed.stdout)).toMatchObject({ status: 'sealed', level: 'limited', plan: null, receipt: null, overall: 'not_certified' });
    expect(sealed.stderr).toMatch(/not certified/);
    expect(read(PLAN_FILE)).not.toContain('awm-qa-complete');
  });
});
