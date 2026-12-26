// PROCESO EXTERNO real (bloqueador 3): el supervisor lo spawnea detached y no
// lo espera. Hace el spawn demostrable (design R1.8): claim exclusivo por
// spawnNonce -> identidad real persistida -> ejecucion independiente ->
// resultado terminal atomico. La matriz de replay es LA UNICA (R3.3).
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { operationOf, recordLocalFacts } from '../../core/audit/events';
import { captureSelfRef, captureRefFor, NONCE_ENV, terminatePreviouslyOwnedGroup, argvDigest } from '../../core/journal/process';
import { logsDir } from '../../core/journal/paths';
import { isWellFormedState, isControllerRecoveryAction } from '../../core/journal/types';
import { secureFs } from '../../core/secure-fs/native-bridge';
import { resolveWorkingDirectory } from '../../core/journal/fingerprint';
import { redactText } from '../../core/journal/redact';
import { writeFileAtomicDurable, fsyncDirSync } from '../../core/atomic-file';
import { isObservableInode } from '../../core/fs-identity';
import type { ProcessRef } from '../../core/journal/types';
import { programPath } from '../../core/program-path';

function validateSidecarIdentity(logsRoot: string, jobId: string, nonce: string): void {
    if (typeof logsRoot !== 'string' || logsRoot.length === 0 || logsRoot.length > 4096 || /[\u0000-\u001F\u007F]/.test(logsRoot)
        || typeof jobId !== 'string' || !/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/.test(jobId)
        || typeof nonce !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(nonce)
        || jobId.length + nonce.length > 230) throw new Error('unsafe or unbounded sidecar identity');
}

export function claimPath(logsRoot: string, jobId: string, nonce: string): string {
    validateSidecarIdentity(logsRoot, jobId, nonce);
    return path.join(logsRoot, `${jobId}.${nonce}.claim`);
}
export function identityPath(logsRoot: string, jobId: string, nonce: string): string {
    validateSidecarIdentity(logsRoot, jobId, nonce);
    return path.join(logsRoot, `${jobId}.${nonce}.identity.json`);
}
export function resultPath(logsRoot: string, jobId: string, nonce: string): string {
    validateSidecarIdentity(logsRoot, jobId, nonce);
    return path.join(logsRoot, `${jobId}.${nonce}.result.json`);
}
export function logPath(logsRoot: string, jobId: string, nonce: string): string {
    validateSidecarIdentity(logsRoot, jobId, nonce);
    return path.join(logsRoot, `${jobId}.${nonce}.log`);
}

export type ReplayVerdict = 'never-started' | 'completed' | 'unprovable';
export function replayVerdict(logsRoot: string, jobId: string, nonce: string): ReplayVerdict {
    if (!fs.existsSync(claimPath(logsRoot, jobId, nonce))) return 'never-started';
    if (fs.existsSync(resultPath(logsRoot, jobId, nonce))) return 'completed';
    return 'unprovable';
}

export interface WrapperIdentity { jobId: string; nonce: string; wrapper: ProcessRef; command: ProcessRef; }
export interface WrappedResult { exitCode: number; endedAt: string; resultPath: string; }

const MAX_LOG_BYTES = 1024 * 1024;   // retencion acotada (R2.5)
// Ventana acotada post-exit para el flush de stdio (R1.8, R2.5). 300ms es
// generoso frente al caso real (datos ya en vuelo en el pipe cuando 'exit'
// dispara, tipicamente entregados en 1 tick del event loop) sin acercarse a
// una espera perceptible si un descendiente hereda los fds y nunca cierra.
const STDIO_GRACE_MS = 300;

/** Only a committed generation intent may suppress controller output. A user
 * job with the same name retains normal verifier logs. Never persist model
 * output (which may include prompts/source bodies) in generation custody. */
function isCommittedController(logsRoot: string, repoRoot: string, jobId: string, nonce: string, argv: string[]): boolean {
    if (!/^controller-gen-[1-9][0-9]*$/.test(jobId)) return false;
    try {
        const bytes = secureFs.readRegularFile(path.resolve(logsRoot, '..', 'state.json'), 1024 * 1024).bytes;
        const state: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        if (!isWellFormedState(state)) throw new Error('controller custody journal invalid');
        const actual = fs.lstatSync(logsRoot, { bigint: true });
        const expected = fs.lstatSync(logsDir(repoRoot, state.branch), { bigint: true });
        if (!actual.isDirectory() || actual.isSymbolicLink() || !expected.isDirectory() || expected.isSymbolicLink()
            || !isObservableInode(actual.ino) || actual.dev !== expected.dev || actual.ino !== expected.ino) throw new Error('controller custody directory identity invalid');
        const committed = state.generations.some(gen => gen.controllerJobId === jobId && jobId === `controller-gen-${gen.n}`
            && gen.spawnNonce === nonce && gen.resumePrompt === undefined && isControllerRecoveryAction(gen.resumeAction)
            && gen.launchArgvDigest === argvDigest(argv));
        if (committed) return true;
        const ordinary = state.jobs[jobId];
        if (ordinary?.spawnNonce === nonce && argvDigest(ordinary.argv) === argvDigest(argv)) return false;
        throw new Error('controller custody launch identity unproven');
    } catch { throw new Error('controller custody identity unavailable or unsafe: refusing launch before claim'); }
}

export async function runExecWrapper(opts: { logsRoot: string; jobId: string; nonce: string; argv: string[]; cwd: string; repoRoot?: string }): Promise<WrappedResult> {
    const { logsRoot, jobId, nonce, argv, cwd } = opts;
    validateSidecarIdentity(logsRoot, jobId, nonce);
    const repoRoot = opts.repoRoot ?? process.cwd();
    if (!Array.isArray(argv) || argv.length === 0 || argv.length > 256
        || argv.some(argument => typeof argument !== 'string' || argument.length > 65536 || argument.includes('\0'))
        || argv[0].length === 0 || argv.reduce((bytes, argument) => bytes + Buffer.byteLength(argument, 'utf8'), 0) > 1024 * 1024) throw new Error('argv invalid or unbounded');
    const safeCwd = resolveWorkingDirectory(repoRoot, cwd).absolute;
    const omitControllerOutput = isCommittedController(logsRoot, repoRoot, jobId, nonce, argv);
    fs.mkdirSync(logsRoot, { recursive: true, mode: 0o700 });
    // (1) claim exclusivo DURABLE — wx + fsync de archivo y de directorio
    let fd: number;
    try {
        fd = fs.openSync(claimPath(logsRoot, jobId, nonce), 'wx', 0o600);
    } catch {
        throw new Error(`claim ya existe para ${jobId}/${nonce}: spawn previo no descartable (R1.8)`);
    }
    try {
        fs.writeFileSync(fd, JSON.stringify({ jobId, nonce, claimedAt: new Date().toISOString(), wrapperPid: process.pid }) + '\n');
        fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fsyncDirSync(logsRoot);

    let started: bigint | null = null;
    const finish = (exitCode: number, outcome: 'pass' | 'fail' | 'error' = exitCode === 0 ? 'pass' : 'fail'): WrappedResult => {
        const result: WrappedResult = { exitCode, endedAt: new Date().toISOString(), resultPath: resultPath(logsRoot, jobId, nonce) };
        // (4) resultado terminal atomico junto al claim
        writeFileAtomicDurable(result.resultPath, JSON.stringify(result, null, 2) + '\n', 0o600);
        // Observación de mejor esfuerzo, después del resultado: nunca lo cambia (OBS-02).
        // Un controlador es un agente, no un control.
        if (!omitControllerOutput) {
            const durationMs = started === null ? undefined : Number((process.hrtime.bigint() - started) / 1_000_000n);
            recordLocalFacts(repoRoot, (captureMs) => [{
                type: 'check.result', operationId: operationOf(`job ${jobId}`, nonce),
                data: { checkId: operationOf('job', jobId), result: outcome, exitCode, durationMs, captureMs: captureMs() },
            }]);
        }
        return result;
    };

    // (2) spawn del comando EN EL GRUPO DEL WRAPPER (detached:false): un solo
    // process group por job, independiente del supervisor (R4.7: shell:false,
    // argv como array, secretos solo por referencia de entorno).
    const [exe, ...args] = argv;
    started = process.hrtime.bigint();
    const child = spawn(programPath(exe), args, {
        cwd: safeCwd, shell: false, detached: true,
        env: { ...process.env, [NONCE_ENV]: nonce },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    const spawnFailed: Promise<number | null> = new Promise((resolve) => {
        child.on('error', () => resolve(127));
        child.on('spawn', () => resolve(null));
    });
    const failed = await spawnFailed;
    if (failed !== null || child.pid === undefined) return finish(127, 'error');

    // (3) identidad REAL persistida ANTES de esperar el resultado: ProcessRef
    // del wrapper Y del comando (bloqueador 3: nunca mas pid/pgid cero).
    const identity: WrapperIdentity = {
        jobId, nonce,
        wrapper: captureSelfRef(nonce),
        command: captureRefFor(child.pid, nonce, argv),
    };
    writeFileAtomicDurable(identityPath(logsRoot, jobId, nonce), JSON.stringify(identity, null, 2) + '\n', 0o600);

    // Salida acotada en memoria y redactada como UN flujo antes de la primera
    // escritura durable. Redactar cada chunk aisladamente filtra asignaciones
    // partidas por el pipe (p.ej. `API_` + `KEY=secreto`).
    let captured = 0;
    const outputChunks: Buffer[] = [];
    const logFile = logPath(logsRoot, jobId, nonce);
    const capture = (chunk: Buffer) => {
        if (omitControllerOutput) return;
        if (captured >= MAX_LOG_BYTES) return;
        const accepted = chunk.subarray(0, MAX_LOG_BYTES - captured);
        outputChunks.push(accepted);
        captured += accepted.length;
    };
    child.stdout?.on('data', capture);
    child.stderr?.on('data', capture);
    const exitCode: number = await new Promise((resolve) => {
        child.on('exit', (code) => resolve(code ?? 1));
        child.on('error', () => resolve(127));
    });
    // Ventana acotada para dejar llegar los ultimos chunks de stdio (exit puede
    // dispararse antes que termine el flush de 'data') SIN bloquear indefinidamente
    // si un descendiente hereda los fds y no los cierra — el wrapper SIEMPRE debe
    // terminar (R1.8). 'close' sin cota reintroduce el riesgo de cuelgue.
    await new Promise<void>((resolve) => {
        const timer = setTimeout(() => resolve(), STDIO_GRACE_MS);
        child.once('close', () => { clearTimeout(timer); resolve(); });
    });
    if (outputChunks.length > 0) {
        fs.writeFileSync(logFile, redactText(Buffer.concat(outputChunks).toString('utf8')), { mode: 0o600 });
    }
    // El resultado terminal no se publica mientras queden descendientes en el
    // grupo propio del comando. Como el wrapper vive en otro PGID, puede drenar
    // el grupo completo sin auto-terminarse.
    const drained = await terminatePreviouslyOwnedGroup(identity.command, { termGraceMs: 500, killGraceMs: 500 });
    return drained ? finish(exitCode) : finish(125, 'error');
}
