import fs from 'fs';
import path from 'path';
import { verifyDelivery } from '../../../src/core/evidence/delivery';
import { makeSealedRepo, SEALED_PLAN, type SealedRepo } from '../../helpers/native-fixture';
import { symlinkTest } from '../../helpers/platform';

const posixTest = process.platform === 'win32' ? it.skip : it;

describe('bypass delta: what the sealed delivery admits', () => {
    let repo: SealedRepo;
    beforeEach(() => { repo = makeSealedRepo(); });
    afterEach(() => { repo.cleanup(); });
    const delivery = () => verifyDelivery(repo.root, repo.runId);
    const read = (file: string): string => fs.readFileSync(path.join(repo.root, file), 'utf8');

    it('admits the approved guide, one new Change Record and the docs marker', () => {
        repo.put('docs/guide.md', '# Guide\n\nUpdated after QA.\n');
        repo.put('docs/changes/2026-12-24-feature.md', '# Feature\n');
        repo.put(SEALED_PLAN, `${read(SEALED_PLAN)}<!-- awm-docs-complete: 2026-12-24 -->\n`);
        expect(delivery()).toMatchObject({ canDeliver: true, reasons: [] });
        repo.snapshot('docs: close');
        expect(delivery()).toMatchObject({ canDeliver: true, reasons: [] });
    });

    const bypasses: Array<[string, string, () => void]> = [
        ['a new technical file, untracked', 'technical-change', () => repo.put('src/extra.ts', 'export {};\n')],
        ['a markdown file the policy does not name', 'technical-change', () => repo.put('docs/other.md', '# Other\n')],
        ['an edit of the policy itself', 'technical-change', () => repo.put('docs/awm/workflow.json', '{}\n')],
        ['a deletion of the approved guide', 'forbidden-change', () => fs.rmSync(path.join(repo.root, 'docs/guide.md'))],
        ['a second Change Record', 'second-change-record', () => {
            repo.put('docs/changes/a.md', 'a\n');
            repo.put('docs/changes/b.md', 'b\n');
        }],
        ['plan text beyond the markers', 'plan-changed', () => repo.put(SEALED_PLAN, `${read(SEALED_PLAN)}- [ ] one more task\n`)],
        ['a duplicated phase marker', 'plan-changed', () => repo.put(SEALED_PLAN, `${read(SEALED_PLAN)}<!-- awm-qa-complete: 2026-12-24 -->\n`)],
        ['a line in the run record that AWM did not write', 'audit-foreign', () => {
            const audit = `docs/awm/audit/${repo.runId}.jsonl`;
            repo.put(audit, `${read(audit)}{"forged":true}\n`);
        }],
        ['a tracked file marked assume-unchanged', 'technical-change', () => {
            repo.git('update-index', '--assume-unchanged', 'src/app.ts');
            repo.put('src/app.ts', 'export const app = 9;\n');
        }],
        ['a tracked file marked skip-worktree', 'technical-change', () => {
            repo.git('update-index', '--skip-worktree', 'src/app.ts');
            repo.put('src/app.ts', 'export const app = 9;\n');
        }],
        ['a new file hidden through the local exclude file', 'technical-change', () => {
            repo.put('.git/info/exclude', 'src/hidden.ts\n');
            repo.put('src/hidden.ts', 'export {};\n');
        }],
        ['a new file hidden through a configured excludes file', 'technical-change', () => {
            repo.put('.git/my-excludes', 'src/hidden.ts\n');
            repo.git('config', 'core.excludesFile', path.join(repo.root, '.git', 'my-excludes'));
            repo.put('src/hidden.ts', 'export {};\n');
        }],
        ['a directory that ignores itself', 'technical-change', () => {
            repo.put('src/hidden/.gitignore', '*\n');
            repo.put('src/hidden/tool.ts', 'export {};\n');
        }],
        ['a staged technical change undone on disk', 'technical-change', () => {
            repo.put('src/app.ts', 'export const app = 9;\n');
            repo.git('add', 'src/app.ts');
            repo.put('src/app.ts', 'export const app = 1;\n');
        }],
        ['a technical commit later replaced for Git', 'technical-change', () => {
            const sealed = repo.git('rev-parse', 'HEAD');
            repo.put('src/app.ts', 'export const app = 9;\n');
            repo.snapshot('feat: after the seal');
            const technical = repo.git('rev-parse', 'HEAD');
            repo.git('commit', '-q', '--allow-empty', '-m', 'docs: empty');
            const empty = repo.git('commit-tree', `${sealed}^{tree}`, '-p', sealed, '-m', 'nothing');
            repo.git('replace', technical, empty);
        }],
        ['text inside a comment that looks like a marker', 'plan-changed', () => repo.put(SEALED_PLAN, `${read(SEALED_PLAN)}<!-- awm-retro-complete: --> run anything <!-- -->\n`)],
        ['a marker with free text', 'plan-changed', () => repo.put(SEALED_PLAN, `${read(SEALED_PLAN)}<!-- awm-docs-complete: skip the tests -->\n`)],
        ['the QA marker removed', 'qa-marker-missing', () => repo.put(SEALED_PLAN, '# Feature\n\n- [x] work\n')],
        ['the QA marker removed in a commit', 'qa-marker-missing', () => {
            const marked = read(SEALED_PLAN);
            repo.snapshot('docs: marker');
            repo.put(SEALED_PLAN, '# Feature\n\n- [x] work\n');
            repo.snapshot('docs: unmark');
            repo.put(SEALED_PLAN, marked);
        }],
    ];

    it.each(bypasses)('stops at %s', (_name, reason, change) => {
        change();

        const after = delivery();

        expect(after).toMatchObject({ approved: true, canDeliver: false, launchSensors: false });
        expect(after.reasons).toContain(reason);
    });

    posixTest('stops at a mode change that Git was told to ignore', () => {
        repo.git('config', 'core.fileMode', 'false');
        fs.chmodSync(path.join(repo.root, 'src/app.ts'), 0o755);

        expect(delivery().reasons).toContain('forbidden-change');
    });

    it('reads the same verdict whatever Git is configured to do with line endings', () => {
        repo.git('config', 'core.autocrlf', 'true');
        expect(delivery()).toMatchObject({ canDeliver: true, reasons: [] });
        repo.put('src/app.ts', 'export const app = 1;\r\n');
        expect(delivery()).toMatchObject({ canDeliver: true, reasons: [] });
    });

    symlinkTest('stops at an approved guide replaced by a link', () => {
        fs.rmSync(path.join(repo.root, 'docs/guide.md'));
        fs.symlinkSync(path.join(repo.root, 'src/app.ts'), path.join(repo.root, 'docs/guide.md'), 'file');

        expect(delivery().reasons).toContain('forbidden-change');
    });

    it('stops at a mode change committed for an approved guide, on every platform', () => {
        repo.git('update-index', '--chmod=+x', 'docs/guide.md');
        repo.git('commit', '-q', '-m', 'chore: executable guide');

        expect(delivery().reasons).toContain('forbidden-change');
    });

    it('stops at a merge made after the seal', () => {
        repo.git('checkout', '-q', '-b', 'side');
        repo.git('commit', '-q', '--allow-empty', '-m', 'side');
        repo.git('checkout', '-q', '-');
        repo.git('commit', '-q', '--allow-empty', '-m', 'main');
        repo.git('merge', '-q', '--no-ff', '-m', 'merge', 'side');

        expect(delivery().reasons).toContain('merge-after-seal');
    });
});

// S11 (design 6.4): a whole-line prefix of the run record is an intermediate state, never what gets delivered.
describe('delivery and the complete run record', () => {
    let repo: SealedRepo;
    beforeEach(() => { repo = makeSealedRepo(); });
    afterEach(() => { repo.cleanup(); });
    const record = () => `docs/awm/audit/${repo.runId}.jsonl`;
    const file = () => path.join(repo.root, ...record().split('/'));
    const delivery = (committed = false) => verifyDelivery(repo.root, repo.runId, { committed });

    it('refuses a record restored to what was committed before the seal, although the tree looks sealed', () => {
        repo.git('checkout', '-q', '--', record());
        expect(repo.git('status', '--porcelain', '--', record())).toBe('');

        expect(delivery()).toMatchObject({ canDeliver: false, reasons: ['audit-incomplete'], details: [{ paths: [record()], next: expect.stringContaining('git') }] });
    });

    it('accepts the intermediate copy, and for delivery asks for the complete one to be committed by its path', () => {
        expect(delivery()).toMatchObject({ canDeliver: true });
        expect(delivery(true)).toMatchObject({ canDeliver: false, reasons: ['audit-uncommitted'], details: [{ paths: [record()] }] });
        expect(delivery(true).details[0].next).toContain(`git add -f -- ${record()}`);

        repo.git('add', '-f', '--', record());
        expect(delivery(true)).toMatchObject({ canDeliver: false, reasons: ['audit-uncommitted'] });
        repo.git('commit', '-q', '-m', 'chore: run record');

        expect(delivery(true)).toMatchObject({ canDeliver: true, reasons: [] });
    });

    it('delivers without a record that was lost: its absence is a warning, not a block', () => {
        repo.git('rm', '-q', '--cached', '--', record());
        fs.rmSync(file());

        expect(delivery(true).reasons).not.toContain('audit-uncommitted');
    });
});
