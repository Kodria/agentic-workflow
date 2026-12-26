import {
    execFileSync,
    type ExecFileSyncOptionsWithStringEncoding,
} from 'child_process';
import { AgentTarget, providerFor } from '../providers';
import { compareSemver } from './versioning';
import { isWindowsNative } from './paths';
import { programLaunch, type ProgramHost } from './program-path';

type Exec = (
    command: string,
    args: string[],
    options: ExecFileSyncOptionsWithStringEncoding,
) => string | Buffer;

export function assertProviderSupported(
    agent: AgentTarget,
    exec: Exec = execFileSync,
    host?: ProgramHost,
): { provider: AgentTarget; version: string | null } {
    const provider = providerFor(agent);
    if (!provider.versionCommand || !provider.minimumVersion) {
        return { provider: agent, version: null };
    }

    let output: string;
    try {
        // On Windows `codex` is a `.cmd` shim (npm), which only a shell can run, and the checkout this usually runs
        // in must not be able to supply it: programLaunch resolves both.
        const launch = programLaunch(provider.versionCommand.command, provider.versionCommand.args, host);
        output = exec(launch.file, launch.args, {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            timeout: 5000,
            shell: false,
            ...launch.options,
        }).toString();
    } catch (error) {
        const err = error as NodeJS.ErrnoException & { stderr?: Buffer | string };
        // `provider.label` y `versionCommand`, no "Codex" literal. Esta funcion es
        // generica sobre AgentTarget desde siempre, pero cada mensaje y el patron de
        // parseo nombraban al unico provider que hoy declara `versionCommand` — el
        // segundo en declararlo habria reportado "Codex no esta instalado" al no
        // encontrar SU binario, y habria fallado a parsear una salida perfectamente
        // valida contra el formato de otro programa.
        //
        // A program that is not installed is a spawn-level ENOENT. Through cmd.exe there is a second shape: the
        // shim starts and what it needs (`node`) is missing, which the shell reports on stderr with a non-zero exit.
        const shellCommandNotFound = isWindowsNative()
            && /is not recognized as an internal or external command/i.test(String(err.stderr ?? ''));
        if (err.code === 'ENOENT' || shellCommandNotFound) {
            throw new Error(
                `${provider.label} is not installed or not available on PATH ` +
                `(tried \`${provider.versionCommand.command}\`). Install it, then re-run.`,
            );
        }
        throw new Error(`${provider.label} version probe failed: ${(error as Error).message}`);
    }

    const match = output.trim().match(provider.versionCommand.versionPattern);
    if (!match) {
        throw new Error(`could not parse ${provider.label} version from: ${output.trim()}`);
    }
    if (compareSemver(match[1], provider.minimumVersion) < 0) {
        throw new Error(`requires ${provider.label} >= ${provider.minimumVersion}; found ${match[1]}`);
    }

    return { provider: agent, version: match[1] };
}
