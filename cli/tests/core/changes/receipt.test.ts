// Only the sensor execution is faked; shouldRun stays real so the selection-parity test checks the production rule.
jest.mock('../../../src/commands/sensors/run', () => ({
    runSensors: jest.fn(), findManifestDir: jest.fn(),
    shouldRun: jest.requireActual('../../../src/commands/sensors/run').shouldRun,
}));

import fs from 'fs';
import crypto from 'crypto';
import os from 'os';
import path from 'path';
import childProcess, { execFileSync } from 'child_process';
import { Command } from 'commander';
import { cloneRepo, makeHiddenSubmodule, makeRepo, posixOnly, spyOnGit, type TestRepo } from './helpers';
import { diskDivergence } from '../../../src/core/changes/disk';
import { buildReceipt, captureReceiptPrecondition, computeReceiptDigest, finalizeReceipt, finalizeRunReceipt, isFullSelection, isRootManifest, readReceipt, sensorPairs, writeReceipt, type SensorReceipt, type SensorReceiptV2 } from '../../../src/core/changes/receipt';
import { runChangeNew, runChangeValidate } from '../../../src/commands/change';
import { PENDING_MARKER } from '../../../src/core/changes/types';
import { appendRunEvents, bindRun, closeRun, openRun } from '../../../src/core/audit/binding';
import { sealCycle } from '../../../src/core/evidence/approval';
import { accreditReviews, installRegistry, makeNativeRepo, runCli, type NativeRepo } from '../../helpers/native-fixture';
import { check, openOptions } from '../../helpers/audit-fixture';
import { registerSensorsCommand } from '../../../src/commands/sensors/index';
import { runSensors, findManifestDir, shouldRun } from '../../../src/commands/sensors/run';
import { resolveSensorProject } from '../../../src/commands/sensors/project';
import { exitCodeForVerdict } from '../../../src/commands/sensors/verdict';
import { programName } from '../../helpers/program-name';

const ENV_KEYS = ['HOME', 'AWM_HOME', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_GLOBAL'];
const ORIGINAL = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
// The real checkout must stay untouched. Receipts are written under the git TOPLEVEL of the cwd (not the cwd itself),
// so both that runs directory and the cwd-relative one are watched. Outside a git repository only the latter exists.
const checkoutToplevel = (): string | null => {
    try {
        return path.resolve(execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: process.cwd(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } }).trim());
    } catch { return null; }
};
const TOPLEVEL = checkoutToplevel();
const WATCHED_RUNS = [...new Set([path.resolve('.awm', 'sensors', 'runs'), ...(TOPLEVEL === null ? [] : [path.join(TOPLEVEL, '.awm', 'sensors', 'runs')])])];
const listRuns = (): Record<string, string[] | null> => Object.fromEntries(WATCHED_RUNS.map((d) => [d, fs.existsSync(d) ? fs.readdirSync(d).sort() : null]));
const RUNS_BEFORE = listRuns();
let repo: TestRepo;
let root: string; let home: string;
// Child git processes get an explicit identity and config isolation; the shared makeRepo already points HOME and AWM_HOME at a throwaway home.
const gitEnv = () => ({ ...process.env, HOME: home, GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig'), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_NOSYSTEM: '1' });
const g = (...args: string[]) => repo.git(...args);

// One template repository for the whole file (it also holds HOME and AWM_HOME on a throwaway home); every test gets a copy (no git).
let template: TestRepo;
beforeAll(() => {
    template = makeRepo();
    // makeRepo's own .gitignore ignores `.awm/`; these tests need a repository that does NOT (R2.2b), so the first commit is replaced.
    template.commit({ '.gitignore': 'node_modules\n', 'a.txt': 'a' }, 'feat: a');
});
const useRepo = (from: TestRepo): void => { repo = cloneRepo(from); root = repo.root; home = repo.home; };
beforeEach(() => useRepo(template));
afterEach(() => repo.cleanup());

afterAll(() => {
    template.cleanup(); // restores HOME, AWM_HOME and the git config variables
    for (const k of ENV_KEYS) expect(process.env[k]).toBe(ORIGINAL[k]);
    expect(listRuns()).toEqual(RUNS_BEFORE);
});

// `manifestPath` is the manifest the run reports (SensorAuthority): the repository root's, by default.
const output = {
    overall: 'pass' as const,
    sensors: [{ name: 'lint', status: 'pass' as const, errors: [] }, { name: 'a-typecheck', status: 'pass' as const, errors: [] }],
    get manifestPath() { return path.join(root, '.awm', 'sensors.json'); },
};
const runsFile = (head: string) => path.join(root, '.awm', 'sensors', 'runs', `${head}.json`);
const listTree = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name === '.git' ? [] : e.isDirectory() ? [e.name + '/', ...listTree(path.join(dir, e.name)).map((c) => `${e.name}/${c}`)] : [e.name]));
const writeValid = () => {
    const head = g('rev-parse', 'HEAD');
    writeReceipt(root, buildReceipt({ commit: head, ranAt: '2026-10-17T10:00:00.000Z', cliVersion: '9.20.0', output: output as never }));
    return head;
};
/** Rewrites the on-disk receipt with `mutate` applied, keeping (or not) the old digest. */
const mutateFile = (head: string, mutate: (r: Record<string, unknown>) => void, redigest = false) => {
    const parsed = JSON.parse(fs.readFileSync(runsFile(head), 'utf8'));
    mutate(parsed);
    if (redigest) {
        const { digest: _d, ...body } = parsed;
        // computeReceiptDigest refuses a body with non-object sensors; such a fixture keeps its old digest (the shape check rejects it first).
        try { parsed.digest = computeReceiptDigest(body); } catch { /* keep the old digest */ }
    }
    fs.writeFileSync(runsFile(head), JSON.stringify(parsed));
};

describe('receipt', () => {
    test('isolation: HOME and AWM_HOME point at a throwaway directory, never the real ones', () => {
        expect(process.env.HOME).toBe(home);
        expect(process.env.HOME).not.toBe(ORIGINAL.HOME);
        expect(process.env.AWM_HOME).toBe(path.join(home, '.awm'));
        expect(process.env.AWM_HOME).not.toBe(ORIGINAL.AWM_HOME);
        expect(process.env.GIT_CONFIG_GLOBAL).toBe(path.join(home, 'gitconfig'));
        expect(fs.readFileSync(path.join(home, 'gitconfig'), 'utf8')).toBe('');
    });
    test('R2.1 full selection on a clean tree writes a 0600 receipt keyed by HEAD', () => {
        const pre = captureReceiptPrecondition(root);
        expect(pre.eligible).toBe(true);
        const note = finalizeReceipt(pre, output as never, { now: () => new Date('2026-10-17T10:00:00.000Z'), version: () => '9.20.0' });
        expect(note).toBe('');
        const head = g('rev-parse', 'HEAD');
        const file = path.join(root, '.awm', 'sensors', 'runs', `${head}.json`);
        expect(fs.existsSync(file)).toBe(true);
        if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
        const read = readReceipt(root, head);
        expect(read.ok && read.receipt.sensors).toEqual({ 'a-typecheck': 'pass', lint: 'pass' });
        expect(read.ok && Object.keys(read.receipt.sensors)).toEqual(['a-typecheck', 'lint']);
    });
    test('R2.3 the receipt carries schema, commit, ranAt, cliVersion and overall from the run', () => {
        const head = g('rev-parse', 'HEAD');
        const r = buildReceipt({ commit: head, ranAt: '2026-10-17T10:00:00.000Z', cliVersion: '9.20.0', output: { overall: 'fail', sensors: [{ name: 'lint', status: 'fail', errors: [] }] } as never });
        expect(r).toMatchObject({ schema: 1, commit: head, ranAt: '2026-10-17T10:00:00.000Z', cliVersion: '9.20.0', overall: 'fail', sensors: { lint: 'fail' } });
    });
    posixOnly('R2.1 a receipt replacing an existing 0666 file ends with mode 0600', () => {
        const head = g('rev-parse', 'HEAD');
        fs.mkdirSync(path.dirname(runsFile(head)), { recursive: true });
        fs.writeFileSync(runsFile(head), 'stale');
        fs.chmodSync(runsFile(head), 0o666);
        const pre = captureReceiptPrecondition(root);
        expect(finalizeReceipt(pre, output as never)).toBe('');
        expect(fs.statSync(runsFile(head)).mode & 0o777).toBe(0o600);
        expect(readReceipt(root, head).ok).toBe(true);
    });
    posixOnly('R2.1 writeReceipt forces mode 0600 on an existing file', () => {
        const head = writeValid();
        fs.chmodSync(runsFile(head), 0o644);
        writeValid();
        expect(fs.statSync(runsFile(head)).mode & 0o777).toBe(0o600);
    });
    posixOnly('R2.1 the receipt directory is 0700', () => {
        writeValid();
        expect(fs.statSync(path.join(root, '.awm', 'sensors', 'runs')).mode & 0o777).toBe(0o700);
    });
    const hidden = {
        'a real sparse checkout': () => {
            repo.commit({ 'kept/k.txt': 'k', 'left-out/out.txt': 'o' }, 'feat: tree');
            g('sparse-checkout', 'init', '--cone');
            g('sparse-checkout', 'set', 'kept');
            expect(fs.existsSync(path.join(root, 'left-out', 'out.txt'))).toBe(false);
        },
        'a file removed behind skip-worktree': () => { g('update-index', '--skip-worktree', 'a.txt'); fs.rmSync(path.join(root, 'a.txt')); },
        'an edit behind skip-worktree': () => { g('update-index', '--skip-worktree', 'a.txt'); fs.writeFileSync(path.join(root, 'a.txt'), 'b'); },
        'an edit behind assume-unchanged': () => { g('update-index', '--assume-unchanged', 'a.txt'); fs.writeFileSync(path.join(root, 'a.txt'), 'b'); },
    };
    // Parity with the released CLI: with no protocol, the receipt follows what Git reports as clean.
    test.each(Object.keys(hidden) as Array<keyof typeof hidden>)('without the quality protocol, %s still gets its receipt', (name) => {
        hidden[name]();
        const pre = captureReceiptPrecondition(root);

        expect(finalizeReceipt(pre, output as never)).toBe('');
        expect(readReceipt(root, g('rev-parse', 'HEAD')).ok).toBe(true);
    });
    test('without the quality protocol, change new works on a sparse checkout', () => {
        g('checkout', '-q', '-b', 'feat/x');
        hidden['a real sparse checkout']();

        expect(finalizeReceipt(captureReceiptPrecondition(root), output as never)).toBe('');
        expect(runChangeNew(root, 'rec', {}, { now: () => new Date('2026-10-17T12:00:00.000Z') })).toMatchObject({ code: 0 });
    });
    describe('where the quality protocol applies', () => {
        beforeEach(() => { installRegistry(repo); });
        // The home is shared by every copy of the template repository.
        afterEach(() => {
            for (const name of ['registries.json', 'registries']) fs.rmSync(path.join(process.env.AWM_HOME!, name), { recursive: true, force: true });
        });

        test.each(Object.keys(hidden) as Array<keyof typeof hidden>)('%s gets no receipt, before the run or during it', (name) => {
            if (name === 'a real sparse checkout') repo.commit({ 'left-out/out.txt': 'o' }, 'feat: tree');
            const before = captureReceiptPrecondition(root);
            expect(before.eligible).toBe(true);
            hidden[name]();

            expect(g('status', '--porcelain', '--untracked-files=no')).toBe('');
            expect(captureReceiptPrecondition(root)).toMatchObject({ eligible: false, reason: expect.stringContaining('told not to check') });
            expect(finalizeReceipt({ ...before, commit: g('rev-parse', 'HEAD') } as typeof before, output as never)).toContain('told not to check');
            expect(readReceipt(root, g('rev-parse', 'HEAD')).ok).toBe(false);
        });
        test('the refusal tells files that differ from files that are not there, and what to do with each', () => {
            repo.commit({ 'kept/k.txt': 'k', 'left-out/out.txt': 'o' }, 'feat: tree');
            g('sparse-checkout', 'init', '--cone');
            g('sparse-checkout', 'set', 'kept');
            // Git drops skip-worktree from a present file in a sparse checkout: the other flag hides the edit here.
            g('update-index', '--assume-unchanged', 'a.txt');
            fs.writeFileSync(path.join(root, 'a.txt'), 'b');

            const note = finalizeReceipt(captureReceiptPrecondition(root), output as never);

            expect(note).toMatch(/differ from HEAD: a\.txt \(.*--no-skip-worktree.*\)\..*not on disk: left-out\/out\.txt \(.*git sparse-checkout disable.*\)\./);
            expect(note.slice(0, -1)).not.toContain('\n');
            g('sparse-checkout', 'disable');
            g('update-index', '--no-assume-unchanged', 'a.txt');
            g('checkout', '--', 'a.txt');
            expect(captureReceiptPrecondition(root).eligible).toBe(true);
        });
        test('a long list of hidden files is named in part and counted', () => {
            const files = Object.fromEntries(Array.from({ length: 8 }, (_unused, index) => [`many/f${index}.txt`, 'x']));
            repo.commit(files, 'feat: many');
            for (const file of Object.keys(files)) { g('update-index', '--skip-worktree', file); fs.rmSync(path.join(root, file)); }

            expect(captureReceiptPrecondition(root)).toMatchObject({ reason: expect.stringContaining('many/f4.txt and 3 more (') });
        });
        test.each(['sha1', 'sha256'])('a flagged file that holds its blob with CRLF line ends is faithful (%s objects)', (format) => {
            const other = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-fmt-'));
            try {
                const git = (...args: string[]) => execFileSync('git', args, { cwd: other, env: gitEnv(), encoding: 'utf8' });
                git('init', '-q', `--object-format=${format}`);
                fs.writeFileSync(path.join(other, 'a.txt'), 'one\ntwo\n');
                git('add', 'a.txt');
                git('commit', '-q', '-m', 'a');
                git('update-index', '--skip-worktree', 'a.txt');
                fs.writeFileSync(path.join(other, 'a.txt'), 'one\r\ntwo\r\n');
                expect(captureReceiptPrecondition(other).eligible).toBe(true);

                fs.writeFileSync(path.join(other, 'a.txt'), 'one\r\nthree\r\n');

                expect(captureReceiptPrecondition(other)).toMatchObject({ eligible: false, reason: expect.stringContaining('told not to check') });
            } finally {
                fs.rmSync(other, { recursive: true, force: true });
            }
        });
        test('a checkout with no index flag is not listed tree by tree', () => {
            const spy = spyOnGit();
            try {
                expect(captureReceiptPrecondition(root).eligible).toBe(true);
                expect(spy.calls.filter((args) => args.includes('ls-tree'))).toEqual([]);
            } finally { spy.restore(); }
        });
        test('a listing Git cannot give is named as such, not as a hidden change', () => {
            g('update-index', '--skip-worktree', 'a.txt');
            const spy = spyOnGit((args) => { if (args.includes('ls-tree')) throw Object.assign(new Error('spawn'), { code: 'ENOBUFS' }); });
            try {
                const pre = captureReceiptPrecondition(root);
                expect(pre).toMatchObject({ eligible: false, reason: expect.stringContaining('could not compare the disk with HEAD') });
                expect(pre).toMatchObject({ reason: expect.stringContaining('ENOBUFS') });
            } finally { spy.restore(); }
        });
        test('an index flag over a file that still holds the commit does not withhold the receipt', () => {
            g('update-index', '--skip-worktree', 'a.txt');
            expect(captureReceiptPrecondition(root).eligible).toBe(true);
        });
    });
    test('a tree whose listing exceeds 16 MiB is still compared', () => {
        const blob = g('rev-parse', 'HEAD:a.txt');
        const entries = Array.from({ length: 80_000 }, (_unused, index) => `100644 ${blob}\td/${'x'.repeat(200)}${index}\n`).join('');
        repo.gitInput(entries, 'update-index', '--add', '--index-info');
        g('commit', '-q', '-m', 'chore: many');
        g('update-index', '--skip-worktree', 'a.txt');

        expect(diskDivergence(root, g('rev-parse', 'HEAD'), { flaggedOnly: true })).toEqual({ changed: [], absent: [] });
    });
    describe('R2.2b receipt hygiene: a receipt can never be committed by git add -A', () => {
        const ignoreFile = () => path.join(root, '.awm', 'sensors', 'runs', '.gitignore');
        const stagedAfterAddAll = () => { g('add', '-A'); return g('diff', '--cached', '--name-only'); };
        test('a repository that does not ignore .awm stages nothing under the runs directory', () => {
            expect(g('ls-files', '--others', '--exclude-standard')).toBe('');
            expect(finalizeReceipt(captureReceiptPrecondition(root), output as never)).toBe('');
            expect(stagedAfterAddAll()).toBe('');
            // ... and the receipt is still there, untracked and ignored.
            const head = g('rev-parse', 'HEAD');
            expect(readReceipt(root, head).ok).toBe(true);
            expect(g('check-ignore', `.awm/sensors/runs/${head}.json`)).toBe(`.awm/sensors/runs/${head}.json`);
        });
        test('the runs directory gets .gitignore containing exactly `*`', () => {
            writeValid();
            expect(fs.readFileSync(ignoreFile(), 'utf8')).toBe('*\n');
        });
        test('writing again is idempotent and keeps the .gitignore (same inode and content)', () => {
            writeValid();
            const before = fs.statSync(ignoreFile());
            writeValid();
            expect(fs.readFileSync(ignoreFile(), 'utf8')).toBe('*\n');
            expect(fs.statSync(ignoreFile()).ino).toBe(before.ino);
        });
        test('a .gitignore with other content is replaced by `*`', () => {
            fs.mkdirSync(path.dirname(ignoreFile()), { recursive: true });
            fs.writeFileSync(ignoreFile(), '!*\n');
            writeValid();
            expect(fs.readFileSync(ignoreFile(), 'utf8')).toBe('*\n');
        });
        posixOnly('a symlinked .gitignore is refused and its target left alone, with no receipt written', () => {
            const target = path.join(root, 'elsewhere.txt');
            fs.writeFileSync(target, 'keep');
            fs.mkdirSync(path.dirname(ignoreFile()), { recursive: true });
            fs.symlinkSync(target, ignoreFile());
            expect(() => writeValid()).toThrow(/symlink/);
            expect(fs.readFileSync(target, 'utf8')).toBe('keep');
            expect(fs.readdirSync(path.dirname(ignoreFile()))).toEqual(['.gitignore']);
        });
        test('the dirty-tree logic is unchanged: the runs directory and its .gitignore never make the tree dirty', () => {
            writeValid();
            expect(captureReceiptPrecondition(root).eligible).toBe(true);
            g('add', '-f', '.awm/sensors/runs/.gitignore');
            g('commit', '-q', '-m', 'chore: force-add the ignore file');
            fs.writeFileSync(ignoreFile(), 'edited\n');
            expect(captureReceiptPrecondition(root).eligible).toBe(true);
        });
    });
    test('R2.1 selection rules', () => {
        expect(isFullSelection({})).toBe(true);
        expect(isFullSelection({ all: true })).toBe(true);
        expect(isFullSelection({ fast: true, slow: true })).toBe(true);
        expect(isFullSelection({ fast: true })).toBe(false);
        expect(isFullSelection({ slow: true })).toBe(false);
        expect(isFullSelection({ all: true, changed: true })).toBe(false);
    });
    test('R2.1 isFullSelection agrees with shouldRun for every combination of fast, slow, all and changed', () => {
        const values = [undefined, false, true];
        let combinations = 0;
        for (const fast of values) for (const slow of values) for (const all of values) for (const changed of values) {
            const opts = { fast, slow, all, changed };
            // shouldRun does not model `changed` (it only scopes files), but a --changed run is never a full selection.
            const expected = shouldRun(true, opts as never) && shouldRun(false, opts as never) && !changed;
            expect({ opts, full: isFullSelection(opts) }).toEqual({ opts, full: expected });
            combinations++;
        }
        expect(combinations).toBe(81);
    });
    test('R2.1 changed alone is a partial selection', () => {
        expect(isFullSelection({ changed: true })).toBe(false);
    });
    test('R2.1 all wins over fast or slow', () => {
        expect(isFullSelection({ all: true, fast: true })).toBe(true);
    });
    test('R2.2 a non-object selection is not a full selection', () => {
        expect(isFullSelection(undefined as never)).toBe(false);
        expect(isFullSelection(null as never)).toBe(false);
    });
    test('R2.2 an untracked file yields no receipt and a reason', () => {
        fs.writeFileSync(path.join(root, 'b.txt'), 'b');
        const pre = captureReceiptPrecondition(root);
        expect(pre.eligible).toBe(false);
        const note = finalizeReceipt(pre, output as never);
        expect(note).toMatch(/no sensor receipt written: .*uncommitted/);
        expect(note.endsWith('\n')).toBe(true);
        expect(fs.existsSync(path.join(root, '.awm', 'sensors', 'runs'))).toBe(false);
    });
    test('R2.2 a modified tracked file makes the tree dirty', () => {
        fs.writeFileSync(path.join(root, 'a.txt'), 'changed');
        expect(captureReceiptPrecondition(root).eligible).toBe(false);
    });
    test('R2.2 a staged change makes the tree dirty', () => {
        fs.writeFileSync(path.join(root, 'a.txt'), 'staged'); g('add', 'a.txt');
        expect(captureReceiptPrecondition(root).eligible).toBe(false);
    });
    test('R2.1 a modified tracked .awm/sensors.json makes the tree dirty', () => {
        fs.mkdirSync(path.join(root, '.awm'), { recursive: true });
        fs.writeFileSync(path.join(root, '.awm', 'sensors.json'), '{}');
        g('add', '.'); g('commit', '-q', '-m', 'chore: sensors');
        expect(captureReceiptPrecondition(root).eligible).toBe(true);
        fs.writeFileSync(path.join(root, '.awm', 'sensors.json'), '{"edited":true}');
        expect(captureReceiptPrecondition(root).eligible).toBe(false);
    });
    test('R2.1 a modified tracked .awm/profile.json makes the tree dirty', () => {
        fs.mkdirSync(path.join(root, '.awm'), { recursive: true });
        fs.writeFileSync(path.join(root, '.awm', 'profile.json'), '{}');
        g('add', '.'); g('commit', '-q', '-m', 'chore: profile');
        fs.writeFileSync(path.join(root, '.awm', 'profile.json'), '{"edited":true}');
        expect(captureReceiptPrecondition(root).eligible).toBe(false);
    });
    test('R2.1 an untracked file elsewhere under .awm/ makes the tree dirty', () => {
        fs.mkdirSync(path.join(root, '.awm'), { recursive: true });
        fs.writeFileSync(path.join(root, '.awm', 'scratch.txt'), 'x');
        expect(captureReceiptPrecondition(root).eligible).toBe(false);
    });
    test.each([
        ['.awm/sensors/runs/x.json'], ['.awm/journal/entry.json'], ['.awm/ledger/l.jsonl'], ['.awm/evidence/e.txt'], ['.awm/track.json'],
    ])('R2.1 an untracked %s does not make the tree dirty', (rel) => {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), 'x');
        expect(g('status', '--porcelain')).not.toBe('');
        expect(captureReceiptPrecondition(root).eligible).toBe(true);
    });
    test('R2.1 a modified tracked file under an excluded runtime path does not make the tree dirty', () => {
        fs.mkdirSync(path.join(root, '.awm', 'journal'), { recursive: true });
        fs.writeFileSync(path.join(root, '.awm', 'journal', 'j.json'), '{}');
        g('add', '.'); g('commit', '-q', '-m', 'chore: journal');
        fs.writeFileSync(path.join(root, '.awm', 'journal', 'j.json'), '{"edited":true}');
        expect(captureReceiptPrecondition(root).eligible).toBe(true);
    });
    test('R2.1 the pre-run check sees untracked files even when status.showUntrackedFiles is no', () => {
        g('config', 'status.showUntrackedFiles', 'no');
        fs.writeFileSync(path.join(root, 'new.ts'), 'export {};');
        expect(g('status', '--porcelain')).toBe('');
        const pre = captureReceiptPrecondition(root);
        expect(pre.eligible).toBe(false);
        expect(pre.eligible === false && pre.reason).toMatch(/uncommitted/);
    });
    test('R2.1 with status.showUntrackedFiles no, an untracked runtime-state file stays eligible', () => {
        g('config', 'status.showUntrackedFiles', 'no');
        fs.mkdirSync(path.join(root, '.awm', 'journal'), { recursive: true });
        fs.writeFileSync(path.join(root, '.awm', 'journal', 'j.json'), 'x');
        expect(captureReceiptPrecondition(root).eligible).toBe(true);
    });
    test.each([
        ['a path traversal', '../../../x'], ['a slash', 'a/b'], ['39 hex', 'a'.repeat(39)], ['41 hex', 'a'.repeat(41)],
        ['uppercase hex', 'A'.repeat(40)], ['a non-string', 5 as unknown as string], ['undefined', undefined as unknown as string],
    ])('R2.5 writeReceipt rejects %s as commit and writes nothing', (_n, commit) => {
        const valid = buildReceipt({ commit: g('rev-parse', 'HEAD'), ranAt: '2026-10-17T10:00:00.000Z', cliVersion: '1.0.0', output: output as never });
        const before = listTree(root);
        const attempt = () => writeReceipt(root, { ...valid, commit });
        expect(attempt).toThrow(/invalid receipt/);
        expect(attempt).not.toThrow(TypeError);
        expect(listTree(root)).toEqual(before);
        expect(fs.existsSync(path.join(root, '.awm'))).toBe(false);
    });
    test.each([['null', null], ['a string', 'x'], ['an array', []]])('R2.5 writeReceipt rejects %s as receipt without a raw TypeError', (_n, receipt) => {
        const attempt = () => writeReceipt(root, receipt as never);
        expect(attempt).toThrow(/invalid receipt/);
        expect(attempt).not.toThrow(TypeError);
        expect(fs.existsSync(path.join(root, '.awm'))).toBe(false);
    });
    test.each([['undefined', undefined], ['empty', ''], ['a number', 5]])('R2.5 writeReceipt rejects %s as root', (_n, bad) => {
        const valid = buildReceipt({ commit: g('rev-parse', 'HEAD'), ranAt: '2026-10-17T10:00:00.000Z', cliVersion: '1.0.0', output: output as never });
        const attempt = () => writeReceipt(bad as never, valid);
        expect(attempt).toThrow(/root must be a non-empty string/);
        expect(attempt).not.toThrow(TypeError);
    });
    test('R2.5 writeReceipt rejects a receipt whose digest does not match', () => {
        const valid = buildReceipt({ commit: g('rev-parse', 'HEAD'), ranAt: '2026-10-17T10:00:00.000Z', cliVersion: '1.0.0', output: output as never });
        expect(() => writeReceipt(root, { ...valid, overall: 'fail' })).toThrow(/invalid receipt: digest/);
        expect(fs.existsSync(path.join(root, '.awm'))).toBe(false);
    });
    test('R2.3 a valid receipt round-trips write then read', () => {
        const head = writeValid();
        const read = readReceipt(root, head);
        expect(read.ok && read.receipt.commit).toBe(head);
        expect(read.ok && read.receipt.digest).toMatch(/^sha256:/);
    });
    test.each([
        ['a multi-line sensor name', { overall: 'pass', sensors: [{ name: 'a\nb', status: 'pass', errors: [] }] }, undefined],
        ['an empty sensor name', { overall: 'pass', sensors: [{ name: '', status: 'pass', errors: [] }] }, undefined],
        ['a 129 code point sensor name', { overall: 'pass', sensors: [{ name: '\u{1F600}'.repeat(129), status: 'pass', errors: [] }] }, undefined],
        ['an unknown overall', { overall: 'great', sensors: [] }, undefined],
        ['an unknown sensor status', { overall: 'pass', sensors: [{ name: 'lint', status: 'ok', errors: [] }] }, undefined],
        ['non-array sensors', { overall: 'pass', sensors: 'x' }, undefined],
        ['a multi-line cliVersion', output, '1\n2'],
    ])('R2.5 finalizeReceipt fails closed on %s: one escaped stderr line and nothing written', (_n, out, version) => {
        const pre = captureReceiptPrecondition(root);
        const note = finalizeReceipt(pre, out as never, { version: () => version ?? '1.0.0' });
        expect(note).toMatch(/^no sensor receipt written: invalid receipt: [^\n]+\n$/);
        expect(fs.existsSync(path.join(root, '.awm', 'sensors', 'runs'))).toBe(false);
    });
    test('R2.5 a sensor name of exactly 128 code points is accepted and round-trips', () => {
        const name = '\u{1F600}'.repeat(128);
        const pre = captureReceiptPrecondition(root);
        expect(finalizeReceipt(pre, { overall: 'pass', sensors: [{ name, status: 'pass', errors: [] }] } as never)).toBe('');
        const read = readReceipt(root, g('rev-parse', 'HEAD'));
        expect(read.ok && Object.keys(read.receipt.sensors)).toEqual([name]);
    });
    test('R2.5 a receipt larger than readReceipt accepts is refused on write', () => {
        const sensors = Array.from({ length: 12000 }, (_v, i) => ({ name: `${String(i).padStart(5, '0')}-${'x'.repeat(100)}`, status: 'pass', errors: [] }));
        const pre = captureReceiptPrecondition(root);
        expect(finalizeReceipt(pre, { overall: 'pass', sensors } as never)).toMatch(/^no sensor receipt written: invalid receipt: larger than/);
        expect(fs.existsSync(path.join(root, '.awm', 'sensors', 'runs'))).toBe(false);
    });
    test('R2.5 buildReceipt rejects a null input without a raw TypeError', () => {
        expect(() => buildReceipt(null as never)).toThrow(/invalid receipt/);
        expect(() => buildReceipt(null as never)).not.toThrow(TypeError);
    });
    test('R2.2 a real directory outside git still reports not a git repository', () => {
        const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-plain-'));
        try {
            const pre = captureReceiptPrecondition(plain);
            expect(pre.eligible === false && pre.reason).toBe('not inside a git repository with a commit');
        } finally { fs.rmSync(plain, { recursive: true, force: true }); }
    });
    describe('git failures', () => {
        let spy: jest.SpyInstance; 
        const failStatusWith = (code: string) => {
            const real = childProcess.execFileSync;
            spy = jest.spyOn(childProcess, 'execFileSync').mockImplementation(((cmd: string, args: string[], opts: Record<string, unknown>) => {
                if (programName(cmd) === 'git' && args[0] === 'status') { throw Object.assign(new Error(`spawnSync git ${code}`), { code }); }
                return (real as (...a: unknown[]) => unknown)(cmd, args, opts);
            }) as never);
        };
        afterEach(() => spy?.mockRestore());
        test.each([['ENOBUFS'], ['ETIMEDOUT']])('R2.2 a %s from git status is reported as a git failure, not a missing repository', (code) => {
            failStatusWith(code);
            const pre = captureReceiptPrecondition(root);
            expect(pre).toEqual({ eligible: false, reason: 'git command failed or timed out' });
        });
        test('R2.2 a git failure during the post-run recheck withholds the receipt with the failure reason', () => {
            const pre = captureReceiptPrecondition(root);
            failStatusWith('ETIMEDOUT');
            expect(finalizeReceipt(pre, output as never)).toBe('no sensor receipt written: git command failed or timed out\n');
            expect(fs.existsSync(path.join(root, '.awm', 'sensors', 'runs'))).toBe(false);
        });
    });
    test('R2.1 the precondition resolves the repository root from a subdirectory', () => {
        fs.mkdirSync(path.join(root, 'sub'));
        const pre = captureReceiptPrecondition(path.join(root, 'sub'));
        // git prints forward slashes on Windows and may resolve short names: compare both sides through the OS.
        expect(pre.eligible).toBe(true);
        expect(pre.eligible && fs.realpathSync.native(pre.root)).toBe(fs.realpathSync.native(root));
        expect(pre.eligible && pre.root).toBe(path.resolve(pre.eligible ? pre.root : ''));
        expect(pre.eligible && pre.commit).toBe(g('rev-parse', 'HEAD'));
    });
    test('R2.2 HEAD moving during the run yields no receipt', () => {
        const pre = captureReceiptPrecondition(root);
        fs.writeFileSync(path.join(root, 'c.txt'), 'c'); g('add', '.'); g('commit', '-q', '-m', 'fix: c');
        expect(finalizeReceipt(pre, output as never)).toMatch(/HEAD or tracked files changed/);
        expect(fs.existsSync(path.join(root, '.awm', 'sensors', 'runs'))).toBe(false);
    });
    test('R2.2 a tracked file modified during the run yields no receipt and a note', () => {
        const pre = captureReceiptPrecondition(root);
        fs.writeFileSync(path.join(root, 'a.txt'), 'auto-fixed by a sensor');
        expect(finalizeReceipt(pre, output as never)).toMatch(/^no sensor receipt written: HEAD or tracked files changed during the run\n$/);
        expect(fs.existsSync(path.join(root, '.awm', 'sensors', 'runs'))).toBe(false);
    });
    test('R2.2 a tracked file staged for deletion during the run yields no receipt', () => {
        const pre = captureReceiptPrecondition(root);
        g('rm', '-q', 'a.txt');
        expect(finalizeReceipt(pre, output as never)).toMatch(/HEAD or tracked files changed/);
    });
    describe('a submodule (hidden by .gitmodules ignore=all and diff.ignoreSubmodules=all)', () => {
        let sm = ''; let commitInSm: (name: string) => string = () => '';
        beforeEach(() => {
            const hidden = makeHiddenSubmodule(root, (cwd, ...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', env: gitEnv() }).trim());
            sm = hidden.dir; commitInSm = hidden.commitInSm;
        });
        test('R2.2 a sensor writing an untracked file inside a clean submodule still gets a receipt', () => {
            const pre = captureReceiptPrecondition(root);
            expect(pre.eligible).toBe(true);
            fs.writeFileSync(path.join(sm, 'coverage.out'), 'x');
            expect(finalizeReceipt(pre, output as never)).toBe('');
            expect(readReceipt(root, g('rev-parse', 'HEAD')).ok).toBe(true);
        });
        test('R2.2 a sensor that moves the submodule checkout withholds the receipt', () => {
            const pre = captureReceiptPrecondition(root);
            commitInSm('two');
            expect(finalizeReceipt(pre, output as never)).toMatch(/^no sensor receipt written: HEAD or tracked files changed during the run\n$/);
        });
        test('R2.2 a sensor that modifies tracked content inside the submodule withholds the receipt', () => {
            const pre = captureReceiptPrecondition(root);
            fs.writeFileSync(path.join(sm, 'one'), 'changed');
            expect(finalizeReceipt(pre, output as never)).toMatch(/HEAD or tracked files changed/);
        });
        test('R2.1 a submodule moved before the run makes the tree ineligible', () => {
            commitInSm('two');
            expect(captureReceiptPrecondition(root)).toEqual({ eligible: false, reason: 'working tree has uncommitted changes (commit them first)' });
        });
    });
    test('R2.2 an untracked file created by a sensor during the run does not prevent the receipt', () => {
        const pre = captureReceiptPrecondition(root);
        fs.mkdirSync(path.join(root, 'coverage'));
        fs.writeFileSync(path.join(root, 'coverage', 'lcov.info'), 'x');
        expect(finalizeReceipt(pre, output as never)).toBe('');
        expect(readReceipt(root, g('rev-parse', 'HEAD')).ok).toBe(true);
    });
    test('R2.2 a tracked change under an excluded runtime path during the run does not prevent the receipt', () => {
        fs.mkdirSync(path.join(root, '.awm', 'journal'), { recursive: true });
        fs.writeFileSync(path.join(root, '.awm', 'journal', 'j.json'), '{}');
        g('add', '.'); g('commit', '-q', '-m', 'chore: journal');
        const pre = captureReceiptPrecondition(root);
        fs.writeFileSync(path.join(root, '.awm', 'journal', 'j.json'), '{"edited":true}');
        expect(finalizeReceipt(pre, output as never)).toBe('');
    });
    test('R2.2 a tracked .awm/sensors.json modified during the run yields no receipt', () => {
        fs.mkdirSync(path.join(root, '.awm'), { recursive: true });
        fs.writeFileSync(path.join(root, '.awm', 'sensors.json'), '{}');
        g('add', '.'); g('commit', '-q', '-m', 'chore: sensors');
        const pre = captureReceiptPrecondition(root);
        fs.writeFileSync(path.join(root, '.awm', 'sensors.json'), '{"edited":true}');
        expect(finalizeReceipt(pre, output as never)).toMatch(/HEAD or tracked files changed/);
    });
    test('R2.2 outside git yields no receipt', () => {
        const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-plain-'));
        try {
            const pre = captureReceiptPrecondition(plain);
            expect(pre.eligible).toBe(false);
            expect(finalizeReceipt(pre, output as never)).toMatch(/no sensor receipt written: not inside a git repository/);
        } finally { fs.rmSync(plain, { recursive: true, force: true }); }
    });
    test('R2.2 a repository without a commit yields no receipt', () => {
        const empty = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'awm-empty-')));
        try {
            execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: empty, env: gitEnv() });
            expect(captureReceiptPrecondition(empty).eligible).toBe(false);
        } finally { fs.rmSync(empty, { recursive: true, force: true }); }
    });
    test('R2.2 a non-string cwd yields no receipt without throwing', () => {
        expect(captureReceiptPrecondition(undefined as never)).toEqual({ eligible: false, reason: 'cwd must be a non-empty string' });
    });
    test('R2.2 an ineligible or malformed precondition reports a reason without throwing', () => {
        expect(finalizeReceipt(undefined as never, output as never)).toMatch(/^no sensor receipt written: /);
    });
    posixOnly('R2.2 a write failure is reported as a single escaped line and never thrown', () => {
        const pre = captureReceiptPrecondition(root);
        fs.mkdirSync(path.join(root, '.awm', 'sensors'), { recursive: true });
        const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-else\n-'));
        fs.symlinkSync(elsewhere, path.join(root, '.awm', 'sensors', 'runs'));
        try {
            const note = finalizeReceipt(pre, output as never);
            expect(note).toMatch(/^no sensor receipt written: .*symlink/);
            expect(note.slice(0, -1)).not.toMatch(/[\n\r]/);
            expect(note.endsWith('\n')).toBe(true);
        } finally { fs.rmSync(elsewhere, { recursive: true, force: true }); }
    });
    test('R2.2 an error message with control characters is escaped to a single line', () => {
        const pre = captureReceiptPrecondition(root);
        const note = finalizeReceipt(pre, output as never, { version: () => { throw new Error('bad\nline\u001b[31m'); } });
        expect(note).toBe('no sensor receipt written: bad\\nline\\u001b[31m\n');
    });
    test('R2.5 an oversized receipt file is invalid', () => {
        const head = writeValid();
        fs.appendFileSync(runsFile(head), ' '.repeat(1024 * 1024)); // still valid JSON with a matching digest
        expect(fs.statSync(runsFile(head)).size).toBeGreaterThan(1024 * 1024);
        expect(readReceipt(root, head)).toEqual({ ok: false, code: 'receipt-invalid' });
    });
    test('R2.5 a directory in place of the receipt file is invalid', () => {
        const head = writeValid();
        fs.rmSync(runsFile(head)); fs.mkdirSync(runsFile(head));
        expect(readReceipt(root, head)).toEqual({ ok: false, code: 'receipt-invalid' });
    });
    test('R2.3/R2.5 digest covers every field and tampering invalidates', () => {
        const head = g('rev-parse', 'HEAD');
        const r = buildReceipt({ commit: head, ranAt: '2026-10-17T10:00:00.000Z', cliVersion: '9.20.0', output: output as never });
        expect(r.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
        writeReceipt(root, r);
        const file = path.join(root, '.awm', 'sensors', 'runs', `${head}.json`);
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        parsed.overall = 'fail';
        fs.writeFileSync(file, JSON.stringify(parsed));
        expect(readReceipt(root, head)).toEqual({ ok: false, code: 'receipt-invalid' });
        expect(readReceipt(root, 'f'.repeat(40))).toEqual({ ok: false, code: 'receipt-missing' });
        expect(readReceipt(root, '../x')).toEqual({ ok: false, code: 'receipt-invalid' });
    });
    test.each([
        ['ranAt', (r: Record<string, unknown>) => { r.ranAt = '2026-10-17T11:00:00.000Z'; }],
        ['cliVersion', (r: Record<string, unknown>) => { r.cliVersion = '0.0.1'; }],
        ['sensors', (r: Record<string, unknown>) => { (r.sensors as Record<string, string>).lint = 'fail'; }],
    ])('R2.5 changing %s without re-digesting invalidates the receipt', (_field, mutate) => {
        const head = writeValid();
        mutateFile(head, mutate);
        expect(readReceipt(root, head)).toEqual({ ok: false, code: 'receipt-invalid' });
    });
    test('R2.2c the digest covers the sensors as name-sorted (code unit) pairs, whatever the insertion order and integer-like names', () => {
        const base = { schema: 1 as const, commit: 'a'.repeat(40), ranAt: '2026-10-17T10:00:00.000Z', cliVersion: '1.0.0', overall: 'pass' as const };
        const orders = [['9', '10', 'tsc'], ['tsc', '10', '9'], ['10', 'tsc', '9']];
        const digests = orders.map((names) => computeReceiptDigest({ ...base, sensors: Object.fromEntries(names.map((n) => [n, 'pass' as const])) }));
        expect(new Set(digests).size).toBe(1);
        // Pinned: the canonical form is an array of [name, status] pairs sorted by code unit ('10' < '9' < 'tsc'), not JS object order.
        const canonical = JSON.stringify({ schema: 1, commit: base.commit, ranAt: base.ranAt, cliVersion: base.cliVersion, overall: 'pass', sensors: [['10', 'pass'], ['9', 'pass'], ['tsc', 'pass']] });
        expect(digests[0]).toBe('sha256:' + crypto.createHash('sha256').update(canonical).digest('hex'));
    });
    test('R2.2c a receipt with integer-like sensor names round-trips and its sensors read back as the same pairs', () => {
        const names = ['9', '10', 'tsc'];
        const pre = captureReceiptPrecondition(root);
        expect(finalizeReceipt(pre, { overall: 'pass', sensors: names.map((name) => ({ name, status: 'pass', errors: [] })) } as never)).toBe('');
        const read = readReceipt(root, g('rev-parse', 'HEAD'));
        expect(read.ok && sensorPairs(read.receipt.sensors)).toEqual([['10', 'pass'], ['9', 'pass'], ['tsc', 'pass']]);
    });
    test('R2.3 the digest changes with each covered field', () => {
        const base = { schema: 1 as const, commit: 'a'.repeat(40), ranAt: '2026-10-17T10:00:00.000Z', cliVersion: '1.0.0', overall: 'pass' as const, sensors: { lint: 'pass' as const } };
        const d = computeReceiptDigest(base);
        expect(computeReceiptDigest({ ...base, commit: 'b'.repeat(40) })).not.toBe(d);
        expect(computeReceiptDigest({ ...base, ranAt: '2026-10-17T10:00:00.001Z' })).not.toBe(d);
        expect(computeReceiptDigest({ ...base, cliVersion: '1.0.1' })).not.toBe(d);
        expect(computeReceiptDigest({ ...base, overall: 'fail' })).not.toBe(d);
        expect(computeReceiptDigest({ ...base, sensors: { lint: 'fail' } })).not.toBe(d);
        expect(computeReceiptDigest({ ...base, sensors: { a: 'pass', b: 'pass' } })).toBe(computeReceiptDigest({ ...base, sensors: { b: 'pass', a: 'pass' } }));
    });
    test.each([
        ['null', null], ['undefined', undefined], ['a number', 42], ['a string', 'x'], ['an array', []],
        ['a body whose sensors is null', { schema: 1, commit: 'a'.repeat(40), ranAt: '2026-10-17T10:00:00.000Z', cliVersion: '1', overall: 'pass', sensors: null }],
        ['a body whose sensors is a string', { schema: 1, commit: 'a'.repeat(40), ranAt: '2026-10-17T10:00:00.000Z', cliVersion: '1', overall: 'pass', sensors: 'x' }],
        ['a body whose sensors is an array', { schema: 1, commit: 'a'.repeat(40), ranAt: '2026-10-17T10:00:00.000Z', cliVersion: '1', overall: 'pass', sensors: [] }],
    ])('R2.3 computeReceiptDigest rejects %s with a typed Error, never a TypeError', (_n, body) => {
        let caught: unknown;
        try { computeReceiptDigest(body as never); } catch (e) { caught = e; }
        expect(caught).toBeInstanceOf(Error);
        expect(caught).not.toBeInstanceOf(TypeError);
        expect((caught as Error).message).toMatch(/^invalid receipt: digest body (sensors )?must be an object$/);
        if (!/sensors/.test(_n)) expect((caught as Error).message).toBe('invalid receipt: digest body must be an object');
    });
    test('R2.3 buildReceipt rejects a commit that is not lowercase hex', () => {
        const mk = (commit: string) => () => buildReceipt({ commit, ranAt: '2026-10-17T10:00:00.000Z', cliVersion: '1', output: output as never });
        expect(mk('../x')).toThrow(/lowercase hex/);
        expect(mk('A'.repeat(40))).toThrow(/lowercase hex/);
        expect(mk('a'.repeat(40))).not.toThrow();
    });
    test('R2.5 an extra key invalidates the receipt even with a recomputed digest', () => {
        const head = writeValid();
        mutateFile(head, (r) => { r.extra = 1; }, true);
        expect(readReceipt(root, head)).toEqual({ ok: false, code: 'receipt-invalid' });
    });
    test('R2.5 a receipt whose commit differs from the requested one is invalid', () => {
        const head = writeValid();
        mutateFile(head, (r) => { r.commit = 'e'.repeat(40); }, true);
        expect(readReceipt(root, head)).toEqual({ ok: false, code: 'receipt-invalid' });
    });
    test.each([
        ['non-canonical ranAt', (r: Record<string, unknown>) => { r.ranAt = '2026-10-17'; }],
        ['unparseable ranAt', (r: Record<string, unknown>) => { r.ranAt = 'not-a-date'; }],
        ['numeric ranAt', (r: Record<string, unknown>) => { r.ranAt = 5; }],
        ['unknown overall', (r: Record<string, unknown>) => { r.overall = 'great'; }],
        ['unknown sensor status', (r: Record<string, unknown>) => { (r.sensors as Record<string, string>).lint = 'ok'; }],
        ['array sensors', (r: Record<string, unknown>) => { r.sensors = []; }],
        ['null sensors', (r: Record<string, unknown>) => { r.sensors = null; }],
        ['schema 3', (r: Record<string, unknown>) => { r.schema = 3; }],
        ['non-string cliVersion', (r: Record<string, unknown>) => { r.cliVersion = 1; }],
        ['multi-line cliVersion', (r: Record<string, unknown>) => { r.cliVersion = '1.0\n2.0'; }],
        ['multi-line sensor name', (r: Record<string, unknown>) => { (r.sensors as Record<string, string>)['bad\nname'] = 'pass'; }],
    ])('R2.5 strict shape rejects %s even with a recomputed digest', (_name, mutate) => {
        const head = writeValid();
        mutateFile(head, mutate, true);
        expect(readReceipt(root, head)).toEqual({ ok: false, code: 'receipt-invalid' });
    });
    test.each([['not json', 'nope{'], ['null', 'null'], ['an array', '[]'], ['a string', '"x"']])('R2.5 a file containing %s is invalid', (_n, body) => {
        const head = writeValid();
        fs.writeFileSync(runsFile(head), body);
        expect(readReceipt(root, head)).toEqual({ ok: false, code: 'receipt-invalid' });
    });
    posixOnly('R2.5 a symlinked receipt file is invalid', () => {
        const head = writeValid();
        const real = path.join(root, 'real.json');
        fs.renameSync(runsFile(head), real);
        fs.symlinkSync(real, runsFile(head));
        expect(readReceipt(root, head)).toEqual({ ok: false, code: 'receipt-invalid' });
    });
    posixOnly('R2.5 a receipt read through a symlinked .awm directory is invalid', () => {
        const head = writeValid();
        const moved = path.join(root, 'moved-awm');
        fs.renameSync(path.join(root, '.awm'), moved);
        fs.symlinkSync(moved, path.join(root, '.awm'));
        expect(readReceipt(root, head)).toEqual({ ok: false, code: 'receipt-invalid' });
    });
    test('R2.5 a missing runs directory reads as receipt-missing', () => {
        expect(readReceipt(root, g('rev-parse', 'HEAD'))).toEqual({ ok: false, code: 'receipt-missing' });
    });
    test('R2.5 readReceipt never throws on non-string input', () => {
        expect(readReceipt(undefined as never, 'a'.repeat(40))).toEqual({ ok: false, code: 'receipt-invalid' });
        expect(readReceipt(root, undefined as never)).toEqual({ ok: false, code: 'receipt-invalid' });
    });
    posixOnly('write side: a symlink already sitting at the receipt path is refused and its target is left untouched (atomic write, never a plain writeFileSync)', () => {
        const head = g('rev-parse', 'HEAD');
        const target = path.join(root, 'precious.txt');
        fs.writeFileSync(target, 'keep me');
        fs.mkdirSync(path.dirname(runsFile(head)), { recursive: true });
        fs.symlinkSync(target, runsFile(head));
        const receipt = buildReceipt({ commit: head, ranAt: '2026-10-17T10:00:00.000Z', cliVersion: '1.0.0', output: output as never });
        expect(() => writeReceipt(root, receipt)).toThrow(/symlink/);
        expect(fs.readFileSync(target, 'utf8')).toBe('keep me');
        expect(fs.lstatSync(runsFile(head)).isSymbolicLink()).toBe(true);
    });
    posixOnly('write side: a runs directory swapped for a symlink right after it was created is refused, and nothing is written through it', () => {
        const head = g('rev-parse', 'HEAD');
        const elsewhere = fs.mkdtempSync(path.join(home, 'elsewhere-'));
        const real = fs.mkdirSync;
        const spy = jest.spyOn(fs, 'mkdirSync').mockImplementation(((target: fs.PathLike, options?: fs.MakeDirectoryOptions) => {
            const made = real(target, options as never);
            if (String(target).endsWith(path.join('sensors', 'runs'))) {
                // The race: between the mkdir and the write, the directory is replaced by a link to somewhere else.
                fs.rmdirSync(target);
                fs.symlinkSync(elsewhere, target);
            }
            return made;
        }) as never);
        try {
            const receipt = buildReceipt({ commit: head, ranAt: '2026-10-17T10:00:00.000Z', cliVersion: '1.0.0', output: output as never });
            expect(() => writeReceipt(root, receipt)).toThrow(/symlink/);
            expect(fs.readdirSync(elsewhere)).toEqual([]);
        } finally { spy.mockRestore(); }
    });
    posixOnly('refuses a symlinked runs directory', () => {
        const head = g('rev-parse', 'HEAD');
        fs.mkdirSync(path.join(root, '.awm', 'sensors'), { recursive: true });
        const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-else-'));
        fs.symlinkSync(elsewhere, path.join(root, '.awm', 'sensors', 'runs'));
        const r = buildReceipt({ commit: head, ranAt: '2026-10-17T10:00:00.000Z', cliVersion: '1.0.0', output: output as never });
        expect(() => writeReceipt(root, r)).toThrow(/symlink/);
        expect(fs.readdirSync(elsewhere)).toEqual([]);
        fs.rmSync(elsewhere, { recursive: true, force: true });
    });
    posixOnly('a symlink refusal escapes control characters in the path it names', () => {
        const weirdRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-weird\n-'));
        const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-else-'));
        try {
            fs.symlinkSync(elsewhere, path.join(weirdRoot, '.awm'));
            const r = buildReceipt({ commit: g('rev-parse', 'HEAD'), ranAt: '2026-10-17T10:00:00.000Z', cliVersion: '1.0.0', output: output as never });
            let message = '';
            try { writeReceipt(weirdRoot, r); } catch (e) { message = (e as Error).message; }
            expect(message).toMatch(/^refusing to use symlinked path /);
            expect(message).not.toMatch(/[\n\r]/);
        } finally { fs.rmSync(weirdRoot, { recursive: true, force: true }); fs.rmSync(elsewhere, { recursive: true, force: true }); }
    });
    posixOnly('refuses a symlinked .awm directory on write', () => {
        const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-else-'));
        fs.symlinkSync(elsewhere, path.join(root, '.awm'));
        const r = buildReceipt({ commit: g('rev-parse', 'HEAD'), ranAt: '2026-10-17T10:00:00.000Z', cliVersion: '1.0.0', output: output as never });
        expect(() => writeReceipt(root, r)).toThrow(/symlink/);
        expect(fs.readdirSync(elsewhere)).toEqual([]);
        fs.rmSync(elsewhere, { recursive: true, force: true });
    });
});

describe('sensors run wiring (R2.2, R2.4)', () => {
    let stdout: jest.SpyInstance; let stderr: jest.SpyInstance; let cwd: jest.SpyInstance;
    const runCli = async (...flags: string[]) => {
        const program = new Command();
        program.exitOverride();
        registerSensorsCommand(program);
        await program.parseAsync(['node', 'awm', 'sensors', 'run', ...flags]);
    };
    const written = (spy: jest.SpyInstance) => spy.mock.calls.map((c) => String(c[0])).join('');
    const receiptsDir = () => path.join(root, '.awm', 'sensors', 'runs');
    const rootManifest = () => path.join(root, '.awm', 'sensors.json');
    // What `runSensors` reports as the manifest it ran: whatever the real resolver finds from the (mocked) cwd.
    const resolvedManifest = () => resolveSensorProject(process.cwd()).manifestPath;
    const commitManifest = (dir: string) => {
        fs.mkdirSync(path.join(dir, '.awm'), { recursive: true });
        fs.writeFileSync(path.join(dir, '.awm', 'sensors.json'), '{"v":1}');
        g('add', '-A'); g('commit', '-q', '-m', `chore: manifest in ${path.basename(dir)}`);
    };
    const receiptNames = () => fs.readdirSync(receiptsDir()).sort();
    // The template plus `commitManifest(root)`, built once: each test of this block starts from a copy of it.
    let manifested: TestRepo | undefined;
    afterAll(() => manifested?.cleanup());
    beforeEach(() => {
        process.exitCode = undefined;
        // The shared state is its own copy, never the test's `repo`: a failed copy below must not let afterEach remove it.
        if (manifested === undefined) {
            commitManifest(root);
            manifested = cloneRepo(repo);
        }
        repo.cleanup();
        useRepo(manifested);
        (findManifestDir as jest.Mock).mockReset().mockImplementation((start: string) => {
            const project = resolveSensorProject(start);
            return project.state === 'configured' ? project.projectRoot : null;
        });
        (runSensors as jest.Mock).mockReset().mockImplementation(async () => ({ ...output, manifestPath: resolvedManifest() }));
        stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
        stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
        cwd = jest.spyOn(process, 'cwd').mockReturnValue(root);
    });
    afterEach(() => { stdout.mockRestore(); stderr.mockRestore(); cwd.mockRestore(); process.exitCode = undefined; });

    test('R2.4 a full run on a clean tree writes a receipt and leaves stdout and the exit code unchanged', async () => {
        await runCli();
        expect(written(stdout)).toBe(JSON.stringify(output, null, 2) + '\n');
        expect(written(stderr)).toBe('');
        expect(process.exitCode).toBe(0);
        expect(receiptNames()).toEqual(['.gitignore', `${g('rev-parse', 'HEAD')}.json`]);
    });
    test('R2.1 --all is a full selection', async () => {
        await runCli('--all');
        expect(fs.existsSync(receiptsDir())).toBe(true);
    });
    test('R2.2 --fast writes no receipt and prints nothing on stderr', async () => {
        await runCli('--fast');
        expect(fs.existsSync(receiptsDir())).toBe(false);
        expect(written(stderr)).toBe('');
    });
    test('R2.2 --changed writes no receipt and prints nothing on stderr', async () => {
        await runCli('--changed');
        expect(fs.existsSync(receiptsDir())).toBe(false);
        expect(written(stderr)).toBe('');
    });
    test('R2.2 a full run on a dirty tree prints one stderr line and keeps verdict and exit code', async () => {
        (runSensors as jest.Mock).mockResolvedValue({ overall: 'fail', sensors: [{ name: 'lint', status: 'fail', errors: [] }], manifestPath: rootManifest() });
        fs.writeFileSync(path.join(root, 'b.txt'), 'b');
        await runCli();
        expect(written(stderr)).toMatch(/^no sensor receipt written: .*uncommitted.*\n$/);
        expect(written(stdout)).toContain('"overall": "fail"');
        expect(process.exitCode).toBe(1);
        expect(fs.existsSync(receiptsDir())).toBe(false);
    });
    test('R2.5 a sensor name the receipt cannot hold withholds the receipt but leaves stdout and the exit code unchanged', async () => {
        const bad = { overall: 'pass', sensors: [{ name: 'a\nb', status: 'pass', errors: [] }], manifestPath: rootManifest() };
        (runSensors as jest.Mock).mockResolvedValue(bad);
        await runCli();
        expect(written(stdout)).toBe(JSON.stringify(bad, null, 2) + '\n');
        expect(process.exitCode).toBe(0);
        expect(written(stderr)).toMatch(/^no sensor receipt written: invalid receipt: [^\n]+\n$/);
        expect(fs.existsSync(receiptsDir())).toBe(false);
    });
    test('R2.2 untracked sensor output during the run still gets a receipt with no stderr', async () => {
        (runSensors as jest.Mock).mockImplementation(async () => { fs.writeFileSync(path.join(root, 'c.txt'), 'c'); return { ...output, manifestPath: rootManifest() }; });
        await runCli();
        expect(written(stderr)).toBe('');
        expect(receiptNames()).toEqual(['.gitignore', `${g('rev-parse', 'HEAD')}.json`]);
    });
    test('R2.2 a tracked file changed during the run withholds the receipt with one stderr line', async () => {
        (runSensors as jest.Mock).mockImplementation(async () => { fs.writeFileSync(path.join(root, 'a.txt'), 'fixed'); return { ...output, manifestPath: rootManifest() }; });
        await runCli();
        expect(written(stderr)).toMatch(/HEAD or tracked files changed/);
        expect(fs.existsSync(receiptsDir())).toBe(false);
        expect(process.exitCode).toBe(0);
    });

    describe('R2.2b scope: only the repository root manifest, only when a sensor ran', () => {
        const stdoutOf = (out: unknown) => JSON.stringify(out, null, 2) + '\n';
        test('from a sub-directory WITHOUT its own manifest the root manifest runs (the resolver walks up) and certifies the commit', async () => {
            const sub = path.join(root, 'packages', 'app');
            fs.mkdirSync(sub, { recursive: true });
            cwd.mockReturnValue(sub);
            expect(resolvedManifest()).toBe(rootManifest());
            await runCli();
            expect(written(stderr)).toBe('');
            expect(receiptNames()).toEqual(['.gitignore', `${g('rev-parse', 'HEAD')}.json`]);
        });
        test('a monorepo sub-manifest run writes no receipt, says so on one stderr line, and leaves stdout and the exit code alone', async () => {
            const sub = path.join(root, 'packages', 'app');
            fs.mkdirSync(sub, { recursive: true });
            commitManifest(sub);
            cwd.mockReturnValue(sub);
            expect(fs.realpathSync.native(resolvedManifest())).toBe(fs.realpathSync.native(path.join(sub, '.awm', 'sensors.json')));
            await runCli();
            expect(written(stdout)).toBe(stdoutOf({ ...output, manifestPath: resolvedManifest() }));
            expect(process.exitCode).toBe(0);
            expect(written(stderr)).toMatch(/^no sensor receipt written: the manifest that ran is not the repository root's \.awm\/sensors\.json[^\n]*\n$/);
            expect(fs.existsSync(receiptsDir())).toBe(false);
        });
        test('the precondition is anchored at the manifest directory, not at the cwd', async () => {
            const plain = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'awm-plain-')));
            try {
                cwd.mockReturnValue(plain); // not a git repository: only the manifest directory leads to one
                (findManifestDir as jest.Mock).mockReturnValue(root);
                (runSensors as jest.Mock).mockResolvedValue({ ...output, manifestPath: rootManifest() });
                await runCli();
                expect(written(stderr)).toBe('');
                expect(receiptNames()).toEqual(['.gitignore', `${g('rev-parse', 'HEAD')}.json`]);
            } finally { fs.rmSync(plain, { recursive: true, force: true }); }
        });
        test.each([
            ['an empty sensors list with a pass verdict', { overall: 'pass', sensors: [] }],
            ['not_certified with an empty list (absent or invalid manifest)', { overall: 'not_certified', sensors: [], mode: 'invalid', reason: 'manifest-malformed' }],
        ])('%s: no receipt, one stderr line, stdout and exit code unchanged', async (_n, partial) => {
            const out = { ...partial, manifestPath: rootManifest() };
            (runSensors as jest.Mock).mockResolvedValue(out);
            await runCli();
            expect(written(stdout)).toBe(stdoutOf(out));
            expect(process.exitCode).toBe(exitCodeForVerdict(out.overall as never));
            expect(written(stderr)).toBe('no sensor receipt written: no sensor ran, so there is nothing to certify\n');
            expect(fs.existsSync(receiptsDir())).toBe(false);
        });
        test('R2.2c a not_certified verdict that did run sensors is reported as not certified, not as "no sensor ran"', async () => {
            const out = { overall: 'not_certified', sensors: [{ name: 'lint', status: 'pass', errors: [] }], manifestPath: rootManifest(), reason: 'legacy-v1' };
            (runSensors as jest.Mock).mockResolvedValue(out);
            await runCli();
            expect(written(stdout)).toBe(stdoutOf(out));
            expect(process.exitCode).toBe(exitCodeForVerdict('not_certified'));
            expect(written(stderr)).toBe('no sensor receipt written: the verdict was not certified (not_certified)\n');
            expect(fs.existsSync(receiptsDir())).toBe(false);
        });
        test('R2.2c schema-invalid sensor entries that were dropped withhold the receipt: it would list only the entries that ran', async () => {
            const out = { ...output, manifestPath: rootManifest(), invalidEntries: [{ name: 'security', reason: 'command is required' }] };
            (runSensors as jest.Mock).mockResolvedValue(out);
            await runCli();
            expect(written(stdout)).toBe(stdoutOf(out));
            expect(process.exitCode).toBe(0);
            expect(written(stderr)).toBe('no sensor receipt written: some sensor entries of the manifest were invalid and skipped, so the verdict does not cover it\n');
            expect(fs.existsSync(receiptsDir())).toBe(false);
        });
        test('R2.2c pack drift withholds the receipt', async () => {
            const out = { ...output, manifestPath: rootManifest(), packDrift: { manifest: 'generic', detected: 'js-ts', remedy: 'run awm sensors init' } };
            (runSensors as jest.Mock).mockResolvedValue(out);
            await runCli();
            expect(written(stdout)).toBe(stdoutOf(out));
            expect(written(stderr)).toBe('no sensor receipt written: the manifest is on the generic fallback while the tree has real stack indicators (pack drift)\n');
            expect(fs.existsSync(receiptsDir())).toBe(false);
        });
        test('R2.2c a run in which every sensor was skipped certified nothing: no receipt, a line of its own, stdout and exit code unchanged', async () => {
            const out = { overall: 'skipped', sensors: [{ name: 'lint', status: 'skipped', errors: [] }, { name: 'tsc', status: 'skipped', errors: [] }], manifestPath: rootManifest() };
            (runSensors as jest.Mock).mockResolvedValue(out);
            await runCli();
            expect(written(stdout)).toBe(stdoutOf(out));
            expect(process.exitCode).toBe(exitCodeForVerdict('skipped'));
            expect(written(stderr)).toBe('no sensor receipt written: every sensor was skipped, so the run certified nothing\n');
            expect(fs.existsSync(receiptsDir())).toBe(false);
        });
        test('R2.2c one sensor that ran among skipped ones is enough for a receipt', async () => {
            (runSensors as jest.Mock).mockResolvedValue({ overall: 'pass', sensors: [{ name: 'lint', status: 'skipped', errors: [] }, { name: 'tsc', status: 'pass', errors: [] }], manifestPath: rootManifest() });
            await runCli();
            expect(written(stderr)).toBe('');
            expect(receiptNames()).toEqual(['.gitignore', `${g('rev-parse', 'HEAD')}.json`]);
        });
        test('R2.2c an empty invalidEntries list does not withhold the receipt', async () => {
            (runSensors as jest.Mock).mockResolvedValue({ ...output, manifestPath: rootManifest(), invalidEntries: [] });
            await runCli();
            expect(written(stderr)).toBe('');
            expect(receiptNames()).toEqual(['.gitignore', `${g('rev-parse', 'HEAD')}.json`]);
        });
        test('an output that does not say which manifest ran certifies nothing (fail closed)', async () => {
            (runSensors as jest.Mock).mockResolvedValue({ overall: 'pass', sensors: output.sensors });
            await runCli();
            expect(written(stderr)).toMatch(/^no sensor receipt written: the manifest that ran is not the repository root's/);
            expect(fs.existsSync(receiptsDir())).toBe(false);
        });
    });

    test('RF-4.2: a clean full gate writes a strict HEAD receipt for results that reuse nothing', async () => {
        const reuse = { reusable: false, reason: 'unknown-inputs', detail: 'inputs-not-enumerable' };
        (runSensors as jest.Mock).mockResolvedValue({
            overall: 'pass',
            sensors: [{ name: 'lint', status: 'pass', errors: [], reuse }, { name: 'a-typecheck', status: 'pass', errors: [], reuse }],
            manifestPath: rootManifest(),
        });
        await runCli();
        expect(written(stderr)).toBe('');
        expect(process.exitCode).toBe(0);
        const head = g('rev-parse', 'HEAD');
        const read = readReceipt(root, head);
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        expect(read.receipt.schema).toBe(1);
        expect(read.receipt.sensors).toEqual({ 'a-typecheck': 'pass', lint: 'pass' });
    });
});

describe('receipt schemas: new receipts are strict, older ones stay readable', () => {
    test('buildReceipt writes schema 1, the form every CLI version judges strictly, and records nothing a run claims to have measured', () => {
        const head = g('rev-parse', 'HEAD');
        const measurement = {
            inputs: ['src/**/*.ts'], packageRootRel: '', inputDigest: `sha256:${'1'.repeat(64)}`,
            sensorFingerprint: `sha256:${'2'.repeat(64)}`, measuredPaths: ['src/a.ts'],
        };
        const r = buildReceipt({
            commit: head,
            ranAt: '2026-10-17T10:00:00.000Z',
            cliVersion: '9.25.0',
            output: { overall: 'pass', sensors: [{ name: 'lint', status: 'pass', errors: [], measurement }] } as never,
        });
        expect(Object.keys(r).sort()).toEqual(['cliVersion', 'commit', 'digest', 'overall', 'ranAt', 'schema', 'sensors']);
        expect(r.schema).toBe(1);
        expect(r.sensors).toEqual({ lint: 'pass' });
        writeReceipt(root, r);
        expect(readReceipt(root, head)).toEqual({ ok: true, receipt: r });
    });

    test('a schema-2 receipt written by an earlier CLI is still read back intact', () => {
        const head = g('rev-parse', 'HEAD');
        const body = {
            schema: 2 as const,
            commit: head,
            ranAt: '2026-10-17T10:00:00.000Z',
            cliVersion: '9.24.3',
            overall: 'pass' as const,
            sensors: { lint: 'pass' as const },
            measurements: {
                lint: {
                    inputs: ['src/**/*.ts'], packageRootRel: '', inputDigest: `sha256:${'1'.repeat(64)}`,
                    sensorFingerprint: `sha256:${'2'.repeat(64)}`, measuredPaths: ['src/a.ts'],
                },
            },
            alwaysMeasuredPaths: ['.awm/sensors.baseline.json'],
        };
        const receipt = { ...body, digest: computeReceiptDigest(body) };
        writeReceipt(root, receipt);
        expect(readReceipt(root, head)).toEqual({ ok: true, receipt });
    });

    test('schema 1 receipts remain readable', () => {
        const head = g('rev-parse', 'HEAD');
        const body = {
            schema: 1 as const,
            commit: head,
            ranAt: '2026-10-17T10:00:00.000Z',
            cliVersion: '9.20.0',
            overall: 'pass' as const,
            sensors: { lint: 'pass' as const },
        };
        const receipt = { ...body, digest: computeReceiptDigest(body) };
        writeReceipt(root, receipt);
        const read = readReceipt(root, head);
        expect(read).toEqual({ ok: true, receipt });
    });

    test('schema 2 digest covers measurements and alwaysMeasuredPaths', () => {
        const base: Omit<SensorReceiptV2, 'digest'> = {
            schema: 2,
            commit: 'a'.repeat(40),
            ranAt: '2026-10-17T10:00:00.000Z',
            cliVersion: '1.0.0',
            overall: 'pass',
            sensors: { lint: 'pass' },
            measurements: {
                lint: {
                    inputs: ['src/**'],
                    packageRootRel: '',
                    inputDigest: `sha256:${'1'.repeat(64)}`,
                    sensorFingerprint: `sha256:${'2'.repeat(64)}`,
                    measuredPaths: ['src/a.ts'],
                },
            },
            alwaysMeasuredPaths: ['.awm/sensors.baseline.json'],
        };
        const d = computeReceiptDigest(base);
        const measuredChanged: Omit<SensorReceiptV2, 'digest'> = {
            ...base,
            measurements: {
                lint: { ...base.measurements.lint, measuredPaths: ['src/b.ts'] },
            },
        };
        const alwaysChanged: Omit<SensorReceiptV2, 'digest'> = {
            ...base,
            alwaysMeasuredPaths: ['.awm/sensors.json'],
        };
        expect(computeReceiptDigest(measuredChanged)).not.toBe(d);
        expect(computeReceiptDigest(alwaysChanged)).not.toBe(d);
    });

    test('readReceipt rejects schema-2 measurements with unsorted measuredPaths or malformed measurement shapes', () => {
        const head = g('rev-parse', 'HEAD');
        const baseMeasurement = {
            inputs: ['src/**/*.ts'],
            packageRootRel: '',
            inputDigest: `sha256:${'1'.repeat(64)}`,
            sensorFingerprint: `sha256:${'2'.repeat(64)}`,
            measuredPaths: ['a.ts', 'b.ts'],
        };
        const writeV2 = (measurements: unknown, alwaysMeasuredPaths: string[] = ['.awm/sensors.baseline.json']) => {
            const body = {
                schema: 2 as const,
                commit: head,
                ranAt: '2026-10-17T10:00:00.000Z',
                cliVersion: '9.21.0',
                overall: 'pass' as const,
                sensors: { lint: 'pass' as const },
                measurements,
                alwaysMeasuredPaths,
            };
            const receipt = { ...body, digest: computeReceiptDigest(body as never) };
            const dir = path.join(root, '.awm', 'sensors', 'runs');
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, `${head}.json`), JSON.stringify(receipt) + '\n');
        };

        writeV2({ lint: { ...baseMeasurement, measuredPaths: ['b.ts', 'a.ts'] } });
        expect(readReceipt(root, head)).toEqual({ ok: false, code: 'receipt-invalid' });

        writeV2({ lint: { ...baseMeasurement, measuredPaths: 'a.ts' } });
        expect(readReceipt(root, head)).toEqual({ ok: false, code: 'receipt-invalid' });

        writeV2({ lint: { ...baseMeasurement, inputs: [] } });
        expect(readReceipt(root, head)).toEqual({ ok: false, code: 'receipt-invalid' });

        writeV2({ lint: { ...baseMeasurement, packageRootRel: '../escape' } });
        expect(readReceipt(root, head)).toEqual({ ok: false, code: 'receipt-invalid' });
    });

    test('measurement.inputs on schema-2 parse reuse RF-1.5 glob rules (reject .., !, braces, extglobs)', () => {
        const head = g('rev-parse', 'HEAD');
        const mk = (inputs: string[]) => {
            const body = {
                schema: 2 as const,
                commit: head,
                ranAt: '2026-10-17T10:00:00.000Z',
                cliVersion: '9.21.0',
                overall: 'pass' as const,
                sensors: { lint: 'pass' as const },
                measurements: {
                    lint: {
                        inputs,
                        packageRootRel: '',
                        inputDigest: `sha256:${'1'.repeat(64)}`,
                        sensorFingerprint: `sha256:${'2'.repeat(64)}`,
                        measuredPaths: ['src/a.ts'],
                    },
                },
                alwaysMeasuredPaths: ['.awm/sensors.baseline.json'],
            };
            const receipt = { ...body, digest: computeReceiptDigest(body as never) };
            const dir = path.join(root, '.awm', 'sensors', 'runs');
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, `${head}.json`), JSON.stringify(receipt) + '\n');
            return readReceipt(root, head);
        };

        expect(mk(['src/**/*.ts'])).toMatchObject({ ok: true });
        expect(mk(['../secret/**'])).toEqual({ ok: false, code: 'receipt-invalid' });
        expect(mk(['!src/**'])).toEqual({ ok: false, code: 'receipt-invalid' });
        expect(mk(['src/{a,b}.ts'])).toEqual({ ok: false, code: 'receipt-invalid' });
        expect(mk(['src/@(a|b).ts'])).toEqual({ ok: false, code: 'receipt-invalid' });
    });
});

const itPosixRoot = process.platform !== 'win32' ? test : test.skip;

describe('isRootManifest high-bit inode identity (RF-1.7)', () => {
    itPosixRoot('does not treat root vs subpackage manifests as the same when Number inodes collide', () => {
        const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'awm-root-manifest-')));
        try {
            const rootManifest = path.join(tmp, '.awm', 'sensors.json');
            const subManifest = path.join(tmp, 'packages', 'app', '.awm', 'sensors.json');
            fs.mkdirSync(path.dirname(rootManifest), { recursive: true });
            fs.mkdirSync(path.dirname(subManifest), { recursive: true });
            fs.writeFileSync(rootManifest, '{"v":1}');
            fs.writeFileSync(subManifest, '{"v":1}');
            const inoRoot = (1n << 63n) + 300n;
            const inoSub = (1n << 63n) + 900n;
            expect(Number(inoRoot) === Number(inoSub)).toBe(true);

            const stat = jest.spyOn(fs, 'statSync').mockImplementation(((p: fs.PathLike, opts?: { bigint?: boolean }) => {
                const ino = String(p).includes(`${path.sep}packages${path.sep}`) ? inoSub : inoRoot;
                if (opts && opts.bigint === true) {
                    return { dev: 1n, ino, isFile: () => true, isDirectory: () => false } as unknown as fs.BigIntStats;
                }
                return { dev: 1, ino: Number(ino), isFile: () => true, isDirectory: () => false } as unknown as fs.Stats;
            }) as unknown as typeof fs.statSync);

            try {
                expect(isRootManifest(tmp, subManifest)).toBe(false);
            } finally {
                stat.mockRestore();
            }
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });
});

describe('strict late commit (VAL-05): a receipt certifies the verified commit and nothing after it', () => {
    const now = () => new Date('2026-10-17T12:00:00.000Z');
    const REL = 'docs/changes/2026-10-17-rec.md';
    /** A feature branch with a record created over `receipt` for its verified commit, filled and committed. */
    const recordOver = (receipt: (head: string) => SensorReceipt): void => {
        g('checkout', '-q', '-b', 'feat/x');
        repo.commit({ 'src/a.ts': 'export const a = 1;\n' }, 'feat(changes): a');
        writeReceipt(root, receipt(g('rev-parse', 'HEAD')));
        expect(runChangeNew(root, 'rec', {}, { now }).code).toBe(0);
        const file = path.join(root, ...REL.split('/'));
        repo.commit({ [REL]: fs.readFileSync(file, 'utf8').split(PENDING_MARKER).join('filled') }, 'docs(changes): rec');
    };
    const current = (head: string): SensorReceipt => buildReceipt({
        commit: head, ranAt: '2026-10-17T11:00:00.000Z', cliVersion: '9.25.0',
        output: { overall: 'pass', sensors: [{ name: 'lint', status: 'pass', errors: [] }] } as never,
    });
    /** What an earlier CLI wrote when every sensor declared inputs: the form that used to relax late paths. */
    const measured = (head: string): SensorReceipt => {
        const body = {
            schema: 2 as const, commit: head, ranAt: '2026-10-17T11:00:00.000Z', cliVersion: '9.24.3',
            overall: 'pass' as const, sensors: { lint: 'pass' as const },
            measurements: {
                lint: {
                    inputs: ['src/**/*.ts'], packageRootRel: '', inputDigest: `sha256:${'1'.repeat(64)}`,
                    sensorFingerprint: `sha256:${'2'.repeat(64)}`, measuredPaths: ['src/a.ts'],
                },
            },
            alwaysMeasuredPaths: ['.awm/sensors.baseline.json'],
        };
        return { ...body, digest: computeReceiptDigest(body) };
    };
    const validate = () => {
        const result = runChangeValidate(root, undefined, { json: true });
        const report = JSON.parse(result.stdout) as { state: string; records: Array<{ diagnostics: Array<{ code: string; message: string }> }> };
        const late = report.records[0].diagnostics.filter((d) => d.code === 'code-changed-after-verification');
        return { state: report.state, lateAfterVerified: late.map((d) => d.message).join('\n') };
    };

    describe.each([['a current receipt', current], ['a receipt carrying measurements', measured]])('%s', (_name, receipt) => {
        test('the record itself, committed after the run, is not late', () => {
            recordOver(receipt);
            expect(validate()).toEqual({ state: 'valid', lateAfterVerified: '' });
        });

        test.each([
            ['a file outside every declared pattern', 'banned.json'],
            ['documentation', 'README.md'],
            ['the audit log', 'docs/awm/audit/run.jsonl'],
            ['a file next to the records', 'docs/changes-notes.md'],
        ])('%s voids it', (_what, late) => {
            recordOver(receipt);
            repo.commit({ [late]: '{}\n' }, 'chore: late');
            const { state, lateAfterVerified } = validate();
            expect(state).toBe('invalid');
            expect(lateAfterVerified).toContain(late);
        });
    });
});

describe('an unfinished run certifies nothing (CAC-03)', () => {
    test('a pass left by suppressing the findings of a cut-short run gets no receipt', () => {
        const pre = captureReceiptPrecondition(root);
        const cutShort = {
            overall: 'pass' as const,
            manifestPath: output.manifestPath,
            sensors: [{ name: 'lint', status: 'pass' as const, errors: [], incomplete: 'timeout after 1ms', baselineCount: 1 }],
        };
        expect(finalizeRunReceipt(pre, cutShort)).toMatch(/did not finish/);
        expect(readReceipt(root, g('rev-parse', 'HEAD'))).toEqual({ ok: false, code: 'receipt-missing' });
    });
});


// S9: the run record grows while the cycle runs; it must not withhold the receipt of its own commit.
describe('the appends of the current run do not withhold a receipt', () => {
    const append = (runId: string) => appendRunEvents(root, runId, 'cli', [check(crypto.randomUUID())]);
    const run = (): string => {
        const { runId } = openRun(root, openOptions());
        bindRun(root, runId, '.');
        g('add', '-A');
        g('commit', '-q', '-m', 'docs: audit');
        return runId;
    };

    test('before the run, during it, and after it', () => {
        const runId = run();
        append(runId);
        const pre = captureReceiptPrecondition(root);
        expect(pre).toMatchObject({ eligible: true });
        append(runId);
        expect(finalizeReceipt(pre, output)).toBe('');
    });

    test('a hand edit of that file still withholds it', () => {
        const runId = run();
        fs.appendFileSync(path.join(root, 'docs', 'awm', 'audit', `${runId}.jsonl`), '{"foreign":true}\n');
        expect(captureReceiptPrecondition(root)).toMatchObject({ eligible: false });
    });
});

// S9 (design 6.1): a certified seal consumes the complete receipt of this commit, produced under this run.
describe('bound approval: the certified seal consumes the receipt of its own run', () => {
    let native: NativeRepo;
    const manifest = (args: string[]) => JSON.stringify({
        schemaVersion: 3, mode: 'project-sensors',
        sensors: { check: { source: 'project', enabled: true, command: { executable: 'node', resolution: 'path', args }, fast: true } },
    });
    const commitManifest = (command: string[]): void => {
        fs.mkdirSync(path.join(native.root, '.awm'), { recursive: true });
        fs.writeFileSync(path.join(native.root, '.awm', 'sensors.json'), manifest(command));
        native.git('add', '-f', '.awm/sensors.json');
        native.git('add', '-A');
        native.git('commit', '-q', '--allow-empty', '-m', 'chore: sensors');
    };
    const sensors = () => runCli(['sensors', 'run'], native.root);
    const seal = () => sealCycle(native.root, native.runId);
    beforeEach(() => { native = makeNativeRepo(); commitManifest(['--version']); });
    afterEach(() => { native.cleanup(); });

    test('no receipt for this commit, no seal', () => {
        accreditReviews(native.root, native.runId);
        expect(seal()).toEqual({ status: 'rejected', reasons: ['sensors-receipt-missing'], details: expect.any(Array) });
    });

    test('a run that negotiated the protocol keeps refusing hidden files once the registry is gone', () => {
        native.cleanup();
        const negotiated = makeNativeRepo({ negotiated: true });
        native = negotiated;
        negotiated.registry!.remove();
        native.git('update-index', '--skip-worktree', 'README.md');
        fs.writeFileSync(path.join(native.root, 'README.md'), 'hidden');

        expect(captureReceiptPrecondition(native.root)).toMatchObject({ eligible: false, reason: expect.stringContaining('README.md') });
    });

    test('a passing receipt produced by this run certifies it', () => {
        expect(sensors().status).toBe(0);
        accreditReviews(native.root, native.runId);
        const head = native.git('rev-parse', 'HEAD');
        const receipt = readReceipt(native.root, head);
        if (!receipt.ok) throw new Error(receipt.code);
        expect(seal()).toMatchObject({
            status: 'sealed', approval: { level: 'certified', commit: head, sensors: { overall: 'pass', receiptDigest: receipt.receipt.digest } },
        });
    });

    test('a receipt that another run produced, or that was never bound, cannot seal', () => {
        expect(sensors().status).toBe(0);
        closeRun(native.root, native.runId);
        const second = openRun(native.root, openOptions()).runId;
        bindRun(native.root, second, '.');
        native.git('add', '-A');
        native.git('commit', '-q', '-m', 'docs: audit');
        // The first run's receipt answers for the earlier commit only; rewrite one for this commit without this run.
        const head = native.git('rev-parse', 'HEAD');
        writeReceipt(native.root, buildReceipt({ commit: head, ranAt: '2026-12-24T00:00:00.000Z', cliVersion: '1.0.0', output: { overall: 'pass', sensors: [{ name: 'check', status: 'pass', errors: [] }] } }));
        accreditReviews(native.root, second);
        expect(sealCycle(native.root, second)).toEqual({ status: 'rejected', reasons: ['sensors-receipt-unbound'], details: expect.any(Array) });
    });

    test('a failing verdict denies the seal instead of degrading it to limited', () => {
        commitManifest(['-e', 'process.exit(1)']);
        expect(sensors().status).not.toBe(0);
        accreditReviews(native.root, native.runId);
        const outcome = seal();
        expect(outcome.status).toBe('rejected');
        expect((outcome as { reasons: string[] }).reasons[0]).toMatch(/^sensors-receipt-(failed|missing)$/);
    });
});
