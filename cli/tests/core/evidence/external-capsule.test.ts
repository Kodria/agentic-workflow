import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { buildCapsule } from '../../../src/core/evidence/capsule';
import { roleAccess } from '../../../src/core/evidence/capsule-paths';
import { verifiedPlan } from '../../../src/core/evidence/capsule-plan';
import { boundRun } from '../../../src/core/evidence/dispatch-record';
import { importPackage, previewPackage } from '../../../src/core/evidence/external-plan';
import { makeAuditRepo } from '../../helpers/audit-fixture';
import { PLAN, PLAN_FILES } from '../../helpers/capsule-fixture';
import { makeNativeRepo } from '../../helpers/native-fixture';

const design = 'docs/design.md';
const approved = PLAN_FILES[design] + '\nSee also EXTRA-1 outside the clause.\nUNRELATED PARAGRAPH\n';
const marker = '<!-- AWM:COMPACT-SLICES:START v1 -->\n';
const local = '## 1. Contract\n- EJE-01 Wrong local copy.\n';
const kernel = {
    'AGENTS.md': '<!-- AWM:CONTEXT-KERNEL:START v1 -->\n<!-- awm-context:CTX-CORE-001 -->\ncore rules\n<!-- AWM:CONTEXT-KERNEL:END v1 -->\n',
    '.awm/context/index.json': JSON.stringify({ schema: 1, kernelFiles: ['AGENTS.md'], maxFixedBytes: 40000,
        entries: [{ id: 'CTX-CORE-001', tier: 'kernel', path: 'AGENTS.md', anchor: 'awm-context:CTX-CORE-001', when: 'always' }] }),
    'src/dep.ts': PLAN_FILES['src/dep.ts'],
    'docs/history/unrelated-history.md': 'unrelated history\n- EXTRA-1 Another constraint.\n',
};

function threeSlices() {
    const [before, raw, after] = PLAN_FILES[PLAN].split(/(?<=START v1 -->)\n|\n(?=<!-- AWM:COMPACT-SLICES:END)/);
    const manifest = JSON.parse(raw);
    manifest.sources[0].id = 'SRC-1';
    manifest.slices[0].sources[0] = 'SRC-1';
    manifest.slices[1].sources = ['SRC-1'];
    manifest.requirements.push('EXTRA-1');
    manifest.commands[0].covers.push('EXTRA-1');
    manifest.slices.push({ ...manifest.slices[0], id: 'S3', title: 'Third', sectionAnchor: 'slice-s3', sources: ['SRC-HISTORY'], requirements: ['EXTRA-1'] });
    const third = after.slice(after.indexOf('<a id="slice-s2"')).replace('slice-s2', 'slice-s3').replace('S2: Second', 'S3: Third');
    return [before, JSON.stringify(manifest), after, third].join('\n');
}

function bind(root: string, runId: string, plan: string, logical: string, text: string) {
    const pkg = { plan, documents: [{ path: logical, text }] };
    const ext = importPackage(root, runId, 'design-v1', previewPackage(pkg).bundleDigest, pkg);
    const hex = createHash('sha256').update(text).digest('hex');
    const ref = `.awm/evidence/cycles/${runId}/external-sources/${hex}`;
    expect(ext.documents.get(logical)?.path).toBe(ref);
    expect(path.basename(ref)).toMatch(/^[0-9a-f]{64}$/);
    return ref;
}

it('opens approved citations, partial warnings and repeated retrievals from independent roots', () => {
    const docs = makeAuditRepo();
    try {
        docs.commit({ [PLAN]: threeSlices(), [design]: approved }, 'approved');
        const read = (file: string) => fs.readFileSync(path.join(docs.root, file), 'utf8');
        for (const shadow of [false, true]) {
            const repo = makeNativeRepo({ negotiated: true, beforeOpen: (r) => r.commit({ ...kernel, ...(shadow ? { [design]: local } : {}) }, 'project') });
            try {
                const { root, runId } = repo;
                const ref = bind(root, runId, read(PLAN), design, read(design));
                const line = `SRC-1 | ${ref} | ## 1. Contract`;
                const capsule = (slice: string, retrieve?: string[]) => {
                    const result = buildCapsule(root, runId, { role: 'implementer', slice, retrieve });
                    expect(result.sources).toContain(line);
                    expect(result.capsule).not.toMatch(/docs\/design\.md|Wrong local copy|UNRELATED PARAGRAPH/);
                    const file = path.join(root, result.sources.find((entry) => entry.startsWith('SRC-1 | '))!.split(' | ')[1]);
                    expect(fs.lstatSync(file).isFile()).toBe(true);
                    expect(createHash('sha256').update(fs.readFileSync(file)).digest('hex')).toBe(path.basename(ref));
                    return result;
                };
                const first = capsule('S1');
                expect(first.fallback).toBe('selective');
                expect(first.capsule).toContain(`${ref} | | EJE-01 |`);
                expect(first.capsule.match(/The base delivers/g)).toHaveLength(1);
                expect(capsule('S2').fallback).toMatch(/^full-context/);
                expect(capsule('S3').capsule).toContain(`partial: also named outside these clauses in ${ref}; read the source`);
                for (const result of [capsule('S1', ['SRC-1']), capsule('S1'), capsule('S3', ['SRC-1'])]) {
                    expect(result.capsule).toContain('retrieved:\n' + line);
                    expect(result.capsule).toContain(`SRC-1 | ${ref} | needs-context | resolved`);
                }
                expect(capsule('S1', [ref]).capsule).toContain('needs-context | denied');
                const lens = buildCapsule(root, runId, { role: 'quality-lens', branch: true, retrieve: ['SRC-1', ref] });
                expect(lens.capsule).toContain('SRC-1 | withheld | needs-context | denied');
                expect(lens.capsule).not.toContain(ref);
                if (shadow) fs.appendFileSync(path.join(root, ref), 'changed');
                else fs.unlinkSync(path.join(root, ref));
                expect(() => buildCapsule(root, runId, { role: 'implementer', slice: 'S1', retrieve: ['SRC-1'] })).toThrow();
            } finally { repo.cleanup(); }
        }
    } finally { docs.cleanup(); }
}, 30000);

it('discloses changed local namesakes without granting the external source', () => {
    const repo = makeNativeRepo({ negotiated: true, beforeOpen: r => r.commit(kernel, 'project') });
    try {
        const {root, runId} = repo;
        const ref = bind(root, runId, threeSlices(), design, approved);
        repo.commit({ [design]: local }, 'docs: project change');
        for (const request of [{role:'quality-lens', branch:true}, {role:'code-quality', slice:'S3'}] as const) {
            const { capsule } = buildCapsule(root, runId, { ...request, retrieve: ['SRC-1'] });
            expect(capsule).toContain('  ' + design);
            expect(capsule).not.toContain(ref);
            expect(capsule).not.toContain('UNRELATED PARAGRAPH');
        }
    } finally { repo.cleanup(); }
});

it('recovers an approved manifest ID outside the telemetry vocabulary and retains it on recall', () => {
    const repo = makeNativeRepo({ negotiated: true, beforeOpen: r => r.commit(kernel, 'project') });
    try {
        const {root, runId} = repo;
        const id = 'SRC-DESIGN-2026-01';
        const ref = bind(root,runId,PLAN_FILES[PLAN].replace(/SRC-DESIGN/g,id),design,approved);
        for (const retrieve of [[id], []]) {
            const result = buildCapsule(root,runId,{role:'implementer',slice:'S1',retrieve});
            expect(result.capsule).toContain(`${id} | ${ref} | needs-context | resolved`);
        }
    } finally {repo.cleanup();}
});

it.each([
    ['docs/plans/design.md', marker + approved, '', false],
    ['docs/plans/design.md', marker + approved, local, false],
    [design, marker + approved, '', false],
    [design, marker + approved, local, false],
    ['docs/other-plan.md', approved, '', false],
    [design, approved, marker + local, true],
] as const)('checks code-quality authorization against approved bytes (case %#)', (logical, text, shadow, allowed) => {
    const repo = makeNativeRepo({ negotiated: true, beforeOpen: (r) => r.commit({ ...kernel, ...(shadow ? { [logical]: shadow } : {}) }, 'project') });
    try {
        const { root, runId } = repo;
        const ref = bind(root, runId, PLAN_FILES[PLAN].replace(design, logical), logical, text);
        const plan = verifiedPlan(boundRun(root, runId), runId, undefined);
        expect(roleAccess(root, 'code-quality', plan, plan.manifest.sources).readable(logical)).toBe(allowed);
        const { capsule } = buildCapsule(root, runId, { role: 'code-quality', slice: 'S1', retrieve: ['SRC-DESIGN'] });
        expect(capsule).not.toContain('The base delivers');
        if (allowed) expect(capsule).toContain(`SRC-DESIGN | ${ref} | ## 1. Contract`);
        else {
            expect(capsule).toContain('needs-context | denied');
            expect(capsule).not.toContain(ref);
            expect(capsule).not.toContain(logical);
        }
    } finally { repo.cleanup(); }
});
