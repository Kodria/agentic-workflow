import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';
import { bindRun, observeEvent, openRun } from '../../../src/core/audit/binding';
import { readRun } from '../../../src/core/audit/read';
import { auditLines, check, makeAuditRepo, openOptions, type AuditRepo } from '../../helpers/audit-fixture';

test('.awm (and therefore .awm/ledger) is gitignored — raw ledger never committed', () => {
    const gitignore = fs.readFileSync(path.join(__dirname, '../../../../.gitignore'), 'utf-8');
    const lines = gitignore.split('\n').map(l => l.trim());
    // D-024: managed block uses `.awm/*` (with allowlist exceptions), not a bare `.awm` / `.awm/`.
    const coversAwm =
        lines.includes('.awm/*') ||
        lines.includes('.awm') ||
        lines.includes('.awm/') ||
        lines.includes('.awm/ledger') ||
        lines.includes('.awm/ledger/');
    expect(coversAwm).toBe(true);
});

describe('execution audit — versioned file versus local state (VAL-09, PEN-01)', () => {
    let repo: AuditRepo; let clone: string;
    beforeEach(() => { repo = makeAuditRepo(); clone = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'awm-clone-'))); });
    afterEach(() => { fs.rmSync(clone, { recursive: true, force: true }); repo.cleanup(); });

    const tracked = (root: string): string[] =>
        execFileSync('git', ['ls-files', '--', 'docs/awm/audit', '.git/awm'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);

    test('clean checkout: a fresh clone keeps exactly one tracked file per run, readable without local state', () => {
        const run = openRun(repo.root, openOptions());
        const destination = repo.worktree('feat/audit');
        bindRun(repo.root, run.runId, destination);
        observeEvent(destination, run.runId, check('op-1'));
        repo.git('-C', destination, 'add', `docs/awm/audit/${run.runId}.jsonl`);
        repo.git('-C', destination, 'commit', '-q', '-m', 'chore: audit');
        repo.git('clone', '-q', '-b', 'feat/audit', repo.root, clone);

        const trackedAuditPaths = tracked(clone);
        const sourceAuditPaths = tracked(repo.root);
        expect(trackedAuditPaths).toEqual([`docs/awm/audit/${run.runId}.jsonl`]);
        expect(sourceAuditPaths).toEqual([]);
        expect(fs.existsSync(path.join(repo.root, 'docs'))).toBe(false);
        expect(fs.existsSync(path.join(clone, '.git', 'awm'))).toBe(false);
        const read = readRun(clone, run.runId);
        expect(read.custody).toBe('none');
        expect(read.diagnostics).toEqual([]);
        expect(read.events.map((e) => e.eventId)).toEqual(auditLines(destination, run.runId).map((e) => e.eventId));
    });

    test('file contract: UUID path, closed awm-audit/v1 envelope, local state outside the tree and no new CI', () => {
        const run = openRun(repo.root, openOptions());
        expect(run.runId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        // Pending: the queue is private local state, the tree stays clean.
        expect(repo.git('status', '--porcelain', '--untracked-files=all')).toBe('');
        bindRun(repo.root, run.runId, repo.root);
        expect(repo.git('status', '--porcelain', '--untracked-files=all')).toBe(`?? docs/awm/audit/${run.runId}.jsonl`);
        for (const event of auditLines(repo.root, run.runId)) {
            expect(Object.keys(event)).toEqual(['schema', 'runId', 'branch', 'commit', 'seq', 'eventId', 'ts', 'origin', 'producer', 'operationId', 'ordinal', 'type', 'phase', 'step', 'candidate', 'ids', 'data']);
            expect(event.schema).toBe('awm-audit/v1');
        }
        const gitignore = fs.readFileSync(path.join(__dirname, '../../../../.gitignore'), 'utf-8');
        expect(gitignore.split('\n').filter((line) => line.startsWith('docs'))).toEqual([]);
    });
});
