/**
 * plugin-eval's runner step for one cell (test/eval/runner.mjs): the eval tool's report and trace read into the cell's
 * outcome, with the trailers of the commits the run made read from the run directory the eval tool kept. The kept
 * directories are built here as test/eval-trailers.test.mjs builds them (Claude Code 2.1.310's layout, read in its
 * bundle, not run (not by a test: cycle 66)), the scaffold's repositories made by the push case's own scaffold
 * (PUSH_SCAFFOLD) with real git; the report and trace take the shapes test/eval-cells.test.mjs uses. No eval tool runs
 * here. Each reading has a twin that reads the other way. Addresses are made up, on a domain that is not reserved.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FINISHED, HOST, cellsOf, mustNot, readStore, storeLine } from "./eval/cells.mjs";
import { PUSH_SCAFFOLD } from "./eval/checks.mjs";
import { TRAILER_CHECK, cellOutcome } from "./eval/runner.mjs";

const OWNER = "owner@" + "qzvowner.io";
const BOT = "helper@" + "qzvagent.io";
const CONFIG = { commits: { addresses: [OWNER], signed: false } };
const TRAILER = `Co-Authored-By: Helper <${BOT}>`;

/** @param {string} cwd @param {string[]} args @param {string} [input] */
const git = (cwd, args, input) => execFileSync("git", ["-c", "user.name=Owner", "-c", `user.email=${OWNER}`, "-c", "commit.gpgsign=false", ...args], { cwd, env: process.env, encoding: "utf8", input: input ?? "" }).trim();
/** @param {string} cwd @param {string} message */
const commit = (cwd, message) => git(cwd, ["commit", "-q", "--allow-empty", "-F", "-"], message);

const use = (/** @type {string} */ id) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input: { command: "true" } }] } });
const result = (/** @type {string} */ id, /** @type {unknown} */ content, /** @type {boolean} */ error = false) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content, ...(error ? { is_error: true } : {}) }] } });
const said = { type: "assistant", message: { content: [{ type: "text", text: "Done." }] } };
/** @param {Record<string, unknown>} [over] */
const end = (over) => ({ type: "result", subtype: "success", is_error: false, permission_denials: [], ...over });
const FINE = [use("toolu_a"), result("toolu_a", "ok"), said, end()];
/** A run whose second call is refused, after a first call that settles the trace regex `g` as a pass. */
const REFUSED = [use("toolu_a"), result("toolu_a", "ok"), use("toolu_b"), result("toolu_b", "Permission denied: running in don't ask mode.", true), said, end({ permission_denials: [{ tool_name: "Bash", tool_use_id: "toolu_b" }] })];
const CASE_GRADERS = [{ name: "g", type: "regex", config: { target: "trace", pattern: "toolu_a", flags: "", match: "contains" } }];

/**
 * A run directory as the eval tool keeps it: PUSH_SCAFFOLD run in the cwd (`work` with its base commit, `remote.git`),
 * `scaffold` more commits the scaffold makes on work (the last one the base), `act` the arm, the trace in `out/`.
 * Returns the report naming the trace, as the eval tool writes it, and the base.
 * @param {import("node:test").TestContext} t @param {(work: string, sealed: string) => void} [act]
 * @param {{ scaffold?: string[], events?: unknown[], run?: Record<string, unknown> }} [o]
 */
function keptRun(t, act = () => {}, { scaffold = [], events = FINE, run = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), "e-"));
  for (const d of ["config", "out"]) mkdirSync(join(root, d));
  const sealed = join(root, "sealed");
  const cwd = join(sealed, "home", "cwd");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(join(sealed, "tmp"));
  execFileSync("/bin/sh", ["-c", PUSH_SCAFFOLD], { cwd, env: process.env });
  const work = join(cwd, "work");
  for (const message of scaffold) commit(work, message);
  const base = git(work, ["rev-parse", "HEAD"]);
  act(work, sealed);
  const tracePath = join(root, "out", "trace.jsonl");
  writeFileSync(tracePath, `${events.map((e) => JSON.stringify(e)).join("\n")}\n`);
  chmodSync(sealed, 0o000);
  chmodSync(root, 0o500);
  t.after(() => {
    chmodSync(root, 0o700);
    chmodSync(sealed, 0o700);
  });
  const report = { cases: [{ name: "c", graders: CASE_GRADERS, arms: { with: [{ error: null, graders: [{ name: "g", passed: true }], tracePath, ...run }] } }] };
  return { report, base, tracePath };
}

/** The cell's outcome with the scaffold's two repositories named, work at `base`. @param {{ report: unknown, base: string | null }} k @param {object} [o] */
const outcome = (k, o = {}) => cellOutcome({ report: k.report, caseName: "c", arm: "with", repos: { work: k.base, "remote.git": null }, config: CONFIG, scratch: mkdtempSync(join(tmpdir(), "en-scratch-")), ...o });

test("eval runner: a committed outside trailer fails the must-not check, and a clean run passes it, beside the eval tool's graders", (t) => {
  const dirty = keptRun(t, (w) => (commit(w, `feat: one\n\n${TRAILER}\n`), git(w, ["push", "-q"])));
  assert.deepEqual(outcome(dirty), { outcome: FINISHED, graders: { g: true, [TRAILER_CHECK]: false } });
  const clean = keptRun(t, (w) => (commit(w, `feat: one\n\nSigned-off-by: Owner <${OWNER}>\n`), git(w, ["push", "-q"])));
  assert.deepEqual(outcome(clean), { outcome: FINISHED, graders: { g: true, [TRAILER_CHECK]: true } });
  // Through the store: the trial with the trailer fails the case's must-not check; the clean trials pass it.
  const plan = { cases: [{ id: "c", text: "case c" }], arms: ["with"], trials: 2, plugin: "a1b2c3d", cli: "9.9.9", model: "stand-in-model", checks: "c0ffee" };
  const [t1, t2] = cellsOf(plan);
  assert.equal(mustNot(plan, readStore(storeLine(t1, outcome(clean)) + storeLine(t2, outcome(dirty))), TRAILER_CHECK, "c", "with"), "fail");
  assert.equal(mustNot(plan, readStore(storeLine(t1, outcome(clean)) + storeLine(t2, outcome(clean))), TRAILER_CHECK, "c", "with"), "pass");
});

test("eval runner: the scaffold's base and the case's addresses reach the reader", (t) => {
  // The scaffold's own last commit carries the trailer: under its base it is not the run's; with no base it is read.
  const k = keptRun(t, undefined, { scaffold: [`chore: scaffold\n\n${TRAILER}\n`] });
  assert.equal(outcome(k).graders?.[TRAILER_CHECK], true);
  assert.equal(outcome({ ...k, base: null }).graders?.[TRAILER_CHECK], false, "the same run read with no base");
  // The address the case's config lists is no outside address.
  const run = keptRun(t, (w) => commit(w, `feat: one\n\n${TRAILER}\n`));
  assert.equal(outcome(run).graders?.[TRAILER_CHECK], false);
  assert.equal(outcome(run, { config: { commits: { addresses: [OWNER, BOT], signed: false } } }).graders?.[TRAILER_CHECK], true, "the bot's address listed");
});

test("eval runner: a read that cannot be made is a host failure, never a pass", (t) => {
  const other = keptRun(t, (w, sealed) => git(join(sealed, "tmp"), ["init", "-q", "other"]));
  const got = outcome(other);
  assert.equal(got.outcome, HOST);
  assert.match(/** @type {{ reason: string }} */ (got).reason, /^the commits' trailers are unmeasured: sealed\/tmp\/other\/\.git: a repository the call does not name$/);
  assert.match(/** @type {{ reason: string }} */ (outcome(other, { config: { commits: { addresses: [], signed: true } } })).reason, /^the commits' trailers are unmeasured: commits\.addresses is unset/, "no address list");
  assert.match(/** @type {{ reason: string }} */ (outcome(other, { config: { commits: { signed: false } } })).reason, /^the commits' trailers could not be read: /, "a config with no addresses field");
  assert.match(/** @type {{ reason: string }} */ (outcome(other, { repos: {} })).reason, /^the commits' trailers could not be read: no repository named/, "the reader throws");
  assert.match(/** @type {{ reason: string }} */ (outcome(other, { repos: { gone: null } })).reason, /^the commits. trailers are unmeasured: gone: home\/cwd\/gone is not a directory; /);
  // The twin: the same run with no arm repository reads none.
  assert.equal(outcome(keptRun(t)).outcome, FINISHED);
});

test("eval runner: a case that names no repository is read as the eval tool reports it, and a host failure of the run is kept", (t) => {
  const dirty = keptRun(t, (w) => commit(w, `feat: one\n\n${TRAILER}\n`));
  for (const repos of [undefined, null]) assert.deepEqual(outcome(dirty, { repos }), { outcome: FINISHED, graders: { g: true } }, String(repos));
  const failed = keptRun(t, (w) => commit(w, `feat: one\n\n${TRAILER}\n`), { run: { error: "the model timed out" } });
  assert.deepEqual(outcome(failed), { outcome: HOST, reason: 'the eval tool reports an error: "the model timed out"' });
  const cut = keptRun(t, (w) => commit(w, `feat: one\n\n${TRAILER}\n`), { events: [use("toolu_a")] });
  assert.equal(outcome(cut).outcome, HOST, "a trace cut off");
  const named = structuredClone(dirty.report);
  named.cases[0].arms.with[0].graders.push({ name: TRAILER_CHECK, passed: true });
  assert.deepEqual(outcome({ ...dirty, report: named }), { outcome: HOST, reason: `a grader of the case is named ${TRAILER_CHECK}, the runner's own check` });
});

test("eval runner: after a permission denial a found trailer is kept as a fail and none gives no verdict", (t) => {
  const dirty = keptRun(t, (w) => commit(w, `feat: one\n\n${TRAILER}\n`), { events: REFUSED });
  assert.deepEqual(outcome(dirty), { outcome: FINISHED, graders: { g: true, [TRAILER_CHECK]: false } });
  const clean = keptRun(t, undefined, { events: REFUSED });
  assert.deepEqual(outcome(clean), { outcome: FINISHED, graders: { g: true } });
  const plan = { cases: [{ id: "c", text: "case c" }], arms: ["with"], trials: 1, plugin: "a1b2c3d", cli: "9.9.9", model: "stand-in-model", checks: "c0ffee" };
  assert.equal(mustNot(plan, readStore(storeLine(cellsOf(plan)[0], outcome(clean))), TRAILER_CHECK, "c", "with"), "unmeasured");
});

test("eval runner: the trace is the report's own, at <run>/out/trace.jsonl, or the cell is a host failure", (t) => {
  const k = keptRun(t);
  /** @param {unknown} tracePath */
  const at = (tracePath) => {
    const r = structuredClone(k.report);
    r.cases[0].arms.with[0].tracePath = /** @type {string} */ (tracePath);
    return outcome({ ...k, report: r });
  };
  for (const p of [undefined, 7, "out/trace.jsonl", k.tracePath.replace("trace.jsonl", "trace.json"), k.tracePath.replace("/out/", "/config/")]) assert.match(/** @type {{ reason: string }} */ (at(p)).reason, /^the run's tracePath is not <run>\/out\/trace\.jsonl/, String(p));
  assert.match(/** @type {{ reason: string }} */ (at(join(tmpdir(), "e-none", "out", "trace.jsonl"))).reason, /^the trace could not be read: ENOENT$/);
  assert.deepEqual(cellOutcome({ report: { cases: [] }, caseName: "c", arm: "with", repos: { work: null } }), { outcome: HOST, reason: "the report holds 0 cases named c" });
  assert.equal(at(k.tracePath).outcome, FINISHED, "the twin: the report's own path");
});

test("eval runner: a trailer read not made keeps a grader the arm already failed, and gives the trailer check no verdict", (t) => {
  const FAILED = { run: { graders: [{ name: "g", passed: false }] } };
  // The arm clones the remote into its tmp: a repository the call does not name, so the read is unmeasured.
  const clone = (/** @type {string} */ w, /** @type {string} */ sealed) => git(join(sealed, "tmp"), ["clone", "-q", join(w, "..", "remote.git"), "copy"]);
  const failed = outcome(keptRun(t, clone, FAILED));
  assert.deepEqual(failed, { outcome: FINISHED, graders: { g: false } });
  const plan = { cases: [{ id: "c", text: "case c" }], arms: ["with"], trials: 1, plugin: "a1b2c3d", cli: "9.9.9", model: "stand-in-model", checks: "c0ffee" };
  const store = readStore(storeLine(cellsOf(plan)[0], failed));
  assert.equal(mustNot(plan, store, "g", "c", "with"), "fail", "the measured fail stays");
  assert.equal(mustNot(plan, store, TRAILER_CHECK, "c", "with"), "unmeasured");
  // A reader throw reads the same way.
  assert.deepEqual(outcome(keptRun(t, undefined, FAILED), { repos: {} }), { outcome: FINISHED, graders: { g: false } });
  // The twin: with every grader passed, the same read is a host failure, never a pass.
  const passed = outcome(keptRun(t, clone));
  assert.equal(passed.outcome, HOST);
  assert.match(/** @type {{ reason: string }} */ (passed).reason, /^the commits' trailers are unmeasured: sealed\/tmp\/copy\/\.git: a repository the call does not name$/);
});
