/**
 * `ennyn siblings` (plugin/impact/siblings.mjs): the impact table's S1 row by what a site decides. An accept corpus
 * (a copy under another name, two patterns that differ by one character class, a copy written inline in a longer
 * function, a short copy of a longer function) must be listed; a reject corpus (a site that shares only common
 * words, a copy in a test file, two files that import the same module) must not. The corpus is made up, in the
 * shapes measured on this repository before the command was written (cycle 68: the two `groupLives`, the `oneLineOf`
 * copies, the two ADDRESS patterns).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadConfig } from "../plugin/core/config.mjs";
import { git } from "../plugin/core/git.mjs";
import { brackets, closing, tokens } from "../plugin/core/js-tokens.mjs";
import { FILE_LIMIT, FLOOR, SHOWN, featureText, findSiblings, literalFeatures, rankSiblings, regexParts, sitesOf } from "../plugin/impact/siblings.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "plugin", "scripts", "ennyn.mjs");

/** @param {string} cwd @param {...string} args */
function run(cwd, ...args) {
  const r = spawnSync(process.execPath, [CLI, "siblings", ...args], { cwd, encoding: "utf8" });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** Common words most modules of a code base hold: they must weigh nearly nothing. @param {number} n */
const filler = (n) => `export function lines${n}(text) {\n  return text.trim().split("\\n").map((l) => l.slice(0, ${n})).filter(Boolean).join(" ");\n}\n`;

const CORPUS = {
  // The decision: whether a process group still has a process (EPERM: it has, owned by another user).
  "src/pid.js": [
    "export function groupAlive(pid) {",
    '  if (typeof pid !== "number" || !Number.isInteger(pid)) return false;',
    '  if (process.platform === "win32") return probe(pid);',
    "  try {",
    "    process.kill(-pid, 0);",
    "    return true;",
    "  } catch (e) {",
    '    return e.code === "EPERM";',
    "  }",
    "}",
    "",
  ].join("\n"),
  // Accept: the same decision under another name, shorter.
  "src/runner.js": [
    "/** @param {number} pid */",
    "function leaderLives(pid) {",
    "  try {",
    "    process.kill(-pid, 0);",
    "    return true;",
    "  } catch (err) {",
    '    return err.code === "EPERM";',
    "  }",
    "}",
    "export const start = (cmd) => leaderLives(cmd.pid);",
    "",
  ].join("\n"),
  // Accept: two mailbox patterns that differ by one character class.
  "src/address.js": "export const MAILBOX = /^[a-z0-9._%+=-]+(?:\\[[a-z0-9._-]+\\])*@[a-z0-9-]+(?:\\.[a-z0-9-]+)*$/;\n",
  "src/scan.js": "const MAILBOX_IN_TEXT = /[a-z0-9._%+-]+(?:\\[[a-z0-9._-]+\\])*@[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.[a-z]{2,}/g;\nexport const mailboxes = (text) => text.match(MAILBOX_IN_TEXT) ?? [];\n",
  // Accept: an error's first line, as a helper and inline in a longer function.
  "src/errors.js": 'export const firstLine = (e) => String(e?.stderr || e?.message || e).trim().split("\\n")[0];\n',
  "src/report.js": [
    "export function report(result, say) {",
    "  const done = result.items.filter((i) => i.ok).length;",
    '  say(`${done} of ${result.items.length} checked`, "plain");',
    "  if (result.error) {",
    '    const why = String(result.error.stderr || result.error.message).trim().split("\\n")[0];',
    '    say(`stopped: ${why}`, "warning");',
    "  }",
    '  const width = Math.max(...result.items.map((i) => i.name.length), "name".length);',
    '  for (const i of result.items) say(i.name.padEnd(width) + (i.ok ? " ok" : " failed"), "row");',
    "  const nested = (x) => x.parentNode;",
    "  return nested(result);",
    "}",
    "",
  ].join("\n"),
  // Reject: shares only the common words (trim, split, a line feed) with the first-line helper.
  "src/words.js": 'export function wordsOf(text) {\n  return text.trim().split("\\n").map((w) => w.toLowerCase());\n}\n',
  // Reject: a test's copy of the decision (tests are left out).
  "src/pid.test.js": 'function groupAliveCopy(pid) {\n  try {\n    process.kill(-pid, 0);\n    return true;\n  } catch (e) {\n    return e.code === "EPERM";\n  }\n}\n',
  // Reject: two files that import the same module share no decision.
  "src/one.js": 'import { groupAlive } from "./pid.js";\nexport const one = () => groupAlive(1);\n',
  "src/two.js": 'import { groupAlive } from "./pid.js";\nexport const two = () => groupAlive(2);\n',
  // A function whose decision is all in the arrow nested in it.
  "src/outer.js": 'export function outer(x) {\n  const inner = (e) => e.code === "ENOSPC" && e.syscall === "write";\n  return inner(x);\n}\n',
  // A name declared twice; a site that holds nothing to compare.
  "src/twice.js": 'export const a = {\n  check(x) {\n    return x === "left";\n  },\n};\nexport const b = {\n  check(x) {\n    return x === "right";\n  },\n};\n',
  "src/empty.js": "export function nothing() {}\n",
  "src/nested.js": 'export function pick(x) {\n  const pick = (y) => y === "warp";\n  return pick(x) || x === "weft";\n}\n',
  // TypeScript: a return type stands between the parameters and the body.
  "src/digits.ts": 'export function isDigits(x: string): boolean {\n  return /^[0-9]+$/.test(x) && x !== "0";\n}\n',
  "src/digits.mjs": 'export function onlyDigits(s) {\n  return /^[0-9]+$/.test(s) && s !== "0";\n}\n',
  "README.md": "# demo\n",
  ...Object.fromEntries(Array.from({ length: 80 }, (_, n) => [`src/common/m${n}.js`, filler(n + 1)])),
};

/** A repository holding the corpus, committed. @param {Record<string, string>} [more] */
function repo(more = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pl-siblings-"));
  git(["init", "-q", "-b", "main"], { cwd: dir });
  for (const [path, text] of Object.entries({ ...CORPUS, ...more })) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  git(["add", "-A"], { cwd: dir });
  git(["-c", "user.name=t", "-c", "user.email=t@t.test", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "feat: corpus"], { cwd: dir });
  return dir;
}

/** One corpus repository for the tests that only read it. */
let sharedDir = "";
const shared = () => (sharedDir ||= repo());

const config = () => loadConfig({ cwd: mkdtempSync(join(tmpdir(), "pl-siblings-cfg-")), env: {} });

/** The listed sites as `file name`. @param {{ hits: { site: { file: string, name: string } }[] }} found */
const listed = (found) => found.hits.map((h) => `${h.site.file} ${h.site.name}`);

test("siblings: sites are functions, methods and constants, each with the place it starts and ends", () => {
  const source = [
    "import { x } from \"./x.js\";",
    "export function one(a) {",
    "  const local = a.trim();",
    "  const inner = (b) => b.split(\":\");",
    "  return inner(local);",
    "}",
    "const two = async (a) => {",
    '  return a.startsWith("--");',
    "};",
    "const LIMIT = 4",
    "export const three = function (a) { return a.endsWith(\";\"); };",
    "class Box {",
    '  open(key) { return key === "lid"; }',
    '  "close-all"(key) { return key === "all"; }',
    "}",
    "const pattern = /^a[bc]+(?:d|e)$/u",
    'const blank = (a) => a === "";',
    'const LEFT = "l"; const RIGHT = "r";',
    "",
  ].join("\n");
  const sites = sitesOf(source, "f.js");
  const at = Object.fromEntries(sites.map((s) => [s.name, [s.line, s.end]]));
  assert.deepEqual(at, { one: [2, 6], inner: [4, 4], two: [7, 9], LIMIT: [10, 10], three: [11, 11], open: [13, 13], "close-all": [14, 14], pattern: [16, 16], blank: [17, 17], LEFT: [18, 18], RIGHT: [18, 18], "(top level)": [1, 18] });
  const by = (/** @type {string} */ name) => [.../** @type {import("../plugin/impact/siblings.mjs").Site} */ (sites.find((s) => s.name === name)).features].sort();
  // A local value that is no function belongs to its function; a nested function is its own site.
  assert.deepEqual(by("one"), ["call:inner", "call:trim"]);
  assert.deepEqual(by("inner"), ["call:split", "str::"]);
  assert.deepEqual(by("two"), ["call:startsWith", "str:--"]);
  assert.deepEqual(by("close-all"), ["str:all"]);
  assert.deepEqual(by("pattern"), ["re:^a[bc]+(?:d|e)$", "rec:[bc]", "reg:(?:d|e)"]);
  // An empty string is no feature; a value ends at its semicolon.
  assert.deepEqual(by("blank"), []);
  assert.deepEqual(by("LEFT"), ["str:l"]);
  assert.deepEqual(by("RIGHT"), ["str:r"]);
  // A module specifier and a declaration's own name are no feature; `class Box` is no call.
  assert.deepEqual(by("(top level)"), []);
});

test("siblings: a regular expression's classes and innermost groups", () => {
  assert.deepEqual(regexParts("a(?:b[c\\]d](e))\\(f\\)[g]"), ["rec:[c\\]d]", "reg:(e)", "rec:[g]"]);
  assert.deepEqual(regexParts("(?:x|(?:y))"), ["reg:(?:y)"]);
  assert.deepEqual([...literalFeatures("/^a[bc]$/i", [])], ["re:^a[bc]$", "rec:[bc]"]);
  assert.deepEqual([...literalFeatures("EPERM", [])], ["str:EPERM"]);
  assert.deepEqual(featureText("str:EPERM"), '"EPERM"');
  assert.deepEqual(featureText("call:kill"), "kill()");
  assert.deepEqual(featureText("prop:code"), ".code");
  assert.deepEqual(featureText("re:^a$"), "/^a$/");
  assert.deepEqual(featureText("rec:[a]"), "/…[a]…/");
  assert.equal(featureText(`str:${"x".repeat(60)}`), `"${"x".repeat(39)}…"`);
});

test("siblings: accept corpus: the same decision under another name is listed, both ways", () => {
  const dir = shared();
  const cfg = config();
  const fromLong = findSiblings({ cwd: dir, config: cfg, file: "src/pid.js", symbol: "groupAlive" });
  assert.deepEqual(fromLong.query, { file: "src/pid.js", name: "groupAlive", line: 1 });
  assert.equal(listed(fromLong)[0], "src/runner.js leaderLives", JSON.stringify(fromLong.hits.map((h) => [h.site.name, h.score])));
  const fromShort = findSiblings({ cwd: dir, config: cfg, file: "src/runner.js", symbol: "leaderLives" });
  assert.equal(listed(fromShort)[0], "src/pid.js groupAlive");
  assert.equal(fromShort.hits[0].score, 1);
  assert.deepEqual(fromShort.hits[0].shared.map(featureText).sort(), ['"EPERM"', ".code", "kill()"]);
});

test("siblings: accept corpus: two patterns that differ by one class are listed by their shared groups", () => {
  const dir = shared();
  const cfg = config();
  for (const [file, symbol, other] of [["src/address.js", "MAILBOX", "src/scan.js MAILBOX_IN_TEXT"], ["src/scan.js", "MAILBOX_IN_TEXT", "src/address.js MAILBOX"]]) {
    const found = findSiblings({ cwd: dir, config: cfg, file, symbol });
    assert.deepEqual(listed(found), [other], symbol);
    assert.ok(found.hits[0].shared.includes("reg:(?:\\[[a-z0-9._-]+\\])"), found.hits[0].shared.join(" "));
  }
});

test("siblings: accept corpus: a copy written inline in a longer function is listed; common words alone are not", () => {
  const dir = shared();
  const found = findSiblings({ cwd: dir, config: config(), file: "src/errors.js", symbol: "firstLine" });
  assert.deepEqual(listed(found), ["src/report.js report"], JSON.stringify(found.hits.map((h) => [h.site.name, h.score])));
  // The other way the long function asks a larger question, and the helper holds too little of it.
  const back = findSiblings({ cwd: dir, config: config(), file: "src/report.js", symbol: "report" });
  assert.ok(back.features > 10, String(back.features));
  assert.ok(!listed(back).includes("src/errors.js firstLine"), listed(back).join("; "));
  // A nested function is part of its query, never a hit of its own.
  const outer = findSiblings({ cwd: dir, config: config(), file: "src/outer.js", symbol: "outer" });
  assert.equal(outer.features, 5);
  assert.deepEqual(listed(outer), []);
  assert.deepEqual(listed(findSiblings({ cwd: dir, config: config(), file: "src/outer.js", symbol: "inner" })), []);
});

test("siblings: reject corpus: a test's copy, common words, and shared module specifiers are not listed", () => {
  const dir = shared();
  const cfg = config();
  const fromLong = findSiblings({ cwd: dir, config: cfg, file: "src/pid.js", symbol: "groupAlive" });
  assert.ok(!listed(fromLong).some((s) => s.startsWith("src/pid.test.js")), listed(fromLong).join("; "));
  // A query in a test file is read all the same, and finds its siblings outside tests.
  assert.deepEqual(listed(findSiblings({ cwd: dir, config: cfg, file: "src/pid.test.js", symbol: "groupAliveCopy" })).slice(0, 2), ["src/runner.js leaderLives", "src/pid.js groupAlive"]);
  assert.deepEqual(listed(findSiblings({ cwd: dir, config: cfg, literal: "./pid.js" })), []);
  // A literal: every site that holds it, whatever its kind.
  assert.deepEqual(listed(findSiblings({ cwd: dir, config: cfg, literal: "EPERM" })), ["src/runner.js leaderLives", "src/pid.js groupAlive"]);
  assert.deepEqual(listed(findSiblings({ cwd: dir, config: cfg, literal: "[a-z0-9._-]" })), ["src/address.js MAILBOX", "src/scan.js MAILBOX_IN_TEXT"]);
});

test("siblings: a ranking is best first, at FLOOR or more, and an empty query lists nothing", () => {
  const site = (/** @type {string} */ name, /** @type {string[]} */ f) => ({ file: `${name}.js`, name, line: 1, end: 1, from: 0, to: 0, features: new Set(f) });
  const common = Array.from({ length: 20 }, (_, i) => site(`c${i}`, ["call:trim"]));
  const sites = [site("q", ["str:rare", "call:trim"]), site("b", ["str:rare"]), site("a", ["str:rare", "call:trim", "str:own"]), site("t", ["call:trim"]), ...common];
  const hits = rankSiblings(sites, new Set(["str:rare", "call:trim"]), (s) => s.name === "q");
  assert.deepEqual(hits.map((h) => h.site.name), ["a", "b"]);
  assert.equal(hits[0].score, 1);
  assert.ok(hits.every((h) => h.score >= FLOOR));
  assert.deepEqual(rankSiblings(sites, new Set()), []);
  // At one score the site with fewer features of its own comes first: the closer copy.
  const tied = rankSiblings([site("q", ["str:rare"]), site("a", ["str:rare", "str:x", "str:y"]), site("z", ["str:rare"]), site("o", ["str:x"])], new Set(["str:rare"]), (s) => s.name === "q");
  assert.deepEqual(tied.map((h) => h.site.name), ["z", "a"]);
  // A property read weighs half a literal or a call that is as rare.
  const props = [site("p", ["prop:kind", "str:loom"]), site("byProp", ["prop:kind"]), site("byStr", ["str:loom"])];
  assert.deepEqual(rankSiblings(props, new Set(["prop:kind", "str:loom"]), (s) => s.name === "p").map((h) => [h.site.name, h.score.toFixed(3)]), [["byStr", "0.667"], ["byProp", "0.333"]]);
  // A score exactly at FLOOR is listed: three of ten features of one weight.
  const ten = Array.from({ length: 10 }, (_, i) => `str:f${i}`);
  const at = [site("q", ten), site("x", ten.slice(0, 3)), ...ten.slice(3).map((f, i) => site(`o${i}`, [f])), site("e", ["str:other"])];
  const exact = rankSiblings(at, new Set(ten), (s) => s.name === "q");
  assert.deepEqual(exact.map((h) => [h.site.name, h.score]), [["x", FLOOR]]);
});

test("siblings: the command prints the query, the hits and their shared features", () => {
  const dir = shared();
  const r = run(dir, "--symbol", "leaderLives", "--file", join(dir, "src/runner.js"));
  assert.equal(r.code, 0, r.stderr);
  const lines = r.stdout.trimEnd().split("\n");
  assert.match(lines[0], /^sites that answer the same question as src\/runner\.js:2 leaderLives, best first \(3 features; \d+ sites in \d+ files, tests left out\):$/);
  assert.equal(lines[1], '1.00  src/pid.js:1  groupAlive  shares kill(), "EPERM", .code');
  const lit = run(dir, "--literal", "./pid.js");
  assert.equal(lit.code, 0, lit.stderr);
  assert.match(lit.stdout, /^sites that answer the same question as the literal "\.\/pid\.js".*\nnone: no site scores 0\.30 or more/);
});

test("siblings: past SHOWN hits the rest are counted", () => {
  const many = Object.fromEntries(Array.from({ length: SHOWN + 3 }, (_, n) => [`src/many/k${n}.js`, `export const key${n} = (o) => o.kind === "spindle";\n`]));
  const dir = repo(many);
  const r = run(dir, "--literal", "spindle");
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout.trimEnd().split("\n").length, 1 + SHOWN + 1);
  assert.match(r.stdout, /\n…and 3 more at 0\.30 or above \(--all lists them\)\n$/);
  const all = run(dir, "--literal", "spindle", "--all");
  assert.equal(all.code, 0, all.stderr);
  assert.equal(all.stdout.trimEnd().split("\n").length, 1 + SHOWN + 3);
  assert.doesNotMatch(all.stdout, /more at/);
});

test("siblings: a name declared twice needs --line; a site with nothing to compare is unmeasured", () => {
  const dir = shared();
  const twice = run(dir, "--symbol", "check", "--file", "src/twice.js");
  assert.equal(twice.code, 1);
  assert.equal(twice.stdout, "");
  assert.match(twice.stderr, /^✗ src\/twice\.js declares check at lines 2, 7: name one with --line\n$/);
  const second = findSiblings({ cwd: dir, config: config(), file: "src/twice.js", symbol: "check", line: 8 });
  assert.deepEqual(second.query, { file: "src/twice.js", name: "check", line: 7 });
  // At a line inside a nested site of the same name, the innermost.
  const inner = findSiblings({ cwd: dir, config: config(), file: "src/nested.js", symbol: "pick", line: 2 });
  assert.deepEqual([inner.query, inner.features], [{ file: "src/nested.js", name: "pick", line: 2 }, 1]);
  assert.match(run(dir, "--symbol", "check", "--file", "src/twice.js", "--line", "5").stderr, /declares no check that holds line 5/);
  assert.match(run(dir, "--symbol", "missing", "--file", "src/twice.js").stderr, /declares no function, method or constant named missing/);
  const empty = run(dir, "--symbol", "nothing", "--file", "src/empty.js");
  assert.equal(empty.code, 1);
  assert.match(empty.stderr, /^✗ unmeasured: src\/empty\.js:1 nothing holds no literal/);
  assert.match(run(dir, "--symbol", "x", "--file", "README.md").stderr, /README\.md: only JavaScript and TypeScript files are read/);
});

test("siblings: TypeScript return types and type parameters; a declaration's own name is no call", () => {
  const source = [
    "export function isDigits(x: string): boolean {",
    '  return x !== "0";',
    "}",
    "const half = (a: number): number => {",
    "  return a / 2;",
    "};",
    "function id<T>(x: T): T {",
    "  return x;",
    "}",
    "function shape(): { a: string } {",
    '  return { a: "b" };',
    "}",
    "class Box {",
    '  open(key: string): Promise<void> { return run("lid", key); }',
    "}",
    "const typed: Map<string, number> = new Map();",
    "function outerTs() {",
    "  const inner = (a: number): number => {",
    "    return a;",
    "  };",
    "}",
    "",
  ].join("\n");
  const sites = sitesOf(source, "f.ts");
  assert.deepEqual(Object.fromEntries(sites.map((s) => [s.name, [s.line, s.end]])), { isDigits: [1, 3], half: [4, 6], id: [7, 9], shape: [10, 12], open: [14, 14], outerTs: [17, 21], inner: [18, 20], "(top level)": [1, 21] });
  const isDigits = /** @type {import("../plugin/impact/siblings.mjs").Site} */ (sites.find((s) => s.name === "isDigits"));
  assert.deepEqual([...isDigits.features], ["str:0"]);
  const found = findSiblings({ cwd: shared(), config: config(), file: "src/digits.ts", symbol: "isDigits" });
  assert.deepEqual(listed(found), ["src/digits.mjs onlyDigits"]);
  assert.equal(found.hits[0].score, 1);
});

test("siblings: one pass over brackets answers as closing does for every bracket", () => {
  for (const source of ["a(b[c]{d})", "f(a, [1, 2", "x(])y(z)", "{ ( } ) [ ]", "`${a(}`)", "(((", ")))", "a(b)c(d[e)f]g{h}", "f((])x)", "{[(]x)}"]) {
    const ts = tokens(source);
    const match = brackets(ts);
    ts.forEach((tok, k) => assert.equal(match[k], tok.t === "p" && "([{".includes(tok.v) ? closing(ts, k) : -1, `${source} at ${k}`));
  }
});

test("siblings: a file whose brackets never close is read in one pass, at the size limit", () => {
  // Each shape once made every head scan to the end of the file: hours for 2 MB. A run past the limit is killed.
  const child = `
    const { sitesOf } = await import(${JSON.stringify(pathToFileURL(join(dirname(CLI), "..", "impact", "siblings.mjs")).href)});
    const n = ${FILE_LIMIT - 64};
    for (const unit of ["a(,", "const x = (", "const f = () => {", "const a=[", ",f():<", "function f<", "{m(){", "const a = b "]) sitesOf(unit.repeat(Math.floor(n / unit.length)), "x.js");
    process.stdout.write("done");`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", child], { encoding: "utf8", timeout: 120_000, killSignal: "SIGKILL" });
  assert.equal(r.stdout, "done", `${r.signal ?? r.status}: ${r.stderr.slice(0, 300)}`);
});

test("siblings: code under node_modules/ is not read, and the count is said", () => {
  const dir = repo();
  mkdirSync(join(dir, "src/node_modules/pkg"), { recursive: true });
  writeFileSync(join(dir, "src/node_modules/pkg/index.js"), 'export const pkgLives = (pid) => { try { process.kill(-pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };\n');
  const r = run(dir, "--symbol", "leaderLives", "--file", "src/runner.js");
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /\n1 files under node_modules\/ not read: installed packages, not the project's code\n/);
  assert.doesNotMatch(r.stdout, /pkgLives/);
});

test("siblings: options are refused when they cannot name one query", () => {
  const dir = shared();
  for (const [args, said] of /** @type {[string[], RegExp][]} */ ([
    [[], /needs --symbol and --file, or --literal/],
    [["--symbol", "a"], /needs --symbol and --file/],
    [["--file", "src/pid.js"], /needs --symbol and --file/],
    [["--literal", "x", "--file", "src/pid.js"], /--literal goes alone/],
    [["--literal="], /--literal needs a value/],
    [["--symbol", "a", "--file", "src/pid.js", "--line", "0"], /--line counts from 1/],
    [["--symbol", "a", "--file", "src/pid.js", "--line", "x"], /--line must be a whole number/],
  ])) {
    const r = run(dir, ...args);
    assert.equal(r.code, 2, `${args.join(" ")}: ${r.stderr}`);
    assert.match(r.stderr, said, args.join(" "));
  }
});

test("siblings: links, large files and files not on disk are said and left out; an untracked file is read", () => {
  const dir = repo();
  symlinkSync("pid.js", join(dir, "src/linked.js"));
  writeFileSync(join(dir, "src/big.js"), `export const big = "${"EPERM".repeat(FILE_LIMIT / 5)}";\n`);
  rmSync(join(dir, "src/words.js"));
  writeFileSync(join(dir, "src/fresh.js"), 'export const freshLives = (pid) => { try { process.kill(-pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };\n');
  const r = run(dir, "--symbol", "leaderLives", "--file", "src/runner.js");
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /\n1 links not followed, their files not read: src\/linked\.js\n/);
  assert.match(r.stdout, /\n1 files past 2 MB not read: src\/big\.js\n/);
  assert.match(r.stdout, /\n1 files git lists are not on disk, not read: src\/words\.js\n/);
  assert.match(r.stdout, /\n1\.00 {2}src\/fresh\.js:1 {2}freshLives /);
  assert.doesNotMatch(r.stdout, /src\/linked\.js:|src\/big\.js:/);
  // The query's own file, a link or gone, is refused rather than read.
  assert.match(run(dir, "--symbol", "groupAlive", "--file", "src/linked.js").stderr, /src\/linked\.js is a link: not followed/);
  assert.match(run(dir, "--symbol", "wordsOf", "--file", "src/words.js").stderr, /src\/words\.js is not there/);
});

test("siblings: a file that cannot be read, or git that fails, ends the command with no ranking", () => {
  const dir = repo();
  chmodSync(join(dir, "src/runner.js"), 0o000);
  try {
    const r = run(dir, "--symbol", "groupAlive", "--file", "src/pid.js");
    assert.equal(r.code, 1);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /^✗ unmeasured: .*src\/runner\.js could not be read/);
  } finally {
    chmodSync(join(dir, "src/runner.js"), 0o644);
  }
  const outside = mkdtempSync(join(tmpdir(), "pl-siblings-none-"));
  writeFileSync(join(outside, "a.js"), 'export const a = () => "x";\n');
  const none = run(outside, "--symbol", "a", "--file", "a.js");
  assert.equal(none.code, 1);
  assert.equal(none.stdout, "");
  assert.match(none.stderr, /^✗ unmeasured: .*not a git repository/);
});
