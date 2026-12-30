import { importPackage, previewPackage } from '../../../src/core/evidence/external-plan';
import * as capsule from '../../../src/core/evidence/capsule';
import * as codex from '../../../src/core/model-policy/codex-exec';
import { managedReview } from '../../../src/core/evidence/managed-codex';
import { childIdentity, sessionRef } from '../../../src/core/evidence/dispatch-record';
import { settleReturn } from '../../../src/core/evidence/settlement';
import { validatePlanFile } from '../../../src/core/plan/validate';
import fs from 'fs';
import path from 'path';
import { makeNativeRepo, receiptsAt, runCli, verdictOf, writtenState } from '../../helpers/native-fixture';
import { PLAN, PLAN_FILES } from '../../helpers/capsule-fixture';
import { posixOnly } from '../../helpers/platform';

const parent = 'controller';
const fixture = () => {
    const repo = makeNativeRepo({ negotiated: true });
    const { home, root, runId } = repo;
    const sensor = { source: 'project', enabled: true, fast: true, formatter: 'exit-code',
        command: { executable: 'node', resolution: 'path', args: ['-e', 'process.exit(0)'] } };
    repo.commit({ ...PLAN_FILES, 'src/unit.ts': 'export const n = 1;', '.awm/sensors.json':
        JSON.stringify({ schemaVersion: 3, mode: 'project-sensors', sensors: { unit: sensor } }) }, 'candidate');
    const counter = path.join(home, 'count');
    const env = { CODEX_THREAD_ID: parent, PATH: home + path.delimiter + process.env.PATH };
    fs.writeFileSync(path.join(home, 'codex'), `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
if (args[0] !== 'exec' || !args.includes('--json') || !args.includes('--ephemeral')
    || args[args.indexOf('--sandbox') + 1] !== 'read-only' || args.at(-1) !== '-') process.exit(10);
const prompt = fs.readFileSync(0,'utf8');
const header = prompt.split('\\n')[0];
if (!header.startsWith('AWM-DISPATCH/1 ') || !prompt.includes('## Evidence Capsule v1') || !prompt.includes('candidate:')) process.exit(11);
fs.appendFileSync(${JSON.stringify(counter)}, 'x');
const mode = process.env.FIXTURE;
if (mode === 'external') {
    const line = prompt.split('\\n').find(row => row.startsWith('SRC-DESIGN | '));
    const ref = line?.split(' | ')[1];
    if (!ref?.startsWith('.awm/evidence/cycles/${runId}/external-sources/') ||
        fs.readFileSync(ref, 'utf8') !== ${JSON.stringify(PLAN_FILES['docs/design.md'])}) process.exit(12);
}
const id = header.split(' ')[1];
const emit = obj => console.log(JSON.stringify(obj));
const start = {type:'thread.started', thread_id:mode==='reuse' ? '00000000-0000-4000-8000-000000000001' : require('crypto').randomUUID()};
emit(start);
if(mode==='double') emit(start);
if(mode==='reuse') emit({type:'item.completed',item:{type:'error',message:'Model metadata for '+String.fromCharCode(96)+'gpt-5.4'+String.fromCharCode(96)+' not found. Defaulting to fallback metadata; this can degrade performance and cause issues.'}});
emit({type:'turn.started'});
if(mode==='other') emit({type:'item.started',item:{type:'collab_tool_call'}});
if(mode==='many') emit({type:'item.completed',item:{type:'agent_message',text:'other'}});
if(mode==='failure') emit({type:'turn.failed'});
const block = 'AWM-VERDICT/1 ' + JSON.stringify({dispatchId:mode==='wrong' ? start.thread_id : id, result:'clean',findingIds:[]});
emit({type:'item.completed', item:{id:'item_1',type:'agent_message',phase:mode==='reuse' ? undefined : 'final_answer',text:'private-sentinel\\n'+block}});
if(mode!=='partial') emit({type:'turn.completed',usage:{input_tokens:12,output_tokens:7}});
if(mode==='error') process.exit(1);
`, { mode: 0o700 });
    function cycle(args: string[], extra = {}) {
        return runCli(['cycle', ...args, '--run', runId], root, undefined, { ...env, ...extra });
    }
    function reserve(role: string, round = 1, managed = true) {
        const r = cycle(['reserve', '--provider', 'codex', '--session', parent, '--plan', PLAN,
            '--scope', 'branch', '--phase', 'qa', '--role', role, '--round', String(round), '--implementer', 'parent',
            ...(role === 'quality-lens' ? ['--lens', 'robustness'] : []),
            ...(managed ? ['--managed'] : [])]);
        if (r.status !== 0) throw new Error(r.stderr);
        return JSON.parse(r.stdout).dispatchId as string;
    }
    const review = (id: string, mode = '', session = parent) =>
        cycle(['review', '--dispatch', id, '--parent-thread', session], { FIXTURE: mode });
    const calls = () => fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8').length : 0;
    return { ...repo, cycle, review, reserve, calls };
};

posixOnly('requires a higher round even when changing from managed to ordinary transport', () => {
    const repo = fixture();
    try {
        repo.reserve('fidelity');
        expect(() => repo.reserve('fidelity', 1, false)).toThrow(/higher round/);
        expect(repo.reserve('fidelity', 2, false)).toBeTruthy();
    } finally { repo.cleanup(); }
});

posixOnly('managed Codex uses direct, independent turns, with no double launch or early seal', () => {
    const repo = fixture();
    try {
        const { reserve, review, root, runId, calls, cycle } = repo;
        const first = reserve('fidelity');
        expect(cycle(['verdict', '--dispatch', first, '--parent-thread', parent]).stdout).toContain('cycle review');
        expect(review(first, '', 'foreign').status).not.toBe(0);
        for (const caller of ['foreign', '']) {
            expect(cycle(['review', '--dispatch', first, '--parent-thread', parent], { CODEX_THREAD_ID: caller }).status).not.toBe(0);
        }
        expect(calls()).toBe(0);
        const result = review(first, 'reuse');
        expect(result.stderr).toBe('');
        expect(JSON.parse(result.stdout)).toMatchObject({ acceptedAsVerdict: true, result: 'clean' });
        expect(verdictOf(root, runId, first).acceptedAsVerdict).toBe(true);
        review(first);
        expect(calls()).toBe(1);
        expect(() => reserve('fidelity', 1)).toThrow(/higher round/);
        const second = reserve('quality-lens');
        expect(JSON.parse(review(second, 'reuse').stdout).reason).toBe('identity-reused');
        const seal = () => JSON.parse(cycle(['seal', '--plan', PLAN]).stdout);
        expect(seal().reasons).toContain('verdict-pending');
        expect(() => reserve('quality-lens', 1)).toThrow(/higher round/);
        const replacement = reserve('quality-lens', 2);
        expect(JSON.parse(review(replacement).stdout).acceptedAsVerdict).toBe(true);
        expect(seal().reasons).toContain('sensors-receipt-missing');
        expect(runCli(['sensors', 'run'], root).status).toBe(0);
        expect(seal()).toMatchObject({ status: 'sealed', level: 'certified' });
        expect(receiptsAt(root, runId)).toHaveLength(2);
        expect(writtenState(root, repo.bound)).not.toContain('private-sentinel');
    } finally { repo.cleanup(); }
}, 90000);

posixOnly('rejects foreign and incomplete answers, stale work and attempts to repurpose a native dispatch', () => {
    const repo = fixture();
    try {
        const { reserve, review, calls, root, runId } = repo;
        expect(review(reserve('fidelity', 1, false)).status).not.toBe(0);
        expect(calls()).toBe(0);
        for (const [index, mode] of ['double', 'partial', 'error', 'wrong', 'many', 'other', 'failure'].entries()) {
            const id = reserve('fidelity', index + 2);
            review(id, mode);
            expect(verdictOf(root, runId, id).acceptedAsVerdict).toBe(false);
            review(id);
            expect(calls()).toBe(index + 1);
        }
        const stale = reserve('fidelity', 9);
        fs.appendFileSync(path.join(root, 'src/unit.ts'), '\n// changed');
        expect(review(stale).status).not.toBe(0);
        expect(calls()).toBe(7);
        expect(receiptsAt(root, runId)).toEqual([]);
        const v2 = PLAN_FILES[PLAN].replace(/ v1 -->/g, ' v2 -->').replace('compact-slices/v1', 'compact-slices/v2')
            .replace(/"title":/g, '"implementerProfile": "judgment", "title":');
        fs.writeFileSync(path.join(root, PLAN), v2);
        expect(validatePlanFile(PLAN, root).state).toBe('valid');
        expect(review(reserve('fidelity', 10)).status).not.toBe(0);
        expect(calls()).toBe(7);
    } finally { repo.cleanup(); }
}, 90000);

posixOnly('native implementation cannot review via a fresh controller or a different transport', () => {
    const repo = fixture();
    try {
        const thread = '00000000-0000-4000-8000-000000000001';
        const author = JSON.parse(repo.cycle(['reserve', '--kind', 'implementation', '--scope', 'S1',
            '--provider', 'codex', '--session', 'other']).stdout);
        const result = settleReturn(repo.root, repo.runId, {
            dispatchId: author.dispatchId, provider: 'codex', sessionId: 'other', source: 'codex-thread-read',
            identity: childIdentity('codex', 'other', thread), physical: null, codexThread: sessionRef('codex', thread),
            returned: null, fingerprint: null, conflict: false, interrupted: false,
        });
        expect(result.status).toBe('implementer-registered');
        expect(JSON.parse(repo.review(repo.reserve('fidelity'), 'reuse').stdout).reason).toBe('identity-reused');
        const historical = JSON.parse(repo.cycle(['reserve', '--kind', 'implementation', '--scope', 'S2',
            '--provider', 'codex', '--session', 'old']).stdout);
        settleReturn(repo.root, repo.runId, {
            dispatchId: historical.dispatchId, provider: 'codex', sessionId: 'old', source: 'codex-thread-read',
            identity: childIdentity('codex', 'old', thread), physical: null,
            returned: null, fingerprint: null, conflict: false, interrupted: false,
        });
        expect(repo.review(repo.reserve('fidelity', 2)).stderr).toContain('original Codex controller');
        expect(repo.calls()).toBe(1);
        expect(receiptsAt(repo.root, repo.runId)).toEqual([]);
    } finally { repo.cleanup(); }
}, 30000);

posixOnly('a change between capsule construction and the locked claim spends no model call', async () => {
    const repo = fixture();
    const env = jest.replaceProperty(process, 'env', { ...process.env, CODEX_THREAD_ID: parent });
    const build = capsule.buildCapsule;
    const launch = jest.spyOn(codex, 'executeCodexReview').mockRejectedValue(new Error('unexpected launch'));
    const prepare = jest.spyOn(capsule, 'buildCapsule').mockImplementation((...args) => {
        const result = build(...args);
        fs.appendFileSync(path.join(repo.root, 'src/unit.ts'), '\n// edit before claim');
        return result;
    });
    try {
        await expect(managedReview(repo.root, repo.runId, repo.reserve('fidelity'), parent)).rejects.toThrow(/fresh managed/);
        expect(prepare).toHaveBeenCalledTimes(1);
        expect(launch).not.toHaveBeenCalled();
    } finally { env.restore(); jest.restoreAllMocks(); repo.cleanup(); }
}, 30000);

posixOnly('managed specification opens the approved design from an external v1 capsule', () => {
    const repo = fixture();
    try {
        const logical = 'docs/design.md';
        const pkg = { plan: PLAN_FILES[PLAN], documents: [{ path: logical, text: PLAN_FILES[logical] }] };
        fs.writeFileSync(path.join(repo.root, logical), '## 1. Contract\nWrong local copy.\n');
        const ext = importPackage(repo.root, repo.runId, 'design-v1', previewPackage(pkg).bundleDigest, pkg);
        const reserved = repo.cycle(['reserve', '--provider', 'codex', '--session', parent, '--plan', ext.planPath,
            '--scope', 'S1', '--phase', 'build', '--role', 'specification', '--round', '1', '--implementer', 'parent', '--managed']);
        expect(reserved.stderr).toBe('');
        const result = repo.review(JSON.parse(reserved.stdout).dispatchId, 'external');
        expect(result.stderr).toBe('');
        expect(JSON.parse(result.stdout).acceptedAsVerdict).toBe(true);
    } finally { repo.cleanup(); }
}, 30000);
