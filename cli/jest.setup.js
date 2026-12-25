// jest.setup.js
//
// Jest workers run test files side by side: each gets its own suite root and homes under the
// one global-setup created, so two files never write the same HOME or AWM_HOME at once.
const path = require('path');
const suiteRoot = process.env.AWM_JEST_TMPDIR;
const workerDir = `worker-${process.env.JEST_WORKER_ID}`;
if (suiteRoot && path.basename(suiteRoot) !== workerDir) {
  process.env.AWM_JEST_TMPDIR = path.join(suiteRoot, workerDir);
  process.env.HOME = path.join(process.env.AWM_JEST_TMPDIR, 'home');
  process.env.AWM_HOME = path.join(process.env.AWM_JEST_TMPDIR, 'awm-home');
}

// Forces deterministic, colorless output for every test run, regardless of the
// runner's own TTY/CI detection. picocolors (src/**'s color library) treats being
// on win32 OR having a `CI` env var set as automatic color support:
//
//   isColorSupported = !NO_COLOR && (FORCE_COLOR || win32 || (isTTY && TERM!=='dumb') || CI)
//
// GitHub Actions sets `CI=true` on every runner (any OS), and additionally
// unconditionally colors on win32 regardless of CI at all — so a test asserting an
// exact/substring match against CLI output (e.g. `toContain('✔ CLI v1.0.0')`) that
// passes locally (no CI env, non-TTY -> colorless) silently breaks on real CI, where
// the same string arrives wrapped in ANSI escapes. NO_COLOR overrides every other
// signal picocolors checks, so setting it here — before any test file (and its
// transitive `picocolors` require) loads — makes color support deterministically off
// everywhere this suite runs. Confirmed via R6's first real CI run (2026-08-08).
process.env.NO_COLOR = '1';

// Keep CLI-spawned tests off the npm update worker. Without this, suites that
// invoke the real binary (e.g. claude-hook-flow asserting empty stderr) race
// the async check and print "⬆ awm vX.Y.Z available → …" whenever the
// package.json on the branch lags the published latest — including every
// branch opened before a release lands on main. A test that expects the
// notice must either delete/restore AWM_NO_UPDATE_CHECK in-process
// (update-check.test.ts, update.test.ts) or pass AWM_NO_UPDATE_CHECK: ''
// on the child env (plan/index.test.ts, preflight-json-pipe.e2e.test.ts).
process.env.AWM_NO_UPDATE_CHECK = '1';


// A suite run from inside an agent session must behave like CI: no ambient session identity or
// hook context. Tests that need one set it themselves.
delete process.env.CLAUDE_CODE_SESSION_ID;
delete process.env.CLAUDE_PROJECT_DIR;
delete process.env.CODEX_THREAD_ID;
delete process.env.CODEX_HOME;
delete process.env.CLAUDE_CONFIG_DIR;
