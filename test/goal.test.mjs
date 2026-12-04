import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { git } from "../plugin/core/git.mjs";
import { ConfigError, loadConfig } from "../plugin/core/config.mjs";
import { gateKeyKind } from "../plugin/checks/loosening.mjs";
import { goalOf, goalScope, goalView, pickOldest } from "../plugin/plan/mechanization.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "plugin", "scripts", "ennyn.mjs");

/** @param {string} cwd @param {...string} args */
const run = (cwd, ...args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
};
/** @param {string} dir @param {...string} args */
const g = (dir, ...args) => git(["-c", "user.name=t", "-c", "user.email=t@e.test", "-c", "commit.gpgsign=false", ...args], { cwd: dir });

/** A repository with a config, a graph and, when given, a findings ledger. @param {Record<string, unknown>} config */
function project(config) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "en-goal-")));
  g(dir, "init", "-q", "-b", "main");
  mkdirSync(join(dir, ".ennyn"));
  const put = (/** @type {string} */ path, /** @type {string} */ text) => writeFileSync(join(dir, path), text);
  put(".ennyn/config.json", JSON.stringify({ language: "en", ...config }));
  return {
    dir,
    put,
    config: (/** @type {Record<string, unknown>} */ c) => put(".ennyn/config.json", JSON.stringify({ language: "en", ...c })),
    graph: (/** @type {unknown[]} */ nodes, /** @type {unknown[]} */ done = [], /** @type {unknown[]} */ declined = []) => put(".ennyn/graph.json", JSON.stringify({ nodes, done, declined })),
    ledger: (/** @type {unknown[]} */ rows) => put(".ennyn/findings.jsonl", rows.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n") + "\n"),
    commit: (/** @type {string} */ message) => (g(dir, "add", "-A"), g(dir, "commit", "-q", "--allow-empty", "-m", message), g(dir, "rev-parse", "HEAD")),
  };
}

/** A ledger row as ledger-row.md shapes it. @param {Record<string, unknown>} over */
const row = (over) => ({ cycle: 16, task: "a-task", round: 1, id: "c16-t1-code-r1-01", severity: "high", class: ["known-class"], source: "first-write", caughtBy: "review", dupOf: null, fingerprint: "a cause", input: "use", outcome: "fixed-test", commit: null, bornIn: null, file: "src/a.mjs", line: 3, ...over });
const REGISTRY = JSON.stringify({ classes: [{ id: "known-class", says: "A class.", state: "open" }] });

const EMPTY = realpathSync(mkdtempSync(join(tmpdir(), "en-goal-empty-")));
const cfg = (/** @type {Record<string, unknown>} */ c = {}) => /** @type {any} */ (loadConfig({ cwd: EMPTY, env: {}, override: c }));

// The graph the core tests pick from: o1 the oldest high node, off the goal; G needs a (which waits on a1) and the gated b.
const NODES = [
  { id: "o1", value: "high", cost: "S", since: 1 },
  { id: "x", value: "medium", cost: "S", since: 2 },
  { id: "a", value: "medium", cost: "M", since: 3, needs: ["a1"] },
  { id: "a1", value: "low", cost: "S", since: 4 },
  { id: "b", value: "high", cost: "S", since: 5, gate: "user" },
  { id: "m", value: "high", cost: "S", since: 5, mechanization: true },
  { id: "G", value: "high", cost: "L", since: 6, needs: ["a", "b", "f"] },
  { id: "o2", value: "low", cost: "S", since: 7 },
  { id: "G2", value: "high", cost: "L", since: 8, needs: ["b", "f"] },
  { id: "f", value: "low", cost: "S", since: 0, status: "done" },
];

test("goal config: planner.goal is null by default, takes a node id, refuses a blank or another kind, and no gate reads it", () => {
  assert.equal(cfg().planner.goal, null);
  assert.equal(cfg({ planner: { goal: "release-1" } }).planner.goal, "release-1");
  for (const bad of ["", "  ", 3, ["a"]]) assert.throws(() => cfg({ planner: { goal: bad } }), (e) => e instanceof ConfigError && /planner\.goal/.test(e.message), JSON.stringify(bad));
  assert.equal(gateKeyKind("planner.goal"), "none");
});

test("goal: goalOf names the goal's open needs and the gated ones, or why the picks cannot serve it; goalScope walks what they need", () => {
  const c = cfg();
  const graph = { open: NODES, done: [{ id: "shipped", needs: ["a"] }], declined: [{ id: "no", reason: "r" }] };
  const goal = goalOf(graph, c, "G");
  assert.deepEqual([goal.problem, goal.open, goal.gated, goal.allGated], [null, ["a", "b"], ["b"], false], "f is done: no open need");
  assert.deepEqual([goalOf(graph, c, "G2").open, goalOf(graph, c, "G2").allGated], [["b"], true]);
  assert.equal(goalOf(graph, c, "nope").problem, "missing");
  assert.equal(goalOf(graph, c, "shipped").problem, "done");
  assert.equal(goalOf(graph, c, "f").problem, "done", "done by its status in the open list");
  assert.equal(goalOf(graph, c, "no").problem, "declined");
  assert.equal(goalOf(graph, c, "a1").problem, "noNeeds");
  // A gate equal to the open value is no gate; a need given as one id is read as a list.
  const open = cfg({ graph: { openGateValue: "open" } });
  const one = { open: [{ id: "n", gate: "open" }, { id: "H", needs: "n" }], done: [] };
  assert.deepEqual([goalOf(one, open, "H").open, goalOf(one, open, "H").gated], [["n"], []]);
  // A number id is found by its spelling.
  assert.equal(goalOf({ open: [{ id: 7, needs: ["n"] }, { id: "n" }], done: [] }, c, "7").problem, null);
  const scope = [...goalScope(graph, c, goal.open)].map((n) => n.id);
  assert.deepEqual(scope.sort(), ["a", "a1", "b"], "a's need a1 is in; the done f is not");
  const view = goalView(graph, c, goalScope(graph, c, goal.open));
  assert.deepEqual(view.open.map((n) => n.id), ["a", "a1", "b", "f"], "the done-status node stays, so a need it meets stays met");
  assert.deepEqual([pickOldest(view, c)?.node.id, pickOldest(view, c)?.oldest.id], ["a1", "a"]);
});

test("goal: core picks only from the goal's open needs, counts the rest as off goal, keeps 🔴/🟠 finding nodes exempt, and the JSON carries it", () => {
  const p = project({});
  p.graph(NODES);
  p.put(".ennyn/classes.json", REGISTRY);
  // Without a goal: the oldest high node, off any goal, and no goal line.
  const plain = run(p.dir, "core");
  assert.deepEqual([plain.code, plain.stdout.split("\n")[0]], [0, "oldest: o1 (high, S)"]);
  assert.doesNotMatch(plain.stdout, /goal/);
  assert.equal(JSON.parse(run(p.dir, "core", "--json").stdout).goal, undefined);
  p.config({ planner: { goal: "G" } });
  // No ledger: no node is exempt, said on stderr.
  const goal = run(p.dir, "core");
  assert.equal(goal.code, 0, goal.stderr);
  assert.equal(goal.stdout, "off goal: 4\noldest: a1 (low, S), for a (medium, M), which waits on it\nby score: no other ready core node\n");
  assert.match(goal.stderr, /^! no findings ledger \(\.ennyn\/findings\.jsonl\): no node is exempt from the goal$/m);
  // A critical or high row whose outcome is a node makes it exempt; a medium one, or one fixed, does not.
  p.ledger([
    row({ id: "c16-t1-code-r1-01", severity: "critical", outcome: "node:x" }),
    row({ id: "c16-t1-code-r1-02", severity: "medium", outcome: "node:o2", fingerprint: "b" }),
    row({ id: "c16-t1-code-r1-03", severity: "high", outcome: "fixed-test", fingerprint: "c" }),
    row({ id: "c16-t1-code-r1-04", severity: "high", outcome: "node:gone", fingerprint: "d" }),
  ]);
  const exempt = run(p.dir, "core");
  assert.equal(exempt.code, 0, exempt.stderr);
  assert.equal(exempt.stdout, "exempt from the goal (🔴/🟠 findings): x\noff goal: 3\noldest: x (medium, S)\nby score:\n  a1 (1.00)\n");
  const json = JSON.parse(run(p.dir, "core", "--json").stdout);
  assert.deepEqual(json.goal, { id: "G", open: ["a", "b"], gated: ["b"], allGated: false, exempt: ["x"], offGoal: 3 });
  assert.deepEqual([json.oldest.node.id, json.byScore.map((/** @type {any} */ e) => e.node.id)], ["x", ["a1"]]);
  // --value lists the whole graph: what a closing reads to decline is no pick.
  assert.equal(run(p.dir, "core", "--value", "low").stdout.split("\n")[0], "open nodes with value low, oldest first: 2");
});

test("goal: when every open need of the goal carries a gate, core says so and names them, not that no node is ready", () => {
  const p = project({ planner: { goal: "G2" } });
  p.graph(NODES);
  p.ledger([]);
  const all = run(p.dir, "core");
  assert.deepEqual([all.code, all.stdout], [0, "every open need of G2 carries a gate: b; a cycle closes none of them, so ask the user before picking\noff goal: 6\n"]);
  const json = JSON.parse(run(p.dir, "core", "--json").stdout);
  assert.deepEqual([json.goal.allGated, json.goal.gated, json.oldest], [true, ["b"], null]);
  // An exempt node still ready: picked, and the gated needs said above it.
  p.put(".ennyn/classes.json", REGISTRY);
  p.ledger([row({ severity: "high", outcome: "node:o2" })]);
  const beside = run(p.dir, "core");
  assert.deepEqual([beside.code, beside.stdout.split("\n").slice(0, 4)], [0, ["every open need of G2 carries a gate: b; a cycle closes none of them, so ask the user before picking", "exempt from the goal (🔴/🟠 findings): o2", "off goal: 5", "oldest: o2 (low, S)"]]);
  // One need gated of two: no such line, and nothing ready under the goal is the usual line.
  p.ledger([]);
  p.config({ planner: { goal: "G" } });
  p.graph(NODES.map((n) => (n.id === "a1" ? { ...n, gate: "beside" } : n)));
  assert.deepEqual(run(p.dir, "core").stdout, "off goal: 4\nNo ready core node.\n");
});

test("goal: a goal that is no node, done, declined or with no open need is refused on stderr and nothing is picked; so is a ledger it cannot read", () => {
  const p = project({});
  p.graph(NODES, [{ id: "shipped" }], [{ id: "no", reason: "not wanted" }]);
  p.ledger([]);
  const cases = [
    ["nope", "✗ planner.goal nope: the work graph has no node with that id"],
    ["shipped", "✗ planner.goal shipped is done: set the next goal, or null"],
    ["f", "✗ planner.goal f is done: set the next goal, or null"],
    ["no", "✗ planner.goal no is declined: set another goal, or null"],
    ["a1", "✗ planner.goal a1 has no open need: close it, or give it the needs it waits on"],
  ];
  for (const [id, line] of cases) {
    p.config({ planner: { goal: id } });
    for (const args of [["core"], ["core", "--json"]]) {
      const r = run(p.dir, ...args);
      assert.deepEqual([r.code, r.stdout], [1, ""], `${id} ${args.join(" ")}`);
      assert.match(r.stderr, new RegExp(`^${line.replace(/[.?*+()]/g, "\\$&")}$`, "m"));
      assert.match(r.stderr, /^Nothing is picked under that goal\./m);
    }
  }
  // A ledger with a refused row cannot say which nodes are exempt: nothing is picked, never "none exempt".
  p.config({ planner: { goal: "G" } });
  p.put(".ennyn/classes.json", REGISTRY);
  p.ledger([row({ severity: "loud" })]);
  const refused = run(p.dir, "core");
  assert.deepEqual([refused.code, refused.stdout], [1, ""]);
  assert.match(refused.stderr, /^The nodes a 🔴\/🟠 finding makes exempt from the goal cannot be read/m);
  // The same ledger without a goal: core never reads it.
  p.config({});
  assert.equal(run(p.dir, "core").code, 0);
});

test("goal: budget --record writes the goal's open needs into the closing's record, and says when it cannot count them", () => {
  const p = project({ planner: { goal: "G" } });
  p.graph(NODES);
  p.commit("one");
  const rec = run(p.dir, "budget", "--record");
  assert.equal(rec.code, 0, rec.stderr);
  assert.match(rec.stdout, /^The record holds goal G: 3 open nodes it needs\.$/m);
  const log = () => readFileSync(join(p.dir, ".ennyn", "metrics.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(log()[0].goal, { id: "G", open: 3 }, "a, b and a1, which a needs");
  p.config({ planner: { goal: "nope" } });
  const missing = run(p.dir, "budget", "--record");
  assert.equal(missing.code, 0, "the budget is recorded all the same");
  assert.match(missing.stderr, /^goal nope: its open needs were not recorded: planner\.goal nope: the work graph has no node with that id$/m);
  assert.equal(log().at(-1).goal, undefined);
  // No goal: no field, no line.
  p.config({});
  assert.doesNotMatch(run(p.dir, "budget", "--record").stdout, /holds goal/);
  assert.equal(log().at(-1).goal, undefined);
});

test("goal: convergence prints the goal's open needs at the start and now, and exits 1 when two closings in a row show no drop", () => {
  const p = project({ planner: { goal: "G" } });
  const needs = ["a", "b", "c", "d"];
  const graph = (/** @type {string[]} */ done) => p.graph([...needs.map((id) => ({ id, value: "low", cost: "S", ...(done.includes(id) ? { status: "done" } : {}) })), { id: "G", value: "high", cost: "L", needs }]);
  p.put(".ennyn/classes.json", REGISTRY);
  p.ledger([row({})]);
  graph([]);
  p.commit("the first cycle");
  const budget = () => assert.equal(run(p.dir, "budget", "--record").code, 0);
  budget();
  const c1 = p.commit("closing 1");
  graph(["d"]);
  budget();
  // One past closing holds a count: no verdict yet. The baseline: the same tree without a goal.
  const conv = (/** @type {string[]} */ ...args) => run(p.dir, "convergence", "--cycle", "16", ...args);
  p.config({});
  const base = conv("--from", c1);
  assert.equal(base.code, 0, base.stdout + base.stderr);
  assert.doesNotMatch(base.stdout, /^goal /m);
  p.config({ planner: { goal: "G" } });
  const early = conv("--from", c1);
  assert.equal(early.code, 0, early.stderr);
  assert.deepEqual(early.stdout.split("\n").filter((l) => l.startsWith("goal")), ["goal G: open nodes it needs, at any depth, at the cycle's start 4, now 3", "goal G: open nodes it needs at the last closings, oldest first: 4", "goal G: 1 of 2 past closings hold its count (budget --record writes it); no verdict yet"], "the record at HEAD is this closing's own");
  const c2 = p.commit("closing 2");
  budget();
  // Records 4 then 3 at past closings, and a record at HEAD (3) that is this closing's own: a drop, exit as without a goal.
  const drop = conv("--from", c2);
  assert.equal(drop.code, 0, drop.stderr);
  assert.deepEqual(drop.stdout.split("\n").filter((l) => l.startsWith("goal")), ["goal G: open nodes it needs, at any depth, at the cycle's start 3, now 3", "goal G: open nodes it needs at the last closings, oldest first: 4, 3"]);
  p.commit("closing 3");
  // Now 4, 3, 3 and 3 now: no drop at this closing nor the one before.
  const stalled = conv("--from", c2);
  assert.equal(stalled.code, 1);
  assert.match(stalled.stdout, /^goal G: open nodes it needs at the last closings, oldest first: 3, 3$/m);
  assert.match(stalled.stdout, /^goal G: no drop at this closing nor at the one before; the cycles are not closing the goal's needs$/m);
  assert.match(stalled.stderr, /^ennyn convergence: the goal's open needs did not drop at two closings in a row$/m);
  assert.deepEqual(JSON.parse(conv("--from", c2, "--json").stdout).goal, { id: "G", start: 3, startWhy: null, now: 3, nowWhy: null, done: false, closings: [3, 3], stalled: true });
  // One need closed now: a drop at this closing.
  graph(["d", "c"]);
  assert.equal(conv("--from", c2).code, 0);
  // A rise is no drop either.
  graph([]);
  assert.equal(conv("--from", c2).code, 1);
  // No start noted: said, no verdict read from it.
  graph(["d", "c"]);
  assert.match(conv().stdout, /^goal G: open nodes it needs, at any depth, at the cycle's start \? \(the cycle's start was not noted \(--from\)\), now 2$/m);
  // A goal the graph no longer has cannot be counted: exit 1.
  p.config({ planner: { goal: "gone" } });
  const gone = conv("--from", c2);
  assert.equal(gone.code, 1);
  assert.match(gone.stdout, /^goal gone: open nodes it needs, at any depth, at the cycle's start \? \(the graph has no node gone\), now \? \(the graph has no node gone\)$/m);
  assert.match(gone.stderr, /^ennyn convergence: the goal's open needs could not be counted now$/m);
});

/**
 * Three closings in the cycle's order (convergence at step 3, budget --record at step 6, then the closing commit), each
 * closing one more of what the goal needs. `nodes(k)`: the graph after k closings. Returns each closing's convergence.
 * @param {(k: number) => unknown[]} nodes
 */
function closings(nodes) {
  const p = project({ planner: { goal: "G" } });
  p.put(".ennyn/classes.json", REGISTRY);
  p.ledger([row({})]);
  p.graph(nodes(0));
  let from = p.commit("start");
  const out = [];
  for (let k = 1; k <= 3; k++) {
    p.graph(nodes(k));
    p.commit(`task ${k}`);
    out.push(run(p.dir, "convergence", "--cycle", "16", "--from", from));
    assert.equal(run(p.dir, "budget", "--record").code, 0);
    from = p.commit(`closing ${k}`);
  }
  return out;
}
const goalLinesOf = (/** @type {string} */ s) => s.split("\n").filter((l) => l.startsWith("goal"));

test("goal: convergence counts what the goal needs at any depth, as core serves it: closing one deep need a cycle is a drop", () => {
  // G needs a, a needs a1..a4: core picks a1, a2, a3 in turn; G's direct need a stays open all along.
  const status = (/** @type {number} */ k, /** @type {number} */ i) => (k >= i ? { status: "done" } : {});
  const runs = closings((k) => [
    ...[1, 2, 3, 4].map((i) => ({ id: `a${i}`, value: "high", cost: "S", ...status(k, i) })),
    { id: "a", value: "high", cost: "M", needs: ["a1", "a2", "a3", "a4"] },
    { id: "G", value: "high", cost: "L", needs: ["a"] },
  ]);
  for (const r of runs) assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual(goalLinesOf(runs[2].stdout), [
    "goal G: open nodes it needs, at any depth, at the cycle's start 3, now 2",
    "goal G: open nodes it needs at the last closings, oldest first: 4, 3",
  ]);
});

test("goal: a goal reached, done or with every need done, is never a stall", () => {
  const status = (/** @type {number} */ k, /** @type {number} */ i) => (k >= i ? { status: "done" } : {});
  for (const doneGoal of [false, true]) {
    const runs = closings((k) => [
      { id: "a1", value: "high", cost: "S", ...status(k, 1) },
      { id: "G", value: "high", cost: "L", needs: ["a1"], ...(doneGoal ? status(k, 2) : {}) },
    ]);
    for (const r of runs) assert.equal(r.code, 0, `${doneGoal}: ${r.stdout}${r.stderr}`);
    assert.doesNotMatch(runs[2].stdout, /no drop/);
    assert.match(runs[2].stdout, /now 0$/m);
  }
});
