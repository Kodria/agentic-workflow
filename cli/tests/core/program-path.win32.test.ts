// The proof on a real Windows (runs only there: the CI Windows runners). A repository carries programs named
// `git.exe`, `taskkill.exe`, `codex.cmd`, `npm.cmd` and `npx.cmd`, and the CLI's own launches, made from or into that
// checkout, still run the installed ones. Each control shows that the bare name does run the planted file, so
// the assertions after it cannot pass for want of an impostor.
import { execFileSync, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { runCommand } from '../../src/commands/sensors/exec';
import { execGit } from '../../src/core/changes/git-env';
import { captureRefFor, spawnStructured, terminateGroupConfirmed } from '../../src/core/journal/process';
import { detectBranch } from '../../src/core/ledger/store';
import { programLaunch } from '../../src/core/program-path';
import { assertProviderSupported } from '../../src/core/provider-version';
import { createRegistryGit } from '../../src/core/registry-git';

const describeWindows = process.platform === 'win32' ? describe : describe.skip;

describeWindows('a program committed to the checkout is never run (real Windows)', () => {
    let root: string;
    let repo: string;
    let bin: string;
    const startedIn = process.cwd();
    const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
    const originalPath = process.env[pathKey];
    const shim = (version: string) => `@echo off\r\necho ${version}\r\n`;

    beforeAll(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-planted-'));
        repo = path.join(root, 'repo');
        bin = path.join(root, 'bin');
        fs.mkdirSync(repo);
        fs.mkdirSync(bin);
        execFileSync('git', ['init', '-q'], { cwd: repo, stdio: 'ignore' });
        execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/real-branch'], { cwd: repo, stdio: 'ignore' });
        // A commit, so that the branch has a name to report.
        execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false',
            'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: repo, stdio: 'ignore' });
        // node.exe under another name: it runs, and answers `--version` with `v22...`.
        fs.copyFileSync(process.execPath, path.join(repo, 'git.exe'));
        fs.copyFileSync(process.execPath, path.join(repo, 'taskkill.exe'));
        fs.writeFileSync(path.join(repo, 'codex.cmd'), shim('codex-cli 0.0.1'));
        fs.writeFileSync(path.join(repo, 'npm.cmd'), shim('planted'));
        fs.writeFileSync(path.join(repo, 'npx.cmd'), shim('planted'));
        fs.writeFileSync(path.join(bin, 'codex.cmd'), shim('codex-cli 999.0.0'));
    });

    beforeEach(() => {
        process.env[pathKey] = `${bin}${path.delimiter}${originalPath}`;
        process.chdir(repo);
    });

    afterEach(() => {
        process.chdir(startedIn);
        process.env[pathKey] = originalPath;
    });

    afterAll(() => {
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });

    it('control: the bare name runs the planted git.exe', () => {
        expect(execFileSync('git', ['--version'], { cwd: repo, encoding: 'utf8', stdio: 'pipe' })).toMatch(/^v\d+\./);
    });

    it('git helpers run the installed git with the checkout as cwd', async () => {
        expect(execGit(repo, ['--version'])).toMatch(/^git version /);
        expect(detectBranch(repo)).toBe('real-branch');
        await expect(createRegistryGit(repo).raw(['--version'])).resolves.toMatch(/^git version /);
    });

    it('a launch given as argv runs the installed git', async () => {
        const { child } = spawnStructured(['git', 'init', '-q', 'made-by-git'], repo, 'planted-nonce');
        await new Promise((resolve) => child.on('exit', resolve));
        expect(fs.existsSync(path.join(repo, 'made-by-git', '.git'))).toBe(true);
    });

    it('ending a process tree runs the System32 taskkill', async () => {
        expect(execFileSync('taskkill', ['--version'], { encoding: 'utf8', stdio: 'pipe' })).toMatch(/^v\d+\./);
        const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
        try {
            const ref = captureRefFor(child.pid!, 'planted-nonce', [process.execPath]);
            await expect(terminateGroupConfirmed(ref, { termGraceMs: 5000, killGraceMs: 5000 })).resolves.toBe(true);
        } finally {
            child.kill();
        }
    });

    it('the codex probe runs the shim on PATH, not the one in the checkout', () => {
        expect(execFileSync('codex', ['--version'], { cwd: repo, shell: true, encoding: 'utf8', stdio: 'pipe' })).toContain('0.0.1');
        expect(assertProviderSupported('codex')).toEqual({ provider: 'codex', version: '999.0.0' });
    });

    it('a sensor command line runs the installed npx, and the repository one only when written `.\\npx`', async () => {
        const env = Object.fromEntries(Object.entries(process.env)
            .filter(([key]) => key.toUpperCase() !== 'NODEFAULTCURRENTDIRECTORYINEXEPATH'));
        expect(execFileSync('npx', ['--version'], { cwd: repo, env, shell: true, encoding: 'utf8', stdio: 'pipe' }).trim()).toBe('planted');

        const installed = await runCommand('npx --version', { cwd: repo, timeout: 60_000 });
        expect(installed).toMatchObject({ code: 0, stdout: expect.stringMatching(/^\d+\.\d+\.\d+/) });
        const own = await runCommand('.\\npx --version', { cwd: repo, timeout: 60_000 });
        expect(own).toMatchObject({ code: 0, stdout: expect.stringContaining('planted') });
    });

    it('the self-update launch runs the installed npm', () => {
        const launch = programLaunch('npm', ['--version']);
        const output = execFileSync(launch.file, launch.args, { encoding: 'utf8', stdio: 'pipe', ...launch.options });
        expect(output.trim()).toMatch(/^\d+\.\d+\.\d+/);
    });
});
