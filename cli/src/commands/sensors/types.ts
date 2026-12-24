/**
 * Kept structural so the legacy runtime contract does not import the v2
 * compatibility layer. `compatibility/types`.StructuredCommand is assignable to
 * this shape at the preparation boundary.
 */
export type PreparedStructuredCommand = {
    executable: string;
    resolution: 'node-modules-bin' | 'python-environment' | 'path';
    pythonEnvironmentRoot?: '.venv' | 'venv';
    args: string[];
    packageManager?: 'npm' | 'pnpm' | 'yarn' | 'bun';
    environment?: { ESLINT_USE_FLAT_CONFIG: 'true' | 'false' };
    fileInput?: { placeholder: '{files}'; extensions: string[] };
};

export type PreparedSensorExecution = {
    name: string;
    command?: { kind: 'legacy'; value: string } | { kind: 'structured'; value: PreparedStructuredCommand };
    formatter?: string;
    /**
     * Optional relative path (execution cwd) to a structured test-results artifact
     * for file-first interpretation of the `test` sensor (RF-1.2).
     */
    resultsFile?: string;
    timeoutMs: number;
    timeoutSource: 'project' | 'pack' | 'fallback';
    requestedScope: 'full' | 'changed' | 'slice';
    effectiveScope: 'full' | 'changed' | 'slice';
    scopeReason?: string;
    files?: number;
    syntheticStatus?: 'pass' | 'skipped' | 'inconclusive';
    syntheticReason?: string;
    /**
     * Whether the tool version this will run is the one the registry froze
     * (`certified`), one the pack declares operational but never froze
     * (`operational-unverified`), or a project-declared sensor outside pack
     * certification (`project-declared`). Provenance travels with the result;
     * it never gates overall reduction by itself.
     */
    certification?: 'certified' | 'operational-unverified' | 'project-declared';
};

export type SensorConfig = {
    cmd?: string;
    fast?: boolean;
    enabled?: boolean;
    timeout?: number;
    /**
     * Opt-in scoped variant used by `awm sensors run --changed`, with `{files}`
     * standing in for the changed file list (e.g. `eslint --format json {files}`).
     *
     * Opt-in, never inferred. Scoping is sound only where a finding is a property of
     * the file it lives in — eslint, semgrep. A whole-program checker (`tsc`) handed a
     * subset reports clean while the change breaks a caller it was never shown, which
     * is a false green. A sensor that omits this key keeps running its full `cmd`
     * under `--changed`: slower, but never wrong.
     */
    changedCmd?: string;
    /**
     * Extensions this sensor can actually be handed, e.g. `[".ts", ".tsx"]`. The
     * changed set is every file the tree touched — a README, a lockfile, a PNG — and
     * eslint given a `.md` does not skip it, it fails. Filtering is per sensor because
     * the same diff means different things to eslint and to semgrep. When the filter
     * empties the list, the sensor is skipped rather than run over the whole repo.
     * Absent → the sensor accepts whatever changed.
     */
    changedExtensions?: string[];
    /**
     * Which output-shape parser to use for this sensor's raw output (e.g. `tsc`,
     * `eslint-llm`, `mypy`, `ruff`, `shellcheck`, `semgrep`, `test`, `generic`) —
     * sourced from the pack's `pack.json`, since the tool behind a sensor slot varies
     * by pack (`lint` is eslint on js-ts, ruff on python, shellcheck on shell). Absent
     * on manifests written before this field existed, in which case dispatch falls back
     * to the sensor NAME (`typecheck`/`lint`/`security`/`test`/generic).
     */
    formatter?: string;
};

export type SensorManifest = {
    pack: string;
    sensors: Record<string, SensorConfig>;
    /** How many sensors may run at once. Defaults to a core-count-derived cap. */
    concurrency?: number;
};

export type SensorError = {
    file?: string;
    line?: number;
    column?: number;
    message: string;
    rule?: string;
};

/** Bounded execution facts attached to every prepared sensor result. */
export type ExecutionEvidence = {
    timeoutMs: number;
    timeoutSource: 'project' | 'pack' | 'fallback';
    elapsedMs: number;
    requestedScope: 'full' | 'changed' | 'slice';
    effectiveScope: 'full' | 'changed' | 'slice';
    files?: number;
    scopeReason?: string;
};

export type SensorFailureKind = 'findings' | 'missing-binary' | 'exit-code';

export type SensorCacheProvenance = {
    originCommit?: string;
    originDirty?: boolean;
    inputDigest: string;
    sensorFingerprint: string;
};

/** Measurement attached when a sensor had authored `inputs` (receipt schema 2 / RF-4.3). */
export type SensorMeasurement = {
    inputs: string[];
    /**
     * Repo-root-relative package root at certification (`''` for repository root).
     * Required so late-path validate can rematch `inputs` globs against new files (RF-4.5).
     */
    packageRootRel: string;
    inputDigest: string;
    sensorFingerprint: string;
    /** Repo-root POSIX paths hashed into `inputDigest` (inputs matches ∪ cache always-measured). */
    measuredPaths: string[];
    /** Some input content was not covered: the measurement is kept, no guarantee is derived from it (CAC-01). */
    unobserved?: true;
    /**
     * Validate always-measured paths for this sensor (RF-2.12 validate set), including
     * baseline.json. Merged into the receipt's `alwaysMeasuredPaths`.
     */
    alwaysMeasuredPaths?: string[];
};

export type SensorResult = {
    name: string;
    /**
     * The boundary is not "did it run?" but "do I know what happened?".
     *
     * `pass`         — ran, no findings.
     * `fail`         — a defined, attributable, actionable problem: findings in
     *                  the code, an absent binary (you know exactly what to
     *                  install), or an exit-code sensor that exited non-zero.
     * `inconclusive` — it was attempted and the outcome is unknown: timeout,
     *                  truncated output, uninterpretable exit code, no `cmd`
     *                  configured. Never green — it degrades `overall` to
     *                  `not_certified`, because the gate certified nothing.
     * `skipped`      — does not apply, by deliberate operator choice
     *                  (`enabled: false`). Informational: on its own it does
     *                  not degrade the verdict.
     *
     * Keeping these last two apart is the point: one value meaning both
     * "not applicable" and "broken" is how an absent check reads as a clean one
     * (CONSTITUTION.md, "Implementación").
     */
    status: 'pass' | 'fail' | 'inconclusive' | 'skipped';
    errors: SensorError[];
    /**
     * Distinguishes fail modes for cache policy (RF-2.4). Present only when
     * `status === 'fail'`.
     */
    failureKind?: SensorFailureKind;
    /** Set when this status came from the fingerprint result cache (RF-2.2/2.8). */
    cached?: true;
    cacheProvenance?: SensorCacheProvenance;
    /** Present when the sensor had authored inputs at run time (RF-4.3). */
    measurement?: SensorMeasurement;
    /** Set when the inputs could not be measured for a reason the operator can act on. */
    cacheDiagnostic?: string;
    skipReason?: string;
    /**
     * Which tool version produced this verdict: the registry's frozen one
     * (`certified`), one inside the pack's operational range whose exact
     * version the registry never froze (`operational-unverified`), or a
     * project-declared sensor (`project-declared`). The verdict itself is the
     * sensor's real output either way — this says how much the registry
     * vouches for the version that produced it.
     */
    certification?: 'certified' | 'operational-unverified' | 'project-declared';
    /**
     * The run was cut short (timeout, output cap) but the partial output still
     * yielded findings. The findings listed are real; their *absence* proves
     * nothing, so this can never accompany a `pass`. Holds the reason, so the
     * caller can tell "clean" from "clean as far as we got".
     */
    incomplete?: string;
    /**
     * Set when this sensor ran against a partial file scope rather than the whole
     * tree. `changed` is `--changed`; `slice` is `--slice` with `sliceCommand`.
     * A `pass` here means "clean over that scoped set", which is a weaker claim
     * than an unscoped `pass`, and the reader must be able to tell them apart
     * without knowing which flags were used.
     */
    scope?: 'changed' | 'slice';
    /** New findings (not in baseline). Present only when a baseline is applied. */
    newCount?: number;
    /** Findings suppressed by the baseline. Present only when a baseline is applied. */
    baselineCount?: number;
    /** Execution configuration and observed duration, when this result was prepared. */
    execution?: ExecutionEvidence;
};

/** A directory that matched an exclusion rule but stayed observed, and why. */
export type ReadOnlyCandidateRejection = { path: string; reason: 'not-ignored' | 'contains-tracked' | 'git-unavailable' };

/** What a read-only (admission) snapshot skipped and what it observed anyway. */
export type ReadOnlyObservation = { defaults: boolean; excluded: string[]; rejected: ReadOnlyCandidateRejection[] };

export type RunOutput = {
    sensors: SensorResult[];
    overall: 'pass' | 'fail' | 'skipped' | 'not_certified';
    /**
     * Schema-invalid sensor entries skipped at prepare time (soft isolation).
     * Present when at least one entry failed validation or collided with a pack id.
     */
    invalidEntries?: Array<{ name: string; reason: string }>;
    /**
     * Set when the committed manifest still sits on the `generic` fallback while the
     * tree has real stack indicators — the gate ran, but against almost nothing.
     * Advisory and non-mutating by design: `awm sensors run` reports the drift and
     * runs the manifest as committed; adopting the real pack is `awm sensors init`.
     */
    packDrift?: { manifest: string; detected: string; remedy: string };
    /**
     * Present only on a `--changed` run. `files` is how many changed files were in
     * scope; `error` explains why the scope could not be resolved, in which case every
     * sensor fell back to its full command. Emitted so a scoped run is never read as a
     * full one just because it happened to come back green.
     */
    changedScope?: { files: number; error?: string };
    /**
     * Present on read-only (admission) runs: the directories the tree snapshot
     * skipped (git-ignored, no tracked file) and the matching ones it observed anyway.
     */
    readOnlyObservation?: ReadOnlyObservation;
} & Partial<SensorAuthority>;

export type SensorCheck = {
    ok: boolean;
    detail: string;
    /** Present for project-declared sensors; never `certified`. */
    certification?: 'project-declared';
};

/**
 * Non-blocking status notes. `uncacheable-inputs` is RF-3.4; `test-baseline-refresh`
 * is RF-3.1. Neither feeds `overall`.
 */
export type SensorStatusWarning = {
    sensor: string;
    detail: string;
    kind?: 'uncacheable-inputs' | 'test-baseline-refresh';
};

export type SensorAuthority = {
    mode: 'project-sensors' | 'legacy-v1' | 'native-gate' | 'opt-out' | 'missing' | 'invalid' | 'source-unavailable' | 'source-ambiguous';
    reason: string;
    projectRoot: string;
    manifestPath: string;
    remedy?: string;
    packageRoot?: string;
    source?: { kind: 'logical' | 'legacy-bound' | 'legacy-rebound' | 'source-unavailable' | 'source-ambiguous'; registry?: string; candidates?: string[] };
    candidates?: string[];
    declarationReason?: string;
};

export type SensorStatusResult = {
    /**
     * Static readiness only: manifest and declared local prerequisites are present.
     * This command never executes a project sensor, so READY is not a health or
     * certification claim; use `awm sensors run` for an empirical verdict.
     */
    overall: 'READY' | 'DEGRADED' | 'NOT_CONFIGURED';
    pack: string | null;
    checks: Record<string, SensorCheck>;
    /**
     * Pack sensors that apply to this project but have no manifest entry, with the
     * live reason they could not be initialized. Present only when non-empty.
     *
     * `checks` covers what the manifest declares; without this, a sensor the pack
     * applies and the project cannot run is simply absent, and indistinguishable
     * from one the pack never applied. It deliberately does NOT feed `overall`:
     * whether an uninitialized applicable sensor should degrade the verdict is a
     * gate-policy decision, not a reporting one. See #172.
     */
    uninitialized?: Record<string, { state: string; reason: string }>;
    /**
     * Enabled configured sensors that lack effective `inputs` and therefore are not
     * cacheable (RF-3.4). Present only when non-empty. Does not feed `overall`.
     */
    warnings?: SensorStatusWarning[];
} & Partial<SensorAuthority>;
