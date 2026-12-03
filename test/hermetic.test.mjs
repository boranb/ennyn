/**
 * Tests that read the user's git config failed on one machine and passed on another four times in one
 * cycle (a unit test reading ~/.gitconfig, a global ignore, ssh-keygen -Y, and the bypass, CLI and hook
 * tests). `npm test` now loads test/hermetic.mjs into every test file: it imports test/hostile.mjs, a
 * hostile machine, and then clears it. Here: the script still loads it, as one module, and this file,
 * like every other, sees none of the hostile values.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { exec, execFile, execFileSync, execSync, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { runInThisContext } from "node:vm";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, join, dirname, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hostileHome } from "./hostile.mjs";
import { TEST_FILE_MARK, takeRefused } from "./hermetic.mjs";
import { ownHome } from "./own-home.mjs";
import { wholeArgs } from "./run.mjs";
import { hookCommitMode } from "../plugin/checks/commit-shape.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

test("hermetic: npm test loads the hostile machine, then the setup that clears it, into every test file", () => {
  const script = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts.test;
  assert.equal(script, "node test/run.mjs");
  // One --import: the setup imports the hostile machine first, and every runner names only the setup.
  assert.deepEqual(wholeArgs(1).slice(2), ["--import", "./test/hermetic.mjs", "test/*.test.mjs"]);
  const first = readFileSync(join(ROOT, "test", "hermetic.mjs"), "utf8").split("\n").find((l) => l.startsWith("import "));
  assert.equal(first, 'import "./hostile.mjs";', "the hostile machine is the setup's first import");
  // Started from a git hook, the run has a GIT_DIR of its own; the decoy repository is still made where it is named.
  process.env.GIT_DIR = join(mkdtempSync(join(tmpdir(), "en-hook-run-")), "elsewhere.git");
  let env;
  try {
    env = hostileHome(mkdtempSync(join(tmpdir(), "en-hostile-")));
  } finally {
    delete process.env.GIT_DIR;
  }
  assert.ok(existsSync(join(env.GIT_WORK_TREE, ".git", "HEAD")), "the decoy repository");
  for (const k of ["TMPDIR", "HOME", "XDG_CONFIG_HOME", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT", "GIT_DIR", "GIT_INDEX_FILE", "ENNYN_CONFIG", "ENNYN_PLUGIN_DATA", "TZ", "LC_ALL"]) {
    assert.ok(env[k], k);
  }
  const read = (/** @type {string} */ key) => spawnSync("git", ["config", "--file", env.GIT_CONFIG_GLOBAL, "--get", key], { encoding: "utf8" }).stdout.trim();
  assert.deepEqual([read("commit.gpgsign"), read("core.excludesFile").length > 0, read("core.hooksPath").length > 0], ["true", true, true]);
});

test("hermetic: after the hostile machine, git here reads no config but the repository's, and no GIT_* value", () => {
  const hostile = process.env.ENNYN_HOSTILE_HOME;
  assert.ok(hostile, "run the suite with npm test: it loads test/hermetic.mjs, which imports test/hostile.mjs");
  assert.ok(!(process.env.HOME ?? "").startsWith(join(hostile, "home")), "HOME");
  assert.ok(!(process.env.XDG_CONFIG_HOME ?? "").startsWith(join(hostile, "xdg")), "XDG_CONFIG_HOME");
  assert.deepEqual(Object.keys(process.env).filter((k) => k.startsWith("GIT_")).sort(), ["GIT_CEILING_DIRECTORIES", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"]);
  const global = /** @type {string} */ (process.env.GIT_CONFIG_GLOBAL);
  assert.equal(readFileSync(global, "utf8"), "[safe]\n\tdirectory = *\n[maintenance]\n\tauto = false\n[gc]\n\tauto = 0\n[receive]\n\tautoGc = false\n");
  assert.equal(process.env.ENNYN_CONFIG, undefined);
  assert.equal(process.env.ENNYN_PLUGIN_DATA, undefined, "a plugin session's data directory: install-hook would write its record");
  assert.deepEqual([process.env.TZ, process.env.LC_ALL], ["Asia/Kolkata", "C"]);
  assert.notEqual(new Date(Date.UTC(2026, 0, 1, 20)).getDate(), 1, "a local day is not a UTC day");
  // The temporary directory sits in the hostile machine's decoy repository; git does not find it.
  const outside = mkdtempSync(join(tmpdir(), "en-herm-out-"));
  assert.ok(realpathSync(outside).startsWith(realpathSync(hostile)));
  assert.notEqual(spawnSync("git", ["rev-parse", "--git-dir"], { cwd: outside }).status, 0);
  // Plain git, not the helper: its own -c values would read as "command line".
  const dir = mkdtempSync(join(tmpdir(), "en-herm-"));
  spawnSync("git", ["init", "-q"], { cwd: dir });
  const fields = spawnSync("git", ["config", "--list", "--show-origin", "-z"], { cwd: dir, encoding: "utf8" }).stdout.split("\0");
  assert.deepEqual([...new Set(fields.filter((f, i) => i % 2 === 0 && f))].sort(), [`file:${global}`, "file:.git/config"].sort());
});

test("hermetic: a commit or a push here leaves no git maintenance running, in the setup's home and in ownHome's", () => {
  // A commit and a receive-pack (git 2.56) start `git maintenance run --auto --detach`, which outlives them (not by a
  // test: cycle 79): under load it pruned a folder a test had just made under .git/worktrees/ and repacked under
  // .git/objects while a test removed the repository (cycles 77-78). git 2.39's receive-pack starts `git gc --auto`
  // instead (not by a test: cycle 79). GIT_TRACE names every command git starts.
  const own = { ...process.env };
  ownHome("en-herm-own-", own);
  for (const [where, env] of [["the setup's home", process.env], ["ownHome's", own]]) {
    const root = mkdtempSync(join(tmpdir(), "en-herm-maint-"));
    const traced = (/** @type {string[]} */ args, /** @type {string} */ cwd) => {
      const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, env: { ...env, GIT_TRACE: "1" }, encoding: "utf8" });
      assert.equal(r.status, 0, `${where}: git ${args.join(" ")}: ${r.stderr}`);
      return r.stderr;
    };
    traced(["init", "-q", "--bare", "up.git"], root);
    traced(["init", "-q", "-b", "main", "work"], root);
    const work = join(root, "work");
    const started = [traced(["commit", "-q", "--allow-empty", "-m", "x"], work), traced(["push", "-q", join(root, "up.git"), "main"], work)].join("");
    assert.ok(started.includes("trace: built-in: git commit"), `${where}: GIT_TRACE was read`);
    assert.deepEqual(started.split("\n").filter((l) => /\b(maintenance|gc) /.test(l) && /run_command|start_command/.test(l)), [], where);
  }
});

test("hermetic: a child given its own environment that drops the setup is refused where the test makes it, and remembered", async () => {
  assert.deepEqual(takeRefused(), [], "nothing refused before this test");
  const { GIT_CONFIG_NOSYSTEM: _, ...stripped } = process.env;
  const refused = /got an env without GIT_CONFIG_NOSYSTEM=1; that child would read the machine's setup/;
  assert.throws(() => spawnSync("git", ["--version"], { env: stripped }), refused);
  assert.throws(() => execFileSync("git", ["--version"], { env: { PATH: process.env.PATH } }), /without GIT_CONFIG_NOSYSTEM=1, HOME, XDG_CONFIG_HOME, GIT_CONFIG_GLOBAL, GIT_CEILING_DIRECTORIES, TZ, LC_ALL;/);
  assert.throws(() => exec("git --version", { env: stripped }), refused);
  assert.throws(() => promisify(execFile)("git", ["--version"], { env: stripped }), refused);
  // git reads "0" as false; a dropped time zone is the machine's.
  assert.throws(() => spawnSync("git", ["--version"], { env: { ...process.env, GIT_CONFIG_NOSYSTEM: "0" } }), refused);
  const { TZ: __, ...noZone } = process.env;
  assert.throws(() => spawnSync("date", [], { env: noZone }), /without TZ;/);
  // Caught where it is made (code under test may catch a git failure and carry on) it is still on record,
  // and would fail this file at exit.
  const dir = mkdtempSync(join(tmpdir(), "en-herm-swallow-"));
  spawnSync("git", ["init", "-q"], { cwd: dir });
  try {
    hookCommitMode({ cwd: dir, message: "feat: x\n", env: { PATH: process.env.PATH, GIT_EDITOR: ":" } });
    assert.fail("a refused git call is no unset key");
  } catch (e) {
    assert.match(String(/** @type {Error} */ (e).message), /got an env without GIT_CONFIG_NOSYSTEM=1, HOME/);
  }
  assert.equal(takeRefused().length, 6 + 1, "the six refused calls above, and the first git call inside hookCommitMode");
  // An inherited environment, or one built from process.env, runs.
  assert.equal(spawnSync("git", ["--version"]).status, 0);
  assert.equal(spawnSync("git", ["--version"], { env: { ...process.env, LC_ALL: "C" } }).status, 0);
  assert.match((await promisify(execFile)("git", ["--version"], { env: { ...process.env } })).stdout, /^git version/);
});

test("hermetic: a test file whose code swallows a refused call still fails", () => {
  const dir = mkdtempSync(join(tmpdir(), "en-herm-file-"));
  const file = join(dir, "swallow.test.mjs");
  writeFileSync(file, [
    'import { test } from "node:test";',
    'import { spawnSync } from "node:child_process";',
    'test("swallows", () => { try { spawnSync("git", ["--version"], { env: { PATH: process.env.PATH } }); } catch {} });',
    "",
  ].join("\n"));
  // NODE_TEST_CONTEXT marks a process the runner started; with it the inner run would skip the file.
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const run = spawnSync(process.execPath, ["--test", "--import", pathToFileURL(join(ROOT, "test", "hermetic.mjs")).href, file], { env, encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stdout + run.stderr, /1 child process call\(s\) dropped the test setup/);
});

test("hermetic: a test file that fetches off the machine fails, whatever its code does with the refusal; a loopback fetch runs", () => {
  const dir = mkdtempSync(join(tmpdir(), "en-herm-net-"));
  const file = join(dir, "fetch.test.mjs");
  writeFileSync(file, [
    'import { test } from "node:test";',
    'import { createServer } from "node:http";',
    'test("fetches", async () => {',
    '  const server = createServer((_, res) => res.end("near"));',
    '  await new Promise((r) => server.listen(0, "127.0.0.1", r));',
    "  let near;",
    '  try { near = await (await fetch(`http://127.0.0.1:${server.address().port}/`)).text(); } finally { server.close(); }',
    '  if (near !== "near") throw new Error(near);',
    '  try { await fetch("https://registry.example/x.tgz"); } catch {}',
    "});",
    "",
  ].join("\n"));
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const run = spawnSync(process.execPath, ["--test", "--import", pathToFileURL(join(ROOT, "test", "hermetic.mjs")).href, file], { env, encoding: "utf8" });
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stdout + run.stderr, /1 fetch\(es\) off the machine refused:[^]*a fetch of "registry\.example" refused/);
  assert.doesNotMatch(run.stdout + run.stderr, /not ok 1 - fetches/);
});

test("hermetic: a test file whose process ends at exit 0 before its file loaded, or by an explicit exit before its run did, fails and says which", () => {
  const dir = mkdtempSync(join(tmpdir(), "en-herm-end-"));
  const files = {
    // A process.exit after a top-level await: the test below it was never registered.
    late: 'import { test } from "node:test";\ntest("early", () => {});\nawait new Promise((r) => setTimeout(r, 30));\nprocess.exit(0);\ntest("late", () => {});\n',
    // Loaded, then ended by a timer before a test a later timer registers.
    timer: 'import { test } from "node:test";\ntest("early", () => {});\nsetTimeout(() => process.exit(0), 30);\nsetTimeout(() => test("late", () => {}), 100);\n',
    ok: 'import { test } from "node:test";\ntest("a", () => {});\ntest("b", async () => { await new Promise((r) => setTimeout(r, 20)); });\n',
  };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, `${name}.test.mjs`), text);
  // NODE_TEST_CONTEXT and the mark this file's own process left: with either, the inner run's file is no test file.
  const { NODE_TEST_CONTEXT: _, [TEST_FILE_MARK]: __, ...env } = process.env;
  const run = (/** @type {string} */ name, /** @type {string[]} */ more = []) => {
    const r = spawnSync(process.execPath, ["--test", ...more, "--import", pathToFileURL(join(ROOT, "test", "hermetic.mjs")).href, join(dir, `${name}.test.mjs`)], { cwd: dir, env, encoding: "utf8" });
    return { status: r.status, out: r.stdout + r.stderr };
  };
  const loadLine = /test\/hermetic\.mjs: \S*late\.test\.mjs: its process ended at exit 0 before the file finished loading/;
  const exitLine = /test\/hermetic\.mjs: \S*timer\.test\.mjs: its process ended at exit 0 by an explicit exit before its run did/;
  const late = run("late");
  assert.equal(late.status, 1, late.out);
  assert.match(late.out, loadLine);
  const timer = run("timer");
  assert.equal(timer.status, 1, timer.out);
  assert.match(timer.out, exitLine);
  assert.doesNotMatch(timer.out, /finished loading/);
  const ok = run("ok");
  assert.equal(ok.status, 0, ok.out);
  assert.doesNotMatch(ok.out, /test\/hermetic\.mjs:/);
  // node --test --test-force-exit ends the process itself once the run is over, with no beforeExit: only a file that
  // had not loaded is refused there.
  const forced = run("ok", ["--test-force-exit"]);
  assert.equal(forced.status, 0, forced.out);
  assert.match(run("late", ["--test-force-exit"]).out, loadLine);
});

test("hermetic: a test file's temporary directories are gone when it ends, an unreadable one too", () => {
  const dir = mkdtempSync(join(tmpdir(), "en-herm-clean-"));
  const file = join(dir, "temp.test.mjs");
  const out = join(dir, "paths.json");
  writeFileSync(file, [
    'import { test } from "node:test";',
    'import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";',
    'import { tmpdir } from "node:os";',
    'import { join } from "node:path";',
    'test("makes temporary directories", () => {',
    '  const made = mkdtempSync(join(tmpdir(), "x-"));',
    '  mkdirSync(join(made, "locked"));',
    '  chmodSync(join(made, "locked"), 0);',
    `  writeFileSync(${JSON.stringify(out)}, JSON.stringify([process.env.ENNYN_HOSTILE_HOME, made, process.cwd()]));`,
    "});",
    "",
  ].join("\n"));
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const run = spawnSync(process.execPath, ["--test", "--import", pathToFileURL(join(ROOT, "test", "hermetic.mjs")).href, file], { env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const paths = JSON.parse(readFileSync(out, "utf8"));
  assert.equal(paths.length, 3);
  for (const p of paths) assert.ok(!existsSync(p), `${p} is still there`);
});

test("hermetic: every test file starts in an empty directory of its own, and no variable names the repository", () => {
  const top = realpathSync(ROOT);
  const inTop = (/** @type {string} */ p) => p === top || p.startsWith(top + sep) || p === ROOT || p.startsWith(ROOT + sep);
  const cwd = process.cwd();
  assert.ok(!inTop(cwd), `the working directory is the repository's: ${cwd}`);
  // A read by a path relative to the working directory finds nothing of the repository.
  assert.deepEqual([existsSync("package.json"), existsSync(join("test", "hermetic.mjs"))], [false, false]);
  assert.equal(realpathSync(String(process.env.PWD)), realpathSync(cwd), "PWD is where the file runs");
  const named = Object.entries(process.env).filter(([, v = ""]) => v.split(delimiter).some(inTop) || v.includes(top + sep) || v.includes(ROOT + sep));
  assert.deepEqual(named.map(([k]) => k), [], "variables that name the repository (npm sets INIT_CWD and npm_package_json, the shell PWD)");
  // Started as npm starts it (from the top, npm's variables, the repository's node_modules/.bin on PATH), and with
  // other spellings of its path (review round one): each variable listed as gone is gone, each kept one is kept.
  const parent = dirname(top);
  /** @type {Record<string, string>} */
  const gone = {
    INIT_CWD: ROOT,
    npm_package_json: join(ROOT, "package.json"),
    npm_config_local_prefix: ROOT,
    OLDPWD: ROOT,
    EN_DOTDOT: `${parent}/x/../${basename(top)}`,
    EN_DOUBLE: `${parent}//${basename(top)}`,
    EN_FLAG: `--root=${top}`,
    EN_JSON: JSON.stringify({ root: top }),
  };
  // macOS: /tmp and /var are links into /private.
  if (/^\/private\/(?:tmp|var)\//.test(top)) {
    gone.EN_ALIAS = top.replace(/^\/private/, "");
    gone.EN_ALIAS_FLAG = `--root=${gone.EN_ALIAS}`;
  }
  /** @type {Record<string, string>} */
  const kept = { EN_SIBLING: `${top}-other`, EN_PARENT: parent, EN_RELATIVE: "node_modules/.bin" };
  const dir = mkdtempSync(join(tmpdir(), "en-herm-cwd-"));
  const probe = join(dir, "probe.test.mjs");
  writeFileSync(probe, [
    'import { test } from "node:test";',
    'import assert from "node:assert/strict";',
    'import { realpathSync } from "node:fs";',
    'test("probe", () => {',
    `  assert.ok(!realpathSync(process.cwd()).startsWith(${JSON.stringify(top)}), process.cwd());`,
    `  assert.deepEqual(${JSON.stringify(Object.keys(gone))}.filter((k) => k in process.env), [], "left naming the repository");`,
    `  assert.deepEqual(${JSON.stringify(Object.keys(kept))}.filter((k) => !(k in process.env)), [], "removed though they name another place");`,
    `  assert.ok(!process.env.PATH.split(${JSON.stringify(delimiter)}).includes(${JSON.stringify(join(ROOT, "node_modules", ".bin"))}), "the repository's .bin on PATH");`,
    `  assert.ok(process.env.PATH.split(${JSON.stringify(delimiter)}).includes("node_modules/.bin"), "a relative PATH entry names no place");`,
    `  assert.ok(!process.env.PATH.split(${JSON.stringify(delimiter)}).includes(${JSON.stringify(join(dir, "node_modules", ".bin"))}), "an ancestor's .bin on PATH");`,
    "});",
    "",
  ].join("\n"));
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const PATH = [join(ROOT, "node_modules", ".bin"), join(dir, "node_modules", ".bin"), "node_modules/.bin", process.env.PATH].join(delimiter);
  const run = spawnSync(process.execPath, ["--test", "--import", pathToFileURL(join(ROOT, "test", "hermetic.mjs")).href, probe], { cwd: ROOT, env: { ...env, ...gone, ...kept, PWD: ROOT, PATH }, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test("hermetic: a child given input reads it from a file, not a pipe that can hang, as the bytes node would send", async () => {
  // The child says what its stdin is and what it read, in hex.
  const probe = ["-e", 'const fs = require("node:fs"); process.stdout.write((fs.fstatSync(0).isFile() ? "file " : "pipe ") + fs.readFileSync(0).toString("hex"))'];
  const before = readdirSync(tmpdir()).sort();
  assert.equal(spawnSync(process.execPath, probe, { input: "é", encoding: "latin1" }).stdout, "file e9", "a string in the call's encoding");
  assert.equal(spawnSync(process.execPath, probe, { input: Buffer.from([0, 255]), encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).stdout, "file 00ff");
  assert.equal(spawnSync(process.execPath, probe, { input: new Uint8Array([1, 2]).subarray(1), stdio: "pipe" }).stdout.toString(), "file 02");
  assert.equal(spawnSync(process.execPath, probe, { input: "x", stdio: [null, "pipe", "pipe"], encoding: "utf8" }).stdout, "file 78", "null: node's pipe");
  const quiet = spawnSync(process.execPath, probe, { input: "x", stdio: ["pipe", "pipe", "ignore"], encoding: "utf8" });
  assert.deepEqual([quiet.stdout, quiet.stderr], ["file 78", null], "the rest of stdio as given");
  assert.equal(execFileSync(process.execPath, probe, { input: "é" }).toString(), "file c3a9");
  assert.equal(execSync(`"${process.execPath}" -e "process.stdout.write(String(require('node:fs').fstatSync(0).isFile()))"`, { input: "x", encoding: "utf8" }), "true");
  // Where node would pipe nothing, the call is left as it is: no input, an empty one, stdin not a pipe.
  assert.equal(spawnSync(process.execPath, probe, { encoding: "utf8" }).stdout, "pipe ");
  assert.equal(spawnSync(process.execPath, probe, { input: "", encoding: "utf8" }).stdout, "pipe ");
  assert.equal(spawnSync(process.execPath, ["-e", 'process.stdout.write(String(require("node:fs").fstatSync(0).isCharacterDevice()))'], { input: "x", stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" }).stdout, "true", "ignore: /dev/null, the input dropped");
  // A call from outside test/ (product code under test) runs as in production: its input on a pipe.
  const outside = join(mkdtempSync(join(tmpdir(), "en-herm-product-")), "product.mjs");
  writeFileSync(outside, `import { spawnSync } from "node:child_process";\nexport const run = (probe) => spawnSync(process.execPath, probe, { input: "x", encoding: "utf8" }).stdout;\n`);
  const { run } = await import(pathToFileURL(outside).href);
  assert.equal(run(probe), "pipe 78", "a product module's call untouched");
  // A stack that cannot be read is no product call: the call goes to the safe side, a file.
  const limit = Error.stackTraceLimit;
  const prepare = Error.prepareStackTrace;
  try {
    Error.stackTraceLimit = 0;
    assert.equal(spawnSync(process.execPath, probe, { input: "x", encoding: "utf8" }).stdout, "file 78", "no frames");
    assert.equal(Error.stackTraceLimit, 0, "the test's own limit kept");
    assert.equal(run(probe), "pipe 78", "a product call read with this file's own limit");
    Error.stackTraceLimit = limit;
    const custom = () => "custom";
    Error.prepareStackTrace = custom;
    assert.equal(spawnSync(process.execPath, probe, { input: "x", encoding: "utf8" }).stdout, "file 78", "a stack of another shape");
    assert.equal(Error.prepareStackTrace, custom, "the test's own format kept");
    Error.prepareStackTrace = prepare;
    const call = "return s(process.execPath, p, { input: 'x', encoding: 'utf8' }).stdout";
    assert.equal(new Function("s", "p", call)(spawnSync, probe), "file 78", "a caller with no file");
    assert.equal(runInThisContext(`(s, p) => { ${call} }`, { filename: "relative.js" })(spawnSync, probe), "file 78", "a caller named by no path");
  } finally {
    Error.stackTraceLimit = limit;
    Error.prepareStackTrace = prepare;
  }
  // A checkout whose path holds characters a URL keeps as they are, or escapes: a test file's call (ESM or CommonJS)
  // still gets a file, a product module's call a pipe.
  for (const name of ["dir (old)", "100% a#b ünï"]) {
    const tree = join(mkdtempSync(join(tmpdir(), "en-herm-tree-")), name);
    mkdirSync(join(tree, "test"), { recursive: true });
    mkdirSync(join(tree, "core"));
    for (const f of ["hermetic.mjs", "hostile.mjs"]) copyFileSync(join(ROOT, "test", f), join(tree, "test", f));
    const body = `(fs) => spawnSync(process.execPath, ["-e", ${JSON.stringify(probe[1])}], { input: "x", encoding: "utf8" }).stdout`;
    writeFileSync(join(tree, "core", "q.mjs"), `import { spawnSync } from "node:child_process";\nexport const q = ${body};\n`);
    writeFileSync(join(tree, "test", "c.cjs"), `const { spawnSync } = require("node:child_process");\nexports.c = ${body};\n`);
    writeFileSync(join(tree, "test", "p.mjs"), [
      'import { spawnSync } from "node:child_process";',
      'import { createRequire } from "node:module";',
      'import { q } from "../core/q.mjs";',
      `const p = ${body};`,
      'process.stdout.write(JSON.stringify({ test: p(), cjs: createRequire(import.meta.url)("./c.cjs").c(), product: q() }));',
      "",
    ].join("\n"));
    const r = spawnSync(process.execPath, ["--import", pathToFileURL(join(tree, "test", "hermetic.mjs")).href, join(tree, "test", "p.mjs")], { encoding: "utf8" });
    assert.deepEqual(JSON.parse(r.stdout || "null"), { test: "file 78", cjs: "file 78", product: "pipe 78" }, `${name}: ${r.stderr}`);
  }
  // A call node refuses is refused as before.
  assert.throws(() => spawnSync(process.execPath, probe, { input: "x", encoding: "buffer" }), /Unknown encoding: buffer/);
  assert.deepEqual(readdirSync(tmpdir()).filter((n) => !before.includes(n) && n.startsWith("en-input-")).flatMap((n) => readdirSync(join(tmpdir(), n))), [], "no input file left behind");
});
