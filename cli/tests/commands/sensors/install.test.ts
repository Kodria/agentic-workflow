import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawnSync } from 'child_process';
import { makeRepo, type TestRepo } from '../../core/changes/helpers';
import { symlinkTest } from '../../helpers/platform';
import { verifyDelivery } from '../../../src/core/evidence/delivery';
import { approvalDigest, type Approval } from '../../../src/core/evidence/approval-record';
import { computeReceiptDigest, readReceipt, writeReceipt, type SensorReceipt } from '../../../src/core/changes/receipt';
import { accreditReviews, makeNativeRepo, runCli, type NativeRepo } from '../../helpers/native-fixture';

describe('sensor hook install/uninstall', () => {
    let tmpDir: string;
    let settingsPath: string;

    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awm-install-'));
        settingsPath = path.join(tmpDir, 'settings.json');
        jest.resetModules();
    });
    afterEach(() => { fs.rmSync(tmpDir, { recursive: true }); });

    const load = () => require('../../../src/commands/sensors/install');

    it('installs PostToolUse hook into fresh settings.json', () => {
        const { installSensorHook } = load();
        const result = installSensorHook(settingsPath);
        expect(result.status).toBe('installed');
        const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
        expect(settings.hooks.PostToolUse).toHaveLength(1);
        expect(settings.hooks.PostToolUse[0].matcher).toBe('Write|Edit|MultiEdit');
        expect(settings.hooks.PostToolUse[0].hooks[0].command).toBe('awm sensors hook-fast');
    });

    it('merges with existing hooks — SessionStart entries preserved', () => {
        const existing = { hooks: { SessionStart: [{ matcher: 'startup', hooks: [] }] } };
        fs.writeFileSync(settingsPath, JSON.stringify(existing));
        const { installSensorHook } = load();
        installSensorHook(settingsPath);
        const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
        expect(settings.hooks.SessionStart).toHaveLength(1);
        expect(settings.hooks.PostToolUse).toHaveLength(1);
    });

    it('is idempotent — second install returns already-installed', () => {
        const { installSensorHook } = load();
        installSensorHook(settingsPath);
        const result2 = installSensorHook(settingsPath);
        expect(result2.status).toBe('already-installed');
        const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
        expect(settings.hooks.PostToolUse).toHaveLength(1);
    });

    it('creates a backup before modifying settings.json', () => {
        fs.writeFileSync(settingsPath, JSON.stringify({ hooks: {} }));
        const { installSensorHook } = load();
        const result = installSensorHook(settingsPath);
        expect(result.backupPath).toBeDefined();
        expect(fs.existsSync(result.backupPath!)).toBe(true);
    });

    it('uninstall removes only the AWM sensor PostToolUse entry', () => {
        const { installSensorHook, uninstallSensorHook } = load();
        installSensorHook(settingsPath);
        const result = uninstallSensorHook(settingsPath);
        expect(result.status).toBe('removed');
        const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
        expect(settings.hooks?.PostToolUse ?? []).toHaveLength(0);
    });

    const foreign = { type: 'command', command: 'prettier --write .' };
    const settingsWith = (hooks: unknown[]) => fs.writeFileSync(settingsPath, JSON.stringify({
        hooks: { PostToolUse: [{ matcher: 'Write|Edit|MultiEdit', hooks }, { matcher: 'Bash', hooks: [foreign] }] },
    }));
    const postToolUse = () => JSON.parse(fs.readFileSync(settingsPath, 'utf-8')).hooks.PostToolUse;
    const legacy = { type: 'command', command: 'awm sensors run --fast', timeout: 90 };

    it('migrates only the managed command, keeping foreign hooks and its other settings', () => {
        settingsWith([foreign, legacy]);
        const { installSensorHook } = load();

        expect(installSensorHook(settingsPath).status).toBe('migrated');
        expect(postToolUse()).toEqual([
            { matcher: 'Write|Edit|MultiEdit', hooks: [foreign, { ...legacy, command: 'awm sensors hook-fast' }] },
            { matcher: 'Bash', hooks: [foreign] },
        ]);
        expect(installSensorHook(settingsPath).status).toBe('already-installed');
    });

    it('never leaves the managed command twice', () => {
        settingsWith([legacy, { type: 'command', command: 'awm sensors hook-fast' }]);

        expect(load().installSensorHook(settingsPath).status).toBe('migrated');
        expect(postToolUse()[0].hooks).toEqual([{ type: 'command', command: 'awm sensors hook-fast' }]);
    });

    it('synchronising migrates an installed entry and installs nothing where there is none', () => {
        const { migrateSensorHook } = load();
        expect(migrateSensorHook(settingsPath).status).toBe('not-needed');
        expect(fs.existsSync(settingsPath)).toBe(false);

        settingsWith([foreign]);
        const untouched = fs.readFileSync(settingsPath, 'utf-8');
        expect(migrateSensorHook(settingsPath).status).toBe('not-needed');
        expect(fs.readFileSync(settingsPath, 'utf-8')).toBe(untouched);

        settingsWith([legacy]);
        expect(migrateSensorHook(settingsPath).status).toBe('migrated');
        expect(postToolUse()[0].hooks[0].command).toBe('awm sensors hook-fast');
    });

    symlinkTest('synchronising follows a symlinked settings file and keeps the link', () => {
        settingsWith([legacy]);
        const managed = path.join(path.dirname(settingsPath), 'dotfiles-settings.json');
        fs.renameSync(settingsPath, managed);
        fs.symlinkSync(managed, settingsPath, 'file');

        expect(load().migrateSensorHook(settingsPath).status).toBe('migrated');

        expect(fs.lstatSync(settingsPath).isSymbolicLink()).toBe(true);
        expect(JSON.parse(fs.readFileSync(managed, 'utf-8')).hooks.PostToolUse[0].hooks[0].command).toBe('awm sensors hook-fast');
    });

    it.each([['awm sensors run --fast'], ['awm sensors hook-fast']])('uninstall removes %s and keeps the foreign hooks beside it', (command) => {
        settingsWith([foreign, { type: 'command', command }]);

        expect(load().uninstallSensorHook(settingsPath).status).toBe('removed');
        expect(postToolUse()).toEqual([{ matcher: 'Write|Edit|MultiEdit', hooks: [foreign] }, { matcher: 'Bash', hooks: [foreign] }]);
    });
});

// The real managed entry, launched as the host launches it, around the QA seal (B7).
describe('the installed PostToolUse command around the QA seal', () => {
    const CLI = path.resolve(__dirname, '../../../dist/src/index.js');
    const RUN = '11111111-1111-4111-8111-111111111111';
    let repo: TestRepo;
    let counter: string;
    let command: string;

    beforeEach(() => {
        repo = makeRepo();
        counter = path.join(repo.home, 'sensor-spawns');
        fs.mkdirSync(path.join(repo.root, '.awm'), { recursive: true });
        fs.writeFileSync(path.join(repo.root, '.awm', 'sensors.json'), JSON.stringify({
            schemaVersion: 3, mode: 'project-sensors', pack: null, sensors: {
                unit: {
                    source: 'project', enabled: true, fast: true, formatter: 'exit-code',
                    command: { executable: 'node', resolution: 'path', args: ['-e', `require('fs').appendFileSync(${JSON.stringify(counter)}, 'x')`] },
                },
            },
        }));
        fs.mkdirSync(path.join(repo.root, 'src', 'deep'), { recursive: true });
        const settings = path.join(repo.home, 'settings.json');
        require('../../../src/commands/sensors/install').installSensorHook(settings);
        command = JSON.parse(fs.readFileSync(settings, 'utf-8')).hooks.PostToolUse[0].hooks[0].command;
    });
    afterEach(() => { repo.cleanup(); });

    const invoke = (line: string, cwd = repo.root) => {
        const [bin, ...args] = line.split(' ');
        expect(bin).toBe('awm');
        const env: NodeJS.ProcessEnv = { ...process.env, USERPROFILE: repo.home };
        delete env.AWM_RUN_ID;
        const before = spawned();
        const result = spawnSync(process.execPath, [CLI, ...args], { cwd, env, encoding: 'utf8' });
        return { spawns: spawned() - before, code: result.status, output: JSON.parse(result.stdout) };
    };
    const spawned = () => (fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8').length : 0);
    const state = (content: string) => {
        const directory = path.join(repo.root, '.awm', 'evidence', 'cycles', RUN);
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(path.join(directory, 'state.json'), content);
    };
    const phase = (name: string) => state(JSON.stringify({ schema: 'awm-phase-state/v1', runId: RUN, state: name }));

    it('launches the sensor once before QA and never once sealed or in recovery, from any directory and without a run id', () => {
        const deep = path.join(repo.root, 'src', 'deep');
        const active = invoke(command);
        phase('sealed');
        const sealed = invoke(command);
        const sealedDeep = invoke(command, deep);
        state('{ broken');
        const recovery = invoke(command, deep);

        expect({ active: active.spawns, sealed: sealed.spawns + sealedDeep.spawns, recovery: recovery.spawns }).toEqual({ active: 1, sealed: 0, recovery: 0 });
        expect(active.output.overall).toBe('pass');
        for (const [omitted, reason] of [[sealed, 'quality-cycle-sealed'], [sealedDeep, 'quality-cycle-sealed'], [recovery, 'quality-cycle-recovery']] as const) {
            expect(omitted.output).toMatchObject({ sensors: [], overall: 'skipped', reason });
            // A deliberate omission is not a host error on every edit; the output still never says pass.
            expect(omitted.code).toBe(0);
        }
    });

    it.each(['sealing', 'sealed', 'closed'])('the historical command launches nothing while the cycle is %s', (name) => {
        phase(name);

        const legacyFastWhileSealed = invoke('awm sensors run --fast', path.join(repo.root, 'src'));

        expect(legacyFastWhileSealed.spawns).toBe(0);
        expect(legacyFastWhileSealed.output.overall).toBe('skipped');
        expect(legacyFastWhileSealed.code).toBe(1);
    });

    it.each(['sealing', 'sealed'])('no explicit entry point launches anything while the cycle is %s, and none reports a pass', (name) => {
        const baseline = path.join(repo.root, '.awm', 'sensors.baseline.json');
        fs.writeFileSync(baseline, '{"unit":["kept"]}\n');
        phase(name);

        for (const line of ['awm sensors run', 'awm sensors run --all', 'awm sensors run --slice']) {
            const omitted = invoke(line);
            expect({ line, spawns: omitted.spawns, code: omitted.code }).toEqual({ line, spawns: 0, code: 1 });
            expect(omitted.output).toMatchObject({ sensors: [], overall: 'skipped', reason: `quality-cycle-${name}` });
        }
        const env: NodeJS.ProcessEnv = { ...process.env, USERPROFILE: repo.home };
        const cli = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { cwd: repo.root, env, encoding: 'utf8' });

        const snapshot = cli('sensors', 'baseline');
        expect(snapshot.status).toBe(1);
        expect(fs.readFileSync(baseline, 'utf8')).toBe('{"unit":["kept"]}\n');

        const preflight = cli('preflight', '--verify-sensors', '--json');
        const gate = JSON.parse(preflight.stdout).checks.find((entry: { id: string }) => entry.id === 'sensors-execution');
        expect(gate).toMatchObject({ ok: false, detail: expect.stringContaining('omitted') });

        const evidence = cli('evidence', 'run', '--', 'node', '-e', `require('fs').appendFileSync(${JSON.stringify(counter)}, 'e')`);
        expect(evidence.status).toBe(2);
        expect(evidence.stderr).toContain('omitted');
        expect(spawned()).toBe(0);
    });

    it('a full run after the cycle closed is a new explicit request', () => {
        phase('closed');

        expect(invoke('awm sensors run').spawns).toBe(1);
    });
});

// S9 (VAL-13): the whole certified path. After the real seal nothing AWM offers launches a sensor again.
describe('after a certified seal', () => {
    let repo: NativeRepo;
    let counter: string;
    beforeEach(() => {
        repo = makeNativeRepo({ negotiated: true });
        counter = path.join(repo.home, 'sensor-spawns');
        fs.mkdirSync(path.join(repo.root, '.awm'), { recursive: true });
        fs.writeFileSync(path.join(repo.root, '.awm', 'sensors.json'), JSON.stringify({
            schemaVersion: 3, mode: 'project-sensors', sensors: {
                unit: {
                    source: 'project', enabled: true, fast: true, formatter: 'exit-code',
                    command: { executable: 'node', resolution: 'path', args: ['-e', `require('fs').appendFileSync(${JSON.stringify(counter)}, 'x')`] },
                },
            },
        }));
        repo.git('add', '-f', '.awm/sensors.json');
        repo.git('add', '-A');
        repo.git('commit', '-q', '-m', 'feat: candidate');
    });
    afterEach(() => { repo.cleanup(); });
    const spawned = () => (fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8').length : 0);

    describe('a commit the sensors did not see', () => {
        const APP = 'src/app.js';
        const put = (content: string): void => {
            fs.mkdirSync(path.join(repo.root, 'src'), { recursive: true });
            fs.writeFileSync(path.join(repo.root, APP), content);
        };
        const commit = (content: string): void => {
            fs.writeFileSync(path.join(repo.root, '.awm', 'sensors.json'), JSON.stringify({
                schemaVersion: 3, mode: 'project-sensors', sensors: {
                    unit: {
                        source: 'project', enabled: true, fast: true, formatter: 'exit-code',
                        command: { executable: 'node', resolution: 'path', args: ['-e', "process.exit(require('fs').readFileSync('src/app.js','utf8').includes('bad') ? 1 : 0)"] },
                    },
                },
            }));
            put(content);
            repo.git('add', '-A');
            repo.git('commit', '-q', '-m', 'feat: app');
        };
        const seal = () => {
            accreditReviews(repo.root, repo.runId);
            return JSON.parse(runCli(['cycle', 'seal', '--run', repo.runId], repo.root).stdout);
        };
        /** Makes Git report the file as committed whatever it holds, without any index flag. */
        const filtered = (): void => {
            repo.git('config', 'filter.hide.clean', `git show HEAD:${APP}`);
            fs.writeFileSync(path.join(repo.root, '.git', 'info', 'attributes'), `${APP} filter=hide\n`);
        };

        it.each(['--skip-worktree', '--assume-unchanged'])('gets no receipt and no seal when %s hides the edit the sensors ran on', (flag) => {
            commit('bad\n');
            repo.git('update-index', flag, APP);
            put('good\n');

            const run = runCli(['sensors', 'run'], repo.root);

            expect(run.stderr).toContain('no sensor receipt written');
            expect(seal()).toMatchObject({ status: 'rejected', reasons: expect.arrayContaining(['disk-differs-from-commit', 'sensors-receipt-missing']) });
        });

        it('is refused at the seal when the edit is hidden after an honest run', () => {
            commit('good\n');
            expect(runCli(['sensors', 'run'], repo.root).status).toBe(0);
            repo.git('update-index', '--skip-worktree', APP);
            put('other\n');

            expect(seal()).toEqual({
                status: 'rejected', reasons: ['disk-differs-from-commit'],
                details: [{ reason: 'disk-differs-from-commit', paths: [APP], next: expect.stringContaining('skip-worktree') }],
            });
        });

        it('is refused at the certified seal when a committed file was taken away', () => {
            commit('good\n');
            expect(runCli(['sensors', 'run'], repo.root).status).toBe(0);
            repo.git('update-index', '--skip-worktree', APP);
            fs.rmSync(path.join(repo.root, APP));

            expect(seal()).toEqual({ status: 'rejected', reasons: ['disk-differs-from-commit'], details: expect.any(Array) });
        });

        it('does not bind a run whose disk a setting hid, even once the disk is put back', () => {
            commit('bad!\n');
            filtered();
            put('good\n');
            // Staged through the filter: Git records the committed blob for what is on disk.
            repo.git('add', APP);
            const run = runCli(['sensors', 'run'], repo.root);
            expect(run.stderr).toContain('not bound');
            expect(seal()).toMatchObject({ status: 'rejected', reasons: expect.arrayContaining(['disk-differs-from-commit']) });

            put('bad!\n');

            expect(seal()).toEqual({ status: 'rejected', reasons: ['sensors-receipt-unbound'], details: expect.any(Array) });
        });

        it('accepts a large file checked out in place of its pointer', () => {
            const object = 'large content\n';
            const oid = crypto.createHash('sha256').update(object).digest('hex');
            fs.writeFileSync(path.join(repo.root, 'data.bin'), `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${object.length}\n`);
            commit('good\n');
            repo.git('config', 'filter.lfs.clean', 'git show HEAD:data.bin');
            fs.writeFileSync(path.join(repo.root, '.git', 'info', 'attributes'), 'data.bin filter=lfs\n');
            fs.writeFileSync(path.join(repo.root, 'data.bin'), object);
            repo.git('add', 'data.bin');

            expect(runCli(['sensors', 'run'], repo.root).status).toBe(0);
            expect(seal()).toMatchObject({ status: 'sealed', level: 'certified' });
        });
    });

    it('keeps the verdict of a run whose receipt cannot be bound, and says so', () => {
        const cycle = path.join(repo.root, '.awm', 'evidence', 'cycles', repo.runId);
        fs.mkdirSync(cycle, { recursive: true });
        fs.writeFileSync(path.join(cycle, 'receipts'), 'in the way');

        const run = runCli(['sensors', 'run'], repo.root);

        expect(run.status).toBe(0);
        expect(JSON.parse(run.stdout).overall).toBe('pass');
        expect(run.stderr).toContain('not bound');
    });

    it('does not deliver on a receipt rewritten after the seal, whether it still passes or not', () => {
        expect(runCli(['sensors', 'run'], repo.root).status).toBe(0);
        accreditReviews(repo.root, repo.runId);
        expect(runCli(['cycle', 'seal', '--run', repo.runId], repo.root).status).toBe(0);
        expect(verifyDelivery(repo.root, repo.runId)).toMatchObject({ canDeliver: true });
        const head = repo.git('rev-parse', 'HEAD');
        const read = readReceipt(repo.root, head);
        if (!read.ok) throw new Error('no receipt');
        const rewrite = (change: Partial<SensorReceipt>): SensorReceipt => {
            const { digest: _digest, ...body } = { ...read.receipt, ...change } as SensorReceipt;
            const receipt = { ...body, digest: computeReceiptDigest(body as never) } as SensorReceipt;
            writeReceipt(repo.root, receipt);
            return receipt;
        };
        const refused = { canDeliver: false, reasons: ['sensors-receipt-changed'] };

        rewrite({ ranAt: '2000-01-01T00:00:00.000Z' });
        expect(verifyDelivery(repo.root, repo.runId)).toMatchObject(refused);

        // A seal that names the digest of a failed receipt still does not deliver on it.
        const failed = rewrite({ overall: 'fail' });
        const file = path.join(repo.root, '.awm', 'evidence', 'cycles', repo.runId, 'approval.json');
        const { digest: _sealed, ...approval } = JSON.parse(fs.readFileSync(file, 'utf8')) as Approval;
        const altered = { ...approval, sensors: { ...approval.sensors, receiptDigest: failed.digest } } as Omit<Approval, 'digest'>;
        fs.writeFileSync(file, `${JSON.stringify({ ...altered, digest: approvalDigest(altered) })}\n`);
        expect(verifyDelivery(repo.root, repo.runId)).toMatchObject(refused);
    });

    it('delivers while the consumed receipt stands, with zero sensor processes', () => {
        expect(runCli(['sensors', 'run'], repo.root).status).toBe(0);
        accreditReviews(repo.root, repo.runId);
        expect(runCli(['cycle', 'seal', '--run', repo.runId], repo.root).status).toBe(0);
        const before = spawned();

        const postQaSpawns: string[] = [];
        for (const args of [['sensors', 'hook-fast'], ['sensors', 'run'], ['sensors', 'run', '--all'], ['cycle', 'seal', '--run', repo.runId]]) {
            const at = spawned();
            runCli(args, repo.root);
            if (spawned() !== at) postQaSpawns.push(args.join(' '));
        }

        expect(before).toBe(1);
        expect(postQaSpawns).toEqual([]);
        expect(verifyDelivery(repo.root, repo.runId)).toMatchObject({ level: 'certified', canDeliver: true });

        fs.rmSync(path.join(repo.root, '.awm', 'sensors'), { recursive: true, force: true });
        const lost = verifyDelivery(repo.root, repo.runId);
        expect(lost).toMatchObject({ canDeliver: false, reasons: ['sensors-receipt-changed'], launchSensors: false });
        expect(spawned()).toBe(1);
    });
});
