import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { Command } from 'commander';
import { registerCycleCommand } from '../../../src/commands/cycle';
import { program as realProgram } from '../../../src/index';
import { resolveSession } from '../../../src/core/audit/sessions';
import { acceptPolicy, proposePolicy } from '../../../src/core/evidence/write-policy';
import { auditFile, auditLines, check, makeAuditRepo, type AuditRepo } from '../../helpers/audit-fixture';

let repo: AuditRepo;
let out: string[]; let err: string[];
let savedSession: string | undefined;

beforeEach(() => {
    savedSession = process.env.CLAUDE_CODE_SESSION_ID;
    delete process.env.CLAUDE_CODE_SESSION_ID;
    repo = makeAuditRepo();
    out = []; err = [];
    jest.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out.push(String(chunk)); return true; });
    jest.spyOn(process.stderr, 'write').mockImplementation((chunk) => { err.push(String(chunk)); return true; });
});
afterEach(() => {
    jest.restoreAllMocks();
    process.exitCode = 0;
    if (savedSession === undefined) delete process.env.CLAUDE_CODE_SESSION_ID; else process.env.CLAUDE_CODE_SESSION_ID = savedSession;
    repo.cleanup();
});

async function cycle(cwd: string, args: string[], stdin = ''): Promise<{ out: string; err: string; code: number }> {
    out.length = 0; err.length = 0; process.exitCode = 0;
    const spy = jest.spyOn(process, 'cwd').mockReturnValue(cwd);
    const program = new Command().exitOverride();
    registerCycleCommand(program, () => Readable.from([Buffer.from(stdin)]));
    try {
        await program.parseAsync(['node', 'awm', 'cycle', ...args]);
    } finally { spy.mockRestore(); }
    return { out: out.join(''), err: err.join(''), code: Number(process.exitCode ?? 0) };
}

test('open freezes the flow exceptions the project approved, in the shape the flow reads', async () => {
    const home = process.env.AWM_HOME!;
    const installed = path.join(home, 'registries', 'flows');
    const step = (id: string, after: string[]) => ({ id, phase: id, after, alternatives: [], repeat: 'once', when: 'always', kind: 'required' });
    const flow = { flowId: 'development-process', revision: 1, steps: [step('spec', []), step('design-review', ['spec'])] };
    fs.mkdirSync(path.join(installed, 'skills', 'development-process'), { recursive: true });
    fs.writeFileSync(path.join(installed, 'skills', 'development-process', 'SKILL.md'),
        `---\nname: development-process\ndescription: flujo\n---\n\n<!-- AWM:FLOW v1 -->\n${JSON.stringify(flow)}\n<!-- /AWM:FLOW -->\n`);
    fs.writeFileSync(path.join(home, 'registries.json'), JSON.stringify([{ name: 'flows', remote: 'file:///flows' }]));
    try {
        repo.git('config', 'user.name', 'test');
        repo.git('config', 'user.email', 'test@example.invalid');
        repo.git('config', 'commit.gpgsign', 'false');
        const raw = { schema: 'awm-workflow/v1', docs: [], retro: [], technical: [],
            flows: [{ id: 'development-process', revision: 1, stepException: 'design-review', reason: 'project-opt-out' }] };
        acceptPolicy(repo.root, raw, proposePolicy(repo.root, raw).digest);
        if (repo.git('status', '--porcelain', '--', 'docs/awm/workflow.json') !== '') {
            repo.git('add', '-A'); repo.git('commit', '-q', '-m', 'chore: policy');
        }

        const { runId } = JSON.parse((await cycle(repo.root, ['open', '--flow', 'development-process'])).out);
        await cycle(repo.root, ['bind', '--run', runId, '--worktree', repo.root]);

        const [opened] = auditLines(repo.root, runId).filter((event) => event.type === 'run.open') as Array<{ data: { flow: { state: string; exceptions: unknown[] } } }>;
        expect(opened.data.flow).toMatchObject({ state: 'selected', exceptions: [
            { flowId: 'development-process', revision: 1, stepId: 'design-review', reason: 'project-opt-out', source: 'docs/awm/workflow.json' },
        ] });
    } finally {
        fs.rmSync(installed, { recursive: true, force: true });
        fs.rmSync(path.join(home, 'registries.json'), { force: true });
    }
});

test('a checkout held by an unfinished run names it, its record and what to do', async () => {
    const open = async (): Promise<string> => JSON.parse((await cycle(repo.root, ['open', '--flow', 'development-process'])).out).runId;
    const holder = await open();
    await cycle(repo.root, ['bind', '--run', holder, '--worktree', repo.root]);
    const next = await open();

    const refused = await cycle(repo.root, ['bind', '--run', next, '--worktree', repo.root]);

    expect(refused.code).toBe(1);
    expect(refused.err).toContain('destination-occupied');
    expect(refused.err).toContain(`<git-common-dir>/awm/cycles/${holder}`);
    expect(refused.err).toContain(`awm cycle resume --run ${holder}`);
    expect(refused.err).toContain(`awm cycle finish --run ${holder} --phase close`);
    expect(refused.err).toContain('git worktree add');
    expect(refused.err).not.toContain(repo.root);
});

test('open, bind, resume and observe drive one run end to end', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = 'session-cli';
    const opened = await cycle(repo.root, ['open', '--flow', 'development-process']);
    expect(opened.code).toBe(0);
    const { runId, state, flow } = JSON.parse(opened.out);
    // No registry is installed in the isolated HOME: the variant is unknown, never invented.
    expect({ state, flow: flow.state }).toEqual({ state: 'pending', flow: 'unknown' });

    const destination = repo.worktree('feat/cli');
    const bound = await cycle(repo.root, ['bind', '--run', runId, '--worktree', destination]);
    expect(JSON.parse(bound.out)).toMatchObject({ runId, generation: 2, state: 'bound' });
    expect(resolveSession(repo.root, 'claude-code', 'session-cli')).toMatchObject({ ok: true, runId, root: destination });
    expect((await cycle(destination, ['resume', '--run', runId])).code).toBe(0);
    const observed = await cycle(destination, ['observe', '--run', runId], JSON.stringify(check('cli-op')));
    expect(JSON.parse(observed.out)).toMatchObject({ duplicate: false, eventId: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(auditLines(destination, runId).at(-1)).toMatchObject({ origin: 'agent', producer: 'agent', type: 'check.result' });
});

test.each([
    ['another flag as a value', ['open', '--flow', '--run']],
    ['a path as run id', ['resume', '--run', '../../../etc']],
    ['a traversal run id', ['observe', '--run', '..']],
])('rejects %s with a static diagnostic and a non-zero exit', async (_name, args) => {
    const result = await cycle(repo.root, args, '{}');
    expect(result.code).toBe(1);
    expect(result.err).toMatch(/^awm cycle \w+: /);
    expect(result.err).not.toContain(repo.root);
    expect(result.err).not.toContain('etc');
});

test('observe bounds stdin and never echoes it; custody and approval types cannot be declared', async () => {
    const { runId } = JSON.parse((await cycle(repo.root, ['open', '--flow', 'development-process'])).out);
    await cycle(repo.root, ['bind', '--run', runId, '--worktree', repo.root]);
    const before = fs.readFileSync(auditFile(repo.root, runId), 'utf8');
    const rejected = [
        'x'.repeat(70 * 1024),
        '{"type":"check.result","operationId":"SECRET-PAYLOAD',
        '{"type":"check.result","type":"check.result","operationId":"a","data":{"checkId":"t","result":"pass"}}',
        JSON.stringify({ type: 'qa.approved', operationId: 'a', data: { identity: 'a'.repeat(40), result: 'certified' } }),
        JSON.stringify({ type: 'custody.transfer', operationId: 'a', data: {} }),
        JSON.stringify([check('array')]),
    ];
    for (const input of rejected) {
        const result = await cycle(repo.root, ['observe', '--run', runId], input);
        expect(result.code).toBe(1);
        expect(result.out).toBe('');
        expect(result.err).not.toContain('SECRET-PAYLOAD');
    }
    expect(fs.readFileSync(auditFile(repo.root, runId), 'utf8')).toBe(before);
});

test('a filesystem failure is reported by its code, never by its path', async () => {
    const { runId } = JSON.parse((await cycle(repo.root, ['open', '--flow', 'development-process'])).out);
    jest.spyOn(fs, 'openSync').mockImplementation(() => { throw Object.assign(new Error(`EACCES: ${repo.root}/private`), { code: 'EACCES' }); });
    const result = await cycle(repo.root, ['resume', '--run', runId]);
    expect(result).toMatchObject({ code: 1, out: '' });
    expect(result.err).toContain('EACCES');
    expect(result.err).not.toContain(repo.root);
});

test('the real program registers the S4 verbs and the dispatch verbs of native capture', () => {
    const cycleCommand = realProgram.commands.find((command) => command.name() === 'cycle')!;
    expect(cycleCommand.commands.map((command) => command.name()).sort()).toEqual(['abandon', 'apply', 'bind', 'capsule', 'finish', 'import-plan', 'observe', 'open', 'policy', 'reopen', 'reserve', 'resume', 'review', 'seal', 'verdict']);
});
