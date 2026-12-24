import { Command } from 'commander';
import {
    addEntry, listEntries, listDeferredOpen, resolveById, resolveAllWithSignature,
    recurring, archiveLedger, detectBranch, generateLedgerEntryId,
} from '../../core/ledger/store';
import { addReviewRecord, attribute, listReviews } from '../../core/ledger/reviews';
import { DEFECT_CLASS, DEFERRED_REASONS, LEDGER_REF, RESOLVED_HOWS, REVIEW_RESULTS } from '../../core/ledger/types';
import { observeEvent } from '../../core/audit/binding';
import { isModelId, isPhaseRef, opaqueRef } from '../../core/audit/schema';
import { operationOf } from '../../core/audit/events';
import type {
    LedgerEntry, Polarity, LedgerClass, Severity, DeferredReason, ResolvedHow,
} from '../../core/ledger/types';

interface AddOpts {
    branch?: string; polarity: Polarity; class: LedgerClass; signature: string;
    severity: Severity; desc: string; ref?: string; phase?: string; sourceSkill?: string;
    defectClass?: string; deferred?: string;
    run?: string; review?: string; findingId?: string; round?: string; exposure?: string;
}

interface ReviewOpts {
    branch?: string; review: string; run?: string; phase?: string; scope?: string; role?: string; lens?: string; round?: string;
    reviewedVersion?: string; requestedModel?: string; result?: string; findingCount?: string; observedModel?: string;
}

interface ResolveOpts {
    branch?: string;
    id?: string;
    allWithSignature?: string;
    how: string;
    cause?: string;
}

function archiveLabel(): string {
    return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '');
}

function parseDeferredReason(value: string): DeferredReason {
    if ((DEFERRED_REASONS as readonly string[]).includes(value)) return value as DeferredReason;
    throw new Error(`--deferred requires one of: ${DEFERRED_REASONS.join(' | ')}`);
}

function parseResolvedHow(value: string): ResolvedHow {
    if ((RESOLVED_HOWS as readonly string[]).includes(value)) return value as ResolvedHow;
    throw new Error(`--how requires one of: ${RESOLVED_HOWS.join(' | ')}`);
}

// R1a's own retro: across this session, reviewer subagents repeatedly verified
// this command's flags by issuing a live `ledger add` with a placeholder
// --desc ("test", "test-check", "test-x", ...) instead of reading --help,
// polluting the real branch ledger at least six separate times despite
// explicit prompt instructions not to. --help already documents every flag —
// the missing piece was a structural backstop, since prompt text alone kept
// failing to prevent it. This denylist catches the exact placeholder shapes
// observed; it is not a general anti-test-data filter.
const PLACEHOLDER_DESC = /^(test|test[-_]?\w{0,10}|placeholder|foo|bar|example|todo|tbd)$/i;

/** A flag value that starts like a flag means the value was left out. */
function flag(value: string | undefined, name: string): string | undefined {
    if (value !== undefined && (value.length === 0 || value.startsWith('--'))) throw new Error(`${name} requires a value`);
    return value;
}

function integer(value: string | undefined, name: string): number | undefined {
    if (flag(value, name) === undefined) return undefined;
    if (!/^\d{1,6}$/.test(value!)) throw new Error(`${name} requires a non-negative integer`);
    return Number(value);
}

const AUDIT_ROLES = ['implementer', 'specification', 'code-quality', 'fidelity', 'quality-lens', 'design-fidelity', 'security', 'controller'];
const AUDIT_LENSES = ['security', 'robustness', 'performance', 'maintainability', 'integration', 'testing', 'architecture', 'design', 'general'];
const within = (allowed: string[], value: string | undefined): string | undefined =>
    (value === undefined ? undefined : allowed.includes(value) ? value : 'other');

/**
 * Declaración del agente en el registro de la ejecución. De mejor esfuerzo: el
 * ledger ya quedó escrito y un sumidero que falla no cambia la salida (OBS-02).
 */
function declare(cwd: string, runId: string | undefined, type: string, operationId: string, data: Record<string, unknown>, phase?: string): void {
    if (runId === undefined) return;
    try {
        // A phase the record's vocabulary does not admit is left out rather than losing the fact.
        observeEvent(cwd, runId, { type, operationId: operationOf(`ledger ${type}`, operationId), phase: isPhaseRef(phase) ? phase : undefined, data });
    } catch {
        process.stderr.write('awm ledger: the run record was not updated\n');
    }
}

function registerReviewCommands(ledger: Command): void {
    const review = ledger.command('review').description('record the start and end of one review, findings or not');
    const branchOf = (opts: { branch?: string }): string => opts.branch ?? detectBranch(process.cwd());

    review
        .command('start')
        .description('record that a review was exposed to one version')
        .requiredOption('--review <id>', 'review id')
        .requiredOption('--phase <phase>', 'lifecycle phase')
        .requiredOption('--scope <scope>', 'slice or scope reviewed')
        .requiredOption('--role <role>', 'reviewer role')
        .option('--lens <lens>', 'quality lens')
        .option('--round <n>', 'review round', '1')
        // Not `--version`: the program's own version flag swallows it before this command sees it.
        .option('--reviewed-version <digest>', 'candidate digest (sha256:...) or commit reviewed')
        .option('--requested-model <id>', 'model the review was requested with')
        .option('--run <id>', 'also declare it in the run record')
        .option('--branch <branch>', 'override branch (default: git current branch)')
        .action((opts: ReviewOpts) => {
            const cwd = process.cwd();
            const record = addReviewRecord(cwd, branchOf(opts), {
                event: 'start', reviewId: flag(opts.review, '--review'), at: new Date().toISOString(), runId: flag(opts.run, '--run'),
                phase: flag(opts.phase, '--phase'), scope: flag(opts.scope, '--scope'), role: flag(opts.role, '--role'),
                lens: flag(opts.lens, '--lens'), round: integer(opts.round, '--round'), version: flag(opts.reviewedVersion, '--reviewed-version'),
                requestedModel: flag(opts.requestedModel, '--requested-model'),
            });
            declare(cwd, record.runId, 'review.start', record.reviewId, {
                reviewId: record.reviewId, role: within(AUDIT_ROLES, record.role), lens: within(AUDIT_LENSES, record.lens), round: record.round,
                candidateDigest: record.version?.startsWith('sha256:') ? record.version : undefined, scope: record.scope,
                requestedModel: isModelId(record.requestedModel) ? record.requestedModel : undefined,
            }, record.phase);
        });

    review
        .command('end')
        .description('record how a review ended: clean, with findings or interrupted')
        .requiredOption('--review <id>', 'review id')
        .requiredOption('--result <result>', REVIEW_RESULTS.join(' | '))
        .option('--finding-count <n>', 'findings reported')
        .option('--observed-model <id>', 'model the host reported')
        .option('--run <id>', 'also declare it in the run record')
        .option('--branch <branch>', 'override branch (default: git current branch)')
        .action((opts: ReviewOpts) => {
            const result = flag(opts.result, '--result');
            if (!(REVIEW_RESULTS as readonly string[]).includes(result!)) throw new Error(`--result requires one of: ${REVIEW_RESULTS.join(' | ')}`);
            const cwd = process.cwd();
            const branch = branchOf(opts);
            const reviewId = flag(opts.review, '--review')!;
            const started = listReviews(cwd, branch).find((item) => item.reviewId === reviewId);
            const runId = flag(opts.run, '--run') ?? started?.runId ?? undefined;
            const record = addReviewRecord(cwd, branch, {
                event: 'end', reviewId, at: new Date().toISOString(), runId, result,
                findingCount: integer(opts.findingCount, '--finding-count'), observedModel: flag(opts.observedModel, '--observed-model'),
            });
            declare(cwd, record.runId, 'review.end', record.reviewId, {
                reviewId: record.reviewId, outcome: record.result, findingCount: record.findingCount ?? (record.result === 'clean' ? 0 : undefined),
                observedModel: isModelId(record.observedModel) ? record.observedModel : undefined,
            }, started?.phase ?? undefined);
        });

    ledger
        .command('reviews')
        .description('print every recorded review with its round, version and state as JSON')
        .option('--all', 'include archived ledgers of the branch')
        .option('--branch <branch>', 'override branch (default: git current branch)')
        .action((opts: { branch?: string; all?: boolean }) => {
            process.stdout.write(JSON.stringify(listReviews(process.cwd(), branchOf(opts), { archived: opts.all }), null, 2) + '\n');
        });

    ledger
        .command('attribution')
        .description('print which confirmed causes reviews shared or found alone on a common version')
        .option('--branch <branch>', 'override branch (default: git current branch)')
        .action((opts: { branch?: string }) => {
            const cwd = process.cwd();
            const branch = branchOf(opts);
            const rows = attribute(listEntries(cwd, branch), listReviews(cwd, branch));
            process.stdout.write(JSON.stringify(rows, null, 2) + '\n');
        });
}

export function registerLedgerCommand(program: Command): void {
    const ledger = program.command('ledger').description('persistent per-branch findings ledger (working memory for harness-retro)');

    ledger
        .command('add')
        .description('append a finding or win to the current branch ledger')
        .requiredOption('--polarity <polarity>', 'win | finding')
        .requiredOption('--class <class>', 'structural | logica | proceso | seguridad')
        .requiredOption('--signature <slug>', 'dedup key for recurrence grouping')
        .requiredOption('--severity <severity>', 'blocker | important | minor | info')
        .requiredOption('--desc <text>', 'one-line description')
        .option('--ref <ref>', 'file:line or PR/commit reference')
        .option('--phase <phase>', 'lifecycle phase', 'unknown')
        .option('--source-skill <skill>', 'emitting skill', 'unknown')
        .option('--defect-class <id>', 'reusable lowercase kebab-case defect class')
        .option('--deferred <reason>', `mark deferred: ${DEFERRED_REASONS.join(' | ')}`)
        .option('--review <id>', 'review that reported it')
        .option('--finding-id <id>', 'id of the finding in that review')
        .option('--round <n>', 'review round')
        .option('--exposure <digest>', 'version the reviewer saw (sha256:... or commit)')
        .option('--run <id>', 'run it belongs to; also declared in the run record')
        .option('--branch <branch>', 'override branch (default: git current branch)')
        .action((opts: AddOpts) => {
            if (opts.defectClass !== undefined && !DEFECT_CLASS.test(opts.defectClass)) {
                throw new Error('--defect-class requires a lowercase kebab-case value');
            }
            if (PLACEHOLDER_DESC.test(opts.desc.trim())) {
                throw new Error(
                    `--desc "${opts.desc}" looks like a placeholder, not a real finding — ` +
                    'run "awm ledger add --help" to check flag syntax instead of a live add.',
                );
            }
            const cwd = process.cwd();
            const branch = opts.branch ?? detectBranch(cwd);
            const now = new Date().toISOString();
            const entry: LedgerEntry = {
                ts: now,
                branch,
                phase: opts.phase ?? 'unknown',
                source_skill: opts.sourceSkill ?? 'unknown',
                polarity: opts.polarity,
                class: opts.class,
                signature: opts.signature,
                severity: opts.severity,
                desc: opts.desc,
                ref: opts.ref,
                defectClass: opts.defectClass,
                ...(opts.deferred !== undefined
                    ? { deferred: { at: now, reason: parseDeferredReason(opts.deferred) } }
                    : {}),
                runId: flag(opts.run, '--run'),
                reviewId: flag(opts.review, '--review'),
                findingId: flag(opts.findingId, '--finding-id'),
                round: integer(opts.round, '--round'),
                exposure: flag(opts.exposure, '--exposure'),
                id: generateLedgerEntryId(),
            };
            addEntry(cwd, entry);
            if (entry.polarity === 'finding' && entry.reviewId !== undefined) {
                declare(cwd, entry.runId, 'finding', entry.id!, {
                    reviewId: entry.reviewId, findingId: entry.findingId ?? entry.id, severity: entry.severity, defectClass: entry.defectClass,
                });
            }
        });

    ledger
        .command('list')
        .description('print the current branch ledger as JSON')
        .option('--branch <branch>', 'override branch (default: git current branch)')
        .option('--deferred-open', 'only deferred entries that are not yet resolved')
        .action((opts: { branch?: string; deferredOpen?: boolean }) => {
            const cwd = process.cwd();
            const branch = opts.branch ?? detectBranch(cwd);
            const entries = opts.deferredOpen ? listDeferredOpen(cwd, branch) : listEntries(cwd, branch);
            process.stdout.write(JSON.stringify(entries, null, 2) + '\n');
        });

    ledger
        .command('resolve')
        .description('mark a deferred ledger entry resolved by --id (or every deferred-open share of --all-with-signature)')
        .option('--id <id>', 'stable entry id assigned at add time')
        .option('--all-with-signature <signature>', 'resolve every deferred-open entry with this signature')
        .requiredOption('--how <how>', `resolution: ${RESOLVED_HOWS.join(' | ')}`)
        .option('--cause <ref>', 'confirmed root cause; with --id it also closes a finding that was never deferred')
        .option('--branch <branch>', 'override branch (default: git current branch)')
        .action((opts: ResolveOpts) => {
            const how = parseResolvedHow(opts.how);
            const hasId = opts.id !== undefined;
            const hasAll = opts.allWithSignature !== undefined;
            if (hasId === hasAll) {
                throw new Error('resolve requires exactly one of --id or --all-with-signature');
            }
            const cause = flag(opts.cause, '--cause');
            if (cause !== undefined && (!hasId || !LEDGER_REF.test(cause))) throw new Error('--cause requires --id and a short identifier');
            const cwd = process.cwd();
            const branch = opts.branch ?? detectBranch(cwd);
            if (hasId) {
                const updated = resolveById(cwd, branch, opts.id!, how, new Date().toISOString(), cause);
                declare(cwd, updated.runId, 'resolution', opts.id!, {
                    findingId: updated.findingId ?? updated.id, how, causeRef: cause === undefined ? undefined : opaqueRef(cause),
                });
                process.stdout.write(JSON.stringify(updated, null, 2) + '\n');
                return;
            }
            const updated = resolveAllWithSignature(cwd, branch, opts.allWithSignature!, how);
            process.stdout.write(JSON.stringify(updated, null, 2) + '\n');
        });

    ledger
        .command('recurring')
        .description('print recurrence clusters with count >= min (exact signature repeats and cross-reviewer convergence)')
        .option('--min <n>', 'minimum occurrences', '2')
        .option('--branch <branch>', 'override branch (default: git current branch)')
        .action((opts: { min: string; branch?: string }) => {
            const cwd = process.cwd();
            const branch = opts.branch ?? detectBranch(cwd);
            const parsed = Number.parseInt(opts.min, 10);
            const min = Number.isNaN(parsed) || parsed < 1 ? 2 : parsed;
            process.stdout.write(JSON.stringify(recurring(cwd, branch, min), null, 2) + '\n');
        });

    registerReviewCommands(ledger);

    ledger
        .command('archive')
        .description('rotate the current branch ledger out of the active flow')
        .option('--branch <branch>', 'override branch (default: git current branch)')
        .action((opts: { branch?: string }) => {
            const cwd = process.cwd();
            const branch = opts.branch ?? detectBranch(cwd);
            const moved = archiveLedger(cwd, branch, archiveLabel());
            if (!moved) {
                process.stderr.write(`awm ledger archive: no active ledger found for branch "${branch}" — nothing to archive\n`);
            }
            process.stdout.write(JSON.stringify({ archived: moved, branch }, null, 2) + '\n');
        });
}
