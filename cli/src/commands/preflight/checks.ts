import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { computeSensorStatus } from '../sensors/status';
import { detectStack } from '../sensors/detection';
import { SensorManifest, SensorStatusResult } from '../sensors/types';
import { readBaseline } from '../sensors/baseline';
import { runSensors } from '../sensors/run';
import { resolveOnPath } from '../../core/paths';
import { resolveProjectContextSchema } from '../../core/registries';
import { inspectContextKernel } from '../../core/context-kernel/inspect';
import { verifyMinCliVersions } from '../../core/registries';
import { checkCurrentness } from '../../core/currentness/check';
import { verifyObservedEntry, type EntryVerdict } from '../../core/currentness/entry';
import { isAgentTarget } from '../../providers';
import type { CurrentnessReport } from '../../core/currentness/types';
import { readEffectivePolicy } from '../../core/model-policy/store';
import { routingSetupGuidance } from '../../core/model-policy/setup-readiness';
import { evaluateAwmGitignorePolicy } from '../../core/awm-gitignore';
import { programPath } from '../../core/program-path';

/**
 * Preflight: can this project be gated at all?
 *
 * Every quality phase downstream consumes `awm sensors run` — the implementer, the
 * reviewers, post-qa. None of them verify the sensors can actually RUN. The capability
 * to check that already existed (`computeSensorStatus` resolves binaries, catches an
 * `npx` that would fetch a remote package, validates referenced config files); nothing
 * in the flow ever called it.
 *
 * The consequence is a discovery point at the worst possible moment. Although `awm
 * sensors run` now exits nonzero for every non-pass verdict, a static readiness check
 * cannot prove that the project's real commands complete. The empirical option below
 * makes that missing evidence a mechanical preflight failure rather than a prose
 * defence over a mechanical problem.
 *
 * So this answers one question, mechanically, before any of that matters — and it is
 * deliberately agnostic to stack, language and tooling. It never asks "is eslint
 * configured"; it asks "can the sensors THIS repo declares actually run".
 */

export type PreflightCheck = {
    id: 'context' | 'context-kernel' | 'manifest' | 'tools' | 'pack' | 'host' | 'sensors-baseline' | 'sensors-inputs' | 'sensors-execution' | 'compatibility' | 'currentness' | 'routing-setup' | 'awm-gitignore' | 'entry';
    ok: boolean;
    /** Informational warning: rendered prominently, but does not degrade the harness. */
    advisory?: boolean;
    detail: string;
    /** What the operator should do. Absent when `ok`. */
    remedy?: string;
};

export type PreflightReport = {
    /**
     * `ready`          — every check passed; safe to hand off to an unattended run.
     * `degraded`       — configured, but something it declares cannot run. The gate
     *                    would report on a harness that is partly decorative.
     * `not_configured` — no sensor manifest at all. Nothing was ever set up.
     *
     * `degraded` and `not_configured` are kept apart on purpose. One means "you set this
     * up and it broke"; the other means "you never set it up". Collapsing them is how an
     * absent check reads as a passing one.
     */
    status: 'ready' | 'degraded' | 'not_configured' | 'native_gate' | 'ungated';
    mode?: NonNullable<SensorStatusResult['mode']>;
    reason?: string;
    projectRoot?: string;
    manifestPath?: string;
    remedy?: string;
    checks: PreflightCheck[];
    /** Present only for the explicit authoritative, remote currentness gate. */
    currentness?: CurrentnessReport;
    /** Whether this session's instructions are the current ones. `preflight` always sets it:
     *  outside an agent session it is `unverified`. Optional only for hand-built reports. */
    entry?: EntryVerdict;
};

export type PreflightOptions = {
    /** Run the full sensor gate and require its empirical verdict to be `pass`. */
    verifySensors?: boolean;
    /** Query authoritative npm/Git sources; default preflight remains fully local. */
    requireCurrent?: boolean;
    /** Host whose session is checked; defaults to claude-code inside a Claude Code session. */
    provider?: string;
};

const MANIFEST = path.join('.awm', 'sensors.json');

function checkRoutingSetup(cwd: string): PreflightCheck[] {
    const guidance = routingSetupGuidance(readEffectivePolicy(cwd));
    if (guidance.length === 0) return [];
    const invalid = guidance.find(item => item.state === 'policy-invalid');
    if (invalid?.state === 'policy-invalid') return [{ id: 'routing-setup', ok: false, advisory: true, detail: 'approved routing policy is invalid', remedy: 'repair the model policy before using routed subagents' }];
    const targets = guidance.filter((item): item is Extract<typeof item, { state: 'needs-evidence' }> => item.state === 'needs-evidence');
    if (targets.length === 0) return [{ id: 'routing-setup', ok: true, advisory: true,
        detail: 'sealed routing selections are covered locally; doctor/preflight do not verify current runtime/account/config scope (checked at routed dispatch)' }];
    return [{ id: 'routing-setup', ok: false, advisory: true,
        detail: `routing machine evidence needs a native check for ${targets.map(item => `${item.target}/${item.runtimeKind}`).join(', ')}`,
        remedy: targets[0].command }];
}

/**
 * The agent needs project context delivered every session. A repo with neither file
 * hands every agent — and every teammate's agent — a blank slate.
 */
function checkContext(cwd: string): PreflightCheck {
    const present = ['AGENTS.md', 'CLAUDE.md', 'CONSTITUTION.md']
        .filter(f => fs.existsSync(path.join(cwd, f)));
    if (present.length === 0) {
        return {
            id: 'context',
            ok: false,
            detail: 'no AGENTS.md, CLAUDE.md or CONSTITUTION.md',
            remedy: 'run the project-context-init skill (AGENTS.md) or project-constitution (CONSTITUTION.md)',
        };
    }
    return { id: 'context', ok: true, detail: present.join(', ') };
}

function checkContextKernel(cwd: string): PreflightCheck | null {
    let resolution: ReturnType<typeof resolveProjectContextSchema>;
    try {
        resolution = resolveProjectContextSchema();
    } catch {
        return {
            id: 'context-kernel', ok: false, advisory: false,
            detail: 'configured registry inventory could not be read',
            remedy: 'Repair the local registry inventory and rerun preflight.',
        };
    }
    if (resolution.diagnostics.length > 0) {
        return {
            id: 'context-kernel',
            ok: false,
            advisory: false,
            detail: `Context Kernel registry declaration is invalid: ${resolution.diagnostics.join('; ')}`,
            remedy: 'repair the registry manifest or use the safe full-context project files until the registry is valid',
        };
    }
    if (!resolution.declaration) return null;

    const inspection = inspectContextKernel(cwd);
    if (inspection.state === 'legacy') {
        return {
            id: 'context-kernel',
            ok: false,
            advisory: true,
            detail: 'legacy full context — Context Kernel v1 migration available',
            remedy: inspection.remedy,
        };
    }
    if (inspection.state === 'valid') {
        return {
            id: 'context-kernel',
            ok: true,
            detail: `Context Kernel v${inspection.schema} valid (${inspection.fixedBytes} fixed bytes)`,
        };
    }
    return {
        id: 'context-kernel',
        ok: false,
        advisory: false,
        detail: inspection.detail,
        remedy: inspection.remedy,
    };
}

/**
 * Static entry control shared by direct and orchestrated entries (ENT-02). Evidence that the
 * session is stale blocks; a host that cannot be verified only warns and is never accredited.
 */
function checkEntry(entry: EntryVerdict): PreflightCheck {
    if (entry.accepted) return { id: 'entry', ok: true, detail: entry.detail };
    return {
        id: 'entry', ok: false, advisory: !entry.reloadRequired,
        detail: entry.reloadRequired ? entry.detail : `session entry not verified: ${entry.detail}`,
        remedy: entry.remedy,
    };
}

/** Preflight's read-model of sensor authority. `pack` may be null for only-project. */
type ManifestView = { pack: string | null; sensors: SensorManifest['sensors'] };

function isDisabledCheckDetail(detail: string): boolean {
    return detail === 'disabled' || detail.startsWith('disabled ');
}

function manifestView(status: SensorStatusResult): ManifestView | null {
    // Only-project READY has pack null but non-empty checks — still a valid view (RF-2.8).
    // Do not invent a fake pack id; keep pack null and surface sensors from status.checks.
    if (status.mode !== 'project-sensors' && status.mode !== 'legacy-v1') return null;
    const sensors = Object.fromEntries(Object.entries(status.checks).map(([name, check]) => [name, {
        enabled: !isDisabledCheckDetail(check.detail),
    }]));
    return { pack: status.pack ?? null, sensors };
}

/**
 * Total sensor entries and how many are enabled (`enabled !== false`, so a missing
 * `enabled` field defaults to counted-as-enabled). Shared by `checkManifest` and
 * `checkSensorsBaseline` — they were previously two copies of the identical
 * predicate, which post-implementation-qa flagged: a hardening applied to one (e.g.
 * guarding a malformed sensor entry) would silently NOT apply to the other unless
 * someone remembered to edit both. One function, two callers, one place to harden.
 */
function countEnabledSensors(manifest: ManifestView | SensorManifest): { total: number; enabled: number } {
    const entries = Object.values(manifest.sensors ?? {});
    return { total: entries.length, enabled: entries.filter(s => s.enabled !== false).length };
}

/**
 * A repo may legitimately have no sensors — but it has to SAY so, in a committed file.
 *
 * That is why opting out requires a manifest with its sensors disabled rather than
 * simply having no manifest. "We decided not to gate this repo" and "nobody ever ran
 * `awm sensors init`" look identical from the outside, and on a team the second one is
 * the common case. Requiring the manifest turns the decision into a reviewable diff.
 */
function checkManifest(status: SensorStatusResult): PreflightCheck {
    if (status.mode === 'missing') {
        return {
            id: 'manifest',
            ok: false,
            detail: 'no .awm/sensors.json',
            remedy: 'run `awm sensors init` (to opt out deliberately, init and set every sensor '
                + '`"enabled": false` — an unconfigured repo and a deliberate opt-out must not look alike)',
        };
    }
    if (status.mode === 'invalid') {
        if (status.reason === 'schema-unsupported') {
            return {
                id: 'manifest',
                ok: false,
                detail: '.awm/sensors.json uses an unsupported schema',
                remedy: 'fix or regenerate it with `awm sensors init`',
            };
        }
        // JSON.parse succeeded but schema/entry validation failed (RF-4.1/4.2).
        // Never claim "not valid JSON"; name the sensor/field from status.reason.
        if (typeof status.reason === 'string' && (status.reason.startsWith('schema-invalid') || status.reason.includes('Invalid sensor manifest'))) {
            const detail = status.reason.startsWith('schema-invalid:')
                ? status.reason.slice('schema-invalid:'.length).trim()
                : status.reason;
            // RF-3.3: project schema invalidity must not lead with `awm sensors init`.
            return {
                id: 'manifest',
                ok: false,
                detail,
                remedy: 'repair the invalid sensor entry in .awm/sensors.json',
            };
        }
        return {
            id: 'manifest',
            ok: false,
            detail: '.awm/sensors.json is not valid JSON',
            remedy: 'fix or regenerate it with `awm sensors init`',
        };
    }
    if (status.mode === 'native-gate') return { id: 'manifest', ok: true, detail: 'native CI quality authority declared', remedy: 'verify the native CI gate before accepting this run' };
    if (status.mode === 'opt-out') return { id: 'manifest', ok: true, detail: 'local quality gate deliberately disabled', remedy: 'remove the opt-out declaration or provide a quality gate' };
    if (status.mode === 'source-unavailable' || status.mode === 'source-ambiguous') {
        return { id: 'manifest', ok: false, detail: `sensor source ${status.mode}: ${status.reason}`, remedy: status.remedy };
    }
    const manifest = manifestView(status);
    if (!manifest) return { id: 'manifest', ok: false, detail: 'sensor authority is unavailable', remedy: 'repair or regenerate the sensor manifest' };
    const { total, enabled } = countEnabledSensors(manifest);
    // total === 0 is NOT an opt-out: a deliberate opt-out lists every known sensor NAME
    // explicitly with `enabled: false` (total > 0, enabled === 0). Zero entries means
    // nothing was ever configured — most commonly because the registry had no pack.json
    // for the detected stack, so `awm sensors init` built an honest, empty manifest
    // rather than inventing defaults. That must not read as "all sensors disabled".
    if (total === 0) {
        if (manifest.pack === null) {
            return {
                id: 'manifest',
                ok: false,
                detail: 'only-project manifest has no sensors',
                remedy: 'add source:"project" sensor entries to .awm/sensors.json, or declare a pack',
            };
        }
        return {
            id: 'manifest',
            ok: false,
            detail: `pack '${manifest.pack}' has no sensors — the registry has no pack.json for it`,
            remedy: `registry has no pack for '${manifest.pack}': run \`awm update\` or add a registry that has it`,
        };
    }
    // An applicable sensor the project cannot initialize is a real gap, so it is
    // named here rather than left as an absence. It does not flip `ok`: whether an
    // uninitialized sensor should block a handoff is a gate-policy decision, and
    // flipping it would restore the dead end #172 is about — a project whose only
    // gap is one missing tool could then configure sensors and still never pass.
    const uninitialized = Object.keys(status.uninitialized ?? {});
    const gap = uninitialized.length === 0 ? '' : `; ${uninitialized.length} applicable sensor(s) not initialized: ${uninitialized.join(', ')}`;
    const summary = manifest.pack === null
        ? (enabled === 0
            ? `only-project, all ${total} sensors disabled (deliberate opt-out)`
            : `only-project, ${enabled}/${total} project-declared sensors enabled`)
        : (enabled === 0
            ? `pack ${manifest.pack}, all ${total} sensors disabled (deliberate opt-out)`
            : `pack ${manifest.pack}, ${enabled}/${total} sensors enabled`);
    return { id: 'manifest', ok: true, detail: summary + gap };
}

/** Every enabled sensor's command must resolve. This is the check nothing was calling. */
async function checkTools(cwd: string, status: SensorStatusResult): Promise<PreflightCheck> {
    if (status.overall === 'NOT_CONFIGURED') {
        return { id: 'tools', ok: false, detail: 'no manifest to check', remedy: 'run `awm sensors init`' };
    }
    // A manifest with zero sensor entries (honest-degraded — no pack.json reachable in
    // the registry for this stack) makes `Object.entries({}).filter(...)` vacuously
    // empty, which used to read as "0 broken out of 0" — a clean pass for a manifest
    // that checks nothing at all. Mirrors the same zero-sensors signal `checkManifest`
    // already guards against; this defends the invariant independently rather than
    // relying solely on `checkManifest`'s gate to catch this exact manifest shape.
    if (Object.keys(status.checks).length === 0) {
        const packId = typeof status.pack === 'string' && status.pack.length > 0 ? status.pack : null;
        return {
            id: 'tools',
            ok: false,
            detail: 'no sensors configured to check (0 sensor entries in the manifest)',
            remedy: packId === null
                ? 'add source:"project" sensor entries to .awm/sensors.json, or declare a pack'
                : `registry has no pack for '${packId}': run \`awm update\` or add a registry that has it`,
        };
    }
    const broken = Object.entries(status.checks).filter(([, c]) => !c.ok);
    if (broken.length > 0) {
        return {
            id: 'tools',
            ok: false,
            detail: broken.map(([name, c]) => `${name}: ${c.detail}`).join('; '),
            remedy: 'install the missing tools/configs, or disable those sensors deliberately',
        };
    }
    return { id: 'tools', ok: true, detail: `${Object.keys(status.checks).length} sensor(s) runnable` };
}

/**
 * A manifest pinned to `generic` on a tree that clearly has a stack means the real
 * sensors for that stack are simply absent — the gate runs, reports green, and has
 * checked almost nothing. Nothing heals this on its own: `awm sensors run` reports the
 * same drift (`packDrift`) but never rewrites the manifest, so this is the blocking
 * surface, and `awm sensors init` is the only thing that adopts the real pack.
 */
function checkPack(cwd: string, status: SensorStatusResult): PreflightCheck {
    const manifest = manifestView(status);
    if (!manifest) return { id: 'pack', ok: true, detail: 'skipped (no manifest)' };
    if (manifest.pack === null) {
        return { id: 'pack', ok: true, detail: 'no pack (project-declared sensors only)' };
    }
    const detection = detectStack(cwd);
    if (manifest.pack === 'generic' && detection.pack !== 'generic') {
        return {
            id: 'pack',
            ok: false,
            detail: `manifest on 'generic' but the tree looks like '${detection.pack}' (${detection.indicators.join(', ')})`,
            remedy: 'run `awm sensors init` to pick up the real pack for this stack',
        };
    }
    return { id: 'pack', ok: true, detail: `${manifest.pack} matches the detected stack` };
}

/**
 * Advisory only — `ok` is ALWAYS `true`, same contract as `checkHost` below. A team
 * adopting AWM on a legacy repo starts with pre-existing sensor findings; the ratchet
 * (`awm sensors baseline`, `.awm/sensors.baseline.json`) exists precisely to snapshot
 * those as accepted debt so the gate only fails on genuinely NEW findings. But nothing
 * today surfaces that the mechanism exists — the team discovers it only after hitting a
 * wall of red findings and going looking. This nudges them toward it before that
 * happens. It never blocks preflight: a repo can legitimately have zero debt to
 * snapshot (sensors enabled from day one), and "no baseline yet" is not itself a
 * failure — only the operator's lack of awareness that baselining is an option is the
 * problem this addresses.
 *
 * Only called when a manifest exists (see the conditional spread in `preflight()`) —
 * there is nothing to baseline without sensors configured in the first place, so this
 * mirrors how `checkTools`/`checkPack` are skipped entirely rather than reported on a
 * repo that was never set up.
 *
 * Also requires at least one ENABLED sensor, via the same `countEnabledSensors` helper
 * `checkManifest` uses — a deliberate opt-out (every sensor `enabled: false`) or an
 * unparseable/empty manifest has nothing to baseline either, and nudging "run `awm
 * sensors baseline`" there would be actively misleading rather than merely unnecessary.
 *
 * Presence is checked via `readBaseline` (same function `partition()` uses at gate time
 * to decide suppression), not a raw `fs.existsSync` — a baseline PATH that exists but
 * isn't a readable JSON file (e.g. a stray directory at that path) is treated by the
 * real gate as "no baseline, nothing suppressed"; `existsSync` alone would have reported
 * "baseline present" for that same case, reassuring the operator that debt is being
 * suppressed when it silently is not.
 */
function checkSensorsBaseline(cwd: string, status: SensorStatusResult): PreflightCheck {
    const manifest = manifestView(status);
    const enabled = manifest ? countEnabledSensors(manifest).enabled : 0;
    if (enabled === 0) {
        return { id: 'sensors-baseline', ok: true, detail: 'no enabled sensors — nothing to baseline' };
    }
    if (readBaseline(cwd) !== null) {
        return { id: 'sensors-baseline', ok: true, detail: 'baseline present' };
    }
    return {
        id: 'sensors-baseline',
        ok: true,
        detail: 'sensors configured, no baseline yet — awm sensors baseline',
        remedy: 'run `awm sensors baseline` to snapshot pre-existing findings as accepted debt, '
            + 'so the gate only chases new problems',
    };
}

/**
 * RF-3.4 — advisory only: enabled sensors without effective `inputs` are not cacheable.
 * Sourced from `computeSensorStatus().warnings` so status and preflight stay aligned.
 * Omitted when there is nothing to warn about (including opt-out / native-gate).
 */
function checkSensorsInputs(status: SensorStatusResult): PreflightCheck | null {
    // RF-3.4 only — ignore RF-3.1 test-baseline-refresh advisories on the same channel.
    const warnings = (status.warnings ?? []).filter(
        entry => entry.kind === 'uncacheable-inputs' || (entry.kind === undefined && /not cacheable|no effective inputs/i.test(entry.detail)),
    );
    if (warnings.length === 0) return null;
    const names = warnings.map(entry => entry.sensor).join(', ');
    return {
        id: 'sensors-inputs',
        ok: false,
        advisory: true,
        detail: `${names} lack effective inputs and are not cacheable`,
        remedy: 'declare inputs on those sensors (project override or pack variant) so results can be reused',
    };
}

/**
 * Empirical diagnostics intentionally name only stable execution facts. Sensor output
 * can include source, environment values, or tool-specific unbounded text; preflight
 * is a phase gate, not a log transport, so none of that crosses this boundary.
 */
function executionReason(sensor: Awaited<ReturnType<typeof runSensors>>['sensors'][number]): string {
    const reason = sensor.skipReason ?? sensor.incomplete ?? '';
    if (/^timeout after \d+ms/.test(reason)) return 'timeout';
    if (/^output exceeded \d+ bytes/.test(reason)) return 'output limit exceeded';
    const exit = /^exit (\d+):/.exec(reason);
    if (exit) return `exit ${exit[1]} without parseable findings`;
    if (sensor.status === 'fail') return 'reported findings or an actionable execution failure';
    if (sensor.status === 'skipped') return 'not applicable to this execution';
    return 'execution did not establish a conclusive result';
}

function renderExecutionFailure(output: Awaited<ReturnType<typeof runSensors>>): string {
    const failed = output.sensors.filter(sensor => sensor.status !== 'pass');
    if (failed.length === 0) return `sensor verdict was ${output.overall}; no sensor established an empirical pass`;
    return failed.map(sensor => {
        const evidence = sensor.execution;
        if (!evidence) return `${sensor.name} (${sensor.status}): no bounded execution evidence; ${executionReason(sensor)}`;
        return `${sensor.name} (${sensor.status}): timeout ${evidence.timeoutMs}ms (${evidence.timeoutSource}), `
            + `elapsed ${evidence.elapsedMs}ms; ${executionReason(sensor)}`;
    }).join('; ');
}

function executionRemedy(output: Awaited<ReturnType<typeof runSensors>>): string {
    if (output.sensors.every(sensor => sensor.status === 'pass')) {
        return 'configure at least one runnable sensor with `awm sensors init`, then rerun `awm preflight --verify-sensors`';
    }
    return 'diagnose the named sensor; if a healthy progressing run needs longer, set a finite sensor timeout and rerun `awm preflight --verify-sensors`';
}

/** Run the full read-only sensor gate and reject every verdict except `pass`. */
export async function checkSensorExecution(cwd: string): Promise<PreflightCheck> {
    try {
        const output = await runSensors({ cwd, all: true });
        if (output.overall === 'pass') {
            const invalid = output.invalidEntries ?? [];
            if (invalid.length > 0) {
                return {
                    id: 'sensors-execution',
                    ok: false,
                    detail: `sensors passed but ${invalid.length} invalidEntries remain: ${invalid.map(entry => `${entry.name} (${entry.reason})`).join('; ')}`,
                    remedy: 'repair the invalid sensor entries in .awm/sensors.json, then rerun `awm preflight --verify-sensors`',
                };
            }
            return { id: 'sensors-execution', ok: true, detail: 'all selected sensors completed with pass' };
        }
        return {
            id: 'sensors-execution',
            ok: false,
            detail: renderExecutionFailure(output),
            remedy: executionRemedy(output),
        };
    } catch {
        // Fail closed without relaying an arbitrary tool/configuration error to JSON.
        return {
            id: 'sensors-execution', ok: false,
            detail: 'sensor execution could not establish an empirical verdict',
            remedy: 'repair the sensor configuration, then rerun `awm preflight --verify-sensors`',
        };
    }
}

/**
 * Extract just the hostname portion of a git remote URL — never match against the
 * full URL string. A bare substring check against the whole remote (`remote.includes
 * ('gitlab')`) false-positives on an org/repo name that happens to contain the word,
 * e.g. `git@github.enterprise.internal:kodria/gitlab-migration-tool.git` is a GitHub
 * Enterprise remote, not GitLab — "gitlab" only appears in the repo name.
 *
 * Covers the two common remote URL shapes:
 *   HTTPS: `https://github.com/org/repo.git`      -> `github.com`
 *   SSH:   `git@github.com:org/repo.git`          -> `github.com`
 *
 * Scheme-prefixed remotes (`https://`, `ssh://`, ...) are parsed with the built-in
 * `URL` class rather than a hand-rolled regex — `.hostname` is spec-defined to exclude
 * both userinfo (`user:pass@`/`user@`) and `:port`, so a userinfo or password/token
 * that happens to contain "github"/"gitlab" (e.g. an SSH username `ssh://gitlab@host/`
 * or a CI credential-injection URL `https://x-access-token:$TOKEN@host/...`) can never
 * leak into the matched host, and IPv6 literals in brackets are also handled correctly.
 *
 * The SCP-style shorthand (`user@host:path`, no scheme — not a real URI, so `URL`
 * rejects it) falls back to a regex whose host-capture group excludes `@`, so a second
 * `@` in the remote (`user@host@evil:path`) can't smuggle a bogus "host" past the colon
 * check either — it simply fails to match and returns `undefined`.
 *
 * Returns `undefined` when neither shape matches, so callers fall through to the same
 * "unrecognized host" handling as any other unmatched URL.
 */
function extractHost(remote: string): string | undefined {
    try {
        return new URL(remote).hostname;
    } catch {
        // Not a valid URL — likely git's SCP-like shorthand (user@host:path, no scheme).
        // Node's URL class does not parse this form (it's not a real URI).
    }
    const scpMatch = remote.match(/^[^@\s]+@([^:\s@]+):/);
    return scpMatch?.[1];
}

/**
 * Advisory only — `ok` is ALWAYS `true` here, no matter what it finds. The
 * `finishing-a-development-branch`/`receiving-code-review` skills detect the git host
 * (GitHub vs GitLab) and shell out to `gh`/`glab` to open a PR/MR, degrading honestly
 * when neither is on PATH. This check tells the operator, in advance, whether that
 * downstream step will actually work — but plenty of legitimate workflows never create
 * a PR/MR at all (merge locally, keep the branch as-is), so gating the whole harness on
 * missing tooling here would be wrong. It is FYI, never a blocker.
 */
function checkAwmGitignore(cwd: string): PreflightCheck {
    const result = evaluateAwmGitignorePolicy(path.resolve(cwd));
    if (result.ok) return { id: 'awm-gitignore', ok: true, detail: result.detail };
    return { id: 'awm-gitignore', ok: false, detail: result.detail, remedy: result.remedy };
}

function checkHost(cwd: string): PreflightCheck {
    let remote: string;
    try {
        remote = execFileSync(programPath('git'), ['remote', 'get-url', 'origin'], {
            cwd,
            encoding: 'utf-8',
            stdio: ['ignore', 'pipe', 'ignore'], // no origin / not a repo prints to stderr — keep it off the operator's screen
        }).trim();
    } catch {
        // No `origin`, or not a git repo at all — nothing to advise on.
        return { id: 'host', ok: true, detail: 'no git remote detected — PR/MR automation not applicable' };
    }

    const host = extractHost(remote);

    if (host?.includes('github.com')) {
        return resolveOnPath('gh')
            ? { id: 'host', ok: true, detail: 'github detected, gh available' }
            : {
                id: 'host',
                ok: true,
                detail: 'github detected, gh not on PATH — PR creation will require manual steps',
                remedy: 'install the GitHub CLI (gh), or PR creation will need to be done manually',
            };
    }

    if (host?.includes('gitlab')) {
        return resolveOnPath('glab')
            ? { id: 'host', ok: true, detail: 'gitlab detected, glab available' }
            : {
                id: 'host',
                ok: true,
                detail: 'gitlab detected, glab not on PATH — MR creation will require manual steps',
                remedy: 'install the GitLab CLI (glab), or MR creation will need to be done manually',
            };
    }

    // Bitbucket, Azure DevOps, an internal git server, etc. — don't overclaim support.
    return { id: 'host', ok: true, detail: 'git host not recognized (github/gitlab) — PR/MR automation not applicable' };
}

function bounded(value: string, limit = 512): string {
    return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
}

function checkCompatibility(): PreflightCheck {
    let failures: ReturnType<typeof verifyMinCliVersions>;
    try {
        failures = verifyMinCliVersions();
    } catch {
        return {
            id: 'compatibility', ok: false,
            detail: 'configured registry inventory could not be read',
            remedy: 'Repair the local registry inventory and rerun strict preflight.',
        };
    }
    if (failures.length === 0) return { id: 'compatibility', ok: true, detail: 'all configured registry minCliVersion requirements are satisfied' };
    return {
        id: 'compatibility', ok: false,
        detail: bounded(failures.map(failure => `${failure.name} requires CLI >= ${failure.min}`).join('; ')),
        remedy: 'npm i -g agentic-workflow-manager@latest && rerun in a fresh process',
    };
}

function checkAuthoritativeCurrentness(report: CurrentnessReport): PreflightCheck {
    const failing = report.components.filter(component => component.status !== 'current');
    const components = report.components.map(component => bounded(
        `${component.component}: installed=${component.installed ?? 'unknown'} latest=${component.latest ?? 'unknown'} `
        + `channel=${component.channel} source=${component.source}${component.pin ? ` pin=${component.pin}` : ''} `
        + `checkedAt=${component.checkedAt} status=${component.status}`,
    ));
    return failing.length === 0
        ? { id: 'currentness', ok: true, detail: `Currentness: current. ${components.join('; ')}` }
        : {
            id: 'currentness', ok: false, detail: `Currentness: ${failing.map(component => component.status).join(', ')}. ${components.join('; ')}`,
            remedy: bounded(failing.map(component => component.remedy).join('; ')),
        };
}

export async function preflight(cwd: string = process.cwd(), opts: PreflightOptions = {}): Promise<PreflightReport & { entry: EntryVerdict }> {
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)
        || (opts.verifySensors !== undefined && typeof opts.verifySensors !== 'boolean')
        || (opts.requireCurrent !== undefined && typeof opts.requireCurrent !== 'boolean')) {
        throw new Error('preflight options must contain optional boolean verifySensors and requireCurrent');
    }
    if (opts.provider !== undefined && !isAgentTarget(opts.provider)) {
        throw new Error(`preflight provider is unknown: ${String(opts.provider)}`);
    }
    // Always reported, so no consumer can read a missing verdict as acceptance. The check line is
    // added only when a provider was named or an agent session is observable.
    const entry = verifyObservedEntry({ cwd, requested: opts.provider });
    const sensorStatus = await computeSensorStatus(cwd);
    const manifestExists = sensorStatus.mode !== 'missing';
    // RF-3.4: advisory inputs/cacheability warning (status.warnings is empty for
    // opt-out / native-gate / missing, so this stays quiet there).
    const sensorsInputs = checkSensorsInputs(sensorStatus);

    const contextKernel = checkContextKernel(cwd);
    const checks: PreflightCheck[] = [
        checkContext(cwd),
        ...(contextKernel ? [contextKernel] : []),
        ...(entry.provider === 'unknown' ? [] : [checkEntry(entry)]),
        checkManifest(sensorStatus),
        // Skipped when there is no manifest: reporting "tools broken" (or nudging toward
        // a baseline that has nothing to snapshot) on a repo that was never set up
        // buries the one thing the operator needs to read.
        ...(manifestExists && !['native-gate', 'opt-out', 'source-unavailable', 'source-ambiguous'].includes(sensorStatus.mode ?? '')
            ? [
                ...(sensorStatus.mode !== 'invalid' ? [await checkTools(cwd, sensorStatus), checkPack(cwd, sensorStatus)] : []),
                checkSensorsBaseline(cwd, sensorStatus),
            ] : []),
        ...(sensorsInputs ? [sensorsInputs] : []),
        // The empirical mode is intentionally opt-in: ordinary preflight remains a
        // quick static inspection and must not dispatch project software.
        ...(opts.verifySensors === true ? [await checkSensorExecution(cwd)] : []),
        // Strict mode is the only path that contacts authoritative npm/Git sources.
        ...(opts.requireCurrent === true ? [checkCompatibility()] : []),
        ...checkRoutingSetup(cwd),
        // Blocking .awm versioning policy (D-024 / #218).
        checkAwmGitignore(cwd),
        // Runs unconditionally — orthogonal to sensor configuration entirely, this is
        // about PR/MR tooling, not sensors.
        checkHost(cwd),
    ];

    const blockingFailure = (check: PreflightCheck): boolean => !check.ok && check.advisory !== true;
    const invalidContextKernel = contextKernel !== null && blockingFailure(contextKernel);
    const staleEntry = entry.reloadRequired;
    const status = invalidContextKernel || staleEntry ? 'degraded'
        : sensorStatus.mode === 'native-gate' ? 'native_gate'
        : sensorStatus.mode === 'opt-out' ? 'ungated'
        : !manifestExists ? 'not_configured'
        : checks.some(blockingFailure) ? 'degraded'
        : 'ready';

    const currentness = opts.requireCurrent === true ? await checkCurrentness(cwd) : undefined;
    if (currentness) {
        checks.splice(checks.length - 1, 0, checkAuthoritativeCurrentness(currentness));
    }
    const strictFailure = checks.some(blockingFailure);
    const strictStatus = invalidContextKernel || staleEntry ? 'degraded'
        : sensorStatus.mode === 'native-gate' ? 'native_gate'
        : sensorStatus.mode === 'opt-out' ? 'ungated'
        : !manifestExists ? 'not_configured'
        : strictFailure ? 'degraded'
        : 'ready';

    const authorityRemedy = sensorStatus.remedy
        ?? (sensorStatus.mode === 'native-gate' ? 'verify the declared native CI quality gate before accepting this run'
            : sensorStatus.mode === 'opt-out' ? 'remove the opt-out declaration or provide a quality gate' : undefined);
    const authority = {
        mode: sensorStatus.mode ?? 'invalid',
        reason: sensorStatus.reason ?? 'sensor-authority-unavailable',
        projectRoot: sensorStatus.projectRoot ?? path.resolve(cwd),
        manifestPath: sensorStatus.manifestPath ?? path.join(path.resolve(cwd), MANIFEST),
        ...(authorityRemedy ? { remedy: authorityRemedy } : {}),
        entry,
    };
    return currentness ? { status: strictStatus, checks, currentness, ...authority } : { status, checks, ...authority };
}
