// cli/src/core/evidence/eligibility.ts
//
// La única regla sobre reutilizar un resultado ya medido (diseño §5, enmienda
// 24-12-2026): ninguno satisface otra obligación. El CLI no puede enumerar todo lo
// que lee una herramienta (configuración que importa o extiende, archivos ignorados,
// instalaciones, entorno, servicios), así que cada solicitud ejecuta y declara aquí
// por qué. Que un recibo corresponda (`evidence verify` → `match`) no lo hace
// reutilizable.

/** Why no earlier result answers: a closed vocabulary. */
export type ReuseDetail = 'arbitrary-command' | 'inputs-not-enumerable' | 'no-input-contract';

export type ReuseDecision =
    | { reusable: false; reason: 'unknown-inputs'; detail: ReuseDetail }
    /** Nothing ran, so there is no result to speak of. */
    | { reusable: false; reason: 'deferred' };

/** What was asked for: an arbitrary command, or a configured sensor. */
export type ReuseSubject =
    | { control: 'command' }
    | { control: 'sensor'; ran: boolean; declaresInputs: boolean };

const unknownInputs = (detail: ReuseDetail): ReuseDecision => ({ reusable: false, reason: 'unknown-inputs', detail });

export function decideReuse(subject: ReuseSubject): ReuseDecision {
    if (subject?.control === 'command') return unknownInputs('arbitrary-command');
    if (subject?.control !== 'sensor' || typeof subject.ran !== 'boolean' || typeof subject.declaresInputs !== 'boolean') {
        throw new Error('decideReuse requires a command, or a sensor that says whether it ran and declares inputs');
    }
    if (!subject.ran) return { reusable: false, reason: 'deferred' };
    // Declared patterns say what to watch, not everything the tool reads.
    return unknownInputs(subject.declaresInputs ? 'inputs-not-enumerable' : 'no-input-contract');
}
