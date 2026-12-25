// A bound run over a repository with a valid two-slice compact plan, for the role capsules.
import fs from 'fs';
import path from 'path';
import { bindRun, openRun } from '../../src/core/audit/binding';
import { makeAuditRepo, openOptions } from './audit-fixture';
import type { NativeRepo } from './native-fixture';

export const PLAN = 'docs/plans/capsule-plan.md';

const manifest = {
    schema: 'compact-slices/v1', planId: 'capsule-fixture', requirements: ['EJE-01', 'VAL-03', 'QA-99'],
    sources: [
        { id: 'SRC-DESIGN', path: 'docs/design.md', locator: '## 1. Contract', fact: 'the contract table' },
        { id: 'SRC-DEP', path: 'src/dep.ts', locator: 'export const dep', fact: 'the shared dependency' },
        { id: 'SRC-HISTORY', path: 'docs/history/unrelated-history.md', locator: 'unrelated history', fact: 'history of another slice' },
    ],
    commands: [{ id: 'CMD-1', program: 'npm', args: ['test'], covers: ['EJE-01', 'VAL-03', 'QA-99'] }],
    slices: [
        { id: 'S1', title: 'First', requirements: ['EJE-01', 'VAL-03'], dependsOn: [], sectionAnchor: 'slice-s1', sources: ['SRC-DESIGN', 'SRC-DEP'],
            redCommands: ['CMD-1'], greenCommands: ['CMD-1'], reviewEvidence: ['specification', 'code-quality'], risk: 'bounded', fallback: ['ambiguous'] },
        { id: 'S2', title: 'Second', requirements: ['QA-99'], dependsOn: ['S1'], sectionAnchor: 'slice-s2', sources: ['SRC-HISTORY'],
            redCommands: ['CMD-1'], greenCommands: ['CMD-1'], reviewEvidence: ['specification', 'code-quality'], risk: 'full-context', fallback: ['public-contract'] },
    ],
    closureCommands: ['CMD-1'],
};

const section = (id: string, title: string, surfaces: string, edge: string): string => [
    `<a id="slice-${id.toLowerCase()}"></a>`, `### Slice ${id}: ${title}`, '', '#### Surfaces', '', surfaces, '', '#### Implementation', '', `Build ${title}.`, '',
    '#### Edge cases', '', edge, '', '#### Evidence', '', 'Run CMD-1.', '', '#### Fallback', '', 'Full context when in doubt.', '',
].join('\n');

export const planText = (): string => [
    '# Capsule fixture plan', '', '<!-- AWM:COMPACT-SLICES:START v1 -->', JSON.stringify(manifest, null, 2), '<!-- AWM:COMPACT-SLICES:END v1 -->', '',
    section('S1', 'First', 'Files `src/feature.ts` and `src/dep.ts`.', 'Reject an empty input.'),
    section('S2', 'Second', 'The secondslice surface only.', 'Edge of the second slice.'),
].join('\n');

const DESIGN = [
    '# Design', '', '## 1. Contract', '', '| ID | Condition |', '|---|---|',
    '| EJE-01 | The base delivers only what each role may read. |',
    '| VAL-03 | A changed candidate rejects the old verdict. |',
    '| QA-99 | Clause that belongs to the second slice. |', '',
].join('\n');

/** The plan and the sources its manifest names. */
export const PLAN_FILES: Record<string, string> = {
    [PLAN]: planText(),
    'docs/design.md': DESIGN,
    'docs/history/unrelated-history.md': 'unrelated history\n',
    'src/dep.ts': 'export const dep = 1;\n',
};

const KERNEL_INDEX = {
    schema: 1, kernelFiles: ['AGENTS.md'], maxFixedBytes: 40000,
    entries: [
        { id: 'CTX-CORE-001', tier: 'kernel', path: 'AGENTS.md', anchor: 'awm-context:CTX-CORE-001', when: 'always' },
        { id: 'CTX-RELEASE-001', tier: 'selective', path: 'docs/awm/context/releases.md', anchor: 'awm-context:CTX-RELEASE-001', when: 'release automation' },
    ],
};

const KERNEL_FILES: Record<string, string> = {
    'AGENTS.md': '<!-- AWM:CONTEXT-KERNEL:START v1 -->\n<!-- awm-context:CTX-CORE-001 -->\ncore rules\n<!-- AWM:CONTEXT-KERNEL:END v1 -->\n',
    'docs/awm/context/releases.md': '<!-- awm-context:CTX-RELEASE-001 -->\nrelease rules\n',
    '.awm/context/index.json': JSON.stringify(KERNEL_INDEX),
};

export interface CapsuleRepo extends NativeRepo {
    base: string;
    write: (file: string, content: string) => void;
}

/** `kernel: false` leaves a legacy project (no Context Kernel index). `files` adds to the commit the run is opened on. */
export function makeCapsuleRepo(options: { kernel?: boolean; files?: Record<string, string> } = {}): CapsuleRepo {
    const repo = makeAuditRepo();
    const write = (file: string, content: string): void => {
        const full = path.join(repo.root, file);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content);
    };
    const base = repo.commit({
        ...PLAN_FILES,
        'src/feature.ts': "import { dep } from './dep';\nexport const feature = dep;\n",
        'src/consumer.ts': "import { dep } from './dep';\nexport const consumer = dep;\n",
        ...(options.kernel === false ? {} : KERNEL_FILES),
        ...options.files,
    }, 'fixture');
    const { runId } = openRun(repo.root, openOptions());
    bindRun(repo.root, runId, repo.root);
    return { ...repo, runId, bound: repo.root, base, write };
}

/** The capsule's top-level field lines, in the order they were written. */
export const fieldOrder = (capsule: string): string[] =>
    capsule.split('\n').flatMap((line) => /^(role|scope|requirements|surfaces|sources|evidence|retrieval history|fallback):/.exec(line)?.[1] ?? []);

/** The body of one capsule field, without its key. */
export function field(capsule: string, name: string): string {
    const lines = capsule.split('\n');
    const start = lines.findIndex((line) => line.startsWith(`${name}:`));
    if (start < 0) throw new Error(`no field ${name}`);
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((line) => /^(role|scope|requirements|surfaces|sources|evidence|retrieval history|fallback):/.test(line));
    return [lines[start].slice(name.length + 1).trim(), ...rest.slice(0, end < 0 ? rest.length : end)].join('\n');
}
