// cli/src/core/evidence/capsule-paths.ts
//
// Adónde lleva de verdad una ruta. Los permisos por rol se aplican al destino además de a
// lo escrito: un directorio enlazado no puede dar otro nombre a un plan o al estado local.
import fs from 'fs';
import path from 'path';
import { isPlanFile, type VerifiedPlan } from './capsule-plan';
import { ALLOW, type CapsuleRole } from './capsule-request';

/** Ni el registro de la ejecución ni el estado local (recibos de otros roles) se piden. */
const LOCAL_STATE = ['.git', '.awm', 'docs/awm/audit'];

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
function pathForms(root: string, file: string): string[] {
    const real = realWithin(root, file);
    return real === null || real === file ? [file] : [file, real];
}

/**
 * Si `file` es uno de esos sitios o está dentro. Sin distinguir mayúsculas, porque en
 * Windows y macOS nombran lo mismo: solo sirve para vedar, nunca para conceder.
 */
function isWithin(file: string, places: readonly string[]): boolean {
    const folded = file.toLowerCase();
    return places.some((place) => folded === place.toLowerCase() || folded.startsWith(`${place.toLowerCase()}/`));
}

export interface RoleAccess {
    /** El rol no puede pedir esta ruta, ni por este nombre ni por aquello a lo que lleva. */
    readable: (file: string, sourceId?: string) => boolean;
    /** Puede nombrarse un archivo que Git da por cambiado. */
    disclosed: (file: string) => boolean;
    /** Registro de la ejecución o estado local. */
    local: (file: string) => boolean;
}

/**
 * En `docs/plans` cada rol recibe lo suyo: el plan solo si el contrato se lo permite; las fuentes
 * de diseño del alcance, además, calidad de código, que necesita sus restricciones. Otro plan, nunca.
 */
export function roleAccess(root: string, role: CapsuleRole, plan: VerifiedPlan, sources: ReadonlyArray<{ path: string; id?: string }>): RoleAccess {
    const external = (file: string): boolean => plan.external?.documents.has(file) === true;
    const forms = (file: string): string[] => external(file) ? [file] : pathForms(root, file);
    const allow = ALLOW[role];
    const planTree = [...forms('docs/plans'), ...forms(plan.path)];
    const declared = sources.map((source) => source.path);
    const granted = new Set(allow.plan ? [plan.path, ...declared].flatMap(forms)
        : role === 'code-quality' ? declared.filter((file) => !isPlanFile(root, plan, file)).flatMap(forms) : []);
    const permitted = (file: string): boolean => granted.has(file) || (!external(file) && !isWithin(file, planTree));
    const state = LOCAL_STATE.flatMap(forms);
    return {
        readable: (file, id) => {
            if (external(file) && id !== undefined && !sources.some((source) => source.path === file && source.id === id)) return false;
            return forms(file).every(permitted);
        },
        // Git no lista nada a través de un enlace: a lo que cambió le basta su propio nombre.
        disclosed: (file) => allow.plan || granted.has(file) || !isWithin(file, planTree),
        local: (file) => forms(file).some((form) => isWithin(form, state)),
    };
}
