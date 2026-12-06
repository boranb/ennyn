import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, chmodSync, realpathSync, appendFileSync, symlinkSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { loadConfig } from "../plugin/core/config.mjs";
import { git } from "../plugin/core/git.mjs";
import { buildImpactTable, formatImpactTable, ANCESTOR_ONLY, languageOf, pyResolve, specifierRefersTo } from "../plugin/impact/table.mjs";

const cfg = (override = {}) => loadConfig({ cwd: mkdtempSync(join(tmpdir(), "pl-i-")), env: {}, override });

/** @param {string} dir @param {Record<string, string>} files @param {string} message */
function commit(dir, files, message) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git(["add", "-A"], { cwd: dir });
  git(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-q", "-m", message], { cwd: dir });
}

const PARSE = [
  "export const MAX_ROWS = 1000;",
  "export function parseRow(line) {",
  "  try {",
  "    return JSON.parse(line);",
  "  } catch (err) {",
  "    return null;",
  "  }",
  "}",
  "export async function parseAll(lines) {",
  "  if (!lines) return [];",
  "  return Promise.all(lines.map(parseRow)).catch(() => []);",
  "}",
  "",
].join("\n");

function fixtureRepo() {
  const dir = mkdtempSync(join(tmpdir(), "pl-impact-"));
  git(["init", "-q", "-b", "main"], { cwd: dir });
  commit(
    dir,
    {
      "src/lib/engine/parse.js": PARSE,
      "server/lib/parse.js": "export function parseRow(l) { return l; }\n",
      "src/routes/rows.js": 'import { parseRow } from "../lib/engine/parse.js";\nexport const get = (l) => parseRow(l);\n',
      "src/jobs/nightly.js": 'import { parseRow } from "../lib/engine/parse.js";\nparseRow("{}");\n',
      "src/ui/view.js": 'import { parseRow } from "../lib/engine/parse.js";\nexport const v = parseRow;\n',
      "src/ui/parseRowLike.js": "export const parseRowish = 1; // not a whole-word reference\n",
      "src/routes/rows.test.js": [
        'import { vi, test } from "vitest";',
        'vi.mock("../lib/engine/parse.js", () => ({ parseRow: () => ({ ok: true }) }));',
        'import { get } from "./rows.js";',
        'test("get", () => get("x"));',
        "",
      ].join("\n"),
      "src/lib/engine/parse.test.js": [
        'import { readFileSync } from "node:fs";',
        'import { vi, test } from "vitest";',
        'import { parseRow } from "./parse.js";',
        'const rows = readFileSync(new URL("./__fixtures__/rows.jsonl", import.meta.url), "utf8");',
        "const spy = vi.fn();",
        'test("parseRow", () => rows.split("\\n").map(parseRow));',
        "",
      ].join("\n"),
      "src/lib/engine/__fixtures__/rows.jsonl": '{"a":1}\n',
      // Another module's recording in the shared fixture directory.
      "src/lib/engine/__fixtures__/unrelated-parity.json": "{}\n",
      "ceilings.json": JSON.stringify({
        registered: {
          "src/lib/engine/parse.js#MAX_ROWS": { whenFull: "rejects", test: "src/lib/engine/parse.test.js" },
          "src/other.js#LIMIT": { whenFull: "drops" },
        },
        inherited: ["src/lib/engine/parse.js#INHERITED_CAP", "src/other.js#OLD"],
      }),
      "README.md": "# x\n",
    },
    "feat: initial",
  );
  commit(
    dir,
    { "src/lib/engine/parse.js": PARSE + "// v2\n", "src/ui/view.js": 'import { parseRow } from "../lib/engine/parse.js";\nexport const v = parseRow; // v2\n' },
    "feat: v2",
  );
  commit(dir, { "src/lib/engine/parse.js": PARSE + "// v3\n", "README.md": "# y\n", "src/ui/below.js": "export const b = 1;\n" }, "docs: v3");
  commit(
    dir,
    { "src/lib/engine/parse.js": PARSE + "// v4\n", "src/ui/view.js": 'import { parseRow } from "../lib/engine/parse.js";\nexport const v = parseRow; // v4\n', "src/ui/below.js": "export const b = 2;\n" },
    "feat: v4",
  );
  return dir;
}

const IMPACT = {
  impact: { twins: [["src/lib/engine", "server/lib"]], ceilingRegistry: "ceilings.json" },
};

test("impact: co-change below the threshold says the number it asked for", () => {
  const dir = fixtureRepo();
  const { rows } = buildImpactTable({ cwd: dir, config: cfg(IMPACT), symbol: "parseRow", files: ["ceilings.json"] });
  assert.match(rows[0].answer, /no file changed together with the input files in at least 3 commits/);
});

test("impact: every row is answered from the repository", () => {
  const dir = fixtureRepo();
  const { rows } = buildImpactTable({ cwd: dir, config: cfg(IMPACT), symbol: "parseRow", files: ["src/lib/engine/parse.js"] });
  assert.deepEqual(rows.map((r) => r.id), ["S1", "S2", "S3", "S4", "S5"]);
  for (const r of rows) {
    assert.ok(r.question.length > 0, r.id);
    assert.ok(r.answer.trim().length > 0, r.id);
    assert.ok(!/unmeasured/.test(r.answer), `${r.id}: ${r.answer}`);
  }
  const [s1, s2, s3, s4, s5] = rows.map((r) => r.answer);

  // S1: references outside tests, the twin, co-change above the threshold (docs excluded).
  assert.match(s1, /references: 7 references in 4 files \(tests and metrics\.excludeRe paths left out\)/);
  assert.match(s1, /src\/routes\/rows\.js:1,2/);
  assert.match(s1, /server\/lib\/parse\.js:1/);
  assert.ok(!s1.includes("src/lib/engine/parse.js:"), "the input file is not 'someone else'");
  assert.ok(!s1.includes("rows.test.js"), "test files are not readers");
  assert.ok(!s1.includes("parseRowLike"), "whole-word match only");
  assert.match(s1, /twins: src\/lib\/engine\/parse\.js ↔ server\/lib\/parse\.js/);
  assert.match(s1, /co-change: src\/ui\/view\.js \(3 commits\)$/m);
  assert.ok(!s1.includes("README"), "excluded paths do not count as co-change");
  assert.ok(!s1.includes("below.js"), "two commits are below the threshold");
  assert.ok(rows[0].commands.some((c) => c.startsWith("git grep")));

  // S2: entry points only, the input file itself is not "another path".
  assert.match(s2, /src\/routes\/rows\.js/);
  assert.match(s2, /src\/jobs\/nightly\.js/);
  assert.ok(!s2.includes("src/ui/view.js"));

  // S3: the adjacent test and its fixture.
  assert.match(s3, /src\/lib\/engine\/parse\.test\.js/);
  assert.match(s3, /src\/lib\/engine\/__fixtures__\/rows\.jsonl/);
  assert.ok(!s3.includes("unrelated-parity"), "a shared fixture directory's other recordings are not this file's corpus");

  // S4: the registry entry naming the file, and the fallback count.
  assert.match(s4, /2 entries mention the input files: src\/lib\/engine\/parse\.js#MAX_ROWS, src\/lib\/engine\/parse\.js#INHERITED_CAP/);
  assert.ok(!s4.includes("src/other.js"));
  assert.match(s4, /src\/lib\/engine\/parse\.js: 2 catch, 2 fallback returns/);

  // S5: the mock without a fixture is listed explicitly; the fixture-backed test is not.
  assert.match(s5, /src\/routes\/rows\.test\.js mocks the module — no recorded fixture/);
  assert.match(s5, /src\/lib\/engine\/parse\.test\.js imports the module and builds fakes — recorded fixture: src\/lib\/engine\/__fixtures__\/rows\.jsonl/);
  assert.match(s5, /fakes without a recorded source: src\/routes\/rows\.test\.js$/m);
});

test("impact: without a symbol S1/S2 say unmeasured, never empty", () => {
  const dir = fixtureRepo();
  const c = cfg(IMPACT);
  const noSymbol = buildImpactTable({ cwd: dir, config: c, files: ["src/lib/engine/parse.js"] }).rows;
  assert.match(noSymbol[0].answer, /references: unmeasured: no symbol given/);
  assert.match(noSymbol[0].answer, /twins: src\/lib\/engine\/parse\.js ↔ server\/lib\/parse\.js/);
  assert.equal(noSymbol[1].answer, "unmeasured: no symbol given");

  const nothing = buildImpactTable({ cwd: dir, config: c }).rows;
  for (const r of nothing) assert.match(r.answer, /^unmeasured: \S/, r.id);
  assert.match(nothing[0].answer, /^unmeasured: references: no symbol given; twins: no files given; co-change: no files given$/);
});

test("impact: a missing twin, no adjacent test, and an unconfigured registry are reported, not hidden", () => {
  const dir = fixtureRepo();
  commit(
    dir,
    {
      "src/lib/solo/lonely.js": "export function lonely() { return 0; }\n",
      "src/lib/solo/other.js": "export const other = 1;\n",
      // A neighbour's test does not make lonely.js covered.
      "src/lib/solo/other.test.js": 'import { other } from "./other.js";\n',
    },
    "feat: lonely",
  );
  const c = cfg({ impact: { twins: [["src/lib/solo", "server/solo"]] } });
  const rows = buildImpactTable({ cwd: dir, config: c, symbol: "lonely", files: ["src/lib/solo/lonely.js"] }).rows;
  assert.match(rows[0].answer, /src\/lib\/solo\/lonely\.js: no twin at server\/solo\/lonely\.js/);
  assert.match(rows[2].answer, /^no test or corpus of the input files: build an accept \+ reject corpus/);
  assert.match(rows[3].answer, /ceiling registry: unmeasured: no ceiling registry configured/);
  // A registry an editor saved with a byte order mark still reads.
  writeFileSync(join(dir, "bom.json"), `\uFEFF${JSON.stringify({ registered: { "src/lib/engine/parse.js#MAX": {} } })}`);
  const bom = buildImpactTable({ cwd: dir, config: cfg({ impact: { ceilingRegistry: "bom.json" } }), symbol: "parseRow", files: ["src/lib/engine/parse.js"] });
  assert.match(bom.rows[3].answer, /1 entries mention the input files: src\/lib\/engine\/parse\.js#MAX/);
  // A registry reached through a symbolic link a commit may hold is not read: its bytes reach no row.
  const away = mkdtempSync(join(tmpdir(), "pl-i-away-"));
  writeFileSync(join(away, "creds"), "SECRET-TOKEN-BYTES not json");
  symlinkSync(join(away, "creds"), join(dir, "linked.json"));
  const linked = buildImpactTable({ cwd: dir, config: cfg({ impact: { ceilingRegistry: "linked.json" } }), symbol: "parseRow", files: ["src/lib/engine/parse.js"] });
  assert.match(linked.rows[3].answer, /ceiling registry: unmeasured: .*linked\.json.*linked\.json is a symbolic link/);
  assert.doesNotMatch(JSON.stringify(linked.rows), /SECRET/);
  // A directory on its way a link: the same.
  symlinkSync(away, join(dir, "reg"));
  const viaDir = buildImpactTable({ cwd: dir, config: cfg({ impact: { ceilingRegistry: "reg/creds" } }), symbol: "parseRow", files: ["src/lib/engine/parse.js"] });
  assert.match(viaDir.rows[3].answer, /ceiling registry: unmeasured: .*: reg is a symbolic link/);
  assert.doesNotMatch(JSON.stringify(viaDir.rows), /SECRET/);
  assert.match(rows[3].answer, /lonely\.js: 0 catch, 1 fallback returns/);
  assert.equal(rows[4].answer, "no test mocks or imports the input files");
});

test("impact: a test in a top-level test directory counts for S3 when it imports the file, not when it only sits there", () => {
  const dir = fixtureRepo();
  commit(
    dir,
    {
      "lib/rule.mjs": "export function decide(x) { return x > 1; }\n",
      "lib/other.mjs": "export const other = 1;\n",
      "test/rule.test.mjs": 'import { decide } from "../lib/rule.mjs";\ndecide(2);\n',
      // Mocha's layout: no .test. in the name, but under the top-level test directory.
      "test/rule-more.js": 'const { decide } = require("../lib/rule.mjs");\n',
      // An import over several lines, and an awaited dynamic import inside a test body.
      "test/rule-multi.test.mjs": 'import {\n  decide,\n} from "../lib/rule.mjs";\n',
      "test/rule-dyn.spec.mjs": 'test("x", async () => { await import("../lib/rule.mjs"); });\n',
      // A helper or a fixture under the test directory imports it without testing it.
      "test/helpers/factory.mjs": 'import { decide } from "../../lib/rule.mjs";\n',
      "test/fixtures/app/use.mjs": 'import { decide } from "../../../lib/rule.mjs";\n',
      "test/other.test.mjs": 'import { other } from "../lib/other.mjs";\n',
      // Fixture text that quotes an import is not one.
      "test/quotes.test.mjs": 'const text = `import { decide } from "../lib/rule.mjs";`;\nconst t2 = \'import { decide } from "../lib/rule.mjs";\';\n',
      // Production code importing it is a reader (S1), not a test; a helper in a nested test/ is not a test of it.
      "app/use.mjs": 'import { decide } from "../lib/rule.mjs";\nexport const y = decide(2);\n',
      "app/test/factory.mjs": 'import { decide } from "../../lib/rule.mjs";\n',
      // Another package's own "@/utils/format": an alias names no file outside the package.
      "apps/web/src/utils/format.js": "export const format = 1;\n",
      "apps/admin/src/utils/format.js": "export const format = 2;\n",
      "apps/admin/test/format.test.js": 'import { format } from "@/utils/format";\n',
    },
    "feat: rule",
  );
  const s3 = (/** @type {string} */ file) => buildImpactTable({ cwd: dir, config: cfg(), files: [file] }).rows[2].answer;
  assert.equal(s3("lib/rule.mjs"), "tests and corpora of the input files (next to them, or importing them): test/rule-dyn.spec.mjs, test/rule-more.js, test/rule-multi.test.mjs, test/rule.test.mjs");
  assert.match(s3("apps/web/src/utils/format.js"), /^no test or corpus of the input files/);
  writeFileSync(join(dir, "lib", "lonely.mjs"), "export const lonely = 0;\n");
  commit(dir, {}, "feat: lonely");
  assert.match(s3("lib/lonely.mjs"), /^no test or corpus of the input files/);
});

test("impact: color.ui / color.grep = always change no reference, and a git that fails is unmeasured, not 'no references'", () => {
  const dir = fixtureRepo();
  const c = cfg();
  const table = () => buildImpactTable({ cwd: dir, config: c, symbol: "parseRow", files: ["src/lib/engine/parse.js"] }).rows;
  const plain = table();
  assert.match(plain[0].answer, /^references: 7 references in 4 files/);
  for (const key of ["color.ui", "color.grep"]) {
    git(["config", key, "always"], { cwd: dir });
    assert.deepEqual(table(), plain, key);
    git(["config", "--unset", key], { cwd: dir });
  }
  // A config git grep cannot read: exit 128, not the "no match" exit 1.
  git(["config", "grep.threads", "x"], { cwd: dir });
  const [s1, s2] = table();
  assert.match(s1.answer, /^references: unmeasured: git could not read the repository: fatal: bad numeric config value 'x' for 'grep\.threads'/);
  assert.match(s2.answer, /^unmeasured: git could not read the repository: fatal: bad numeric config value/);
  git(["config", "--unset", "grep.threads"], { cwd: dir });
  // The same for the co-change log.
  git(["config", "log.date", "bogus"], { cwd: dir });
  assert.match(table()[0].answer, /co-change: unmeasured: git could not read the repository: fatal: unknown date format bogus/);
});

test("impact: an absolute input path reads like the repository's own, and git that cannot read is unmeasured, not empty", (t) => {
  const dir = fixtureRepo();
  const c = cfg();
  const table = (/** @type {string[]} */ files) => buildImpactTable({ cwd: dir, config: c, symbol: "parseRow", files }).rows.map((r) => r.answer);
  const relative = table(["src/lib/engine/parse.js"]);
  assert.deepEqual(table([join(dir, "src", "lib", "engine", "parse.js")]), relative);
  // The repository's root through another name (macOS: /var is /private/var).
  assert.deepEqual(table([join(realpathSync(dir), "src", "lib", "engine", "parse.js")]), relative);
  // A sparse checkout leaves readers out of the work tree: they come from the index, and a reader added
  // in the work tree but not staged still counts.
  commit(dir, { "src/lib/use.js": "export const q = parseRow;\n" }, "feat: use");
  const full = table(["src/lib/engine/parse.js"])[0];
  git(["sparse-checkout", "set", "src/lib"], { cwd: dir });
  assert.equal(table(["src/lib/engine/parse.js"])[0], full);
  appendFileSync(join(dir, "src", "lib", "use.js"), "export const p = parseRow;\n");
  assert.match(table(["src/lib/engine/parse.js"])[0], /^references: 9 references in 5 files .*src\/lib\/use\.js:1,2[;\n]/);
  git(["sparse-checkout", "disable"], { cwd: dir });
  git(["checkout", "--", "src/lib/use.js"], { cwd: dir });
  // A reader git cannot open: exit 1 like "no match", but with an error on stderr.
  if (process.getuid?.() !== 0) {
    chmodSync(join(dir, "src", "routes", "rows.js"), 0);
    try {
      assert.match(table(["src/lib/engine/parse.js"])[0], /^references: unmeasured: git could not read the repository: .*Permission denied/);
    } finally {
      chmodSync(join(dir, "src", "routes", "rows.js"), 0o644);
    }
  } else t.diagnostic("running as root: file permissions do not stop reads");
  // A broken index: every git-based row says so, nothing throws.
  writeFileSync(join(dir, ".git", "index"), "broken");
  const broken = table(["src/lib/engine/parse.js"]);
  for (const i of [0, 2, 4]) assert.match(broken[i], /unmeasured: .*git could not read the repository/, `S${i + 1}`);
});

test("impact: tests that import without faking do not claim 'every fake is sourced'", () => {
  const dir = fixtureRepo();
  commit(dir, { "src/lib/plain/sum.js": "export const sum = (a, b) => a + b;\n", "src/lib/plain/sum.test.js": 'import { sum } from "./sum.js";\nsum(1, 2);\n' }, "feat: sum");
  const s5 = buildImpactTable({ cwd: dir, config: cfg(), files: ["src/lib/plain/sum.js"] }).rows[4].answer;
  assert.match(s5, /src\/lib\/plain\/sum\.test\.js imports the module \(no fakes\) — no recorded fixture/);
  assert.match(s5, /no test builds fakes of the input files$/);
  assert.ok(!s5.includes("every fake"));
});

test("impact: referenceCommand output replaces git grep (first 40 lines), failure is unmeasured", () => {
  const dir = fixtureRepo();
  writeFileSync(join(dir, "refs.mjs"), "const s = process.argv[2]; for (let i = 1; i <= 45; i++) console.log(`${s} line ${i}`);\n");
  const ok = buildImpactTable({ cwd: dir, config: cfg({ impact: { referenceCommand: "node refs.mjs {symbol}" } }), symbol: "parseRow" }).rows[0];
  assert.deepEqual(ok.commands, ["node refs.mjs parseRow"]);
  assert.match(ok.answer, /references: parseRow line 1\n/);
  assert.match(ok.answer, /parseRow line 40\n…and 5 more lines/);
  assert.ok(!ok.answer.includes("line 41"));
  const bad = buildImpactTable({ cwd: dir, config: cfg({ impact: { referenceCommand: "node no-such-file.mjs {symbol}" } }), symbol: "x", files: ["src/lib/engine/parse.js"] }).rows[0];
  assert.match(bad.answer, /references: unmeasured: reference command failed: /);
});

test("impact: a reference command whose runner is asked to stop reads as ended by that signal, not as a runner that failed", () => {
  const dir = fixtureRepo();
  // The command asks its parent, the runner, to stop: the runner stops the command's group and says so. The command
  // still runs when the runner stops it, and ends by itself 30 s later: a runner that died before it could stop the
  // group (impact-signal-test-under-load) leaves no process behind.
  writeFileSync(join(dir, "ask.mjs"), 'process.kill(process.ppid, "SIGTERM");\nsetTimeout(() => process.exit(0), 30_000);\n');
  const row = buildImpactTable({ cwd: dir, config: cfg({ impact: { referenceCommand: "node ask.mjs {symbol}" } }), symbol: "x", files: ["src/lib/engine/parse.js"] }).rows[0];
  assert.match(row.answer, /reference command failed: killed by SIGTERM/);
});

test("impact: outside a git repository the git-based rows are unmeasured", () => {
  const dir = mkdtempSync(join(tmpdir(), "pl-impact-norepo-"));
  writeFileSync(join(dir, "a.js"), "try {} catch {}\n");
  const rows = buildImpactTable({ cwd: dir, config: cfg(), symbol: "a", files: ["a.js"] }).rows;
  assert.match(rows[0].answer, /^unmeasured: references: git could not read the repository/);
  assert.match(rows[1].answer, /^unmeasured: git could not read the repository/);
  assert.match(rows[2].answer, /^unmeasured: /);
  assert.match(rows[3].answer, /a\.js: 1 catch, 0 fallback returns/);
  assert.match(rows[4].answer, /^unmeasured: /);
});

test("impact: Turkish output and the markdown table", () => {
  const dir = fixtureRepo();
  const c = cfg({ language: "tr", ...IMPACT });
  const table = buildImpactTable({ cwd: dir, config: c, symbol: "parseRow", files: ["src/lib/engine/parse.js"] });
  const md = formatImpactTable(table, c);
  const lines = md.split("\n");
  assert.equal(lines[0], "| # | Soru | Yanıt | Komutlar |");
  assert.equal(lines.length, 7);
  assert.match(lines[2], /^\| S1 \| Bu kararı başka kim okuyor ya da veriyor\? \| başvurular: /);
  assert.ok(lines.slice(2).every((l) => l.startsWith("| S") && l.endsWith(" |")), "one line per row: newlines become <br>");
  assert.match(md, /<br>ikizler: /);
  const empty = formatImpactTable(buildImpactTable({ cwd: dir, config: c }), c);
  assert.match(empty, /\| S2 \| [^|]+ \| ölçülmedi: sembol verilmedi \|/);
  // A pipe in an answer does not split the cell.
  const piped = formatImpactTable({ rows: [{ id: "S1", question: "q", answer: "a | b", commands: ["x|y"] }] }, cfg());
  assert.match(piped, /\| S1 \| q \| a \\\| b \| `x\\\|y` \|/);
});

test("impact: module specifiers resolve relative paths and aliases, never bare packages", () => {
  assert.ok(specifierRefersTo("../lib/engine/parse.js", "src/routes/rows.test.js", "src/lib/engine/parse.js"));
  assert.ok(specifierRefersTo("./parse", "src/lib/engine/parse.test.ts", "src/lib/engine/parse.ts"));
  assert.ok(specifierRefersTo("@/lib/engine/parse", "src/x.test.ts", "src/lib/engine/parse.ts"));
  assert.ok(specifierRefersTo("./engine", "src/lib/a.test.ts", "src/lib/engine/index.ts"));
  assert.ok(!specifierRefersTo("parse", "src/x.test.ts", "src/lib/parse.ts"), "bare package name");
  assert.ok(!specifierRefersTo("./parse", "src/other/x.test.ts", "src/lib/parse.ts"), "relative to a different directory");
});

test("impact audit: a test file that is there but cannot be read leaves its rows unmeasured, never \"no test\", and the other rows stand", (t) => {
  if (process.getuid?.() === 0) return t.skip("root reads any file");
  const dir = fixtureRepo();
  const config = loadConfig({ cwd: dir, env: {} });
  const test = join(dir, "src/routes/rows.test.js");
  chmodSync(test, 0o000);
  try {
    const rows = buildImpactTable({ cwd: dir, config, symbol: "parseRow", files: ["src/lib/engine/parse.js"] }).rows;
    const s5 = rows.find((r) => r.id === "S5");
    assert.match(String(s5?.answer), /^unmeasured: src\/routes\/rows\.test\.js could not be read: EACCES$/);
    assert.doesNotMatch(String(s5?.answer), /no test/i);
    assert.deepEqual(rows.map((r) => r.id), ["S1", "S2", "S3", "S4", "S5"]);
    // git grep cannot read it either: S1 says so too. S4 reads only the input file, and stands.
    assert.match(String(rows.find((r) => r.id === "S1")?.answer), /references: unmeasured: /);
    assert.match(String(rows.find((r) => r.id === "S4")?.answer), /src\/lib\/engine\/parse\.js: 2 catch/);
  } finally {
    chmodSync(test, 0o644);
  }
});

test("impact audit: files git does not track yet but does not ignore count as readers and tests on a line of their own, copies of the tree and ignored ones do not", () => {
  const dir = fixtureRepo();
  const c = cfg();
  const table = () => buildImpactTable({ cwd: dir, config: c, symbol: "parseRow", files: ["src/lib/engine/parse.js"] }).rows.map((r) => r.answer);
  const before = table();
  assert.match(before[0], /^references: 7 references in 4 files/);
  // A reader and a test written before their first commit, and the same in an ignored folder.
  writeFileSync(join(dir, ".gitignore"), "scratch/\n");
  // A tracked file under an ignore rule stays a reader: the walk --untracked makes skips it.
  mkdirSync(join(dir, "src", "kept", "scratch"), { recursive: true });
  writeFileSync(join(dir, "src", "kept", "scratch", "pinned.js"), "export const k = parseRow;\n");
  git(["add", "-f", "src/kept/scratch/pinned.js"], { cwd: dir });
  mkdirSync(join(dir, "src", "jobs", "scratch"));
  for (const at of ["src/jobs", "src/jobs/scratch"]) {
    writeFileSync(join(dir, at, "weekly.js"), 'import { parseRow } from "../lib/engine/parse.js";\nparseRow("[]");\n');
  }
  mkdirSync(join(dir, "src", "lib", "engine", "scratch"));
  for (const at of ["src/lib/fresh.test.js", "src/lib/engine/scratch/fresh.test.js"]) {
    writeFileSync(join(dir, at), 'import { vi } from "vitest";\nimport { parseRow } from "./engine/parse.js";\nvi.fn(parseRow);\n');
  }
  // A lab copy of the tree, untracked: it reads the symbol as the original does, and its route is no entry point.
  mkdirSync(join(dir, "lab", "base", "src", "routes"), { recursive: true });
  writeFileSync(join(dir, "lab", "base", "src", "routes", "rows.js"), readFileSync(join(dir, "src", "routes", "rows.js")));
  // A new file whose path ends with a tracked one but whose text differs (a new package beside the tree) is no copy:
  // it is named.
  mkdirSync(join(dir, "web", "src", "routes"), { recursive: true });
  writeFileSync(join(dir, "web", "src", "routes", "rows.js"), 'import { parseRow } from "../../../src/lib/engine/parse.js";\nexport const put = (l) => parseRow(l);\n');
  const after = table();
  assert.match(after[0], /^references: 8 references in 5 files [^\n]*src\/kept\/scratch\/pinned\.js:1;[^\n]*\nuntracked: 4 references in 2 files git does not track yet: [^\n]*src\/jobs\/weekly\.js:1,2[^\n]*web\/src\/routes\/rows\.js:1,2[^\n]*; 1 untracked copies of tracked files left out\ntwins: /);
  assert.doesNotMatch(after[0], /jobs\/scratch|lab\//);
  assert.match(after[1], /: src\/jobs\/nightly\.js, src\/routes\/rows\.js$/);
  assert.equal(after[1].includes("lab/"), false);
  assert.doesNotMatch(before[2], /fresh/);
  assert.match(after[2], /src\/lib\/fresh\.test\.js/);
  assert.match(after[4], /^src\/lib\/fresh\.test\.js imports the module and builds fakes — no recorded fixture$/m);
  for (const row of after) assert.doesNotMatch(row, /(?:jobs|engine)\/scratch/);
  assert.deepEqual(buildImpactTable({ cwd: dir, config: c, symbol: "parseRow", files: ["src/lib/engine/parse.js"] }).rows[0].commands.slice(0, 2), ["git grep -n -w -F -e parseRow", "git grep --untracked -n -w -F -e parseRow"]);
});

test("impact audit: a tracked link to a pipe is never opened: S3 and S5 are unmeasured and name it", async () => {
  const dir = fixtureRepo();
  const pipe = join(mkdtempSync(join(tmpdir(), "pl-pipe-")), "fifo");
  execFileSync("mkfifo", [pipe]);
  symlinkSync(pipe, join(dir, "src", "lib", "engine", "loop.test.js"));
  git(["add", "-A"], { cwd: dir });
  // A writer for every open, so a read that opens the pipe gets one line and ends instead of waiting for ever; with
  // no reader the writer waits in its open until it is stopped.
  const writer = spawn(process.execPath, ["-e", 'const fs = require("node:fs"); for (;;) fs.writeFileSync(process.env.FIFO, "x");'], { env: { ...process.env, FIFO: pipe }, stdio: "ignore" });
  const ended = new Promise((done) => writer.once("exit", done));
  try {
    const rows = buildImpactTable({ cwd: dir, config: cfg(), symbol: "parseRow", files: ["src/lib/engine/parse.js"] }).rows;
    for (const i of [2, 4]) assert.match(rows[i].answer, /^unmeasured: src\/lib\/engine\/loop\.test\.js could not be read: ENOTREG$/, rows[i].id);
    assert.match(rows[3].answer, /src\/lib\/engine\/parse\.js: 2 catch/);
  } finally {
    writer.kill("SIGKILL");
    await ended;
  }
});

test("impact audit: a shallow clone's co-change is unmeasured, with what the clone holds", () => {
  const dir = fixtureRepo();
  const c = cfg();
  const s1 = (/** @type {string} */ cwd) => buildImpactTable({ cwd, config: c, symbol: "parseRow", files: ["src/lib/engine/parse.js"] }).rows[0];
  assert.match(s1(dir).answer, /\nco-change: src\/ui\/view\.js \(3 commits\)$/);
  const shallow = join(mkdtempSync(join(tmpdir(), "pl-shallow-")), "c");
  git(["clone", "-q", "--depth", "1", pathToFileURL(dir).href, shallow], { cwd: dir });
  const row = s1(shallow);
  assert.match(row.answer, /\nco-change: unmeasured: this clone is shallow, .*; in what it holds: no file changed together with the input files in at least 3 commits$/);
  assert.ok(row.commands.includes("git rev-parse --is-shallow-repository"));
});

test("impact audit: a corpus or fixture counts for a file only when its name holds the file's name whole", () => {
  const dir = fixtureRepo();
  commit(
    dir,
    {
      "src/net/io.js": "export const io = 1;\n",
      "src/net/__fixtures__/ratio.json": "{}\n",
      "src/net/__fixtures__/ratio/cases.json": "{}\n",
      "src/net/portfolio-corpus.txt": "x\n",
      "src/net/ions-corpus.txt": "x\n",
      "src/net/__fixtures__/data.json": "{}\n",
      "src/net/send.js": "export const send = 1;\n",
      "src/net/send.test.js": 'import { vi } from "vitest";\nimport { send } from "./send.js";\nimport cases from "./__fixtures__/old-data.json";\nimport kept from "./__fixtures__/data.json.bak";\nvi.fn(send);\n',
    },
    "feat: net",
  );
  const rows = (/** @type {string} */ file) => buildImpactTable({ cwd: dir, config: cfg(), files: [file] }).rows.map((r) => r.answer);
  assert.match(rows("src/net/io.js")[2], /^no test or corpus of the input files/);
  assert.match(rows("src/net/send.js")[2], /\(next to them, or importing them\): src\/net\/send\.test\.js$/);
  assert.match(rows("src/net/send.js")[4], /^src\/net\/send\.test\.js imports the module and builds fakes — no recorded fixture\nfakes without a recorded source: src\/net\/send\.test\.js$/);
  // Named whole, both count.
  commit(dir, { "src/net/io-cases-corpus.txt": "x\n", "src/net/__fixtures__/io/x.json": "{}\n", "src/net/send.test.js": 'import { vi } from "vitest";\nimport { send } from "./send.js";\nimport cases from "./__fixtures__/data.json";\nvi.fn(send);\n' }, "test: net");
  assert.match(rows("src/net/io.js")[2], /: src\/net\/io-cases-corpus\.txt, src\/net\/__fixtures__\/io\/x\.json$/);
  assert.match(rows("src/net/send.js")[2], /: src\/net\/send\.test\.js, src\/net\/__fixtures__\/data\.json$/);
  assert.match(rows("src/net/send.js")[4], /— recorded fixture: src\/net\/__fixtures__\/data\.json\nevery fake cites a recorded fixture$/);
});

test("impact audit: a test in a merge conflict is one test, not one per stage", () => {
  const dir = fixtureRepo();
  const sum = 'import { vi } from "vitest";\nimport { sum } from "./sum.js";\nvi.fn(sum);\n';
  commit(dir, { "src/lib/plain/sum.js": "export const sum = (a, b) => a + b;\n", "src/lib/plain/sum.test.js": sum }, "feat: sum");
  git(["checkout", "-q", "-b", "side"], { cwd: dir });
  commit(dir, { "src/lib/plain/sum.test.js": sum + "// side\n" }, "test: side");
  git(["checkout", "-q", "main"], { cwd: dir });
  commit(dir, { "src/lib/plain/sum.test.js": sum + "// main\n" }, "test: main");
  const merge = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "merge", "-q", "side"], { cwd: dir, encoding: "utf8" });
  assert.equal(merge.status, 1, merge.stderr);
  assert.equal(git(["ls-files", "--", "src/lib/plain/sum.test.js"], { cwd: dir }).trim().split("\n").length, 3, "git lists the path once per stage");
  const s5 = buildImpactTable({ cwd: dir, config: cfg(), files: ["src/lib/plain/sum.js"] }).rows[4].answer;
  assert.equal(s5, "src/lib/plain/sum.test.js imports the module and builds fakes — no recorded fixture\nfakes without a recorded source: src/lib/plain/sum.test.js");
});

test("impact audit: an untracked repository inside the tree is no file: it is cited by no test and read as none", () => {
  const dir = fixtureRepo();
  // Under the fixtures beside the input file, and one whose folder name looks like a test.
  // One more named after the input file's stem: as its folder it would be listed as that file's corpus.
  for (const at of ["src/lib/engine/__fixtures__/repo", "src/lib/engine/x.test.repo", "src/lib/engine/__fixtures__/parse"]) {
    mkdirSync(join(dir, at), { recursive: true });
    git(["init", "-q"], { cwd: join(dir, at) });
    writeFileSync(join(dir, at, "a"), "a\n");
  }
  assert.ok(git(["ls-files", "--others", "--exclude-standard"], { cwd: dir }).split("\n").includes("src/lib/engine/__fixtures__/repo/"), "git lists it as its folder");
  const rows = buildImpactTable({ cwd: dir, config: cfg(), files: ["src/lib/engine/parse.js"] }).rows.map((r) => r.answer);
  assert.match(rows[2], /: src\/lib\/engine\/parse\.test\.js, src\/lib\/engine\/__fixtures__\/rows\.jsonl$/);
  assert.match(rows[4], /^src\/routes\/rows\.test\.js mocks the module — no recorded fixture$/m);
  assert.match(rows[4], /^fakes without a recorded source: src\/routes\/rows\.test\.js$/m);
  for (const row of rows) assert.doesNotMatch(row, /repo|unmeasured: src/);
});

test("impact audit: an input file whose stem is empty claims no corpus or fixture", () => {
  const dir = fixtureRepo();
  commit(dir, { "src/lib/engine/.js": "export {};\n", "src/lib/engine/__fixtures__/_x.json": "{}\n" }, "feat: dot file");
  assert.match(buildImpactTable({ cwd: dir, config: cfg(), files: ["src/lib/engine/.js"] }).rows[2].answer, /^no test or corpus of the input files/);
});

/** A repository of the given files, one commit. @param {Record<string, string>} files */
function repoOf(files) {
  const dir = mkdtempSync(join(tmpdir(), "pl-impact-lang-"));
  git(["init", "-q", "-b", "main"], { cwd: dir });
  commit(dir, files, "feat: initial");
  return dir;
}

const PY_MOD = [
  "import json",
  "",
  "def load(path):",
  "    try:",
  "        return json.loads(open(path).read())",
  "    except FileNotFoundError:",
  "        return None",
  "    except (ValueError, OSError) as err:",
  "        return {}  # unreadable",
  "",
  "def names(rows):",
  "    if not rows:",
  "        return []",
  "    return [r for r in rows]  # not a fallback",
  "",
].join("\n");

test("impact language: a Python file is searched with Python's words: except, its pytest tests, their patches and fakes", () => {
  const dir = repoOf({
    "src/pkg/__init__.py": "",
    "src/pkg/store.py": PY_MOD,
    "src/pkg/cli.py": "from pkg.store import load\nload('x')\n",
    // Beside the file by pytest's name, importing nothing of it.
    "src/pkg/test_store.py": "def test_nothing():\n    assert True\n",
    // Elsewhere, importing the module by its dotted name and patching it.
    "tests/test_loading.py": 'from unittest import mock\nfrom pkg.store import load\n\n@mock.patch("pkg.store.json")\ndef test_load(j):\n    load("x")\n',
    // A relative import from inside the package's own tests folder, with fakes.
    "src/pkg/tests/store_test.py": "from unittest.mock import MagicMock\nfrom .. import store\n\ndef test_names():\n    store.names(MagicMock())\n",
    // pytest's shared fixtures, patching through monkeypatch with a string target.
    "tests/conftest.py": 'import pytest\n\n@pytest.fixture\ndef no_disk(monkeypatch):\n    monkeypatch.setattr("pkg.store.open", lambda p: None)\n',
    // A one-part import names another package's module of the same name: not this file.
    "tests/test_other.py": "import store\nfrom json import loads\n",
    // A neighbour's test.
    "tests/test_cli.py": "from pkg.cli import main\n",
  });
  const rows = buildImpactTable({ cwd: dir, config: cfg(), symbol: "load", files: ["src/pkg/store.py"] }).rows.map((r) => r.answer);
  // S1: the tests that name load are tests, not readers.
  assert.match(rows[0], /^references: 2 references in 1 files .*: src\/pkg\/cli\.py:1,2$/m);
  // S3: named beside it, importing it by a dotted or a relative name; not the one-part name, not the neighbour's.
  assert.match(rows[2], /^tests and corpora of the input files \(next to them, or importing them\): src\/pkg\/test_store\.py, src\/pkg\/tests\/store_test\.py, tests\/test_loading\.py$/);
  // S4: except and Python's empty returns, never JavaScript's catch.
  assert.match(rows[3], /fallback paths: src\/pkg\/store\.py: 2 except, 3 fallback returns \(return None\/\[\]\/\{\}\/0\)$/);
  assert.ok(rows.every((r) => !/unmeasured: (?!no ceiling registry|no twin)/.test(r)), rows.join("\n"));
  // S5: the patch, the conftest's string target, the relative import with fakes.
  assert.match(rows[4], /^tests\/test_loading\.py mocks the module — no recorded fixture$/m);
  assert.match(rows[4], /^tests\/conftest\.py mocks the module — no recorded fixture$/m);
  assert.match(rows[4], /^src\/pkg\/tests\/store_test\.py imports the module and builds fakes — no recorded fixture$/m);
  assert.doesNotMatch(rows[4], /test_other|test_cli|test_store\.py/);
  const s5Commands = buildImpactTable({ cwd: dir, config: cfg(), files: ["src/pkg/store.py"] }).rows[4].commands;
  assert.ok(s5Commands.some((x) => x.startsWith("git grep -lE 'patch")), s5Commands.join("\n"));
  assert.ok(!s5Commands.some((x) => x.includes("*.test.*")), "no JavaScript test search for a Python file");
  // Beside a file of a kind with no search, the found tests stand and that file is said unmeasured after them.
  const mixed = buildImpactTable({ cwd: dir, config: cfg(), files: ["src/pkg/store.py", "native/fast.rs"] }).rows[4].answer;
  assert.match(mixed, /^tests\/test_loading\.py mocks the module — no recorded fixture$/m);
  assert.match(mixed, /\nfakes without a recorded source: .*\nunmeasured: no fake search for the language of native\/fast\.rs \(Rust\)$/);
});

test("impact language: a Go file is searched with Go's words: its _test.go, err != nil, a zero returned with a nil error; its fakes are unmeasured", () => {
  const dir = repoOf({
    "store/store.go": [
      "package store",
      "",
      "func Load(p string) (*Row, error) {",
      "\tb, err := read(p)",
      "\tif err != nil {",
      "\t\treturn nil, nil",
      "\t}",
      "\tif err := check(b); err != nil {",
      "\t\treturn nil, err",
      "\t}",
      '\treturn &Row{}, nil',
      "}",
      "",
      "func Count() (int, error) { return 0, nil }",
      "",
    ].join("\n"),
    "store/store_test.go": "package store\n\nfunc TestLoad(t *testing.T) { Load(\"x\") }\n",
    "store/other_test.go": "package store\n",
    "cmd/main.go": "package main\n\nfunc main() { store.Load(\"x\") }\n",
  });
  const rows = buildImpactTable({ cwd: dir, config: cfg(), symbol: "Load", files: ["store/store.go"] }).rows.map((r) => r.answer);
  assert.match(rows[0], /^references: 1 references in 1 files .*: cmd\/main\.go:3$/m);
  // go test builds every _test.go of the folder into the package: the package's tests, never matched to the file.
  assert.equal(rows[2], "package tests of store/store.go (go test builds every _test.go of its folder into one package; not matched to the file itself): store/other_test.go, store/store_test.go");
  const cache = buildImpactTable({ cwd: dir, config: cfg(), files: ["cmd/main.go"] }).rows[2].answer;
  assert.equal(cache, "no test or corpus of the input files: build an accept + reject corpus and a failing test first");
  assert.match(rows[3], /store\/store\.go: 2 error checks \(err != nil\), 2 zero returns with a nil error/);
  assert.equal(rows[4], "unmeasured: no fake search for the language of store/store.go (Go)");
});

test("impact language: files of several kinds say what each count covered, and a kind with no search is unmeasured, never 0 or no test", () => {
  const dir = repoOf({
    "a.js": "try { f(); } catch (e) { g(); }\nexport const x = () => { return null; };\n",
    "b.ts": "export function y() { try { return 1; } catch { return 0; } }\n",
    "m.py": "try:\n    pass\nexcept Exception:\n    pass\n",
    "lib.rs": "fn main() { match x { Err(_) => {}, Ok(_) => {} } } // catch (\n",
    "data.json": '{"catch": "return null"}\n',
    "bin/tool": "#!/usr/bin/env python3\ntry:\n    pass\nexcept OSError:\n    pass\n",
    "bin/run": "echo catch (x) { }\n",
  });
  const files = ["a.js", "b.ts", "m.py", "lib.rs", "data.json", "bin/tool", "bin/run"];
  const rows = buildImpactTable({ cwd: dir, config: cfg(), files }).rows.map((r) => r.answer);
  const fallbacks = rows[3].split("\n").find((l) => l.startsWith("fallback paths: ")) ?? "";
  assert.equal(
    fallbacks,
    "fallback paths: " +
      [
        "JavaScript files (1): 1 catch, 1 fallback returns (return []/null/0)",
        "TypeScript files (1): 1 catch, 1 fallback returns (return []/null/0)",
        "Python files (2): 2 except, 0 fallback returns (return None/[]/{}/0)",
        "Rust files (1): unmeasured: no catch or fallback search for Rust files",
        ".json files (1): unmeasured: no catch or fallback search for .json files",
        "extensionless files (1): unmeasured: no catch or fallback search for extensionless files",
        "a.js: 1 catch, 1 fallback returns (return []/null/0)",
        "b.ts: 1 catch, 1 fallback returns (return []/null/0)",
        "m.py: 1 except, 0 fallback returns (return None/[]/{}/0)",
        "lib.rs: unmeasured: no catch or fallback search for Rust files",
        "data.json: unmeasured: no catch or fallback search for .json files",
        "bin/tool: 1 except, 0 fallback returns (return None/[]/{}/0)",
        "bin/run: unmeasured: no catch or fallback search for extensionless files",
      ].join("; "),
  );
  const unsearched = "lib.rs (Rust), data.json (.json), bin/run (extensionless)";
  assert.equal(rows[2], `no test or corpus of the input files: build an accept + reject corpus and a failing test first\nunmeasured: no test search for the language of ${unsearched}`);
  assert.equal(rows[4], `no test mocks or imports the input files\nunmeasured: no fake search for the language of ${unsearched}`);
  // One kind alone: no summary, and the file's own line.
  const one = buildImpactTable({ cwd: dir, config: cfg(), files: ["m.py"] }).rows[3].answer;
  assert.match(one, /fallback paths: m\.py: 1 except, 0 fallback returns \(return None\/\[\]\/\{\}\/0\)$/);
  // Every file of a kind with no search: each row says unmeasured, never a count.
  const none = buildImpactTable({ cwd: dir, config: cfg(), files: ["lib.rs"] }).rows.map((r) => r.answer);
  assert.equal(none[2], "unmeasured: no test search for the language of lib.rs (Rust)");
  assert.equal(none[3], "unmeasured: ceiling registry: no ceiling registry configured (impact.ceilingRegistry); fallback paths: lib.rs: no catch or fallback search for Rust files");
  assert.equal(none[4], "unmeasured: no fake search for the language of lib.rs (Rust)");
  // In Turkish too.
  const tr = buildImpactTable({ cwd: dir, config: cfg({ language: "tr" }), files: ["m.py", "lib.rs"] }).rows.map((r) => r.answer);
  assert.match(tr[3], /geri dönüş yolları: Python dosyaları \(1\): 1 except, 0 geri dönüş .*; Rust dosyaları \(1\): ölçülmedi: Rust dosyaları için catch ya da geri dönüş araması yok; m\.py: /);
  assert.match(tr[2], /ölçülmedi: şu dosyaların dili için test araması yok: lib\.rs \(Rust\)$/);
});

test("impact language: a file's language comes from its extension, else from its #! line, else it has none", () => {
  const no = () => assert.fail("an extension decides without reading the file");
  /** @param {string} p @param {string | null} [text] */
  const of = (p, text) => {
    const r = languageOf(p, text === undefined ? no : () => text);
    return `${r.language?.id ?? "-"} ${r.kind}`;
  };
  assert.equal(of("a/b.mjs"), "js JavaScript");
  assert.equal(of("a/b.tsx"), "js TypeScript");
  assert.equal(of("a/b.vue"), "js JavaScript");
  assert.equal(of("a/B.PY"), "py Python");
  assert.equal(of("a/b.pyi"), "py Python");
  assert.equal(of("a/b.go"), "go Go");
  assert.equal(of("a/b.rs"), "- Rust");
  assert.equal(of("a/b.yaml"), "- .yaml");
  assert.equal(of("a/.js"), "js JavaScript");
  assert.equal(of("bin/x", "#!/usr/bin/env -S node --no-warnings\n"), "js JavaScript");
  assert.equal(of("bin/x", "#!/usr/local/bin/python3.12\n"), "py Python");
  assert.equal(of("bin/x", "#! /usr/bin/env tsx\n"), "js TypeScript");
  assert.equal(of("bin/x", "#!/bin/bash\n"), "- shell");
  assert.equal(of("bin/x", "#!/usr/bin/awk -f\n"), "- extensionless");
  assert.equal(of("bin/x", "print('no #! line')\n"), "- extensionless");
  assert.equal(of("bin/x", null), "- extensionless");
  const unreadable = languageOf("bin/x", () => {
    throw new Error("EISDIR");
  });
  assert.deepEqual([unreadable.language, unreadable.kind], [null, "extensionless"]);
});

test("impact language: a Python module name resolves from the roots its test can import from, and names every file it may be", () => {
  const known = new Set(["src/pkg/store.py", "src/pkg/__init__.py", "app/pkg/__init__.py", "store.py", "services/users/app/models.py", "services/orders/app/models.py", "app/models.py"]);
  /** @param {string} name @param {number} dots @param {string} from */
  const r = (name, dots, from) => pyResolve(name, dots, from, known).map((f) => (f === ANCESTOR_ONLY ? "(ancestor)" : f)).join(" ");
  // From pytest's default roots (the first folder up from the test with no __init__.py, the top, src/ at the top);
  // a name also found from another folder above the test is marked, so it reads as a candidate.
  assert.equal(r("pkg.store", 0, "tests/test_a.py"), "src/pkg/store.py");
  assert.equal(r("src.pkg.store", 0, "tests/test_a.py"), "src/pkg/store.py");
  assert.equal(r("pkg.storex", 0, "tests/test_a.py"), "");
  assert.equal(r("x.src.pkg.store", 0, "tests/test_a.py"), "");
  // A one-part name: the top's store.py from tests/; from inside the package src/pkg, Python 3 has no implicit
  // relative import, so src/pkg/store.py is only a candidate beside the top's (`import logging` there is most likely
  // the standard library's).
  assert.equal(r("store", 0, "tests/test_a.py"), "store.py");
  assert.equal(r("store", 0, "src/pkg/test_a.py"), "store.py src/pkg/store.py (ancestor)");
  // A package is its __init__.py.
  assert.equal(r("app.pkg", 0, "tests/test_a.py"), "app/pkg/__init__.py");
  assert.equal(r("pkg", 0, "tests/test_a.py"), "src/pkg/__init__.py");
  // Another service's module of the same dotted name is under none of the test's roots; one under two roots is both.
  assert.equal(r("app.models", 0, "services/orders/tests/test_m.py"), "app/models.py services/orders/app/models.py (ancestor)");
  assert.equal(r("app.models", 0, "services/users/test_m.py"), "services/users/app/models.py app/models.py");
  // Relative: one dot is the test's own folder, each more one up.
  assert.equal(r("store", 1, "src/pkg/test_a.py"), "src/pkg/store.py");
  assert.equal(r("store", 2, "src/pkg/tests/test_a.py"), "src/pkg/store.py");
  assert.equal(r("pkg.store", 2, "src/pkg/test_a.py"), "src/pkg/store.py");
  assert.equal(r("", 1, "src/pkg/test_a.py"), "src/pkg/__init__.py");
  assert.equal(r("store", 1, "src/other/test_a.py"), "");
  assert.equal(r("store", 9, "src/pkg/test_a.py"), "");
  assert.equal(r("", 0, "src/pkg/test_a.py"), "");
});

const CANDIDATES = "candidates, not sure to test the input files (a file under a tests folder with no default test name, or an import that names more than one file): ";

/** S3 and S5 of one file. @param {string} dir @param {string} f */
const s35 = (dir, f) => {
  const rows = buildImpactTable({ cwd: dir, config: cfg(), files: [f] }).rows;
  return [rows[2].answer, rows[4].answer];
};

test("impact language review 1: unittest's and Django's test names count, and a tests folder's other files are candidates, never no test", () => {
  const dir = repoOf({
    // Django's runner and python -m unittest find test*.py: web/tests.py.
    "web/models.py": "def total(xs):\n    return sum(xs)\n",
    "web/tests.py": "import unittest\nfrom web.models import total\n",
    // A file under tests/ with no default test name: a helper, or a test under the project's own names.
    "src/shop/__init__.py": "",
    "src/shop/store.py": "class Store:\n    pass\n",
    "tests/check_store.py": "from shop.store import Store\n",
  });
  const [web3, web5] = s35(dir, "web/models.py");
  assert.equal(web3, "tests and corpora of the input files (next to them, or importing them): web/tests.py");
  assert.match(web5, /^web\/tests\.py imports the module \(no fakes\) — no recorded fixture$/m);
  const [store3, store5] = s35(dir, "src/shop/store.py");
  assert.equal(store3, `${CANDIDATES}tests/check_store.py`);
  assert.equal(store5, "tests/check_store.py imports the module (no fakes) — no recorded fixture (candidate: not sure to be a test of the input files)\nno test builds fakes of the input files");
});

test("impact language review 1: another service's module of the same dotted name is not this file's, and a name two roots resolve is a candidate", () => {
  const dir = repoOf({
    "services/users/app/models.py": "class User:\n    pass\n",
    "services/orders/app/models.py": "class Order:\n    pass\n",
    "services/orders/tests/test_models.py": "from app.models import Order\n",
  });
  assert.deepEqual(s35(dir, "services/users/app/models.py"), ["no test or corpus of the input files: build an accept + reject corpus and a failing test first", "no test mocks or imports the input files"]);
  // From services/orders/tests pytest puts only that folder on the path: its own service's app is a candidate.
  assert.equal(s35(dir, "services/orders/app/models.py")[0], `${CANDIDATES}services/orders/tests/test_models.py`);
  // The test's own service and the top both hold app/models.py: the name is either, so neither is said tested.
  commit(dir, { "app/models.py": "class Order:\n    pass\n" }, "feat: a top-level app");
  const [s3, s5] = s35(dir, "services/orders/app/models.py");
  assert.equal(s3, `${CANDIDATES}services/orders/tests/test_models.py`);
  assert.match(s5, /^services\/orders\/tests\/test_models\.py imports the module \(no fakes\) — no recorded fixture \(candidate: not sure to be a test of the input files\)$/m);
});

test("impact language review 2: a name a test resolves only from a package folder above it is a candidate, never a sure test (import logging in a package beside a logging.py)", () => {
  const dir = repoOf({
    "src/shop/__init__.py": "",
    "src/shop/logging.py": "def log():\n    return 1\n",
    "src/shop/tests/__init__.py": "",
    "src/shop/tests/test_other.py": "import logging\n\ndef test_x():\n    logging.getLogger()\n",
  });
  // pytest's default mode puts src/ on the path (the first folder up with no __init__.py), where `logging` is the
  // standard library's; src/shop/logging.py is only reached by a runner started in src/shop.
  assert.equal(s35(dir, "src/shop/logging.py")[0], `${CANDIDATES}src/shop/tests/test_other.py`);
});

test("impact language review 1: a package's __init__.py is imported and patched by its package's name, and a test of one of its modules is that module's", () => {
  const dir = repoOf({
    "kit/__init__.py": "def make():\n    return 1\n",
    "kit/parts.py": "X = 1\n",
    "tests/test_kit.py": 'from unittest.mock import patch\nfrom kit import make\n\ndef test_make():\n    with patch("kit.make"):\n        make()\n',
    "tests/test_parts.py": 'from unittest.mock import patch\nfrom kit import parts\n\ndef test_parts():\n    with patch("kit.parts.X", 2):\n        pass\n',
  });
  const [init3, init5] = s35(dir, "kit/__init__.py");
  assert.equal(init3, "tests and corpora of the input files (next to them, or importing them): tests/test_kit.py");
  assert.equal(init5, "tests/test_kit.py mocks the module — no recorded fixture\nfakes without a recorded source: tests/test_kit.py");
  const [parts3, parts5] = s35(dir, "kit/parts.py");
  assert.equal(parts3, "tests and corpora of the input files (next to them, or importing them): tests/test_parts.py");
  assert.equal(parts5, "tests/test_parts.py mocks the module — no recorded fixture\nfakes without a recorded source: tests/test_parts.py");
});
