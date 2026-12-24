// src/core/guarded-read.ts
//
// Modulo HOJA (solo fs, path y fs-identity): la lectura de un archivo semi-confiable
// que usan discovery.ts y registries.ts. Vive aparte porque discovery ya importa
// registries, y duplicar la guarda es como una copia se endurece y la otra no.
import fs from 'fs';
import path from 'path';
import { isObservableInode } from './fs-identity';

function inspectDirectory(parent: string, expected?: fs.BigIntStats): fs.BigIntStats {
    const stat = fs.lstatSync(parent, { bigint: true });
    if (stat.isSymbolicLink()) throw new Error(`${parent}: must not be a symbolic link`);
    if (!stat.isDirectory()) throw new Error(`${parent}: must be a directory`);
    if (typeof stat.dev !== 'bigint' || typeof stat.ino !== 'bigint' || !isObservableInode(stat.ino)) {
        throw new Error(`${parent}: directory identity is unobservable`);
    }
    if (expected && (stat.dev !== expected.dev || stat.ino !== expected.ino)) {
        throw new Error(`${parent}: directory identity changed after inspection`);
    }
    return stat;
}

/**
 * CTX-CONSTITUTION-052: ata la hoja inspeccionada a su cadena de padres observable,
 * la abre sin seguir symlinks y exige la misma identidad, tipo y tamaño antes de
 * entregar el descriptor a `read`. Lanza ante cualquier duda; devuelve `null` solo
 * si la hoja no existe.
 */
export function readGuardedFile<T>(file: string, read: (descriptor: number, size: bigint) => T, maxBytes?: number): T | null {
    const absolute = path.resolve(file);
    const parents: string[] = [];
    for (let parent = path.dirname(absolute); ; parent = path.dirname(parent)) {
        parents.unshift(parent);
        if (parent === path.dirname(parent)) break;
    }
    const inspectedParents = parents.map(parent => ({ path: parent, stat: inspectDirectory(parent) }));
    const validateParents = (): void => {
        for (const parent of inspectedParents) inspectDirectory(parent.path, parent.stat);
    };
    let inspected: fs.BigIntStats;
    try {
        inspected = fs.lstatSync(file, { bigint: true });
    } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
        throw error;
    }
    // A parent swapped before leaf lstat must not establish a new trusted identity.
    validateParents();
    if (inspected.isSymbolicLink()) throw new Error('must not be a symbolic link');
    if (!inspected.isFile()) throw new Error('must be a regular file');
    if (typeof inspected.dev !== 'bigint' || typeof inspected.ino !== 'bigint'
        || typeof inspected.size !== 'bigint'
        || !isObservableInode(inspected.ino) || inspected.size < 0n) {
        throw new Error('file identity or size is unobservable');
    }
    if (maxBytes !== undefined && inspected.size > BigInt(maxBytes)) throw new Error('file exceeds maximum size');
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
    const fd = fs.openSync(file, flags);
    try {
        const opened = fs.fstatSync(fd, { bigint: true });
        if (!opened.isFile()) throw new Error('must be a regular file');
        if (opened.dev !== inspected.dev || opened.ino !== inspected.ino || opened.size !== inspected.size) {
            throw new Error('file identity or size changed after inspection');
        }
        // Reject substitutions observable after open, while retaining descriptor authority.
        validateParents();
        return read(fd, opened.size);
    } finally {
        fs.closeSync(fd);
    }
}

/** Exactamente los bytes del tamaño inspeccionado; `null` solo si la hoja no existe. */
export function readGuardedBytes(
    file: string, maxBytes: number, changed: () => Error = () => new Error('file changed while being read'),
): Buffer | null {
    return readGuardedFile(file, (descriptor, size) => {
        const content = Buffer.alloc(Number(size));
        for (let offset = 0; offset < content.length;) {
            const read = fs.readSync(descriptor, content, offset, content.length - offset, offset);
            if (read === 0) throw changed();
            offset += read;
        }
        return content;
    }, maxBytes);
}
