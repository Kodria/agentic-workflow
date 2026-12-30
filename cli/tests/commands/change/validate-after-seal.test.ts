import { importPackage, previewPackage } from '../../../src/core/evidence/external-plan';
import { PLAN_FILES, PLAN } from '../../helpers/capsule-fixture';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { runChangeNew, runChangeValidate, type ValidateOpts } from '../../../src/commands/change';
import { PENDING_MARKER } from '../../../src/core/changes/types';
import { applyCli, closeCycle, cycleCli, makeSealedRepo, type SealedRepo } from '../../helpers/native-fixture';
import { auditFile, auditLines } from '../../helpers/audit-fixture';
import { bytesDigest } from '../../../src/core/evidence/write-policy';

const REAL_CHANGES_DIR = path.resolve(__dirname, '..', '..', '..', '..', 'docs', 'changes');
const listReal = (): string[] | null => { try { return fs.readdirSync(REAL_CHANGES_DIR).sort(); } catch { return null; } };
const realBefore = listReal();
// The command only reads the throwaway repository: the real checkout is never touched.
afterEach(() => expect(listReal()).toEqual(realBefore));

interface Diag { code: string; message: string; field?: string; remedy?: string }
interface Rec { path: string; state: string; diagnostics: Diag[] }
interface Report { state: string; records: Rec[] }

const now = () => new Date('2026-10-17T12:00:00.000Z');

describe('awm change validate after the QA seal', () => {
    let cycle: SealedRepo;
    const clones: string[] = [];
    afterEach(() => {
        cycle?.cleanup();
        for (const dir of clones.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
    });
    const rel = 'docs/changes/2026-10-17-feature.md';
    const target = () => path.join(cycle.root, ...rel.split('/'));
    const text = () => fs.readFileSync(target(), 'utf8');
    const audit = () => `docs/awm/audit/${cycle.runId}.jsonl`;
    const commit = (message: string, ...paths: string[]) => { cycle.git('add', '--', ...paths); cycle.git('commit', '-q', '-m', message); };

    /** Q, the closure, H, the record with its narrative and its exclusive commit. */
    function delivered(options: Parameters<typeof makeSealedRepo>[0] = {}, before: () => void = () => undefined): { qa: string; administrative: string } {
        cycle = makeSealedRepo({ certified: true, negotiated: true, branch: 'feat/x', ...options });
        before();
        const { qa, audit: administrative } = closeCycle(cycle, {external: options.external});
        expect(runChangeNew(cycle.root, 'feature', { base: 'main' }, { now })).toMatchObject({ code: 0 });
        const narrative = text().split(PENDING_MARKER).join('filled');
        const applied = applyCli(cycle, 'record', { path: rel, priorDigest: bytesDigest(fs.readFileSync(target())), content: narrative });
        if (applied.status !== 0) throw new Error(JSON.stringify(applied.body));
        commit('docs(changes): feature', rel);
        return { qa, administrative };
    }

    function validate(root = cycle.root, opts: ValidateOpts = {}): { code: number; report: Report } {
        const result = runChangeValidate(root, undefined, { base: 'main', strict: true, json: true, ...opts });
        return { code: result.code, report: JSON.parse(result.stdout) as Report };
    }
    const codes = (report: Report): string[] => report.records.flatMap((record) => record.diagnostics.map((d) => d.code));
    const messages = (report: Report): string => report.records.flatMap((record) => record.diagnostics.map((d) => d.message)).join('\n');

    test('rejects links into private state including physical aliases before writing a record', () => {
        cycle = makeSealedRepo({ certified: true, negotiated: true, branch: 'feat/x' });
        closeCycle(cycle);
        const privatePlan = '.awm/evidence/cycles/' + cycle.runId + '/private.md';
        fs.writeFileSync(path.join(cycle.root, privatePlan), 'private');
        fs.symlinkSync(path.join(cycle.root, '.awm'), path.join(cycle.root, 'alias'), 'junction');
        for (const plan of [privatePlan, privatePlan.replace('.awm/', 'alias/')]) {
            const result = runChangeNew(cycle.root, 'feature', { base: 'main', plan }, { now });
            expect(result.stderr).toContain('--plan');
            expect(fs.existsSync(target())).toBe(false);
        }
    });

    test('is valid at the origin with a strict receipt, without running anything', () => {
        const { qa } = delivered();
        const launched = cycle.spawned();

        const source = validate();

        expect(source).toMatchObject({ code: 0, report: { state: 'valid' } });
        expect(text()).toContain(`commit: ${qa}`);
        expect(cycle.spawned()).toBe(launched);
    });

    test('an external approval travels by issue, without publishing private state or the receipt', () => {
        const pkg = {plan: PLAN_FILES[PLAN], documents: [{path:'docs/design.md', text:PLAN_FILES['docs/design.md']}]};
        const {qa} = delivered({
            external: true, untrackedRecord: true,
            files: {'src/dep.ts': PLAN_FILES['src/dep.ts'], 'docs/history/unrelated-history.md':'unrelated history'},
            beforeSeal: ({root,runId}) => { importPackage(root,runId,'helix:1',previewPackage(pkg).bundleDigest,pkg); },
        });
        expect(text()).not.toContain('.awm/evidence/');
        expect(validate().code).toBe(0);
        const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-external-'));
        clones.push(parent);
        const clone = path.join(parent, 'copy');
        cycle.git('clone','-q',cycle.root,clone);
        cycle.git('-C',clone,'branch','-q','main','origin/main');
        expect(validate(clone,{strict:false}).code).toBe(0);
        expect(codes(validate(clone).report)).toEqual(['receipt-missing']);
        const receipt = path.join('.awm','sensors','runs',qa+'.json');
        fs.mkdirSync(path.dirname(path.join(clone,receipt)),{recursive:true});
        fs.copyFileSync(path.join(cycle.root,receipt),path.join(clone,receipt));
        expect(validate(clone).code).toBe(0);
        fs.appendFileSync(path.join(clone, audit()), '{}\n');
        cycle.git('-C',clone,'commit','-qam','docs: change audit after closure');
        expect(codes(validate(clone).report)).toContain('code-changed-after-verification');
        expect(cycle.spawned()).toBe(1);
    });

    test('a clone keeps the record readable and is not certified for lack of the local receipt', () => {
        delivered();
        const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-clone-'));
        clones.push(parent);
        const clone = path.join(parent, 'copy');
        cycle.git('clone', '-q', cycle.root, clone);
        cycle.git('-C', clone, 'branch', '-q', 'main', 'origin/main');
        const launched = cycle.spawned();

        const cloned = validate(clone);

        expect(cloned.code).toBe(2);
        expect(cloned.report.records.flatMap((record) => record.diagnostics)).toContainEqual(expect.objectContaining({ code: 'receipt-missing' }));
        expect(auditLines(clone, cycle.runId).at(-1)).toMatchObject({ type: 'run.close' });
        expect(cycle.spawned()).toBe(launched);
    });

    test.each([
        ['a foreign file committed after the administrative commit', () => { cycle.put('src/other.ts', 'export const other = 1;\n'); commit('feat: other', 'src/other.ts'); }, 'src/other.ts'],
        ['an edited, uncommitted source', () => cycle.put('src/app.ts', 'export const app = 2;\n'), 'src/app.ts'],
        ['a line added to the run record', () => fs.appendFileSync(auditFile(cycle.root, cycle.runId), '{}\n'), 'audit'],
        ['the run record taken back to an older commit', () => { cycle.git('checkout', '-q', 'HEAD~3', '--', audit()); commit('chore: older record', audit()); }, 'audit'],
    ])('blocks %s', (_name, spoil, named) => {
        delivered();
        spoil();

        const source = validate();

        expect(source.code).toBe(2);
        expect(codes(source.report)).toContain('cycle-not-deliverable');
        expect(messages(source.report)).toContain(named);
    });

    test('reports the whole next step of a cycle refusal, apart from the clipped message', () => {
        delivered();
        cycle.put('src/app.ts', 'export const app = 2;\n');
        fs.rmSync(path.join(cycle.root, 'docs', 'guide.md'));

        const source = validate();
        const [refusal] = source.report.records[0].diagnostics.filter((d) => d.code === 'cycle-not-deliverable');

        expect(refusal.message).toContain('src/app.ts');
        expect(refusal.remedy!.length).toBeGreaterThan(300);
        expect(refusal.remedy).not.toContain('…');
        expect(refusal.remedy!.match(/take the change through QA again/g)).toHaveLength(2);
        expect(runChangeValidate(cycle.root, undefined, { base: 'main' }).stdout).toContain(`remedy: ${refusal.remedy}`);
    });

    test('a limited cycle with an uncommitted run record is not reported as ready to deliver', () => {
        cycle = makeSealedRepo({ negotiated: true, branch: 'feat/x', untrackedRecord: true });
        for (const phase of ['docs', 'retro', 'close']) expect(cycleCli(cycle, 'finish', '--phase', phase).status).toBe(0);
        cycle.git('commit', '-q', '-m', 'docs: marks', '--', 'docs/plans/feature.md');

        const report = validate().report;

        expect(codes(report)).toEqual(['cycle-not-deliverable']);
        expect(messages(report)).toContain('audit-uncommitted');
    });

    test('a limited cycle is reported as not_certified, with or without a record of its own', () => {
        cycle = makeSealedRepo({ negotiated: true, branch: 'feat/x' });
        closeCycle(cycle);

        const absent = validate();

        expect(absent.code).toBe(2);
        expect(codes(absent.report)).toEqual(['not-certified']);
        expect(messages(absent.report)).toContain(cycle.runId);
    });
});
