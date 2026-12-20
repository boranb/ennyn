import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { git } from "../plugin/core/git.mjs";
import { changedTests, fixProof, isTestFile, judge, readRun } from "../plugin/metrics/fix-proof.mjs";
import { EVENTS, VERDICTS, classify } from "../plugin/metrics/fix-proof-events.mjs";
import fixProofReporter from "../plugin/metrics/fix-proof-reporter.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "plugin", "scripts", "ennyn.mjs");
const ID = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"];

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "en-fix-proof-"));
  git(["init", "-q", "-b", "main"], { cwd: dir });
  /** @param {Record<string, string | null>} files null: removed */
  const commit = (files) => {
    for (const [p, text] of Object.entries(files)) {
      if (text === null) git(["rm", "-q", "--", p], { cwd: dir });
      else {
        mkdirSync(dirname(join(dir, p)), { recursive: true });
        writeFileSync(join(dir, p), text);
        git(["add", "--", p], { cwd: dir });
      }
    }
    git([...ID, "commit", "-q", "-m", "chore: x"], { cwd: dir });
    return git(["rev-parse", "HEAD"], { cwd: dir });
  };
  return { dir, commit };
}

const T = 'import { test } from "node:test";\nimport assert from "node:assert/strict";\n';
/** The worktrees git lists for `dir`, the main one included. @param {string} dir */
const worktrees = (dir) => git(["worktree", "list", "--porcelain"], { cwd: dir }).split("\n").filter((l) => l.startsWith("worktree ")).length;
const room = () => mkdtempSync(join(tmpdir(), "en-fix-proof-tmp-"));
/** Whether a process is gone, waited for up to 5 s. @param {number} pid */
async function goneSoon(pid) {
  const gone = () => {
    try {
      process.kill(pid, 0);
      return false;
    } catch (e) {
      return /** @type {NodeJS.ErrnoException} */ (e).code === "ESRCH";
    }
  };
  for (let i = 0; i < 50 && !gone(); i++) await new Promise((done) => setTimeout(done, 100));
  return gone();
}
/** A base whose lib lacks setup() and feature(), and a fix that adds them and the test file `body`. @param {string} body */
function lacking(body) {
  const r = repo();
  const base = r.commit({ "lib.mjs": "export const x = 0;\n" });
  r.commit({ "lib.mjs": "export const x = 0;\nexport const setup = () => 1;\nexport const feature = () => 1;\n", "test/p.test.mjs": body });
  return { ...r, base };
}
// The fixture's own place, spelt apart so this file names no place of this repository (test/guards.mjs NOT_GATES).
const HERE = ["import", "meta", "url"].join(".");
const L = `${T}import { describe, before } from "node:test";\nimport * as lib from "../lib.mjs";\n`;

/** A base with a bug in add, and a fix that mends it with tests of each kind. */
function fixed() {
  const r = repo();
  const base = r.commit({
    "lib.mjs": "export const add = (a, b) => a - b;\nexport const one = () => 1;\n",
    "test/helper.mjs": "export const h = 1;\n",
    "test/one.test.mjs": `${T}import { one } from "../lib.mjs";\ntest("one", () => assert.equal(one(), 1));\n`,
    "test/gone.test.mjs": `${T}test("gone", () => {});\n`,
  });
  r.commit({
    "lib.mjs": "export const add = (a, b) => a + b;\nexport const one = () => 1;\nexport const two = () => 2;\n",
    "test/add.test.mjs": `${T}import { add } from "../lib.mjs";\ntest("add", () => assert.equal(add(1, 2), 3));\n`,
    "test/one.test.mjs": `${T}import { one } from "../lib.mjs";\ntest("one", () => assert.equal(one(), 1));\ntest("one again", () => assert.equal(one(), 1));\n`,
    "test/two.test.mjs": `${T}import { two } from "../lib.mjs";\ntest("two", () => assert.equal(two(), 2));\n`,
    "test/red.test.mjs": `${T}test("red", () => assert.equal(1, 2));\n`,
    "test/helper.mjs": "export const h = 2;\n",
    "src/test-runs.mjs": "export const x = 1;\n",
    "test/gone.test.mjs": null,
  });
  return { ...r, base };
}

test("fix-proof: a test that fails at the base and passes on the fix is proven, one that passes at both weak, the rest inconclusive", async () => {
  const r = fixed();
  const tmp = room();
  const res = await fixProof({ cwd: r.dir, base: r.base, tmp });
  assert.equal(res.baseError, null);
  assert.equal(res.runner, "plain");
  assert.deepEqual(res.files, [
    { file: "test/add.test.mjs", verdict: "proven", reason: "provenRun" },
    { file: "test/one.test.mjs", verdict: "weak", reason: "passesAtBase" },
    { file: "test/red.test.mjs", verdict: "inconclusive", reason: "fixFails" },
    // two() is not at the base: the file does not load there, which proves nothing.
    { file: "test/two.test.mjs", verdict: "inconclusive", reason: "base:noTest" },
  ]);
  // Both temporary worktrees are gone, registration and folder.
  assert.equal(worktrees(r.dir), 1);
  assert.deepEqual(readdirSync(tmp), []);
});

test("fix-proof: the changed test files are those added or changed by name, never a helper, a production file or a deleted one", () => {
  const r = fixed();
  assert.deepEqual(changedTests(r.dir, r.base), ["test/add.test.mjs", "test/one.test.mjs", "test/red.test.mjs", "test/two.test.mjs"]);
  for (const f of ["a.test.js", "x/b-test.cjs", "c_test.mjs", "test/d.test.mjs"]) assert.ok(isTestFile(f), f);
  for (const f of ["test/helper.mjs", "plugin/checks/test-runs.mjs", "test.mjs", "test-a.mjs", ".test.mjs", "a.test.ts", "a.test.mjs.orig"]) assert.ok(!isTestFile(f), f);
});

test("fix-proof: the verdict rule: only a base run that failed and a fix run that passed is proven", () => {
  const pass = { outcome: /** @type {const} */ ("pass"), why: "" };
  const fail = { outcome: /** @type {const} */ ("fail"), why: "" };
  const unrun = (/** @type {string} */ why) => ({ outcome: /** @type {const} */ ("unrun"), why });
  assert.deepEqual(judge(fail, pass), { verdict: "proven", reason: "provenRun" });
  assert.deepEqual(judge(pass, pass), { verdict: "weak", reason: "passesAtBase" });
  // The table gives each pair's verdict, an unrun side's cause as its reason: no unrun side is ever weak or proven.
  for (const [b, x] of [[unrun("a"), pass], [pass, unrun("b")], [unrun("a"), unrun("b")], [fail, unrun("b")], [pass, fail]]) assert.equal(judge(b, x).verdict, "inconclusive", `${b.outcome} ${x.outcome}`);
  assert.deepEqual(judge(unrun("noTest"), pass), { verdict: "inconclusive", reason: "base:noTest" });
  assert.deepEqual(judge(unrun("timeout"), pass), { verdict: "inconclusive", reason: "base:timeout" });
  assert.deepEqual(judge(fail, fail), { verdict: "inconclusive", reason: "fixFails" });
  assert.deepEqual(judge(fail, unrun("noTest")), { verdict: "inconclusive", reason: "fix:noTest" });
  assert.deepEqual(judge(pass, unrun("exitOutside")), { verdict: "inconclusive", reason: "fix:exitOutside" });
  assert.deepEqual(judge(unrun("a"), unrun("b")), { verdict: "inconclusive", reason: "fix:b" });
});

test("fix-proof: a run is read from the reporter's lines: the file's own entry is no test, a test's time limit and an exit outside a test are unrun", () => {
  const line = (/** @type {object} */ e) => `${JSON.stringify({ nesting: 0, failureType: null, ...e })}\n`;
  const ok = { exit: 0, timedOut: false };
  const red = { exit: 1, timedOut: false };
  const f = "test/a.test.mjs";
  assert.deepEqual(readRun(red, line({ type: "fail", name: f, failureType: "testCodeFailure" }), f), { outcome: "unrun", why: "noTest" });
  assert.deepEqual(readRun(red, "", f), { outcome: "unrun", why: "noTest" });
  assert.deepEqual(readRun(red, line({ type: "fail", name: "t", failureType: "testCodeFailure" }), f), { outcome: "fail", why: "" });
  assert.deepEqual(readRun(ok, line({ type: "pass", name: "t" }), f), { outcome: "pass", why: "" });
  assert.deepEqual(readRun(red, line({ type: "pass", name: "t" }), f), { outcome: "unrun", why: "exitOutside" });
  assert.deepEqual(readRun(red, line({ type: "fail", name: "t", failureType: "testTimeoutFailure" }), f), { outcome: "unrun", why: "testTimeout" });
  assert.deepEqual(readRun({ exit: null, timedOut: true }, line({ type: "pass", name: "t" }), f), { outcome: "unrun", why: "timeout" });
  assert.deepEqual(readRun({ exit: null, timedOut: false, error: "spawn ENOENT" }, "", f), { outcome: "unrun", why: "noStart" });
  // An older runner wraps each file in an entry of its own, the tests one level down.
  assert.deepEqual(readRun(ok, line({ type: "pass", name: "t", nesting: 1 }) + line({ type: "pass", name: f }), f), { outcome: "pass", why: "" });
  assert.deepEqual(readRun(red, line({ type: "fail", name: "t", nesting: 1, failureType: "testCodeFailure" }) + line({ type: "fail", name: f, failureType: "subtestsFailed" }), f), { outcome: "fail", why: "" });
});

test("fix-proof: a run past its time limit is stopped with the processes it started, inconclusive, and the worktrees go", async () => {
  const r = repo();
  const base = r.commit({ "lib.mjs": "export const x = 1;\n" });
  // It never finishes loading, so the runner's own per-test limit never applies: only the run's limit stops it. The
  // file runs in a child of the runner's own process, whose id it writes down.
  r.commit({ "test/slow.test.mjs": `${T}import { writeFileSync } from "node:fs";\nwriteFileSync(process.env.EN_FIX_PROOF_PID, String(process.pid));\nawait new Promise((done) => setTimeout(done, 120_000));\ntest("slow", () => {});\n` });
  const tmp = room();
  const pidFile = join(room(), "pid");
  const res = await fixProof({ cwd: r.dir, base, tmp, limitMs: 3000, env: { ...process.env, EN_FIX_PROOF_PID: pidFile } });
  assert.deepEqual(res.files, [{ file: "test/slow.test.mjs", verdict: "inconclusive", reason: "fix:timeout" }]);
  const pid = Number(readFileSync(pidFile, "utf8"));
  const gone = () => {
    try {
      process.kill(pid, 0);
      return false;
    } catch (e) {
      return /** @type {NodeJS.ErrnoException} */ (e).code === "ESRCH";
    }
  };
  for (let i = 0; i < 50 && !gone(); i++) await new Promise((done) => setTimeout(done, 100));
  assert.ok(gone(), `the test file's process ${pid} still runs`);
  assert.equal(worktrees(r.dir), 1);
  assert.deepEqual(readdirSync(tmp), []);
});

test("fix-proof: a run that throws takes the worktrees with it", async () => {
  const r = fixed();
  const tmp = room();
  await assert.rejects(
    fixProof({
      cwd: r.dir,
      base: r.base,
      tmp,
      run: () => {
        throw new Error("stand-in fault");
      },
    }),
    /stand-in fault/,
  );
  assert.equal(worktrees(r.dir), 1);
  assert.deepEqual(readdirSync(tmp), []);
});

test("fix-proof: a base that is no commit here, or past a shallow clone's history, is inconclusive for every file, and nothing is checked out", async () => {
  const r = fixed();
  const tmp = room();
  const unknown = await fixProof({ cwd: r.dir, base: "no-such-rev", tests: ["test/add.test.mjs"], tmp });
  assert.equal(unknown.baseError, "unknown");
  assert.deepEqual(unknown.files, [{ file: "test/add.test.mjs", verdict: "inconclusive", reason: "base:unknown" }]);
  // A name read as an option is no commit either.
  assert.equal((await fixProof({ cwd: r.dir, base: "--all", tmp })).baseError, "unknown");
  assert.deepEqual((await fixProof({ cwd: r.dir, base: "no-such-rev", tmp })).files, []);
  const shallow = mkdtempSync(join(tmpdir(), "en-fix-proof-shallow-"));
  git(["clone", "-q", "--depth", "1", `file://${r.dir}`, shallow], { cwd: tmp });
  const cut = await fixProof({ cwd: shallow, base: r.base, tmp });
  assert.equal(cut.baseError, "shallow");
  assert.equal(worktrees(r.dir), 1);
  assert.deepEqual(readdirSync(tmp), []);
  rmSync(shallow, { recursive: true, force: true });
});

test("fix-proof: files named with --tests: outside the repository, not JavaScript or not in HEAD are inconclusive, said", async () => {
  const r = fixed();
  const res = await fixProof({ cwd: r.dir, base: r.base, tests: ["../x.test.mjs", "notes.md", "test/none.test.mjs", "test/add.test.mjs", "test/add.test.mjs"], tmp: room() });
  assert.deepEqual(res.files, [
    { file: "../x.test.mjs", verdict: "inconclusive", reason: "outside" },
    { file: "notes.md", verdict: "inconclusive", reason: "notJs" },
    { file: "test/none.test.mjs", verdict: "inconclusive", reason: "notInHead" },
    { file: "test/add.test.mjs", verdict: "proven", reason: "provenRun" },
  ]);
});

test("fix-proof: a hook or a suite body that fails at the base, with no test body failing, is inconclusive, never proven", async () => {
  const tmp = room();
  const hook = lacking(`${L}before(() => lib.setup());\ntest("a", () => assert.equal(1, 1));\ntest("b", () => assert.equal(1, 1));\n`);
  assert.deepEqual((await fixProof({ cwd: hook.dir, base: hook.base, tmp })).files, [{ file: "test/p.test.mjs", verdict: "inconclusive", reason: "base:hookOrSuite" }]);
  const suite = lacking(`${L}describe("s", () => {\n  const v = lib.setup();\n  test("a", () => assert.equal(v, 1));\n});\ntest("other", () => {});\n`);
  assert.deepEqual((await fixProof({ cwd: suite.dir, base: suite.base, tmp })).files, [{ file: "test/p.test.mjs", verdict: "inconclusive", reason: "base:hookOrSuite" }]);
  const line = (/** @type {object} */ e) => `${JSON.stringify({ nesting: 0, kind: "test", todo: false, skip: false, failureType: null, ...e })}\n`;
  const f = "test/p.test.mjs";
  const red = { exit: 1, timedOut: false };
  // A parent failing through its subtest: the subtest's own failure counts.
  assert.deepEqual(readRun(red, line({ type: "fail", name: "child", nesting: 1, failureType: "testCodeFailure" }) + line({ type: "fail", name: "parent", failureType: "subtestsFailed" }), f), { outcome: "fail", why: "" });
  assert.deepEqual(readRun(red, line({ type: "fail", name: "in", nesting: 1, failureType: "testCodeFailure" }) + line({ type: "fail", name: "s", kind: "suite", failureType: "subtestsFailed" }), f), { outcome: "fail", why: "" });
  assert.deepEqual(readRun(red, line({ type: "fail", name: "a", failureType: "hookFailed" }), f), { outcome: "unrun", why: "hookOrSuite" });
  assert.deepEqual(readRun(red, line({ type: "fail", name: "a", failureType: "cancelledByParent" }), f), { outcome: "unrun", why: "hookOrSuite" });
  assert.deepEqual(readRun({ exit: 0, timedOut: false }, line({ type: "fail", name: "s", kind: "suite", failureType: "testCodeFailure" }) + line({ type: "pass", name: "t" }), f), { outcome: "unrun", why: "hookOrSuite" });
});

test("fix-proof: a todo test that fails fails nothing, as the runner counts it", async () => {
  const tmp = room();
  const atBase = lacking(`${L}test("todo", { todo: true }, () => assert.equal(lib.feature?.(), 1));\ntest("ok", () => {});\n`);
  assert.deepEqual((await fixProof({ cwd: atBase.dir, base: atBase.base, tmp })).files, [{ file: "test/p.test.mjs", verdict: "weak", reason: "passesAtBase" }]);
  const both = lacking(`${L}test("todo", { todo: "later" }, () => assert.equal(2, 1));\ntest("ok", () => assert.equal(lib.feature?.(), 1));\n`);
  assert.deepEqual((await fixProof({ cwd: both.dir, base: both.base, tmp })).files, [{ file: "test/p.test.mjs", verdict: "proven", reason: "provenRun" }]);
});

test("fix-proof: a fixture or helper the fix changed is put in at the base too, so a fix of the test side alone is not proven", async () => {
  const r = repo();
  const base = r.commit({
    "lib.mjs": "export const add = (a, b) => a + b;\n",
    "test/fixtures/case.json": '{"a":1,"b":2,"sum":4}\n',
    "test/old.json": "{}\n",
  });
  r.commit({
    "test/fixtures/case.json": '{"a":1,"b":2,"sum":3}\n',
    "test/old.json": null,
    "test/add.test.mjs": `${T}import { existsSync, readFileSync } from "node:fs";\nimport { add } from "../lib.mjs";\nconst c = JSON.parse(readFileSync(new URL("./fixtures/case.json", ${HERE}), "utf8"));\ntest("add", () => assert.equal(add(c.a, c.b), c.sum));\ntest("old gone", () => assert.ok(!existsSync(new URL("./old.json", ${HERE}))));\n`,
  });
  const res = await fixProof({ cwd: r.dir, base, tmp: room() });
  assert.deepEqual(res.files, [{ file: "test/add.test.mjs", verdict: "weak", reason: "passesAtBase" }]);
  assert.deepEqual(res.support, ["test/fixtures/case.json", "test/old.json"]);
  const cli = spawnSync(process.execPath, [CLI, "fix-proof", "--base", base], { cwd: r.dir, encoding: "utf8" });
  assert.match(cli.stdout, /^put in at the base with the tests, as HEAD holds them \(2, .*\): test\/fixtures\/case\.json, test\/old\.json$/m);
});

for (const sig of /** @type {const} */ (["SIGTERM", "SIGINT"])) {
  test(`fix-proof: ${sig} to the command stops the running test's processes and removes the worktrees and the temporary folder`, async () => {
    const r = repo();
    const base = r.commit({ "lib.mjs": "export const x = 0;\n" });
    const pidFile = join(room(), "pid");
    r.commit({ "test/slow.test.mjs": `${T}import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nawait new Promise((done) => setTimeout(done, 60_000));\ntest("slow", () => {});\n` });
    const tmp = room();
    const cli = spawn(process.execPath, [CLI, "fix-proof", "--base", base], { cwd: r.dir, env: { ...process.env, TMPDIR: tmp }, stdio: "ignore" });
    for (let i = 0; i < 300 && !existsSync(pidFile); i++) await new Promise((done) => setTimeout(done, 100));
    const pid = Number(readFileSync(pidFile, "utf8"));
    const ended = new Promise((done) => cli.on("exit", (code, signal) => done(signal)));
    cli.kill(sig);
    assert.equal(await ended, sig);
    assert.ok(await goneSoon(pid), `the test process ${pid} still runs`);
    assert.equal(worktrees(r.dir), 1);
    assert.deepEqual(readdirSync(tmp), []);
  });
}

test("fix-proof: the CLI says each file and a summary, --json the same, and exits 0 whatever the verdicts", () => {
  const r = fixed();
  const cli = (/** @type {string[]} */ ...args) => spawnSync(process.execPath, [CLI, "fix-proof", ...args], { cwd: r.dir, encoding: "utf8" });
  const text = cli("--base", r.base);
  assert.equal(text.status, 0, text.stderr);
  const lines = text.stdout.trim().split("\n");
  // Before the summary: the helper the fix changed, and the test file it deleted, put in at the base.
  const [support] = lines.splice(4, 1);
  assert.match(support, /^put in at the base with the tests, as HEAD holds them \(2, .*\): test\/gone\.test\.mjs, test\/helper\.mjs$/);
  assert.equal(lines.length, 5);
  assert.match(lines[0], /^proven test\/add\.test\.mjs: fails at the base and passes on the fix$/);
  assert.match(lines[1], /^weak test\/one\.test\.mjs: passes at the base too/);
  assert.match(lines[2], /^inconclusive test\/red\.test\.mjs: fails on the fix itself$/);
  assert.match(lines[3], /^inconclusive test\/two\.test\.mjs: the run at the base: no test ran/);
  assert.match(lines[4], /^fix-proof: 4 test files against .*: 1 proven, 1 weak, 2 inconclusive .*runner: node --test \(/);
  const json = cli("--base", r.base, "--json");
  assert.equal(json.status, 0, json.stderr);
  const parsed = JSON.parse(json.stdout);
  assert.deepEqual(parsed.counts, { proven: 1, weak: 1, inconclusive: 2 });
  assert.deepEqual(parsed.files.map((/** @type {{ verdict: string }} */ f) => f.verdict), ["proven", "weak", "inconclusive", "inconclusive"]);
  const unknown = cli("--base", "no-such-rev");
  assert.equal(unknown.status, 0, unknown.stderr);
  assert.match(unknown.stdout, /^the base: no-such-rev is no commit in this repository; every file is inconclusive\nfix-proof: the test files changed since no-such-rev cannot be listed/);
  assert.equal(cli().status, 2);
  assert.equal(cli("--base", r.base, "--tests").status, 2);
  assert.equal(cli("--base", r.base, "test/add.test.mjs").status, 2);
  assert.equal(worktrees(r.dir), 1);
});

test("fix-proof: a run in which every test is skipped or todo ran nothing: inconclusive on either side, never weak", async () => {
  const tmp = room();
  const skipped = lacking(`${L}test("a", { skip: true }, () => lib.feature());\ntest("b", { todo: "later" }, () => lib.feature());\n`);
  assert.deepEqual((await fixProof({ cwd: skipped.dir, base: skipped.base, tmp })).files, [{ file: "test/p.test.mjs", verdict: "inconclusive", reason: "fix:allSkipped" }]);
  // A test that ran beside them still decides: the todo one at the base fails nothing.
  const some = lacking(`${L}test("a", { skip: true }, () => {});\ntest("ok", () => assert.equal(lib.feature?.(), 1));\n`);
  assert.deepEqual((await fixProof({ cwd: some.dir, base: some.base, tmp })).files, [{ file: "test/p.test.mjs", verdict: "proven", reason: "provenRun" }]);
  const line = (/** @type {object} */ e) => `${JSON.stringify({ nesting: 0, kind: "test", todo: false, skip: false, failureType: null, ...e })}\n`;
  const ok = { exit: 0, timedOut: false };
  const red = { exit: 1, timedOut: false };
  const f = "test/p.test.mjs";
  assert.deepEqual(readRun(ok, line({ type: "pass", name: "a", skip: true }) + line({ type: "pass", name: "b", todo: true }), f), { outcome: "unrun", why: "allSkipped" });
  assert.deepEqual(readRun(red, line({ type: "fail", name: "a", todo: true, failureType: "testCodeFailure" }), f), { outcome: "unrun", why: "allSkipped" });
  // A file's own failure outside any test, with nothing but skipped tests before it, proves nothing either.
  assert.deepEqual(readRun(red, line({ type: "pass", name: "a", skip: true }) + line({ type: "fail", name: f, failureType: "testCodeFailure" }), f), { outcome: "unrun", why: "allSkipped" });
  assert.deepEqual(judge({ outcome: "pass", why: "" }, { outcome: "unrun", why: "allSkipped" }), { verdict: "inconclusive", reason: "fix:allSkipped" });
  const cli = spawnSync(process.execPath, [CLI, "fix-proof", "--base", skipped.base], { cwd: skipped.dir, encoding: "utf8" });
  assert.match(cli.stdout, /^inconclusive test\/p\.test\.mjs: the run on the fix: every test was skipped or marked todo$/m);
});

test("fix-proof: a subtest a hook stopped at the base is no failure that proves anything: inconclusive", async () => {
  const tmp = room();
  const nested = lacking(`${L}import { beforeEach } from "node:test";\ndescribe("s", () => {\n  beforeEach(() => lib.setup());\n  test("a", () => assert.equal(1, 1));\n});\ntest("other", () => assert.equal(1, 1));\n`);
  assert.deepEqual((await fixProof({ cwd: nested.dir, base: nested.base, tmp })).files, [{ file: "test/p.test.mjs", verdict: "inconclusive", reason: "base:hookOrSuite" }]);
  const line = (/** @type {object} */ e) => `${JSON.stringify({ nesting: 0, kind: "test", todo: false, skip: false, failureType: null, ...e })}\n`;
  const f = "test/p.test.mjs";
  const red = { exit: 1, timedOut: false };
  // The stopped subtest, its parent that failed through it, and a sibling test that passed.
  const stopped = line({ type: "fail", name: "child", nesting: 1, failureType: "hookFailed" }) + line({ type: "fail", name: "parent", failureType: "subtestsFailed" }) + line({ type: "pass", name: "sibling" });
  assert.deepEqual(readRun(red, stopped, f), { outcome: "unrun", why: "hookOrSuite" });
  assert.deepEqual(readRun(red, stopped.replace("hookFailed", "cancelledByParent"), f), { outcome: "unrun", why: "hookOrSuite" });
  // Alone, a parent that failed through its subtests is no test that ran, and not a stop of its own.
  assert.deepEqual(readRun(red, line({ type: "fail", name: "parent", failureType: "subtestsFailed" }), f), { outcome: "unrun", why: "noTest" });
});

test("fix-proof: the events table and the verdict table are frozen, and the reporter and readRun read the same classes", async () => {
  assert.ok(Object.isFrozen(EVENTS) && Object.isFrozen(VERDICTS) && Object.isFrozen(VERDICTS.pass) && Object.isFrozen(VERDICTS.pass.fail));
  const e = (/** @type {object} */ o) => ({ type: "fail", kind: "test", todo: false, skip: false, failureType: null, ...o });
  const cases = /** @type {[object, string][]} */ ([
    [e({ type: "pass" }), "passed"],
    [e({ type: "pass", skip: true }), "skipped"],
    [e({ type: "pass", todo: true }), "skipped"],
    [e({ type: "pass", kind: "suite" }), "container"],
    [e({ failureType: "testCodeFailure" }), "failed"],
    [e({ failureType: "testCodeFailure", todo: true }), "skipped"],
    [e({ failureType: "testTimeoutFailure" }), "timedOut"],
    [e({ failureType: "hookFailed" }), "stopped"],
    [e({ failureType: "hookFailed", todo: true }), "stopped"],
    [e({ failureType: "cancelledByParent" }), "stopped"],
    [e({ kind: "suite", failureType: "testCodeFailure" }), "stopped"],
    [e({ kind: "suite", failureType: "subtestsFailed" }), "container"],
    [e({ failureType: "subtestsFailed" }), "container"],
  ]);
  for (const [ev, cls] of cases) assert.equal(classify(/** @type {never} */ (ev)), cls, JSON.stringify(ev));
  // The reporter writes down what its class says and nothing else.
  const data = (/** @type {string} */ name, /** @type {object} */ more = {}) => ({ name, nesting: 1, details: { type: "test" }, ...more });
  const events = [
    { type: "test:pass", data: data("ran") },
    { type: "test:pass", data: data("s", { details: { type: "suite" } }) },
    { type: "test:pass", data: data("later", { skip: "why" }) },
    { type: "test:fail", data: data("parent", { details: { type: "test", error: { failureType: "subtestsFailed" } } }) },
    { type: "test:fail", data: data("hooked", { details: { type: "test", error: { failureType: "hookFailed" } } }) },
    { type: "test:start", data: data("x") },
  ];
  const written = [];
  for await (const l of fixProofReporter((async function* () { yield* events; })())) written.push(JSON.parse(l).name);
  assert.deepEqual(written, ["ran", "later", "hooked"]);
});

/** A repository for the base's own links: `commit` stages everything, a removed link too; `outside` is the escape target, in its own temporary folder. */
function linked() {
  const r = repo();
  const outside = mkdtempSync(join(tmpdir(), "en-fix-proof-outside-"));
  const commit = (/** @type {Record<string, string>} */ files) => {
    for (const [p, text] of Object.entries(files)) {
      mkdirSync(dirname(join(r.dir, p)), { recursive: true });
      writeFileSync(join(r.dir, p), text);
    }
    git(["add", "-A"], { cwd: r.dir });
    git([...ID, "commit", "-q", "-m", "chore: x"], { cwd: r.dir });
    return git(["rev-parse", "HEAD"], { cwd: r.dir });
  };
  const link = (/** @type {string} */ to, /** @type {string} */ at) => {
    mkdirSync(dirname(join(r.dir, at)), { recursive: true });
    symlinkSync(to, join(r.dir, at));
  };
  return { dir: r.dir, outside, commit, link };
}

test("fix-proof: a link the base tracks at a test's folder is refused: nothing outside the base worktree is made", async () => {
  const r = linked();
  r.link(r.outside, "test");
  const base = r.commit({ "lib.mjs": "export const x = 1;\n" });
  unlinkSync(join(r.dir, "test"));
  r.commit({ "test/p.test.mjs": `${T}test("p", () => {});\n`, "test/fixtures/data.json": "{}\n" });
  const res = await fixProof({ cwd: r.dir, base, tmp: room() });
  assert.deepEqual(res.files, [{ file: "test/p.test.mjs", verdict: "inconclusive", reason: "base:link" }]);
  assert.deepEqual(res.support, []);
  assert.deepEqual(readdirSync(r.outside), []);
  assert.equal(worktrees(r.dir), 1);
  // A link the base tracks at the folder of a support file alone: the base is not HEAD's test side, so the test elsewhere is not judged.
  const s = linked();
  s.link(s.outside, "test");
  const sbase = s.commit({ "lib.mjs": "export const x = 1;\n" });
  unlinkSync(join(s.dir, "test"));
  s.commit({ "src/q.test.mjs": `${T}test("q", () => {});\n`, "test/data.json": "{}\n" });
  const sres = await fixProof({ cwd: s.dir, base: sbase, tmp: room() });
  assert.deepEqual(sres.files, [{ file: "src/q.test.mjs", verdict: "inconclusive", reason: "base:link" }]);
  assert.deepEqual(sres.support, []);
  assert.deepEqual(readdirSync(s.outside), []);
});

test("fix-proof: a link the base tracks at a test's own path is unlinked, never written through", async () => {
  const r = linked();
  const victim = join(r.outside, "victim.txt");
  writeFileSync(victim, "ORIGINAL\n");
  r.link(victim, "test/p.test.mjs");
  const base = r.commit({ "lib.mjs": "export const x = 1;\n" });
  unlinkSync(join(r.dir, "test", "p.test.mjs"));
  r.commit({ "test/p.test.mjs": `${T}test("p", () => {});\n` });
  const res = await fixProof({ cwd: r.dir, base, tmp: room() });
  assert.equal(readFileSync(victim, "utf8"), "ORIGINAL\n");
  assert.deepEqual(res.files, [{ file: "test/p.test.mjs", verdict: "weak", reason: "passesAtBase" }]);
  // The support file's leaf too.
  const s = linked();
  const victim2 = join(s.outside, "victim.txt");
  writeFileSync(victim2, "ORIGINAL\n");
  s.link(victim2, "test/helper.mjs");
  const sbase = s.commit({ "lib.mjs": "export const x = 1;\n" });
  unlinkSync(join(s.dir, "test", "helper.mjs"));
  s.commit({ "test/helper.mjs": "export const h = 2;\n", "test/p.test.mjs": `${T}test("p", () => {});\n` });
  const sres = await fixProof({ cwd: s.dir, base: sbase, tmp: room() });
  assert.equal(readFileSync(victim2, "utf8"), "ORIGINAL\n");
  assert.deepEqual(sres.support, ["test/helper.mjs"]);
  assert.ok(!lstatSync(victim2).isSymbolicLink());
});

test("fix-proof: a test whose type changed (a link turned into a file) is a changed test, not dropped", () => {
  const r = linked();
  const target = join(r.outside, "real.test.mjs");
  writeFileSync(target, `${T}test("p", () => {});\n`);
  r.link(target, "test/p.test.mjs");
  const base = r.commit({ "lib.mjs": "export const x = 1;\n" });
  unlinkSync(join(r.dir, "test", "p.test.mjs"));
  r.commit({ "test/p.test.mjs": `${T}test("p", () => assert.equal(1, 1));\n` });
  assert.match(git(["diff", "--no-renames", "--name-status", base, "HEAD"], { cwd: r.dir }), /^T\t/);
  assert.deepEqual(changedTests(r.dir, base), ["test/p.test.mjs"]);
});
