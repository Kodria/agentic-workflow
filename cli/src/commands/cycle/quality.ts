// cli/src/commands/cycle/quality.ts
//
// `awm cycle policy propose|accept`: los verbos que definen dónde puede escribirse después de QA
// (diseño §6.1). Proponer no escribe ni concede nada; aceptar exige la huella que el dueño vio.
import fs from 'fs';
import { TextDecoder } from 'util';
import { Command } from 'commander';
import { AuditError } from '../../core/audit/schema';
import { readPhaseState } from '../../core/evidence/phase-state';
import { MAX_POLICY_BYTES, acceptPolicy, proposePolicy } from '../../core/evidence/write-policy';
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
