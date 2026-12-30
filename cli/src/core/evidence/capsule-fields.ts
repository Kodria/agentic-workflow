// cli/src/core/evidence/capsule-fields.ts
//
// Los campos `sources` y `evidence` de una cápsula, ya filtrados por rol.
import path from 'path';
import { sha256 } from '../audit/schema';
import { isRegularFileInside } from '../changes/fs-safe';
import type { PlanSlice, PlanSource } from '../plan/types';
import { readBytes } from './capsule-files';
import { sourceLine, type VerifiedPlan } from './capsule-plan';
import { ALLOW, usage, type CapsuleRole } from './capsule-request';
import { shellQuoted } from './capsule-text';
import type { CapsuleState } from './capsule-state';

const ROOT_CONTEXT = ['AGENTS.md', 'CONSTITUTION.md', 'CLAUDE.md'];

/** Referencias autorizadas; el contexto completo amplía referencias, nunca permisos sobre otros roles. */
export function referenceLines(input: {
    root: string; role: CapsuleRole; plan: VerifiedPlan; slices: readonly PlanSlice[]; sources: readonly PlanSource[];
    selection: { references: readonly string[]; all: readonly string[] }; widened: boolean; readable: (file: string) => boolean;
    partialIn: readonly string[];
}): string[] {
    const { root, role, plan, slices, sources, selection, readable } = input;
    const allow = ALLOW[role];
    const reference = (source: PlanSource): string => sourceLine(plan, source);
    const lines = [
        ...(allow.planSources ? sources.map(reference) : []),
        ...selection.references,
        ...(allow.planSources ? slices.map((slice) => `SLICE | ${plan.path} | ${slice.sectionAnchor}`) : []),
    ];
    if (input.widened) {
        lines.push(...selection.all, ...ROOT_CONTEXT.filter((file) => isRegularFileInside(root, file)).map((file) => `ROOT | ${file} | full`));
        // Calidad recibe las fuentes que amplían; las perspectivas de rama siguen sin prosa de requisitos.
        if (role === 'code-quality') lines.push(...sources.filter((source) => readable(source.path)).map(reference));
        if (allow.planSources) lines.push(...plan.manifest.sources.filter((source) =>
            input.partialIn.includes(source.path) && readable(source.path)).map(reference));
        if (allow.plan) lines.push(`PLAN | ${plan.path} | full`);
    }
    return [...new Set(lines)];
}

/**
 * El informe del implementador, si es del candidato actual. Uno ya entregado para otro es un
 * resultado previo: no entra.
 */
export function currentReport(root: string, report: string, reports: CapsuleState['reports'], scope: string, candidate: string): { line: string | null; excluded: boolean } {
    const content = readBytes(path.resolve(root, report));
    if (content === null) throw usage('--report must be a readable file of at most 1 MiB');
    const digest = sha256(content);
    if ((reports[`${scope}|${digest}`] ??= candidate) !== candidate) return { line: null, excluded: true };
    return { line: `report | ${report} | sha256:${digest}`, excluded: false };
}

export function evidenceLines(input: {
    root: string; role: CapsuleRole; plan: VerifiedPlan; slices: readonly PlanSlice[]; base: string; candidate: string;
    /** Causa, delta y consumidores de una corrección, y lo que se excluyó. */
    repair: readonly string[];
    changed: readonly string[]; visible: readonly string[]; unnameable: boolean;
    lens: string | undefined; report: string | null; artifacts: ReadonlyArray<readonly string[]>;
}): string[] {
    const { root, role, plan, slices, base, changed, visible } = input;
    const lines = [`base: ${base}`, `candidate: ${input.candidate}`, ...input.repair];
    if (role !== 'implementer' && !input.unnameable && (visible.length > 0 || changed.length === 0)) {
        const paths = visible.length === changed.length ? '' : ` -- ${visible.map((file) => shellQuoted(`:(literal)${file}`)).join(' ')}`;
        lines.push(`diff: git diff ${base}${paths} and git diff --cached ${base}${paths}; new files are listed in surfaces`);
    }
    const commandIds = [...new Set(ALLOW[role].scope === 'slice' ? slices.flatMap((slice) => [...slice.redCommands, ...slice.greenCommands]) : plan.manifest.closureCommands)];
    for (const id of commandIds) {
        const command = plan.manifest.commands.find((item) => item.id === id)!;
        lines.push(`verification: ${id} | ${[command.program, ...command.args].join(' ')}`);
    }
    if (role === 'code-quality') {
        lines.push(`sensors: ${isRegularFileInside(root, '.awm/sensors.json') ? `awm sensors run --slice --base ${base}` : 'not configured'}`);
    }
    if (input.lens !== undefined) lines.push(`lens: ${input.lens}`);
    if (input.report !== null) lines.push(input.report);
    for (const [artifact, digest] of input.artifacts) lines.push(`design | ${artifact} | ${digest}`);
    return lines;
}
