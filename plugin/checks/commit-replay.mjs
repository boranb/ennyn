/**
 * commit-check run again on commits already made, as the commit-msg hook would have run it on each: the landing's
 * check of the commits a task's branch brought (checks/test-runs.mjs landingRecord, `ennyn journal task <id> --step
 * landed`). A commit can reach a branch with no hook run: `git commit --no-verify` or `-n`, a `core.hooksPath` set for
 * one command, and git's own cherry-pick, rebase, am and revert run no commit-msg hook. The reflog says `commit:` for
 * the first three as for a hooked commit, and the hook writes no gate log, so nothing a landing can read tells them
 * apart (git 2.56.0 (not by a test: cycle 77)). So every commit is read again, whatever made it.
 *
 * Each commit is replayed in one temporary linked worktree, made with no checkout: HEAD set to the commit's first
 * parent (a root commit: on a branch with no commit, as a repository's first commit is made) and the index to the
 * commit's tree, so what commit-check reads as staged against HEAD is what the commit brought, read whole against its
 * first parent: a merge too, as the hook reads one, with its later parents in MERGE_HEAD as git hands them to the hook
 * (the loosening check takes a key the other side brought with its approval from there), and an amended commit whole,
 * not only what the amend added. The
 * message is the one git stored, handed over as `-m` text (`GIT_EDITOR=:`), which commit-check reads with whitespace
 * cleanup unless `commit.cleanup` says otherwise. The commit's own config is written to the work tree, so the check
 * does not say the work tree's differs. The state dir lies under the common git dir, so the clone's private word list
 * is the one the hook reads. Not replayed: what the hook's environment held then (`git -c` settings, `ENNYN_CONFIG`),
 * the text the editor showed before git cleaned it, and a registry's answers as they were (security.deps asks now).
 *
 * A commit commit-check refuses (exit 1) is named with its lines; one whose check could not run (a git call that
 * fails, a child killed, out of time, any other exit) is not checked, and refuses as well: nothing here passes unread.
 * A worktree that cannot be made throws. The temporary worktree is removed before the call returns; it is made locked,
 * its reason naming this process, so a replay killed before that (SIGKILL, a closed terminal) leaves one the next
 * replay removes once that process is gone (sweepStale), and git's own prune never takes a live one.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_PATH } from "../core/config.mjs";
import { HOOK_READ_ENV, gitBytes, gitRun, worktreeList } from "../core/git.mjs";

/** The most commits a landing replays, each a commit-check run of about half a second: a task lands as one commit, or a few. */
export const REPLAY_MAX = 10;
/** How long one commit's check may take, in ms: security.deps may ask a registry. */
const CHECK_LIMIT = 5 * 60 * 1000;
/** The lines of a refusal kept for each commit. */
const LINES_KEPT = 6;
const CLI = fileURLToPath(new URL("../scripts/ennyn.mjs", import.meta.url));
/** What would point a git call or the hook at another repository or index than the replay's. */
const LEAKY = ["GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE", "GIT_PREFIX", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "ENNYN_HOOK_INDEX"];

const LOCK_REASON = "ennyn-replay";
const STALE_DIR = /^ennyn-replay-[^/\\]+$/;

/**
 * Removes this module's own worktrees a replay killed before its cleanup left: registered, locked with LOCK_REASON and a
 * process id that is no running process (`kill(pid, 0)` says ESRCH), at a path `<ennyn-replay-*>/wt`. Each goes with
 * `worktree remove` (which also unregisters one whose folder is gone) and its temporary folder; anything else, a live
 * replay's among them, is left. A failure leaves that one for the next replay, and so does a list git cannot tell
 * apart (core/git.mjs worktreeList).
 * @param {string} cwd @param {NodeJS.ProcessEnv} env
 */
function sweepStale(cwd, env) {
  let list;
  try {
    list = worktreeList(cwd, { env });
  } catch {
    return;
  }
  if ("refused" in list) return;
  for (const { path, locked } of list.worktrees) {
    const pid = Number(new RegExp(`^${LOCK_REASON} (\\d+)$`).exec(locked ?? "")?.[1]);
    // A name holding a byte that is not UTF-8 is none this module made (mkdtemp), and Node would pass U+FFFD for it.
    if (!pid || /\p{Cs}/u.test(path) || basename(path) !== "wt" || !STALE_DIR.test(basename(dirname(path)))) continue;
    try {
      process.kill(pid, 0);
      continue;
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ESRCH") continue;
    }
    const gone = gitRun(["worktree", "remove", "--force", "--force", path], { cwd, env });
    if (!gone.error && gone.status === 0) rmSync(dirname(path), { recursive: true, force: true });
  }
}

/**
 * Each of `commits` checked by commit-check as its hook; `refused`: the ones it refuses, or could not check, with why.
 * A worktree that cannot be made or removed throws.
 * @param {string} cwd the repository's top
 * @param {string[]} commits full hashes, oldest first
 * @param {{ env?: NodeJS.ProcessEnv }} [opts] the environment the checks run in (the caller's)
 * @returns {{ checked: number, refused: { commit: string, lines: string[] }[] }}
 */
export function replayCommits(cwd, commits, { env = process.env } = {}) {
  /** @type {{ commit: string, lines: string[] }[]} */
  const refused = [];
  if (!commits.length) return { checked: 0, refused };
  /** @type {NodeJS.ProcessEnv} */
  const childEnv = { ...env, GIT_EDITOR: ":" };
  // Objects as the hook reads them: a replace ref or a graft would have another commit's parent or tree read.
  const readEnv = { ...env, ...HOOK_READ_ENV };
  for (const k of LEAKY) delete childEnv[k];
  const dir = mkdtempSync(join(tmpdir(), "ennyn-replay-"));
  const wt = join(dir, "wt");
  const msg = join(dir, "message");
  /** A git call in the replay's worktree (or at `at`); a failure throws with git's first line. @param {string[]} args @param {string} [at] */
  const run = (args, at = wt) => {
    const r = gitRun(args, { cwd: at, env: readEnv });
    if (r.error || r.status !== 0) throw new Error(`git ${args[0]} ${args[1] ?? ""}: ${(r.error?.message ?? r.stderr).trim().split("\n")[0] || `exit ${r.status}`}`);
    return r.stdout;
  };
  let made = false;
  try {
    sweepStale(cwd, readEnv);
    // Locked, with this process's id as its reason: git's own prune leaves it, and a later replay knows it by both.
    run(["worktree", "add", "--detach", "--no-checkout", "--lock", "--reason", `${LOCK_REASON} ${process.pid}`, wt, commits[0]], cwd);
    made = true;
    const mergeHead = resolve(wt, run(["rev-parse", "--git-path", "MERGE_HEAD"]).trim());
    for (const commit of commits) {
      /** @param {string} why */
      const unread = (why) => refused.push({ commit, lines: [`not checked: ${why}`] });
      try {
        const [parent, ...later] = run(["rev-list", "--parents", "-n", "1", commit, "--"]).trim().split(" ").slice(1);
        // A merge's later parents in MERGE_HEAD, as git hands them to the hook: the loosening check reads a key the
        // other side brought with its approval there (checks/loosening.mjs pastParents).
        if (later.length) writeFileSync(mergeHead, `${later.join("\n")}\n`);
        else rmSync(mergeHead, { force: true });
        // A root commit is read as the hook reads a repository's first: HEAD on a branch with no commit yet, named after
        // the temporary folder so no branch of the repository is meant.
        if (parent) run(["update-ref", "--no-deref", "HEAD", parent]);
        else run(["symbolic-ref", "HEAD", `refs/heads/${basename(dir)}-unborn`]);
        run(["read-tree", commit]);
        // The commit's config in the work tree, or none: the check says a work tree that differs from the commit.
        // checkout-index exits 1 for a path the index does not hold, so it is asked only for one it holds.
        rmSync(join(wt, CONFIG_PATH), { force: true });
        if (run(["ls-files", "--cached", "-z", "--", CONFIG_PATH])) run(["checkout-index", "-f", "--", CONFIG_PATH]);
        const raw = gitBytes(["cat-file", "commit", commit], { cwd: wt, env: readEnv });
        const at = raw.indexOf("\n\n");
        writeFileSync(msg, at === -1 ? Buffer.alloc(0) : raw.subarray(at + 2));
      } catch (e) {
        unread(/** @type {Error} */ (e).message.split("\n")[0]);
        continue;
      }
      const r = spawnSync(process.execPath, [CLI, "commit-check", "--hook", msg], { cwd: wt, env: childEnv, encoding: "utf8", timeout: CHECK_LIMIT, killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024 });
      if (r.status === 0) continue;
      const said = (r.stderr || r.stdout || "").split("\n").map((l) => l.trimEnd()).filter(Boolean);
      if (r.status === 1) refused.push({ commit, lines: said.slice(0, LINES_KEPT) });
      else unread(r.error ? r.error.message.split("\n")[0] : r.signal ? `commit-check ended by ${r.signal}` : `commit-check exit ${r.status}${said[0] ? `: ${said[0]}` : ""}`);
    }
  } finally {
    try {
      if (made) run(["worktree", "remove", "--force", "--force", wt], cwd);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  return { checked: commits.length, refused };
}
