// Which file a program name starts (core/program-path.ts). Platform, environment and file system are injected,
// so the Windows rules run on every runner. The proof against a real Windows is program-path.win32.test.ts.
import os from 'os';
import { simpleGit } from 'simple-git';
import { programLaunch, programPath, searchDirectories, type ProgramHost, withoutCurrentDirectorySearch } from '../../src/core/program-path';
import { registryGitBinary } from '../../src/core/registry-git';

const win = (files: string[], env: NodeJS.ProcessEnv = {}): ProgramHost => ({
    platform: 'win32',
    env: { PATH: 'C:\\tools;D:\\more', SystemRoot: 'C:\\Windows', ...env },
    // NTFS is case-insensitive.
    isFile: (file) => files.some((known) => known.toLowerCase() === file.toLowerCase()),
});
const UNRESOLVED = 'C:\\Windows\\System32\\<not-found>\\';

describe('programPath', () => {
    it('leaves every name alone outside Windows', () => {
        for (const platform of ['linux', 'darwin'] as const) {
            for (const name of ['git', 'taskkill', './tool', '/usr/bin/git']) {
                expect(programPath(name, { platform, env: { PATH: '/nowhere' }, isFile: () => false })).toBe(name);
            }
        }
    });

    it('takes the first fully qualified PATH entry that has the program', () => {
        expect(programPath('git', win(['D:\\more\\git.exe']))).toBe('D:\\more\\git.exe');
        expect(programPath('git', win(['C:\\tools\\git.exe', 'D:\\more\\git.exe']))).toBe('C:\\tools\\git.exe');
    });

    it('never looks in the current directory or in a relative, empty or drive-relative PATH entry', () => {
        const env = { PATH: ';.;..\\bin;node_modules\\.bin;\\rooted;E:drive-relative;;C:\\tools' };
        const planted = ['git.exe', '.\\git.exe', '..\\bin\\git.exe', 'node_modules\\.bin\\git.exe', '\\rooted\\git.exe', 'E:drive-relative\\git.exe'];
        expect(programPath('git', win(planted, env))).toBe(`${UNRESOLVED}git`);
        expect(programPath('git', win([...planted, 'C:\\tools\\git.exe'], env))).toBe('C:\\tools\\git.exe');
    });

    it('reads PATH as Windows does: any case of the name, quoted entries, UNC shares', () => {
        const host: ProgramHost = { ...win(['C:\\a;b\\git.exe']), env: { Path: '"C:\\a;b"' } };
        expect(programPath('git', host)).toBe('C:\\a;b\\git.exe');
        expect(programPath('git', win(['\\\\server\\share\\git.exe'], { PATH: '\\\\server\\share' }))).toBe('\\\\server\\share\\git.exe');
        // Node hands the child the first spelling in sort order.
        expect(searchDirectories({ platform: 'win32', env: { Path: 'C:\\old', PATH: 'C:\\new' } })).toEqual(['C:\\new']);
    });

    it('tries what libuv tries without a shell: .com then .exe, and a name with an extension as written first', () => {
        expect(programPath('tool', win(['C:\\tools\\tool.exe', 'C:\\tools\\tool.com']))).toBe('C:\\tools\\tool.com');
        expect(programPath('tool.exe', win(['C:\\tools\\tool.exe']))).toBe('C:\\tools\\tool.exe');
        expect(programPath('python3.12', win(['C:\\tools\\python3.12.exe']))).toBe('C:\\tools\\python3.12.exe');
        // A shim or an extensionless script cannot be started without a shell.
        expect(programPath('codex', win(['C:\\tools\\codex', 'C:\\tools\\codex.cmd']))).toBe(`${UNRESOLVED}codex`);
    });

    it.each([
        ['taskkill', 'D:\\Win\\System32\\taskkill.exe'],
        ['cmd.exe', 'D:\\Win\\System32\\cmd.exe'],
        ['powershell.exe', 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'],
    ])('takes the system tool %s from System32, whatever PATH says', (name, expected) => {
        expect(programPath(name, win([`C:\\tools\\${name}`], { SystemRoot: 'D:\\Win' }))).toBe(expected);
    });

    it('does not trust a relative SystemRoot', () => {
        expect(programPath('taskkill', win([], { SystemRoot: 'windows' }))).toBe('C:\\Windows\\System32\\taskkill.exe');
    });

    it('answers a missing program with a path nothing can create, never with the bare name', () => {
        const unresolved = programPath('git', win([]));
        expect(unresolved).toBe(`${UNRESOLVED}git`);
        // `<` is not allowed in a Windows file name, so no one can plant a program there.
        expect(unresolved).toContain('<');
    });

    it('leaves a name that already says where the program is', () => {
        for (const name of ['C:\\x\\git.exe', '.\\git.exe', 'bin/git', 'C:git']) expect(programPath(name, win([]))).toBe(name);
    });
});

describe('programLaunch', () => {
    const shimmed = win(['C:\\Program Files\\nodejs\\npm.cmd', 'C:\\Program Files\\nodejs\\npm'], { PATH: 'C:\\Program Files\\nodejs' });

    it('changes nothing outside Windows', () => {
        expect(programLaunch('npm', ['i', '-g', 'x@latest'], { platform: 'linux' })).toEqual({ file: 'npm', args: ['i', '-g', 'x@latest'], options: {} });
    });

    it('runs a .cmd shim by its full quoted path through the System32 cmd.exe, away from the checkout', () => {
        expect(programLaunch('npm', ['i', '-g', 'agentic-workflow-manager@latest'], shimmed)).toEqual({
            file: '"C:\\Program Files\\nodejs\\npm.cmd" i -g agentic-workflow-manager@latest',
            args: [],
            options: {
                shell: 'C:\\Windows\\System32\\cmd.exe', cwd: os.homedir(), windowsHide: true,
                env: expect.objectContaining({ NoDefaultCurrentDirectoryInExePath: '1', PATH: 'C:\\Program Files\\nodejs' }),
            },
        });
    });

    it('starts a real executable without a shell, still away from the checkout', () => {
        const launch = programLaunch('codex', ['--version'], win(['C:\\tools\\codex.exe', 'C:\\tools\\codex.cmd'], { PATHEXT: '.EXE;.CMD' }));
        expect(launch).toMatchObject({ file: 'C:\\tools\\codex.exe', args: ['--version'], options: { cwd: os.homedir() } });
        expect(launch.options.shell).toBeUndefined();
    });

    it('follows PATHEXT order, ignoring what only a script host could run', () => {
        const files = ['C:\\tools\\codex.vbs', 'C:\\tools\\codex.cmd', 'C:\\tools\\codex.exe'];
        expect(programLaunch('codex', [], win(files, { PATHEXT: '.VBS;.CMD;.EXE' })).file).toBe('"C:\\tools\\codex.cmd"');
    });

    it('leaves a missing program unresolved, with no shell to search for it', () => {
        const launch = programLaunch('codex', ['--version'], win(['codex.cmd', '.\\codex.cmd'], { PATH: '.' }));
        expect(launch.file).toBe(`${UNRESOLVED}codex`);
        expect(launch.options.shell).toBeUndefined();
    });

    it('does not hand cmd.exe a path it would expand', () => {
        const launch = programLaunch('codex', [], win(['C:\\a%x%\\codex.cmd'], { PATH: 'C:\\a%x%' }));
        expect(launch.file).toBe(`${UNRESOLVED}codex`);
        expect(launch.options.shell).toBeUndefined();
    });

    it.each(['& calc', '%PATH%', 'a|b', '"quoted"', 'a^b', 'x\ny', ''])('refuses the argument %j for a program named on Windows', (argument) => {
        expect(() => programLaunch('npm', ['view', argument], shimmed)).toThrow(/invalid/);
    });

    it('keeps a program given by path as it is', () => {
        expect(programLaunch('C:\\x\\codex.exe', ['-e', 'a b'], win([]))).toEqual({ file: 'C:\\x\\codex.exe', args: ['-e', 'a b'], options: {} });
    });
});

describe('withoutCurrentDirectorySearch', () => {
    it('sets the variable cmd.exe looks for, replacing any other spelling of it', () => {
        const env = { PATH: 'C:\\tools', NODEFAULTCURRENTDIRECTORYINEXEPATH: '', nodefaultcurrentdirectoryinexepath: '0' };
        expect(withoutCurrentDirectorySearch(env)).toEqual({ PATH: 'C:\\tools', NoDefaultCurrentDirectoryInExePath: '1' });
        expect(Object.keys(env)).toHaveLength(3);
    });
});

describe('simple-git, which spawns `git` itself', () => {
    it('is left as it is outside Windows', () => {
        expect(registryGitBinary({ platform: 'linux' })).toEqual({});
    });

    it('accepts the resolved binary, spaces and all', () => {
        const options = registryGitBinary(win(['C:\\Program Files\\Git\\cmd\\git.exe'], { PATH: 'C:\\Program Files\\Git\\cmd' }));
        expect(options).toEqual({ binary: 'C:\\Program Files\\Git\\cmd\\git.exe', unsafe: { allowUnsafeCustomBinary: true } });
        expect(() => simpleGit({ ...options })).not.toThrow();
        // The opt-in is what allows it: without it simple-git refuses the path.
        expect(() => simpleGit({ binary: options.binary! })).toThrow(/custom binary/);
    });
});
