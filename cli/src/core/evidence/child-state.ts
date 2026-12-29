// cli/src/core/evidence/child-state.ts
//
// Estado privado por hijo mientras el host aún no permite ligarlo a una reserva.
import fs from 'fs';
import path from 'path';
import { checkoutAt, lockedRun } from '../audit/custody';
import { AuditError } from '../audit/schema';
import { readBounded, replaceFile, sanitized } from '../audit/store';
import { parseJsonNoDuplicate } from '../plan/json';
import { MAX_DISPATCHES, MAX_RECORD_BYTES, assertRunId, recordDir } from './dispatch-record';

/** `key` es una huella de sesión e hijo; `update` recibe lo guardado y devuelve lo nuevo. */
export function updateChildState<T>(cwd: string, runId: string, key: string, update: (previous: T | null) => T): T {
    return sanitized(() => {
        assertRunId(runId);
        if (!/^[0-9a-f]{64}$/.test(key)) throw new AuditError('invalid-event', 'child key must be a digest');
        const checkout = checkoutAt(cwd);
        return lockedRun(checkout, runId, (_run, assertHeld) => {
            const directory = recordDir(checkout, runId, true)!;
            const file = path.join(directory, `child-${key}.json`);
            const previous = childUnderLock<T>(directory, key);
            if (previous === null && fs.readdirSync(directory).length >= MAX_DISPATCHES * 8) throw new AuditError('limit-exceeded', 'too many children for one run');
            const next = update(previous);
            if (next !== previous) { assertHeld(); replaceFile(file, `${JSON.stringify(next)}\n`); }
            return next;
        });
    });
}

export function readChildState<T>(cwd: string, runId: string, key: string): T | null {
    return updateChildState<T | null>(cwd, runId, key, (previous) => previous);
}

/** The caller holds the same run lock as the hook writer. */
export function childUnderLock<T>(directory: string, key: string): T | null {
    if (!/^[0-9a-f]{64}$/.test(key)) throw new AuditError('invalid-event', 'child key must be a digest');
    const content = readBounded(path.join(directory, `child-${key}.json`), MAX_RECORD_BYTES);
    if (content === null) return null;
    try { return parseJsonNoDuplicate(content.toString('utf8')) as T; } catch { throw new AuditError('invalid-state', 'a child record is not valid'); }
}
