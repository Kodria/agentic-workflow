// S11 (QA-06, PRO-01): what the delivery would refuse afterwards is refused before the record is written.
import fs from 'fs';
import path from 'path';
import { runChangeNew, runChangeValidate } from '../../../src/commands/change';
import { applyRecord } from '../../../src/core/evidence/finish';
import { recordRefusal } from '../../../src/core/evidence/delivery';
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
const narrate = (file = record): void => {
    repo.put(file, read(file).split(PENDING_MARKER).join('filled'));
    repo.git('add', '--', file);
    repo.git('commit', '-q', '-m', 'docs: record');
};
const other = 'docs/changes/2026-10-17-other.md';
/** The delivery base takes what `from` holds as one commit of its own: neither line contains the other. */
const squash = (from = 'HEAD'): void => {
    repo.git('branch', '-f', 'main', repo.git('commit-tree', `${from}^{tree}`, '-p', repo.git('rev-parse', 'main'), '-m', 'feat: squashed'));
};
const validate = (opts: { base?: string } = {}, file?: string): CommandResult => runChangeValidate(repo.root, file, { strict: true, ...opts });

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

    // Delivered by squash after the second close: on the base branch, though not in the merge base, it is history.
    const delivered = read();
    squash();
    for (const opts of [{}, { base: 'main' }]) {
        const refreshed = runChangeNew(repo.root, 'feature', { refresh: true, ...opts }, { now });
        expect(refreshed).toMatchObject({ code: 2, stdout: '' });
        expect(refreshed.stderr).toContain('technical-change');
    }
    expect(applyRecord(repo.root, repo.runId, { path: record, priorDigest: bytesDigest(Buffer.from(delivered)), content: delivered.replace('filled', 'rewritten') }))
        .toMatchObject({ status: 'rejected', reasons: ['record-not-authorized'] });
    expect(read()).toBe(delivered);
    expect(create('other')).toMatchObject({ code: 0, stderr: '' });
    narrate(other);
    // The delivered record, identical to the one of the base, does not fail the one of the branch.
    for (const opts of [{}, { base: 'main' }]) {
        const checked = validate(opts);
        expect(checked).toMatchObject({ code: 0 });
        expect(checked.stdout).toContain(other);
        expect(checked.stdout).not.toContain(record);
    }
});

it('keeps the history the base took by squash before the rework, on every path that writes or judges a record', () => {
    certified();
    expect(create()).toMatchObject({ code: 0 });
    narrate();
    squash();
    repo = rework();
    const delivered = read();
    const rewritten = delivered.replace('filled', 'rewritten');

    expect(create('feature', { refresh: true }).stderr).toContain('technical-change');
    expect(applyRecord(repo.root, repo.runId, { path: record, priorDigest: bytesDigest(Buffer.from(delivered)), content: rewritten }))
        .toMatchObject({ status: 'rejected', reasons: ['record-not-authorized'] });
    expect(read()).toBe(delivered);
    // Nothing of its own yet: the delivered record is not the record of this branch.
    expect(validate().stdout).toContain('record-missing');
    expect(validate().stdout).toContain('is already delivered on the delivery base');
    expect(create('other')).toMatchObject({ code: 0, stderr: '' });
    narrate(other);
    expect(validate()).toMatchObject({ code: 0 });

    // Changed on the base after its delivery, while the seal of the branch still holds: the history itself refuses.
    repo.git('checkout', '-q', 'main');
    repo.put(record, delivered.replace('filled', 'corrected'));
    repo.git('commit', '-q', '-m', 'docs: correct history', '--', record);
    repo.git('checkout', '-q', 'feat/a');
    // A derived field out of date, so that the refresh of the branch's own record has something to write.
    const narrated = read(other);
    repo.put(other, narrated.replace(/^type: .*$/m, 'type: chore'));
    const before = records();
    for (const refused of [create('third'), create('other', { refresh: true })]) {
        expect(refused).toMatchObject({ code: 2, stdout: '' });
        expect(refused.stderr).toContain('delivered-record-changed');
    }
    expect(records()).toEqual(before);
    // The way out the refusal names, and then the record of the branch is refreshed as usual.
    const restore = (): void => {
        repo.git('checkout', '-q', 'main', '--', record);
        repo.git('commit', '-q', '-m', 'docs: take the history of the base', '--', record);
    };
    restore();
    expect(create('other', { refresh: true })).toMatchObject({ code: 0, stderr: '' });
    expect(read(other)).toBe(narrated);

    // A history the branch holds with other content is not hidden by its name.
    repo.put(record, rewritten);
    repo.git('commit', '-q', '-m', 'docs: rewrite history', '--', record);
    for (const checked of [validate(), validate({}, record)]) {
        expect(checked).toMatchObject({ code: 2 });
        expect(checked.stdout).toContain('delivered-record-changed');
    }
    restore();
    expect(validate()).toMatchObject({ code: 0 });
    // Removing it is refused before the next write too.
    const range = { mergeBase: repo.git('merge-base', 'main', 'HEAD'), tip: repo.git('rev-parse', 'main') };
    fs.rmSync(path.join(repo.root, record));
    expect(recordRefusal(repo.root, repo.runId, other, range)).toEqual({ reason: 'delivered-record-changed', paths: [record], held: true });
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
