// cli/src/core/evidence/capsule-paths.ts
//
// Adónde lleva de verdad una ruta. Los permisos por rol se aplican al destino además de a
// lo escrito: un directorio enlazado no puede dar otro nombre a un plan o al estado local.
import fs from 'fs';
import path from 'path';

/** La ruta relativa al repo a la que resuelve `file`, con `/`; `null` si no existe o sale de él. */
function realWithin(root: string, file: string): string | null {
    try {
        const inside = path.relative(fs.realpathSync.native(root), fs.realpathSync.native(path.join(root, file)));
        if (inside === '' || inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) return null;
        return inside.split(path.sep).join('/');
    } catch {
        return null;
    }
}

/** Los nombres de un mismo sitio: el escrito y, si es otro, el de su destino. */
export function pathForms(root: string, file: string): string[] {
    const real = realWithin(root, file);
    return real === null || real === file ? [file] : [file, real];
}

/**
 * Si `file` es uno de esos sitios o está dentro. Sin distinguir mayúsculas, porque en
 * Windows y macOS nombran lo mismo: solo sirve para vedar, nunca para conceder.
 */
export function isWithin(file: string, places: readonly string[]): boolean {
    const folded = file.toLowerCase();
    return places.some((place) => folded === place.toLowerCase() || folded.startsWith(`${place.toLowerCase()}/`));
}
