/**
 * `agents.plan` and `ennyn agents plan`: the model and effort the orchestrator passes on each Agent call, by role and
 * task kind with the node's cost as a modifier. The shipped rows keep skills/cycle/task-brief.md's Model row and set no
 * effort; a project's rows come first; a malformed row, and an author on Fable, are refused.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ALIASES, COSTS, DEFAULT_PLAN, KINDS, ROLES, planFor, planProblems } from "../plugin/core/agent-plan.mjs";
import { ConfigError, configFrom } from "../plugin/core/config.mjs";
import { ALIASES as CALL_ALIASES } from "../plugin/adapters/claude-code/agent-usage.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "plugin", "scripts", "ennyn.mjs");

/** A repository whose config holds `config`; `run` runs `ennyn agents plan` in it. @param {Record<string, unknown>} config */
function repo(config) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "en-plan-")));
  const r = spawnSync("git", ["init", "-q", "-b", "main"], { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  mkdirSync(join(dir, ".ennyn"));
  writeFileSync(join(dir, ".ennyn", "config.json"), JSON.stringify({ language: "en", ...config }));
  /** @param {string[]} args */
  const run = (args) => {
    const res = spawnSync(process.execPath, [CLI, "agents", "plan", ...args], { cwd: dir, encoding: "utf8" });
    return { code: res.status, stdout: res.stdout, stderr: res.stderr };
  };
  return { dir, run };
}

/** @param {unknown} plan */
const load = (plan) => configFrom(JSON.stringify({ agents: { plan } }), { cwd: "/nowhere", configPath: "c.json" });

test("agent plan: the shipped rows keep the brief's Model row, no effort anywhere", () => {
  for (const kind of KINDS) {
    for (const cost of [null, ...COSTS]) {
      const got = Object.fromEntries(ROLES.map((role) => [role, planFor([], role, kind, cost)]));
      const author = ["method-text", "docs"].includes(kind) ? "sonnet" : "session";
      const want = { author, "code-reviewer": "inherit", "security-reviewer": "inherit", "data-reviewer": "inherit", scout: "haiku", summarizer: "haiku", "first-reader": "haiku" };
      assert.deepEqual(Object.fromEntries(Object.entries(got).map(([r, p]) => [r, p.row.model])), want, `${kind} ${cost}`);
      for (const [role, p] of Object.entries(got)) {
        assert.equal(p.row.effort, null, `${role} ${kind}`);
        assert.equal(p.from, "default", `${role} ${kind}`);
      }
    }
  }
  assert.deepEqual(planProblems(DEFAULT_PLAN), []);
  assert.deepEqual(ALIASES, CALL_ALIASES, "the plan takes the aliases the transcript reader knows");
  assert.ok(DEFAULT_PLAN.every((r) => !(r.role === "author" && r.model === "fable")));
});

test("agent plan: a project's row before the shipped ones, then the one naming the kind, then the one naming the cost", () => {
  /** @type {import("../plugin/core/agent-plan.mjs").PlanRow[]} */
  const own = [
    { role: "author", model: "opus", effort: "high" },
    { role: "author", cost: "S", model: "sonnet", effort: "medium" },
    { role: "author", kind: "code", model: "session", effort: "xhigh" },
    { role: "author", kind: "code", cost: "L", model: "session", effort: "max" },
    { role: "scout", kind: "audit", model: "sonnet", effort: "low" },
  ];
  const pick = (/** @type {string} */ role, /** @type {string} */ kind, /** @type {string | null} */ cost) => {
    const p = planFor(own, role, kind, cost);
    return `${p.from}:${p.row.model}:${p.row.effort}`;
  };
  assert.equal(pick("author", "code", "L"), "config:session:max");
  assert.equal(pick("author", "code", "M"), "config:session:xhigh");
  assert.equal(pick("author", "code", "S"), "config:session:xhigh", "the kind outranks the cost");
  assert.equal(pick("author", "code", null), "config:session:xhigh");
  assert.equal(pick("author", "docs", "S"), "config:sonnet:medium");
  assert.equal(pick("author", "docs", "M"), "config:opus:high", "a project's row with no kind beats the shipped docs row");
  assert.equal(pick("author", "docs", null), "config:opus:high");
  assert.equal(pick("scout", "audit", null), "config:sonnet:low");
  assert.equal(pick("scout", "code", null), "default:haiku:null");
  assert.equal(pick("code-reviewer", "code", "L"), "default:inherit:null");
});

test("agent plan: each malformed row named, an author on Fable or inherit refused, other roles on them taken", () => {
  assert.deepEqual(planProblems([]), []);
  assert.deepEqual(planProblems([{ role: "scout", model: "fable", effort: null }, { role: "author", kind: "gate", cost: "M", model: "opus", effort: "low" }, { role: "code-reviewer", model: "inherit", effort: null }]), []);
  assert.deepEqual(planProblems({}), [`"agents.plan" must be a list of rows { role, kind?, cost?, model, effort }`]);
  const problems = planProblems([
    null,
    "author",
    { role: "author", model: "fable", effort: null },
    { role: "writer", model: "opus", effort: null },
    { role: "author", kind: "tests", model: "opus", effort: null },
    { role: "author", cost: "XL", model: "opus", effort: null },
    { role: "author", cost: "S", model: "gpt", effort: null },
    { role: "author", cost: "M", model: "opus", effort: "huge" },
    { role: "author", cost: "L", model: "opus" },
    { role: "scout", model: "haiku", effort: null, why: "x" },
    { role: "scout", model: "sonnet", effort: "low" },
    { role: "author", kind: "docs", model: "inherit", effort: null },
  ]);
  assert.deepEqual(problems, [
    `"agents.plan"[0] must be an object { role, kind?, cost?, model, effort }`,
    `"agents.plan"[1] must be an object { role, kind?, cost?, model, effort }`,
    `"agents.plan"[2]: an author never runs on Fable; give it "session" or another alias`,
    `"agents.plan"[3].role must be one of "author", "code-reviewer", "security-reviewer", "data-reviewer", "scout", "summarizer", "first-reader", got "writer"`,
    `"agents.plan"[4].kind must be one of "code", "gate", "security", "method-text", "docs", "audit", "measurement", got "tests"`,
    `"agents.plan"[5].cost must be one of "S", "M", "L", got "XL"`,
    `"agents.plan"[6].model must be one of "session", "inherit", "opus", "sonnet", "haiku", "fable", got "gpt"`,
    `"agents.plan"[7].effort must be one of "low", "medium", "high", "xhigh", "max" or null, got "huge"`,
    `"agents.plan"[8].effort must be one of "low", "medium", "high", "xhigh", "max" or null, got undefined`,
    `"agents.plan"[9]: unknown key "why"`,
    `"agents.plan"[10] names the same role, kind and cost as "agents.plan"[9]`,
    `"agents.plan"[11]: an author never runs on "inherit": with no model on the call it runs on the session's, Fable under a Fable session; give it "session" or an alias`,
  ]);
});

test("agent plan config: agents.plan loads its rows, and refuses a bad one with the config's other problems", () => {
  assert.deepEqual(load([]).agents.plan, []);
  const rows = [{ role: "code-reviewer", model: "inherit", effort: "high" }];
  assert.deepEqual(load(rows).agents.plan, rows);
  assert.throws(() => load({ role: "author" }), (/** @type {ConfigError} */ e) => e instanceof ConfigError && e.problems.includes(`"agents.plan" must be array, got object`));
  assert.throws(
    () => configFrom(JSON.stringify({ language: "xx", agents: { plan: [{ role: "author", model: "fable", effort: null }], other: 1 } }), { cwd: "/nowhere", configPath: "c.json" }),
    (/** @type {ConfigError} */ e) =>
      e instanceof ConfigError &&
      e.problems.includes(`unknown key "agents.other"`) &&
      e.problems.includes(`"language" must be "en" or "tr"`) &&
      e.problems.includes(`"agents.plan"[0]: an author never runs on Fable; give it "session" or another alias`),
  );
});

test("agent plan: the command prints each role's model, effort and row, from the project's rows first", () => {
  const plain = repo({});
  const a = plain.run(["--kind", "code", "--cost", "M"]);
  assert.equal(a.code, 0, a.stderr);
  const lines = a.stdout.trim().split("\n");
  assert.equal(lines[0], "Agent plan for a code task, cost M: the model and effort to pass on each Agent call.");
  assert.deepEqual(lines.slice(1, 8), [
    "author · model session · effort not set · shipped row: author",
    "code-reviewer · model inherit · effort not set · shipped row: code-reviewer",
    "security-reviewer · model inherit · effort not set · shipped row: security-reviewer",
    "data-reviewer · model inherit · effort not set · shipped row: data-reviewer",
    "scout · model haiku · effort not set · shipped row: scout",
    "summarizer · model haiku · effort not set · shipped row: summarizer",
    "first-reader · model haiku · effort not set · shipped row: first-reader",
  ]);
  assert.match(lines[8], /^model: session = the session's model.*an author never runs on Fable/);
  assert.equal(lines.length, 9);
  const docs = plain.run(["--kind", "docs"]);
  assert.match(docs.stdout, /cost not given/);
  assert.match(docs.stdout, /^author · model sonnet · effort not set · shipped row: author · docs$/m);

  const own = repo({ agents: { plan: [{ role: "author", kind: "code", cost: "L", model: "opus", effort: "max" }, { role: "code-reviewer", model: "inherit", effort: "high" }] } });
  const b = own.run(["--kind", "code", "--cost", "L", "--json"]);
  assert.equal(b.code, 0, b.stderr);
  const j = JSON.parse(b.stdout);
  assert.equal(j.kind, "code");
  assert.equal(j.cost, "L");
  assert.deepEqual(j.roles.map((/** @type {any} */ r) => r.role), ROLES);
  assert.deepEqual(j.roles[0], { role: "author", model: "opus", effort: "max", from: "config", row: { role: "author", kind: "code", cost: "L", model: "opus", effort: "max" } });
  assert.deepEqual(j.roles[1], { role: "code-reviewer", model: "inherit", effort: "high", from: "config", row: { role: "code-reviewer", model: "inherit", effort: "high" } });
  assert.equal(j.roles[2].from, "default");
  const c = own.run(["--kind", "code", "--cost", "M"]);
  assert.match(c.stdout, /^author · model session · effort not set · shipped row: author$/m);
  assert.match(c.stdout, /^code-reviewer · model inherit · effort high · agents\.plan row: code-reviewer$/m);
});

test("agent plan: the command refuses a missing or unknown kind or cost, and a config whose plan is malformed", () => {
  const { run } = repo({});
  for (const args of [[], ["--kind", "tests"], ["--kind", "code", "--cost", "m"], ["--kind", "code", "--cost", "XL"], ["--kind", "code", "extra"]]) {
    const r = run(args);
    assert.equal(r.code, 2, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
    assert.equal(r.stdout, "", args.join(" "));
  }
  const bad = repo({ agents: { plan: [{ role: "author", model: "fable", effort: null }] } }).run(["--kind", "code"]);
  assert.notEqual(bad.code, 0);
  assert.match(bad.stderr, /an author never runs on Fable/);
  assert.equal(bad.stdout, "");
});
