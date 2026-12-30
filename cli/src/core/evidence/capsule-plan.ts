// cli/src/core/evidence/capsule-plan.ts
//
// Lo que una cápsula toma del plan verificado y de sus documentos fuente: las secciones del
// slice y las cláusulas exactas de sus requisitos.
import path from 'path';
import { readRun } from '../audit/read';
import { AuditError } from '../audit/schema';
import type { PlanSlice, PlanSource, PlanValidationReport, SupportedPlanManifest } from '../plan/types';
import { validateExternalSnapshot, validatePlanFile, verifiedPlanSnapshot, withoutFencedCode } from '../plan/validate';
import { clauseOf, type SourceDocument } from './capsule-clauses';
import { readText } from './capsule-files';
import { line, usage } from './capsule-request';
import { indented } from './capsule-text';
import { externalRunId, loadExternal, type ExternalPlan } from './external-snapshot';
import type { Bound } from './dispatch-record';

export interface VerifiedPlan { external?: ExternalPlan; path: string; text: string; manifest: SupportedPlanManifest; planDigest: string; executionDigest: string; }

export function verifiedPlan(run: Bound, runId: string, declared: string | undefined): VerifiedPlan {
    const external = loadExternal(run.root, runId);
    const planned = declared ?? external?.planPath ?? [...readRun(run.root, runId).events].reverse().find((event) => event.type === 'plan.bound')?.data.planRef as string | undefined;
    if (planned === undefined) throw usage('--plan is required: the run has no bound plan');
    const relative = path.relative(run.root, path.resolve(run.root, line(planned, '--plan'))).replace(/\\/g, '/');
    if (external ? relative !== external.planPath : externalRunId(relative) !== undefined || planned.startsWith('external:')) {
        throw new AuditError('invalid-state', 'recover the approved external plan for this run before dispatching');
    }
    const report: PlanValidationReport = external ? validateExternalSnapshot(run.root, external) : validatePlanFile(planned, run.root);
    if (report.state !== 'valid') {
        const codes = report.state === 'migration-required' ? report.reason : report.diagnostics.map((diagnostic) => diagnostic.code).join(', ');
        throw new AuditError('invalid-state', `the plan is not valid (${codes}): fix the plan before dispatching`);
    }
    return {
        path: relative, external,
        text: verifiedPlanSnapshot(report), manifest: report.manifest, planDigest: report.planDigest, executionDigest: report.executionDigest!,
    };
}

/**
 * El texto de una subsección del slice. Los límites se buscan como el validador, con el
 * código en blanco: un ancla o un encabezado citados en un bloque no abren ni cierran nada.
 */
function subsection(plan: VerifiedPlan, slice: PlanSlice, name: string): string {
    const rows = plan.text.split('\n');
    const masked = withoutFencedCode(plan.text).split('\n');
    const anchors = plan.manifest.slices.map((item) => `<a id="${item.sectionAnchor}"></a>`);
    const anchored = masked.findIndex((row) => row.endsWith(`<a id="${slice.sectionAnchor}"></a>`));
    const after = (from: number, found: (row: string) => boolean): number => {
        const at = masked.findIndex((row, index) => index > from && found(row));
        return at < 0 ? masked.length : at;
    };
    const nextSlice = after(anchored, (row) => anchors.some((anchor) => row.endsWith(anchor)));
    const heading = after(anchored, (row) => row.startsWith(`#### ${name}`) && row.slice(5 + name.length).trim() === '');
    if (anchored < 0 || heading >= nextSlice) return '';
    return rows.slice(heading + 1, Math.min(nextSlice, after(heading, (row) => /^#{1,4}(?:\s|$)/.test(row)))).join('\n').trim();
}

const TEXT_DOCUMENT = /\.(?:md|mdx|markdown|txt)$/i;

// Los permisos y las menciones parciales se resuelven por nombre lógico. Solo la cita usa la ruta privada.
const sourceText = (root: string, plan: VerifiedPlan, file: string): string =>
    plan.external?.documents.get(file)?.text ?? readText(path.join(root, file)) ?? '';

interface Clauses { lines: string[]; unresolved: boolean; partialIn: string[]; }

/**
 * Las cláusulas de cada requisito en los documentos fuente del plan. El plan no las declara:
 * sus matrices de evidencia solo las nombran. Sin declaración, o nombrado además en otro
 * sitio, queda marcado para que se amplíe.
 */
function clausesOf(root: string, plan: VerifiedPlan, ids: readonly string[]): Clauses {
    const documents: SourceDocument[] = [...new Set(plan.manifest.sources.map((source) => source.path))]
        .filter((file) => file !== plan.path && TEXT_DOCUMENT.test(file))
        .map((file) => ({ path: file, text: sourceText(root, plan, file) }));
    const result: Clauses = { lines: [], unresolved: false, partialIn: [] };
    for (const id of ids) {
        const { blocks, partialIn } = clauseOf(id, documents);
        if (blocks.length === 0) result.lines.push(`  ${id} | unresolved: no clause declares it in the plan sources`);
        else {
            result.lines.push(`  ${id}`);
            for (const block of blocks) {
                const [first, ...rest] = block.lines;
                // Las continuaciones van sangradas: ninguna puede pasar por un campo de la cápsula.
                result.lines.push(`    ${sourcePath(plan, block.path)} | ${first.trim()}`, ...rest.map((row) => `      ${row}`));
            }
        }
        if (partialIn.length > 0) result.lines.push(`  ${id} | partial: also named outside these clauses in ${partialIn.map((file) => sourcePath(plan, file)).join(', ')}; read the source`);
        result.unresolved = result.unresolved || blocks.length === 0 || partialIn.length > 0;
        result.partialIn.push(...partialIn);
    }
    return result;
}

/** El campo `requirements`: las cláusulas que el rol recibe y las restricciones de sus slices. */
export function requirementSection(root: string, plan: VerifiedPlan, allow: { clauses: boolean; constraints: boolean }, slices: readonly PlanSlice[], ids: readonly string[]):
    Clauses & { emptySection: boolean } {
    const result = { ...(allow.clauses ? clausesOf(root, plan, ids) : { lines: [], unresolved: false, partialIn: [] }), emptySection: false };
    if (!allow.constraints) return result;
    for (const slice of slices) {
        const constraints = indented(subsection(plan, slice, 'Edge cases'));
        result.emptySection = result.emptySection || constraints.length === 0;
        result.lines.push(`  ids: ${slice.requirements.join(', ')}`, `  constraints of ${slice.id}:`, ...constraints.map((row) => `  ${row}`));
    }
    return result;
}

/** El campo `surfaces` del implementador: las que el plan declara para sus slices. */
export function declaredSurfaces(plan: VerifiedPlan, slices: readonly PlanSlice[]): { lines: string[]; emptySection: boolean } {
    const result = { lines: [] as string[], emptySection: false };
    for (const slice of slices) {
        const surfaces = indented(subsection(plan, slice, 'Surfaces'));
        result.emptySection = result.emptySection || surfaces.length === 0;
        result.lines.push(...surfaces, `  depends on: ${slice.dependsOn.length === 0 ? 'none' : slice.dependsOn.join(', ')}`);
    }
    return result;
}

/** Un plan, por ser el de la ejecución, por su nombre o por llevar un manifiesto de slices. */
export function isPlanFile(root: string, plan: VerifiedPlan, file: string): boolean {
    return file === plan.path || file.endsWith('-plan.md') || /^<!-- AWM:COMPACT-SLICES:START v\d+ -->\s*$/m.test(sourceText(root, plan, file));
}

export const sourcePath = (plan: VerifiedPlan, file: string): string => plan.external?.documents.get(file)?.path ?? file;
export const sourceLine = (plan: VerifiedPlan, source: PlanSource): string => `${source.id} | ${sourcePath(plan, source.path)} | ${source.locator}`;
