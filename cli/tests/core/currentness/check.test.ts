import fs from 'fs';
import os from 'os';
import path from 'path';
import type { GitTransport } from '../../../src/core/currentness/types';

describe('checkCurrentness', () => {
    let root: string;

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-currentness-'));
        jest.resetModules();
    });

    afterEach(() => {
        jest.useRealTimers();
        fs.rmSync(root, { recursive: true, force: true });
    });

    function deps(overrides: Record<string, unknown> = {}) {
        return {
            cliVersion: () => '1.2.3',
            now: () => 1_700_000_000_000,
            fetch: jest.fn().mockResolvedValue({
                ok: true,
                text: async () => JSON.stringify({ version: '1.2.3' }),
            }),
            readPreferences: () => ({ pins: {} }),
            listRegistries: () => [{ name: 'baseline', remote: 'https://example.test/team/repo.git', contentRoot: '/registry' }],
            git: jest.fn().mockImplementation(async (_cwd: string, args: string[]) => {
                if (args[0] === 'ls-remote') return `${'a'.repeat(40)}\trefs/tags/v1.2.3\n`;
                if (args[0] === 'config') return 'https://example.test/team/repo.git\n';
                if (args[0] === 'rev-parse') return `${'a'.repeat(40)}\n`;
                if (args[0] === 'describe') return 'v1.2.3\n';
                throw new Error(`unexpected git invocation: ${args.join(' ')}`);
            }),
            ...overrides,
        };
    }

    it('reports authoritative current CLI and registry without exposing URL credentials', async () => {
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const result = await checkCurrentness(root, deps());

        expect(result.components).toEqual([
            expect.objectContaining({ component: 'cli', installed: '1.2.3', latest: '1.2.3', status: 'current', channel: 'stable' }),
            expect.objectContaining({ component: 'registry:baseline', installed: 'v1.2.3', latest: 'v1.2.3', status: 'current', channel: 'stable' }),
        ]);
        expect(JSON.stringify(result)).not.toContain('secret');
        expect(result.components[1].source).toBe('https://example.test/team/repo.git');
    });

    it('reads npm currentness from the bounded latest metadata endpoint', async () => {
        const fetch = jest.fn().mockResolvedValue({
            ok: true,
            text: async () => JSON.stringify({ version: '1.2.3' }),
        });
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const result = await checkCurrentness(root, deps({ fetch }));

        expect(fetch).toHaveBeenCalledWith(
            'https://registry.npmjs.org/agentic-workflow-manager/latest',
            expect.objectContaining({ signal: expect.any(AbortSignal) }),
        );
        expect(result.components[0]).toEqual(expect.objectContaining({ status: 'current', latest: '1.2.3' }));
    });

    it('marks an older pinned registry as pinned-behind with the unpin remedy', async () => {
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const result = await checkCurrentness(root, deps({
            readPreferences: () => ({ pins: { baseline: '1.0.0' } }),
            git: jest.fn().mockImplementation(async (_cwd: string, args: string[]) => {
                if (args[0] === 'ls-remote') return `${'b'.repeat(40)}\trefs/tags/v1.1.0\n${'a'.repeat(40)}\trefs/tags/v1.0.0\n`;
                if (args[0] === 'config') return 'https://example.test/team/repo.git\n';
                if (args[0] === 'rev-parse') return `${'a'.repeat(40)}\n`;
                if (args[0] === 'describe') return 'v1.0.0\n';
                throw new Error('unexpected');
            }),
        }));

        expect(result.components[1]).toEqual(expect.objectContaining({
            status: 'pinned-behind',
            pin: '1.0.0',
            remedy: 'awm unpin baseline && awm update --yes',
        }));
    });

    it('marks an npm latest version above the max-safe numeric boundary as stale', async () => {
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const result = await checkCurrentness(root, deps({
            cliVersion: () => '1.9007199254740992.0',
            fetch: jest.fn().mockResolvedValue({
                ok: true,
                text: async () => JSON.stringify({ version: '1.9007199254740993.0' }),
            }),
        }));

        expect(result.components[0]).toEqual(expect.objectContaining({
            installed: '1.9007199254740992.0',
            latest: '1.9007199254740993.0',
            status: 'stale',
        }));
    });

    it('does not claim a CLI ahead of npm latest is stale or recommend a downgrade', async () => {
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const result = await checkCurrentness(root, deps({
            cliVersion: () => '1.2.4',
        }));

        expect(result.components[0]).toEqual(expect.objectContaining({
            installed: '1.2.4',
            latest: '1.2.3',
            status: 'unverifiable',
            detail: expect.stringMatching(/ahead.*npm latest/i),
        }));
        expect(result.components[0].remedy).not.toContain('npm i -g');
    });

    it('marks a registry tag above the max-safe numeric boundary as stale', async () => {
        const installed = 'v1.9007199254740992.0';
        const latest = 'v1.9007199254740993.0';
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const result = await checkCurrentness(root, deps({
            git: jest.fn().mockImplementation(async (_cwd: string, args: string[]) => {
                if (args[0] === 'ls-remote') return `${'b'.repeat(40)}\trefs/tags/${latest}\n${'a'.repeat(40)}\trefs/tags/${installed}\n`;
                if (args[0] === 'config') return 'https://example.test/team/repo.git\n';
                if (args[0] === 'rev-parse') return `${'a'.repeat(40)}\n`;
                if (args[0] === 'describe') return `${installed}\n`;
                throw new Error('unexpected');
            }),
        }));

        expect(result.components[1]).toEqual(expect.objectContaining({ installed, latest, status: 'stale' }));
    });

    it('discovers an unprefixed stable SemVer tag while ignoring prereleases', async () => {
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const result = await checkCurrentness(root, deps({
            git: jest.fn().mockImplementation(async (_cwd: string, args: string[]) => {
                if (args[0] === 'ls-remote') return `${'a'.repeat(40)}\trefs/tags/1.2.4\n${'b'.repeat(40)}\trefs/tags/1.2.5-rc.1\n`;
                if (args[0] === 'config') return 'https://example.test/team/repo.git\n';
                if (args[0] === 'rev-parse') return `${'a'.repeat(40)}\n`;
                if (args[0] === 'describe') return '1.2.4\n';
                throw new Error('unexpected');
            }),
        }));

        expect(result.components[1]).toEqual(expect.objectContaining({
            installed: '1.2.4', latest: '1.2.4', status: 'current',
        }));
    });

    it('marks a lower installed version stale even when it shares the latest tag SHA', async () => {
        const sharedSha = 'a'.repeat(40);
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const result = await checkCurrentness(root, deps({
            git: jest.fn().mockImplementation(async (_cwd: string, args: string[]) => {
                if (args[0] === 'ls-remote') return `${sharedSha}\trefs/tags/v1.2.4\n`;
                if (args[0] === 'config') return 'https://example.test/team/repo.git\n';
                if (args[0] === 'rev-parse') return `${sharedSha}\n`;
                if (args[0] === 'describe') return 'v1.2.3\n';
                throw new Error('unexpected');
            }),
        }));

        expect(result.components[1]).toEqual(expect.objectContaining({
            installed: 'v1.2.3', latest: 'v1.2.4', status: 'stale', remedy: 'awm update --yes',
        }));
    });

    it.each([
        ['branch provenance', async (_cwd: string, args: string[]) => args[0] === 'describe' ? Promise.reject(new Error('not a tag')) : args[0] === 'ls-remote' ? `${'a'.repeat(40)}\trefs/tags/v1.2.3\n` : args[0] === 'config' ? 'https://example.test/team/repo.git\n' : `${'a'.repeat(40)}\n`],
        ['malformed npm semver', undefined],
    ])('fails closed for %s', async (name, git) => {
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const result = await checkCurrentness(root, deps(name === 'malformed npm semver'
            ? { fetch: jest.fn().mockResolvedValue({ ok: true, text: async () => JSON.stringify({ version: 'latest' }) }) }
            : { git }
        ));

        expect(result.components.some((c: { status: string }) => c.status === 'unverifiable')).toBe(true);
    });

    it('identifies missing exact-tag provenance without blaming source access', async () => {
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const result = await checkCurrentness(root, deps({
            git: jest.fn().mockImplementation(async (_cwd: string, args: string[]) => {
                if (args[0] === 'describe') throw new Error('fatal: no tag exactly matches HEAD');
                if (args[0] === 'ls-remote') return `${'a'.repeat(40)}\trefs/tags/v1.2.3\n`;
                if (args[0] === 'config') return 'https://example.test/team/repo.git\n';
                return `${'a'.repeat(40)}\n`;
            }),
        }));

        expect(result.components[1]).toEqual(expect.objectContaining({
            status: 'unverifiable',
            detail: expect.stringMatching(/exact.*tag.*HEAD/i),
            remedy: expect.stringMatching(/stable tag/i),
        }));
        expect(result.components[1].remedy).not.toContain('Restore source access');
    });

    it('identifies origin mismatch while keeping credential-bearing remotes out of diagnostics', async () => {
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const result = await checkCurrentness(root, deps({
            git: jest.fn().mockImplementation(async (_cwd: string, args: string[]) => {
                if (args[0] === 'config') return 'https://user:secret@example.test/team/other.git\n';
                if (args[0] === 'ls-remote') return `${'a'.repeat(40)}\trefs/tags/v1.2.3\n`;
                if (args[0] === 'describe') return 'v1.2.3\n';
                return `${'a'.repeat(40)}\n`;
            }),
        }));

        expect(result.components[1]).toEqual(expect.objectContaining({
            status: 'unverifiable',
            detail: expect.stringMatching(/origin.*configured remote/i),
            remedy: expect.stringMatching(/origin/i),
        }));
        expect(JSON.stringify(result)).not.toContain('secret');
        expect(JSON.stringify(result)).not.toContain('user:');
    });

    it('makes an SSH-user-only origin mismatch visible after sanitizing both remotes', async () => {
        const configured = 'ssh://github.example/team/repo.git';
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const result = await checkCurrentness(root, deps({
            listRegistries: () => [{ name: 'baseline', remote: configured, contentRoot: '/registry' }],
            git: jest.fn().mockImplementation(async (_cwd: string, args: string[]) => {
                if (args[0] === 'config') return 'ssh://git@github.example/team/repo.git\n';
                if (args[0] === 'ls-remote') return `${'a'.repeat(40)}\trefs/tags/v1.2.3\n`;
                if (args[0] === 'describe') return 'v1.2.3\n';
                return `${'a'.repeat(40)}\n`;
            }),
        }));

        expect(result.components[1]).toEqual(expect.objectContaining({
            status: 'unverifiable',
            detail: expect.stringMatching(/origin.*SSH userinfo present.*configured.*no SSH userinfo/i),
        }));
        expect(JSON.stringify(result)).not.toContain('git@');
    });

    function tagListing(bytes: number): string {
        const sha = 'a'.repeat(40);
        const older = Array.from({ length: 762 }, (_, i) => `${sha}\trefs/tags/v1.0.${i}\n`).join('');
        const latest = `${'b'.repeat(40)}\trefs/tags/v1.2.3\n${sha}\trefs/tags/v1.2.3^{}\n`;
        const auxiliary = `${sha}\trefs/tags/é`;
        const padding = bytes - Buffer.byteLength(older + auxiliary + '\n' + latest);
        return older + auxiliary + 'x'.repeat(padding) + '\n' + latest;
    }

    async function checkTags(output: string | Error, installed = 'v1.2.3', head = 'a'.repeat(40)) {
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const local = deps().git;
        const git = jest.fn<ReturnType<GitTransport>, Parameters<GitTransport>>(async (cwd, args, options) => {
            if (args[0] === 'describe') return installed;
            if (args[0] === 'rev-parse') return head;
            if (args[0] !== 'ls-remote') return local(cwd, args, options);
            if (output instanceof Error) throw output;
            return output;
        });
        const result = await checkCurrentness(root, deps({ git }));
        const small = { timeoutMs: 2000, maxOutputBytes: 65536 };
        expect(git.mock.calls.map(([, args, options]) => [args[0], options])).toEqual([
            ['config', small], ['rev-parse', small], ['describe', small],
            ['ls-remote', { timeoutMs: 2000, maxOutputBytes: 1048576 }],
        ]);
        expect(git.mock.calls[3][1][1]).toBe('--tags');
        return result.components[1];
    }

    it.each([
        ['v1.2.3', 'a', 'current'],
        ['v1.2.2', 'a', 'stale'],
        ['v1.2.3', 'b', 'unverifiable'],
    ])('RF-1.1 compares the final peeled tag of 764 tags against %s at %s', async (installed, sha, status) => {
        const component = await checkTags(tagListing(93_260), installed, sha.repeat(40));
        expect(component).toMatchObject({ installed, status, latest: 'v1.2.3' });
    });

    it('RF-1.1 accepts exactly 1 MiB of UTF-8 tag data', async () => {
        expect(await checkTags(tagListing(1048576))).toMatchObject({ status: 'current', latest: 'v1.2.3' });
    });

    it('RF-1.2 rejects one excess UTF-8 byte without comparing partial tags', async () => {
        expect(await checkTags(tagListing(1048577))).toMatchObject({
            status: 'unverifiable', latest: null, detail: expect.stringMatching(/tags.*1 MiB/i),
        });
    });

    it.each(['stdout', 'stderr'])('RF-1.2 distinguishes %s maxBuffer failures', async stream => {
        const error = Object.assign(new Error(`${stream} maxBuffer length exceeded`), {
            code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', stdout: tagListing(93_260), stderr: 'https://secret@example.test',
        });
        const component = await checkTags(error);
        expect(component).toMatchObject({ status: 'unverifiable', latest: null });
        if (stream === 'stdout') expect(component.detail).toMatch(/tags.*1 MiB/i);
        else expect(component.remedy).toMatch(/source access/i);
        expect(JSON.stringify(component)).not.toContain('secret');
    });

    it('distinguishes a remote tag query failure from local registry failures', async () => {
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const result = await checkCurrentness(root, deps({
            git: jest.fn().mockImplementation(async (_cwd: string, args: string[]) => {
                if (args[0] === 'ls-remote') throw new Error('remote unavailable');
                if (args[0] === 'config') return 'https://example.test/team/repo.git\n';
                if (args[0] === 'describe') return 'v1.2.3\n';
                return `${'a'.repeat(40)}\n`;
            }),
        }));

        expect(result.components[1]).toEqual(expect.objectContaining({
            status: 'unverifiable',
            detail: expect.stringMatching(/remote.*tags/i),
            remedy: expect.stringMatching(/source access/i),
        }));
    });

    it('reports a remote with no stable tags as a tag problem', async () => {
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const result = await checkCurrentness(root, deps({
            git: jest.fn().mockImplementation(async (_cwd: string, args: string[]) => {
                if (args[0] === 'ls-remote') return `${'a'.repeat(40)}\trefs/tags/v1.2.4-rc.1\n`;
                if (args[0] === 'config') return 'https://example.test/team/repo.git\n';
                if (args[0] === 'describe') return 'v1.2.3\n';
                return `${'a'.repeat(40)}\n`;
            }),
        }));

        expect(result.components[1]).toEqual(expect.objectContaining({
            status: 'unverifiable',
            detail: expect.stringMatching(/no stable.*tag/i),
            remedy: expect.stringMatching(/stable tag/i),
        }));
    });

    it('bypasses passive update controls and makes no writes', async () => {
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const before = fs.readdirSync(root);
        const fetch = jest.fn().mockResolvedValue({ ok: false, text: async () => '' });
        const result = await checkCurrentness(root, deps({ fetch, env: { AWM_NO_UPDATE_CHECK: '1' } }));

        expect(fetch).toHaveBeenCalledTimes(1);
        expect(result.components[0]).toEqual(expect.objectContaining({ status: 'unverifiable' }));
        expect(fs.readdirSync(root)).toEqual(before);
    });

    it('returns a complete strict report when the local registry inventory is malformed', async () => {
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const result = await checkCurrentness(root, deps({
            listRegistries: () => { throw new Error('Invalid registries config at /private/registries.json'); },
        }));

        expect(result.components).toEqual(expect.arrayContaining([
            expect.objectContaining({ component: 'cli', status: 'current' }),
            expect.objectContaining({
                component: 'registry:inventory', status: 'unverifiable',
                source: '[configured registry inventory]',
                remedy: 'Repair the local registry inventory and rerun strict preflight.',
            }),
        ]));
        expect(JSON.stringify(result)).not.toContain('/private/registries.json');
    });

    it('settles deterministically when an injected fetch ignores abort and later rejects', async () => {
        jest.useFakeTimers();
        let rejectFetch!: (reason: Error) => void;
        const fetch = jest.fn(() => new Promise((_resolve, reject) => { rejectFetch = reject; }));
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const pending = checkCurrentness(root, deps({ fetch }));

        await jest.advanceTimersByTimeAsync(2_000);
        await expect(pending).resolves.toEqual(expect.objectContaining({
            components: expect.arrayContaining([expect.objectContaining({ component: 'cli', status: 'unverifiable' })]),
        }));

        rejectFetch(new Error('late fetch failure'));
        await Promise.resolve();
    });

    it('settles deterministically when an injected Git transport ignores its timeout and later rejects', async () => {
        jest.useFakeTimers();
        let rejectGit!: (reason: Error) => void;
        const git = jest.fn().mockImplementation(async (_cwd: string, args: string[]) => {
            if (args[0] === 'ls-remote') return new Promise((_resolve, reject) => { rejectGit = reject; });
            if (args[0] === 'config') return 'https://example.test/team/repo.git\n';
            if (args[0] === 'rev-parse') return `${'a'.repeat(40)}\n`;
            if (args[0] === 'describe') return 'v1.2.3\n';
            throw new Error('unexpected');
        });
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const pending = checkCurrentness(root, deps({ git }));

        await jest.advanceTimersByTimeAsync(2_000);
        await expect(pending).resolves.toEqual(expect.objectContaining({
            components: expect.arrayContaining([expect.objectContaining({ component: 'registry:baseline', status: 'unverifiable' })]),
        }));

        rejectGit(new Error('late Git failure'));
        await Promise.resolve();
    });

    it('rejects oversized npm metadata before attempting JSON parsing', async () => {
        const parse = jest.fn(() => ({ 'dist-tags': { latest: '1.2.3' } }));
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const result = await checkCurrentness(root, deps({
            fetch: jest.fn().mockResolvedValue({
                ok: true,
                text: async () => JSON.stringify({ version: '1.2.3' }).padEnd(64 * 1024 + 1),
                json: parse,
            }),
        }));

        expect(result.components[0]).toEqual(expect.objectContaining({ status: 'unverifiable' }));
        expect(parse).not.toHaveBeenCalled();
    });

    it.each([
        'http://example.test/team/repo.git',
        'ftp://example.test/team/repo.git',
        'https://username:password@example.test/team/repo.git',
        'ssh://git:secret@example.test/team/repo.git',
        'git@example.test:team/repo.git?token=secret',
    ])('rejects non-authoritative transport %s before Git invocation', async (remote) => {
        const git = jest.fn();
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const result = await checkCurrentness(root, deps({
            listRegistries: () => [{ name: 'baseline', remote, contentRoot: '/registry' }],
            git,
        }));

        expect(result.components[1]).toEqual(expect.objectContaining({
            source: '[configured remote]',
            status: 'unverifiable',
        }));
        expect(git).not.toHaveBeenCalled();
    });

    it.each([
        ['ssh://username@example.test/team/repo.git', 'ssh://example.test/team/repo.git'],
        ['username@github.example:team/repo.git', 'github.example:team/repo.git'],
    ])('accepts auth-free SSH and SCP remotes while rendering a safe source for %s', async (remote, expectedSource) => {
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const result = await checkCurrentness(root, deps({
            listRegistries: () => [{ name: 'baseline', remote, contentRoot: '/registry' }],
            git: jest.fn().mockImplementation(async (_cwd: string, args: string[]) => {
                if (args[0] === 'ls-remote') return `${'a'.repeat(40)}\trefs/tags/v1.2.3\n`;
                if (args[0] === 'config') return `${remote}\n`;
                if (args[0] === 'rev-parse') return `${'a'.repeat(40)}\n`;
                if (args[0] === 'describe') return 'v1.2.3\n';
                throw new Error('unexpected');
            }),
        }));

        expect(result.components[1].source).toBe(expectedSource);
        expect(JSON.stringify(result)).not.toContain('username');
        expect(JSON.stringify(result)).not.toContain('password');
        expect(JSON.stringify(result)).not.toContain('secret');
    });

    it('treats the peeled commit of an annotated stable tag as authoritative', async () => {
        const tagObject = 'b'.repeat(40);
        const peeledCommit = 'a'.repeat(40);
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const result = await checkCurrentness(root, deps({
            git: jest.fn().mockImplementation(async (_cwd: string, args: string[]) => {
                if (args[0] === 'ls-remote') return `${tagObject}\trefs/tags/v1.2.3\n${peeledCommit}\trefs/tags/v1.2.3^{}\n`;
                if (args[0] === 'config') return 'https://example.test/team/repo.git\n';
                if (args[0] === 'rev-parse') return `${peeledCommit}\n`;
                if (args[0] === 'describe') return 'v1.2.3\n';
                throw new Error('unexpected');
            }),
        }));

        expect(result.components[1]).toEqual(expect.objectContaining({ status: 'current', latest: 'v1.2.3' }));
    });

    it('reads the literal origin config value, never the insteadOf-rewritten URL', async () => {
        const configured = 'https://github.example/team/repo.git';
        const git = jest.fn().mockImplementation(async (_cwd: string, args: string[]) => {
            if (args[0] === 'config') return `${configured}\n`;
            if (args[0] === 'remote') return 'https://x-access-token:ghs_SECRET@github.example/team/repo.git\n';
            if (args[0] === 'ls-remote') return `${'a'.repeat(40)}\trefs/tags/v1.2.3\n`;
            if (args[0] === 'describe') return 'v1.2.3\n';
            return `${'a'.repeat(40)}\n`;
        });
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const result = await checkCurrentness(root, deps({
            listRegistries: () => [{ name: 'baseline', remote: configured, contentRoot: '/registry' }],
            git,
        }));

        expect(result.components[1]).toEqual(expect.objectContaining({ status: 'current', latest: 'v1.2.3' }));
        expect(git).toHaveBeenCalledWith('/registry', ['config', '--local', '--get', 'remote.origin.url'], expect.any(Object));
        expect(git).not.toHaveBeenCalledWith('/registry', ['remote', 'get-url', 'origin'], expect.any(Object));
        expect(git).toHaveBeenCalledWith('/registry', ['ls-remote', '--tags', configured], expect.any(Object));
        expect(JSON.stringify(result)).not.toContain('x-access-token');
        expect(JSON.stringify(result)).not.toContain('SECRET');
    });

    it.each([['an empty', ''], ['a whitespace-only', '  \n']])('reports %s origin config value as an unreadable origin', async (_label, output) => {
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const result = await checkCurrentness(root, deps({
            git: jest.fn().mockImplementation(async (_cwd: string, args: string[]) => {
                if (args[0] === 'config') return output;
                if (args[0] === 'ls-remote') return `${'a'.repeat(40)}\trefs/tags/v1.2.3\n`;
                if (args[0] === 'describe') return 'v1.2.3\n';
                return `${'a'.repeat(40)}\n`;
            }),
        }));

        expect(result.components[1]).toEqual(expect.objectContaining({
            status: 'unverifiable',
            detail: 'Could not read local registry origin.',
        }));
    });

    it('reports a missing origin config value as an unreadable origin', async () => {
        const { checkCurrentness } = require('../../../src/core/currentness/check');
        const result = await checkCurrentness(root, deps({
            git: jest.fn().mockImplementation(async (_cwd: string, args: string[]) => {
                if (args[0] === 'config') throw Object.assign(new Error('exit 1'), { code: 1 });
                if (args[0] === 'ls-remote') return `${'a'.repeat(40)}\trefs/tags/v1.2.3\n`;
                if (args[0] === 'describe') return 'v1.2.3\n';
                return `${'a'.repeat(40)}\n`;
            }),
        }));

        expect(result.components[1]).toEqual(expect.objectContaining({
            status: 'unverifiable',
            detail: 'Could not read local registry origin.',
        }));
    });
});

describe('entry currentness (ENT-02)', () => {
    const { entryFixture } = require('../../helpers/entry-fixture');
    const entry = () => require('../../../src/core/currentness/entry');
    const claude = () => require('../../../src/commands/hooks/claude');
    let f: ReturnType<typeof import('../../helpers/entry-fixture').entryFixture>;

    beforeEach(() => { jest.resetModules(); f = entryFixture(); });
    afterEach(() => f.cleanup());

    const start = (sessionId: string, source = 'startup') => {
        const outcome = claude().claudeEntryEvent(f.event(sessionId, source), f.hookEnv(sessionId));
        return outcome.kind === 'launch' ? entry().issueEntryReceipt(outcome.launch) : outcome;
    };
    const verify = (activeSessionId: string | undefined, deps = {}) =>
        entry().verifyEntry({ cwd: f.root, provider: 'claude-code', activeSessionId }, deps);
    const receiptFile = (sessionId: string) => entry().entryReceiptPath('claude-code', sessionId);

    it('fresh session: rejects edited instructions, copied ack and agent declaration; accepts a new observed session', () => {
        const first = start('session-a');
        expect(first.status).toBe('issued');
        expect(first.receipt).toMatchObject({ sessionId: 'session-a', provider: 'claude-code', assurance: 'host-event' });
        expect(first.receipt.launchId).toEqual(expect.any(String));
        expect(Object.keys(first.receipt.registryCommits)).toEqual(['baseline']);
        expect(verify('session-a')).toMatchObject({ accepted: true, state: 'current', reloadRequired: false });

        f.edit();
        const sameSessionAfterEdit = verify('session-a');
        expect(sameSessionAfterEdit.accepted).toBe(false);
        expect(sameSessionAfterEdit).toMatchObject({ state: 'reload-required', reason: 'contracts-changed', changed: ['AGENTS.md'] });

        // The agent re-declaring the same session never renews the receipt.
        expect(start('session-a').status).toBe('preserved');
        const agentAck = verify('session-a');
        expect(agentAck.accepted).toBe(false);

        // Without the host hook context the adapter refuses to issue anything.
        expect(claude().claudeEntryEvent(f.event('session-x'), { CLAUDE_CODE_SESSION_ID: 'session-x' }).kind).toBe('rejected');

        const freshHostSession = (start('session-b'), verify('session-b'));
        expect(freshHostSession.accepted).toBe(true);

        // A copied receipt is not this session's receipt.
        fs.copyFileSync(receiptFile('session-b'), receiptFile('session-c'));
        expect(verify('session-c')).toMatchObject({ accepted: false, reason: 'identity-mismatch' });
    });

    it('fresh session: a CLI or registry upgrade requires a new reading', () => {
        start('session-a');
        const afterUpgrade = verify('session-a', { cliVersion: () => '999.0.0' });
        expect(afterUpgrade.reloadRequired).toBe(true);
        expect(afterUpgrade.changed).toEqual(['cli']);

        f.commitRegistry('two');
        expect(verify('session-a')).toMatchObject({ reloadRequired: true, changed: ['registry:baseline'] });
    });

    it('fresh session: fails closed without a channel, a receipt, a matching root or a well-formed receipt', () => {
        expect(verify(undefined)).toMatchObject({ accepted: false, state: 'unverified', reason: 'active-session-unobservable' });
        expect(verify('never-started')).toMatchObject({ accepted: false, reason: 'receipt-missing' });
        expect(verify('../../escape')).toMatchObject({ accepted: false, reason: 'identity-invalid' });
        start('session-a');
        expect(entry().verifyEntry({ cwd: f.base, provider: 'claude-code', activeSessionId: 'session-a' })).toMatchObject({ reason: 'root-mismatch' });
        expect(entry().verifyEntry({ cwd: f.root, provider: 'opencode', activeSessionId: 'session-a' })).toMatchObject({ reason: 'provider-unsupported' });
        for (const corrupt of ['{', '[]', JSON.stringify({ ...JSON.parse(fs.readFileSync(receiptFile('session-a'), 'utf8')), extra: 1 })]) {
            fs.writeFileSync(receiptFile('session-a'), corrupt);
            expect(verify('session-a')).toMatchObject({ accepted: false, state: 'unverified', reason: 'receipt-invalid' });
        }
        expect(() => entry().verifyEntry({ cwd: '', provider: 'claude-code' })).toThrow(/cwd/);
        expect(() => entry().issueEntryReceipt({ provider: 'claude-code', sessionId: '', cwd: f.root })).toThrow(/session/);
    });

    const reload = (...changed: string[]) => ({ accepted: false, state: 'reload-required', reloadRequired: true, changed });

    it('fresh session: digests every Context Kernel kernel file', () => {
        f.write('project/AGENTS.md', '<!-- AWM:CONTEXT-KERNEL:START v1 -->\n<!-- awm-context:CTX-A -->\nrules\n<!-- AWM:CONTEXT-KERNEL:END v1 -->\n');
        f.write('project/RULES.md', '<!-- AWM:CONTEXT-KERNEL:START v1 -->\nmore\n<!-- AWM:CONTEXT-KERNEL:END v1 -->\n');
        f.write('project/.awm/context/index.json', JSON.stringify({ schema: 1, kernelFiles: ['AGENTS.md', 'RULES.md'], maxFixedBytes: 100000, entries: [{ id: 'CTX-A', tier: 'kernel', path: 'AGENTS.md', anchor: 'awm-context:CTX-A', when: 'always' }] }));
        start('session-a');
        expect(verify('session-a')).toMatchObject({ accepted: true });
        f.write('project/RULES.md', '<!-- AWM:CONTEXT-KERNEL:START v1 -->\nchanged\n<!-- AWM:CONTEXT-KERNEL:END v1 -->\n');
        expect(verify('session-a')).toMatchObject(reload('RULES.md'));
    });

    it('fresh session: digests CLAUDE.md imports recursively, cycle-safe and only outside code', () => {
        f.write('project/CLAUDE.md', 'see @docs/a.md and @~/shared.md, not `@docs/code.md`\n```\n@docs/fenced.md\n```\nby @someone\n');
        f.write('project/docs/a.md', 'then @b.md\n');
        f.write('project/docs/b.md', 'back to @a.md\n');
        f.write('home/shared.md', 'mine\n');
        start('session-a');
        expect(verify('session-a')).toMatchObject({ accepted: true });
        f.write('project/docs/code.md', 'quoted, never imported\n');
        f.write('project/docs/fenced.md', 'quoted, never imported\n');
        expect(verify('session-a')).toMatchObject({ accepted: true });
        f.write('project/docs/b.md', 'changed\n');
        expect(verify('session-a')).toMatchObject(reload('import:docs/b.md'));
        start('session-b');
        f.write('home/shared.md', 'changed\n');
        expect(verify('session-b')).toMatchObject(reload('import:~/shared.md'));
    });

    it('fresh session: follows the imports of a file that is also tracked in its own right', () => {
        f.write('project/CLAUDE.md', '@CONSTITUTION.md\n');
        f.write('project/CONSTITUTION.md', '@docs/law.md\n');
        f.write('project/docs/law.md', 'one\n');
        start('session-a');
        f.write('project/docs/law.md', 'two\n');
        expect(verify('session-a')).toMatchObject(reload('import:docs/law.md'));
    });

    it('fresh session: digests host rules directories and instructions between the launch directory and the root', () => {
        f.write('project/.claude/rules/style/a.md', 'one\n');
        f.write('home/.claude/rules/me.md', 'one\n');
        f.write('project/pkg/CLAUDE.md', 'one\n');
        const pkg = `${f.root}/pkg`;
        entry().issueEntryReceipt({ provider: 'claude-code', sessionId: 'session-a', cwd: pkg });
        expect(verify('session-a')).toMatchObject({ accepted: true });
        f.write('project/.claude/rules/style/a.md', 'two\n');
        f.write('project/.claude/rules/new.md', 'added\n');
        f.write('home/.claude/rules/me.md', 'two\n');
        f.write('project/pkg/CLAUDE.md', 'two\n');
        expect(verify('session-a').changed.sort()).toEqual(['.claude/rules/new.md', '.claude/rules/style/a.md', 'pkg/CLAUDE.md', 'user:rules/me.md']);
    });

    it('fresh session: an instruction source that cannot be enumerated or read safely is never accepted', () => {
        const unverified = { accepted: false, state: 'unverified', reason: 'current-state-unobservable' };
        start('session-a');
        fs.writeFileSync(`${f.base}/outside.md`, 'outside project and home\n');
        f.write('project/CLAUDE.md', `@${f.base}/outside.md\n`);
        expect(() => start('session-b')).toThrow(/cannot be observed/);
        // Whatever was observed to change still demands a reload; it is not downgraded.
        expect(verify('session-a')).toMatchObject(reload('CLAUDE.md'));
        fs.rmSync(`${f.root}/CLAUDE.md`);
        fs.mkdirSync(`${f.root}/.claude/rules`, { recursive: true });
        f.write('project/.claude/rules/huge.md', 'x'.repeat(4 * 1024 * 1024 + 1));
        expect(verify('session-a')).toMatchObject(unverified);
        fs.rmSync(`${f.root}/.claude/rules`, { recursive: true });
        f.write('project/.awm/context/index.json', '{ not an index');
        expect(() => start('session-c')).toThrow(/cannot be observed/);
    });

    it('fresh session: moving to another root does not hide changed versions or launch sources', () => {
        const elsewhere = () => entry().verifyEntry({ cwd: f.base, provider: 'claude-code', activeSessionId: 'session-a' });
        start('session-a');
        expect(elsewhere()).toMatchObject({ accepted: false, state: 'unverified', reason: 'root-mismatch' });
        expect(entry().verifyEntry({ cwd: f.base, provider: 'claude-code', activeSessionId: 'session-a' }, { cliVersion: () => '999.0.0' }))
            .toMatchObject(reload('cli'));
        f.edit();
        expect(elsewhere()).toMatchObject(reload('AGENTS.md'));
        f.commitRegistry('two');
        expect(elsewhere()).toMatchObject(reload('registry:baseline', 'AGENTS.md'));
    });

    const startElsewhere = (provider: string, sessionId: string) => entry().issueEntryReceipt({ provider, sessionId, cwd: f.root });
    const verifyFor = (provider: string, sessionId: string) => entry().verifyEntry({ cwd: f.root, provider, activeSessionId: sessionId });

    it('fresh session: only Claude Code can be current; Codex and Cursor receipts only detect staleness', () => {
        for (const provider of ['codex', 'cursor']) {
            startElsewhere(provider, `${provider}-1`);
            const unchanged = verifyFor(provider, `${provider}-1`);
            expect(unchanged).toMatchObject({ accepted: false, state: 'unverified', reloadRequired: false, reason: 'delivery-unprovable' });
            expect(unchanged.remedy).toMatch(/draft/);
        }
        expect(entry().verifyObservedEntry({ cwd: f.root, env: { CODEX_THREAD_ID: 'codex-1' } }))
            .toMatchObject({ accepted: false, state: 'unverified', provider: 'codex' });
        f.edit();
        expect(verifyFor('codex', 'codex-1')).toMatchObject(reload('AGENTS.md'));
        expect(verifyFor('cursor', 'cursor-1')).toMatchObject(reload('AGENTS.md'));
    });

    it('fresh session: Codex developer_instructions cannot be enumerated, in user or project config', () => {
        const configs = ['home/.codex/config.toml', 'project/.codex/config.toml', 'project/pkg/.codex/config.toml'];
        const spellings = [
            'developer_instructions = "x"\n',
            '[profiles.a]\n  "developer_instructions" = "x"\n',
            'profiles = { a = { developer_instructions = "x" } }\n',
        ];
        fs.mkdirSync(`${f.root}/pkg`);
        configs.forEach((config, index) => {
            const file = f.write(config, spellings[index]);
            expect(() => entry().issueEntryReceipt({ provider: 'codex', sessionId: `t-${index}`, cwd: `${f.root}/pkg` })).toThrow(/cannot be observed/);
            fs.rmSync(file);
        });
        f.write('home/.codex/config.toml', '# developer_instructions = "commented out"\nmodel = "x"\n');
        expect(startElsewhere('codex', 't-ok').status).toBe('issued');
    });

    it('fresh session: stops reading instruction files at the source cap', () => {
        const rules = path.join(f.root, '.claude', 'rules');
        for (let index = 0; index < 1100; index++) f.write(`project/.claude/rules/r${String(index).padStart(4, '0')}.md`, 'x\n');
        const read = jest.spyOn(fs, 'readFileSync');
        try {
            const { instructionDigests } = require('../../../src/core/currentness/sources');
            const observed = instructionDigests('claude-code', f.root, f.root);
            expect(observed.unobservable).toContain('source count');
            expect(read.mock.calls.filter(([file]) => String(file).startsWith(rules)).length).toBeLessThanOrEqual(1024);
        } finally { read.mockRestore(); }
    });
});
