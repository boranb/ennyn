/**
 * `ennyn fix-proof`: whether a fix's tests prove it. Each test file the commits since a base add or change (or the
 * files named) runs twice, each time in a temporary worktree of its own: once at HEAD, the fix as committed, and
 * once at the base with the test files put in as HEAD holds them, the code left as the base has it. A file is
 * proven when it fails at the base and passes on the fix; weak when it passes at the base too, so the fix is not
 * what it tests; inconclusive when either run could not say (no test ran, a time limit, a run that failed outside a
 * test, the fix's own run failing, a base that cannot be checked out). Inconclusive is never proven. The command
 * informs and gates nothing: it exits 0 whatever it finds.
 *
 * How a file runs: the project names no command for one test file (`commands.fastTest` and `commands.wholeTest`
 * run whole suites, and package.json's `test` script runs `node test/run.mjs`, a wrapper for the whole suite), so
 * it runs under Node's test runner, as Ennyn's own `test/` files run: `node --test --test-timeout=<limit> <file>`,
 * with `--import ./test/hermetic.mjs` when HEAD's tree holds that file. Only JavaScript test files are run; a file
 * of another kind is inconclusive, said. Installed dependencies are not in a new worktree, so a test that needs
 * them fails on the fix too and reads inconclusive.
 *
 * Which files count: what `git diff --no-renames --name-status <base> HEAD` lists as added or changed (a rename
 * counts as added), whose name ends as a test file's in Node's own patterns (`*.test.js`, `*-test.mjs`,
 * `*_test.cjs`). Node's other patterns are left out: `test-*.js` and `test.js` name production files too
 * (Ennyn's own `plugin/checks/test-runs.mjs`), and so does any file under a `test/` folder, a helper beside the
 * tests (`test/guards.mjs`): such a file is not run. `--tests` names any file. What the fix changed on the test side
 * besides the tests (`metrics.testRe`: a fixture, a helper) is put in at the base as HEAD holds them (supportPaths), so a
 * fix of a fixture alone reads weak, not proven; the command names those files.
 * Changes not committed are not read: both runs are on commits.
 */

import { spawn } from "node:child_process";
import { closeSync, constants, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DEFAULTS } from "../core/config.mjs";
import { gone, linkBelow } from "../core/files.mjs";
import { blobAt, git, gitError, gitMaybe, gitRun, stopTree } from "../core/git.mjs";
import { EVENTS, VERDICTS, classify } from "./fix-proof-events.mjs";

/** The most a run of one test file may take, at the base or on the fix; past it the file is inconclusive. */
export const RUN_LIMIT_MS = 600_000;

const REPORTER = fileURLToPath(new URL("./fix-proof-reporter.mjs", import.meta.url));

/** A test file's name as Node's test runner matches it, by its ending only (the module's header says why). */
const TEST_NAME = /[^/][._-]test\.(?:c|m)?js$/;

/** @param {string} path a path from the top, `/`-separated */
export const isTestFile = (path) => TEST_NAME.test(path);

/**
 * The verdict from the two runs.
 * @param {RunResult} base @param {RunResult} fix
 * @returns {{ verdict: "proven" | "weak" | "inconclusive", reason: string }}
 * @typedef {{ outcome: "pass" | "fail" | "unrun", why: string }} RunResult
 */
export function judge(base, fix) {
  const row = VERDICTS[fix.outcome][base.outcome];
  const unrun = fix.outcome === "unrun" ? `fix:${fix.why}` : `base:${base.why}`;
  return { verdict: /** @type {"proven" | "weak" | "inconclusive"} */ (row.verdict), reason: row.why === "run" ? unrun : row.why };
}

/**
 * What one run of the runner said, from the reporter's lines, each classed by the events table (fix-proof-events.mjs):
 * no test ran (nothing but the file's own entry, which Node reports when the file cannot load, or only tests marked
 * skip or todo: `allSkipped`), a test that hit its time limit, a test that failed, an exit that is not 0 with no
 * test failing (the process ended outside a test), else a pass. A run where a hook or a suite stopped tests and no
 * test body failed is unrun (`hookOrSuite`): never a failing test, and never a pass, since tests were left unrun.
 * @param {{ exit: number | null, timedOut: boolean, error?: string }} run @param {string} lines @param {string} file
 * @returns {RunResult}
 */
export function readRun(run, lines, file) {
  if (run.error) return { outcome: "unrun", why: "noStart" };
  if (run.timedOut) return { outcome: "unrun", why: "timeout" };
  const tally = { ran: 0, skipped: 0, failed: 0, timeouts: 0, stopped: 0 };
  for (const line of lines.split("\n")) {
    if (!line) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    // The file's own entry: Node names it by the path it was given (an older runner wraps every file in one). Its
    // failure counts only once a test ran; before that it is the file that did not load, or failed outside a test.
    if (e.nesting === 0 && (e.name === file || e.name === resolve(file))) {
      if (e.type === "fail" && tally.ran === 0) continue;
      if (e.type === "pass") continue;
    }
    const row = /** @type {Record<string, number | boolean>} */ (EVENTS[classify(e)]);
    for (const k of /** @type {const} */ (["ran", "skipped", "failed", "timeouts", "stopped"])) tally[k] += Number(row[k] ?? 0);
  }
  if (!tally.ran) return { outcome: "unrun", why: tally.stopped ? "hookOrSuite" : tally.skipped ? "allSkipped" : "noTest" };
  if (tally.timeouts) return { outcome: "unrun", why: "testTimeout" };
  if (tally.failed) return { outcome: "fail", why: "" };
  // A hook or suite that failed left tests unrun: no pass.
  if (tally.stopped) return { outcome: "unrun", why: "hookOrSuite" };
  if (run.exit !== 0) return { outcome: "unrun", why: "exitOutside" };
  return { outcome: "pass", why: "" };
}

/**
 * The test files the commits since `base` add or change, as HEAD holds them.
 * @param {string} top @param {string} base a commit id
 */
export function changedTests(top, base) {
  return changedPaths(top, base)
    .filter((c) => c.status !== "D" && isTestFile(c.path))
    .map((c) => c.path);
}

/**
 * Every path the commits since `base` add (A), change (M) or delete (D), a rename as a delete and an add. A path
 * whose type changed (T: a link turned into a file, or back) is changed, as M.
 * @param {string} top @param {string} base a commit id
 * @returns {{ status: "A" | "M" | "D", path: string }[]}
 */
function changedPaths(top, base) {
  const listed = git(["diff", "--no-renames", "--name-status", "-z", base, "HEAD"], { cwd: top, walk: true }).split("\0");
  /** @type {{ status: "A" | "M" | "D", path: string }[]} */
  const out = [];
  for (let i = 0; i + 1 < listed.length; i += 2) {
    const [status, path] = [listed[i], listed[i + 1]];
    if (status === "A" || status === "M" || status === "D") out.push({ status, path });
    else if (status === "T") out.push({ status: "M", path });
  }
  return out;
}

/**
 * Puts `bytes` at `rel` below the base worktree `tree` (null: removes what is there), as the base commit's own
 * links must not lead a write out of it: a link at a parent component of `rel` (linkBelow, core/files.mjs) refuses
 * the path (`"link"`, nothing made or removed), and a link at the leaf is unlinked, never written through.
 * writeState (core/files.mjs) writes text, which would change a binary fixture, and refuses a leaf link instead.
 * An error of the disk (a file where a folder goes, a folder at the name) throws, for the caller to say.
 * @param {string} tree @param {string} rel `/`-separated @param {Buffer | null} bytes
 * @returns {"put" | "link"}
 */
function putIn(tree, rel, bytes) {
  const at = join(tree, ...rel.split("/"));
  if (linkBelow(tree, at, { last: false })) return "link";
  if (bytes === null) {
    rmSync(at, { force: true });
    return "put";
  }
  mkdirSync(dirname(at), { recursive: true });
  try {
    if (lstatSync(at).isSymbolicLink()) unlinkSync(at);
  } catch (e) {
    if (!gone(e)) throw e;
  }
  const fd = openSync(at, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0), 0o644);
  try {
    writeFileSync(fd, bytes);
  } finally {
    closeSync(fd);
  }
  return "put";
}

/**
 * The test-side files the commits since `base` change besides `tests`: each path `testRe` (`metrics.testRe`) matches,
 * read with a `/` in front so a folder at the top (`test/fixtures/a.json`) matches `/test/` as one lower down does. They
 * are put in at the base as HEAD holds them (a deleted one deleted there too), so a fixture or helper the fix changed
 * is the fix's on both sides and only the code differs.
 * @param {string} top @param {string} base @param {RegExp} testRe @param {string[]} tests
 */
export function supportPaths(top, base, testRe, tests) {
  return changedPaths(top, base).filter((c) => !tests.includes(c.path) && testRe.test(`/${c.path}`));
}

/**
 * How a test file runs, read from HEAD's tree.
 * @param {string} top
 * @returns {{ args: string[], why: string }}
 */
export function runnerFor(top) {
  // ls-tree answers "not there" with no line: a git that fails throws, never reads as no such file.
  const hermetic = git(["ls-tree", "--name-only", "HEAD", "--", "test/hermetic.mjs"], { cwd: top }) === "test/hermetic.mjs";
  return hermetic ? { args: ["--import", "./test/hermetic.mjs"], why: "hermetic" } : { args: [], why: "plain" };
}

/**
 * Runs one test file in `tree` under Node's test runner, in a process group of its own that goes at the limit. On
 * Node 22.23.4 the runner's own `--test-timeout` already stops a file's process at that limit, a file that hangs at
 * its load too (and an `--import` loads in the file's process, not the runner's): the timer is the stop for a runner
 * that hangs itself, which no test makes happen (not by a test: cycle 96).
 * @param {{ tree: string, file: string, pre: string[], out: string, limitMs: number, env: NodeJS.ProcessEnv, onChild?: (pid: number | null) => void }} o
 *   `onChild`: the running child's id, null once it ended (what a signal to this process stops)
 * @returns {Promise<{ exit: number | null, timedOut: boolean, error?: string }>}
 */
function runFile({ tree, file, pre, out, limitMs, env, onChild = () => {} }) {
  const args = ["--test", `--test-timeout=${limitMs}`, ...pre, "--test-reporter", pathToFileURL(REPORTER).href, "--test-reporter-destination", out, file];
  return new Promise((done) => {
    const child = spawn(process.execPath, args, { cwd: tree, env: runEnv(env), detached: process.platform !== "win32", stdio: "ignore" });
    onChild(child.pid ?? null);
    let timedOut = false;
    const stop = () => stopGroup(child.pid);
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, limitMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      onChild(null);
      done({ exit: null, timedOut, error: e.message });
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      // What the tests left running goes with the group.
      stop();
      onChild(null);
      done({ exit: code, timedOut });
    });
  });
}

/** Stops a run's process group (on Windows its tree). @param {number | null | undefined} pid */
function stopGroup(pid) {
  if (pid === undefined || pid === null) return;
  try {
    if (process.platform === "win32") stopTree(pid);
    else process.kill(-pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

/** The environment of a run: nothing of a git hook's or of an enclosing test runner's. @param {NodeJS.ProcessEnv} env */
function runEnv(env) {
  const out = { ...env };
  for (const k of ["GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE", "GIT_PREFIX", "GIT_COMMON_DIR", "NODE_TEST_CONTEXT"]) delete out[k];
  return out;
}

/**
 * @param {{ cwd: string, base: string, tests?: string[] | null, limitMs?: number, tmp?: string, env?: NodeJS.ProcessEnv, run?: typeof runFile, testRe?: RegExp }} o
 *   `tests`: paths from `cwd`, instead of the changed files; `run`: what runs one file (a test's stand-in); `testRe`:
 *   `metrics.testRe`, the test-side paths put in at the base with the tests (supportPaths)
 * @returns {Promise<{ base: string, baseId: string | null, head: string, runner: string, baseError: string | null, support: string[], files: { file: string, verdict: "proven" | "weak" | "inconclusive", reason: string }[] }>}
 */
export async function fixProof({ cwd, base, tests = null, limitMs = RUN_LIMIT_MS, tmp = tmpdir(), env = process.env, run = runFile, testRe = new RegExp(DEFAULTS.metrics.testRe) }) {
  const top = git(["rev-parse", "--show-toplevel"], { cwd });
  const head = git(["rev-parse", "--verify", "HEAD^{commit}"], { cwd: top });
  // A name that starts with a dash would be read as an option: no commit is named so.
  const baseId = base.startsWith("-") ? null : gitMaybe(["rev-parse", "--verify", "-q", `${base}^{commit}`], { cwd: top, absent: [1] });
  const runner = runnerFor(top);
  /** @type {string | null} */
  let baseError = null;
  if (baseId === null) baseError = gitMaybe(["rev-parse", "--is-shallow-repository"], { cwd: top, absent: [] }) === "true" ? "shallow" : "unknown";
  /** @type {string[]} */
  let files;
  if (tests) {
    // From the working directory as the disk spells it, as git spells the top (a temporary folder under /var is
    // /private/var to both on macOS).
    const here = realpathSync.native(cwd);
    files = [...new Set(tests.map((p) => relative(top, resolve(here, p)).split(sep).join("/")))];
  } else files = baseId === null ? [] : changedTests(top, baseId);
  /** @type {{ file: string, verdict: "proven" | "weak" | "inconclusive", reason: string }[]} */
  const results = [];
  const runnable = [];
  for (const file of files) {
    if (file === "" || file.startsWith("../") || file === ".." || isAbsolute(file)) results.push({ file, verdict: "inconclusive", reason: "outside" });
    else if (baseError) results.push({ file, verdict: "inconclusive", reason: `base:${baseError}` });
    else if (!/\.(?:c|m)?js$/.test(file)) results.push({ file, verdict: "inconclusive", reason: "notJs" });
    else {
      const bytes = blobAt(top, head, file);
      if (!Buffer.isBuffer(bytes)) results.push({ file, verdict: "inconclusive", reason: "notInHead" });
      else runnable.push({ file, bytes });
    }
  }
  /** @type {string[]} */
  const support = [];
  if (!runnable.length) return { base, baseId, head, runner: runner.why, baseError, support, files: order(files, results) };
  const changed = supportPaths(top, /** @type {string} */ (baseId), testRe, runnable.map((f) => f.file));
  const room = mkdtempSync(join(tmp, "ennyn-fix-proof-"));
  const trees = { base: join(room, "base"), fix: join(room, "fix") };
  /** @type {string[]} */
  const added = [];
  /** @type {number | null} */
  let child = null;
  let cleaned = false;
  // Synchronous, so a signal's handler can run it whole before the process ends.
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    for (const tree of added) gitRun(["worktree", "remove", "--force", "--force", tree], { cwd: top });
    rmSync(room, { recursive: true, force: true });
    if (added.length) gitRun(["worktree", "prune"], { cwd: top });
  };
  // A signal (the heavy lock's SIGTERM at its limit, a terminal's SIGINT) stops the running test's group and removes
  // the worktrees, then ends the process by that signal, as plugin/metrics/mutation.mjs does. SIGKILL leaves them.
  const signals = /** @type {NodeJS.Signals[]} */ (["SIGINT", "SIGTERM", "SIGHUP"]);
  /** @param {NodeJS.Signals} sig */
  const onSignal = (sig) => {
    for (const s of signals) process.off(s, onSignal);
    stopGroup(child);
    try {
      cleanup();
    } finally {
      process.kill(process.pid, sig);
    }
  };
  for (const s of signals) process.on(s, onSignal);
  try {
    for (const [name, rev] of /** @type {const} */ ([["fix", head], ["base", baseId]])) {
      // A commit that is here and still cannot be checked out is a fault of git or the machine: the command fails.
      const args = ["worktree", "add", "--detach", "--quiet", trees[name], /** @type {string} */ (rev)];
      const r = gitRun(args, { cwd: top, walk: true });
      if (r.error || r.status !== 0) throw gitError(args, r);
      added.push(trees[name]);
    }
    // The test-side files the fix changed, as HEAD holds them, before the tests: a test's own bytes win. One the base's
    // own link would lead out of the worktree is refused (putIn): the base is then not HEAD's test side, so no verdict.
    let refused = false;
    for (const c of changed) {
      const bytes = c.status === "D" ? null : blobAt(top, head, c.path);
      if (bytes !== null && !Buffer.isBuffer(bytes)) continue;
      try {
        if (putIn(trees.base, c.path, bytes) === "link") {
          refused = true;
          continue;
        }
        support.push(c.path);
      } catch {
        // Not put in: the base holds a file where its folder goes, or a folder at its name; said by its absence.
      }
    }
    /** @type {typeof runnable} */
    const copied = [];
    for (const f of runnable) {
      try {
        if (refused || putIn(trees.base, f.file, f.bytes) === "link") results.push({ file: f.file, verdict: "inconclusive", reason: "base:link" });
        else copied.push(f);
      } catch {
        // The base holds a file where the test's folder goes, or a folder at its name.
        results.push({ file: f.file, verdict: "inconclusive", reason: "base:copy" });
      }
    }
    let n = 0;
    for (const f of copied) {
      /** @type {Record<string, RunResult>} */
      const seen = {};
      for (const name of /** @type {const} */ (["fix", "base"])) {
        const out = join(room, `run-${n++}.jsonl`);
        const ran = await run({ tree: trees[name], file: f.file, pre: runner.args, out, limitMs, env, onChild: (pid) => (child = pid) });
        let lines = "";
        try {
          lines = readFileSync(out, "utf8");
        } catch (e) {
          // No file written: no test ran. One that is there and cannot be read fails the command, never reads as none.
          if (!gone(e)) throw e;
        }
        seen[name] = readRun(ran, lines, f.file);
      }
      results.push({ file: f.file, ...judge(seen.base, seen.fix) });
    }
    return { base, baseId, head, runner: runner.why, baseError, support, files: order(files, results) };
  } finally {
    for (const s of signals) process.off(s, onSignal);
    cleanup();
  }
}

/** The results in the order the files were listed. @template {{ file: string }} T @param {string[]} files @param {T[]} results */
const order = (files, results) => files.map((f) => /** @type {T} */ (results.find((r) => r.file === f)));
