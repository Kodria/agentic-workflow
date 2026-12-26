// cli/src/core/evidence/capsule-files.ts
//
// Lectura acotada de los archivos que una cápsula nombra, y su huella.
import fs from 'fs';
import { sha256 } from '../audit/schema';

const MAX_FILE_BYTES = 1024 * 1024;

export function readBytes(file: string): Buffer | null {
    try {
        const stat = fs.statSync(file);
        return stat.isFile() && stat.size <= MAX_FILE_BYTES ? fs.readFileSync(file) : null;
    } catch {
        return null;
    }
}

export const readText = (file: string): string | null => readBytes(file)?.toString('utf8') ?? null;

/** La huella de los bytes tal cual; lo que no la tiene se nombra y amplía. */
export function fileDigest(file: string): string {
    const content = readBytes(file);
    if (content !== null) return `sha256:${sha256(content)}`;
    return fs.existsSync(file) ? 'unreadable' : 'absent';
}

export const unhashed = (digest: string): boolean => !digest.startsWith('sha256:');
