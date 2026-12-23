/**
 * commit-check run again on commits already made, as the commit-msg hook would have run it on each: the landing's
 * check of the commits a task's branch brought (checks/test-runs.mjs landingRecord, `ennyn journal task <id> --step
 * landed`), and push-check's of the commits a push sends (checks/push-mode.mjs pushVerdict). A commit can reach a branch with no hook run: `git commit --no-verify` or `-n`, a `core.hooksPath` set for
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
 * cleanup unless `commit.cleanup` says otherwise. The commit's own config is written to the work tree from its blob, so
 * the check does not say the work tree's differs. No other file is written there, and no git call of the replay or of
 * the check runs what the commit's `.gitattributes` names: read-tree without -u, ls-files and update-ref touch no work
 * tree file, the check's content diffs run with --no-ext-diff and --no-textconv, and nothing refreshes the index, so
 * no clean filter runs either (lab, cycle 84: a smudge, clean, textconv and diff command stand-in; only
 * checkout-index's smudge ran, before this wrote the blob). The state dir lies under the common git dir, so the
 * clone's private word list is the one the hook reads. Not replayed: what the hook's environment held then (`git -c` settings, `ENNYN_CONFIG`),
 * the text the editor showed before git cleaned it, and a registry's answers as they were (security.deps asks now).
 *
 * commit-check runs as by hand, not with `--hook`: the same gates on the same staged commit, but the hook lets a commit
 * through when a read fails (a git call, a config git cannot give), saying so and exiting 0, and a replay that took that
 * exit would pass a commit no gate read (cycle 78: a failed git call in the check turned a refused commit into a pass).
 * By hand such a read throws, and the command exits 1, as a refusal does: the CLI writes what it threw into the file
 * ENNYN_REPLAY_THREW names (scripts/ennyn.mjs noteThrew), a channel the checked commit's names and message cannot
 * reach, and that file, not the output, tells the two apart. The CLI writes it only for commit-check, only as a new
 * file `threw` in an `ennyn-replay-*` folder of the temporary folder that holds the work tree it runs in, never
 * through a link, so a value the caller's environment set writes nowhere else (security audit 80). A commit whose own config and parent's both fail to load
 * ran no gate, so it is unread too (the hook lets it through); the commit that mends the config is read, since by hand,
 * as in the hook, a parent config that does not load is no baseline, said, and the commit goes on (checks/loosening.mjs
 * commitConfig), and a commit made again after the mend is read under the mended config.
 *
 * A commit commit-check refuses (exit 1) is named with its lines; one whose check could not run (a git call that
 * fails, in the replay or in the check, a child killed, out of time, any other exit) is not checked, and refuses as
 * well: nothing here passes unread.
 * A worktree that cannot be made throws. The temporary worktree is removed before the call returns; it is made locked,
 * its reason naming this process, so a replay killed before that (SIGKILL, a closed terminal) leaves one the next
 * replay removes once that process is gone (sweepStale), and git's own prune never takes a live one.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_PATH } from "../core/config.mjs";
import { HOOK_READ_ENV, git, gitBytes, gitMaybe, gitRun, worktreeList } from "../core/git.mjs";

/** The most commits a landing replays, each a commit-check run of about half a second: a task lands as one commit, or a few. */
export const REPLAY_MAX = 10;
/**
 * The most commits push-check replays of what a push sends (checks/push-mode.mjs): a closing push sends a cycle's
 * commits, or several cycles'. The 17 pushes of this repository from 2026-11-23 to 2026-12-03 sent 1 to 30 commits,
 * and a replay of the 30 took 8.6 s, 286 ms a commit, and 11.3 s on a loaded machine (not by a test: cycle 78); 100 is
 * over three times that push.
 */
export const PUSH_REPLAY_MAX = 100;
/** How long one commit's check may take, in ms: security.deps may ask a registry. */
const CHECK_LIMIT = 5 * 60 * 1000;
/** The lines of a refusal kept for each commit. */
const LINES_KEPT = 6;
const CLI = fileURLToPath(new URL("../scripts/ennyn.mjs", import.meta.url));
/** How the CLI starts the line of an error commit-check threw (scripts/ennyn.mjs main): cut from the line kept. */
const THREW = "ennyn commit-check: ";
/** The variable naming the file the CLI writes what a command threw into (scripts/ennyn.mjs noteThrew). */
export const THREW_ENV = "ENNYN_REPLAY_THREW";

/** What the CLI wrote it threw, `config` (no version of the config loads) or `error`; null when it wrote nothing. @param {string} path */
function readThrew(path) {
  try {
    return readFileSync(path, "utf8").trim() === "config" ? "config" : "error";
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return null;
    return "error";
  }
}
/**
 * Whether `at` is the file a replay names for the check it runs in `cwd` (scripts/ennyn.mjs noteThrew writes only that
 * one): `threw` in an `ennyn-replay-*` folder directly in the temporary folder, the folder that holds `cwd`, real paths
 * compared. A path the caller's environment names anywhere else is not, nor one that cannot be read.
 * @param {string} at @param {string} cwd
 */
export function replayThrewFile(at, cwd) {
  try {
    if (basename(at) !== "threw") return false;
    const dir = realpathSync(dirname(at));
    return STALE_DIR.test(basename(dir)) && dirname(dir) === realpathSync(tmpdir()) && dirname(realpathSync(cwd)) === dir;
  } catch {
    return false;
  }
}
/** What would point a git call or the hook at another repository or index than the replay's (or metrics/fix-proof.mjs's trees). */
export const LEAKY = ["ENNYN_REPLAY_THREW", "GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE", "GIT_PREFIX", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "ENNYN_HOOK_INDEX"];

const LOCK_REASON = "ennyn-replay";
const STALE_DIR = /^ennyn-replay-[^/\\]+$/;

/**
 * Removes the worktrees a replay (or `ennyn fix-proof`, with its own `reason` and `folder`) killed before its cleanup
 * left: registered, locked with that reason and a process id that is no running process (`kill(pid, 0)` says ESRCH), at a
 * path `<ennyn-replay-*>/wt`. Each goes with
 * `worktree remove` (which also unregisters one whose folder is gone) and its temporary folder; anything else, a live
 * replay's among them, is left. A failure leaves that one for the next replay, and so does a list git cannot tell
 * apart (core/git.mjs worktreeList).
 * @param {string} cwd @param {NodeJS.ProcessEnv} env @param {string} [reason] @param {RegExp} [folder] the name of the folder that holds `wt`
 */
export function sweepStale(cwd, env, reason = LOCK_REASON, folder = STALE_DIR) {
  let list;
  try {
    list = worktreeList(cwd, { env });
  } catch {
    return;
  }
  if ("refused" in list) return;
  for (const { path, locked } of list.worktrees) {
    const pid = Number(new RegExp(`^${reason} (\\d+)$`).exec(locked ?? "")?.[1]);
    // A name holding a byte that is not UTF-8 is none this module made (mkdtemp), and Node would pass U+FFFD for it.
    if (!pid || /\p{Cs}/u.test(path) || basename(path) !== "wt" || !folder.test(basename(dirname(path)))) continue;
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
 * Each of `commits` checked by commit-check as its hook would, failing closed; `refused`: the ones it refuses, or could not check, with why.
 * A worktree that cannot be made or removed throws.
 * @param {string} cwd the repository's top
 * @param {string[]} commits full hashes, oldest first
 * @param {{ env?: NodeJS.ProcessEnv }} [opts] the environment the checks run in (the caller's)
 * @returns {{ checked: number, refused: { commit: string, lines: string[], unread?: true }[] }} `unread`: not checked
 */
export function replayCommits(cwd, commits, { env = process.env } = {}) {
  /** @type {{ commit: string, lines: string[], unread?: true }[]} */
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
  const threwAt = join(dir, "threw");
  childEnv[THREW_ENV] = threwAt;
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
      const unread = (why) => refused.push({ commit, lines: [`not checked: ${why}`], unread: true });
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
        // Written from its blob, never by checkout-index, which applies the commit's own .gitattributes: a `filter=`
        // line there runs the smudge command the user set for that driver (git-lfs), on a commit never checked out
        // here (lab, cycle 84). A link the commit holds there is not made: no file, said as a config that differs.
        // Only the entry at that exact path: the pathspec also lists what a folder of that name holds, whose first
        // file would be read as the config (review, cycle 84).
        rmSync(join(wt, CONFIG_PATH), { force: true });
        const entry = run(["ls-files", "--cached", "-s", "-z", "--", CONFIG_PATH])
          .split("\0")
          .map((l) => /^(100644|100755) ([0-9a-f]+) 0\t(.*)$/s.exec(l))
          .find((m) => m?.[3] === CONFIG_PATH);
        if (entry) {
          mkdirSync(dirname(join(wt, CONFIG_PATH)), { recursive: true });
          writeFileSync(join(wt, CONFIG_PATH), gitBytes(["cat-file", "blob", entry[2]], { cwd: wt, env: readEnv }));
        }
        const raw = gitBytes(["cat-file", "commit", commit], { cwd: wt, env: readEnv });
        const at = raw.indexOf("\n\n");
        writeFileSync(msg, at === -1 ? Buffer.alloc(0) : raw.subarray(at + 2));
      } catch (e) {
        unread(/** @type {Error} */ (e).message.split("\n")[0]);
        continue;
      }
      rmSync(threwAt, { force: true });
      const r = spawnSync(process.execPath, [CLI, "commit-check", msg], { cwd: wt, env: childEnv, encoding: "utf8", timeout: CHECK_LIMIT, killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024 });
      if (r.status === 0) continue;
      const said = (r.stderr || r.stdout || "").split("\n").map((l) => l.trimEnd()).filter(Boolean);
      // Whether the command threw is read from the file it names (the CLI's error path writes it), never from its output,
      // which the checked commit's names and message reach. Neither the commit's config nor its parent's loading: the
      // hook lets it through, but no gate ran on it, so it is unread; a commit made again after the mend is read.
      const threw = readThrew(threwAt);
      if (threw === "config") unread(`neither this commit's config nor its parent's loads, so no gate ran on it: make it again after the commit that mends the config (${said.at(-1)?.replace(THREW, "") ?? ""})`);
      else if (r.status === 1 && threw !== null) unread(said.at(-1)?.replace(THREW, "") || "commit-check threw");
      else if (r.status === 1) refused.push({ commit, lines: said.slice(0, LINES_KEPT) });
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

/**
 * `ennyn commit-check --range <base>..<head>`: each commit of the range, the ones `head` holds and `base` does not, read
 * again by replayCommits, oldest first: commits made on another machine (a pull request, a fork) never ran the hook
 * here. Read as the hook reads objects (HOOK_READ_ENV: no replace ref, graft or lazy fetch). A merge of the base into
 * the branch is one of them and is read whole against its first parent, as the hook reads it, so a line the base brings
 * and today's check refuses refuses the merge too (lab, cycle 82). The ceiling is push-check's, PUSH_REPLAY_MAX: a
 * pull request is a push made elsewhere; past it none is read (`past`), and the caller refuses.
 * Throws a RangeError for an end that names no commit and for a shallow clone, whose history can stop before a
 * commit of the range so that it is never listed; a git that fails throws.
 * @param {string} cwd the repository's top
 * @param {string} base @param {string} head revisions, as given
 * @param {{ env?: NodeJS.ProcessEnv, max?: number }} [opts] `max`: the most commits replayed (a test sets it lower)
 * @returns {{ base: string, head: string, commits: string[], past: boolean, refused: { commit: string, lines: string[], unread?: true }[] }}
 *   `base`, `head`: full hashes; `commits`: the range, oldest first; `refused`: as replayCommits gives it, empty when `past`
 */
export function replayRange(cwd, base, head, { env = process.env, max = PUSH_REPLAY_MAX } = {}) {
  const readEnv = { ...env, ...HOOK_READ_ENV };
  if (git(["rev-parse", "--is-shallow-repository"], { cwd, env: readEnv }) === "true") throw new RangeError("a shallow clone: its history may stop before a commit of the range, which would never be read");
  const [from, to] = [base, head].map((rev) => {
    const full = gitMaybe(["rev-parse", "--verify", "-q", `${rev}^{commit}`], { cwd, env: readEnv, absent: [1] });
    if (!full) throw new RangeError(`"${rev}" names no commit in this repository`);
    return full;
  });
  const commits = git(["rev-list", "--reverse", `${from}..${to}`, "--"], { cwd, env: readEnv, walk: true }).split("\n").filter(Boolean);
  if (commits.length > max) return { base: from, head: to, commits, past: true, refused: [] };
  return { base: from, head: to, commits, past: false, refused: replayCommits(cwd, commits, { env }).refused };
}
