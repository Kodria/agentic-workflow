import fs from 'fs';
import path from 'path';
import { runChangeNew, runChangeValidate, type ValidateOpts } from '../../../src/commands/change';
import { PENDING_MARKER } from '../../../src/core/changes/types';
import { applyCli, closeCycle, makeSealedRepo, sealRework, type SealedRepo } from '../../helpers/native-fixture';
import { auditFile } from '../../helpers/audit-fixture';
import { bytesDigest } from '../../../src/core/evidence/write-policy';
import { verifyDelivery } from '../../../src/core/evidence/delivery';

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
    const commit = (message: string, ...paths: string[]) => { cycle.git('add', '--', ...paths); cycle.git('commit', '-q', '-m', message); };

    /** Q, the closure, H, the record with its narrative and its exclusive commit. */
    function delivered(options: Parameters<typeof makeSealedRepo>[0] = {}, before: () => void = () => undefined): { qa: string; administrative: string } {
        cycle = makeSealedRepo({ certified: true, negotiated: true, branch: 'feat/x', ...options });
        before();
        const { qa, audit: administrative } = closeCycle(cycle);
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

    test.each(['the code is reworked', 'the base is merged'])('a new run refreshes the one record of the branch after %s', (how) => {
        delivered();
        if (how === 'the base is merged') {
            cycle.git('checkout', '-q', 'main');
            cycle.put('src/upstream.ts', 'export const upstream = 1;\n');
            commit('feat: upstream', 'src/upstream.ts');
            cycle.git('checkout', '-q', 'feat/x');
            cycle.git('merge', '-q', '--no-edit', 'main');
        }
        cycle = sealRework(cycle, () => { if (how === 'the code is reworked') cycle.put('src/app.ts', 'export const app = 2;\n'); });
        closeCycle(cycle);

        expect(runChangeNew(cycle.root, 'feature', { base: 'main', refresh: true }, { now })).toMatchObject({ code: 0 });
        const content = text().replace(/^title: .*$/m, 'title: reworked');
        expect(applyCli(cycle, 'record', { path: rel, priorDigest: bytesDigest(fs.readFileSync(target())), content }).body).toMatchObject({ status: 'applied' });
        commit('docs(changes): refresh', rel);

        expect(validate()).toMatchObject({ code: 0, report: { state: 'valid' } });
    });

    test('a record the base already carries is not rewritten under a later cycle', () => {
        delivered();
        cycle = sealRework(cycle);
        cycle.git('branch', '-q', '-f', 'main', 'HEAD');
        fs.writeFileSync(target(), text().replace(/^title: .*$/m, 'title: by hand'));
        commit('docs(changes): by hand', rel);

        expect(verifyDelivery(cycle.root, cycle.runId)).toMatchObject({ canDeliver: false, reasons: ['technical-change'] });
    });

    test('rejects a record commit that carries anything else', () => {
        delivered();
        cycle.git('reset', '-q', '--soft', 'HEAD~1');
        fs.appendFileSync(path.join(cycle.root, 'docs', 'guide.md'), 'more\n');
        cycle.git('add', '--', 'docs/guide.md');
        cycle.git('commit', '-q', '-m', 'docs(changes): feature');

        expect(codes(validate().report)).toContain('record-commit-not-exclusive');
    });

    test('rejects an allowed change committed after the record: the derivation is prepared again', () => {
        delivered();
        fs.appendFileSync(path.join(cycle.root, 'docs', 'guide.md'), 'more\n');
        commit('docs: guide', 'docs/guide.md');

        const source = validate();

        expect(codes(source.report)).toContain('changes-after-record');
        expect(messages(source.report)).toContain('docs/guide.md');
    });

    test('rejects a record that verifies any commit but the sealed one', () => {
        const { qa, administrative } = delivered();
        fs.writeFileSync(target(), text().replace(`commit: ${qa}`, `commit: ${administrative}`));
        commit('docs(changes): retarget', rel);

        expect(codes(validate().report)).toContain('verification-not-sealed-commit');
    });

    test('requires the audit notice exactly once when the run record was missing', () => {
        delivered({ untrackedRecord: true }, () => fs.rmSync(auditFile(cycle.root, cycle.runId)));
        expect(validate()).toMatchObject({ code: 0 });

        fs.writeFileSync(target(), text().split('\n').filter((line) => !line.includes('AWM: the execution record')).join('\n'));
        commit('docs(changes): drop', rel);

        expect(codes(validate().report)).toContain('audit-notice');
    });

});
