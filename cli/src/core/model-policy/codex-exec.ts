// A fresh read-only Codex process owns one review. The controller cannot supply
// an executable, arguments, transcript, prompt file or final answer.
import { spawn } from 'child_process';
import { AuditError } from '../audit/schema';
import { parseJsonNoDuplicate } from '../plan/json';
import { programLaunch } from '../program-path';

const MAX_OUTPUT = 4 * 1024 * 1024;
const MAX_PROMPT = 256 * 1024;
const failed = () => new AuditError('io', 'Codex review failed or did not complete a single verified turn; check network and login before reserving another round');

type Turn = { thread: string; answer: string };
function object(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw failed();
    return value as Record<string, unknown>;
}

/** Internal protocol, not a CLI input. Require the entire successful stream, including its end. */
function readTurn(output: Buffer): Turn {
    const lines = new TextDecoder('utf-8', { fatal: true }).decode(output).trimEnd().split('\n');
    if (lines.length < 4 || lines.length > 16384) throw failed();
    const event = (line: string) => object(parseJsonNoDuplicate(line));
    const first = event(lines[0]);
    const thread = first.thread_id;
    if (first.type !== 'thread.started' || typeof thread !== 'string'
        || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(thread)) throw failed();
    // Some releases report missing model metadata as an error item before the turn,
    // even on successful execution. No other prelude or in-turn error is accepted.
    const prelude = event(lines[1]);
    let start = 1;
    if (prelude.type === 'item.completed') {
        const info = object(prelude.item);
        if (info.type !== 'error' || (info.severity !== undefined && info.severity !== 'warning')
            || typeof info.message !== 'string' || !/^Model metadata for `[a-zA-Z0-9._-]+` not found\. Defaulting to fallback metadata; this can degrade performance and cause issues\.$/.test(info.message)) throw failed();
        start++;
    }
    if (event(lines[start]).type !== 'turn.started' || event(lines[lines.length - 1]).type !== 'turn.completed') throw failed();
    let answer: string | undefined;
    for (const line of lines.slice(start + 1, -1)) {
        const next = event(line);
        if (answer !== undefined || typeof next.type !== 'string' || !['item.started', 'item.updated', 'item.completed'].includes(next.type)) throw failed();
        const item = object(next.item);
        if (typeof item.type !== 'string' || !['agent_message', 'reasoning', 'command_execution', 'todo_list'].includes(item.type)) throw failed();
        if (next.type !== 'item.completed' || item.type !== 'agent_message' || item.phase === 'commentary') continue;
        if ((item.phase !== undefined && item.phase !== 'final_answer') || typeof item.text !== 'string' || !item.text) throw failed();
        answer = item.text;
    }
    if (!answer) throw failed();
    return { thread, answer };
}

export function executeCodexReview(root: string, prompt: string): Promise<Turn> {
    if (process.platform === 'win32' || Buffer.byteLength(prompt) > MAX_PROMPT) throw failed();
    const launch = programLaunch('codex', ['exec', '--json', '--ephemeral', '--sandbox', 'read-only',
        '--ignore-user-config', '-c', 'approval_policy="never"', '--disable', 'multi_agent_v2', '--disable', 'multi_agent', '-']);
    return new Promise((resolve, reject) => {
        const child = spawn(launch.file, launch.args, { ...launch.options, cwd: root, detached: true,
            shell: false, stdio: ['pipe', 'pipe', 'ignore'] });
        const chunks: Buffer[] = [];
        let size = 0;
        let done = false;
        const fail = () => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            if (child.pid && child.exitCode === null && child.signalCode === null) {
                try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
            }
            reject(failed());
        };
        const timer = setTimeout(fail, 10 * 60 * 1000);
        child.on('error', fail);
        child.stdin.on('error', fail);
        child.stdout.on('error', fail);
        child.stdout.on('data', (chunk: Buffer) => {
            if (done) return;
            size += chunk.length;
            if (size > MAX_OUTPUT) return fail();
            chunks.push(chunk);
        });
        child.once('close', code => {
            if (done) return;
            if (code !== 0 || !child.stdin.writableFinished) return fail();
            clearTimeout(timer);
            done = true;
            try { resolve(readTurn(Buffer.concat(chunks))); }
            catch { reject(failed()); }
        });
        child.stdin.end(prompt);
    });
}
