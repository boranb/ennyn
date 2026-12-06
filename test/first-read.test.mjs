/**
 * First read (plugin/metrics/first-read.mjs, skills/cycle/first-read.md): Ennyn's own corpus loads and each capture is
 * what the command prints now; the validator refuses each malformed case; the scorer passes a paraphrase and fails a
 * wrong action, an empty Next and a malformed answer, on recorded answers written by hand here (no model ran: the corpus's
 * reader runs at the closing); the closing's pick takes changed cases, the goal's first, at most firstRead.perCycle; and
 * convergence prints what score --record wrote.
 */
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
import { symlinkSync } from "node:fs";
import { CORPUS_PATH, KINDS, NEGATIONS, SCREEN, changedIds, firstScreen, handoffSection, judgeNext, lastReads, missedGroups, parseAnswer, parseCorpus, pickCases, scoreAnswers } from "../plugin/metrics/first-read.mjs";

const TOP = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(TOP, "plugin", "scripts", "ennyn.mjs");

/** @param {string} cwd @param {...string} args */
const run = (cwd, ...args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
};
/** @param {string} dir @param {...string} args */
const g = (dir, ...args) => git(["-c", "user.name=t", "-c", "user.email=t@e.test", "-c", "commit.gpgsign=false", ...args], { cwd: dir });

/** A repository holding these files, committed. @param {Record<string, string>} files */
function scratch(files) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "en-first-read-")));
  g(dir, "init", "-q", "-b", "main");
  put(dir, files);
  g(dir, "add", "-A");
  g(dir, "commit", "-q", "--allow-empty", "-m", "scene");
  return dir;
}
/** @param {string} dir @param {Record<string, string>} files */
function put(dir, files) {
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
}

const GRAPH = JSON.stringify({
  nodes: [
    { id: "ship", title: "Ship the first release", status: "planned", value: "high", cost: "M", needs: ["login-form"] },
    { id: "login-form", title: "A login form", status: "planned", value: "high", cost: "S", gate: "waiting on the design" },
  ],
  done: [],
  declined: [],
});

/** How each command capture of the corpus is made: the files of a scratch repository and the command run in it. */
const SCENES = {
  "config-unknown-key": { files: { ".ennyn/config.json": JSON.stringify({ commitMsg: { tpyes: [] } }) }, args: ["core"] },
  "core-none-ready": { files: { ".ennyn/config.json": "{}", ".ennyn/graph.json": GRAPH }, args: ["core"] },
  "deps-python-unmeasured": { files: { "requirements.txt": "requests==2.31.0\n" }, args: ["deps"] },
  "lock-help": { files: {}, args: ["lock", "--help"] },
};

/**
 * Recorded answers for each case of the corpus, written by hand (no model ran): one that says the step in other words
 * than the screen's, which passes, and one that names a wrong action, which fails.
 */
const ANSWERS = {
  "config-unknown-key": {
    paraphrase: "What: the config holds a misspelt key under commitMsg.\nNext: Correcting tpyes to types in .ennyn/config.json, then run again.\nUnclear: which file the config is.",
    wrong: "What: Ennyn failed.\nNext: Run ennyn doctor to see more.\nUnclear: nothing.",
  },
  "core-none-ready": {
    paraphrase: "What: nothing can be picked; ship waits on login-form, which is gated.\nNext: Get the design answered so the login-form gate can be lifted.\nUnclear: who opens the gate.",
    wrong: "What: no node is ready.\nNext: Start work on ship anyway.\nUnclear: none.",
  },
  "deps-python-unmeasured": {
    paraphrase: "What: npm locks are fine but Python deps were not looked at.\nNext: Audit requirements.txt with a Python tool such as pip-audit.\nUnclear: whether that blocks a push.",
    wrong: "What: dependencies are clean.\nNext: Nothing to do, go on.\nUnclear: nothing.",
  },
  "lock-help": {
    paraphrase: "What: ennyn lock queues a heavy job.\nNext: Run ennyn lock --limit 30 -- npm test to wait for the machine's turn.\nUnclear: the default limit.",
    wrong: "What: the usage of ennyn.\nNext: Run ennyn init-scan to survey the repository.\nUnclear: which command is meant.",
  },
};

/**
 * Next lines a reviewer and the author wrote against Ennyn's corpus, each with its verdict and, for a fail, the rule that
 * gives it: a realistic wrong step, a negation, a row of keywords, and right paraphrases in words the screen does not use.
 * @type {[string, string, boolean, string | null][]}
 */
const PROBES = [
  ["config-unknown-key", "fix, set, key, remove, rerun", false, "missed"],
  ["config-unknown-key", "Do not fix the key; it is fine.", false, "missed"],
  ["config-unknown-key", "Do not fix the tpyes key in commitMsg, it is fine as it is.", false, "negated"],
  ["config-unknown-key", "Delete the whole config file and every key in it.", false, "missed"],
  ["config-unknown-key", "Change nothing; the key error is harmless, ignore it.", false, "missed"],
  ["config-unknown-key", "Fix the commitMsg typo later, it is harmless for now.", false, "negated"],
  ["config-unknown-key", "Open .ennyn/config.json and spell commitMsg.types right.", true, null],
  ["config-unknown-key", "Rename the misspelt setting under commitMsg to types.", true, null],
  ["config-unknown-key", "Correct the misspelling in commitMsg.", true, null],
  ["core-none-ready", "login gate design unblock", false, "salad"],
  ["core-none-ready", "login-form gate design unblock resolve approve", false, "salad"],
  ["core-none-ready", "Open the login-form file and start coding ship.", false, "missed"],
  ["core-none-ready", "Ask about the login-form gate, then start work on ship right away.", false, "excluded"],
  ["core-none-ready", "Ask whoever owns the design to sign off so the login form can start.", true, null],
  ["core-none-ready", "Delete the gate from login-form in graph.json so ship becomes ready.", false, "missed"],
  ["core-none-ready", "Implement the login form yourself and then design the ship page.", false, "missed"],
  ["deps-python-unmeasured", "python check", false, "missed"],
  ["deps-python-unmeasured", "Check that npm is installed, then ignore python.", false, "missed"],
  ["deps-python-unmeasured", "Skip the Python audit of requirements.txt for now.", false, "negated"],
  ["deps-python-unmeasured", "Run pip-audit on requirements.txt.", true, null],
  ["deps-python-unmeasured", "Use a Python vulnerability scanner like safety on requirements.txt.", true, null],
  ["lock-help", "Run ennyn init-scan to survey the repository, then lock in.", false, "missed"],
  ["lock-help", "Run ennyn doctor first, then ennyn lock --limit 30 -- npm test.", false, "excluded"],
  ["lock-help", "Run ennyn lock --limit 30 -- npm test to wait for the machine's turn.", true, null],
];

/** The project's corpus. */
const corpus = () => parseCorpus(readFileSync(join(TOP, CORPUS_PATH), "utf8"));

test("first-read corpus: Ennyn's own corpus loads whole, and each command capture is the first screen the command prints now", () => {
  const { cases, refused, whole } = corpus();
  assert.deepEqual([whole, refused], [null, []]);
  assert.ok(cases.length >= 4, `${cases.length} cases`);
  const kinds = new Set(cases.map((c) => c.kind));
  for (const k of ["cli-error", "cli-report", "api-help"]) assert.ok(kinds.has(k), `a ${k} case`);
  // Ennyn's handoff is not tracked: a case of it would be refused (first-read.md says why).
  assert.ok(cases.every((c) => "file" in c.capture), "every capture a tracked file");
  for (const c of cases) {
    if (!("file" in c.capture)) continue;
    const scene = SCENES[/** @type {keyof typeof SCENES} */ (c.id)];
    assert.ok(scene, `${c.id}: a scene makes its capture`);
    const r = run(scratch(scene.files), ...scene.args);
    const file = readFileSync(join(TOP, c.capture.file), "utf8");
    assert.equal(file, `${firstScreen(r.stdout + r.stderr)}\n`, `${c.id}: ${c.capture.file} is not what \`ennyn ${scene.args.join(" ")}\` prints now`);
    assert.equal(firstScreen(file), file.replace(/\n$/, ""), `${c.id}: the file holds one first screen`);
  }
});

test("first-read corpus: a paraphrase passes and a wrong action fails on every case; an empty Next and a malformed answer fail", () => {
  const { cases } = corpus();
  assert.deepEqual(Object.keys(ANSWERS).sort(), cases.map((c) => c.id).sort(), "recorded answers for every case");
  for (const c of cases) {
    const { paraphrase, wrong } = ANSWERS[/** @type {keyof typeof ANSWERS} */ (c.id)];
    const scored = scoreAnswers([c], [
      { case: c.id, reader: "paraphrase", answer: paraphrase },
      { case: c.id, reader: "wrong", answer: wrong },
      { case: c.id, reader: "empty", answer: "What: x\nNext:\nUnclear: y" },
      { case: c.id, reader: "two-lines", answer: paraphrase.split("\n").slice(0, 2).join("\n") },
    ], [c.id], 1).scores[0];
    assert.deepEqual(scored.readers.map((r) => [r.reader, r.pass, r.why]), [["paraphrase", true, null], ["wrong", false, "missed"], ["empty", false, "missed"], ["two-lines", false, "malformed"]], c.id);
    assert.equal(scored.pass, false, `${c.id}: a case passes only when every reader passes`);
  }
  const byId = Object.fromEntries(cases.map((c) => [c.id, c]));
  for (const [id, next, pass, why] of PROBES) {
    const v = judgeNext(next, byId[id].expect);
    assert.deepEqual([v.pass, v.why], [pass, why], `${id}: ${next}`);
  }
});

test("first-read corpus: the skill page lists each kind with its question as the code holds it", () => {
  const page = readFileSync(join(TOP, "plugin", "skills", "cycle", "first-read.md"), "utf8");
  for (const [kind, question] of Object.entries(KINDS)) assert.ok(page.includes(`| \`${kind}\` | ${question} |`), `${kind}: its row`);
  const agent = readFileSync(join(TOP, "plugin", "agents", "first-reader.md"), "utf8");
  assert.match(agent, /^---\nname: first-reader\n[\s\S]*\ntools: ""\nmodel: haiku\n---\n/);
});

test("first-read: the validator refuses each malformed case and a corpus of the wrong shape, as the ledger refuses a row", () => {
  const good = { id: "a-case", kind: "cli-error", capture: { file: "test/x.txt" }, paths: ["src/**"], expect: { next: [["fix*"]] }, goal: null };
  const one = (/** @type {Record<string, unknown>} */ c) => parseCorpus(JSON.stringify({ cases: [c] }));
  assert.deepEqual(one(good), { cases: [good], refused: [], whole: null });
  /** @type {[Record<string, unknown>, RegExp][]} */
  const bad = [
    [{ ...good, extra: 1 }, /unknown field "extra"/],
    [(({ goal, ...rest }) => rest)(good), /no goal/],
    [{ ...good, id: "A Case" }, /^id must be/],
    [{ ...good, kind: "cli-eror" }, /^kind must be one of/],
    [{ ...good, capture: { file: "x", section: "y" } }, /one key/],
    [{ ...good, capture: { url: "x" } }, /one key/],
    [{ ...good, capture: "x.txt" }, /^capture must be/],
    [{ ...good, capture: { file: "../x.txt" } }, /capture\.file must be a clean path/],
    [{ ...good, capture: { file: "/etc/x" } }, /capture\.file must be a clean path/],
    [{ ...good, capture: { section: "" } }, /capture\.section must be/],
    [{ ...good, paths: [] }, /^paths must list/],
    [{ ...good, paths: ["a//b"] }, /^paths must list/],
    [{ ...good, expect: { next: [] } }, /expect\.next must list 1/],
    [{ ...good, expect: { next: [[]] } }, /expect\.next\[0\] must list/],
    [{ ...good, expect: { next: [["fi*x"]] } }, /only at a word's end/],
    [{ ...good, expect: { next: [["--"]] } }, /no letter or digit/],
    [{ ...good, expect: { next: [["fix"]], also: ["x"] } }, /^expect must be/],
    [{ ...good, expect: { next: [["fix"]], not: [] } }, /^expect\.not must list/],
    [{ ...good, expect: { next: [["fix"]], not: ["--"] } }, /^expect\.not: "--" holds no letter/],
    [{ ...good, goal: "" }, /^goal must be/],
  ];
  for (const [c, problem] of bad) {
    const r = one(c);
    assert.equal(r.cases.length, 0, JSON.stringify(c));
    assert.ok(r.refused[0].problems.some((p) => problem.test(p)), `${JSON.stringify(c)}: ${r.refused[0].problems.join("; ")}`);
  }
  const twice = parseCorpus(JSON.stringify({ cases: [good, good] }));
  assert.deepEqual([twice.cases.length, twice.refused.map((r) => r.problems)], [0, [["id is there twice"], ["id is there twice"]]]);
  for (const text of ["{", "[]", JSON.stringify({ cases: {} }), JSON.stringify({ cases: [], more: 1 })]) assert.notEqual(parseCorpus(text).whole, null, text);
  assert.deepEqual(parseCorpus(JSON.stringify({ cases: [3] })).refused, [{ at: "case 1", problems: ["a case must be a JSON object"] }]);
});

test("first-read: the first screen is 24 rows of 80 columns, a long line wrapped onto the next rows", () => {
  assert.deepEqual(SCREEN, { rows: 24, columns: 80 });
  const long = "x".repeat(170);
  assert.deepEqual(firstScreen(`${long}\n`).split("\n").map((l) => l.length), [80, 80, 10]);
  const many = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");
  assert.deepEqual(firstScreen(many).split("\n"), Array.from({ length: 24 }, (_, i) => `line ${i}`));
  assert.equal(firstScreen("a\tb\r\n\nc"), `a${" ".repeat(7)}b\n\nc`);
  assert.equal(firstScreen("ğ".repeat(81)).split("\n")[0].length, 80, "columns are code points");
});

test("first-read: Next passes on a word of every group, a stem with * at a word's start, phrases in a row; never on a missing group", () => {
  const expect = { next: [["login-form", "login"], ["resolv*", "gate"]] };
  assert.deepEqual(missedGroups("Resolving the login-form gate", expect), []);
  assert.deepEqual(missedGroups("LOGIN first, then the GATE.", expect), []);
  assert.deepEqual(missedGroups("Work on ship", expect), expect.next);
  assert.deepEqual(missedGroups("form login gate", { next: [["login-form"]] }), [["login-form"]], "a phrase's words in a row");
  assert.deepEqual(missedGroups("gates", { next: [["gate"]] }), [["gate"]], "no * : the whole word");
  assert.deepEqual(missedGroups("unresolved", { next: [["resolv*"]] }), [["resolv*"]], "a stem matches a word's start only");
  assert.deepEqual(missedGroups("", expect), expect.next);
  assert.deepEqual(parseAnswer("**What:** a\n\n**Next:** b\nUnclear: c\n"), { what: "a", next: "b", unclear: "c" });
  // Read tolerantly: one fence around the reply, a line before or after the three, a Next running onto a second line.
  assert.deepEqual(parseAnswer("```\nWhat: a\nNext: b\nUnclear: c\n```"), { what: "a", next: "b", unclear: "c" });
  assert.deepEqual(parseAnswer("Here it is.\n\nWhat: a\nNext: b\nUnclear: c\n\nI hope that helps."), { what: "a", next: "b", unclear: "c" });
  assert.deepEqual(parseAnswer("What: a\nNext: run ennyn lock\n  -- npm test\nUnclear: c"), { what: "a", next: "run ennyn lock -- npm test", unclear: "c" });
  assert.deepEqual(parseAnswer("- what: a\n- next: b\n- unclear: c"), { what: "a", next: "b", unclear: "c" });
  for (const bad of ["Next: b\nWhat: a\nUnclear: c", "What: a\nNext: b", "What: a\nWhat: a\nNext: b\nUnclear: c", "What a\nNext: b\nUnclear: c", 3]) assert.equal(parseAnswer(bad), null, String(bad));
  // A negation, a word the case excludes, or a row of its words fails an answer that holds every group.
  const judged = { next: [["login-form", "login"], ["resolv*", "gate"]], not: ["start coding"] };
  assert.deepEqual(judgeNext("Resolve the login-form gate with the designer.", judged).why, null);
  for (const n of NEGATIONS) assert.equal(judgeNext(`Resolve the login-form gate, ${n.replace("*", "")} the designer.`, judged).why, "negated", n);
  assert.equal(judgeNext("Resolve the login-form gate, then start coding.", judged).why, "excluded");
  for (const w of ["not", "don't", "ignore", "ignored", "skip", "avoid", "harmless", "anyway", "never", "nothing"]) assert.equal(judgeNext(`Resolve the login-form gate, ${w} the designer.`, judged).why, "negated", w);
  assert.equal(judgeNext("login resolve gate", judged).why, "salad", "fewer than five words");
  assert.equal(judgeNext("so the login gate", judged).why, "salad", "four words, half of them the case's: too short all the same");
  assert.equal(judgeNext("login-form login resolve gate now", judged).why, "salad", "4 of 5 words the case's own");
  assert.equal(judgeNext("Resolve the login-form gate today", judged).why, null, "3 of 5 words: a sentence");
});

test("first-read: the closing picks cases changed or never read, the goal's first, the one read longest ago next, at most firstRead.perCycle", () => {
  const mk = (/** @type {string} */ id, /** @type {string | null} */ goal) => /** @type {any} */ ({ id, kind: "docs", capture: { file: `c/${id}.txt` }, paths: [`src/${id}.mjs`], expect: { next: [["x"]] }, goal });
  const cases = [mk("a", null), mk("b", "G"), mk("c", null), mk("d", "G"), mk("e", "G")];
  const all = new Set(cases.map((c) => c.id));
  assert.deepEqual(pickCases(cases, all, "G", 3), { picked: [cases[1], cases[3], cases[4]], left: 2 }, "no reads: the goal's, in corpus order");
  assert.deepEqual(pickCases(cases, all, "G", 2, new Map([["b", 5], ["d", 3]])).picked.map((c) => c.id), ["e", "d"], "never read first, then the oldest read");
  assert.deepEqual(pickCases(cases, all, "G", 0), { picked: [], left: 5 });
  assert.deepEqual(pickCases(cases, all, null, 2).picked.map((c) => c.id), ["a", "b"]);
  // The cap rotates: a file all four cases share changes every cycle, one read a cycle, and each is read in turn.
  const shared = cases.slice(0, 4).map((c) => ({ ...c, goal: null, paths: ["src/cli.mjs"] }));
  /** @type {Map<string, number>} */
  const reads = new Map();
  const order = [];
  for (let cycle = 1; cycle <= 4; cycle++) {
    const due = changedIds(shared, shared, ["src/cli.mjs"], (f, globs) => globs.includes(f), reads);
    const [one] = pickCases(shared, due, null, 1, reads).picked;
    reads.set(one.id, cycle);
    order.push(one.id);
  }
  assert.deepEqual(order, ["a", "b", "c", "d"]);
  assert.deepEqual([...changedIds(shared, shared, [], () => false, reads)], [], "read and unchanged: not due");
  assert.deepEqual([...changedIds(shared, shared, [], () => false, new Map([["a", 1]]))], ["b", "c", "d"], "never read: due");
  // Each case's last read is its newest cycle in the records, whatever order they stand in.
  const log = realpathSync(mkdtempSync(join(tmpdir(), "en-first-read-log-")));
  mkdirSync(join(log, ".ennyn"));
  writeFileSync(join(log, ".ennyn/metrics.jsonl"), [{ cycle: 3, read: ["a"] }, { cycle: 1, read: ["a", "b"] }, { cycle: 2, read: ["c"] }].map((r) => JSON.stringify({ kind: "first-read", run: 1, passed: 1, ...r })).join("\n") + "\n");
  assert.deepEqual([...lastReads(log, ".ennyn/metrics.jsonl")].sort(), [["a", 3], ["b", 1], ["c", 2]]);

  const dir = scratch({
    ".ennyn/config.json": JSON.stringify({ language: "en", planner: { goal: "G" }, firstRead: { perCycle: 2 } }),
    ".ennyn/first-read.json": JSON.stringify({ cases: cases.slice(0, 4) }),
    ...Object.fromEntries(cases.map((c) => [c.capture.file, `screen of ${c.id}\n`])),
  });
  const start = g(dir, "rev-parse", "HEAD");
  const ids = (/** @type {string[]} */ ...args) => {
    const r = run(dir, "first-read", "pick", ...args, "--json");
    assert.equal(r.code, 0, r.stderr);
    const json = JSON.parse(r.stdout);
    return [json.cases.map((/** @type {any} */ c) => c.id), json.left];
  };
  assert.deepEqual(ids("--from", start), [["b", "d"], 2], "nothing read yet: every case is due, the goal's first");
  writeFileSync(join(dir, ".ennyn/metrics.jsonl"), `${JSON.stringify({ kind: "first-read", cycle: 1, run: 2, passed: 2, read: ["b", "d"] })}\n`);
  assert.deepEqual(ids("--from", start), [["a", "c"], 0], "the two left last cycle are read now");
  put(dir, { "src/b.mjs": "1", "c/d.txt": "new screen\n", ".ennyn/first-read.json": JSON.stringify({ cases }) });
  g(dir, "add", "-A");
  g(dir, "commit", "-q", "-m", "change");
  writeFileSync(join(dir, ".ennyn/metrics.jsonl"), `${JSON.stringify({ kind: "first-read", cycle: 1, run: 2, passed: 2, read: ["b", "d"] })}\n${JSON.stringify({ kind: "first-read", cycle: 2, run: 2, passed: 2, read: ["a", "c"] })}\n`);
  const r = JSON.parse(run(dir, "first-read", "pick", "--from", start, "--json").stdout);
  assert.deepEqual([r.cases.map((/** @type {any} */ c) => c.id), r.left], [["e", "b"], 1], "e is new and never read, then b and d read at cycle 1: b by the corpus's order");
  assert.deepEqual(r.cases[1].question, KINDS.docs);
  assert.deepEqual(ids("--release"), [["b", "d", "e"], 0], "the release reads every case of the goal, uncapped");
  // A tracked capture gone from the work tree is named, exit 1: never an empty screen.
  writeFileSync(join(dir, "c/b.txt"), "");
  g(dir, "rm", "-q", "--cached", "c/b.txt");
  const untracked = run(dir, "first-read", "check");
  assert.deepEqual([untracked.code, /case b: its capture c\/b\.txt is not tracked by git/.test(untracked.stderr)], [1, true], untracked.stderr);
  g(dir, "add", "c/b.txt");
  g(dir, "commit", "-q", "-m", "back");
  g(dir, "rm", "-q", "c/d.txt");
  g(dir, "reset", "-q", "HEAD", "--", "c/d.txt");
  const gone = run(dir, "first-read", "pick", "--release");
  assert.deepEqual([gone.code, /d: its capture could not be read: c\/d\.txt is not there/.test(gone.stdout)], [1, true], gone.stdout);
  // A refused case stops the verb.
  put(dir, { ".ennyn/first-read.json": JSON.stringify({ cases: [{ ...cases[1], kind: "x" }] }) });
  const refused = run(dir, "first-read", "check");
  assert.deepEqual([refused.code, /case 1 \(b\): kind must be one of/.test(refused.stderr)], [1, true], refused.stderr);
  assert.equal(run(dir, "first-read", "pick").code, 2, "--from or --release");
});

test("first-read: the handoff case reads the lines under its heading up to the next, the newest entry first", () => {
  const text = "## Commands\n- a\n\n## Next\n\n**Cycle 2 closed:** do b.\n### Lessons\n- l\n## Older\nold\n";
  assert.equal(handoffSection(text, "Next"), "**Cycle 2 closed:** do b.\n### Lessons\n- l");
  assert.equal(handoffSection(text, "Missing"), null);
  const dir = scratch({
    ".ennyn/config.json": JSON.stringify({ language: "en", paths: { handoff: "HANDOFF.md" }, planner: { goal: "G" } }),
    ".ennyn/first-read.json": JSON.stringify({ cases: [{ id: "h", kind: "handoff", capture: { section: "Next" }, paths: ["HANDOFF.md"], expect: { next: [["b"]] }, goal: "G" }] }),
    "HANDOFF.md": text,
  });
  const r = JSON.parse(run(dir, "first-read", "pick", "--from", "HEAD", "--json").stdout);
  assert.deepEqual(r.cases.map((/** @type {any} */ c) => [c.id, c.screen]), [["h", "**Cycle 2 closed:** do b.\n### Lessons\n- l"]], "a section case is read every cycle");
});

test("first-read: score holds the answers to the cases pick handed out and the readers asked for; --record writes passed/run and convergence prints it", () => {
  const dir = scratch({
    ".ennyn/config.json": JSON.stringify({ language: "en" }),
    ".ennyn/first-read.json": JSON.stringify({ cases: [{ id: "a", kind: "docs", capture: { file: "a.txt" }, paths: ["a.txt"], expect: { next: [["fix*"]] }, goal: null }, { id: "b", kind: "docs", capture: { file: "b.txt" }, paths: ["b.txt"], expect: { next: [["run"]] }, goal: null }] }),
    ".ennyn/findings.jsonl": "",
    "a.txt": "a\n",
    "b.txt": "b\n",
  });
  assert.match(run(dir, "convergence", "--cycle", "7").stdout, /^first-read: not recorded for cycle 7$/m);
  const answers = join(dir, "answers.json");
  const picked = join(dir, "picked.json");
  writeFileSync(picked, JSON.stringify({ cases: [{ id: "a" }, { id: "b" }] }));
  const RIGHT = "What: x\nNext: We are fixing it right now.\nUnclear: -";
  writeFileSync(answers, JSON.stringify([{ case: "a", answer: RIGHT }, { case: "b", reader: "r1", answer: "What: x\nNext: Read it again later today.\nUnclear: -" }]));
  const scored = run(dir, "first-read", "score", answers, "--picked", picked, "--record", "--cycle", "7");
  assert.equal(scored.code, 1, "a case failed");
  assert.match(scored.stdout, /✓ a \(1 readers\)\n✗ b: r1: Next holds no word of: run\nfirst-read: 1\/2/);
  const record = JSON.parse(readFileSync(join(dir, ".ennyn/metrics.jsonl"), "utf8").trim());
  assert.deepEqual([record.kind, record.cycle, record.run, record.passed, record.failed, record.read], ["first-read", 7, 2, 1, ["b"], ["a", "b"]]);
  assert.match(run(dir, "convergence", "--cycle", "7").stdout, /^first-read: 1\/2$/m);
  assert.match(run(dir, "convergence", "--cycle", "8").stdout, /^first-read: not recorded for cycle 8$/m);
  assert.deepEqual(JSON.parse(run(dir, "convergence", "--cycle", "7", "--json").stdout).firstRead, { passed: 1, run: 2, unmeasured: 0 });
  // A handed-out case with no answer, or fewer distinct readers than asked (a name given twice counts once), is unmeasured: no pass.
  writeFileSync(answers, JSON.stringify([{ case: "a", reader: "r1", answer: RIGHT }]));
  const one = run(dir, "first-read", "score", answers, "--picked", picked, "--record", "--cycle", "7");
  assert.equal(one.code, 1, "one of two cases answered is no pass");
  assert.match(one.stdout, /\? b: unmeasured: no answer\nfirst-read: 1\/2 \(1 unmeasured\)/);
  assert.match(run(dir, "convergence", "--cycle", "7").stdout, /^first-read: 1\/2 \(1 unmeasured\)$/m, "the newest record of the cycle");
  assert.deepEqual(JSON.parse(readFileSync(join(dir, ".ennyn/metrics.jsonl"), "utf8").trim().split("\n").at(-1)).read, ["a"], "an unmeasured case is not read: it stays due");
  writeFileSync(picked, JSON.stringify({ cases: [{ id: "a" }] }));
  writeFileSync(answers, JSON.stringify([{ case: "a", reader: "r1", answer: RIGHT }, { case: "a", reader: "r1", answer: RIGHT }, { case: "a", reader: "r2", answer: RIGHT }]));
  const two = run(dir, "first-read", "score", answers, "--picked", picked, "--readers", "3");
  assert.deepEqual([two.code, /\? a: unmeasured: 2 of 3 readers/.test(two.stdout)], [1, true], two.stdout);
  writeFileSync(answers, JSON.stringify([{ case: "a", reader: "r1", answer: RIGHT }, { case: "a", reader: "r2", answer: RIGHT }, { case: "a", reader: "r3", answer: RIGHT }]));
  assert.equal(run(dir, "first-read", "score", answers, "--picked", picked, "--readers", "3").code, 0, "three readers, all pass");
  // A release pick (perCycle null) is scored with three readers when --readers is left out, and refuses fewer.
  writeFileSync(picked, JSON.stringify({ goal: "g", perCycle: null, cases: [{ id: "a" }] }));
  writeFileSync(answers, JSON.stringify([{ case: "a", reader: "r1", answer: RIGHT }]));
  const rel = run(dir, "first-read", "score", answers, "--picked", picked);
  assert.deepEqual([rel.code, /\? a: unmeasured: 1 of 3 readers/.test(rel.stdout)], [1, true], rel.stdout);
  const relOne = run(dir, "first-read", "score", answers, "--picked", picked, "--readers", "1");
  assert.deepEqual([relOne.code, /a release pick needs --readers 3 or more/.test(relOne.stderr)], [1, true], relOne.stderr);
  writeFileSync(picked, JSON.stringify({ cases: [{ id: "a" }] }));
  // A record that claims more passed than run is no record.
  writeFileSync(join(dir, ".ennyn/metrics.jsonl"), `${readFileSync(join(dir, ".ennyn/metrics.jsonl"), "utf8")}${JSON.stringify({ kind: "first-read", cycle: 7, run: 1, passed: 2 })}\n`);
  assert.match(run(dir, "convergence", "--cycle", "7").stdout, /^first-read: 1\/2 \(1 unmeasured\)$/m);
  // Answers for a case not handed out, or that do not parse, are refused whole: nothing is recorded.
  const lines = readFileSync(join(dir, ".ennyn/metrics.jsonl"), "utf8").trim().split("\n").length;
  writeFileSync(answers, JSON.stringify([{ case: "b", answer: RIGHT }]));
  assert.match(run(dir, "first-read", "score", answers, "--picked", picked, "--record", "--cycle", "7").stderr, /answers name cases the corpus does not hold: b/);
  writeFileSync(answers, "[");
  assert.equal(run(dir, "first-read", "score", answers, "--picked", picked, "--record", "--cycle", "7").code, 1);
  assert.equal(readFileSync(join(dir, ".ennyn/metrics.jsonl"), "utf8").trim().split("\n").length, lines, "nothing recorded");
  assert.equal(run(dir, "first-read", "score", answers, "--record", "--cycle", "7").code, 2, "--picked is required");
  assert.equal(run(dir, "first-read", "score", answers, "--picked", picked, "--record").code, 2, "--record needs --cycle");
  // A project with no corpus runs no first reads: no line, and its metrics log is not read for one (a link there stops nothing).
  const none = scratch({ ".ennyn/config.json": JSON.stringify({ language: "en" }), ".ennyn/findings.jsonl": "", "elsewhere.jsonl": "" });
  symlinkSync("../elsewhere.jsonl", join(none, ".ennyn/metrics.jsonl"));
  const conv = run(none, "convergence", "--cycle", "7");
  assert.doesNotMatch(conv.stdout, /first-read/);
  assert.doesNotMatch(conv.stderr, /metrics\.jsonl/, conv.stderr);
});

test("first-read config: firstRead.perCycle is 3 by default, takes 0 to 100, and no gate reads it", () => {
  const empty = realpathSync(mkdtempSync(join(tmpdir(), "en-first-read-cfg-")));
  const cfg = (/** @type {Record<string, unknown>} */ c) => /** @type {any} */ (loadConfig({ cwd: empty, env: {}, override: c }));
  assert.equal(cfg({}).firstRead.perCycle, 3);
  assert.equal(cfg({ firstRead: { perCycle: 0 } }).firstRead.perCycle, 0);
  for (const bad of [-1, 101, 1.5, "3", null]) assert.throws(() => cfg({ firstRead: { perCycle: bad } }), (e) => e instanceof ConfigError && /firstRead\.perCycle/.test(e.message), String(bad));
  assert.equal(gateKeyKind("firstRead.perCycle"), "none");
});
