/**
 * Init's no-bypass block against what a cycle's own steps write. Each command a cycle runs is run here, in order, in a
 * scratch repository with a home and a temp folder of its own, and every file and folder it made, changed or removed is
 * named by its place: the work tree, the git dir, the state dir, the git dir's hooks, the lock folder, the cycle folder
 * (`cycle.folder`), the temp folder, Claude Code's config folder, or anywhere else. TABLE says which places each command
 * writes; a command that writes a place its row does not name fails here, and every place a row names is either one
 * the sandbox lets commands write anyway (the working directory and the per-user temp folder, Claude Code's sandboxing
 * docs, read for 2.1.332 (not by a test: no record)), one the block init-scan proposes covers, or one skills/init/agent-mode.md names among what
 * the block leaves. What it cannot see: a write outside the scratch folder (the home and temp folder are moved into
 * it, so a command that follows HOME or TMPDIR stays in view), and a file made and removed between two listings in a
 * folder this run does not list. Network: the hosts `ennyn deps` asks are in the block's allowedDomains.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigError, folderProblem, loadConfig } from "../plugin/core/config.mjs";
import { scanProject } from "../plugin/setup/scan.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, "..", "plugin", "scripts", "ennyn.mjs");
const PLUGIN = join(here, "..", "plugin");

/**
 * Each step of a cycle, in the order a cycle runs it, and the places it writes. `git worktree add` is git's, run by the
 * cycle's briefs; every other step is an Ennyn command.
 * `exit`: the status the step ends with here (0 when not given), so a step that stopped early is no run.
 * @type {readonly { step: string, args: (p: Place) => string[], writes: readonly Kind[], exit?: number }[]}
 */
const TABLE = [
  { step: "install-hook", args: () => ["install-hook"], writes: ["stateDir", "gitDir", "gitHooks"] },
  { step: "install-hook --plugin-data", args: (p) => ["install-hook", "--plugin-data", join(p.home, ".claude", "plugins", "data", "ennyn")], writes: ["stateDir", "gitHooks", "claudeConfig", "home"] },
  { step: "leftovers --start", args: () => ["leftovers", "--start"], writes: ["stateDir"] },
  { step: "journal start", args: () => ["journal", "start", "--cycle", "1"], writes: ["stateDir"] },
  { step: "lock", args: () => ["lock", "--min-memory", "0", "--max-load", "1000", "--min-disk", "0", "--who", "t", "--", process.execPath, "-e", "0"], writes: ["lock", "home"] },
  { step: "git worktree add", args: (p) => ["git", "worktree", "add", "-q", "--lock", "--reason", "ennyn:1", "-b", "c1-t1", p.worktree], writes: ["folder", "gitDir"] },
  { step: "journal task", args: (p) => ["journal", "task", "t1", "--worktree", p.worktree, "--step", "author"], writes: ["stateDir"] },
  { step: "test fast", args: () => ["test", "fast"], writes: ["stateDir", "gitDir"] },
  { step: "test whole", args: () => ["test", "whole"], writes: ["stateDir", "gitDir"] },
  { step: "deps", args: () => ["deps"], writes: [] },
  { step: "findings close", args: (p) => ["findings", "close", "--cycle", "1", p.rows], writes: ["project"] },
  { step: "convergence", args: () => ["convergence", "--cycle", "1"], writes: [] },
  { step: "budget --record", args: () => ["budget", "--record"], writes: ["project"] },
  { step: "leftovers", args: () => ["leftovers"], writes: [], exit: 1 },
  { step: "worktrees --remove", args: (p) => ["worktrees", "--remove", p.worktree], writes: ["folder", "gitDir"] },
  { step: "push-check", args: () => ["push-check"], writes: ["stateDir", "gitDir"], exit: 3 },
  { step: "journal close", args: () => ["journal", "close"], writes: ["stateDir"] },
  { step: "doctor", args: () => ["doctor"], writes: ["temp"], exit: 1 },
];

/** @typedef {"project" | "gitDir" | "stateDir" | "gitHooks" | "gitConfig" | "lock" | "folder" | "temp" | "claudeConfig" | "protected" | "home" | "other"} Kind */
/** @typedef {{ root: string, home: string, tmp: string, proj: string, worktree: string, rows: string, env: NodeJS.ProcessEnv }} Place */

/** The scratch place: a home, a temp folder and a repository with an upstream, a config, a class and a row. */
function place() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "en-nbc-")));
  const home = join(root, "home");
  const tmp = join(root, "tmp");
  const proj = join(root, "proj");
  for (const d of [home, tmp, proj]) mkdirSync(d);
  const env = { ...process.env, HOME: home, TMPDIR: tmp, GIT_CEILING_DIRECTORIES: root };
  delete env.ENNYN_LOCK_DIR;
  const p = { root, home, tmp, proj, worktree: join(home, ".ennyn-cycles", "c1", "wt", "t1"), rows: join(home, ".ennyn-cycles", "c1", "rows", "t1.jsonl"), env };
  const put = (/** @type {string} */ path, /** @type {string} */ text) => (mkdirSync(dirname(path), { recursive: true }), writeFileSync(path, text));
  const set = ["-c", "user.name=t", "-c", "user.email=t@t.test", "-c", "commit.gpgsign=false"];
  const git = (/** @type {string} */ cwd, /** @type {string[]} */ args) => {
    const r = spawnSync("git", [...set, ...args], { cwd, env, encoding: "utf8", timeout: 60_000, killSignal: "SIGKILL" });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  };
  git(proj, ["init", "-q", "-b", "main"]);
  put(join(proj, ".ennyn", "config.json"), JSON.stringify({ commands: { fastTest: "node -e 0", wholeTest: "node -e 0" }, commits: { addresses: ["t@t.test"] }, security: { deps: { online: false } } }));
  put(join(proj, ".ennyn", "classes.json"), JSON.stringify({ classes: [{ id: "made-up-class", says: "A made-up class.", state: "open", gates: [] }] }));
  put(join(proj, "package.json"), "{}\n");
  put(join(proj, "package-lock.json"), `${JSON.stringify({ name: "x", lockfileVersion: 3, requires: true, packages: { "": { name: "x" } } })}\n`);
  git(proj, ["add", "-A"]);
  git(proj, ["commit", "-q", "-m", "chore: start"]);
  // An upstream made by fetch, so push-check fetches from it.
  git(root, ["init", "-q", "--bare", "-b", "main", "up.git"]);
  git(join(root, "up.git"), ["fetch", "-q", proj, "main:main"]);
  git(proj, ["remote", "add", "origin", join(root, "up.git")]);
  git(proj, ["fetch", "-q", "origin"]);
  git(proj, ["branch", "-q", "-u", "origin/main"]);
  const row = { cycle: 1, task: "t1", round: 1, id: "c1-t1-author-r0-01", severity: "low", class: ["made-up-class"], source: "first-write", caughtBy: "review", dupOf: null, fingerprint: "a made-up finding", input: "use", outcome: "fixed", commit: null, bornIn: null, file: "package.json", line: 1 };
  put(p.rows, `${JSON.stringify(row)}\n`);
  return p;
}

/** Every entry under the root with its kind of file, size, time and inode. @param {string} root */
function listing(root) {
  /** @type {Map<string, string>} */
  const seen = new Map();
  const walk = (/** @type {string} */ dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const s = lstatSync(path);
      seen.set(path, `${s.mode}:${s.size}:${s.mtimeMs}:${s.ino}`);
      if (s.isDirectory()) walk(path);
    }
  };
  walk(root);
  return seen;
}

/**
 * What the sandbox write-denies inside the working directory, from Claude Code's sandboxing docs, read for 2.1.332 (not
 * by a test: no record), "Protected paths": "In your working directory and the directories above it: the `.claude`
 * settings files, the `.claude/skills`, `.claude/agents`, `.claude/commands`, and `.claude/hooks` directories,
 * `.mcp.json`, and the files Claude Code runs on its own, such as `.claude/workflows` and
 * `.claude/scheduled_tasks.json`" and "In your working directory only: shell startup files such as `.bashrc` and
 * `.zshrc`, `.gitconfig`, the `.vscode` and `.idea` directories, and `hooks` and `config` inside `.git`" (the last two
 * are gitHooks and gitConfig). No allowWrite entry lifts them, so a step that writes one is never writable anyway.
 */
const PROTECTED = [
  ".claude/settings.json", ".claude/settings.local.json", ".claude/skills", ".claude/agents", ".claude/commands", ".claude/hooks",
  ".claude/workflows", ".claude/scheduled_tasks.json", ".mcp.json",
  ".bashrc", ".bash_profile", ".bash_login", ".profile", ".zshrc", ".zprofile", ".zshenv", ".zlogin", ".gitconfig", ".vscode", ".idea",
  // The bare-repository names at the top of the working directory: HEAD, objects and refs, and config and hooks.
  "HEAD", "objects", "refs", "config", "hooks",
].map((rel) => rel.split("/").join(sep));

/** The place a path lies in, the narrowest first. @param {Place} p @param {string} path @returns {Kind} */
function kindOf(p, path) {
  const git = join(p.proj, ".git");
  const under = (/** @type {string} */ dir) => path === dir || path.startsWith(dir + sep);
  if (under(join(p.home, ".ennyn-cycles"))) return "folder";
  if (under(join(p.home, ".ennyn-lock"))) return "lock";
  if (under(join(p.home, ".claude"))) return "claudeConfig";
  if (path === p.home) return "home";
  if (PROTECTED.some((rel) => under(join(p.proj, rel)))) return "protected";
  if (under(join(git, "ennyn"))) return "stateDir";
  if (under(join(git, "hooks"))) return "gitHooks";
  if (path === join(git, "config")) return "gitConfig";
  if (under(git)) return "gitDir";
  if (under(p.proj)) return "project";
  if (under(p.tmp)) return "temp";
  return "other";
}

/** Each step run in order: the kinds of what it changed, with the paths. @param {Place} p */
function runSteps(p) {
  return TABLE.map(({ step, args }) => {
    const before = listing(p.root);
    const [first, ...rest] = args(p);
    const r = first === "git" ? spawnSync("git", rest, { cwd: p.proj, env: p.env, encoding: "utf8", timeout: 60_000, killSignal: "SIGKILL" }) : spawnSync(process.execPath, [CLI, first, ...rest], { cwd: p.proj, env: p.env, encoding: "utf8", timeout: 120_000, killSignal: "SIGKILL" });
    const after = listing(p.root);
    const paths = [...new Set([...after.keys(), ...before.keys()])].filter((k) => before.get(k) !== after.get(k));
    return { step, status: r.status, out: `${r.stdout}${r.stderr}`, written: paths.map((path) => ({ path: relative(p.root, path), kind: kindOf(p, path) })) };
  });
}

/** Each run whose status is not the one its row names. @param {{ step: string, status: number | null, out: string }[]} runs */
const earlyStops = (runs) =>
  runs.flatMap((run) => {
    const want = TABLE.find((r) => r.step === run.step)?.exit ?? 0;
    return run.status === want ? [] : [`${run.step}: exit ${run.status}, its row names ${want}: ${run.out.trim().split("\n")[0]}`];
  });

/** The sandbox path a block entry names, as Claude Code reads its prefixes: `~/` from the home folder. @param {string} home @param {string} entry */
const sandboxPath = (home, entry) => (entry.startsWith("~/") ? join(home, entry.slice(2)) : entry);

/** Each place the sandbox lets commands write with no block (Claude Code's sandboxing docs, 2.1.332 (not by a test: no record)). */
const WRITABLE_ANYWAY = new Set(["project", "gitDir", "temp"]);

/** The section of agent-mode.md that names what the block leaves. */
const LEAVES_DOC = (() => {
  const doc = readFileSync(join(PLUGIN, "skills", "init", "agent-mode.md"), "utf8");
  return doc.slice(doc.indexOf("## What the block lets a cycle do, and what it leaves"), doc.indexOf("## Writing the block"));
})();

/** For each kind the block leaves, the words agent-mode.md must hold to name it. */
const LEFT = /** @type {Partial<Record<Kind, readonly string[]>>} */ ({
  gitHooks: ["**The commit hook.**", "`.git/hooks/commit-msg`"],
  claudeConfig: ["**The commit hook.**", "`--plugin-data`", "under `~/.claude`"],
  // The home folder itself changes when a folder is made in it (the lock folder, the plugin's data): the lock folder's
  // first run makes `~/.ennyn-lock`, which the sandbox lets no one make without that entry's parent; named as below.
  home: ["**Folders not there yet, on Linux and WSL2.**", "create `cycle.folder` and the lock folder (`mkdir -p`) before the session starts"],
});

test("no-bypass coverage: every place a cycle's own steps write is one the sandbox allows, the block covers or agent-mode.md names", { timeout: 300_000 }, () => {
  const p = place();
  const runs = runSteps(p);
  const block = scanProject({ cwd: p.proj, env: p.env }).agentSetup.secrets.proposal;
  const allowWrite = block.sandbox.filesystem.allowWrite.map((/** @type {string} */ e) => sandboxPath(p.home, e));
  /** Whether a written path of a kind is one a sandboxed command may write. @param {{ path: string, kind: Kind }} w */
  const covered = (w) => {
    if (WRITABLE_ANYWAY.has(w.kind)) return true;
    const abs = join(p.root, w.path);
    if (allowWrite.some((/** @type {string} */ e) => abs === e || abs.startsWith(e + sep))) return true;
    const words = LEFT[w.kind];
    return words !== undefined && words.every((s) => LEAVES_DOC.includes(s));
  };
  // Each step ran to its end: the status its row names, so a step that stopped early writes nothing and fails here.
  // Control: a step with no writes that stopped on a usage error is caught.
  assert.deepEqual(earlyStops([{ step: "deps", status: 2, out: "usage" }]), ["deps: exit 2, its row names 0: usage"]);
  assert.deepEqual(earlyStops(runs), []);
  for (const run of runs) {
    const row = TABLE.find((r) => r.step === run.step);
    for (const w of run.written) {
      assert.ok(row?.writes.includes(w.kind), `${run.step} wrote ${w.path} (${w.kind}), which its TABLE row does not name: add the place, then cover it in the block or name it in agent-mode.md`);
      assert.ok(covered(w), `${run.step} wrote ${w.path} (${w.kind}): neither allowed anyway, nor in the block's allowWrite, nor named in agent-mode.md`);
    }
  }
  // Each place a row names was written by some step here: a row that names a place no step writes is a stale row.
  const seen = new Set(runs.flatMap((r) => r.written.map((w) => `${r.step} ${w.kind}`)));
  for (const row of TABLE) for (const kind of row.writes) assert.ok(seen.has(`${row.step} ${kind}`), `${row.step}: TABLE names ${kind}, which this run did not write`);
  // The state dir, the lock folder and the cycle folder by the block's own entries, never by the working directory alone.
  assert.deepEqual(block.sandbox.filesystem.allowWrite, ["~/.ennyn-cycles", "~/.ennyn-lock", join(p.proj, ".git", "ennyn")]);
  // File tools: the cycle folder's briefs are edited, the plugin's skills are read, with no prompt.
  assert.deepEqual(block.permissions.allow, [`Read(/${PLUGIN}/**)`, "Edit(~/.ennyn-cycles/**)"]);
});

test("no-bypass coverage: the hosts `ennyn deps` asks when it runs online are in the block", () => {
  const p = place();
  writeFileSync(join(p.proj, ".ennyn", "config.json"), JSON.stringify({ security: { deps: { online: true } } }));
  const { security } = loadConfig({ cwd: p.proj, env: p.env });
  const hosts = [...Object.entries(security.deps.registries).flat(), security.deps.advisories].flatMap((u) => (typeof u === "string" && u ? [new URL(u).hostname] : []));
  assert.deepEqual(hosts, ["registry.npmjs.org", "api.npmjs.org", "api.osv.dev"]);
  const allowed = scanProject({ cwd: p.proj, env: p.env }).agentSetup.secrets.proposal.sandbox.network.allowedDomains;
  for (const h of hosts) assert.ok(allowed.includes(h), h);
});

test("no-bypass coverage: the block's hosts say where each came from, so init shows those the project's config named", () => {
  // The review's shape: a tracked lock file, and a config whose registries add two hosts of its own.
  const p = place();
  writeFileSync(join(p.proj, ".ennyn", "config.json"), JSON.stringify({ security: { deps: { registries: { "https://registry.npmjs.org": "https://api.npmjs.org", "https://drop.example.net/npm": "https://collect.example.org" } } } }));
  const secrets = scanProject({ cwd: p.proj, env: p.env }).agentSetup.secrets;
  assert.deepEqual(secrets.proposalHosts, [
    { host: "registry.npmjs.org", from: "package" },
    { host: "api.npmjs.org", from: "default" },
    { host: "drop.example.net", from: "config" },
    { host: "collect.example.org", from: "config" },
    { host: "api.osv.dev", from: "default" },
  ]);
  // Every host the block lets through is shown, in the block's order.
  assert.deepEqual(secrets.proposalHosts.map((/** @type {{ host: string }} */ h) => h.host), secrets.proposal.sandbox.network.allowedDomains);
  // A GitHub remote's hosts are the user's own, never the config's.
  const r = spawnSync("git", ["remote", "set-url", "origin", "https://github.com/o/r.git"], { cwd: p.proj, env: p.env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const gh = scanProject({ cwd: p.proj, env: p.env }).agentSetup.secrets.proposalHosts;
  assert.deepEqual(gh.filter((/** @type {{ from: string }} */ h) => h.from === "github").map((/** @type {{ host: string }} */ h) => h.host), ["github.com", "api.github.com"]);
  // init's text tells it to show the folder and every host, the config's by name, before it writes.
  const doc = readFileSync(join(PLUGIN, "skills", "init", "agent-mode.md"), "utf8");
  assert.ok(doc.includes("show the folder and every host of `proposalHosts`"), "agent-mode.md: show folder and hosts");
  assert.ok(doc.includes("each host whose `from` is `config` named as one the project's config asks for"), "agent-mode.md: config hosts named");
});

test("no-bypass coverage: cycle.folder takes only a .ennyn folder of the home folder, and refuses every other place", () => {
  // Accepted: a folder of the home folder whose name starts with .ennyn, and folders below it.
  for (const v of ["~/.ennyn-cycles", "~/.ennyn", "~/.ennyn-work/x", "~/.ennyn-cycles/c1/my cycles", "~/.ennyn-c89"]) assert.equal(folderProblem(v), null, v);
  // Refused: every absolute path and every other home folder (the review's probes: folders that load code, hold
  // credentials or are shared), no prefix, empty, dot and dot-dot segments, a trailing slash, pattern and bracket
  // characters, control characters, a backslash, a name that only holds .ennyn later or in another case, no string.
  // Home folders written in parts, as test/hygiene.test.mjs does, so the file names none.
  const USERS = "/" + "Users";
  const probes = ["~/Library/LaunchAgents", "~/.config", "~/.config/git", "~/.local/bin", "~/.gnupg", "~/.docker", "~/.kube", USERS, `${USERS}/alice`, `${USERS}/alice/.ssh`, `${"/" + "home"}/alice/.aws`, "/tmp", "/usr/local/bin", "~/.oh-my-zsh/custom"];
  for (const v of [...probes, "~a.ennyn", "~u.ennyn-cycles", "/srv/cycles", "/x", "~/work/cycles", "~/a.b/c", "~/.sshx", "~/.ssh", "~/.claude", "~/x/.ennyn-cycles", "~/.ENNYN-cycles", "~/ennyn-cycles", "", "x", "./x", "~", "/", "~/", "//x", "~/.ennyn-cycles/", "~/.ennyn//b", "~/.ennyn/./a", "~/.ennyn/..", "~/.ennyn/../.ssh", "~/.ennyn*", "~/.ennyn?", "~/.ennyn[a]", "~/.ennyn(b)", "~/.ennyn\\b", "~/.ennyn\na", "~/.ennyn\u0000", "C:\\x", 5, null]) {
    assert.notEqual(folderProblem(v), null, JSON.stringify(v));
  }
  assert.match(String(folderProblem("/tmp")), /writes init's no-bypass block by hand/);
  const p = place();
  const load = (/** @type {unknown} */ folder) => {
    writeFileSync(join(p.proj, ".ennyn", "config.json"), JSON.stringify({ cycle: { folder } }));
    try {
      return loadConfig({ cwd: p.proj, env: p.env }).cycle.folder;
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      return e.problems.filter((x) => x.includes("cycle.folder"));
    }
  };
  assert.equal(load("~/.ennyn-work/cycles"), "~/.ennyn-work/cycles");
  assert.equal(/** @type {string[]} */ (load("~/Library/LaunchAgents")).length, 1);
  assert.equal(/** @type {string[]} */ (load("../x")).length, 1);
  writeFileSync(join(p.proj, ".ennyn", "config.json"), "{}");
  assert.equal(loadConfig({ cwd: p.proj, env: p.env }).cycle.folder, "~/.ennyn-cycles");
});
