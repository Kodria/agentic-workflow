import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import yaml from 'js-yaml';

const CLI_ROOT = path.resolve(__dirname, '..', '..');
const REPO_ROOT = path.resolve(CLI_ROOT, '..');

function readWorkflow(name: string): string {
    return fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', name), 'utf8').replace(/\r\n/g, '\n');
}

// Every platform's suite is dealt to N shard jobs (cli/jest.sequencer.js; the partition itself is proved in
// jest-shard-partition.test.ts). What the workflows must get right: each target runs shards 1..N of the same N, every
// shard runs the whole test command, once-per-platform steps run in shard 1 only, and any red shard blocks the release.
const TARGETS: Readonly<Record<string, string>> = {
    'linux-x64': 'ubuntu-latest', 'linux-arm64': 'ubuntu-24.04-arm', 'darwin-x64': 'macos-15-intel',
    'darwin-arm64': 'macos-15', 'win32-x64': 'windows-2022', 'win32-arm64': 'windows-11-arm',
};
const TEST_RUN = 'npx jest --bail --maxWorkers=2 --shard=${{ matrix.shard }}/${{ matrix.shards }}';
const ONCE_GUARD = 'matrix.shard == 1';
const UPLOAD_STEP = 'Upload native secure-fs artifact';
// The only steps that may skip a shard. Everything else, the test step above all, runs in every one.
const ONCE_PER_PLATFORM: Readonly<Record<string, string[]>> = {
    'ci.yml': [
        UPLOAD_STEP, 'Typecheck', 'Regenerate published sensor support matrix', 'Verify published sensor support matrix',
        'Install published R3 consumer', 'Accept published R3 consumer', 'Verify immutable published doctor provenance guard',
    ],
    'release.yml': [UPLOAD_STEP],
};
const MAX_CONCURRENT_JOBS = 20;
const MAX_CONCURRENT_MACOS_JOBS = 5;
const RELEASE_GATE = ['test'];
const RELEASE_COMMENT = ' # rojo en cualquier plataforma o shard no publica';

type Step = Record<string, unknown>;
type Job = Record<string, unknown> & { steps: Step[] };

function parseJobs(source: string): Record<string, Job> {
    const parsed = yaml.load(source) as { jobs?: Record<string, Job> } | null;
    expect(parsed?.jobs).toBeDefined();
    return parsed!.jobs!;
}

function getJob(jobs: Record<string, Job>, name: string): Job {
    const job = jobs[name];
    expect(job).toBeDefined();
    expect(Array.isArray(job.steps)).toBe(true);
    return job;
}

function keysOf(value: object): string[] {
    return Object.keys(value);
}

// The release job publishes only when every test job passed: no if, no
// continue-on-error, and needs is exactly the gating jobs in any order.
function assertReleaseGate(jobs: Record<string, Job>): void {
    const release = getJob(jobs, 'release');
    expect(keysOf(release)).not.toContain('if');
    expect(keysOf(release)).not.toContain('continue-on-error');
    for (const step of release.steps) {
        expect(keysOf(step)).not.toContain('continue-on-error');
    }
    expect(Array.isArray(release.needs)).toBe(true);
    const needs = release.needs as string[];
    expect(needs).toHaveLength(RELEASE_GATE.length);
    expect([...needs].sort()).toEqual([...RELEASE_GATE].sort());
}

interface Leg { os: string; target: string; shard: number; shards: number }

// Gate semantics are asserted on the parsed workflow, so key quoting or escaping
// cannot hide an if or a continue-on-error. Text is checked only where the exact
// text is the contract: the run line and the needs comment.
function assertShardedSuite(source: string, name: string): void {
    const workflow = source.replace(/\r\n/g, '\n');
    const jobs = parseJobs(source);
    const test = getJob(jobs, 'test');

    // The gating job neither tolerates failure nor skips, and a red shard does not cancel its siblings.
    expect(keysOf(test)).not.toContain('continue-on-error');
    expect(keysOf(test)).not.toContain('if');
    for (const step of test.steps) {
        expect(keysOf(step)).not.toContain('continue-on-error');
    }
    const strategy = test.strategy as { 'fail-fast'?: unknown; matrix: { include: Leg[] } };
    expect(strategy['fail-fast']).toBe(false);
    expect(keysOf(strategy.matrix)).toEqual(['include']);
    expect(test['runs-on']).toBe('${{ matrix.os }}');

    // Each platform runs shards 1..N, once each: a missing index would silently drop its files.
    const legs = strategy.matrix.include;
    for (const leg of legs) expect(keysOf(leg).sort()).toEqual(['os', 'shard', 'shards', 'target']);
    expect([...new Set(legs.map((leg) => leg.target))].sort()).toEqual(Object.keys(TARGETS).sort());
    for (const [target, os] of Object.entries(TARGETS)) {
        const own = legs.filter((leg) => leg.target === target);
        const count = own[0].shards;
        expect(own.map((leg) => [leg.os, leg.shards])).toEqual(own.map(() => [os, count]));
        expect(own.map((leg) => leg.shard).sort((a, b) => a - b)).toEqual(Array.from({ length: count }, (_, i) => i + 1));
    }
    expect(legs.length).toBeLessThanOrEqual(MAX_CONCURRENT_JOBS);
    expect(legs.filter((leg) => leg.os.startsWith('macos-')).length).toBeLessThanOrEqual(MAX_CONCURRENT_MACOS_JOBS);

    // One test step, unguarded, with the exact command.
    const testSteps = test.steps.filter((step) => /^Tests?$/.test(String(step.name)));
    expect(testSteps).toHaveLength(1);
    expect(testSteps[0]).toEqual({ name: testSteps[0].name, 'working-directory': 'cli', run: TEST_RUN });
    expect(workflow.split('\n')).toContain(`        run: ${TEST_RUN}`);

    // Guards: exactly the once-per-platform steps, so nothing else can skip a shard and no artifact uploads twice.
    const guarded = test.steps.filter((step) => keysOf(step).includes('if'));
    expect(guarded.map((step) => step.name)).toEqual(ONCE_PER_PLATFORM[name]);
    expect(guarded.map((step) => step.if)).toEqual(guarded.map(() => ONCE_GUARD));
    const uploads = test.steps.filter((step) => String(step.uses ?? '').includes('upload-artifact'));
    expect(uploads).toHaveLength(1);
    expect(uploads[0].name).toBe(UPLOAD_STEP);

    if (name === 'release.yml') {
        expect(keysOf(jobs)).not.toContain('windows-shards');
        assertReleaseGate(jobs);
        const releaseText = workflow.slice(workflow.search(/^  release:\n/m));
        expect(releaseText.match(/^    needs: [^\n]*$/m)?.[0]).toMatch(new RegExp(`${RELEASE_COMMENT}$`));
    } else {
        expect(keysOf(jobs)).not.toContain('release');
    }
}

// Rewrites the release job's inline `needs` list in the workflow text.
function rewriteReleaseNeeds(workflow: string, rewrite: (jobs: string[]) => string[]): string {
    const header = workflow.search(/^  release:\n/m);
    expect(header).toBeGreaterThanOrEqual(0);
    const head = workflow.slice(0, header);
    const tail = workflow.slice(header).replace(
        /^(    needs: )\[([^\]\n]*)\]/m,
        (_line, prefix: string, list: string) => `${prefix}[${rewrite(list.split(',').map((job) => job.trim())).join(', ')}]`,
    );
    return head + tail;
}

// Every bypass of the sharding or the release gate must make assertShardedSuite
// throw: a failed assertion or a mutated text that no longer parses as YAML.
function assertMutationsRejected(workflow: string, name: string): void {
    const jobLevel = (job: string, line: string) => workflow.replace(new RegExp(`^  ${job}:\\n`, 'm'), `  ${job}:\n    ${line}\n`);
    const inStep = (step: string, line: string) => workflow.replace(`      - name: ${step}\n`, `      - name: ${step}\n        ${line}\n`);
    const testStep = name === 'ci.yml' ? 'Test' : 'Tests';
    const run = /(run: npx jest --bail --maxWorkers=2 --shard=[^\n]+)(?=\n)/;
    const mutations = [
        // A dropped shard, a duplicated one, and a shard count the indexes do not reach.
        workflow.replace(/          - os: windows-11-arm\n            target: win32-arm64\n            shard: 7\n            shards: 7\n/, ''),
        workflow.replace(/(target: darwin-x64\n            shard: )2\n/, '$11\n'),
        workflow.replace(/(target: darwin-arm64\n            shard: 2\n            shards: )2\n/, '$13\n'),
        // A whole platform gone, and a shard past the concurrency limit.
        workflow.replace(/          - os: ubuntu-latest\n            target: linux-x64\n            shard: 1\n            shards: 1\n/, ''),
        workflow.replace(/(    runs-on: \$\{\{ matrix\.os \}\}\n)/, '          - os: ubuntu-latest\n            target: linux-x64\n            shard: 2\n            shards: 2\n$1'),
        // A second producer of the native artifact.
        workflow.replace(`      - name: ${UPLOAD_STEP}\n        if: ${ONCE_GUARD}\n`, `      - name: ${UPLOAD_STEP}\n`),
        workflow.replace('uses: actions/upload-artifact@v4', 'uses: actions/upload-artifact@v4\n      - uses: actions/upload-artifact@v4'),
        // Fail-fast would cancel sibling shards and hide their results.
        workflow.replace(/(  test:\n    strategy:\n      fail-fast: )false/, '$1true'),
        // A masked, narrowed or unsharded test run.
        workflow.replace(run, '$1; exit 0'),
        workflow.replace(run, '$1 --testPathIgnorePatterns=runner'),
        workflow.replace(run, 'run: npx jest --bail'),
        // Skipped steps or jobs, in any key quoting.
        inStep(testStep, 'if: matrix.shard == 1'),
        inStep(testStep, '"if": always()'),
        inStep(testStep, "'if': false"),
        inStep('Build test-only native addon', 'if: matrix.shard == 1'),
        jobLevel('test', '"if": always()'),
        jobLevel('test', "'if': false"),
        // Tolerated failures, in any key quoting, escaping or expression form.
        jobLevel('test', "continue-on-error: ${{ startsWith(matrix.target, 'win32-') }}"),
        jobLevel('test', '"continue-on-error": true'),
        jobLevel('test', '"continue\\x2Don-error": true'),
        jobLevel('test', 'continue-on-error: ${{ true }}'),
        inStep(testStep, '"continue-on-error": true'),
        inStep(testStep, 'continue-on-error: ${{ true }}'),
    ];
    if (name === 'release.yml') {
        mutations.push(
            rewriteReleaseNeeds(workflow, () => []),
            rewriteReleaseNeeds(workflow, (jobs) => [...jobs, 'test']),
            jobLevel('release', 'if: always()'),
            jobLevel('release', 'if: ${{ !cancelled() }}'),
            jobLevel('release', '"if": always()'),
            jobLevel('release', "'if': false"),
            jobLevel('release', 'continue-on-error: true'),
            jobLevel('release', '"continue-on-error": true'),
            // The needs comment is part of CI-2.
            workflow.slice(0, workflow.search(/^  release:\n/m))
                + workflow.slice(workflow.search(/^  release:\n/m)).replace(new RegExp(`^(    needs: [^\\n]*?)${RELEASE_COMMENT}$`, 'm'), '$1'),
        );
    }
    mutations.forEach((mutated, index) => {
        expect({ index, changed: mutated !== workflow }).toEqual({ index, changed: true });
        let rejected = false;
        try { assertShardedSuite(mutated, name); } catch { rejected = true; }
        expect({ index, rejected }).toEqual({ index, rejected: true });
    });
}

describe('native release artifacts', () => {
    it('runs each platform suite once without weakening publication', () => {
        for (const name of ['ci.yml', 'release.yml']) {
            const workflow = readWorkflow(name);
            expect(workflow).not.toContain('- name: Windows admission smoke');
            expect(workflow).not.toContain('run: npx jest tests/commands/plan/index.test.ts --runInBand --bail');
            assertShardedSuite(workflow, name);
        }
        const release = readWorkflow('release.yml');
        for (const target of Object.keys(TARGETS)) {
            expect(release).toContain(`target: ${target}`);
        }
        expect(release).toContain('cancel-in-progress: false');
    });

    it('gives both workflows the same shards', () => {
        const legs = (name: string) => (getJob(parseJobs(readWorkflow(name)), 'test').strategy as { matrix: { include: Leg[] } }).matrix.include;
        expect(legs('release.yml')).toEqual(legs('ci.yml'));
    });

    it('checks the same sharding after a Windows CRLF checkout', () => {
        for (const name of ['ci.yml', 'release.yml']) {
            assertShardedSuite(readWorkflow(name).replace(/\n/g, '\r\n'), name);
        }
    });

    it('rejects dropped shards, skipped or masked runs, a non-gating job and duplicate artifacts', () => {
        for (const name of ['ci.yml', 'release.yml']) {
            assertMutationsRejected(readWorkflow(name), name);
        }
    });

    it('keeps native prebuilds generated instead of versioned source', () => {
        const gitignore = fs.readFileSync(path.join(REPO_ROOT, '.gitignore'), 'utf8');
        const tracked = execFileSync('git', ['ls-files', '--', 'cli/prebuilds'], {
            cwd: REPO_ROOT,
            encoding: 'utf8',
        }).trim();

        expect(gitignore).toContain('cli/prebuilds/');
        expect(gitignore).toContain('cli/native-artifacts/');
        expect(tracked).toBe('');
    });

    it('builds the fault-injection addon before every Jest suite without publishing it', () => {
        const pkg = JSON.parse(fs.readFileSync(path.join(CLI_ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
        expect(pkg.scripts['native:test-build']).toContain('secure_fs_test');
        for (const name of ['ci.yml', 'release.yml']) {
            const workflow = readWorkflow(name);
            const testBuild = workflow.indexOf('run: npm run native:test-build');
            const jest = workflow.indexOf('run: npx jest --bail');
            expect(testBuild).toBeGreaterThanOrEqual(0);
            expect(testBuild).toBeLessThan(jest);
            expect(workflow).toContain("'native/build/Release', 'secure_fs_test.node'");
            expect(workflow).not.toContain('path: cli/prebuilds/${{ matrix.target }}/secure_fs_test.node');
            expect(workflow).not.toContain('secure_fs_test.node\n');
        }
    });
});
