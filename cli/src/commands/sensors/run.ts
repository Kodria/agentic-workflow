import fs from 'fs';
import os from 'os';
import path from 'path';
import { SensorManifest, RunOutput, PreparedSensorExecution, SensorResult } from './types';
import { readBaseline } from './baseline';
import { applyBaseline, executePrepared } from './result';
export { applyBaseline };
import { changedDeletedFiles, changedFiles, changedScopeError } from './changed';
// Solo `detectStack` (puro, lee el arbol) — NO `initSensors`, que escribe. `run` es un
// verbo de lectura: no debe tener a mano ninguna funcion capaz de mutar el proyecto.
import { detectStack } from './detection';
import { resolveParsedPackCompatibility } from './compatibility/live';
import { parseSensorPack } from './compatibility/contract';
import { resolveSensorSource } from './compatibility/source';
import type { PackSource } from './compatibility/pack-source';
import {
    isProjectDeclaredSensor,
    type PackBoundManifestSensor,
    type ParsedSensorManifest,
    type ProjectDeclaredSensor,
    type SensorManifestInvalidEntry,
    type SensorManifestV3ProjectSensors,
    type V3ManifestSensor,
} from './compatibility/manifest';
import { discoverPresentMarkers } from './compatibility/discovery';
import type { CompatibilityEvidence, SensorPackSensor, SensorVariant, StructuredCommand } from './compatibility/types';
import { listRegistries } from '../../core/registries';
import { filterPathsInsidePackageRoot, prepareLegacySensor, prepareV2Sensor, validateRunOptions } from './prepare';
import { stripReadOnlyToolCacheArgs } from './read-only-tool-cache';
import { reduceVerdict } from './verdict';
import { resolveSensorProject, softRecoverInvalidProject } from './project';
import {
    admissionConfigRemedy,
    createExclusionPolicy,
    filesystemSnapshot,
    gitVerifier,
    loadAdmissionConfig,
    snapshotUnavailableRemedy,
    type ExclusionPolicy,
} from './read-only-observation';
import { repoRoot as resolveGitRoot } from '../../core/changes/git';
import { decideReuse } from '../../core/evidence/eligibility';
import { launchHold, readPhaseState, type FrozenState } from '../../core/evidence/phase-state';
import { isFullSelection } from '../../core/changes/receipt';
import { checksRequested, type CheckRequester, type RequestedCheck } from '../../core/audit/events';

// Sensor JSON output can be several MB on large repos (e.g. `eslint --format json`
// with thousands of findings). A 1MB cap killed the child with SIGTERM when
// exceeded — which previously surfaced as a false "timeout".
/** Hard ceiling on parallel sensors: past this, they only contend for the same cores. */
const MAX_CONCURRENCY = 4;

export type RunOptions = {
    fast?: boolean;
    slow?: boolean;
    all?: boolean;
    cwd?: string;
    /** Skip baseline suppression (used by `awm sensors baseline` to capture all findings). */
    ignoreBaseline?: boolean;
    /**
     * Scope sensors that opt in (via `changedCmd`) to the files this tree changed.
     * Sensors that do not opt in still run in full — see `SensorConfig.changedCmd`.
     */
    changed?: boolean;
    /** Comparison point for `changed`. Defaults to `HEAD` (uncommitted work only). */
    base?: string;
    /**
     * Admission-only observation guard. Sensor commands remain external tools,
     * so a changed worktree makes their result unusable as read-only evidence.
     */
    readOnly?: boolean;
    /** Skip `closureOnly` sensors (RF-5.10). Makes selection non-full for receipts. */
    slice?: boolean;
    /** Who asked. It only names the origin in the run's record. */
    requestedBy?: CheckRequester;
};

type PreparedSlot = {
    execution: PreparedSensorExecution;
    /** Authored input patterns, from the manifest or the pack variant. They only name the cause in `reuse`. */
    declaresInputs: boolean;
};

function effectiveClosureOnly(
    projectOrPack: { closureOnly?: boolean } | null | undefined,
    liveSensor: SensorPackSensor | undefined,
): boolean {
    if (projectOrPack && projectOrPack.closureOnly !== undefined) return projectOrPack.closureOnly;
    if (liveSensor && liveSensor.closureOnly !== undefined) return liveSensor.closureOnly;
    return false;
}

function declaresInputs(manifestInputs: string[] | undefined, variant?: SensorVariant): boolean {
    return (manifestInputs?.length ?? 0) > 0 || (variant?.inputs?.length ?? 0) > 0;
}

function sliceSkipExecution(name: string, requestedScope: PreparedSensorExecution['requestedScope']): PreparedSensorExecution {
    return {
        name,
        timeoutMs: 1,
        timeoutSource: 'fallback',
        requestedScope,
        effectiveScope: 'full',
        syntheticStatus: 'skipped',
        syntheticReason: 'closureOnly: skipped by --slice',
    };
}

function sliceMissingBaseExecution(name: string): PreparedSensorExecution {
    return {
        name,
        timeoutMs: 1,
        timeoutSource: 'fallback',
        requestedScope: 'slice',
        effectiveScope: 'slice',
        syntheticStatus: 'inconclusive',
        syntheticReason: 'slice scope requires --base',
    };
}

/** Effective sliceCommand = project structured override ?? pack variant (RF-1.5). */
function usableSliceCommand(
    variant: SensorVariant | undefined,
    projectOverride?: StructuredCommand,
): StructuredCommand | undefined {
    const command = projectOverride?.fileInput ? projectOverride : variant?.sliceCommand;
    if (!command?.fileInput) return undefined;
    return command;
}

/** Always executes: no earlier result answers a request (CAC-01). */
async function runPreparedSlot(
    slot: PreparedSlot,
    projectCwd: string,
    baseline: ReturnType<typeof readBaseline>,
    readOnly: boolean,
    started: Set<string>,
): Promise<SensorResult> {
    const { execution } = slot;
    let executionForRun = execution;
    if (readOnly && execution.command?.kind === 'structured') {
        const { value } = execution.command;
        executionForRun = {
            ...execution,
            command: {
                kind: 'structured',
                value: {
                    ...value,
                    args: stripReadOnlyToolCacheArgs(value.executable, value.args),
                },
            },
        };
    }
    const result: SensorResult = {
        ...await executePrepared(executionForRun, projectCwd, { readOnly, onProcess: () => { started.add(execution.name); } }),
        reuse: decideReuse({
            control: 'sensor',
            ran: execution.syntheticStatus === undefined && execution.command !== undefined,
            declaresInputs: slot.declaresInputs,
        }),
    };
    return baseline ? applyBaseline(result, baseline[execution.name]) : result;
}

async function resolveLiveFromSource(cwd: string, source: PackSource, packSelection?: 'explicit'): Promise<Awaited<ReturnType<typeof resolveParsedPackCompatibility>> | null> {
    try {
        const parsed = parseSensorPack(JSON.parse(source.content), source.path);
        if (parsed.kind !== 'v2') return null;
        return await resolveParsedPackCompatibility(cwd, parsed.pack, { packSelection });
    } catch { return null; }
}

/** Compatibility adapter retained for the baseline command; authority selection is shared. */
export function findManifestDir(startCwd: string): string | null {
    try {
        const project = resolveSensorProject(startCwd);
        return project.state === 'configured' ? project.projectRoot : null;
    } catch { return null; }
}

/**
 * Detect — and only detect — that the manifest's pack no longer describes the tree:
 * it sits on the `generic` fallback while real stack indicators (package.json,
 * pyproject.toml, a root `*.sh`…) are present, so the gate is measuring almost
 * nothing. Pure: reads the tree, writes nothing, consults no registry.
 *
 * It used to *heal* this, by calling `initSensors(..., configure: true)` — which
 * overwrites the committed `.awm/sensors.json` and copies the pack's config files
 * into the project root. That made `awm sensors run`, a read verb, leave a dirty
 * working tree, and swapped in sensors whose tools the project never installed
 * (one root `deploy.sh` pulls in the whole shell pack), turning a green run red.
 * Rewriting the manifest is `awm sensors init`'s job — the verb whose name says so.
 * Here the drift is only named: reported as `packDrift` on the run's own output,
 * and failed on by preflight's `pack` check.
 */
export function detectPackDrift(
    manifestDir: string,
    manifest: SensorManifest,
): { detection: ReturnType<typeof detectStack>; drift?: NonNullable<RunOutput['packDrift']> } {
    const detection = detectStack(manifestDir);
    if (manifest.pack !== 'generic' || detection.pack === 'generic') return { detection };
    return {
        detection,
        drift: {
            manifest: manifest.pack,
            detected: detection.pack,
            remedy: `run \`awm sensors init\` to adopt the '${detection.pack}' pack for this stack`,
        },
    };
}

export function shouldRun(isFast: boolean, opts: RunOptions): boolean {
    if (opts.all) return true;
    if (opts.fast && opts.slow) return true;
    if (opts.fast) return isFast;
    if (opts.slow) return !isFast;
    return true;
}

/**
 * How many sensors may run at once. Sensors are separate processes over the same
 * tree, so they parallelise cleanly — but each one (tsc, eslint, depcruise) is
 * largely single-threaded, and oversubscribing the box just makes every sensor
 * slower and more likely to hit its own deadline. Leave a core for the agent.
 */
export function resolveConcurrency(manifest: SensorManifest, sensorCount: number): number {
    const configured = Number(process.env.AWM_SENSORS_CONCURRENCY ?? manifest.concurrency);
    if (Number.isFinite(configured) && configured >= 1) return Math.min(Math.floor(configured), sensorCount);
    const cores = os.cpus()?.length ?? 2;
    return Math.max(1, Math.min(MAX_CONCURRENCY, cores - 1, sensorCount));
}

/** Run `tasks` with at most `limit` in flight, preserving input order in the output. */
async function pooled<T>(tasks: Array<() => Promise<T>>, limit: number): Promise<T[]> {
    const results = new Array<T>(tasks.length);
    let next = 0;
    const worker = async () => {
        while (true) {
            const i = next++;
            if (i >= tasks.length) return;
            results[i] = await tasks[i]();
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
    return results;
}


function v3ProjectSensors(parsed: ParsedSensorManifest): SensorManifestV3ProjectSensors | null {
    return parsed.kind === 'v3' && parsed.pack.mode === 'project-sensors' ? parsed.pack : null;
}

function hasSelectedPack(manifest: SensorManifestV3ProjectSensors): boolean {
    return typeof manifest.pack === 'string' && manifest.pack.length > 0;
}

const CHECK_RESULT = { pass: 'pass', fail: 'fail', inconclusive: 'error', skipped: 'skipped' } as const;

/** What the run's record keeps about one request (CAC-02, CAC-05, OBS-03). */
function requestedChecks(output: RunOutput, opts: RunOptions, started: Set<string>, frozen: Held | null): RequestedCheck[] {
    const scope = opts.slice ? 'slice' : opts.changed ? 'changed' : isFullSelection(opts) ? 'full' : 'unknown';
    if (frozen !== null) return [{ name: 'sensor-gate', result: 'skipped', reason: 'deferred', detail: 'frozen', process: false, scope }];
    if (output.sensors.length === 0) {
        const declared = output.mode === 'native-gate' || output.mode === 'opt-out';
        return [{ name: 'sensor-gate', result: declared ? 'skipped' : 'error', reason: 'deferred', process: false, scope }];
    }
    // A run that changed the tree it was only observing certifies nothing.
    const discarded = output.reason === 'read-only-mutation-detected';
    return output.sensors.map((sensor) => ({
        name: sensor.name,
        result: discarded ? 'error' : CHECK_RESULT[sensor.status],
        reason: sensor.reuse?.reason ?? 'deferred',
        ...(sensor.reuse && 'detail' in sensor.reuse ? { detail: sensor.reuse.detail } : {}),
        process: started.has(sensor.name),
        scope,
        durationMs: sensor.execution?.elapsedMs,
    }));
}

type Held = { state: FrozenState; remedy?: string };

/**
 * While the cycle is sealing, sealed or in recovery, no request launches anything. After an edit (the
 * fast path) a closed or historical cycle stays quiet too; there an explicit run is the caller's own.
 */
function frozenFor(opts: RunOptions, cwd: string): Held | null {
    const afterEdit = opts.requestedBy === 'hook' || (opts.fast === true && !opts.slow && !opts.all);
    if (!afterEdit) return launchHold(cwd);
    // A directory that does not exist is diagnosed by the run itself.
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return null;
    const phase = readPhaseState(cwd);
    return phase.frozen ? phase : null;
}

const FROZEN_REASON = 'quality-cycle-';

/** An explicit omission: never a pass. */
function frozenOutput({ state, remedy }: Held): RunOutput {
    return { sensors: [], overall: 'skipped', reason: `${FROZEN_REASON}${state}`, ...(remedy === undefined ? {} : { remedy }) };
}

export function isFrozenOmission(output: RunOutput): boolean {
    return output.overall === 'skipped' && output.sensors.length === 0 && output.reason?.startsWith(FROZEN_REASON) === true;
}

/** Every request executes and leaves its cause; recording never changes the outcome. */
export async function runSensors(opts: RunOptions = {}): Promise<RunOutput> {
    validateRunOptions(opts);
    const cwd = opts.cwd ?? process.cwd();
    const started = new Set<string>();
    const frozen = frozenFor(opts, cwd);
    const output = frozen === null ? await selectAndRun(opts, started) : frozenOutput(frozen);
    // Written after any read-only observation window, and held outside the worktree.
    checksRequested(cwd, opts.requestedBy ?? 'sensors-run', requestedChecks(output, opts, started, frozen));
    return output;
}

async function selectAndRun(opts: RunOptions, started: Set<string>): Promise<RunOutput> {
    let project: ReturnType<typeof resolveSensorProject>;
    try { project = resolveSensorProject(opts.cwd ?? process.cwd()); }
    catch {
        const root = typeof opts.cwd === 'string' && opts.cwd.trim() !== '' ? path.resolve(opts.cwd) : process.cwd();
        return { sensors: [], overall: 'not_certified', mode: 'invalid', reason: 'invalid-start-cwd', projectRoot: root, manifestPath: path.join(root, '.awm', 'sensors.json'), remedy: 'provide-an-existing-project-directory' };
    }
    if (project.state === 'missing') {
        return { sensors: [], overall: 'not_certified', mode: 'missing', reason: 'manifest-absent', projectRoot: project.projectRoot, manifestPath: project.manifestPath, remedy: 'run-awm-sensors-bootstrap' };
    }
    let invalidEntries: SensorManifestInvalidEntry[] = [];
    let configured: { projectRoot: string; manifestPath: string; packageRoot: string; manifest: ParsedSensorManifest };
    if (project.state === 'invalid') {
        const recovered = softRecoverInvalidProject(project);
        if (!recovered) {
            const reason = project.reason.includes('unsupported manifest schemaVersion') ? 'schema-unsupported' : 'manifest-malformed';
            return { sensors: [], overall: 'not_certified', mode: 'invalid', reason, projectRoot: project.projectRoot, manifestPath: project.manifestPath, remedy: 'repair-sensor-manifest' };
        }
        invalidEntries = recovered.invalidEntries;
        configured = recovered;
    } else {
        configured = project;
    }

    const manifestDir = configured.projectRoot;
    // Admission-only: `.awm/admission.json` is never read for ordinary runs.
    let readOnlyPolicy: ExclusionPolicy | undefined;
    let beforeReadOnly: string | undefined;
    if (opts.readOnly) {
        const admissionConfig = loadAdmissionConfig(manifestDir);
        if (!admissionConfig.ok) {
            return { sensors: [], overall: 'not_certified', projectRoot: configured.projectRoot, manifestPath: configured.manifestPath, mode: 'invalid', reason: 'admission-config-invalid', remedy: admissionConfigRemedy(admissionConfig) };
        }
        readOnlyPolicy = createExclusionPolicy(admissionConfig.config, gitVerifier(manifestDir));
        const before = filesystemSnapshot(manifestDir, readOnlyPolicy);
        if (!before.ok) {
            return { sensors: [], overall: 'not_certified', projectRoot: configured.projectRoot, manifestPath: configured.manifestPath, mode: 'invalid', reason: 'read-only-observation-unavailable', remedy: snapshotUnavailableRemedy(before.failure), readOnlyObservation: readOnlyPolicy.evidence() };
        }
        beforeReadOnly = before.digest;
    }
    const parsed = configured.manifest;
    const authority = { projectRoot: configured.projectRoot, manifestPath: configured.manifestPath };
    if (parsed.kind === 'v3' && (parsed.pack.mode === 'native-gate' || parsed.pack.mode === 'opt-out')) {
        return { sensors: [], overall: 'not_certified', ...authority, mode: parsed.pack.mode, reason: `${parsed.pack.mode}-declared`, declarationReason: parsed.pack.reason };
    }
    const projectSensorsManifest = v3ProjectSensors(parsed);
    const onlyProject = projectSensorsManifest !== null && !hasSelectedPack(projectSensorsManifest);
    let resolvedSource: ReturnType<typeof resolveSensorSource> | undefined;
    if (parsed.kind === 'v2' || (parsed.kind === 'v3' && projectSensorsManifest && hasSelectedPack(projectSensorsManifest))) {
        try { resolvedSource = resolveSensorSource(parsed as Parameters<typeof resolveSensorSource>[0], { registries: listRegistries() }); }
        catch { return { sensors: [], overall: 'not_certified', ...authority, mode: 'invalid', reason: 'sensor-source-invalid', remedy: 'repair-or-run-awm-update' }; }
        if (resolvedSource.kind === 'source-unavailable' || resolvedSource.kind === 'source-ambiguous') {
            return { sensors: [], overall: 'not_certified', ...authority, mode: resolvedSource.kind, reason: resolvedSource.reason, remedy: resolvedSource.remedy, source: { kind: resolvedSource.kind, candidates: resolvedSource.kind === 'source-ambiguous' ? resolvedSource.candidates : undefined } };
        }
    }

    const baseline = opts.ignoreBaseline ? null : readBaseline(manifestDir);
    const changed = opts.changed ? changedFiles(manifestDir, opts.base ?? 'HEAD') : null;
    const changedDeleted = opts.changed ? changedDeletedFiles(manifestDir, opts.base ?? 'HEAD') : null;
    // Legacy commands pass changed filenames through a shell; preserve the native
    // Windows safety fallback. Structured v2 argv never crosses that shell layer.
    if (parsed.kind === 'legacy' && changed && !changed.error) {
        const scopeError = changedScopeError(changed);
        if (scopeError) changed.error = scopeError;
    }
    // Monorepo support: a v2 manifest may declare packageRoot so detection and
    // execution both happen against the real package (e.g. "cli"), while the
    // manifest itself stays discoverable at the repo root via findManifestDir.
    // Legacy manifests never carry this field — manifestDir is always correct
    // for them, unchanged.
    const projectCwd = configured.packageRoot;
    const live = parsed.kind !== 'legacy' && resolvedSource && 'source' in resolvedSource
        ? await resolveLiveFromSource(projectCwd, resolvedSource.source, projectSensorsManifest && 'packSelection' in projectSensorsManifest ? projectSensorsManifest.packSelection : undefined)
        : null;
    const drift = parsed.kind === 'legacy' ? detectPackDrift(manifestDir, parsed.pack) : undefined;
    const requestedScope = opts.changed ? 'changed' as const : 'full' as const;
    const prepared: PreparedSlot[] = [];
    // Lazily resolve slice file scope only when a selected sensor will execute sliceCommand.
    let sliceChanged: ReturnType<typeof changedFiles> | null = null;
    let sliceDeleted: ReturnType<typeof changedDeletedFiles> | null = null;
    const resolveSliceChanged = (): ReturnType<typeof changedFiles> => {
        if (sliceChanged) return sliceChanged;
        sliceChanged = changedFiles(manifestDir, opts.base as string);
        return sliceChanged;
    };
    const resolveSliceDeleted = (): ReturnType<typeof changedDeletedFiles> => {
        if (sliceDeleted) return sliceDeleted;
        sliceDeleted = changedDeletedFiles(manifestDir, opts.base as string);
        return sliceDeleted;
    };
    // Realpath so Windows git toplevel / Node path forms agree before containment checks.
    const gitRootRaw = resolveGitRoot(manifestDir) ?? manifestDir;
    let gitRoot = gitRootRaw;
    try {
        gitRoot = fs.realpathSync.native(path.resolve(gitRootRaw));
    } catch {
        try {
            gitRoot = fs.realpathSync(path.resolve(gitRootRaw));
        } catch {
            gitRoot = path.resolve(gitRootRaw);
        }
    }
    const packageRelativeDeleted = (raw: ReturnType<typeof changedDeletedFiles>): string[] => {
        if (raw.error) return [];
        return filterPathsInsidePackageRoot(raw.files, projectCwd, gitRoot).files;
    };
    const changedDeletedPkg = changedDeleted ? packageRelativeDeleted(changedDeleted) : [];

    const activeManifest = parsed.pack as unknown as SensorManifest;
    const sensorsMap = activeManifest.sensors ?? {};
    const packSelected = projectSensorsManifest !== null && hasSelectedPack(projectSensorsManifest);
    for (const [name, sensor] of Object.entries(sensorsMap)) {
        const entry = sensor as V3ManifestSensor | SensorManifest['sensors'][string];
        const projectEntry = parsed.kind !== 'legacy' && isProjectDeclaredSensor(entry as V3ManifestSensor)
            ? entry as ProjectDeclaredSensor
            : null;
        // RF-1.7: collision when the live pack defines this id. When pack is selected
        // but live cannot be resolved, fail closed — never run a project override that
        // might be colliding with an unresolved pack sensor name.
        const collidedWithPack = projectEntry !== null && (
            packSelected && live === null
                ? true
                : live?.pack.sensors[name] !== undefined
        );
        if (collidedWithPack) {
            invalidEntries.push({ name, reason: `project-sensor-name-collision: ${name}` });
            // RF-1.7: keep the pack sensor when live is available; otherwise skip.
            if (live === null || live.pack.sensors[name] === undefined) continue;
            // Fall through to pack-bound prepare using live.
        } else if (projectEntry !== null) {
            const fast = projectEntry.fast ?? false;
            if (!shouldRun(fast, opts)) continue;
            if (opts.slice && effectiveClosureOnly(projectEntry, undefined)) {
                const projectSlice = usableSliceCommand(undefined, projectEntry.sliceCommand);
                if (!projectSlice) {
                    prepared.push({ execution: sliceSkipExecution(name, requestedScope), declaresInputs: false });
                    continue;
                }
                if (typeof opts.base !== 'string' || opts.base.trim() === '') {
                    prepared.push({ execution: sliceMissingBaseExecution(name), declaresInputs: false });
                    continue;
                }
                const rawSlice = resolveSliceChanged();
                const rawDeleted = resolveSliceDeleted();
                const contained = rawSlice.error
                    ? { files: [] as string[], dropped: 0 }
                    : filterPathsInsidePackageRoot(rawSlice.files, projectCwd, gitRoot);
                const deletedPkg = packageRelativeDeleted(rawDeleted);
                const sliceScope = rawSlice.error
                    ? { files: [] as string[], error: rawSlice.error }
                    : { files: contained.files };
                const markers = [
                    ...(projectEntry.applicability?.allFiles ?? []),
                    ...(projectEntry.applicability?.anyFiles ?? []),
                ];
                const applicabilityPaths = markers.length > 0
                    ? discoverPresentMarkers(projectCwd, markers)
                    : undefined;
                const execution = prepareV2Sensor({
                    name,
                    sensor: projectEntry,
                    requestedScope: 'slice',
                    changed: sliceScope,
                    projectTimeout: projectEntry.timeout,
                    applicabilityPaths,
                    worktreeRoot: projectCwd,
                    deletedFiles: deletedPkg,
                });
                const withDropNote = contained.dropped > 0
                    ? {
                        ...execution,
                        scopeReason: [
                            execution.scopeReason,
                            `dropped ${contained.dropped} path(s) outside packageRoot`,
                        ].filter(Boolean).join('; '),
                    }
                    : execution;
                const disabled = projectEntry.enabled === false
                    ? { ...withDropNote, command: undefined, syntheticStatus: 'skipped' as const, syntheticReason: 'disabled' }
                    : withDropNote;
                prepared.push({ execution: disabled, declaresInputs: declaresInputs(projectEntry.inputs) });
                continue;
            }
            const markers = [
                ...(projectEntry.applicability?.allFiles ?? []),
                ...(projectEntry.applicability?.anyFiles ?? []),
            ];
            const applicabilityPaths = markers.length > 0
                ? discoverPresentMarkers(projectCwd, markers)
                : undefined;
            const execution = prepareV2Sensor({
                name,
                sensor: projectEntry,
                requestedScope,
                changed: changed ?? undefined,
                projectTimeout: projectEntry.timeout,
                applicabilityPaths,
                worktreeRoot: projectCwd,
                deletedFiles: changedDeletedPkg,
            });
            const disabled = projectEntry.enabled === false
                ? { ...execution, command: undefined, syntheticStatus: 'skipped' as const, syntheticReason: 'disabled' }
                : execution;
            prepared.push({ execution: disabled, declaresInputs: declaresInputs(projectEntry.inputs) });
            continue;
        }

        const liveSensor = parsed.kind !== 'legacy' ? live?.pack.sensors[name] : undefined;
        const liveState = parsed.kind !== 'legacy' ? live?.sensors[name] : undefined;
        let packBoundSensor: PackBoundManifestSensor | SensorManifest['sensors'][string] =
            entry as PackBoundManifestSensor | SensorManifest['sensors'][string];
        if (collidedWithPack && liveSensor) {
            // Always reconstruct from live — never leave packBoundSensor as the project entry.
            const fallbackVariant = liveSensor.variants[0];
            if (!fallbackVariant) continue;
            const variantId = liveState?.variantId ?? fallbackVariant.id;
            const variant = liveSensor.variants.find(candidate => candidate.id === variantId) ?? fallbackVariant;
            const packSyntheticCompatibility: CompatibilityEvidence = {
                state: 'compatible-unverified',
                reason: 'collision-pack-fallback',
                variantId,
                toolVersion: null,
                runtimeVersion: null,
                certifiedRange: null,
                evidence: [],
            };
            const reconstructed: PackBoundManifestSensor = {
                enabled: true,
                ...(liveSensor.fast !== undefined ? { fast: liveSensor.fast } : {}),
                ...(liveSensor.timeout !== undefined ? { timeout: liveSensor.timeout } : {}),
                variantId,
                command: variant.command as StructuredCommand,
                initializedCompatibility: liveState ?? packSyntheticCompatibility,
            };
            packBoundSensor = reconstructed;
        }
        const fast = parsed.kind !== 'legacy'
            ? (packBoundSensor as { fast?: boolean }).fast ?? liveSensor?.fast ?? false
            : (entry as { fast?: boolean }).fast ?? false;
        if (!shouldRun(fast, opts)) continue;

        const variantId = parsed.kind !== 'legacy' ? (packBoundSensor as PackBoundManifestSensor).variantId : undefined;
        const variant = parsed.kind !== 'legacy'
            ? (liveSensor?.variants.find((candidate) => candidate.id === variantId)
                ?? liveSensor?.variants.find((candidate) => candidate.id === liveState?.variantId))
            : undefined;

        if (opts.slice && effectiveClosureOnly(packBoundSensor as { closureOnly?: boolean }, liveSensor)) {
            const projectSliceOverride = (packBoundSensor as PackBoundManifestSensor).sliceCommand;
            if (!usableSliceCommand(variant, projectSliceOverride)) {
                prepared.push({ execution: sliceSkipExecution(name, requestedScope), declaresInputs: false });
                continue;
            }
            if (typeof opts.base !== 'string' || opts.base.trim() === '') {
                prepared.push({ execution: sliceMissingBaseExecution(name), declaresInputs: false });
                continue;
            }
            const rawSlice = resolveSliceChanged();
            const rawDeleted = resolveSliceDeleted();
            const contained = rawSlice.error
                ? { files: [] as string[], dropped: 0 }
                : filterPathsInsidePackageRoot(rawSlice.files, projectCwd, gitRoot);
            const deletedPkg = packageRelativeDeleted(rawDeleted);
            const sliceScope = rawSlice.error
                ? { files: [] as string[], error: rawSlice.error }
                : { files: contained.files };
            const execution = prepareV2Sensor({
                name,
                sensor: packBoundSensor as PackBoundManifestSensor,
                liveSensor,
                liveState,
                requestedScope: 'slice',
                changed: sliceScope,
                worktreeRoot: projectCwd,
                deletedFiles: deletedPkg,
            });
            const withDropNote = contained.dropped > 0
                ? {
                    ...execution,
                    scopeReason: [
                        execution.scopeReason,
                        `dropped ${contained.dropped} path(s) outside packageRoot`,
                    ].filter(Boolean).join('; '),
                }
                : execution;
            const ready = (packBoundSensor as { enabled?: boolean }).enabled === false
                ? { ...withDropNote, command: undefined, syntheticStatus: 'skipped' as const, syntheticReason: 'disabled' }
                : withDropNote;
            prepared.push({ execution: ready, declaresInputs: declaresInputs((packBoundSensor as PackBoundManifestSensor).inputs, variant) });
            continue;
        }

        const execution = parsed.kind !== 'legacy'
            ? prepareV2Sensor({
                name,
                sensor: packBoundSensor as PackBoundManifestSensor,
                liveSensor,
                liveState,
                requestedScope,
                changed: changed ?? undefined,
                worktreeRoot: projectCwd,
                deletedFiles: changedDeletedPkg,
            })
            : prepareLegacySensor({
                name,
                config: entry as SensorManifest['sensors'][string],
                requestedScope,
                changed: changed ?? undefined,
                worktreeRoot: projectCwd,
                deletedFiles: changedDeletedPkg,
            });
        const ready = (packBoundSensor as { enabled?: boolean }).enabled === false
            ? { ...execution, command: undefined, syntheticStatus: 'skipped' as const, syntheticReason: 'disabled' }
            : execution;

        prepared.push({
            execution: ready,
            declaresInputs: parsed.kind !== 'legacy' && declaresInputs((packBoundSensor as PackBoundManifestSensor).inputs, variant),
        });
    }

    const results = await pooled(
        prepared.map(slot => async () => runPreparedSlot(slot, projectCwd, baseline, opts.readOnly === true, started)),
        resolveConcurrency(activeManifest, prepared.length),
    );

    let overall = reduceVerdict(results);
    // Legacy commands retain operational compatibility but their shell-backed
    // contract cannot certify a green run.
    if (parsed.kind === 'legacy' && overall === 'pass') overall = 'not_certified';
    if (overall === 'skipped' && drift && drift.detection.pack !== 'generic') overall = 'not_certified';

    const output: RunOutput = {
        sensors: results,
        overall,
        ...authority,
        mode: 'project-sensors',
        reason: parsed.kind === 'legacy'
            ? 'legacy-v1'
            : onlyProject
                ? 'configured-v3'
                : resolvedSource?.kind === 'logical' ? 'configured-v3' : resolvedSource?.kind,
        ...(parsed.kind !== 'legacy' && resolvedSource && 'source' in resolvedSource
            ? { source: { kind: resolvedSource.kind, registry: resolvedSource.source.registry.name } } : {}),
        ...(invalidEntries.length > 0 ? { invalidEntries } : {}),
        ...(drift?.drift ? { packDrift: drift.drift } : {}),
        ...(changed ? { changedScope: { files: changed.files.length, ...(changed.error ? { error: changed.error } : {}) } } : {}),
    };
    if (readOnlyPolicy) {
        // Same policy instance: its memoized verdicts keep both passes consistent.
        const after = filesystemSnapshot(manifestDir, readOnlyPolicy);
        const readOnlyObservation = readOnlyPolicy.evidence();
        if (!after.ok || after.digest !== beforeReadOnly) {
            return { ...output, overall: 'not_certified', reason: 'read-only-mutation-detected', remedy: 'sensor execution changed the worktree; repair it before using this evidence for admission', readOnlyObservation };
        }
        return { ...output, readOnlyObservation };
    }
    return output;
}
