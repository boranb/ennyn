import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { alive, git, waitGone } from "../plugin/core/git.mjs";
import { REFERENCE_GRACE_MS } from "../plugin/impact/table.mjs";
import { limitProblems } from "./kill-signal.mjs";
import { lexInChild } from "./reference/markdown.mjs";
import { fenceName, inFence, shellBox } from "./shell-box.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The calls the reader cannot read whole and that need no kill signal, each by its file, a text on its line, how many
 * calls it excuses, and why. An entry that excuses another number of calls fails the test: one left stale, and one
 * that would excuse a new call written alike.
 * @type {{ file: string, text: string, count: number, why: string }[]}
 */
const ALLOWED = [
  { file: "test/hermetic.mjs", text: "(childProcess);", count: 1, why: "wraps child_process's functions for every test file: it passes the caller's options through and adds no limit" },
  { file: "test/reads.mjs", text: "(childProcess);", count: 1, why: "wraps child_process's functions to record what a test reads: it passes the caller's options through and adds no limit" },
  { file: "test/mutation.test.mjs", text: "(childProcess);", count: 4, why: "replaces a child_process function with a stand-in for one test, and puts it back; it starts no process with a limit" },
  { file: "test/hermetic.test.mjs", text: "(spawnSync, probe)", count: 2, why: "hands spawnSync to a function the test builds, to check which file a call comes from; no limit" },
  { file: "test/hook-oracle.test.mjs", text: "watched(seconds, command), { ...opts,", count: 1, why: "its options are a cwd and an environment (the parameter's type); the limit is the watching shell's own, a SIGKILL to the group" },
  { file: "test/linux-run.mjs", text: 'spawnSync("docker", args,', count: 1, why: "its options are an input and a cwd (the parameter's type); docker gets no time limit here" },
  { file: "test/fault-fs.mjs", text: "} = cp;", count: 1, why: "takes child_process's functions to wrap them for a fault: it passes the caller's options through and adds no limit" },
  { file: "test/fault-fs.mjs", text: "(cp);", count: 1, why: "replaces child_process's functions with the wrappers that fail one call; no limit of its own" },
  { file: "test/eval/selftest.mjs", text: "runEval(spawnRun,", count: 4, why: "hands spawn to runEval, whose call has no timeout option: its own timer kills the run's process tree with SIGKILL" },
  { file: "test/reference/npm.mjs", text: "    req,", count: 1, why: "hands on a createRequire loader rooted in npm's own folder, to load npm's modules (arborist, pacote); nothing loads child_process through it" },
  { file: "test/reference/pretooluse.mjs", text: 'execFileSync("git", [...quiet,', count: 4, why: "the options are a cwd and an environment (`at`, a name the file declares twice, so the reader does not resolve it); no limit" },
];

/**
 * The problems of a file the allow list does not cover: an entry covers an `unreadable` call on a line holding its
 * text, never a call with a limit and no kill signal. Each call an entry covers is counted in `used`.
 * @param {string} file @param {string} text @param {import("./kill-signal.mjs").Problem[]} problems
 * @param {typeof ALLOWED} allowed @param {Map<number, number>} used @returns {string[]}
 */
function unallowed(file, text, problems, allowed, used) {
  const lines = text.split("\n");
  const out = [];
  for (const p of problems) {
    const at = allowed.findIndex((a) => a.file === file && lines[p.line - 1].includes(a.text));
    if (p.verdict === "unreadable" && at >= 0) used.set(at, (used.get(at) ?? 0) + 1);
    else out.push(`${file}:${p.line}: ${p.verdict}: ${p.why}`);
  }
  return out;
}

/**
 * The entries that excused another number of calls than they pin: none is stale, and none excuses a call written
 * alike later. @param {typeof ALLOWED} allowed @param {Map<number, number>} used
 */
const stale = (allowed, used) => allowed.flatMap((a, k) => ((used.get(k) ?? 0) === a.count ? [] : [`${a.file}: ${a.text}: excuses ${used.get(k) ?? 0}, pins ${a.count}`]));

/** The tracked and new JavaScript files of the tree. */
const sources = () =>
  git(["-c", "core.quotePath=false", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: ROOT })
    .split("\0")
    .filter((f) => /\.(mjs|cjs|js)$/.test(f));

const IMPORT = 'import { spawn, spawnSync, execFile, execFileSync, execSync, exec, fork } from "node:child_process";\n';

/** Calls that need no change: a limit with its kill signal, no limit, or no call of node's at all. */
const ACCEPT = {
  "limit and kill signal": 'spawnSync("git", ["x"], { timeout: 5, killSignal: "SIGKILL" });',
  "no limit": 'spawnSync("git", ["x"], { encoding: "utf8" });',
  "no options": 'spawnSync("git", ["x"]);',
  "no arguments past the program": 'spawnSync("git");',
  "a spread before both": 'execFileSync("git", args, { ...opts, timeout: limit, killSignal: "SIGKILL" });',
  "a spread after a named kill signal": 'execFileSync("git", args, { timeout: limit, killSignal: "SIGKILL", ...opts });',
  "options held in a constant": 'const O = { timeout: 1, killSignal: "SIGKILL" };\nspawnSync("a", [], O);',
  "a constant spread with the kill signal beside it": 'const L = { timeout: 1 };\nspawnSync("a", [], { ...L, killSignal: "SIGKILL" });',
  "a constant spread with neither": 'const L = { encoding: "utf8" };\nspawnSync("a", [], { ...L });',
  "an argument list held in a constant": 'const A = ["x"];\nspawnSync("a", A);',
  "an argument list built by a call, two arguments": 'spawnSync("a", ["-c", x].concat(y));',
  "a regular expression's exec": 'const m = /x/.exec(s);\nm.exec(t);',
  "a call in a comment": '// spawnSync("a", [], { timeout: 1 })\n/* execSync("x", { timeout: 1 }) */',
  "a call in a string": 'const s = \'spawnSync("a", [], { timeout: 1 })\';\nconst d = "execSync(\\"x\\", { timeout: 1 })";\nconst t = `spawn("a", [], { timeout: 1 })`;',
  "a namespace call with both": 'import * as cp from "node:child_process";\ncp.spawnSync("a", [], { timeout: 1, killSignal: "SIGKILL" });',
  "execSync with both": 'execSync("ls", { timeout: 1, killSignal: "SIGKILL" });',
  "a function of the same name not imported from node": 'function spawnSync(a, b, c) {}\nspawnSync("a", [], { timeout: 1 });',
  "a division beside a call": 'const half = n / 2;\nspawnSync("a", [], { timeout: n / 2, killSignal: "SIGKILL" });',
  "a regular expression holding a quote and a slash": 'const re = /["/]/g;\nspawnSync("a", [], { timeout: 1, killSignal: "SIGKILL" });',
  "a template with a call inside, with both": 'const t = `${spawnSync("a", [], { timeout: 1, killSignal: "SIGKILL" }).stdout}`;',
  "a property named like a call": 'const o = { spawnSync: 1 };\no.spawnSync("a", [], { timeout: 1 });',
  "a require with both": 'const { spawnSync: run } = require("node:child_process");\nrun("a", [], { timeout: 1, killSignal: "SIGKILL" });',
  "an alias called with both": 'const run = spawnSync;\nrun("a", [], { timeout: 1, killSignal: "SIGKILL" });',
  "a default alias with no limit": 'function f(run = spawnSync) { return run("a", []); }',
  "a promisified alias with both": 'const run = promisify(execFile);\nawait run("a", [], { timeout: 1, killSignal: "SIGKILL" });',
  "exec with a callback only": 'exec("x", (e, out) => use(out));\nexecFile("x", ["y"], function (e) {});',
  "an abort signal with a kill signal": 'spawn("a", [], { signal: AbortSignal.timeout(1000), killSignal: "SIGKILL" });',
  "a kill signal held in a constant": 'const SIG = "SIGKILL";\nspawnSync("a", [], { timeout: 1, killSignal: SIG });',
  "a shorthand kill signal from a constant": 'const killSignal = "SIGKILL";\nspawnSync("a", [], { timeout: 1, killSignal });',
  "a createRequire loader with both": 'import { createRequire } from "node:module";\nconst req = createRequire(import.meta.url);\nconst { spawnSync: run } = req("node:child_process");\nrun("a", [], { timeout: 1, killSignal: "SIGKILL" });',
  "require's own properties and a loader for another module": 'const p = require.resolve("x");\nconst fs = require("node:fs");',
  "the module's name as a plain string": 'const M = new Set(["child_process", "node:child_process"]);\nif (M.has("child_process")) use("child_process");',
  "a cast constant with both": 'const O = { timeout: 1, killSignal: "SIGKILL" };\nspawnSync("a", [], /** @type {any} */ (O));',
};

/** Calls the gate refuses: a limit with no kill signal, or options it cannot read whole. */
const REJECT = {
  "limit, no kill signal": ['spawnSync("git", ["x"], { timeout: 5 });', ["no-kill-signal"]],
  "a shorthand limit": ['execFileSync("git", args, { encoding: "utf8", timeout });', ["no-kill-signal"]],
  "a quoted key": ['spawnSync("a", [], { "timeout": 1 });', ["no-kill-signal"]],
  "an async spawn": ['spawn("a", [], { timeout: 1 });', ["no-kill-signal"]],
  "execSync": ['execSync("x", { timeout: 1 });', ["no-kill-signal"]],
  "exec with a callback": ['exec("x", { timeout: 1 }, () => {});', ["no-kill-signal"]],
  "execFile with a callback": ['execFile("x", ["y"], { timeout: 1 }, () => {});', ["no-kill-signal"]],
  "fork": ['fork("m.mjs", [], { timeout: 1 });', ["no-kill-signal"]],
  "a constant spread that brings the limit": ['const L = { timeout: 1 };\nspawnSync("a", [], { ...L });', ["no-kill-signal"]],
  "options held in a constant": ['const O = { timeout: 1 };\nspawnSync("a", [], O);', ["no-kill-signal"]],
  "a spread of something unread": ['spawnSync("a", [], { ...opts });', ["unreadable"]],
  "a spread beside a limit": ['spawnSync("a", [], { timeout: 1, ...extra });', ["no-kill-signal"]],
  "options in a parameter": ['function f(opts) { return spawnSync("a", [], opts); }', ["unreadable"]],
  "two arguments, the second unread": ['function f(more) { return spawnSync("a", more); }', ["unreadable"]],
  "a computed key": ['spawnSync("a", [], { [k]: 1 });', ["unreadable"]],
  "options built by a call": ['spawnSync("a", [], make());', ["unreadable"]],
  "a constant declared twice": ['const O = { encoding: "utf8" };\n{ const O = { timeout: 1 }; spawnSync("a", [], O); }', ["unreadable"]],
  "a renamed import": ['import { spawnSync as s } from "node:child_process";\ns("a", [], { timeout: 1 });', ["no-kill-signal"]],
  "a namespace import": ['import * as cp from "node:child_process";\ncp.execSync("x", { timeout: 1 });', ["no-kill-signal"]],
  "a default import": ['import cp from "child_process";\ncp.spawnSync("x", [], { timeout: 1 });', ["no-kill-signal"]],
  "a dynamic import": ['const { spawnSync } = await import("node:child_process");\nspawnSync("x", [], { timeout: 1 });', ["no-kill-signal"]],
  "a require": ['const { execFileSync } = require("child_process");\nexecFileSync("x", [], { timeout: 1 });', ["no-kill-signal"]],
  "an alias": ['const run = spawnSync;\nrun("a", [], { timeout: 1 });', ["no-kill-signal"]],
  "a default alias": ['function f(run = spawnSync) { return run("a", [], { timeout: 1 }); }', ["no-kill-signal"]],
  "a destructured default alias": ['function f({ spawnRun = spawn } = {}) { return spawnRun("a", [], { timeout: 1 }); }', ["no-kill-signal"]],
  "a promisified alias": ['const run = promisify(execFile);\nawait run("a", [], { timeout: 1 });', ["no-kill-signal"]],
  "a promisified call": ['await promisify(execFile)("a", [], { timeout: 1 });', ["no-kill-signal"]],
  "a cast constant": ['const O = { timeout: 1 };\nspawnSync("a", [], /** @type {any} */ (O));', ["no-kill-signal"]],
  "the function passed to a call": ['use(spawnSync);', ["unreadable"]],
  "an alias passed on": ['const run = spawnSync;\nuse(run);', ["unreadable"]],
  "a namespace's function as an alias": ['import * as cp from "node:child_process";\nconst run = cp.execFileSync;\nrun("a", [], { timeout: 1 });', ["no-kill-signal"]],
  "a default destructured from a dynamic import": ['const { default: cp } = await import("node:child_process");\ncp.spawnSync("x", [], { timeout: 1 });', ["no-kill-signal"]],
  "the namespace itself as a value": ['import * as cp from "node:child_process";\nuse(cp);', ["unreadable"]],
  "a dynamic import not destructured": ['const cp = await import("node:child_process");\ncp.spawnSync("x", [], { timeout: 1 });', ["no-kill-signal"]],
  "a dynamic import read some other way": ['use(await import("node:child_process"));', ["unreadable"]],
  "a template with a call inside": ['const t = `${spawnSync("a", [], { timeout: 1 }).stdout}`;', ["no-kill-signal"]],
  "a kill signal named undefined": ['spawnSync("a", [], { timeout: 1, killSignal: undefined });', ["no-kill-signal"]],
  "the function stored in a property": ['holder.run = spawnSync;\nuse(1);', ["unreadable"]],
  "an import by a string name": ['import { "spawnSync" as run } from "node:child_process";\nrun("a", [], { timeout: 1 });', ["unreadable"]],
  "options in a let": ['let O = { encoding: "utf8" };\nO = { timeout: 1 };\nspawnSync("a", [], O);', ["unreadable"]],
  "a constant whose value goes on past its literal": ['const O = { encoding: "utf8" } && more;\nspawnSync("a", [], O);', ["unreadable"]],
  "a division after an index, then a call on the line": ['const r = a[0] / 2; spawnSync("a", [], { timeout: 1 });', ["no-kill-signal"]],
  "an abort signal": ['spawn("a", [], { signal: AbortSignal.timeout(1000) });', ["no-kill-signal"]],
  "a kill signal read from a parameter's field": ['function f(o) { return spawnSync("a", [], { timeout: 1, killSignal: o.killSignal }); }', ["unreadable"]],
  "a shorthand kill signal from a parameter": ['function f(killSignal) { return spawnSync("a", [], { timeout: 1, killSignal }); }', ["unreadable"]],
  "a kill signal in a let": ['let SIG = "SIGKILL";\nspawnSync("a", [], { timeout: 1, killSignal: SIG });', ["unreadable"]],
  "a kill signal that is not a string": ['spawnSync("a", [], { timeout: 1, killSignal: 9 });', ["unreadable"]],
  "a createRequire loader": ['import { createRequire } from "node:module";\nconst req = createRequire(import.meta.url);\nconst { spawnSync } = req("node:child_process");\nspawnSync("a", [], { timeout: 1 });', ["no-kill-signal"]],
  "createRequire called inline": ['import module from "node:module";\nconst cp = module.createRequire(import.meta.url)("node:child_process");\ncp.execSync("x", { timeout: 1 });', ["no-kill-signal"]],
  "getBuiltinModule": ['const { execFileSync } = process.getBuiltinModule("node:child_process");\nexecFileSync("x", [], { timeout: 1 });', ["no-kill-signal"]],
  "a call of another call's result": ['const cp = load()("node:child_process");\ncp.execSync("x", { timeout: 1 });', ["unreadable"]],
  "a loader's result passed on": ['import { createRequire } from "node:module";\nconst req = createRequire(import.meta.url);\nuse(req("node:child_process"));', ["unreadable"]],
  "getBuiltinModule as an optional call": ['const { spawnSync } = process.getBuiltinModule?.("node:child_process");\nspawnSync("a", [], { timeout: 1 });', ["no-kill-signal"]],
  "getBuiltinModule through an optional member": ['const { spawnSync } = process?.getBuiltinModule("node:child_process");\nspawnSync("a", [], { timeout: 1 });', ["no-kill-signal"]],
  "require called optionally": ['const { spawnSync } = require?.("node:child_process");\nspawnSync("a", [], { timeout: 1 });', ["no-kill-signal"]],
  "require renamed": ['const r = require;\nconst { spawnSync } = r("child_process");\nspawnSync("a", [], { timeout: 1 });', ["unreadable"]],
  "getBuiltinModule renamed": ['const g = process.getBuiltinModule;\nconst { spawnSync } = g("child_process");\nspawnSync("a", [], { timeout: 1 });', ["unreadable"]],
  "a loader renamed": ['import { createRequire } from "node:module";\nconst req = createRequire(import.meta.url);\nconst load = req;\nconst { spawnSync } = load("child_process");\nspawnSync("a", [], { timeout: 1 });', ["unreadable"]],
  "a loader in an object": ['import { createRequire } from "node:module";\nconst m = { req: createRequire(import.meta.url) };\nconst { spawnSync } = m.req("child_process");\nspawnSync("a", [], { timeout: 1 });', ["unreadable"]],
  "createRequire renamed on import": ['import { createRequire as cr } from "node:module";\nconst req = cr(import.meta.url);\nconst { spawnSync } = req("child_process");\nspawnSync("a", [], { timeout: 1 });', ["unreadable"]],
  "createRequire renamed": ['import { createRequire } from "node:module";\nconst cr = createRequire;\nconst req = cr(import.meta.url);\nconst { spawnSync } = req("child_process");\nspawnSync("a", [], { timeout: 1 });', ["unreadable"]],
  "a loader assigned later": ['import { createRequire } from "node:module";\nlet req;\nreq = createRequire(import.meta.url);\nconst { spawnSync } = req("child_process");\nspawnSync("a", [], { timeout: 1 });', ["no-kill-signal"]],
  "a call the reader cannot close": ['spawnSync("a", [], { timeout: 1 ', ["unreadable"]],
  "two calls, the second line": ['spawnSync("a", [], { timeout: 1, killSignal: "SIGKILL" });\nspawnSync("a", [], { timeout: 1 });', ["no-kill-signal@2"]],
};

/** @param {string} source */
const verdicts = (source) => limitProblems(source).map((p) => p.verdict);

test("kill signal: the reader passes every call of the accept corpus", () => {
  for (const [name, body] of Object.entries(ACCEPT)) {
    const source = body.includes("child_process") || body.startsWith("function spawnSync") ? body : IMPORT + body;
    assert.deepEqual(limitProblems(source), [], name);
  }
});

test("kill signal: the reader refuses every call of the reject corpus, each at its line", () => {
  for (const [name, [body, want]] of Object.entries(REJECT)) {
    const own = body.includes("child_process");
    const source = own ? body : IMPORT + body;
    const shift = own ? 0 : 1;
    const got = limitProblems(source);
    const expected = want.map((w) => w.split("@")[0]);
    assert.deepEqual(got.map((p) => p.verdict), expected, name);
    for (const [i, w] of want.entries()) if (w.includes("@")) assert.equal(got[i].line, Number(w.split("@")[1]) + shift, `${name}: line`);
  }
});

test("kill signal: the allow list covers an unreadable call on its line only, never a limit with no kill signal, and says an entry that excuses another number than it pins", () => {
  const allowed = [{ file: "a.mjs", text: "const run =", count: 1, why: "x" }, { file: "a.mjs", text: "gone", count: 1, why: "x" }, { file: "a.mjs", text: "const go", count: 1, why: "x" }];
  const text = 'import { spawnSync } from "node:child_process";\nconst run = (o) => spawnSync("a", [], o);\nspawnSync("a", [], { timeout: 1 });\nconst go = (o) => spawnSync("b", [], o);\nconst go2 = (o) => spawnSync("c", [], o);\n';
  /** @type {Map<number, number>} */
  const used = new Map();
  const left = unallowed("a.mjs", text, limitProblems(text), allowed, used);
  assert.deepEqual(left, ["a.mjs:3: no-kill-signal: spawnSync has a time limit and no killSignal"]);
  assert.deepEqual([...used], [[0, 1], [2, 2]]);
  assert.deepEqual(stale(allowed, used), ["a.mjs: gone: excuses 0, pins 1", "a.mjs: const go: excuses 2, pins 1"]);
  // A limit with no kill signal on an allowed line is still refused.
  const limited = 'import { spawnSync } from "node:child_process";\nspawnSync("const run =", [], { timeout: 1 });\n';
  assert.equal(unallowed("a.mjs", limited, limitProblems(limited), allowed, new Map()).length, 1);
  // Another file's entry covers nothing here.
  assert.equal(unallowed("b.mjs", text, limitProblems(text), allowed, new Map()).length, 4);
});

test("kill signal: every call in the tree with a time limit names its kill signal, and every call the reader cannot read is allowed by name", () => {
  const files = sources();
  assert.ok(files.includes("plugin/core/git.mjs") && files.includes("test/shell-box.mjs"), "the tree's files were not listed");
  /** @type {Map<number, number>} */
  const used = new Map();
  const refused = [];
  let calls = 0;
  for (const file of files) {
    const text = readFileSync(join(ROOT, file), "utf8");
    calls += (text.match(/killSignal/g) ?? []).length;
    refused.push(...unallowed(file, text, limitProblems(text), ALLOWED, used));
  }
  assert.deepEqual(refused, []);
  assert.deepEqual(stale(ALLOWED, used), [], "an allowed entry that matches no unreadable call");
  assert.ok(calls > 8, `${calls} kill signals read in the tree`);
});

/**
 * The wrapped runs: a limit that wraps another program (the box's sandbox-exec, unshare or shell, the parser's
 * sandbox-exec, the reference command a user names) against a stand-in that ignores SIGTERM. The stand-in records its
 * PID, would write `late` after LATE_S and then holds on for HOLD_S: a run that ends near its limit, with no `late`
 * and the PID gone, was bounded by it. Measured on Node 22.23.4 (macOS): with no kill signal a spawnSync waited for
 * such a child to end on its own, and SIGKILL to a shell left a process the shell had started running (not by a test: no record).
 */
const LATE_S = 5;
const HOLD_S = 30;
const SLEEP = ["/bin/sleep", "/usr/bin/sleep"].find((p) => existsSync(p));

/** The stand-in's shell lines: ignore SIGTERM (kept across exec), say its PID, wait, write `late`, hold on. @param {string} dir */
const deafLines = (dir) => `trap '' TERM\necho $$ > "${dir}/pid"\n'${SLEEP}' ${LATE_S}\necho late > "${dir}/late"\nexec '${SLEEP}' ${HOLD_S}\n`;

/**
 * Waits until the stand-in's `late` would have been written, then says what is left: `late` written, and the PID
 * still running (null where the PID is a namespace's own and means nothing outside it).
 * @param {string} dir @param {number} start @param {boolean} [pidReadable]
 */
async function leftOf(dir, start, pidReadable = true) {
  const wait = LATE_S * 1000 + 1500 - (performance.now() - start);
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  assert.ok(existsSync(join(dir, "pid")), "the stand-in had not started at the limit");
  const pid = Number(readFileSync(join(dir, "pid"), "utf8"));
  assert.ok(pid > 1, "the stand-in's PID");
  return { late: existsSync(join(dir, "late")), running: pidReadable ? !waitGone(pid, 2000) : null };
}

/**
 * The limits a wrapped run is tried with, in order. A limit counts from the spawn, not from the stand-in's start: on a
 * loaded machine a program can need more than the first limit to write its PID, and the run then says nothing about
 * the stop (cycle 98: the reads record, load about 6). The longest stays well under LATE_S.
 */
const START_LIMITS = [2000, 3500];

/**
 * Runs a wrapped run (`go` does one with the limit it is given) until one in which the stand-in started, which it
 * has by its PID file in `dir`, and gives that run to be judged. A run whose stand-in never started is closed and
 * counted, never judged: that outcome is no pass and no failure of the stop. A judged run is never run again. When no
 * limit saw the stand-in start, the test fails and says that, not a stop it never saw.
 * @template {{ dir: string, close(): void }} R
 * @param {(limit: number) => R} go @returns {R}
 */
function startedRun(go) {
  const missed = [];
  for (const limit of START_LIMITS) {
    const run = go(limit);
    if (existsSync(join(run.dir, "pid"))) return run;
    run.close();
    missed.push(limit);
  }
  throw new assert.AssertionError({ message: `the stand-in did not start within ${missed.join(" ms nor ")} ms (limit counted from the spawn): this machine is too slow to judge the stop` });
}

/**
 * One run of the parser's child with a stand-in sandbox that waits `lateStart` seconds before it starts as deafLines
 * says, under `limit` milliseconds. The variables test/hermetic.mjs asks of every child go in, as the reference test
 * gives them. @param {number} limit @param {number} lateStart
 */
function lexRun(limit, lateStart) {
  const env = Object.fromEntries(["HOME", "XDG_CONFIG_HOME", "GIT_CONFIG_GLOBAL", "GIT_CEILING_DIRECTORIES", "TZ", "LC_ALL", "GIT_CONFIG_NOSYSTEM"].map((k) => [k, process.env[k] ?? ""]));
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "en-ks-lex-")));
  const sandbox = join(dir, "sandbox-exec");
  writeFileSync(sandbox, `#!/bin/sh\n${lateStart ? `'${SLEEP}' ${lateStart}\n` : ""}${deafLines(dir)}`, { mode: 0o755 });
  const start = performance.now();
  /** @type {unknown} */
  let thrown;
  try { lexInChild("export class Lexer {}", ["x"], { env, sandbox, node: "24.0.0", ms: limit }); } catch (err) { thrown = err; }
  return { dir, start, took: performance.now() - start, thrown, close: () => rmSync(dir, { recursive: true, force: true }) };
}

test("kill signal: a wrapped run whose stand-in starts after the first limit is judged on a longer one, and one that never starts is said so, not judged", async () => {
  assert.ok(SLEEP, "this test needs sleep");
  // The stand-in starts 2.5 s late: the first limit (2 s) ends it unseen, the second (3.5 s) sees its PID.
  const late = startedRun((limit) => lexRun(limit, 2.5));
  try {
    assert.ok(late.took >= START_LIMITS[1] - 100, `${Math.round(late.took)} ms: the judged run was the first, which cannot have seen the stand-in`);
    const pid = Number(readFileSync(join(late.dir, "pid"), "utf8"));
    assert.ok(pid > 1, "the stand-in's PID");
    assert.equal(waitGone(pid, 2000), true, "the stand-in still runs");
  } finally {
    late.close();
  }
  // A stand-in that starts past every limit: the test says so and judges no stop.
  /** @type {{ close(): void }[]} */
  const made = [];
  assert.throws(
    () => startedRun((limit) => { const r = lexRun(limit, 4); made.push(r); return r; }),
    /the stand-in did not start within 2000 ms nor 3500 ms \(limit counted from the spawn\): this machine is too slow to judge the stop/,
  );
  assert.equal(made.length, START_LIMITS.length);
});

test("kill signal: a box run past its limit ends near it, and a stand-in that ignores SIGTERM goes with it", async () => {
  assert.ok(SLEEP, "this test needs sleep");
  // A sleeper of this test's own, in a group of its own: the run's group stop must not reach it.
  const outside = spawn(/** @type {string} */ (SLEEP), [String(HOLD_S)], { detached: true, stdio: "ignore" });
  /** @type {{ close(): void } | undefined} */
  let kept;
  try {
    const one = startedRun((limit) => {
      const box = shellBox("en-ks-box-", { stands: { deaf: deafLines("$BOX") }, real: [], limit });
      const start = performance.now();
      /** @type {unknown} */
      let thrown;
      try { box.run("deaf; deaf"); } catch (err) { thrown = err; }
      return { dir: box.box, start, took: performance.now() - start, thrown, box, close: () => box.close() };
    });
    kept = one;
    assert.match(String(/** @type {Error} */ (one.thrown)?.message), /did not end/);
    assert.ok(one.took < LATE_S * 1000, `${Math.round(one.took)} ms: the run waited for the stand-in`);
    // In a namespace the stand-in's $$ is the namespace's PID, which names another process outside.
    const left = await leftOf(one.dir, one.start, one.box.fence !== "namespace");
    assert.equal(left.late, false, "the stand-in went on past the run's limit");
    assert.notEqual(left.running, true, "the stand-in still runs");
    assert.ok(outside.pid && alive(outside.pid), "the group stop reached a process outside the run");
  } finally {
    outside.kill("SIGKILL");
    kept?.close();
  }
});

test("kill signal: a run Node stops for its output past the buffer takes its group with it", async () => {
  assert.ok(SLEEP, "this test needs sleep");
  const head = ["/usr/bin/head", "/bin/head"].find((p) => existsSync(p));
  assert.ok(head, "this test needs head");
  const box = shellBox("en-ks-buf-", { stands: { deaf: deafLines("$BOX") }, real: ["head"], limit: 20_000 });
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "en-ks-buf-")));
  try {
    // The stand-in has said its PID before the output passes the box's 1 MB buffer.
    const start = performance.now();
    assert.throws(() => box.run(`deaf & while [ ! -s '${box.box}/pid' ]; do :; done; head -c 2000000 /dev/zero; wait`), /did not end/);
    const left = await leftOf(box.box, start, box.fence !== "namespace");
    assert.equal(left.late, false, "the box's stand-in went on after its run was stopped");
    assert.notEqual(left.running, true, "the box's stand-in still runs");
    writeFileSync(join(dir, "deaf"), `#!/bin/sh\n${deafLines(dir)}`, { mode: 0o755 });
    const at = performance.now();
    const r = inFence(["/bin/sh", "-c", `'${dir}/deaf' & while [ ! -s '${dir}/pid' ]; do :; done; '${head}' -c 5000 /dev/zero; wait`], { keep: [dir], limit: 20_000, maxBuffer: 1000, encoding: "utf8" });
    assert.equal(/** @type {NodeJS.ErrnoException} */ (r.error)?.code, "ENOBUFS");
    const fenced = await leftOf(dir, at, fenceName() !== "namespace");
    assert.equal(fenced.late, false, "the fenced stand-in went on after its run was stopped");
    assert.notEqual(fenced.running, true, "the fenced stand-in still runs");
  } finally {
    box.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("kill signal: a test's own command in the boundary past its limit ends near it, the stand-in with it", async () => {
  assert.ok(SLEEP, "this test needs sleep");
  /** @type {{ close(): void } | undefined} */
  let kept;
  try {
    const one = startedRun((limit) => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "en-ks-fence-")));
      writeFileSync(join(dir, "deaf"), `#!/bin/sh\n${deafLines(dir)}`, { mode: 0o755 });
      const start = performance.now();
      const r = inFence(["/bin/sh", "-c", `'${dir}/deaf'; true`], { keep: [dir], limit, encoding: "utf8" });
      return { dir, start, took: performance.now() - start, signal: r.signal, close: () => rmSync(dir, { recursive: true, force: true }) };
    });
    kept = one;
    assert.equal(one.signal, "SIGKILL");
    assert.ok(one.took < LATE_S * 1000, `${Math.round(one.took)} ms: the run waited for the stand-in`);
    const left = await leftOf(one.dir, one.start, fenceName() !== "namespace");
    assert.equal(left.late, false, "the stand-in went on past the run's limit");
    assert.notEqual(left.running, true, "the stand-in still runs");
  } finally {
    kept?.close();
  }
});

test("kill signal: the parser's sandbox past its limit is stopped, a sandbox that ignores SIGTERM too", async () => {
  assert.ok(SLEEP, "this test needs sleep");
  /** @type {{ close(): void } | undefined} */
  let kept;
  try {
    const one = startedRun((limit) => lexRun(limit, 0));
    kept = one;
    assert.match(String(/** @type {Error} */ (one.thrown)?.message), /the parser's child failed \(spawnSync \S+ ETIMEDOUT\)/);
    assert.ok(one.took < LATE_S * 1000, `${Math.round(one.took)} ms: the run waited for the stand-in`);
    const left = await leftOf(one.dir, one.start);
    // The stand-in's shell is the child: SIGKILL ends it, and the sleep it waits on with it only when the group goes.
    assert.equal(left.running, false, "the stand-in still runs");
  } finally {
    kept?.close();
  }
});

test("kill signal: a reference command's group gets SIGTERM at the impact table's limit, then SIGKILL; a command that ends first is its own result, and what it left is stopped", async () => {
  const perl = ["/usr/bin/perl", "/bin/perl"].find((p) => existsSync(p));
  assert.ok(perl, "this test needs perl");
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "en-ks-ref-")));
  // `cleans` and `deaf`: the command waits on its worker past the limit. `left`: the command ends at once and leaves the
  // worker in its group, holding the command's output; `quiet`: the same with the worker's output elsewhere;
  // `daemon`: the worker leaves the group (setsid) and holds the output.
  const WORKERS = ["cleans", "deaf", "left", "quiet", "daemon"];
  try {
    const repo = join(dir, "repo");
    mkdirSync(join(repo, ".ennyn"), { recursive: true });
    git(["init", "-q"], { cwd: repo });
    for (const worker of WORKERS) {
      const w = join(dir, worker);
      mkdirSync(w);
      const trap = worker === "deaf" ? "trap '' TERM" : `trap 'rm -f "${w}/lock"; exit 0' TERM`;
      // A worker the command starts and does not exec: a SIGKILL to the command alone would leave it running.
      writeFileSync(join(w, "worker.sh"), `#!/bin/sh\necho $$ > '${w}/pid'\n: > '${w}/lock'\n${trap}\nwhile :; do '${SLEEP}' 1; done\n`, { mode: 0o755 });
      const start = {
        cleans: `/bin/sh '${w}/worker.sh'`,
        deaf: `/bin/sh '${w}/worker.sh'`,
        left: `/bin/sh '${w}/worker.sh' &`,
        quiet: `/bin/sh '${w}/worker.sh' >/dev/null 2>&1 &`,
        daemon: `'${perl}' -MPOSIX -e 'POSIX::setsid(); exec "/bin/sh", "${w}/worker.sh"' &`,
      }[worker];
      const waits = ["cleans", "deaf"].includes(worker) ? "" : `\nwhile [ ! -s '${w}/pid' ]; do :; done`;
      writeFileSync(join(w, "ref.sh"), `${start}${waits}\necho done-$1\n`);
      writeFileSync(join(repo, ".ennyn", "config.json"), JSON.stringify({ impact: { referenceCommand: `/bin/sh ${w}/ref.sh {symbol}`, referenceTimeout: 1 } }));
      const at = performance.now();
      const r = spawnSync(process.execPath, [join(ROOT, "plugin", "scripts", "ennyn.mjs"), "impact", "--symbol", "add", "--files", "a.js"], { cwd: repo, encoding: "utf8", timeout: HOLD_S * 2000, killSignal: "SIGKILL" });
      const took = performance.now() - at;
      const s1 = String(r.stdout.split("\n").find((l) => l.startsWith("| S1 ")));
      if (worker === "cleans" || worker === "deaf") assert.match(s1, /timed out after 1 s/, `${worker}: ${r.stderr}`);
      else {
        // The command's own end and output, never a timeout.
        assert.match(s1, /references: done-add/, `${worker}: ${r.stderr}`);
        assert.doesNotMatch(s1, /timed out/, worker);
      }
      // The group's own SIGKILL ends it by the grace; the runner's own limit, 10 s past the grace, would end it later.
      assert.ok(took < 1000 + REFERENCE_GRACE_MS + 8000, `${worker}: ${Math.round(took)} ms: the table waited for the worker`);
      if (worker === "daemon") continue;
      const pid = Number(readFileSync(join(w, "pid"), "utf8"));
      assert.ok(pid > 1 && waitGone(pid, 2000), `${worker}: the worker still runs`);
      if (worker !== "deaf") assert.equal(existsSync(join(w, "lock")), false, `${worker}: the worker was not let clean up on SIGTERM`);
    }
  } finally {
    // A worker loops until stopped: one a failed run left, and the daemon, which nothing here reaches, are stopped
    // here by the PID each wrote.
    for (const worker of WORKERS) {
      const at = join(dir, worker, "pid");
      const pid = existsSync(at) ? Number(readFileSync(at, "utf8")) : 0;
      if (pid > 1 && alive(pid)) process.kill(pid, "SIGKILL");
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The runner the impact table and `ennyn lock` run their commands through. */
const RUNNER = join(ROOT, "plugin", "impact", "reference-run.mjs");

/** What the runner said on fd 3, by line. @param {string | null | undefined} text */
const saidLines = (text) => String(text ?? "").split("\n").filter(Boolean);

test("kill signal: a reference runner asked to stop right after it started the command stops the command too", async () => {
  // A stand-in of the runner that waits right after its spawn, so the stop lands between the command's start and
  // whatever the runner does next: there the runner must already be holding its stop signals.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "en-ks-race-")));
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let runner;
  try {
    let text = readFileSync(RUNNER, "utf8");
    const edits = /** @type {[string | RegExp, string][]} */ ([
      ['import { writeSync } from "node:fs";', 'import { writeFileSync, writeSync } from "node:fs";'],
      ['"../core/git.mjs"', JSON.stringify(new URL("../plugin/core/git.mjs", import.meta.url).href)],
      [/(const child = spawn\(program, [^\n]*\n)/, `$1{ writeFileSync(${JSON.stringify(join(dir, "spawned"))}, ""); const t = Date.now(); while (Date.now() - t < 1500); }\n`],
    ]);
    for (const [from, to] of edits) {
      const next = text.replace(from, to);
      assert.notEqual(next, text, `the stand-in's edit no longer applies: ${from}`);
      text = next;
    }
    writeFileSync(join(dir, "runner.mjs"), text);
    // The command says its pid and holds on 20 s: one a failed run leaves ends by itself, and is stopped below.
    const command = `echo $$ > '${dir}/pid'; exec '${SLEEP}' 20`;
    runner = spawn(process.execPath, [join(dir, "runner.mjs"), "30000", "500", "/bin/sh", "-c", command], { stdio: ["ignore", "ignore", "ignore", "pipe"] });
    let said = "";
    runner.stdio[3]?.on("data", (b) => (said += b));
    const ended = new Promise((resolve) => runner?.on("exit", (code, signal) => resolve({ code, signal })));
    const at = performance.now();
    while (!existsSync(join(dir, "spawned")) && performance.now() - at < 10_000) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(existsSync(join(dir, "spawned")), "the stand-in never started the command");
    runner.kill("SIGTERM");
    const end = await Promise.race([ended, new Promise((resolve) => setTimeout(() => resolve("still running"), 10_000))]);
    assert.deepEqual(end, { code: 0, signal: null }, "the runner died of the stop instead of stopping its command");
    const lines = saidLines(said);
    assert.match(lines[0] ?? "", /^pid \d+$/);
    assert.equal(lines[1], "interrupted SIGTERM");
    const pid = Number(readFileSync(join(dir, "pid"), "utf8"));
    assert.ok(pid > 1 && waitGone(pid, 2000), "the command still runs");
  } finally {
    if (runner?.exitCode === null && runner.signalCode === null) runner.kill("SIGKILL");
    const at = join(dir, "pid");
    const pid = existsSync(at) ? Number(readFileSync(at, "utf8")) : 0;
    if (pid > 1 && alive(pid)) process.kill(pid, "SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
});

test("kill signal: an end before the reference limit is the command's own, though what it left holds its output past the limit", (t) => {
  // The command starts a holder in its group that keeps the output pipe open, and ends DELAY_MS later; the limit
  // falls after that end, inside the time the runner gives the output to settle (500 ms).
  const DELAY_MS = 100;
  const LIMIT_MS = DELAY_MS + 450;
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "en-ks-settle-")));
  try {
    const script = [
      `const c = require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], { stdio: ["ignore", "inherit", "inherit"] });`,
      `require("fs").writeFileSync(${JSON.stringify(join(dir, "holder"))}, String(c.pid));`,
      "c.unref();",
      `setTimeout(() => require("fs").writeFileSync(${JSON.stringify(join(dir, "ended"))}, String(Date.now())), ${DELAY_MS});`,
    ].join("\n");
    let decided = 0;
    // A loaded machine may start the command so late that it ends past the limit: such a try decides nothing.
    for (let k = 0; k < 3 && decided === 0; k++) {
      rmSync(join(dir, "ended"), { force: true });
      const before = Date.now();
      const r = spawnSync(process.execPath, [RUNNER, String(LIMIT_MS), "500", process.execPath, "-e", script], { stdio: ["ignore", "pipe", "pipe", "pipe"], encoding: "utf8", timeout: 20_000, killSignal: "SIGKILL" });
      assert.equal(r.error, undefined, String(r.error));
      const lines = saidLines(r.output[3]);
      const endedAt = existsSync(join(dir, "ended")) ? Number(readFileSync(join(dir, "ended"), "utf8")) : Infinity;
      // The runner's limit starts after `before`, so a command that ended before `before + LIMIT_MS` ended before it.
      if (endedAt >= before + LIMIT_MS) {
        t.diagnostic(`try ${k + 1}: the command ended ${endedAt - before} ms after the start, past the limit; it decides nothing`);
        continue;
      }
      decided++;
      assert.deepEqual(lines.slice(1), ["exit 0", "left: stopped"], `the end said: ${lines.join(" | ")}`);
      const holder = Number(readFileSync(join(dir, "holder"), "utf8"));
      assert.ok(holder > 1 && waitGone(holder, 2000), "the holder still runs");
    }
    assert.equal(decided, 1, "no try ended its command before the limit");
  } finally {
    const at = join(dir, "holder");
    const pid = existsSync(at) ? Number(readFileSync(at, "utf8")) : 0;
    if (pid > 1 && alive(pid)) process.kill(pid, "SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Runs the runner on `/bin/sh -c script`; `onPid` is called once fd 3 names the command's group, `close` destroys the
 * runner's stdout or stderr at its first byte, `lagAt` pauses the reading of stdout for a turn once that many bytes
 * came. The run ends by itself: past `capMs` the runner gets SIGKILL, and the command's group (named on fd 3) is
 * stopped by the caller's finally.
 * @param {{ script: string, limitMs: number, graceMs: number, onPid?: (runner: import("node:child_process").ChildProcess) => void, close?: "stdout" | "stderr", lagAt?: number, capMs?: number }} o
 * @returns {Promise<{ code: number | null, signal: string | null, lines: string[], out: string, err: string, group: number, ms: number }>}
 */
function runnerRun({ script, limitMs, graceMs, onPid, close, lagAt = Infinity, capMs = 20_000 }) {
  return new Promise((resolve) => {
    const at = performance.now();
    const runner = spawn(process.execPath, [RUNNER, String(limitMs), String(graceMs), "/bin/sh", "-c", script], { stdio: ["ignore", "pipe", "pipe", "pipe"] });
    let said = "";
    let out = "";
    let err = "";
    let group = 0;
    runner.stdio[3]?.on("data", (b) => {
      said += b;
      const m = /^pid (\d+)$/m.exec(said);
      if (m && group === 0) {
        group = Number(m[1]);
        onPid?.(runner);
      }
    });
    if (close === "stdout") runner.stdout?.once("data", () => runner.stdout?.destroy());
    else {
      runner.stdout?.on("data", (b) => {
        out += b.toString("latin1");
        if (out.length < lagAt) return;
        lagAt = Infinity;
        runner.stdout?.pause();
        setTimeout(() => runner.stdout?.resume(), 0);
      });
    }
    if (close === "stderr") runner.stderr?.once("data", () => runner.stderr?.destroy());
    else runner.stderr?.on("data", (b) => (err += b.toString("latin1")));
    const cap = setTimeout(() => runner.kill("SIGKILL"), capMs);
    runner.on("close", (code, signal) => {
      clearTimeout(cap);
      resolve({ code, signal, lines: saidLines(said), out, err, group, ms: performance.now() - at });
    });
  });
}

/** Stops a group a runner named, left by a failed run: only groups these tests started. @param {number} group */
function stopLeft(group) {
  if (group <= 1) return;
  try {
    process.kill(-group, "SIGKILL");
  } catch {
    // The group is gone.
  }
}

/** Calls `fn` once `path` is there, or after 10 s without it. @param {string} path @param {() => void} fn */
function once(path, fn) {
  const at = performance.now();
  const look = setInterval(() => {
    if (!existsSync(path) && performance.now() - at < 10_000) return;
    clearInterval(look);
    fn();
  }, 10);
}

/** A shell loop that waits about `s` seconds in small sleeps, so a trap runs soon after its signal, and then ends. @param {number} s */
const napLoop = (s) => `i=0; while [ $i -lt ${s * 20} ]; do '${SLEEP}' 0.05; i=$((i+1)); done`;

test("kill signal: a reference runner says the command's own end, and passes both its streams on whole", async () => {
  const runs = [];
  try {
    const plain = await runnerRun({ script: "echo out; echo err >&2; exit 3", limitMs: 20_000, graceMs: 500 });
    runs.push(plain);
    assert.deepEqual(plain.lines.slice(1), ["exit 3"], "a command that left nothing has no `left` line");
    assert.equal(plain.out, "out\n");
    assert.equal(plain.err, "err\n");
    const killed = await runnerRun({ script: "kill -9 $$", limitMs: 20_000, graceMs: 500 });
    runs.push(killed);
    assert.deepEqual(killed.lines.slice(1), ["signal SIGKILL"]);
    // Much output written at once just before the end, read by a reader that lags near its end: all of it reaches the
    // reader before the runner ends (measured: on Linux a runner that exits without its flush lost up to 100 KB so).
    const big = await runnerRun({ script: "head -c 4000000 /dev/zero", limitMs: 20_000, graceMs: 500, lagAt: 3_700_000 });
    runs.push(big);
    assert.equal(big.out.length, 4_000_000, "the runner ended before its output was passed on");
    // Both streams outlive the command, held by processes it left: stdout closes first, stderr only once a later one
    // has written to it and ended. That late line is the command's output too, read before the end is said.
    const late = await runnerRun({ script: `( '${SLEEP}' 0.05 ) & ( '${SLEEP}' 0.2; echo late-err >&2 ) >/dev/null & exit 0`, limitMs: 20_000, graceMs: 500 });
    runs.push(late);
    assert.deepEqual(late.lines.slice(1), ["exit 0"], "the end was said before the open stream closed");
    assert.equal(late.err, "late-err\n");
  } finally {
    for (const r of runs) stopLeft(r.group);
  }
});

test("kill signal: a reference runner stopped by SIGINT, SIGHUP or SIGTERM says it once, and the limit does not take it over", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "en-ks-ask-")));
  const runs = [];
  try {
    for (const sig of /** @type {const} */ (["SIGINT", "SIGHUP"])) {
      // A member of the group deaf to SIGTERM outlives the command, until the SIGKILL: still the run's own stop,
      // never said as left.
      const ready = join(dir, `ready-${sig}`);
      const script = `( trap '' TERM; : > '${ready}'; ${napLoop(20)} ) >/dev/null 2>&1 & exec '${SLEEP}' 20`;
      const r = await runnerRun({ script, limitMs: 20_000, graceMs: 2000, onPid: (runner) => once(ready, () => runner.kill(sig)) });
      runs.push(r);
      assert.deepEqual(r.lines.slice(1), [`interrupted ${sig}`], sig);
      assert.ok(waitGone(r.group, 2000), `${sig}: the command still runs`);
    }
    // A command deaf to SIGTERM, stopped by a signal well before the limit: the limit falls inside the grace and must
    // not turn the end into `stopped`, nor say the group as left.
    const ready = join(dir, "ready");
    const deaf = await runnerRun({ script: `trap '' TERM; : > '${ready}'; ${napLoop(20)}`, limitMs: 1500, graceMs: 3000, onPid: (runner) => once(ready, () => runner.kill("SIGTERM")) });
    runs.push(deaf);
    assert.deepEqual(deaf.lines.slice(1), ["interrupted SIGTERM"]);
    assert.ok(deaf.ms > 3000, `the group went in ${Math.round(deaf.ms)} ms, before the grace: it never ignored SIGTERM`);
    // The limit came first: a stop asked of the runner in the grace sends the group no second SIGTERM.
    const terms = join(dir, "terms");
    const twice = await runnerRun({
      script: `trap 'echo t >> "${terms}"' TERM; ${napLoop(20)}`,
      limitMs: 300,
      graceMs: 1500,
      onPid: (runner) => once(terms, () => runner.kill("SIGTERM")),
    });
    runs.push(twice);
    assert.deepEqual(twice.lines.slice(1), ["stopped"]);
    assert.equal(readFileSync(terms, "utf8"), "t\n", "the group got SIGTERM again");
  } finally {
    for (const r of runs) stopLeft(r.group);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("kill signal: what a reference command's left process writes after the end is dropped, never passed on nor left to block", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "en-ks-drop-")));
  const runs = [];
  try {
    // The worker stays in the group and, stopped, writes 2 MB and a mark before it can clean up: more than a pipe
    // holds, so a relay that stopped reading would hold it until the SIGKILL.
    const worker = `trap 'head -c 2000000 /dev/zero; echo MARK-LATE; : > "${dir}/cleaned"; exit 0' TERM; echo $$ > "${dir}/worker"; ${napLoop(20)}`;
    const r = await runnerRun({ script: `( ${worker} ) & while [ ! -s "${dir}/worker" ]; do '${SLEEP}' 0.05; done; echo main-out; exit 0`, limitMs: 20_000, graceMs: 5000 });
    runs.push(r);
    assert.deepEqual(r.lines.slice(1), ["exit 0", "left: stopped"]);
    assert.match(r.out, /^main-out\n/);
    assert.equal(r.out.includes("MARK-LATE"), false, "the left process's output after the end was passed on");
    assert.ok(existsSync(join(dir, "cleaned")), "the left process could not clean up: its writes blocked");
    for (const stream of /** @type {const} */ (["stdout", "stderr"])) {
      // The reader closes the runner's stream: the run ends as SIGPIPE, and the stopped command's writes are dropped.
      const cleaned = join(dir, `cleaned-${stream}`);
      const fd = stream === "stdout" ? "" : " >&2";
      const s = await runnerRun({
        script: `trap 'head -c 2000000 /dev/zero${fd}; : > "${cleaned}"; exit 0' TERM; ( i=0; while [ $i -lt 400 ]; do head -c 65536 /dev/zero${fd}; i=$((i+1)); done ) & wait`,
        limitMs: 20_000,
        graceMs: 5000,
        close: stream,
      });
      runs.push(s);
      assert.deepEqual(s.lines.slice(1), ["interrupted SIGPIPE"], stream);
      assert.ok(existsSync(cleaned), `${stream}: the command could not clean up: its writes blocked`);
    }
  } finally {
    for (const r of runs) stopLeft(r.group);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("kill signal: a reference runner whose group still answers after its SIGKILL ends by itself after the grace", async () => {
  // A stand-in of the runner whose group always answers, as one whose last process is a zombie nobody reaps (a
  // container's PID 1 with no init) or another user's: past the SIGKILL there is nothing left to wait for.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "en-ks-zombie-")));
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let runner;
  try {
    let text = readFileSync(RUNNER, "utf8");
    for (const [from, to] of [
      ['"../core/git.mjs"', JSON.stringify(new URL("../plugin/core/git.mjs", import.meta.url).href)],
      ["function groupLives(pid) {\n", "function groupLives(pid) {\n  if (pid > 0) return true;\n"],
    ]) {
      const next = text.replace(from, to);
      assert.notEqual(next, text, `the stand-in's edit no longer applies: ${from}`);
      text = next;
    }
    writeFileSync(join(dir, "runner.mjs"), text);
    const at = performance.now();
    runner = spawn(process.execPath, [join(dir, "runner.mjs"), "20000", "300", "/bin/sh", "-c", "exit 0"], { stdio: ["ignore", "ignore", "ignore", "pipe"] });
    let said = "";
    runner.stdio[3]?.on("data", (b) => (said += b));
    const ended = new Promise((resolve) => runner?.on("close", (code, signal) => resolve({ code, signal })));
    const end = await Promise.race([ended, new Promise((resolve) => setTimeout(() => resolve("still running"), 10_000))]);
    assert.deepEqual(end, { code: 0, signal: null }, "the runner waited past the SIGKILL for a group that cannot go");
    assert.deepEqual(saidLines(said).slice(1), ["exit 0", "left: stopped"]);
    assert.ok(performance.now() - at >= 300, "the runner ended before the grace");
  } finally {
    if (runner?.exitCode === null && runner.signalCode === null) runner.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
});
