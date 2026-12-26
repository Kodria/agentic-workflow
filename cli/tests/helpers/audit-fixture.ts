// Shared fixtures for the execution-audit tests: a throwaway repository, linked worktrees and a frozen flow.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { flowDigest, type FlowDefinition, type FlowIndex } from '../../src/core/process/flow-index';
import { openFlowSelection, type FlowSnapshot } from '../../src/core/process/flow-selection';
import type { TestRepo } from '../core/changes/helpers';
import { makeRepo } from '../core/changes/helpers';

export const FLOW: FlowDefinition = {
    flowId: 'development-process',
    revision: 1,
    steps: [
        { id: 'plan.write', phase: 'planning', after: [], alternatives: [], repeat: 'once', when: 'plan.required', kind: 'conditional' },
        { id: 'tdd', phase: 'build', after: [], alternatives: [], repeat: 'slice', when: 'fix.requested', kind: 'required' },
    ],
};

export function flowSnapshot(definition: FlowDefinition = FLOW, exceptions?: unknown): FlowSnapshot {
    const index: FlowIndex = {
        flows: [{ ...definition, digest: flowDigest(definition), source: 'baseline/skills/development-process' }],
        rejected: [], unavailable: false, diagnostics: [],
    };
    return openFlowSelection(index, definition.flowId, exceptions === undefined ? {} : { exceptions });
}

export const openOptions = () => ({ flow: flowSnapshot(), cliVersion: '9.24.3', indexDigest: null });

export interface AuditRepo extends TestRepo {
    /** Adds a linked worktree on a new branch and returns its real root. */
    worktree: (branch: string) => string;
}

/** An isolated repository (tmp HOME/AWM_HOME) with a helper for linked worktrees, which are removed on cleanup. */
export function makeAuditRepo(): AuditRepo {
    const repo = makeRepo();
    const extra: string[] = [];
    const worktree = (branch: string): string => {
        const parent = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'awm-linked-')));
        extra.push(parent);
        const dir = path.join(parent, 'wt');
        repo.git('worktree', 'add', '-q', '-b', branch, dir);
        return fs.realpathSync.native(dir);
    };
    const cleanup = () => {
        for (const dir of extra) fs.rmSync(dir, { recursive: true, force: true });
        repo.cleanup();
    };
    return { ...repo, worktree, cleanup };
}

export const auditFile = (root: string, runId: string): string => path.join(root, 'docs', 'awm', 'audit', `${runId}.jsonl`);

export const auditLines = (root: string, runId: string): Array<Record<string, unknown>> =>
    fs.readFileSync(auditFile(root, runId), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);

export const commonCycleDir = (root: string, runId: string): string => path.join(root, '.git', 'awm', 'cycles', runId);

export const check = (operationId: string, result: 'pass' | 'fail' = 'pass') =>
    ({ type: 'check.result', operationId, data: { checkId: 'unit-tests', result } });
