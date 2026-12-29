import fs from 'fs';
import path from 'path';
import { reserveDispatch, consumeVerdict } from '../../../src/core/evidence/dispatch-store';
import { sealCycle } from '../../../src/core/evidence/approval';
import { auditLines } from '../../helpers/audit-fixture';
import { block, makeSealedRepo, closeCycle, makeNativeRepo, runCli, type NativeRepo } from '../../helpers/native-fixture';

describe('review without native capture', () => {
    let repo: NativeRepo;
    beforeEach(() => {
        repo = makeNativeRepo({ negotiated: true });
        fs.mkdirSync(path.join(repo.root, '.awm'), { recursive: true });
        fs.writeFileSync(path.join(repo.root, '.awm/sensors.json'), JSON.stringify({ schemaVersion: 3, mode: 'opt-out', reason: 'fixture' }));
        repo.git('add', '-f', '.awm/sensors.json');
        repo.git('commit', '-qm', 'feat: candidate');
    });
    afterEach(() => repo.cleanup());
    function reserve(role: string) {
        return reserveDispatch(repo.root, repo.runId, {
            provider: 'claude-code', sessionId: 'parent', kind: 'review', phase: 'qa', scope: 'branch', role, implementers: ['parent'],
        }).dispatchId;
    }
    function declare(id: string, child: string, response = block(id, 'clean', [])) {
        const out = runCli(['cycle', 'verdict', '--run', repo.runId, '--dispatch', id, '--declare', child],
            repo.root, response, { CLAUDE_CODE_SESSION_ID: 'parent' });
        if (out.status !== 0) throw Error(out.stderr);
        return JSON.parse(out.stdout);
    }
    test('a Cursor declaration needs no native hook version and creates no native receipt', () => {
        const { dispatchId } = reserveDispatch(repo.root, repo.runId, {
            provider: 'cursor', sessionId: 'parent', kind: 'review', phase: 'qa', scope: 'branch', role: 'fidelity', implementers: ['parent'],
        });
        const out = runCli(['cycle', 'verdict', '--run', repo.runId, '--dispatch', dispatchId,
            '--declare', 'child', '--session', 'parent'], repo.root, block(dispatchId));
        expect(JSON.parse(out.stdout)).toMatchObject({ status: 'declared', assurance: 'declared', result: 'clean' });
        expect(fs.existsSync(path.join(repo.root, '.awm/evidence/cycles', repo.runId, 'verdicts', dispatchId + '.json'))).toBe(false);
    });
    test('records declared results once without a provider receipt, still requires both roles', () => {
        const first = reserve('fidelity');
        const second = reserve('quality-lens');
        expect(declare(first, 'one')).toMatchObject({ status: 'declared', assurance: 'declared', result: 'clean' });
        expect(consumeVerdict(repo.root, repo.runId, first).status).toBe('declared');
        expect(sealCycle(repo.root, repo.runId, {}).status).toBe('rejected');
        expect(declare(second, 'two').status).toBe('declared');
        expect(fs.existsSync(path.join(repo.root, '.awm/evidence/cycles', repo.runId, 'verdicts', first + '.json'))).toBe(false);
        expect(sealCycle(repo.root, repo.runId, {})).toMatchObject({ status: 'sealed', approval: { level: 'limited', verdicts: [
            expect.objectContaining({ receiptDigest: null }), expect.objectContaining({ receiptDigest: null }),
        ] } });
    });
    test('declared reviews require an explicit null receipt digest', () => {
        const id = reserve('fidelity');
        expect(declare(id, 'one').status).toBe('declared');
        const file = path.join(repo.root, '.git', 'awm', 'cycles', repo.runId, 'native', 'dispatch-' + id + '.json');
        const record = JSON.parse(fs.readFileSync(file, 'utf8'));
        for (const receiptDigest of [undefined, 'a'.repeat(64)]) {
            fs.writeFileSync(file, JSON.stringify({ ...record, receiptDigest }));
            expect(() => consumeVerdict(repo.root, repo.runId, id)).toThrow(/not valid/);
        }
    });
    test('missing or foreign returns, the controller and reused identities cannot approve', () => {
        const first = reserve('fidelity');
        const second = reserve('quality-lens');
        expect(declare(first, 'parent').reason).toBe('invalid-child');
        expect(declare(first, 'one', 'done').acceptedAsVerdict).toBe(false);
        expect(declare(first, 'one', block(second)).acceptedAsVerdict).toBe(false);
        expect(declare(first, 'one').status).toBe('declared');
        expect(declare(second, 'one').reason).toBe('identity-reused');
        expect(declare(second, 'two').acceptedAsVerdict).toBe(false);
        expect(sealCycle(repo.root, repo.runId, {}).status).toBe('rejected');
    }, 30000);
    test('a negative verdict stays negative and an earlier clean candidate expires', () => {
        const first = reserve('fidelity');
        const second = reserve('quality-lens');
        expect(declare(first, 'one').status).toBe('declared');
        expect(declare(second, 'two', block(second, 'changes-requested', ['F1'])).result).toBe('changes-requested');
        expect(sealCycle(repo.root, repo.runId, {})).toMatchObject({ reasons: expect.arrayContaining(['verdict-blocker']) });
        fs.writeFileSync(path.join(repo.root, 'changed.ts'), 'export const changed = true;');
        repo.git('add', 'changed.ts');
        expect(consumeVerdict(repo.root, repo.runId, first).status).toBe('stale-candidate');
    });
});

test('with passing sensors the record carries the limitation through docs, retro and close without a second process', () => {
    const repo = makeSealedRepo({
        negotiated: true, certified: true, branch: 'feat/declared', untrackedRecord: true,
        reviews(root, runId) {
            for (const role of ['fidelity', 'quality-lens']) {
                const { dispatchId } = reserveDispatch(root, runId, {
                    provider: 'claude-code', sessionId: 'parent', kind: 'review', scope: 'branch', phase: 'qa', role, implementers: ['parent'],
                });
                const result = runCli(['cycle', 'verdict', '--run', runId, '--dispatch', dispatchId, '--declare', role],
                    root, block(dispatchId), { CLAUDE_CODE_SESSION_ID: 'parent' });
                expect(JSON.parse(result.stdout)).toMatchObject({ assurance: 'declared', acceptedAsVerdict: true });
            }
        },
    });
    try {
        const { closure } = closeCycle(repo);
        expect(closure.level).toBe('declared');
        const ends = auditLines(repo.root, repo.runId).filter(event => event.type === 'review.end');
        expect(ends.map(event => event.origin)).toEqual(['agent', 'agent']);
        const result = runCli(['change', 'new', 'declared-review', '--base', 'main'], repo.root);
        if (result.status !== 0) throw Error(result.stderr + result.stdout);
        const folder = path.join(repo.root, 'docs/changes');
        const file = fs.readdirSync(folder).find(f => f.endsWith('-declared-review.md'))!;
        expect(fs.readFileSync(path.join(folder, file), 'utf8')).toContain('Native reviewer provenance was not verified');
        expect(repo.spawned()).toBe(1);
    } finally { repo.cleanup(); }
}, 60000);
