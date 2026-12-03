/**
 * core/git.mjs worktreeList against the git on PATH: worktree paths of every shape, read with -z where git takes it and
 * in the form without it (what the floor git prints; `z: false` takes it on any git), give the same entries,
 * and a path holding a line feed, which the form without -z prints raw, is refused there, never read as two. Measured
 * before this file, in cycle 78's lab: git 2.34.1 refuses -z (exit 129), 2.39.5 and 2.56.0 take it, and the form
 * without it is the same text on all three (not by a test: cycle 78). The suite runs this file on each.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { worktreeList } from "../plugin/core/git.mjs";
import { worktreeEntries } from "../plugin/checks/test-runs.mjs";

const SET = ["user.name=t", "user.email=t@t.test", "commit.gpgsign=false", "advice.detachedHead=false", "gc.auto=0", "maintenance.auto=false"].flatMap((kv) => ["-c", kv]);

/** @param {string} cwd @param {string[]} args */
function g(cwd, args) {
  const r = spawnSync("git", [...SET, ...args], { cwd, encoding: "utf8", timeout: 60_000, killSignal: "SIGKILL" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Whether this git takes `worktree list --porcelain -z`. @param {string} cwd */
const takesZ = (cwd) => spawnSync("git", ["worktree", "list", "--porcelain", "-z"], { cwd, encoding: "utf8" }).status === 0;

/** A repository with one commit, in a new folder. */
function repo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "en-wtlist-")));
  const dir = join(root, "repo");
  mkdirSync(dir);
  g(dir, ["init", "-q", "-b", "main"]);
  writeFileSync(join(dir, "f"), "x");
  g(dir, ["add", "f"]);
  g(dir, ["commit", "-q", "-m", "c"]);
  return { root, dir, head: g(dir, ["rev-parse", "HEAD"]) };
}

/** @param {ReturnType<typeof worktreeList>} list */
function entries(list) {
  assert.ok(!("refused" in list), "refused" in list ? list.refused : "");
  return list.worktrees;
}

test("worktree list: every path shape reads the same with -z and without, with HEAD, branch and lock as git keeps them", (t) => {
  const { root, dir, head } = repo();
  const wts = join(root, "wts");
  mkdirSync(wts);
  const names = ["plain", "sp ace", "tab\tx", 'quo"te', "back\\slash", "ünï", "a]b [c]", "-dash"];
  /** @type {Record<string, { branch: string | null, locked?: string }>} */
  const want = { [dir]: { branch: "refs/heads/main" } };
  names.forEach((n, i) => {
    g(dir, ["worktree", "add", "-q", "-b", `b${i}`, join(wts, n)]);
    want[join(wts, n)] = { branch: `refs/heads/b${i}` };
  });
  g(dir, ["worktree", "add", "-q", "--detach", join(wts, "det"), "HEAD"]);
  want[join(wts, "det")] = { branch: null };
  // A lock reason with a line feed: the form without -z C-quotes it, -z gives it raw.
  g(dir, ["worktree", "add", "-q", "--lock", "--reason", "why\nworktree /forged2", "-b", "lk", join(wts, "lk")]);
  want[join(wts, "lk")] = { branch: "refs/heads/lk", locked: "why\nworktree /forged2" };
  g(dir, ["worktree", "add", "-q", "-b", "lk0", join(wts, "lk0")]);
  g(dir, ["worktree", "lock", join(wts, "lk0")]);
  want[join(wts, "lk0")] = { branch: "refs/heads/lk0", locked: "" };
  g(dir, ["worktree", "add", "-q", "-b", "gone", join(wts, "gone")]);
  renameSync(join(wts, "gone"), join(root, "gone-moved"));
  // Its folder gone: git still lists it (prunable).
  want[join(wts, "gone")] = { branch: "refs/heads/gone" };
  // A byte that is not UTF-8, through the shell: argv from Node is UTF-8. macOS refuses such a folder (EILSEQ).
  const odd = spawnSync("sh", ["-c", `git ${SET.join(" ")} worktree add -q -b odd "$(printf '../wts/b\\377c')"`], { cwd: dir, encoding: "utf8" });
  if (odd.status === 0) {
    want[join(wts, "b\udcffc")] = { branch: "refs/heads/odd" };
    // The name Node would make of that byte (U+FFFD) is another folder: the landing's reader never resolves to it.
    g(dir, ["worktree", "add", "-q", "-b", "fffd", join(wts, "b\ufffdc")]);
    want[join(wts, "b\ufffdc")] = { branch: "refs/heads/fffd" };
    const named = worktreeEntries(dir).map((w) => w.path);
    assert.ok(named.includes(join(wts, "b\udcffc")) && named.includes(join(wts, "b\ufffdc")), JSON.stringify(named));
  } else t.diagnostic(`no worktree whose path is not UTF-8 here: ${odd.stderr.trim()}`);

  // git 2.34.1 exits 129 on -z, 2.39.5 and 2.56.0 take it, and the text without it is the same on the three (not by a
  // test: cycle 78): the two reads agree on every git.
  const plain = entries(worktreeList(dir, { z: false }));
  const either = entries(worktreeList(dir));
  assert.deepEqual(either, plain);
  assert.equal(plain[0].path, dir);
  assert.deepEqual(plain.map((w) => w.path).sort(), Object.keys(want).sort());
  for (const w of plain) {
    const x = want[w.path];
    assert.deepEqual(
      { head: w.head, branch: w.branch, bare: w.bare, locked: w.locked },
      { head, branch: x.branch, bare: false, locked: x.locked ?? null },
      JSON.stringify(w.path),
    );
  }
  t.diagnostic(`this git ${takesZ(dir) ? "takes" : "refuses"} -z; ${plain.length} worktrees`);
  rmSync(root, { recursive: true, force: true });
});

test("worktree list: a path holding a line feed is read with -z and refused without it, never read as a forged entry", () => {
  const { root, dir, head } = repo();
  // Each forges a line or a whole entry in the form without -z, as git 2.34.1, 2.39.5 and 2.56.0 print it, and none
  // of 2.34.1's list forms quotes a path (not by a test: cycle 78).
  for (const name of ["v\n\nworktree /forged", "w\nbranch refs/heads/evil", "end\n", "x\nlocked y"]) {
    const wts = mkdtempSync(join(root, "wts-"));
    const path = join(wts, name);
    g(dir, ["worktree", "add", "-q", "--detach", path, "HEAD"]);
    const plain = worktreeList(dir, { z: false });
    assert.ok("refused" in plain, JSON.stringify(plain));
    assert.match(plain.refused, /cannot tell this repository's worktrees apart without -z.*has a path holding a line feed/);
    const either = worktreeList(dir);
    if (takesZ(dir)) {
      const found = entries(either).find((w) => w.path === path);
      assert.deepEqual(found && { head: found.head, branch: found.branch }, { head, branch: null });
      assert.ok(!entries(either).some((w) => w.path === "/forged"));
    } else {
      assert.deepEqual(either, plain);
      // The landing's reader says why, as the journal's refusals do.
      assert.throws(() => worktreeEntries(dir), (e) => e instanceof RangeError && /holding a line feed/.test(e.message));
    }
    g(dir, ["worktree", "remove", "--force", path]);
  }
  // Gone again, the list reads without -z.
  assert.equal(entries(worktreeList(dir, { z: false })).length, 1);
  // The main worktree's own path: git prints it from the common git dir's.
  const fed = join(root, "r\n\nworktree forged3");
  mkdirSync(fed);
  g(root, ["clone", "-q", dir, fed]);
  const own = worktreeList(fed, { z: false });
  assert.ok("refused" in own && /the repository's own path holds a line feed/.test(own.refused), JSON.stringify(own));
  rmSync(root, { recursive: true, force: true });
});

test("worktree list: a repository whose own path holds a byte that is not UTF-8 still has its records read, so a line feed there is refused (review round 1)", (t) => {
  const { root, dir, head } = repo();
  // Through the shell: argv from Node is UTF-8. macOS refuses such a folder (EILSEQ), so the case runs on Linux.
  const made = spawnSync("sh", ["-c", `cd "$ROOT" && d="$(printf 'b\\377c')" && mkdir "$d" && git ${SET.join(" ")} clone -q "$SRC" "$d/repo" && cd "$d/repo" && git ${SET.join(" ")} worktree add -q --detach "$ROOT/wtu" && git ${SET.join(" ")} worktree add -q --detach "$(printf '%s\n\nworktree /forgedC' "$ROOT/v")"`], { encoding: "utf8", env: { ...process.env, ROOT: root, SRC: dir } });
  if (made.status !== 0) {
    t.diagnostic(`no repository whose path is not UTF-8 here: ${made.stderr.trim()}`);
    rmSync(root, { recursive: true, force: true });
    return;
  }
  const wtu = join(root, "wtu");
  const plain = worktreeList(wtu, { z: false });
  assert.ok("refused" in plain && /has a path holding a line feed/.test(plain.refused), JSON.stringify(plain));
  const either = worktreeList(wtu);
  if (takesZ(wtu)) {
    const paths = entries(either).map((w) => w.path);
    assert.equal(paths[0], join(root, "b\udcffc", "repo"));
    assert.deepEqual(paths.slice(1).sort(), [join(root, "v\n\nworktree /forgedC"), wtu].sort());
    assert.ok(entries(either).every((w) => w.head === head));
  } else assert.deepEqual(either, plain);
  rmSync(root, { recursive: true, force: true });
});

test("worktree list: without -z, a record that cannot be read refuses the list, and a bare repository's main entry is bare", () => {
  const { root, dir, head } = repo();
  const wt = join(root, "wt");
  g(dir, ["worktree", "add", "-q", "-b", "w", wt]);
  // git follows a link at `gitdir` and lists the worktree; the reader opens no link there, so it cannot say what it holds.
  const record = join(dir, ".git", "worktrees", "wt", "gitdir");
  writeFileSync(join(root, "record"), readFileSync(record));
  rmSync(record);
  symlinkSync(join(root, "record"), record);
  const plain = worktreeList(dir, { z: false });
  assert.ok("refused" in plain && /gitdir could not be read/.test(plain.refused), JSON.stringify(plain));
  // With -z the record is never read: git's list stands.
  if (takesZ(dir)) assert.deepEqual(entries(worktreeList(dir)).map((w) => w.path), [dir, wt]);
  else assert.deepEqual(worktreeList(dir), plain);
  // A record that is no regular file, and one past the most bytes read (git trims the white space after the path).
  rmSync(record);
  mkdirSync(record);
  const folder = worktreeList(dir, { z: false });
  assert.ok("refused" in folder && /gitdir is no regular file/.test(folder.refused), JSON.stringify(folder));
  rmSync(record, { recursive: true });
  writeFileSync(record, `${join(wt, ".git")}${" ".repeat(64 * 1024)}\n`);
  const large = worktreeList(dir, { z: false });
  assert.ok("refused" in large && /gitdir is larger than 65536 bytes/.test(large.refused), JSON.stringify(large));
  writeFileSync(record, `${join(wt, ".git")}${" ".repeat(64 * 1024 - join(wt, ".git").length)}`);
  assert.deepEqual(entries(worktreeList(dir, { z: false })).map((w) => w.path), [dir, wt]);
  // A record that is gone: git lists no worktree for it, and neither does the reader.
  rmSync(record);
  assert.deepEqual(entries(worktreeList(dir, { z: false })).map((w) => w.path), [dir]);

  const bare = join(root, "bare.git");
  g(root, ["clone", "-q", "--bare", dir, bare]);
  const from = join(root, "from-bare");
  g(bare, ["worktree", "add", "-q", from, "main"]);
  // Asked from its linked worktree: Ennyn's git calls take no bare repository they were not pointed at (safe.bareRepository).
  for (const list of [worktreeList(from, { z: false }), worktreeList(from)]) {
    assert.deepEqual(
      entries(list).map((w) => ({ path: w.path, bare: w.bare, head: w.head, branch: w.branch })),
      [
        { path: bare, bare: true, head: null, branch: null },
        { path: from, bare: false, head, branch: "refs/heads/main" },
      ],
    );
  }
  rmSync(root, { recursive: true, force: true });
});
