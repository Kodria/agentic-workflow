// cli/src/core/currentness/sources.ts
//
// Every on-disk instruction source a host delivers to a session started in `launchDir`:
// the project's root files, the same files in the directories the host also reads, Context Kernel
// kernel files, CLAUDE.md `@` imports, host rules directories and the user's own files.
//
// Default-deny: anything that cannot be enumerated or read safely is reported in `unobservable`,
// and a session with an unobservable source is never accredited.
//
// Not instructions, so not tracked: agent memory (the agent writes it during the session), skills,
// and settings kept outside files (Cursor user and team rules live in app settings).

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { providerFor, getHookConfig } from '../../providers';
import { homeDir, platform } from '../paths';
import { inspectContextKernel } from '../context-kernel/inspect';

type Provider = 'claude-code' | 'codex' | 'cursor';

const MAX_RESOURCE_BYTES = 4 * 1024 * 1024;
const MAX_SOURCES = 1024;
/** Claude Code follows imports up to four hops (code.claude.com/docs/en/memory). */
const MAX_IMPORT_HOPS = 4;
const MAX_RULE_DEPTH = 16;

/** Any spelling of the key outside a whole-line comment; an empty list names nothing. */
const CODEX_INSTRUCTION_KEY = /^(?!\s*#).*\b(developer_instructions|project_doc_fallback_filenames|model_instructions_file|experimental_instructions_file)["']?\s*=(?!\s*\[\s*\])/m;

export type InstructionDigests = { digests: Record<string, string>; unobservable: string[] };

const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code;
const isMissing = (error: unknown): boolean => errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR';

/** `absent` is an observation; `null` means the file exists but cannot be read as bounded text. */
function read(file: string): { digest: string; text: string } | 'absent' | null {
    try {
        const stat = fs.statSync(file);
        if (!stat.isFile() || stat.size > MAX_RESOURCE_BYTES) return null;
        const data = fs.readFileSync(file);
        return { digest: crypto.createHash('sha256').update(data).digest('hex'), text: data.toString('utf8') };
    } catch (error) {
        return isMissing(error) ? 'absent' : null;
    }
}

const posix = (value: string): string => value.split(path.sep).join('/');

function inside(directory: string, file: string): boolean {
    const relative = path.relative(directory, file);
    return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function real(directory: string): string {
    try { return fs.realpathSync(directory); } catch { return path.resolve(directory); }
}

/** `launchDir` and every directory above it, the filesystem root excluded. */
function chain(launchDir: string): string[] {
    const found: string[] = [];
    for (let current = launchDir; path.dirname(current) !== current; current = path.dirname(current)) found.push(current);
    return found;
}

/** Where an organization's managed CLAUDE.md lives (code.claude.com/docs/en/memory). */
function managedDirectory(): string {
    if (platform() === 'win32') return 'C:\\Program Files\\ClaudeCode';
    return platform() === 'darwin' ? '/Library/Application Support/ClaudeCode' : '/etc/claude-code';
}

/** `@path` tokens of a memory file, ignoring code spans and fenced blocks as the host does. */
function importTokens(markdown: string): string[] {
    const prose: string[] = [];
    let fence: string | undefined;
    for (const line of markdown.split('\n')) {
        const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
        if (fence) {
            if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = undefined;
        } else if (marker) fence = marker;
        else prose.push(line);
    }
    const text = prose.join('\n').replace(/(`+)(?:(?!\1)[^])*?\1/g, ' ');
    return [...text.matchAll(/(?:^|[\s(])@((?:\\ |[^\s`])+)/g)]
        .map((match) => match[1].replace(/\\ /g, ' ').replace(/#.*$/, '').replace(/[.,;:!?)\]}'"]+$/, ''))
        .filter((token) => token !== '');
}

export function instructionDigests(provider: Provider, launchDir: string, root: string): InstructionDigests {
    const digests: Record<string, string> = {};
    const unobservable: string[] = [];
    const seen = new Set<string>();
    const scanned = new Set<string>();
    const memory: Array<{ file: string; text: string }> = [];
    const home = real(homeDir());
    const userHome = providerFor(provider).configHome.resolved;

    const label = (file: string): string => {
        if (inside(userHome, file)) return `user:${posix(path.relative(userHome, file))}`;
        return posix(path.relative(root, file));
    };

    /** Digests one source once. Fixed sources record `absent`; discovered ones only when present. */
    const add = (file: string, options: { name?: string; fixed?: boolean; imports?: boolean } = {}): void => {
        const key = path.resolve(file);
        const scan = (text: string): void => { scanned.add(key); memory.push({ file: key, text }); };
        if (seen.has(key)) {
            // Already digested, now also loaded as memory: its own imports are delivered too.
            const again = options.imports && !scanned.has(key) ? read(key) : null;
            if (again !== null && again !== 'absent') scan(again.text);
            return;
        }
        const name = options.name ?? label(key);
        // At the cap nothing further is read: the set is already known to be unobservable.
        if (seen.size >= MAX_SOURCES) {
            if (fs.existsSync(key) && !unobservable.includes('source count')) unobservable.push('source count');
            return;
        }
        const observed = read(key);
        if (observed === null) { unobservable.push(name); return; }
        if (observed === 'absent' && !options.fixed) return;
        seen.add(key);
        digests[name] = observed === 'absent' ? 'absent' : observed.digest;
        if (observed !== 'absent' && options.imports) scan(observed.text);
    };

    /** Rules directories may link to shared files: links are followed, cycles cut by identity. */
    const rules = (directory: string, extensions: string[], imports: boolean): void => {
        const visited = new Set<string>();
        const walk = (current: string, depth: number): void => {
            let names: string[];
            try {
                const stat = fs.statSync(current, { bigint: true });
                const identity = `${stat.dev}:${stat.ino}`;
                if (visited.has(identity)) return;
                visited.add(identity);
                names = fs.readdirSync(current).sort();
            } catch (error) {
                if (!isMissing(error)) unobservable.push(label(current));
                return;
            }
            for (const entry of names) {
                const file = path.join(current, entry);
                let directoryEntry: boolean;
                try { directoryEntry = fs.statSync(file).isDirectory(); } catch (error) {
                    // A dangling link delivers nothing; its target appearing later is a new source.
                    if (!isMissing(error)) unobservable.push(label(file));
                    continue;
                }
                if (directoryEntry) {
                    if (depth >= MAX_RULE_DEPTH || visited.size > MAX_SOURCES) unobservable.push(label(file));
                    else walk(file, depth + 1);
                } else if (extensions.includes(path.extname(entry))) add(file, { imports });
            }
        };
        walk(directory, 0);
    };

    const fixed = (name: string, imports = false): void => add(path.join(root, name), { name, fixed: true, imports });
    const claudeLike = provider !== 'codex';

    fixed('AGENTS.md', claudeLike);
    fixed('CLAUDE.md', claudeLike);
    fixed('CONSTITUTION.md');
    fixed('.awm/context/index.json');

    if (provider === 'claude-code') {
        fixed('CLAUDE.local.md', true);
        fixed('.claude/CLAUDE.md', true);
        add(path.join(userHome, 'CLAUDE.md'), { name: 'user:CLAUDE.md', fixed: true, imports: true });
        rules(path.join(userHome, 'rules'), ['.md'], true);
        // Claude Code reads its files from the launch directory and every directory above it.
        for (const directory of chain(launchDir)) {
            for (const name of ['CLAUDE.md', 'CLAUDE.local.md', '.claude/CLAUDE.md', 'AGENTS.md']) {
                add(path.join(directory, name), { imports: true });
            }
            rules(path.join(directory, '.claude', 'rules'), ['.md'], true);
        }
        add(path.join(managedDirectory(), 'CLAUDE.md'), { name: 'managed:CLAUDE.md', imports: true });
    }

    // Codex and Cursor read from the project root down to the launch directory, never above.
    const projectChain = chain(launchDir).filter((directory) => directory === root || inside(root, directory));
    if (provider === 'codex') {
        fixed('AGENTS.override.md');
        add(path.join(userHome, 'AGENTS.md'), { name: 'user:AGENTS.md', fixed: true });
        add(path.join(userHome, 'AGENTS.override.md'));
        for (const directory of projectChain) {
            add(path.join(directory, 'AGENTS.override.md'));
            add(path.join(directory, 'AGENTS.md'));
        }
        // These keys deliver instructions, or name files of instructions, that AWM does not resolve.
        const configs = [userHome, ...projectChain.map((directory) => path.join(directory, '.codex'))]
            .map((directory) => path.join(directory, 'config.toml'));
        const overridden = configs.some((config) => {
            const observed = read(config);
            return observed === null || (observed !== 'absent' && CODEX_INSTRUCTION_KEY.test(observed.text));
        });
        if (overridden) unobservable.push('codex instruction overrides in config.toml');
    }
    if (provider === 'cursor') {
        for (const directory of projectChain) {
            add(path.join(directory, 'AGENTS.md'), { imports: true });
            add(path.join(directory, 'CLAUDE.md'), { imports: true });
            add(path.join(directory, '.cursorrules'), { imports: true });
            rules(path.join(directory, '.cursor', 'rules'), ['.md', '.mdc'], true);
        }
    }

    const bootstrap = getHookConfig(provider);
    if (provider !== 'codex' && bootstrap) add(path.join(bootstrap.scriptsDir, 'using-awm.md'), { name: 'awm:using-awm', fixed: true });

    let kernel: ReturnType<typeof inspectContextKernel> | undefined;
    try { kernel = inspectContextKernel(root); } catch { /* reported below */ }
    if (!kernel || kernel.state === 'invalid') unobservable.push('context kernel index');
    else if (kernel.state === 'valid') for (const name of kernel.index.kernelFiles) fixed(name, claudeLike);

    // Imports, breadth first: each file is read once, so a cycle ends by itself.
    let level = memory.splice(0).map((each) => ({ ...each, origin: path.dirname(each.file) }));
    for (let hop = 1; hop <= MAX_IMPORT_HOPS && level.length > 0; hop++) {
        const next: typeof level = [];
        for (const { file, text, origin } of level) {
            for (const token of importTokens(text)) {
                const target = token.startsWith('~/') ? path.join(homeDir(), token.slice(2)) : path.resolve(path.dirname(file), token);
                const shown = inside(root, target) ? posix(path.relative(root, target))
                    : inside(homeDir(), target) ? `~/${posix(path.relative(homeDir(), target))}` : posix(target);
                const name = `import:${shown}`;
                let resolved: string | undefined;
                try {
                    const actual = fs.realpathSync(target);
                    if (fs.statSync(actual).isFile()) resolved = actual;
                } catch (error) {
                    if (!isMissing(error) && errorCode(error) !== 'ENAMETOOLONG') { unobservable.push(name); continue; }
                }
                // Nothing is delivered for it today; a file appearing there later is a change.
                if (resolved === undefined) {
                    if (!seen.has(target) && Object.keys(digests).length < MAX_SOURCES) digests[name] = 'absent';
                    continue;
                }
                if (![real(root), home, real(userHome), real(origin)].some((allowed) => inside(allowed, resolved!))) {
                    unobservable.push(name);
                    continue;
                }
                add(target, { name, imports: true });
                for (const each of memory.splice(0)) next.push({ ...each, origin });
            }
        }
        level = next;
    }

    return { digests, unobservable };
}
