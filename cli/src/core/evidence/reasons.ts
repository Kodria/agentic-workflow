// cli/src/core/evidence/reasons.ts
//
// Lo que acompaña a cada motivo de rechazo del sello o de la entrega: las rutas del repositorio que
// lo causan, en número acotado, y el paso siguiente.

import { AUDIT_DIR } from '../audit/schema';

export interface ReasonDetail { reason: string; paths: string[]; omitted?: number; next?: string; }

export type ReasonPaths = Map<string, Set<string>>;

const MAX_PATHS = 10;
const MAX_PATH_CHARS = 200;

export function notePaths(found: ReasonPaths, reason: string, ...paths: string[]): void {
    let of = found.get(reason);
    if (of === undefined) found.set(reason, of = new Set());
    for (const file of paths) of.add(file);
}

function nextStep(reason: string, runId: string, closed: boolean): string | undefined {
    const seal = `\`awm cycle seal --run ${runId}\``;
    // Con un sistema de archivos que no distingue mayúsculas, restaurar o confirmar no renombra nada.
    const recase = 'a name that differs only in case needs `git mv`, or deleting the file and checking it out again';
    // Una ejecución cerrada no se reabre.
    const reopen = closed ? 'open a new run with `awm cycle open --flow <id>` and take the change through QA again'
        : `run \`awm cycle reopen --run ${runId}\` to return to execution and QA`;
    const afterSeal = `undo the change, or ${reopen}`;
    const afterSealFile = `undo the change (${recase}), or ${reopen}`;
    const retro = `run \`awm cycle finish --run ${runId} --phase retro\` again`;
    const record = `${AUDIT_DIR}/${runId}.jsonl`;
    const stage = `\`git add -f -- ${record}\``;
    // Una ronda de otra obligación no sustituye a la anterior.
    const same = 'with the same phase, role, lens and scope as the one it replaces';
    const steps: Record<string, string> = {
        'tree-dirty': 'commit or remove these changes, run the sensors on the new commit and seal again',
        'disk-differs-from-commit': 'make these files match the commit (clear skip-worktree or assume-unchanged, then restore or commit them), '
            + `run the sensors and seal again; ${recase} (restoring or committing does not rename it); `
            + 'a checkout filter other than CRLF or Git LFS cannot be sealed',
        'candidate-changed': 'leave the checkout still and seal again',
        'git-unavailable': 'check that Git can read this repository, then try again',
        'sensors-receipt-missing': 'run `awm sensors run` on this commit, then seal again',
        'sensors-receipt-unbound': 'run `awm sensors run` again under this run, then seal',
        'sensors-receipt-failed': 'fix what the sensors report, commit, run them again and have the new commit reviewed',
        'sensors-receipt-invalid': 'run `awm sensors run` again to write a new receipt',
        'sensors-manifest-unversioned': 'commit the sensor manifest and seal again',
        'sensors-mode-invalid': 'configure the sensors of this repository root (`awm sensors init`)',
        'verdicts-missing': 'complete the fidelity and quality-lens (or security) QA reviews of this commit, '
            + 'reserved with `--phase qa --scope branch` (a review of a slice or of a task does not cover them)',
        'review-missing': 'complete at least one independent review of this commit',
        'run-abandoned': 'the run was abandoned and is terminal: open a new run with `awm cycle open --flow <id>` and take the change through QA again',
        'verdict-pending': 'wait for the pending review to return, or reserve a new round',
        'verdict-stale': `reserve a new QA review round on this commit ${same}`,
        'verdict-blocker': `resolve the findings and reserve a new review round ${same}`,
        'identity-not-distinct': 'have reviewers that differ from each other and from the implementers return the reviews',
        'verdict-order': 'run the code-quality review after the specification review',
        'journal-gate': 'run `awm job gate` to see what the journal still requires',
        'journal-corrupt': 'repair the journal of this branch before sealing',
        'plan-invalid': 'name a committed plan under docs/plans that can take the marker, with --plan; a new round of a review replaces the plan it named',
        'plan-mismatch': 'seal with the one plan this run is bound to, its reviews name and their capsules showed; a new round of a review, with the capsule of that plan, replaces the other',
        'plan-marker-unsealed': 'remove the QA marker from the plan and commit: only the seal writes it',
        'policy-invalid': 'fix the write policy and approve it with `awm cycle policy accept`',
        'not-sealed': `seal the run first with ${seal}`,
        'protocol-not-negotiated': 'no configured registry declared quality-evidence/v1 when this run was opened, so it follows the previous flow without a seal; '
            + 'to seal, update the registry (`awm update`) and open a new run with `awm cycle open --flow <id>`',
        'protocol-pair-mismatch': 'restore the CLI and registry this run pinned, then continue with the same run',
        'seal-incomplete': `run ${seal} again to finish it`,
        'seal-lost': reopen,
        'seal-incoherent': reopen,
        'seal-foreign-checkout': `deliver from the checkout that sealed, or ${reopen}`,
        'second-change-record': 'keep a single Change Record',
        'cycle-closed': `the run is closed: ${reopen}`,
        'cycle-not-closed': `run \`awm cycle finish --run ${runId} --phase close\` and commit the run record first`,
        'not-certified': 'a cycle sealed with the limitation not_certified has no certified Change Record; deliver without one',
        'record-not-authorized': 'only the Change Record this cycle adds under docs/changes/ is written; create it with `awm change new <slug>`',
        'record-changed': 'read the record again and send its current digest as priorDigest',
        'record-protected-field': 'keep everything but title, summary_short, manual_validation, risks, rollback and the four body sections; the patch changes',
        'record-invalid': 'send a record that passes `awm change validate`',
        'audit-notice': 'keep this entry exactly once in risks',
        'audit-staged': `unstage it with \`git restore --staged -- ${record}\` (the staged copy would be older than the seal), then seal again`,
        'audit-incomplete': `the record lacks lines the CLI wrote: put the complete file back (\`git show :${record}\`, or a stash); `
            + 'lines that exist nowhere cannot be regenerated, so open a new run with `awm cycle open --flow <id>` and take the change through QA again',
        'audit-uncommitted': `commit the complete record by its exact path: ${stage}, then commit it`,
        'ledger-archive-failed': `make these ledger paths a real file and real directories of the project that can be written, then ${retro}`,
        'audit-unreadable': 'make the run audit record readable (its permissions, or a program holding it open), then try again',
        'plan-write-failed': `make the plan writable, then ${retro}`,
    };
    for (const after of ['history-rewritten', 'technical-change', 'merge-after-seal', 'too-many-commits',
        'plan-changed', 'qa-marker-missing', 'policy-changed', 'sensors-receipt-changed', 'sensors-policy-changed']) steps[after] = afterSeal;
    // Una copia vieja del registro, indexada o recién confirmada, se arregla con la actual.
    steps['audit-foreign'] = `if an older copy of the record was staged or committed, stage the current one with ${stage} (amending that commit); otherwise ${afterSeal}`;
    if (reason === 'forbidden-change') return afterSealFile;
    return steps[reason];
}

/** Un detalle por motivo, en el mismo orden. */
export function detailsFor(reasons: readonly string[], found: ReasonPaths, runId: string, closed = false): ReasonDetail[] {
    return reasons.map((reason) => {
        const all = [...(found.get(reason) ?? [])].sort();
        const paths = all.slice(0, MAX_PATHS).map((file) => (file.length > MAX_PATH_CHARS ? `${file.slice(0, MAX_PATH_CHARS)}...` : file));
        const next = nextStep(reason, runId, closed);
        return { reason, paths, ...(all.length > paths.length ? { omitted: all.length - paths.length } : {}), ...(next === undefined ? {} : { next }) };
    });
}
