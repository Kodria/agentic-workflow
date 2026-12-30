# CLI Reference

The `awm` (Agentic Workflow Manager) binary is the entry point for the registry and the harness. It supports an interactive Text User Interface (TUI) via Clack Prompts by default, plus quiet, flag-based execution for scripting and CI.

New to AWM? Start with [installation](installation.md), [configuration](configuration.md),
and [project setup](project-setup.md). This page is the exhaustive command surface;
the [runbook](runbook.md) covers ongoing operations.

## Compact v2 routing and custody

`compact-slices/v1` remains valid and has no routing requirement unless an
operator explicitly opts in. `compact-slices/v2` adds only the per-slice
implementer profile; it never embeds a provider or model. Routing is admitted
only with an approved policy and a current native capability receipt.

```
awm model-policy contract --json
awm model-policy setup --provider codex|claude-code --json
awm model-policy discover --provider codex --json
awm model-policy capture --provider codex --runtime-kind native --parent-thread-id <id> --child-thread-id <id> --json
awm model-policy approve --file <policy.json> --scope user|project --expected-digest <sha> --json
awm model-policy capabilities approve --file <receipt.json> --expected-digest <sha> --json
awm model-policy status --provider <target> --runtime-kind <kind> --runtime-version <version> --account-scope-digest <sha> --json
```

Policy approval is not a native capability probe. Legacy `routing-capabilities/v1`
approval remains an owner attestation with a 24-hour expiry. `setup` inspects
the actual CLI binary, account and model-relevant configuration on this machine;
it does not dispatch inference. A native v2 receipt is captured separately for
each approved selection and has no clock renewal. It becomes stale when the
runtime binary/version, account scope, model configuration, or that selection's
policy mapping changes. `doctor` and `preflight` show setup guidance when an
approved mapping lacks local evidence. With sealed local coverage they label it
as coverage only, not a current-machine attestation; routed dispatch checks
the actual runtime/account/config fingerprints. Daily work does not run a
paid probe.

For Codex, configure the desired models in the native runtime and complete one
child turn per distinct approved selection. `capture` reads a recent existing
parent/child pair through the Codex app server; a catalog listing alone cannot
certify dispatch. Codex currently does not expose independently verified backend
model identity in this path, so routing requires an explicit policy decision to
allow operational/degraded use (`allowMissingObservedIdentity`), never verified
savings. Setup has no active-probe option: the available provider APIs cannot
start a child and prove its provenance safely on behalf of setup. A one-time
ordinary native child per approved selection supplies the evidence; setup and
routine diagnostics never silently spend tokens.

For Claude Code, run `awm hooks install --agent claude-code` once on each machine.
Create a custom agent under the provider's `agents/` directory for each distinct
approved full model ID, for example:

```md
---
name: awm-integration
description: Approved integration worker
model: claude-sonnet-4-6
---
Perform the assigned integration task.
```

The name must begin `awm-`; the model must be an exact ID, not an alias or
`inherit`. Set the same approved model at runtime-default effort, invoke that
named agent once as normal work, then run `awm model-policy setup --provider
claude-code --json`. Native SubagentStart/Stop hooks pair its identity with the
child transcript's observed model. The v2 receipt binds the named agent to the
selection, and `plan resolve` returns `envelope.nativeAgentType`; dispatch that
type, not a generic agent with a model parameter. An unrelated agent is ignored.
Claude effort overrides are not certified by this path; use runtime-default
effort only. Hook failures are reported by reason code in setup and stderr, but
do not stop the native Claude task.

On every machine/provider, repeat setup only after a relevant change or when a
missing selection is first used. No fabricated renewal, background token use,
or success claim based solely on a model name in a candidate JSON is allowed.

```
awm plan resolve <plan> --provider <target> --runtime-kind <kind> --runtime-version <version> --account-scope-digest <sha> --role <role> [--slice <id>] [--opt-in-v1] [--lineage <id>] [--cwd <path>] --json
```

Local implementer/specification/code-quality roles require a valid slice;
global roles reject one. With `--lineage`, this is read-only: it returns an
effective envelope and a custody handoff, not a dispatch.

```
awm job routing-reserve --generation <token> --obligation <id> --lineage <id> --envelope-file <file> --fingerprint <sha> [--cwd <root>] --json
awm job ack <requestId>
awm job routing-observe --generation <token> --attempt <id> --native-agent-id <id> --observation-file <file> [--cwd <root>] --json
awm job routing-report --json
```

For a v2 Codex attempt, the observation file contains
`{"parentThreadId":"<native-parent-thread-id>"}` and `--native-agent-id` is the
actual child thread ID. The CLI reads that completed child and its local turn
context, checks that the event occurred after reservation, and refreshes only
the matching receipt claim. For Claude, use the named `envelope.nativeAgentType`
and pass `{}` after its Stop hook has captured the same agent ID and transcript.
The supervisor verifies the locally sealed event proof; a self-reported
`observed` selection is not accepted for v2. If verification is unavailable,
the attempt records `PROVENANCE_MISSING` and can fall back only to an
independently enrolled full selection. This does not block unrelated work.

The supervisor is the sole journal writer. For a compact v2 implementer,
`routing-reserve` only emits a request ID. Poll `awm job ack <requestId>` until
`state` is `applied`, then use its `resultRef` as `routingAttemptId` when
registering the task's dispatch with `awm job register --generation <token>
--entity dispatch --json <payload>`. Wait for that dispatch request's own
`applied` ACK before launching the native child or allowing it to write. Only
then emit `routing-observe` for the actual child and wait for its ACK; emitting
a request is not an applied acknowledgement. `ack` and `reconcile` are
read-only and do not accept `--generation`. `ack` reports `pending`, `applied`,
`rejected`, `unknown`, or `unverifiable` as bounded JSON; only `pending` and
`applied` exit successfully, and `pending` does not authorize native launch.
If a pre-9.12.3 journal already has an unlinked dispatch with an applied ACK
matching the exact legacy dispatch payload for the same task *before* its
still-reserved route, register a fresh dispatch request
using that historical `dispatchId` and the applied `routingAttemptId`. AWM
preserves the old record and ACK, returns a distinct linked ID in the new
ACK's `resultRef`, and does not count a second implementer attempt. The old ACK
is historical only; its untyped `resultRef` cannot authorize a native child.
If the legacy dispatch and reservation timestamps tie at millisecond precision,
AWM also requires the old applied ACK to precede the reservation ACK in the
single-writer journal's persisted ACK order. A missing or reversed order remains
in custody; equal timestamps alone never authorize a child.
A different requested ID is rejected even if the first linked attempt later fails: a
blocked routing verdict alone does not prove that the native child stopped.
That retry needs separately verified ownership before another dispatch.
An observed/ambiguous native attempt or live work blocks the first handoff;
never launch a child using the historical ACK.
Envelope and observation files must be bounded non-symlink JSON files with no duplicate
keys. When an optimized selection is missing or rejected, resolution may use
only the independently enrolled full-capability selection; if that too is
unverified, the affected obligation blocks with a reason code. Routing
incidents and fallback counts are durable, and the unattended supervisor emits
an alert instead of silently claiming optimization. Alerts are durable and
carry a stable incident ID; after a crash at the delivery boundary stderr may
repeat the same alert ID, which is preferable to losing the incident.
`routing-report` is read-only. Its `selections` rows show the configured
selection and a separately native-reconciled accepted selection, or `unknown`.
`nativeReconciledByRole` does not count agent-reported child IDs alone. Claude
can supply a provider-reported model ID from its captured transcript; Codex
does not expose backend model identity here. Token usage remains `unknown`, so
savings remain `unverified` even when a model ID is reported. A machine-wide
runtime/account/config drift blocks unattended admission in visible custody:
the same scope also invalidates the full fallback, so no safe routed dispatch
can continue until `awm model-policy setup --provider TARGET --json` explains
the required reenrollment.

## Concepts used across commands

- **Agent target** (`-a, --agent`): one of `claude-code`, `codex`, `opencode`, `cursor`, `copilot`, or `antigravity`. It determines where artifacts install and how context is delivered. See [configuration](configuration.md) for provider capabilities, defaults, and coexistence.
- **Scope** (`-s, --scope`): `global` (machine-wide, in the agent's global dir) or `local` (inside the current repo).
- **Method** (`-m, --method`): `symlink` (default — links to the `~/.awm` cache so `awm update` patches everything at once) or `copy` (ejects a standalone copy).

---

## Setup & diagnostics

### `awm init`

Bootstraps AWM for one provider per run. Without `--agent`, it targets
`claude-code`. A normal run can reconcile both machine state and the current project.
For the lifecycle and provider choices, see [configuration](configuration.md).

```
awm init [--agent <agent>] [--machine-only] [--yes] [--json]
```

`awm sensors init` also accepts these compatibility-only options:

| Flag | Description |
|---|---|
| `-a, --agent <agent>` | Target one provider for this run. Without this flag, init targets `claude-code`. |
| `--machine-only` | Run only machine-level steps and exclude **every** project-scoped write. Providers without global delivery defer their content until normal project initialization; AWM does not write project files to work around that limitation. |
| `-y, --yes` | Skip confirmation prompts (for scripts). |
| `--json` | Emit the full `InitOutcome` as JSON instead of the rendered report — on success **and** on failure. |

**Exit codes:** `0` init did its job — including a run that ends `degraded`, i.e. ran to completion with checks still pending · `2` did not complete: a gate refused, or a step failed and every write was rolled back. **`1` is not used.**

> **Changed in v5.0.0.** `degraded` previously exited `1`, which made a completed
> init fail under `set -e`. The exit code now answers whether init completed;
> `awm doctor` answers harness health. See [decisions D-008](decisions.md#d-008).

**`--json` contract.** Both documents carry a `result` field, so a script that wants the `ok` / `degraded` distinction can branch on it — the exit code no longer encodes it:

| `result` | Exit | Document |
|---|---|---|
| `ok` / `degraded` | 0 | The `InitOutcome`: `steps`, `applied`/`pending`/`failed`, `before`, `after`, `transactionId`, `modifiedFiles`. |
| `failed` | 2 | A failure envelope: `error` (names the failed steps), `steps`, `failedSteps` (the `action: "failed"` subset, each with `id` and `error`), `before`, `after`, and `transaction`. |

On `result: "failed"`, `transaction` records what happened to the machine: `committed` is always `false`, `rolledBack` says whether every path in `restoredFiles` was restored to its pre-init state, and `rollbackError` appears only if the restore itself failed (recover with `awm backup restore <transactionId>`). `after` is the state observed at the end of the step pipeline — *before* the rollback ran — so it describes what the failing run produced, not what is on disk now.

Human mode renders the same evidence: on failure the three-panel report is printed as usual, with the failing step marked `✖` and its error inline, followed by the summary on stderr.

**What it does:** syncs the registry cache · installs the agent's context mechanism (Claude: `SessionStart` hook; OpenCode: global `opencode.json` `instructions[]`) · installs the `dev` and `product` baseline bundles · bootstraps `.awm/profile.json` · detects the stack and writes `.awm/sensors.json` · wires `CONSTITUTION.md` into the repo-local `opencode.json` (OpenCode). It **flags** (but does not perform) the steps that need an agent or a deliberate choice: generating `CONSTITUTION.md` / agent context, and installing the Claude per-edit sensor hook.

The output has three panels: **Initial state**, **Actions**, and **Final state**.
A red initial row that turns green in the final panel means the step repaired it;
the final panel is the result to act on.

### `awm doctor`

Read-only dashboard of machine + project harness state. Changes nothing.

```
awm doctor [--json | --full | --html <file> [--force]] [--agent <agent[,agent...]>]
```

Glyphs: `✔` healthy · `⚠` advisory (does not degrade) · `✖` missing (degrades state). Each non-healthy row carries a remedy — a command (`→ awm …`) or a skill to ask the agent to run (`→ skill: …`). `--json` emits a `ProviderDiagnosticReport`: `{ providers: [...], overall }`, one entry
per resolved agent with its `tier` and `checks`. If you are asserting on parsed fields,
that is the shape — there is no top-level `results` array.

A row that is **absent** means "nothing to verify", not "verified fine": a provider with no
native-agent directory, or a registry that ships no `agents/`, emits no row rather than a
red one nobody can act on. Two rows worth knowing:

- **`project.orphans`** — skill links in the project that no longer belong to any declared
  extension. Advisory; `awm sync` heals or prunes them.
- **`workflows.global`** — machine-scope workflows, for the providers that use them
  (today: Antigravity).

Use `--full` for the complete, read-only machine/project dashboard in the terminal.
Use `--html <file>` to write the same snapshot as one self-contained HTML file;
it writes only the requested file and refuses to replace an existing one unless
`--force` is supplied. `--json`, `--full`, and `--html` are alternative output
modes; `--force` is valid only with `--html`. See [Dashboard and project
evidence](guides/dashboard-and-evidence.md) for how to interpret the lifecycle
and history sections.

### `awm evidence capture`

Persist one privacy-preserving, local observation for a completed or blocked
cycle. The retrospective flow normally runs it before archiving the branch
ledger, so most operators do not need to invoke it directly.

```
awm evidence capture --plan <repo-relative-plan> [--pr-provider github|gitlab|other --pr-number <number>]
```

The command prints the opaque cycle identifier on success and stores the
record in `.awm/evidence/cycles/`. It records structural states and counts,
not repository identity, plan paths, ledger prose, command output, environment
values, or secrets. Both PR options must be supplied together. A missing,
corrupt, or still-active journal is an explicit error rather than an inferred
result.

`CycleEvidenceV1` (this command) is separate from MechanicalRunEvidence
(`awm evidence run` / `verify` below). Do not treat a cycle capsule as a run
receipt, or the reverse.

### `awm evidence run`

Run an arbitrary command and write a **MechanicalRunEvidence** receipt under
`.awm/evidence/runs/` (gitignored). Sensors do **not** use this path:
`awm sensors run` records its own [sensor receipt](#sensor-receipt). Use
`evidence run` for reviewer-bound mechanical gates that are not sensor
executions. The contract is tool-agnostic — any argv works; fixtures may use a
stub.

Every request runs the command again; an earlier receipt never answers for it.
While the [quality cycle](#quality-cycle-awm-cycle) of the checkout is sealing,
sealed or in recovery nothing is launched: exit `2`, and stderr reads, for
example, `awm evidence run: omitted: the quality cycle is sealed; nothing was
launched`.

```
awm evidence run [--cwd <dir>] [--paths <patterns...>] -- <cmd...>
```

| Flag / args | Description |
|---|---|
| `--cwd <dir>` | Working directory (absolute or repo-relative; default `.`). |
| `--paths <patterns...>` | Optional picomatch globs / repo-relative paths whose content digest binds the candidate. Empty expansion after resolve fails closed. |
| `-- <cmd...>` | Command argv after `--` (required). |

Stdout prints the receipt path (and machine-readable fields). Integrity,
redaction, size bounds, and symlink escape rules apply; a receipt that fails
validation is treated as absent by consumers — never as a pass.

**Argv redaction (RF-3.4):** durable receipts redact secret-shaped tokens before
persist — at least `--token=…`, `--password=…`, `--api-key=…`, and
`AUTHORIZATION`-like values (inline `Authorization: …` / `Authorization=…`,
or the split three-token form `Authorization` / `Bearer` / `<secret>`).

**Environment is out of band (RF-3.4):** environment variables that affect tool
output are **not** hashed into `contentDigest` and are **not** compared by
`awm evidence verify`. Controllers that need env-sensitive gates must re-execute
or pass env via explicit argv.

### `awm evidence verify`

Contrast a MechanicalRunEvidence receipt against the current candidate without
re-executing the command.

```
awm evidence verify [--cwd <dir>] <receipt-path> -- <expected argv...>
```

| Flag / args | Description |
|---|---|
| `--cwd <dir>` | Expected cwd override (default: re-resolve the receipt's `cwd` under the repo root). |
| `<receipt-path>` | Path to a MechanicalRunEvidence JSON file. |
| `-- <expected argv...>` | **Required.** Caller-supplied expected argv compared to the receipt's redacted argv. Omitting expected argv fails closed as `mismatch` (never `match` on tree/cwd alone). |

Exits with machine-readable `match` or `mismatch` (reason named). Reviewers
should prefer this over recomputing digests by hand. `match` says that the
receipt corresponds to the current candidate; it does not stand in for a new
run.

### `awm agent list`

List every supported provider and this machine's enabled/default state.

```
awm agent list [--json]
```

The human output marks enabled providers and the default; `--json` emits rows
with `id`, `label`, `enabled`, and `default`. This command only inspects AWM
preferences. See [configuration](configuration.md#inspect-enabled-and-default-providers)
for how the provider set affects normal commands.

### `awm agent disable <agent>`

Stop AWM from managing an enabled provider without deleting that provider's
existing hooks, skills, or instruction files.

```
awm agent disable <agent> [--default <replacement-agent>]
```

If `<agent>` is the current default, `--default <replacement-agent>` is
required, and that replacement must remain enabled. For example:

```bash
awm agent disable claude-code --default codex
```

Re-enable a provider through a normal `awm init --agent <provider>` run.

### `awm preflight`

Verify the project harness can actually gate **before** development starts.

```
awm preflight [--json] [--verify-sensors] [--require-current] [--cwd <path>] [--provider <target>]
```

| Flag | Description |
|---|---|
| `--json` | Emit the report as JSON. Preserved on failure, so a red run is still machine-readable. |
| `--verify-sensors` | Run the full, empirical sensor gate. This is the read-only handoff check for unattended execution. |
| `--require-current` | Require fresh authoritative npm/Git currentness for the CLI and every configured registry. |
| `--cwd <path>` | Project directory to check. Default: current directory. |
| `--provider <target>` | Host whose session entry is checked. Default: `claude-code` inside a Claude Code session. |

The `entry` check compares the current session with the receipt that
[`awm hooks entry-receipt`](#awm-hooks-entry-receipt) wrote when it started. It
blocks when the CLI, a registry or the instructions the session loaded have
changed since (start a new session); when the entry cannot be verified it only
warns. Only Claude Code sessions can be reported current.

Where `awm doctor` answers *"is AWM installed correctly?"*, preflight answers *"can this project stop bad work from landing?"* — the distinction matters when onboarding a repository, because an install can be perfect while the project has nothing enforceable behind it.

By default preflight is static and does not dispatch a sensor. Add
`--verify-sensors` immediately before an unattended handoff: it runs the full
sensor set, remains read-only, and accepts only an overall `pass`. Its failed
`sensors-execution` check identifies each selected non-pass sensor with only
bounded execution facts (timeout, source, elapsed time, and reason); it never

relays arbitrary tool output. If no sensor execution is established — for
example, `not_certified` with an empty sensor list — it reports that no sensor
established an empirical pass and directs the operator to `awm sensors init`.
It does not fabricate a sensor name, timeout, source, or elapsed time. This
makes a timeout, an inconclusive result, or a missing configuration actionable
before a human has gone away.

`--require-current` is a separate strict, read-only gate. It checks the installed
CLI against npm `dist-tags.latest` and each configured registry against its remote
stable tag; it bypasses the passive update cache. The report keeps
**currentness** separate from local registry **compatibility** (`minCliVersion`):
either can block unattended handoff. Stale CLI remediation is
`npm i -g agentic-workflow-manager@latest` followed by a fresh process; stale
registries use `awm update --yes`, while pinned-behind registries require
`awm unpin REGISTRY_NAME` followed by `awm update --yes`. Unverifiable authority
remains blocking and reports its cause: a CLI ahead of npm `latest` calls for
checking both versions, local registry tag or origin problems call for inspecting
the checkout, and only a failed remote tag query calls for restoring source
access. Rerun strict preflight after resolving the reported cause.
If the local registry inventory itself is malformed, strict JSON still emits an
`unverifiable` `registry:inventory` component and its repair remedy; it does not
fall back to an unstructured error.

For cacheable containers, resolve the published CLI immediately before the strict
gate:

```bash
npm exec --yes --package=agentic-workflow-manager@latest -- awm preflight --require-current
```

The enforceable boundary is deliberately narrow: this gate protects an environment
that executes a fresh CLI/bootstrap; it cannot update a host or cached container that
never runs new code. `minCliVersion` compatibility remains a separate local contract,
not evidence that a CLI or registry is current.

### `awm plan validate PLAN_PATH`

Validate a `compact-slices/v1` plan without executing its commands, contacting the
network, or rewriting the plan. An unmarked plan is historical input that needs
migration: validation reports `migration-required` with reason `unmarked-plan` and
exits 2 in both human and JSON modes. Unsupported or malformed compact declarations
also exit 2; only a valid `compact-slices/v1` plan exits 0.

A plan that carries the standalone mark `<!-- AWM:AUTHORING v1 -->` opts into
extra structural checks on its declared impacts and proofs. A valid one is
reported as `authoring v1 structure only, proof sufficiency requires review`:
the command checks shape and cross-references, not whether a proof catches a
defect. Plans without the mark are read as before.

```bash
awm plan validate PLAN_PATH [--json] [--cwd <path>]
```

### `awm plan admit PLAN_PATH`

Read-only fail-closed admission for a valid compact plan. It checks the selected
provider and, when requested, that consumed contracts are current, their declared
`minCliVersion` is compatible with the installed CLI, and project
sensors have an empirical PASS. It never initializes a journal or dispatches an
agent. A blocked JSON report is the remediation boundary; it is not permission
to run the plan.

Admission runs the same session entry control as [preflight](#awm-preflight). A
stale session is blocked with `ADMISSION_ENTRY_RELOAD_REQUIRED` before any other
gate; the report carries the verdict in `entry`.

Consumed contracts include the configured registry supplying installed native
planning/execution skills, even when the plan cites only project files. The
provider's actual artifact paths and renderer determine which skills are present;
an installed contract with unprovable ownership blocks currentness rather than
silently excluding its registry. The supervisor uses the same admission scope
and compatibility checks before native dispatch.

```bash
awm plan admit PLAN_PATH --provider <target> --cwd <path> [--execution-mode interactivo|desatendido] [--require-current] [--verify-sensors] [--json]
```

Unattended work has two custody options:

- **Native session (default for `proveedor-nativo` / `compact-slices/v1`).** With no
  journal on the branch, an unattended v1 plan is admitted with `journal: "not-required"`
  and runs in one provider session that dispatches its own native subagents and runs its
  own verification — the unattended mode as it worked before 9.8.0. The controller
  posture (`--controller-autonomy`) and every other gate still apply.
- **Durable custody (opt-in — currently suspended).** Initializing a journal with
  `awm watch --init --plan` opts the branch into the supervisor, journal and verification
  jobs. **This path is suspended for every provider until routing/custody work resumes**
  (see [D-023](decisions.md#d-023)): every `awm watch` verb refuses, and native v1
  admission treats any leftover journal as `journal: "not-required"` so it cannot trap
  the session. `awm-routed` (`compact-slices/v2`) still requires a journal when that
  path is active again.

`--verify-sensors` admits only on a sensor `pass`. The single exception is registry
content closure (R8 in the baseline registry). It applies only when both hold:

- the sensor manifest declares `"mode": "opt-out"`;
- the sensor project root contains `awm-registry.json`.

In that case admission reports the preserved verdict `sensors: "not-certified"` together
with `sensorEvidence: "r8-registry-opt-out"`, never a `pass`, and every other gate still
applies. The release proof of such a registry lives in its CI (`validate` and `auto-tag`).

The exception does not apply to:

- an opt-out outside a registry;
- a registry with any sensor enabled;
- `native-gate`, a missing or invalid manifest, or a failing sensor.

The `awm watch` supervisor still requires a real `pass` before relaunching a controller.

The sensor run behind `--verify-sensors` is read-only: a tree snapshot taken before and
after the run must match. Git-ignored generated directories that hold no tracked file (by
default `node_modules`, `.next`, `dist`, `coverage`, and similar) are skipped; see
[Read-only admission observation](configuration.md#read-only-admission-observation-awmadmissionjson).
For structured `eslint` sensors, that read-only path also strips ESLint `--cache` /
`--cache-location` argv so a root `.eslintcache` is not mistaken for a project mutation;
operator `awm sensors run` keeps those flags. When admission blocks on a `not-certified`
sensor verdict, `ADMISSION_SENSORS_BLOCKED` carries the sensor run's reason and remedy.

To opt in (when the D-023 suspension is lifted), initialize the matching valid
unattended plan first with `awm watch --init --plan PLAN_PATH`. Initialization
binds the plan; it does not register tasks, review obligations, or a controller
generation. Native dispatch requires that real runtime custody separately; an
empty journal is not execution evidence. An interactive plan cannot be bound as
unattended. While suspended, that command refuses for every provider.

`awm watch rebind --plan PLAN_PATH` may accept progress-only changes during a
quiescent in-progress cycle when both bindings have a validated, hash-only
`awm-plan-execution/v1` commitment. Only governed checkboxes and recognized
standalone lifecycle markers are progress: requirements, source facts, commands,
prose, fenced or malformed markers remain digest-sensitive. Legacy bindings
without that commitment cannot be upgraded by rereading a new plan. Other changes
require the existing completed, quiescent-cycle route. Rebind never rewrites job
fingerprints or preserves a stale PASS; rerun affected verification jobs.

### `awm watch journal-status`

```bash
awm watch journal-status [--json]
```

Read-only observation of the current branch: `missing`, `corrupt`, or `present`,
with sanitized binding metadata, `bootstrapUnused`, and the latest generation's
number, token and state when one exists. The generation token remains visible
after the supervisor stops, so it can be used for a verified recovery. It exports no plan,
prompt, source body, or inferred completion evidence.

### `awm watch recover-request`

```bash
awm watch recover-request --rejected <requestId> --replacement <requestId> --generation <token> --reason <text> [--resume]
```

Use this only for a `register-entity task` request that the supervisor rejected.
`awm job gate` exits non-zero and reports the rejected request's file and
reason. Correct the task payload, including every verifier required by the
journal; `awm job register --entity task` now rejects missing verifier kinds
before it writes a new request. Record the new request ID from that command's
output. `awm watch journal-status --json` reports `latestGeneration.token`,
including after a clean supervisor shutdown.

Stop the supervisor and let it release its lock before running recovery. The
command checks the archived original (`.json.rejected`), the pending replacement,
the same task ID and current generation, and the absence of a live controller.
It applies the replacement and records the link, digest, reason and timestamp in
the journal before removing the pending file; the rejected archive remains.
An incompatible or still-invalid replacement leaves the cycle blocked. The
operation is safe to retry after interruption.

Use `--resume` only after all active request problems are corrected and the
request rejection is the sole custody cause. Without it, the cycle remains
`BLOCKED` until an explicit later recovery call with the same IDs, generation
and reason plus `--resume`. Other custody causes cannot be cleared by this
command. Then restart `awm watch` with the cycle's normal provider/runtime
options and inspect `awm job gate`: unfinished tasks and other missing evidence
still block certification. This is an operator recovery path, not an automatic
retry of invalid requests.

### `awm watch recover-admission`

Use this only when the current branch's unattended cycle is `BLOCKED` by
`ADMISSION_CURRENTNESS_BLOCKED`, `ADMISSION_SENSORS_BLOCKED`, or the exact
local-runtime query/mismatch custody reason reported by the supervisor. The supervisor
first retries an inconclusive currentness or sensor observation up to three
times, waiting five seconds between checks. It does not launch a controller,
create a generation, consume requests or dispatch jobs during those checks.
`stale` currentness and other conclusive failures enter custody immediately.

Stop `awm watch` cleanly so it releases the supervisor lock. Inspect
`awm job gate` for the blocking reason and `awm watch journal-status --json`
for the latest generation token. Then use
the **same** provider, native runtime identity and controller posture as the
cycle; `--provider` must be explicit even for Codex:

```bash
awm watch --provider codex --runtime-kind native --runtime-version <version> --account-scope-digest <sha256> --controller-autonomy approval-free recover-admission --generation <token> --reason "currentness y sensores verificados por el operador"
```

Omit `--generation` only if the journal has no generation (for example, when
admission failed before the first launch). Run this from the repository's
current branch. The command takes the exclusive lock, verifies the bound plan,
strict currentness and sensors, the sealed native receipt against the local
runtime/account scope, and the absence of active request problems or ambiguous
controller/jobs, active/ambiguous native routing attempts, or a linked
dispatch ACK that could already have launched a child. It records the original blocking reason, operator reason and
generation in the journal before changing the cycle to `IN_PROGRESS`. A
repeat of the same successful command returns `already-recovered` without a
second transition. For older journals without recorded runtime context, the
identity is an explicit operator assertion, marked as such in the audit; AWM
cannot reconstruct a historical runtime identity that was never stored.

If any check fails, the cycle stays `BLOCKED` and the error names the failing
gate. Fix the underlying currentness, sensors, runtime query or native receipt first; do not
edit `state.json`. After recovery, restart `awm watch` with the same flags.
Its next tick repeats strict admission **before** consuming requests or
dispatching, then resumes the durable `nextAction` and existing S1/jobs. A
pending task remains pending; recovery never declares it complete.

### `awm watch archive-unused`

```bash
awm watch archive-unused --plan PLAN_PATH
```

Recoverably archive only a strictly unused matching bootstrap under the exclusive
supervisor lock. Any runtime jobs, tasks, verdicts, generations, requests, or
unrecognized artifacts block this route. The archived state remains
`IN_PROGRESS`; the command neither declares `COMPLETE` nor certifies manually
executed work. A real terminal cycle still requires its ordinary evidence capture.

### `awm plan migration-facts PLAN_PATH`

```bash
awm plan migration-facts PLAN_PATH --cwd <path> --issue <https-url...> [--historical-root <path>] [--json]
```

Collect bounded, read-only historical facts into a report without rewriting the
original plan or resuming its tasks. Completion requires task-owned, terminal,
current file/command fingerprints and matching test, sensor, and review evidence.
Missing or stale provenance preserves a pending antecedent; it never authorizes
replaying checked work. The bounded `--historical-root` adapter admits only the
issue-148 sibling worktree and requires links to both issues 126 and 148.

#### Context Kernel v1 migration state

When an active registry declares `projectContextSchema: 1`, preflight also
reports the project-owned Context Kernel state:

| Artifacts | Preflight result | Meaning |
|---|---|---|
| Valid v1 index and markers | pass / `ready` | selective eligible |
| Absent | advisory / `ready` | legacy full context |
| Partial or invalid | failure / `degraded` | repair before unattended handoff |

A kernel marker or rule anchor on a line of its own is the marker, and any other
mention of it is prose. Without such a line, one that is indented or shares its
line counts too, as long as there is exactly one. A mention inside a code fence
or inline code never counts. To be found by the partial-index check (an anchor
the index does not list, or markers in a root file outside `kernelFiles`), a
marker has to be on its own line.

`awm update` and `awm preflight` never rewrite project-owned `AGENTS.md`,
`CONSTITUTION.md`, `CLAUDE.md`, `.awm/context/index.json`, or context cards.
Migration is explicit and reviewed through `project-context-init`. A legacy advisory
preserves the complete-context quality path; a partial migration is blocking.

### `awm context-budget`

Check the size of the files injected into **every** agent session.

```
awm context-budget [--json] [--cwd <path>]
```

| Flag | Description |
|---|---|
| `--json` | Emit the report as JSON. |
| `--cwd <path>` | Directory to measure. Default: current directory. |

`CONSTITUTION.md`, `AGENTS.md`, and the skills the harness re-anchors are paid for on **every** session, not once. This command makes that recurring cost visible before it starts crowding out the work.

### `awm context orchestrators`

Read-only view of the orchestrators the installed registries declare, **exactly as they are composed** into the context every agent session receives.

```bash
awm context orchestrators              # human-readable listing
awm context orchestrators --json       # composed list as JSON
awm context orchestrators --verify my-process   # exit 0 if composed, 2 if not
```

Emits only the declared fields (`name`, `appliesWhen`, `terminatesTo`), not the full payload — that includes raw registry content. Invalid declarations, including an orchestrator whose `name` does not resolve to a discoverable skill in any configured safe registry, are reported as `warning:` lines on stderr and omitted without blocking healthy ones from being listed.

`--verify` is what closes `process-lifecycle`'s verification cycle: it confirms a freshly-generated process actually appears composed in a real installation, not just that the registry installed.

---

## Registry & artifacts

### `awm add [name]`

Install a **bundle** — a package of skills. With no `name`, launches an interactive search over the cached registry. With a `name`, the flags below let you skip the prompts (recommended for scripts).

**Bundles, not individual artifacts.** AWM's skills lean on each other — the
`development-process` spine invokes `brainstorming`, `writing-plans`, the QA gates — so a
skill installed alone rarely does what you expect. Passing a skill name fails with
`Bundle "<name>" not found in registry`. See [decisions D-001](decisions.md#d-001).

```
awm add [name] [-a <agent>] [-s <scope>] [-m <method>] [-y]
```

| Flag | Description |
|---|---|
| `-a, --agent <agent>` | Target agent. |
| `-s, --scope <scope>` | `global` or `local`. |
| `-m, --method <method>` | `symlink` or `copy`. |
| `-y, --yes` | Skip the final confirmation. |

```bash
# Fully scripted: install a skill globally via symlink on claude-code, no prompts
awm add dev --agent claude-code --scope global --method symlink --yes
```

### `awm list [package]`

List available artifacts from the local cache. With no argument, shows a package summary; pass a package name or `--all` to expand.

```
awm list [package] [-a, --all]
```

### `awm remove`

Remove an installed **bundle**. Interactive by default; the flags below make it scriptable.

```
awm remove [name] [-a <agent>] [-s <scope>] [-y]
```

| Flag | Description |
|---|---|
| `-a, --agent <agent>` | Target agent(s), comma-separated. Defaults to every enabled agent. |
| `-s, --scope <scope>` | `local` or `global`. Skips the scope prompt. |
| `-y, --yes` | Skip the confirmation. **Requires a name** — and implies fully non-interactive: no agent or scope prompt either. |

`--yes` without a name is refused. Removal without a name stays interactive so you see
what you are deleting; `--yes` skips the *confirmation*, never the *selection*.

Removing what is not installed is not an error — it reports that nothing matched and
exits `0`, so a cleanup script is safe to re-run.

### `awm sync`

Rebuild the project's local skill symlinks from `.awm/profile.json`. Run this after cloning a repo on a new machine, where the profile is committed but the machine-specific links don't exist yet.

```
awm sync [-a <agent>] [-m <method>]
```

| Flag | Description |
|---|---|
| `-a, --agent <agent>` | Target agent. |
| `-m, --method <method>` | `symlink` (default) or `copy`. |

`awm sync` also repairs the project's existing skill links before installing: a dangling
symlink whose target the registry can still serve is re-linked, and one nothing can serve
any more is pruned. Both are reported per line. Only dangling symlinks are touched — your
own files and directories, and links that still resolve, are left alone. This runs even
when the profile declares no extensions, which is precisely when orphans are left behind
by a removed one.

The whole sync is a **single transaction**: if any part of it fails, nothing is installed.
On success it prints the transaction id and the `awm backup restore` invocation that
undoes it.

### `awm update`

Pull the latest content from every configured registry (checking out the latest semver tag, or the pinned version if the project pins one). Because skills are symlinked into the registry clones by default, this instantly patches every global and local install on the machine.

| Flag | Effect |
|---|---|
| `-a, --agent <agent>` | Restrict the run to the given agent target(s), comma-separated. Defaults to every enabled agent. |
| `-y, --yes` | Non-interactive: never prompt, and take the CLI self-update below without asking. |

**Exit code and closing message are derived from what actually happened** — they never
claim work the run did not do:

| Situation | Exit | Closing line |
|---|---|---|
| Every configured registry synced | `0` | `✅ N registries, skills and hooks updated.` |
| A registry failed (usable content still on disk) | `1` | SG-6 error for the failed registry; later stages (context, artifacts, hooks, self-update) still run against healthy/usable content; closing line names the partial sync |
| A registry failed and left no usable content on disk | `1` | the failing registry and its error (later stages do not run) |
| **No registries configured** on this machine | `1` | `Nothing updated — no registries configured on this machine.` (run `awm init`) |
| Any later stage failed (context, artifacts, hooks) | `1` | the failing stage |

> `awm update` updates **content** (registries). The CLI binary is a separate thing: at
> the end of the run, if a newer version is published, `awm update` offers to install it
> for you. That offer is only made when there is a human to answer — with no TTY on stdin
> (CI, cron, an agent session) it prints `npm i -g agentic-workflow-manager` and moves on
> rather than blocking on a prompt nobody can see. Pass `--yes` to take the update without
> being asked, or update by hand any time with `npm i -g agentic-workflow-manager@latest`.

### `awm export <name>`

Exports a bundle or an individual skill from the installed registry as claude.ai-uploadable
custom skill artifacts: one folder per skill (`SKILL.md` + `references/`) plus a `.zip`
when the system `zip` binary is available (folder-only fallback otherwise).

- Only skills declaring `portable: true` in their `SKILL.md` frontmatter are exported;
  bundle exports list non-portable skills as skipped, and requesting a non-portable
  skill explicitly is an error.
- If `skills/<name>/port.claude-ai.md` exists in the registry, it is used verbatim;
  otherwise a mechanical transform strips AWM-only frontmatter fields (`version`,
  `portable`), appends a deference line to the description, and rewrites
  intra-registry paths in the body (`skills/<other>/SKILL.md`,
  `skills/<other>/references/<file>.md`) into pathless prose — those paths resolve
  in Claude Code but never in claude.ai, where only the portable skill is uploaded.
  Paths embedded in a URL are left alone, since those do resolve for the reader.
- `--target <target>` (default `claude-ai`, the only target today) · `--out <dir>`
  (default `./awm-export`; artifacts are written under `<out>/<target>/`). Reads from
  the installed registry content roots.

---

## Registries & pinning (team/personal content)

Additional registries let a team or individual distribute their own skills, bundles, and packs alongside the baseline. Each registry is a git repo cloned under `~/.awm/registries/<name>/`.

### `awm registry scaffold <dir>`

Create a minimal registry layout at `<dir>`: `awm-registry.json` (valid `minCliVersion`), `catalog.json` with `version: 1` and `bundles: []`, `skills/`, empty `facts.json` (`schemaVersion: 1`), and `REGISTRY.md` with a Capabilities index (`facts | active`) plus a `## Capability: facts` chapter. Refuses a non-empty existing directory; if the command created the directory and a write fails mid-way, the directory is removed (atomic scaffold). On success the tree passes structural `awm registry doctor`.

```
awm registry scaffold <dir>
```

### `awm registry doctor [name|path]`

Audit a registry tree (installed name under `~/.awm/registries/` or a local path). Structural failures exit non-zero; advisories alone exit 0.

```
awm registry doctor [name|path]
```

### `awm registry add <remote>`

Clone an additional registry (git URL or local path) and register it in the machine config.

```
awm registry add <remote> [--name <name>] [--install-all] [--no-install]
```

| Flag | Description |
|---|---|
| `--name <name>` | Registry name (default: repo basename). |
| `--install-all` | Install every bundle from the new registry for the default agent. |
| `--no-install` | Skip the bundle install offer. |

Use an SSH remote (`git@github.com:org/repo.git`) for private registries — clone/fetch run through git, so your ssh-agent and `~/.ssh/config` apply as with any repo.

### `awm registry list`

List configured additional registries.

### `awm registry remove <name>`

Remove an additional registry (config + clone). `-y, --yes` skips confirmation.

### `awm pin <registry> <version>`

Pin a registry (`baseline` or an additional registry name) to a version tag, e.g. `awm pin baseline 1.0.0`. The pin is stored in `~/.awm/preferences.json` (machine-level, not committed) — it applies only to your local `awm update` runs. To pin for the whole team, edit `.awm/profile.json`'s `registries` map directly and commit it.

### `awm unpin <registry>`

Remove the version pin (the registry returns to the latest tag on the next `awm update`).

---

## Env (operator facts store)

Machine-local fact values for registry-declared catalogs. Stores live under `AWM_HOME/environments/<name>/` — never inside a registry git tree. One active environment per machine.

### `awm env status`

Show the active environment and each catalog fact status (`fresh` / `missing` / `stale`).

```
awm env status
```

### `awm env set <factId>`

Set a fact value in the active environment. Resolution is prompt / editable store / `--value` only — never a registry-declared command. On a TTY, omitting `--value` prompts interactively; non-interactive runs require `--value`.

```
awm env set <factId> --value <text>
```

| Flag | Description |
|---|---|
| `--value <text>` | Fact value (required when stdin is not a TTY). |

### `awm env edit`

Print the absolute path of the active environment `values.json` for manual editing.

```
awm env edit
```

### `awm env refresh [factId]`

Re-set a fact value with the same resolution surface as `set` (prompt / `--value` only). `--all` refreshes every fact id already present in the store via interactive prompts (TTY only).

```
awm env refresh <factId> --value <text>
awm env refresh --all
```

| Flag | Description |
|---|---|
| `--value <text>` | New value (required non-interactive when a `factId` is given). |
| `--all` | Refresh every stored fact via interactive prompts (TTY). |

### `awm env inject`

Print a JSON injection payload for the active environment. Default mode is `reference` (store path + fact ids, no values). `context` includes fresh `inject: context` values only within a fixed character budget; over budget degrades to `reference` with a warning.

```
awm env inject
awm env inject --mode reference|context
```

| Flag | Description |
|---|---|
| `--mode <mode>` | `reference` (default) or `context`. |

### `awm env use <name>`

Switch the active environment name.

```
awm env use <name>
```

---

## Sensors (per-project computational checks)

Sensors are deterministic checks (tsc, ESLint, Semgrep, depcheck, …) whose output is LLM-readable. They are configured per repo in `.awm/sensors.json`.

### Inputs and closureOnly

Pack variants and project/pack-bound sensor entries may declare `inputs`: a nonempty list of relative globs (no `..`, no `{}` / `!`) naming the paths that sensor measures. Effective `inputs` come only from the pack declaration or an explicit project override — the CLI never invents globs from `--changed` or stack detection.

Declared `inputs` do not make a result reusable: every selected sensor executes on every request ([D-027](decisions.md#d-027)). The declaration only selects which cause the run output names in each sensor's [`reuse` field](#every-request-executes).

`closureOnly` is a **sensor-level** boolean on the sensor object (like `fast`), not a per-variant field. Effective value = project manifest override ?? pack sensor default ?? `false`. Baseline packs default `mutation` to `closureOnly: true`; `security` may; `test` must not. Projects may override it in `.awm/sensors.json`.

### Project-declared sensors

A schemaVersion 3 `project-sensors` manifest may mix pack-bound sensors with
project-owned checks marked `"source": "project"`. Pack may be omitted or set
to `null` when every entry is project-declared. Project entries use a structured
`command` (no `variantId` / `initializedCompatibility`); when `formatter` is
omitted it defaults to `exit-code` (exit `0` → pass, any other completed exit →
fail). Status and run JSON label these rows `project-declared`. That provenance
does not block unattended gates — admission and overall reduction follow
empirical pass/fail (and related) outcomes, the same as pack sensors.

Diagnostics distinguish a file that is not valid JSON from a parseable file
with schema-invalid sensor entries: the former is a document error; the latter
names the sensor/field and still allows other valid selected sensors to run.

```json
{
  "schemaVersion": 3,
  "mode": "project-sensors",
  "pack": null,
  "sensors": {
    "iac-format": {
      "source": "project",
      "enabled": true,
      "fast": true,
      "command": {
        "executable": "terraform",
        "resolution": "path",
        "args": ["fmt", "-check", "-recursive"]
      },
      "formatter": "exit-code"
    }
  }
}
```

### `awm sensors init`

Compatibility alias for creating a portable `project-sensors` declaration. It
uses the same bootstrap transaction as the explicit command; it never stores a
machine registry path in the committed manifest. Existing v2 declarations are
not overwritten by this alias: inspect them with `awm sensors bootstrap`.

```
awm sensors init [--no-configure] [--registry-root <path>] [--pack <name>]
```

### `awm sensors bootstrap`

Configure project quality exactly once, then commit `.awm/sensors.json` so the
same declaration works in Codex, Claude Code, worktrees, and fixed machines.
Machine registry installation (`awm update`) is separate and does not rewrite
the project.

```bash
awm sensors bootstrap [--mode project-sensors|native-gate|opt-out] [--reason <text>] [--dry-run]
```

`project-sensors` selects one logical registry and pack, then materializes its
declared assets atomically. `native-gate` and `opt-out` require a non-empty
reason. `--dry-run` reports the selected pack (when applicable) and exact files
that would change, and never writes. Running bootstrap again over an equivalent
v3 declaration is a no-op; migrating a v2 declaration preserves its sensor
semantics and changes only the manifest. Bootstrap is a one-time project action:
entering Codex, Claude Code, a worktree, or a fixed machine must not rerun it;
each environment updates its own AWM installation separately.

| Flag | Description |
|---|---|
| `--no-configure` | Write the manifest only; do not copy pack config files. |
| `--registry-root <path>` | Override the AWM registry root (defaults to the cache). |
| `--pack <name>` | Explicitly select a pack when stack detection is not the intended contract. |

New bootstrap declarations use `schemaVersion: 3` and retain the selected
variant, structured command, contained assets, logical registry provenance, and
initialization compatibility evidence without persisting a machine path. Legacy
and v2 manifests remain readable. A v2 migration preserves equivalent semantics;
a legacy replacement cannot prove custom command equivalence and therefore
requires the explicit `--mode project-sensors` selection. Use `--dry-run` first,
then rerun with that mode only after reviewing the replacement.

```json
{
  "schemaVersion": 3,
  "mode": "native-gate",
  "reason": "the project uses its platform-native verification gate"
}
```

### `awm sensors coverage`

Compare configured sensors with the static coverage reference owned by the selected sensor-pack. This diagnostic is read-only: it does not run sensors, install tools, edit `.awm/sensors.json`, or apply a remedy.

```
awm sensors coverage [--json] [--min <count>]
```

Human output is the default. `--json` emits the versioned `schemaVersion: 2`
envelope. Its `static` section reports declared coverage and its `empirical`
section reports bounded, sanitized ledger clustering. `--min <count>` is a
positive safe integer (default `2`) that controls the recurrence emphasis; it
does not execute sensors or modify the ledger. Human output shows class
descriptions, compatibility states, and pack-provided remedies. It prints safe,
sanitized evidence references and safe cluster signatures, and never ledger
descriptions, raw ledger lines, or unsafe values. It does not expose selected
sensor commands, marker values, or inspected file content.

Coverage gaps, unverifiable custom configuration, a missing `.awm/sensors.json`, and packs without a coverage reference are informative and exit `0`. A missing manifest returns `inconclusive/not_configured` and recommends `awm sensors init`; a legacy pack returns the distinct `inconclusive/no_reference` state and is never reported as covered. Malformed or unreadable manifests, packs, and coverage contracts exit non-zero with an actionable error.

Coverage inspection is portable across native Windows, macOS, and Linux. It opens regular authority files with `O_NOFOLLOW` where Node exposes it; when that primitive is unavailable, it compares the exact `bigint` device/inode identity, regular-file type, and bounded size before reading. A link, replacement, unobservable identity, or size race still fails closed with an actionable non-zero error.

### `awm sensors run`

Run the sensors in the manifest. With no flag, runs **all** sensors (the full completion gate). Selection flags scope the run; `--slice` is the per-slice DONE gate (see [D-025](decisions.md#d-025), extended by [D-026](decisions.md#d-026)):

```
awm sensors run [--fast | --slow | --all | --slice] [--changed] [--base <ref>] [--no-cache]
```

Stdout is always a JSON verdict object (there is no `--json` flag on this command).

**Windows.** Sensor command lines (`cmd` / `changedCmd`) do not look for
programs in the current directory. Write a script that lives in the repository
with `.\`, for example `.\gradlew test`; a bare `gradlew test` is searched in
`PATH` only. When that is why a command failed, the sensor's output says so.
Elsewhere the CLI also takes a program named bare only from `PATH`.

| Flag | Description |
|---|---|
| `--fast` | Sensors selected by their effective fast flag, including tests if marked fast. Kept for older per-edit hooks: like `hook-fast`, it runs nothing while the cycle is frozen. |
| `--slow` | Slow sensors only (semgrep, mutation). |
| `--all` | All sensors regardless of speed. |
| `--slice` | Every selected enabled applicable sensor whose effective `closureOnly` is not true, plus any `closureOnly` sensor that opts in with a usable structured `sliceCommand` (see below). Bare `closureOnly` without `sliceCommand` is still skipped with a synthetic `skipped` reason. Makes `isFullSelection` false — **no Change Record receipt**. Combined with `--fast` means the intersection (fast ∧ (not closureOnly ∨ has sliceCommand)). `--slice` cannot be combined with `--all` or `--slow` (the CLI refuses those invocations). |
| `--changed` | Argv-scope opted-in sensors to files changed vs `--base`. |
| `--base <ref>` | Comparison point for `--changed` (default: HEAD). With `--slice`, when a selected sensor will execute `sliceCommand`, this is the **required** slice-start SHA for that sensor's file scope — not a silent branch-wide default. |
| `--no-cache` | Accepted for compatibility and has no effect: results are never reused. |

#### `sliceCommand` (structured opt-in on `--slice`)

Packs / project manifests may declare an optional structured `sliceCommand` on a
variant (same shape as `changedCommand`: argv template + `fileInput` with
`placeholder: '{files}'` and optional `extensions`). The contract is
tool-agnostic — any command argv works; fixtures may use a stub. Effective
value = project structured override ?? pack variant default ?? absent.

| Situation under `--slice` | Outcome |
|---|---|
| `closureOnly` + usable `sliceCommand` | Execute `sliceCommand` with slice file-scope paths substituted via `fileInput` (same safety rules as `changedCommand` — argv slots, not shell interpolation). Full-gate (no `--slice`) still runs the normal command; `sliceCommand` never replaces it. |
| `closureOnly` without `sliceCommand` | Skip (D-025 preserved). |
| Selected sensor would run `sliceCommand` but `--base` is missing / scope cannot be resolved / `fileInput` unusable | That sensor is **non-pass** with an explicit reason (e.g. slice scope requires `--base`). The whole `awm sensors run --slice` invocation is **not** rejected solely for a missing `--base`. |
| Slice file scope resolves and is **empty** after extension filtering (e.g. docs-only slice) | That sensor is `skip` with an explicit reason — not `pass`, not a blocking fail by itself. Other selected sensors still reduce `overall` normally. |
| `--slice` and no selected sensor will execute `sliceCommand` | Behaves as D-025 (skip bare `closureOnly`) **without** requiring `--base`. |

> The completion gate for QA, docs, finishing, and Change Record is the **full** run (no `--slice` / `--fast` xor `--slow` / `--changed`). Do not use `--slow` or `--slice` as that gate — `--slow` skips lint/typecheck; `--slice` never writes a Change Record receipt even when some sensors ran via `sliceCommand`.

`awm sensors run` never changes what it measures. It runs the manifest exactly as committed: it does not rewrite `.awm/sensors.json`, does not copy pack config files into the tree, and does not install anything. Its one write is the local [sensor receipt](#sensor-receipt) below, a side effect that changes neither stdout nor the exit code. When the manifest's pack no longer matches the tree (a `generic` manifest over a real stack), the output carries a `packDrift` field naming the detected pack and the command that adopts it — `awm sensors init`.

Each prepared sensor includes additive `execution` evidence in JSON:
`execution.timeoutMs`, `timeoutSource`, and `elapsedMs`, plus
`requestedScope`, `effectiveScope`, and (when applicable) `files` or
`scopeReason`. A timeout is always finite. Its precedence is `project` →
`pack` → `fallback`: 10,000 ms for a fast sensor and 120,000 ms otherwise.
`--changed` uses a structured `changedCommand` only where the pack opts in;
changed filenames are literal argv values, never shell text. An unsupported
sensor or a Git-resolution error falls back to full scope with `scopeReason`.
Zero applicable changed files yields a scoped pass for that sensor; other full
sensors still execute.

| Overall verdict | Process exit |
| --- | --- |
| `pass` | `0` |
| `fail` | `1` |
| `not_certified` | `1` |
| `skipped` | `1` |

The JSON is written before the process exit is set, so non-pass automation can
still parse the evidence. A baseline can only suppress findings from a sensor
that produced its own verdict; it never certifies an incomplete execution.

#### Every request executes

No earlier result answers a new request: every selected sensor runs, whether or
not its files changed. There is no result cache; files an earlier version left
under `.awm/sensors/runs/` are not read as results. Each sensor in the output
says why in `reuse`:

```json
{ "reuse": { "reusable": false, "reason": "unknown-inputs", "detail": "inputs-not-enumerable" } }
```

`reason` is `unknown-inputs` for a sensor that ran, with `detail`
`inputs-not-enumerable` (it declares `inputs`, which do not enumerate everything
the tool reads) or `no-input-contract` (it declares none). A sensor that did not
run has `reason: "deferred"` and no `detail`.

**While the quality cycle is frozen.** When the cycle of this checkout is
sealing, sealed or in recovery, an explicit `awm sensors run` launches nothing
and prints the omission, exit `1`:

```json
{
  "sensors": [],
  "overall": "skipped",
  "reason": "quality-cycle-sealed"
}
```

`awm sensors baseline` then leaves the baseline file unchanged and exits `1`
(`Baseline left unchanged: no sensor was launched (quality-cycle-sealed)`).
`--fast` without `--slow` or `--all` is also omitted on a `closed` or
`legacy-complete` cycle; see [`hook-fast`](#awm-sensors-hook-fast) for the
states.

#### Sensor receipt

A clean, complete **full-gate** run on a committed tree leaves a receipt that [`awm change`](#awm-change-new-slug) later binds to a Change Record. The receipt is written to `.awm/sensors/runs/<full-commit-sha>.json` (mode `0600`, replaced atomically), next to a `.gitignore` containing `*` that the command creates with the directory, so `git add -A` can never commit receipts. New receipts use **schema `1`**: `schema`, `commit`, `ranAt`, `cliVersion`, `overall`, `sensors` (name to status, sorted by name) and a `digest` that readers recompute. Schema `2` receipts written by earlier versions remain readable, and their per-sensor measurements earn nothing. A receipt whose digest or shape does not match is treated as absent (`receipt-invalid`). A `fail` verdict is recorded too; only `overall: pass` satisfies `change validate --strict`.

A receipt is valid only for the verified commit. Every later change outside `docs/changes/` is late, documentation included, whatever inputs the sensors declare (for a record added under a [quality cycle](#quality-cycle-awm-cycle), the cycle's delivery check decides instead).

Under an open quality cycle, a run that leaves a receipt also ties it to that run, which [`awm cycle seal`](#awm-cycle-seal) requires. If it cannot, the verdict and receipt stand and stderr says `awm: receipt not bound to the run: ...`.

```json
{
  "schema": 1,
  "commit": "3c60912fa21e258ff0e7c34ca3a6518967605731",
  "ranAt": "2026-12-25T06:30:34.026Z",
  "cliVersion": "9.24.3",
  "overall": "pass",
  "sensors": {
    "nofile": "pass",
    "unit": "pass"
  },
  "digest": "sha256:1d5ff8028ed355be3ba837143b92148e0baabcb0b464c3217ae68453c9e83599"
}
```

No receipt is written, and stdout and the exit code stay exactly as above, when:

- the selection is partial (`--fast` or `--slow` alone, `--changed`, or `--slice`; `--all` and no flag are full). This case is silent for speed/changed filters; `--slice` never certifies a Change Record receipt.
- the working tree has any uncommitted or untracked change before the run, apart from the local state under `.awm/sensors/runs`, `.awm/journal`, `.awm/ledger`, `.awm/evidence` and `.awm/track.json`. A modified tracked `.awm/sensors.json` does count.
- HEAD moved or a tracked file changed during the run. Untracked files that sensors create (build or coverage output) do not prevent it.
- a sensor did not finish (for example, a timeout or a signal cut it off).
- **under the [quality protocol](#quality-cycle-awm-cycle) only**, a file that Git was told not to check (`assume-unchanged`, `skip-worktree`, sparse checkout) differs from HEAD or is missing. The protocol applies when a configured registry declares `quality-evidence/v1` (or cannot be read), or while this repository keeps a run of it that was not closed. The line on stderr names the files that differ and those that are not on disk, and what to do with each; a sparse checkout therefore gets no receipt there. Without the protocol, the receipt follows what Git reports as clean.
- no sensor ran, every sensor was skipped, the manifest had schema-invalid entries, the manifest is on the `generic` fallback over a real stack (`packDrift`), or the verdict is `not_certified`: a receipt certifies the whole declared sensor set or nothing.
- the manifest that ran is not the repository root's `.awm/sensors.json`, for example when run from a package directory of a monorepo.

For a full selection, each of these prints one line on **stderr**, for example:

```text
no sensor receipt written: working tree has uncommitted changes (commit them first)
no sensor receipt written: the manifest that ran is not the repository root's .awm/sensors.json (a receipt certifies a whole commit)
no sensor receipt written: every sensor was skipped, so the run certified nothing
no sensor receipt written: no sensor ran, so there is nothing to certify
```

Only `awm sensors run` writes receipts. The read-only sensor run behind `awm plan admit --verify-sensors` and `awm preflight --verify-sensors` does not. Receipts are not pruned: one small file per clean full run.

### `awm sensors status`

Report static readiness: `READY`, `DEGRADED` (a declared prerequisite is
missing), or `NOT_CONFIGURED`. `READY` is not a health or certification claim:
`status` never dispatches a project sensor. Use `awm sensors run` for an
empirical verdict, or `awm preflight --verify-sensors` for the full read-only
handoff gate.

### `awm sensors baseline`

Snapshot current findings as an accepted baseline (`.awm/sensors.baseline.json`) so sensors fail only on **new** findings. Commit the file to share the ratchet. Use on legacy repos with large pre-existing debt; skip on greenfield.

#### Test sensor findings and results artifacts

The `test` sensor can emit one stable finding per failed test when a structured results artifact from **this** run is available. Without that artifact it keeps the legacy synthetic exit-code finding (`SENSOR[test] failed (exit N)`), which cannot ratchet individual failures.

**Default artifact paths** (under the sensor execution `cwd`, tried in order): `coverage/awm-test-results.json`, then `coverage/awm-test-results.xml`. Defaults live under `coverage/` so read-only admission (`awm plan admit --verify-sensors`) can skip that directory when it is gitignored and contains no tracked files — otherwise admit may still see mutations. Prefer keeping `coverage/` gitignored with no tracked files inside it.

**Optional `resultsFile`:** a contained relative path on the sensor entry (project-declared or pack-bound override). When set, that path is the only candidate.

**Wiring examples** (the CLI does not inject runner flags — operators must write the artifact themselves):

| Runner | Write JSON/XML into the default or `resultsFile` path |
|---|---|
| Jest | e.g. `jest --json --outputFile=coverage/awm-test-results.json` (or equivalent reporter) |
| JUnit XML | any runner that writes JUnit XML to `coverage/awm-test-results.xml` |
| pytest | `pytest --junitxml=coverage/awm-test-results.xml` |

**Exit × artifact state table** (freshness: only an artifact created or changed by this spawn counts as usable):

| Exit | Usable fresh artifact | Findings | Exit explained? | Result | `failureKind` |
|---|---|---|---|---|---|
| 0 | no | — | — | `pass` | — |
| 0 | yes | 0 | — | `pass` | — |
| 0 | yes | ≥1 | — | `fail` | `findings` |
| ≠0 | no / unusable / stale | — | — | synthetic `fail` | `exit-code` |
| ≠0 | yes | 0 | — | synthetic `fail` | `exit-code` |
| ≠0 | yes | ≥1 | no | synthetic `fail` (do not baseline to pass) | `exit-code` |
| ≠0 | yes | ≥1 | yes | `fail` → baseline | `findings` |

**Re-baseline advisory:** when the accepted baseline entry for `test` is empty or only the synthetic exit-code shape, `awm sensors status` / `run` / `baseline` emit a non-blocking advisory to re-run `awm sensors baseline` after wiring a results artifact. On `awm sensors run`, that advisory is written to **stderr only** so stdout remains a single parseable JSON document. Exit codes collide under fingerprint masking (`exit 1` ≡ `exit 2`).

**Packs do not write the artifact.** Pack-bound projects must override the test script/`cmd` or set `resultsFile`. Minimal project override example:

```json
{
  "schemaVersion": 3,
  "mode": "project-sensors",
  "sensors": {
    "test": {
      "source": "project",
      "enabled": true,
      "command": {
        "executable": "jest",
        "resolution": "node-modules-bin",
        "args": ["--json", "--outputFile=coverage/awm-test-results.json"]
      },
      "formatter": "test",
      "resultsFile": "coverage/awm-test-results.json",
      "inputs": ["**/*.test.ts", "**/*.spec.ts"]
    }
  }
}
```

Do **not** combine `--coverage` / coverage thresholds on the test sensor command used for the ratchet — use a separate coverage sensor. For out-of-range toolchains (for example TypeScript 4.x), declare a project sensor with `formatter: tsc` rather than stretching a pack variant past its certified range.

### `awm sensors install`

Install the **`PostToolUse`** hook in `~/.claude/settings.json` so fast sensors run automatically after each file edit. This installs **only the per-edit *trigger*, not the sensors** — the checks and the completion gate are identical on every agent. **Claude Code only:** OpenCode has no hooks, so it has nothing to install here; it runs the same sensors at the completion gate (`awm sensors run`, via `verification-before-completion`). The difference is *cadence* (Claude gets an extra early loop), not *coverage*. The installed command is `awm sensors hook-fast`; an entry that still says `awm sensors run --fast` is updated in place by `awm sensors install` and `awm update`, leaving other hooks as they are.

### `awm sensors hook-fast`

What the `PostToolUse` hook runs: the fast sensors, unless the quality cycle of this checkout is frozen. The reason names why:

| `reason` | When |
|---|---|
| `quality-cycle-sealing`, `-sealed`, `-closed` | The cycle's phase record says so. `closed` does not carry over to a later explicit run. |
| `quality-cycle-legacy-complete` | No open run, and this branch committed an `awm-qa-complete` marker on a plan without the new protocol. |
| `quality-cycle-recovery` | The phase record cannot be trusted, or a marker has no proven seal or provenance: uncommitted, under an open run, or on a `quality-evidence/v1` plan. |

A linked `.awm` or `.awm/evidence` does not freeze by itself: only cycle state behind the link does. When `recovery` comes from something that could not be read, `remedy` names the path, the cause and the next step.

A seal keeps freezing on a branch cut from the one that sealed (for documentation, retrospective or close) while HEAD holds the sealed commit, the delivery base has not taken it (on the trunk, being in the base is not delivery) and nothing technical changed since, committed or not. A technical change, a merge after the seal or a run bound on that branch is new work. A run only opened (`pending`, no `cycle bind` yet) relieves nothing: the seal keeps freezing, also for a request that names the sealed run, and it is `cycle bind` that starts the new work, before any change. In the checkout that holds the sealed run, `bind` is refused (`destination-occupied`) until that run is closed; meanwhile bind the new run to another worktree. The working tree is compared as Git sees it (only the paths it reports are read), so a change hidden from Git keeps the seal in place; delivery still reads the whole tree. A seal that could be the one checked out (it shares undelivered work with the branch that sealed, or it was taken on the trunk) and whose approval, phase state or manifest cannot be read leaves the branch in `recovery`.

While frozen nothing is launched and the output is `overall: "skipped"` with that reason, never a pass, and the command exits `0` so the host does not report an error on every edit (`awm sensors run --fast` keeps its usual exit code). Known limit: a marker committed directly to the base branch, with no open run or phase record, cannot be told apart from a historical one.

---

## Quality cycle (`awm cycle`)

`awm cycle open --flow <id>` negotiates the `quality-evidence/v1` protocol with the configured registries. A registry declares it with `"protocols": ["quality-evidence/v1"]` in its `awm-registry.json`; the run then pins the CLI version and that registry's commit (`protocol` in the output, `null` when none declares it). Until the run is closed, while the installed pair differs from the pinned one it is suspended (`incompatible-pair`, `protocol-pair-mismatch`, `ADMISSION_PROTOCOL_PAIR_MISMATCH`): it is not resumed, nothing is dispatched and no plan is admitted; restoring the pair resumes the same run id. A sealed run stays frozen, so no sensor runs. On a run not yet sealed, an explicit `awm sensors run` and the edit hook keep working: they neither resume nor admit the cycle. The suspension never prevents [`awm cycle abandon`](#abandon) of an unsealed run, and its message names that way out. A closed run no longer depends on the pair. A run that negotiated nothing cannot be sealed (`protocol-not-negotiated`).

Errors print `awm cycle <verb>: <code>: <message>` on stderr and exit `1`;
`seal`, `apply` and `finish` print a `{"status":"rejected","reasons":[...],"details":[...]}`
report instead, where each detail names the next step.

| Verb | What it does |
|---|---|
| `open --flow <id> [--base <ref>]` | Reserve a run and freeze the expectations of a flow. Prints `runId`, `state`, `protocol`. QA reviews from the merge base of HEAD with the delivery base ([what QA reviews](#the-run-base)). |
| `bind --run <id> --worktree <path>` | Transfer custody once to a worktree of this repository, or to this checkout. Required before `reserve` or `seal`, even when you stay in the same checkout. |
| `resume --run <id>` | Continue a run from its bound root. |
| [`abandon --run <id> --reason <text>`](#abandon) | Drop a run for good: an unsealed one from its checkout, or with `--checkout-lost` one whose checkout is gone. It certifies nothing. |
| `observe --run <id>` | Record one typed fact, a JSON object read from stdin, as an agent declaration. |
| `reserve --run <id> --scope <id> ...` | Reserve one delegated dispatch (see below). |
| `capsule --run <id> --role <role>` | Print the Evidence Capsule of one role for the current candidate. With `--slice`, `--base <commit>` narrows the diff to the slice; with `--branch` it may only be the QA base of the run: the seal certifies from there, and a two-point diff from an earlier commit would hide what the branch reverts or deletes. With `--dispatch`, the plan it delivers is [bound to that reservation](#capsule-plan). |
| `verdict --run <id> --dispatch <id>` | Read a result or collect it with `--parent-thread <id>` on Codex. See [declared results](#declared-results) for unavailable capture. |
| `policy propose --file <path>` | Show the change of a proposed write policy and its approval digest; writes nothing. |
| `policy accept --file <path> --approve <digest>` | Write and commit `docs/awm/workflow.json`. Run only with the owner's explicit approval, before the seal. |
| [`seal --run <id>`](#awm-cycle-seal) | Approve one commit after QA. |
| `reopen --run <id>` | Set the seal aside and return to execution and QA. A closed run cannot be reopened. |
| `apply`, `finish` | The steps after the seal (below). |

### Collect a Codex dispatch

From the bound checkout, use the original controller session and Codex home:

```sh
awm cycle verdict --run <runId> --dispatch <dispatchId> --parent-thread <parentThreadId>
```

A completed answer alone cannot establish who received the assignment. The CLI
supports the original collaboration call with its prompt. For Codex multi-agent
V2, pass the new reservation's `taskName` unchanged as `task_name` to
`spawn_agent`, and the separate `header` as the first line of its message.
The opaque transport nonce is independent of the dispatch UUID. App Server
must show exactly one matching start and the same spawn path and parent on
the receiving thread. AWM checks the full views and root turn. The child's
verdict must independently match the dispatch UUID. This works with encrypted
messages and does not open the private rollout.

The dispatch reader processes UTF-8 JSONL incrementally. It reads the entire
parent before selecting a child, including any conflicting calls at the end.
It retains the fields used for linkage, the first 128 characters of legacy
assignment prompts (more than the full dispatch header), and the child
fields used to check the original prompt, answer, and turn. Large parent
messages and tool output are discarded during parsing. The client still
requests full views in one snapshot per thread. Paging by turn would not
bound a single oversized turn and would require a consistent snapshot
across pages. App Server itself may still load the full history.

The 30-second query budget covers initialization and both threads. A separate
512 MiB wire budget limits total work. Each message is limited to 96 levels,
1,024 code units per key, 128 characters per numeric field, 300,000 retained
values and 8 Mi UTF-16 code units of retained text. Existing limits on turns,
items and verdicts still apply. No transcript is written to disk by the reader.

For earlier V2 calls without the nonce, it matches the exact first line of the original `collaboration.spawn_agent`
message to a unique start by call ID and parent turn. It checks the child's
parent, single full turn and root turn before consuming the return. Names,
waits and final messages cannot replace this evidence.

Only that last fallback needs private history. The parent rollout must be a readable regular file under
`$CODEX_HOME/sessions` (default `~/.codex/sessions`), located by App Server.
The reader rejects symlinks, invalid data and files over 16 MiB or 100,000
records. It does not export conversation text. A remote host may not expose
its history to a local App Server.

For an open reservation, check `acceptedAsVerdict`, `reason` and `next`:

- `codex-read-limit` (limit-exceeded) — a resource bound was reached. The
  message identifies the bound. Keep the reservation and retry native
  collection when the complete response can be read.
- `codex-read-incomplete` (io) — an invalid, interrupted or timed-out read.
  Check App Server availability and retry the same dispatch. Neither this nor
  a resource limit permits declaration, even if the channel later disappears.
- `contradiction` — the returned body disagrees with the terminal verdict.
  Resolve the conflict before approval. A declaration cannot override it.
- `codex-turn-pending` — wait and run the same command again.
- `codex-link-missing` — check the original session and local history, then
  retry the same reservation. If the evidence cannot be recovered, reserve
  the next round with a fresh child and the new taskName only if a new review is necessary.
- `native-capture-unavailable` — use the [declared result](#declared-results)
  from the completed child. Never dispatch a second model just to establish provenance.
- `codex-link-ambiguous` — use a new reservation and child. Multiple turns
  on a V2 reviewer cannot prove which turn fulfilled that assignment.

If an older dispatch lacks the independent thread identity, resume with its
original Codex controller. Changing controllers cannot prove independence
from that earlier child (`legacy-identity-unverified`).

For a transient server error, retry once App Server is available. Start each
new assignment with its own exact `AWM-DISPATCH/1 <dispatchId>` line.
Never edit receipts or substitute another child's verdict. Collecting a
delegated implementation identifies the author and does not approve a review.

### Capsule plan

A capsule never hands out a plan the [seal](#awm-cycle-seal) would refuse for
one of these two reasons. It is refused before anything is delivered or recorded:

- A journal of this branch that is not complete is bound to another plan, or to
  another version of it. This holds with and without `--dispatch`.
- The capsule has `--dispatch` and its plan is not under `docs/plans/`.

`capsule --dispatch <id>` also says which review the capsule is for, and the CLI
then holds that review to the plan it delivered:

- A reservation made with `reserve --plan` only takes a capsule of that plan, in
  the same effective version (checkboxes and phase marks do not change it). Any
  other is refused before it is delivered, and nothing is recorded.
- A reservation without a plan keeps the plan of the first capsule delivered to
  it; a capsule of another plan or version is refused.
- At the [seal](#awm-cycle-seal), the plan delivered to each review that counts
  has to be the sealed one (`plan-mismatch`), also without `--plan`.

That binding is per reservation: a new round starts clean, and only the latest
round of each obligation counts. For branch QA, reserve each parallel quality reviewer
with its own `--lens`, repeat that lens on its capsule and use an explicit `--round` on
the reservation. All panel returns for that same obligation, candidate and round
count, even with an omitted lens. A clean peer cannot clear a pending review or a
rejection. Reserve a new round for the same lens after correction. A capsule asked for without `--dispatch`
cannot be attributed to a review, so it binds nothing. Capsules are not required.

### The run base

`open` resolves the delivery base as `change new` does (`--base`, else the first default branch that shares history with HEAD) and keeps its ref. Pass `--base <ref>` when the branch delivers somewhere else: a branch, a tag or a commit id. Revision syntax (`HEAD~1`, `@{...}`, ranges) is not accepted, and a name that cannot be resolved is refused.

What QA reviews (capsule, reservations, verdict checks and the seal) starts at the merge base of HEAD with that ref **as it is at that moment**, not at the HEAD the run was opened at. So design, plan and code committed before `open` are reviewed too. While the ref follows the delivery base (a branch name), QA reads the diff that will be delivered, and what a merge of the base brought in is not in it. A commit id stays where it is, and with no resolvable base the run base is used: then what a merge brought in stays in QA's diff, and a path both sides changed is [not certified](#when-a-sealed-run-is-required). When the merge base moves (the base was merged, or took commits of the branch), the verdicts already given are stale. The seal records the base it used.

Declared limit: the delivery ref is local. Moving it (a local or remote-tracking branch) over commits of the branch before the reviews narrows what QA reads; the record is derived from the same ref, so only a clone with the real base sees the wider range.

The **run base** (the merge base at `open`; HEAD when no default base can be resolved, and then a run covers only what comes after it) takes over while HEAD is not ahead of the delivery base: work on the trunk itself. Phase marks and the worktree `bind` accepts are still judged against the HEAD at `open`.

### When a sealed run is required

With the protocol required, `change new` and `change new --refresh` require a sealed, closed, deliverable run with passing sensors. Declared reviews carry a mandatory provenance notice in risks. Anything else is refused, and a sensor receipt for HEAD is never used instead: not finding a run does not fall back to the historic rules.

The protocol is **required** when:

- a configured registry declares `quality-evidence/v1` (or its `awm-registry.json` cannot be read); or
- the repository keeps a run that negotiated it and did not close: open, sealed but not closed, or abandoned; or
- it keeps a run record that cannot be read.

A run that negotiated nothing leaves no obligation, open or abandoned. When an unreadable manifest is what requires the seal, the refusal names the registry and its repair.

So a run keeps its obligations when the CLI and registry pair changes or the registry is removed: restore the pair and complete a cycle, or use the [exemption](#awm-change-validate-path). A repository that abandoned a run keeps requiring a seal after uninstalling the registry. Everywhere else the historic rules apply.

A run **covers** a branch when this checkout sealed it, the base its seal records is the delivery merge base or an ancestor of it, the sealed commit is in `merge-base(base, HEAD)..HEAD`, and nothing after that commit goes beyond what the delivery check allows. A seal whose base is later than the merge base is refused (`cycle-not-sealed`), naming the commits its QA never reviewed: open a run with `--base <merge-base>` and take the change through QA. So is a seal when a path the branch changes against the delivery base also changed in that base after the point QA read from: its QA diff did not show what the branch does to what the base holds now. That happens when the base was merged under a QA base that did not follow it (`--base <commit>`, or none resolved), or took commits of the branch after the seal. The refusal names the paths, with the same remedy. When HEAD is not ahead of the delivery base (work on the trunk itself), pass `--base <ref>` naming where the work starts.

When a seal this checkout already holds covers the branch from another delivery base, the refusal names that `--base` first, after checking that it certifies: the branch the run was opened against, when it is ahead of the base asked for (stacked branches), or, when the run was opened against the default delivery base and HEAD is on that branch (the trunk), the commit QA read from. Opening against a feature branch's own name or `HEAD` does not make it a trunk, and a repository without a remote whose trunk is not `main` or `master` gets no such proposal. A base pinned to a commit, or one behind the base asked for, is never proposed.

Local cycle state **applies** to the branch when it is:

- a seal whose commit is in that range, held by this checkout even if it was taken while the checkout had another path (renamed or copied): the delivery check then refuses it (`seal-foreign-checkout`);
- a lost seal, or one whose commit left the history, of a run whose record names this checkout and this branch (or whose audit record the branch adds), while the audit record is not in the base;
- a run that did not close, or was abandoned, whose record names this checkout and this branch, while its audit record is not in the base. A seal taken after an abandonment supersedes it when that seal covers the branch, or was taken by this checkout for this branch and is in its history; a seal of another branch that reached the base does not. A run abandoned without ever being bound does not void a seal that covers the branch (one with no branch name, opened with HEAD detached, applies to none once abandoned); where no seal covers, it applies like any other. An open run is never superseded: seal it or abandon it, and the refusal says when abandoning it leaves a covering seal in force (it was never bound).

While applicable state is open, abandoned, limited, incompatible or not deliverable, there is neither success nor exemption. AWM does not guess from ancestry, the reflog, patch identity or content which other branches carry the work of a run: a branch that no sealed run covers is simply not certified.

### `abandon`

```
awm cycle abandon --run <id> --reason <text> [--checkout-lost]
```

`abandon` drops a run for good. It takes an explicit run id and a reason of one line (at most 500 characters).

- **Without `--checkout-lost`** it admits only an unsealed run, from the checkout that holds it (the same directory, even after it was moved or renamed; the record is then written where it is now). A sealed run is refused (`reopen` it first), and so is a closed one, a run of another checkout, and a checkout with uncommitted changes (commit or discard them first).
- **With `--checkout-lost`** it is the administrative recovery of a run whose checkout is gone for good, and the only way out for a sealed one. It is accepted only when all of this holds: the path of the checkout does not exist (one that cannot be read does not count); no registered worktree is that checkout, and no registered worktree has a missing directory (run `git worktree repair` or `git worktree prune` first, after `git worktree unlock <path>` for a locked one, which `prune` skips); and neither this checkout nor another registered worktree holds the local state of the run (`.awm/evidence/cycles/<id>`). On any doubt it is refused. When another directory now stands at the path of the checkout, neither form works while it is there: move it elsewhere (or remove it), then use `--checkout-lost`.

Both work while the pinned CLI and registry pair differs. `abandon` adds `run.abandon` to the run's audit record with a digest of the reason (the text stays in the local cycle record, out of Git), deletes neither the run directory, the seal state nor any other evidence, and repeating it changes nothing. It prints `runId`, `status`, `repeated`, `recorded` (`audit`, or `local` when the audit record cannot be written) and `next`.

An abandoned run is terminal: it never completes a seal, the docs or retro phase, the closure, a Change Record or a delivery (`run-abandoned`), even if its checkout reappears. Afterwards the checkout is free: the edit hook and explicit launches are no longer held by that run and a new run can be opened and bound. A QA mark left in a plan without a seal keeps silencing the edit hook, as any such mark does, until it is removed (`reopen` removes it). The abandoned run's audit record stays in `docs/awm/audit/`: commit it before sealing another run. The work is not certified by abandoning it: on its branch it needs a new sealed run, unless the run was never bound and another run's seal already covers the branch.

Known limit: a worktree moved by hand, pruned, and holding no local cycle state cannot be told apart from a deleted one. If it reappears, its run stays abandoned.

### Declared results

Use the native return first. In a session where the CLI reports `native-capture-unavailable`
for the Codex parent, or the Claude Code or Cursor capture hook is missing, the controller can
record an already completed child from the **same** session. Do not launch a second model.
Pass the actual child ID and pipe its original final review (including the terminal
`AWM-VERDICT/1` line, up to 64 KiB total) via stdin. For an implementation supply the
child ID only. The implementer never supplies a review.

```
awm cycle verdict --run <id> --dispatch <dispatchId> --declare <child-id> [--session <cursor-session>]
```

For a review the result has `status: declared`, `assurance: declared` and no native receipt.
A declaration records the controller's account. It cannot prove who did the work.
Each reviewer must still be independent and report a current verdict. Empty or conflicting
answers, a pending native turn, wrong parent, identity reuse, managed reservations and
journal obligations cannot be cleared this way. Only a clean result counts toward approval.
Use the same dispatch to read the stored result. Its audit event has agent origin.
When any required review is declared the seal is `declared` with passing sensors,
or `limited` if sensors are explicitly unavailable. Keep the provenance notice in the
Change Record and PR. No tests or sensors run in documentation, retro or finishing.

### Managed Codex review in Cloud

When the host does not expose either thread to App Server, a controller can
explicitly reserve and launch a fresh, independent reviewer. Requires POSIX,
a bound run, the controller's own `CODEX_THREAD_ID` for reservation and launch,
a native-dispatch compact plan, a trusted Codex binary on PATH,
a login and network access to the model. Check these prerequisites before
spending a round. Use the built CLI from the candidate during development.

```sh
awm cycle reserve --managed --provider codex --session "$CODEX_THREAD_ID" \
  --run "$run" --plan "$plan" --scope S1 --phase build --role specification \
  --implementer parent --round 1
# Set dispatch to the returned dispatchId. Only this explicit call starts a model.
awm cycle review --run "$run" --dispatch "$dispatch" --parent-thread "$CODEX_THREAD_ID"
awm cycle verdict --run "$run" --dispatch "$dispatch"
```

Declare the actual implementers. Use separate reservations for specification
and code-quality on a slice. QA uses `--scope branch --phase qa` with
`--role fidelity` or `--role quality-lens --lens <lens>` for each required
lens. Do not substitute this command for implementation, design reviews,
routed jobs or the other QA obligations.

The controller builds the capsule and supplies the prompt directly to a
fresh ephemeral read-only Codex process, using its default model. It consumes
only that process's single completed turn. The process is limited to ten
minutes and 4 MiB of events. Access failures, incomplete turns and ambiguous
output cannot issue a clean receipt. Assurance remains local-bound. No
transcript import, manual verdict or automatic fallback is supported.

A reservation pays for at most one launch. Reading the verdict never launches
a model. If interrupted after launch, check the cause before reserving a new
round. Use the same obligation and a higher round. A clean return applies to
that obligation and candidate only. The normal independent reviews, sensors
and `cycle seal` gates still apply.

### Plans stored outside the checkout

Keep the approved Markdown at its source. Supply a UTF-8 JSON object with exactly
`plan` (Markdown text) and `documents` (an array of `{"path":"docs/design.md","text":"…"}`).
Use the paths declared in the compact manifest. Omitted sources are project files.
The CLI reads at most 16 MiB on stdin and 1 MiB per text. It never fetches a URL.

```sh
awm cycle import-plan --preview < "$package"
# After approval, open and bind a cycle in each target checkout.
awm cycle import-plan --run "$run" --ref helix:plan-42@7 --digest "$approvedDigest" < "$package"
awm cycle resume --run "$run" --status-only
```

Approve the preview's `bundleDigest` once. It covers the plan and the sorted document
paths and content hashes. Preview checks the package only. Import before the first
dispatch, using an active quality-evidence/v1 cycle and a short nonsecret alias.
Use the returned `planPath` for admission and review in that checkout. The CLI
verifies the immutable copies before use, including when a local namesake exists.
The audit record uses the run ID, alias and bundle digest. Never commit private
copies or pass them to `change new --plan`. Link the issue instead.

After interruption, consult `--status-only` from the bound checkout and follow
`next`. An ordinary resume registers the session. Restore missing approved bytes
before continuing. Changed content requires fresh approval and a new cycle.
For external plans the seal and local phase records take the place of Markdown
completion marks. Finish docs, retro and close in order without further sensors
or tests. A clean clone can run ordinary `change validate`. Strict validation
requires the original local receipt. Do not commit it or regenerate it after QA.

### `awm cycle reserve`

```
awm cycle reserve --run <id> --scope <id> [--kind implementation|review] [--provider claude-code|codex|cursor]
                  [--session <id>] [--phase <phase>] [--role <role>] [--lens <lens>] [--round <n>]
                  [--implementer parent|<dispatchId>] [--plan <path>] [--requested-model <id>] [--managed]
```

The default kind is `review`, which requires `--phase`, `--role` and at least
one `--implementer`. A review of the whole branch is reserved with `--scope
branch`; only that scope, with `--phase qa`, covers a QA track at the
[seal](#awm-cycle-seal). `--session` defaults to `CLAUDE_CODE_SESSION_ID`; pass it
on other hosts. The output carries `dispatchId`, `header`
(`AWM-DISPATCH/1 <dispatchId>`) and `capture` (`installed`, `missing`,
`on-collection`, `managed` or `unknown`: whether the host hook that collects the verdict is
there). The header must be the first line of the delegated prompt, and the
reviewer's final message ends with one line:

```text
AWM-VERDICT/1 {"dispatchId":"<dispatchId>","result":"clean","findingIds":[]}
```

`result` is `clean`, `changes-requested` or `interrupted`.

### `awm cycle seal`

```
awm cycle seal --run <id> [--plan docs/plans/<plan>.md]
```

Seal runs no sensor and no test: it judges what already exists. The run must
be bound (`awm cycle bind`; otherwise `invalid-state: the run is not bound to
a worktree`). In order:

1. Commit everything. A dirty tree is rejected (`tree-dirty`).
2. Run full `awm sensors run` on that commit, after binding, and get `pass`.
   A project whose committed manifest declares `opt-out` or `native-gate` skips
   this and seals as `not_certified`.
3. Get clean reviews of that commit with native or declared provenance, by reviewers that are
   not implementers and with no blocker or pending dispatch. What is required
   follows the flow frozen at `open`:
   - `development-process`, a flow that declares a `qa` step that applies or
     whose applicability is unknown (an approved project exception on that step
     changes nothing), and a flow that cannot be reconstructed
     from the run record: both QA tracks, a `fidelity` review and a
     `quality-lens` (or `security`) review, by different reviewers, each reserved
     with `--phase qa --scope branch`. The reservation is what says a review is of
     the branch: one of a slice or a task (any other scope) covers neither track,
     with a plan or without one;
   - any other admitted flow (for example `systematic-debugging`): at least one
     independent review of this commit (`review-missing` otherwise).

   Whether one review is enough is decided at `open` and kept with the run in
   `<git-common-dir>`, not read back from the versioned audit record: what that
   record says can only add obligations. An agent declaration never relaxes this. Sensors, distinct identities and the
   order of specification and code-quality reviews are required alike. An
   obligation is its phase, role, lens and scope: a rejection is only resolved
   by a later review of that same obligation. If the
   branch has a journal in progress, `awm job gate` governs instead.
4. `awm cycle seal --run <id>`, with `--plan` if the run does not name one yet.
   The plan of the run is what `--plan`, an earlier seal, the journal, the
   [capsules delivered](#capsule-plan) to the reviews that count and the
   `reserve --plan` of its reviews name: those of the `qa` phase or, when none of them
   names a plan, those of the other phases (of each review, its latest reservation
   that names one). Leaving `--plan` out does not drop it. Two
   different names are refused (`plan-mismatch`), and so is a plan that is not in
   the commit (`plan-invalid`); a new round of the review replaces the name it gave.

A run that negotiated no protocol cannot be sealed. The output is
`{"status":"sealed","level":"certified"|"declared"|"limited",...}`. With a plan, seal
appends the `awm-qa-complete` mark to it; commit that change later with the
other phase marks.

### After the seal

In this order:

1. `awm cycle apply --run <id> --phase docs|retro --file <patch.json>` for the guides the approved policy grants, then `awm cycle finish --run <id> --phase docs` and `--phase retro`. Commit those changes.
2. `awm cycle finish --run <id> --phase close [--delivery merged|pull-request|kept|discarded|unknown]` checks the delivery, records `run.close` and closes the run. A closed run takes no further phase writes and is not reopened. Run the same command again after step 3: on a closed run it checks that HEAD holds the complete record and that nothing else moved since the seal, and rejects by name otherwise. This is the delivery check of a `not_certified` run.
3. Commit the complete record by its exact path: `git add -f -- docs/awm/audit/<id>.jsonl` and `git commit`. A missing or empty record is only warned about; one that lost lines (`audit-incomplete`) or is not committed (`audit-uncommitted`) blocks delivery.
4. For a certified or declared run: `awm change new <slug>`, then `awm cycle apply --run <id> --phase record --file <patch.json>` for the narrative (`title`, `summary_short`, `manual_validation`, `risks`, `rollback` and the four body sections; nothing else), commit the record alone, and `awm change validate --strict`. Pass the same `--base <ref>` to `change new`, `apply --phase record` and `change validate`: `apply` resolves and refuses it as `change new --refresh` does, holds the same coverage from it (without it, from the default delivery base), and takes it only for `--phase record`. The record holds the fields derived from one base: when the base given to `apply` derives another `type`, `scope`, `semver`, `breaking` or `modules`, the patch is refused (`record-base-mismatch`) and nothing is written. Pass the `--base` the record was derived from, or refresh it first with `awm change new <slug> --refresh --base <ref>`; any name of the same effective base is accepted.

Any change after the seal to the executable permission of a file is a technical change (`forbidden-change`), where the filesystem records it (not on Windows).

A patch file is `{"path", "priorDigest", "content"}`, where `priorDigest` is `sha256:<hex>` of the current file (`null` when it does not exist). A run sealed with the limitation `not_certified` closes the same way and gets no Change Record; do not add `Change-Record: none` to hide that.

## Change Records (what each change did, verified)

A **Change Record** is one file per change, `docs/changes/YYYY-MM-DD-<slug>.md`, that pairs fields the CLI derives from git and from a [sensor receipt](#sensor-receipt) with narrative the author writes. `awm change new` creates it, `awm change validate` checks it, and `awm changes list` answers what merged, what was released and what has no record. The concept and its opt-out are explained in [How AWM works](framework.md#change-records). All three commands run inside a git repository, never write outside `docs/changes/`, and report every failure as `code: message` on **stderr** with exit `2` (`validate` prints its verdict report on stdout instead, see below).

### `awm change new <slug>`

Create the record skeleton for the current branch.

```
awm change new <slug> [--base <ref>] [--plan <path>] [--issue <url>] [--model <m>] [--session <s>] [--refresh]
```

| Flag | Description |
|---|---|
| `--base <ref>` | Base branch, the only candidate when given. Default: the first of `origin/HEAD`, `origin/main`, `origin/master`, `main`, `master` that names a commit and shares history with HEAD, so a shallow remote ref gives way to the next. `main` and `master` are the local branches, never a tag of that name. |
| `--plan <path>` | Repo-relative path of the plan file to link (`links.plan`); must be an existing regular file inside the repository. |
| `--issue <url>` | `https` issue URL to link (`links.issue`); credentials in the URL are rejected. |
| `--model <model>` | Provenance: model identifier (one line, at most 200 characters). |
| `--session <session>` | Provenance: session id or URL, same limits. The record is committed, so avoid internal URLs in public repositories. |
| `--refresh` | Recompute only the derived fields and `verification` of the existing record. Cannot be combined with `--plan`, `--issue`, `--model` or `--session`. |

`<slug>` matches `[a-z0-9]+(-[a-z0-9]+)*` and is at most 64 characters; the date in the file name is today's UTC date. The derived fields come from the non-merge commits of `merge-base(base, HEAD)..HEAD` that touch at least one path outside `docs/changes/`, so committing the record never changes them:

- `type`, `breaking`, `semver`: from the conventional-commit subjects, with the release parser. `semver` is `major` if any commit is breaking, else `minor` if any is `feat`, else `patch` if any is `fix` or `perf`, else `none`. `type` is the highest-impact commit's type (breaking > feat > fix > perf > first commit).
- `scope`: the most frequent scope, or `null`.
- Commits that only touch `docs/plans/` (the plan, its amendments and lifecycle marks) do not choose `type` or `scope`, unless every conventional commit is like that; they still count for `semver` and `breaking`. When the code commits are not conventional (for example `Update the code` next to `docs(plans): plan it`), `type` and `scope` come from every conventional commit, here the plan's (`docs`, `plans`): no type is invented.
- `modules`: the sorted parent directories of the changed files, cut to three segments (`.` for root files).
- `verification`: `commit`, `overall`, `sensors` and `receipt_digest` copied from the receipt of HEAD.
- `provenance`: `agent`, `started_at` and `finished_at` from the branch journal when present; `model` and `session` only from the flags.

The command requires a committed tree (changes under `docs/changes/` and the local `.awm` state excepted) and a valid receipt for HEAD, so the order is: commit, `awm sensors run`, `awm change new`.

Where the [quality cycle is required](#when-a-sealed-run-is-required), `new` and `--refresh` need a sealed, closed, deliverable run with passing sensors (level `certified` or `declared`) that covers the branch (`cycle-not-sealed` when none does). Before writing they also ask the delivery check about the file they would write and refuse, leaving the disk as it is, a record that is [already delivered](#which-delivery-a-record-belongs-to) (`technical-change`), a delivered record the branch holds with other content (`delivered-record-changed`) and a second record of the branch (`second-change-record`), all as `cycle-not-deliverable`. Creating one counts the branch's own records, changed since the seal or carried from any earlier one; a delivered record does not count, and refreshing the branch's own record stays allowed.

#### Which delivery a record belongs to

`change new`, `change new --refresh`, `cycle apply --phase record` and `change validate` decide it the same way, by path and content, against the merge base and the tip of the delivery base (`--base`, or the default base):

| The record's path | The record is | Effect |
|---|---|---|
| In neither | the branch's own | It is the one this branch writes, refreshes and validates. |
| In the merge base | history the branch started from | It is never rewritten by `change new` or `apply`. |
| Only in the base tip (a squash or a cherry-pick delivered it), and the branch holds that same content | delivered | It is not written, not counted, and `validate` does not list it among the records the branch adds. |
| Only in the base tip, and the branch changed or removed a version of it that the base also had | history the branch changed | `change new` and `validate` refuse it (`delivered-record-changed`); `git checkout <base> -- <path>` and a commit restore it. |
| Only in the base tip, and the branch holds a record of that name that the base never had | the branch's own, sharing a name with a delivered one | Also `delivered-record-changed`, with another way out: `git mv` yours to another name, set its `id` to that name and commit it. Checking the base's version out over it would lose yours. |

A record of the base tip that this branch never had is not missing from it. A base tip that already contains `HEAD` (the trunk) has no history of its own to compare. A base that has not been fetched says nothing about what it delivered.

On a branch with a [quality cycle](#quality-cycle-awm-cycle) the receipt is the one of the **sealed** commit, which is what `verification` records; the fields are derived on HEAD, after the run record is committed, and nothing is run again. When the run record was missing, empty or unavailable, `risks` carries one notice naming it.

```text
$ awm change new add-b --issue https://github.com/o/r/issues/1 --model sonnet-5
Created docs/changes/2026-10-17-add-b.md
```

The skeleton (trimmed) has every narrative field set to the marker `<!-- awm:pending -->`, which `validate` rejects until the author replaces it. The body headings are in Spanish and fixed:

```yaml
---
schema: awm.change-record/v1
id: 2026-10-17-add-b
title: <!-- awm:pending -->
summary_short: <!-- awm:pending -->
type: feat
scope: demo
semver: minor
breaking: false
modules:
  - pkg/.awm
  - src
links:
  issue: https://github.com/o/r/issues/1
verification:
  commit: b8526c39b085ded68bbb2a480af70a4367cc8fba
  overall: pass
  sensors:
    smoke: pass
  receipt_digest: sha256:9fd04fb086e68c586c0bef92794e7746e64b97a2a8514f007e936f909797a4e8
manual_validation:
  - step: <!-- awm:pending -->
    expected: <!-- awm:pending -->
risks:
  - <!-- awm:pending -->
rollback: <!-- awm:pending -->
provenance:
  model: sonnet-5
---

## Qué se hizo
## Qué se probó
## Qué falta validar
## Riesgos y rollback
```

`--refresh` rewrites only the lines of `type`, `scope`, `semver`, `breaking`, `modules` and `verification` (after new commits and a new `awm sensors run`) and leaves every other byte alone; it prints `Refreshed docs/changes/<file>`. A record is never overwritten without it.

Failures (all exit `2`, with a `remedy:` line when there is one):

| Code | Cause and remedy |
|---|---|
| `slug-invalid`, `flag-invalid`, `invalid-input` | Bad slug, flag value or flag combination. |
| `not-a-git-repo` | Run inside a git repository. |
| `base-unresolved` | No base found; pass `--base <ref>`. |
| `no-commits`, `no-conventional-commits` | No commit outside `docs/changes/`, or none with a `type(scope): subject` subject; a type is never invented. |
| `tree-dirty` | Uncommitted changes outside `docs/changes/`; commit your work, then run full-gate `awm sensors run`. |
| `receipt-missing`, `receipt-invalid` | No valid receipt for HEAD; commit your work, then run full-gate `awm sensors run`. |
| `cycle-not-sealed`, `cycle-not-closed`, `cycle-not-deliverable`, `seal-lost`, `history-rewritten` | The protocol is required and no sealed run covers the branch, or the run that applies is not sealed, abandoned, not closed, no longer deliverable as sealed (reasons and paths listed), its seal is lost or its sealed commit was rebased or squashed away; the remedy names the next command. A receipt for HEAD is never used instead. |
| `not-certified` | The cycle was sealed with the limitation `not_certified`: there is no certified record. |
| `record-exists` | A record for that slug exists under any date; use `--refresh`. |
| `record-delivered` | `--refresh`, where no sealed run is required, of a record that is [already delivered](#which-delivery-a-record-belongs-to); record the change under its own name. |
| `record-missing`, `record-ambiguous`, `record-invalid`, `record-changed` | `--refresh` found no record, several, an unparseable one, or the file changed while it was being refreshed (run again). |
| `record-too-large` | The record would exceed 65 536 bytes; the remedy names the cause, a change touching too many directories (split it) or a sensor list too large (reduce it). |
| `unsafe-path` | `docs/changes` or its parent is a symlink; nothing is written. |
| `head-moved`, `io-failed`, `git-failed`, `internal-error` | HEAD moved while deriving, or a git or filesystem operation failed; run again. |

### `awm change validate [path]`

Check the record(s) of the current branch. Read-only.

```
awm change validate [path] [--base <ref>] [--strict] [--json]
```

| Flag | Description |
|---|---|
| `[path]` | Validate that one record, as it is in the working tree. Without it, validate every record **added** in `merge-base(base, HEAD)..HEAD` (at most 50; more yields `too-many-records`), other than the ones [already delivered](#which-delivery-a-record-belongs-to) with the same content. |
| `--base <ref>` | As for `change new`. |
| `--strict` | Also require the receipt of `verification.commit` to exist, match the record, and say `pass`. |
| `--json` | Print one JSON line instead of the text report. |

Exit `0` when valid, `2` when invalid. The text report:

```text
$ awm change validate --strict
Change Record validation: valid
- docs/changes/2026-10-17-add-b.md: valid
```

`--json` prints `{"state": ..., "records": [{"path", "state", "diagnostics": [{"code", "message", "field"?, "remedy"?}]}]}` on one line (`remedy`, the whole next step, accompanies a refusal of the quality cycle and is not clipped); `state` is `valid`, `invalid` or `exempt`:

```json
{"state":"invalid","records":[{"path":"docs/changes/2026-10-17-add-b.md","state":"invalid","diagnostics":[{"code":"code-changed-after-verification","message":"1 file changed after b8526c39b085: src/c.js"}]}]}
```

An operational failure under `--json` (`not-a-git-repo`, `base-unresolved`, `path-invalid`, `git-failed`, ...) is reported in the same shape, with `state: invalid` and one record named `docs/changes`; without `--json` it is the stderr form of `change new`.

**Opt-out.** A branch that adds no record is `invalid` with `record-missing`, unless the trailer `Change-Record: none`, in the final paragraph of a commit message, exempts it; then the state is `exempt` and the exit `0`. The exemption is not a certification.

- Where the [protocol is not required](#when-a-sealed-run-is-required) and no cycle state applies, one commit of the range with the trailer is enough.
- Where the protocol is required or cycle state applies, **every** non-merge commit of the range has to carry it, and no applicable run may be incomplete, abandoned, limited or not deliverable: that run's refusal is reported instead. Limit: content resolved inside a merge commit is not covered by this rule.

```text
$ awm change validate
Change Record validation: exempt (Change-Record: none)
```

The trailer is read from the message itself, so git's `trailer.*` settings do not matter; a `Change-Record: none` line followed by another paragraph does not count.

What is checked, in this order (the checks that read record fields run only once the shape is valid):

| Code | Meaning |
|---|---|
| `record-missing` | No record added and no exemption; or the named file is not a regular file in the working tree. When the branch adds none and an applicable quality cycle refuses it, that refusal is reported instead. |
| `record-uncommitted` | Without `[path]`: the record has uncommitted changes, so the verdict would not describe the committed file. |
| `delivered-record-changed` | The delivery base delivered a record at this path since the branch left it, and the branch changed it, removed it or holds its own under that name ([which delivery](#which-delivery-a-record-belongs-to)). No exemption covers it. |
| `name-invalid`, `frontmatter-missing`, `yaml-invalid`, `yaml-alias`, `unknown-field`, `field-invalid`, `body-section-missing`, `record-too-large`, `input-invalid` | The record does not follow the format `awm.change-record/v1` (allowed keys, field rules, the four body sections in order, at most 64 KiB, YAML without anchors or aliases). |
| `pending-content` | A `<!-- awm:pending -->` marker is left. |
| `derived-mismatch` | `type`, `scope`, `semver`, `breaking` or `modules` differ from what git derives now; one diagnostic per field, showing both values. |
| `verification-commit-foreign` | `verification.commit` is neither HEAD nor an ancestor of it. |
| `code-changed-after-verification` | Anything outside `docs/changes/` changed after `verification.commit` (up to 20 paths listed). Remedy: full-gate `awm sensors run`, then `awm change new <slug> --refresh`. Does not apply to a record added under a quality cycle on the machine that holds it (next rows). |
| `verification-not-sealed-commit`, `cycle-not-closed`, `cycle-not-deliverable`, `not-certified`, `seal-lost`, `cycle-not-sealed`, `history-rewritten` | A record added under a quality cycle must verify the sealed commit of a closed, certified and still deliverable run. |
| `record-commit-not-exclusive`, `changes-after-record`, `audit-notice` | Under a quality cycle: the record is committed alone, nothing outside `docs/changes/` changes afterwards, and the notice about the run record appears exactly once. |
| `receipt-missing`, `receipt-invalid`, `verification-mismatch`, `verification-not-passing` | `--strict` only: no valid receipt for `verification.commit`, the receipt differs from the record's `verification`, or its verdict is not `pass`. |
| `too-many-records`, `diagnostics-truncated` | Output bounds: 50 records per run, 20 diagnostics per record. |

`--strict` can only pass on a machine that holds the receipt (receipts are local).

`validate` requires no local cycle state: it applies the structural rules, the strict ones with `--strict`, the certification of a local cycle when one applies, and the exemption, and keeps them apart.

**Known limitation: certified cycle records in a clean clone or CI.** A clone or CI has no cycle state, so `validate` cannot prove there that anything was sealed; AWM adds no external certification. After the verified commit, the [quality cycle](#quality-cycle-awm-cycle) protocol itself commits the plan's phase marks and the execution record (and any docs or retro writes). Only a machine that holds the cycle judges those by the delivery check. A clone applies the plain rule and plain `validate` fails too, for example:

```text
Change Record validation: invalid
- docs/changes/2026-12-25-demo.md: invalid
  - code-changed-after-verification: 2 files changed after e117a53206f2: docs/awm/audit/8947d12f-343e-4537-8954-9ba824825ce9.jsonl, docs/plans/feature.md
```

A CI job that requires `change validate` will reject such a pull request. Validate certified records on the machine that sealed them. Records made without a cycle are unaffected.

### `awm changes list`

Show what merged into the base branch, with each change's record and derived release state. Read-only.

```
awm changes list [--since <window>] [--base <ref>] [--format text|json|voice]
```

| Flag | Description |
|---|---|
| `--since <window>` | `<n>h`, `<n>d` (n of at least 1) or an ISO date `YYYY-MM-DD`. Default `24h`. Invalid: `since-invalid`. |
| `--base <ref>` | Base branch, the only candidate when given. Default: the first of `origin/HEAD`, `origin/main`, `origin/master`, `main`, `master` that names a commit (the order of `change new`; no shared history with HEAD is needed). |
| `--format <format>` | `text` (default), `json` or `voice`. Invalid: `format-invalid`. |

The command reads the first-parent history of the base ref and the record contents from that ref (never the working tree), so run `git fetch` first if the remote branch is stale. Each commit in the window is classified, first match wins:

| Classification | Meaning |
|---|---|
| `recorded` | The commit adds a valid record. |
| `invalid-record` | It adds a record that fails the format checks (shape only; linked files are not checked). |
| `exempt` | A commit of that change carries `Change-Record: none`. The release bump commit does. |
| `missing` | None of the above. |

Commits older than the first commit that ever added a record are not listed. If no record ever existed, the output says so and the exit is `0`.

```text
$ awm changes list
WHEN              CLASSIFICATION  SHA       PR      CHANGE
2026-10-17 18:02  invalid-record  9e2f03f6  #13     feat: bad record (#13)  (body-section-missing)
2026-10-17 18:02  exempt          3b066d00  -       chore(release): v1.0.0 [skip ci]  [v1.0.0]
2026-10-17 18:02  missing         b407a9cc  -       fix: hotfix  [v1.0.0]
2026-10-17 18:02  recorded        6215b024  #12     Add b module  [v1.0.0]
```

The change column is the record's `title` (the commit subject otherwise), the bracketed name is the release tag, and an invalid row ends with its first diagnostic code. A repository without records prints `empty has not adopted Change Records (no record under docs/changes/ on main).`; an empty window prints `No changes on main since 2099-01-01T00:00:00.000Z.`

`--format voice` prints one Spanish sentence per recorded change, then a closing count:

```text
demo: Adds the b module. feat, verificado, 1 validaciones manuales pendientes.
Además: 1 cambio(s) sin record y 1 con record inválido.
```

`--format json` prints one document, the machine contract of the feature:

```json
{"schema":"awm.changes-list/v1","repo":"github.com/acme/demo","base":"main","since":"2099-01-01T00:00:00.000Z","adopted":true,"truncated":false,"omitted":0,"changes":[]}
```

| Field | Meaning |
|---|---|
| `schema` | Always `awm.changes-list/v1`. |
| `repo` | `host/owner/name` from `remote.origin.url`, credentials removed; `null` when there is no parseable remote. |
| `base`, `since` | The base ref and the window start (UTC instant). |
| `adopted` | `false` when no record ever existed; `changes` is then empty. |
| `truncated`, `omitted` | At most the newest 200 changes are returned; when there are more, `truncated` is `true` and `omitted` counts the rest (text and voice end with a notice). Narrow `--since` to see them. |
| `changes[]` | `sha`, `subject`, `classification`, `merged_at` (committer date, UTC; `null` if unknown), `pr` (number from a trailing `(#n)` in the subject, else `null`), `release` (earliest tag containing the commit, annotated tags first, else `null`) and `records`. |
| `records` | Empty for `exempt` and `missing`; for `recorded`, `{path, ...full frontmatter}`; for `invalid-record`, `{path, diagnostics}` for every record the commit added (`diagnostics` is empty for the valid ones). |

A shallow clone fails with `shallow-history` (remedy `git fetch --unshallow`), because its oldest commits cannot be told from root commits. In a partial clone the command never fetches missing objects (it sets `GIT_NO_LAZY_FETCH=1`), so an affected change fails closed; that guarantee needs **git 2.43 or newer**, and older versions may fetch lazily. The scan reads history in pages and assumes commit dates do not decrease along the first-parent chain, so a commit dated inside the window beyond a page with none inside it (clock skew) is not listed.

The baseline registry's `dev` bundle runs this flow for you from version 4.11.0 (registry tag `v4.10.0`): `writing-plans` 2.3.0 declares the planned slug and acceptance criteria in the plan header, and `finishing-a-development-branch` 2.2.0 commits, runs `awm sensors run`, `awm change new` and `awm change validate --strict` before a merge or pull request, and builds the pull request body from the record. Both need this CLI at 9.20.0 or newer; with an older CLI, or a project whose sensors are declared `opt-out` or `native-gate`, they state the limitation and continue without a record. With an older bundle, run the commands yourself.

---

## Hooks (`SessionStart` for Claude Code and Codex)

Manage the bootstrap hook that re-anchors `using-awm` + `CONSTITUTION.md` at
session start for `claude-code` and `codex`. `awm init` installs the hook for
the selected provider; these subcommands are for manual repair or inspection.

```
awm hooks install   [-t <target> | -a <agent>] [-y]
awm hooks uninstall [-t <target> | -a <agent>] [-y]
awm hooks status    [-t <target> | -a <agent>]
```

| Flag | Description |
|---|---|
| `-t, --target <target>` | Target harness: `claude-code` or `codex`; defaults to `claude-code`. |
| `-a, --agent <agent>` | `--agent` is an alias for `--target`. |
| `-y, --yes` | Skip interactive confirmations (install/uninstall). |

`status` reports the target-specific checks and an overall state. Claude Code
includes its bootstrap skill and run-hook wrapper; Codex may additionally
report whether the hook is trusted. Use `awm hooks status --agent codex` when
inspecting Codex explicitly. It also reports a `Session receipt` check: whether
the session-start command below is installed.

### `awm hooks entry-receipt`

```
awm hooks entry-receipt --agent claude-code|codex|cursor [--json]
```

Run by the host's session-start hook, not by you: it reads the host's startup
event on stdin and records what the new session loaded, for the `entry` check of
[preflight](#awm-preflight). It is silent unless `--json` (Cursor gets `{}`); a
rejected event prints `awm: session receipt rejected: <reason>` and exits `1`.

### Verdict capture hooks

`awm cycle reserve` verdicts are collected by the host: Claude Code through
`awm model-policy hook-event --event start|stop|handback` (subagent start, stop
and `SubagentHandback`), Cursor through `awm hooks cursor-subagent-stop`, and
Codex by `awm cycle verdict --parent-thread`. `awm hooks install` adds the
hook entries; you do not run these by hand.

---

## Ledger (the learning loop)

A persistent, per-branch findings ledger — ephemeral working memory for `harness-retro`. Stored at `.awm/ledger/<branch>.jsonl`, gitignored, and **never injected into agent context**. Skills append to it during development; you rarely call `add` by hand. All subcommands accept `--branch <branch>` to override the auto-detected git branch.

`add` and `resolve` only write to a real directory inside the project. A symlinked `.awm/ledger`, or an `.awm` that resolves outside the project, is refused and nothing is written, because a repository can ship such a link to redirect writes. If you linked the ledger to share it between checkouts, replace the link with a real directory and move the files into it.

### `awm ledger add`

Append one finding or win to the current branch's ledger. Every entry receives a
**stable unique `id`** at add time (used by `resolve --id`; `signature` remains
the recurrence grouping key and may repeat).

```
awm ledger add --polarity <p> --class <c> --signature <slug> --severity <s> --desc <text>
               [--ref <ref>] [--phase <phase>] [--source-skill <skill>] [--defect-class <id>]
               [--deferred <reason>] [--review <id>] [--finding-id <id>] [--round <n>]
               [--exposure <digest>] [--run <id>] [--branch <branch>]
```

| Flag | Required | Description |
|---|---|---|
| `--polarity <p>` | yes | `win` or `finding`. |
| `--class <c>` | yes | `structural`, `logica`, `proceso`, or `seguridad`. |
| `--signature <slug>` | yes | Stable dedup key — recurring issues group by this. |
| `--severity <s>` | yes | `blocker`, `important`, `minor`, or `info`. |
| `--desc <text>` | yes | One-line description. |
| `--ref <ref>` | no | `file:line` or PR/commit reference. |
| `--phase <phase>` | no | Lifecycle phase (default `unknown`). |
| `--source-skill <skill>` | no | Emitting skill (default `unknown`). |
| `--defect-class <id>` | no | Reusable lowercase kebab-case class for empirical coverage; invalid values fail before ledger I/O. |
| `--deferred <reason>` | no | Mark the entry deferred at add time. Reasons: `round-ceiling` \| `re-review-defer`. |
| `--review <id>`, `--finding-id <id>`, `--round <n>` | no | The review that reported it, the finding's id there and the round. |
| `--exposure <digest>` | no | Version the reviewer saw (`sha256:...` or a commit). |
| `--run <id>` | no | Quality-cycle run it belongs to; also declared in that run's record. |

> Capture is best-effort: skill prose tells agents to skip silently if `awm` isn't on `PATH`.

### `awm ledger list`

Print the current branch's ledger as JSON.

```
awm ledger list [--deferred-open] [--branch <branch>]
```

| Flag | Description |
|---|---|
| `--deferred-open` | Only entries that are deferred and not yet resolved. QA / review skills consume this filter; the CLI reports accurately and does not itself write completion markers. |

### `awm ledger resolve`

Mark a deferred ledger entry resolved. Default single resolve is by stable
`--id` (not `--signature` alone).

```
awm ledger resolve --how <how> (--id <id> | --all-with-signature <signature>) [--cause <ref>] [--branch <branch>]
```

| Flag | Description |
|---|---|
| `--how <how>` | Resolution: `fixed` \| `accepted`. |
| `--id <id>` | Resolve exactly one deferred entry by the id assigned at add time. |
| `--all-with-signature <signature>` | Resolve every deferred-open entry sharing this signature. Exactly one of `--id` or `--all-with-signature` is required. |
| `--cause <ref>` | Confirmed root cause; with `--id` it also closes a finding that was never deferred. |

### `awm ledger recurring`

Print recurrence clusters whose count meets a threshold (the recurrence signal `harness-retro` reads).

```
awm ledger recurring [--min <n>]    # default --min 2
```

Clustering uses three signals, in order of confidence: identical `signature`, then a shared
source file in `ref` plus at least one word in common, then strong word overlap alone. Each
cluster carries a `kind`:

| `kind` | Meaning |
|---|---|
| `exact` | One distinct signature — the same emitter recurring across tasks. |
| `convergent` | Two or more distinct signatures — independent reviewers landing on one defect, the stronger signal of a systemic problem. |

Convergent clusters also list every distinct signature in `signatures`; `signature` itself is the
most frequent one in the cluster. A `ref` that is not a file locus (e.g. `PR #16`) contributes no
clustering signal, and a win is never merged with a finding on the strength of a shared file.

### `awm ledger review`, `reviews` and `attribution`

```
awm ledger review start --review <id> --phase <phase> --scope <scope> --role <role>
                        [--lens <lens>] [--round <n>] [--reviewed-version <digest>] [--requested-model <id>] [--run <id>]
awm ledger review end --review <id> --result clean|changes-requested|interrupted|no-response|unknown
                      [--finding-count <n>] [--observed-model <id>] [--run <id>]
awm ledger reviews [--all] [--branch <branch>]
awm ledger attribution [--branch <branch>]
```

`review start` and `end` record a review whether or not it found anything.
`reviews` prints them as JSON with round, version and state (`--all` includes
archived ledgers of the branch); `attribution` prints which confirmed causes
reviews shared or found alone on a common version.

### `awm ledger archive`

Rotate the current branch's ledger out of the active flow (into `.awm/ledger/archive/`). `harness-retro` calls this when it closes a branch.

---

## Durable execution (journal, supervisor, parallel tracks)

The three commands below are one mechanism seen from three angles. `awm job` is the
**journal**: the durable record of what work was requested and what came back. `awm watch`
is the **supervisor**: the process that actually runs that work and relieves controllers
that died. `awm track` coordinates **parallel tracks** over worktrees.

The division of labour is deliberate and load-bearing: `job` and `track` are almost
entirely **request-only and read-only** surfaces. They record intent; the supervisor is
what mutates state. That is what lets a controller die mid-flight without losing work or
duplicating it.

### `awm job`

The durable work journal of the SDD cycle. Subcommands split into requests, reads, and
gates:

| Subcommand | Description |
|---|---|
| `request <cmd...>` | Record the *intent* to run a verification. The supervisor executes it — this does not. |
| `register` | Record a cycle entity (`task`, `cycle-plan`, `dispatch`, `task-status`, `next-action`, `custody-decision`) **before** acting on it. |
| `verdict` | Record a ReviewObligation verdict at the moment it is received. |
| `list` / `ps` / `show <jobId>` | Read the journal: declared jobs, live processes, one job in full. |
| `reconcile` | Read-only report of the R1.8 matrix plus `next_action`. The mutation belongs to the supervisor. |
| `ack <requestId>` | Read-only exact-ID request acknowledgement. Wait for `applied` before an action that depends on the request. |
| `gate` | Fail-closed interlock: exits non-zero if **anything** blocks certification. Unattended only — see below. |
| `reap` | List job processes with full identity. `--execute --jobs <ids...>` terminates them, with confirmation. |
| `export` | Export the journal. |
| `controller-heartbeat` | Emit the controller liveness signal the supervisor watches. |

> `gate` is the one to reach for in automation: it is the interlock that refuses to
> certify, not a report you have to interpret.

**`gate` is the interlock of durable custody, and it needs a journal.** A journal binding is
unattended by construction — `awm watch --init --plan` accepts only a compact plan whose
execution mode is `desatendido` — so an interactive cycle, or an unattended native session
that did not opt into durable custody, has no journal, and `gate` has nothing to certify
against. On a repository with no journal it reports
`category: "absent"` and exits non-zero, naming `awm watch --init --plan` as the remedy.
That is absence, not damage: a genuinely unreadable `state.json` reports
`category: "corrupt"` instead, and the two want different responses.

Do not wire `gate` into CI for an interactive project — it will be permanently red for a
reason that has nothing to do with the code. The gate for an interactive cycle is
`awm plan admit`, which reports `journal: "not-required"` for a plan whose execution mode
is `interactivo`, or `desatendido` on a native v1 plan with no journal, and blocks on the
gates that do apply (state, currentness, sensors, controller posture).

### `awm watch`

The durable supervisor. It executes requested jobs, relieves controllers whose heartbeat
went silent, and **never kills live work**.

> **Suspended (D-023).** Every `awm watch` entry point currently exits non-zero for all
> providers. Use native provider-session unattended (`compact-slices/v1`, no journal)
> until routing/custody work lifts this suspension.

```
awm watch [--init] [--provider <p>] [--heartbeat-timeout <min>]
          [--activity-window <min>] [--max-parallel <n>]
```

| Flag | Description |
|---|---|
| `--init` | Bootstrap: create the current branch's journal, detect verifiers, and exit. Requires `--plan` with a valid **unattended** compact plan; an interactive plan is refused, because a journal binding records `executionMode: desatendido` by construction. |
| `--provider <p>` | `codex` or `claude-code`. Default: `codex`. |
| `--heartbeat-timeout <min>` | Minutes of heartbeat silence before a controller is considered gone. Default: `5`. |
| `--activity-window <min>` | Extra minutes without process activity before relieving it. Activity is the controller's CPU time, the size of its process group, and the pid and CPU time of every descendant process — including descendants in another process group or session, such as sandboxed tool commands. Default: `10`. |
| `--max-parallel <n>` | Cap of simultaneously ACTIVE tracks. Default: derived from the bundled benchmark. |

The two timeouts are separate on purpose: a silent heartbeat is not the same as a dead
process. A controller can stop reporting while its work is still advancing, and the
activity window is what keeps that work from being reclaimed out from under it.
Even when both signals expire, a live controller is never killed: the cycle enters
`BLOCKED` custody. A controller whose own process idles while it waits on a native
subagent is therefore only safe from that custody while the subagent's work shows up
as activity in its descendant tree, or while the controller keeps emitting
`awm job controller-heartbeat` between bounded waits. If your provider runs subagent
work where neither is observable, raise both timeouts to cover the longest expected
subagent run.
Full compact admission runs before an initial or replacement controller generation.
During an already-admitted generation, ordinary RED edits do not rerun the sensor
pre-dispatch gate on every tick; plan binding and runtime identity remain checked,
and verification jobs still determine whether the cycle can finish. A received
job waits while a local controller launch lacks an adopted process identity.
When a controller exits after its last task, before requesting the cycle-level
verifications its plan contains, the supervisor launches a replacement generation
with the `resume-cycle` instruction so it can request them and close; no task is
dispatched again. Recovery still enters `BLOCKED` custody when a required verifier
is in no plan, a task-level item is unsatisfied, or any evidence is dangling,
adverse or stale, or a review or fix is still open. A generation marked
`controller-suspected-stall` returns to `active` as soon as its heartbeat resumes.
Stopping `watch` with Ctrl-C reports the journal's actual cycle state and exits
with code 130; it does not certify `COMPLETE`.

### `awm track`

Parallel tracks over worktrees: a request-only surface plus a read-only aggregate status.

| Subcommand | Description |
|---|---|
| `add <trackId>` | Emit a track-prepare request. The plan supervisor consumes it. |
| `join <trackId>` | Emit a track-join request. Integration is owned exclusively by the plan supervisor. |
| `finalize` | Emit a track-finalize request: the plan controller's global QA self-report over the already-merged HEAD. |
| `list` | List the `TrackRef`s declared in the plan journal (read-only). |
| `status` | Read-only aggregate: each track's gate plus the cohort phase. |
| `verify-independence` | Verify a track plan's declared independence. Exits non-zero on any violation, so it is usable as a gate. |
| `remove <trackId>` | Emit a teardown request. The supervisor cancels the complete cohort, removes only demonstrably owned resources, and returns to serial execution only after teardown finishes. |
| `supervisor-wrapper` | **Internal process**, launched detached by the plan supervisor. Not for manual invocation. |

> `add`, `join` and `finalize` only *request*. Nothing integrates because you ran them —
> the plan supervisor decides, which is what keeps two tracks from merging into each other
> at the same time.

---

## Misc

### `awm miro`

Miro board integration. (See `awm miro --help`.)

### `awm --help` / `awm --version`

Standard Commander help and version output. Every command and subcommand accepts `--help`.

---

## See also

- [AWM Runbook](runbook.md) — the complete operating manual (install → team setup → authoring).
- [Architecture & Design](architecture.md) — how AWM routes artifacts between the registry and your install.
