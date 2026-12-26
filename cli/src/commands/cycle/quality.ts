// cli/src/commands/cycle/quality.ts
//
// Los verbos de la frontera técnica (diseño §6): `policy propose|accept` define dónde puede escribirse
// después de QA; `seal` sella con lo que ya existe, sin ejecutar nada; `reopen` vuelve a ejecución;
// `apply` y `finish` son las únicas escrituras que el CLI hace por las fases posteriores a QA.
import fs from 'fs';
import { TextDecoder } from 'util';
import { Command } from 'commander';
import { AuditError, isRunId } from '../../core/audit/schema';
import { reopenCycle, sealCycle, type SealOutcome } from '../../core/evidence/approval';
import { readPhaseState } from '../../core/evidence/phase-state';
import { verifyDelivery } from '../../core/evidence/delivery';
import { applyRecord, DELIVERY_DECISIONS, finishClose } from '../../core/evidence/finish';
import { BASE_OPTION_HELP } from '../../core/changes/range';
import { detailsFor } from '../../core/evidence/reasons';
import { assertPair, pinnedPair, suspension } from '../../core/evidence/protocol';
import { applyPatch, finishPhase, type PostQaOutcome } from '../../core/evidence/post-qa';
import { finishRetro } from '../../core/ledger/retro';
import { MAX_POLICY_BYTES, MAX_WRITE_BYTES, acceptPolicy, proposePolicy } from '../../core/evidence/write-policy';
import { parseJsonNoDuplicate } from '../../core/plan/json';

export interface VerbTools {
    guarded: (verb: string, action: () => void | Promise<void>) => Promise<void>;
    required: (value: string | undefined, flag: string) => string;
    emit: (value: unknown) => void;
}

/** Un documento JSON de un archivo corriente y acotado; el diagnóstico no repite ni la ruta ni el contenido. */
export function readDocument(file: string, maxBytes: number): unknown {
    try {
        const stat = fs.statSync(file);
        if (!stat.isFile() || stat.size > maxBytes) throw new Error('not a bounded file');
        return parseJsonNoDuplicate(new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file)));
    } catch {
        throw new AuditError('invalid-event', '--file must be a bounded UTF-8 JSON file without duplicate keys');
    }
}

/** Los motivos de una política inválida no llevan rutas ni entrada: se pueden mostrar. */
function policyFailure<T>(action: () => T): T {
    try {
        return action();
    } catch (error) {
        const message = (error as Error).message;
        if (message.startsWith('invalid workflow policy: ')) throw new AuditError('invalid-event', message);
        throw error;
    }
}

export function registerPolicyVerbs(cycle: Command, { guarded, required, emit }: VerbTools): void {
    const policy = cycle.command('policy').description('paths a project lets the phases after QA write (docs/awm/workflow.json)');

    policy
        .command('propose')
        .description('show the exact change of a proposed policy and its approval digest, writing nothing')
        .requiredOption('--file <path>', 'proposed policy (awm-workflow/v1)')
        .action((options: { file?: string }) => guarded('policy propose', () => {
            emit(policyFailure(() => proposePolicy(process.cwd(), readDocument(required(options.file, '--file'), MAX_POLICY_BYTES))));
        }));

    policy
        .command('accept')
        .description('write and commit the policy the owner approved; run only with their explicit approval')
        .requiredOption('--file <path>', 'the proposed policy that was approved')
        .requiredOption('--approve <digest>', 'digest printed by propose')
        .action((options: { file?: string; approve?: string }) => guarded('policy accept', () => {
            if (readPhaseState(process.cwd()).frozen) throw new AuditError('invalid-state', 'a policy can only be approved before QA');
            const file = required(options.file, '--file');
            const approve = required(options.approve, '--approve');
            emit(policyFailure(() => acceptPolicy(process.cwd(), readDocument(file, MAX_POLICY_BYTES), approve)));
        }));
}

/** Lo que se publica de un sello: identidades y nivel. El detalle queda en el registro local. */
function sealReport(outcome: Extract<SealOutcome, { status: 'sealed' }>): Record<string, unknown> {
    const { approval, warnings, recovered } = outcome;
    return {
        status: 'sealed', level: approval.level, commit: approval.commit, overall: approval.sensors.overall,
        receipt: approval.sensors.receiptDigest, plan: approval.plan?.ref ?? null, recovered, warnings,
    };
}

export function registerSealVerbs(cycle: Command, { guarded, required, emit }: VerbTools): void {
    const run = (value: string | undefined): string => {
        const id = required(value, '--run');
        if (!isRunId(id)) throw new AuditError('invalid-run', '--run must be a lowercase UUID v4');
        return id;
    };

    cycle
        .command('seal')
        .description('seal QA with the verdicts and receipt that already exist; runs no sensor or test')
        .requiredOption('--run <id>', 'run id returned by open')
        .option('--plan <path>', 'plan of this run, when the run does not name one yet')
        .action((options: { run?: string; plan?: string }) => guarded('seal', () => {
            const id = run(options.run);
            // Sin la pareja negociada no hay sello nuevo; con ella cambiada, el ciclo espera a que se restaure.
            const blocked = pinnedPair(process.cwd(), id) === null ? 'protocol-not-negotiated' : suspension(process.cwd(), id) === null ? null : 'protocol-pair-mismatch';
            if (blocked !== null) {
                const [detail] = detailsFor([blocked], new Map(), id);
                const problem = blocked === 'protocol-pair-mismatch' ? ` (${suspension(process.cwd(), id)})` : '';
                emit({ status: 'rejected', reasons: [blocked], details: [{ ...detail, next: `${detail.next}${problem}` }] });
                process.exitCode = 1;
                return;
            }
            const outcome = sealCycle(process.cwd(), run(options.run), options.plan === undefined ? {} : { plan: required(options.plan, '--plan') });
            if (outcome.status === 'rejected') {
                emit({ status: 'rejected', reasons: outcome.reasons, details: outcome.details });
                process.exitCode = 1;
                return;
            }
            for (const warning of outcome.warnings) process.stderr.write(`awm cycle seal: warning: ${warning}\n`);
            if (!outcome.recovered) return emit(sealReport(outcome));
            // Un sello que ya existía no dice nada de lo ocurrido después: se comprueba y se informa.
            const { canDeliver, reasons, details } = verifyDelivery(process.cwd(), run(options.run));
            emit({ ...sealReport(outcome), delivery: { canDeliver, reasons, details } });
            if (!canDeliver) process.exitCode = 1;
        }));

    const outcome = (result: Pick<PostQaOutcome, 'status'>): void => {
        emit(result);
        if (result.status === 'rejected') process.exitCode = 1;
    };
    const writeFailure = (action: () => void): void => {
        try {
            action();
        } catch (error) {
            // Estos motivos no repiten rutas ni contenido.
            const message = (error as Error).message;
            if (/destination|^invalid patch|bounded text/.test(message)) throw new AuditError('invalid-event', message);
            throw error;
        }
    };

    cycle
        .command('apply')
        .description('after the seal, replace one destination the approved policy grants to the phase, or the narrative of the Change Record')
        .requiredOption('--run <id>', 'run id returned by open')
        .requiredOption('--phase <phase>', 'docs, retro or record')
        .requiredOption('--file <path>', 'JSON {path, priorDigest, content}')
        .option('--base <ref>', `record only: ${BASE_OPTION_HELP}`)
        .action((options: { run?: string; phase?: string; file?: string; base?: string }) => guarded('apply', () => {
            const id = run(options.run);
            const phase = required(options.phase, '--phase');
            if (phase !== 'docs' && phase !== 'retro' && phase !== 'record') throw new AuditError('invalid-event', '--phase must be docs, retro or record');
            const { base } = options;
            if (base !== undefined && phase !== 'record') throw new AuditError('invalid-event', '--base only applies to --phase record');
            const patch = readDocument(required(options.file, '--file'), 2 * MAX_WRITE_BYTES);
            writeFailure(() => outcome(phase === 'record' ? applyRecord(process.cwd(), id, patch, base) : applyPatch(process.cwd(), id, phase, patch)));
        }));

    cycle
        .command('finish')
        .description('after the seal, complete a phase: mark the bound plan (retro archives the branch ledger first) or close the run')
        .requiredOption('--run <id>', 'run id returned by open')
        .requiredOption('--phase <phase>', 'docs, retro or close')
        .option('--delivery <decision>', `with close, the chosen delivery: ${DELIVERY_DECISIONS.join(', ')}`)
        .action((options: { run?: string; phase?: string; delivery?: string }) => guarded('finish', () => {
            const id = run(options.run);
            const phase = required(options.phase, '--phase');
            if (phase === 'docs') return outcome(finishPhase(process.cwd(), id, 'docs'));
            if (phase === 'close') {
                const closed = finishClose(process.cwd(), id, { decision: options.delivery });
                if (closed.status === 'applied') for (const warning of closed.warnings) process.stderr.write(`awm cycle finish: warning: ${warning}\n`);
                return outcome(closed);
            }
            if (phase !== 'retro') throw new AuditError('invalid-event', '--phase must be docs, retro or close');
            const result = finishRetro(process.cwd(), id);
            for (const warning of result.warnings) process.stderr.write(`awm cycle finish: warning: ${warning}\n`);
            outcome(result);
        }));

    cycle
        .command('reopen')
        .description('set the seal aside and return explicitly to execution and QA')
        .requiredOption('--run <id>', 'run id returned by open')
        .action((options: { run?: string }) => guarded('reopen', () => {
            const id = run(options.run);
            assertPair(process.cwd(), id);
            emit(reopenCycle(process.cwd(), id));
        }));
}
