import fs from 'fs';
import os from 'os';
import path from 'path';
import * as platformPaths from '../../../src/core/paths';
import { runCommand, runStructuredCommand } from '../../../src/commands/sensors/exec';
import { applyBaseline, executePrepared, interpretResult } from '../../../src/commands/sensors/result';
import { fingerprint } from '../../../src/commands/sensors/baseline';
import { expandFileInput } from '../../../src/commands/sensors/prepare';
import { removeFixtureTree } from '../../helpers/fixture-cleanup';

const sensor = (overrides: Record<string, unknown> = {}) => ({
    name: 'lint',
    command: { kind: 'legacy' as const, value: 'node -e "setTimeout(() => {}, 1000)"' },
    formatter: 'generic',
    timeoutMs: 5_000,
    timeoutSource: 'fallback' as const,
    requestedScope: 'full' as const,
    effectiveScope: 'full' as const,
    ...overrides,
});

const onPosix = process.platform !== 'win32' ? describe : describe.skip;
const itPosix = process.platform !== 'win32' ? it : it.skip;
const itLinux = process.platform === 'linux' ? it : it.skip;

/** Poll until `fn()` is true or the budget runs out. Avoids fixed sleeps. */
async function until(fn: () => boolean, budgetMs = 4000): Promise<boolean> {
    const deadline = Date.now() + budgetMs;
    while (Date.now() < deadline) {
        if (fn()) return true;
        await new Promise(r => setTimeout(r, 25));
    }
    return fn();
}

describe('runCommand — exit codes and output', () => {
    itPosix('prefers the CLI runtime Node directory over an inherited conflicting PATH entry', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-exec-runtime-path-'));
        const shadowBin = path.join(dir, 'bin');
        const runtimeBin = path.join(dir, 'runtime-bin');
        const originalPath = process.env.PATH;
        const execPathDescriptor = Object.getOwnPropertyDescriptor(process, 'execPath');
        try {
            fs.mkdirSync(shadowBin);
            fs.mkdirSync(runtimeBin);
            fs.writeFileSync(path.join(shadowBin, 'node'), "#!/bin/sh\nprintf '%s\\n' shadow-node\n", { mode: 0o755 });
            fs.writeFileSync(path.join(runtimeBin, 'node'), "#!/bin/sh\nprintf '%s\\n' runtime-node\n", { mode: 0o755 });
            process.env.PATH = `${shadowBin}${path.delimiter}${originalPath ?? ''}`;
            Object.defineProperty(process, 'execPath', { value: path.join(runtimeBin, 'node'), configurable: true });

            const result = await runCommand("node -e \"process.stdout.write(process.execPath)\"", { timeout: 5_000, cwd: dir });

            expect(result).toMatchObject({ code: 0, stdout: 'runtime-node\n' });
        } finally {
            process.env.PATH = originalPath;
            Object.defineProperty(process, 'execPath', execPathDescriptor!);
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    itPosix('adds nothing about the current directory to the environment outside Windows', async () => {
        const saved = process.env.NoDefaultCurrentDirectoryInExePath;
        try {
            delete process.env.NoDefaultCurrentDirectoryInExePath;
            const result = await runCommand('printf %s "${NoDefaultCurrentDirectoryInExePath-unset}"', { timeout: 5_000, cwd: os.tmpdir() });
            expect(result).toMatchObject({ code: 0, stdout: 'unset' });
        } finally {
            if (saved !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = saved;
        }
    });

    it('records bounded execution evidence on timeout (R3.2,R3.4,R7.1)', async () => {
        const result = await executePrepared(sensor({ timeoutMs: 25, timeoutSource: 'project' }));

        expect(result.status).toBe('inconclusive');
        expect(result.execution).toMatchObject({ timeoutMs: 25, timeoutSource: 'project', effectiveScope: 'full' });
        expect(result.execution!.elapsedMs).toBeGreaterThanOrEqual(0);
    });

    it('passes structured metacharacters literally without a shell', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-exec-argv-'));
        const marker = path.join(dir, 'must-not-exist');
        try {
            const literal = `;touch ${marker}`;
            const received = path.join(dir, 'received');
            const result = await runStructuredCommand({
                executable: 'node',
                resolution: 'path',
                args: ['-e', "require('fs').writeFileSync(process.argv[1], process.argv[2])", received, literal],
            }, { timeout: 5000, cwd: dir });
            expect(result.code).toBe(0);
            expect(fs.readFileSync(received, 'utf8')).toBe(literal);
            expect(fs.existsSync(marker)).toBe(false);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('preserves a structured non-zero report for interpretation and baseline suppression', async () => {
        const command = {
            executable: 'node',
            resolution: 'path' as const,
            args: ['-e', "console.log('structured finding'); process.exit(1)"],
        };
        const raw = await runStructuredCommand(command, { timeout: 5_000, cwd: process.cwd() });

        expect(raw).toMatchObject({ code: 1, stdout: 'structured finding\n', timedOut: false, overflowed: false });

        const interpreted = interpretResult(sensor({ command: { kind: 'structured', value: command } }), raw);
        expect(interpreted).toMatchObject({ status: 'fail', errors: [{ message: expect.stringContaining('structured finding') }] });

        const suppressed = applyBaseline(interpreted, [fingerprint('lint', interpreted.errors[0])]);
        expect(suppressed).toMatchObject({ status: 'pass', errors: [], baselineCount: 1 });
    });

    it('keeps an unrelated structured non-zero exit non-passing', async () => {
        const raw = await runStructuredCommand({
            executable: 'node',
            resolution: 'path',
            args: ['-e', 'process.exit(3)'],
        }, { timeout: 5_000, cwd: process.cwd() });

        const interpreted = interpretResult(sensor({ command: { kind: 'structured', value: { executable: 'node', resolution: 'path', args: ['-e', 'process.exit(3)'] } } }), raw);
        expect(interpreted.status).not.toBe('pass');
    });

    it('treats generic stdout from a successful command as informational', () => {
        const result = interpretResult(sensor(), {
            code: 0,
            stdout: 'depcruise: no violations found\n',
            stderr: '',
            elapsedMs: 1,
            signal: null,
            timedOut: false,
            overflowed: false,
        });

        expect(result).toMatchObject({ status: 'pass', errors: [] });
    });

    itLinux('keeps structured stderr separate from exit-0 stdout findings', async () => {
        const command = {
            executable: 'perl',
            resolution: 'path' as const,
            args: ['-e', 'print STDERR "warning only\\n"'],
        };
        const raw = await runStructuredCommand(command, { timeout: 5_000, cwd: process.cwd() });

        expect(raw).toMatchObject({ code: 0, stdout: '', stderr: 'warning only\n' });
        expect(interpretResult(sensor({ command: { kind: 'structured', value: command } }), raw)).toMatchObject({ status: 'pass', errors: [] });
    });

    itLinux('never lets a structured capture file grow beyond maxBuffer', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-exec-cap-'));
        // The overflow watcher kills the child and deletes the capture as soon as
        // the cap is reached, so polling for the file races that cleanup. Capture
        // files only grow, so their size at deletion is the largest they ever were.
        const captureSizes: number[] = [];
        const rmSync = fs.rmSync.bind(fs);
        const removal = jest.spyOn(fs, 'rmSync').mockImplementation((target, options) => {
            if (typeof target === 'string' && path.basename(target).startsWith('awm-sensor-output-')) {
                captureSizes.push(fs.statSync(path.join(target, 'stdout')).size);
            }
            return rmSync(target, options);
        });
        try {
            const result = await runStructuredCommand({
                executable: 'node',
                resolution: 'path',
                args: ['-e', `const fs = require('fs'); try { fs.writeSync(1, Buffer.alloc(8192, 'x')); } catch {} setTimeout(() => {}, 1000);`],
            }, { timeout: 5_000, cwd: dir, maxBuffer: 1_024 });

            expect(result).toMatchObject({ overflowed: true });
            expect(captureSizes).toHaveLength(1);
            expect(captureSizes[0]).toBeGreaterThan(0);
            expect(captureSizes[0]).toBeLessThanOrEqual(1_024);
        } finally {
            removal.mockRestore();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    itLinux('bounds combined structured stdout and stderr by maxBuffer', async () => {
        const result = await runStructuredCommand({
            executable: 'node',
            resolution: 'path',
            args: ['-e', "process.stdout.write('o'.repeat(700)); process.stderr.write('e'.repeat(700)); setTimeout(() => {}, 1000);"],
        }, { timeout: 5_000, cwd: process.cwd(), maxBuffer: 1_024 });

        expect(result.overflowed).toBe(true);
        expect(Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr)).toBeLessThanOrEqual(1_024);
        expect(result.stdout).toMatch(/^o+$/);
        expect(result.stderr).toMatch(/^e+$/);
    });

    itLinux('allows one structured stream to use the full global budget', async () => {
        const result = await runStructuredCommand({
            executable: 'perl',
            resolution: 'path',
            args: ['-e', "print 'o' x 700"],
        }, { timeout: 5_000, cwd: process.cwd(), maxBuffer: 1_024 });

        expect(result).toMatchObject({ code: 0, overflowed: false, stderr: '' });
        expect(Buffer.byteLength(result.stdout)).toBe(700);
    });

    it('returns stdout and code 0 for a clean command', async () => {
        const r = await runCommand('echo hello', { timeout: 5000, cwd: process.cwd() });
        expect(r.code).toBe(0);
        expect(r.stdout.trim()).toBe('hello');
        expect(r.timedOut).toBe(false);
        expect(r.overflowed).toBe(false);
    });

    itPosix('captures stderr and a non-zero exit code without throwing', async () => {
        // Portable by construction: `node -e "..."` is invoked identically by
        // `spawn(cmd, {shell:true})` on both `/bin/sh -c` (POSIX) and
        // `cmd.exe /d /s /c` (win32) — the shell only tokenizes the outer
        // double-quoted argument, and node's own -e parsing is platform-
        // independent from there. A previous version of this test used
        // POSIX-only shell syntax (`;` as a separator, `1>&2` redirect
        // ordering) that cmd.exe does not support: `;` isn't a command
        // separator there, so the whole string became literal arguments to
        // `echo` and `exit 3` never ran as its own command — the run
        // "succeeded" with code 0 instead of 3 on windows-latest CI.
        const r = await runCommand('printf oops >&2; exit 3', { timeout: 5000, cwd: process.cwd() });
        expect(r.code).toBe(3);
        expect(r.stderr).toMatch(/oops/);
        expect(r.timedOut).toBe(false);
    });

    itPosix('reports 127 for a command that does not exist', async () => {
        // 127 is the POSIX shell's own "command not found" convention (`/bin/sh
        // -c`), not something this codebase computes — runCommand just relays
        // whatever the shell's `close` event reports. cmd.exe has no such
        // convention (it reports 1 for "not recognized..."), so this is
        // POSIX-only; see exec-windows.test.ts for the win32 equivalent.
        const r = await runCommand('awm-definitely-not-a-real-binary-xyz', { timeout: 5000, cwd: process.cwd() });
        expect(r.code).toBe(127);
    });
});

onPosix('runCommand — output cap', () => {
    it('stops at maxBuffer, flags overflow, and keeps what it read', async () => {
        // 200 lines of ~50 bytes each, capped at 1KB. A `for i in $(seq ...); do
        // ... done` POSIX shell loop silently no-ops under cmd.exe (win32's
        // spawn(cmd, {shell:true}) target) instead of erroring — cmd.exe has
        // no `$(...)`/`do...done` syntax, so the whole string is passed through
        // largely inert and stdout never reaches the cap (regression: this test
        // isn't POSIX-scoped, so it ran for-real on windows-latest CI and
        // r.overflowed came back false). A `node -e` one-liner is invoked
        // identically by both shells (same portability reasoning as the
        // exit-code test above).
        const r = await runCommand("yes 'line-padding-padding-padding-padding'", { timeout: 10_000, cwd: process.cwd(), maxBuffer: 1024 });
        expect(r.overflowed).toBe(true);
        expect(r.stdout.length).toBeLessThanOrEqual(1024);
        // The point of the cap change: what was read is still usable, not discarded.
        expect(r.stdout).toMatch(/line-padding/);
    });

    it('counts multibyte UTF-8 output against maxBuffer in bytes', async () => {
        const r = await runCommand("yes '€'", { timeout: 5_000, cwd: process.cwd(), maxBuffer: 1_024 });

        expect(r.overflowed).toBe(true);
        expect(Buffer.byteLength(r.stdout) + Buffer.byteLength(r.stderr)).toBeLessThanOrEqual(1_024);
    });

    it.each([
        ["perl -e 'print chr(255) x 1024'", 'invalid bytes'],
        ["perl -e 'print \"\\xE2\\x82\" x 512'", 'truncated UTF-8 sequences'],
    ])('never expands %s beyond maxBuffer while decoding %s', async (command) => {
        const r = await runCommand(command, { timeout: 5_000, cwd: process.cwd(), maxBuffer: 1_024 });

        expect(Buffer.byteLength(r.stdout) + Buffer.byteLength(r.stderr)).toBeLessThanOrEqual(1_024);
    });
});

onPosix('runCommand — timeout', () => {
    it('flags the timeout and returns the output produced before the deadline', async () => {
        const r = await runCommand('echo partial-finding; sleep 30', { timeout: 700, cwd: process.cwd() });
        expect(r.timedOut).toBe(true);
        // This is the whole point of dropping execSync: 700ms of work is not thrown away.
        expect(r.stdout).toMatch(/partial-finding/);
    });

    it('kills the grandchild process, not just the shell it spawned', async () => {
        // Models `npx tsc --noEmit`: the sensor command is a wrapper that spawns the
        // real tool. execSync SIGTERMs only the shell it started, leaving the tool
        // running and reparented to init — the leak that compounds across retries.
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-exec-group-'));
        const beat = path.join(dir, 'beat');
        const worker = path.join(dir, 'worker.js');
        fs.writeFileSync(worker, `
            const fs = require('fs');
            setInterval(() => fs.writeFileSync(${JSON.stringify(beat)}, String(Date.now())), 30);
            setTimeout(() => {}, 60000);
        `);

        try {
            const r = await runCommand(`sh -c "node ${worker} & wait"`, { timeout: 800, cwd: dir });
            expect(r.timedOut).toBe(true);

            // The worker must have been alive before the kill, or the test proves nothing.
            expect(await until(() => fs.existsSync(beat))).toBe(true);

            const atKill = fs.readFileSync(beat, 'utf-8');
            const stillBeating = await until(() => fs.readFileSync(beat, 'utf-8') !== atKill, 1000);
            expect(stillBeating).toBe(false);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }, 15_000);
});

describe('runCommand — spawn failure', () => {
    it('surfaces a spawn error instead of hanging', async () => {
        const r = await runCommand('echo hi', { timeout: 5000, cwd: path.join(os.tmpdir(), 'awm-no-such-dir-xyz') });
        expect(r.spawnError).toBeDefined();
        expect(r.code).not.toBe(0);
    });
});

describe('runStructuredCommand — public boundary validation', () => {
    it('dispatches argv materialized from a validated changed-command template without requiring its placeholder again', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-exec-changed-argv-'));
        const received = path.join(dir, 'received.json');
        try {
            const command = expandFileInput({
                executable: 'node',
                resolution: 'path',
                args: ['-e', "require('fs').writeFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)))", received, '{files}'],
                fileInput: { placeholder: '{files}', extensions: ['.ts'] },
            }, ['src/a.ts', 'src/with space.ts']);

            const result = await runStructuredCommand(command, { timeout: 5_000, cwd: dir });

            expect(result.code).toBe(0);
            expect(JSON.parse(fs.readFileSync(received, 'utf8'))).toEqual(['src/a.ts', 'src/with space.ts']);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it.each(['sh', 'cmd.exe', '/usr/bin/node', 'nested/tool', 'nested\\tool'])('rejects unsafe executable %j before resolution', executable => {
        expect(() => runStructuredCommand({ executable, resolution: 'path', args: ['--version'] }, { timeout: 5000, cwd: process.cwd() }))
            .toThrow(/safe executable name|shell/i);
    });

    it('normalizes package-manager spellings while requiring an equivalent explicit selection', () => {
        expect(() => runStructuredCommand({ executable: 'NPM.exe', resolution: 'path', args: ['--version'] }, { timeout: 5000, cwd: process.cwd() }))
            .toThrow(/packageManager/);
        expect(() => runStructuredCommand({ executable: 'NPM.exe', resolution: 'path', args: ['--version'], packageManager: 'pnpm' }, { timeout: 5000, cwd: process.cwd() }))
            .toThrow(/packageManager/);
    });

    it.each([
        { ESLINT_USE_FLAT_CONFIG: 'invalid' },
        { ESLINT_USE_FLAT_CONFIG: 'true', OTHER: 'value' },
    ])('rejects an unknown or expanded environment mapping at the public boundary', environment => {
        expect(() => runStructuredCommand({ executable: 'node', resolution: 'path', args: ['--version'], environment } as any, { timeout: 5000, cwd: process.cwd() }))
            .toThrow(/exact allowlisted/);
    });

    it.each([
        [{ executable: 'node', resolution: 'path', args: [] }, /nonempty array/],
        [{ executable: 'node', resolution: 'path', args: [''] }, /nonempty single-line/],
        [{ executable: 'node', resolution: 'path', args: ['one\ntwo'] }, /single-line/],
        [{ executable: 'node', resolution: 'path', args: ['{files}'] }, /requires fileInput/],
        [{ executable: 'node', resolution: 'path', args: ['prefix{files}'], fileInput: { placeholder: '{files}', extensions: ['.ts'] } }, /must not embed/],
        [{ executable: 'node', resolution: 'path', args: ['{files}', '{files}'], fileInput: { placeholder: '{files}', extensions: ['.ts'] } }, /exactly one/],
        [{ executable: 'node', resolution: 'path', args: ['--check'], fileInput: { placeholder: '{files}', extensions: ['.ts'] } }, /exactly one/],
    ])('rejects malformed args or file input at the public boundary', (command, message) => {
        expect(() => runStructuredCommand(command as any, { timeout: 5000, cwd: process.cwd() })).toThrow(message);
    });
});

onPosix('runStructuredCommand — local node_modules binaries', () => {
    it('follows an npm-style contained shim but rejects one escaping node_modules', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-local-bin-symlink-'));
        const modules = path.join(dir, 'node_modules');
        const bin = path.join(modules, '.bin');
        const contained = path.join(modules, 'tool', 'bin', 'tool');
        const outside = path.join(dir, 'outside-tool');
        try {
            fs.mkdirSync(path.dirname(contained), { recursive: true });
            fs.writeFileSync(contained, '#!/bin/sh\necho contained\n', { mode: 0o755 });
            fs.writeFileSync(outside, '#!/bin/sh\necho outside\n', { mode: 0o755 });
            fs.mkdirSync(bin, { recursive: true });
            fs.symlinkSync('../tool/bin/tool', path.join(bin, 'tool'));

            await expect(runStructuredCommand({ executable: 'tool', resolution: 'node-modules-bin', args: ['--version'] }, { timeout: 5000, cwd: dir }))
                .resolves.toMatchObject({ code: 0, stdout: 'contained\n' });

            fs.unlinkSync(path.join(bin, 'tool'));
            fs.symlinkSync(outside, path.join(bin, 'tool'));
            expect(() => runStructuredCommand({ executable: 'tool', resolution: 'node-modules-bin', args: ['--version'] }, { timeout: 5000, cwd: dir }))
                .toThrow(/node_modules.*contain|local/i);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('runStructuredCommand — Windows local native binaries', () => {
    let dir: string;
    let windows: jest.SpyInstance;
    let savedPathExt: string | undefined;
    beforeEach(() => {
        dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'awm-windows-local-bin-')));
        fs.mkdirSync(path.join(dir, 'node_modules', '.bin'), { recursive: true });
        windows = jest.spyOn(platformPaths, 'isWindowsNative').mockReturnValue(true);
        savedPathExt = process.env.PATHEXT;
        process.env.PATHEXT = '.EXE;.CMD';
    });
    afterEach(() => {
        windows.mockRestore();
        if (savedPathExt === undefined) delete process.env.PATHEXT; else process.env.PATHEXT = savedPathExt;
        // Windows keeps a just-executed copy of node locked for a moment (EBUSY on unlink).
        removeFixtureTree(dir);
    });
    it('executes a contained native executable with literal shell-sensitive argv', async () => {
        const executable = path.join(dir, 'node_modules', '.bin', 'fixture.exe');
        fs.copyFileSync(process.execPath, executable);
        fs.chmodSync(executable, 0o755);
        const literal = '&echo injected|more';
        await expect(runStructuredCommand({ executable: 'fixture', resolution: 'node-modules-bin',
            args: ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', '--', literal] }, { cwd: dir, timeout: 5000 }))
            .resolves.toMatchObject({ code: 0, stdout: JSON.stringify([literal]) });
    });
    it.each(['fixture', 'fixture.cmd'] as const)('rejects non-native wrapper %s without executing it', executable => {
        fs.writeFileSync(path.join(dir, 'node_modules', '.bin', executable), 'echo injected');
        expect(() => runStructuredCommand({ executable, resolution: 'node-modules-bin', args: ['--version'] }, { cwd: dir, timeout: 5000 }))
            .toThrow(/contained local file|command wrappers/);
    });
    it('rejects a native executable escaping through a linked .bin ancestor', () => {
        const outside = path.join(dir, 'outside-bin');
        fs.mkdirSync(outside);
        fs.copyFileSync(process.execPath, path.join(outside, 'fixture.exe'));
        const bin = path.join(dir, 'node_modules', '.bin');
        fs.rmdirSync(bin);
        fs.symlinkSync(outside, bin, process.platform === 'win32' ? 'junction' : 'dir');
        expect(() => runStructuredCommand({ executable: 'fixture', resolution: 'node-modules-bin', args: ['--version'] }, { cwd: dir, timeout: 5000 }))
            .toThrow('node_modules executable is not a contained local file');
    });
});

onPosix('runStructuredCommand — Python environments', () => {
    it.each(['.venv', 'venv'] as const)('rejects a symlinked %s ancestor instead of executing outside the project', environment => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-python-env-ancestor-'));
        const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-python-env-outside-'));
        const marker = path.join(dir, 'must-not-exist');
        try {
            const executable = path.join(outside, 'bin', 'semgrep');
            fs.mkdirSync(path.dirname(executable), { recursive: true });
            fs.writeFileSync(executable, `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
            fs.symlinkSync(outside, path.join(dir, environment));

            expect(() => runStructuredCommand({ executable: 'semgrep', resolution: 'python-environment', pythonEnvironmentRoot: environment, args: ['--validate'] }, { timeout: 5000, cwd: dir }))
                .toThrow(/python.*environment.*local|contained/i);
            expect(fs.existsSync(marker)).toBe(false);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
            fs.rmSync(outside, { recursive: true, force: true });
        }
    });

    it('rejects a missing project Python executable instead of falling back to PATH', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-python-env-missing-'));
        const global = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-python-env-global-'));
        const savedPath = process.env.PATH;
        try {
            fs.writeFileSync(path.join(global, 'semgrep'), '#!/bin/sh\necho global\n', { mode: 0o755 });
            process.env.PATH = global;

            expect(() => runStructuredCommand({ executable: 'semgrep', resolution: 'python-environment', args: ['--validate'] }, { timeout: 5000, cwd: dir }))
                .toThrow(/python.*environment.*local|contained/i);
        } finally {
            process.env.PATH = savedPath;
            fs.rmSync(dir, { recursive: true, force: true });
            fs.rmSync(global, { recursive: true, force: true });
        }
    });
});

// Ejecutar con una version que el registry no congelo es correcto — el sensor mide de
// verdad — pero el resultado no puede presentarse como si la version estuviera
// certificada. La distincion viaja hasta el veredicto o se pierde en silencio.
const raw = (overrides: Record<string, unknown> = {}) => ({
    stdout: '', stderr: '', code: 0, signal: null, timedOut: false, overflowed: false, elapsedMs: 5, ...overrides,
} as Parameters<typeof interpretResult>[1]);

describe('interpretResult: procedencia de la version que produjo el veredicto', () => {
    it('propaga operational-unverified a un pass', () => {
        const result = interpretResult(sensor({ certification: 'operational-unverified' }), raw({ code: 0, elapsedMs: 12 }));
        expect(result.status).toBe('pass');
        expect(result.certification).toBe('operational-unverified');
    });

    it('propaga certified cuando corrio la version congelada', () => {
        const result = interpretResult(sensor({ certification: 'certified' }), raw({ code: 0, elapsedMs: 12 }));
        expect(result.certification).toBe('certified');
    });

    it('propaga la procedencia tambien cuando el sensor falla', () => {
        const result = interpretResult(sensor({ certification: 'operational-unverified' }), raw({ code: 1, stdout: 'boom', elapsedMs: 9 }));
        expect(result.status).not.toBe('pass');
        expect(result.certification).toBe('operational-unverified');
    });

    it('no inventa procedencia cuando la preparacion no la declara', () => {
        const result = interpretResult(sensor(), raw({ code: 0, elapsedMs: 3 }));
        expect(result.certification).toBeUndefined();
    });
});
