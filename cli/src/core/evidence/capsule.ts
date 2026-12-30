// cli/src/core/evidence/capsule.ts
//
// La proyección efímera de Evidence Capsule v1 para un rol (diseño §3 y §9). Los
// campos, su orden y los permisos por rol son los del contrato normativo del
// registry; aquí solo se resuelven sus referencias contra el plan verificado y el
// candidato actual. Se filtra por rol antes de serializar y no se persiste texto.
import path from 'path';
import { checkoutAt, lockedRun } from '../audit/custody';
import { capsuleDelivered, type CapsuleFact } from '../audit/events';
import { samePlace } from '../audit/owner';
import { AuditError, isRunId, isSourceId, opaqueRef, sha256 } from '../audit/schema';
import { sanitized } from '../audit/store';
import { isAncestor } from '../changes/git';
import { execGit } from '../changes/git-env';
import { selectContextReferences } from '../context-kernel/inspect';
import { capsulePlanRefusal } from './approval';
import { candidateChanges, reviewCandidateDigest } from './candidate';
import { fallbackOf } from './capsule-fallback';
import { currentReport, evidenceLines, referenceLines } from './capsule-fields';
import { fileDigest, unhashed } from './capsule-files';
import { roleAccess } from './capsule-paths';
import { declaredSurfaces, requirementSection, verifiedPlan } from './capsule-plan';
import { repairDelta } from './capsule-repair';
import { ALLOW, checkRequest, usage, type CapsuleRequest, type CapsuleRole } from './capsule-request';
import { recall } from './capsule-retrieval';
import { dispatchFor, journalTrees, planDelivery, repairedReview, reservationsOf, reviewerHistory } from './capsule-reviews';
import { withCapsuleStore } from './capsule-state';
import { capsuleText, UNNAMEABLE } from './capsule-text';
import { boundRun, hasVerdict, type Bound } from './dispatch-record';
import { dispatchHeader } from './native-verdict';

export { CAPSULE_ROLES, type CapsuleRequest, type CapsuleRole, type JournalRepair } from './capsule-request';

export interface Capsule {
    capsule: string; role: CapsuleRole; scope: string; candidate: string; key: string;
    requirements: string[]; sources: string[]; fallback: string; reused: boolean;
    /** Para el controlador: dictámenes que ya no sirven. No forma parte de la cápsula. */
    renew: string[];
    header: string | null;
}

/** Las raíces del run, solo desde su checkout ligado o desde el emisor. */
function runAt(cwd: string, runId: string): Bound {
    const bound = boundRun(cwd, runId);
    const checkout = checkoutAt(cwd);
    const emitterOrRoot = lockedRun(checkout, runId, ({ owner }) => samePlace(checkout.root, owner.root) || samePlace(checkout.root, owner.emitter));
    if (!emitterOrRoot) throw new AuditError('wrong-root', 'this checkout is neither the emitter nor the bound root of the run');
    return bound;
}

export function buildCapsule(cwd: string, runId: string, request: CapsuleRequest): Capsule {
    const started = process.hrtime.bigint();
    return sanitized(() => {
        if (!isRunId(runId)) throw new AuditError('invalid-run', 'runId must be a lowercase UUID v4');
        const role = checkRequest(request);
        const allow = ALLOW[role];
        const run = runAt(cwd, runId);
        const plan = verifiedPlan(run, runId, request.plan);
        // Antes de preparar nada: un plan que el sello rechazaría no se entrega.
        const refusal = capsulePlanRefusal(run.root, plan, request.dispatch !== undefined);
        if (refusal !== null) throw new AuditError('invalid-state', refusal);
        const slices = request.slice === undefined ? plan.manifest.slices : plan.manifest.slices.filter((slice) => slice.id === request.slice);
        if (slices.length === 0) throw usage('--slice is not a slice of the plan');
        const scope = request.slice ?? 'branch';
        const sliceIds = plan.manifest.slices.map((slice) => slice.id);
        if (request.base !== undefined && (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(request.base) || !isAncestor(run.root, request.base, 'HEAD'))) {
            throw usage('--base must be a commit id that HEAD descends from');
        }
        // El sello certifica desde la base de QA del run y el diff es de dos extremos: desde más tarde deja fuera lo
        // primero, y desde antes oculta lo que la rama revierte o borra. La revisión de rama no admite otra base.
        if (request.branch === true && request.base !== undefined && request.base !== run.base) {
            throw usage(`--base: a branch review reads from the QA base of the run, ${run.base}`);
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
            .map((file) => {
                const document = plan.external?.documents.get(file);
                return [file, document ? `sha256:${document.digest}` : fileDigest(path.join(run.root, file))];
            });
        const artifacts = (request.design ?? []).map((artifact) => [artifact, fileDigest(path.resolve(run.root, artifact))]);
        const versions = [...indexed, ...artifacts];
        const records = reservationsOf(run, runId);
        const trees = journalTrees(run.root);

        const head = execGit(run.root, ['rev-parse', 'HEAD'], { stderr: 'ignore' }).trim();

        const built = withCapsuleStore(run.root, runId, ({ state, manifest, save }): { delivered: Capsule; fact: CapsuleFact } => {
            // Bajo este lock: otra petición no puede entregar a la misma reserva un plan distinto, y uno que se
            // rechaza no deja ni estado ni hecho.
            const noteDelivery = dispatch === null ? null : planDelivery(run, runId, dispatch.dispatchId, plan);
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
            const refs = request.retrieve ?? [];
            const reviewer = reviewerHistory(records, { scope, role, lens: request.lens, candidate });
            // Solo se recuperan requisitos del alcance. Sus menciones parciales amplían los documentos que se pueden pedir por ID.
            const clauses = requirementSection(run.root, plan, allow, slices, requirements);
            const partial = plan.manifest.sources.filter((source) => plan.external?.documents.has(source.path) && clauses.partialIn.includes(source.path));
            const access = roleAccess(run.root, role, plan, [...sources, ...partial]);
            const { history, retrieved, batches, requests } = recall(state.obligations[obligation], { verdicts: reviewer.verdicts, candidate, refs },
                { root: run.root, plan, role, requirements, cards: selection.all, access });
            // Con archivos vedados el diff se pide por los visibles: excluirlos obligaría a nombrarlos.
            const visible = changed.filter(access.disclosed);
            const unnameable = visible.length !== changed.length && visible.some((file) => UNNAMEABLE.test(file));

            // Corrección: causa, delta y consumidores; las firmas de antes no se transportan.
            const repairLines: string[] = [];
            let repairWidens = false;
            const renew = request.journal?.renew ?? records.filter((record) => record.kind === 'review' && hasVerdict(record) && record.candidateDigest !== candidate).map((record) => record.dispatchId);
            const cause = reviewed ? `${reviewed.dispatchId} | ${reviewed.findingIds.join(', ')}`
                : request.journal ? `${request.journal.verdictId} | ${request.journal.obligationId}` : null;
            if (cause !== null) {
                // El journal no anota candidato: lo juzgado es el árbol entregado cuya huella coincide con la del dictamen.
                const previousCandidate = reviewed?.candidateDigest ?? state.judged[request.journal!.judged];
                const repair = repairDelta({
                    root: run.root, base, current: changes, previous: previousCandidate ? manifest(previousCandidate) : null,
                    scope, slices: plan.manifest.slices, sources: plan.manifest.sources,
                });
                repairWidens = repair.widen || request.journal?.beyondTask === true;
                repairLines.push(`cause: ${cause}`, ...repair.delta.filter(access.disclosed).map((file) => `delta: ${file}`),
                    ...repair.consumers.filter(access.disclosed).map((file) => `consumer: ${file}`));
            }

            const surfaces = role === 'implementer' ? declaredSurfaces(plan, slices) : { lines: visible.map((file) => `  ${file}`), emptySection: false };
            // El informe del implementador es evidencia de la revisión de especificación: sin el vigente, se amplía.
            const report = request.report === undefined ? { line: null, excluded: false } : currentReport(run.root, request.report, state.reports, scope, candidate);
            if (report.excluded) repairLines.push('report excluded: produced for another candidate');

            const fallback = fallbackOf({
                requests, observed: reviewer.observed, history, selection, slices, changed, repairWidens,
                unreadableEvidence: retrieved.some((item) => item.unhashed === true) || artifacts.some(([, digest]) => unhashed(digest)),
                // El índice que falta es el caso heredado, que ya tiene su disparador.
                unreadableSource: indexed.some(([file, digest]) => unhashed(digest) && !(file === '.awm/context/index.json' && digest === 'absent')),
                review: role === 'implementer' ? null : {
                    unnameable, emptyDiff: !changed.some(access.disclosed),
                    unknownBoundary: request.slice !== undefined && declaredBase === undefined && head !== run.openedAt,
                },
                unresolvedClauses: clauses.unresolved, emptySection: clauses.emptySection || surfaces.emptySection,
                missingReport: role === 'specification' && report.line === null,
            });
            const policy = fallback === undefined ? 'selective' : `full-context: ${fallback}`;

            const initialLines = referenceLines({
                root: run.root, role, plan, slices, sources, selection, widened: fallback !== undefined, readable: access.readable, partialIn: clauses.partialIn,
            });
            const retrievedLines = [...new Set(retrieved.flatMap((item) => (item.line === null ? [] : [item.line])))];
            const text = capsuleText({
                role, scope, requirements: clauses.lines, surfaces: surfaces.lines, sources: initialLines, retrieved: retrievedLines, fallback: policy,
                evidence: evidenceLines({
                    root: run.root, role, plan, slices, base, candidate, repair: repairLines, changed, visible, unnameable,
                    lens: request.lens, report: report.line, artifacts,
                }),
                history: history.map((entry) => `${entry.ref} | ${entry.source} | needs-context | ${entry.result}`),
            });

            // Ventana de solo lectura: si el candidato se movió mientras se leía, no se entrega.
            if (digestNow() !== candidate) throw new AuditError('invalid-state', 'stale candidate: it changed while the capsule was built');
            if (!reused) state.keys.push(key);
            delete state.obligations[obligation];
            state.obligations[obligation] = { candidate, verdicts: reviewer.verdicts, batches, requests };
            save(candidate, { base, changes });
            noteDelivery?.();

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
                    fallback: policy, reused, renew, header: dispatch ? dispatchHeader(dispatch.dispatchId) : null,
                },
            };
        });
        // Fuera del lock del run: el registro de la ejecución toma el suyo.
        capsuleDelivered(run.root, runId, built.fact);
        return built.delivered;
    });
}
