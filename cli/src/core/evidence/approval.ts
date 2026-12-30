// cli/src/core/evidence/approval.ts
//
// El sello de QA (diseño §6.1 y §6.2). Comprueba obligaciones ya cumplidas y nunca ejecuta un
// sensor ni una prueba. La fase pasa por `sealing`, publica la aprobación y queda `sealed`; solo
// entonces se marca el plan. Una interrupción se retoma desde la aprobación publicada, no desde el
// comentario del plan.
import { sameExistingPath } from '../paths';
import fs from 'fs';
import path from 'path';
import { appendRunEvents } from '../audit/binding';
import { assertCustody, checkoutAt, lockedRun } from '../audit/custody';
import { boundRunsAt, ownAuditDelta, readRun } from '../audit/read';
import { asksForQa, flowFromEvents } from '../audit/flow-events';
import { operationOf } from '../audit/events';
import { AUDIT_DIR, AuditError, sha256 } from '../audit/schema';
import { readBounded, replaceFile, toLf, withLock } from '../audit/store';
import { isRegularFileInside } from '../changes/fs-safe';
import { diskDivergence, isRuntimeState, listed, matchesCommit } from '../changes/disk';
import { currentBranch, headSha, isAncestor, runGit, runGitBytes } from '../changes/git';
import { readReceipt } from '../changes/receipt';
import { gitState } from '../changes/worktree';
import { computeFingerprint } from '../journal/fingerprint';
import { readJournal } from '../journal/store';
import { validateExternalSnapshot } from '../plan/validate';
import { externalRunId, externalVersion, loadExternal, type ExternalPlan } from './external-snapshot';
import { agreesWithSeal, externalIdentity, sameJournal } from './external-progress';
import { executionPlanDigest, fullPlanDigest } from '../plan/identity';
import { computeGate } from '../../commands/job/gate';
import { resolveSensorProject } from '../../commands/sensors/project';
import {
    APPROVAL_SCHEMA, SEAL_PROTOCOL, BINDING_SCHEMA, approvalDigest, cycleDir, publishApproval, readApproval, readPhaseName, readReceiptBinding,
    rootDigest, writePhase, writeReceiptBinding, writeWorktree, type Approval, type PhaseName, type SealLevel, type SealedPlan, type SealedSensors, type SealedVerdict,
} from './approval-record';
import { reviewCandidateDigest } from './candidate';
import { refreshPendingCursor } from './cursor-verdict';
import { consumeVerdict } from './dispatch-store';
import { boundRun, hasVerdict, listRecords, readDispatch, recordDir, type DeliveredPlan, type DispatchRecord } from './dispatch-record';
import { markerLine, markerPhases, markersIn, withoutMarkers } from './plan-markers';
import { captureWorktree } from './worktree-manifest';
import { detailsFor, notePaths, type ReasonDetail, type ReasonPaths } from './reasons';
import { POLICY_PATH, policyAt } from './write-policy';

export interface SealOptions { plan?: string; now?: () => Date; }

export type SealOutcome =
    | { status: 'sealed'; approval: Approval; warnings: string[]; recovered: boolean }
    | { status: 'rejected'; reasons: string[]; details: ReasonDetail[] };

const PLAN_REF = /^docs\/plans\/[A-Za-z0-9._/-]{1,200}\.md$/;
const MAX_PLAN_BYTES = 1024 * 1024;
/** Las dos pistas de QA (diseño §6.1): fidelidad al plan y perspectivas de calidad. */
const FIDELITY = ['fidelity'];
const QUALITY_TRACK = ['quality-lens', 'security'];
/**
 * El alcance con el que una revisión de la fase `qa` se declara de la rama. Se acredita por lo que dice la reserva,
 * nunca por descarte: con o sin plan, cualquier otro alcance (un slice, una tarea) no cubre ninguna pista.
 */
const BRANCH_SCOPE = 'branch';

export const LIMITED_WARNING = 'sensors are not certified for this change: the seal is limited by the declared sensor policy';

function rejected(runId: string, reasons: string[], paths: ReasonPaths = new Map()): SealOutcome {
    return { status: 'rejected', reasons, details: detailsFor(reasons, paths, runId) };
}

/** El contenido versionado en `revision`, o `null` si ahí no existe. */
export function contentAt(root: string, revision: string, file: string): string | null {
    const content = runGitBytes(root, ['show', '--no-show-signature', `${revision}:${file}`]);
    return content === null ? null : toLf(content).toString('utf8');
}

/** Lo que la custodia fija para juzgar: desde dónde revisa QA, el `HEAD` al abrir y si el flujo no pide QA. */
interface Start { base: string; openedAt: string; withoutQa: boolean; }

function custodyRoot(cwd: string, runId: string): Start & { root: string } {
    const checkout = checkoutAt(cwd);
    lockedRun(checkout, runId, ({ owner }) => assertCustody(owner, checkout));
    const bound = boundRun(cwd, runId);
    return { root: bound.root, base: bound.base, openedAt: bound.openedAt, withoutQa: bound.withoutQa };
}

// ---------------------------------------------------------------------------
// Obligaciones

export function recordsOf(root: string, runId: string): DispatchRecord[] {
    const checkout = checkoutAt(root);
    return lockedRun(checkout, runId, () => {
        const directory = recordDir(checkout, runId, false);
        return directory === null ? [] : listRecords(directory, runId);
    });
}

/**
 * Última ronda de cada obligación. Al reabrir pueden reiniciarse los números, por eso manda
 * el orden de reserva. En el panel paralelo una reserva de la misma ronda y candidato nunca
 * sustituye otra, aun si el controlador omitió la lente. Cada retorno se valida por separado.
 */
function latestByObligation(records: readonly DispatchRecord[]): DispatchRecord[] {
    const latest = new Map<string, DispatchRecord[]>();
    for (const record of [...records].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.round - b.round)) {
        const key = `${record.phase ?? ''}\0${record.role}\0${record.lens ?? ''}\0${record.scope}`;
        const group = latest.get(key);
        const panel = record.phase === 'qa' && record.scope === BRANCH_SCOPE && QUALITY_TRACK.includes(record.role);
        if (panel && group && group[0].round === record.round && group[0].candidateDigest === record.candidateDigest) {
            group.push(record);
        } else {
            latest.set(key, [record]);
        }
    }
    return [...latest.values()].flat();
}

/** Lo que QA juzga; una revisión de slice anterior a QA es historia en cuanto el candidato avanza. */
const isQaObligation = (record: DispatchRecord): boolean => record.phase === 'qa' || FIDELITY.includes(record.role) || QUALITY_TRACK.includes(record.role);

/** En un slice la especificación y la calidad las firman identidades distintas y en ese orden. */
function sliceOrder(current: readonly DispatchRecord[]): string | null {
    for (const scope of new Set(current.map((record) => record.scope))) {
        const of = (role: string): DispatchRecord[] => current.filter((record) => record.scope === scope && record.role === role);
        const [specification, quality] = [of('specification'), of('code-quality')];
        if (specification.length === 0 || quality.length === 0) continue;
        const distinct = specification.flatMap((first) => quality.filter((second) => second.identity !== first.identity).map((second) => ({ first, second })));
        if (distinct.length === 0) return 'identity-not-distinct';
        if (!distinct.some(({ first, second }) => first.createdAt <= second.createdAt)) return 'verdict-order';
    }
    return null;
}

/**
 * Los planes que nombran las reservas de revisión: de cada obligación, el de la última que nombra uno. Deciden las
 * de la fase `qa`; si ninguna nombra plan valen las de las otras fases, así que no se pierde por omitirlo en QA.
 */
function reservedPlans(records: readonly DispatchRecord[]): string[] {
    const naming = (some: readonly DispatchRecord[]): string[] => latestByObligation(some.filter((record) => typeof record.planRef === 'string'))
        .map((record) => record.planRef!);
    const ofQa = naming(records.filter((record) => record.phase === 'qa'));
    return ofQa.length > 0 ? ofQa : naming(records);
}

/**
 * Sin journal rigen los recibos nativos (diseño §3.2): sobre el candidato actual, las dos pistas de QA
 * (`qaTracks`) o al menos un dictamen; ninguna obligación de QA vencida, identidades distintas y ningún bloqueo.
 * Una pista la cubre una revisión de la fase `qa` reservada con el alcance de la rama. `handed` son los planes de las
 * cápsulas que recibieron las revisiones que cuentan.
 */
function nativeVerdicts(root: string, runId: string, records: readonly DispatchRecord[], qaTracks: boolean): { reasons: string[]; verdicts: SealedVerdict[]; handed: DeliveredPlan[] } {
    const reasons = new Set<string>();
    const current: DispatchRecord[] = [];
    for (const reserved of latestByObligation(records)) {
        // El final de Cursor puede llegar al transcript después del cierre: se relee antes de juzgar.
        let record = reserved;
        if (record.state === 'pending' && record.provider === 'cursor') {
            refreshPendingCursor(root, runId, record.dispatchId);
            record = readDispatch(root, runId, record.dispatchId) ?? record;
        }
        if (!hasVerdict(record)) { reasons.add('verdict-pending'); continue; }
        if (record.result !== 'clean') { reasons.add('verdict-blocker'); continue; }
        const status = consumeVerdict(root, runId, record.dispatchId).status;
        if (status === record.state) current.push(record);
        else if (status !== 'stale-candidate') reasons.add('verdict-pending');
        else if (isQaObligation(record)) reasons.add('verdict-stale');
    }
    const implementers = new Set(records.flatMap((record) => record.implementers));
    if (current.some((record) => record.identity === null || implementers.has(record.identity))) reasons.add('identity-not-distinct');
    const ofBranch = current.filter((record) => record.phase === 'qa' && record.scope === BRANCH_SCOPE);
    const fidelity = ofBranch.filter((record) => FIDELITY.includes(record.role));
    const quality = ofBranch.filter((record) => QUALITY_TRACK.includes(record.role));
    if (!qaTracks) {
        // Un dictamen adverso o pendiente ya dice lo que falta.
        if (current.length === 0 && reasons.size === 0) reasons.add('review-missing');
    } else if (fidelity.length === 0 || quality.length === 0) {
        if (!reasons.has('verdict-stale')) reasons.add('verdicts-missing');
    } else if (!fidelity.some((first) => quality.some((second) => second.identity !== first.identity))) reasons.add('identity-not-distinct');
    const order = sliceOrder(current);
    if (order !== null) reasons.add(order);
    const verdicts = current.map((record): SealedVerdict => ({
        dispatchId: record.dispatchId, role: record.role, lens: record.lens, scope: record.scope, round: record.round,
        identity: record.identity!, receiptDigest: record.receiptDigest, candidateDigest: record.candidateDigest!,
    }));
    return { reasons: [...reasons], verdicts, handed: current.flatMap((record) => (record.capsulePlan ? [record.capsulePlan] : [])) };
}

/** El journal de la rama mientras gobierna el sello; `null` si ninguno lo hace. */
function governingJournal(root: string): ReturnType<typeof readJournal> | null {
    const branch = currentBranch(root);
    if (branch === null) return null;
    const read = readJournal(root, branch);
    // Un journal ya completado es de un ciclo anterior: el sello precede a su cierre.
    return !read.corrupt && (read.state === null || read.state.cycle.status === 'COMPLETE') ? null : read;
}

const sealablePlan = (root: string, ref: string): boolean => PLAN_REF.test(ref) && isRegularFileInside(root, ref);

/**
 * Lo que el sello rechazaría después en el plan de una cápsula, para no llegar a entregarlo: otro plan u otra versión
 * que la del journal que gobierna y, si la cápsula es de una reserva, un plan que el sello no puede tomar.
 */
export function capsulePlanRefusal(root: string, plan: { path: string; executionDigest: string; external?: ExternalPlan }, reserved: boolean): string | null {
    const bound = governingJournal(root)?.state?.planBinding;
    if (bound && (bound.path !== plan.path || (bound.executionDigest !== undefined && bound.executionDigest !== plan.executionDigest))) {
        return 'the journal of this branch is bound to another plan or another version of it, and the seal takes that one: ask for the capsule of the bound plan';
    }
    const runId = externalRunId(plan.path);
    if (runId) {
        const ext = plan.external;
        return ext?.runId === runId && externalVersion(ext.plan, ext.bundleDigest) === plan.executionDigest ? null : 'recover the approved external plan';
    }
    return reserved && !sealablePlan(root, plan.path) ? 'the seal only takes a plan under docs/plans/: move the plan there before reviewing it' : null;
}

/** Con un journal en curso en la rama conserva su autoridad: manda su gate. */
function journalAuthority(root: string, ext?: ExternalPlan): { revision: number | null; planRef: string | null; executionDigest: string | null; reasons: string[] } {
    const none = { revision: null, planRef: null, executionDigest: null, reasons: [] };
    const read = governingJournal(root);
    if (read === null) return none;
    if (read.corrupt) return { ...none, reasons: ['journal-corrupt'] };
    const state = read.state!;
    if (ext && !sameJournal(state, ext)) return { ...none, reasons: ['plan-mismatch'] };
    const gate = computeGate(state, false, (argv, paths, cwd) => {
        try { return computeFingerprint(root, argv, paths, cwd).fingerprint; } catch { return null; }
    });
    return {
        revision: state.revision, planRef: state.planBinding?.path ?? null, executionDigest: state.planBinding?.executionDigest ?? null,
        reasons: gate.pass ? [] : ['journal-gate'],
    };
}

export type DeclaredLimit = { mode: 'native-gate' | 'opt-out'; reason: string; manifestDigest: string };

/**
 * La limitación que declara el manifiesto versionado en `commit` (diseño §6.1): modo, motivo y huella.
 * `null` si el manifiesto no declara ninguna; `unversioned` si la declara solo el árbol de trabajo.
 */
export function declaredLimit(root: string, commit: string): DeclaredLimit | 'unversioned' | null {
    const project = resolveSensorProject(root);
    if (project.state !== 'configured' || !sameExistingPath(project.projectRoot, root)) return null;
    const manifest = project.manifest;
    if (manifest.kind !== 'v3' || (manifest.pack.mode !== 'native-gate' && manifest.pack.mode !== 'opt-out')) return null;
    const versioned = contentAt(root, commit, '.awm/sensors.json');
    if (versioned === null || versioned !== toLf(fs.readFileSync(project.manifestPath)).toString('utf8')) return 'unversioned';
    return { mode: manifest.pack.mode, reason: manifest.pack.reason, manifestDigest: `sha256:${sha256(versioned)}` };
}

/** El origen del modo es el manifiesto versionado del candidato; la certificación, el recibo completo de ese commit. */
function sensorsFor(root: string, runId: string, commit: string): { sensors: SealedSensors | null; reasons: string[] } {
    const refused = (reason: string) => ({ sensors: null, reasons: [reason] });
    const project = resolveSensorProject(root);
    if (project.state !== 'configured' || !sameExistingPath(project.projectRoot, root)) return refused('sensors-mode-invalid');
    const limit = declaredLimit(root, commit);
    if (limit === 'unversioned') return refused('sensors-manifest-unversioned');
    if (limit !== null) return { sensors: { level: 'limited', overall: 'not_certified', receiptDigest: null, ...limit }, reasons: [] };
    const read = readReceipt(root, commit);
    if (!read.ok) return refused(read.code === 'receipt-missing' ? 'sensors-receipt-missing' : 'sensors-receipt-invalid');
    if (read.receipt.overall !== 'pass') return refused('sensors-receipt-failed');
    // El recibo se indexa por commit: solo sella la ejecución bajo la que se produjo.
    if (readReceiptBinding(root, runId, commit)?.receiptDigest !== read.receipt.digest) return refused('sensors-receipt-unbound');
    return { sensors: { level: 'certified', overall: 'pass', receiptDigest: read.receipt.digest, observed: read.receipt.sensors }, reasons: [] };
}

/**
 * El plan que la ejecución nombra: el pedido, el ya vinculado, el del journal, los de sus reservas y los entregados
 * en cápsulas a sus revisiones, que tienen que ser uno solo; nunca uno inferido. Omitir `--plan` no lo quita.
 */
function planFor(root: string, openedAt: string, named: readonly string[], commit: string, ext?: ExternalPlan): { plan: SealedPlan | null; reasons: string[] } {
    const refused = (reason: string) => ({ plan: null, reasons: [reason] });
    if (ext) {
        if (named.some(name => name !== ext.planPath)) return refused('plan-mismatch');
        if (validateExternalSnapshot(root, ext).state !== 'valid') return refused('plan-invalid');
        return { plan: externalIdentity(ext), reasons: [] };
    }
    if (new Set(named).size > 1) return refused('plan-mismatch');
    const ref = named[0];
    if (ref === undefined) return { plan: null, reasons: [] };
    if (!sealablePlan(root, ref)) return refused('plan-invalid');
    const content = contentAt(root, commit, ref);
    if (content === null || Buffer.byteLength(content, 'utf8') > MAX_PLAN_BYTES) return refused('plan-invalid');
    const marked = markersIn(content).qa;
    // Una marca que no estaba al abrir no la produjo ningún sello.
    if (marked && !markersIn(contentAt(root, openedAt, ref) ?? '').qa) return refused('plan-marker-unsealed');
    // Sin sitio para la marca (un bloque de código sin cerrar) la entrega no podría exigirla.
    if (!marked && !markersIn(appendMarker(content, 'qa', '2000-01-01')).qa) return refused('plan-invalid');
    try {
        return { plan: { ref, executionDigest: executionPlanDigest(content), planDigest: fullPlanDigest(content), marked }, reasons: [] };
    } catch {
        return refused('plan-invalid');
    }
}

/**
 * Lo que `git status` no puede afirmar: que el disco es el commit. Devuelve las rutas que no lo son.
 * Un sello certificado dice además que los sensores lo vieron entero, así que no admite archivos
 * ausentes; uno limitado sí, porque un sparse checkout no certifica nada de sensores.
 */
function apartFromCommit(root: string, runId: string, commit: string, level: SealLevel): string[] {
    const found = diskDivergence(root, commit, { skip: [`${AUDIT_DIR}/${runId}.jsonl`] });
    return level === 'limited' ? found.changed : [...found.changed, ...found.absent];
}

/** Lo que `git status` da por cambiado, para nombrarlo; sin poder listarlo, el motivo va sin rutas. */
function dirtyPaths(root: string, own: string | null): string[] {
    try {
        return listed(root, ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all'])
            .map((entry) => entry.slice(3)).filter((file) => file !== own && !isRuntimeState(file));
    } catch {
        return [];
    }
}

/** El archivo del repositorio que sostiene cada motivo de sensores. */
function sensorPath(reason: string, commit: string): string {
    return reason.startsWith('sensors-receipt-') ? `.awm/sensors/runs/${commit}.json` : '.awm/sensors.json';
}

export function sameReservations(records: readonly DispatchRecord[], ext: ExternalPlan): boolean {
    const version = externalVersion(ext.plan, ext.bundleDigest);
    const digest = 'sha256:' + sha256(ext.plan);
    return records.every(record => record.planRef === ext.planPath && record.planVersion === version && record.planDigest === digest
        && (!record.capsulePlan || (record.capsulePlan.ref === ext.planPath && record.capsulePlan.version === version)));
}

/** Consulta sin refrescar ni redisparar roles. */
export function slicesReviewed(root: string, ext: ExternalPlan, records: readonly DispatchRecord[], ids: string[]): boolean {
    const builds = latestByObligation(records.filter(record => record.kind === 'review' && record.phase === 'build'));
    const implementers = new Set(records.flatMap(record => record.implementers));
    const branchQA = records.filter(r => r.kind === 'review' && r.phase === 'qa' && r.scope === BRANCH_SCOPE);
    const latest = branchQA.concat(builds.filter(r => ids.includes(r.scope))).reduce((time, r) => r.createdAt > time ? r.createdAt : time, '');
    return sliceOrder(builds) === null && ids.every(id => {
        const pair = builds.filter(record => record.scope === id);
        if (!['specification', 'code-quality'].every(role => pair.some(record => record.role === role))) return false;
        // Once branch QA starts, its own verdicts govern corrections. Sealing still checks the current candidate.
        const historical = pair.every(record => record.createdAt < latest);
        return pair.every(record => {
            if (!hasVerdict(record) || record.result !== 'clean' || !record.identity || implementers.has(record.identity)
                || record.candidateDigest !== pair[0].candidateDigest) return false;
            const status = consumeVerdict(root, ext.runId, record.dispatchId).status;
            return status === record.state || (historical && status === 'stale-candidate');
        });
    });
}

type Draft = Omit<Approval, 'digest' | 'sealedAt' | 'captureMs' | 'worktreeDigest'>;

function assess(root: string, runId: string, { base, openedAt, withoutQa }: Start, options: SealOptions): { reasons: string[]; paths?: ReasonPaths } | { reasons: []; draft: Draft; bound: string | null } {
    const own = ownAuditDelta(root);
    const state = gitState(root, true, own === null ? [] : [own]);
    if (state.kind !== 'ok') return { reasons: ['git-unavailable'] };
    if (state.dirty) return { reasons: ['tree-dirty'], paths: new Map([['tree-dirty', new Set(dirtyPaths(root, own))]]) };
    const commit = state.commit;
    // Una copia del registro ya indexada quedaría más vieja que el sello en lo que se confirme después.
    const audit = `${AUDIT_DIR}/${runId}.jsonl`;
    const staged = runGit(root, ['diff', '--cached', '--name-only', '-z', '--', `:(literal)${audit}`]);
    if (staged === null) return { reasons: ['git-unavailable'] };
    if (staged !== '') return { reasons: ['audit-staged'], paths: new Map([['audit-staged', new Set([audit])]]) };
    const tree = runGit(root, ['rev-parse', `${commit}^{tree}`])?.trim();
    if (!tree) return { reasons: ['git-unavailable'] };

    const events = readRun(root, runId).events;
    const flow = flowFromEvents(events);
    let ext: ExternalPlan | undefined;
    try { ext = loadExternal(root, runId); } catch { return { reasons: ['plan-invalid'] }; }
    const binding = [...events].reverse().find((event) => event.type === 'plan.bound')?.data;
    const bound = binding?.planRef === ext?.planRef ? ext?.planPath : binding?.planRef as string | undefined;
    const journal = journalAuthority(root, ext);
    const all = recordsOf(root, runId);
    if (ext) {
        if (binding && (binding.planRef !== ext.planRef || binding.planDigest !== 'sha256:' + ext.bundleDigest)) return { reasons: ['plan-mismatch'] };
        if (!sameReservations(all, ext)) return { reasons: ['plan-mismatch'] };
    }
    const records = all.filter(record => record.kind === 'review');
    const authority = journal.revision !== null || journal.reasons.length > 0 ? { reasons: journal.reasons, verdicts: [], handed: [] }
        // El registro versionado solo puede añadir: lo que relaja lo fijó la custodia al abrir.
        : nativeVerdicts(root, runId, records, !withoutQa || asksForQa(flow));
    const named = [options.plan, bound, journal.planRef, ...reservedPlans(records), ...authority.handed.map((plan) => plan.ref)]
        .filter((ref): ref is string => typeof ref === 'string');
    const planned = planFor(root, openedAt, named, commit, ext);
    const sensors = sensorsFor(root, runId, commit);
    const policy = policyAt(root, commit);
    const reasons = [...planned.reasons, ...authority.reasons, ...sensors.reasons];
    if (policy.state === 'invalid') reasons.push('policy-invalid');
    // La versión efectiva que se sella es la del journal y la que se entregó a revisar.
    const versions = [journal.executionDigest, ...authority.handed.map((plan) => plan.version)].filter((version) => version !== null);
    if (planned.plan !== null && versions.some((version) => version !== planned.plan!.executionDigest)) reasons.push('plan-mismatch');
    const apart = apartFromCommit(root, runId, commit, sensors.sensors?.level ?? 'certified');
    if (apart.length > 0) reasons.push('disk-differs-from-commit');
    if (reasons.length > 0 || sensors.sensors === null) {
        const paths: ReasonPaths = new Map([['disk-differs-from-commit', new Set(apart)]]);
        const nameable = named.filter((ref) => PLAN_REF.test(ref));
        for (const reason of reasons) {
            if (reason.startsWith('plan-')) notePaths(paths, reason, ...nameable);
            if (reason.startsWith('sensors-')) notePaths(paths, reason, sensorPath(reason, commit));
            if (reason === 'policy-invalid') notePaths(paths, reason, POLICY_PATH);
        }
        return { reasons, paths };
    }

    return {
        reasons: [], bound: bound ?? null,
        draft: {
            schema: APPROVAL_SCHEMA, protocol: SEAL_PROTOCOL, runId,
            level: sensors.sensors.level === 'certified' && authority.verdicts.some(v => v.receiptDigest === null) ? 'declared' : sensors.sensors.level,
            rootDigest: rootDigest(root), base, commit, tree,
            candidateDigest: reviewCandidateDigest(root, base, own), policyDigest: policy.state === 'approved' ? policy.digest : null, plan: planned.plan,
            flow: flow?.flowId && flow.revision !== undefined && flow.digest ? { id: flow.flowId, revision: flow.revision, digest: flow.digest } : null,
            verdicts: authority.verdicts, journalRevision: journal.revision, sensors: sensors.sensors,
        },
    };
}

// ---------------------------------------------------------------------------
// Marcador y registro

/**
 * La marca como única línea nueva, sin separadores: así la identidad de ejecución del plan, que
 * ignora esa línea, es la misma que antes de marcar.
 */
export function appendMarker(current: string, phase: 'qa' | 'docs' | 'retro', date: string): string {
    const marker = markerLine(phase, date);
    const end = current.includes('\r\n') ? '\r\n' : '\n';
    return current.endsWith('\n') ? `${current}${marker}${end}` : `${current}${end}${marker}`;
}

/** Añade el marcador de QA al plan sellado, una sola vez y solo sobre el contenido que se selló. */
function markPlan(root: string, approval: Approval): string | null {
    const plan = approval.plan;
    if (plan === null || plan.marked || plan.bundleDigest) return null;
    if (!isRegularFileInside(root, plan.ref)) return 'the bound plan is no longer a regular file: the QA marker was not written';
    const file = path.join(root, ...plan.ref.split('/'));
    // Se escribe sobre los bytes del disco, con sus finales de línea; se compara sin ellos.
    const bytes = readBounded(file, MAX_PLAN_BYTES)!;
    const current = bytes.toString('utf8');
    if (markersIn(current).qa) return null;
    if (toLf(bytes).toString('utf8') !== contentAt(root, approval.commit, plan.ref)) return 'the bound plan changed after the seal: the QA marker was not written';
    const marked = appendMarker(current, 'qa', approval.sealedAt.slice(0, 10));
    if (!markersIn(marked).qa) return 'the plan ends inside a code fence: the QA marker was not written';
    replaceFile(file, marked, 0o644);
    return null;
}

function record(root: string, approval: Approval): string[] {
    try {
        const events = readRun(root, approval.runId).events;
        const inputs: Record<string, unknown>[] = [];
        if (approval.plan !== null && !approval.plan.bundleDigest && !events.some((event) => event.type === 'plan.bound' && event.data.planRef === approval.plan!.ref)) {
            inputs.push({ type: 'plan.bound', operationId: operationOf('qa-seal', approval.digest), data: { planRef: approval.plan.ref, planDigest: `sha256:${approval.plan.planDigest}` } });
        }
        if (!events.some((event) => event.type === 'qa.approved' && event.data.identity === approval.commit)) {
            inputs.push({ type: 'qa.approved', operationId: operationOf('qa-approval', approval.digest), data: { identity: approval.commit, result: approval.level } });
        }
        if (inputs.length > 0) appendRunEvents(root, approval.runId, 'cli', inputs);
        return [];
    } catch {
        return ['the run record could not be appended; the seal stands'];
    }
}

function finish(root: string, approval: Approval, recovered: boolean): SealOutcome {
    writePhase(root, approval.runId, 'sealed');
    // El registro primero: el sello vincula la ejecución con su plan antes de que haya marcador.
    const warnings = record(root, approval);
    const unmarked = markPlan(root, approval);
    if (unmarked !== null) warnings.push(unmarked);
    if (approval.verdicts.some(v => v.receiptDigest === null)) warnings.push('Declared review: reviewer provenance was not verified by the host.');
    if (approval.level === 'limited') warnings.push(LIMITED_WARNING);
    return { status: 'sealed', approval, warnings, recovered };
}

/** El candado de `seal`, `reopen` y la retro; si está tomado, el aviso nombra su propia ruta. */
export function sealLocked<T>(root: string, runId: string, action: () => T): T {
    const directory = cycleDir(root, runId, true)!;
    return withLock(path.join(directory, 'seal.lock'), action, undefined,
        `the seal lock is held; retry, or remove .awm/evidence/cycles/${runId}/seal.lock if no awm process is running`);
}

/**
 * Un fallo a medias no deja el ciclo congelado sin salida: sin sello publicado la ejecución vuelve a
 * `active`, y en ambos casos se dice qué falló y cómo seguir.
 */
function interrupted(root: string, runId: string, error: unknown): AuditError {
    // Un error del sistema trae rutas en su texto: basta su código.
    const { code: system, message } = error as NodeJS.ErrnoException;
    const cause = error instanceof AuditError ? error.message : system ?? message;
    const code = error instanceof AuditError ? error.code : 'io';
    const again = `run \`awm cycle seal --run ${runId}\` again`;
    try {
        if (readApproval(root, runId) !== null) return new AuditError(code, `the seal is published but not finished (${cause}): fix that and ${again}`);
        if (readPhaseName(root, runId) === 'sealing') writePhase(root, runId, 'active');
    } catch {
        return new AuditError(code, `the seal failed (${cause}) and its state cannot be read or set back: run \`awm cycle reopen --run ${runId}\``);
    }
    return new AuditError(code, `nothing was sealed (${cause}): fix that and ${again}`);
}

function explained<T>(root: string, runId: string, action: () => T): T {
    try {
        return action();
    } catch (error) {
        throw interrupted(root, runId, error);
    }
}

/**
 * Sella la ejecución `runId`, o explica por qué no. No ejecuta nada del proyecto: consume los
 * dictámenes, el gate y el recibo que ya existen. Sobre un ciclo ya sellado solo retoma lo que faltara.
 */
export function sealCycle(cwd: string, runId: string, options: SealOptions = {}): SealOutcome {
    const started = Date.now();
    const run = custodyRoot(cwd, runId);
    const { root } = run;
    return sealLocked(root, runId, (): SealOutcome => {
        let phase: PhaseName | null;
        // Un estado que no se lee o contradice al sello no se interpreta: se sale con `reopen`.
        try { phase = readPhaseName(root, runId); } catch { return rejected(runId, ['seal-incoherent']); }
        if (phase === 'closed') throw new AuditError('closed', 'the cycle is already closed');
        const existing = readApproval(root, runId);
        if (existing !== null) {
            if (phase !== 'sealing' && phase !== 'sealed') return rejected(runId, ['seal-incoherent']);
            // Se retoma la transacción, sin juzgar de nuevo: basta que siga siendo este checkout y esta historia.
            if (!agreesWithSeal(root, existing)) return rejected(runId, ['plan-invalid']);
            if (existing.plan?.bundleDigest && options.plan && options.plan !== existing.plan.ref) return rejected(runId, ['plan-mismatch']);
            if (existing.rootDigest !== rootDigest(root)) return rejected(runId, ['seal-foreign-checkout']);
            const head = headSha(root);
            if (head === null || !isAncestor(root, existing.commit, head)) return rejected(runId, ['history-rewritten']);
            return explained(root, runId, () => finish(root, existing, true));
        }
        if (phase === 'sealed') return rejected(runId, ['seal-lost']);
        return explained(root, runId, () => take(root, runId, run, options, phase, started));
    });
}

/** Juzga las obligaciones y, si se cumplen, publica el sello. */
function take(root: string, runId: string, start: Start, options: SealOptions, phase: PhaseName | null, started: number): SealOutcome {
    const assessed = assess(root, runId, start, options);
    if (!('draft' in assessed)) {
        if (phase === 'sealing') writePhase(root, runId, 'active');
        return rejected(runId, assessed.reasons, assessed.paths);
    }
    writePhase(root, runId, 'sealing');
    const own = ownAuditDelta(root);
    const again = gitState(root, true, own === null ? [] : [own]);
    const apart = apartFromCommit(root, runId, assessed.draft.commit, assessed.draft.level);
    if (again.kind !== 'ok' || again.dirty || again.commit !== assessed.draft.commit || apart.length > 0) {
        writePhase(root, runId, 'active');
        const moved = again.kind === 'ok' && again.dirty ? [...dirtyPaths(root, own), ...apart] : apart;
        return rejected(runId, ['candidate-changed'], new Map([['candidate-changed', new Set(moved)]]));
    }
    const worktreeDigest = writeWorktree(root, runId, captureWorktree(root, assessed.draft.commit, `${AUDIT_DIR}/${runId}.jsonl`));
    const body = { ...assessed.draft, worktreeDigest, sealedAt: (options.now ?? (() => new Date()))().toISOString(), captureMs: Math.max(0, Date.now() - started) };
    const approval: Approval = { ...body, digest: approvalDigest(body) };
    if (!agreesWithSeal(root, approval)) {
        writePhase(root, runId, 'active');
        return rejected(runId, ['plan-invalid']);
    }
    publishApproval(root, approval);
    return finish(root, approval, false);
}

// ---------------------------------------------------------------------------
// Volver a ejecución

/**
 * Vuelta explícita a ejecución y QA (diseño §6.2): aparta el sello, retira las marcas de QA, docs y
 * retro que no venían de la base y deja la ejecución activa. Las tres, porque el enrutado lee las
 * marcas y una que sobreviva salta esa fase tras el retrabajo. No recertifica ni borra la historia.
 */
export function reopenCycle(cwd: string, runId: string): { state: 'active'; markerRemoved: boolean } {
    const { root, openedAt } = custodyRoot(cwd, runId);
    return sealLocked(root, runId, () => {
        const directory = cycleDir(root, runId, true)!;
        let phase: string | null = null;
        try { phase = readPhaseName(root, runId); } catch { /* un estado ilegible también se reabre */ }
        if (phase === 'closed') throw new AuditError('closed', 'a closed cycle is not reopened: open a new run');
        let plan: string | undefined;
        try { plan = readApproval(root, runId)?.plan?.ref; } catch { /* un sello alterado se aparta igual */ }
        plan ??= [...readRun(root, runId).events].reverse().find((event) => event.type === 'plan.bound')?.data.planRef as string | undefined;
        const approval = path.join(directory, 'approval.json');
        if (fs.existsSync(approval)) fs.renameSync(approval, path.join(directory, `superseded-${Date.now()}-${process.pid}.json`));
        let markerRemoved = false;
        if (plan !== undefined && PLAN_REF.test(plan) && isRegularFileInside(root, plan)) {
            const inherited = markerPhases(contentAt(root, openedAt, plan) ?? '');
            const file = path.join(root, ...plan.split('/'));
            const text = readBounded(file, MAX_PLAN_BYTES)!.toString('utf8');
            const cleared = withoutMarkers(text, ['qa', 'docs', 'retro'].filter((phase) => !inherited.includes(phase)));
            if (cleared !== text) { replaceFile(file, cleared, 0o644); markerRemoved = true; }
        }
        writePhase(root, runId, 'active');
        return { state: 'active', markerRemoved } as const;
    });
}

// ---------------------------------------------------------------------------
// Recibo de sensores

/**
 * Si antes de una corrida completa el disco es el commit, en un checkout que alguna ejecución
 * vaya a poder sellar. Sin ejecución vinculada no hay nada que atar, ni nada que leer.
 */
export function canBindReceipt(root: string, commit: string): boolean {
    const real = fs.realpathSync.native(root);
    return boundRunsAt(real).some(({ runId }) => matchesCommit(real, commit, [`${AUDIT_DIR}/${runId}.jsonl`]));
}

/** Ata el recibo recién escrito a la ejecución que corría: otra ejecución no puede sellar con él. */
export function bindReceiptToRun(root: string, commit: string): void {
    const receipt = readReceipt(root, commit);
    if (!receipt.ok || headSha(root) !== commit) return;
    const real = fs.realpathSync.native(root);
    for (const { runId } of boundRunsAt(real)) {
        const phase = readPhaseName(real, runId);
        if (phase !== null && phase !== 'active') continue;
        if (!matchesCommit(real, commit, [`${AUDIT_DIR}/${runId}.jsonl`])) throw new Error('the disk differs from HEAD');
        writeReceiptBinding(real, { schema: BINDING_SCHEMA, runId, phase: 'qa', commit, receiptDigest: receipt.receipt.digest });
    }
}
