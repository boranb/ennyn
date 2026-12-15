/**
 * Settled files (plan/settled.mjs): a file at the fix-loop brake whose -design-decision node is in the graph takes no
 * new node; its leftovers are declined; lows nobody saw in use are declined by default; a low re-found from use in two
 * later cycles may stand; a user report reopens the file. `ennyn settled` is the closing's check, `core --candidates`
 * offers no leftover of a settled file, and the goal's open needs may grow only by the nodes 🔴/🟠 rows made.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { git } from "../plugin/core/git.mjs";
import { loadClasses } from "../plugin/metrics/classes.mjs";
import { loadConfig } from "../plugin/core/config.mjs";
import { tieOf } from "../plugin/metrics/findings.mjs";
import { settledFiles } from "../plugin/plan/settled.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "plugin", "scripts", "ennyn.mjs");

/** @param {string} cwd @param {...string} args */
const run = (cwd, ...args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
};
/** @param {string} dir @param {...string} args */
const g = (dir, ...args) => git(["-c", "user.name=t", "-c", "user.email=t@e.test", "-c", "commit.gpgsign=false", ...args], { cwd: dir });

const REGISTRY = JSON.stringify({ classes: [{ id: "known-class", says: "A class.", state: "open" }, { id: "other-class", says: "Another class.", state: "open" }] });

/** A repository with a config, a registry, a graph and a ledger. @param {Record<string, unknown>} config */
function project(config = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "en-settled-")));
  g(dir, "init", "-q", "-b", "main");
  mkdirSync(join(dir, ".ennyn"));
  const put = (/** @type {string} */ path, /** @type {string} */ text) => writeFileSync(join(dir, path), text);
  put(".ennyn/config.json", JSON.stringify({ language: "en", ...config }));
  put(".ennyn/classes.json", REGISTRY);
  return {
    dir,
    put,
    graph: (/** @type {unknown[]} */ nodes, /** @type {unknown[]} */ done = [], /** @type {unknown[]} */ declined = []) => put(".ennyn/graph.json", JSON.stringify({ nodes, done, declined })),
    ledger: (/** @type {unknown[]} */ rows) => put(".ennyn/findings.jsonl", rows.map((r) => JSON.stringify(r)).join("\n") + "\n"),
    commit: (/** @type {string} */ message) => (g(dir, "add", "-A"), g(dir, "commit", "-q", "--allow-empty", "-m", message), g(dir, "rev-parse", "HEAD")),
  };
}

let serial = 0;
/** A ledger row as ledger-row.md shapes it; each gets its own id. @param {Record<string, unknown>} over */
const row = (over) => {
  const cycle = /** @type {number} */ (over.cycle ?? 16);
  serial++;
  return { cycle, task: "a-task", round: 1, id: `c${cycle}-t1-code-r1-${String(serial).padStart(2, "0")}`, severity: "medium", class: ["known-class"], source: "first-write", caughtBy: "review", dupOf: null, fingerprint: `cause ${serial}`, input: "use", outcome: "fixed-test", commit: null, bornIn: null, file: "src/a.mjs", line: 3, ...over };
};

/** src/a.mjs at the brake in cycle 16: one class in cycles 14, 15 and 16. */
const BRAKE = () => [14, 15, 16].map((cycle) => row({ cycle }));

/** The user's closed source form, put together so no line of this file holds a user and a date (security.privateText). */
const USER = ["the user", "2026-01-02: a request"].join(", ");

const node = (/** @type {string} */ id, /** @type {Record<string, unknown>} */ over = {}) => ({ id, value: "medium", cost: "S", since: 1, ...over });

test("settled: tieOf ties a node to a file only by a row's node outcome and file, never a duplicate, a refuted row or a row with no file", () => {
  const base = /** @type {any} */ (row({ outcome: "node:n1" }));
  assert.deepEqual(tieOf(base), { node: "n1", file: "src/a.mjs" });
  assert.equal(tieOf({ ...base, dupOf: "c16-t1-code-r1-99" }), null);
  assert.equal(tieOf({ ...base, file: null, line: null }), null);
  assert.equal(tieOf({ ...base, outcome: "fixed" }), null);
  assert.equal(tieOf({ ...base, outcome: "refuted" }), null);
});

test("settled: a file is settled by its decision node only while at the brake, and a user report reopens it until a later decision", () => {
  const p = project();
  const c = /** @type {any} */ (loadConfig({ cwd: p.dir, env: {} }));
  const reg = loadClasses({ cwd: p.dir, config: c });
  const decide = row({ cycle: 16, outcome: "node:a-design-decision" });
  const settled = (/** @type {any[]} */ rows, reports = new Set()) => Object.fromEntries(settledFiles(rows, reg, { decisions: new Set(["a-design-decision"]), reports }));
  // No decision node: nothing settled, at the brake or not.
  assert.deepEqual(settled(BRAKE()), {});
  // At the brake with its decision: settled.
  assert.deepEqual(settled([...BRAKE(), decide]), { "src/a.mjs": { decision: "a-design-decision", cycle: 16 } });
  // Only a node whose id ends in -design-decision settles, whatever the caller passes.
  assert.deepEqual(Object.fromEntries(settledFiles([...BRAKE(), row({ cycle: 16, outcome: "node:a-patch" })], reg, { decisions: new Set(["a-patch"]), reports: new Set() })), {});
  // The decision node is not in the graph: nothing settled.
  assert.deepEqual(Object.fromEntries(settledFiles([...BRAKE(), decide], reg, { decisions: new Set(), reports: new Set() })), {});
  // Tied to a decision node while not at the brake (one class in one cycle): nothing settled.
  assert.deepEqual(settled([row({ cycle: 16 }), row({ cycle: 16, outcome: "node:a-design-decision", file: "src/b.mjs" })]), {});
  // A user report of cycle 18 reopens it; one of cycle 16, the decision's own cycle, too.
  const report = (/** @type {number} */ cycle) => row({ cycle, outcome: "node:user-report" });
  assert.deepEqual(settled([...BRAKE(), decide, report(18)], new Set(["user-report"])), {});
  assert.deepEqual(settled([...BRAKE(), decide, report(16)], new Set(["user-report"])), {});
  // A decision node whose source holds the user's word still settles: it is no report.
  assert.deepEqual(settled([...BRAKE(), decide], new Set(["a-design-decision"])), { "src/a.mjs": { decision: "a-design-decision", cycle: 16 } });
  // A report earlier than the decision reopens nothing.
  assert.deepEqual(settled([report(13), ...BRAKE(), decide], new Set(["user-report"])), { "src/a.mjs": { decision: "a-design-decision", cycle: 16 } });
  // A later decision, at the brake again, settles it again.
  const again = [18, 19, 20].map((cycle) => row({ cycle, class: ["other-class"] }));
  const decide2 = row({ cycle: 20, outcome: "node:a2-design-decision" });
  assert.deepEqual(Object.fromEntries(settledFiles([...BRAKE(), decide, report(18), ...again, decide2], reg, { decisions: new Set(["a-design-decision", "a2-design-decision"]), reports: new Set(["user-report"]) })), { "src/a.mjs": { decision: "a2-design-decision", cycle: 20 } });
});

/**
 * A closing: the start commit holds the decision node and a file settled at cycle 16; the work tree adds cycle 17's
 * rows and nodes. Returns the start's hash.
 * @param {ReturnType<typeof project>} p @param {any[]} nodes @param {any[]} rows
 */
function closing(p, nodes, rows) {
  const start = [node("a-design-decision"), node("old-patch"), node("old-low"), node("old-low-use"), node("old-user", { source: USER }), node("both"), node("untied")];
  const startRows = [...BRAKE(), row({ cycle: 16, outcome: "node:a-design-decision" }), row({ cycle: 15, outcome: "node:old-patch" }), row({ cycle: 15, severity: "low", input: "attacker", outcome: "node:old-low" }), row({ cycle: 15, severity: "low", outcome: "node:old-low-use" }), row({ cycle: 15, outcome: "node:old-user" }), row({ cycle: 15, outcome: "node:both" }), row({ cycle: 15, outcome: "node:both", file: "src/b.mjs" })];
  p.graph(start);
  p.ledger(startRows);
  const from = p.commit("start");
  p.graph([...start, ...nodes]);
  p.ledger([...startRows, ...rows]);
  return from;
}

test("settled: the closing refuses a new node tied to a settled file, lists its leftovers to decline, and keeps the user's own", () => {
  const p = project();
  const from = closing(
    p,
    [node("new-patch"), node("new-free"), node("b-design-decision"), node("new-two")],
    [row({ cycle: 17, outcome: "node:new-patch" }), row({ cycle: 17, outcome: "node:new-free", file: "src/c.mjs" }), row({ cycle: 17, outcome: "node:b-design-decision" }), row({ cycle: 17, outcome: "node:new-two" }), row({ cycle: 17, outcome: "node:new-two", file: "src/c.mjs" })],
  );
  const r = run(p.dir, "settled", "--from", from);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.deepEqual(r.stdout.split("\n"), [
    "settled files: 1 (each at the fix-loop brake when its -design-decision node was made)",
    "  src/a.mjs · a-design-decision · cycle 16",
    "✗ refused: new-patch is a new node tied to a settled file: src/a.mjs (settled by a-design-decision, cycle 16)",
    "✗ refused: b-design-decision is a new node tied to a settled file: src/a.mjs (settled by a-design-decision, cycle 16)",
    "decline old-patch: a leftover of src/a.mjs (settled by a-design-decision, cycle 16); the limit its decision node states holds it",
    "decline old-low: a low finding of src/a.mjs (settled by a-design-decision, cycle 16) nobody saw in use",
    "decline old-low-use: a leftover of src/a.mjs (settled by a-design-decision, cycle 16); the limit its decision node states holds it",
    "kept: old-user, the user's own (its source names the user)",
    "",
  ]);
  assert.match(r.stderr, /^ennyn settled: a new node is a patch to a settled file/m);
  assert.match(r.stderr, /^ennyn settled: open nodes of settled files are left/m);
  const jr = run(p.dir, "settled", "--from", from, "--json");
  // With --json too, an exit 1 says why on stderr.
  assert.equal(jr.code, 1);
  assert.match(jr.stderr, /^ennyn settled: a new node is a patch to a settled file/m);
  const json = JSON.parse(jr.stdout);
  assert.deepEqual(json.refused.map((/** @type {any} */ x) => x.id), ["new-patch", "b-design-decision"]);
  assert.deepEqual(json.leftovers.map((/** @type {any} */ x) => [x.id, x.reason]), [["old-patch", "limit"], ["old-low", "lowUnseen"], ["old-low-use", "limit"]]);
  // A new decision node also tied to a file that is not settled is no second decision: kept. A decision new this
  // cycle settles nothing for this check (the brake judges this cycle's patches): a patch beside it is not refused.
  const d = project();
  const third = [17, 17, 17].map((cycle, i) => row({ cycle: cycle - i, file: "src/c.mjs", class: ["other-class"] }));
  const fresh = closing(
    d,
    [node("ac-design-decision"), node("c-design-decision"), node("c-patch")],
    [...third, row({ cycle: 17, outcome: "node:ac-design-decision" }), row({ cycle: 17, outcome: "node:ac-design-decision", file: "src/b.mjs" }), row({ cycle: 17, outcome: "node:c-design-decision", file: "src/c.mjs" }), row({ cycle: 17, outcome: "node:c-patch", file: "src/c.mjs" })],
  );
  const late = JSON.parse(run(d.dir, "settled", "--from", fresh, "--json").stdout);
  assert.deepEqual(late.refused, []);
  assert.ok(late.settled.some((/** @type {any} */ x) => x.file === "src/c.mjs"), "settled now, for the next closing");
  // Leftovers alone, no new node: exit 1 all the same, and only their line on stderr.
  const q = project();
  const quiet = closing(q, [], []);
  const left = run(q.dir, "settled", "--from", quiet);
  assert.deepEqual([left.code, left.stderr], [1, "ennyn settled: open nodes of settled files are left: decline each with its line above\n"]);
  // Without --from no new node is judged: said, exit 1.
  const bare = run(p.dir, "settled");
  assert.equal(bare.code, 1);
  assert.match(bare.stdout, /^new nodes not checked: the cycle's start was not noted \(--from\)$/m);
  assert.doesNotMatch(bare.stdout, /refused/);
});

test("settled: a low re-found from use in two cycles after the file settled may become a node; once is not enough", () => {
  const p = project();
  const refind = (/** @type {number} */ cycle, /** @type {Record<string, unknown>} */ over = {}) => row({ cycle, severity: "low", fingerprint: "the same low", ...over });
  const from = closing(p, [node("low-node")], [refind(17), refind(18, { outcome: "node:low-node" })]);
  const two = run(p.dir, "settled", "--from", from, "--json");
  assert.deepEqual(JSON.parse(two.stdout).exempt, [{ id: "low-node", why: "refound" }, { id: "old-user", why: "user" }]);
  assert.deepEqual(JSON.parse(two.stdout).refused, []);
  // Found once since: refused. Found twice, but the second time not in use: refused.
  const q = project();
  const once = closing(q, [node("low-node")], [refind(18, { outcome: "node:low-node" })]);
  assert.deepEqual(JSON.parse(run(q.dir, "settled", "--from", once, "--json").stdout).refused.map((/** @type {any} */ x) => x.id), ["low-node"]);
  const w = project();
  const writer = closing(w, [node("low-node")], [refind(17, { input: "attacker" }), refind(18, { outcome: "node:low-node" })]);
  assert.deepEqual(JSON.parse(run(w.dir, "settled", "--from", writer, "--json").stdout).refused.map((/** @type {any} */ x) => x.id), ["low-node"]);
  // Found before the file settled and once since: refused, the earlier one is no re-find.
  const b = project();
  const before = closing(b, [node("low-node")], [refind(15), refind(18, { outcome: "node:low-node" })]);
  assert.deepEqual(JSON.parse(run(b.dir, "settled", "--from", before, "--json").stdout).refused.map((/** @type {any} */ x) => x.id), ["low-node"]);
  // A medium re-found twice stays a patch: the exception is for lows.
  const m = project();
  const medium = closing(m, [node("mid-node")], [row({ cycle: 17, fingerprint: "a mid" }), row({ cycle: 18, fingerprint: "a mid", outcome: "node:mid-node" })]);
  assert.deepEqual(JSON.parse(run(m.dir, "settled", "--from", medium, "--json").stdout).refused.map((/** @type {any} */ x) => x.id), ["mid-node"]);
});

test("settled: a user report reopens the file: new nodes for it are no longer refused, and no leftover of it is listed", () => {
  const p = project();
  const from = closing(p, [node("report", { source: USER }), node("new-patch")], [row({ cycle: 17, outcome: "node:report" }), row({ cycle: 17, outcome: "node:new-patch" })]);
  const r = run(p.dir, "settled", "--from", from);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(r.stdout, "settled files: 0 (each at the fix-loop brake when its -design-decision node was made)\n");
  // Nothing settled or left, but no start given: no new node judged, exit 1.
  const bare = run(p.dir, "settled");
  assert.deepEqual([bare.code, bare.stderr], [1, "ennyn settled: unmeasured: what is settled, new or made could not be read\n"]);
});

test("settled: core --candidates offers no ledger leftover of a settled file, and still offers one of another file", () => {
  const p = project();
  p.graph([node("a-design-decision"), node("x", { value: "low" })]);
  p.ledger([...BRAKE(), row({ cycle: 16, outcome: "node:a-design-decision" }), row({ cycle: 16, severity: "critical", outcome: "node:gone-a" }), row({ cycle: 16, severity: "high", outcome: "node:gone-b", file: "src/b.mjs" })]);
  p.commit("graph");
  const r = JSON.parse(run(p.dir, "core", "--candidates", "--json").stdout);
  assert.deepEqual(r.candidates.filter((/** @type {any} */ c) => c.source === "finding").map((/** @type {any} */ c) => c.outcome), ["node:gone-b"]);
  // Without the decision node the leftover is offered again.
  p.graph([node("x", { value: "low" })]);
  const back = JSON.parse(run(p.dir, "core", "--candidates", "--json").stdout);
  assert.deepEqual(back.candidates.filter((/** @type {any} */ c) => c.source === "finding").map((/** @type {any} */ c) => c.outcome), ["node:gone-a", "node:gone-b", "node:a-design-decision"]);
});

test("settled: with planner.goal set, the goal's open needs may grow only by the nodes 🔴/🟠 rows made since the start", () => {
  const p = project({ planner: { goal: "G" } });
  const G = (/** @type {string[]} */ needs) => node("G", { value: "high", cost: "L", needs });
  p.graph([node("a"), G(["a"])]);
  p.ledger([row({})]);
  const from = p.commit("start");
  // One more need, made by a high row: within what the rows made.
  p.graph([node("a"), node("h"), G(["a", "h"])]);
  p.ledger([row({}), row({ cycle: 17, severity: "high", outcome: "node:h", file: "src/z.mjs" })]);
  const held = run(p.dir, "settled", "--from", from);
  assert.equal(held.code, 0, held.stdout + held.stderr);
  assert.match(held.stdout, /^goal G: open needs at the cycle's start 1, now 2, made by 🔴\/🟠 rows 1: no growth past them$/m);
  // A second new need, made by a medium row: past them, exit 1.
  p.graph([node("a"), node("h"), node("m"), G(["a", "h", "m"])]);
  p.ledger([row({}), row({ cycle: 17, severity: "high", outcome: "node:h", file: "src/z.mjs" }), row({ cycle: 17, outcome: "node:m", file: "src/z.mjs" })]);
  const grew = run(p.dir, "settled", "--from", from);
  assert.equal(grew.code, 1);
  assert.match(grew.stdout, /^goal G: open needs at the cycle's start 1, now 3, made by 🔴\/🟠 rows 1: it grew past them$/m);
  assert.match(grew.stderr, /^ennyn settled: the goal's open needs grew by more than the nodes 🔴\/🟠 findings made$/m);
  // A high row's node the goal does not need is made, but not among its needs: it allows no growth.
  p.graph([node("a"), node("h"), node("m"), node("off"), G(["a", "h", "m"])]);
  p.ledger([row({}), row({ cycle: 17, severity: "high", outcome: "node:h", file: "src/z.mjs" }), row({ cycle: 17, severity: "high", outcome: "node:off", file: "src/z.mjs" }), row({ cycle: 17, outcome: "node:m", file: "src/z.mjs" })]);
  assert.match(run(p.dir, "settled", "--from", from).stdout, /made by 🔴\/🟠 rows 1: it grew past them$/m);
  // A high row naming a node the start already held makes nothing.
  p.ledger([row({}), row({ cycle: 17, severity: "high", outcome: "node:a", file: "src/z.mjs" }), row({ cycle: 17, severity: "high", outcome: "node:h", file: "src/z.mjs" })]);
  assert.match(run(p.dir, "settled", "--from", from).stdout, /made by 🔴\/🟠 rows 1: it grew past them$/m);
  // The same counts in convergence's JSON.
  const conv = JSON.parse(run(p.dir, "convergence", "--cycle", "17", "--from", from, "--json").stdout).goal;
  assert.deepEqual([conv.start, conv.now, conv.made, conv.grew], [1, 3, 1, true]);
  // A goal that cannot be counted now: no verdict, exit 1, with the start read.
  p.put(".ennyn/config.json", JSON.stringify({ language: "en", planner: { goal: "gone" } }));
  const gone = run(p.dir, "settled", "--from", from);
  assert.equal(gone.code, 1, gone.stdout);
  assert.match(gone.stdout, /^goal gone: .*: no verdict$/m);
  assert.match(gone.stderr, /^ennyn settled: unmeasured/m);
  p.put(".ennyn/config.json", JSON.stringify({ language: "en", planner: { goal: "G" } }));
  // No start: no verdict, exit 1.
  const bare = run(p.dir, "settled");
  assert.equal(bare.code, 1);
  assert.match(bare.stdout, /: no verdict$/m);
});
