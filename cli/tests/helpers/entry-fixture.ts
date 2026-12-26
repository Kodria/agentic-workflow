import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';

/** Isolated HOME + AWM_HOME with one git-backed registry and a project root (ENT-02 fixtures). */
export function entryFixture() {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'awm-entry-')));
    const home = path.join(base, 'home');
    const awmHome = path.join(home, '.awm');
    const root = path.join(base, 'project');
    const registry = path.join(awmHome, 'registries', 'baseline');
    fs.mkdirSync(path.join(registry, 'skills'), { recursive: true });
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(awmHome, 'registries.json'), JSON.stringify([{ name: 'baseline', remote: 'https://example.invalid/baseline.git' }]));
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' });
    const commitRegistry = (marker: string) => {
        fs.writeFileSync(path.join(registry, 'marker'), marker);
        git(registry, 'add', '-A');
        git(registry, 'commit', '-m', marker);
    };
    git(registry, 'init', '-q');
    commitRegistry('one');
    git(root, 'init', '-q');
    fs.writeFileSync(path.join(root, 'AGENTS.md'), '# instructions A\n');

    const saved = { HOME: process.env.HOME, AWM_HOME: process.env.AWM_HOME };
    process.env.HOME = home;
    process.env.AWM_HOME = awmHome;

    const jsonl = (file: string, records: unknown[]) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, records.map((record) => `${JSON.stringify(record)}\n`).join(''));
        return file;
    };

    return {
        base, home, awmHome, root, registry, commitRegistry,
        /** Writes a file below the fixture base, creating its directories. */
        write: (relative: string, text: string) => {
            const file = path.join(base, relative);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, text);
            return file;
        },
        /** A Claude Code transcript where the host keeps it, or at `file`. */
        claudeTranscript: (sessionId: string, records: unknown[], file = path.join(home, '.claude', 'projects', '-project', `${sessionId}.jsonl`)) => jsonl(file, records),
        /** A Codex rollout where the host keeps it. */
        codexRollout: (threadId: string, records: unknown[]) => jsonl(path.join(home, '.codex', 'sessions', '2026', '12', '24', `rollout-2026-12-24T10-00-00-${threadId}.jsonl`), records),
        /** The environment a Claude Code host gives a SessionStart hook. */
        hookEnv: (sessionId: string): NodeJS.ProcessEnv => ({ CLAUDE_CODE_SESSION_ID: sessionId, CLAUDE_PROJECT_DIR: root }),
        event: (sessionId: string, source = 'startup') => ({ hook_event_name: 'SessionStart', session_id: sessionId, source, cwd: root }),
        edit: (text = '# instructions B\n') => fs.writeFileSync(path.join(root, 'AGENTS.md'), text),
        cleanup() {
            for (const key of ['HOME', 'AWM_HOME'] as const) {
                if (saved[key] === undefined) delete process.env[key];
                else process.env[key] = saved[key];
            }
            fs.rmSync(base, { recursive: true, force: true });
        },
    };
}
