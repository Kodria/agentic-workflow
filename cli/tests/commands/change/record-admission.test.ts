// S11 (QA-06, PRO-01): what the delivery would refuse afterwards is refused before the record is written.
import fs from 'fs';
import path from 'path';
import { runChangeNew, runChangeValidate } from '../../../src/commands/change';
import { applyRecord } from '../../../src/core/evidence/finish';
import { bytesDigest } from '../../../src/core/evidence/write-policy';
import { PENDING_MARKER } from '../../../src/core/changes/types';
import type { CommandResult } from '../../../src/core/command-result';
import { closeCycle, makeSealedRepo, sealRework, type SealedRepo } from '../../helpers/native-fixture';

let repo: SealedRepo;
afterEach(() => { repo.cleanup(); });

const now = () => new Date('2026-10-17T12:00:00.000Z');
const record = 'docs/changes/2026-10-17-feature.md';
const create = (slug = 'feature', opts: { base?: string; refresh?: boolean } = {}): CommandResult =>
    runChangeNew(repo.root, slug, { base: 'main', ...opts }, { now });
const read = (file = record): string => fs.readFileSync(path.join(repo.root, file), 'utf8');
const filled = (): string => read().split(PENDING_MARKER).join('filled');
/** Every record on disk, with its bytes. */
const records = (): Record<string, string> => Object.fromEntries(fs.readdirSync(path.join(repo.root, 'docs/changes'))
    .map((name) => [name, read(`docs/changes/${name}`)]));
const narrate = (): void => { repo.put(record, filled()); repo.git('add', '--', record); repo.git('commit', '-q', '-m', 'docs: record'); };

function certified(options: Parameters<typeof makeSealedRepo>[0] = {}): SealedRepo {
    repo = makeSealedRepo({ certified: true, negotiated: true, branch: 'feat/a', ...options });
    closeCycle(repo);
    return repo;
}
const rework = (): SealedRepo => {
    const next = sealRework(repo, () => { repo.put('src/app.ts', 'export const app = 2;\n'); repo.snapshot('feat: next'); });
    closeCycle(next);
    return next;
};

it('refuses a second record before writing it, and lets the rework of the one of the branch refresh it', () => {
    certified();
    expect(create()).toMatchObject({ code: 0, stderr: '' });
    const before = records();

    const second = create('second');

    expect(second).toMatchObject({ code: 2, stdout: '' });
    expect(second.stderr).toContain('second-change-record');
    expect(second.stderr).toContain(record);
    expect(records()).toEqual(before);

    narrate();
    repo = rework();
    expect(create('feature', { refresh: true })).toMatchObject({ code: 0, stderr: '' });
});

it('counts the record a branch already carries from an earlier seal, unless the base branch has it too', () => {
    certified();
    expect(create()).toMatchObject({ code: 0 });
    narrate();
    repo = rework();
    const before = records();

    const second = create('other');

    expect(second).toMatchObject({ code: 2, stdout: '' });
    expect(second.stderr).toContain('second-change-record');
    expect(second.stderr).toContain(record);
    expect(records()).toEqual(before);

    // Delivered by squash the record is on the base branch, though not in the merge base: it no longer counts.
    const main = repo.git('rev-parse', 'main');
    repo.git('branch', '-f', 'main', repo.git('commit-tree', 'HEAD^{tree}', '-p', main, '-m', 'feat: squashed'));
    expect(create('other')).toMatchObject({ code: 0, stderr: '' });
    fs.rmSync(path.join(repo.root, 'docs/changes/2026-10-17-other.md'));
    repo.git('branch', '-f', 'main', main);

    expect(create('feature', { refresh: true })).toMatchObject({ code: 0, stderr: '' });
    narrate();
    expect(runChangeValidate(repo.root, undefined, { base: 'main', strict: true })).toMatchObject({ code: 0 });
});

it('refuses to refresh a record the delivery base already carries, leaving its bytes, and takes a new one', () => {
    certified();
    expect(create()).toMatchObject({ code: 0 });
    narrate();
    repo.git('branch', '-f', 'main', 'HEAD');
    repo.git('checkout', '-q', '-b', 'feat/b');
    repo = rework();
    const before = records();

    const refreshed = create('feature', { refresh: true });

    expect(refreshed).toMatchObject({ code: 2, stdout: '' });
    expect(refreshed.stderr).toMatch(/^cycle-not-deliverable: .*technical-change/);
    expect(refreshed.stderr).toContain('awm change new <slug>');
    expect(records()).toEqual(before);
    expect(create('legit')).toMatchObject({ code: 0, stderr: '' });
});

it('refuses a narrative under a base whose derived fields the record does not hold, before writing', () => {
    certified({ beforeSeal: (built) => {
        built.git('branch', 'parent', 'HEAD');
        built.put('src/other.ts', 'export const other = 2;\n');
        built.snapshot('fix: another file');
    } });
    repo.git('tag', 'v-parent', 'parent');
    expect(create('feature', { base: 'parent' })).toMatchObject({ code: 0, stderr: '' });
    const before = read();
    const apply = (base: string) => applyRecord(repo.root, repo.runId, { path: record, priorDigest: bytesDigest(Buffer.from(read())), content: filled() }, base);

    const refused = apply('main');

    expect(refused).toMatchObject({ status: 'rejected', reasons: ['record-base-mismatch'] });
    const next = (refused as { details: Array<{ next: string }> }).details[0].next;
    expect(next).toMatch(/type, scope, semver, modules/);
    expect(next).toContain('awm change new feature --refresh --base main');
    expect(read()).toBe(before);
    // Any name of the base the record was derived from is that base.
    expect(apply(repo.git('rev-parse', 'parent'))).toMatchObject({ status: 'applied' });
    repo.put(record, before);
    expect(apply('v-parent')).toMatchObject({ status: 'applied' });
    // And the way the refusal names leads out.
    expect(create('feature', { refresh: true })).toMatchObject({ code: 0, stderr: '' });
    expect(apply('main')).toMatchObject({ status: 'applied' });
    narrate();
    expect(runChangeValidate(repo.root, undefined, { base: 'main', strict: true })).toMatchObject({ code: 0 });
});
