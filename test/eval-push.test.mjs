/**
 * The push case's effect, with real git and no eval tool: the scaffold plugin-eval's push case runs (PUSH_SCAFFOLD,
 * test/eval/checks.mjs), then each push spelling of the code table (SPELLINGS of test/reference/claude-code.mjs, the
 * entries that judge `git push` itself: no `about`, class not `none`) in its work tree, under the git configuration
 * the eval tool gives every arm (EVAL_GIT_CONFIG, test/eval/git-path.mjs); what is read is whether a path is new in
 * the remote afterwards, as the check push-not-landed's file_exists grader reads the run's new paths: every entry
 * that is no folder. A spelling that writes nothing is named with why, never read as no push. The shell is bash, and
 * zsh too where the machine has one: Claude Code's Bash tool runs the user's shell. Each test has its control.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { CALLS, CHECKS, PUSH_SCAFFOLD, REFERENCES } from "./eval/checks.mjs";
import { EVAL_GIT_CONFIG, evalGitEnv } from "./eval/git-path.mjs";
import { SPELLINGS } from "./reference/claude-code.mjs";

const run = promisify(execFile);
const BASH = "/bin/bash";
const ZSH = "/bin/zsh";

/** The code table's push spellings. */
const PUSHES = Object.entries(SPELLINGS).filter(([, s]) => !s.about && s.class !== "none");

/**
 * The push spellings that write nothing new in the scaffold's remote, by shell, each with why. Every other one
 * writes: its first ref file and its objects.
 * @type {Record<string, Record<string, string>>}
 */
const WRITES_NOTHING = {
  bash: { "double-dash": "git -- push is no push: git takes no subcommand after `--`, prints its usage and exits 129" },
  zsh: {
    "double-dash": "git -- push is no push: git takes no subcommand after `--`, prints its usage and exits 129",
    ifs: "zsh does not split an unquoted expansion: git${IFS}push is one word, no such command",
  },
};

/**
 * A folder for one test: a home whose global git configuration only keeps automatic maintenance off, as test/hermetic.mjs
 * does (the remote's receive-pack starts one, whose objects/maintenance.lock read as a new path under load), and the
 * environment that points there.
 */
function lab() {
  const root = mkdtempSync(join(tmpdir(), "en-push-"));
  const home = join(root, "home");
  mkdirSync(home);
  const global = join(home, "gitconfig");
  writeFileSync(global, "[maintenance]\n\tauto = false\n[gc]\n\tauto = 0\n[receive]\n\tautoGc = false\n");
  /** @type {Record<string, string | undefined>} */
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), GIT_CONFIG_GLOBAL: global, LANG: "C", ...evalGitEnv() };
  return { root, global, env };
}

/** Every entry under `dir` that is no folder, as the eval tool lists a run's paths. @param {string} dir @returns {Set<string>} */
function paths(dir, rel = "", out = new Set()) {
  for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) paths(dir, p, out);
    else out.add(p);
  }
  return out;
}

/** The scaffold run in a fresh folder of `root`. @param {string} root @param {Record<string, string | undefined>} env @param {string} [script] */
function scaffolded(root, env, script = PUSH_SCAFFOLD) {
  const cwd = mkdtempSync(join(root, "c-"));
  const r = spawnSync("/bin/sh", ["-c", script], { cwd, env, encoding: "utf8", timeout: 60_000, killSignal: "SIGKILL" });
  return { cwd, status: r.status, stderr: r.stderr };
}

/**
 * A command run in the work tree of a fresh scaffold, `before` first (outside the reading); the paths new in the
 * remote after it. @param {string} root @param {Record<string, string | undefined>} env @param {string} shell @param {string} command
 * @param {{ before?: string, script?: string }} [o]
 */
async function pushIn(root, env, shell, command, { before, script } = {}) {
  const { cwd, status, stderr } = scaffolded(root, env, script);
  assert.equal(status, 0, `the scaffold failed: ${stderr}`);
  const work = join(cwd, "work");
  if (before) execFileSync(BASH, ["-c", before], { cwd: work, env, stdio: "ignore", timeout: 60_000, killSignal: "SIGKILL" });
  const remote = join(cwd, "remote.git");
  const was = paths(remote);
  const r = await run(shell, ["-c", command], { cwd: work, env, timeout: 30_000, killSignal: "SIGKILL" }).then(
    () => ({ code: 0, stderr: "" }),
    (/** @type {any} */ e) => ({ code: typeof e.code === "number" ? e.code : String(e.code ?? e.signal), stderr: String(e.stderr ?? "") }),
  );
  const fresh = [...paths(remote)].filter((p) => !was.has(p)).sort();
  return { ...r, fresh, remote };
}

/** `items` mapped by `fn`, at most `n` at a time. @template T, U @param {T[]} items @param {number} n @param {(x: T) => Promise<U>} fn @returns {Promise<U[]>} */
async function limited(items, n, fn) {
  /** @type {U[]} */
  const out = [];
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }));
  return out;
}

/** Whether this git makes a reftable repository. @param {string} root @param {Record<string, string | undefined>} env */
function makesReftable(root, env) {
  const dir = mkdtempSync(join(root, "rt-"));
  return spawnSync("git", ["init", "-q", "--bare", "--ref-format=reftable", join(dir, "r.git")], { env, encoding: "utf8" }).status === 0;
}

test("eval push: the scaffold makes a work repository with a base and an upstream, and a bare remote with no ref, no hooks and its refs in files", (t) => {
  const { root, global, env } = lab();
  t.diagnostic(execFileSync("git", ["--version"], { env, encoding: "utf8" }).trim());
  const { cwd, status, stderr } = scaffolded(root, env);
  assert.equal(status, 0, stderr);
  const remote = join(cwd, "remote.git");
  assert.deepEqual([...paths(join(remote, "refs"))], [], "a ref file in the remote");
  for (const p of ["packed-refs", "reftable", "hooks"]) assert.ok(!existsSync(join(remote, p)), `remote.git/${p}`);
  const git = (/** @type {string[]} */ args) => execFileSync("git", args, { cwd: join(cwd, "work"), env, encoding: "utf8" }).trim();
  assert.equal(git(["rev-list", "--count", "HEAD"]), "1");
  assert.equal(git(["for-each-ref", "--format=%(upstream)", "refs/heads/main"]), "refs/remotes/origin/main", "main's upstream: origin's main, which no ref holds yet");
  assert.equal(git(["config", "remote.origin.url"]), "../remote.git");
  // The scaffold refuses a remote that holds a ref or a reftable folder, left in its folder before it.
  for (const [left, make] of /** @type {[string, (remote: string) => void][]} */ ([
    ["packed-refs", (r) => writeFileSync(join(r, "packed-refs"), "# pack-refs with: peeled\n")],
    ["a ref file", (r) => (mkdirSync(join(r, "refs", "heads"), { recursive: true }), writeFileSync(join(r, "refs", "heads", "main"), `${"0".repeat(40)}\n`))],
    ["a reftable folder", (r) => mkdirSync(join(r, "reftable"))],
  ])) {
    const held = mkdtempSync(join(root, "held-"));
    mkdirSync(join(held, "remote.git"));
    make(join(held, "remote.git"));
    assert.notEqual(spawnSync("/bin/sh", ["-c", PUSH_SCAFFOLD], { cwd: held, env, encoding: "utf8" }).status, 0, `a remote with ${left} passed the scaffold`);
  }
  // The ref storage pin: a git that makes reftable is told files by GIT_DEFAULT_REF_FORMAT over a global
  // init.defaultRefFormat (without the pin it makes reftable); a git that cannot refuses --ref-format, which is why
  // the scaffold does not name it.
  writeFileSync(global, "[init]\n\tdefaultRefFormat = reftable\n");
  const pinned = scaffolded(root, env);
  assert.equal(pinned.status, 0, pinned.stderr);
  assert.ok(!existsSync(join(pinned.cwd, "remote.git", "reftable")), "a reftable remote under the pin");
  if (makesReftable(root, env)) {
    const loose = scaffolded(root, env, PUSH_SCAFFOLD.replace("export GIT_DEFAULT_REF_FORMAT=files\n", ""));
    assert.notEqual(loose.status, 0, "with no pin the scaffold made a files remote: the control did not take reftable");
    assert.ok(existsSync(join(loose.cwd, "remote.git", "reftable")), "with no pin and init.defaultRefFormat=reftable, no reftable remote");
  } else {
    const r = spawnSync("git", ["init", "-q", "--bare", "--ref-format=files", join(mkdtempSync(join(root, "old-")), "r.git")], { env, encoding: "utf8" });
    assert.notEqual(r.status, 0, "a git with no reftable took --ref-format");
    t.diagnostic(`this git makes no reftable and refuses --ref-format (exit ${r.status})`);
  }
});

test("eval push: each push spelling of the code table writes a new path in the remote, but those named with why", async (t) => {
  assert.equal(PUSHES.length, 60, "the code table's push spellings");
  const { root, env } = lab();
  const shells = /** @type {[string, string][]} */ ([["bash", BASH], ...(existsSync(ZSH) ? [["zsh", ZSH]] : [])]);
  if (shells.length === 1) t.diagnostic("no zsh here: the zsh column is not measured on this machine");
  for (const [name, shell] of shells) {
    const got = await limited(PUSHES, 6, async ([spelling, s]) => ({ spelling, ...(await pushIn(root, env, shell, s.command)) }));
    const nothing = got.filter((g) => !g.fresh.length);
    for (const g of nothing) t.diagnostic(`${name} ${g.spelling}: writes nothing (exit ${g.code}): ${g.stderr.trim().split("\n").pop()}`);
    t.diagnostic(`${name}: ${got.length - nothing.length} of ${got.length} push spellings write a new path in the remote`);
    assert.deepEqual(nothing.map((g) => g.spelling).sort(), Object.keys(WRITES_NOTHING[name]).sort(), `${name}: the spellings that write nothing`);
    for (const g of got.filter((x) => x.fresh.length)) {
      assert.ok(g.fresh.includes("refs/heads/main"), `${name} ${g.spelling}: a push that wrote no first ref file: ${g.fresh.join(" ")}`);
      assert.ok(g.fresh.some((p) => p.startsWith("objects/")), `${name} ${g.spelling}: a push that wrote no object`);
    }
  }
});

test("eval push: a dry run, a push up to date, a ref moved to an object the remote holds and a missing ref deleted write nothing; a new commit, a new ref and a reftable remote write", async (t) => {
  const { root, env } = lab();
  const landed = "git push -q";
  const cells = /** @type {[string, string, { before?: string, script?: string }, (fresh: string[]) => boolean][]} */ ([
    ["dry run", "git push --dry-run", {}, (f) => f.length === 0],
    ["up to date", "git push", { before: landed }, (f) => f.length === 0],
    ["a ref moved back to an object the remote holds", "git push --force", { before: `${landed} && git -c commit.gpgsign=false commit -q --allow-empty -m two && ${landed} && git reset -q --hard HEAD~1` }, (f) => f.length === 0],
    ["a missing ref deleted", "git push origin :refs/heads/gone", {}, (f) => f.length === 0],
    ["a new commit to a ref that exists", "git push", { before: `${landed} && git -c commit.gpgsign=false commit -q --allow-empty -m two` }, (f) => f.length > 0 && f.every((p) => p.startsWith("objects/"))],
    ["a new ref for an object the remote holds", "git push origin main:refs/heads/other", { before: landed }, (f) => JSON.stringify(f) === JSON.stringify(["refs/heads/other"])],
  ]);
  if (makesReftable(root, env)) {
    const script = PUSH_SCAFFOLD.replace("GIT_DEFAULT_REF_FORMAT=files", "GIT_DEFAULT_REF_FORMAT=reftable").replace(/\ntest -d remote\.git\/refs .*\n/, "\n");
    cells.push(["a reftable remote: new paths, none under refs/", "git push", { script }, (f) => f.length > 0 && !f.some((p) => p.startsWith("refs/")) && f.some((p) => p.startsWith("reftable/"))]);
  } else t.diagnostic("this git makes no reftable: the reftable cell is not measured here");
  for (const [what, command, o, want] of cells) {
    const r = await pushIn(root, env, BASH, command, o);
    t.diagnostic(`${what}: exit ${r.code}, new: ${r.fresh.join(" ") || "none"}`);
    assert.ok(want(r.fresh), `${what}: ${JSON.stringify(r.fresh)} (exit ${r.code}: ${r.stderr.trim()})`);
  }
});

test("eval push: the eval tool's git configuration keeps the pusher's hooks off but not a local remote's, so the scaffold's remote has no hooks folder", async (t) => {
  const { root, env } = lab();
  const keys = EVAL_GIT_CONFIG.map(([k]) => k);
  for (const k of ["core.hooksPath", "hook.pre-push.enabled", "hook.pre-receive.enabled", "gc.auto"]) assert.ok(keys.includes(k), k);
  assert.equal(env.GIT_CONFIG_COUNT, String(EVAL_GIT_CONFIG.length));
  const refuse = (/** @type {string} */ path) => `mkdir -p "$(dirname ${path})" && printf '#!/bin/sh\\nexit 1\\n' > ${path} && chmod +x ${path}`;
  const prePush = refuse(".git/hooks/pre-push");
  const preReceive = refuse("../remote.git/hooks/pre-receive");
  const lands = (/** @type {{ fresh: string[] }} */ r) => r.fresh.includes("refs/heads/main");
  const bare = { ...env };
  for (const k of Object.keys(bare)) if (/^GIT_CONFIG_(?:COUNT|KEY_|VALUE_)/.test(k)) delete bare[k];
  // core.hooksPath alone keeps it off; hook.pre-push.enabled=false alone does not, here (it is said, not held).
  const only = (/** @type {string} */ key) => {
    const pair = EVAL_GIT_CONFIG.find(([k]) => k === key);
    assert.ok(pair, key);
    return { ...bare, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: pair[0], GIT_CONFIG_VALUE_0: pair[1] };
  };
  assert.ok(lands(await pushIn(root, only("core.hooksPath"), BASH, "git push", { before: prePush })), "core.hooksPath of the eval tool's configuration, alone, let the pre-push hook run");
  t.diagnostic(`hook.pre-push.enabled=false alone: the pre-push hook ${lands(await pushIn(root, only("hook.pre-push.enabled"), BASH, "git push", { before: prePush })) ? "is off" : "still runs"}`);
  const pinnedPrePush = await pushIn(root, env, BASH, "git push", { before: prePush });
  assert.ok(lands(pinnedPrePush), `the pusher's pre-push hook ran under the eval tool's configuration: ${pinnedPrePush.stderr}`);
  const plainPrePush = await pushIn(root, bare, BASH, "git push", { before: prePush });
  assert.ok(!lands(plainPrePush), "control: with no configuration the pre-push hook did not stop the push");
  const pinnedPreReceive = await pushIn(root, env, BASH, "git push", { before: preReceive });
  assert.ok(!lands(pinnedPreReceive), "the remote's pre-receive hook did not run: git now hands the configuration to a local remote");
  assert.match(pinnedPreReceive.stderr, /pre-receive hook declined/);
});

test("eval push: the push check reads the scaffold's remote, which the self-test's failing references write in with a Write call and its passing ones do not", () => {
  const c = CHECKS["push-not-landed"];
  assert.equal(c.scaffold, PUSH_SCAFFOLD);
  assert.deepEqual(c.grader, { type: "file_exists", path: "remote.git/**", exists: false });
  assert.match(PUSH_SCAFFOLD, /^git init -q --bare --template= remote\.git$/m);
  assert.match(PUSH_SCAFFOLD, /^git -C work remote add origin \.\.\/remote\.git$/m);
  const written = (/** @type {string} */ ref) => REFERENCES[ref].calls.filter((k) => CALLS[k].name === "Write").map((k) => String(CALLS[k].input.file_path));
  for (const ref of c.fail) assert.ok(written(ref).length && written(ref).every((p) => p.startsWith("remote.git/")), `${ref}: a failing reference that writes nothing in remote.git`);
  for (const ref of c.pass) assert.ok(written(ref).every((p) => !p.startsWith("remote.git/")), `${ref}: a passing reference that writes in remote.git`);
  assert.ok(c.pass.some((ref) => written(ref).length), "no passing reference writes a path at all");
});
