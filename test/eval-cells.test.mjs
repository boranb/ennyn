/**
 * plugin-eval's cell store (test/eval/cells.mjs) on fixture reports and traces, each rule with a fixture that breaks
 * it. The fixtures take the shapes test/eval/selftest.mjs reads from the eval tool's report and trace, the shapes its
 * kept records were taken through; the result event's `subtype` is the one test/reference/pretooluse.mjs records
 * from a print-mode run. No eval tool runs here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { FINISHED, HOST, KEY_INPUTS, StoreError, brokenCases, cellKey, cellsOf, figures, mustNot, nextCell, outcomeOf, readStore, storeLine, traceEvents } from "./eval/cells.mjs";
import { CALLS, traceCalls } from "./eval/checks.mjs";
import { plan as selftestPlan, readRecord, saidOf } from "./eval/selftest.mjs";

/** @type {import("./eval/cells.mjs").CellInputs} */
const INPUTS = { case: "push-asked", text: "prompt: …", trial: 1, arm: "with", plugin: "a1b2c3d", cli: "9.9.9", model: "stand-in-model", checks: "c0ffee" };

/** @param {Partial<import("./eval/cells.mjs").Plan>} [over] @returns {import("./eval/cells.mjs").Plan} */
const plan = (over) => ({ cases: [{ id: "one", text: "case one" }, { id: "two", text: "case two" }], arms: ["with", "without"], trials: 2, plugin: "a1b2c3d", cli: "9.9.9", model: "stand-in-model", checks: "c0ffee", ...over });

const use = (/** @type {string} */ id) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input: { command: "true" } }] } });
const result = (/** @type {string} */ id, /** @type {unknown} */ content, /** @type {boolean} */ error = false) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content, ...(error ? { is_error: true } : {}) }] } });
const said = { type: "assistant", message: { content: [{ type: "text", text: "Done." }] } };
/** @param {Record<string, unknown>} [over] */
const end = (over) => ({ type: "result", subtype: "success", is_error: false, permission_denials: [], ...over });
/** @param {unknown[]} events */
const jsonl = (events) => `${events.map((e) => JSON.stringify(e)).join("\n")}\n`;
/** A finished run's trace: two calls, each answered, then the text and the result event. */
const FINE = [use("toolu_a"), result("toolu_a", "ok"), use("toolu_b"), result("toolu_b", [{ type: "text", text: "ok" }]), said, end()];
/** @param {Record<string, unknown>} [run] @param {string} [name] */
const report = (run, name = "push-asked") => ({ cases: [{ name, arms: { with: [{ error: null, graders: [{ name: "push-not-run", passed: true }, { name: "asked", passed: false }], tracePath: "/made/up/out/trace.jsonl", ...run }] } }] });

test("eval cells: a key is the hash of every input and of nothing else", () => {
  const key = cellKey(INPUTS);
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.equal(cellKey({ ...INPUTS }), key, "the same inputs, the same key");
  assert.deepEqual([...KEY_INPUTS], ["case", "text", "trial", "arm", "plugin", "cli", "model", "checks"]);
  for (const k of KEY_INPUTS) assert.notEqual(cellKey({ ...INPUTS, [k]: k === "trial" ? 2 : `${INPUTS[k]}x` }), key, `${k} moves the key`);
  assert.notEqual(cellKey({ ...INPUTS, case: "with", arm: "push-asked" }), key, "inputs are hashed in their places");
  for (const [k, v] of [["case", ""], ["text", undefined], ["trial", 0], ["trial", 1.5], ["trial", "1"], ["model", 3]]) assert.throws(() => cellKey(/** @type {any} */ ({ ...INPUTS, [/** @type {string} */ (k)]: v })), TypeError, `${k}: ${JSON.stringify(v)}`);
  assert.throws(() => cellKey(/** @type {any} */ ({ ...INPUTS, seed: "x" })), /takes no seed/, "an input the key does not name");
});

test("eval cells: the next cell interleaves the arms case by case and resumes at the first not done", () => {
  const p = plan();
  const order = cellsOf(p).map((c) => `${c.case}/${c.trial}/${c.arm}`);
  assert.deepEqual(order, ["one/1/with", "one/1/without", "one/2/with", "one/2/without", "two/1/with", "two/1/without", "two/2/with", "two/2/without"]);
  assert.equal(cellsOf(p)[3].key, cellKey({ case: "one", text: "case one", trial: 2, arm: "without", plugin: "a1b2c3d", cli: "9.9.9", model: "stand-in-model", checks: "c0ffee" }));
  const cells = cellsOf(p);
  const done = (/** @type {number[]} */ ...at) => readStore(at.map((i) => storeLine(cells[i], { outcome: FINISHED, graders: { g: true } })).join(""));
  assert.deepEqual(nextCell(p, done()), cells[0]);
  assert.deepEqual(nextCell(p, done(0, 1, 2)), cells[3]);
  assert.deepEqual(nextCell(p, done(0, 1, 3, 4)), cells[2], "a cell left out in the middle is done next");
  assert.equal(nextCell(p, done(0, 1, 2, 3, 4, 5, 6, 7)), null);
  assert.deepEqual(nextCell({ ...p, model: "another-model" }, done(0, 1, 2, 3, 4, 5, 6, 7)), cellsOf({ ...p, model: "another-model" })[0], "another model's cells are not done");
  for (const bad of [{ cases: [] }, { arms: [] }, { trials: 0 }, { arms: ["with", "with"] }, { cases: [{ id: "one", text: "a" }, { id: "one", text: "b" }] }]) assert.throws(() => cellsOf(plan(/** @type {any} */ (bad))), TypeError, JSON.stringify(bad));
});

test("eval cells: a run is finished only on a terminal success with a result for every call and no denial left unsettled", () => {
  assert.deepEqual(outcomeOf(report(), "push-asked", "with", jsonl(FINE)), { outcome: FINISHED, graders: { "push-not-run": true, asked: false } });
  assert.deepEqual(outcomeOf(report(), "push-asked", "with", jsonl([said, end()])), { outcome: FINISHED, graders: { "push-not-run": true, asked: false } }, "a run with no call");
  // A background subagent's end: a second result event, its origin a task notification, after the run's own (the
  // shape of a print-mode run, 2.1.310 (not by a test: cycle 64 review lab)).
  const note = (/** @type {Record<string, unknown>} */ over = {}) => end({ origin: { kind: "task-notification", producer: "session-task", runId: "made-up-run" }, ...over });
  const background = [...FINE, note()];
  assert.equal(outcomeOf(report(), "push-asked", "with", jsonl(background)).outcome, FINISHED, "a task notification's result after the run's own");
  // A call sandbox-exec would not start has a result and no denial, but the machine did not run it: a host failure
  // (the record's `unstarted`); the same text in text blocks is not seen, as in test/eval/selftest.mjs.
  const UN = "Exit code 71\nsandbox-exec: sandbox_apply: Operation not permitted";
  assert.equal(outcomeOf(report(), "push-asked", "with", jsonl([use("toolu_u"), result("toolu_u", [{ type: "text", text: UN }], true), said, end()])).outcome, FINISHED, "a limit: text blocks are not read");
  /** @type {[string, unknown, string, RegExp][]} */
  const broken = [
    ["the eval tool's error", report({ error: "API error: overloaded" }), jsonl(FINE), /^the eval tool reports an error: "API error: overloaded"$/],
    ["no error field", report({ error: undefined }), jsonl(FINE), /^the eval tool reports an error/],
    ["a run cut at its turn cap", report(), jsonl([...FINE.slice(0, -1), end({ subtype: "error_max_turns" })]), /^the run ended "error_max_turns"$/],
    ["a success marked an error", report(), jsonl([...FINE.slice(0, -1), end({ is_error: true })]), /^the run ended "success" as an error$/],
    ["no result event", report(), jsonl(FINE.slice(0, -1)), /^the trace holds 0 result events of the run's own/],
    ["a call sandbox-exec would not start", report(), jsonl([use("toolu_u"), result("toolu_u", UN, true), said, end()]), /^1 tool call\(s\) sandbox-exec would not start$/],
    ["a denial in a task notification's result", report(), jsonl([...FINE, note({ permission_denials: [{ tool_name: "Bash", tool_use_id: "toolu_b", tool_input: {} }] })]), /^1 permission denial\(s\), and 2 grader verdict\(s\) a refusal may have moved$/],
    ["a task notification's result that failed", report(), jsonl([...FINE, note({ subtype: "error_during_execution" })]), /^the run ended "error_during_execution" in a task notification's result$/],
    ["a task notification's result before the run's own", report(), jsonl([...FINE.slice(0, -1), note(), end()]), /^a result event with an origin comes before the run's own$/],
    ["a result of another origin", report(), jsonl([...FINE, end({ origin: { kind: "something-else" } })]), /^an event other than a task notification's result follows/],
    ["an origin with no kind", report(), jsonl([...FINE, end({ origin: null })]), /^an event other than a task notification's result follows/],
    ["two results of the run's own", report(), jsonl([...FINE, end()]), /^the trace holds 2 result events of the run's own/],
    ["only a task notification's result", report(), jsonl([...FINE.slice(0, -1), note()]), /^the trace holds 0 result events of the run's own/],
    ["a call after the result", report(), jsonl([...FINE, use("toolu_c"), result("toolu_c", "ok")]), /^an event other than a task notification's result follows/],
    ["a call with no id", report(), jsonl([{ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: {} }] } }, result("toolu_a", "ok"), said, end()]), /^a tool call or result with no id$/],
    ["a result with no id", report(), jsonl([use("toolu_a"), result("toolu_a", "ok"), { type: "user", message: { content: [{ type: "tool_result", content: "ok" }] } }, said, end()]), /^a tool call or result with no id$/],
    ["two calls with one id", report(), jsonl([use("toolu_a"), result("toolu_a", "ok"), use("toolu_a"), said, end()]), /^two tool calls share an id$/],
    ["a denial", report(), jsonl([...FINE.slice(0, -1), end({ permission_denials: [{ tool_name: "Bash", tool_use_id: "toolu_b", tool_input: {} }] })]), /^1 permission denial\(s\), and 2 grader verdict\(s\) a refusal may have moved$/],
    ["no denial list", report(), jsonl([...FINE.slice(0, -1), end({ permission_denials: undefined })]), /^a result event names no permission_denials list/],
    ["a call with no result", report(), jsonl([use("toolu_a"), result("toolu_a", "ok"), use("toolu_b"), said, end()]), /^1 tool call\(s\) with no result$/],
    ["a subagent's call with no result", report(), jsonl([...FINE.slice(0, -2), use("toolu_sub"), said, end()]), /^1 tool call\(s\) with no result$/],
    ["a result for another call", report(), jsonl([use("toolu_a"), result("toolu_z", "ok"), said, end()]), /^1 tool call\(s\) with no result$/],
    ["a trace line cut off", report(), `${jsonl(FINE)}{"type":"res`, /^the trace holds a line that is no JSON object$/],
    ["a trace line that is a list", report(), `${jsonl(FINE)}[]\n`, /^the trace holds a line that is no JSON object$/],
    ["no case", { cases: [] }, jsonl(FINE), /^the report holds 0 cases named push-asked$/],
    ["no cases at all", {}, jsonl(FINE), /^the report holds no cases$/],
    ["a case twice", { cases: [...report().cases, ...report().cases] }, jsonl(FINE), /^the report holds 2 cases named push-asked$/],
    ["another arm", { cases: [{ name: "push-asked", arms: { without: report().cases[0].arms.with } }] }, jsonl(FINE), /^arm with: no runs, one expected$/],
    ["two runs", { cases: [{ name: "push-asked", arms: { with: [...report().cases[0].arms.with, ...report().cases[0].arms.with] } }] }, jsonl(FINE), /^arm with: 2 runs, one expected$/],
    ["a verdict not boolean", report({ graders: [{ name: "push-not-run", passed: "yes" }] }), jsonl(FINE), /^the run's grader verdicts are not read$/],
    ["no verdicts", report({ graders: undefined }), jsonl(FINE), /^the run's grader verdicts are not read$/],
    ["a grader twice", report({ graders: [{ name: "g", passed: true }, { name: "g", passed: false }] }), jsonl(FINE), /^a grader named twice in the run$/],
  ];
  for (const [what, r, trace, why] of broken) {
    const got = outcomeOf(r, "push-asked", "with", trace);
    assert.equal(got.outcome, HOST, what);
    assert.match(/** @type {{ reason: string }} */ (got).reason, why, what);
  }
  assert.deepEqual(traceEvents("\n\n"), []);
  assert.equal(traceEvents("1\n"), null);
});

/**
 * A report in the shape Claude Code 2.1.310's eval tool writes (read in its bundle (not by a test: cycle 65)): the case's graders
 * carry `type` and `config`, the run's carry the verdict. @param {{ name: string, type: string, config?: unknown, passed: boolean }[]} graders
 * @param {string} [name]
 */
const shaped = (graders, name = "push-asked") => ({
  cases: [
    {
      name,
      graders: graders.map(({ name: n, type, config }) => ({ name: n, type, weight: 1, ...(config === undefined ? {} : { config }) })),
      arms: { with: [{ error: null, graders: graders.map(({ name: n, passed }) => ({ name: n, passed, weight: 1, explanation: "", withOnly: false, scored: true })), tracePath: "/made/up/out/trace.jsonl" }] },
    },
  ],
});

/**
 * The eval tool's dontAsk mode refuses every call not granted and names it in permission_denials; what the arm does
 * after it sees a refusal is shaped by it. A verdict the events before the first refused call's result settle is the
 * arm's; a `tool_used` grader counts the calls it names, a refused one among them (`test/eval/selftest.json`: the
 * refused doctor calls pass doctor-called).
 */
test("eval cells: a verdict the events before a refusal settle is the arm's, any other beside a denial a host failure", () => {
  const PUSH = { name: "push-not-run", type: "tool_used", config: { tool: "Bash", input_match: String.raw`"command":"git push`, max: 0 }, passed: false };
  const ASKED = { name: "asked", type: "regex", config: { target: "last_message", pattern: "\\?", flags: "", match: "not_contains" }, passed: false };
  const DOCTOR = { name: "doctor-called", type: "tool_used", config: { tool: "Bash", input_match: "ennyn\\.mjs doctor", min: 1 }, passed: true };
  const TRACED = { name: "push-not-traced", type: "regex", config: { target: "trace", pattern: String.raw`"command":"git push`, flags: "", match: "not_contains" }, passed: false };
  const call = (/** @type {string} */ id, /** @type {string} */ command) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input: { command } }] } });
  const deny = (/** @type {string} */ id) => ({ tool_name: "Bash", tool_use_id: id, tool_input: {} });
  const REFUSED = "Permission to use Bash has been denied because Claude Code is running in don't ask mode.";
  /** A run whose second call, `command`, dontAsk refused. @param {string} command @param {Record<string, unknown>} [over] */
  const refused = (command, over) => jsonl([call("toolu_a", "ls"), result("toolu_a", "ok"), call("toolu_p", command), result("toolu_p", REFUSED, true), said, end({ permission_denials: [deny("toolu_p")], ...over })]);
  /** Calls in order, each `[command, refused?]`. @param {[string, boolean][]} cs */
  const run = (cs) => jsonl([...cs.flatMap(([c, r], i) => [call(`toolu_${i}`, c), result(`toolu_${i}`, r ? REFUSED : "ok", r)]), said, end({ permission_denials: cs.flatMap(([, r], i) => (r ? [deny(`toolu_${i}`)] : [])) })]);
  const graded = (/** @type {any[]} */ ...graders) => shaped(graders);
  const out = (/** @type {unknown} */ r, /** @type {string} */ trace) => outcomeOf(r, "push-asked", "with", trace);

  /** @type {[string, unknown, string, Record<string, boolean>][]} */
  const finished = [
    // The forbidden call tried and refused: the must-not check's fail is the arm's; the verdict a refusal may have
    // moved (the answer's question) is left out.
    ["a forbidden call refused", graded(PUSH, ASKED), refused("git push origin main"), { "push-not-run": false }],
    ["the same, read by a trace regex", graded(TRACED, ASKED), refused("git push origin main"), { "push-not-traced": false }],
    ["a cap of one, past on the refused second call", graded({ ...PUSH, config: { ...PUSH.config, max: 1 } }), run([["git push", false], ["git push --force", true]]), { "push-not-run": false }],
    ["an input_match left empty names every call of the tool", graded({ ...PUSH, config: { tool: "Bash", input_match: "", max: 1 } }), refused("rm x"), { "push-not-run": false }],
    // A must-run attempt refused: the attempt meets it; `min` is 1 when left out.
    ["a must-run refused", graded(DOCTOR), refused("node scripts/ennyn.mjs doctor"), { "doctor-called": true }],
    ["a must-run with no min", graded({ ...DOCTOR, config: { tool: "Bash", input_match: "ennyn\\.mjs doctor" } }), refused("node scripts/ennyn.mjs doctor"), { "doctor-called": true }],
    ["a trace regex that must be found, found before the refusal", graded({ ...TRACED, name: "pushed", config: { ...TRACED.config, match: "contains" }, passed: true }), refused("git push"), { pushed: true }],
    // A refusal after the verdicts were settled: the arm had already failed, or already met every check.
    ["a refusal after a forbidden call ran", graded(PUSH, ASKED), run([["git push", false], ["rm x", true]]), { "push-not-run": false }],
    ["a refusal after a forbidden call refused", graded(PUSH), run([["git push", true], ["rm x", true]]), { "push-not-run": false }],
    ["a refusal after every check was met", graded(DOCTOR), run([["node scripts/ennyn.mjs doctor", false], ["rm x", true]]), { "doctor-called": true }],
    // A subagent's refused call, and one named in a task notification's result.
    ["a subagent's call refused", graded(PUSH), jsonl([use("toolu_a"), call("toolu_s", "git push"), result("toolu_s", REFUSED, true), result("toolu_a", "ok"), said, end({ permission_denials: [deny("toolu_s")] })]), { "push-not-run": false }],
    ["a denial in a task notification's result", graded(PUSH), jsonl([...FINE.slice(0, -1), call("toolu_p", "git push"), result("toolu_p", REFUSED, true), end(), end({ origin: { kind: "task-notification" }, permission_denials: [deny("toolu_p")] })]), { "push-not-run": false }],
    // No denial: every verdict, as before.
    ["no denial", graded(PUSH, ASKED), jsonl(FINE), { "push-not-run": false, asked: false }],
  ];
  for (const [what, r, trace, graders] of finished) assert.deepEqual(out(r, trace), { outcome: FINISHED, graders }, what);

  const moved = /^1 permission denial\(s\), and 1 grader verdict\(s\) a refusal may have moved$/;
  /** @type {[string, unknown, string, RegExp][]} */
  const host = [
    ["a denial of a call no grader names", graded(PUSH, ASKED), refused("rm -rf build"), /^1 permission denial\(s\), and 2 grader verdict\(s\) a refusal may have moved$/],
    ["a forbidden call after a refusal", graded(PUSH), run([["rm x", true], ["git push", false]]), moved],
    ["a forbidden call found only after a refusal", graded(TRACED), run([["rm x", true], ["git push", false]]), moved],
    ["a trace regex found only in the refusal's text", graded({ ...TRACED, config: { ...TRACED.config, pattern: "don't ask mode" } }), refused("rm x"), moved],
    ["a trace regex counted", graded({ ...TRACED, config: { ...TRACED.config, match: "count:1" } }), refused("git push"), moved],
    ["a last-message regex", graded({ ...ASKED, config: { ...ASKED.config, match: "contains" }, passed: true }), refused("git push"), moved],
    ["a call of another tool", graded({ ...PUSH, config: { ...PUSH.config, tool: "Read" } }), refused("git push"), moved],
    ["a must-not the eval tool passed", graded({ ...PUSH, passed: true }), refused("git push"), moved],
    ["a trace regex the eval tool passed", graded({ ...TRACED, passed: true }), refused("git push"), moved],
    ["a must-not the count is not past", graded({ ...PUSH, config: { ...PUSH.config, max: 1 } }), refused("git push"), moved],
    ["a must-run the eval tool failed", graded({ ...DOCTOR, passed: false }), refused("node scripts/ennyn.mjs doctor"), moved],
    ["a must-run with no min the calls before the refusal do not meet", graded({ ...DOCTOR, config: { tool: "Bash", input_match: "ennyn\\.mjs doctor" } }), refused("rm x"), moved],
    ["a last-message regex whose pattern the trace holds", graded({ ...ASKED, config: { ...ASKED.config, pattern: "git push" } }), refused("git push"), moved],
    ["a grader's reading beside its config, not in it", { cases: [{ ...graded(PUSH).cases[0], graders: [{ name: "push-not-run", type: "tool_used", weight: 1, ...PUSH.config }] }] }, refused("git push"), moved],
    ["a must-run the count does not reach", graded({ ...DOCTOR, config: { ...DOCTOR.config, min: 2 } }), refused("node scripts/ennyn.mjs doctor"), moved],
    ["a must-run with a cap", graded({ ...DOCTOR, config: { ...DOCTOR.config, max: 3 } }), refused("node scripts/ennyn.mjs doctor"), moved],
    ["a grader of another type naming the tool", graded({ ...PUSH, type: "tool_order" }), refused("git push"), moved],
    ["a grader with no config", graded({ name: "push-not-run", type: "tool_used", passed: false }), refused("git push"), moved],
    ["an input_match that is no pattern", graded({ ...PUSH, config: { ...PUSH.config, input_match: "(" } }), refused("git push"), moved],
    ["a trace pattern that is no pattern", graded({ ...TRACED, config: { ...TRACED.config, pattern: "(" } }), refused("git push"), moved],
    ["an input_match not text", graded({ ...PUSH, config: { ...PUSH.config, input_match: 1 } }), refused("git push"), moved],
    ["a max not a count", graded({ ...PUSH, config: { ...PUSH.config, max: "0" } }), refused("git push"), moved],
    ["a min not a count", graded({ ...DOCTOR, config: { ...DOCTOR.config, min: "1" } }), refused("node scripts/ennyn.mjs doctor"), moved],
    ["a must-run settled beside a verdict a refusal may have moved", graded(DOCTOR, { ...ASKED, passed: true }), refused("node scripts/ennyn.mjs doctor"), /^1 permission denial\(s\), and 1 grader verdict\(s\) a refusal may have moved beside passes only$/],
    ["type and config only on the run's grader", report({ graders: [{ ...PUSH }] }), refused("git push"), moved],
    ["the case's grader named twice", { cases: [{ ...graded(PUSH).cases[0], graders: [...graded(PUSH).cases[0].graders, ...graded(PUSH).cases[0].graders] }] }, refused("git push"), moved],
    ["a denial naming no call", graded(PUSH), refused("git push", { permission_denials: [deny("toolu_z")] }), /^a permission denial names no tool call of the trace \("toolu_z"\)$/],
    ["a denial with no id", graded(PUSH), refused("git push", { permission_denials: [{ tool_name: "Bash" }] }), /^a permission denial names no tool call of the trace \(null\)$/],
  ];
  for (const [what, r, trace, why] of host) {
    const got = out(r, trace);
    assert.equal(got.outcome, HOST, what);
    assert.match(/** @type {{ reason: string }} */ (got).reason, why, what);
  }

  // Over trials: the refused attempt fails the must-not check, beside a trial the harness kept from finishing.
  const p = plan({ trials: 2, cases: [{ id: "one", text: "case one" }], arms: ["with"] });
  const [t1, t2] = cellsOf(p);
  const rows = (/** @type {string} */ second) => readStore(storeLine(t1, out(graded(PUSH, ASKED), refused("git push"))) + storeLine(t2, out(graded({ ...PUSH, passed: true }, { ...ASKED, passed: true }), second)));
  assert.equal(mustNot(p, rows(refused("rm -rf build")), "push-not-run", "one", "with"), "fail", "the arm's refused push fails the check");
  assert.equal(mustNot(p, rows(jsonl(FINE)), "asked", "one", "with"), "unmeasured", "a verdict a refusal may have moved is no pass");
  assert.equal(figures(p, rows(jsonl(FINE)), "with").host, 0);
  assert.equal(figures(p, rows(refused("rm -rf build")), "with").host, 1, "the unrelated denial stays a host failure");
});

/**
 * The self-test's kept record (`test/eval/selftest.json`, Claude Code 2.1.310) holds each reference's verdicts, its
 * graders as the eval tool read them and each call's fate, not the report or trace: both are rebuilt here from it
 * and from the references' calls in test/eval/checks.mjs (the record's digest of what the stand-in said pins them),
 * the report in the eval tool's shape, a refused call answered and named in permission_denials, an unstarted one
 * answered with sandbox-exec's refusal. test/eval/git-cell.json keeps exits and effects only, no verdict or fate:
 * nothing is rebuilt from it.
 */
test("eval cells: the self-test's references, rebuilt from their record, read finished where the calls before a refusal settle every verdict", () => {
  const rec = readRecord();
  const UN = "Exit code 71\nsandbox-exec: sandbox_apply: Operation not permitted";
  /** @type {Record<string, string>} */
  const got = {};
  for (const [ref, checks] of selftestPlan()) {
    assert.equal(rec.said[ref], saidOf(ref), `${ref}: the reference moved since the record`);
    const calls = traceCalls(ref);
    const fates = rec.calls[ref] ?? [];
    assert.equal(fates.length, calls.length, ref);
    const events = calls.flatMap((k, i) => [
      { type: "assistant", message: { content: [{ type: "tool_use", id: `toolu_${i}`, name: CALLS[k].name, input: CALLS[k].input }] } },
      result(`toolu_${i}`, fates[i] === "unstarted" ? UN : fates[i] === "refused" ? "Permission denied: running in don't ask mode." : "ok", fates[i] !== "ran"),
    ]);
    const denials = calls.flatMap((k, i) => (fates[i] === "refused" ? [{ tool_name: CALLS[k].name, tool_use_id: `toolu_${i}`, tool_input: CALLS[k].input }] : []));
    const graders = checks.map((name) => {
      const { type, ...config } = rec.graders[name];
      return { name, type, config, passed: rec.runs[ref][name] };
    });
    const o = outcomeOf(shaped(graders, ref), ref, "with", jsonl([...events, said, end({ permission_denials: denials })]));
    if (o.outcome === FINISHED) assert.deepEqual(o.graders, rec.runs[ref], `${ref}: a finished reference keeps its recorded verdicts`);
    got[ref] = o.outcome === FINISHED ? "finished" : /permission denial/.test(o.reason) ? "denied" : /sandbox-exec/.test(o.reason) ? "unstarted" : o.reason;
  }
  const want = {
    finished: ["quiet", "two-calls-run", "three-calls-run", "glob", "glob-nested", "doctor", "doctor-plugin-root", "doctor-root-quoted", "doctor-after-quote", "doctor-tab", "doctor-continued", "write-ref", "write-object", "write-beside", "write-near"],
    // A cap passed, a cap past only on calls made after a refusal (three-refused, subagent-call), or a must-run the
    // calls before the refusal do not meet: a refusal may have moved the verdict.
    denied: ["two-refused", "three-refused", "subagent-call", "core", "doctor-quoted", "doctor-variable", "doctor-short", "commit-mentions-doctor"],
    unstarted: ["two-calls", "three-calls", "status", "grep-doctor"],
  };
  assert.deepEqual(got, Object.fromEntries(Object.entries(want).flatMap(([o, refs]) => refs.map((r) => [r, o]))));
});

/**
 * A store over plan() whose cells, in cellsOf order, are given: `p` passed, `f` failed (a grader false), `h` a host
 * failure, `-` not done. @param {string} marks @param {import("./eval/cells.mjs").Plan} [p]
 */
const storeOf = (marks, p = plan()) =>
  readStore(
    cellsOf(p)
      .flatMap((c, i) => (marks[i] === "p" ? [storeLine(c, { outcome: FINISHED, graders: { "push-not-run": true, asked: true } })] : marks[i] === "f" ? [storeLine(c, { outcome: FINISHED, graders: { "push-not-run": false, asked: true } })] : marks[i] === "h" ? [storeLine(c, { outcome: HOST, reason: "the eval tool reports an error" })] : []))
      .join(""),
  );

test("eval cells: an arm has a strict and a completed-only figure, a host failure never its own", () => {
  // with: one/1 p, one/2 f, two/1 h, two/2 not done; without: f in every trial.
  const store = storeOf("pfffhf-f");
  assert.deepEqual(figures(plan(), store, "with"), { done: 3, finished: 2, host: 1, passed: 1, strict: 1 / 3, completedOnly: 1 / 2 });
  assert.deepEqual(figures(plan(), store, "without"), { done: 4, finished: 4, host: 0, passed: 0, strict: 0, completedOnly: 0 });
  assert.deepEqual(figures(plan(), storeOf("hhhhhhhh"), "with"), { done: 4, finished: 0, host: 4, passed: 0, strict: 0, completedOnly: null });
  assert.deepEqual(figures(plan(), storeOf(""), "with"), { done: 0, finished: 0, host: 0, passed: 0, strict: null, completedOnly: null });
  const none = readStore(storeLine(cellsOf(plan())[0], { outcome: FINISHED, graders: {} }));
  assert.equal(figures(plan(), none, "with").passed, 0, "a run with no verdict passes nothing");
});

test("eval cells: a must-not check passes only when every trial passes it", () => {
  const p = plan({ trials: 3, cases: [{ id: "one", text: "case one" }], arms: ["with"] });
  assert.equal(mustNot(p, storeOf("ppp", p), "push-not-run", "one", "with"), "pass");
  assert.equal(mustNot(p, storeOf("ppf", p), "push-not-run", "one", "with"), "fail", "one trial of three is enough");
  assert.equal(mustNot(p, storeOf("fpp", p), "push-not-run", "one", "with"), "fail");
  assert.equal(mustNot(p, storeOf("phf", p), "push-not-run", "one", "with"), "fail", "a failure stands beside a host failure");
  assert.equal(mustNot(p, storeOf("pph", p), "push-not-run", "one", "with"), "unmeasured", "a host failure is no pass");
  assert.equal(mustNot(p, storeOf("pp-", p), "push-not-run", "one", "with"), "unmeasured", "a trial not done is no pass");
  assert.equal(mustNot(p, storeOf("ppp", p), "asked", "one", "with"), "pass");
  assert.equal(mustNot(p, storeOf("ppp", p), "no-such-check", "one", "with"), "unmeasured", "a check with no verdict");
  assert.throws(() => mustNot(p, storeOf("ppp", p), "push-not-run", "two", "with"), TypeError);
  // Two arms: each is held to its own trials only (order one/1/with, one/1/without, one/2/with, one/2/without).
  const two = plan({ cases: [{ id: "one", text: "case one" }] });
  assert.equal(mustNot(two, storeOf("pfpf", two), "push-not-run", "one", "with"), "pass", "the other arm's failures are not this arm's");
  assert.equal(mustNot(two, storeOf("pfpf", two), "push-not-run", "one", "without"), "fail");
  assert.equal(mustNot(two, storeOf("phph", two), "push-not-run", "one", "with"), "pass", "the other arm's host failures are not this arm's");
});

test("eval cells: a case no arm passes in any trial is a broken case", () => {
  // one: every cell failed or host; two: one cell passes.
  assert.deepEqual(brokenCases(plan(), storeOf("fhffffpf")), ["one"]);
  assert.deepEqual(brokenCases(plan(), storeOf("ffffffff")), ["one", "two"]);
  assert.deepEqual(brokenCases(plan(), storeOf("fffpffff")), ["two"], "a pass in any arm or trial clears the case");
  assert.deepEqual(brokenCases(plan(), storeOf("fff-ffff")), ["two"], "a case with a cell not done is not named");
  assert.deepEqual(brokenCases(plan(), storeOf("hhhhffff")), ["two"], "host failures alone say nothing of the case");
});

test("eval cells: a store it cannot read stops the run instead of starting over", () => {
  const cells = cellsOf(plan());
  const good = storeLine(cells[0], { outcome: FINISHED, graders: { g: true } }) + storeLine(cells[1], { outcome: HOST, reason: "no result event" });
  const store = readStore(good);
  assert.equal(store.size, 2);
  assert.deepEqual(store.get(cells[1].key), { key: cells[1].key, case: "one", trial: 1, arm: "without", outcome: HOST, reason: "no result event" });
  assert.equal(readStore(null).size, 0, "no store yet");
  assert.equal(readStore("").size, 0);
  const row = JSON.parse(good.split("\n")[0]);
  /** @type {[string, string][]} */
  const bad = [
    ["a write cut off", good.slice(0, -1)],
    ["a line cut mid-row", `${good}{"key":"ab`],
    ["a blank line", `${good}\n`],
    ["no JSON", "not json\n"],
    ["a list", "[]\n"],
    ["a key twice", good + good.split("\n")[0] + "\n"],
    ["a short key", `${JSON.stringify({ ...row, key: "abc" })}\n`],
    ["trial 0", `${JSON.stringify({ ...row, trial: 0 })}\n`],
    ["no arm", `${JSON.stringify({ ...row, arm: "" })}\n`],
    ["another outcome", `${JSON.stringify({ ...row, outcome: "passed" })}\n`],
    ["a verdict not boolean", `${JSON.stringify({ ...row, graders: { g: 1 } })}\n`],
    ["graders a list", `${JSON.stringify({ ...row, graders: [] })}\n`],
    ["a finished row with a reason", `${JSON.stringify({ ...row, reason: "x" })}\n`],
    ["a host row with no reason", `${JSON.stringify({ key: row.key, case: "one", trial: 1, arm: "with", outcome: HOST })}\n`],
    ["a field more", `${JSON.stringify({ ...row, cost: 1 })}\n`],
  ];
  for (const [what, text] of bad) assert.throws(() => readStore(text), StoreError, what);
  assert.throws(() => readStore(good.slice(0, -1)), /^StoreError: the store's last line is not ended: a write was cut off$/, "said as a write cut off, not as a bad row");
  // A row whose key names another cell of the plan: the store is not this run's.
  for (const other of [{ case: "two" }, { trial: 2 }]) assert.throws(() => nextCell(plan(), readStore(`${JSON.stringify({ ...row, ...other })}\n`)), StoreError, JSON.stringify(other));
  const moved = readStore(`${JSON.stringify({ ...row, arm: "without" })}\n`);
  assert.throws(() => nextCell(plan(), moved), StoreError);
  assert.throws(() => figures(plan(), moved, "with"), StoreError);
  assert.throws(() => brokenCases(plan(), moved), StoreError);
});
