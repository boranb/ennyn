/**
 * Whether a fix's tests prove the fix (`ennyn fix-proof`): each test file runs on the fix (HEAD's commit) and on the base
 * with the fix's version of the tests put in. `proven`: a test that passes on the fix fails at the base. `weak`: every
 * test that passes on the fix passes at the base too. Anything else is `inconclusive`, with why.
 *
 * What counts as a failure at the base is narrow: a test whose own code failed (an assertion, a throw, a rejection). A
 * file that does not load, a hook that failed, a test cancelled or out of time, a process that ended early say nothing
 * of the fix. Each run is read from node's test events (metrics/fix-proof-reporter.mjs), never from its exit code alone.
 *
 * Both trees are temporary linked worktrees of the commits, so nothing uncommitted is read and the caller's files are
 * never written. The tests' own files (helpers, fixtures) the fix changed go into the base with them: an old fixture
 * under a new test would fail it, and read as a proof. They are known by metrics.testRe, by a test's name and by the folder
 * names tests keep them in (TEST_FOLDER, SPEC_FOLDER); data kept elsewhere cannot be told from the product's. They are
 * put into the index of a tree that is still empty, and git writes that index out once: nothing is replaced on the disk or
 * removed from it, so a link the base tracks is never followed, and two names the disk cannot tell apart end the checkout
 * (no verdict). An installed node_modules is no part of a commit:
 * each tree gets a node_modules folder of its own that links the packages of the top one, so what a test writes beside them
 * stays in its tree, unless a link there leads out of it (a workspace's package), which would run the fix's code at the
 * base. One installed folder cannot hold two sets of versions, so where the base declares other dependencies than the fix,
 * no verdict is given.
 *
 * The worktrees go before the call ends, and on a signal; one a killed run left goes at the next run (its lock names
 * its process, checks/commit-replay.mjs sweepStale). Limits: a test runs once on each side, so a flaky one can read as
 * proven; the files run one after another in the same two trees; only the top's node_modules is linked, so a test that
 * needs a package installed in a folder below is inconclusive; what a test writes inside a linked package is written there.
 */

import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { LEAKY, sweepStale } from "../checks/commit-replay.mjs";
import { gone } from "../core/files.mjs";
import { argBatches, blobAt, git, gitError, gitMaybe, gitRun } from "../core/git.mjs";
import { unshownEscaped } from "../core/i18n.mjs";
import { killGroup, quote, runCommand } from "./mutation.mjs";

/** @typedef {import("./fix-proof-reporter.mjs").Row} Row */
/** @typedef {{ key: string, vars?: Record<string, string | number> }} Reason a message of the catalog */
/** @typedef {"proven" | "weak" | "inconclusive"} Verdict */
/** @typedef {{ file: string, verdict: Verdict, reason: Reason, failedAtBase: string[] }} FileProof */
/** @typedef {{ rows: Row[], stderr: string, exit: number | null } | { unread: Reason }} TestRun */
/** @typedef {{ dir: string, wt: string }} Tree */

/** How long one file may run on one side, in ms: past it the run is stopped and the file is inconclusive. */
export const RUN_LIMIT_MS = 10 * 60 * 1000;
const LOCK_REASON = "ennyn-fix-proof";
const STALE_DIR = /^ennyn-fix-proof-[^/\\]+$/;
const REPORTER = new URL("./fix-proof-reporter.mjs", import.meta.url).href;
/** What `node --test` can run. */
const RUNNABLE = /\.[cm]?[jt]sx?$/;
/** Files the tests read, no test of their own. */
const SUPPORT = /(^|\/)__(fixtures|mocks|snapshots)__\//;
/** Folders that hold tests and what they read, at any depth. */
const TEST_FOLDER = /(^|\/)(__[a-z]+__|tests?|fixtures?|mocks?|test[-_]?(utils?|helpers?|data|support|fixtures?))\//i;
/** The same by a name a product uses too, so not below its source folder (src/specs/ may be what it sells). */
const SPEC_FOLDER = /^(?!(.*\/)?(src|lib|app)\/)(.*\/)?(specs?|snapshots?)\//i;
/** A file named as a test, by its ending: `test-*.js` and `test.js` name product files too. */
const NAMED_TEST = /[^/](\.spec|[._-]test)\.[cm]?[jt]sx?$/;
/** A test file by the name its own language's runner looks for, which node cannot run: named as unmeasured wherever it is, and never put into the base for its name alone, since a product's script can be called so. */
export const OTHER_TEST = /(^|\/)(test_[^/]+|tests?)\.py$|(^|\/)Test[A-Z][^/]*\.(java|kt|scala|groovy)$|[^/]_(test|spec)\.(py|go|rb|exs|dart|cc|cpp)$|[^/](Tests?|Spec)\.(java|kt|scala|groovy|cs|swift|php)$/;
/** Code that loads node's runner. */
const USES_RUNNER = /\b(from|import|require)\s*(?:\(\s*)?["']node:test["']/;
const MANIFEST = /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/;
const DEPENDENCY_KEYS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "overrides", "resolutions", "pnpm"];
/** A failure of the test's own code, by node's failureType. */
const OWN_FAILURES = new Set(["testCodeFailure", "uncaughtException", "unhandledRejection"]);
/** The project's hooks do not run in a temporary tree. */
const NO_HOOKS = ["-c", "core.hooksPath=/dev/null"];
/** Paths matched as git stores them: on macOS it joins an argument's accents first, and a name kept apart then matches nothing. */
const AS_STORED = ["-c", "core.precomposeunicode=false"];
/** Loaded before the tests when HEAD holds it and no other file is named: Ennyn's own setup of its tests. */
const PRELOAD = "test/hermetic.mjs";

const firstLine = (/** @type {unknown} */ e) => String(/** @type {{ stderr?: unknown }} */ (e)?.stderr || /** @type {Error} */ (e)?.message || e).trim().split("\n")[0];
const names = (/** @type {string} */ z) => z.split("\0").filter(Boolean);

/**
 * What the commits since `base` change of the tests, still different from it. `tests`: the files to run, named as tests
 * (NAMED_TEST) or importing node:test. `notRun`: other code in the tests' folders, which may be a helper or a
 * runner that starts a whole suite, so it is named and never started. `support`: every file of the tests, which go into
 * the base; `removed`: the ones the fix deleted, which leave it.
 * `notNode`: changed files node cannot run that are kept with the tests or named as another language's (OTHER_TEST). `dependencies`: the package manifests and lock files
 * that declare other dependencies than the base's. `base` is the commit the fix starts from (forkOf).
 * @param {string} cwd @param {string} base @param {string} head full hashes @param {string} testRe metrics.testRe
 */
export function changedTests(cwd, base, head, testRe) {
  const re = new RegExp(testRe);
  const fields = names(git(["diff", "--name-status", "--no-renames", "--diff-filter=AMTD", "-z", base, head, "--"], { cwd, walk: true }));
  /** Each changed path and whether HEAD holds it. @type {Map<string, boolean>} */
  const now = new Map(Array.from({ length: fields.length / 2 }, (_, i) => [fields[2 * i + 1], fields[2 * i] !== "D"]));
  // A folder at the top (test/helper.mjs) matches a pattern written with a slash before it (/test/) too.
  const ofTests = (/** @type {string} */ f) => re.test(f) || re.test(`/${f}`) || [NAMED_TEST, TEST_FOLDER, SPEC_FOLDER].some((r) => r.test(f));
  const files = [...now.keys()].filter(ofTests);
  const support = files.filter((f) => now.get(f));
  const code = support.filter((f) => RUNNABLE.test(f) && !SUPPORT.test(f));
  const isTest = (/** @type {string} */ f) => {
    if (NAMED_TEST.test(f)) return true;
    const text = blobAt(cwd, head, f);
    return Buffer.isBuffer(text) && USES_RUNNER.test(text.toString("utf8"));
  };
  const tests = code.filter(isTest);
  const dependencies = [...now.keys()].filter((f) => !ofTests(f) && MANIFEST.test(f) && declared(cwd, base, f) !== declared(cwd, head, f));
  return { tests, notRun: code.filter((f) => !tests.includes(f)), support, removed: files.filter((f) => !now.get(f)), notNode: [...now.keys()].filter((f) => now.get(f) && !RUNNABLE.test(f) && (ofTests(f) || OTHER_TEST.test(f))), dependencies };
}

/**
 * What a package manifest or lock file says of dependencies, as text to compare: a new version of the project alone
 * changes none. One that is no JSON is compared whole.
 * @param {string} cwd @param {string} rev @param {string} path
 */
function declared(cwd, rev, path) {
  const text = String(blobAt(cwd, rev, path) ?? "{}");
  try {
    const all = JSON.parse(text);
    if (path.endsWith("package.json")) return JSON.stringify(DEPENDENCY_KEYS.map((k) => all[k] ?? null));
    const { version: _, ...lock } = all;
    if (lock.packages?.[""]) delete lock.packages[""].version;
    return JSON.stringify(lock);
  } catch {
    return text;
  }
}

/**
 * The verdict of one file from its two runs.
 * @param {TestRun} fix @param {TestRun} base
 * @returns {{ verdict: Verdict, reason: Reason, failedAtBase: string[] }}
 */
export function proofOf(fix, base) {
  const onFix = fixProblem(fix);
  if (onFix) return inconclusive(onFix);
  const passed = new Set(/** @type {{ rows: Row[] }} */ (fix).rows.filter((r) => r.kind === "pass" && !r.bare).map((r) => r.name));
  if ("unread" in base) return inconclusive(base.unread);
  if (base.rows.some((r) => r.bare && r.kind === "fail")) return inconclusive({ key: "fixProof.baseLoad", vars: { error: errorLine(base) } });
  const rows = base.rows.filter((r) => !r.bare);
  if (!rows.some((r) => r.kind === "pass" || r.kind === "fail")) return inconclusive({ key: "fixProof.baseNone" });
  const failed = rows.filter((r) => r.kind === "fail");
  const own = failed.filter((r) => OWN_FAILURES.has(r.failure ?? "") && passed.has(r.name)).map((r) => r.name);
  if (own.length) return { verdict: "proven", reason: { key: "fixProof.proven", vars: { n: own.length, total: passed.size, first: own[0] } }, failedAtBase: own };
  const unmatched = failed.find((r) => OWN_FAILURES.has(r.failure ?? ""));
  if (unmatched) return inconclusive({ key: "fixProof.baseUnmatched", vars: { first: unmatched.name } });
  if (failed.length) return inconclusive({ key: "fixProof.baseUnclear", vars: { first: failed[0].name, failure: failed[0].failure ?? "" } });
  if (base.exit !== 0) return inconclusive({ key: "fixProof.baseExit", vars: { exit: String(base.exit) } });
  const there = new Set(rows.filter((r) => r.kind === "pass").map((r) => r.name));
  const missing = [...passed].filter((n) => !there.has(n));
  if (missing.length) return inconclusive({ key: "fixProof.baseMissing", vars: { n: missing.length, first: missing[0] } });
  return { verdict: "weak", reason: { key: "fixProof.weak", vars: { n: passed.size } }, failedAtBase: [] };
}

/** @param {Reason} reason @returns {{ verdict: Verdict, reason: Reason, failedAtBase: string[] }} */
const inconclusive = (reason) => ({ verdict: "inconclusive", reason, failedAtBase: [] });

/** Why the fix's own run is no ground for a verdict, or null. @param {TestRun} run @returns {Reason | null} */
function fixProblem(run) {
  if ("unread" in run) return run.unread;
  if (run.rows.some((r) => r.bare && r.kind === "fail")) return { key: "fixProof.fixLoad", vars: { error: errorLine(run) } };
  const failed = run.rows.find((r) => r.kind === "fail");
  if (failed) return { key: "fixProof.fixFails", vars: { first: failed.name } };
  if (run.exit !== 0) return { key: "fixProof.fixExit", vars: { exit: String(run.exit), error: errorLine(run) } };
  return run.rows.some((r) => r.kind === "pass" && !r.bare) ? null : { key: "fixProof.fixNone" };
}

/** The line of a run's stderr that names its error, else its first. @param {{ stderr: string }} run */
function errorLine({ stderr }) {
  const lines = stderr.split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.find((l) => /^(\w*Error|node:)\b.*: /.test(l)) ?? lines[0] ?? "-";
}

/**
 * The top's installed node_modules, and its packages, when both trees may use it; `leads`: a link in it that leads out of it, so it is not used.
 * One that cannot be read is not used either: the fix's own run then says what it lacks.
 * @param {string} cwd @returns {{ path: string | null, packages: string[], leads: string | null }}
 */
function installed(cwd) {
  const none = { path: null, packages: [], leads: null };
  try {
    const real = realpathSync(join(cwd, "node_modules"));
    const list = (/** @type {string} */ at) => readdirSync(join(real, at), { withFileTypes: true });
    const entries = list("").flatMap((e) => (e.name.startsWith("@") && e.isDirectory() ? list(e.name).map((s) => ({ at: `${e.name}/${s.name}`, link: s.isSymbolicLink() })) : [{ at: e.name, link: e.isSymbolicLink() }]));
    for (const { at, link } of entries) {
      if (!link) continue;
      try {
        if (!realpathSync(join(real, at)).startsWith(real + sep)) return { ...none, leads: at };
      } catch (e) {
        // A link to nothing runs no code.
        if (!gone(e)) return { ...none, leads: at };
      }
    }
    // A tool's own folder there (.cache, .vite) is state, no package; .bin holds the packages' programs.
    return { path: real, packages: entries.map((e) => e.at).filter((at) => at === ".bin" || !/(^|\/)\./.test(at)), leads: null };
  } catch (e) {
    return gone(e) ? none : { ...none, leads: firstLine(e) };
  }
}

/**
 * The commit the base run is on: where `head` parted from `base`, so what only the base's side did since is not read as
 * the fix's; `base` itself when the two share no commit, null when a shallow clone may only lack the one they share.
 * @param {string} cwd @param {string} base @param {string} head full hashes
 */
export const forkOf = (cwd, base, head) =>
  gitMaybe(["merge-base", base, head], { cwd, absent: [1], walk: true }) ?? (git(["rev-parse", "--is-shallow-repository"], { cwd }) === "true" ? null : base);

/**
 * Every test file judged. `files`: the ones to run, from the top; none given, changedTests picks them. A git that fails
 * while the files are picked throws; a tree that cannot be made leaves every file inconclusive.
 * @param {{ cwd: string, base: string, head: string, testRe: string, files?: string[] | null, preload?: string | null, env?: NodeJS.ProcessEnv, limitMs?: number, onResult?: (r: FileProof) => void }} opts
 *   `base`, `head`: full hashes, `base` the commit to run on (forkOf); `preload`: what node's --import loads before the tests, in each tree (none given: PRELOAD, when `head` holds it)
 * @returns {Promise<{ base: string, head: string, files: FileProof[], support: string[], notRun: string[], notNode: string[], notLinked: string | null, notRemoved: { path: string, error: string }[] }>}
 *   `support`: the other files of the tests the fix changed or deleted, put in at the base; `notRun`: changed code of the tests' folders that is no test by its name or text (changedTests; none with `files`);
 *   `notLinked`: the link that kept node_modules out of the trees; `notRemoved`: worktrees still there or registered
 */
export async function fixProof({ cwd, base, head, testRe, files = null, preload = null, env = process.env, limitMs = RUN_LIMIT_MS, onResult = () => {} }) {
  /** @type {NodeJS.ProcessEnv} */
  const own = { ...env };
  for (const k of LEAKY) delete own[k];
  const { tests, notRun, support, removed, notNode, dependencies } = changedTests(cwd, base, head, testRe);
  const chosen = files ?? tests;
  const imported = preload ?? (blobAt(cwd, head, PRELOAD) === null ? null : `./${PRELOAD}`);
  const nodeArgs = imported === null ? [] : ["--import", imported];
  // Entries of HEAD by the exact name: a pathspec also lists what a folder of that name holds.
  const atHead = new Set(argBatches(chosen).flatMap((some) => names(git([...AS_STORED, "ls-tree", "--full-tree", "-r", "--name-only", "-z", head, "--", ...some], { cwd }))));
  /** @type {FileProof[]} */
  const results = [];
  const say = (/** @type {string} */ file, /** @type {ReturnType<typeof proofOf>} */ r) => {
    const proof = { file, ...r };
    results.push(proof);
    onResult(proof);
  };
  /** @type {Tree[]} */
  const trees = [];
  /** @type {import("node:child_process").ChildProcess | null} */
  let child = null;
  /** @type {{ path: string, error: string }[]} */
  const notRemoved = [];
  const cleanUp = () => {
    if (child) killGroup(child.pid, true);
    for (const tree of trees.splice(0)) {
      const error = removeTree(cwd, tree, own);
      if (error !== null) notRemoved.push({ path: tree.wt, error });
    }
  };
  // The process ending mid-run (a closed pipe, a signal) takes the running test and both trees with it.
  const onExit = () => {
    cleanUp();
    for (const { path, error } of notRemoved) {
      try {
        writeSync(2, `${unshownEscaped(`${path}: ${error}`)}\n`);
      } catch {
        // No stderr: the next run's sweep still finds it.
      }
    }
  };
  /** @param {NodeJS.Signals} sig */
  const onSignal = (sig) => {
    release();
    onExit();
    process.kill(process.pid, sig);
  };
  const signals = /** @type {NodeJS.Signals[]} */ (["SIGINT", "SIGTERM", "SIGHUP"]);
  const release = () => {
    for (const s of signals) process.off(s, onSignal);
    process.off("exit", onExit);
  };
  for (const s of signals) process.on(s, onSignal);
  process.on("exit", onExit);

  let notLinked = null;
  /** @type {string[]} */
  let placed = [];
  /** @type {Reason | null} */
  let otherDeps = null;
  try {
    const runnable = chosen.filter((f) => atHead.has(f) && RUNNABLE.test(f));
    /** @type {Reason | null} */
    let noTree = null;
    /** @type {Tree | null} */
    let fixTree = null;
    /** @type {Tree | null} */
    let baseTree = null;
    if (runnable.length) {
      sweepStale(cwd, own, LOCK_REASON, STALE_DIR);
      const modules = installed(cwd);
      notLinked = modules.leads;
      if (modules.path !== null && dependencies.length) otherDeps = { key: "fixProof.otherDeps", vars: { list: dependencies.join(", ") } };
      /** @param {string} commit @param {string} key @param {string[]} put paths that are as `head` has them, gone ones too */
      const make = (commit, key, put) => {
        try {
          const tree = { dir: mkdtempSync(join(tmpdir(), `${LOCK_REASON}-`)), wt: "" };
          tree.wt = join(tree.dir, "wt");
          trees.push(tree);
          run([...NO_HOOKS, "worktree", "add", "--no-checkout", "--detach", "--lock", "--reason", `${LOCK_REASON} ${process.pid}`, tree.wt, commit], cwd, own);
          run([...NO_HOOKS, "read-tree", commit], tree.wt, own);
          for (const some of argBatches(put)) run([...NO_HOOKS, ...AS_STORED, "reset", "-q", head, "--", ...some], tree.wt, own);
          // With no --force: a file or link already there is refused, never replaced.
          run([...NO_HOOKS, "checkout-index", "-a", "-u"], tree.wt, own);
          if (modules.path !== null && !there(join(tree.wt, "node_modules"))) {
            for (const at of modules.packages) {
              const link = join(tree.wt, "node_modules", at);
              mkdirSync(dirname(link), { recursive: true });
              symlinkSync(join(modules.path, at), link, "junction");
            }
          }
          return tree;
        } catch (e) {
          noTree = { key, vars: { error: firstLine(e) } };
          return null;
        }
      };
      baseTree = make(base, "fixProof.noBase", [...new Set([...support, ...removed, ...runnable])]);
      if (baseTree) {
        placed = [...support, ...removed].filter((f) => !chosen.includes(f)).sort();
        fixTree = make(head, "fixProof.noFix", []);
      }
    }
    for (const file of chosen) {
      if (!atHead.has(file)) say(file, inconclusive({ key: "fixProof.notAtHead" }));
      else if (!RUNNABLE.test(file)) say(file, inconclusive({ key: "fixProof.notRunnable" }));
      else if (noTree || !fixTree || !baseTree) say(file, inconclusive(noTree ?? { key: "fixProof.noFix", vars: { error: "-" } }));
      else {
        const opts = { nodeArgs, env: own, limitMs, onChild: (/** @type {typeof child} */ c) => (child = c) };
        const fix = await runFile(fixTree, file, "fix", opts);
        // A fix that does not pass its own test, or a base with other dependencies, decides the verdict with no second run.
        if (fixProblem(fix)) say(file, proofOf(fix, fix));
        else say(file, otherDeps ? inconclusive(otherDeps) : proofOf(fix, await runFile(baseTree, file, "base", opts)));
      }
    }
  } finally {
    release();
    cleanUp();
  }
  return { base, head, files: results, support: placed, notRun: files ? [] : notRun, notNode: files ? [] : notNode, notLinked, notRemoved };
}

/** @param {string} path */
function there(path) {
  try {
    lstatSync(path);
    return true;
  } catch (e) {
    if (gone(e)) return false;
    throw e;
  }
}

/** A git call that throws with git's message when it fails. @param {string[]} args @param {string} cwd @param {NodeJS.ProcessEnv} env */
function run(args, cwd, env) {
  const r = gitRun(args, { cwd, env, walk: true });
  if (r.error || r.status !== 0) throw gitError(args, r);
}

/**
 * The worktree and its folder gone; null, or why not. Neither git nor rmSync walks into the links to the installed packages.
 * @param {string} cwd @param {Tree} tree @param {NodeJS.ProcessEnv} env
 */
function removeTree(cwd, { dir, wt }, env) {
  /** @type {string | null} */
  let error = null;
  if (there(wt)) {
    const args = ["worktree", "remove", "--force", "--force", wt];
    const r = gitRun(args, { cwd, env, walk: true });
    if (r.error || r.status !== 0) error = firstLine(gitError(args, r));
  }
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch (e) {
    error ??= firstLine(e);
  }
  return error;
}

/**
 * One file run in one tree with node --test.
 * @param {Tree} tree @param {string} file @param {"fix" | "base"} side
 * @param {{ nodeArgs: string[], env: NodeJS.ProcessEnv, limitMs: number, onChild: (c: import("node:child_process").ChildProcess | null) => void }} opts
 * @returns {Promise<TestRun>}
 */
async function runFile({ dir, wt }, file, side, { nodeArgs, env, limitMs, onChild }) {
  const report = join(dir, "report.json");
  rmSync(report, { force: true });
  // node reads a file argument as a glob: each character that opens a pattern stands in brackets. `./`: no name is an
  // option or a negation. A `{` with a comma after it opens a list even there: a range that holds it stands for it.
  const literal = `./${file.replace(/[[\]{}()*?]/g, (c) => (c === "{" ? "[z-|]" : `[${c}]`))}`;
  const args = [...nodeArgs, "--test", `--test-reporter=${REPORTER}`, `--test-reporter-destination=${report}`, literal];
  // Under a test run's own mark (fix-proof run by a test), node --test would run no file.
  const childEnv = { ...env };
  delete childEnv.NODE_TEST_CONTEXT;
  try {
    const r = await runCommand([process.execPath, ...args].map(quote).join(" "), { cwd: wt, env: childEnv, timeoutMs: limitMs, onChild });
    if (r.timedOut) return { unread: { key: "fixProof.timeout", vars: { side, s: limitMs / 1000 } } };
    if (r.error) throw new Error(r.error);
    try {
      const { rows, stderr } = /** @type {{ rows: Row[], stderr: string }} */ (JSON.parse(readFileSync(report, "utf8")));
      // A test may be named by its own path: the tree's, in each spelling, the longest first as one may hold another.
      const real = realpathSync(wt);
      const spelt = [wt, real, pathToFileURL(wt).href, pathToFileURL(real).href].sort((a, b) => b.length - a.length);
      return { rows: rows.map((row) => ({ ...row, name: spelt.reduce((name, at) => name.replaceAll(at, "."), row.name) })), stderr, exit: r.exit };
    } catch (e) {
      // No report: node stopped before the run, and its own words say more than the missing file.
      return { unread: { key: "fixProof.noReport", vars: { side, error: gone(e) || e instanceof SyntaxError ? errorLine({ stderr: r.tail }) : firstLine(e) } } };
    }
  } catch (e) {
    return { unread: { key: "fixProof.noReport", vars: { side, error: firstLine(e) } } };
  }
}
