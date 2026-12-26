import { Command } from 'commander';
import pc from 'picocolors';
import { log } from '@clack/prompts';
import { runSensors, findManifestDir, isFrozenOmission } from './run';
import { computeSensorStatus } from './status';
import { installSensorHook } from './install';
import {
    buildBaseline,
    readBaseline,
    shouldAdviseTestBaselineRefresh,
    TEST_BASELINE_REFRESH_DETAIL,
    writeBaseline,
} from './baseline';
import { runCoverage } from './coverage';
import { renderCoverageHuman, renderCoverageJson } from './coverage/render';
import { capabilityRoot } from '../../core/registries';
import { exitCodeForVerdict } from './verdict';
import { applySensorBootstrap, planSensorBootstrap, type BootstrapMode } from './bootstrap';
import { describeUnresolved } from './unresolved';
import { captureReceiptPrecondition, finalizeRunReceipt, isFullSelection } from '../../core/changes/receipt';
import { bindReceiptToRun, canBindReceipt } from '../../core/evidence/approval';
import { boundRunsAt } from '../../core/audit/read';

/** RF-3.1: non-blocking advisory on stderr only — never stdout (I1: clack log.info
 *  writes stdout and would corrupt `sensors run` JSON). Never changes exit/overall. */
function maybeAdviseTestBaselineRefresh(
    sensors: Array<{ name: string }>,
    cwd: string,
    acceptedTest?: string[],
): void {
    if (!shouldAdviseTestBaselineRefresh(sensors, acceptedTest ?? readBaseline(cwd)?.test)) return;
    process.stderr.write(`test: ${TEST_BASELINE_REFRESH_DETAIL}\n`);
}

/** Commander coercion for coverage recurrence emphasis. It deliberately runs
 * before the action, so an invalid value cannot trigger ledger I/O. */
export function parsePositiveSafeInteger(value: string): number {
    if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) throw new Error('--min must be a positive safe integer');
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed)) throw new Error('--min must be a positive safe integer');
    return parsed;
}

export function registerSensorsCommand(program: Command): void {
    const sensors = program.command('sensors').description('manage computational sensors for the current project');

    sensors
        .command('coverage')
        .description('report static gaps between configured sensors and the pack reference')
        .option('--json', 'emit the versioned machine-readable envelope')
        .option('--min <count>', 'recurrence emphasis threshold', parsePositiveSafeInteger, 2)
        .action(async (opts: { json?: boolean; min: number }) => {
            try {
                const report = await runCoverage(process.cwd(), {}, { min: opts.min });
                process.stdout.write(opts.json ? renderCoverageJson(report) : renderCoverageHuman(report));
            } catch (error) {
                log.error(error instanceof Error ? error.message : String(error));
                process.exit(1);
            }
        });

    sensors
        .command('run')
        .description('run sensors from .awm/sensors.json')
        .option('--fast', 'run sensors marked fast, including tests marked fast')
        .option('--slow', 'run slow sensors only (semgrep, mutation)')
        .option('--all', 'run all sensors regardless of speed')
        .option('--slice', 'run every selected sensor except bare closureOnly; opted-in sliceCommand runs on slice file scope')
        .option('--changed', 'scope sensors that support it to the files changed vs --base')
        .option('--base <ref>', 'comparison point for --changed (default: HEAD); with --slice + sliceCommand, the slice-start SHA')
        .option('--no-cache', 'accepted for compatibility: results are never reused, every selected sensor always executes')
        .action(async (opts) => {
            // R2.2b: the receipt belongs to the manifest that runs (the one `runSensors` resolves from this cwd), not to the cwd.
            const pre = isFullSelection(opts) ? captureReceiptPrecondition(findManifestDir(process.cwd()) ?? process.cwd()) : null;
            // Whether the sensors are about to see the commit itself; what `git status` hides unbinds the receipt.
            let faithful = false;
            let unbound = 'the disk differed from HEAD before the run';
            try { faithful = pre?.eligible === true && canBindReceipt(pre.root, pre.commit); }
            // Unknown is not faithful: the receipt stays unbound, and the reason is the real one.
            catch (error) { unbound = `could not compare the disk with HEAD: ${(error as Error).message}`; }
            const output = await runSensors({
                fast: opts.fast, slow: opts.slow, all: opts.all, slice: opts.slice,
                changed: opts.changed, base: opts.base,
            });
            // Emit the verdict ALWAYS — an empty `sensors` with overall:'not_certified'
            // must be visible, never a silent exit-0 that reads as "clean".
            process.stdout.write(JSON.stringify(output, null, 2) + '\n');
            // R2: the receipt is a side effect; it never changes stdout or the exit code.
            if (pre) {
                const note = finalizeRunReceipt(pre, output);
                if (note) process.stderr.write(note);
                // The receipt is keyed by commit; this ties it to the run it was produced under.
                // A side effect too: unbound, the seal rejects the receipt, but the verdict stands.
                else if (pre.eligible) {
                    try {
                        if (faithful) bindReceiptToRun(pre.root, pre.commit);
                        else if (boundRunsAt(pre.root).length > 0) throw new Error(unbound);
                    } catch (error) { process.stderr.write(`awm: receipt not bound to the run: ${(error as Error).message}\n`); }
                }
            }
            maybeAdviseTestBaselineRefresh(
                output.sensors,
                findManifestDir(process.cwd()) ?? process.cwd(),
            );
            process.exitCode = exitCodeForVerdict(output.overall);
        });

    sensors
        .command('init')
        .description('detect stack and write .awm/sensors.json (+ copy pack config files)')
        .option('--no-configure', 'skip copying sensor pack config files into the project')
        .option('--registry-root <path>', 'path to AWM registry root')
        .option('--pack <name>', 'skip auto-detection, use this pack explicitly')
        .option('--package-root <dir>', 'run detection/execution from this subdirectory (monorepo support) — the manifest still writes at the current directory')
        .action(async (opts) => {
            const registryRoot = opts.registryRoot ?? capabilityRoot('sensor-packs') ?? undefined;
            try {
                const plan = await planSensorBootstrap(process.cwd(), { mode: 'project-sensors', registryRoot, configure: opts.configure, pack: opts.pack, packageRoot: opts.packageRoot });
                if (plan.kind === 'blocked') {
                    const detail = describeUnresolved(plan.unresolved);
                    throw new Error(`${plan.reason}: ${plan.remedy}${detail === '' ? '' : ` (${detail})`}`);
                }
                if (plan.kind === 'noop') { log.info('already-configured'); return; }
                if (plan.kind === 'migrate') throw new Error('sensors init does not migrate an existing v2 manifest; run awm sensors bootstrap');
                const result = applySensorBootstrap(plan);
                const detected = plan.manifest.mode === 'project-sensors' ? plan.manifest.pack : 'none';
                log.success(`Detected: ${detected}`);
                // Said BEFORE "Wrote .awm/sensors.json": a partially resolved pack
                // must not be reported as a clean write, and the manifest about to
                // be reported as written is not the one the detection implied.
                const skipped = describeUnresolved(plan.unresolved);
                if (skipped !== '') log.warn(`not initialized (tool unavailable here): ${skipped}`);
                log.success(`${result} .awm/sensors.json`);
            } catch (e) {
                log.error(e instanceof Error ? e.message : String(e));
                process.exit(1);
            }
        });

    sensors
        .command('bootstrap')
        .description('explicitly create or migrate portable project sensor configuration')
        .option('--mode <mode>', 'project-sensors, native-gate, or opt-out')
        .option('--reason <text>', 'versioned reason required by native-gate and opt-out')
        .option('--dry-run', 'report exact project changes without writing files')
        .action(async (opts: { mode?: BootstrapMode; reason?: string; dryRun?: boolean }) => {
            try {
                const plan = await planSensorBootstrap(process.cwd(), { mode: opts.mode, reason: opts.reason, dryRun: opts.dryRun });
                if (plan.kind === 'blocked') {
                    const detail = describeUnresolved(plan.unresolved);
                    log.error(`${plan.reason}: ${plan.remedy}${detail === '' ? '' : ` (${detail})`}`);
                    process.exitCode = 1;
                    return;
                }
                if (plan.kind === 'noop') {
                    log.info('already-configured');
                    return;
                }
                const summary = plan.changes.map(change => change.path).join(', ');
                if (plan.dryRun) {
                    const pack = plan.kind === 'create' && plan.manifest.mode === 'project-sensors'
                        ? `; pack=${plan.manifest.pack}`
                        : '';
                    log.info(`dry-run: ${plan.kind}${pack}; ${summary}`);
                    return;
                }
                const result = applySensorBootstrap(plan);
                const pack = plan.kind === 'create' && plan.manifest.mode === 'project-sensors'
                    ? `; pack=${plan.manifest.pack}`
                    : '';
                log.success(`${result}${pack}: ${summary}`);
            } catch (error) {
                log.error(error instanceof Error ? error.message : String(error));
                process.exitCode = 1;
            }
        });

    sensors
        .command('baseline')
        .description('snapshot current findings as accepted — sensors then fail only on NEW ones')
        .action(async () => {
            const manifestDir = findManifestDir(process.cwd());
            const output = await runSensors({ all: true, ignoreBaseline: true, requestedBy: 'baseline' });
            // Nothing ran: an empty snapshot would silently discard the accepted findings.
            if (isFrozenOmission(output)) {
                log.error(`Baseline left unchanged: no sensor was launched (${output.reason})`);
                process.exitCode = 1;
                return;
            }
            const baseline = buildBaseline(output.sensors.map(s => ({ name: s.name, errors: s.errors })));
            const writeDir = manifestDir ?? process.cwd();
            writeBaseline(writeDir, baseline);
            const total = Object.values(baseline).reduce((n, fps) => n + fps.length, 0);
            log.success(`Baseline saved: ${total} findings accepted in .awm/sensors.baseline.json`);
            log.info('Sensors now fail only on new findings. Re-run `awm sensors baseline` after reducing debt.');
            maybeAdviseTestBaselineRefresh(output.sensors, writeDir, baseline.test);
        });

    sensors
        .command('status')
        .description('check static sensor readiness for the current project')
        .action(async () => {
            const status = await computeSensorStatus();
            const icon = status.overall === 'READY' ? pc.green('✔') : pc.yellow('⚠');
            console.log(`\nPack:    ${status.pack ?? 'none'}`);
            console.log(`Overall: ${icon} ${status.overall}\n`);
            for (const [name, check] of Object.entries(status.checks)) {
                const mark = check.ok ? pc.green('✔') : pc.red('✘');
                console.log(`  ${mark}  ${name.padEnd(12)} ${check.detail}`);
            }
            // A pack sensor that applies here but has no manifest entry is otherwise
            // indistinguishable from one the pack never applied. It does not change
            // the verdict; it is named so the gap is attributable. See #172.
            for (const [name, gap] of Object.entries(status.uninitialized ?? {})) {
                console.log(`  ${pc.yellow('–')}  ${name.padEnd(12)} not initialized: ${gap.state}/${gap.reason}`);
            }
            // Advisories are non-blocking — same attribution pattern as uninitialized; no exit.
            for (const warning of status.warnings ?? []) {
                console.log(`  ${pc.yellow('⚠')}  ${warning.sensor.padEnd(12)} ${warning.detail}`);
            }
            console.log('');
            if (status.overall !== 'READY') process.exit(1);
        });

    sensors
        .command('hook-fast')
        .description('run fast sensors after an edit (PostToolUse hook); omitted once the quality cycle is sealed')
        .action(async () => {
            const output = await runSensors({ fast: true, requestedBy: 'hook' });
            process.stdout.write(JSON.stringify(output) + '\n');
            maybeAdviseTestBaselineRefresh(output.sensors, findManifestDir(process.cwd()) ?? process.cwd());
            // A deliberate omission is not a host error on every edit; its output still never says pass.
            process.exitCode = isFrozenOmission(output) ? 0 : exitCodeForVerdict(output.overall);
        });

    sensors
        .command('install')
        .description('install PostToolUse hook in ~/.claude/settings.json')
        .action(() => {
            const result = installSensorHook();
            if (result.status === 'already-installed') {
                log.info('PostToolUse hook already installed.');
            } else {
                log.success(result.status === 'migrated'
                    ? 'PostToolUse hook updated to `awm sensors hook-fast` in ~/.claude/settings.json'
                    : 'PostToolUse hook installed in ~/.claude/settings.json');
                if (result.backupPath) log.info(`  Backup: ${result.backupPath}`);
            }
        });
}
