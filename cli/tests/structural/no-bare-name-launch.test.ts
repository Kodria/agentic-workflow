// Guard: on Windows a program started by bare name is looked up in the current directory before PATH, and the CLI
// runs with a repository checkout as that directory. So every launch under cli/src names its program through
// core/program-path.ts (or is process.execPath), and every launch through a shell is listed here. The source is read
// with the TypeScript parser, so a comment or a string cannot hide or fake a call.
//
// What this does NOT see, and review has to:
//  - a launcher called under another name: bound to a variable (`const run = execFileSync`), injected (`io.run`),
//    promisified under a new name, or reached by computed access (`cp['spawn']`);
//  - a program started by a dependency (only simple-git is checked);
//  - a RESOLVED entry below is trusted by its text, whatever the variable holds at that point;
//  - `shell` arriving through a spread or an options object built under another key;
//  - the names written inside a shell command line, which the shell looks up itself (legacy sensor strings).
import fs from 'fs';
import path from 'path';
import ts from 'typescript';

const SRC_ROOT = path.join(__dirname, '../../src');

/** What child_process offers, plus the names this code base binds it to. */
const LAUNCHERS = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'execFileAsync', 'execSync', 'fork']);

/** Every `shell` option that is not literally `false`, and why each may be there. */
const SHELLS = [
    // A sensor's legacy command line, run by the resolved shell; then the flag that asks for that launch.
    "commands/sensors/exec.ts: shell: isWindowsNative() ? programPath('cmd.exe') : true",
    'commands/sensors/exec.ts: shell: true',
    // The one Windows shell launch of the helper: System32 cmd.exe, plain words, outside the checkout.
    "core/program-path.ts: shell: programPath('cmd.exe', host)",
    // POSIX only: on Windows this is false and `launch.options` says what runs.
    'core/update-check.ts: shell: !isWindowsNative()',
];

/** First arguments that are already resolved where they are built. Each entry says by what. */
const RESOLVED: Record<string, string[]> = {
    // The shell launch of a sensor's own command line (the shell itself is resolved), and a structured
    // command already resolved by resolveStructuredExecutable, optionally behind the absolute prlimit.
    'commands/sensors/exec.ts': ['input.executable', 'prlimit ?? input.executable'],
    // `launch` is a programLaunch result.
    'core/model-policy/native-codex.ts': ['launch.file'],
    'core/provider-version.ts': ['launch.file'],
    'core/update-check.ts': ['launch.file'],
    // `file` comes from executablePath, which resolves over searchDirectories.
    'core/model-policy/native-runtime.ts': ['file'],
};

function sourceFiles(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        return entry.isDirectory() ? sourceFiles(full) : entry.name.endsWith('.ts') ? [full] : [];
    });
}

export function shellOptions(source: string, file: string): string[] {
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const found: string[] = [];
    const visit = (node: ts.Node): void => {
        if (ts.isPropertyAssignment(node) && node.name.getText(tree).replace(/['"]/g, '') === 'shell') {
            if (node.initializer.kind !== ts.SyntaxKind.FalseKeyword) found.push(`${file}: shell: ${node.initializer.getText(tree)}`);
        }
        if (ts.isShorthandPropertyAssignment(node) && node.name.text === 'shell') found.push(`${file}: shell`);
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
            && ts.isPropertyAccessExpression(node.left) && node.left.name.text === 'shell') {
            found.push(`${file}: .shell = ${node.right.getText(tree)}`);
        }
        ts.forEachChild(node, visit);
    };
    visit(tree);
    return found;
}

export function bareLaunches(source: string, file: string): string[] {
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const found: string[] = [];
    const childProcess = (node: ts.Expression | undefined): boolean =>
        !!node && ts.isStringLiteral(node) && /^(node:)?child_process$/.test(node.text);
    const visit = (node: ts.Node): void => {
        // A renamed or namespace import would slip past the names below.
        if (ts.isImportDeclaration(node) && childProcess(node.moduleSpecifier)) {
            const bindings = node.importClause?.namedBindings;
            if (node.importClause?.name || (bindings && !ts.isNamedImports(bindings))) found.push(`${file}: import child_process by name only`);
            if (bindings && ts.isNamedImports(bindings)) {
                for (const element of bindings.elements) {
                    if (element.propertyName) found.push(`${file}: do not rename ${element.propertyName.text}`);
                }
            }
        }
        if (ts.isCallExpression(node)) {
            const callee = node.expression;
            if ((callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require')) && childProcess(node.arguments[0])) {
                found.push(`${file}: import child_process at the top of the file`);
            }
            // `exec` counts only as a plain call: `pattern.exec(...)` is a regular expression.
            const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) && callee.name.text !== 'exec' ? callee.name.text : '';
            if (LAUNCHERS.has(name) || name === 'exec') {
                const first = node.arguments[0];
                const program = first?.getText(tree) ?? '';
                // The call itself: `programPath('git') + ' status'` is a command line, not a program.
                const resolved = !!first && ts.isCallExpression(first) && first.expression.getText(tree) === 'programPath';
                if (!resolved && program !== 'process.execPath' && !RESOLVED[file]?.includes(program)) {
                    found.push(`${file}: ${name}(${program}, ...)`);
                }
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(tree);
    return found;
}

describe('no program is launched by bare name (structural)', () => {
    it('fires on the offending shapes and not on the sanctioned ones', () => {
        const offending = [
            "execFileSync('git', ['status'])", 'spawn(command, args)', "host.spawn(command, args)", "execSync('git status')",
            "exec('git status')", "import { spawn as run } from 'child_process';", "import * as cp from 'child_process';",
            "const cp = require('node:child_process')", "execSync(programPath('git') + ' status')",
        ];
        for (const source of offending) expect(bareLaunches(source, 'x.ts')).not.toEqual([]);
        const sanctioned = [
            "execFileSync(programPath('git'), ['status'])", 'spawn(process.execPath, [worker])', '/a/.exec(line)',
            "// execFileSync('git')\nconst text = \"spawn('git')\";", "import { spawn } from 'child_process';",
        ];
        for (const source of sanctioned) expect(bareLaunches(source, 'x.ts')).toEqual([]);
    });

    const everyFile = (scan: (source: string, file: string) => string[]) => sourceFiles(SRC_ROOT).flatMap((full) =>
        scan(fs.readFileSync(full, 'utf8'), path.relative(SRC_ROOT, full).split(path.sep).join('/')));

    it('holds for every file under cli/src', () => {
        expect(everyFile(bareLaunches)).toEqual([]);
    });

    it('sees a shell option however it is written, and leaves `shell: false` alone', () => {
        for (const source of ["spawn(x, { shell: true })", "spawn(x, { 'shell': '/bin/sh' })", 'spawn(x, { shell })', 'options.shell = true;']) {
            expect(shellOptions(source, 'x.ts')).toHaveLength(1);
        }
        expect(shellOptions('spawn(x, { shell: false }); type T = { shell: boolean };', 'x.ts')).toEqual([]);
    });

    it('lists every launch through a shell, each as often as it occurs', () => {
        expect(everyFile(shellOptions).sort()).toEqual([...SHELLS].sort());
    });

    it('gives simple-git, which spawns `git` itself, the resolved binary', () => {
        const factory = fs.readFileSync(path.join(SRC_ROOT, 'core/registry-git.ts'), 'utf8');
        expect(factory).toMatch(/simpleGit\(\{[\s\S]*?\.\.\.registryGitBinary\(\)/);
    });
});
