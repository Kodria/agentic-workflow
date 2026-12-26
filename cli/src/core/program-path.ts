// Which file a program name starts. Leaf module: no sibling imports.
//
// SECURITY: started by bare name on Windows, a program is looked up in the current directory before PATH, both by
// libuv (spawn without a shell, using the child's cwd) and by cmd.exe. The CLI runs inside repository checkouts, so
// a committed `git.exe` or `codex.cmd` would run in place of the installed one. Every launch in cli/src names its
// program through here (tests/structural/no-bare-name-launch.test.ts). Outside Windows nothing changes: PATH alone
// is already what is searched.
import fs from 'fs';
import os from 'os';
import path from 'path';

/** The machine a name is resolved on; every part defaults to this process's. Injected to exercise Windows elsewhere. */
export type ProgramHost = {
    platform?: NodeJS.Platform;
    /** The environment the child will get: its PATH is the one searched. */
    env?: NodeJS.ProcessEnv;
    isFile?: (file: string) => boolean;
};

export type ProgramLaunch = {
    file: string;
    args: string[];
    /** To spread over the spawn options: empty when the program needs nothing special. */
    options: { shell?: string; cwd?: string; env?: NodeJS.ProcessEnv; windowsHide?: boolean };
};

/** Tools that ship with Windows, relative to System32. PATH has no say in where they come from. */
const SYSTEM_TOOLS = new Map([
    ['cmd', ['cmd.exe']],
    ['taskkill', ['taskkill.exe']],
    ['powershell', ['WindowsPowerShell', 'v1.0', 'powershell.exe']],
]);

/** What `cmd.exe` passes through as written. */
const SHELL_WORD = /^[A-Za-z0-9._=@-]+$/;

/** A drive or a share: `.`, `bin`, `\bin` and `C:bin` all depend on the current directory. */
const FULLY_QUALIFIED = /^([A-Za-z]:[\\/]|[\\/]{2}[^\\/])/;

const windows = (host: ProgramHost): boolean => (host.platform ?? process.platform) === 'win32';

/** A name that already says where the program is was not looked up, so it is left to whoever wrote it. */
const isPath = (name: string): boolean => /[\\/:]/.test(name);

/** Windows names are case-insensitive, a copy of process.env is not; Node keeps the first spelling in sort order. */
function variable(env: NodeJS.ProcessEnv, name: string): string | undefined {
    const key = Object.keys(env).sort().find((candidate) => candidate.toUpperCase() === name);
    return key === undefined ? undefined : env[key];
}

/** The PATH entries a program may be taken from. */
export function searchDirectories(host: ProgramHost = {}): string[] {
    const env = host.env ?? process.env;
    if (!windows(host)) return (env.PATH ?? '').split(':').filter(Boolean);
    const value = variable(env, 'PATH') ?? variable(process.env, 'PATH') ?? '';
    // An entry may be quoted to carry a `;`.
    return (value.match(/(?:"[^"]*"?|[^;])+/g) ?? [])
        .map((entry) => entry.replace(/^"|"$/g, ''))
        .filter((entry) => FULLY_QUALIFIED.test(entry));
}

function system32(host: ProgramHost, ...rest: string[]): string {
    const root = variable(host.env ?? process.env, 'SYSTEMROOT') ?? variable(process.env, 'SYSTEMROOT');
    return path.win32.join(root && FULLY_QUALIFIED.test(root) ? root : 'C:\\Windows', 'System32', ...rest);
}

/**
 * What stands for a program that was not found: starting it fails with ENOENT like any missing program. Never the
 * bare name, which would be searched for again; `<` cannot be part of a Windows file name, so nothing can be there.
 */
export function unresolvedProgram(name: string, host: ProgramHost = {}): string {
    return system32(host, '<not-found>', name);
}

/** Whether this path is something a launch can start: a file, or a link to one. */
export function isProgramFile(file: string): boolean {
    try { return fs.statSync(file).isFile(); }
    catch {
        // Store app aliases cannot be followed by stat, yet Windows starts them.
        try { return !fs.lstatSync(file).isDirectory(); } catch { return false; }
    }
}

/** First match, directory by directory. As libuv does, a name with an extension is also tried as written. */
function find(name: string, extensions: string[], host: ProgramHost): string | undefined {
    const names = [...(/\.[^.]+$/.test(name) ? [name] : []), ...extensions.map((extension) => name + extension)];
    const isFile = host.isFile ?? isProgramFile;
    for (const directory of searchDirectories(host)) {
        for (const candidate of names) {
            const file = path.win32.join(directory, candidate);
            if (isFile(file)) return file;
        }
    }
    return undefined;
}

/** The program to hand `spawn` or `execFile` without a shell. */
export function programPath(name: string, host: ProgramHost = {}): string {
    if (!windows(host) || isPath(name)) return name;
    const tool = SYSTEM_TOOLS.get(name.toLowerCase().replace(/\.exe$/, ''));
    if (tool) return system32(host, ...tool);
    // Without a shell CreateProcess starts only these two.
    return find(name, ['.com', '.exe'], host) ?? unresolvedProgram(name, host);
}

/** The environment that stops `cmd.exe`, and what inherits it, from looking for a program in the current directory. */
export function withoutCurrentDirectorySearch(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    // Windows looks only at whether the variable is there, under any spelling.
    const others = Object.entries(env).filter(([key]) => key.toUpperCase() !== 'NODEFAULTCURRENTDIRECTORYINEXEPATH');
    return { ...Object.fromEntries(others), NoDefaultCurrentDirectoryInExePath: '1' };
}

/**
 * How to start a program that on Windows may be a `.cmd` shim (npm installs `npm`, `codex` and the like that way),
 * which only `cmd.exe` can run. The shim is named by its full path, and both `cmd.exe` and the shim looking for
 * `node` are told not to look in the current directory, which is moved out of the checkout as well. `cmd.exe` gets
 * nothing but plain words.
 */
export function programLaunch(name: string, args: string[], host: ProgramHost = {}): ProgramLaunch {
    if (!windows(host) || isPath(name)) return { file: name, args, options: {} };
    if (![name, ...args].every((word) => SHELL_WORD.test(word))) throw new Error(`invalid argument to launch ${name} on Windows`);
    const env = host.env ?? process.env;
    const options = { cwd: os.homedir(), env: withoutCurrentDirectorySearch(env), windowsHide: true };
    const extensions = (variable(env, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD').toLowerCase().split(';')
        .filter((extension) => ['.com', '.exe', '.bat', '.cmd'].includes(extension));
    const found = find(name, extensions, host);
    // Quotes keep `&` and the like literal in a path, but not `%`.
    if (found === undefined || /["%\u0000-\u001f]/.test(found)) return { file: unresolvedProgram(name, host), args, options };
    if (!/\.(cmd|bat)$/i.test(found)) return { file: found, args, options };
    return { file: [`"${found}"`, ...args].join(' '), args: [], options: { ...options, shell: programPath('cmd.exe', host) } };
}
