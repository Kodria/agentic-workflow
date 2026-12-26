import fs from 'fs';
import path from 'path';
import { runChangeNew, type NewOpts } from '../../../src/commands/change';
import * as validateShape from '../../../src/core/changes/validate-shape';
import { applyRecord, branchCycle } from '../../../src/core/evidence/finish';
import { approvalDigest, type Approval } from '../../../src/core/evidence/approval-record';
import { PENDING_MARKER } from '../../../src/core/changes/types';
import { applyCli, closeCycle, makeSealedRepo, type SealedRepo } from '../../helpers/native-fixture';
import { bytesDigest } from '../../../src/core/evidence/write-policy';

const REAL_CHANGES_DIR = path.resolve(__dirname, '..', '..', '..', '..', 'docs', 'changes');
const listReal = (): string[] | null => { try { return fs.readdirSync(REAL_CHANGES_DIR).sort(); } catch { return null; } };
const realBefore = listReal();

const now = () => new Date('2026-10-17T12:00:00.000Z');

afterEach(() => expect(listReal()).toEqual(realBefore));
afterAll(() => expect(listReal()).toEqual(realBefore));

describe('awm change new after the QA seal', () => {
    let cycle: SealedRepo;
    afterEach(() => { jest.restoreAllMocks(); cycle.cleanup(); });
    const make = (options: Parameters<typeof makeSealedRepo>[0] = {}): SealedRepo => (
        cycle = makeSealedRepo({ certified: true, negotiated: true, branch: 'feat/x', ...options }));
    const create = (opts: NewOpts = {}) => runChangeNew(cycle.root, 'feature', { base: 'main', ...opts }, { now });
    const recordRel = 'docs/changes/2026-10-17-feature.md';
    const record = () => fs.readFileSync(path.join(cycle.root, ...recordRel.split('/')), 'utf8');
    const audit = () => `docs/awm/audit/${cycle.runId}.jsonl`;

    test('a seal taken under another path still applies here, and certifies nothing', () => {
        make();
        closeCycle(cycle);
        const base = cycle.git('merge-base', 'main', 'HEAD');
        const head = cycle.git('rev-parse', 'HEAD');
        expect(branchCycle(cycle.root, base, head)).toMatchObject({ kind: 'sealed', runId: cycle.runId });
        const file = path.join(cycle.root, '.awm', 'evidence', 'cycles', cycle.runId, 'approval.json');
        const { digest: _digest, ...body } = { ...JSON.parse(fs.readFileSync(file, 'utf8')) as Approval, rootDigest: `sha256:${'0'.repeat(64)}` };
        fs.writeFileSync(file, `${JSON.stringify({ ...body, digest: approvalDigest(body as Omit<Approval, 'digest'>) })}\n`);

        const refused = create();
        expect(refused.stderr).toMatch(/^cycle-not-deliverable: .*seal-foreign-checkout/);
    });

    describe('cycle apply --phase record', () => {
        const patch = (change: (text: string) => string) => ({
            path: recordRel, priorDigest: bytesDigest(fs.readFileSync(path.join(cycle.root, ...recordRel.split('/')))), content: change(record()),
        });
        const narrate = (text: string) => text.split(PENDING_MARKER).join('filled');
        const ready = (): void => { make(); closeCycle(cycle); expect(create().code).toBe(0); };

        test('accepts the narrative, stores Markdown instructions as text and runs nothing', () => {
            ready();
            const launched = cycle.spawned();
            const body = '```sh\nawm sensors run && touch pwned\n```';

            const applied = applyCli(cycle, 'record', patch((text) => narrate(text).replace('## Qué se probó\n\nfilled', `## Qué se probó\n\n${body}`)));

            expect(applied.body).toEqual({ status: 'applied', path: recordRel });
            expect(record()).toContain(body);
            expect(fs.existsSync(path.join(cycle.root, 'pwned'))).toBe(false);
            expect(cycle.spawned()).toBe(launched);
        });

        test.each([
            ['the verified commit', (text: string) => text.replace(/commit: [0-9a-f]{40}/, `commit: ${'a'.repeat(40)}`), 'verification'],
            ['a derived field', (text: string) => text.replace(/^semver: .*$/m, 'semver: major'), 'semver'],
            ['the identity', (text: string) => text.replace(/^id: .*$/m, 'id: 2026-10-17-other'), 'id'],
            ['a new key', (text: string) => text.replace(/^rollback:/m, 'links:\n  issue: https://example.invalid/1\nrollback:'), 'links'],
            ['a section of its own', (text: string) => `${text}\n## Código\n\nfilled\n`, 'body'],
        ])('refuses a patch that touches %s', (_name, change, field) => {
            ready();
            const before = record();

            const refused = applyCli(cycle, 'record', patch((text) => change(narrate(text))));

            expect(refused.status).toBe(1);
            expect(refused.body).toMatchObject({ status: 'rejected', reasons: ['record-protected-field'], details: [{ paths: [recordRel] }] });
            expect(refused.body.details[0].next).toContain(field);
            expect(record()).toBe(before);
        });

        test('refuses another destination, a stale digest and a record that lost the notice', () => {
            ready();
            const stale = applyCli(cycle, 'record', { ...patch(narrate), priorDigest: `sha256:${'0'.repeat(64)}` });
            expect(stale.body).toMatchObject({ status: 'rejected', reasons: ['record-changed'] });

            const code = applyCli(cycle, 'record', { path: 'src/app.ts', priorDigest: null, content: 'x' });
            expect(code.body).toMatchObject({ status: 'rejected', reasons: ['record-not-authorized'], details: [{ paths: ['src/app.ts'] }] });
            expect(fs.readFileSync(path.join(cycle.root, 'src', 'app.ts'), 'utf8')).toBe('export const app = 1;\n');
        });

        test('keeps the audit notice exactly once', () => {
            make({ untrackedRecord: true });
            fs.rmSync(path.join(cycle.root, ...audit().split('/')));
            closeCycle(cycle);
            expect(create().code).toBe(0);

            const dropped = applyCli(cycle, 'record', patch((text) => narrate(text.replace(/risks:\n(?:\s*-.*\n|\s{4,}.*\n)+/, 'risks:\n  - filled\n'))));

            expect(dropped.body).toMatchObject({ status: 'rejected', reasons: ['audit-notice'] });
        });

        test('is refused while the closure is not what a delivery would carry', () => {
            ready();
            // The run record commit is undone: the record is complete on disk and missing from HEAD.
            cycle.git('reset', '-q', 'HEAD~1');
            const before = record();

            const refused = applyCli(cycle, 'record', patch(narrate));

            expect(refused.body).toMatchObject({ status: 'rejected', reasons: ['audit-uncommitted'] });
            expect(record()).toBe(before);
        });

        test('does not rewrite a record that the base already carries', () => {
            const old = 'docs/changes/2026-01-01-old.md';
            make({ files: { [old]: '# Old\n' } });
            const { qa } = closeCycle(cycle);
            cycle.git('branch', '-f', 'main', qa);

            const refused = applyCli(cycle, 'record', { path: old, priorDigest: bytesDigest(Buffer.from('# Old\n')), content: 'x' });

            expect(refused.body).toMatchObject({ status: 'rejected', reasons: ['record-not-authorized'], details: [{ paths: [old] }] });
            expect(fs.readFileSync(path.join(cycle.root, ...old.split('/')), 'utf8')).toBe('# Old\n');
        });

        test('does not overwrite a record that changed while the patch was being checked', () => {
            ready();
            const request = patch(narrate);
            const theirs = `${record()}\nan edit made meanwhile\n`;
            const spy = jest.spyOn(validateShape, 'validateRecordShape').mockImplementation((...args) => {
                spy.mockRestore();
                fs.writeFileSync(path.join(cycle.root, ...recordRel.split('/')), theirs);
                return validateShape.validateRecordShape(...args);
            });

            expect(applyRecord(cycle.root, cycle.runId, request)).toMatchObject({ status: 'rejected', reasons: ['record-changed'] });
            expect(record()).toBe(theirs);
        });

        test('is refused before the closure and for a limited cycle', () => {
            make({ certified: false });
            const absent = { path: recordRel, priorDigest: null, content: 'x' };
            expect(applyCli(cycle, 'record', absent).body).toMatchObject({ status: 'rejected', reasons: ['not-certified'] });
            cycle.cleanup();

            make();
            expect(applyCli(cycle, 'record', absent).body).toMatchObject({ status: 'rejected', reasons: ['cycle-not-closed'] });
        });
    });
});
