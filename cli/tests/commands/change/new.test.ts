import fs from 'fs';
import os from 'os';
import path from 'path';
import { Command } from 'commander';
import childProcess from 'child_process';
import { cloneRepo, importCommits, makeRepo, nonRepoDir, posixOnly, type TestRepo } from '../../core/changes/helpers';
import { registerChangeCommand, runChangeNew, type NewOpts, runChangeValidate } from '../../../src/commands/change';
import { initJournal, readJournal, writeJournal } from '../../../src/core/journal/store';
import * as ledgerStore from '../../../src/core/ledger/store';
import { buildReceipt, writeReceipt, type SensorReceipt } from '../../../src/core/changes/receipt';
import { loadFrontmatter, splitRecord } from '../../../src/core/changes/parse';
import * as renderModule from '../../../src/core/changes/render';
import * as validateShape from '../../../src/core/changes/validate-shape';
import { validateRecordShape } from '../../../src/core/changes/validate-shape';
import { applyRecord, branchCycle } from '../../../src/core/evidence/finish';
import { approvalDigest, type Approval } from '../../../src/core/evidence/approval-record';
import { MAX_RECORD_BYTES, PENDING_MARKER, type DerivedFields, type Verification } from '../../../src/core/changes/types';
import type { CommandResult } from '../../../src/core/command-result';
import { programName } from '../../helpers/program-name';
import { applyCli, closeCycle, cycleCli, makeNativeRepo, makeSealedRepo, type NativeRepo, type SealedRepo } from '../../helpers/native-fixture';
import { auditLines } from '../../helpers/audit-fixture';
import { deriveFields } from '../../../src/core/changes/derive';
import { bytesDigest } from '../../../src/core/evidence/write-policy';

const REAL_CHANGES_DIR = path.resolve(__dirname, '..', '..', '..', '..', 'docs', 'changes');
const listReal = (): string[] | null => { try { return fs.readdirSync(REAL_CHANGES_DIR).sort(); } catch { return null; } };
const realBefore = listReal();

let repo: TestRepo;
const now = () => new Date('2026-10-17T12:00:00.000Z');
const pass = { overall: 'pass' as const, sensors: [{ name: 'lint', status: 'pass' as const, errors: [] }] };
const RECEIPT_TIME = '2026-10-17T11:00:00.000Z';
const REMEDY = 'commit your work, then run full-gate awm sensors run';
const REMEDY_SPLIT = 'split the change into smaller ones';
const REMEDY_SENSORS = 'reduce the sensors listed in .awm/sensors.json (the sensor receipt makes the record too large)';

function receiptForHead(): void {
    writeReceipt(repo.root, buildReceipt({ commit: repo.git('rev-parse', 'HEAD'), ranAt: RECEIPT_TIME, cliVersion: '9.20.0', output: pass as never }));
}
// One template repository for the whole file (it also holds HOME and AWM_HOME on a throwaway home); every test gets a copy.
let template: TestRepo;
beforeAll(() => {
    template = makeRepo();
    template.git('checkout', '-q', '-b', 'feat/x');
    template.commit({ 'cli/src/a.ts': '1' }, 'feat(changes): a');
});
afterAll(() => template.cleanup());
function newRepo(): void {
    repo = cloneRepo(template);
}
/** A fresh repository for every test: for tests that write a record, move HEAD or change the tree. */
function freshRepo(): void {
    beforeEach(newRepo);
    afterEach(() => { jest.restoreAllMocks(); repo.cleanup(); });
}
/**
 * One repository (with a receipt for HEAD) for a whole group. Only for tests that are refused before anything is written
 * (they never change HEAD, the tree that matters, or docs/changes): they would otherwise pay for a repository each.
 */
function sharedRepo(): void {
    beforeAll(() => { newRepo(); receiptForHead(); });
    afterAll(() => repo.cleanup());
}
/**
 * Prebuilt states: each is built once, lazily, in its own clone of the template (the git work happens there once), and every test
 * that starts from it gets a private file copy (no git process) that it may change freely. `build` returns what the test needs
 * of how the state was made (a command result, a text), handed back on every use.
 */
const fixtures = new Map<string, { state: TestRepo; value: unknown }>();
afterAll(() => { for (const f of fixtures.values()) f.state.cleanup(); });
function fromFixture<T>(key: string, build: () => T): T {
    let built = fixtures.get(key);
    if (built === undefined) {
        const own = repo;
        repo = cloneRepo(template);
        try {
            built = { state: repo, value: build() };
            fixtures.set(key, built);
        } catch (error) {
            repo.cleanup();
            throw error;
        } finally {
            repo = own;
        }
    }
    repo.cleanup();
    repo = cloneRepo(built.state);
    return built.value as T;
}
/** The repository after `receiptForHead()` and `run('change-record')` (the record is created, not committed): that run's result. */
const created = (): CommandResult => fromFixture('created', () => { receiptForHead(); return run('change-record'); });

// The command writes only into the throwaway repository: the real checkout is never touched.
afterEach(() => expect(listReal()).toEqual(realBefore));
afterAll(() => expect(listReal()).toEqual(realBefore));

type AnyFn = (...args: unknown[]) => unknown;
/** Replaces one fs function for the calls `match` selects (by their arguments); every other call reaches the real one. */
function interceptFs(name: 'readdirSync' | 'mkdirSync' | 'writeFileSync' | 'renameSync' | 'readFileSync', match: (args: unknown[]) => boolean, replace: (real: AnyFn, args: unknown[]) => unknown): jest.SpyInstance {
    const real = fs[name] as unknown as AnyFn;
    return jest.spyOn(fs, name).mockImplementation(((...args: unknown[]) => (match(args) ? replace(real, args) : real(...args))) as never);
}
const baseIs = (arg: unknown, name: string): boolean => typeof arg === 'string' && path.basename(arg) === name;
const isRecordsDirArg = (arg: unknown): boolean => baseIs(arg, 'changes') && baseIs(path.dirname(String(arg)), 'docs');

const recordsDir = () => path.join(repo.root, 'docs', 'changes');
const file = () => path.join(recordsDir(), '2026-10-17-change-record.md');
const run = (slug: string, opts: NewOpts = {}, deps: { now?: () => Date } = { now }) => runChangeNew(repo.root, slug, opts, deps);
const read = () => fs.readFileSync(file(), 'utf8');
const frontmatter = (text: string): Record<string, unknown> => {
    const split = splitRecord(text);
    if (!split.ok) throw new Error('not a record');
    const loaded = loadFrontmatter(split.frontmatterText);
    if (!loaded.ok) throw new Error('bad yaml');
    return loaded.value as Record<string, unknown>;
};
/** The failure contract: exit 2, nothing on stdout, `code: <one line of at most 300 units>` (+ an optional remedy line). */
function expectFailure(r: CommandResult, code: string, remedy?: string): void {
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    const lines = r.stderr.split('\n');
    expect(lines[lines.length - 1]).toBe('');
    expect(lines[0].startsWith(`${code}: `)).toBe(true);
    expect(lines[0].length).toBeLessThanOrEqual(300);
    expect(r.stderr).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/);
    if (remedy !== undefined) expect(lines[1]).toBe(`  remedy: ${remedy}`);
    expect(lines.length).toBe(remedy === undefined ? 2 : 3);
}
const recordFiles = (): string[] => { try { return fs.readdirSync(recordsDir()).sort(); } catch { return []; } };

describe('test isolation', () => {
    freshRepo();
    test('HOME and AWM_HOME point into the throwaway home', () => {
        expect(process.env.HOME).toBe(repo.home);
        expect(process.env.AWM_HOME).toBe(path.join(repo.home, '.awm'));
        expect(fs.realpathSync.native(repo.root).startsWith(fs.realpathSync.native(os.tmpdir()))).toBe(true);
    });
});

describe('awm change new: receipt and clean tree (R3.6)', () => {
    freshRepo();
    test('a missing receipt fails with receipt-missing and the remedy, writing nothing', () => {
        expectFailure(run('change-record'), 'receipt-missing', REMEDY);
        expect(recordFiles()).toEqual([]);
    });
    test('an untracked file outside docs/changes fails with tree-dirty and the remedy', () => {
        receiptForHead();
        fs.writeFileSync(path.join(repo.root, 'dirty.ts'), 'x');
        expectFailure(run('change-record'), 'tree-dirty', REMEDY);
        expect(recordFiles()).toEqual([]);
    });
    test('a modified tracked file fails with tree-dirty', () => {
        receiptForHead();
        fs.writeFileSync(path.join(repo.root, 'cli', 'src', 'a.ts'), '2');
        expectFailure(run('change-record'), 'tree-dirty', REMEDY);
    });
    test('another uncommitted record in docs/changes does not make the tree dirty', () => {
        receiptForHead();
        fs.mkdirSync(recordsDir(), { recursive: true });
        fs.writeFileSync(path.join(recordsDir(), '2026-10-01-other.md'), 'draft');
        expect(run('change-record').code).toBe(0);
    });
    test('a receipt for another commit is receipt-missing', () => {
        receiptForHead();
        repo.commit({ 'cli/src/b.ts': '1' }, 'fix(changes): b');
        expectFailure(run('change-record'), 'receipt-missing', REMEDY);
    });
    test('a tampered receipt is receipt-invalid', () => {
        receiptForHead();
        const receiptFile = path.join(repo.root, '.awm', 'sensors', 'runs', `${repo.git('rev-parse', 'HEAD')}.json`);
        fs.writeFileSync(receiptFile, fs.readFileSync(receiptFile, 'utf8').replace('"pass"', '"fail"'));
        expectFailure(run('change-record'), 'receipt-invalid', REMEDY);
        expect(recordFiles()).toEqual([]);
    });
});

describe('awm change new: skeleton (R3.7, R3.9)', () => {
    freshRepo();
    test('prints the created path and writes exactly that file', () => {
        const r = created();
        expect(r).toEqual({ code: 0, stdout: 'Created docs/changes/2026-10-17-change-record.md\n', stderr: '' });
        expect(recordFiles()).toEqual(['2026-10-17-change-record.md']);
    });
    test('derives type, scope, semver, breaking and modules from the branch commits', () => {
        created();
        const fm = frontmatter(read());
        expect(fm).toMatchObject({ schema: 'awm.change-record/v1', id: '2026-10-17-change-record', type: 'feat', scope: 'changes', semver: 'minor', breaking: false, modules: ['cli/src'] });
    });
    test('copies commit, overall, sensors and the digest of the receipt into verification', () => {
        created();
        const expected: Verification = {
            commit: repo.git('rev-parse', 'HEAD'),
            overall: 'pass',
            sensors: { lint: 'pass' },
            receipt_digest: expect.stringMatching(/^sha256:[0-9a-f]{64}$/) as never,
        };
        expect(frontmatter(read()).verification).toEqual(expected);
    });
    test('the digest is the receipt digest, not a recomputation of the record', () => {
        receiptForHead();
        const receiptFile = path.join(repo.root, '.awm', 'sensors', 'runs', `${repo.git('rev-parse', 'HEAD')}.json`);
        const digest = (JSON.parse(fs.readFileSync(receiptFile, 'utf8')) as { digest: string }).digest;
        run('change-record');
        expect((frontmatter(read()).verification as Verification).receipt_digest).toBe(digest);
    });
    test('every narrative field and every body section carries the pending marker', () => {
        created();
        const text = read();
        const fm = frontmatter(text);
        expect(fm.title).toBe(PENDING_MARKER);
        expect(fm.summary_short).toBe(PENDING_MARKER);
        expect(fm.manual_validation).toEqual([{ step: PENDING_MARKER, expected: PENDING_MARKER }]);
        expect(fm.risks).toEqual([PENDING_MARKER]);
        expect(fm.rollback).toBe(PENDING_MARKER);
        for (const heading of ['## Qué se hizo', '## Qué se probó', '## Qué falta validar', '## Riesgos y rollback']) {
            expect(text).toContain(`${heading}\n\n${PENDING_MARKER}\n`);
        }
    });
    test('the skeleton fails validation only because of its pending markers', () => {
        created();
        const { diagnostics } = validateRecordShape('2026-10-17-change-record.md', read(), { root: repo.root });
        expect(diagnostics.map((d) => d.code)).toEqual(['pending-content']);
    });
    test('once the markers are replaced the record passes validateRecordShape', () => {
        repo.commit({ 'docs/plans/p.md': 'plan' }, 'docs: plan');
        receiptForHead();
        run('change-record', { plan: 'docs/plans/p.md', issue: 'https://github.com/o/r/issues/217', model: 'm1', session: 's1' });
        const filled = read().split(PENDING_MARKER).join('written by the agent');
        const r = validateRecordShape('2026-10-17-change-record.md', filled, { root: repo.root });
        expect(r.diagnostics).toEqual([]);
        expect(r.record?.verification.commit).toBe(repo.git('rev-parse', 'HEAD'));
    });
    test('links carry --plan and --issue exactly as given', () => {
        repo.commit({ 'docs/plans/p.md': 'plan' }, 'docs: plan');
        receiptForHead();
        run('change-record', { plan: 'docs/plans/p.md', issue: 'https://github.com/o/r/issues/217' });
        expect(frontmatter(read()).links).toEqual({ plan: 'docs/plans/p.md', issue: 'https://github.com/o/r/issues/217' });
    });
    test('without --plan and --issue there is no links key', () => {
        created();
        expect(frontmatter(read())).not.toHaveProperty('links');
    });
    test('the record ends with a newline and uses LF only', () => {
        created();
        const text = read();
        expect(text.endsWith('\n')).toBe(true);
        expect(text).not.toContain('\r');
    });
    test('a record is written outside the cwd-relative path: running from a subdirectory writes at the repo root', () => {
        receiptForHead();
        const sub = path.join(repo.root, 'cli', 'src');
        expect(runChangeNew(sub, 'change-record', {}, { now }).code).toBe(0);
        expect(recordFiles()).toEqual(['2026-10-17-change-record.md']);
        expect(fs.existsSync(path.join(sub, 'docs'))).toBe(false);
    });
    test('the date comes from the injected clock, in UTC', () => {
        receiptForHead();
        run('change-record', {}, { now: () => new Date('2027-01-02T23:59:59.000Z') });
        expect(recordFiles()).toEqual(['2027-01-02-change-record.md']);
    });
    test.each<[string, () => Date]>([
        ['an invalid date', () => new Date(NaN)],
        ['a year beyond 9999', () => new Date('+010000-01-01T00:00:00.000Z')],
        ['a clock that throws', () => { throw new Error('boom'); }],
        ['a clock that returns a string', (() => 'x') as never],
    ])('an unusable clock (%s) fails with date-invalid and writes nothing', (_name, bad) => {
        receiptForHead();
        expectFailure(run('change-record', {}, { now: bad }), 'date-invalid');
        expect(recordFiles()).toEqual([]);
    });
});

describe('awm change new: generated record is checked before it is written (R3.4 size bound)', () => {
    freshRepo();
    test('R3.4 a receipt that makes the record exceed 64 KiB fails with record-too-large and a remedy naming the sensors, and writes nothing', () => {
        const sensors = Array.from({ length: 700 }, (_, i) => ({ name: `sensor-${String(i).padStart(4, '0')}-${'x'.repeat(100)}`, status: 'pass' as const, errors: [] }));
        writeReceipt(repo.root, buildReceipt({ commit: repo.git('rev-parse', 'HEAD'), ranAt: RECEIPT_TIME, cliVersion: '9.20.0', output: { overall: 'pass', sensors } as never }));
        const r = run('change-record');
        // The receipt, not the directories, is the cause: the remedy says so (R3.4).
        expectFailure(r, 'record-too-large', REMEDY_SENSORS);
        expect(recordFiles()).toEqual([]);
    });
    test('R3.4 a change touching thousands of directories fails with record-too-large (not a cryptic skeleton-invalid) and writes nothing', () => {
        // One fast-import commit adds a file in each of 4000 vendor directories: `modules` alone is far over 64 KiB.
        const files = Object.fromEntries(Array.from({ length: 4000 }, (_, i) => [`vendor/package-${String(i).padStart(5, '0')}/index.js`, '1']));
        importCommits(repo, [{ message: 'feat(vendor): import vendored packages', files, date: '2026-10-17T10:00:00Z' }]);
        receiptForHead();
        const r = run('change-record');
        expectFailure(r, 'record-too-large', REMEDY_SPLIT);
        expect(r.stderr).not.toContain('skeleton-invalid');
        expect(recordFiles()).toEqual([]);
    });
});

describe('awm change new: the 65536-byte boundary of the record (R3.4, R1.8)', () => {
    freshRepo();
    // The record grows by exactly one byte per character of a sensor name (ASCII), while the number of sensors is fixed. Filler
    // sensors of 100 characters move the size in steps of about 111 bytes, less than the 127 bytes one variable name can add, so
    // some filler count has the limit inside the variable name's range.
    const sensorList = (fillers: number, variable: number) => [
        ...Array.from({ length: fillers }, (_, i) => ({ name: `f${String(i).padStart(4, '0')}${'x'.repeat(95)}`, status: 'pass' as const, errors: [] })),
        { name: `v${'x'.repeat(variable - 1)}`, status: 'pass' as const, errors: [] },
    ];
    /** The receipt for HEAD of (fillers, variable), not written. */
    const receiptOf = (head: string, fillers: number, variable: number): SensorReceipt =>
        buildReceipt({ commit: head, ranAt: RECEIPT_TIME, cliVersion: '9.20.0', output: { overall: 'pass', sensors: sensorList(fillers, variable) } as never });
    const setReceipt = (fillers: number, variable: number): void => { writeReceipt(repo.root, receiptOf(repo.git('rev-parse', 'HEAD'), fillers, variable)); };
    /** The verification block the command copies from a receipt. */
    const verificationOf = (r: SensorReceipt): Verification => ({ commit: r.commit, overall: r.overall, sensors: r.sensors, receipt_digest: r.digest });
    /** The derived fields a record states. */
    const fieldsOf = (text: string): DerivedFields => {
        const fm = frontmatter(text);
        return { type: fm.type, scope: fm.scope, semver: fm.semver, breaking: fm.breaking, modules: fm.modules } as DerivedFields;
    };
    const bytesOf = (text: string | null): number => {
        if (text === null) throw new Error('the record could not be rendered');
        return Buffer.byteLength(text, 'utf8');
    };
    /** Largest n in [lo, hi] for which `fits(n)` holds, `fits` being true up to a point and false after it. */
    const largest = (lo: number, hi: number, fits: (n: number) => boolean): number => {
        let a = lo; let b = hi;
        while (a < b) { const mid = Math.ceil((a + b) / 2); if (fits(mid)) a = mid; else b = mid - 1; }
        return a;
    };
    /**
     * The receipt (fillers, variable) whose record is exactly at the limit is searched with `predict` (the size of the record the
     * command would write for it: the pure renderer the command writes with, no git), then the command itself is run on that receipt
     * and on the one a byte larger: `attempt` reports the size of the file it wrote, null when it failed as too large.
     */
    function findBoundary(predict: (fillers: number, variable: number) => number, attempt: () => { bytes: number | null }): { fillers: number; variable: number; atLimit: number | null; oneMore: number | null } {
        const fits = (fillers: number, variable: number): boolean => predict(fillers, variable) <= MAX_RECORD_BYTES;
        const fillers = largest(0, 700, (k) => fits(k, 1));
        const variable = largest(1, 128, (l) => fits(fillers, l));
        const real = (f: number, v: number): number | null => { setReceipt(f, v); return attempt().bytes; };
        return { fillers, variable, atLimit: real(fillers, variable), oneMore: variable < 128 ? real(fillers, variable + 1) : -1 };
    }
    test('change new: a record of exactly 65536 bytes is written, one of 65537 is record-too-large', () => {
        const attempt = (): { bytes: number | null } => {
            const r = run('change-record');
            if (r.code === 0) { const bytes = fs.statSync(file()).size; fs.rmSync(file()); return { bytes }; }
            expect(r.stderr).toContain('record-too-large');
            return { bytes: null };
        };
        const head = repo.git('rev-parse', 'HEAD');
        setReceipt(0, 1);
        expect(run('change-record').code).toBe(0);
        const fields = fieldsOf(read());
        const predict = (f: number, v: number): number => bytesOf(renderModule.renderSkeleton({ id: '2026-10-17-change-record', fields, verification: verificationOf(receiptOf(head, f, v)), links: {}, provenance: {} }));
        // The prediction is the command's own output: the record it just wrote, byte for byte.
        expect(read()).toBe(renderModule.renderSkeleton({ id: '2026-10-17-change-record', fields, verification: verificationOf(receiptOf(head, 0, 1)), links: {}, provenance: {} }));
        fs.rmSync(file());
        const found = findBoundary(predict, attempt);
        expect(found.variable).toBeLessThan(128);
        expect(found.atLimit).toBe(65536);
        expect(found.oneMore).toBeNull();
    });
    test('change new --refresh: a refreshed record of exactly 65536 bytes is written, one of 65537 is record-too-large', () => {
        setReceipt(0, 1);
        expect(run('change-record').code).toBe(0);
        repo.git('add', '-A'); repo.git('commit', '-q', '-m', 'docs(changes): record');
        const original = read();
        const attempt = (): { bytes: number | null } => {
            const r = run('change-record', { refresh: true });
            if (r.code === 0) { const bytes = fs.statSync(file()).size; fs.writeFileSync(file(), original); return { bytes }; }
            expect(r.stderr).toContain('record-too-large');
            expect(read()).toBe(original);
            return { bytes: null };
        };
        const head = repo.git('rev-parse', 'HEAD');
        setReceipt(0, 1);
        expect(run('change-record', { refresh: true }).code).toBe(0);
        const refreshed = read();
        const fields = fieldsOf(refreshed);
        fs.writeFileSync(file(), original);
        const predict = (f: number, v: number): number => bytesOf(renderModule.refreshDerived(original, fields, verificationOf(receiptOf(head, f, v))));
        // The prediction is the command's own output: the record it just refreshed, byte for byte.
        expect(renderModule.refreshDerived(original, fields, verificationOf(receiptOf(head, 0, 1)))).toBe(refreshed);
        const found = findBoundary(predict, attempt);
        expect(found.variable).toBeLessThan(128);
        expect(found.atLimit).toBe(65536);
        expect(found.oneMore).toBeNull();
    });
    test('the remedy names the cause: a receipt that is too large asks to reduce the sensors, in new and in refresh alike', () => {
        setReceipt(0, 1);
        run('change-record');
        repo.git('add', '-A'); repo.git('commit', '-q', '-m', 'docs(changes): record');
        setReceipt(700, 100);
        expectFailure(run('change-record', { refresh: true }), 'record-too-large', REMEDY_SENSORS);
    });
});

describe('awm change new: HEAD moving while the command runs', () => {
    freshRepo();
    test('a HEAD that moves before the record is written is head-moved and nothing is written', () => {
        receiptForHead();
        const moving = () => { repo.commit({ 'cli/src/late.ts': '1' }, 'fix(core): late'); return now(); };
        expectFailure(run('change-record', {}, { now: moving }), 'head-moved');
        expect(recordFiles()).toEqual([]);
    });
    test('a HEAD that moves before a refresh is written is head-moved and the record is untouched', () => {
        created();
        repo.git('add', '-A'); repo.git('commit', '-q', '-m', 'docs(changes): record');
        receiptForHead();
        const before = read();
        const spy = interceptFs('readFileSync', (a) => baseIs(a[0], path.basename(file())), (real, a) => {
            const out = real(...a);
            spy.mockRestore();
            repo.commit({ 'cli/src/late.ts': '1' }, 'fix(core): late');
            return out;
        });
        expectFailure(run('change-record', { refresh: true }), 'head-moved');
        expect(read()).toBe(before);
    });
});

describe('awm change new: HEAD is pinned before the derivation', () => {
    freshRepo();
    /** Runs `act` once, right before (or after) the first git call whose first argument is `sub`. */
    function onGit(sub: string, when: 'before' | 'after', act: () => void): jest.SpyInstance {
        const real = childProcess.execFileSync;
        let fired = false;
        return jest.spyOn(childProcess, 'execFileSync').mockImplementation(((...args: Parameters<typeof real>) => {
            const git = Array.isArray(args[1]) ? (args[1] as string[]) : [];
            const hit = !fired && programName(args[0]) === 'git' && git.includes(sub);
            if (hit) fired = true;
            if (hit && when === 'before') act();
            const out = real(...args);
            if (hit && when === 'after') act();
            return out;
        }) as never);
    }
    const land = () => {
        // A commit lands and leaves an untracked file: with no early check the dirty-tree diagnostic would come first.
        repo.commit({ 'cli/src/late.ts': '1' }, 'fix(core): late');
        fs.writeFileSync(path.join(repo.root, 'late-untracked.txt'), 'x');
    };
    test('a commit landing between the pin and the derivation is head-moved, not a record of mixed commits', () => {
        receiptForHead();
        onGit('merge-base', 'after', land);
        expectFailure(run('change-record'), 'head-moved');
        expect(recordFiles()).toEqual([]);
    });
    test('the message says HEAD moved during derivation', () => {
        receiptForHead();
        onGit('merge-base', 'after', land);
        expect(run('change-record').stderr).toContain('HEAD moved during derivation');
    });
    test('a commit landing after the derivation but before the write is head-moved', () => {
        receiptForHead();
        onGit('status', 'before', () => repo.commit({ 'cli/src/late.ts': '1' }, 'fix(core): late'));
        expectFailure(run('change-record'), 'head-moved');
        expect(recordFiles()).toEqual([]);
    });
});

describe('awm change new: provenance (R3.8)', () => {
    freshRepo();
    const writeJournalWith = (patch: (state: ReturnType<typeof readStateOrThrow>) => void): void => {
        initJournal(repo.root, 'feat/x');
        const state = readStateOrThrow();
        patch(state);
        writeJournal(repo.root, 'feat/x', state);
    };
    function readStateOrThrow() {
        const r = readJournal(repo.root, 'feat/x');
        if (!r.state) throw new Error('no journal');
        return r.state;
    }
    test('omits the provenance key entirely when no source exists', () => {
        created();
        expect(frontmatter(read())).not.toHaveProperty('provenance');
    });
    test('model and session come only from flags', () => {
        receiptForHead();
        run('change-record', { model: 'm1', session: 'https://claude.ai/code/session_x' });
        expect(frontmatter(read()).provenance).toEqual({ model: 'm1', session: 'https://claude.ai/code/session_x' });
    });
    test('agent and timestamps come from the branch journal', () => {
        writeJournalWith((s) => { s.admissionContext = { provider: 'claude-code' }; s.cycle.completedAt = '2026-10-17T10:30:00.000Z'; s.cycle.startedAt = '2026-10-17T09:00:00.000Z'; });
        receiptForHead();
        run('change-record', { model: 'm1' });
        expect(frontmatter(read()).provenance).toEqual({ agent: 'claude-code', started_at: '2026-10-17T09:00:00.000Z', finished_at: '2026-10-17T10:30:00.000Z', model: 'm1' });
    });
    test('a journal without admissionContext and completedAt yields only started_at', () => {
        writeJournalWith((s) => { s.cycle.startedAt = '2026-10-17T09:00:00.000Z'; });
        receiptForHead();
        run('change-record');
        expect(frontmatter(read()).provenance).toEqual({ started_at: '2026-10-17T09:00:00.000Z' });
    });
    test('a journal timestamp that is not canonical ISO is omitted, never copied', () => {
        writeJournalWith((s) => { s.cycle.startedAt = 'yesterday'; s.admissionContext = { provider: 'codex' }; });
        receiptForHead();
        expect(run('change-record').code).toBe(0);
        expect(frontmatter(read()).provenance).toEqual({ agent: 'codex' });
    });
    test('a corrupt journal is ignored: no journal keys and no error', () => {
        initJournal(repo.root, 'feat/x');
        const journalFile = path.join(repo.root, '.awm', 'journal', 'feat_2Fx', 'state.json');
        fs.writeFileSync(journalFile, '{ not json');
        receiptForHead();
        expect(run('change-record', { model: 'm1' }).code).toBe(0);
        expect(frontmatter(read()).provenance).toEqual({ model: 'm1' });
    });
    test('a journal of another branch is not used', () => {
        initJournal(repo.root, 'other');
        const other = readJournal(repo.root, 'other').state;
        if (!other) throw new Error('no journal');
        writeJournal(repo.root, 'other', { ...other, admissionContext: { provider: 'codex' } });
        receiptForHead();
        run('change-record');
        expect(frontmatter(read())).not.toHaveProperty('provenance');
    });
    test('the branch whose journal is read is named by the ledger helper the journal writers use (one helper, not a copy)', () => {
        writeJournalWith((s) => { s.admissionContext = { provider: 'claude-code' }; });
        repo.git('checkout', '-q', '-b', 'somewhere-else');
        const named = jest.spyOn(ledgerStore, 'detectBranch').mockReturnValue('feat/x');
        receiptForHead();
        run('change-record');
        expect(named).toHaveBeenCalledWith(repo.root);
        expect(frontmatter(read()).provenance).toMatchObject({ agent: 'claude-code' });
    });
    test('a detached HEAD has no journal and is not an error', () => {
        repo.git('checkout', '-q', '--detach');
        receiptForHead();
        expect(run('change-record').code).toBe(0);
        expect(frontmatter(read())).not.toHaveProperty('provenance');
    });
});

describe('awm change new: no overwrite (R3.10)', () => {
    freshRepo();
    test('refuses to overwrite on the same date and leaves the file untouched', () => {
        created();
        fs.writeFileSync(file(), 'edited by hand');
        expectFailure(run('change-record'), 'record-exists', 'use --refresh to update derived fields');
        expect(read()).toBe('edited by hand');
    });
    test('refuses the same slug on another date', () => {
        created();
        const before = read();
        expectFailure(run('change-record', {}, { now: () => new Date('2026-10-20T12:00:00.000Z') }), 'record-exists', 'use --refresh to update derived fields');
        expect(recordFiles()).toEqual(['2026-10-17-change-record.md']);
        expect(read()).toBe(before);
    });
    test('a different slug is not blocked by an existing record', () => {
        created();
        expect(run('change-record-2').code).toBe(0);
        expect(recordFiles()).toEqual(['2026-10-17-change-record-2.md', '2026-10-17-change-record.md']);
    });
    test('a slug that is only a prefix of an existing slug is not blocked', () => {
        receiptForHead();
        run('change-record-long');
        expect(run('change-record').code).toBe(0);
    });
    posixOnly('a symlink named like the record counts as existing and its target is not written', () => {
        receiptForHead();
        fs.mkdirSync(recordsDir(), { recursive: true });
        const outside = path.join(repo.home, 'outside.md');
        fs.writeFileSync(outside, 'precious');
        fs.symlinkSync(outside, file());
        expectFailure(run('change-record'), 'record-exists', 'use --refresh to update derived fields');
        expect(fs.readFileSync(outside, 'utf8')).toBe('precious');
    });
    test('a listing that misses an existing file still never overwrites it (exclusive create)', () => {
        created();
        fs.writeFileSync(file(), 'edited by hand');
        interceptFs('readdirSync', (a) => isRecordsDirArg(a[0]), () => []);
        expectFailure(run('change-record'), 'record-exists', 'use --refresh to update derived fields');
        expect(read()).toBe('edited by hand');
    });
    test('an unreadable docs/changes listing fails closed instead of creating', () => {
        receiptForHead();
        fs.mkdirSync(recordsDir(), { recursive: true });
        interceptFs('readdirSync', (a) => isRecordsDirArg(a[0]), () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); });
        expectFailure(run('change-record'), 'io-failed');
        jest.restoreAllMocks();
        expect(fs.readdirSync(recordsDir())).toEqual([]);
    });
    test('a failed write leaves no partial file behind', () => {
        receiptForHead();
        // Only the write through the descriptor of the new record fails (the create itself succeeded).
        interceptFs('writeFileSync', (a) => typeof a[0] === 'number', () => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }); });
        expectFailure(run('change-record'), 'io-failed');
        expect(recordFiles()).toEqual([]);
    });
});

describe('awm change new: slug validation (R3.12)', () => {
    sharedRepo();
    const BAD_SLUGS = ['../evil', 'a/b', 'a\\b', 'Upper', 'a_b', '', '-a', 'a-', 'a--b', 'a b', 'a\nb', 'a'.repeat(65), 'é', '.hidden'];
    test.each(BAD_SLUGS)('rejects the slug %j before building any path', (slug) => {
        expectFailure(run(slug), 'slug-invalid');
        expect(fs.existsSync(recordsDir())).toBe(false);
    });
    test.each<[string, unknown]>([['undefined', undefined], ['an object with toString', { toString: () => 'ok' }]])('a non-string slug (%s) is slug-invalid, not a throw', (_name, slug) => {
        expectFailure(runChangeNew(repo.root, slug as never, {}, { now }), 'slug-invalid');
    });
    test('a hostile slug never reaches the diagnostic raw', () => {
        const r = run('a\u2028b\u001b[31m'.repeat(40));
        expectFailure(r, 'slug-invalid');
        expect(r.stderr).not.toContain('\u001b');
    });
    test('the whole first line, code included, is clipped to 300 units for a hostile slug', () => {
        const r = run('\0'.repeat(80));
        expectFailure(r, 'slug-invalid');
        expect(r.stderr.split('\n')[0].length).toBe(300);
        expect(r.stderr.split('\n')[0].endsWith('…')).toBe(true);
    });
});

describe('awm change new: path safety (R3.12)', () => {
    freshRepo();
    test('accepts a slug of exactly 64 characters', () => {
        receiptForHead();
        expect(run('a'.repeat(64)).code).toBe(0);
    });
    posixOnly('refuses a symlinked docs/changes and writes nothing through it', () => {
        receiptForHead();
        const outside = fs.mkdtempSync(path.join(repo.home, 'out-'));
        fs.mkdirSync(path.join(repo.root, 'docs'), { recursive: true });
        fs.symlinkSync(outside, recordsDir());
        expectFailure(run('ok'), 'unsafe-path');
        expect(fs.readdirSync(outside)).toEqual([]);
    });
    posixOnly('refuses a symlinked docs and creates nothing through it', () => {
        receiptForHead();
        const outside = fs.mkdtempSync(path.join(repo.home, 'out-'));
        fs.symlinkSync(outside, path.join(repo.root, 'docs'));
        repo.git('add', '-A'); repo.git('commit', '-q', '-m', 'chore: link docs');
        receiptForHead();
        expectFailure(run('ok'), 'unsafe-path');
        expect(fs.readdirSync(outside)).toEqual([]);
    });
    test('refuses when docs/changes is a regular file', () => {
        receiptForHead();
        fs.mkdirSync(path.join(repo.root, 'docs'), { recursive: true });
        fs.writeFileSync(recordsDir(), 'x');
        expectFailure(run('ok'), 'unsafe-path');
        expect(fs.readFileSync(recordsDir(), 'utf8')).toBe('x');
    });
    posixOnly('refuses to refresh through a symlinked docs/changes', () => {
        receiptForHead();
        const outside = fs.mkdtempSync(path.join(repo.home, 'out-'));
        fs.writeFileSync(path.join(outside, '2026-10-17-ok.md'), 'precious');
        fs.mkdirSync(path.join(repo.root, 'docs'), { recursive: true });
        fs.symlinkSync(outside, recordsDir());
        expectFailure(run('ok', { refresh: true }), 'unsafe-path');
        expect(fs.readFileSync(path.join(outside, '2026-10-17-ok.md'), 'utf8')).toBe('precious');
    });
    posixOnly('a link planted in place of docs while it is being created is refused, and nothing is created through it', () => {
        receiptForHead();
        const outside = fs.mkdtempSync(path.join(repo.home, 'out-'));
        interceptFs('mkdirSync', (a) => baseIs(a[0], 'docs'), (_real, a) => { fs.symlinkSync(outside, String(a[0])); });
        expectFailure(run('ok'), 'unsafe-path');
        expect(fs.readdirSync(outside)).toEqual([]);
    });
    posixOnly('a link planted in place of changes while it is being created is refused, and nothing is created through it', () => {
        receiptForHead();
        const outside = fs.mkdtempSync(path.join(repo.home, 'out-'));
        interceptFs('mkdirSync', (a) => isRecordsDirArg(a[0]), (_real, a) => { fs.symlinkSync(outside, String(a[0])); });
        expectFailure(run('ok'), 'unsafe-path');
        expect(fs.readdirSync(outside)).toEqual([]);
    });
    test('creates docs/changes when it does not exist yet', () => {
        receiptForHead();
        expect(fs.existsSync(path.join(repo.root, 'docs'))).toBe(false);
        expect(run('ok').code).toBe(0);
        expect(fs.statSync(recordsDir()).isDirectory()).toBe(true);
    });
    test('a failure before the write never creates docs/changes', () => {
        expectFailure(run('ok'), 'receipt-missing', REMEDY);
        expect(fs.existsSync(path.join(repo.root, 'docs'))).toBe(false);
    });
});

/** The command refuses `opts` as `flag-invalid`, names `what`, and writes nothing. */
const badFlag = (opts: NewOpts, what: string): void => {
    const r = run('ok', opts);
    expectFailure(r, 'flag-invalid');
    expect(r.stderr).toContain(what);
    expect(recordFiles()).toEqual([]);
};

describe('awm change new: refused flags (R3.12, R3.11b)', () => {
    sharedRepo();
    const bad = badFlag;
    test.each<[string, string]>([
        ['http is refused', 'http://example.com/1'],
        ['a non-URL is refused', 'not a url'],
        ['javascript: is refused', 'javascript:alert(1)'],
        ['embedded credentials are refused', 'https://user@example.com/1'],
        ['whitespace is refused', 'https://example.com/a b'],
        ['a line break is refused', 'https://example.com/a\nb: c'],
        ['a host-less https is refused', 'https://'],
        ['a very long URL is refused', `https://example.com/${'a'.repeat(3000)}`],
        ['a lone surrogate is refused', 'https://example.com/\ud800'],
    ])('--issue: %s', (_name, issue) => bad({ issue }, '--issue'));
    test.each<[string, string]>([
        ['a line break', 'a\nb'],
        ['a control character', 'a\u0000b'],
        ['U+2028', 'a\u2028b'],
        ['an empty value', ''],
        ['a blank value', '   '],
        ['201 characters', 'm'.repeat(201)],
        ['201 code points', '\u{1F600}'.repeat(201)],
        ['a lone surrogate', 'a\ud800b'],
    ])('--model: %s is refused', (_name, model) => bad({ model }, '--model'));
    test.each<[string, string]>([['a line break', 'a\r\nb'], ['201 characters', 's'.repeat(201)], ['a blank value', ' ']])('--session: %s is refused', (_name, session) => bad({ session }, '--session'));
    test.each<[string, NewOpts, string]>([
        ['--model as a number', { model: 5 as never }, '--model'],
        ['--plan as an array', { plan: ['a'] as never }, '--plan'],
        ['--refresh as a string', { refresh: 'yes' as never }, '--refresh'],
    ])('a flag that is not the right type is refused (%s)', (_name, opts, what) => bad(opts, what));
    test.each<[string, string]>([
        ['a missing file', 'docs/plans/missing.md'],
        ['.. segments', '../outside.md'],
        ['an absolute path', path.join(path.sep, 'etc', 'passwd')],
        ['a backslash path', 'docs\\plans\\p.md'],
        ['a drive-letter path', 'C:/plan.md'],
        ['a directory', 'cli'],
    ])('--plan: %s is refused', (_name, plan) => bad({ plan }, '--plan'));
    test('a hostile --plan value never reaches the diagnostic raw', () => {
        const r = run('ok', { plan: 'a\u001b[31m\nb' });
        expectFailure(r, 'flag-invalid');
        expect(r.stderr).not.toContain('\u001b');
    });
    test('a non-object opts is flag-invalid, not a throw', () => {
        expectFailure(runChangeNew(repo.root, 'ok', 'x' as never, { now }), 'flag-invalid');
    });
    test.each<[string, NewOpts]>([
        ['--plan', { plan: 'README.md' }],
        ['--issue', { issue: 'https://example.com/1' }],
        ['--model', { model: 'm1' }],
        ['--session', { session: 's1' }],
    ])('--refresh together with %s is flag-invalid and writes nothing', (flag, opts) => {
        const r = run('ok', { ...opts, refresh: true });
        expectFailure(r, 'flag-invalid');
        expect(r.stderr).toContain('--refresh');
        expect(r.stderr).toContain(flag);
        expect(fs.existsSync(path.join(repo.root, 'docs'))).toBe(false);
    });
});

describe('awm change new: --plan through links', () => {
    freshRepo();
    beforeEach(() => receiptForHead());
    posixOnly('--plan: a symlink is refused', () => {
        fs.symlinkSync(path.join(repo.root, 'README.md'), path.join(repo.root, 'link.md'));
        badFlag({ plan: 'link.md' }, '--plan');
    });
    posixOnly('--plan: a file reached through a symlinked directory outside the repository is refused', () => {
        const outside = fs.mkdtempSync(path.join(repo.home, 'out-'));
        fs.writeFileSync(path.join(outside, 'p.md'), 'x');
        fs.symlinkSync(outside, path.join(repo.root, 'plans'));
        badFlag({ plan: 'plans/p.md' }, '--plan');
    });
});

describe('awm change new: accepted flags', () => {
    freshRepo();
    beforeEach(() => receiptForHead());
    test.each<[string, NewOpts]>([
        ['--issue https', { issue: 'https://example.com/1' }],
        ['--model of 200 characters', { model: 'm'.repeat(200) }],
        ['--model of 200 code points', { model: '\u{1F600}'.repeat(200) }],
        ['--session', { session: 'abc' }],
        ['--plan an existing repo file', { plan: 'README.md' }],
    ])('%s is accepted', (_name, opts) => {
        expect(run('ok', opts).code).toBe(0);
    });
});

describe('awm change new: unsafe --base (R3.5)', () => {
    sharedRepo();
    test.each(['-x', '--upload-pack=evil', 'a..b', 'a b', 'a\nb', 'HEAD~1', 'a^', 'a:b', 'a@{1}', ''])('an unsafe --base %j is invalid-input', (base) => {
        expectFailure(run('ok', { base }), 'invalid-input');
    });
    test('a hostile --base is echoed escaped, on one line of at most 300 units', () => {
        const r = run('ok', { base: '\0\u001b[31m'.repeat(80) });
        expectFailure(r, 'invalid-input');
        expect(r.stderr).toContain('\\u0000');
    });
});

describe('awm change new: base and derivation diagnostics (R3.1, R3.2, R3.5)', () => {
    freshRepo();
    test('an unknown --base is base-unresolved with its remedy', () => {
        receiptForHead();
        expectFailure(run('ok', { base: 'nope' }), 'base-unresolved', 'pass --base <ref>');
    });
    test('no default base resolves: base-unresolved', () => {
        repo.git('branch', '-m', 'main', 'trunk');
        receiptForHead();
        expectFailure(run('ok'), 'base-unresolved', 'pass --base <ref>');
    });
    test('an explicit --base is used instead of main', () => {
        repo.git('branch', 'trunk', 'main');
        repo.commit({ 'cli/src/b.ts': '1' }, 'fix(core): b');
        receiptForHead();
        repo.git('branch', 'mid', 'HEAD~1');
        run('change-record', { base: 'mid' });
        expect(frontmatter(read())).toMatchObject({ type: 'fix', scope: 'core', semver: 'patch', modules: ['cli/src'] });
    });
    test('a #228-shaped branch (plan commits first, then ci(release) commits) records type ci and scope release', () => {
        repo.git('checkout', '-q', '-b', 'ci/shard', 'main');
        repo.commit({ 'docs/plans/p.md': '1' }, 'docs(plans): plan it');
        repo.commit({ '.github/workflows/ci.yml': '1' }, 'ci(release): shard');
        repo.commit({ 'docs/plans/p.md': '2' }, 'docs(plans): amend A1');
        repo.commit({ 'docs/plans/p.md': '3' }, 'docs(plans): amend A2');
        repo.commit({ '.github/workflows/release.yml': '1' }, 'ci(release): gate it');
        receiptForHead();
        expect(run('change-record').code).toBe(0);
        expect(frontmatter(read())).toMatchObject({ type: 'ci', scope: 'release', semver: 'none', breaking: false, modules: ['.github/workflows', 'docs/plans'] });
    });
    test('without origin/HEAD, a current origin/main is the base, not a stale local main', () => {
        repo.git('checkout', '-q', '-b', 'upstream', 'main');
        repo.commit({ 'other/u.ts': '1' }, 'feat(other)!: merged upstream');
        repo.git('update-ref', 'refs/remotes/origin/main', 'upstream');
        repo.git('checkout', '-q', '-b', 'feat/y', 'upstream');
        repo.git('branch', '-D', 'upstream');
        repo.commit({ 'cli/src/m.ts': '1' }, 'fix(core): mine');
        receiptForHead();
        expect(run('change-record').code).toBe(0);
        // Against the stale local main, the upstream breaking feat would be in the range.
        expect(frontmatter(read())).toMatchObject({ type: 'fix', scope: 'core', semver: 'patch', breaking: false, modules: ['cli/src'] });
    });
    test('a branch with no commits beyond the base is no-commits', () => {
        repo.git('checkout', '-q', 'main');
        expectFailure(run('ok'), 'no-commits');
    });
    test('only non-conventional commits is no-conventional-commits', () => {
        repo.git('checkout', '-q', '-b', 'feat/z', 'main');
        repo.commit({ 'cli/src/z.ts': '1' }, 'update some things');
        expectFailure(run('ok'), 'no-conventional-commits');
    });
    test('base and HEAD without a common ancestor is base-unresolved', () => {
        repo.git('checkout', '-q', '--orphan', 'orphan');
        repo.git('rm', '-rf', '-q', '.');
        repo.commit({ 'o.ts': '1' }, 'feat: orphan');
        receiptForHead();
        expectFailure(run('ok'), 'base-unresolved', 'pass --base <ref>');
    });
    test('outside a git repository it fails with not-a-git-repo', () => {
        expectFailure(runChangeNew(nonRepoDir(repo), 'ok', {}, { now }), 'not-a-git-repo');
    });
    test('a non-string cwd fails without throwing', () => {
        expectFailure(runChangeNew(undefined as never, 'ok', {}, { now }), 'invalid-input');
    });
});

describe('awm change new --refresh (R3.11)', () => {
    freshRepo();
    function buildRecordCommitted(mutate: (text: string) => string): string {
        receiptForHead();
        run('change-record');
        const edited = mutate(read().split(PENDING_MARKER).join('written by agent'));
        fs.writeFileSync(file(), edited);
        repo.git('add', '-A');
        repo.git('commit', '-q', '-m', 'docs(changes): record');
        repo.commit({ 'cli/src/core/b.ts': '1' }, 'fix(core): b');
        receiptForHead();
        return edited;
    }
    /** A filled record committed, a later fix(core) commit and a receipt for it. Without `mutate` the state is prebuilt (fromFixture). */
    function recordCommitted(mutate?: (text: string) => string): string {
        return mutate === undefined ? fromFixture('record committed', () => buildRecordCommitted((t) => t)) : buildRecordCommitted(mutate);
    }
    const strip = (s: string) => s.replace(/^(type|scope|semver|breaking|modules|verification):[\s\S]*?(?=^[a-z_]+:|^---$)/gm, '');

    test('recomputes the derived fields and verification', () => {
        recordCommitted();
        const r = run('change-record', { refresh: true });
        expect(r).toEqual({ code: 0, stdout: 'Refreshed docs/changes/2026-10-17-change-record.md\n', stderr: '' });
        const fm = frontmatter(read());
        expect((fm.verification as Verification).commit).toBe(repo.git('rev-parse', 'HEAD'));
        expect(fm.modules).toEqual(['cli/src', 'cli/src/core']);
        expect(fm).toMatchObject({ type: 'feat', scope: 'changes', semver: 'minor' });
    });
    test('every byte outside the derived keys and verification is unchanged', () => {
        const edited = recordCommitted();
        run('change-record', { refresh: true });
        expect(strip(read())).toBe(strip(edited));
        expect(read()).not.toBe(edited);
    });
    test('the refreshed record still validates', () => {
        recordCommitted();
        run('change-record', { refresh: true });
        expect(validateRecordShape('2026-10-17-change-record.md', read(), { root: repo.root }).diagnostics).toEqual([]);
    });
    test('refresh works on the record of another date', () => {
        recordCommitted();
        run('change-record', { refresh: true }, { now: () => new Date('2030-01-01T00:00:00.000Z') });
        expect(frontmatter(read()).id).toBe('2026-10-17-change-record');
    });
    test('a CRLF record keeps CRLF everywhere and its other bytes', () => {
        const edited = recordCommitted((t) => t.replace(/\n/g, '\r\n'));
        run('change-record', { refresh: true });
        const after = read();
        expect(after).not.toMatch(/[^\r]\n/);
        expect(strip(after.replace(/\r\n/g, '\n'))).toBe(strip(edited.replace(/\r\n/g, '\n')));
        expect((frontmatter(after).verification as Verification).commit).toBe(repo.git('rev-parse', 'HEAD'));
    });
    test('refresh does not require a clean tree for docs/changes itself but still refuses other changes', () => {
        recordCommitted();
        fs.writeFileSync(path.join(repo.root, 'dirty.ts'), 'x');
        expectFailure(run('change-record', { refresh: true }), 'tree-dirty', REMEDY);
    });
    test('refresh needs a receipt for HEAD', () => {
        recordCommitted();
        fs.rmSync(path.join(repo.root, '.awm', 'sensors'), { recursive: true });
        expectFailure(run('change-record', { refresh: true }), 'receipt-missing', REMEDY);
    });
    test('a missing record is record-missing and creates nothing', () => {
        receiptForHead();
        expectFailure(run('change-record', { refresh: true }), 'record-missing', 'run awm change new change-record to create it');
        expect(fs.existsSync(path.join(repo.root, 'docs'))).toBe(false);
    });
    test('an existing docs/changes without that slug is record-missing', () => {
        receiptForHead();
        run('other');
        expectFailure(run('change-record', { refresh: true }), 'record-missing', 'run awm change new change-record to create it');
    });
    test('two records with the same slug are record-ambiguous and neither is modified', () => {
        created();
        run('change-record', {}, { now });
        fs.copyFileSync(file(), path.join(recordsDir(), '2026-11-01-change-record.md'));
        const before = recordFiles().map((f) => fs.readFileSync(path.join(recordsDir(), f), 'utf8'));
        expectFailure(run('change-record', { refresh: true }), 'record-ambiguous');
        expect(recordFiles().map((f) => fs.readFileSync(path.join(recordsDir(), f), 'utf8'))).toEqual(before);
    });
    test('a broken record is record-invalid and untouched', () => {
        receiptForHead();
        fs.mkdirSync(recordsDir(), { recursive: true });
        fs.writeFileSync(file(), '---\n: : :\n---\n');
        repo.git('add', '-A'); repo.git('commit', '-q', '-m', 'docs(changes): broken');
        receiptForHead();
        expectFailure(run('change-record', { refresh: true }), 'record-invalid');
        expect(read()).toBe('---\n: : :\n---\n');
    });
    test('a record missing a derived key is record-invalid and untouched', () => {
        created();
        const broken = read().replace(/^semver: .*\n/m, '');
        fs.writeFileSync(file(), broken);
        repo.git('add', '-A'); repo.git('commit', '-q', '-m', 'docs(changes): broken');
        receiptForHead();
        expectFailure(run('change-record', { refresh: true }), 'record-invalid');
        expect(read()).toBe(broken);
    });
    test('R3.4 a refresh that would push the record over 64 KiB is record-too-large with a remedy, and the record is untouched', () => {
        created();
        repo.git('add', '-A'); repo.git('commit', '-q', '-m', 'docs(changes): record');
        const files = Object.fromEntries(Array.from({ length: 4000 }, (_, i) => [`vendor/package-${String(i).padStart(5, '0')}/index.js`, '1']));
        importCommits(repo, [{ message: 'feat(vendor): import vendored packages', files, date: '2026-10-17T10:30:00Z' }]);
        receiptForHead();
        const before = read();
        expectFailure(run('change-record', { refresh: true }), 'record-too-large', REMEDY_SPLIT);
        expect(read()).toBe(before);
    });
    test('a record already over 64 KiB on disk is record-invalid and untouched (it cannot be read for a rewrite)', () => {
        created();
        fs.writeFileSync(file(), `${read()}\n${'x'.repeat(70 * 1024)}\n`);
        repo.git('add', '-A'); repo.git('commit', '-q', '-m', 'docs(changes): huge');
        receiptForHead();
        const before = read();
        expectFailure(run('change-record', { refresh: true }), 'record-invalid');
        expect(read()).toBe(before);
    });
    test('a record that is not valid UTF-8 is record-invalid and untouched', () => {
        created();
        const bytes = Buffer.concat([fs.readFileSync(file()), Buffer.from([0xff, 0xfe, 0x0a])]);
        fs.writeFileSync(file(), bytes);
        repo.git('add', '-A'); repo.git('commit', '-q', '-m', 'docs(changes): bytes');
        receiptForHead();
        expectFailure(run('change-record', { refresh: true }), 'record-invalid');
        expect(fs.readFileSync(file()).equals(bytes)).toBe(true);
    });
    test('a record with a UTF-8 BOM is record-invalid and its bytes are untouched', () => {
        created();
        const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), fs.readFileSync(file())]);
        fs.writeFileSync(file(), bytes);
        repo.git('add', '-A'); repo.git('commit', '-q', '-m', 'docs(changes): bom');
        receiptForHead();
        expectFailure(run('change-record', { refresh: true }), 'record-invalid');
        expect(fs.readFileSync(file()).equals(bytes)).toBe(true);
    });
    test('a record without a BOM but with non-ASCII text still refreshes and keeps those bytes', () => {
        created();
        fs.writeFileSync(file(), fs.readFileSync(file(), 'utf8').split(PENDING_MARKER).join('Qué se probó ñandú \u{1F600}'));
        repo.git('add', '-A'); repo.git('commit', '-q', '-m', 'docs(changes): text');
        repo.commit({ 'cli/src/core/b.ts': '1' }, 'fix(core): b');
        receiptForHead();
        expect(run('change-record', { refresh: true }).code).toBe(0);
        expect(read()).toContain('Qué se probó ñandú \u{1F600}');
        expect(read().charCodeAt(0)).toBe('-'.charCodeAt(0));
    });
    test('a record larger than the record limit is record-invalid', () => {
        created();
        fs.appendFileSync(file(), 'x'.repeat(70 * 1024));
        repo.git('add', '-A'); repo.git('commit', '-q', '-m', 'docs(changes): big');
        receiptForHead();
        expectFailure(run('change-record', { refresh: true }), 'record-invalid');
    });
    test('a record whose derived keys are quoted is refreshed and still validates', () => {
        created();
        const quoted = read().replace(/^(type|semver) *:/gm, '"$1" :');
        fs.writeFileSync(file(), quoted.split(PENDING_MARKER).join('written by agent'));
        repo.git('add', '-A'); repo.git('commit', '-q', '-m', 'docs(changes): quoted');
        repo.commit({ 'cli/src/core/b.ts': '1' }, 'fix(core): b');
        receiptForHead();
        expect(run('change-record', { refresh: true }).code).toBe(0);
        expect(read()).not.toContain('"semver"');
        expect(validateRecordShape('2026-10-17-change-record.md', read(), { root: repo.root }).diagnostics).toEqual([]);
    });
    posixOnly('a record that is a symlink is refused and its target untouched', () => {
        receiptForHead();
        fs.mkdirSync(recordsDir(), { recursive: true });
        const outside = path.join(repo.home, 'real.md');
        fs.writeFileSync(outside, 'precious');
        fs.symlinkSync(outside, file());
        expectFailure(run('change-record', { refresh: true }), 'unsafe-path');
        expect(fs.readFileSync(outside, 'utf8')).toBe('precious');
    });
    test('a record that is a directory is record-invalid', () => {
        receiptForHead();
        fs.mkdirSync(file(), { recursive: true });
        expectFailure(run('change-record', { refresh: true }), 'record-invalid');
    });
    test('a failed write keeps the old content and leaves no temporary file', () => {
        const edited = recordCommitted();
        interceptFs('renameSync', (a) => baseIs(a[1], path.basename(file())), () => { throw Object.assign(new Error('nope'), { code: 'EPERM' }); });
        expectFailure(run('change-record', { refresh: true }), 'io-failed');
        jest.restoreAllMocks();
        expect(read()).toBe(edited);
        expect(recordFiles()).toEqual(['2026-10-17-change-record.md']);
    });
    test('refresh accepts --base', () => {
        recordCommitted();
        expect(run('change-record', { refresh: true, base: 'main' }).code).toBe(0);
    });
    test('a derived key spelled with a YAML escape is record-invalid and the bytes are untouched', () => {
        created();
        const bytes = Buffer.from(read().replace(/^type: .*$/m, '"t\\x79pe": fix'));
        expect(bytes.toString('utf8')).toContain('"t\\x79pe": fix');
        fs.writeFileSync(file(), bytes);
        repo.git('add', '-A'); repo.git('commit', '-q', '-m', 'docs(changes): escaped key');
        receiptForHead();
        expectFailure(run('change-record', { refresh: true }), 'record-invalid');
        expect(fs.readFileSync(file()).equals(bytes)).toBe(true);
    });
    describe('a record that changes between being read and being written', () => {
        /** Lets the real splice run, then edits the record as a concurrent editor would. */
        function editDuringRefresh(edit: () => void): void {
            const real = renderModule.refreshDerived;
            jest.spyOn(renderModule, 'refreshDerived').mockImplementation((...args) => { const out = real(...args); edit(); return out; });
        }
        const later = new Date(Date.now() + 60_000);
        test.each<[string, () => void]>([
            ['it grows', () => fs.appendFileSync(file(), 'edited meanwhile\n')],
            ['it keeps its size but is rewritten later', () => { const t = fs.readFileSync(file(), 'utf8'); fs.writeFileSync(file(), t.replace('written by agent', 'written by human')); fs.utimesSync(file(), later, later); }],
            ['only its modification time moves', () => fs.utimesSync(file(), later, later)],
        ])('%s: record-changed, and the editor\'s version is kept', (_name, edit) => {
            recordCommitted();
            editDuringRefresh(edit);
            expectFailure(run('change-record', { refresh: true }), 'record-changed');
            jest.restoreAllMocks();
            // The editor's version stands: the record still has the derived values of the commit it was written for.
            expect(frontmatter(read()).modules).toEqual(['cli/src']);
        });
        posixOnly('it is replaced by a symlink: record-changed, and the link target is untouched', () => {
            recordCommitted();
            const outside = path.join(repo.home, 'real.md');
            fs.writeFileSync(outside, 'precious');
            editDuringRefresh(() => { fs.rmSync(file()); fs.symlinkSync(outside, file()); });
            expectFailure(run('change-record', { refresh: true }), 'record-changed');
            jest.restoreAllMocks();
            expect(fs.readFileSync(outside, 'utf8')).toBe('precious');
            expect(fs.lstatSync(file()).isSymbolicLink()).toBe(true);
        });
        test('an untouched record is refreshed (the check is not always failing)', () => {
            recordCommitted();
            editDuringRefresh(() => undefined);
            expect(run('change-record', { refresh: true }).code).toBe(0);
        });
    });
    posixOnly('refresh keeps the file mode', () => {
        recordCommitted();
        fs.chmodSync(file(), 0o640);
        run('change-record', { refresh: true });
        expect(fs.statSync(file()).mode & 0o777).toBe(0o640);
    });
});

describe('registerChangeCommand', () => {
    freshRepo();
    function program(): Command {
        const p = new Command();
        p.exitOverride();
        registerChangeCommand(p, { now });
        return p;
    }
    let savedExit: typeof process.exitCode;
    let out: jest.SpyInstance; let err: jest.SpyInstance;
    beforeEach(() => {
        savedExit = process.exitCode;
        out = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
        err = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
        // The action reads process.cwd(); pointing it at the repository needs no chdir (a process cannot delete its own cwd on Windows).
        jest.spyOn(process, 'cwd').mockImplementation(() => repo.root);
    });
    afterEach(() => { process.exitCode = savedExit; });
    test('registers change new with its documented flags', () => {
        const change = program().commands.find((c) => c.name() === 'change');
        const sub = change?.commands.find((c) => c.name() === 'new');
        expect(sub?.options.map((o) => o.long).sort()).toEqual(['--base', '--issue', '--model', '--plan', '--refresh', '--session']);
        for (const name of ['new', 'validate']) {
            const base = change?.commands.find((c) => c.name() === name)?.options.find((o) => o.long === '--base');
            expect(base?.description).toBe('base branch (default: origin/HEAD, origin/main, origin/master, main, master)');
        }
    });
    test('the change command describes both of its subcommands', () => {
        expect(program().commands.find((c) => c.name() === 'change')?.description()).toBe('create and validate the Change Record of the current branch');
    });
    test('runs from the cwd, prints the created path and leaves the exit code alone', async () => {
        receiptForHead();
        await program().parseAsync(['node', 'awm', 'change', 'new', 'change-record', '--model', 'm1']);
        expect(out).toHaveBeenCalledWith('Created docs/changes/2026-10-17-change-record.md\n');
        expect(process.exitCode).toBe(savedExit);
        expect((frontmatter(read()).provenance as Record<string, string>).model).toBe('m1');
    });
    test('a failure writes the diagnostic to stderr and sets exit code 2', async () => {
        await program().parseAsync(['node', 'awm', 'change', 'new', 'change-record']);
        expect(err).toHaveBeenCalledWith(expect.stringContaining('receipt-missing: '));
        expect(process.exitCode).toBe(2);
    });
    test('--refresh reaches the command', async () => {
        receiptForHead();
        await program().parseAsync(['node', 'awm', 'change', 'new', 'change-record', '--refresh']);
        expect(err).toHaveBeenCalledWith(expect.stringContaining('record-missing: '));
    });
    test('a cwd that is not accessible is reported, not thrown', async () => {
        jest.spyOn(process, 'cwd').mockImplementation(() => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }); });
        await program().parseAsync(['node', 'awm', 'change', 'new', 'x']);
        expect(process.exitCode).toBe(2);
        expect(err).toHaveBeenCalledWith(expect.stringMatching(/^[a-z-]+: /));
    });
});

// S11 (design 6.4, PRO-01, PRO-02): after the seal the record describes the closed cycle, and nothing is run again.
describe('awm change new after the QA seal', () => {
    let cycle: SealedRepo;
    afterEach(() => { jest.restoreAllMocks(); cycle.cleanup(); });
    const make = (options: Parameters<typeof makeSealedRepo>[0] = {}): SealedRepo => (
        cycle = makeSealedRepo({ certified: true, negotiated: true, branch: 'feat/x', ...options }));
    const create = (opts: NewOpts = {}) => runChangeNew(cycle.root, 'feature', { base: 'main', ...opts }, { now });
    const recordRel = 'docs/changes/2026-10-17-feature.md';
    const record = () => fs.readFileSync(path.join(cycle.root, ...recordRel.split('/')), 'utf8');
    const meta = () => frontmatter(record()) as { verification: { commit: string }; modules: string[]; risks: string[] };
    const audit = () => `docs/awm/audit/${cycle.runId}.jsonl`;
    const notice = () => `AWM: the execution record ${audit()} was missing, empty or unavailable during this cycle.`;

    /** Every refusal of the closure names its next step. */
    const refusal = (result: CommandResult, code: string): void => {
        expect({ code: result.code, stdout: result.stdout }).toEqual({ code: 2, stdout: '' });
        expect(result.stderr).toMatch(new RegExp(`^${code}: .*\\n  remedy: .+\\n$`));
    };

    test('derives on the administrative commit, keeps the sealed receipt and launches nothing', () => {
        make();
        const launched = cycle.spawned();
        const { qa, audit: administrative, closure } = closeCycle(cycle);
        expect(closure).toMatchObject({ status: 'applied', phase: 'closed', level: 'certified', commit: qa, overall: 'pass', audit: audit(), warnings: [] });

        expect(create()).toMatchObject({ code: 0 });

        const derived = deriveFields(cycle.root, cycle.git('merge-base', 'main', 'HEAD'), administrative);
        expect(derived.ok && derived.fields.modules).toContain('docs/awm/audit');
        expect(meta().modules).toEqual(derived.ok && derived.fields.modules);
        expect(meta().verification.commit).toBe(qa);
        expect(meta().risks).not.toContain(notice());
        expect(cycle.spawned() - launched).toBe(0);
        expect(auditLines(cycle.root, cycle.runId).at(-1)).toMatchObject({ type: 'run.close', data: { decision: 'unknown' } });
    });

    test('waits for the closure and then for the complete record to be committed', () => {
        make();
        const early = create();
        refusal(early, 'cycle-not-closed');
        expect(early.stderr).toContain(`awm cycle finish --run ${cycle.runId} --phase close`);

        expect(cycleCli(cycle, 'finish', '--phase', 'close').status).toBe(0);
        cycle.git('add', '--', 'docs/plans/feature.md');
        cycle.git('commit', '-q', '--allow-empty', '-m', 'docs: marks');
        const uncommitted = create();
        refusal(uncommitted, 'cycle-not-deliverable');
        expect(uncommitted.stderr).toContain('audit-uncommitted');
        expect(uncommitted.stderr).toContain(audit());
        expect(fs.existsSync(path.join(cycle.root, 'docs', 'changes'))).toBe(false);
    });

    test('carries the single notice of a missing record, however often it resumes and refreshes', () => {
        make({ untrackedRecord: true });
        fs.rmSync(path.join(cycle.root, ...audit().split('/')));
        expect(cycleCli(cycle, 'finish', '--phase', 'retro').body).toMatchObject({ warnings: ['audit-missing'] });
        expect(cycleCli(cycle, 'finish', '--phase', 'retro').status).toBe(0);
        cycle.git('add', '--', 'docs/plans/feature.md');
        cycle.git('commit', '-q', '-m', 'docs: marks');
        const closure = cycleCli(cycle, 'finish', '--phase', 'close').body;
        expect(closure).toMatchObject({ status: 'applied', audit: null });

        expect(create()).toMatchObject({ code: 0, stderr: '' });
        expect(meta().risks.filter((risk) => risk === notice())).toHaveLength(1);
        expect(create({ refresh: true }).code).toBe(0);
        expect(meta().risks.filter((risk) => risk === notice())).toHaveLength(1);

        const narrative = record().split('\n').filter((entry) => !entry.includes('AWM: the execution record')).join('\n');
        expect(narrative).not.toBe(record());
        fs.writeFileSync(path.join(cycle.root, ...recordRel.split('/')), narrative);
        expect(create({ refresh: true }).code).toBe(0);
        expect(meta().risks.filter((risk) => risk === notice())).toHaveLength(1);
    });

    test('a limited cycle closes as not_certified and writes no record and no opt-out', () => {
        make({ certified: false });
        const { closure } = closeCycle(cycle);
        expect(closure).toMatchObject({ level: 'limited', overall: 'not_certified' });

        const refused = create();
        refusal(refused, 'not-certified');
        expect(fs.existsSync(path.join(cycle.root, 'docs', 'changes'))).toBe(false);
        expect(cycle.git('log', '--format=%B', 'main..HEAD')).not.toContain('Change-Record');
        expect(cycle.spawned()).toBe(0);
    });

    test.each([['closed', true], ['open', false]])('never falls back to a receipt for HEAD once history drops the sealed commit of a %s run', (_state, closed) => {
        make();
        if (closed) {
            closeCycle(cycle);
            cycle.git('reset', '-q', '--soft', 'main');
            cycle.git('commit', '-q', '-m', 'feat: squashed');
        } else cycle.git('commit', '-q', '--amend', '--allow-empty', '-m', 'feat: amended');

        const refused = create();

        refusal(refused, 'history-rewritten');
        expect(refused.stderr).toContain(closed ? 'awm cycle open' : `awm cycle reopen --run ${cycle.runId}`);
    });

    test('keeps the whole next step of a refusal, however many reasons it has', () => {
        make();
        closeCycle(cycle);
        cycle.git('reset', '-q', 'HEAD~1');
        cycle.put('src/app.ts', 'export const app = 2;\n');
        fs.rmSync(path.join(cycle.root, 'docs', 'guide.md'));

        const refused = create();

        refusal(refused, 'cycle-not-deliverable');
        const remedy = refused.stderr.split('\n')[1];
        expect(remedy.length).toBeGreaterThan(300);
        expect(remedy).not.toContain('…');
        expect(remedy).toContain(`git add -f -- ${audit()}`);
        expect(remedy.match(/take the change through QA again/g)).toHaveLength(2);
    });

    test('refuses a closed run whose record was never committed once history drops its commit', () => {
        make({ untrackedRecord: true });
        fs.appendFileSync(path.join(cycle.root, '.git', 'info', 'exclude'), 'docs/awm/audit/\n');
        for (const phase of ['docs', 'retro']) expect(cycleCli(cycle, 'finish', '--phase', phase).status).toBe(0);
        cycle.git('add', '--', 'docs/plans/feature.md');
        cycle.git('commit', '-q', '-m', 'docs: marks');
        expect(cycleCli(cycle, 'finish', '--phase', 'close').status).toBe(0);
        cycle.git('reset', '-q', '--soft', 'main');
        cycle.git('commit', '-q', '-m', 'feat: squashed');

        const refused = create();

        refusal(refused, 'history-rewritten');
        expect(refused.stderr).toContain('awm cycle open');
        expect(refused.stderr).toContain(`.awm/evidence/cycles/${cycle.runId}`);
        // Another branch is not held by it.
        cycle.git('checkout', '-q', '-b', 'feat/other');
        expect(create().stderr).toMatch(/^receipt-missing:/);
        cycle.git('checkout', '-q', 'feat/x');
        // The run was dropped on purpose: with its local state gone nothing holds the branch.
        fs.rmSync(path.join(cycle.root, '.awm', 'evidence', 'cycles', cycle.runId), { recursive: true });
        expect(create().stderr).toMatch(/^receipt-missing:/);
    });

    test('a later branch is not held by a cycle that was already merged by squash', () => {
        make();
        closeCycle(cycle);
        cycle.git('checkout', '-q', 'main');
        cycle.git('merge', '-q', '--squash', 'feat/x');
        cycle.git('commit', '-q', '-m', 'feat: delivered');
        cycle.git('checkout', '-q', '-B', 'feat/x');
        cycle.put('src/next.ts', 'export const next = 1;\n');
        cycle.git('add', '--', 'src/next.ts');
        cycle.git('commit', '-q', '-m', 'feat: next');

        // No cycle governs this branch: the historic rules apply.
        expect(create().stderr).toMatch(/^receipt-missing: no valid sensor receipt for HEAD/);
    });

    test('never falls back to a receipt for HEAD while the seal of the branch is lost or missing', () => {
        make();
        closeCycle(cycle);
        fs.rmSync(path.join(cycle.root, '.awm', 'evidence', 'cycles', cycle.runId, 'approval.json'));
        const lost = create();
        refusal(lost, 'seal-lost');
        expect(lost.stderr).not.toContain('sensors run');
    });

    test('never falls back to a receipt for HEAD while the run of the branch is not sealed', () => {
        cycle = makeNativeRepo({ negotiated: true, branch: 'feat/x' }) as unknown as SealedRepo;
        fs.writeFileSync(path.join(cycle.root, 'a.txt'), 'a\n');
        cycle.git('add', '-A');
        cycle.git('commit', '-q', '-m', 'feat: a');

        const refused = create();

        refusal(refused, 'cycle-not-sealed');
        expect(refused.stderr).toContain(`awm cycle seal --run ${cycle.runId}`);
    });

    describe('a base branch that moved on under the branch of the cycle', () => {
        const commit = (file: string, message: string): void => {
            fs.mkdirSync(path.dirname(path.join(cycle.root, file)), { recursive: true });
            fs.writeFileSync(path.join(cycle.root, file), `${message}\n`);
            cycle.git('add', '--', file);
            cycle.git('commit', '-q', '-m', message);
        };
        const advanceMain = (): void => {
            const branch = cycle.git('branch', '--show-current');
            cycle.git('checkout', '-q', 'main');
            commit('src/upstream.ts', 'feat: upstream');
            cycle.git('checkout', '-q', branch);
        };
        const bring = { merge: () => cycle.git('merge', '-q', '--no-edit', 'main'), rebase: () => cycle.git('rebase', '-q', 'main') };
        const openRunOnBranch = (ownCommitFirst: boolean): void => {
            cycle = makeNativeRepo({
                negotiated: true, branch: 'feat/x',
                beforeOpen: (repo) => {
                    if (!ownCommitFirst) return;
                    fs.writeFileSync(path.join(repo.root, 'first.txt'), 'first\n');
                    repo.git('add', '--', 'first.txt');
                    repo.git('commit', '-q', '-m', 'feat: first');
                },
            }) as unknown as SealedRepo;
            commit('a.txt', 'feat: a');
            cycle.git('add', '-A');
            cycle.git('commit', '-q', '--allow-empty', '-m', 'chore: rest');
        };

        test.each([
            ['merge', 'at branch creation', false], ['rebase', 'at branch creation', false],
            ['merge', 'after a commit of the branch', true], ['rebase', 'after a commit of the branch', true],
        ] as const)('keeps holding the unsealed run after a %s of it (opened %s)', (how, _when, ownCommitFirst) => {
            openRunOnBranch(ownCommitFirst);
            advanceMain();
            bring[how]();

            const refused = create();

            refusal(refused, 'cycle-not-sealed');
            expect(refused.stderr).toContain(cycle.runId);
        });

        test.each([['merge', true], ['rebase', true], ['merge', false]] as const)('keeps holding a lost seal after a %s (closed: %s)', (how, closed) => {
            make();
            if (closed) closeCycle(cycle);
            fs.rmSync(path.join(cycle.root, '.awm', 'evidence', 'cycles', cycle.runId, 'approval.json'));
            cycle.git('add', '-A');
            cycle.git('commit', '-q', '--allow-empty', '-m', 'chore: rest');
            advanceMain();
            bring[how]();

            const refused = create();

            refusal(refused, 'seal-lost');
            // A closed run is not reopened.
            expect(refused.stderr).toContain(closed ? 'awm cycle open' : `awm cycle reopen --run ${cycle.runId}`);
            expect(refused.stderr.includes('cycle reopen')).toBe(!closed);
        });

        /** Design 4: opened on main, main moves on, and only then is the branch of the work cut from the new tip and bound. */
        const bindBranchCutLater = (linked: boolean): void => {
            const repo = makeNativeRepo({
                negotiated: true,
                beforeBind: (before) => {
                    fs.writeFileSync(path.join(before.root, 'later.txt'), 'later\n');
                    before.git('add', '--', 'later.txt');
                    before.git('commit', '-q', '-m', 'feat: later');
                    if (linked) return before.worktree('feat/y');
                    before.git('checkout', '-q', '-b', 'feat/y');
                },
            });
            // Everything below happens in the bound checkout.
            cycle = { ...repo, root: repo.bound, git: (...args: string[]) => repo.git('-C', repo.bound, ...args) } as unknown as SealedRepo;
            commit('a.txt', 'feat: a');
            cycle.git('add', '-A');
            cycle.git('commit', '-q', '--allow-empty', '-m', 'chore: rest');
        };

        test.each([
            ['its own checkout', false, undefined], ['its own checkout', false, 'merge'], ['its own checkout', false, 'rebase'],
            ['a linked worktree', true, undefined], ['a linked worktree', true, 'merge'], ['a linked worktree', true, 'rebase'],
        ] as const)('holds the unsealed run bound in %s to a branch cut after main moved (linked: %s, then: %s)', (_where, linked, how) => {
            bindBranchCutLater(linked);
            if (how !== undefined) {
                // In a linked worktree main stays checked out in the first one.
                if (linked) {
                    const main = path.dirname(path.resolve(cycle.root, cycle.git('rev-parse', '--git-common-dir')));
                    fs.writeFileSync(path.join(main, 'upstream.txt'), 'upstream\n');
                    cycle.git('-C', main, 'add', '--', 'upstream.txt');
                    cycle.git('-C', main, 'commit', '-q', '-m', 'feat: upstream');
                } else advanceMain();
                bring[how]();
            }

            const refused = create();

            refusal(refused, 'cycle-not-sealed');
            expect(refused.stderr).toContain(cycle.runId);
        });

        // Bound at a commit of main: a branch cut from main afterwards cannot be told apart from the branch of the work.
        test('holds every branch that descends from the commit the run was bound at, a recreated one too', () => {
            bindBranchCutLater(false);
            advanceMain();

            cycle.git('checkout', '-q', '-b', 'feat/other', 'main');
            commit('other.txt', 'feat: other');
            refusal(create(), 'cycle-not-sealed');

            cycle.git('branch', '-q', '-D', 'feat/y');
            cycle.git('checkout', '-q', '-b', 'feat/y', 'main');
            commit('again.txt', 'feat: again');
            refusal(create(), 'cycle-not-sealed');
        });

        test('does not hold another branch, nor a new branch that reuses the name', () => {
            // Bound at a commit only the branch of the cycle has: main never descends from it.
            openRunOnBranch(true);
            advanceMain();

            cycle.git('checkout', '-q', '-b', 'feat/other', 'main');
            commit('other.txt', 'feat: other');
            expect(create().stderr).toMatch(/^receipt-missing:/);

            cycle.git('branch', '-q', '-D', 'feat/x');
            cycle.git('checkout', '-q', '-b', 'feat/x', 'main');
            commit('again.txt', 'feat: again');
            expect(create().stderr).toMatch(/^receipt-missing:/);
        });
    });

    describe('a branch cut after bind', () => {
        const commit = (root: string, file: string): void => {
            fs.writeFileSync(path.join(root, file), `${file}\n`);
            cycle.git('-C', root, 'add', '-A');
            cycle.git('-C', root, 'commit', '-q', '-m', `feat: ${file}`);
        };
        const bound = (options: Parameters<typeof makeNativeRepo>[0] = {}): NativeRepo => {
            const repo = makeNativeRepo({ negotiated: true, ...options });
            cycle = repo as unknown as SealedRepo;
            return repo;
        };
        const held = (result: CommandResult): void => {
            refusal(result, 'cycle-not-sealed');
            expect(result.stderr).toContain(cycle.runId);
        };

        test('from main, where the run was opened and bound, is not certified without the seal', () => {
            bound();
            cycle.git('checkout', '-q', '-b', 'feat/y');
            commit(cycle.root, 'work.txt');

            held(create());
            const verdict = runChangeValidate(cycle.root, undefined, { base: 'main', json: true });
            expect(verdict.code).toBe(2);
            expect(verdict.stdout).toContain('cycle-not-sealed');
        });

        test('stacked on the branch of the run is held, and so is a detached HEAD there', () => {
            bound({ branch: 'feat/x', beforeOpen: (repo) => { repo.commit({ 'first.txt': 'first\n' }, 'feat: first'); } });
            cycle.git('checkout', '-q', '-b', 'feat/stacked');
            commit(cycle.root, 'work.txt');
            held(create());

            cycle.git('checkout', '-q', '--detach');
            held(create());
        });

        test('in a repository with no detectable default branch is held all the same', () => {
            bound({ beforeOpen: (repo) => { repo.git('branch', '-m', 'main', 'trunk'); } });
            cycle.git('checkout', '-q', '-b', 'feat/y');
            commit(cycle.root, 'work.txt');

            expect(create({ base: undefined }).stderr).toMatch(/^base-unresolved:/);
            held(create({ base: 'trunk' }));
        });

        test('that carries the work of a run bound in a linked worktree is held in every checkout, others are not', () => {
            const repo = bound({ linked: true });
            commit(repo.bound, 'work.txt');

            cycle.git('checkout', '-q', '-b', 'feat/unrelated');
            commit(cycle.root, 'other.txt');
            expect(create().stderr).toMatch(/^receipt-missing:/);

            cycle.git('checkout', '-q', '-b', 'feat/copy', 'feature');
            held(create());

            // The worktree goes away: its branch, checked out here, still carries the work.
            cycle.git('worktree', 'remove', '--force', repo.bound);
            cycle.git('checkout', '-q', 'feature');
            held(create());
        });
    });

    test('a seal taken in another checkout does not govern the delivery of this one', () => {
        make();
        const base = cycle.git('merge-base', 'main', 'HEAD');
        const head = cycle.git('rev-parse', 'HEAD');
        expect(branchCycle(cycle.root, base, head)).toMatchObject({ kind: 'sealed', runId: cycle.runId });
        const file = path.join(cycle.root, '.awm', 'evidence', 'cycles', cycle.runId, 'approval.json');
        const { digest: _digest, ...body } = { ...JSON.parse(fs.readFileSync(file, 'utf8')) as Approval, rootDigest: `sha256:${'0'.repeat(64)}` };
        fs.writeFileSync(file, `${JSON.stringify({ ...body, digest: approvalDigest(body as Omit<Approval, 'digest'>) })}\n`);

        expect(branchCycle(cycle.root, base, head).kind).not.toBe('sealed');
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
