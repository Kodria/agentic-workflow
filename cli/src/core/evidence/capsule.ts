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
import { currentBranch, isAncestor } from '../changes/git';
import { execGit } from '../changes/git-env';
import { selectContextReferences } from '../context-kernel/inspect';
import { reviewArgv, treeFingerprinter } from '../journal/fingerprint';
import { readJournal } from '../journal/store';
import type { PlanSlice, PlanSource, PlanValidationReport, SupportedPlanManifest } from '../plan/types';
import { validatePlanFile, verifiedPlanSnapshot, withoutFencedCode } from '../plan/validate';
import { candidateChanges, reviewCandidateDigest } from './candidate';
import { clauseOf, type SourceDocument } from './capsule-clauses';
import { isWithin, pathForms } from './capsule-paths';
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
/** Lotes recuperados cuyo detalle se conserva; la cuenta de peticiones sigue. */
const MAX_BATCHES = 4;
const MAX_REF_LENGTH = 256;
const MAX_FILE_BYTES = 1024 * 1024;
/** Ni el registro de la ejecución ni el estado local (recibos de otros roles) se piden. */
const LOCAL_STATE = ['.git', '.awm', 'docs/awm/audit'];
const REQUIREMENT = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*(?:\.[A-Z0-9]+(?:-[A-Z0-9]+)*)*$/;

/** La corrección de un hallazgo registrado en el journal, ya resuelta por quien lo lee. */
export interface JournalRepair {
    verdictId: string; obligationId: string; reviewer: 'specification' | 'code-quality';
    /** Huella del árbol que el dictamen juzgó. */
    judged: string;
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
/**
 * Nombres, rutas, refs y texto de documentos son entrada no confiable. Todo lo que parte una
 * línea o no se ve se escribe escapado, para que nada pueda pasar por un campo de la cápsula.
 */
const printable = (text: string): string => text.replace(/[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
/** Un nombre así no se pone en una orden: escapado ya no nombraría su archivo. */
const UNNAMEABLE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const shellQuoted = (value: string): string => `'${value.replace(/'/g, "'\\''")}'`;
const indented = (text: string): string[] => text.split('\n').filter((row) => row.trim() !== '').map((row) => `  ${row}`);

function readBytes(file: string): Buffer | null {
    try {
        const stat = fs.statSync(file);
        return stat.isFile() && stat.size <= MAX_FILE_BYTES ? fs.readFileSync(file) : null;
    } catch {
        return null;
    }
}
const readText = (file: string): string | null => readBytes(file)?.toString('utf8') ?? null;
/** La huella de los bytes tal cual; lo que no la tiene se nombra y amplía. */
const fileDigest = (file: string): string => {
    const content = readBytes(file);
    if (content !== null) return `sha256:${sha256(content)}`;
    return fs.existsSync(file) ? 'unreadable' : 'absent';
};
const unhashed = (digest: string): boolean => !digest.startsWith('sha256:');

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

interface Clauses { lines: string[]; unresolved: boolean; partialIn: string[]; }

/**
 * Las cláusulas de cada requisito en los documentos fuente del plan. El plan no las declara:
 * sus matrices de evidencia solo las nombran. Sin declaración, o nombrado además en otro
 * sitio, queda marcado para que se amplíe.
 */
function clausesOf(run: Bound, plan: VerifiedPlan, ids: readonly string[]): Clauses {
    const documents: SourceDocument[] = [...new Set(plan.manifest.sources.map((source) => source.path))]
        .filter((file) => file !== plan.path && TEXT_DOCUMENT.test(file))
        .map((file) => ({ path: file, text: readText(path.join(run.root, file)) ?? '' }));
    const result: Clauses = { lines: [], unresolved: false, partialIn: [] };
    for (const id of ids) {
        const { blocks, partialIn } = clauseOf(id, documents);
        if (blocks.length === 0) result.lines.push(`  ${id} | unresolved: no clause declares it in the plan sources`);
        else {
            result.lines.push(`  ${id}`);
            for (const block of blocks) {
                const [first, ...rest] = block.lines;
                // Las continuaciones van sangradas: ninguna puede pasar por un campo de la cápsula.
                result.lines.push(`    ${block.path} | ${first.trim()}`, ...rest.map((row) => `      ${row}`));
            }
        }
        if (partialIn.length > 0) result.lines.push(`  ${id} | partial: also named outside these clauses in ${partialIn.join(', ')}; read the source`);
        result.unresolved = result.unresolved || blocks.length === 0 || partialIn.length > 0;
        result.partialIn.push(...partialIn);
    }
    return result;
}

/** Un plan, por ser el de la ejecución, por su nombre o por llevar un manifiesto de slices. */
function isPlanFile(run: Bound, plan: VerifiedPlan, file: string): boolean {
    return file === plan.path || file.endsWith('-plan.md') || /^<!-- AWM:COMPACT-SLICES:START v\d+ -->\s*$/m.test(readText(path.join(run.root, file)) ?? '');
}

const sourceLine = (source: PlanSource): string => `${source.id} | ${source.path} | ${source.locator}`;

interface Resolved { entry: RetrievalEntry; line: string | null; requirement: string | null; unhashed?: boolean; }

/** Resuelve un ID o ruta pedida, con los mismos permisos del rol que la entrega inicial. */
function retrieve(ref: string, context: {
    run: Bound; plan: VerifiedPlan; role: CapsuleRole; requirements: readonly string[]; cards: readonly string[]; readable: (file: string) => boolean;
}): Resolved {
    const { run, plan, role, readable } = context;
    const allow = ALLOW[role];
    const answer = (source: string, result: RetrievalEntry['result'], text: string | null = null, requirement: string | null = null): Resolved =>
        ({ entry: { ref, source, result }, line: text, requirement });
    // Lo pedido es texto del rol: con separadores podría pasar por un campo o una columna de la cápsula.
    if (/[\s|:]/.test(ref)) return { entry: { ref: opaqueRef(ref), source: 'unknown', result: 'not-found' }, line: null, requirement: null };
    // `isSourceId` es una guarda de tipo: aquí solo interesa la forma.
    const named: boolean = isSourceId(ref);
    if (named) {
        if (ref.startsWith('SRC')) {
            const source = plan.manifest.sources.find((item) => item.id === ref);
            if (!source) return answer('unknown', 'not-found');
            return readable(source.path) ? answer(source.path, 'resolved', sourceLine(source)) : answer(source.path, 'denied');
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
    const forms = pathForms(run.root, file);
    const local = LOCAL_STATE.flatMap((place) => pathForms(run.root, place));
    if (forms.some((form) => isWithin(form, local)) || !readable(file)) return answer(ref, 'denied');
    if (!isRegularFileInside(run.root, file)) return answer('unknown', 'not-found');
    const digest = fileDigest(path.join(run.root, file));
    return { ...answer(file, 'resolved', `file | ${file} | ${digest}`), unhashed: unhashed(digest) };
}

const lensOf = (record: DispatchRecord): string | null => record.lens ?? (record.role === 'security' ? 'security' : null);
const sameRole = (record: DispatchRecord, role: CapsuleRole): boolean => record.role === role || (role === 'quality-lens' && record.role === 'security');
/** En Track B la perspectiva es la identidad del revisor; en los demás roles solo no puede contradecirse. */
function sameLens(record: DispatchRecord, role: CapsuleRole, lens: string | undefined): boolean {
    if (role !== 'quality-lens') return lens === undefined || record.lens === null || record.lens === lens;
    return lensOf(record) === (lens ?? null) || (record.lens === null && record.role === 'security' && lens === undefined);
}

/** La reserva a la que acompaña la cápsula: mismo rol, perspectiva, alcance y candidato. */
function dispatchFor(run: Bound, runId: string, request: CapsuleRequest, role: CapsuleRole, slices: readonly string[], candidate: string): DispatchRecord | null {
    if (request.dispatch === undefined) return null;
    const record = readDispatch(run.root, runId, request.dispatch);
    if (!record) throw usage('--dispatch is not a reservation of this run');
    if (!sameRole(record, role)) throw usage('--dispatch was reserved for another role');
    if (!sameLens(record, role, request.lens)) throw usage('--dispatch was reserved for another lens');
    if (request.slice === undefined ? slices.includes(record.scope) : record.scope !== request.slice) throw usage('--dispatch was reserved for another scope');
    if (record.kind === 'review' && record.candidateDigest !== candidate) throw new AuditError('invalid-state', 'stale candidate: reserve the review again for the current candidate');
    return record;
}

/** La revisión nativa cuyos hallazgos se corrigieron, y que este rol puede conocer. */
function repairedReview(run: Bound, runId: string, request: CapsuleRequest, role: CapsuleRole, slices: readonly string[]): DispatchRecord | null {
    if (request.repairs === undefined) return null;
    const record = readDispatch(run.root, runId, request.repairs);
    if (!record || record.kind !== 'review') throw usage('--repairs is not a review of this run');
    const own = sameRole(record, role) && sameLens(record, role, request.lens);
    const scoped = request.slice === undefined ? !slices.includes(record.scope) : record.scope === request.slice;
    if ((role !== 'implementer' && !own) || !scoped) throw usage('--repairs: a reviewer only receives the findings of its own role and scope');
    if (record.state !== 'accredited' || record.result !== 'changes-requested') throw new AuditError('invalid-state', '--repairs needs an accredited review that requested changes');
    return record;
}

/** Las reservas del run: peticiones de contexto observadas y dictámenes que ya no sirven. */
function reservationsOf(run: Bound, runId: string): DispatchRecord[] {
    const checkout = checkoutAt(run.root);
    return lockedRun(checkout, runId, () => {
        const directory = recordDir(checkout, runId, false);
        return directory === null ? [] : listRecords(directory, runId).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    });
}

/** Las huellas con las que el journal sellaría ahora un dictamen de cada obligación: identifican el árbol juzgado. */
function journalTrees(root: string): string[] {
    const branch = currentBranch(root);
    const journal = branch === null ? null : readJournal(root, branch).state;
    const obligations = journal?.tasks.flatMap((task) => task.reviewObligations) ?? [];
    if (obligations.length === 0) return [];
    try {
        const fingerprint = treeFingerprinter(root, [], '.');
        return obligations.map((obligation) => fingerprint(reviewArgv(obligation.id)).fingerprint);
    } catch {
        // Sin huella, una corrección posterior no sabrá qué se juzgó y ampliará.
        return [];
    }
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
        const sliceIds = plan.manifest.slices.map((slice) => slice.id);
        if (request.base !== undefined && (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(request.base) || !isAncestor(run.root, request.base, 'HEAD'))) {
            throw usage('--base must be a commit id that HEAD descends from');
        }

        const digestNow = (): string => reviewCandidateDigest(run.root, run.base, run.auditExclude);
        const candidate = digestNow();
        const dispatch = dispatchFor(run, runId, request, role, sliceIds, candidate);
        const reviewed = repairedReview(run, runId, request, role, sliceIds);
        if (request.journal && role !== 'implementer' && role !== request.journal.reviewer) {
            throw usage('--repairs: a reviewer only receives the findings of its own role and scope');
        }

        // La base común de evidencia: hechos del plan y del candidato, todavía sin proyectar.
        const sources = slices.flatMap((slice) => slice.sources)
            .filter((id, at, all) => all.indexOf(id) === at)
            .map((id) => plan.manifest.sources.find((source) => source.id === id)!);
        const requirements = slices.flatMap((slice) => slice.requirements);
        let selection;
        try { selection = selectContextReferences(run.root, { paths: sources.map((source) => source.path), chosen: request.context ?? [] }); }
        catch { throw usage('--context names a CTX id that the index does not hold'); }
        const indexed = [...sources.map((source) => source.path), '.awm/context/index.json', ...selection.all.map((card) => card.split(' | ')[1])]
            .map((file) => [file, fileDigest(path.join(run.root, file))]);
        const artifacts = (request.design ?? []).map((artifact) => [artifact, fileDigest(path.resolve(run.root, artifact))]);
        const versions = [...indexed, ...artifacts];
        const records = reservationsOf(run, runId);
        const trees = journalTrees(run.root);
        // En `docs/plans` cada rol recibe lo suyo: el plan solo si el contrato se lo permite; las fuentes
        // de diseño del alcance, además, calidad de código, que necesita sus restricciones. Otro plan, nunca.
        const forms = (file: string): string[] => pathForms(run.root, file);
        const planTree = [...forms('docs/plans'), ...forms(plan.path)];
        const declared = sources.map((source) => source.path);
        const granted = new Set(allow.plan ? [plan.path, ...declared].flatMap(forms)
            : role === 'code-quality' ? declared.filter((file) => !isPlanFile(run, plan, file)).flatMap(forms) : []);
        const permitted = (file: string): boolean => !isWithin(file, planTree) || granted.has(file);
        const readable = (file: string): boolean => forms(file).every(permitted);
        // Git no lista nada a través de un enlace: a lo que cambió le basta su propio nombre.
        const disclosed = (file: string): boolean => allow.plan || permitted(file);
        const head = execGit(run.root, ['rev-parse', 'HEAD'], { stderr: 'ignore' }).trim();

        const built = withCapsuleStore(run.root, runId, ({ state, manifest, save }): { delivered: Capsule; fact: CapsuleFact } => {
            // Un slice solo empieza más tarde que el run si el controlador lo declaró: un `HEAD` visto después
            // del trabajo no se distingue del anterior. La declaración al implementador, antes de revisar, se recuerda.
            if (request.slice !== undefined && request.base !== undefined && role === 'implementer' && request.repairs === undefined && request.journal === undefined
                && !records.some((record) => record.scope === scope && record.kind === 'review')) state.sliceBases[scope] ??= request.base;
            const remembered = request.slice === undefined ? undefined : state.sliceBases[scope];
            const declaredBase = request.base ?? (remembered !== undefined && isAncestor(run.root, remembered, 'HEAD') ? remembered : undefined);
            const base = declaredBase ?? run.base;
            const changes = candidateChanges(run.root, base);
            const changed = Object.keys(changes);
            const key = `sha256:${sha256(JSON.stringify([plan.executionDigest, plan.planDigest, scope, base, candidate, versions]))}`;
            for (const tree of trees) state.judged[tree] = candidate;
            // Sin huella no hay forma de saber que es lo mismo que la vez anterior.
            const reused = state.keys.includes(key) && !versions.some(([, digest]) => unhashed(digest));
            const obligation = `${scope}|${role}|${request.lens ?? ''}`;
            const known: CapsuleState['obligations'][string] | undefined = state.obligations[obligation];
            const refs = request.retrieve ?? [];
            const reviews = records.filter((record) => record.kind === 'review' && record.scope === scope && sameRole(record, role) && sameLens(record, role, request.lens));
            const verdicts = reviews.filter((record) => record.state === 'accredited');
            // Un dictamen acreditado cierra la invocación; también un candidato nuevo, salvo que se esté recuperando para él.
            const fresh = known === undefined || known.verdicts !== verdicts.length || (refs.length === 0 && known.candidate !== candidate);
            const current = fresh ? { batches: [], requests: 0 } : { batches: known.batches, requests: known.requests ?? known.batches.length };
            const cards = selection.all;
            const resolved = refs.map((ref) => retrieve(ref, { run, plan, role, requirements, cards, readable }));
            // Lo denegado o no encontrado no es una identidad: se guarda su huella, nunca el texto del rol.
            const persisted = resolved.map(({ entry }): RetrievalEntry => {
                const identity: boolean = isSourceId(entry.ref) || plan.manifest.requirements.includes(entry.ref);
                if (entry.result === 'resolved' || identity) return entry;
                return { ref: entry.ref.startsWith('sha256:') ? entry.ref : opaqueRef(entry.ref), source: entry.result === 'denied' ? 'withheld' : 'unknown', result: entry.result };
            });
            const requests = current.requests + (refs.length === 0 ? 0 : 1);
            const batches = (refs.length === 0 ? current.batches : [...current.batches, persisted]).slice(-MAX_BATCHES);
            const earlier = current.batches.flat();
            const history = [...earlier, ...resolved.map(({ entry }) => entry)];
            // Las líneas y cláusulas de lotes anteriores se vuelven a resolver: no se guardó su texto.
            const retrieved = [...earlier.filter((entry) => entry.result === 'resolved').map((entry) => retrieve(entry.ref, { run, plan, role, requirements, cards, readable })), ...resolved];

            const triggers = new Set<Trigger>();
            const closed = verdicts.at(-1)?.createdAt ?? '';
            const observed = reviews.filter((record) => record.state !== 'accredited' && record.candidateDigest === candidate && record.createdAt > closed)
                .reduce((total, record) => total + record.contextRequests, 0);
            if (requests >= 2 || observed >= 2) triggers.add('second-context-request');
            if (history.some((entry) => entry.result === 'not-found')) triggers.add('malformed-or-missing-evidence');
            if ([...artifacts.map(([, digest]) => digest), ...retrieved.filter((item) => item.unhashed).map(() => 'unreadable')].some(unhashed)) {
                triggers.add('malformed-or-missing-evidence');
            }
            // El índice que falta es el caso heredado, que ya tiene su disparador.
            if (indexed.some(([file, digest]) => unhashed(digest) && !(file === '.awm/context/index.json' && digest === 'absent'))) {
                triggers.add('missing-or-invalid-indexed-source');
            }
            if (selection.state === 'legacy') triggers.add('legacy-metadata');
            else if (selection.state === 'invalid') triggers.add('missing-or-invalid-indexed-source');
            else if (selection.uncertain) triggers.add('selection-uncertain');
            for (const slice of slices.filter((item) => item.risk === 'full-context')) {
                triggers.add(TRIGGERS.find((trigger) => slice.fallback.includes(trigger)) ?? 'uncertain-cross-cutting-impact');
            }
            if (changed.some((file) => ROOT_CONFIGURATION.test(file))) triggers.add('root-configuration');
            // Con archivos vedados el diff se pide por los visibles: excluirlos obligaría a nombrarlos.
            const visible = changed.filter(disclosed);
            const byName = visible.length !== changed.length;
            const unnameable = byName && visible.some((file) => UNNAMEABLE.test(file));
            if (role !== 'implementer') {
                if (unnameable) triggers.add('malformed-or-missing-evidence');
                // Sin diff no hay nada que examinar; sin base declarada no se sabe qué parte es del slice.
                if (!changed.some(disclosed)) triggers.add('malformed-or-missing-evidence');
                if (request.slice !== undefined && declaredBase === undefined && head !== run.base) triggers.add('uncertain-cross-cutting-impact');
            }

            // Corrección: causa, delta y consumidores; las firmas de antes no se transportan.
            const evidence: string[] = [];
            const renew = request.journal?.renew ?? records.filter((record) => record.kind === 'review' && record.state === 'accredited' && record.candidateDigest !== candidate).map((record) => record.dispatchId);
            const cause = reviewed ? `${reviewed.dispatchId} | ${reviewed.findingIds.join(', ')}`
                : request.journal ? `${request.journal.verdictId} | ${request.journal.obligationId}` : null;
            if (cause !== null) {
                // El journal no anota candidato: lo juzgado es el árbol entregado cuya huella coincide con la del dictamen.
                const previousCandidate = reviewed?.candidateDigest ?? state.judged[request.journal!.judged];
                const repair = repairDelta({
                    root: run.root, base, current: changes, previous: previousCandidate ? manifest(previousCandidate) : null,
                    scope, slices: plan.manifest.slices, sources: plan.manifest.sources,
                });
                if (repair.widen || request.journal?.beyondTask) triggers.add('uncertain-cross-cutting-impact');
                evidence.push(`cause: ${cause}`, ...repair.delta.filter(disclosed).map((file) => `delta: ${file}`),
                    ...repair.consumers.filter(disclosed).map((file) => `consumer: ${file}`));
            }

            const extra = retrieved.map((item) => item.requirement).filter((id): id is string => id !== null && !requirements.includes(id));
            const requirementLines = allow.clauses ? clausesOf(run, plan, [...requirements, ...new Set(extra)]) : { lines: [], unresolved: false, partialIn: [] };
            if (requirementLines.unresolved) triggers.add('malformed-or-missing-evidence');
            if (allow.constraints) {
                for (const slice of slices) {
                    const constraints = indented(subsection(plan, slice, 'Edge cases'));
                    if (constraints.length === 0) triggers.add('malformed-or-missing-evidence');
                    requirementLines.lines.push(`  ids: ${slice.requirements.join(', ')}`, `  constraints of ${slice.id}:`, ...constraints.map((row) => `  ${row}`));
                }
            }

            // El informe del implementador es evidencia de la revisión de especificación: sin el vigente, se amplía.
            let report: string | null = null;
            if (request.report !== undefined) {
                const content = readBytes(path.resolve(run.root, request.report));
                if (content === null) throw usage('--report must be a readable file of at most 1 MiB');
                const seen = `${scope}|${sha256(content)}`;
                // Un informe ya entregado para otro candidato es un resultado previo: no entra.
                if ((state.reports[seen] ??= candidate) === candidate) report = `report | ${request.report} | sha256:${sha256(content)}`;
                else evidence.push('report excluded: produced for another candidate');
            }
            if (role === 'specification' && report === null) triggers.add('malformed-or-missing-evidence');

            const surfaces: string[] = [];
            if (role === 'implementer') {
                for (const slice of slices) {
                    const declaredSurfaces = indented(subsection(plan, slice, 'Surfaces'));
                    if (declaredSurfaces.length === 0) triggers.add('malformed-or-missing-evidence');
                    surfaces.push(...declaredSurfaces);
                    surfaces.push(`  depends on: ${slice.dependsOn.length === 0 ? 'none' : slice.dependsOn.join(', ')}`);
                }
            } else surfaces.push(...visible.map((file) => `  ${file}`));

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
                // Calidad recibe las fuentes que amplían; las perspectivas de rama siguen sin prosa de requisitos.
                if (role === 'code-quality') initial.push(...sources.filter((source) => readable(source.path)).map(sourceLine));
                if (allow.planSources) initial.push(...plan.manifest.sources.filter((source) => requirementLines.partialIn.includes(source.path) && readable(source.path)).map(sourceLine));
                if (allow.plan) initial.push(`PLAN | ${plan.path} | full`);
            }
            const initialLines = [...new Set(initial)];
            const retrievedLines = [...new Set(retrieved.flatMap((item) => (item.line === null ? [] : [item.line])))];

            evidence.unshift(`base: ${base}`, `candidate: ${candidate}`);
            if (role !== 'implementer' && !unnameable && (visible.length > 0 || changed.length === 0)) {
                const paths = byName ? ` -- ${visible.map((file) => shellQuoted(`:(literal)${file}`)).join(' ')}` : '';
                evidence.push(`diff: git diff ${base}${paths} and git diff --cached ${base}${paths}; new files are listed in surfaces`);
            }
            const commandIds = [...new Set(allow.scope === 'slice' ? slices.flatMap((slice) => [...slice.redCommands, ...slice.greenCommands]) : plan.manifest.closureCommands)];
            for (const id of commandIds) {
                const command = plan.manifest.commands.find((item) => item.id === id)!;
                evidence.push(`verification: ${id} | ${[command.program, ...command.args].join(' ')}`);
            }
            if (role === 'code-quality') {
                evidence.push(`sensors: ${isRegularFileInside(run.root, '.awm/sensors.json') ? `awm sensors run --slice --base ${base}` : 'not configured'}`);
            }
            if (request.lens !== undefined) evidence.push(`lens: ${request.lens}`);
            if (report !== null) evidence.push(report);
            for (const [artifact, digest] of artifacts) evidence.push(`design | ${artifact} | ${digest}`);

            const field = (name: string, lines: readonly string[], empty: string): string =>
                (lines.length === 0 ? `${name}: ${empty}` : `${name}:\n${lines.map(printable).join('\n')}`);
            const text = [
                '## Evidence Capsule v1',
                `role: ${role}`,
                `scope: ${printable(scope)}`,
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
            delete state.obligations[obligation];
            state.obligations[obligation] = { candidate, verdicts: verdicts.length, batches, requests };
            save(candidate, { base, changes });

            const fact: CapsuleFact = {
                slice: request.slice ?? null, dispatchId: dispatch?.dispatchId ?? null, candidateDigest: candidate,
                sourceIds: [...new Set(initialLines.map((row) => row.split(' | ')[0]).filter((id) => isSourceId(id)))],
                retrievedIds: history.filter((entry) => entry.result === 'resolved').map((entry) => (isSourceId(entry.ref) ? entry.ref : opaqueRef(entry.ref))),
                bytes: Buffer.byteLength(text, 'utf8'), expansions: requests, policy: fallback ?? 'selective', reused,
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
