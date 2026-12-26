import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';
import { Command } from 'commander';
import { registerJobCommand } from '../../../src/commands/job';
import { registerCycleCommand } from '../../../src/commands/cycle';
import { spyOnGit } from '../../core/changes/helpers';
import { initJournal, readJournal } from '../../../src/core/journal/store';
import { emitRequest, listPendingRequests } from '../../../src/core/journal/requests';
import { consumePendingRequests } from '../../../src/commands/watch/apply';
import { computeGate } from '../../../src/commands/job/gate';
import { repairDelta } from '../../../src/core/evidence/capsule-repair';
import { affectedEvidence } from '../../../src/commands/job/reconcile';
import { computeFingerprint } from '../../../src/core/journal/fingerprint';
import type { Capsule } from '../../../src/core/evidence/capsule';
import { childIdentity } from '../../../src/core/evidence/dispatch-record';
import { reserveDispatch } from '../../../src/core/evidence/dispatch-store';
import { assessReturn, messageDigest } from '../../../src/core/evidence/native-verdict';
import { settleReturn } from '../../../src/core/evidence/settlement';
import { field, makeCapsuleRepo, PLAN, type CapsuleRepo } from '../../helpers/capsule-fixture';
import { block, runCli } from '../../helpers/native-fixture';

// Fix 3 (post-implementation-qa): `job verdict`'s verdictId era
// Date.now()+random en cada invocacion aunque idempotencyKey ya era
// determinista — un retry legitimo del MISMO comando producia un payload
// distinto (verdictId distinto => payloadDigest distinto) y, tras Fix 1,
// caia a rejected-digest-mismatch en vez de reconocerse como el mismo alias.
// Esto prueba el comando CLI REGISTRADO (no la logica interna de apply.ts):
// invocaciones identicas producen el MISMO verdictId, byte-identico.

function gitInit(repo: string): void {
    execFileSync('git', ['-c', 'user.email=t@t.t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'init', '-q', '-b', 'rama'], { cwd: repo });
    fs.writeFileSync(path.join(repo, 'f.txt'), 'x');
    execFileSync('git', ['-c', 'user.email=t@t.t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'add', '.'], { cwd: repo });
    execFileSync('git', ['-c', 'user.email=t@t.t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'c'], { cwd: repo });
}

async function run(argv: string[], cwd: string): Promise<{ out: string; error: Error | null }> {
    const prog = new Command();
    prog.exitOverride();
    registerJobCommand(prog);
    const spy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const cwdSpy = jest.spyOn(process, 'cwd').mockReturnValue(cwd);
    let error: Error | null = null;
    try {
        await prog.parseAsync(['node', 'awm', 'job', ...argv]);
    } catch (e) {
        error = e as Error;
    } finally {
        cwdSpy.mockRestore();
    }
    const out = spy.mock.calls.map((c) => String(c[0])).join('');
    spy.mockRestore();
    return { out, error };
}

describe('`job verdict` verdictId determinista (Fix 3)', () => {
    let repo: string;

    beforeEach(() => {
        repo = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-verdict-cli-'));
        gitInit(repo);
        initJournal(repo, 'rama');
    });

    afterEach(() => { fs.rmSync(repo, { recursive: true, force: true }); });

    test('dos invocaciones identicas producen el MISMO verdictId', async () => {
        const args = ['verdict', '--generation', 'g1', '--obligation', 'o1', '--result', 'fail', '--detail', 'rompe X'];
        const a = await run(args, repo);
        const b = await run(args, repo);
        expect(a.error).toBeNull();
        expect(b.error).toBeNull();
        const verdictIdA = JSON.parse(a.out).verdictId;
        const verdictIdB = JSON.parse(b.out).verdictId;
        expect(verdictIdA).toBe(verdictIdB);

        // ademas: mismo idempotencyKey Y mismo payloadDigest (byte-identico) para
        // ambas requests emitidas — un retry real, no un digest-mismatch espurio.
        const pending = listPendingRequests(repo, 'rama').filter((p) => !p.corrupt);
        expect(pending).toHaveLength(2);
        expect(pending[0].envelope.idempotencyKey).toBe(pending[1].envelope.idempotencyKey);
        expect(JSON.stringify(pending[0].envelope.payload)).toBe(JSON.stringify(pending[1].envelope.payload));
    });

    test('generation distinta produce un verdictId distinto (evita colision entre generaciones)', async () => {
        const a = await run(['verdict', '--generation', 'g1', '--obligation', 'o1', '--result', 'fail', '--detail', 'x'], repo);
        const b = await run(['verdict', '--generation', 'g2', '--obligation', 'o1', '--result', 'fail', '--detail', 'x'], repo);
        expect(JSON.parse(a.out).verdictId).not.toBe(JSON.parse(b.out).verdictId);
    });
});

// Regresion adversarial reviewer (post-624a4c0): 624a4c0 hizo verdictId
// generation-scoped pero DEJO idempotencyKey sin generation. Como
// payloadDigest se computa sobre TODO el payload (que embebe verdictId), un
// segundo veredicto con MISMA obligacion/result/detail pero OTRA generation
// (ej. controller crasheo y relanzo con nuevo generationToken entre dos
// submits — ver watch/generations.ts beginGeneration, esto pasa en CADA
// relanzamiento) produce: MISMA idempotencyKey (no incluia generation) pero
// payloadDigest DISTINTO (verdictId si difiere) => cae al chequeo proactivo
// de Fix 1 en consumePendingRequests y se rechaza como
// rejected-digest-mismatch en vez de aplicarse como el veredicto
// genuinamente nuevo y distinto que en realidad es — socavando directamente
// Fix 2 (cierre de FixObligation en re-review pass) si el pass llega bajo
// otra generation que el fail original.
describe('verdict idempotencyKey alineada en scope con verdictId (regresion adversarial reviewer)', () => {
    let repo: string;

    beforeEach(() => {
        repo = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-verdict-scope-'));
        gitInit(repo);
        initJournal(repo, 'rama');
        emitRequest(repo, 'rama', {
            kind: 'register-entity', generationToken: 'g0', idempotencyKey: 'reg-e1',
            payload: { entity: 'task', taskId: 'T1', title: 't', verificationPlan: [], reviewObligations: [{ id: 'o1', kind: 'spec' }] },
        });
        consumePendingRequests(repo, 'rama', 'g0');
    });

    afterEach(() => { fs.rmSync(repo, { recursive: true, force: true }); });

    test('ESCENARIO EXACTO del reviewer: fail bajo g1 abre un fix que bloquea el gate; el MISMO veredicto (obligacion/result/detail) reenviado bajo g2 se APLICA, no se rechaza por digest-mismatch', async () => {
        const fpNull = () => null;

        const a = await run(['verdict', '--generation', 'g1', '--obligation', 'o1', '--result', 'fail', '--detail', 'rompe X'], repo);
        expect(a.error).toBeNull();
        const out1 = consumePendingRequests(repo, 'rama', 'g1');
        expect(out1).toEqual({ applied: 1, rejectedStale: 0, rejectedDigest: 0, rejectedInvalid: 0, corrupt: 0 });

        let s = readJournal(repo, 'rama').state!;
        const verdictIdFail = JSON.parse(a.out).verdictId as string;
        expect(s.fixes.find((f) => f.verdictId === verdictIdFail)!.closed).toBe(false);
        expect(computeGate(s, false, fpNull).reasons.some((r) => r.category === 'open-fix')).toBe(true);

        // controller crashea y relanza (beginGeneration produce un token nuevo) —
        // reenvia el MISMO veredicto (misma obligacion/result/detail) bajo g2.
        const b = await run(['verdict', '--generation', 'g2', '--obligation', 'o1', '--result', 'fail', '--detail', 'rompe X'], repo);
        expect(b.error).toBeNull();
        const out2 = consumePendingRequests(repo, 'rama', 'g2');
        expect(out2.rejectedDigest).toBe(0);   // <- ANTES del fix: esto era 1 (rejected-digest-mismatch espurio)
        expect(out2).toEqual({ applied: 1, rejectedStale: 0, rejectedDigest: 0, rejectedInvalid: 0, corrupt: 0 });

        s = readJournal(repo, 'rama').state!;
        expect(s.verdicts).toHaveLength(2);   // el segundo veredicto, genuinamente distinto, quedo registrado
    });

    test('un veredicto PASS reenviado bajo OTRA generation que el fail original sigue cerrando el fix (Fix2 sobrevive al alineado de scope)', async () => {
        const fpNull = () => null;

        const a = await run(['verdict', '--generation', 'g1', '--obligation', 'o1', '--result', 'fail', '--detail', 'rompe X'], repo);
        consumePendingRequests(repo, 'rama', 'g1');
        const verdictIdFail = JSON.parse(a.out).verdictId as string;

        const b = await run(['verdict', '--generation', 'g2', '--obligation', 'o1', '--result', 'pass', '--detail', 'arreglado'], repo);
        expect(b.error).toBeNull();
        const out2 = consumePendingRequests(repo, 'rama', 'g2');
        expect(out2).toEqual({ applied: 1, rejectedStale: 0, rejectedDigest: 0, rejectedInvalid: 0, corrupt: 0 });

        const s = readJournal(repo, 'rama').state!;
        expect(s.fixes.find((f) => f.verdictId === verdictIdFail)!.closed).toBe(true);
        expect(computeGate(s, false, fpNull).reasons.some((r) => r.category === 'open-fix')).toBe(false);
    });
});

// EJE-06: after a correction, evidence bound to a dependency that changed is renewed and the
// examined scope widens. Journal path here; the native path is exercised alongside it.
describe('repair delta (EJE-06)', () => {
    let repo: CapsuleRepo;
    let branch: string;

    beforeEach(() => {
        repo = makeCapsuleRepo();
        branch = repo.git('rev-parse', '--abbrev-ref', 'HEAD');
    });
    afterEach(() => { repo.cleanup(); });

    const fingerprintNow = (argv: string[], paths: string[], cwd: string): string => computeFingerprint(repo.root, argv, paths, cwd).fingerprint;
    const capsuleCli = (args: string[]) => {
        const result = runCli(['cycle', 'capsule', '--run', repo.runId, '--plan', PLAN, '--context', 'none', ...args], repo.root);
        if (result.status !== 0) throw new Error(result.stderr);
        return JSON.parse(result.stdout) as Capsule;
    };
    const verdict = async (generation: string, obligation: string, result: 'pass' | 'fail'): Promise<string> => {
        const out = await run(['verdict', '--generation', generation, '--obligation', obligation, '--result', result, '--detail', 'd'], repo.root);
        expect(out.error).toBeNull();
        consumePendingRequests(repo.root, branch, generation);
        return (JSON.parse(out.out) as { verdictId: string }).verdictId;
    };
    const register = (taskId: string): void => {
        emitRequest(repo.root, branch, {
            kind: 'register-entity', generationToken: 'g0', idempotencyKey: `reg-${taskId}`,
            payload: { entity: 'task', taskId, title: 't', verificationPlan: [], reviewObligations: [{ id: `${taskId}-spec`, kind: 'spec' }, { id: `${taskId}-quality`, kind: 'quality' }] },
        });
        consumePendingRequests(repo.root, branch, 'g0');
    };

    it('a repair reads the tree once however many passing verdicts it has to check', async () => {
        initJournal(repo.root, branch);
        register('S1');
        register('S2');
        repo.write('src/feature.ts', 'export const feature = 1;\n');
        await verdict('g1', 'S2-quality', 'pass');
        const failed = await verdict('g1', 'S1-quality', 'fail');
        const treeReads = async (): Promise<number> => {
            const out: string[] = [];
            const stdout = jest.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out.push(String(chunk)); return true; });
            const cwd = jest.spyOn(process, 'cwd').mockReturnValue(repo.root);
            const git = spyOnGit();
            try {
                const program = new Command().exitOverride();
                registerCycleCommand(program);
                await program.parseAsync(['node', 'awm', 'cycle', 'capsule', '--run', repo.runId, '--plan', PLAN, '--context', 'none',
                    '--slice', 'S1', '--role', 'code-quality', '--repairs', failed]);
                expect(JSON.parse(out.join(''))).toHaveProperty('renew');
                return git.calls.filter((args) => args.includes('ls-files') && args.includes('--stage')).length;
            } finally { git.restore(); cwd.mockRestore(); stdout.mockRestore(); }
        };

        const one = await treeReads();
        for (const obligation of ['S1-spec', 'S2-spec']) await verdict('g1', obligation, 'pass');

        expect(await treeReads()).toBe(one);
    });

    it('a changed dependency invalidates the other task verdict and widens the examined scope', async () => {
        initJournal(repo.root, branch);
        register('S1');
        register('S2');
        repo.write('src/feature.ts', "import { dep } from './dep';\nexport const feature = dep + 1;\n");
        const first = capsuleCli(['--slice', 'S1', '--role', 'code-quality']);
        await verdict('g1', 'S2-quality', 'pass');
        const failed = await verdict('g1', 'S1-quality', 'fail');
        expect(affectedEvidence(readJournal(repo.root, branch).state!, fingerprintNow).map((item) => [item.obligationId, item.reason]))
            .toEqual([['S1-quality', 'adverse']]);

        repo.write('src/dep.ts', 'export const dep = 2;\n');
        expect(affectedEvidence(readJournal(repo.root, branch).state!, fingerprintNow).map((item) => [item.obligationId, item.reason]))
            .toEqual([['S1-quality', 'adverse'], ['S2-quality', 'stale']]);

        const repair = capsuleCli(['--slice', 'S1', '--role', 'code-quality', '--repairs', failed]);
        expect(repair.candidate).not.toBe(first.candidate);
        expect(repair.renew).toEqual(['S1-quality', 'S2-quality']);
        expect(repair.fallback).toBe('full-context: uncertain-cross-cutting-impact');
        const evidence = field(repair.capsule, 'evidence');
        expect(evidence).toContain(`cause: ${failed} | S1-quality`);
        expect(evidence).toMatch(/delta: src\/dep\.ts$/m);
        expect(evidence).toMatch(/consumer: src\/consumer\.ts$/m);
        // Ids of the obligations to renew go to the controller, not into another reviewer's premise.
        expect(repair.capsule).not.toContain('S2-quality');

        // Asking again, even after an ordinary delivery of the corrected candidate, keeps the same delta.
        capsuleCli(['--slice', 'S1', '--role', 'code-quality']);
        const again = capsuleCli(['--slice', 'S1', '--role', 'code-quality', '--repairs', failed]);
        expect(field(again.capsule, 'evidence')).toMatch(/delta: src\/dep\.ts$/m);
        expect(field(again.capsule, 'evidence')).toMatch(/consumer: src\/consumer\.ts$/m);
    });

    it('keeps in the delta what a partial fix already delivered', async () => {
        initJournal(repo.root, branch);
        register('S1');
        repo.write('src/feature.ts', "import { dep } from './dep';\nexport const feature = dep + 1;\n");
        capsuleCli(['--slice', 'S1', '--role', 'code-quality']);
        const failed = await verdict('g1', 'S1-quality', 'fail');
        repo.write('src/dep.ts', 'export const dep = 2;\n');
        capsuleCli(['--slice', 'S1', '--role', 'code-quality']);
        repo.write('src/feature.ts', "import { dep } from './dep';\nexport const feature = dep + 2;\n");
        const evidence = field(capsuleCli(['--slice', 'S1', '--role', 'code-quality', '--repairs', failed]).capsule, 'evidence');
        expect(evidence).toMatch(/delta: src\/dep\.ts$/m);
        expect(evidence).toMatch(/delta: src\/feature\.ts$/m);
    });

    it('widens the whole change when what the verdict judged was never delivered', async () => {
        initJournal(repo.root, branch);
        register('S1');
        const version = (n: number) => repo.write('src/feature.ts', `import { dep } from './dep';\nexport const feature = dep + ${n};\n`);
        version(1);
        capsuleCli(['--slice', 'S1', '--role', 'code-quality']);
        version(5);
        const failed = await verdict('g1', 'S1-quality', 'fail');
        // The fix takes the judged line back and adds a file: against the delivery it would look bounded.
        version(1);
        repo.write('src/extra.ts', 'export const extra = 1;\n');
        const repair = capsuleCli(['--slice', 'S1', '--role', 'code-quality', '--repairs', failed]);
        expect(repair.fallback).toBe('full-context: uncertain-cross-cutting-impact');
        expect(field(repair.capsule, 'evidence')).toMatch(/delta: src\/feature\.ts$/m);
    });

    it('widens when consumers cannot be resolved from relative imports alone', () => {
        const base = repo.git('rev-parse', 'HEAD');
        const widen = (): boolean => repairDelta({
            root: repo.root, base, current: { 'src/feature.ts': 'b' }, previous: { base, changes: { 'src/feature.ts': 'a' } },
            scope: 'S1', slices: [], sources: [],
        }).widen;
        expect(widen()).toBe(false);
        repo.write('tsconfig.json', '{ "compilerOptions": { "paths": { "@/*": ["src/*"] } } }\n');
        expect(widen()).toBe(true);
    });

    it('a correction inside the reviewed surface stays bounded; one outside it widens', () => {
        const reserve = (): string => reserveDispatch(repo.root, repo.runId, {
            kind: 'review', provider: 'codex', sessionId: 'controller', scope: 'S1', phase: 'build', role: 'code-quality', implementers: ['parent'],
        }).dispatchId;
        const reject = (dispatchId: string): void => {
            const message = block(dispatchId, 'changes-requested', ['F1']);
            expect(settleReturn(repo.root, repo.runId, {
                provider: 'codex', sessionId: 'controller', dispatchId, identity: childIdentity('codex', dispatchId), physical: null,
                source: 'codex-thread-read', returned: assessReturn(message), fingerprint: messageDigest(message), conflict: false, interrupted: false,
            }).acceptedAsVerdict).toBe(true);
        };
        repo.write('src/feature.ts', "import { dep } from './dep';\nexport const feature = dep + 1;\n");
        const first = capsuleCli(['--slice', 'S1', '--role', 'code-quality']);
        const reviewed = reserve();
        reject(reviewed);

        // The fix touches what was reviewed and adds its own test: nothing beyond that limit.
        repo.write('src/feature.ts', "import { dep } from './dep';\nexport const feature = dep + 2;\n");
        repo.write('src/feature.test.ts', "import { feature } from './feature';\nexport const check = feature;\n");
        const bounded = capsuleCli(['--slice', 'S1', '--role', 'code-quality', '--repairs', reviewed]);
        expect(bounded.candidate).not.toBe(first.candidate);
        expect(bounded.fallback).toBe('selective');
        expect(field(bounded.capsule, 'evidence')).toContain(`cause: ${reviewed} | F1`);
        expect(field(bounded.capsule, 'evidence')).toContain('delta: src/feature.test.ts');
        expect(bounded.renew).toEqual([reviewed]);

        // Another reviewer does not receive that finding as a premise.
        expect(() => capsuleCli(['--slice', 'S1', '--role', 'specification', '--repairs', reviewed])).toThrow(/invalid-event/);

        repo.write('docs/design.md', '# Design\n\n## 1. Contract\n\n| EJE-01 | changed |\n| VAL-03 | changed |\n');
        const widened = capsuleCli(['--slice', 'S1', '--role', 'code-quality', '--repairs', reviewed]);
        expect(widened.fallback).toBe('full-context: uncertain-cross-cutting-impact');
    });
});

describe('consumers of a repair (EJE-06)', () => {
    let repo: CapsuleRepo;
    beforeEach(() => { repo = makeCapsuleRepo(); repo.write('src/leaf.ts', 'export const leaf = 1;\n'); });
    afterEach(() => { repo.cleanup(); });

    // Solo `src/leaf.ts` cambió respecto a lo examinado.
    const repaired = () => repairDelta({
        root: repo.root, base: repo.base, current: { 'src/leaf.ts': 'new' }, previous: { base: repo.base, changes: { 'src/leaf.ts': 'old' } },
        scope: 'S1', slices: [], sources: [],
    });

    it('follows a relative specifier written as a template literal', () => {
        expect(repaired()).toEqual({ delta: ['src/leaf.ts'], consumers: [], widen: false });
        repo.write('src/lazy.ts', 'export const load = () => import(`./leaf`);\n');
        expect(repaired()).toEqual({ delta: ['src/leaf.ts'], consumers: ['src/lazy.ts'], widen: true });
    });

    it.each([
        ['an interpolated template', 'export const load = (name: string) => import(`./plugins/${name}`);\n'],
        ['an interpolated base', 'export const load = (base: string) => require(`${base}/leaf`);\n'],
        ['a concatenation', "export const load = (name: string) => import('./plugins/' + name);\n"],
    ])('widens when a module specifier cannot be read: %s', (_name, source) => {
        repo.write('src/dynamic.ts', source);
        expect(repaired().widen).toBe(true);
    });

    it('lists each directory once however many scripts it holds', () => {
        for (let at = 0; at < 30; at += 1) repo.write(`src/many/part${at}.ts`, `export const part${at} = ${at};\n`);
        const listed = jest.spyOn(fs, 'readdirSync');
        try {
            repaired();
            const times = (directory: string): number => listed.mock.calls.filter(([at]) => String(at) === path.join(repo.root, directory)).length;
            expect(times('src/many')).toBe(1);
            expect(times('src')).toBe(1);
        } finally {
            listed.mockRestore();
        }
    });
});
