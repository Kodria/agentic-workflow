import path from 'path';

/**
 * The program a launch starts, however it was named: `git`, `C:\Program Files\Git\cmd\git.exe` or the shell form
 * `"C:\npm\codex.cmd" --version`. On Windows the CLI names programs by full path (core/program-path.ts), so a test
 * that looks for one must not compare the bare name.
 */
export function programName(file: unknown): string {
    const text = String(file);
    const quoted = /^"([^"]*)"/.exec(text);
    return path.win32.basename(quoted ? quoted[1] : text).replace(/\.(exe|com|cmd|bat)$/i, '').toLowerCase();
}
