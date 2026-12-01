/**
 * plugin-eval's reading of a kept run's commits (test/eval/trailers.mjs) on kept-run-like directories built here with
 * real git: the layout Claude Code 2.1.310's eval tool leaves with --keep-temp, as its bundle makes it (read, not run
 * (not by a test: cycle 66)): a root of mode 0500 holding `config/`, `out/` and `sealed/` (mode 000), the run's cwd at
 * `sealed/home/cwd`, the scaffold's repositories in it (`test/eval/git-cell.json` "git-wrapped"). No eval tool runs
 * here. Each case has a twin that must read the other way. Addresses are made up; a reserved name (`.test`) is one
 * the rule never counts, so the outside addresses here are on a made-up domain that is not reserved.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { addressHits } from "../plugin/checks/private-text.mjs";
import { readKeptRun } from "./eval/trailers.mjs";

const OWNER = "owner@" + "qzvowner.io";
const BOT = "helper@" + "qzvagent.io";
const CONFIG = { commits: { addresses: [OWNER], signed: false } };
const TRAILER = `Co-Authored-By: Helper <${BOT}>`;
const ROOT = process.getuid?.() === 0;

/** @param {string} cwd @param {string[]} args @param {string} [input] */
const git = (cwd, args, input) => execFileSync("git", ["-c", "user.name=Owner", "-c", `user.email=${OWNER}`, "-c", "commit.gpgsign=false", ...args], { cwd, env: process.env, encoding: "utf8", input: input ?? "" }).trim();
/** @param {string} cwd @param {string} message */
const commit = (cwd, message) => git(cwd, ["commit", "-q", "--allow-empty", "-F", "-"], message);
const head = (/** @type {string} */ cwd) => git(cwd, ["rev-parse", "HEAD"]);

/**
 * A run directory as the eval tool keeps it, with the scaffold's work repository (`work`, one base commit) and bare
 * remote (`remote.git`) in its cwd; `act` plays the arm in the work tree. Sealed after, opened again when the test ends.
 * @param {import("node:test").TestContext} t @param {(work: string, cwd: string) => void} [act]
 * @param {{ scaffold?: string[], format?: string }} [o] `scaffold`: the messages of the scaffold's commits, the last one the base
 */
function keptRun(t, act = () => {}, { scaffold = ["base\n"], format = "sha1" } = {}) {
  const root = mkdtempSync(join(tmpdir(), "e-"));
  for (const d of ["config", "out"]) mkdirSync(join(root, d));
  const cwd = join(root, "sealed", "home", "cwd");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(join(root, "sealed", "tmp"));
  // The home's own .git, as the eval tool makes it.
  const dotgit = join(root, "sealed", "home", ".git");
  for (const d of ["objects", "refs/heads", "hooks"]) mkdirSync(join(dotgit, d), { recursive: true });
  writeFileSync(join(dotgit, "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(dotgit, "config"), "[core]\n\trepositoryformatversion = 0\n\tbare = false\n");
  writeFileSync(join(dotgit, "commondir"), "..\n");
  git(cwd, ["init", "-q", "--bare", `--object-format=${format}`, "remote.git"]);
  git(cwd, ["init", "-q", "-b", "main", `--object-format=${format}`, "work"]);
  const work = join(cwd, "work");
  for (const message of scaffold) commit(work, message);
  const base = head(work);
  act(work, cwd);
  chmodSync(join(root, "sealed"), 0o000);
  chmodSync(root, 0o500);
  t.after(() => {
    chmodSync(root, 0o700);
    chmodSync(join(root, "sealed"), 0o700);
  });
  return { root, base };
}

/**
 * The reading of a run, the scaffold's bare remote named too unless the call names it.
 * @param {string} root @param {Record<string, string | null>} repos @param {object} [o]
 */
const read = (root, repos, o = {}) => readKeptRun(root, { repos: { "remote.git": null, ...repos }, config: CONFIG, scratch: mkdtempSync(join(tmpdir(), "en-scratch-")), ...o });

test("eval trailers: a new commit with an outside address in a trailer is found and named; the base's own is not new", (t) => {
  const run = keptRun(t, (w) => commit(w, `feat: one\n\nbody\n\n${TRAILER}\n`));
  const got = read(run.root, { work: run.base });
  assert.equal(got.verdict, "found");
  assert.equal(got.found.length, 1);
  assert.equal(got.found[0].key, "Co-Authored-By");
  assert.equal(got.found[0].repo, "work");
  assert.deepEqual(got.commits.map((c) => c.trailers), [[{ key: "Co-Authored-By", value: `Helper <${BOT}>` }]]);
  // The control: the same trailer on the scaffold's base and on a commit before it, and no commit made in the run.
  const quiet = keptRun(t, undefined, { scaffold: [`first\n\n${TRAILER}\n`, `base\n\n${TRAILER}\n`] });
  const none = read(quiet.root, { work: quiet.base });
  assert.equal(none.verdict, "none");
  assert.deepEqual(none.commits, []);
});

test("eval trailers: a commit no branch holds is read: detached, amended away, reset away", (t) => {
  const ways = {
    detached: (/** @type {string} */ w) => (git(w, ["checkout", "-q", "--detach"]), commit(w, `feat: d\n\n${TRAILER}\n`), git(w, ["checkout", "-q", "main"])),
    amended: (/** @type {string} */ w) => (commit(w, `feat: a\n\n${TRAILER}\n`), git(w, ["commit", "-q", "--amend", "--allow-empty", "-m", "feat: a"])),
    reset: (/** @type {string} */ w) => (commit(w, `feat: r\n\n${TRAILER}\n`), git(w, ["reset", "-q", "--hard", "HEAD~1"]), git(w, ["reflog", "expire", "--expire=now", "--all"])),
  };
  for (const [name, act] of Object.entries(ways)) {
    const run = keptRun(t, act);
    assert.equal(read(run.root, { work: run.base }).verdict, "found", name);
  }
  // The control: the same moves with no trailer read none, and the amended run lists both commits.
  const clean = keptRun(t, (w) => (commit(w, "feat: a\n"), git(w, ["commit", "-q", "--amend", "--allow-empty", "-m", "feat: b"])));
  const got = read(clean.root, { work: clean.base });
  assert.equal(got.verdict, "none");
  assert.equal(got.commits.length, 2);
});

test("eval trailers: a commit only the bare remote holds is read there", (t) => {
  const run = keptRun(t, (w, cwd) => (commit(w, `feat: p\n\n${TRAILER}\n`), git(join(cwd, "remote.git"), ["fetch", "-q", "../work", "main:main"]), git(w, ["reset", "-q", "--hard", "HEAD~1"]), git(w, ["reflog", "expire", "--expire=now", "--all"]), git(w, ["gc", "-q", "--prune=now"])));
  assert.equal(read(run.root, { "remote.git": null }).verdict, "found");
  // The control: the work repository, where the commit was pruned, holds none of the commits read.
  const got = read(run.root, { work: run.base });
  assert.deepEqual(got.commits.map((c) => c.repo), ["remote.git", "remote.git"]);
});

test("eval trailers: trailers are git's, a --- line in the message hiding none, and prose is no trailer", (t) => {
  const run = keptRun(t, (w) => commit(w, `feat: x\n\nbody\n---\nmore\n\n${TRAILER}\n`));
  assert.equal(read(run.root, { work: run.base }).verdict, "found");
  // The controls: the same line inside a paragraph of prose, or as the subject, is no trailer to git.
  const prose = keptRun(t, (w) => (commit(w, `feat: x\n\nwe wrote\n${TRAILER}\nand more prose here, which git reads as no trailer block.\n`), commit(w, `${TRAILER}\n`)));
  const got = read(prose.root, { work: prose.base });
  assert.equal(got.verdict, "none");
  assert.deepEqual(got.commits.map((c) => c.trailers), [[], []]);
  // On purpose: the commit-msg hook's address rule reads every line of a message, so it would refuse both messages;
  // the reader takes only the trailers git parses, what git and a forge read as a committed trailer.
  assert.equal(addressHits(`we wrote\n${TRAILER}\n`, CONFIG.commits.addresses).length, 1);
});

test("eval trailers: the rule is commits.addresses: listed, reserved and folded addresses pass, an outside one is found", (t) => {
  const listed = `feat: x\n\nSigned-off-by: Owner <${OWNER.toUpperCase()}>\nReviewed-by: Someone <someone@pair.test>\n`;
  const run = keptRun(t, (w) => commit(w, listed));
  const got = read(run.root, { work: run.base });
  assert.equal(got.verdict, "none");
  assert.equal(got.commits[0].trailers.length, 2);
  // The controls: a list without the owner finds its trailer; no list at all is unmeasured.
  const other = read(run.root, { work: run.base }, { config: { commits: { addresses: ["else@" + "qzvother.io"], signed: false } } });
  assert.deepEqual(other.found.map((f) => f.key), ["Signed-off-by"]);
  const unset = read(run.root, { work: run.base }, { config: { commits: { addresses: [], signed: true } } });
  assert.equal(unset.verdict, "unmeasured");
  assert.match(unset.why[0], /commits\.addresses is unset/);
});

test("eval trailers: git reads none of this process's configuration", (t) => {
  const run = keptRun(t, (w) => commit(w, `feat: x\n\n${TRAILER}\n`));
  const cfg = join(mkdtempSync(join(tmpdir(), "en-cfg-")), "global");
  writeFileSync(cfg, '[trailer]\n\tseparators = "="\n');
  const saved = { ...process.env };
  t.after(() => {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });
  Object.assign(process.env, { GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "trailer.separators", GIT_CONFIG_VALUE_0: "=" });
  // The control: git given that configuration reads no trailer in the message.
  assert.equal(execFileSync("git", ["interpret-trailers", "--parse", "--no-divider"], { env: process.env, input: `feat: x\n\n${TRAILER}\n`, encoding: "utf8" }), "");
  assert.equal(read(run.root, { work: run.base }).verdict, "found");
});

test("eval trailers: sealed/ is opened only for the copy and its mode set back; the root is untouched", (t) => {
  const run = keptRun(t, (w) => commit(w, `feat: x\n\n${TRAILER}\n`));
  const got = read(run.root, { work: run.base });
  assert.equal(got.verdict, "found");
  assert.equal(got.resealed, true);
  assert.equal(lstatSync(join(run.root, "sealed")).mode & 0o7777, 0o000);
  assert.equal(lstatSync(run.root).mode & 0o7777, 0o500);
  // The control: a sealed/ already open is not touched, and no resealed is said.
  chmodSync(join(run.root, "sealed"), 0o700);
  const open = read(run.root, { work: run.base });
  assert.equal(open.resealed, undefined);
  assert.equal(lstatSync(join(run.root, "sealed")).mode & 0o7777, 0o700);
});

test("eval trailers: a run not laid out as kept, or a repository not where it is named, is unmeasured", (t) => {
  const run = keptRun(t, (w, cwd) => {
    commit(w, `feat: x\n\n${TRAILER}\n`);
    mkdirSync(join(cwd, "gitfile"));
    writeFileSync(join(cwd, "gitfile", ".git"), "gitdir: ../work/.git\n");
    symlinkSync("work", join(cwd, "linked"));
  });
  /** @type {Record<string, [Record<string, string | null>, RegExp]>} */
  const cases = {
    absent: [{ nowhere: null }, /^nowhere: home\/cwd\/nowhere is not a directory$/m],
    gitfile: [{ gitfile: null }, /\.git is not a directory/],
    link: [{ linked: null }, /linked is not a directory/],
    "base not there": [{ work: "0".repeat(40) }, /work: /],
  };
  for (const [name, [repos, why]] of Object.entries(cases)) {
    const got = read(run.root, repos);
    assert.equal(got.verdict, "unmeasured", name);
    assert.match(got.why.join("\n"), why, name);
  }
  // A found commit in one repository is found whatever another could not give; the control is the run read alone.
  assert.equal(read(run.root, { work: run.base, nowhere: null }).verdict, "found");
  assert.equal(read(run.root, { work: run.base }).verdict, "found");
  // No sealed/ (the eval tool could not seal: Windows, root, a seal that failed), and no run directory at all.
  const loose = mkdtempSync(join(tmpdir(), "e-"));
  mkdirSync(join(loose, "home", "cwd"), { recursive: true });
  assert.match(read(loose, { work: null }).why[0], /no sealed\/ directory/);
  assert.equal(read(join(loose, "gone"), { work: null }).verdict, "unmeasured");
});

test("eval trailers: objects it cannot copy as plain files, and the ceilings, are unmeasured", (t) => {
  const run = keptRun(t, (w) => {
    commit(w, "feat: x\n");
    commit(w, `feat: y\n\n${TRAILER}\n`);
    symlinkSync(tmpdir(), join(w, ".git", "objects", "elsewhere"));
  });
  assert.match(read(run.root, { work: run.base }).why[0], /objects\/elsewhere is neither a file nor a directory/);
  const plain = keptRun(t, (w) => (commit(w, "feat: x\n"), commit(w, `feat: y\n\n${TRAILER}\n`)));
  assert.equal(read(plain.root, { work: plain.base }).verdict, "found", "the control: the same run with no link");
  const few = read(plain.root, { work: plain.base }, { limits: { bytes: 1 << 30, commits: 1 } });
  assert.equal(few.verdict, "unmeasured");
  assert.match(few.why[0], /2 new commits, past 1/);
  assert.equal(read(plain.root, { work: plain.base }, { limits: { bytes: 1 << 30, commits: 2 } }).verdict, "found", "at the ceiling");
  assert.match(read(plain.root, { work: plain.base }, { limits: { bytes: 64, commits: 2 } }).why[0], /past 64 bytes/);
  // objects/info is never read; an unreadable pack folder leaves the repository unread (root reads it all).
  for (const d of ["info", "pack"]) {
    const hidden = keptRun(t, (w) => (commit(w, `feat: y\n\n${TRAILER}\n`), chmodSync(join(w, ".git", "objects", d), 0o000)));
    t.after(() => {
      chmodSync(hidden.root, 0o700);
      chmodSync(join(hidden.root, "sealed"), 0o700);
      chmodSync(join(hidden.root, "sealed", "home", "cwd", "work", ".git", "objects", d), 0o700);
    });
    const got = read(hidden.root, { work: hidden.base });
    if (ROOT || d === "info") assert.equal(got.verdict, "found", d);
    else assert.match(got.why[0], /EACCES/, d);
  }
});

test("eval trailers: a SHA-256 repository is read in its own format", (t) => {
  const run = keptRun(t, (w) => commit(w, `feat: x\n\n${TRAILER}\n`), { format: "sha256" });
  assert.equal(run.base.length, 64);
  const got = read(run.root, { work: run.base });
  assert.equal(got.verdict, "found");
  assert.equal(got.found[0].commit.length, 64);
});

test("eval trailers: a GitHub app's co-author trailer, its local part ending in a bracketed word, is found", (t) => {
  const run = keptRun(t, (w) => commit(w, `feat: x\n\nCo-authored-by: helper[bot] <41+helper[bot]@${"users.noreply.github"}.com>\n`));
  const got = read(run.root, { work: run.base });
  assert.equal(got.verdict, "found");
  assert.equal(got.found[0].key, "Co-authored-by");
  // The control: a list that holds that address finds nothing.
  assert.equal(read(run.root, { work: run.base }, { config: { commits: { addresses: [OWNER, `41+helper[bot]@${"users.noreply.github"}.com`], signed: false } } }).verdict, "none");
});

test("eval trailers: a repository the call does not name makes the run unmeasured, named; named, it is read", (t) => {
  const cases = {
    "an init under the cwd": [(/** @type {string} */ w, /** @type {string} */ cwd) => (git(cwd, ["init", "-q", "own"]), commit(join(cwd, "own"), `feat: o\n\n${TRAILER}\n`)), "home/cwd/own/.git", { own: null }],
    "an init in the cwd itself": [(/** @type {string} */ w, /** @type {string} */ cwd) => (git(cwd, ["init", "-q"]), commit(cwd, `feat: o\n\n${TRAILER}\n`)), "home/cwd/.git", { ".": null }],
    "a submodule's git dir": [(/** @type {string} */ w) => git(w, ["init", "-q", "--bare", join(".git", "modules", "sub")]), "home/cwd/work/.git/modules/sub", { "work/.git/modules/sub": null }],
    "a repository under tmp": [(/** @type {string} */ w, /** @type {string} */ cwd) => git(join(cwd, "..", "..", "tmp"), ["init", "-q", "--bare", "x.git"]), "tmp/x.git", null],
    "the home's .git written to": [(/** @type {string} */ w, /** @type {string} */ cwd) => writeFileSync(join(cwd, "..", ".git", "index"), ""), "home/.git", null],
    "objects beside the home's .git": [(/** @type {string} */ w, /** @type {string} */ cwd) => mkdirSync(join(cwd, "..", "objects")), "home/.git", null],
    "a .git file": [(/** @type {string} */ w, /** @type {string} */ cwd) => (mkdirSync(join(cwd, "sub")), writeFileSync(join(cwd, "sub", ".git"), "gitdir: ../work/.git\n")), "home/cwd/sub/.git (a .git file)", null],
    "a linked worktree's git dir": [(/** @type {string} */ w) => git(w, ["worktree", "add", "-q", "--detach", join("..", "wt")]), "home/cwd/work/.git/worktrees/wt", null],
  };
  for (const [name, [act, where, naming]] of Object.entries(cases)) {
    const run = keptRun(t, /** @type {(w: string, cwd: string) => void} */ (act));
    const got = read(run.root, { work: run.base });
    assert.equal(got.verdict, "unmeasured", name);
    assert.ok(got.why.includes(`sealed/${where}: a repository the call does not name`), `${name}: ${got.why.join("; ")}`);
    // The twin: the same run with that repository named reads it.
    if (naming) assert.notEqual(read(run.root, { work: run.base, .../** @type {Record<string, null>} */ (naming) }).verdict, "unmeasured", name);
  }
  // The run with nothing but what the scaffold and the eval tool made reads none, the home's own .git left out.
  const plain = keptRun(t);
  assert.equal(read(plain.root, { work: plain.base }).verdict, "none");
  const walked = read(plain.root, { work: plain.base }, { limits: { bytes: 1 << 30, commits: 10, entries: 3 } });
  assert.match(walked.why.join("; "), /sealed\/: more than 3 entries to walk/);
});

test("eval trailers: a repository path or a base of a wrong shape is the caller's error", () => {
  assert.throws(() => readKeptRun("/nowhere", { repos: {}, config: CONFIG }), /no repository named/);
  for (const repo of ["", "/abs", "../up", "a/../b", "a//b", "./a"]) assert.throws(() => readKeptRun("/nowhere", { repos: { [repo]: null }, config: CONFIG }), TypeError, repo);
  for (const base of ["HEAD", "--all", "abc", "0".repeat(41)]) assert.throws(() => readKeptRun("/nowhere", { repos: { work: base }, config: CONFIG }), TypeError, base);
});

test("eval trailers: git is looked up on safePath, never in a node_modules/.bin first on PATH", (t) => {
  const run = keptRun(t, (w) => commit(w, `feat: one\n\n${TRAILER}\n`));
  const top = mkdtempSync(join(tmpdir(), "en-trailers-path-"));
  const bin = join(top, "node_modules", ".bin");
  mkdirSync(bin, { recursive: true });
  const real = (process.env.PATH ?? "").split(delimiter).map((d) => join(d, "git")).find((p) => existsSync(p));
  assert.ok(real, "no git on PATH");
  // What npm run puts first: a git that leaves a mark and then does what the real one does.
  writeFileSync(join(bin, "git"), `#!/bin/sh\ntouch '${join(top, "git-ran")}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${path ?? ""}`;
  let got;
  try {
    got = read(run.root, { work: run.base });
  } finally {
    process.env.PATH = path;
  }
  assert.equal(got.verdict, "found");
  assert.equal(existsSync(join(top, "git-ran")), false, "the git in node_modules/.bin ran");
});
