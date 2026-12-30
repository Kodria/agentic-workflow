// cli/src/core/evidence/capsule-retrieval.ts
//
// La recuperación que pide un `NEEDS_CONTEXT`: cada ID o ruta se resuelve con los permisos del
// rol, y la invocación recuerda qué pidió sin guardar texto.
import path from 'path';
import { isSourceId, opaqueRef } from '../audit/schema';
import { isRegularFileInside } from '../changes/fs-safe';
import { execGit } from '../changes/git-env';
import { fileDigest, unhashed } from './capsule-files';
import type { RoleAccess } from './capsule-paths';
import { sourceLine, sourcePath, type VerifiedPlan } from './capsule-plan';
import { ALLOW, type CapsuleRole } from './capsule-request';
import type { ObligationState, RetrievalEntry } from './capsule-state';

/** Lotes recuperados cuyo detalle se conserva; la cuenta de peticiones sigue. */
const MAX_BATCHES = 4;
const REQUIREMENT = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*(?:\.[A-Z0-9]+(?:-[A-Z0-9]+)*)*$/;

export interface RetrievalContext {
    root: string; plan: VerifiedPlan; role: CapsuleRole; requirements: readonly string[]; cards: readonly string[]; access: RoleAccess;
}

export interface Resolved { entry: RetrievalEntry; line: string | null; unhashed?: boolean; }

/** Resuelve un ID o ruta pedida, con los mismos permisos del rol que la entrega inicial. */
function retrieve(ref: string, context: RetrievalContext): Resolved {
    const { root, plan, role, access } = context;
    const allow = ALLOW[role];
    const answer = (source: string, result: RetrievalEntry['result'], text: string | null = null): Resolved =>
        ({ entry: { ref, source, result }, line: text });
    // Lo pedido es texto del rol: con separadores podría pasar por un campo o una columna de la cápsula.
    if (/[\s|:]/.test(ref)) return { entry: { ref: opaqueRef(ref), source: 'unknown', result: 'not-found' }, line: null };
    // Manifest membership authorizes lookup independently of the narrower telemetry vocabulary.
    const source = plan.manifest.sources.find(item => item.id === ref);
    const named: boolean = isSourceId(ref);
    if (source || named) {
        if (source || ref.startsWith('SRC')) {
            if (!source) return answer('unknown', 'not-found');
            if (!access.readable(source.path, source.id)) return answer(plan.external?.documents.has(source.path) ? 'withheld' : source.path, 'denied');
            return answer(sourcePath(plan, source.path), 'resolved', sourceLine(plan, source));
        }
        const card = context.cards.find((item) => item.startsWith(`${ref} | `));
        return card === undefined ? answer('unknown', 'not-found') : answer(card.split(' | ')[1], 'resolved', card);
    }
    if (REQUIREMENT.test(ref) && plan.manifest.requirements.includes(ref)) {
        return allow.clauses && context.requirements.includes(ref) ? answer(plan.path, 'resolved') : answer('requirement', 'denied');
    }
    if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(ref)) {
        try { execGit(root, ['cat-file', '-e', `${ref}^{commit}`], { stderr: 'ignore' }); } catch { return answer('unknown', 'not-found'); }
        return answer(ref, 'resolved', `commit | ${ref} | ${ref}`);
    }
    const file = path.posix.normalize(ref.replace(/\\/g, '/'));
    if (plan.external && (access.local(file) || plan.external.documents.has(file))) {
        return { entry: { ref: opaqueRef(ref), source: 'withheld', result: 'denied' }, line: null };
    }
    if (access.local(file) || !access.readable(file)) return answer(ref, 'denied');
    if (!isRegularFileInside(root, file)) return answer('unknown', 'not-found');
    const digest = fileDigest(path.join(root, file));
    return { ...answer(file, 'resolved', `file | ${file} | ${digest}`), unhashed: unhashed(digest) };
}

/** Lo denegado o no encontrado no es una identidad: se guarda su huella, nunca el texto del rol. */
function remembered(entry: RetrievalEntry, plan: VerifiedPlan): RetrievalEntry {
    const identity: boolean = isSourceId(entry.ref) || plan.manifest.requirements.includes(entry.ref);
    if (entry.result === 'resolved' || identity) return entry;
    return { ref: entry.ref.startsWith('sha256:') ? entry.ref : opaqueRef(entry.ref), source: entry.result === 'denied' ? 'withheld' : 'unknown', result: entry.result };
}

export interface Recall {
    /** Lo pedido en la invocación, en orden. */
    history: RetrievalEntry[];
    /** Las respuestas, resueltas ahora. */
    retrieved: Resolved[];
    /** Lo que se guarda de la invocación. */
    batches: RetrievalEntry[][];
    requests: number;
}

/**
 * Suma este lote a la invocación abierta. Un dictamen acreditado la cierra; también un candidato
 * nuevo, salvo que se esté recuperando para él.
 */
export function recall(known: ObligationState | undefined, now: { verdicts: number; candidate: string; refs: readonly string[] }, context: RetrievalContext): Recall {
    const { refs } = now;
    const fresh = known === undefined || known.verdicts !== now.verdicts || (refs.length === 0 && known.candidate !== now.candidate);
    const current = fresh ? { batches: [], requests: 0 } : { batches: known.batches, requests: known.requests ?? known.batches.length };
    const resolved = refs.map((ref) => retrieve(ref, context));
    const batch = resolved.map(({ entry }) => remembered(entry, context.plan));
    const repeated: Resolved[] = [];
    const history = current.batches.flat().map((entry) => {
        if (entry.result !== 'resolved') return entry;
        const item = retrieve(entry.ref, context);
        repeated.push(item);
        return context.plan.external ? item.entry : entry;
    });
    return {
        history: [...history, ...resolved.map(({ entry }) => entry)],
        // Las líneas y cláusulas de lotes anteriores se vuelven a resolver: no se guardó su texto.
        retrieved: [...repeated, ...resolved],
        batches: (refs.length === 0 ? current.batches : [...current.batches, batch]).slice(-MAX_BATCHES),
        requests: current.requests + (refs.length === 0 ? 0 : 1),
    };
}
