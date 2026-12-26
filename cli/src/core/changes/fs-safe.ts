import fs from 'fs';
import path from 'path';
import { isSafeRelativePath } from './text-safety';

// Read-only filesystem checks. No import of the write-capable record-io: the pure record validator depends on this module.

/** True when `name` is listed in `parent` exactly as spelled: on a case-insensitive file system `stat` also finds other spellings. */
/** Listados ya leídos, para quien comprueba muchos archivos de una misma pasada. */
export type Listings = Map<string, ReadonlySet<string>>;

function listedAs(parent: string, name: string, listings: Listings): boolean {
    try {
        let names = listings.get(parent);
        if (names === undefined) listings.set(parent, names = new Set(fs.readdirSync(parent)));
        return names.has(name);
    } catch {
        return false;
    }
}

/**
 * True when every segment of `rel` appears in its directory listing as given (Unicode composition aside: some file systems
 * store another form). On a case-insensitive file system a path still opens after a rename that only changed its case.
 */
export function isSpelledAsListed(root: string, rel: string, listings: Listings): boolean {
    let parent = root;
    for (const segment of rel.split('/')) {
        if (!listedAs(parent, segment, listings)) {
            const wanted = segment.normalize('NFC');
            if (![...(listings.get(parent) ?? [])].some((name) => name.normalize('NFC') === wanted)) return false;
        }
        parent = path.join(parent, segment);
    }
    return true;
}

/**
 * A repo-relative path naming a regular file (not a link) that lies inside `root` once every link on the way is resolved, and
 * whose every segment is spelled exactly as on disk (so the answer is the same on a case-insensitive file system as on Linux,
 * where the validation of the committed record will run). Never throws.
 */
export function isRegularFileInside(root: string, rel: string, listings: Listings = new Map()): boolean {
    if (typeof root !== 'string' || !isSafeRelativePath(rel)) return false;
    const segments = rel.split('/');
    const abs = path.join(root, ...segments);
    try {
        if (!fs.lstatSync(abs).isFile()) return false;
        const inside = path.relative(fs.realpathSync.native(root), fs.realpathSync.native(abs));
        if (inside === '' || inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) return false;
        let parent = root;
        for (const segment of segments) {
            if (!listedAs(parent, segment, listings)) return false;
            parent = path.join(parent, segment);
        }
        return true;
    } catch {
        return false;
    }
}
