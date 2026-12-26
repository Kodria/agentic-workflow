# AWM runbook

This is the operating guide for an AWM-enabled project: daily work, team
content, recovery, and rollout. It does not repeat installation or project
bootstrap instructions.

## Before using this runbook

Prepare the developer machine with [installation](installation.md), choose and
manage providers in [configuration](configuration.md), then create or adopt
the repository contract with [project setup](project-setup.md). Those guides
define the ownership boundary between machine state and committed project state.

Use this runbook once that boundary exists. For command syntax and every flag,
use the [CLI reference](cli-reference.md).

<a id="chapter-3--day-to-day-in-a-project"></a>

## Daily development loop

Start work from a current branch and a known harness state:

```bash
awm doctor
awm preflight
```

Follow the lifecycle in [How AWM works](framework.md): discover and make
decisions when the need is still open; plan a concrete change; implement within
the plan; then run the project's verification evidence. A normal implementation
loop is:

1. Read the project's `CONSTITUTION.md` and context before editing.
2. Make the bounded change and run the focused checks while iterating.
3. Run `awm sensors run` with no speed flag before declaring completion.
4. Run the review and verification steps required by the plan.
5. Record recurring findings through the ledger/retrospective flow when the
   process calls for it.

`awm sensors run` with no selection flag is the full completion gate (QA, docs,
finishing, Change Record). `--slice` is the per-slice DONE gate: it skips
`closureOnly` sensors and never writes a receipt ([D-025](decisions.md#d-025)).
`--fast` and `--slow` are useful iteration filters. None of `--slice`, `--fast`,
`--slow` alone, or `--changed` substitutes for the full run. Stock packs often
leave sensors without authored `inputs`, so a docs-only HEAD advance still needs
a new full-gate run unless the project overrides `inputs` on every sensor
([RF-4.6](cli-reference.md#sensor-receipt)).

Before the retrospective archives a branch ledger, run coverage feedback
manually while active and archived evidence remains bounded and attributable:

```bash
awm sensors coverage --min 2
```

Run `awm sensors coverage --min 2` manually before archive. Automatic
coverage-before-archive enforcement is delivered by the registry in T12; until
then, the CLI reports evidence but does not intercept `awm ledger archive`.

`--min` changes recurrence emphasis only; coverage remains read-only. Treat a
reported **compatibility drift** as a configuration review: inspect the selected
variant and local tool evidence, upgrade the registry or project dependency as
needed, then re-run `awm sensors init` explicitly. Do not hand-edit a command
to bypass the resolver.

## Diagnose machine and project state

Use the least invasive command that answers the question:

| Question | Command | What to do with the result |
|---|---|---|
| Which providers are enabled and which is default? | `awm agent list` | Enable a missing provider with `awm init --agent <provider>`; manage defaults through `awm agent disable`. |
| Is provider delivery or project wiring degraded? | `awm doctor` | Follow its named remedy; it distinguishes advisory rows from missing requirements. |
| Can this project actually gate work? | `awm preflight` | Resolve its actionable check before handing work to an unattended quality phase. |
| Are project links missing or stale? | `awm sync` | It repairs supported dangling links and reconciles declared extensions. |
| Is sensor configuration or a tool unhealthy? | `awm sensors status` | Repair configuration/tooling, then re-run the actual sensors. |

`awm doctor` is read-only. `awm preflight` validates that the configured gate is
runnable; it does not run the code checks. Use both `awm preflight` and
`awm sensors run` when you need evidence about project readiness.

For the complete terminal dashboard, its self-contained HTML report, and the
local cycle evidence that appears after development work, see [Dashboard and
project evidence](guides/dashboard-and-evidence.md).

If a provider has project-only delivery, a machine-only init intentionally
defers its content. Run normal project initialization in the repository instead
of creating provider files by hand; see [configuration](configuration.md).

## Update CLI versus update content

These are separate release streams:

```bash
# Upgrade the AWM executable
npm i -g agentic-workflow-manager@latest

# Refresh registered registry content
awm update
```

`awm update` fetches registry content and honors pins. With symlink installs,
the refreshed content is visible to existing installs immediately; copied
artifacts need deliberate reinstallation. The command may offer a CLI upgrade
in an interactive terminal, but npm remains the explicit way to update the
binary.

After a substantial content update, inspect state with `awm doctor`. Re-run
`awm init` only when its idempotent reconciliation is needed; do not use it as
a substitute for updating the CLI.

### Upgrading to the quality cycle release

This applies when you upgrade from a CLI without `awm cycle`.

- **Migrate the edit hook.** Run `awm update` (or `awm sensors install`) with
  the new CLI. If an `awm update` run is what upgraded the CLI, run it a second
  time: the first run was still the old code. Until the hook moves from
  `awm sensors run --fast` to `awm sensors hook-fast`, it exits non-zero on
  every edit while a quality cycle is frozen, because it omits the sensors.
- **Sensor results are no longer reused.** Every selected sensor executes on
  every request, so a repeated full gate costs what the first one did.
- **Documentation commits after verification now count.** Outside a quality
  cycle, any change outside `docs/changes/` after the verified commit makes a
  Change Record stale: run `awm sensors run`, then `awm change new <slug>
  --refresh`.
- **A Context Kernel marker quoted in code no longer counts.** One whose only
  mention is inside a code fence or inline code is reported missing. Indented and
  inline markers count as before.
- **A run that is never sealed cannot be abandoned yet.** No command does it.

## Synchronize project extensions

The committed `.awm/profile.json` declares project extensions independently of
each developer's provider. After pulling a profile change or joining a project:

```bash
awm sync
awm doctor
```

Run `awm sync --agent <provider>` to limit reconciliation to an enabled
provider. It first repairs only dangling AWM skill links that are safe to
reconcile, then applies the profile in one transaction. It does not overwrite
your unrelated files.

If the profile references a team registry that this machine does not have,
add it first, update it, then sync:

```bash
awm registry add <team-registry-url> --no-install
awm update
awm sync
```

## Sensors, preflight, and baselines

Sensors are deterministic project checks; `preflight` confirms their harness
configuration is credible. Keep the manifest, its config files, and any
accepted baseline under review and committed as part of the shared project
contract.

```bash
awm sensors run        # all configured sensors: completion gate
awm preflight          # configuration/readiness gate
```

### Context Kernel v1 migration

For registries that declare Context Kernel v1, interpret the `context-kernel`
preflight row as follows:

| Artifacts | Preflight result | Meaning |
|---|---|---|
| Valid v1 index and markers | pass / `ready` | selective eligible |
| Absent | advisory / `ready` | legacy full context |
| Partial or invalid | failure / `degraded` | repair before unattended handoff |

A marker or rule anchor counts only as a whole line outside code fences, with
no indentation or other text. One that shares its line is reported as invalid.

`awm update` and `awm preflight` never rewrite project-owned `AGENTS.md`,
`CONSTITUTION.md`, `CLAUDE.md`, `.awm/context/index.json`, or context cards.
Migration is explicit and reviewed through `project-context-init`. A legacy advisory
preserves the complete-context quality path; a partial migration is blocking.

For an existing project, review a full initial run before accepting existing
debt:

```bash
awm sensors run
awm sensors baseline
```

The baseline is a ratchet: it accepts reviewed existing findings while new
findings fail the gate. It is not a way to turn an unknown or broken check into
a pass. For per-test ratcheting, point the test runner at
`coverage/awm-test-results.json` / `.xml` (or set `resultsFile`); re-run
`awm sensors baseline` after wiring that artifact when the re-baseline advisory
appears. Details: [CLI reference — test sensor findings](cli-reference.md#awm-sensors-baseline).
If the stack changes or the manifest reports pack drift, run
`awm sensors init`, review the generated change, and commit it before relying
on the new configuration.

If the command reports an **orphaned asset**, remove or restore only the
contained asset named by the selected variant, then re-initialize and review
the diff. An orphan is not evidence that any arbitrary local file should be
copied from a registry.

## Backups and recovery

Mutating AWM operations use transactions for the filesystem paths they manage.
Successful `awm init` and `awm sync` output a transaction id and the exact
undo command. Inspect records before restoring:

```bash
awm backup list
awm backup restore <transaction-id>
```

If an init fails, its JSON or human report says whether rollback completed. If
rollback could not restore every target, use the reported transaction id with
`awm backup restore`; do not manually delete provider configuration or project
links first. Backups restore AWM-managed targets, not arbitrary registry
content or unrelated working-tree changes.

## Team registries

A team registry is a Git repository that distributes skills, bundles, sensor
packs, facts catalogs, and related content. A registry needs at least one content directory:
`skills/`, `bundles/`, `workflows/`, or `agents/`. The following is a
bundle-oriented example; `catalog.json` is required only when the registry
publishes bundles:

```text
<registry>/
├── skills/<skill-name>/SKILL.md
├── bundles/<bundle-name>/bundle.json
└── catalog.json
```

The canonical create path is `awm registry scaffold` (see
`docs/plans/2026-10-12-operator-environments-design.md`):

```bash
awm registry scaffold <dir>
awm registry doctor <dir>
```

Scaffold writes a minimal layout that already passes structural doctor:
`awm-registry.json` (with a valid `minCliVersion`), empty `catalog.json`,
`skills/`, empty `facts.json`, and `REGISTRY.md` with a Capabilities index
and a facts chapter. Audit with `awm registry doctor` before publishing.

This delivery does **not** modify `awm-cenco-infra-registry` (RF-5.2 —
out of scope). Existing or externally authored registries are covered by
doctor, not by rewriting foreign trees.

### Operator environments (machine-local facts)

Registries may declare a `facts.json` catalog and skill frontmatter `needs`.
Fact **values** are machine-local under `AWM_HOME/environments/<name>/` (default
active name: `default`) — never committed inside the registry tree.

```bash
awm env status
awm env set <factId> --value <text>    # TTY may omit --value and prompt
awm env edit                           # prints values.json path
awm env refresh <factId> --value <text>
awm env inject                         # default: reference (path + ids)
awm env use <name>
```

`awm env inject --mode context` may inline fresh context-eligible values within
a fixed budget; otherwise it stays on reference. Audit registries with
`awm registry doctor` (store files inside the tree are a structural failure).

After scaffold (or hand-authoring), add skills and catalog entries when the
registry publishes bundles, commit, and publish a Git remote. Register it
locally without silently installing every available bundle:

```bash
awm registry add <git-url> --no-install
awm registry list
```

`--install-all` is available when the deliberate goal is to install every
bundle for the current default provider. Otherwise, select an intended bundle
with `awm add <bundle>` or declare it in a project profile.

### Private registries over SSH

Use the same SSH remote that works for Git:

```bash
git clone git@github.com:your-org/your-registry.git
awm registry add git@github.com:your-org/your-registry.git --no-install
```

AWM invokes Git through a non-interactive factory: it forces
`GIT_TERMINAL_PROMPT=0` and does not pass ambient `GIT_*` variables into the
child (so `GIT_SSH_COMMAND`, `GIT_ASKPASS`, `GIT_SSL_CAINFO`,
`GIT_CONFIG_*`, and `SSH_ASKPASS` are ignored). Prefer file-based Git settings
that still reach the child — `~/.ssh/config` / `core.sshCommand`,
`credential.helper`, `http.sslCAInfo` / `http.sslCAPath`, and ordinary
`git config --global` entries. `ssh-agent` (`SSH_AUTH_SOCK`) continues to work.
When a stripped **transport/auth** name is present (`GIT_SSL_*`, `GIT_ASKPASS`,
`GIT_SSH*`, `GIT_PROXY*`, `GIT_HTTP_*`, `GIT_CURL_*`, `GIT_CONFIG*`, `SSH_ASKPASS`),
AWM prints a one-shot notice with the **names** only (never values) and the
matching config remedy — unrelated names like `GIT_EDITOR` do not warn. A failed
`awm registry add` is atomic: it does not leave a configured registry or partial
clone behind. On `awm update` / `awm sync`, a failed registry still exits ≠ 0
after later stages run against healthy/usable content (so the machine is not left
half-reconciled).

## Version pins and rollout

By default `awm update` follows the newest semver tag of each registry. Pin a
version locally when you need to hold one machine at a known release:

```bash
awm pin baseline 1.2.0
awm update
awm unpin baseline
```

A machine pin lives in preferences and is not a team contract. For a rollout
that every developer must reproduce, commit the desired registry versions in
the project's `.awm/profile.json`:

```json
{
  "extensions": ["frontend"],
  "registries": { "baseline": "1.2.0" }
}
```

Roll out a registry release by merging reviewed content, tagging a semver
release, then asking consumers to pull the project contract and run `awm
update` followed by `awm sync`. Untagged commits remain staging content rather
than part of the stable channel. For registry tags on machines that default to
GPG signing, use:

```bash
git -c tag.gpgSign=false tag v1.2.0
git push --tags
```

## Onboard another developer

Have each developer follow [installation](installation.md), choose their
provider in [configuration](configuration.md), and use the cloned-project path
in [project setup](project-setup.md#clone-a-repository-that-already-uses-awm).
Do not copy another developer's provider directories.

Document non-baseline registry URLs in the repository README or team operating
notes. The profile can declare extension names and pins but does not contain
credentials or invent a missing remote; add the documented registry before
running the project-setup synchronization step.

## Author and release custom content

Skills are Markdown instructions with a small frontmatter contract. Start a
new skill with a clear trigger and keep references or scripts beside it:

```md
---
name: your-skill-name
description: Use when the agent needs to perform the named task.
---

# Your skill title
```

Group compatible skills into a bundle in `bundles/<bundle-name>/bundle.json`,
declare that bundle in `catalog.json`, and test it in a target project before
release.
Use the `authoring` extension when available: it provides the content-authoring
workflow rather than requiring authors to infer registry conventions.

Release custom content deliberately:

1. Make and review the registry change.
2. Commit and push it to the registry repository.
3. Tag a semver version and push the tag.
4. Update and sync a representative consumer project.
5. Pin that version in the project profile when the rollout needs a fixed
   contract.

For critical code paths, mutation testing can be enabled in the project's
sensor manifest and then runs as part of the full sensor command. Keep it
opt-in and scoped so normal development remains practical.

## Troubleshooting

| Symptom | Action |
|---|---|
| `awm` is not found | Return to [installation](installation.md#install-or-upgrade-the-cli) and fix npm's global bin path. |
| Registry add/update cannot authenticate | Verify `git clone <url>` in the same shell; use an SSH remote and a working agent for private content. |
| A project extension is missing | Add its documented registry, run `awm update`, then `awm sync`. |
| A provider's machine-only run deferred content | This is expected for project-only delivery; run `awm init --agent <provider>` inside the repository. |
| `awm preflight` is degraded | Follow the named remedy, then run `awm sensors run` to collect actual check evidence. |
| A legacy project always has findings | Review a full run and use `awm sensors baseline` only to record accepted pre-existing debt. |
| A session lacks new context | Start a new provider session after normal initialization; see [agent-specific setup](agents-setup.md). |
| An operation needs undoing | Find its transaction with `awm backup list`, then run `awm backup restore <transaction-id>`. |

## See also

- [Installation](installation.md) — CLI and machine preparation.
- [Configuration](configuration.md) — providers, defaults, and multiple-provider setup.
- [Project setup](project-setup.md) — initialize or adopt a repository.
- [CLI reference](cli-reference.md) — commands and flags.
