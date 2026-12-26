// `ennyn fix-proof`: each verdict on a real repository with real node --test runs, what it leaves behind, and its usage.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULTS } from "../plugin/core/config.mjs";
import { git } from "../plugin/core/git.mjs";
import { changedTests, fixProof, proofOf } from "../plugin/metrics/fix-proof.mjs";
import reporter from "../plugin/metrics/fix-proof-reporter.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "plugin", "scripts", "ennyn.mjs");
const TEST_RE = DEFAULTS.metrics.testRe;
const HEAD_LINES = 'import { test } from "node:test";\nimport assert from "node:assert/strict";\n';
const BROKEN = "export const add = (a, b) => a - b;\n";
const FIXED = "export const add = (a, b) => a + b;\nexport const sum = add;\n";

/** A repository of its own, with a temporary folder of its own for what the command makes. */
function project() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "en-proof-")));
  const dir = join(root, "repo");
  const tmp = join(root, "tmp");
  mkdirSync(dir);
  mkdirSync(tmp);
  git(["init", "-q", "-b", "main"], { cwd: dir });
  /** @param {Record<string, string>} files @returns {string} the commit */
  const commit = (files) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    git(["add", "-A"], { cwd: dir });
    git(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-q", "--no-verify", "-m", "change"], { cwd: dir });
    return git(["rev-parse", "HEAD"], { cwd: dir });
  };
  const env = { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp };
  /** @param {string[]} args @param {string} [from] */
  const run = (args, from = "") => {
    const r = spawnSync(process.execPath, [CLI, "fix-proof", ...args], { cwd: join(dir, from), env, encoding: "utf8" });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  /** Nothing of the command is left: no folder of its trees, no worktree registered, no change in the repository. */
  const clean = () => {
    assert.deepEqual(readdirSync(tmp).filter((f) => f.startsWith("ennyn-")), []);
    assert.equal(git(["worktree", "list", "--porcelain"], { cwd: dir }).match(/^worktree /gm)?.length, 1);
    assert.equal(git(["status", "--porcelain"], { cwd: dir }), "");
  };
  return { root, dir, tmp, env, commit, run, clean };
}

/** Whether a process ends within 5 s. @param {number} pid */
async function ends(pid) {
  for (let i = 0; i < 50; i++) {
    try {
      process.kill(pid, 0);
    } catch (e) {
      return /** @type {NodeJS.ErrnoException} */ (e).code === "ESRCH";
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

/** @param {string} body */
const adds = (body) => `import { add } from "../src/add.mjs";\n${HEAD_LINES}${body}\n`;

test("fix-proof: proven, weak and each inconclusive kind, one line a file and a summary; --json says the same; nothing is left", () => {
  const p = project();
  const base = p.commit({
    "src/add.mjs": BROKEN,
    "test/old.test.mjs": adds('test("old", () => assert.equal(add(0, 0), 0));'),
    "test/__fixtures__/want.json": "1",
    "test/helper.mjs": "export const want = 1;\n",
  });
  p.commit({
    "src/add.mjs": FIXED,
    "test/proven.test.mjs": adds('test("zero", () => assert.equal(add(0, 0), 0));\ntest("group", async (t) => { await t.test("adds", () => assert.equal(add(1, 2), 3)); });'),
    "test/weak.test.mjs": adds('test("zero", () => assert.equal(add(0, 0), 0));'),
    // The old fixture and helper under these tests would fail them at the base, with nothing of the fix read.
    "test/fixture.test.mjs": `import { readFileSync } from "node:fs";\nimport { want } from "./helper.mjs";\n${HEAD_LINES}test("wanted", () => assert.equal(Number(readFileSync("test/__fixtures__/want.json", "utf8")) + want, 4));\n`,
    "test/__fixtures__/want.json": "2",
    "test/helper.mjs": "export const want = 2;\n",
    "test/a [b] (c).test.mjs": adds('test("odd name", () => assert.equal(add(1, 2), 3));'),
    "test/load.test.mjs": `import { sum } from "../src/add.mjs";\n${HEAD_LINES}test("sum", () => assert.equal(sum(1, 2), 3));\n`,
    "test/none.test.mjs": "export {};\n",
    "test/skipped.test.mjs": adds('test("later", { skip: true }, () => assert.equal(add(1, 2), 3));\ntest("todo", { todo: true }, () => assert.equal(add(1, 2), 3));'),
    "test/red.test.mjs": adds('test("red", () => assert.equal(add(1, 2), 4));'),
    "test/hook.test.mjs": adds('import { before, describe, it } from "node:test";\ndescribe("s", () => { before(() => assert.equal(add(1, 2), 3)); it("x", () => {}); });'),
    "test/early.test.mjs": adds('test("a", () => {});\nif (add(1, 2) !== 3) process.exit(3);'),
  });
  const want = {
    "test/a [b] (c).test.mjs": ["proven", /1 of 1, the first: odd name$/],
    "test/early.test.mjs": ["inconclusive", /does not load, or ended before its tests did/],
    "test/fixture.test.mjs": ["weak", /passes at [0-9a-f]{12} too, tests: 1$/],
    "test/hook.test.mjs": ["inconclusive", /not by a test's own code: s > x \(cancelledByParent\)$/],
    "test/load.test.mjs": ["inconclusive", /does not load.*SyntaxError: .*'sum'/],
    "test/none.test.mjs": ["inconclusive", /^no test ran on the fix$/],
    "test/proven.test.mjs": ["proven", /tests: 1 of 3, the first: group > adds$/],
    "test/red.test.mjs": ["inconclusive", /^the fix does not pass it: red$/],
    "test/skipped.test.mjs": ["inconclusive", /^no test ran on the fix$/],
    "test/weak.test.mjs": ["weak", /tests: 1$/],
  };
  const json = p.run(["--base", base, "--json"]);
  assert.deepEqual([json.code, json.stderr], [0, ""]);
  const res = JSON.parse(json.stdout);
  assert.deepEqual(Object.fromEntries(res.files.map((/** @type {any} */ f) => [f.file, f.verdict])), Object.fromEntries(Object.entries(want).map(([f, [v]]) => [f, v])));
  for (const f of res.files) assert.match(f.reason, /** @type {any} */ (want)[f.file][1], f.file);
  assert.deepEqual(res.summary, { files: 10, proven: 2, weak: 2, inconclusive: 6 });
  assert.equal(res.base, base);
  assert.deepEqual(res.files.find((/** @type {any} */ f) => f.file === "test/proven.test.mjs").failedAtBase, ["group > adds"]);
  p.clean();
  const text = p.run(["--base", base]);
  assert.equal(text.code, 0);
  assert.deepEqual(text.stdout.trimEnd().split("\n"), [
    ...res.files.map((/** @type {any} */ f) => `${f.verdict}  ${f.file}: ${f.reason}`),
    `Fix proof against ${base.slice(0, 12)}, test files: 10, proven 2, weak 2, inconclusive 6 (unmeasured, not proven).`,
  ]);
  p.clean();
});

test("fix-proof: --tests takes files from where the command stands, changed or not; one HEAD lacks or node cannot run is inconclusive", () => {
  const p = project();
  const base = p.commit({ "src/add.mjs": BROKEN, "test/old.test.mjs": adds('test("old", () => assert.equal(add(0, 0), 0));'), "test/x_test.py": "\n", ".ennyn/config.json": '{ "language": "tr" }' });
  p.commit({ "src/add.mjs": FIXED });
  assert.match(p.run(["--base", base]).stdout, /^\S+ sonrasında adı ya da klasörü test olan, eklenmiş ya da değişmiş bir dosya yok/);
  writeFileSync(join(p.dir, "test", "new.test.mjs"), "\n");
  const r = p.run(["--base", "HEAD~1", "--tests", "old.test.mjs", "new.test.mjs", "x_test.py", "../test/old.test.mjs"], "test");
  assert.equal(r.code, 0, r.stderr);
  const lines = r.stdout.trimEnd().split("\n");
  assert.equal(lines.length, 4);
  assert.match(lines[0], /^zayıf {2}test\/old\.test\.mjs: /);
  assert.match(lines[1], /^belirsiz {2}test\/new\.test\.mjs: HEAD'de böyle bir dosya yok/);
  assert.match(lines[2], /^belirsiz {2}test\/x_test\.py: JavaScript/);
  assert.match(lines[3], /kanıtlı 0, zayıf 1, belirsiz 2/);
  rmSync(join(p.dir, "test", "new.test.mjs"));
  p.clean();
});

test("fix-proof: usage errors exit 2; a --base that names no commit exits 1", () => {
  const p = project();
  p.commit({ "a.test.mjs": "\n" });
  for (const args of [[], ["--base", ""], ["--base=-x"], ["--base", "HEAD", "a.test.mjs"], ["--base", "HEAD", "--tests"], ["--base", "HEAD", "--tests="], ["--base", "HEAD", "--tests", "../x.test.mjs"]]) assert.equal(p.run(args).code, 2, args.join(" "));
  const bad = p.run(["--base", "nosuch"]);
  assert.deepEqual([bad.code, bad.stdout], [1, ""]);
  assert.match(bad.stderr, /^✗ --base "nosuch" names no commit here/);
  assert.doesNotMatch(bad.stderr, /shallow/);
  // Past a shallow clone's history: the same, with what to do.
  const base = git(["rev-parse", "HEAD"], { cwd: p.dir });
  p.commit({ "a.test.mjs": "// 2\n" });
  const cut = join(p.root, "cut");
  git(["clone", "-q", "--depth", "1", `file://${p.dir}`, cut], { cwd: p.root });
  const past = spawnSync(process.execPath, [CLI, "fix-proof", "--base", base], { cwd: cut, env: p.env, encoding: "utf8" });
  assert.equal(past.status, 1);
  assert.match(past.stderr, /names no commit here.*\n.*shallow/);
});

test("fix-proof: only the fix's side of a base that moved on is read", () => {
  const p = project();
  p.commit({ "src/add.mjs": BROKEN, "test/both.test.mjs": "// 1\n" });
  git(["checkout", "-q", "-b", "fix"], { cwd: p.dir });
  p.commit({ "src/add.mjs": FIXED, "test/add.test.mjs": adds('test("adds", () => assert.equal(add(1, 2), 3));') });
  git(["checkout", "-q", "main"], { cwd: p.dir });
  p.commit({ "test/both.test.mjs": "// 2\n" });
  git(["checkout", "-q", "fix"], { cwd: p.dir });
  const res = JSON.parse(p.run(["--base", "main", "--json"]).stdout);
  assert.deepEqual(res.files.map((/** @type {any} */ f) => [f.file, f.verdict]), [["test/add.test.mjs", "proven"]]);
});

test("fix-proof: a base git cannot check out leaves every file inconclusive at exit 0, and no worktree", () => {
  const p = project();
  const base = p.commit({ "src/add.mjs": BROKEN });
  p.commit({ "src/add.mjs": FIXED, "test/add.test.mjs": adds('test("adds", () => assert.equal(add(1, 2), 3));') });
  const blob = git(["rev-parse", `${base}:src/add.mjs`], { cwd: p.dir });
  rmSync(join(p.dir, ".git", "objects", blob.slice(0, 2), blob.slice(2)), { force: true });
  const r = p.run(["--base", base]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^inconclusive {2}test\/add\.test\.mjs: unmeasured: [0-9a-f]{12} could not be checked out/);
  p.clean();
});

test("fix-proof: a run past its limit is stopped and inconclusive", async () => {
  const p = project();
  const base = p.commit({ "src/add.mjs": BROKEN });
  const head = p.commit({ "src/add.mjs": FIXED, "test/add.test.mjs": adds('test("adds", async () => { if (add(1, 2) !== 3) await new Promise((r) => setTimeout(r, 600_000)); });') });
  const res = await fixProof({ cwd: p.dir, base, head, testRe: TEST_RE, limitMs: 5000 });
  assert.deepEqual(res.files.map((f) => [f.verdict, f.reason]), [["inconclusive", { key: "fixProof.timeout", vars: { side: "base", s: 5 } }]]);
  p.clean();
});

test("fix-proof: a file that hangs as it loads is stopped with its process; a call that throws takes the worktrees with it", async () => {
  const p = project();
  const base = p.commit({ "src/add.mjs": BROKEN });
  const pidFile = join(p.root, "pid");
  const head = p.commit({ "test/slow.test.mjs": `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nawait new Promise((r) => setTimeout(r, 120_000));\n` });
  const res = await fixProof({ cwd: p.dir, base, head, testRe: TEST_RE, limitMs: 5000 });
  assert.deepEqual(res.files.map((f) => f.reason), [{ key: "fixProof.timeout", vars: { side: "fix", s: 5 } }]);
  assert.ok(await ends(Number(readFileSync(pidFile, "utf8"))), "the test file's process still runs");
  p.clean();
  const before = new Set(readdirSync(tmpdir()));
  const fault = () => {
    throw new Error("stand-in fault");
  };
  await assert.rejects(fixProof({ cwd: p.dir, base, head, testRe: TEST_RE, limitMs: 5000, onResult: fault }), /stand-in fault/);
  p.clean();
  assert.deepEqual(readdirSync(tmpdir()).filter((f) => f.startsWith("ennyn-fix-proof-") && !before.has(f)), []);
});

test("fix-proof: a link in the base where the fix has a folder is replaced, never written through; the project's hooks do not run", () => {
  const p = project();
  const outside = join(p.root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "add.test.mjs"), "mine\n");
  symlinkSync(outside, join(p.dir, "test"));
  const base = p.commit({ "src/add.mjs": BROKEN });
  rmSync(join(p.dir, "test"));
  p.commit({ "src/add.mjs": FIXED, "test/add.test.mjs": adds('test("adds", () => assert.equal(add(1, 2), 3));') });
  const hook = join(p.dir, ".git", "hooks", "post-checkout");
  mkdirSync(dirname(hook), { recursive: true });
  writeFileSync(hook, `#!/bin/sh\ntouch '${join(p.root, "hook-ran")}'\n`, { mode: 0o755 });
  assert.match(p.run(["--base", base]).stdout, /^proven /);
  assert.equal(readFileSync(join(outside, "add.test.mjs"), "utf8"), "mine\n");
  assert.equal(existsSync(join(p.root, "hook-ran")), false);
  p.clean();
});

test("fix-proof: a link in the base at a test's or a helper's own path, or at the folder of data alone, is replaced and what it names left as it was", () => {
  const p = project();
  const victim = join(p.root, "victim");
  const outside = join(p.root, "outside");
  writeFileSync(victim, "mine\n");
  mkdirSync(outside);
  mkdirSync(join(p.dir, "test"));
  const links = { "test/add.test.mjs": victim, "test/helper.mjs": victim, "test/data": outside };
  for (const [at, to] of Object.entries(links)) symlinkSync(to, join(p.dir, at));
  const base = p.commit({ "src/add.mjs": BROKEN });
  for (const at of Object.keys(links)) rmSync(join(p.dir, at));
  p.commit({
    "src/add.mjs": FIXED,
    "test/helper.mjs": "export const three = 3;\n",
    "test/data/x.json": "3",
    "test/add.test.mjs": `import { readFileSync } from "node:fs";\nimport { three } from "./helper.mjs";\n${adds('test("data", () => assert.equal(readFileSync("test/data/x.json", "utf8"), "3"));\ntest("adds", () => assert.equal(add(1, 2), three));')}`,
  });
  assert.match(git(["diff", "--no-renames", "--name-status", base, "HEAD"], { cwd: p.dir }), /^T\ttest\/add\.test\.mjs$/m);
  const r = p.run(["--base", base]);
  assert.match(r.stdout, /^proven {2}test\/add\.test\.mjs: .*tests: 1 of 2, the first: adds$/m);
  assert.match(r.stderr, /^Put in at the base with the tests, as HEAD holds them: test\/data, test\/data\/x\.json, test\/helper\.mjs$/m);
  assert.equal(readFileSync(victim, "utf8"), "mine\n");
  assert.deepEqual(readdirSync(outside), []);
  p.clean();
});

test("fix-proof: installed dependencies are linked into both trees and kept; a workspace's own package keeps them out, said", () => {
  const p = project();
  const base = p.commit({ ".gitignore": "node_modules\n", "src/add.mjs": BROKEN });
  p.commit({ "src/add.mjs": FIXED, "test/add.test.mjs": `import three from "three";\n${adds('test("adds", () => assert.equal(add(1, 2), three));')}` });
  const dep = join(p.dir, "node_modules", "three");
  mkdirSync(dep, { recursive: true });
  writeFileSync(join(dep, "package.json"), '{ "main": "index.js" }');
  writeFileSync(join(dep, "index.js"), "module.exports = 3;\n");
  const linked = p.run(["--base", base]);
  assert.match(linked.stdout, /^proven /);
  assert.equal(linked.stderr, "");
  assert.deepEqual(readdirSync(dep).sort(), ["index.js", "package.json"]);
  mkdirSync(join(p.dir, "node_modules", "@own"));
  symlinkSync(join(p.dir, "src"), join(p.dir, "node_modules", "@own", "src"));
  const kept = p.run(["--base", base]);
  assert.match(kept.stdout, /^inconclusive /);
  assert.match(kept.stderr, /^node_modules was not linked into the worktrees: @own\/src /);
  p.clean();
});

test("fix-proof: --import, or HEAD's test/hermetic.mjs without it, is loaded before the tests on both sides", () => {
  for (const [file, args] of /** @type {[string, string[]][]} */ ([["test/setup.mjs", ["--import", "./test/setup.mjs"]], ["test/hermetic.mjs", []]])) {
    const p = project();
    const base = p.commit({ "src/add.mjs": BROKEN });
    p.commit({
      "src/add.mjs": FIXED,
      [file]: "globalThis.three = 3;\n",
      "test/add.test.mjs": adds('test("setup", () => assert.equal(globalThis.three, 3));\ntest("adds", () => assert.equal(add(1, 2), 3));'),
    });
    assert.match(p.run(["--base", base, ...args]).stdout, /^proven .*tests: 1 of 2, the first: adds$/m, file);
  }
});

test("fix-proof: a signal stops the run and removes the worktrees; one a killed run left goes at the next run", { skip: process.platform === "win32" }, async () => {
  const p = project();
  const base = p.commit({ "src/add.mjs": BROKEN });
  const started = join(p.root, "started");
  p.commit({ "src/add.mjs": FIXED, "test/add.test.mjs": `import { writeFileSync } from "node:fs";\n${adds(`test("waits", async () => { if (process.env.EN_PROOF_WAIT) { writeFileSync(${JSON.stringify(started)}, String(process.pid)); await new Promise((r) => setTimeout(r, 600_000)); } assert.equal(add(1, 2), 3); });`)}` });
  for (const signal of /** @type {const} */ (["SIGTERM", "SIGINT", "SIGKILL"])) {
    rmSync(started, { force: true });
    const child = spawn(process.execPath, [CLI, "fix-proof", "--base", base], { cwd: p.dir, env: { ...p.env, EN_PROOF_WAIT: "1" }, stdio: "ignore" });
    const ended = new Promise((r) => child.on("close", (_, s) => r(s)));
    while (!existsSync(started) || readFileSync(started, "utf8") === "") await new Promise((r) => setTimeout(r, 50));
    child.kill(signal);
    assert.equal(await ended, signal);
    const pid = Number(readFileSync(started, "utf8"));
    // SIGKILL leaves the test's own process: ended here by the PID it wrote.
    if (signal === "SIGKILL") process.kill(pid, "SIGKILL");
    else p.clean();
    assert.ok(await ends(pid), `${signal}: the test's process ${pid} still runs`);
  }
  assert.equal(git(["worktree", "list", "--porcelain"], { cwd: p.dir }).match(/^worktree /gm)?.length, 3);
  assert.match(p.run(["--base", base]).stdout, /^proven /);
  p.clean();
});

test("fix-proof: a hook or a suite's body that fails at the base, or a todo test that does, proves nothing; a test beside them still decides", () => {
  const p = project();
  const base = p.commit({ "src/add.mjs": BROKEN });
  const more = 'import { before, beforeEach, describe } from "node:test";\nconst check = () => assert.equal(add(1, 2), 3);\n';
  p.commit({
    "src/add.mjs": FIXED,
    "test/before.test.mjs": adds(`${more}before(check);\ntest("a", () => {});\ntest("b", () => {});`),
    "test/each.test.mjs": adds(`${more}describe("s", () => { beforeEach(check); test("a", () => {}); });\ntest("other", () => {});`),
    "test/suite.test.mjs": adds(`${more}describe("s", () => { check(); test("a", () => {}); });\ntest("other", () => {});`),
    "test/todo.test.mjs": adds(`${more}test("todo", { todo: true }, check);\ntest("ok", () => {});`),
    "test/beside.test.mjs": adds(`${more}test("todo", { todo: "later" }, () => assert.equal(1, 2));\ntest("skip", { skip: true }, () => {});\ntest("ok", check);`),
  });
  assert.deepEqual(verdicts(p, base).by, { "test/before.test.mjs": "inconclusive", "test/beside.test.mjs": "proven", "test/each.test.mjs": "inconclusive", "test/suite.test.mjs": "inconclusive", "test/todo.test.mjs": "weak" });
});

test("fix-proof: a test is known by its name in any folder; a folder that only sounds like tests under src/ holds the product's code", () => {
  const p = project();
  const base = p.commit({ "src/specs/add.mjs": BROKEN, "src/snapshots/add.mjs": BROKEN, "src/gone.test.mjs": "\n" });
  rmSync(join(p.dir, "src", "gone.test.mjs"));
  const own = (/** @type {string} */ folder) => adds('test("adds", () => assert.equal(add(1, 2), 3));').replace("../src/add.mjs", `./${folder}/add.mjs`);
  const head = p.commit({
    "src/specs/add.mjs": FIXED,
    "src/snapshots/add.mjs": FIXED,
    "src/a-test.mjs": own("specs"),
    "src/b_test.mjs": own("snapshots"),
    // git reads a leading ":" as pathspec magic, unless told the name is a name; Windows holds no such file.
    ...(process.platform === "win32" ? {} : { ":a.test.mjs": own("src/specs") }),
    "src/test-runs.mjs": "export {};\n",
    "src/test.mjs": "export {};\n",
    "src/a.test.mjs.orig": "\n",
    "spec/helper.mjs": "export {};\n",
  });
  const { res, by } = verdicts(p, base);
  assert.deepEqual(by, { ...(process.platform === "win32" ? {} : { ":a.test.mjs": "proven" }), "src/a-test.mjs": "proven", "src/b_test.mjs": "proven" });
  assert.deepEqual(res.notRun, ["spec/helper.mjs"]);
  const { support, removed } = changedTests(p.dir, base, head, TEST_RE);
  assert.deepEqual([support.filter((f) => f !== ":a.test.mjs"), removed], [["spec/helper.mjs", "src/a-test.mjs", "src/a.test.mjs.orig", "src/b_test.mjs"], ["src/gone.test.mjs"]]);
});

test("fix-proof: a runner that wraps each file in an entry of its own is read as one that does not", async () => {
  // Written by hand from a note of cycle 96 on older runners, not recorded from one.
  /** @param {string} type @param {string} name @param {number} nesting @param {string} [failureType] */
  const event = (type, name, nesting, failureType) => ({ type, data: { name, nesting, file: "test/a.test.mjs", details: { type: "test", ...(failureType ? { error: { failureType } } : {}) } } });
  const file = "test/a.test.mjs";
  /** @param {string} end @param {string} [failure] @param {string} [outer] */
  const read = async (end, failure, outer) => {
    const events = [event("test:start", file, 0), event("test:start", "t", 1), event(end, "t", 1, failure), event(end, file, 0, outer)];
    let text = "";
    for await (const part of reporter((async function* () { yield* events; })())) text += part;
    return { ...JSON.parse(text), exit: failure ? 1 : 0 };
  };
  const fix = await read("test:pass");
  const base = await read("test:fail", "testCodeFailure", "subtestsFailed");
  assert.deepEqual([proofOf(fix, base).verdict, proofOf(fix, base).failedAtBase], ["proven", ["t"]]);
  assert.equal(proofOf(fix, fix).verdict, "weak");
});

test("fix-proof: a link that collides with a folder of files the fix deletes or changes lets nothing outside be touched", () => {
  for (const [link, folder] of [["test", "Test"], ["Test", "test"]]) {
    const p = project();
    const outside = join(p.root, "outside");
    mkdirSync(join(outside, "sub"), { recursive: true });
    const held = ["gone.mjs", "helper.mjs", "sub/deep.mjs"];
    for (const f of held) writeFileSync(join(outside, f), "mine\n");
    p.commit({ "src/add.mjs": BROKEN });
    // Written to the index: on a disk that folds case the work tree cannot hold both names.
    const git_ = (/** @type {string[]} */ ...args) => git(["-c", "core.ignorecase=false", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: p.dir });
    const blob = (/** @type {string} */ text) => {
      writeFileSync(join(p.root, "blob"), text);
      return git_("hash-object", "-w", join(p.root, "blob"));
    };
    /** @param {Record<string, string>} files @param {string} [mode] */
    const add = (files, mode = "100644") => {
      for (const [f, text] of Object.entries(files)) git_("update-index", "--add", "--cacheinfo", `${mode},${blob(text)},${f}`);
    };
    const commit = (/** @type {string[]} */ ...parent) => git_("commit-tree", git_("write-tree"), "-m", "change", ...parent.flatMap((c) => ["-p", c]));
    add({ [link]: outside }, "120000");
    add(Object.fromEntries(held.map((f) => [`${folder}/${f}`, "export const x = 1;\n"])));
    const base = commit();
    git_("update-index", "--force-remove", `${folder}/gone.mjs`);
    add({ [`${folder}/helper.mjs`]: "export const x = 2;\n", [`${folder}/sub/deep.mjs`]: "export const x = 2;\n", "src/add.mjs": FIXED, "other/add.test.mjs": adds('test("adds", () => assert.equal(add(1, 2), 3));') });
    git_("update-ref", "HEAD", commit(base));
    const { res, by } = verdicts(p, base);
    assert.deepEqual(readdirSync(outside, { recursive: true }).map(String).sort(), ["gone.mjs", "helper.mjs", "sub", join("sub", "deep.mjs")]);
    for (const f of held) assert.equal(readFileSync(join(outside, f), "utf8"), "mine\n", f);
    // The disk holds both names, and the fix is measured, or it folds them, and git refuses the second one.
    const folds = existsSync(join(p.root, "OUTSIDE"));
    assert.deepEqual(by, { "other/add.test.mjs": folds ? "inconclusive" : "proven" });
    if (folds) assert.match(res.files[0].reason, /could not be checked out/);
    assert.deepEqual(res.support, folds ? [] : [`${folder}/gone.mjs`, `${folder}/helper.mjs`, `${folder}/sub/deep.mjs`]);
    assert.deepEqual(readdirSync(p.tmp).filter((f) => f.startsWith("ennyn-")), []);
  }
});

test("fix-proof: the base run is on the commit the fix starts from, not where the base went since", () => {
  const p = project();
  const fork = p.commit({ "src/add.mjs": FIXED, "test/helper.mjs": "export const want = 3;\n" });
  git(["checkout", "-q", "-b", "fix"], { cwd: p.dir });
  p.commit({ "test/add.test.mjs": `import { want } from "./helper.mjs";\n${adds('test("adds", () => assert.equal(add(1, 2), want));')}` });
  git(["checkout", "-q", "main"], { cwd: p.dir });
  const tip = p.commit({ "test/helper.mjs": "export const want = 4;\n" });
  git(["checkout", "-q", "fix"], { cwd: p.dir });
  const { res, by } = verdicts(p, "main");
  assert.deepEqual(by, { "test/add.test.mjs": "weak" });
  assert.deepEqual([res.base, res.named], [fork, tip]);
  assert.match(p.run(["--base", "main"]).stderr, new RegExp(`^The base run is on ${fork.slice(0, 12)}, where HEAD parted from ${tip.slice(0, 12)} `, "m"));
  assert.equal(p.run(["--base", fork]).stderr, "");
  // A clone too shallow to hold that commit gives no verdict: the tip would read the base's own change as the fix's.
  const cut = join(p.root, "cut");
  git(["clone", "-q", "--depth", "1", "--no-single-branch", "--branch", "fix", `file://${p.dir}`, cut], { cwd: p.root });
  const far = spawnSync(process.execPath, [CLI, "fix-proof", "--base", "origin/main"], { cwd: cut, env: p.env, encoding: "utf8" });
  assert.deepEqual([far.status, far.stdout], [1, ""]);
  assert.match(far.stderr, /shallow.*parted.*--unshallow/);
});

test("fix-proof: a fixture whose name git stores with its accent apart goes into the base like any other", () => {
  const p = project();
  const name = "test/fixtures/cafe\u0301.txt";
  const as = (/** @type {string} */ v) => git(["config", "core.precomposeunicode", v], { cwd: p.dir });
  as("false");
  const base = p.commit({ "src/add.mjs": FIXED, [name]: "4" });
  p.commit({ [name]: "3", "test/add.test.mjs": `import { readFileSync } from "node:fs";\n${adds(`test("adds", () => assert.equal(add(1, 2), Number(readFileSync(${JSON.stringify(name)}, "utf8"))));`)}` });
  assert.ok(git(["ls-files", "-z"], { cwd: p.dir }).includes(name));
  // What git sets for a repository made on macOS: an argument's accents are joined before it is matched.
  as("true");
  assert.deepEqual(verdicts(p, base).by, { "test/add.test.mjs": "weak" });
});

test("fix-proof: a test named by its own path is the same test in both trees; one with no namesake that passes on the fix is told so", () => {
  const p = project();
  const base = p.commit({ "src/add.mjs": BROKEN });
  const own = "() => assert.equal(add(1, 2), 3)";
  // Spelt apart, so this file names no place of this repository (test/guards.mjs NOT_GATES).
  const here = ["import", "meta", "url"].join(".");
  p.commit({
    "src/add.mjs": FIXED,
    "test/url.test.mjs": adds(`test("at " + ${here}, ${own});`),
    "test/path.test.mjs": `import { fileURLToPath } from "node:url";\n${adds(`test(fileURLToPath(${here}), ${own});\ntest(process.cwd(), ${own});`)}`,
    "test/given.test.mjs": adds(`test(String(process.env.PWD), ${own});`),
    "test/other.test.mjs": adds(`test("sum " + add(1, 2), ${own});`),
  });
  const { res, by } = verdicts(p, base);
  assert.deepEqual(by, { "test/given.test.mjs": "proven", "test/other.test.mjs": "inconclusive", "test/path.test.mjs": "proven", "test/url.test.mjs": "proven" });
  assert.match(res.files.find((/** @type {any} */ f) => f.file === "test/other.test.mjs").reason, /^at [0-9a-f]{12} sum -1 fails by its own code, but no test of that name passes on the fix$/);
});

test("fix-proof: a long run of spaces in a file of the tests' folders is read in one pass", () => {
  const p = project();
  const base = p.commit({ "src/add.mjs": BROKEN });
  const head = p.commit({ "test/wide.mjs": `// from${" ".repeat(200_000)}x\n` });
  const start = process.hrtime.bigint();
  assert.deepEqual(changedTests(p.dir, base, head, TEST_RE).tests, []);
  assert.ok(process.hrtime.bigint() - start < 5_000_000_000n, "read in under 5 s");
});

test("fix-proof: the sweep leaves a live run's worktree, and one a person locked for another reason", () => {
  const p = project();
  const base = p.commit({ "src/add.mjs": BROKEN });
  p.commit({ "src/add.mjs": FIXED, "test/add.test.mjs": adds('test("adds", () => assert.equal(add(1, 2), 3));') });
  const dead = spawnSync(process.execPath, ["-e", "0"]).pid;
  const stale = (/** @type {string} */ reason) => {
    const at = join(mkdtempSync(join(p.tmp, "ennyn-fix-proof-")), "wt");
    git(["worktree", "add", "-q", "--detach", "--no-checkout", "--lock", "--reason", reason, at, base], { cwd: p.dir });
    return at;
  };
  const gone = stale(`ennyn-fix-proof ${dead}`);
  const kept = [stale(`ennyn-fix-proof ${process.pid}`), stale("mine"), stale(`mine: ennyn-fix-proof ${dead}`)];
  assert.match(p.run(["--base", base]).stdout, /^proven /);
  const list = git(["worktree", "list", "--porcelain"], { cwd: p.dir });
  assert.ok(!existsSync(gone) && !list.includes(gone), "the dead run's worktree is gone");
  for (const at of kept) assert.ok(existsSync(at) && list.includes(at), at);
});

test("fix-proof: a test file with braces in its name runs; a .tsx one node cannot load is inconclusive", () => {
  const p = project();
  const base = p.commit({ "src/add.mjs": BROKEN });
  const own = adds('test("adds", () => assert.equal(add(1, 2), 3));');
  p.commit({ "src/add.mjs": FIXED, "test/{a,b}.test.mjs": own, "test/{1..3}.test.mjs": own, "test/x.test.tsx": own });
  assert.deepEqual(verdicts(p, base).by, { "test/{1..3}.test.mjs": "proven", "test/{a,b}.test.mjs": "proven", "test/x.test.tsx": "inconclusive" });
});

/** @param {ReturnType<typeof project>} p @param {string} base */
const verdicts = (p, base) => {
  const r = p.run(["--base", base, "--json"]);
  assert.equal(r.code, 0, r.stderr);
  const res = JSON.parse(r.stdout);
  return { res, by: Object.fromEntries(res.files.map((/** @type {any} */ f) => [f.file, f.verdict])) };
};

test("fix-proof: a file of a tests' folder that imports node:test is run whatever its name; a helper there is not run, and named", () => {
  const p = project();
  const base = p.commit({ "src/add.mjs": BROKEN });
  const own = 'test("adds", () => assert.equal(add(1, 2), 3));';
  p.commit({ "src/add.mjs": FIXED, "test/a.mjs": adds(own), "__tests__/a.mjs": adds(own), "tests/a.mjs": adds(own), "test/run.mjs": 'throw new Error("run");\n', "pkg/test/helper.mjs": "export const x = 1;\n" });
  const { res, by } = verdicts(p, base);
  assert.deepEqual(by, { "__tests__/a.mjs": "proven", "test/a.mjs": "proven", "tests/a.mjs": "proven" });
  assert.deepEqual(res.notRun, ["pkg/test/helper.mjs", "test/run.mjs"]);
  assert.match(p.run(["--base", base]).stderr, /not run: pkg\/test\/helper\.mjs, test\/run\.mjs/);
  p.clean();
});

test("fix-proof: changed tests node cannot run are named, never told as no change of the tests", () => {
  const p = project();
  const base = p.commit({ "src/add.py": "x = 1\n" });
  p.commit({ "src/add.py": "x = 2\n", "tests/test_add.py": "assert True\n" });
  const r = p.run(["--base", base]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /^No test file that node --test can run was added or changed since [0-9a-f]{12}.*: tests\/test_add\.py\.\n$/);
  assert.deepEqual(JSON.parse(p.run(["--base", base, "--json"]).stdout).notNode, ["tests/test_add.py"]);
  // Beside the code, in other languages' own names, and with a test node runs in the same fix.
  const beside = p.commit({ "src/add.py": "x = 4\n", "test_add.py": "1\n", "pkg/add_test.go": "1\n", "src/AddTest.java": "1\n", "spec_helper.rb": "1\n", "src/contest.py": "1\n", "app/tests.py": "1\n", "src/TestSub.java": "1\n", "src/Testing.java": "1\n" });
  assert.deepEqual(JSON.parse(p.run(["--base", `${beside}~1`, "--json"]).stdout).notNode, ["app/tests.py", "pkg/add_test.go", "src/AddTest.java", "src/TestSub.java", "test_add.py"]);
  const mixed = p.commit({ "test/m.test.mjs": `${HEAD_LINES}test("m", () => assert.ok(true));\n`, "tests/test_add.py": "assert 1\n" });
  assert.match(p.run(["--base", `${mixed}~1`]).stderr, /node --test cannot run, unmeasured: tests\/test_add\.py$/m);
  const none = p.commit({ "src/add.py": "x = 3\n" });
  assert.match(p.run(["--base", `${none}~1`]).stdout, /^No file named or kept as a test was added or changed since /);
  p.clean();
});

test("fix-proof: a script of the product that only sounds like another language's test stays as the base has it", () => {
  const p = project();
  const runs = `import { readFileSync } from "node:fs";\n${HEAD_LINES}test("reads", () => assert.match(readFileSync("tools/test_runner.py", "utf8"), /new/));\n`;
  const base = p.commit({ "tools/test_runner.py": "old\n" });
  p.commit({ "tools/test_runner.py": "new\n", "test/runner.test.mjs": runs });
  const { res, by } = verdicts(p, base);
  assert.deepEqual(by, { "test/runner.test.mjs": "proven" });
  assert.deepEqual([res.support, res.notNode], [[], ["tools/test_runner.py"]]);
  p.clean();
});

test("fix-proof: data and helpers in any folder a project keeps its tests' files in go into the base, so they prove nothing", () => {
  for (const folder of ["tests/fixtures", "tests/helpers", "test-utils", "__mocks__", "__snapshots__", "fixtures", "testdata"]) {
    const p = project();
    const file = `${folder}/want.txt`;
    const base = p.commit({ [file]: "1" });
    p.commit({ [file]: "2", "tests/a.test.mjs": `import { readFileSync } from "node:fs";\n${HEAD_LINES}test("want", () => assert.equal(readFileSync(${JSON.stringify(file)}, "utf8"), "2"));\n` });
    assert.deepEqual(verdicts(p, base).by, { "tests/a.test.mjs": "weak" }, folder);
  }
});

test("fix-proof: a fixture the fix deletes is gone from the base too", () => {
  const p = project();
  const base = p.commit({ "test/__fixtures__/old.txt": "1", "test/__fixtures__/kept.txt": "1" });
  rmSync(join(p.dir, "test", "__fixtures__", "old.txt"));
  p.commit({ "test/a.test.mjs": `import { readdirSync } from "node:fs";\n${HEAD_LINES}test("list", () => assert.deepEqual(readdirSync("test/__fixtures__"), ["kept.txt"]));\n` });
  assert.deepEqual(verdicts(p, base).by, { "test/a.test.mjs": "weak" });
});

test("fix-proof: installed dependencies the base does not declare leave it inconclusive; a new version of the project alone does not", () => {
  const p = project();
  const lock = (/** @type {string} */ v, /** @type {string} */ dep) => JSON.stringify({ name: "x", version: v, packages: { "": { version: v }, "node_modules/three": { version: dep } } });
  const pkg = (/** @type {string} */ v, /** @type {string} */ dep) => JSON.stringify({ name: "x", version: v, dependencies: { three: dep } });
  const text = `import three from "three";\n${HEAD_LINES}test("three", () => assert.equal(three, 3));\n`;
  const first = p.commit({ ".gitignore": "node_modules\n", "package.json": pkg("1.0.0", "1.0.0"), "package-lock.json": lock("1.0.0", "1.0.0") });
  const second = p.commit({ "package.json": pkg("1.0.0", "2.0.0"), "package-lock.json": lock("1.0.0", "2.0.0") });
  p.commit({ "package.json": pkg("1.0.1", "2.0.0"), "package-lock.json": lock("1.0.1", "2.0.0"), "test/three.test.mjs": text });
  mkdirSync(join(p.dir, "node_modules", "three"), { recursive: true });
  writeFileSync(join(p.dir, "node_modules", "three", "index.js"), "module.exports = 3;\n");
  const { res, by } = verdicts(p, first);
  assert.deepEqual(by, { "test/three.test.mjs": "inconclusive" });
  assert.match(res.files[0].reason, /package-lock\.json, package\.json/);
  assert.deepEqual(verdicts(p, second).by, { "test/three.test.mjs": "weak" });
});

test("fix-proof: what a test writes in node_modules stays in its own tree", () => {
  const p = project();
  const base = p.commit({ ".gitignore": "node_modules\n", "src/add.mjs": BROKEN });
  p.commit({ "src/add.mjs": FIXED, "test/a.test.mjs": `import { mkdirSync } from "node:fs";\nimport three from "three";\nimport four from "@s/four";\n${HEAD_LINES}test("scratch", () => { mkdirSync("node_modules/.scratch"); mkdirSync("node_modules/@s/.scratch"); mkdirSync("node_modules/.cache/x", { recursive: true }); assert.equal(three + four, 7); });\n` });
  for (const [name, n] of [["three", 3], ["@s/four", 4]]) {
    mkdirSync(join(p.dir, "node_modules", String(name)), { recursive: true });
    writeFileSync(join(p.dir, "node_modules", String(name), "index.js"), `module.exports = ${n};\n`);
  }
  mkdirSync(join(p.dir, "node_modules", ".cache"));
  assert.deepEqual(verdicts(p, base).by, { "test/a.test.mjs": "weak" });
  assert.deepEqual(readdirSync(join(p.dir, "node_modules")).sort(), [".cache", "@s", "three"]);
  assert.deepEqual(readdirSync(join(p.dir, "node_modules", ".cache")), []);
  assert.deepEqual(readdirSync(join(p.dir, "node_modules", "@s", "four")), ["index.js"]);
  p.clean();
});

test("fix-proof: a hook that fails inside a test is no failure of the test's own code", () => {
  const p = project();
  const base = p.commit({ "src/add.mjs": BROKEN });
  const check = "if (add(1, 2) !== 3) throw new Error('hook');";
  const deep = `const deep = (n) => { if (n) return deep(n - 1); ${check} };`;
  p.commit({
    "src/add.mjs": FIXED,
    "test/sync.test.mjs": adds(`test("t", async (t) => { t.before(() => { ${check} }); await t.test("sub", () => {}); });`),
    "test/async.test.mjs": adds(`test("t", async (t) => { t.before(async () => { await 1; ${check} }); await t.test("sub", () => {}); });`),
    "test/alone.test.mjs": adds(`test("t", async (t) => { t.before(() => { ${check} }); });`),
    "test/deep.test.mjs": adds(`${deep}\ntest("t", async (t) => { t.before(() => deep(20)); await t.test("sub", () => {}); });`),
    "test/own.test.mjs": adds(`test("t", async (t) => { t.before(() => {}); ${check} });`),
  });
  assert.deepEqual(verdicts(p, base).by, { "test/alone.test.mjs": "inconclusive", "test/async.test.mjs": "inconclusive", "test/deep.test.mjs": "inconclusive", "test/own.test.mjs": "proven", "test/sync.test.mjs": "inconclusive" });
});

test("fix-proof: only a test's own failure that the fix passes is a proof; a test that did not run at the base is no weak one", () => {
  /** @param {string} name @param {"pass" | "fail" | "skip" | "todo"} kind @param {string | null} [failure] */
  const row = (name, kind, failure = kind === "fail" ? "testCodeFailure" : null) => ({ name, kind, failure, bare: false });
  /** @param {ReturnType<typeof row>[]} rows @param {number} [exit] */
  const ran = (rows, exit = rows.some((r) => r.kind === "fail") ? 1 : 0) => ({ rows, exit, stderr: "" });
  const fix = ran([row("a", "pass"), row("b", "skip"), row("c", "todo")]);
  /** @param {Parameters<typeof proofOf>[1]} base */
  const says = (base) => [proofOf(fix, base).verdict, proofOf(fix, base).reason.key];
  assert.deepEqual(says(ran([row("a", "fail")])), ["proven", "fixProof.proven"]);
  assert.deepEqual(says(ran([row("a", "fail", "unhandledRejection")])), ["proven", "fixProof.proven"]);
  for (const failure of ["testTimeoutFailure", "hookFailed", "cancelledByParent", "subtestsFailed", "unknown"]) assert.deepEqual(says(ran([row("a", "fail", failure)])), ["inconclusive", "fixProof.baseUnclear"], failure);
  // b was skipped on the fix, so its failure at the base proves nothing, and is told as what it is: the test's own.
  assert.deepEqual(says(ran([row("a", "pass"), row("b", "fail")])), ["inconclusive", "fixProof.baseUnmatched"]);
  assert.deepEqual(says(ran([row("a", "pass"), row("c", "todo", "testCodeFailure")])), ["weak", "fixProof.weak"]);
  assert.deepEqual(says(ran([row("a", "pass")], 1)), ["inconclusive", "fixProof.baseExit"]);
  assert.deepEqual(says(ran([row("a", "skip")])), ["inconclusive", "fixProof.baseNone"]);
  assert.deepEqual(says(ran([row("d", "pass")])), ["inconclusive", "fixProof.baseMissing"]);
  assert.equal(proofOf(ran([row("a", "pass")], 1), ran([row("a", "fail")])).reason.key, "fixProof.fixExit");
});
