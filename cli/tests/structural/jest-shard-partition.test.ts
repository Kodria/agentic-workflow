// CI runs the suite as `jest --shard=i/N`, one job per shard. A file that no shard takes would stop being tested without
// any job turning red, so the partition is proved here for every shard count the workflows use: over the real files,
// through the real sequencer, and once through the Jest CLI to show the config is wired to it.
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import yaml from 'js-yaml';

const CLI_ROOT = path.resolve(__dirname, '..', '..');

interface FakeTest { path: string; context: { config: { rootDir: string } } }
const Sequencer = require('../../jest.sequencer.js') as new (options: unknown) => {
    shard(tests: FakeTest[], shard: { shardIndex: number; shardCount: number }): FakeTest[];
};

/** The shard counts of both workflows, one of each. */
function shardCounts(): number[] {
    const counts = ['ci.yml', 'release.yml'].flatMap((name) => {
        const workflow = yaml.load(fs.readFileSync(path.join(CLI_ROOT, '..', '.github', 'workflows', name), 'utf8')) as {
            jobs: { test: { strategy: { matrix: { include: Array<{ shards: number }> } } } };
        };
        return workflow.jobs.test.strategy.matrix.include.map((leg) => leg.shards);
    });
    return [...new Set(counts)].sort((a, b) => a - b);
}

/** Every *.test.ts under cli/tests, relative to cli, with `/`. */
function suiteFiles(): string[] {
    const found: string[] = [];
    const walk = (directory: string): void => {
        for (const entry of fs.readdirSync(path.join(CLI_ROOT, directory), { withFileTypes: true })) {
            if (entry.isDirectory()) walk(`${directory}/${entry.name}`);
            else if (entry.name.endsWith('.test.ts')) found.push(`${directory}/${entry.name}`);
        }
    };
    walk('tests');
    return found.sort();
}

function partition(files: string[], shardCount: number): string[][] {
    const tests = files.map((file) => ({ path: path.join(CLI_ROOT, file), context: { config: { rootDir: CLI_ROOT } } }));
    return Array.from({ length: shardCount }, (_, index) =>
        new Sequencer({ contexts: [], globalConfig: {} })
            .shard(tests, { shardIndex: index + 1, shardCount })
            .map((test) => path.relative(CLI_ROOT, test.path).split(path.sep).join('/')));
}

function listTests(...args: string[]): string[] {
    const jest = path.join(CLI_ROOT, 'node_modules', 'jest', 'bin', 'jest.js');
    return execFileSync(process.execPath, [jest, '--listTests', ...args], { cwd: CLI_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
        .split('\n').map((line) => line.trim()).filter(Boolean)
        .map((file) => path.relative(CLI_ROOT, file).split(path.sep).join('/')).sort();
}

describe('jest shard partition', () => {
    const files = suiteFiles();

    it('gives every test file to exactly one shard, for every shard count in CI', () => {
        expect(files.length).toBeGreaterThan(400);
        expect(shardCounts().length).toBeGreaterThan(1);
        // Files the weights have never heard of, as tomorrow's will be.
        const all = [...files, 'tests/zz-added-later.test.ts', 'tests/core/aa-added-later.test.ts'];
        for (const count of shardCounts()) {
            expect(partition(all, count).flat().sort()).toEqual([...all].sort());
        }
    });

    it('does not depend on the order the files were found in', () => {
        const count = Math.max(...shardCounts());
        expect(partition([...files].reverse(), count)).toEqual(partition(files, count));
    });

    it('is the partition `jest --shard` runs', () => {
        const all = listTests();
        expect(all).toEqual(files);
        const count = 3;
        const expected = partition(files, count).map((shard) => [...shard].sort());
        const listed = expected.map((_, index) => listTests(`--shard=${index + 1}/${count}`));
        expect(listed).toEqual(expected);
    }, 300_000);
});
