/**
 * `ennyn watch <silentMin> <maxMin> <dir>...` (plugin/plan/watch.mjs): a wait on a background agent or job that ends
 * by itself, on the newest modification time under the folders, never on a success file. The walk on real temporary
 * folders whose times the test sets; the loop on a clock and a sleep the test hands it; the command on minutes given
 * as decimals, so each run ends in seconds.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, lutimesSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CHECK_MS, MAX_DEPTH, SKIPPED, newestUnder, watchFolders } from "../plugin/plan/watch.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "plugin", "scripts", "ennyn.mjs");
/** An old time every fixture entry gets first, in seconds. */
const OLD = Date.UTC(2026, 0, 1) / 1000;

/** A folder of the given files (`name/` a folder), every entry and the folder itself set to OLD. @param {string[]} names */
function tree(names) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "en-watch-")));
  for (const name of names) {
    const path = join(top, name);
    if (name.endsWith("/")) mkdirSync(path, { recursive: true });
    else {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, "x\n");
    }
  }
  age(top, OLD);
  return top;
}

/** Sets `path` and everything under it to `seconds`, the deepest first. @param {string} path @param {number} seconds */
function age(path, seconds) {
  try {
    for (const name of readdirSync(path)) age(join(path, name), seconds);
  } catch {
    // A file: nothing under it.
  }
  utimesSync(path, seconds, seconds);
}

/** @param {string} cwd @param {...string} args */
const run = (cwd, ...args) => {
  const r = spawnSync(process.execPath, [CLI, "watch", ...args], { cwd, encoding: "utf8" });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
};

test("watch: the walk finds the newest time, each folder's own included, and skips .git and node_modules at any depth", () => {
  const top = tree(["a/b/c.txt", "a/.git/HEAD", "node_modules/x/y.js", "a/b/node_modules/z.js", "d/"]);
  assert.deepEqual([...SKIPPED].sort(), [".git", "node_modules"]);
  // Newer than all, inside the skipped folders only: never seen.
  for (const p of ["a/.git/HEAD", "a/.git", "node_modules/x/y.js", "node_modules", "a/b/node_modules/z.js", "a/b/node_modules"]) utimesSync(join(top, p), OLD + 900, OLD + 900);
  let found = newestUnder([top]);
  assert.deepEqual([found.ms, found.path, found.unread], [OLD * 1000, top, 0], "all as old: the named folder is the first of the ties");
  utimesSync(join(top, "a", "b", "c.txt"), OLD + 60, OLD + 60);
  found = newestUnder([top]);
  assert.deepEqual([found.ms, found.path], [(OLD + 60) * 1000, join(top, "a", "b", "c.txt")]);
  // A folder's own time is a change: a file made and deleted in it leaves only that.
  utimesSync(join(top, "d"), OLD + 120, OLD + 120);
  assert.equal(newestUnder([top]).path, join(top, "d"));
  // Several named folders: the newest of them all; the second named folder's own time counts too.
  const other = tree(["e.txt"]);
  utimesSync(other, OLD + 180, OLD + 180);
  assert.equal(newestUnder([top, other]).path, other);
});

test("watch: the walk enters MAX_DEPTH levels; a folder at the last level is counted, not entered", () => {
  const parts = Array.from({ length: MAX_DEPTH }, (_, i) => `l${i + 1}`);
  const top = tree([`${parts.join("/")}/deeper.txt`]);
  const last = join(top, ...parts);
  utimesSync(join(last, "deeper.txt"), OLD + 60, OLD + 60);
  assert.equal(newestUnder([top]).ms, OLD * 1000, "below the last level: not read");
  utimesSync(last, OLD + 30, OLD + 30);
  assert.equal(newestUnder([top]).path, last, "the last level's folder itself: read");
  // One level less deep, the file is read.
  assert.equal(newestUnder([join(top, "l1")]).path, join(last, "deeper.txt"));
  assert.equal(newestUnder([top], { depth: MAX_DEPTH + 1 }).path, join(last, "deeper.txt"));
});

test("watch: a folder that cannot be read is counted and named, never read as no change; a link is not followed", () => {
  const top = tree(["open/a.txt", "shut/inside.txt", "far/b.txt"]);
  const outside = tree(["new.txt"]);
  utimesSync(join(outside, "new.txt"), OLD + 600, OLD + 600);
  symlinkSync(outside, join(top, "far", "link"));
  lutimesSync(join(top, "far", "link"), OLD, OLD);
  utimesSync(join(top, "far"), OLD, OLD);
  utimesSync(join(top, "shut", "inside.txt"), OLD + 300, OLD + 300);
  chmodSync(join(top, "shut"), 0o000);
  try {
    // Whether this account is held back by the mode (root is not): measured, not assumed.
    let blocked = true;
    try {
      readdirSync(join(top, "shut"));
      blocked = false;
    } catch {
      // Held back.
    }
    assert.ok(blocked || process.getuid?.() === 0, "the mode holds a folder back from this account");
    const found = newestUnder([top]);
    assert.equal(found.unread, blocked ? 1 : 0);
    assert.equal(found.firstUnread, blocked ? join(top, "shut") : null);
    assert.equal(found.path, blocked ? top : join(top, "shut", "inside.txt"));
  } finally {
    chmodSync(join(top, "shut"), 0o755);
  }
  // The link's target holds the newest file, and it is not read through the link.
  assert.equal(newestUnder([top]).path, join(top, "shut", "inside.txt"));
  // A folder that can be listed but whose entries cannot be looked at (read without search): each entry is counted.
  const listed = tree(["inner/x.txt", "inner/y.txt"]);
  utimesSync(join(listed, "inner", "y.txt"), OLD + 60, OLD + 60);
  chmodSync(join(listed, "inner"), 0o444);
  try {
    let blocked = true;
    try {
      lutimesSync(join(listed, "inner", "x.txt"), OLD, OLD);
      blocked = false;
    } catch {
      // Held back.
    }
    assert.ok(blocked || process.getuid?.() === 0, "a folder without search holds its entries back from this account");
    const found = newestUnder([listed]);
    assert.deepEqual([found.unread, found.path], blocked ? [2, listed] : [0, join(listed, "inner", "y.txt")]);
    if (blocked) assert.match(String(found.firstUnread), /inner[\\/][xy]\.txt$/);
  } finally {
    chmodSync(join(listed, "inner"), 0o755);
  }
  // A named folder gone after the start (a lab removed): counted, and nothing is made up for it.
  const gone = newestUnder([join(top, "gone")]);
  assert.deepEqual([gone.ms, gone.path, gone.unread, gone.firstUnread], [0, null, 1, join(top, "gone")]);
});

/**
 * A clock and a sleep the loop is handed: the sleep moves the clock, and `changes` sets the newest time the walk
 * returns from a given clock reading on.
 * @param {{ start?: number, changes?: [number, number][] }} [opts]
 */
function fake({ start = 1_000_000, changes = [] } = {}) {
  let clock = start;
  /** @type {number[]} */
  const sleeps = [];
  const now = () => clock;
  const sleep = async (/** @type {number} */ ms) => {
    sleeps.push(ms);
    clock += ms;
  };
  const read = () => {
    let ms = 0;
    for (const [from, t] of changes) if (clock >= from) ms = t;
    return { ms, path: ms ? `f${ms}` : null, unread: 0, firstUnread: null };
  };
  return { now, sleep, read, sleeps, at: () => clock };
}

test("watch: silence counts from the later of the newest change and the start, and a change moves it", async () => {
  const S = 10 * 60_000;
  // Old folders: silent once silentMs have passed since the start, not at once.
  let f = fake({ changes: [[0, 5]] });
  let r = await watchFolders({ dirs: ["x"], silentMs: S, maxMs: 60 * 60_000, now: f.now, sleep: f.sleep, read: f.read });
  assert.deepEqual([r.end, r.ranMs, r.quietMs], ["silent", S, S]);
  assert.deepEqual(f.sleeps, [CHECK_MS, CHECK_MS, CHECK_MS, CHECK_MS, CHECK_MS], "a check every CHECK_MS, the last at the deadline");
  // A change at minute 7: silence ends ten minutes after it.
  const start = 1_000_000;
  f = fake({ start, changes: [[0, 5], [start + 7 * 60_000, start + 7 * 60_000]] });
  r = await watchFolders({ dirs: ["x"], silentMs: S, maxMs: 60 * 60_000, now: f.now, sleep: f.sleep, read: f.read });
  assert.deepEqual([r.end, r.ranMs, r.newest.ms], ["silent", 17 * 60_000, start + 7 * 60_000]);
  // The deadline between two checks is checked at that moment, not at the next check.
  f = fake({ changes: [[0, 5]] });
  r = await watchFolders({ dirs: ["x"], silentMs: 3 * 60_000 + 1, maxMs: 60 * 60_000, now: f.now, sleep: f.sleep, read: f.read });
  assert.deepEqual(f.sleeps, [CHECK_MS, 60_000 + 1]);
  assert.equal(r.ranMs, 3 * 60_000 + 1);
});

test("watch: max ends a wait whose folders keep changing, and silent wins when both hold at one check", async () => {
  const start = 1_000_000;
  // A change every minute: never silent for five.
  const changes = /** @type {[number, number][]} */ (Array.from({ length: 200 }, (_, i) => [start + i * 60_000, start + i * 60_000]));
  let f = fake({ start, changes });
  let r = await watchFolders({ dirs: ["x"], silentMs: 5 * 60_000, maxMs: 31 * 60_000, now: f.now, sleep: f.sleep, read: f.read });
  assert.deepEqual([r.end, r.ranMs], ["max", 31 * 60_000]);
  assert.ok(f.sleeps.every((ms) => ms >= 1 && ms <= CHECK_MS), `${f.sleeps}`);
  // Silent and max at the same moment: silent.
  f = fake({ start, changes: [[0, 5]] });
  r = await watchFolders({ dirs: ["x"], silentMs: 4 * 60_000, maxMs: 4 * 60_000, now: f.now, sleep: f.sleep, read: f.read });
  assert.equal(r.end, "silent");
  // A time in the future holds silence off; max still ends the wait.
  f = fake({ start, changes: [[0, start + 24 * 60 * 60_000]] });
  r = await watchFolders({ dirs: ["x"], silentMs: 60_000, maxMs: 5 * 60_000, now: f.now, sleep: f.sleep, read: f.read });
  assert.deepEqual([r.end, r.ranMs], ["max", 5 * 60_000]);
});

test("watch cli: silent exits 3 and max exits 4, each with one line; a change during the wait moves the silence", () => {
  const top = tree(["wt/a.txt", "lab/"]);
  let t0 = Date.now();
  let r = run(top, "0.02", "1", "wt", "lab");
  assert.equal(r.code, 3, r.stderr);
  assert.ok(Date.now() - t0 >= 1100, "silent counts from the start for old folders");
  assert.equal(r.stdout, "silent: nothing under the folders changed for 0.02 min; the newest is wt, changed 2026-01-01T00:00:00.000Z\n");
  assert.equal(r.stderr, "");
  // Changes at 1 s and 4.5 s under a silence of 6 s: the deadline at 9 s comes first, exit 4.
  t0 = Date.now();
  const busy = spawnSync(
    process.execPath,
    ["-e", `const w=()=>require("fs").writeFileSync(${JSON.stringify(join(top, "wt", "a.txt"))},"z");const p=require("child_process").spawn(process.execPath,[${JSON.stringify(CLI)},"watch","0.1","0.15","wt"],{cwd:${JSON.stringify(top)},stdio:["ignore","pipe","pipe"]});let out="";p.stdout.on("data",d=>out+=d);setTimeout(w,1000);setTimeout(w,4500);p.on("close",c=>process.stdout.write(JSON.stringify({c,out})));`],
    { encoding: "utf8" },
  );
  const ended = JSON.parse(busy.stdout);
  assert.equal(ended.c, 4, busy.stderr);
  assert.ok(Date.now() - t0 >= 8900, "it ran to max");
  assert.match(ended.out, /^max: 0\.15 min have passed; the newest is wt\/a\.txt, changed \S+Z, 0 min ago\n$/);
  // A change half a second in, under a silence of 3 s: silent 3 s after the change, the changed file the newest.
  t0 = Date.now();
  const child = spawnSync(
    process.execPath,
    ["-e", `const p=require("child_process").spawn(process.execPath,[${JSON.stringify(CLI)},"watch","0.05","1","wt"],{cwd:${JSON.stringify(top)},stdio:["ignore","pipe","pipe"]});let out="";p.stdout.on("data",d=>out+=d);setTimeout(()=>require("fs").writeFileSync(${JSON.stringify(join(top, "wt", "a.txt"))},"y"),500);p.on("close",c=>process.stdout.write(JSON.stringify({c,out})));`],
    { encoding: "utf8" },
  );
  const got = JSON.parse(child.stdout);
  assert.equal(got.c, 3, child.stderr);
  assert.match(got.out, /^silent: nothing under the folders changed for 0\.05 min; the newest is wt\/a\.txt, changed \S+Z\n$/);
  assert.ok(Date.now() - t0 >= 3400, "the change moved the silence");
});

test("watch cli: bad input is a usage error; a folder not there is one too; one that cannot be looked at or listed at the start exits 1", () => {
  const top = tree(["wt/a.txt", "file.txt", "shut/inner/", "sealed/", "noread/"]);
  for (const [args, said] of [
    [[], /^watch takes <silentMin> <maxMin> <dir>\.\.\.$/m],
    [["1"], /^watch takes/m],
    [["1", "1"], /^watch takes/m],
    [["0", "1", "wt"], /^silentMin must be a number of minutes above 0$/m],
    [["1", "0.0", "wt"], /^maxMin must be a number of minutes above 0$/m],
    [["-1", "1", "wt"], /^silentMin must be/m],
    [["1e3", "1", "wt"], /^silentMin must be/m],
    [["", "1", "wt"], /^silentMin must be/m],
    [["ten", "1", "wt"], /^silentMin must be/m],
    [[".5", "1", "wt"], /^silentMin must be/m],
    [["1", "9".repeat(400), "wt"], /^maxMin must be/m],
    [["2", "1", "wt"], /^silentMin must be at most maxMin$/m],
    [["1", "1", "nope"], /^watch: "nope" is not a folder$/m],
    [["1", "1", "wt", "file.txt"], /^watch: "file\.txt" is not a folder$/m],
    [["1", "1", "--every", "wt"], /^unknown option --every$/m],
  ]) {
    const r = run(top, .../** @type {string[]} */ (args));
    assert.equal(r.code, 2, `${args.join(" ")}: ${r.stdout}`);
    assert.match(r.stderr, /** @type {RegExp} */ (said), args.join(" "));
    assert.match(r.stderr, /Usage: ennyn/);
    assert.equal(r.stdout, "");
  }
  // No search permission on its parent: the named folder cannot be looked at, which is no verdict.
  chmodSync(join(top, "shut"), 0o000);
  try {
    let blocked = true;
    try {
      readdirSync(join(top, "shut"));
      blocked = false;
    } catch {
      // Held back.
    }
    const r = run(top, "1", "1", join("shut", "inner"));
    if (blocked) {
      assert.equal(r.code, 1, r.stdout);
      assert.match(r.stderr, /^watch: shut\/inner could not be read: EACCES/);
      assert.equal(r.stdout, "");
    } else assert.equal(process.getuid?.(), 0, "only root is not held back");
  } finally {
    chmodSync(join(top, "shut"), 0o755);
  }
  // A named folder that can be looked at but not listed: no verdict either, never a silence read from nothing.
  for (const [name, mode] of /** @type {[string, number][]} */ ([["sealed", 0o000], ["noread", 0o311]])) {
    chmodSync(join(top, name), mode);
    try {
      let blocked = true;
      try {
        readdirSync(join(top, name));
        blocked = false;
      } catch {
        // Held back.
      }
      const r = run(top, "1", "1", name);
      if (blocked) {
        assert.deepEqual([r.code, r.stdout], [1, ""], name);
        assert.match(r.stderr, new RegExp(`^watch: ${name} could not be read: EACCES`), name);
      } else assert.equal(process.getuid?.(), 0, "only root is not held back");
    } finally {
      chmodSync(join(top, name), 0o755);
    }
  }
  const help = spawnSync(process.execPath, [CLI, "watch", "--help"], { cwd: top, encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /^ {2}watch <silentMin> <maxMin> <dir>\.\.\. +a wait on a background agent or job that ends by itself/m);
});

test("watch cli: a folder that cannot be read below a named one is said in the line, in the project's language", () => {
  const top = tree(["wt/a.txt", "wt/shut/b.txt"]);
  spawnSync("git", ["init", "-q"], { cwd: top });
  mkdirSync(join(top, ".ennyn"));
  writeFileSync(join(top, ".ennyn", "config.json"), '{"language":"tr"}\n');
  age(join(top, "wt"), OLD);
  chmodSync(join(top, "wt", "shut"), 0o000);
  try {
    let blocked = true;
    try {
      readdirSync(join(top, "wt", "shut"));
      blocked = false;
    } catch {
      // Held back.
    }
    const r = run(top, "0.01", "1", "wt");
    assert.equal(r.code, 3, r.stderr);
    const unread = blocked ? "; 1 girdi okunamadı, ilki wt/shut, oradaki bir değişiklik görülmedi" : "";
    assert.equal(r.stdout, `sessiz: 0.01 dk boyunca klasörlerde hiçbir şey değişmedi; en yenisi wt, 2026-01-01T00:00:00.000Z tarihinde değişti${unread}\n`);
    assert.ok(blocked || process.getuid?.() === 0);
  } finally {
    chmodSync(join(top, "wt", "shut"), 0o755);
  }
});

test("watch: a stop check that answers ends the wait at once as failed, before silent and max, and is asked at every check", async () => {
  const start = 1_000_000;
  // It answers at its third call: the wait ends there, at the second sleep's end.
  let calls = 0;
  let f = fake({ start, changes: [[0, 5]] });
  let r = await watchFolders({ dirs: ["x"], silentMs: 10 * 60_000, maxMs: 60 * 60_000, now: f.now, sleep: f.sleep, read: f.read, stop: () => (++calls === 3 ? { kind: "server_error" } : null) });
  assert.deepEqual([r.end, r.failed, r.ranMs, calls], ["failed", { kind: "server_error" }, 2 * CHECK_MS, 3]);
  // At the moment silence and max both hold, an answer wins.
  f = fake({ start, changes: [[0, 5]] });
  r = await watchFolders({ dirs: ["x"], silentMs: 4 * 60_000, maxMs: 4 * 60_000, now: f.now, sleep: f.sleep, read: f.read, stop: () => (f.at() - start >= 4 * 60_000 ? "e" : null) });
  assert.deepEqual([r.end, r.failed], ["failed", "e"]);
  // No answer: the wait ends as before, and says no failure.
  f = fake({ start, changes: [[0, 5]] });
  r = await watchFolders({ dirs: ["x"], silentMs: 4 * 60_000, maxMs: 9 * 60_000, now: f.now, sleep: f.sleep, read: f.read, stop: () => null });
  assert.deepEqual([r.end, r.failed], ["silent", null]);
});

/**
 * A session transcript with one subagent, in the shape `ennyn agents` reads (test/agents.test.mjs); its record ends
 * on an API error line as cycle 77's lab drew it from Claude Code 2.1.310 when `failed` (not by a test: cycle 77).
 * @param {string} top @param {{ failed?: boolean }} [o]
 */
function session(top, { failed = false } = {}) {
  const transcript = join(top, "cfg", "s1.jsonl");
  const sub = join(top, "cfg", "s1", "subagents");
  mkdirSync(sub, { recursive: true });
  writeFileSync(transcript, `${JSON.stringify({ type: "user", message: { content: "go" } })}\n`);
  writeFileSync(join(sub, "agent-b1.meta.json"), JSON.stringify({ agentType: "general-purpose", finished: failed }));
  const lines = [{ type: "user", message: { content: "task" } }];
  writeFileSync(join(sub, "agent-b1.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  if (failed) failAgent(top);
  return transcript;
}

/** The fixture agent's record once it ends on the API error line, as Claude Code writes it when a call failed for good. */
const FAILED = [{ type: "user", message: { content: "task" } }, { type: "assistant", message: { id: "e1", model: "<synthetic>", stop_reason: "stop_sequence", content: [{ type: "text", text: "API Error: 500" }] }, error: "server_error", isApiErrorMessage: true, apiErrorStatus: 500 }].map((l) => JSON.stringify(l)).join("\n") + "\n";

/** The fixture agent's record path. @param {string} top */
const agentRecord = (top) => join(top, "cfg", "s1", "subagents", "agent-b1.jsonl");

/** Writes the API error line as the fixture agent's last. @param {string} top */
const failAgent = (top) => writeFileSync(agentRecord(top), FAILED);

test("watch cli: --agent ends 5 when the agent's record ends on an API error, at the start or during the wait; an agent with no record is said", () => {
  const top = tree(["wt/a.txt", "lab/"]);
  // Ended before the watch starts: the first check ends it.
  let transcript = session(top, { failed: true });
  let t0 = Date.now();
  let r = run(top, "1", "2", "wt", "lab", "--agent", "b1", "--session", transcript);
  assert.equal(r.code, 5, r.stderr);
  assert.ok(Date.now() - t0 < 30_000, "at the first check");
  assert.equal(r.stdout, "failed: agent b1 ended on an API error (server_error, HTTP 500), a host fault: resume it by message; the newest is wt, changed 2026-01-01T00:00:00.000Z\n");
  assert.equal(r.stderr, "");
  // A session given by a link whose name is no transcript's: read as a path, the transcript it names.
  const link = join(top, "current");
  symlinkSync(transcript, link);
  r = run(top, "1", "2", "wt", "--agent", "b1", "--session", link);
  assert.equal(r.code, 5, r.stderr);
  // Ends during the wait: the check after it ends the wait as failed, not as silent.
  transcript = session(top);
  t0 = Date.now();
  const child = spawnSync(
    process.execPath,
    ["-e", `const p=require("child_process").spawn(process.execPath,[${JSON.stringify(CLI)},"watch","0.05","1","wt","--agent","b1","--session",${JSON.stringify(transcript)}],{cwd:${JSON.stringify(top)},stdio:["ignore","pipe","pipe"]});let out="";p.stdout.on("data",d=>out+=d);setTimeout(()=>require("fs").writeFileSync(${JSON.stringify(agentRecord(top))},${JSON.stringify(FAILED)}),1000);p.on("close",c=>process.stdout.write(JSON.stringify({c,out})));`],
    { encoding: "utf8" },
  );
  const got = JSON.parse(child.stdout);
  assert.equal(got.c, 5, child.stderr);
  assert.match(got.out, /^failed: agent b1 ended on an API error \(server_error, HTTP 500\)/);
  // A prompt too long (HTTP 400, invalid_request): an API error no resume cures, exit 6 with its kind.
  writeFileSync(agentRecord(top), FAILED.replace('"error":"server_error"', '"error":"invalid_request"').replace('"apiErrorStatus":500', '"apiErrorStatus":400'));
  r = run(top, "1", "2", "wt", "--agent", "b1", "--session", transcript);
  assert.equal(r.code, 6, r.stderr);
  assert.match(r.stdout, /^failed: agent b1 ended on an API error \(invalid_request, HTTP 400\) that is no host fault: no resume cures it, so a fresh start or the report; the newest is wt, /);
  // An agent at work: the wait ends as it would without --agent.
  session(top);
  r = run(top, "0.02", "1", "wt", "--agent", "b1", "--session", transcript);
  assert.equal(r.code, 3, r.stderr);
  assert.equal(r.stdout, "silent: nothing under the folders changed for 0.02 min; the newest is wt, changed 2026-01-01T00:00:00.000Z\n");
  // An id with no record (a typo, or an agent not yet started): the line says so.
  r = run(top, "0.02", "1", "wt", "--agent", "zz", "--session", transcript);
  assert.equal(r.code, 3, r.stderr);
  assert.match(r.stdout, /; no record of agent zz was found\n$/);
  // A subagent folder that cannot be listed: the line says the record was not read, never an agent at work.
  const sub = join(top, "cfg", "s1", "subagents");
  chmodSync(sub, 0o000);
  try {
    let blocked = true;
    try {
      readdirSync(sub);
      blocked = false;
    } catch {
      // Held back.
    }
    r = run(top, "0.02", "1", "wt", "--agent", "b1", "--session", transcript);
    assert.equal(r.code, 3, r.stderr);
    if (blocked) assert.match(r.stdout, /; the agent's record could not be read at \d+ checks\n$/);
    else assert.equal(process.getuid?.(), 0, "only root is not held back");
  } finally {
    chmodSync(sub, 0o755);
  }
});

test("watch cli: --agent takes an id of its own shape, --session only beside it; with no session to read it exits 1", () => {
  const top = tree(["wt/a.txt"]);
  for (const [args, said] of [
    [["1", "1", "wt", "--agent", "a/b"], /^--agent takes a subagent's id/m],
    [["1", "1", "wt", "--agent", ""], /^--agent takes a subagent's id/m],
    [["1", "1", "wt", "--session", "s1"], /^--session is read only with --agent$/m],
    [["1", "1", "wt", "--agent", "b1", "--session", "no good"], /^--session takes a session id/m],
  ]) {
    const r = run(top, .../** @type {string[]} */ (args));
    assert.equal(r.code, 2, `${args.join(" ")}: ${r.stdout}`);
    assert.match(r.stderr, /** @type {RegExp} */ (said), args.join(" "));
    assert.equal(r.stdout, "");
  }
  // A session path that names no transcript: exit 1 at the start, never the whole wait.
  const t0 = Date.now();
  const gone = run(top, "0.5", "1", "wt", "--agent", "b1", "--session", join(top, "none.jsonl"));
  assert.deepEqual([gone.code, gone.stdout], [1, ""], gone.stderr);
  assert.ok(Date.now() - t0 < 25_000, "at the start");
  assert.notEqual(gone.stderr, "");
  // A repository whose Claude Code folder holds no project folder: no session, exit 1 before any wait.
  spawnSync("git", ["init", "-q"], { cwd: top });
  mkdirSync(join(top, ".ennyn"));
  writeFileSync(join(top, ".ennyn", "config.json"), '{"language":"en"}\n');
  const res = spawnSync(process.execPath, [CLI, "watch", "1", "1", "wt", "--agent", "b1"], { cwd: top, encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: join(top, "nocfg") } });
  assert.equal(res.status, 1, res.stdout);
  assert.equal(res.stdout, "");
  assert.notEqual(res.stderr, "");
  // A session id its project folder does not hold: exit 1 at the start too.
  const cfg = join(top, "cfg2");
  const projects = join(cfg, "projects");
  mkdirSync(projects, { recursive: true });
  const name = realpathSync(top).normalize("NFC").replace(/[^a-zA-Z0-9]/g, "-");
  mkdirSync(join(projects, name));
  const t1 = Date.now();
  const byId = spawnSync(process.execPath, [CLI, "watch", "0.5", "1", "wt", "--agent", "b1", "--session", "nosuch"], { cwd: top, encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: cfg } });
  assert.deepEqual([byId.status, byId.stdout], [1, ""], byId.stderr);
  assert.ok(Date.now() - t1 < 25_000, "at the start");
  assert.match(byId.stderr, /nosuch/);
});
