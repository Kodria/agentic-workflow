// cli/src/core/evidence/capsule-request.ts
//
// Lo que se puede pedir a una cápsula y qué recibe cada rol. Los roles y sus permisos son los
// de la tabla «Role Allowlists» del contrato normativo del registry.
import { AuditError, REVIEW_LENSES } from '../audit/schema';

export const CAPSULE_ROLES = ['implementer', 'specification', 'code-quality', 'fidelity', 'quality-lens', 'design-fidelity'] as const;
export type CapsuleRole = typeof CAPSULE_ROLES[number];

export interface Allow {
    scope: 'slice' | 'branch' | 'either';
    /** Cláusulas exactas de los requisitos del alcance. */
    clauses: boolean;
    /** Restricciones declaradas en el plan (casos límite) sin el plan completo. */
    constraints: boolean;
    /** Fuentes del plan y referencias a sus secciones, de entrada. */
    planSources: boolean;
    /** Si el plan y sus documentos pueden llegar a este rol, incluso al ampliar. */
    plan: boolean;
    report: boolean;
    design: boolean;
}

export const ALLOW: Record<CapsuleRole, Allow> = {
    implementer: { scope: 'slice', clauses: true, constraints: true, planSources: true, plan: true, report: false, design: true },
    specification: { scope: 'slice', clauses: true, constraints: true, planSources: true, plan: true, report: true, design: false },
    'code-quality': { scope: 'slice', clauses: false, constraints: true, planSources: false, plan: false, report: false, design: false },
    fidelity: { scope: 'branch', clauses: true, constraints: false, planSources: true, plan: true, report: false, design: false },
    'quality-lens': { scope: 'branch', clauses: false, constraints: false, planSources: false, plan: false, report: false, design: false },
    'design-fidelity': { scope: 'either', clauses: false, constraints: false, planSources: false, plan: false, report: false, design: true },
};

/** La corrección de un hallazgo registrado en el journal, ya resuelta por quien lo lee. */
export interface JournalRepair {
    verdictId: string; obligationId: string; reviewer: 'specification' | 'code-quality';
    /** Huella del árbol que el dictamen juzgó. */
    judged: string;
    /** Obligaciones del journal cuya evidencia hay que renovar. */
    renew: string[];
    /** Alguna de ellas es de otra tarea que la del hallazgo. */
    beyondTask: boolean;
}

export interface CapsuleRequest {
    role: string; slice?: string; branch?: boolean; plan?: string; base?: string; lens?: string;
    report?: string; design?: readonly string[]; context?: readonly string[];
    /** Los ID que pidió un `NEEDS_CONTEXT`, todos en un lote. */
    retrieve?: readonly string[];
    /** Revisión nativa cuyos hallazgos se corrigieron. */
    repairs?: string;
    journal?: JournalRepair;
    dispatch?: string;
}

const MAX_REFS = 64;
const MAX_VALUE_LENGTH = 1024;

export const usage = (message: string): AuditError => new AuditError('invalid-event', message);

/** Un valor de quien llama que se va a escribir en la cápsula: una línea, sin poder imitar un campo. */
export function line(value: string, flag: string): string {
    if (typeof value !== 'string' || value.length === 0 || value.length > MAX_VALUE_LENGTH || /[\u0000-\u001f\u007f\u2028\u2029]/.test(value)) {
        throw usage(`${flag} must be one short line`);
    }
    return value;
}

export function checkRequest(request: CapsuleRequest): CapsuleRole {
    const role = request.role as CapsuleRole;
    if (!CAPSULE_ROLES.includes(role)) throw usage('--role is not a capsule role');
    const allow = ALLOW[role];
    const branch = request.branch === true;
    if (branch === (request.slice !== undefined)) throw usage('a capsule takes exactly one of --slice or --branch');
    if (allow.scope === 'slice' && branch) throw usage(`the ${role} capsule is scoped with --slice`);
    if (allow.scope === 'branch' && !branch) throw usage(`the ${role} capsule is scoped with --branch`);
    if (request.report !== undefined && !allow.report) throw usage(`the ${role} role does not receive the implementer report`);
    if ((request.design?.length ?? 0) > 0 && !allow.design) throw usage(`the ${role} role does not receive design artifacts`);
    if (role === 'design-fidelity' && (request.design?.length ?? 0) === 0) throw usage('design-fidelity applies only to declared --design artifacts');
    if (request.lens !== undefined && !(REVIEW_LENSES as readonly string[]).includes(request.lens)) throw usage('--lens is not an accepted value');
    for (const [flag, values] of [['--design', request.design], ['--context', request.context], ['--retrieve', request.retrieve]] as const) {
        if ((values?.length ?? 0) > MAX_REFS) throw new AuditError('limit-exceeded', `too many ${flag} values`);
        for (const value of values ?? []) line(value, flag);
    }
    if (request.report !== undefined) line(request.report, '--report');
    return role;
}
