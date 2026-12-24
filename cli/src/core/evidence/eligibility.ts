// cli/src/core/evidence/eligibility.ts
//
// La única regla de equivalencia entre lo que se pide y un resultado ya medido
// (diseño §5), para pruebas y sensores. Pura: cada productor traduce su recibo a
// esta forma. Cierra por defecto: lo que no se observó no concede reutilización.
// Que un recibo corresponda (`evidence verify` → `match`) no lo hace reutilizable.
import crypto from 'crypto';

export type ReuseReason =
    | 'hit' | 'missing' | 'ineligible' | 'unknown-inputs' | 'inputs-changed' | 'scope-mismatch'
    | 'guarantee-mismatch' | 'invalid-result' | 'bypass' | 'deferred';

export type ReuseDetail =
    | 'equivalent' | 'no-receipt' | 'bypass-requested' | 'corrupt' | 'unobserved-run' | 'termination' | 'outcome' | 'nothing-ran'
    | 'command' | 'cwd' | 'coverage' | 'guarantee' | 'environment-unknown' | 'environment-changed' | 'inputs-unknown'
    | 'inputs-changed' | 'changed-during-run' | 'baseline';

export interface ReuseDecision { reusable: boolean; reason: ReuseReason; detail: ReuseDetail }

/** The obligation asked for. */
export interface ReuseRequest {
    /** Normalized effective command, or a digest that covers it. */
    command: string;
    /** Normalized directory (or project identity) the command answers for. */
    cwd: string;
    /** `full`, or the identity of a partial selection. A request never accepts a narrower one. */
    scope: string;
    guarantee: string;
    /** `findings`: the caller re-derives the verdict from measured findings (baseline), so a findings run also answers. */
    accepts?: 'success' | 'findings';
    bypass?: boolean;
}

/** What is observed now. `null` means it cannot be observed, which never compares equal. */
export interface ReuseCandidate { environment: string | null; inputs: string | null; baseline: string | null }

/** What was recorded when the result was produced. */
export interface ReuseReceipt {
    command: string;
    cwd: string;
    scope: string;
    guarantee: string;
    environment: string | null;
    inputsBefore: string | null;
    inputsAfter: string | null;
    /** `null` when the result is raw: the current baseline is applied to it afterwards. */
    baseline: string | null;
    /** `null` when the receipt does not record how the process ended. */
    termination: 'exited' | 'signal' | 'timeout' | 'spawn-failed' | null;
    outcome: 'success' | 'findings' | 'error';
    /** False for an empty or synthetic pass: nothing was measured. */
    ran: boolean;
}

/** Variables that change what a tool does with the same files. Only their digest is kept. */
const BEHAVIOUR_ENV = ['CI', 'NODE_ENV', 'NODE_OPTIONS', 'NODE_PATH'] as const;

/** Platform and behaviour variables of this process. Undeclared variables are not observed. */
export function observedEnvironment(env: NodeJS.ProcessEnv = process.env): string {
    const values = BEHAVIOUR_ENV.map((name) => [name, env[name] ?? null]);
    return `sha256:${crypto.createHash('sha256').update(JSON.stringify([process.platform, process.arch, values])).digest('hex')}`;
}

const isObject = (value: unknown): boolean => value !== null && typeof value === 'object' && !Array.isArray(value);

const refuse = (reason: ReuseReason, detail: ReuseDetail): ReuseDecision => ({ reusable: false, reason, detail });

export function decideReuse(request: ReuseRequest, candidate: ReuseCandidate, receipt: ReuseReceipt | 'corrupt' | null): ReuseDecision {
    if (!isObject(request) || typeof request.command !== 'string' || typeof request.cwd !== 'string' || typeof request.scope !== 'string' || typeof request.guarantee !== 'string') {
        throw new Error('decideReuse requires a request with command, cwd, scope and guarantee');
    }
    if (!isObject(candidate)) throw new Error('decideReuse requires a candidate');
    if (receipt !== null && receipt !== 'corrupt' && !isObject(receipt)) throw new Error('decideReuse requires a receipt, "corrupt" or null');

    if (request.bypass === true) return refuse('bypass', 'bypass-requested');
    if (receipt === null) return refuse('missing', 'no-receipt');
    if (receipt === 'corrupt') return refuse('invalid-result', 'corrupt');

    if (receipt.scope !== request.scope) return refuse('scope-mismatch', 'coverage');
    if (receipt.command !== request.command) return refuse('scope-mismatch', 'command');
    if (receipt.cwd !== request.cwd) return refuse('scope-mismatch', 'cwd');
    if (receipt.guarantee !== request.guarantee) return refuse('guarantee-mismatch', 'guarantee');

    const answers = receipt.outcome === 'success' || (receipt.outcome === 'findings' && request.accepts === 'findings');
    if (!answers) return refuse('invalid-result', 'outcome');
    if (receipt.termination === null) return refuse('ineligible', 'unobserved-run');
    if (receipt.termination !== 'exited') return refuse('invalid-result', 'termination');
    if (receipt.ran !== true) return refuse('invalid-result', 'nothing-ran');

    if (receipt.environment === null || candidate.environment === null) return refuse('unknown-inputs', 'environment-unknown');
    if (receipt.environment !== candidate.environment) return refuse('inputs-changed', 'environment-changed');
    if (receipt.inputsBefore === null || candidate.inputs === null) return refuse('unknown-inputs', 'inputs-unknown');
    if (receipt.inputsAfter === null) return refuse('ineligible', 'unobserved-run');
    if (receipt.inputsAfter !== receipt.inputsBefore) return refuse('inputs-changed', 'changed-during-run');
    if (receipt.inputsBefore !== candidate.inputs) return refuse('inputs-changed', 'inputs-changed');
    if (receipt.baseline !== candidate.baseline) return refuse('inputs-changed', 'baseline');
    return { reusable: true, reason: 'hit', detail: 'equivalent' };
}
