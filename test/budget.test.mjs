import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { git, indexEntries } from "../plugin/core/git.mjs";
import { ruleKey, instructionBudget, readBudgets, recordBudget, previousBudget, weightedTokens } from "../plugin/setup/budget.mjs";
import { folderName } from "../plugin/adapters/claude-code/agent-usage.mjs";
import { importsOf } from "../plugin/setup/scan.mjs";
import { lineKey } from "../plugin/plan/audit.mjs";
import { checkSetup } from "../plugin/setup/doctor.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "plugin", "scripts", "ennyn.mjs");
/** The metrics-log corpus of the cycle 14 security audit's data review. */
const CELLS = join(dirname(fileURLToPath(import.meta.url)), "__fixtures__", "metrics-log", "cells.json");

/** @param {string} dir @param {Record<string, string>} files */
function put(dir, files) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

const RULE = "Commit messages are written in English with a conventional type";

test("budget: the same rule under other list markers, numbering, quotes, pipes or emphasis is one rule", () => {
  const same = [`- **${RULE}**`, `1. ${RULE}`, `> ${RULE}`, `| \`${RULE}\` |`, `   * ${RULE.toUpperCase()}`, `${RULE}`];
  assert.equal(new Set(same.map(ruleKey)).size, 1);
  assert.notEqual(ruleKey(`${RULE}, except docs`), ruleKey(RULE));
});

test("budget: sizes by load kind; repeats across loaded files, marked when a copy loads every session; not headings, code or other agents' files", () => {
  const dir = mkdtempSync(join(tmpdir(), "en-budget-"));
  const HEADING = "## Commit messages and the rules for writing them well";
  const CODE = "npm run validate:fast -- --only the checks that touch this file";
  const claude = `# Rules\n${HEADING}\n- **${RULE}**\nA rule that is written in this one file only and nowhere else\n${CODE}\nshort line\n`;
  // In the other file the heading repeats, and the command sits inside a code block: neither is a repeated rule.
  const always = `${HEADING}\n1. ${RULE}\n\`\`\`sh\n${CODE}\n\`\`\`\n`;
  const scoped = (/** @type {string} */ name) => `---\npaths:\n  - src/${name}/**\n---\n- Every handler validates its input before it reads the database\n`;
  const files = { "CLAUDE.md": claude, ".claude/rules/always.md": always, ".claude/rules/a.md": scoped("a"), ".claude/rules/b.md": scoped("b"), "AGENTS.md": `- ${RULE}\n` };
  put(dir, files);
  const b = instructionBudget(dir, Object.keys(files));
  assert.equal(b.always, Buffer.byteLength(claude) + Buffer.byteLength(always));
  assert.equal(b.onDemand, 2 * Buffer.byteLength(scoped("a")));
  assert.equal(b.files, 4, "AGENTS.md is not loaded by Claude Code unless imported");
  // Rules for different paths may never load together: a repeat, but not one loaded twice every session.
  assert.deepEqual(b.repeated.map((r) => [r.files, r.everySession]), [
    [[".claude/rules/always.md", "CLAUDE.md"], true],
    [[".claude/rules/a.md", ".claude/rules/b.md"], false],
  ]);
  assert.deepEqual([b.repeatedLines, b.repeatedEverySession], [2, 1]);
  const empty = instructionBudget(mkdtempSync(join(tmpdir(), "en-budget0-")), []);
  assert.deepEqual([empty.always, empty.repeatedLines], [0, 0]);
});

test("budget (review): whether AGENTS.md loads is decided by tracked files, so an untracked CLAUDE.local.md moves no shared number", () => {
  const agents = `- ${RULE}\n`;
  const count = (/** @type {Record<string, string>} */ files) => {
    const dir = mkdtempSync(join(tmpdir(), "en-budget-agents-"));
    put(dir, files);
    return instructionBudget(dir, ["AGENTS.md"]);
  };
  // The same tracked files: AGENTS.md loads in every session, on this machine's CLAUDE.local.md or not.
  assert.equal(count({ "AGENTS.md": agents }).always, Buffer.byteLength(agents));
  const local = count({ "AGENTS.md": agents, "CLAUDE.local.md": "notes of this machine\n" });
  assert.equal(local.always, Buffer.byteLength(agents));
  assert.deepEqual(local.untracked, ["CLAUDE.local.md"]);
});

test("budget audit: a metrics log that cannot be read is no empty log", (t) => {
  if (process.getuid?.() === 0) return t.skip("root reads any file");
  const dir = mkdtempSync(join(tmpdir(), "en-budget-log-"));
  const log = join(dir, "metrics.jsonl");
  writeFileSync(log, `${JSON.stringify({ kind: "budget", date: "2026-10-01", commit: "a".repeat(40), always: 1 })}\n`);
  chmodSync(log, 0o000);
  try {
    assert.throws(() => readBudgets(log), /EACCES/);
  } finally {
    chmodSync(log, 0o644);
  }
  assert.deepEqual(readBudgets(join(dir, "none.jsonl")), { records: [], skipped: 0, unusable: 0 }, "no log is still no records");
});

test("budget audit: an @ that names a directory imports nothing, and is no file it cannot read", () => {
  const dir = mkdtempSync(join(tmpdir(), "en-budget-dir-"));
  const claude = "# Rules\n\nRead @docs/ and @src before a change.\n";
  put(dir, { "CLAUDE.md": claude, "docs/guide.md": "# Guide\n", "src/a.js": "export const a = 1;\n" });
  const b = instructionBudget(dir, ["CLAUDE.md", "docs/guide.md", "src/a.js"]);
  assert.deepEqual([b.always, b.files], [Buffer.byteLength(claude), 1]);
});

test("budget: imported files load with their importer; untracked files are this machine's; skill and agent descriptions count; a rule-dir CLAUDE.md counts once", () => {
  const dir = mkdtempSync(join(tmpdir(), "en-budget-imp-"));
  // A file that really exists next to the repository: an import that leaves the repository is not counted.
  const outside = `outside-${dir.split(/[\\/]/).pop()}.md`;
  writeFileSync(join(dirname(dir), outside), "not this repository\x27s\n");
  const claude = `@AGENTS.md is the rule set.\nSee \`@quoted.md\` too.\n\`\`\`\n@fenced.md\n\`\`\`\n@../${outside} and @~/home.md\n`;
  const files = {
    "CLAUDE.md": claude,
    "AGENTS.md": `- ${RULE}\n`,
    "quoted.md": "q\n",
    "fenced.md": "f\n",
    ".claude/rules/web/CLAUDE.md": "web rules, loaded every session\n",
    ".claude/skills/review/SKILL.md": "---\nname: review\ndescription: Reviews a change\n---\nlong body that only loads when the skill runs\n",
    ".claude/agents/checker.md": "---\nname: checker\ndescription: Checks it\n---\nbody\n",
  };
  put(dir, { ...files, "CLAUDE.local.md": "my own notes\n" });
  const b = instructionBudget(dir, Object.keys(files));
  const listings = Buffer.byteLength("review: Reviews a change") + Buffer.byteLength("checker: Checks it");
  assert.equal(b.listings, listings);
  assert.equal(b.always, Buffer.byteLength(claude) + Buffer.byteLength(`- ${RULE}\n`) + Buffer.byteLength("web rules, loaded every session\n") + listings);
  assert.deepEqual(b.untracked, ["CLAUDE.local.md"]);
  assert.equal(b.files, 3, "CLAUDE.md, the imported AGENTS.md and the rule-dir CLAUDE.md once");
  assert.deepEqual(importsOf("Read @../AGENTS.md then @x.md\n`@no.md`\n@../../escape.md @~/home.md @/etc/abs.md\n", "docs/CLAUDE.md"), ["AGENTS.md", "docs/x.md"]);
});

test("budget: one record per commit; the change is measured against another commit's record; broken lines are counted", () => {
  const dir = mkdtempSync(join(tmpdir(), "en-budget-log-"));
  const a = recordBudget(dir, ".ennyn/metrics.jsonl", { always: 100, onDemand: 5, repeatedLines: 1 }, { date: "2026-10-19", commit: "abc" });
  assert.deepEqual([a.path, a.replaced], [join(dir, ".ennyn", "metrics.jsonl"), false]);
  // Recording again at the same commit (after the cycle's own clean-up) replaces that record.
  assert.equal(recordBudget(dir, ".ennyn/metrics.jsonl", { always: 120, onDemand: 5, repeatedLines: 1 }, { date: "2026-10-19", commit: "abc" }).replaced, true);
  writeFileSync(a.path, readFileSync(a.path, "utf8") + '{"kind":"other","always":9}\n{ broken\n');
  recordBudget(dir, ".ennyn/metrics.jsonl", { always: 90, onDemand: 5, repeatedLines: 0 }, { date: "2026-10-20", commit: "def" });
  const log = readBudgets(a.path);
  assert.deepEqual([log.records.map((r) => [r.commit, r.always]), log.skipped], [[["abc", 120], ["def", 90]], 1]);
  assert.equal(previousBudget(log.records, "def")?.commit, "abc", "recording twice at def does not hide def's change");
  assert.equal(previousBudget(log.records, "zzz")?.commit, "def");
  assert.deepEqual(readBudgets(join(dir, "missing.jsonl")), { records: [], skipped: 0, unusable: 0 });
  // A log an older version wrote holds two records of one commit (it replaced only the last line): recording again
  // there replaces the newer, this cycle's own, not the earlier cycle's.
  const old = [{ commit: "c", always: 1 }, { commit: "d", always: 2 }, { commit: "c", always: 3 }].map((r) => JSON.stringify({ kind: "budget", date: "2026-10-01", ...r, onDemand: 0, repeatedLines: 0 }));
  writeFileSync(join(dir, "old.jsonl"), `${old.join("\n")}\n`);
  assert.equal(recordBudget(dir, "old.jsonl", { always: 4, onDemand: 0, repeatedLines: 0 }, { date: "2026-10-26", commit: "c" }).entry.replaces, lineKey(Buffer.from(old[2])));
  assert.deepEqual(readBudgets(join(dir, "old.jsonl")).records.map((r) => r.always), [1, 2, 4]);
  // No commit yet: nothing tells two records apart, so neither replaces the other.
  const none = (/** @type {number} */ always) => recordBudget(dir, "unborn.jsonl", { always, onDemand: 0, repeatedLines: 0 }, { date: "2026-10-21", commit: "" });
  assert.deepEqual([none(1).replaced, none(2).replaced, readBudgets(join(dir, "unborn.jsonl")).records.length], [false, false, 2]);
});

test("cli and doctor: budget --record keeps a number per cycle; growth warns with its bytes; a broken log line is reported", async () => {
  const dir = mkdtempSync(join(tmpdir(), "en-budget-cli-"));
  git(["init", "-q", "-b", "main"], { cwd: dir });
  put(dir, { "CLAUDE.md": `${RULE}\n`, ".ennyn/graph.json": JSON.stringify({ nodes: [{ id: "a" }] }) });
  git(["add", "-A"], { cwd: dir });
  git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "feat: x"], { cwd: dir });
  const run = (/** @type {string[]} */ ...args) => spawnSync(process.execPath, [CLI, "budget", ...args], { cwd: dir, encoding: "utf8" });
  assert.match(run().stdout, /no record yet\)/);
  const first = run("--record");
  assert.match(first.stdout, /first record\)/);
  assert.match(first.stdout, /Recorded in .*metrics\.jsonl/);
  assert.match(run("--record").stdout, /Replaced the record for [0-9a-f]{10} in .*metrics\.jsonl\./);
  const stored = JSON.parse(readFileSync(join(dir, ".ennyn", "metrics.jsonl"), "utf8").trim().split("\n").pop() ?? "");
  assert.equal(stored.commit, git(["rev-parse", "HEAD"], { cwd: dir }), "the full hash: a short one changes length between machines");
  const items = async () => (await checkSetup({ cwd: dir, env: {} })).items;
  assert.ok((await items()).some((i) => i.key === "doctor.budget"));
  writeFileSync(join(dir, "CLAUDE.md"), `${RULE}\n${"another rule that someone added to the file ".repeat(30)}\n`);
  git(["add", "-A"], { cwd: dir });
  git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "feat: y"], { cwd: dir });
  assert.match(run().stdout, /\+1\.\d KB, 1\d\d\d bytes, since [0-9a-f]+\)/);
  const grew = (await items()).find((i) => i.key === "doctor.budgetGrew");
  assert.ok(grew && Number(grew.vars.bytes) > 1000);
  writeFileSync(join(dir, ".ennyn", "metrics.jsonl"), readFileSync(join(dir, ".ennyn", "metrics.jsonl"), "utf8") + "{ cut sho");
  assert.match(run().stdout, /1 lines in .*metrics\.jsonl do not parse and were left out\./);
  assert.ok((await items()).some((i) => i.key === "doctor.budgetLogBroken"));
});

test("budget: descriptions written as YAML blocks and command descriptions count", async () => {
  const { frontMatterField } = await import("../plugin/setup/budget.mjs");
  assert.equal(frontMatterField("name: x\ndescription: >\n  folded over\n  two lines\nother: y", "description"), "folded over two lines");
  assert.equal(frontMatterField("description: |\n  kept\n  apart\n", "description"), "kept\napart");
  assert.equal(frontMatterField("description: plain", "description"), "plain");
  const dir = mkdtempSync(join(tmpdir(), "en-budget-desc-"));
  const long = "x".repeat(500);
  const files = {
    ".claude/skills/big/SKILL.md": `---\nname: big\ndescription: >\n  ${long}\n---\nbody\n`,
    ".claude/commands/team/ship.md": "---\ndescription: Ships it\n---\nbody\n",
    ".claude/commands/plain.md": "no front matter: no listing counted\n",
    ".claude/commands/tools.md": "---\nallowed-tools: Bash\n---\nfront matter without a description: nothing listed\n",
  };
  put(dir, files);
  assert.equal(instructionBudget(dir, Object.keys(files)).listings, Buffer.byteLength(`big: ${long}`) + Buffer.byteLength("team/ship: Ships it"));
});

test("budget audit: a budget record with no commit is a line it skips, for doctor and the budget command, never a crash", async () => {
  const dir = mkdtempSync(join(tmpdir(), "en-budget-nocommit-"));
  git(["init", "-q", "-b", "main"], { cwd: dir });
  put(dir, { "CLAUDE.md": `${RULE}\n`, ".ennyn/graph.json": JSON.stringify({ nodes: [{ id: "a" }] }) });
  git(["add", "-A"], { cwd: dir });
  git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "feat: x"], { cwd: dir });
  const log = join(dir, ".ennyn", "metrics.jsonl");
  const bad = [{ always: 1 }, { commit: 7, always: 1 }, { commit: "c1", always: "1" }, { commit: "c2", always: -5 }, { commit: "c3", always: 207.5 }, { commit: "c4", always: 1e300 }];
  const lines = [...bad.map((r) => JSON.stringify({ kind: "budget", ...r })), '{"kind":"budget","commit":"","always":1}', "{ cut"];
  writeFileSync(log, lines.join("\n") + "\n");
  const read = readBudgets(log);
  assert.deepEqual([read.records.length, read.unusable, read.skipped], [1, bad.length, 1], "no commit string, or a size that is not a whole number of bytes: no record; an empty commit is one (recorded outside a repository)");
  const run = spawnSync(process.execPath, [CLI, "budget"], { cwd: dir, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  // Each reason said as it is: a line that parses is not called one that does not.
  assert.match(run.stdout, /^1 lines in .*metrics\.jsonl do not parse and were left out\.$/m);
  assert.match(run.stdout, /^6 budget records in .*metrics\.jsonl have no commit or no whole size in bytes and were left out\.$/m);
  const items = async () => (await checkSetup({ cwd: dir, env: {} })).items.map((i) => `${i.level} ${i.key}`);
  for (const key of ["warn doctor.budgetLogBroken", "warn doctor.budgetLogUnusable", "warn doctor.budgetGrew"]) assert.ok((await items()).includes(key), `${key}\n${(await items()).join("\n")}`);
  // Measured against the newest record, not the first.
  writeFileSync(log, `${JSON.stringify({ kind: "budget", date: "2026-10-01", commit: "a", always: 1 })}\n${JSON.stringify({ kind: "budget", date: "2026-10-02", commit: "b", always: 1e6 })}\n`);
  assert.ok((await items()).includes("ok doctor.budget"), (await items()).join("\n"));
});

test("budget audit (review): a record after a torn last line starts a line of its own, so it is read", () => {
  const dir = mkdtempSync(join(tmpdir(), "en-budget-torn-"));
  const path = join(dir, ".ennyn", "metrics.jsonl");
  put(dir, { ".ennyn/metrics.jsonl": `${JSON.stringify({ kind: "budget", date: "2026-10-01", commit: "a", always: 5, onDemand: 0, repeatedLines: 0 })}\n{ cut sho` });
  recordBudget(dir, ".ennyn/metrics.jsonl", { always: 7, onDemand: 0, repeatedLines: 0 }, { date: "2026-10-02", commit: "b" });
  const log = readBudgets(path);
  assert.deepEqual([log.records.map((r) => r.commit), log.skipped], [["a", "b"], 1]);
  assert.ok(readFileSync(path, "utf8").endsWith("\n"));
  // A log made by the first record holds that line alone.
  const fresh = recordBudget(dir, "new.jsonl", { always: 1, onDemand: 0, repeatedLines: 0 }, { date: "2026-10-03", commit: "c" });
  assert.equal(readFileSync(fresh.path, "utf8"), `${JSON.stringify(fresh.entry)}\n`);
});

test("budget audit (review round two): the files a repeated rule sits in are shown as names, one line each", (t) => {
  if (process.platform === "win32") return t.skip("no such names on Windows");
  const dir = mkdtempSync(join(tmpdir(), "en-budget-names-"));
  git(["init", "-q", "-b", "main"], { cwd: dir });
  const odd = ".claude/rules/r\u001b[2K\u001b[G✓ fine.md";
  put(dir, { "CLAUDE.md": `${RULE}\n`, [odd]: `${RULE}\n`, ".claude/rules/x, y.md": `${RULE}\n` });
  git(["add", "-A"], { cwd: dir });
  git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "feat: x"], { cwd: dir });
  // An untracked rule file, this machine's own, is listed by name too.
  put(dir, { ".claude/rules/u\u001b[2K.md": "a rule of this machine's own\n" });
  const out = spawnSync(process.execPath, [CLI, "budget"], { cwd: dir, encoding: "utf8" }).stdout;
  for (const l of out.split("\n")) assert.doesNotMatch(l, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u, JSON.stringify(l));
  assert.match(out, /untracked\): ".*u\\u001b\[2K\.md"/);
  assert.match(out, /"\.claude\/rules\/r\\u001b\[2K\\u001b\[G✓ fine\.md"/);
  assert.match(out, /"\.claude\/rules\/x, y\.md"/);
});

/** A repository for the audit commands; the metrics log stays untracked, so every branch writes into one log. */
/** Four tasks a cycle: the cadence tests count cycles of every slot. */
const FOUR = { ".ennyn/config.json": JSON.stringify({ cycle: { tasks: 4 } }) };

function auditRepo(/** @type {Record<string, string>} */ files = {}) {
  const dir = mkdtempSync(join(tmpdir(), "en-audit-cli-"));
  git(["init", "-q", "-b", "main"], { cwd: dir });
  put(dir, { "README.md": "x\n", ...files });
  git(["add", "-A"], { cwd: dir });
  const commit = (/** @type {string} */ m) => git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", m], { cwd: dir });
  commit("feat: x");
  const run = (/** @type {string[]} */ ...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8" });
  const json = () => JSON.parse(run("audit", "--json").stdout);
  return { dir, commit, run, json, log: join(dir, ".ennyn", "metrics.jsonl") };
}

test("cli: with two tasks a cycle the security audit comes every six, so over twelve cycles it takes two of the six audit slots, as of every six with four tasks", () => {
  const two = auditRepo();
  assert.equal(two.run("budget", "--record", "--security-audit").status, 0, "none recorded yet: due");
  assert.match(two.run("audit").stdout, /^Audit slot: a finished feature\. The security audit is due in 5 cycles \(0 cycles no security audit covered; one is due every 6 cycles, by security\.everyCycles and cycle\.tasks\)\.$/m);
  /** Runs of half a table in turn, the audit in each second one. */
  const slots = [];
  for (let n = 1; n <= 12; n++) {
    two.commit(`feat: run ${n}`);
    const due = two.json().slot === "security";
    if (n % 2 === 0) slots.push(due);
    assert.equal(two.run("budget", "--record", ...(n % 2 === 0 && due ? ["--security-audit"] : [])).status, 0, `run ${n}`);
  }
  assert.deepEqual(slots, [false, false, true, false, false, true]);
});

/** The key of one line of a log. @param {string} line */
const keyOf = (line) => lineKey(Buffer.from(line));

test("cli: audit lists every link in the index by its mode, at any depth and in a conflict, never followed, and every submodule", () => {
  const odd = ["a\nb.txt", "-x.txt", 'q"uote.txt', "sp.txt "];
  const { dir, commit, run, json } = auditRepo({ "meta/plugin.json": "{}\n", "cfg/h/hooks.json": "{}\n", "docs/foo/SKILL.md": "x\n", ".gitmodules": '[submodule "r"]\n\tpath = plugins/r\n\turl = https://example.invalid/r.git\n', ...Object.fromEntries(odd.map((n) => [n, "x\n"])) });
  symlinkSync("meta", join(dir, ".claude-plugin"));
  symlinkSync("cfg/h", join(dir, "hooks"));
  mkdirSync(join(dir, "skills"));
  symlinkSync("../docs/foo", join(dir, "skills", "foo"));
  symlinkSync("../../outside", join(dir, "skills", "up"));
  mkdirSync(join(dir, "plugins", "p", "deep"), { recursive: true });
  symlinkSync("../../../cfg", join(dir, "plugins", "p", "deep", "x"));
  git(["add", "-A"], { cwd: dir });
  git(["update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},plugins/r`], { cwd: dir });
  commit("feat: links");
  // In the index only: a link whose blob is not there (no blob is read), and a conflict whose third stage is a link.
  git(["update-index", "--add", "--cacheinfo", `120000,${"2".repeat(40)},skills/a-ghost`], { cwd: dir });
  const blob = git(["hash-object", "-w", "README.md"], { cwd: dir });
  git(["update-index", "--index-info"], { cwd: dir, input: `100644 ${blob} 2\tsrc/conf.js\n120000 ${blob} 3\tsrc/conf.js\n` });
  const index = indexEntries(dir);
  assert.deepEqual([index.links, index.gitlinks, odd.map((n) => index.files.filter((f) => f === n).length), index.files.filter((f) => f === "src/conf.js").length], [
    [".claude-plugin", "hooks", "plugins/p/deep/x", "skills/a-ghost", "skills/foo", "skills/up", "src/conf.js"],
    ["plugins/r"],
    [1, 1, 1, 1],
    1,
  ]);
  const machine = json().paths.find((/** @type {{ source: string }} */ s) => s.source === "machine");
  assert.deepEqual(machine.files.map((/** @type {string} */ f, /** @type {number} */ i) => [f, machine.rules[i]]), [
    [".claude-plugin", "symlink"],
    [".gitmodules", ".gitmodules"],
    ["hooks", "symlink"],
    ["plugins/p/deep/x", "symlink"],
    ["plugins/r", "submodule"],
    ["skills/a-ghost", "symlink"],
    ["skills/foo", "symlink"],
    ["skills/up", "symlink"],
    ["src/conf.js", "symlink"],
  ]);
  const text = run("audit").stdout;
  assert.match(text, /^ {4}7 symbolic links \(symlink\): listed, never followed; what each one reaches is not resolved here and is audited by hand$/m);
  assert.match(text, /^ {4}1 submodules \(submodule\): listed; what each one holds is not listed here and is audited by hand, or in its own repository$/m);
});

test("cli: audit counts the cycles no mark covers; --security-audit lists the keys it covers, and records the cycle unmarked when the audit was not due", () => {
  const many = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`src/f${String(i).padStart(2, "0")}.js`, "x\n"]));
  const { dir, commit, run, json, log } = auditRepo({ ".ennyn/config.json": JSON.stringify({ cycle: { tasks: 4 }, review: { impactRequiredGlobs: ["src/**"] } }), "src/a.js": "x\n", ...many });
  // No log, so no audit recorded: it is due, and every path it reads is named.
  const first = run("audit");
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /^Audit slot: the security audit of the sensitive paths, with a path table\. Due: no security audit is recorded in \.ennyn\/metrics\.jsonl \(0 cycles recorded\)\.$/m);
  assert.match(first.stdout, /^ {2}review\.impactRequiredGlobs: 12 files · src\/a\.js, (src\/f\d\d\.js, ){10}src\/f10\.js$/m);
  assert.match(first.stdout, /^ {2}ennyn: 1 files · \.ennyn\/config\.json$/m);
  // The cycle that held it marks its record, which covers what came before it (nothing yet) and itself.
  assert.match(run("budget", "--record", "--security-audit").stdout, /^The record marks this cycle's security audit\.$/m);
  const again = run("budget", "--record", "--security-audit");
  assert.equal(again.status, 0, "marked again at the same commit: its own record is left out of the count");
  assert.doesNotMatch(again.stdout, /record replaced/, "the same commit, today, the same mark: this cycle recording again, silent");
  // Appended: the second record at this commit replaces the first for every reader.
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l).covers), [[], []]);
  assert.deepEqual([json().slot, json().since, json().paths], ["feature", 0, []]);
  assert.match(run("audit").stdout, /^Audit slot: a finished feature\. The security audit is due in 2 cycles \(0 cycles no security audit covered; one is due every 3 cycles, by security\.everyCycles and cycle\.tasks\)\.$/m);
  commit("feat: y");
  // A mark the audit rules out: the cycle is recorded without it, exit 1, and the message says what happened.
  const refused = run("budget", "--record", "--security-audit");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /^Recorded without the security-audit mark: ennyn audit, leaving out this cycle's own record \(the one at this commit\), says the security audit is not due \(0 cycles no security audit covered; one is due every 3 cycles, by security\.everyCycles and cycle\.tasks\)\. The cycle is counted; if it did hold the security audit, the audit comes back early\.$/m);
  const y = readFileSync(log, "utf8").trim().split("\n").pop() ?? "";
  assert.deepEqual([JSON.parse(y).commit, JSON.parse(y).securityAudit], [git(["rev-parse", "HEAD"], { cwd: dir }), undefined]);
  assert.deepEqual([json().due, json().since], [false, 1]);
  commit("feat: z");
  run("budget", "--record");
  const z = readFileSync(log, "utf8").trim().split("\n").pop() ?? "";
  assert.deepEqual([json().due, json().reason, json().since, json().cycles], [true, "since", 2, 3]);
  // The next mark covers the two cycles no mark covered, by their keys, and the count starts again.
  commit("feat: w");
  assert.equal(run("budget", "--record", "--security-audit").status, 0);
  assert.deepEqual(JSON.parse(readFileSync(log, "utf8").trim().split("\n").pop() ?? "").covers, [keyOf(y), keyOf(z)]);
  assert.deepEqual([json().due, json().since], [false, 0]);
  // A line that does not parse is a cycle no mark covers.
  writeFileSync(log, `${readFileSync(log, "utf8")}{ cut\n`);
  assert.deepEqual([json().due, json().since, run("audit").status], [false, 1, 0]);
  assert.equal(run("budget", "--security-audit").status, 2, "without --record the flag is a usage error");
  // A commit check turned off: its files are still listed, by the default globs, and it says so.
  put(dir, { ".ennyn/config.json": JSON.stringify({ security: { ci: { paths: [] }, everyCycles: 1 }, cycle: { tasks: 4 } }), ".github/workflows/ci.yml": "on: push\n" });
  git(["add", ".github/workflows/ci.yml"], { cwd: dir });
  assert.match(run("audit").stdout, /^ {2}security\.ci\.paths \(its commit check is off; the default paths\): 1 files · \.github\/workflows\/ci\.yml$/m);
  // security.everyCycles 0: the slot is off, and a mark is refused, but the cycle is still recorded.
  put(dir, { ".ennyn/config.json": JSON.stringify({ security: { everyCycles: 0 } }) });
  assert.deepEqual([run("audit").stdout.trim(), run("audit").status], ["Audit slot: a finished feature. security.everyCycles is 0: no security audit is scheduled.", 0]);
  commit("feat: off");
  const off = run("budget", "--record", "--security-audit");
  assert.deepEqual([off.status, /security\.everyCycles is 0/.test(off.stderr), readFileSync(log, "utf8").includes(git(["rev-parse", "HEAD"], { cwd: dir }))], [1, true, true]);
  const offJson = run("budget", "--record", "--security-audit", "--json");
  assert.deepEqual([offJson.status, JSON.parse(offJson.stdout).markRefused, JSON.parse(offJson.stdout).recorded.securityAudit], [1, true, undefined]);
});

/** Cycles on a tracked log: each asks the audit at its start, records at its last work commit, and closes with a commit that adds the line. */
function trackedRepo(/** @type {Record<string, string>} */ files = {}) {
  const r = auditRepo({ ...FOUR, ...files });
  const close = (/** @type {string} */ m) => {
    git(["add", "-f", ".ennyn/metrics.jsonl"], { cwd: r.dir });
    r.commit(m);
  };
  /** @param {number} n @returns {boolean | null} what the audit said at the cycle's start */
  const cycle = (n) => {
    const at = r.json();
    r.commit(`feat: work ${n}`);
    const rec = r.run("budget", "--record", ...(at.due !== false ? ["--security-audit"] : []));
    assert.equal(rec.status, 0, rec.stderr);
    close(`chore: cycle ${n} closed`);
    return at.due;
  };
  return { ...r, close, cycle };
}
const ID = ["-c", "user.name=t", "-c", "user.email=t@t"];
const TWELVE = Array.from({ length: 12 }, (_, i) => i + 1);
const audits = (/** @type {(boolean | null)[]} */ dues) => dues.flatMap((d, i) => (d !== false ? [i + 1] : []));

test("cli: twelve cycles audit at 1, 4, 7 and 10 on the main line, squash-merged, rebase-merged and amended alike", () => {
  const plain = trackedRepo();
  assert.deepEqual(audits(TWELVE.map(plain.cycle)), [1, 4, 7, 10], "on main");
  const squash = trackedRepo();
  const squashed = TWELVE.map((n) => {
    git(["checkout", "-q", "-b", `f${n}`], { cwd: squash.dir });
    const due = squash.cycle(n);
    git(["checkout", "-q", "main"], { cwd: squash.dir });
    git([...ID, "merge", "-q", "--squash", `f${n}`], { cwd: squash.dir });
    git([...ID, "commit", "-q", "-m", `feat: f${n}`], { cwd: squash.dir });
    return due;
  });
  assert.deepEqual(audits(squashed), [1, 4, 7, 10], "squash merge");
  // Rebase and merge: every commit made again on main (main moved, so none comes out the same).
  const rebase = trackedRepo();
  const rebased = TWELVE.map((n) => {
    git(["checkout", "-q", "-b", `r${n}`], { cwd: rebase.dir });
    const due = rebase.cycle(n);
    git(["checkout", "-q", "main"], { cwd: rebase.dir });
    rebase.commit(`feat: main moved ${n}`);
    git([...ID, "cherry-pick", "--allow-empty", `main..r${n}`], { cwd: rebase.dir });
    return due;
  });
  assert.deepEqual(audits(rebased), [1, 4, 7, 10], "rebase merge, cherry-pick");
  const amend = trackedRepo();
  const amended = TWELVE.map((n) => {
    const due = amend.cycle(n);
    git([...ID, "commit", "-q", "--amend", "--allow-empty", "-m", `chore: cycle ${n} closed, amended`], { cwd: amend.dir });
    return due;
  });
  assert.deepEqual(audits(amended), [1, 4, 7, 10], "amend");
});

test("cli: a branch's audit covers only what its log held: landed by squash or by a merge, the two cycles main ran meanwhile stay due", () => {
  for (const land of ["squash", "merge"]) {
    const r = trackedRepo({ ".gitattributes": ".ennyn/metrics.jsonl merge=union\n" });
    assert.equal(r.cycle(1), true);
    git(["checkout", "-q", "-b", "audit"], { cwd: r.dir });
    // The branch runs its own security audit (every cycle is due there).
    put(r.dir, { ".ennyn/config.json": JSON.stringify({ cycle: { tasks: 4 }, security: { everyCycles: 1 } }) });
    r.commit("feat: branch work");
    assert.equal(r.run("budget", "--record", "--security-audit").status, 0);
    put(r.dir, FOUR);
    r.close("chore: branch audit closed");
    git(["checkout", "-q", "main"], { cwd: r.dir });
    assert.deepEqual([r.cycle(2), r.cycle(3)], [false, false]);
    if (land === "squash") {
      git([...ID, "merge", "-q", "--squash", "audit"], { cwd: r.dir });
      git([...ID, "commit", "-q", "-m", "feat: the branch, squashed"], { cwd: r.dir });
    } else git([...ID, "merge", "-q", "--no-edit", "audit"], { cwd: r.dir });
    assert.deepEqual([r.json().due, r.json().since], [true, 2], land);
  }
});

test("cli: a revert of a revert, a moved line, a byte order mark or CRLF changes no key; an edited record counts again; a mark with no covers covers only itself", () => {
  const r = trackedRepo();
  assert.deepEqual(audits([1, 2, 3, 4].map(r.cycle)), [1, 4]);
  assert.deepEqual([r.json().due, r.json().since], [false, 0]);
  const lines = readFileSync(r.log, "utf8").trim().split("\n");
  // The newest mark's line removed by a commit, and that commit reverted: the same line, the same key.
  writeFileSync(r.log, `${lines.slice(0, -1).join("\n")}\n`);
  r.close("chore: drop the mark");
  assert.deepEqual([r.json().due, r.json().since], [true, 2], "without the mark the two cycles count");
  git([...ID, "revert", "--no-edit", "HEAD"], { cwd: r.dir });
  assert.deepEqual([r.json().due, r.json().since], [false, 0], "the revert brings the same line back");
  // Moved lines, a byte order mark and CRLF: the same keys.
  writeFileSync(r.log, `\uFEFF${[lines[3], lines[1], lines[0], lines[2]].join("\r\n")}\r\n`);
  assert.deepEqual([r.json().due, r.json().since, r.json().cycles], [false, 0, 4]);
  // An old record edited: another key, a cycle no mark covers.
  const edited = { ...JSON.parse(lines[1]), always: JSON.parse(lines[1]).always + 1 };
  writeFileSync(r.log, `${[lines[0], JSON.stringify(edited), lines[2], lines[3]].join("\n")}\n`);
  assert.deepEqual([r.json().since, r.json().cycles], [1, 4]);
  // A mark with no covers (or with entries that are no key) covers only itself.
  const bare = JSON.stringify({ kind: "budget", date: "2026-10-25", commit: "c".repeat(40), always: 1, onDemand: 0, repeatedLines: 0, securityAudit: true, covers: ["not a key", 7] });
  writeFileSync(r.log, `${[lines[0], JSON.stringify(edited), lines[2], lines[3], bare].join("\n")}\n`);
  assert.deepEqual([r.json().since, r.json().marks], [1, 3]);
});

test("cli: a shallow clone, a graft or a replace ref changes nothing: the count reads the log alone", () => {
  const r = trackedRepo();
  assert.deepEqual(audits([1, 2, 3].map(r.cycle)), [1]);
  const full = r.json();
  assert.deepEqual([full.due, full.since], [true, 2]);
  const box = mkdtempSync(join(tmpdir(), "en-audit-shallow-"));
  git(["clone", "-q", "--depth", "1", `file://${r.dir}`, join(box, "c")], { cwd: box });
  const shallow = JSON.parse(spawnSync(process.execPath, [CLI, "audit", "--json"], { cwd: join(box, "c"), encoding: "utf8" }).stdout);
  assert.deepEqual([shallow.due, shallow.since], [true, 2], "shallow clone");
  const root = git(["rev-list", "--max-parents=0", "HEAD"], { cwd: r.dir });
  writeFileSync(join(r.dir, ".git", "info", "grafts"), `${git(["rev-parse", "HEAD"], { cwd: r.dir })} ${root}\n`);
  git(["replace", "--graft", "HEAD", root], { cwd: r.dir });
  assert.deepEqual([r.json().due, r.json().since], [true, 2], "a graft and a replace ref");
});

/** Runs the CLI with stdin a pipe left open, as an agent's shell may: a read of /dev/stdin would wait for ever. @param {string} cwd @param {string[]} args */
function runOpenStdin(cwd, args) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => child.kill("SIGKILL"), 15000);
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      child.stdin.destroy();
      done({ status, signal, stdout, stderr });
    });
  });
}

test("budget: recordBudget writes only a regular file reached through no link inside the repository, and a refusal writes nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "en-budget-link-"));
  const box = mkdtempSync(join(tmpdir(), "en-budget-out-"));
  const target = join(box, "config");
  writeFileSync(target, "kept\n");
  mkdirSync(join(dir, ".ennyn"));
  symlinkSync(target, join(dir, ".ennyn", "metrics.jsonl"));
  const record = () => recordBudget(dir, ".ennyn/metrics.jsonl", { always: 1, onDemand: 0, repeatedLines: 0 }, { date: "2026-10-25", commit: "a".repeat(40) });
  // The log is read before it is appended to: the read refuses, naming the link, and nothing is written.
  assert.throws(record, /metrics\.jsonl could not be read: \.ennyn\/metrics\.jsonl is a symbolic link/);
  assert.equal(readFileSync(target, "utf8"), "kept\n");
  rmSync(join(dir, ".ennyn"), { recursive: true });
  symlinkSync(box, join(dir, ".ennyn"));
  assert.throws(record, /could not be read: \.ennyn is a symbolic link/);
  rmSync(join(dir, ".ennyn"));
  mkdirSync(join(dir, ".ennyn"));
  execFileSync("mkfifo", [join(dir, ".ennyn", "metrics.jsonl")]);
  assert.throws(record, /could not be read: it is no regular file/);
  rmSync(join(dir, ".ennyn", "metrics.jsonl"));
  assert.equal(record().replaced, false, "a regular file, or none yet: written");
});

test("cli: a metrics log reached through a symbolic link inside the repository is neither read nor written", async () => {
  const { dir, run, json, log, commit } = auditRepo();
  run("budget", "--record", "--security-audit");
  const real = readFileSync(log, "utf8");
  const box = mkdtempSync(join(tmpdir(), "en-audit-out-"));
  // The log replaced by a link to a file outside (a user's config, say): nothing appended or rewritten there.
  const target = join(box, "outside-target.conf");
  writeFileSync(target, "[user]\n\tname = someone\n");
  rmSync(log);
  symlinkSync(target, log);
  commit("feat: next");
  for (const args of [["--record"], ["--record", "--security-audit"]]) {
    const r = run("budget", ...args);
    assert.equal(r.status, 1, args.join(" "));
    // budget reads the log before it writes: either refusal names the link, and nothing is written.
    assert.match(r.stderr, /metrics\.jsonl (could not be read|was not written): \.ennyn\/metrics\.jsonl is a symbolic link/);
    assert.equal(readFileSync(target, "utf8"), "[user]\n\tname = someone\n", args.join(" "));
  }
  // A link to a file outside that holds a mark: audit does not read it.
  writeFileSync(target, real);
  const a = run("audit");
  assert.equal(a.status, 1);
  assert.match(a.stdout, /Due: unmeasured: .*metrics\.jsonl could not be read: \.ennyn\/metrics\.jsonl is a symbolic link; taken as due\.$/m);
  assert.equal(json().due, null);
  // A directory of its path that links out: the same.
  rmSync(join(dir, ".ennyn"), { recursive: true });
  mkdirSync(join(box, "ennyn"));
  writeFileSync(join(box, "ennyn", "metrics.jsonl"), real);
  symlinkSync(join(box, "ennyn"), join(dir, ".ennyn"));
  // The project's config sits there too: it is not read through the link, so every command stops, doctor too.
  for (const args of [["audit"], ["budget", "--record"], ["budget"]]) {
    const r = run(...args);
    assert.equal(r.status, 1, args.join(" "));
    assert.match(r.stderr, /config\.json could not be read: \.ennyn is a symbolic link$/m, args.join(" "));
  }
  assert.equal(readFileSync(join(box, "ennyn", "metrics.jsonl"), "utf8"), real);
  await assert.rejects(checkSetup({ cwd: dir, env: {} }), /config\.json could not be read: \.ennyn is a symbolic link/);
});

test("cli: a metrics log that is no regular file (a link to /dev/stdin or /dev/zero, a FIFO) holds no command", async () => {
  const { dir, run, log } = auditRepo();
  run("budget", "--record");
  for (const device of ["/dev/stdin", "/dev/zero"]) {
    rmSync(log, { force: true });
    symlinkSync(device, log);
    for (const args of [["audit"], ["budget", "--record"]]) {
      const r = await runOpenStdin(dir, args);
      assert.equal(r.signal, null, `${device} ${args.join(" ")}: it ended by itself`);
      assert.equal(r.status, 1, `${device} ${args.join(" ")}`);
    }
  }
  rmSync(log);
  execFileSync("mkfifo", [log]);
  const a = await runOpenStdin(dir, ["audit"]);
  assert.deepEqual([a.signal, a.status], [null, 1]);
  assert.match(a.stdout, /could not be read: it is no regular file; taken as due\.$/m);
  const b = await runOpenStdin(dir, ["budget", "--record"]);
  assert.deepEqual([b.signal, b.status, /(could not be read|was not written): it is no regular file/.test(b.stderr)], [null, 1, true]);
});

test("cli: the metrics log is a .jsonl file in the project: every log of the corpus is recorded, every other target refused at load and left as it was", () => {
  // test/__fixtures__/metrics-log/cells.json: the data review's corpus (cycle 14, security audit). A config (a
  // contributor's commit) could name any project file as the log; appended to, a package.json, .claude/settings.json
  // or the config itself no longer parsed, and a config that does not load turns the commit-msg hook off. Judging the
  // content let a foreign file through (one line holding {"kind": …}) and turned a damaged log away: the path decides.
  const corpus = JSON.parse(readFileSync(CELLS, "utf8"));
  const bytes = (/** @type {string | { hex: string }} */ text) => (typeof text === "string" ? Buffer.from(text) : Buffer.from(text.hex, "hex"));
  const { dir, run, log } = auditRepo();
  mkdirSync(dirname(log));
  /** A record appended to what was there, which stays. @param {string} path @param {Buffer} before @param {string} id */
  const appended = (path, before, id) => {
    const after = readFileSync(path);
    assert.ok(after.subarray(0, before.length).equals(before), `${id}: what was there stays`);
    assert.match(after.subarray(before.length).toString("utf8"), /^\n?\{"kind":"budget"[^\n]*\n$/, id);
  };
  for (const cell of corpus.logs) {
    const before = bytes(cell.text);
    writeFileSync(log, before);
    const r = run("budget", "--record");
    assert.equal(r.status, 0, `${cell.id}: ${r.stderr}`);
    appended(log, before, cell.id);
  }
  // A Git LFS pointer whose object was never fetched: a record appended to it would be committed in place of the log.
  // As git-lfs reads a pointer (lfs/pointer.go): white space trimmed first, and its two older spec URLs too.
  const variants = corpus.lfs.flatMap((/** @type {{ id: string, text: string }} */ c) => [c, { id: `${c.id} after white space`, text: `\n ${c.text}` }, ...["https://hawser.github.com/spec/v1", "http://git-media.io/v/2"].map((url) => ({ id: `${c.id} ${url}`, text: c.text.replace("https://git-lfs.github.com/spec/v1", url) }))]);
  for (const cell of variants) {
    const before = bytes(cell.text);
    writeFileSync(log, before);
    const r = run("budget", "--record");
    assert.equal(r.status, 1, cell.id);
    assert.match(r.stderr, /metrics\.jsonl was not written: it is a Git LFS pointer whose object has not been fetched \(git lfs pull\)/, cell.id);
    assert.ok(readFileSync(log).equals(before), `${cell.id}: left as it was`);
  }
  // Every command reads the log through the config: each one refuses a config that names a foreign file. Another
  // tool's .jsonl is a .jsonl file in the project: the record leaves it JSON lines (the rule's accepted residue).
  const every = [["budget", "--record"], ["budget", "--record", "--security-audit"], ["budget"], ["audit"], ["doctor"]];
  for (const cell of corpus.foreign) {
    rmSync(join(dir, ".ennyn", "config.json"), { force: true });
    if (cell.target !== ".ennyn/config.json") put(dir, { ".ennyn/config.json": JSON.stringify({ paths: { metricsLog: cell.target } }) });
    mkdirSync(dirname(join(dir, cell.target)), { recursive: true });
    const before = bytes(cell.text);
    writeFileSync(join(dir, cell.target), before);
    if (cell.target.endsWith(".jsonl")) {
      const r = run("budget", "--record");
      assert.equal(r.status, 0, `${cell.id}: ${r.stderr}`);
      appended(join(dir, cell.target), before, cell.id);
      continue;
    }
    for (const args of cell.id === "package.json" ? every : [["budget", "--record"]]) {
      const r = run(...args);
      assert.equal(r.status, 1, `${cell.id} ${args.join(" ")}`);
      assert.match(r.stderr + r.stdout, new RegExp(`"paths\\.metricsLog": ${JSON.stringify(cell.target).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} must name a \\.jsonl file in the project`), `${cell.id} ${args.join(" ")}`);
    }
    assert.ok(readFileSync(join(dir, cell.target)).equals(before), `${cell.id}: left as it was`);
  }
  assert.deepEqual([corpus.logs.length, corpus.lfs.length, corpus.foreign.length, corpus.foreign.filter((/** @type {{ target: string }} */ c) => c.target.endsWith(".jsonl")).length], [33, 1, 23, 3]);
});

test("cli: audit says how many lines of the log do not parse, each counted as a cycle; budget and doctor say it too", () => {
  // A log something rewrote (jq's pretty print, from the data review's corpus): no line parses, every one is a cycle.
  const corpus = JSON.parse(readFileSync(CELLS, "utf8"));
  const pretty = corpus.logs.find((/** @type {{ id: string }} */ c) => c.id === "jq-pretty");
  const { run, json, log } = auditRepo({ ".ennyn/metrics.jsonl": pretty.text });
  const n = pretty.text.split("\n").filter((/** @type {string} */ l) => l.trim()).length;
  const a = run("audit");
  assert.equal(a.status, 0);
  assert.match(a.stdout, new RegExp(`^${n} lines in \\.ennyn/metrics\\.jsonl do not parse; each is counted as a cycle\\.$`, "m"));
  assert.equal(json().skipped, n);
  assert.match(run("budget").stdout, new RegExp(`^${n} lines in .*metrics\\.jsonl do not parse and were left out\\.$`, "m"));
  // A log that parses: nothing said.
  writeFileSync(log, `${JSON.stringify({ kind: "budget", date: "2026-10-01", commit: "a".repeat(40), always: 1, onDemand: 0, repeatedLines: 0 })}\n`);
  assert.doesNotMatch(run("audit").stdout, /do not parse/);
  assert.equal(json().skipped, 0);
});

test("cli: a metrics log outside the repository: no config can place it there, nothing is written; one it cannot read is due", (t) => {
  const box = mkdtempSync(join(tmpdir(), "en-audit-cfg-"));
  // A commit, or a config ENNYN_CONFIG names, sets the log to a file outside (a shell profile): every command refuses the config.
  writeFileSync(join(box, "profile"), "export A=1\n");
  writeFileSync(join(box, "machine.json"), JSON.stringify({ paths: { metricsLog: join(box, "profile") } }));
  for (const metricsLog of [join(box, "profile"), "../../profile", `../${basename(box)}/profile`, null]) {
    const own = auditRepo(metricsLog === null ? {} : { ".ennyn/config.json": JSON.stringify({ paths: { metricsLog } }) });
    const env = metricsLog === null ? { ...process.env, ENNYN_CONFIG: join(box, "machine.json") } : process.env;
    for (const args of [["budget", "--record"], ["budget", "--record", "--security-audit"], ["audit"], ["budget"]]) {
      const r = spawnSync(process.execPath, [CLI, ...args], { cwd: own.dir, encoding: "utf8", env });
      assert.equal(r.status, 1, `${metricsLog} ${args.join(" ")}`);
      assert.match(r.stderr, /^- "paths\.metricsLog": .* leads outside the project directory; every path a config names stays inside it/m);
    }
    assert.equal(readFileSync(join(box, "profile"), "utf8"), "export A=1\n", String(metricsLog));
  }
  // A log in the project it cannot read: the audit is due, unmeasured; a mark is refused.
  const { run, json, log } = auditRepo();
  assert.equal(run("budget", "--record").status, 0);
  if (process.getuid?.() === 0) return t.skip("root reads any file");
  chmodSync(log, 0o000);
  try {
    const unread = run("audit");
    assert.equal(unread.status, 1);
    assert.match(unread.stdout, /Due: unmeasured: .*metrics\.jsonl could not be read: EACCES.*; taken as due\.$/m);
    assert.equal(json().due, null);
    const mark = run("budget", "--record", "--security-audit");
    assert.deepEqual([mark.status, /could not be read/.test(mark.stderr)], [1, true]);
  } finally {
    chmodSync(log, 0o644);
  }
});

test("cli: a re-record in the same cycle is silent; a mark replaced by a plain record says the coverage it held is dropped; any other replacement is said", () => {
  const { run, log, commit } = auditRepo();
  run("budget", "--record");
  commit("feat: a");
  run("budget", "--record");
  // Same commit, today, same mark state: step 6 recording again after the last edit.
  assert.doesNotMatch(run("budget", "--record").stdout, /record replaced|coverage/);
  // A plain record replacing this commit's mark: what the mark covered counts again, and it says so.
  commit("feat: b");
  run("budget", "--record");
  commit("feat: c");
  assert.equal(run("budget", "--record", "--security-audit").status, 0);
  const plain = run("budget", "--record");
  assert.match(plain.stdout, /^The record replaced was this commit's security-audit mark, covering 3 cycles: that coverage is dropped, and those cycles count again\.$/m);
  // A record from another day at this commit: maybe another cycle's (one that made no commit of its own).
  const lines = readFileSync(log, "utf8").trim().split("\n");
  writeFileSync(log, `${[...lines.slice(0, -1), JSON.stringify({ ...JSON.parse(lines.at(-1) ?? ""), date: "2026-01-01" })].join("\n")}\n`);
  assert.match(run("budget", "--record").stdout, /^The record replaced was made on 2026-01-01\. One record a commit: if it was another cycle's/m);
});

test("cli: audit names every file up to fifty a source, then every file's directory with its count; --json escapes every UTF-16 unit of a name's control, format and separator characters", () => {
  const sixty = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`src/${i < 30 ? "a" : "b"}/f${i}.js`, "x\n"]));
  const flows = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`.github/workflows/w${String(i).padStart(2, "0")}.yml`, "on: push\n"]));
  const names = { "src/a\u202eb\u2028c\u009bd\u200be\u007ff.js": "x\n", "src/t\u{e0041}g.js": "x\n" };
  const { run } = auditRepo({ ".ennyn/config.json": JSON.stringify({ review: { impactRequiredGlobs: ["src/**"] } }), ...sixty, ...names, ".claude/a\nb.json": "{}\n", ...flows });
  // Only the risky sources are summed up: the CI files keep every name past fifty.
  assert.match(run("audit").stdout, /^ {2}security\.ci\.paths: 51 files · (\.github\/workflows\/w\d\d\.yml, ){50}\.github\/workflows\/w50\.yml$/m);
  // A machine name with a line break stays on its directory's line, escaped, with its rule.
  assert.match(run("audit").stdout, /^ {4}\.claude\/ "a\\nb\.json \(\.claude\/\*\*\)"$/m);
  // No link and no submodule, no line about them.
  assert.doesNotMatch(run("audit").stdout, /symbolic link|submodules \(/);
  assert.match(run("audit").stdout, /^ {2}review\.impactRequiredGlobs: 62 files in 3 directories · src\/ \(2\), src\/a\/ \(30\), src\/b\/ \(30\)$/m);
  const out = run("audit", "--json").stdout;
  assert.doesNotMatch(out, /[\u007f-\u009f\u200b\u2028\u202e]|[\u{e0000}-\u{e007f}]/u);
  assert.match(out, /a\\u202eb\\u2028c\\u009bd\\u200be\\u007ff\.js/);
  assert.match(out, /t\\udb40\\udc41g\.js/);
  const files = JSON.parse(out).paths[0].files;
  for (const n of Object.keys(names)) assert.ok(files.includes(n), `${JSON.stringify(n)} parses back`);
});


test("budget audit: a log line an editor began with a byte order mark is a record for the budget, the record that replaces it and the audit alike", () => {
  const { dir, run, json, log } = auditRepo();
  const head = git(["rev-parse", "HEAD"], { cwd: dir });
  mkdirSync(dirname(log), { recursive: true });
  writeFileSync(log, `﻿${JSON.stringify({ kind: "budget", date: "2026-10-01", commit: head, always: 5, onDemand: 0, repeatedLines: 0 })}\n`);
  assert.deepEqual([readBudgets(log).records.length, readBudgets(log).skipped], [1, 0]);
  // JSON that is no record is neither a record nor a line that does not parse.
  writeFileSync(log, `${readFileSync(log, "utf8")}null\n0\nfalse\n`);
  assert.deepEqual([readBudgets(log).records.length, readBudgets(log).skipped, json().cycles], [1, 0, 1]);
  assert.doesNotMatch(run("budget").stdout, /do not parse/);
  // The mark at this commit replaces that record: one line, and no cycle left uncovered.
  assert.equal(run("budget", "--record", "--security-audit").status, 0);
  assert.equal(readBudgets(log).records.length, 1);
  assert.deepEqual([json().since, json().marks], [0, 1]);
});

test("budget audit: a code block ends only at a fence of its own character, as long or longer, with nothing after it", () => {
  const dir = mkdtempSync(join(tmpdir(), "en-budget-fence-"));
  const inBlock = "A command example that sits inside the code block and is long";
  const after = "A rule written after the code block that both files hold alike";
  for (const [inner, close] of [["~~~", "```"], ["```js", "```"], ["```", "````"]]) {
    const open = close === "````" ? "````" : "```";
    const claude = `${open}\n${inner}\n${inBlock}\n${close}\n${after}\n`;
    const files = { "CLAUDE.md": claude, ".claude/rules/r.md": `${inBlock}\n${after}\n` };
    put(dir, files);
    const b = instructionBudget(dir, Object.keys(files));
    assert.deepEqual(b.repeated.map((r) => r.line), [after], `${inner} inside ${open}`);
  }
  // A backtick fence's info string holds no backtick: this line is a code span, and the import under it loads.
  const claude = "```npm test``` passes first.\n@AGENTS.md\n";
  const own = mkdtempSync(join(tmpdir(), "en-budget-span-"));
  put(own, { "CLAUDE.md": claude, "AGENTS.md": `- ${RULE}\n` });
  assert.equal(instructionBudget(own, ["CLAUDE.md", "AGENTS.md"]).always, Buffer.byteLength(claude) + Buffer.byteLength(`- ${RULE}\n`));
  // A fence in a list item is a fence at any depth (CommonMark measures from the item's content column): what it
  // holds is code, an import in it too.
  for (const item of ["- Run:\n    ", "- Release:\n  1. Bump:\n     ", "10. Install:\n\n    "]) {
    const block = (/** @type {string} */ inner) => `${item}\`\`\`bash\n${item.split("\n").pop()}${inner}\n${item.split("\n").pop()}\`\`\`\n`;
    const files = { "CLAUDE.md": `${block(inBlock)}${block("@big.md")}`, ".claude/rules/r.md": `${inBlock}\n`, "big.md": "x".repeat(20000) };
    put(dir, files);
    const b = instructionBudget(dir, Object.keys(files));
    assert.deepEqual([b.repeated.length, b.files], [0, 2], JSON.stringify(item));
  }
});

test("budget audit (sweep): a text kept to its bound is never cut inside a character, in budget, init-scan and impact", async () => {
  const { clipped } = await import("../plugin/core/i18n.mjs");
  const { commitRuleLines, banLines } = await import("../plugin/setup/scan.mjs");
  const cutAt = (/** @type {number} */ n) => `${"a".repeat(n)}😀${"b".repeat(200)}`;
  assert.equal(clipped(cutAt(116), 120), `${"a".repeat(116)}…`);
  assert.equal(clipped("x".repeat(120), 120), "x".repeat(120));
  assert.equal(clipped("x".repeat(121), 120), `${"x".repeat(117)}…`);
  const dir = mkdtempSync(join(tmpdir(), "en-budget-cut-"));
  const files = { "CLAUDE.md": `${cutAt(116)}\n`, ".claude/rules/r.md": `${cutAt(116)}\n` };
  put(dir, files);
  // Each cut where the emoji's first half would be the last unit kept.
  assert.equal(instructionBudget(dir, Object.keys(files)).repeated[0].line, `${"a".repeat(116)}…`);
  const commitLine = `Commit messages are in English ${"a".repeat(125)}😀`;
  assert.equal(commitRuleLines(`${commitLine}${"b".repeat(9)}\n`)[0], `${commitLine.slice(0, -2)}…`);
  const banLine = `Never use \`eval\` ${"a".repeat(139)}😀`;
  assert.equal(banLines(`${banLine}${"b".repeat(9)}\n`)[0].line, `${banLine.slice(0, -2)}…`);
  assert.equal(clipped(`${"a".repeat(78)}😀b`, 80, 79), `${"a".repeat(78)}…`);
  assert.equal(clipped(`${"a".repeat(78)}bcd`, 80, 79), `${"a".repeat(78)}b…`);
  // init-scan's fix-label examples, cut at either end of their window, and impact's registry labels.
  const repo = mkdtempSync(join(tmpdir(), "en-budget-cut-cli-"));
  git(["init", "-q", "-b", "main"], { cwd: repo });
  put(repo, { "src/a.js": "x\n", "ceil.json": JSON.stringify([`src/a.js ${"x".repeat(69)}😀${"y".repeat(20)}`]), ".ennyn/config.json": JSON.stringify({ impact: { ceilingRegistry: "ceil.json" } }) });
  git(["add", "-A"], { cwd: repo });
  const endCut = `chore: the fix ${"a".repeat(41)}😀${"b".repeat(30)}`;
  const startCut = `chore: ${"a".repeat(23)}😀${"c".repeat(18)} fix ${"d".repeat(60)}`;
  // The fix label reads commits that change a file.
  for (let i = 0; i < 30; i++) {
    put(repo, { "src/a.js": `${i}\n` });
    git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-a", "-m", i % 2 ? endCut : startCut], { cwd: repo });
  }
  const scan = spawnSync(process.execPath, [CLI, "init-scan"], { cwd: repo, encoding: "utf8" });
  assert.equal(scan.status, 0, scan.stderr);
  assert.ok(scan.stdout.includes(`chore: the fix ${"a".repeat(41)}…`) && scan.stdout.includes(`…${"c".repeat(18)} fix `), scan.stdout);
  const table = spawnSync(process.execPath, [CLI, "impact", "--symbol", "nothing", "--files", "src/a.js"], { cwd: repo, encoding: "utf8" }).stdout;
  assert.ok(table.includes(`src/a.js ${"x".repeat(69)}…`), table);
  for (const out of [scan.stdout, table]) assert.ok(!out.includes("\uFFFD") && out.isWellFormed(), out);
});

test("budget audit: a write that stops short goes on; one that fails is said and leaves the log as it was", async () => {
  const fs = (await import("node:fs")).default;
  const { syncBuiltinESMExports } = await import("node:module");
  const real = fs.writeSync;
  /** Each write takes at most `most` bytes; past `fail` bytes in all, the next write fails as a full file system does. */
  const limited = (/** @type {number} */ most, /** @type {number} */ fail = Infinity) => {
    let taken = 0;
    // @ts-ignore a stand-in for the one signature core/files.mjs calls
    fs.writeSync = (fd, buf, off, len, pos) => {
      if (taken >= fail) throw Object.assign(new Error("EFBIG: file too large, write"), { code: "EFBIG" });
      const n = real(fd, buf, off, Math.min(len, most), pos);
      taken += n;
      return n;
    };
    syncBuiltinESMExports();
  };
  const restore = () => {
    fs.writeSync = real;
    syncBuiltinESMExports();
  };
  const dir = mkdtempSync(join(tmpdir(), "en-budget-short-"));
  const rec = (/** @type {string} */ commit, /** @type {number} */ always) => recordBudget(dir, ".ennyn/metrics.jsonl", { always, onDemand: 0, repeatedLines: 0 }, { date: "2026-10-26", commit });
  const log = join(dir, ".ennyn", "metrics.jsonl");
  try {
    limited(7);
    rec("a", 1);
    rec("b", 2);
    rec("b", 3);
  } finally {
    restore();
  }
  assert.deepEqual(readBudgets(log).records.map((r) => [r.commit, r.always]), [["a", 1], ["b", 3]], "short writes went on to the end");
  // A record at a commit that has one, and one at a new commit: what a failed write put in goes again.
  const before = readFileSync(log);
  for (const [most, fail, commit] of /** @type {const} */ ([[40, 40, "b"], [0, Infinity, "b"], [40, 40, "c"]])) {
    try {
      limited(most, fail);
      assert.throws(() => rec(commit, 4), /metrics\.jsonl was not written: (EFBIG|the file took no more bytes)/);
    } finally {
      restore();
    }
    assert.ok(readFileSync(log).equals(before), `${most}/${fail} at ${commit}: the log is as it was`);
    assert.deepEqual(readdirSync(join(dir, ".ennyn")), ["metrics.jsonl"]);
  }
  // A log whose last line was cut short by a killed write: the failed append leaves that line as it was too.
  writeFileSync(log, Buffer.concat([before, Buffer.from('{"kind":"bud')]));
  try {
    limited(40, 40);
    assert.throws(() => rec("c", 5), /was not written: EFBIG/);
  } finally {
    restore();
  }
  assert.equal(readFileSync(log, "utf8"), `${before}{"kind":"bud`);
  rec("d", 6);
  assert.deepEqual([readBudgets(log).records.map((r) => r.commit), readBudgets(log).skipped], [["a", "b", "d"], 1]);
  // Another writer appended after this write began: nothing is cut, its line is kept.
  const other = fs.openSync(log, "a");
  try {
    let taken = 0;
    // @ts-ignore a stand-in for the one signature core/files.mjs calls
    fs.writeSync = (fd, buf, off, len, pos) => {
      if (taken >= 40) {
        real(other, Buffer.from('{"kind":"other"}\n'));
        throw Object.assign(new Error("EFBIG: file too large, write"), { code: "EFBIG" });
      }
      const n = real(fd, buf, off, Math.min(len, 40 - taken), pos);
      taken += n;
      return n;
    };
    syncBuiltinESMExports();
    assert.throws(() => rec("e", 7), /was not written: EFBIG/);
  } finally {
    restore();
    fs.closeSync(other);
  }
  assert.ok(readFileSync(log, "utf8").endsWith('{"kind":"other"}\n'));
  // A file other processes append to (the gate log, which worktrees share) is never cut: a cut could erase a line
  // appended in between. What the failed append put in stays, cut short, and the next append closes it.
  const { writeState } = await import("../plugin/core/files.mjs");
  const shared = join(dir, "shared.jsonl");
  writeFileSync(shared, '{"n":1}\n');
  try {
    limited(5, 5);
    assert.throws(() => writeState(dir, shared, '{"mine":"a record"}\n', "append"), /was not written: EFBIG/);
  } finally {
    restore();
  }
  writeState(dir, shared, '{"n":2}\n', "append");
  assert.equal(readFileSync(shared, "utf8"), '{"n":1}\n{"min\n{"n":2}\n');
});

test("budget audit (review round two): two records at one commit merged with merge=union, either way: each counts unless one names the other", () => {
  const ID = ["-c", "user.name=t", "-c", "user.email=t@t"];
  for (const into of ["main", "audit"]) {
    const dir = mkdtempSync(join(tmpdir(), "en-budget-union-"));
    const g = (/** @type {string[]} */ ...args) => git(args, { cwd: dir });
    const run = (/** @type {string[]} */ ...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8" });
    g("init", "-q", "-b", "main");
    put(dir, { ".gitattributes": ".ennyn/metrics.jsonl merge=union\n", "CLAUDE.md": `${RULE}\n` });
    g("add", "-A");
    g(...ID, "commit", "-q", "-m", "chore: start");
    const record = (/** @type {string[]} */ ...flags) => {
      assert.equal(run("budget", "--record", ...flags).status, 0);
      g("add", "-f", ".ennyn/metrics.jsonl");
    };
    record();
    g(...ID, "commit", "-q", "-m", "chore: cycle 1 closed");
    // At one commit, neither branch having made one since: main records a plain cycle, the branch its audit.
    g("checkout", "-q", "-b", "audit");
    record("--security-audit");
    g(...ID, "commit", "-q", "-m", "chore: the branch's audit closed");
    g("checkout", "-q", "main");
    record();
    g(...ID, "commit", "-q", "-m", "chore: cycle 2 closed");
    if (into === "audit") g("checkout", "-q", "audit");
    g(...ID, "merge", "-q", "--no-edit", into === "main" ? "audit" : "main");
    const a = JSON.parse(run("audit", "--json").stdout);
    // Three cycles; the audit covers what its log held, so main's second cycle is not covered.
    assert.deepEqual([a.cycles, a.marks, a.since], [3, 1, 1], into);
  }
});

test("budget audit (review): the log is only appended to; a record at a commit that has one replaces it for budget, doctor and audit alike", async (t) => {
  const { dir, run, json, log, commit } = auditRepo();
  const head = () => git(["rev-parse", "HEAD"], { cwd: dir });
  // A line that is not UTF-8 keeps its bytes, so a later mark covers its key (a rewrite re-encoded it: due a cycle early).
  mkdirSync(dirname(log), { recursive: true });
  const odd = Buffer.concat([Buffer.from('{"kind":"budget","date":"2026-10-01","commit":"'), Buffer.from("e".repeat(40)), Buffer.from('","always":5,"onDemand":0,"repeatedLines":0,"note":"'), Buffer.from([0xe9]), Buffer.from('"}\n')]);
  writeFileSync(log, odd);
  chmodSync(log, 0o640);
  assert.equal(run("budget", "--record").status, 0);
  writeFileSync(join(dir, "CLAUDE.md"), `${RULE}\n`);
  git(["add", "CLAUDE.md"], { cwd: dir });
  // The cycle's clean-up, then step 6 again with the mark: appended, and the earlier record at this commit is gone for every reader.
  assert.equal(run("budget", "--record", "--security-audit").status, 0);
  const lines = readFileSync(log).toString("latin1").trim().split("\n");
  assert.equal(lines.length, 3, "nothing rewritten: three lines");
  assert.equal(JSON.parse(lines[2]).replaces, lineKey(Buffer.from(lines[1], "latin1")), "the mark names the record it replaces");
  assert.ok(readFileSync(log).subarray(0, odd.length).equals(odd), "the first line keeps its bytes");
  assert.equal(statSync(log).mode & 0o777, 0o640, "the log keeps its mode");
  assert.deepEqual(readBudgets(log).records.map((r) => [r.commit, r.always, Boolean(r.securityAudit)]), [["e".repeat(40), 5, false], [head(), Buffer.byteLength(`${RULE}\n`), true]]);
  assert.deepEqual([json().cycles, json().since, json().marks], [2, 0, 1]);
  // A plain record at the same commit replaces the mark for audit too: its coverage is dropped, as the budget says.
  assert.match(run("budget", "--record").stdout, /^The record replaced was this commit's security-audit mark, covering 1 cycles/m);
  assert.deepEqual([json().cycles, json().since, json().marks], [2, 2, 0]);
  const items = async () => (await checkSetup({ cwd: dir, env: {} })).items.map((i) => i.key);
  assert.ok((await items()).includes("doctor.budget"), "doctor reads the newest record of the commit: no growth");
  // At the next commit the record is a record of its own.
  commit("feat: next");
  assert.equal(run("budget", "--record").status, 0);
  assert.equal(json().cycles, 3);
  if (process.getuid?.() === 0) return t.skip("root writes any file");
  // A log it may not write is refused for a first record and a re-record alike, and keeps its bytes.
  chmodSync(log, 0o440);
  const kept = readFileSync(log);
  for (const args of [["--record"], ["--record", "--security-audit"]]) {
    const r = run("budget", ...args);
    assert.deepEqual([r.status, /metrics\.jsonl was not written: .*EACCES/.test(r.stderr)], [1, true], r.stderr);
  }
  assert.ok(readFileSync(log).equals(kept));
});

test("budget: weighted tokens are input 1, a five-minute cache write 1.25, a one-hour one 2, a cache read 0.1, output 5", () => {
  assert.equal(weightedTokens({ input: 10, cacheWrite: 300, cacheWrite1h: 100, cacheRead: 1000, output: 20 }), 10 + 250 + 200 + 100 + 100);
  assert.equal(weightedTokens({ input: 0, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0, output: 0 }), 0);
});

test("cli: budget --record records what the cycle drew since the previous record, shows it first beside the previous one, never a transcript's text", () => {
  const box = realpathSync(mkdtempSync(join(tmpdir(), "en-budget-cost-")));
  const dir = join(box, "repo");
  mkdirSync(dir);
  git(["init", "-q", "-b", "main"], { cwd: dir });
  put(dir, { "CLAUDE.md": `${RULE}\n`, ".ennyn/config.json": JSON.stringify({ language: "en" }) });
  const commit = (/** @type {string} */ m) => (git(["add", "-A"], { cwd: dir }), git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", m], { cwd: dir }));
  commit("feat: x");
  const config = join(box, "cfg");
  const folder = join(config, "projects", folderName(dir));
  mkdirSync(folder, { recursive: true });
  const SECRET = "words-of-a-conversation";
  const { CLAUDE_CODE_SESSION_ID: _, ...outer } = process.env;
  const run = (/** @type {string[]} */ ...args) => spawnSync(process.execPath, [CLI, "budget", ...args], { cwd: dir, encoding: "utf8", env: { ...outer, CLAUDE_CONFIG_DIR: config } });
  /** @param {string} id @param {number} when @param {Record<string, unknown>} usage */
  const said = (id, when, usage) => JSON.stringify({ type: "assistant", timestamp: new Date(when).toISOString(), message: { id, model: "claude-opus-5-5", usage, content: [{ type: "text", text: SECRET }] } });
  const log = join(dir, ".ennyn", "metrics.jsonl");
  const records = () => readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));

  // No previous record: nothing to start from.
  const first = run("--record");
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout.split("\n")[0], "Cycle cost: unmeasured, no previous record to start from.");
  const made = records()[0];
  assert.deepEqual(made.cost, { unmeasured: "noPrevious" });
  assert.ok(Math.abs(Date.parse(made.at) - Date.now()) < 60_000, "at: when the record was made");
  // The record moved ten minutes back, so this cycle's lines stand between it and now.
  const r1 = { ...made, at: new Date(Date.now() - 600_000).toISOString() };
  writeFileSync(log, `${JSON.stringify(r1)}\n`);
  const from = Date.parse(r1.at);

  // A line before the previous record is the earlier cycle's; one after it is this cycle's, summed once per message id.
  writeFileSync(join(folder, "s1.jsonl"), [
    said("old", from - 60_000, { input_tokens: 9999, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 9999 }),
    said("m1", from + 1000, { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 20, cache_creation: { ephemeral_1h_input_tokens: 100 } }),
    said("m1", from + 1000, { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 20, cache_creation: { ephemeral_1h_input_tokens: 100 } }),
  ].join("\n") + "\n");
  put(folder, { "s1/subagents/agent-a1.meta.json": JSON.stringify({ agentType: "general-purpose", description: SECRET }) });
  writeFileSync(join(folder, "s1", "subagents", "agent-a1.jsonl"), [
    said("a", from + 2000, { input_tokens: 1, cache_creation_input_tokens: 40, cache_read_input_tokens: 0, output_tokens: 2 }),
    said("b", from + 3000, { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }),
  ].join("\n") + "\n");
  writeFileSync(join(dir, "CLAUDE.md"), `${RULE}\nanother rule line that makes this a new commit to record at\n`);
  commit("feat: y");
  const second = run("--record");
  assert.equal(second.status, 0, second.stderr);
  // 10 + 100*2 + 1000*0.1 + 20*5 = 410 for the session; 1 + 40*1.25 + 2*5 = 61 for the agent; 87% of 471.
  assert.equal(second.stdout.split("\n")[0], `Cycle cost: 471 weighted tokens since ${r1.at} (the previous record), summed over 1 Claude Code sessions of this project folder (any other session run there counts too) and their agents; the cycle before: not recorded; costliest agent s1 (session, claude-opus-5-5) with 87%. Weights: input 1, cache write 1.25 (one-hour 2), cache read 0.1, output 5: a weight, not a price; dollars unmeasured.`);
  assert.equal(second.stdout.split("\n")[1], "Not in the cycle cost: 0 transcripts that could not be read, 0 lines that do not parse, 0 assistant lines with no time, 1 messages with no usage.");
  const r2 = records()[1];
  assert.equal(r2.cost.weighted, 471);
  assert.equal(r2.cost.usd, "unmeasured");
  assert.equal(r2.cost.fromKind, "record");
  assert.deepEqual(r2.cost.total, { input: 11, cacheWrite: 140, cacheWrite1h: 100, cacheRead: 1000, output: 22 });
  assert.deepEqual(r2.cost.agents.map((/** @type {any} */ a) => [a.id, a.type, a.weighted, a.messages, a.usageMissing]), [["s1", "session", 410, 1, 0], ["a1", "general-purpose", 61, 2, 1]]);
  assert.ok(!readFileSync(log, "utf8").includes(SECRET));

  // Plain budget reads the last record's cost; --json gives it with the one before.
  assert.match(run().stdout.split("\n")[0], /^Cycle cost: 471 weighted tokens since /);
  const json = JSON.parse(run("--json").stdout);
  assert.equal(json.cost.weighted, 471);
  assert.deepEqual(json.previousCost, { unmeasured: "noPrevious" });

  // A previous record written before `at`: the window starts at the metrics log's last commit, and says so.
  const old = { kind: "budget", date: "2026-10-01", commit: git(["rev-parse", "HEAD"], { cwd: dir }), always: 1, onDemand: 0, repeatedLines: 0 };
  writeFileSync(log, `${JSON.stringify(old)}\n`);
  commit("chore: the log as an older version wrote it");
  writeFileSync(join(dir, "CLAUDE.md"), `${RULE}\n`);
  commit("feat: z");
  const third = run("--record");
  assert.equal(third.status, 0, third.stderr);
  const since = git(["log", "-1", "--format=%cI", "--", ".ennyn/metrics.jsonl"], { cwd: dir });
  assert.equal(records()[1].cost.from, since);
  assert.match(third.stdout.split("\n")[0], /\(the metrics log's last commit: the previous record holds no time\), summed over 0 Claude Code sessions of this project folder \(any other session run there counts too\) and their agents; the cycle before: not recorded; /);

  // The next cycle's line names the previous record's weighted tokens.
  writeFileSync(join(dir, "CLAUDE.md"), `${RULE}\nonce more\n`);
  commit("feat: w");
  const fourth = run("--record");
  assert.equal(fourth.status, 0, fourth.stderr);
  assert.equal(records()[1].cost.weighted, 0, "no line after the log's commit");
  assert.match(fourth.stdout.split("\n")[0], /\(the previous record\), summed over 0 Claude Code sessions of this project folder \(any other session run there counts too\) and their agents; the cycle before: 0; no agent drew tokens\. /);
});
