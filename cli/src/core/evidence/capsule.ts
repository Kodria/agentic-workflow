// cli/src/core/evidence/capsule.ts
//
// La proyección efímera de Evidence Capsule v1 para un rol (diseño §3 y §9). Los
// campos, su orden y los permisos por rol son los del contrato normativo del
// registry; aquí solo se resuelven sus referencias contra el plan verificado y el
// candidato actual. Se filtra por rol antes de serializar y no se persiste texto.
import fs from 'fs';
import path from 'path';
import { checkoutAt, lockedRun } from '../audit/custody';
import { capsuleDelivered, type CapsuleFact } from '../audit/events';
import { samePlace } from '../audit/owner';
import { readRun } from '../audit/read';
import { AuditError, REVIEW_LENSES, isRunId, isSourceId, opaqueRef, sha256 } from '../audit/schema';
import { sanitized } from '../audit/store';
import { isRegularFileInside } from '../changes/fs-safe';
import { isAncestor } from '../changes/git';
import { execGit } from '../changes/git-env';
import { selectContextReferences } from '../context-kernel/inspect';
import type { PlanSlice, PlanSource, PlanValidationReport, SupportedPlanManifest } from '../plan/types';
import { validatePlanFile, verifiedPlanSnapshot } from '../plan/validate';
import { candidateChanges, reviewCandidateDigest } from './candidate';
import { repairDelta } from './capsule-repair';
import { withCapsuleStore, type CapsuleState, type RetrievalEntry } from './capsule-state';
import { boundRun, listRecords, readDispatch, recordDir, type Bound, type DispatchRecord } from './dispatch-record';
import { dispatchHeader } from './native-verdict';

export const CAPSULE_ROLES = ['implementer', 'specification', 'code-quality', 'fidelity', 'quality-lens', 'design-fidelity'] as const;
export type CapsuleRole = typeof CAPSULE_ROLES[number];

/** Permisos por rol (tabla «Role Allowlists» del contrato normativo). */
interface Allow {
    scope: 'slice' | 'branch' | 'either';
    /** Cláusulas exactas de los requisitos del alcance. */
    clauses: boolean;
    /** Restricciones declaradas en el plan (casos límite) sin el plan completo. */
    constraints: boolean;
    /** Fuentes del plan y referencias a sus secciones, de entrada. */
    planSources: boolean;
    /** Si el plan y sus documentos pueden llegar a este rol, incluso al ampliar. */
    plan: boolean;
    report: boolean;
    design: boolean;
}

const ALLOW: Record<CapsuleRole, Allow> = {
    implementer: { scope: 'slice', clauses: true, constraints: true, planSources: true, plan: true, report: false, design: true },
    specification: { scope: 'slice', clauses: true, constraints: true, planSources: true, plan: true, report: true, design: false },
    'code-quality': { scope: 'slice', clauses: false, constraints: true, planSources: false, plan: false, report: false, design: false },
    fidelity: { scope: 'branch', clauses: true, constraints: false, planSources: true, plan: true, report: false, design: false },
    'quality-lens': { scope: 'branch', clauses: false, constraints: false, planSources: false, plan: false, report: false, design: false },
    'design-fidelity': { scope: 'either', clauses: false, constraints: false, planSources: false, plan: false, report: false, design: true },
};

/** Disparadores exactos de contexto completo, del más al menos determinante. */
const TRIGGERS = [
    'second-context-request', 'malformed-or-missing-evidence', 'missing-or-invalid-indexed-source', 'security-or-robustness', 'root-configuration',
    'public-contract', 'uncertain-cross-cutting-impact', 'ambiguous', 'legacy-metadata', 'selection-uncertain',
] as const;
type Trigger = typeof TRIGGERS[number];

const ROOT_CONTEXT = ['AGENTS.md', 'CONSTITUTION.md', 'CLAUDE.md'];
const ROOT_CONFIGURATION = /^(?:AGENTS\.md|CONSTITUTION\.md|CLAUDE\.md|\.awm\/.*|\.github\/.*)$|(?:^|\/)(?:package(?:-lock)?\.json|tsconfig[^/]*\.json)$/;
const MAX_REFS = 64;
const MAX_REF_LENGTH = 256;
const MAX_FILE_BYTES = 1024 * 1024;
const REQUIREMENT = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*(?:\.[A-Z0-9]+(?:-[A-Z0-9]+)*)*$/;

/** La corrección de un hallazgo registrado en el journal, ya resuelta por quien lo lee. */
export interface JournalRepair {
    verdictId: string; obligationId: string; reviewer: 'specification' | 'code-quality';
    /** Obligaciones del journal cuya evidencia hay que renovar. */
    renew: string[];
    /** Alguna de ellas es de otra tarea que la del hallazgo. */
    beyondTask: boolean;
}

export interface CapsuleRequest {
    role: string; slice?: string; branch?: boolean; plan?: string; base?: string; lens?: string;
    report?: string; design?: readonly string[]; context?: readonly string[];
    /** Los ID que pidió un `NEEDS_CONTEXT`, todos en un lote. */
    retrieve?: readonly string[];
    /** Revisión nativa cuyos hallazgos se corrigieron. */
    repairs?: string;
    journal?: JournalRepair;
    dispatch?: string;
}

export interface Capsule {
    capsule: string; role: CapsuleRole; scope: string; candidate: string; key: string;
    requirements: string[]; sources: string[]; fallback: string; reused: boolean;
    /** Para el controlador: dictámenes que ya no sirven. No forma parte de la cápsula. */
    renew: string[];
    header: string | null;
}

const usage = (message: string): AuditError => new AuditError('invalid-event', message);

/** Un valor de quien llama que se va a escribir en la cápsula: una línea, sin poder imitar un campo. */
function line(value: string, flag: string): string {
    if (typeof value !== 'string' || value.length === 0 || value.length > MAX_REF_LENGTH * 4 || /[\u0000-\u001f\u007f\u2028\u2029]/.test(value)) {
        throw usage(`${flag} must be one short line`);
    }
    return value;
}
/** Un nombre de archivo de git es entrada no confiable: con controles se escribe escapado. */
const printable = (file: string): string => (/[\u0000-\u001f\u007f\u2028\u2029]/.test(file) ? JSON.stringify(file) : file);
const indented = (text: string): string[] => text.split('\n').filter((row) => row.trim() !== '').map((row) => `  ${row}`);

function readText(file: string): string | null {
    try {
        const stat = fs.statSync(file);
        return stat.isFile() && stat.size <= MAX_FILE_BYTES ? fs.readFileSync(file, 'utf8') : null;
    } catch {
        return null;
    }
}
const fileDigest = (file: string): string => {
    const content = readText(file);
    return content === null ? 'absent' : `sha256:${sha256(content)}`;
};

function checkRequest(request: CapsuleRequest): CapsuleRole {
    const role = request.role as CapsuleRole;
    if (!CAPSULE_ROLES.includes(role)) throw usage('--role is not a capsule role');
    const allow = ALLOW[role];
    const branch = request.branch === true;
    if (branch === (request.slice !== undefined)) throw usage('a capsule takes exactly one of --slice or --branch');
    if (allow.scope === 'slice' && branch) throw usage(`the ${role} capsule is scoped with --slice`);
    if (allow.scope === 'branch' && !branch) throw usage(`the ${role} capsule is scoped with --branch`);
    if (request.report !== undefined && !allow.report) throw usage(`the ${role} role does not receive the implementer report`);
    if ((request.design?.length ?? 0) > 0 && !allow.design) throw usage(`the ${role} role does not receive design artifacts`);
    if (role === 'design-fidelity' && (request.design?.length ?? 0) === 0) throw usage('design-fidelity applies only to declared --design artifacts');
    if (request.lens !== undefined && !(REVIEW_LENSES as readonly string[]).includes(request.lens)) throw usage('--lens is not an accepted value');
    for (const [flag, values] of [['--design', request.design], ['--context', request.context], ['--retrieve', request.retrieve]] as const) {
        if ((values?.length ?? 0) > MAX_REFS) throw new AuditError('limit-exceeded', `too many ${flag} values`);
        for (const value of values ?? []) line(value, flag);
    }
    if (request.report !== undefined) line(request.report, '--report');
    return role;
}

/** Las raíces del run, solo desde su checkout ligado o desde el emisor. */
function runAt(cwd: string, runId: string): Bound {
    const bound = boundRun(cwd, runId);
    const checkout = checkoutAt(cwd);
    const emitterOrRoot = lockedRun(checkout, runId, ({ owner }) => samePlace(checkout.root, owner.root) || samePlace(checkout.root, owner.emitter));
    if (!emitterOrRoot) throw new AuditError('wrong-root', 'this checkout is neither the emitter nor the bound root of the run');
    return bound;
}

interface VerifiedPlan { path: string; text: string; manifest: SupportedPlanManifest; planDigest: string; executionDigest: string; }

function verifiedPlan(run: Bound, runId: string, declared: string | undefined): VerifiedPlan {
    const planned = declared ?? [...readRun(run.root, runId).events].reverse().find((event) => event.type === 'plan.bound')?.data.planRef as string | undefined;
    if (planned === undefined) throw usage('--plan is required: the run has no bound plan');
    const report: PlanValidationReport = validatePlanFile(line(planned, '--plan'), run.root);
    if (report.state !== 'valid') {
        const codes = report.state === 'migration-required' ? report.reason : report.diagnostics.map((diagnostic) => diagnostic.code).join(', ');
        throw new AuditError('invalid-state', `the plan is not valid (${codes}): fix the plan before dispatching`);
    }
    return {
        path: path.relative(run.root, path.resolve(run.root, planned)).replace(/\\/g, '/'),
        text: verifiedPlanSnapshot(report), manifest: report.manifest, planDigest: report.planDigest, executionDigest: report.executionDigest!,
    };
}

function sectionOf(plan: VerifiedPlan, slice: PlanSlice): string {
    const start = plan.text.indexOf(`<a id="${slice.sectionAnchor}"></a>`);
    const next = plan.text.indexOf('\n<a id="', start + 1);
    return plan.text.slice(start, next < 0 ? plan.text.length : next);
}
const subsection = (section: string, name: string): string =>
    new RegExp(`^#### ${name}[ \\t]*\\n([\\s\\S]*?)(?=\\n#### |$(?![\\s\\S]))`, 'm').exec(section)?.[1].trim() ?? '';

/** Las filas y viñetas que declaran cada requisito, tal cual, en las fuentes del alcance y sus secciones del plan. */
function clausesOf(run: Bound, plan: VerifiedPlan, ids: readonly string[], sources: readonly PlanSource[], slices: readonly PlanSlice[]): { lines: string[]; unresolved: boolean } {
    const documents: Array<{ name: string; rows: string[] }> = [...new Set(sources.map((source) => source.path))]
        .filter((file) => file !== plan.path)
        .map((file) => ({ name: file, rows: (readText(path.join(run.root, file)) ?? '').split(/\r?\n/) }));
    documents.push({ name: plan.path, rows: slices.flatMap((slice) => sectionOf(plan, slice).split('\n')) });
    const lines: string[] = [];
    let unresolved = false;
    for (const id of ids) {
        const name = id.replace(/\./g, '\\.');
        const declares = new RegExp(`^\\s*(?:\\|\\s*(?:\\*\\*|\`)?${name}(?:\\*\\*|\`)?\\s*\\||[-*]\\s+(?:\\*\\*|\`)?${name}(?![A-Za-z0-9.-]))`);
        const found = documents.flatMap((document) => document.rows.filter((row) => declares.test(row)).map((row) => `    ${document.name} | ${row.trim()}`));
        if (found.length === 0) {
            unresolved = true;
            lines.push(`  ${id} | unresolved: no clause declares it in the plan sources`);
        } else lines.push(`  ${id}`, ...new Set(found));
    }
    return { lines, unresolved };
}

const sourceLine = (source: PlanSource): string => `${source.id} | ${source.path} | ${source.locator}`;

interface Resolved { entry: RetrievalEntry; line: string | null; requirement: string | null; }

/** Resuelve un ID o ruta pedida, con los mismos permisos del rol que la entrega inicial. */
function retrieve(ref: string, context: {
    run: Bound; plan: VerifiedPlan; role: CapsuleRole; requirements: readonly string[]; cards: readonly string[];
}): Resolved {
    const { run, plan, role } = context;
    const allow = ALLOW[role];
    const answer = (source: string, result: RetrievalEntry['result'], text: string | null = null, requirement: string | null = null): Resolved =>
        ({ entry: { ref, source, result }, line: text, requirement });
    const planDocument = (file: string): boolean => file === plan.path || file.startsWith('docs/plans/');
    // Lo pedido es texto del rol: con separadores podría pasar por un campo o una columna de la cápsula.
    if (/[\s|:]/.test(ref)) return { entry: { ref: opaqueRef(ref), source: 'unknown', result: 'not-found' }, line: null, requirement: null };
    // `isSourceId` es una guarda de tipo: aquí solo interesa la forma.
    const named: boolean = isSourceId(ref);
    if (named) {
        if (ref.startsWith('SRC')) {
            const source = plan.manifest.sources.find((item) => item.id === ref);
            if (!source) return answer('unknown', 'not-found');
            return !allow.plan && planDocument(source.path) ? answer(source.path, 'denied') : answer(source.path, 'resolved', sourceLine(source));
        }
        const card = context.cards.find((item) => item.startsWith(`${ref} | `));
        return card === undefined ? answer('unknown', 'not-found') : answer(card.split(' | ')[1], 'resolved', card);
    }
    if (REQUIREMENT.test(ref) && plan.manifest.requirements.includes(ref)) {
        return allow.clauses && context.requirements.includes(ref) ? answer(plan.path, 'resolved', null, ref) : answer('requirement', 'denied');
    }
    if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(ref)) {
        try { execGit(run.root, ['cat-file', '-e', `${ref}^{commit}`], { stderr: 'ignore' }); } catch { return answer('unknown', 'not-found'); }
        return answer(ref, 'resolved', `commit | ${ref} | ${ref}`);
    }
    const file = path.posix.normalize(ref.replace(/\\/g, '/'));
    // El registro de la ejecución, el estado local (recibos de otros roles) y los planes ajenos no se piden.
    if (/^(?:\.git|\.awm)(?:\/|$)|^docs\/awm\/audit(?:\/|$)/.test(file) || (planDocument(file) && !(allow.plan && file === plan.path))) {
        return answer(ref, 'denied');
    }
    return isRegularFileInside(run.root, file) ? answer(file, 'resolved', `file | ${file} | ${fileDigest(path.join(run.root, file))}`) : answer('unknown', 'not-found');
}

/** La reserva a la que acompaña la cápsula: mismo rol, alcance y candidato. */
function dispatchFor(run: Bound, runId: string, request: CapsuleRequest, role: CapsuleRole, scope: string, candidate: string): DispatchRecord | null {
    if (request.dispatch === undefined) return null;
    const record = readDispatch(run.root, runId, request.dispatch);
    if (!record) throw usage('--dispatch is not a reservation of this run');
    const sameRole = record.role === role || (role === 'quality-lens' && record.role === 'security');
    if (!sameRole || (request.slice !== undefined && record.scope !== scope)) throw usage('--dispatch was reserved for another role or scope');
    if (record.kind === 'review' && record.candidateDigest !== candidate) throw new AuditError('invalid-state', 'stale candidate: reserve the review again for the current candidate');
    return record;
}

/** La revisión nativa cuyos hallazgos se corrigieron, y que este rol puede conocer. */
function repairedReview(run: Bound, runId: string, request: CapsuleRequest, role: CapsuleRole, scope: string): DispatchRecord | null {
    if (request.repairs === undefined) return null;
    const record = readDispatch(run.root, runId, request.repairs);
    if (!record || record.kind !== 'review') throw usage('--repairs is not a review of this run');
    const own = record.role === role && (request.lens === undefined || record.lens === request.lens);
    if ((role !== 'implementer' && !own) || (request.slice !== undefined && record.scope !== scope)) {
        throw usage('--repairs: a reviewer only receives the findings of its own role and scope');
    }
    if (record.state !== 'accredited' || record.result !== 'changes-requested') throw new AuditError('invalid-state', '--repairs needs an accredited review that requested changes');
    return record;
}

/** Las revisiones del run: las peticiones de contexto observadas y los dictámenes que ya no sirven. */
function reviewsOf(run: Bound, runId: string): DispatchRecord[] {
    const checkout = checkoutAt(run.root);
    return lockedRun(checkout, runId, () => {
        const directory = recordDir(checkout, runId, false);
        return directory === null ? [] : listRecords(directory, runId).filter((record) => record.kind === 'review');
    });
}

export function buildCapsule(cwd: string, runId: string, request: CapsuleRequest): Capsule {
    const started = process.hrtime.bigint();
    return sanitized(() => {
        if (!isRunId(runId)) throw new AuditError('invalid-run', 'runId must be a lowercase UUID v4');
        const role = checkRequest(request);
        const allow = ALLOW[role];
        const run = runAt(cwd, runId);
        const plan = verifiedPlan(run, runId, request.plan);
        const slices = request.slice === undefined ? plan.manifest.slices : plan.manifest.slices.filter((slice) => slice.id === request.slice);
        if (slices.length === 0) throw usage('--slice is not a slice of the plan');
        const scope = request.slice ?? 'branch';
        const base = request.base ?? run.base;
        if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(base) || !isAncestor(run.root, base, 'HEAD')) throw usage('--base must be a commit id that HEAD descends from');

        const digestNow = (): string => reviewCandidateDigest(run.root, run.base, run.auditExclude);
        const candidate = digestNow();
        const dispatch = dispatchFor(run, runId, request, role, scope, candidate);
        const reviewed = repairedReview(run, runId, request, role, scope);
        if (request.journal && role !== 'implementer' && role !== request.journal.reviewer) {
            throw usage('--repairs: a reviewer only receives the findings of its own role and scope');
        }
        const changes = candidateChanges(run.root, base);
        const changed = Object.keys(changes);

        // La base común de evidencia: hechos del plan y del candidato, todavía sin proyectar.
        const sources = slices.flatMap((slice) => slice.sources)
            .filter((id, at, all) => all.indexOf(id) === at)
            .map((id) => plan.manifest.sources.find((source) => source.id === id)!);
        const requirements = slices.flatMap((slice) => slice.requirements);
        let selection;
        try { selection = selectContextReferences(run.root, { paths: sources.map((source) => source.path), chosen: request.context ?? [] }); }
        catch { throw usage('--context names a CTX id that the index does not hold'); }
        const versions = [...sources.map((source) => source.path), '.awm/context/index.json', ...selection.all.map((card) => card.split(' | ')[1])]
            .map((file) => [file, fileDigest(path.join(run.root, file))]);
        const key = `sha256:${sha256(JSON.stringify([plan.executionDigest, plan.planDigest, scope, base, candidate, versions]))}`;
        const records = reviewsOf(run, runId);

        const built = withCapsuleStore(run.root, runId, ({ state, manifest, save }): { delivered: Capsule; fact: CapsuleFact } => {
            const reused = state.keys.includes(key);
            const obligation = `${scope}|${role}|${request.lens ?? ''}`;
            const known: CapsuleState['obligations'][string] | undefined = state.obligations[obligation];
            const refs = request.retrieve ?? [];
            // Un candidato nuevo abre otra invocación del rol; una recuperación continúa la que había.
            const current = known === undefined || (refs.length === 0 && known.candidate !== candidate) ? { candidate, prior: known?.candidate, batches: [] } : known;
            const cards = selection.all;
            const resolved = refs.map((ref) => retrieve(ref, { run, plan, role, requirements, cards }));
            // Un intento que no resuelve nada no es una identidad: se guarda su huella, no su texto.
            const persisted = resolved.map(({ entry }) => (entry.result === 'not-found' && !entry.ref.startsWith('sha256:') && !isSourceId(entry.ref)
                ? { ...entry, ref: opaqueRef(entry.ref) } : entry));
            const batches = refs.length === 0 ? current.batches : [...current.batches, persisted];
            const earlier = current.batches.flat();
            const history = [...earlier, ...resolved.map(({ entry }) => entry)];
            // Las líneas y cláusulas de lotes anteriores se vuelven a resolver: no se guardó su texto.
            const retrieved = [...earlier.filter((entry) => entry.result === 'resolved').map((entry) => retrieve(entry.ref, { run, plan, role, requirements, cards })), ...resolved];

            const triggers = new Set<Trigger>();
            const observed = records.filter((record) => record.scope === scope && record.role === role && record.candidateDigest === candidate)
                .reduce((total, record) => total + record.contextRequests, 0);
            if (batches.length >= 2 || observed >= 2) triggers.add('second-context-request');
            if (history.some((entry) => entry.result === 'not-found')) triggers.add('malformed-or-missing-evidence');
            if (selection.state === 'legacy') triggers.add('legacy-metadata');
            else if (selection.state === 'invalid') triggers.add('missing-or-invalid-indexed-source');
            else if (selection.uncertain) triggers.add('selection-uncertain');
            for (const slice of slices.filter((item) => item.risk === 'full-context')) {
                triggers.add(TRIGGERS.find((trigger) => slice.fallback.includes(trigger)) ?? 'uncertain-cross-cutting-impact');
            }
            if (changed.some((file) => ROOT_CONFIGURATION.test(file))) triggers.add('root-configuration');

            // Corrección: causa, delta y consumidores; las firmas de antes no se transportan.
            const evidence: string[] = [];
            const renew = request.journal?.renew ?? records.filter((record) => record.state === 'accredited' && record.candidateDigest !== candidate).map((record) => record.dispatchId);
            const cause = reviewed ? `${reviewed.dispatchId} | ${reviewed.findingIds.join(', ')}`
                : request.journal ? `${request.journal.verdictId} | ${request.journal.obligationId}` : null;
            if (cause !== null) {
                // El journal no anota candidato: lo examinado es la última entrega a ese revisor distinta de la actual.
                const examined = reviewed ? undefined : state.obligations[`${scope}|${request.journal!.reviewer}|`];
                const previousCandidate = reviewed?.candidateDigest ?? (examined?.candidate === candidate ? examined.prior : examined?.candidate);
                const repair = repairDelta({
                    root: run.root, base, current: changes, previous: previousCandidate ? manifest(previousCandidate) : null,
                    scope, slices: plan.manifest.slices, sources: plan.manifest.sources,
                });
                if (repair.widen || request.journal?.beyondTask) triggers.add('uncertain-cross-cutting-impact');
                evidence.push(`cause: ${cause}`, ...repair.delta.map((file) => `delta: ${printable(file)}`), ...repair.consumers.map((file) => `consumer: ${printable(file)}`));
            }

            const requirementLines = allow.clauses ? clausesOf(run, plan, requirements, sources, slices) : { lines: [], unresolved: false };
            if (requirementLines.unresolved) triggers.add('malformed-or-missing-evidence');
            const extra = retrieved.map((item) => item.requirement).filter((id): id is string => id !== null && !requirements.includes(id));
            if (extra.length > 0) requirementLines.lines.push(...clausesOf(run, plan, extra, sources, slices).lines);
            if (allow.constraints) {
                for (const slice of slices) requirementLines.lines.push(`  ids: ${slice.requirements.join(', ')}`, `  constraints of ${slice.id}:`, ...indented(subsection(sectionOf(plan, slice), 'Edge cases')).map((row) => `  ${row}`));
            }

            const fallback = TRIGGERS.find((trigger) => triggers.has(trigger));

            // Referencias autorizadas; el contexto completo amplía referencias, nunca permisos sobre otros roles.
            const sliceRefs = slices.map((slice) => `SLICE | ${plan.path} | ${slice.sectionAnchor}`);
            const initial = [
                ...(allow.planSources ? sources.map(sourceLine) : []),
                ...selection.references,
                ...(allow.planSources ? sliceRefs : []),
            ];
            if (fallback !== undefined) {
                initial.push(...selection.all, ...ROOT_CONTEXT.filter((file) => isRegularFileInside(run.root, file)).map((file) => `ROOT | ${file} | full`));
                // Calidad recibe el contrato que amplía; las perspectivas de rama siguen sin prosa de requisitos.
                if (role === 'code-quality') initial.push(...sources.map(sourceLine), ...sliceRefs);
                if (allow.plan) initial.push(`PLAN | ${plan.path} | full`);
            }
            const initialLines = [...new Set(initial)];
            const retrievedLines = [...new Set(retrieved.flatMap((item) => (item.line === null ? [] : [item.line])))];

            const surfaces: string[] = [];
            if (role === 'implementer') {
                for (const slice of slices) {
                    surfaces.push(...indented(subsection(sectionOf(plan, slice), 'Surfaces')));
                    surfaces.push(`  depends on: ${slice.dependsOn.length === 0 ? 'none' : slice.dependsOn.join(', ')}`);
                }
            } else surfaces.push(...changed.map((file) => `  ${printable(file)}`));

            evidence.unshift(`base: ${base}`, `candidate: ${candidate}`);
            if (role !== 'implementer') evidence.push(`diff: git diff ${base} and git diff --cached ${base}; new files are listed in surfaces`);
            const commandIds = [...new Set(allow.scope === 'slice' ? slices.flatMap((slice) => [...slice.redCommands, ...slice.greenCommands]) : plan.manifest.closureCommands)];
            for (const id of commandIds) {
                const command = plan.manifest.commands.find((item) => item.id === id)!;
                evidence.push(`verification: ${id} | ${printable([command.program, ...command.args].join(' '))}`);
            }
            if (role === 'code-quality') {
                evidence.push(`sensors: ${isRegularFileInside(run.root, '.awm/sensors.json') ? `awm sensors run --slice --base ${base}` : 'not configured'}`);
            }
            if (request.lens !== undefined) evidence.push(`lens: ${request.lens}`);
            if (request.report !== undefined) {
                const content = readText(path.resolve(run.root, request.report));
                if (content === null) throw usage('--report must be a readable file of at most 1 MiB');
                const seen = `${scope}|${sha256(content)}`;
                // Un informe ya entregado para otro candidato es un resultado previo: no entra.
                if ((state.reports[seen] ??= candidate) === candidate) evidence.push(`report | ${request.report} | sha256:${sha256(content)}`);
                else evidence.push('report excluded: produced for another candidate');
            }
            for (const artifact of request.design ?? []) evidence.push(`design | ${artifact} | ${fileDigest(path.resolve(run.root, artifact))}`);

            const field = (name: string, lines: readonly string[], empty: string): string =>
                (lines.length === 0 ? `${name}: ${empty}` : `${name}:\n${lines.join('\n')}`);
            const text = [
                '## Evidence Capsule v1',
                `role: ${role}`,
                `scope: ${scope}`,
                field('requirements', requirementLines.lines, 'n/a'),
                field('surfaces', surfaces, 'none'),
                field('sources', [...initialLines, ...(retrievedLines.length === 0 ? [] : ['retrieved:', ...retrievedLines])], 'none'),
                field('evidence', evidence, 'none'),
                field('retrieval history', history.map((entry) => `${entry.ref} | ${entry.source} | needs-context | ${entry.result}`), 'none'),
                `fallback: ${fallback === undefined ? 'selective' : `full-context: ${fallback}`}`,
                '',
            ].join('\n');

            // Ventana de solo lectura: si el candidato se movió mientras se leía, no se entrega.
            if (digestNow() !== candidate) throw new AuditError('invalid-state', 'stale candidate: it changed while the capsule was built');
            if (!reused) state.keys.push(key);
            state.obligations[obligation] = { candidate: refs.length === 0 ? candidate : current.candidate, prior: current.prior, batches };
            save(candidate, { base, changes });

            const fact: CapsuleFact = {
                slice: request.slice ?? null, dispatchId: dispatch?.dispatchId ?? null, candidateDigest: candidate,
                sourceIds: [...new Set(initialLines.map((row) => row.split(' | ')[0]).filter((id) => isSourceId(id)))],
                retrievedIds: history.filter((entry) => entry.result === 'resolved').map((entry) => (isSourceId(entry.ref) ? entry.ref : opaqueRef(entry.ref))),
                bytes: Buffer.byteLength(text, 'utf8'), expansions: batches.length, policy: fallback ?? 'selective', reused,
                reason: refs.length > 0 ? 'needs-context' : cause !== null ? 'repair' : reused ? 'cached' : null,
                captureMs: Number((process.hrtime.bigint() - started) / 1_000_000n),
            };
            return {
                fact,
                delivered: {
                    capsule: text, role, scope, candidate, key, requirements, sources: [...new Set([...initialLines, ...retrievedLines])],
                    fallback: fallback === undefined ? 'selective' : `full-context: ${fallback}`,
                    reused, renew, header: dispatch ? dispatchHeader(dispatch.dispatchId) : null,
                },
            };
        });
        // Fuera del lock del run: el registro de la ejecución toma el suyo.
        capsuleDelivered(run.root, runId, built.fact);
        return built.delivered;
    });
}
