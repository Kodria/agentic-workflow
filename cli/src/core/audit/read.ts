// cli/src/core/audit/read.ts
//
// Lectura de una ejecución. Sin custodia local solo se lee el archivo versionado.
import fs from 'fs';
import path from 'path';
import { AUDIT_SEGMENTS, assertRootPresent, auditFileAt, checkoutAt, cyclesDir, heldEvents, lockedRun, runDir } from './custody';
import { verifiesPrefix } from './cursor';
import { readOwner, samePlace, type Checkout, type RunState } from './owner';
import { currentBranch, runGit, runGitBytes } from '../changes/git';
import { AUDIT_DIR, AuditError, MAX_AUDIT_BYTES, auditRelativePath, isRunId, type AuditEvent } from './schema';
import { leafStat, readAuditLog, readBounded, safeDirectory, sanitized, toLf, withLock } from './store';

export interface RunRead {
    runId: string;
    events: AuditEvent[];
    diagnostics: string[];
    /** `none`: solo se leyó el archivo versionado; sin estado local no se certifica nada. */
    custody: 'local' | 'none';
    state: RunState | null;
}

/**
 * Registro y log se toman juntos bajo el lock de la ejecución, para no ver una
 * escritura a medias; el contenido se interpreta ya sin lock.
 */
export function readRun(cwd: string, runId: string, known?: Checkout): RunRead {
    return sanitized(() => {
        const relative = auditRelativePath(runId);
        // Quien ya resolvió el checkout lo pasa: resolverlo cuesta dos procesos de Git por ejecución.
        const checkout = known ?? checkoutAt(cwd);
        const directory = safeDirectory(checkout.commonDir, ['awm', 'cycles', runId], false);
        const snapshot = () => {
            const record = directory === null ? null : readOwner(directory, runId);
            const owner = record && samePlace(record.repository, checkout.repository) ? record : null;
            let file: string | null = null;
            if (owner && (owner.state === 'pending' || owner.state === 'moving')) file = path.join(directory!, 'queue.jsonl');
            else if (owner) {
                try { assertRootPresent(owner.root); file = auditFileAt(owner.root, runId, false); } catch { file = null; }
            }
            if (file === null || !leafStat(file)) file = safeDirectory(checkout.root.path, AUDIT_SEGMENTS, false) === null ? null : path.join(checkout.root.path, relative);
            return { owner, content: file === null ? null : readBounded(file, MAX_AUDIT_BYTES), held: owner ? heldEvents(directory!, owner) : [] };
        };
        const { owner, content, held } = directory === null ? snapshot() : withLock(path.join(directory, 'lock'), snapshot);
        if (content === null) throw new AuditError('run-not-found', 'no audit record for this run in this checkout');
        const read = readAuditLog(content, runId);
        // Con custodia local, lo leído tiene que conservar el prefijo que el escritor verificó.
        if (owner && !verifiesPrefix(toLf(content), owner.cursor)) read.diagnostics.unshift('audit log diverges from the verified prefix');
        // Los controles anotados y aún no escritos también son localizables (OBS-03).
        read.events.push(...held);
        return { runId, ...read, custody: owner ? 'local' : 'none', state: owner?.state ?? null };
    });
}

/** El contenido del archivo de auditoría de una ejecución de este checkout si es, byte a byte, lo que escribió AWM. */
export function writtenContent(checkout: Checkout, runId: string): string | null {
    return lockedRun(checkout, runId, ({ owner }) => {
        if (!samePlace(owner.root, checkout.root)) return null;
        const file = auditFileAt(owner.root, runId, false);
        const content = file === null || !leafStat(file) ? null : readBounded(file, MAX_AUDIT_BYTES);
        if (content === null) return null;
        const normalized = toLf(content);
        return normalized.length === owner.cursor.bytes && verifiesPrefix(normalized, owner.cursor) ? normalized.toString() : null;
    });
}

/** El registro de `runId` en disco frente a lo que escribió el CLI, y si HEAD ya lo lleva entero. */
export type AuditCopy = 'absent' | 'incomplete' | 'uncommitted' | 'committed';

export function auditCopy(checkout: Checkout, runId: string): AuditCopy {
    return lockedRun(checkout, runId, ({ owner }) => {
        const file = auditFileAt(owner.root, runId, false);
        const content = file === null || !leafStat(file) ? null : readBounded(file, MAX_AUDIT_BYTES);
        if (content === null || content.length === 0) return 'absent';
        const normalized = toLf(content);
        if (!samePlace(owner.root, checkout.root) || normalized.length !== owner.cursor.bytes || !verifiesPrefix(normalized, owner.cursor)) return 'incomplete';
        const head = blobAt(checkout.root.path, ['ls-tree', '--full-tree', 'HEAD'], `${AUDIT_DIR}/${runId}.jsonl`);
        return head === normalized.toString() ? 'committed' : 'uncommitted';
    });
}

/** El contenido versionado de `file` según `entry` (`ls-tree` o `ls-files -s`): `''` si no está, `null` si no es un archivo corriente. */
function blobAt(root: string, list: string[], file: string): string | null {
    const out = runGit(root, [...list, '-z', '--', `:(literal)${file}`]);
    if (out === null) return null;
    const entries = out.split('\0').filter(Boolean);
    if (entries.length === 0) return '';
    const [mode, second, third] = entries[0].split(/[\t ]+/);
    // `ls-tree`: modo, tipo, objeto. `ls-files -s`: modo, objeto, etapa.
    const object = second === 'blob' ? third : second;
    const content = entries.length === 1 && mode === '100644' ? runGitBytes(root, ['cat-file', 'blob', object]) : null;
    return content === null ? null : toLf(content).toString();
}

/** Las ejecuciones abiertas que custodian este checkout en su rama actual. Lo ilegible no aparece. */
export function boundRunsAt(root: string): Array<{ runId: string; base: string; boundAt?: string; branch: string | null }> {
    try {
        const checkout = checkoutAt(root);
        const cycles = cyclesDir(checkout, false);
        if (cycles === null) return [];
        const branch = currentBranch(checkout.root.path);
        return fs.readdirSync(cycles).filter(isRunId).flatMap((runId) => {
            try {
                const owner = readOwner(runDir(checkout, runId), runId);
                if (!owner || owner.state !== 'bound' || !samePlace(owner.root, checkout.root)) return [];
                return owner.branch !== null && branch !== null && owner.branch !== branch ? [] : [{ runId, base: owner.base, boundAt: owner.boundAt, branch: owner.branch }];
            } catch {
                return [];
            }
        });
    } catch {
        return [];
    }
}

/**
 * La única diferencia que la ejecución en curso puede descontar de un árbol (diseño §9): el archivo
 * de auditoría de la corrida vinculada a este checkout y a su rama, cuando el árbol, el índice y HEAD
 * son prefijos de lo que escribió AWM. Con `since`, además HEAD solo puede haber crecido desde esa
 * revisión. Nunca un directorio, nunca el archivo de otra corrida.
 */
export function ownAuditDelta(root: string, since: string | null = null): string | null {
    // Sin registro versionado en el checkout no hay nada que descontar ni nada que preguntar a Git.
    if (typeof root !== 'string' || root === '' || !fs.existsSync(path.join(root, ...AUDIT_SEGMENTS))) return null;
    for (const { runId } of boundRunsAt(root)) {
        try {
            const checkout = checkoutAt(root);
            const written = writtenContent(checkout, runId);
            if (written === null) continue;
            const file = `${AUDIT_DIR}/${runId}.jsonl`;
            const head = blobAt(checkout.root.path, ['ls-tree', '--full-tree', 'HEAD'], file);
            const index = blobAt(checkout.root.path, ['ls-files', '-s', '--full-name'], file);
            const before = since === null ? '' : blobAt(checkout.root.path, ['ls-tree', '--full-tree', since], file);
            if (head === null || index === null || before === null) continue;
            if (written.startsWith(head) && written.startsWith(index) && head.startsWith(before)) return file;
        } catch {
            // Sin custodia comprobable no se descuenta.
        }
    }
    return null;
}

/** Lo que una huella descuenta se pasa a git como argumentos: acotado. */
const MAX_ATTRIBUTABLE = 256;

/**
 * Los archivos de auditoría de este checkout que su escritor puede atribuirse byte a
 * byte (diseño §9): una huella de evidencia puede descontarlos. Se comprueba archivo
 * por archivo; uno editado por fuera, ajeno o ilegible no aparece. La cota se aplica
 * a los que este checkout custodia, con las ejecuciones abiertas primero.
 */
export function attributableAuditFiles(root: string): string[] {
    let checkout: ReturnType<typeof checkoutAt>;
    let names: string[];
    try {
        names = fs.readdirSync(path.join(root, ...AUDIT_SEGMENTS)).filter((name) => name.endsWith('.jsonl') && isRunId(name.slice(0, -'.jsonl'.length)));
        if (names.length === 0) return [];
        checkout = checkoutAt(root);
    } catch {
        return [];
    }
    const held = names.flatMap((name) => {
        const runId = name.slice(0, -'.jsonl'.length);
        try {
            const owner = readOwner(runDir(checkout, runId), runId);
            if (!owner || !samePlace(owner.root, checkout.root)) return [];
            return [{ runId, closed: owner.state === 'closed', written: fs.statSync(path.join(root, ...AUDIT_SEGMENTS, name)).mtimeMs }];
        } catch {
            return [];
        }
    }).sort((left, right) => Number(left.closed) - Number(right.closed) || right.written - left.written);
    const found: string[] = [];
    for (const { runId } of held) {
        if (found.length === MAX_ATTRIBUTABLE) break;
        try {
            const attributable = writtenContent(checkout, runId) !== null;
            if (attributable) found.push(`${AUDIT_DIR}/${runId}.jsonl`);
        } catch {
            // Sin custodia comprobable no se descuenta.
        }
    }
    return found.sort();
}

/** Portable record validation only. This recognizes one new, closed audit log in a clone.
 * It never grants custody, a sensor receipt, a seal or permission to write a record. */
export function portableExternalAudit(root: string, verified: string, head: string, file: string): boolean {
    const id = path.posix.basename(file, '.jsonl');
    if (!isRunId(id) || file !== auditRelativePath(id)) return false;
    try {
        const checkout = checkoutAt(root);
        if (safeDirectory(checkout.commonDir, ['awm', 'cycles', id], false)) return false;
        if (blobAt(root, ['ls-tree', '--full-tree', verified], file) !== '') return false;
        const changes = runGit(root, ['rev-list', '--max-count=2', verified + '..' + head, '--', ':(literal)' + file]);
        if (!changes || changes.trim().split('\n').length !== 1) return false;
        const log = blobAt(root, ['ls-tree', '--full-tree', head], file);
        if (!log || Buffer.byteLength(log) > MAX_AUDIT_BYTES) return false;
        const {events, diagnostics} = readAuditLog(Buffer.from(log), id);
        if (diagnostics.length || events[0]?.type !== 'run.open' || events.at(-1)?.type !== 'run.close') return false;
        const plan = events.filter(e => e.type === 'plan.bound').at(-1);
        const approved = events.filter(e => e.type === 'qa.approved').at(-1);
        return plan?.origin === 'cli' && String(plan.data.planRef).startsWith('external:' + id + ':') && !!plan.data.planDigest
            && approved?.origin === 'cli' && approved.seq > plan.seq && approved.data.identity === verified
            && ['declared', 'certified'].includes(String(approved.data.result));
    } catch { return false; }
}
