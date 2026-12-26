import fs from 'fs';
import os from 'os';
import path from 'path';
import { Command } from 'commander';
import { registerLedgerCommand } from '../../../src/commands/ledger';
import { detectBranch, ledgerPath, listEntries, runArchivePath } from '../../../src/core/ledger/store';
import { bindRun, openRun } from '../../../src/core/audit/binding';
import { readRun } from '../../../src/core/audit/read';
import { makeSealedRepo, runCli, SEALED_PLAN, type SealedRepo } from '../../helpers/native-fixture';
import { auditFile, makeAuditRepo, openOptions, type AuditRepo } from '../../helpers/audit-fixture';

function mkTmp(): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'awm-ledger-cli-'));
}

function run(argv: string[], cwd: string): string {
    const prog = new Command();
    prog.exitOverride();
    registerLedgerCommand(prog);
    const spy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const cwdSpy = jest.spyOn(process, 'cwd').mockReturnValue(cwd);
    try {
        prog.parse(['node', 'awm', 'ledger', ...argv]);
    } finally {
        cwdSpy.mockRestore();
    }
    const out = spy.mock.calls.map(c => String(c[0])).join('');
    spy.mockRestore();
    return out;
}

describe('awm ledger CLI', () => {
    let cwd: string;
    beforeEach(() => { cwd = mkTmp(); });
    afterEach(() => { fs.rmSync(cwd, { recursive: true, force: true }); });

    test('add writes an entry to the current branch ledger', () => {
        run(['add', '--branch', 'feat-x', '--polarity', 'finding', '--class', 'logica',
             '--signature', 'sig-1', '--severity', 'blocker', '--desc', 'boom', '--ref', 'a.ts:1'], cwd);
        const entries = listEntries(cwd, 'feat-x');
        expect(entries).toHaveLength(1);
        expect(entries[0]).toMatchObject({ signature: 'sig-1', polarity: 'finding', class: 'logica' });
        expect(entries[0].ts).toMatch(/\d{4}-\d{2}-\d{2}T/);
    });

    test('add persists an optional reusable defect class', () => {
        run(['add', '--branch', 'feat-x', '--polarity', 'finding', '--class', 'logica',
             '--signature', 'sig-1', '--severity', 'blocker', '--desc', 'boom', '--defect-class', 'lint-errors'], cwd);
        expect(listEntries(cwd, 'feat-x')).toEqual([expect.objectContaining({ defectClass: 'lint-errors' })]);
    });

    test.each(['', 'Bad_ID', '../escape', 'a b', '-leading', 'trailing-'])
    ('add rejects invalid defect class %p before writing', (defectClass) => {
        expect(() => run(['add', '--branch', 'feat-x', '--polarity', 'finding', '--class', 'logica',
            '--signature', 'sig-1', '--severity', 'blocker', '--desc', 'boom', '--defect-class', defectClass], cwd))
            .toThrow(/defect-class.*kebab-case/i);
        expect(listEntries(cwd, 'feat-x')).toEqual([]);
    });

    test.each(['test', 'Test', 'test-check', 'test_x', 'placeholder', 'foo', 'bar', 'todo', 'tbd'])
    ('add rejects a placeholder --desc %p before writing', (desc) => {
        expect(() => run(['add', '--branch', 'feat-x', '--polarity', 'finding', '--class', 'logica',
            '--signature', 'sig-1', '--severity', 'blocker', '--desc', desc], cwd))
            .toThrow(/placeholder.*ledger add --help/i);
        expect(listEntries(cwd, 'feat-x')).toEqual([]);
    });

    test('add accepts a real description that merely contains the word test', () => {
        run(['add', '--branch', 'feat-x', '--polarity', 'finding', '--class', 'logica',
             '--signature', 'sig-1', '--severity', 'blocker', '--desc', 'unit test for parseConfig throws on empty input'], cwd);
        expect(listEntries(cwd, 'feat-x')).toHaveLength(1);
    });

    test('list emits the branch entries as JSON', () => {
        run(['add', '--branch', 'feat-x', '--polarity', 'win', '--class', 'proceso',
             '--signature', 'good', '--severity', 'info', '--desc', 'nice'], cwd);
        const out = run(['list', '--branch', 'feat-x'], cwd);
        expect(JSON.parse(out)).toHaveLength(1);
        expect(JSON.parse(out)[0].polarity).toBe('win');
    });

    test('recurring reports clusters at or above --min', () => {
        for (const _ of [0, 1]) {
            run(['add', '--branch', 'feat-x', '--polarity', 'finding', '--class', 'logica',
                 '--signature', 'dup', '--severity', 'minor', '--desc', 'x'], cwd);
        }
        const out = run(['recurring', '--branch', 'feat-x', '--min', '2'], cwd);
        expect(JSON.parse(out)).toMatchObject([{ signature: 'dup', count: 2 }]);
    });

    test('archive removes the active ledger', () => {
        run(['add', '--branch', 'feat-x', '--polarity', 'finding', '--class', 'logica',
             '--signature', 's', '--severity', 'minor', '--desc', 'x'], cwd);
        run(['archive', '--branch', 'feat-x'], cwd);
        expect(listEntries(cwd, 'feat-x')).toEqual([]);
    });
});

describe('awm ledger review timeline (LED-01)', () => {
    const version = (digit: string) => `sha256:${digit.repeat(64)}`;
    let repo: AuditRepo; let runId: string;
    beforeEach(() => {
        repo = makeAuditRepo();
        runId = openRun(repo.root, openOptions()).runId;
        bindRun(repo.root, runId, repo.root);
    });
    afterEach(() => { jest.restoreAllMocks(); repo.cleanup(); });

    const ledger = (...argv: string[]) => run(argv, repo.root);
    const start = (id: string, role: string, round: number, digit: string, ...more: string[]) => ledger('review', 'start', '--branch', 'main',
        '--review', id, '--phase', 'build', '--scope', 'S5', '--role', role, '--lens', 'robustness', '--round', String(round), '--reviewed-version', version(digit), ...more);
    const end = (id: string, result: string, ...more: string[]) => ledger('review', 'end', '--branch', 'main', '--review', id, '--result', result, ...more);

    test('all rounds: clean, incomplete and finding states keep role, version and round, and reach the run record', () => {
        start('R1', 'specification', 1, '1', '--run', runId, '--requested-model', 'claude-sonnet-5-6');
        end('R1', 'clean');
        start('R2', 'code-quality', 1, '1', '--run', runId);
        start('R3', 'code-quality', 2, '2', '--run', runId);
        ledger('add', '--branch', 'main', '--polarity', 'finding', '--class', 'logica', '--signature', 'race', '--severity', 'important',
            '--desc', 'two writers drop a line', '--run', runId, '--review', 'R3', '--finding-id', 'F1', '--round', '2', '--exposure', version('2'));
        end('R3', 'changes-requested', '--finding-count', '1');
        const reviews = JSON.parse(ledger('reviews', '--branch', 'main'));
        const [clean, incomplete, findings] = reviews;
        expect(clean.findingCount).toBe(0);
        expect(clean).toMatchObject({ status: 'clean', role: 'specification', round: 1, version: version('1'), requestedModel: 'claude-sonnet-5-6', observedModel: null });
        expect(incomplete).toMatchObject({ status: 'incomplete', role: 'code-quality', findingCount: null });
        expect(findings).toMatchObject({ status: 'changes-requested', round: 2, version: version('2'), findingCount: 1 });

        const id = listEntries(repo.root, 'main')[0].id!;
        ledger('resolve', '--branch', 'main', '--id', id, '--how', 'fixed', '--cause', 'missing-lock');
        expect(JSON.parse(ledger('attribution', '--branch', 'main'))).toEqual([expect.objectContaining({ cause: 'missing-lock', kind: 'unattributed', reviewIds: ['R3'] })]);

        const events = readRun(repo.root, runId).events.filter((event) => ['review.start', 'review.end', 'finding', 'resolution'].includes(event.type));
        expect(events.map((event) => event.type)).toEqual(['review.start', 'review.end', 'review.start', 'review.start', 'finding', 'review.end', 'resolution']);
        expect(events.every((event) => event.origin === 'agent')).toBe(true);
        expect(events[1].data).toMatchObject({ reviewId: 'R1', outcome: 'clean', findingCount: 0 });
        expect(events[4].data).toMatchObject({ reviewId: 'R3', findingId: 'F1' });
        expect(events[6].data).toMatchObject({ findingId: 'F1', how: 'fixed', causeRef: expect.stringMatching(/^sha256:/) });
        expect(fs.readFileSync(auditFile(repo.root, runId), 'utf8')).not.toContain('two writers');
    });

    test('the compiled binary records the reviewed version and the phase reaches the run record', () => {
        const cli = (...argv: string[]) => runCli(['ledger', ...argv, '--branch', 'main'], repo.root);
        const started = cli('review', 'start', '--review', 'R9', '--phase', 'build', '--scope', 'S5', '--role', 'code-quality',
            '--reviewed-version', version('9'), '--run', runId);
        expect(started).toMatchObject({ status: 0, stdout: '' });
        const ended = cli('review', 'end', '--review', 'R9', '--result', 'clean');
        expect(ended).toMatchObject({ status: 0, stdout: '' });
        expect(JSON.parse(cli('reviews').stdout)).toEqual([expect.objectContaining({ reviewId: 'R9', version: version('9'), status: 'clean' })]);
        const events = readRun(repo.root, runId).events.filter((event) => event.type.startsWith('review.'));
        expect(events.map((event) => [event.type, event.phase])).toEqual([['review.start', 'build'], ['review.end', 'build']]);
        expect(events[0].data).toMatchObject({ candidateDigest: version('9') });
    });

    test('a failing audit sink leaves the ledger written and the exit code untouched', () => {
        const warnings = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
        start('R1', 'code-quality', 1, '1', '--run', '00000000-0000-4000-8000-000000000000');
        expect(process.exitCode ?? 0).toBe(0);
        expect(JSON.parse(ledger('reviews', '--branch', 'main'))).toHaveLength(1);
        expect(warnings.mock.calls.map((call) => String(call[0])).join('')).toBe('awm ledger: the run record was not updated\n');
    });

    test.each([
        [['review', 'end', '--review', 'R1', '--result', 'approved'], /--result/],
        [['review', 'start', '--review', 'R1', '--phase', 'build', '--scope', 'S5', '--role', 'code-quality', '--round', 'two'], /--round/],
        [['review', 'start', '--review', '--phase', 'build', '--scope', 'S5', '--role', 'code-quality'], /--review|--phase/],
        [['add', '--polarity', 'finding', '--class', 'logica', '--signature', 's', '--severity', 'minor', '--desc', 'a real finding', '--exposure', 'main'], /invalid ledger entry/],
    ])('rejects %p before writing', (argv, message) => {
        jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
        expect(() => ledger(...argv, '--branch', 'main')).toThrow(message);
        expect(listEntries(repo.root, 'main')).toEqual([]);
        expect(JSON.parse(ledger('reviews', '--branch', 'main'))).toEqual([]);
    });
});

// S10 (RET-06): the archive comes before the marker, and both happen once.
describe('awm cycle finish --phase retro over the ledger', () => {
    let repo: SealedRepo;
    beforeEach(() => { repo = makeSealedRepo(); });
    afterEach(() => { repo.cleanup(); });
    const plan = () => fs.readFileSync(path.join(repo.root, SEALED_PLAN), 'utf8');
    const markers = () => plan().split('\n').filter((line) => line.includes('awm-retro-complete')).length;
    const finish = () => runCli(['cycle', 'finish', '--run', repo.runId, '--phase', 'retro'], repo.root);

    test('archive retry: a failed archive adds no marker and the retry adds it once', () => {
        const added = runCli(['ledger', 'add', '--polarity', 'finding', '--class', 'logica', '--signature', 'sig-1',
            '--severity', 'important', '--desc', 'the retry adds a second marker'], repo.root);
        expect(added.status).toBe(0);
        const branch = detectBranch(repo.root);
        const archive = path.dirname(runArchivePath(repo.root, branch, repo.runId));
        // A file where the archive directory goes: the rename cannot happen, on any platform.
        fs.writeFileSync(archive, 'in the way');

        const failed = finish();

        expect(failed.status).toBe(1);
        expect(JSON.parse(failed.stdout)).toMatchObject({
            status: 'rejected', retroComplete: false, archiveCount: 0, reasons: ['ledger-archive-failed'],
            details: [{
                paths: expect.arrayContaining([`.awm/ledger/${branch.replace(/\//g, '__')}.jsonl`]),
                next: expect.stringContaining(`awm cycle finish --run ${repo.runId} --phase retro`),
            }],
        });
        expect(markers()).toBe(0);
        expect(listEntries(repo.root, branch)).toHaveLength(1);

        fs.rmSync(archive);
        const retry = finish();
        const again = finish();

        expect(retry.status).toBe(0);
        expect(JSON.parse(retry.stdout)).toMatchObject({ status: 'applied', retroComplete: true, archiveCount: 1, ledger: { findings: 1 } });
        expect(JSON.parse(again.stdout)).toMatchObject({ status: 'applied', retroComplete: true, archiveCount: 1 });
        expect(markers()).toBe(1);
        expect(fs.existsSync(ledgerPath(repo.root, branch))).toBe(false);
        expect(fs.readdirSync(archive)).toHaveLength(1);
    });

    test('a phase that finish does not know is refused by name', () => {
        const refused = runCli(['cycle', 'finish', '--run', repo.runId, '--phase', 'ship'], repo.root);

        expect(refused.status).toBe(1);
        expect(refused.stderr).toContain('--phase must be docs, retro or close');
        expect(markers()).toBe(0);
    });
});
