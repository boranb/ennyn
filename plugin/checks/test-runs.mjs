/**
 * The record of test runs, by tree hash, and what a push (push-check, skills/cycle/push.md) and a landing (`ennyn journal
 * task <id> --step landed`) need from it.
 *
 * `ennyn test fast|whole` runs the project's command (`commands.fastTest`, `commands.wholeTest`) and appends one line
 * to `<stateDir>/test-runs.jsonl`: the tree it ran on, the kind, the exit status, when. The state dir lies under the
 * common git dir, so the main checkout reads what a run in a linked worktree wrote. The tree is HEAD's, and a run is
 * written only when the work tree was clean (no change, staged or not, no untracked file) before it and still is,
 * on the same HEAD, after it: `git write-tree` and HEAD's tree both miss an unstaged edit and an untracked file, so a
 * run on a dirty tree would read as a run on HEAD (measured on git 2.56.0 (not by a test: no record), `test/cli.test.mjs` "cli: test records a run by HEAD's tree"). An ignored file is in no tree hash. A tree with
 * a rebase, merge or other operation in progress, or a path unmerged, is never recorded, and one with a path unmerged or
 * an operation stopped with changes is not run at all (unsettled).
 *
 * A green run already on the tree is not run again: the line that says so (`skipOf`) is a record too. The record is
 * a fact push-check reads, never an approval: any process that can write the git dir can write a line, so it is the
 * caller's word, as `push-check --tested` is, and no line turns push.mode ask into a push.
 */

import { lstatSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { appendBounded, readRegular } from "../core/files.mjs";
import { commonDir, git, gitMaybe, gitRun, resolveStateDir, stateRoot, worktreeList } from "../core/git.mjs";
import { matchAny } from "../core/glob.mjs";
import { REPLAY_MAX, replayCommits } from "./commit-replay.mjs";

const RUNS_FILE = "test-runs.jsonl";
/** The log is cut to its newer half past this many bytes; a line is about 200. */
const MAX_BYTES = 1024 * 1024;
export const KINDS = /** @type {const} */ (["fast", "whole"]);

/**
 * @typedef {{ v: 1, kind: "fast" | "whole", tree: string, head: string, base?: string | null, exit: number, start: string, end: string, skipOf?: string }} Run
 *   `base`: a fast run's, the commit its selection could have been read against (runBase); `skipOf`: not run again,
 *   the end of the green run on this tree it rests on
 */

/** @param {string} cwd @param {string} stateDir config `paths.stateDir` */
export function runsPath(cwd, stateDir) {
  if (commonDir(cwd) === null) throw new RangeError("no git repository here");
  return join(resolveStateDir(cwd, stateDir), RUNS_FILE);
}

/**
 * The files git leaves in a work tree's own git dir while an operation is in progress, as `git status` reads them
 * (git 2.34.1 and 2.56.0, `test/cli.test.mjs` "cli: test runs nothing on a path unmerged":
 * `rebase-apply/applying` tells an am session from a rebase by the apply backend, `sequencer` alone stays when a
 * cherry-pick or revert of several commits stopped and its conflict was committed). AUTO_MERGE and
 * REBASE_HEAD stay after an operation ended and are not read.
 */
const IN_PROGRESS = ["rebase-merge", "rebase-apply", "rebase-apply/applying", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "sequencer", "BISECT_START", "BISECT_LOG"];

/**
 * Why the work tree is not settled, or null: a rebase, an am session, a merge, a cherry-pick, a revert or a bisect in
 * progress, or a path the index holds unmerged (a stash pop's conflict leaves one with no operation). Read in the
 * work tree's own git dir (`git rev-parse --git-path`: a linked worktree's, never the main checkout's); with no
 * repository there is no state, and null. A state file that lstat refuses (EACCES) is named as one that could not be
 * read, never read as absent. No run there is recorded (cleanTree). `stops`: a run there would test a tree half
 * made, so `ennyn test` runs nothing: a path unmerged, or a rebase, am, merge, cherry-pick or revert with changes
 * `git status` lists. A bisect, or one of those stopped on a tree equal to HEAD (a rebase at `edit`, `break` or an
 * `exec` line, a sequencer after a committed conflict, an am whose patch did not apply), runs: `git bisect run` and
 * `git rebase -x` read the test's own exit status there (`test/cli.test.mjs` "cli: git bisect run and git rebase -x").
 * @param {string} cwd
 * @returns {{ why: string, stops: boolean } | null}
 */
export function unsettled(cwd) {
  if (commonDir(cwd) === null) return null;
  const paths = git(["rev-parse", ...IN_PROGRESS.flatMap((n) => ["--git-path", n])], { cwd }).split("\n");
  if (paths.length !== IN_PROGRESS.length) throw new Error(`git rev-parse --git-path named ${paths.length} paths for ${IN_PROGRESS.length}`);
  const why = [];
  /** @type {Record<string, boolean>} */
  const has = {};
  for (const [i, name] of IN_PROGRESS.entries()) {
    try {
      lstatSync(resolve(cwd, paths[i]));
      has[name] = true;
    } catch (e) {
      const code = /** @type {NodeJS.ErrnoException} */ (e).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") why.push(`${name} in the git dir could not be read (${code})`);
    }
  }
  if (has["rebase-merge"] || (has["rebase-apply"] && !has["rebase-apply/applying"])) why.push("a rebase is in progress");
  if (has["rebase-apply/applying"]) why.push("an am session is in progress");
  if (has.MERGE_HEAD) why.push("a merge is in progress");
  if (has.CHERRY_PICK_HEAD) why.push("a cherry-pick is in progress");
  if (has.REVERT_HEAD) why.push("a revert is in progress");
  if (has.sequencer && !has.CHERRY_PICK_HEAD && !has.REVERT_HEAD) why.push("a cherry-pick or revert of several commits is in progress");
  if (has.BISECT_START || has.BISECT_LOG) why.push("a bisect is in progress");
  // One line a stage: a path is counted once.
  const unmerged = new Set(git(["ls-files", "-u", "-z"], { cwd, walk: true }).split("\0").filter(Boolean).map((e) => e.slice(e.indexOf("\t") + 1))).size;
  if (unmerged) why.push(`${unmerged} ${unmerged === 1 ? "path is" : "paths are"} unmerged`);
  if (!why.length) return null;
  const operation = has["rebase-merge"] || has["rebase-apply"] || has.MERGE_HEAD || has.CHERRY_PICK_HEAD || has.REVERT_HEAD || has.sequencer;
  const changed = Boolean(operation) && git(["status", "--porcelain=v1", "-z", "--untracked-files=no"], { cwd, walk: true }) !== "";
  return { why: why.join("; "), stops: unmerged > 0 || changed };
}

/**
 * HEAD and its tree when the work tree holds nothing HEAD does not (untracked files included) and is settled
 * (unsettled), else why not.
 * @param {string} cwd
 * @returns {{ head: string, tree: string } | { dirty: string }}
 */
export function cleanTree(cwd) {
  const head = gitMaybe(["rev-parse", "--verify", "-q", "HEAD^{commit}"], { cwd, absent: [1] });
  if (!head) return { dirty: "no commit yet" };
  const halfway = unsettled(cwd);
  if (halfway) return { dirty: halfway.why };
  // --ignore-submodules=none: a submodule whose content or commit differs reads clean under `.gitmodules`
  // `ignore = all|dirty` or `diff.ignoreSubmodules`, and the run tested it.
  if (git(["status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignore-submodules=none"], { cwd, walk: true }) !== "") return { dirty: "the work tree holds changes or untracked files" };
  // git status reads neither a file the sparse checkout leaves out nor an entry marked skip-worktree or
  // assume-unchanged: a run there tested part of the tree, or another file than HEAD holds.
  if (gitMaybe(["config", "--type=bool", "--get", "core.sparseCheckout"], { cwd, absent: [1] }) === "true") return { dirty: "sparse checkout is on" };
  const flagged = git(["ls-files", "-v", "-z"], { cwd, walk: true }).split("\0").filter((e) => e && !e.startsWith("H ")).length;
  if (flagged) return { dirty: `the index marks ${flagged} entries skip-worktree or assume-unchanged` };
  return { head, tree: git(["rev-parse", `${head}^{tree}`], { cwd }) };
}

/**
 * The commit a fast run's selection could have been read against, read without knowing the project's command: the
 * merge base of HEAD with the branch's upstream, else with the main branch (Ennyn's test/short.mjs reads
 * `refs/heads/main`); null when there is neither. A fast run counts for a push only when its base is the push's
 * upstream commit or an ancestor of it: a run whose selection began later saw less than the push sends.
 * @param {string} cwd
 */
export function runBase(cwd) {
  const ref = gitMaybe(["symbolic-ref", "-q", "HEAD"], { cwd, absent: [1] });
  const upstream = ref ? git(["for-each-ref", "--format=%(upstream)", ref], { cwd }) : "";
  for (const other of [upstream, "refs/heads/main"]) {
    if (!other || !gitMaybe(["rev-parse", "--verify", "-q", `${other}^{commit}`], { cwd, absent: [1] })) continue;
    return gitMaybe(["merge-base", "HEAD", other], { cwd, absent: [1] });
  }
  return null;
}

/** Whether `a` is `b` or an ancestor of it; a commit that is not there is neither. @param {string} cwd @param {string} a @param {string} b */
export function within(cwd, a, b) {
  return gitRun(["merge-base", "--is-ancestor", a, b], { cwd }).status === 0;
}

/** @param {unknown} o @returns {o is Run} */
function isRun(o) {
  if (!o || typeof o !== "object") return false;
  const r = /** @type {Record<string, unknown>} */ (o);
  const hash = (/** @type {unknown} */ v) => typeof v === "string" && /^[0-9a-f]{40,64}$/.test(v);
  const date = (/** @type {unknown} */ v) => typeof v === "string" && !Number.isNaN(Date.parse(v));
  return r.v === 1 && (/** @type {readonly unknown[]} */ (KINDS)).includes(r.kind) && hash(r.tree) && hash(r.head) && (r.base === undefined || r.base === null || hash(r.base)) && Number.isInteger(r.exit) && date(r.start) && date(r.end) && (r.skipOf === undefined || date(r.skipOf));
}

/**
 * Every run recorded, oldest first; lines that are no run counted in `skipped`. A record that is there and cannot be
 * read throws.
 * @param {string} cwd @param {any} config
 * @returns {{ runs: Run[], skipped: number }}
 */
export function readRuns(cwd, config) {
  const path = runsPath(cwd, config.paths.stateDir);
  const bytes = readRegular(stateRoot(cwd, path), path);
  /** @type {Run[]} */
  const runs = [];
  let skipped = 0;
  for (const line of (bytes?.toString("utf8") ?? "").split("\n")) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line);
      if (isRun(o)) runs.push(o);
      else skipped++;
    } catch {
      skipped++;
    }
  }
  return { runs, skipped };
}

/** @param {string} cwd @param {any} config @param {Run} run */
export function recordRun(cwd, config, run) {
  const path = runsPath(cwd, config.paths.stateDir);
  appendBounded(stateRoot(cwd, path), path, `${JSON.stringify(run)}\n`, MAX_BYTES);
  return path;
}

/**
 * The last run on `tree` of a kind that answers for `kind`: a whole run answers for a fast one too. The last decides,
 * so a red run after a green one on the same tree is red, whatever its base; a green fast run counts only when `fits`
 * takes its base, and one that does not is passed over.
 * @param {Run[]} runs @param {string} tree @param {"fast" | "whole"} kind @param {(base: string) => boolean} fits
 */
export function lastRun(runs, tree, kind, fits) {
  for (let i = runs.length - 1; i >= 0; i--) {
    const r = runs[i];
    if (r.tree !== tree || (r.kind !== kind && r.kind !== "whole")) continue;
    if (r.exit === 0 && r.kind === "fast" && !(r.base && fits(r.base))) continue;
    return r;
  }
  return null;
}

/** What a refused landing does next. */
const tail = ". The main branch moves on a green `ennyn test fast` of the landing tree; once it has moved, `ennyn test whole` on it records one";

/**
 * When HEAD's branch moved to HEAD, in whole seconds, from its reflog: the oldest of the newest entries that name HEAD
 * (a reset to the same commit is no move). Null when HEAD is on no branch or the reflog does not end at HEAD (none kept,
 * expired, or the ref moved without one). The time is git's committer time, as `GIT_COMMITTER_DATE` sets it.
 * @param {string} cwd @param {string} head
 */
export function movedAt(cwd, head) {
  const ref = gitMaybe(["symbolic-ref", "-q", "HEAD"], { cwd, absent: [1] });
  if (!ref) return null;
  const log = gitMaybe(["reflog", "show", "--date=unix", "--format=%H %gd", ref, "--"], { cwd, absent: [128] }) ?? "";
  let at = null;
  for (const line of log.split("\n")) {
    const m = /^([0-9a-f]{40,64}) \S*@\{(\d+)\}$/.exec(line);
    if (!m || m[1] !== head) break;
    at = Number(m[2]);
  }
  return at;
}

/**
 * A reflog subject that moved a branch to commits made elsewhere: a merge (fast-forward or not), a pull, a rebase, a
 * fetch into it, a reset (`reset: moving to`, and `branch: Reset to` that `checkout -B`, `switch -C` and `branch -f`
 * write). A merge whose conflict was resolved by a commit (`commit (merge)`) is a move only for a tip it brought from a
 * parent other than its first (MERGED).
 */
const MOVE = /^(?:merge |pull[ :]|rebase[ :]|fetch[ :]|reset: moving to |branch: Reset to )/;
const MERGED = /^commit \(merge\): /;
/** The most reflog entries read for a landing; a cycle moves the main branch a few dozen times. */
const LOG_MAX = 2000;
/** The most commits taskWork lists for a landing: one past the replay's ceiling, so a longer branch shows by its count. */
const COMMITS_READ = REPLAY_MAX + 1;

/**
 * HEAD's branch's reflog, newest first: each value, the second it was written (git's committer time) and its subject.
 * Null when HEAD is on no branch.
 * @param {string} cwd
 * @returns {{ name: string, entries: { hash: string, at: number, subject: string }[] } | null}
 */
function branchLog(cwd) {
  const ref = gitMaybe(["symbolic-ref", "-q", "HEAD"], { cwd, absent: [1] });
  if (!ref) return null;
  const log = gitMaybe(["reflog", "show", "--date=unix", "--format=%H %gd %gs", ref, "--"], { cwd, absent: [128] }) ?? "";
  const entries = [];
  for (const line of log.split("\n")) {
    const m = /^([0-9a-f]{40,64}) \S*@\{(\d+)\} ?(.*)$/.exec(line);
    if (m) entries.push({ hash: m[1], at: Number(m[2]), subject: m[3] });
  }
  return { name: ref.replace(/^refs\/heads\//, ""), entries };
}

/**
 * What the task's branch, as the journal recorded it when its worktree was named, brought to HEAD: `work` when a value
 * of it holds work of the task in HEAD, `none` when none does, `refused` when that cannot be told. The one reading of
 * the landed, closed and stopped steps.
 *
 * A value is a commit the branch pointed at. It holds the task's work in HEAD when HEAD holds it and it is in neither
 * the merge base recorded at the naming (a branch reset onto main, or made at HEAD, holds no commit since) nor the HEAD
 * an earlier landing of another task left (a landing an older journal wrote with no HEAD is read as main's value at its
 * line's second, from main's reflog), and it came into main by a move: HEAD's branch's reflog, newest first, holds the
 * value from some entry on, and the oldest entry of that run is the move that brought it; only a move to commits made
 * elsewhere (MOVE: merge, pull, rebase, fetch, reset; a conflicted merge's commit when the value came from a later
 * parent) brings a task's work, and a `commit`, `cherry-pick` or any other subject is a commit made on main (a
 * no-commit branch rebased onto a hand-made commit, reset onto it, or fast-forwarded to it). What the reflog cannot say
 * (HEAD on no branch, a reflog that does not end at HEAD, whose every entry holds the value, or with no entry from an
 * older landing's time) is left to the commit graph, read as work, and said in `unread`.
 *
 * The landed step reads the tip, which must be in HEAD. The closed step (tip in HEAD) and the stopped step (tip
 * anywhere) read every value the branch held from its naming on: the tip, then the branch's own reflog, newest first,
 * down to the value it held when the worktree was named (`named`; heldSince says how); any value holding work is work
 * (`was` names it when it is not the tip: the work came into HEAD before the branch moved on). That reflog must reach
 * the naming and be the same branch's: one empty or unread, one that begins after the naming (a branch deleted or
 * renamed away and made again under its name, a reflog cut) or past LOG_MAX before it, or one another branch was
 * renamed or copied onto since, is refused, never read as no work. Limits: reflog times are whole seconds, so a branch
 * made again within the naming's own second reads as the first; a commit that came into main by a move (another
 * branch, a pull) and that the task's branch was then brought up to reads as the task's work, so closed and stopped are
 * refused there.
 *
 * The branch is read, never the worktree: one removed, re-added detached or reset changes nothing the branch does not
 * show. Asked for the landed step, `commits` are what the moves brought, oldest first: those in HEAD (a merge commit
 * the landing made included) and in none of the recorded base, the earlier landings' HEADs, and the main branch's
 * value just before the oldest entry that holds a value of the task branch's own reflog (walking main's reflog back
 * while no entry is in those bounds, so two moves to the task before the landing are both read, and another branch
 * moved into main before them is not the task's). A commit main held before that move is
 * never the task's; one made on main by hand, or another branch's move, between two moves of task work or after the
 * last reads as the task's; a commit a rebase of the branch rewrote
 * is read as it now stands in HEAD. Where the reflog cannot say the move, the base and the landings alone bound them,
 * and a commit made on main by hand since the base reads as the task's. At most COMMITS_READ are listed, so a caller
 * tells a branch past its ceiling by the count.
 * @param {string} cwd the repository's top
 * @param {{ id: string, worktree: string | null, branch: string | null, base: string | null, named: string | null, landed: { id: string, head: string | null, at: string }[] }} task
 *   as the journal holds it; `named`: when the line that recorded the branch was written; `landed`: each earlier
 *   landing of another task, the HEAD it recorded (null in a line an older journal wrote) and its line's time
 * @param {"landed" | "closed" | "stopped"} step the step asked, which a refusal names as the next command
 * @returns {{ work: string, head: string, commits: string[], unread?: string, was?: string } | { none: string } | { refused: string }}
 *   `commits` empty for the closed and stopped steps, which read only whether there is work
 */
export function taskWork(cwd, task, step) {
  const head = gitMaybe(["rev-parse", "--verify", "-q", "HEAD^{commit}"], { cwd, absent: [1] });
  if (!head) return { refused: "HEAD names no commit" };
  if (!task.worktree) return { refused: "the journal names no worktree for the task: `--worktree <path>` names it when the worktree is made" };
  if (!task.branch || !task.base) return { refused: `the journal names ${task.worktree} with no branch (a journal written before branches were recorded): \`ennyn journal task ${task.id} --worktree ${task.worktree}\` names it again, which records its branch (also after the main branch moved), and then \`ennyn journal task ${task.id} --step ${step}\`` };
  const name = task.branch.replace(/^refs\/heads\//, "");
  const tip = gitMaybe(["rev-parse", "--verify", "-q", `${task.branch}^{commit}`], { cwd, absent: [1] });
  if (!tip) return { refused: `the task's branch ${name} is gone, so whether its work came into HEAD cannot be read: the branch stays until its task is written landed, closed or stopped` };
  const own = `the task's branch ${name} at ${tip.slice(0, 10)}`;
  /** Whether `a` is in `b`'s history; a commit git cannot read refuses, never reads as no. @param {string} a @param {string} b */
  const holds = (a, b) => {
    const s = gitRun(["merge-base", "--is-ancestor", a, b], { cwd }).status;
    return s === 0 || s === 1 ? s === 0 : null;
  };
  const inHead = holds(tip, head);
  if (inHead === null) return { refused: `${own} cannot be read against HEAD ${head.slice(0, 10)}` };
  if (!inHead && step !== "stopped") return { refused: `${own} is not in HEAD ${head.slice(0, 10)}: the main branch has not moved to the task` };
  /** @type {ReturnType<typeof branchLog> | undefined} */
  let log;
  const readLog = () => (log === undefined ? (log = branchLog(cwd)) : log);
  /** @type {string | undefined} What the main branch's reflog could not say of an older landing. */
  let unread;
  /** What bounds the task's commits from below: the base, each earlier landing's HEAD, main before the move. */
  const below = [task.base];
  /** @type {{ id: string, at: string }[]} */
  const landings = [];
  for (const o of task.landed) {
    let at = o.head;
    if (at === null) {
      const second = Math.floor(Date.parse(o.at) / 1000);
      at = readLog()?.entries.slice(0, LOG_MAX).find((e) => e.at <= second)?.hash ?? null;
      if (at === null) {
        unread ??= `task ${o.id} is written landed with no HEAD recorded (a journal written before landings recorded it), and the main branch's reflog holds no entry from ${o.at}, so whether ${own} is in its landing is not read`;
        continue;
      }
    }
    landings.push({ id: o.id, at });
    below.push(at);
  }
  const read = readLog();
  const entries = read?.entries.slice(0, LOG_MAX) ?? [];
  const blind = !read ? "HEAD is on no branch" : entries[0]?.hash !== head ? "it does not end at HEAD (none kept, expired, or the branch moved without one)" : undefined;
  /**
   * What one value in HEAD holds, by the reading above; `why`: what main's reflog could not say of its move.
   * @param {string} v @returns {{ work: string, why?: string } | { none: string } | { refused: string }}
   */
  const valueOf = (v) => {
    const at = `the task's branch ${name} at ${v.slice(0, 10)}`;
    const since = holds(v, /** @type {string} */ (task.base));
    if (since === null) return { refused: `${at} cannot be read against the commit it was named on, ${String(task.base).slice(0, 10)}` };
    if (since) return { none: `${at} holds no commit since its worktree was named (on ${String(task.base).slice(0, 10)}): HEAD holds none of the task's work` };
    for (const l of landings) {
      const earlier = holds(v, l.at);
      if (earlier === null) return { refused: `${at} cannot be read against task ${l.id}'s landing, ${l.at.slice(0, 10)}` };
      if (earlier) return { none: `${at} is in ${l.at.slice(0, 10)}, which task ${l.id} landed: HEAD holds none of this task's work since; one task lands per move of the main branch` };
    }
    /** @type {{ hash: string, at: number, subject: string } | null} */
    let arrival = null;
    let why = blind;
    for (const e of why ? [] : entries) {
      const has = holds(v, e.hash);
      if (has === null) {
        why = `its entry ${e.hash.slice(0, 10)} cannot be read`;
        break;
      }
      if (!has) break;
      arrival = e;
    }
    if (!why && (!arrival || arrival === entries.at(-1))) why = `every entry read holds ${v === tip ? "the tip" : "it"}, so none shows the move that brought it`;
    if (why || !arrival) return { work: at, why: `how ${at} came into HEAD ${head.slice(0, 10)} cannot be read from the main branch's reflog: ${why}, so a commit made on it by hand is not told from the task's` };
    // Only the reflog's verb is said, never the commit subject after it.
    const verb = arrival.subject.split(":")[0].slice(0, 40) || "no subject";
    // A merge made by a commit brought the value when it is in one of its later parents and not in its first, which
    // was main before it.
    let merged = false;
    if (MERGED.test(arrival.subject)) {
      const parents = (gitMaybe(["rev-list", "--parents", "-n", "1", arrival.hash], { cwd, absent: [128] }) ?? "").split(" ").slice(1);
      const first = parents[0] ? holds(v, parents[0]) : null;
      const later = parents.slice(1).map((c) => holds(v, c));
      if (first === null || later.includes(null)) return { refused: `how ${at} came into HEAD ${head.slice(0, 10)} cannot be read from the main branch's reflog: the merge ${arrival.hash.slice(0, 10)} cannot be read` };
      merged = !first && later.includes(true);
    }
    if (!merged && !MOVE.test(arrival.subject)) return { none: `${at} came into ${read?.name} by a commit made on it (${verb}, its reflog): HEAD holds none of the task's work` };
    return { work: at };
  };
  /** @param {{ work: string, why?: string }} r @param {string[]} commits @param {string} [was] */
  const found = (r, commits, was) => {
    const said = unread ?? r.why;
    return { work: r.work, head, commits, ...(said ? { unread: said } : {}), ...(was ? { was } : {}) };
  };
  if (step === "landed") {
    const r = valueOf(tip);
    if (!("work" in r)) return r;
    const l = listed(r.why !== undefined);
    return "refused" in l ? l : found(r, l.commits);
  }
  // The closed and stopped steps: the tip in HEAD first, then each value the branch held since its naming.
  /** @type {{ none: string } | undefined} */
  let first;
  if (inHead) {
    const r = valueOf(tip);
    if (!("none" in r)) return "work" in r ? found(r, []) : r;
    first = r;
  }
  const values = heldSince(cwd, task.branch, name, task.named);
  if ("refused" in values) return values;
  for (const v of values.values) {
    if (v === tip) continue;
    const has = holds(v, head);
    if (has === null) return { refused: `the task's branch ${name} was at ${v.slice(0, 10)}, which cannot be read against HEAD ${head.slice(0, 10)}` };
    if (!has) continue;
    const r = valueOf(v);
    if ("refused" in r) return r;
    if ("work" in r) return found({ work: `the task's branch ${name} was at ${v.slice(0, 10)}, which HEAD ${head.slice(0, 10)} holds: its work came into HEAD before the tip moved on to ${tip.slice(0, 10)}`, ...(r.why ? { why: r.why } : {}) }, [], v);
  }
  return first ?? { none: `no value ${own.replace(/ at [0-9a-f]+$/, "")} held since its worktree was named brought the task's work to HEAD ${head.slice(0, 10)}` };

  /** The task's commits, oldest first, for the landed step (above). @param {boolean} blindTip @returns {{ commits: string[] } | { refused: string }} */
  function listed(blindTip) {
    // Main's value before the oldest entry that holds task work. Task work is what the task's branch itself pointed
    // at: each value of its own reflog that is in HEAD and in none of the bounds below (every move of the branch into
    // main is to such a value). Main's reflog is read newest first until a value in one of the bounds; the oldest
    // entry holding one of those values is the first move of the task's work, and the entry just older than it, taken
    // only when it is in HEAD, bounds the range. A hand commit or another branch's move older than that is not the
    // task's; one between two moves of the task's work is read as the task's. With the branch's reflog empty or
    // unread, and where main's reflog cannot say the move, base and landings bound alone.
    /** @type {string | undefined} */
    let before;
    if (!blindTip) {
      const values = (gitMaybe(["reflog", "show", "--format=%H", String(task.branch), "--"], { cwd, absent: [128] }) ?? "").split("\n").filter((c) => /^[0-9a-f]{40,64}$/.test(c)).slice(0, LOG_MAX);
      /** @type {string[]} */
      const work = [];
      for (const v of new Set(values)) {
        if (holds(v, /** @type {string} */ (head)) !== true) continue;
        if (below.some((c) => holds(v, c) !== false)) continue;
        work.push(v);
      }
      let first = -1;
      walk: for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        for (const c of below) {
          const has = holds(e.hash, c);
          if (has === null) return { refused: `the commits ${own} brought cannot be listed: main's reflog entry ${e.hash.slice(0, 10)} cannot be read` };
          if (has) break walk;
        }
        if (work.some((v) => holds(v, e.hash) === true)) first = i;
      }
      const older = first === -1 ? undefined : entries[first + 1]?.hash;
      if (older && holds(older, /** @type {string} */ (head))) before = older;
    }
    const args = ["rev-list", `--max-count=${COMMITS_READ}`, /** @type {string} */ (head), ...[...below, ...(before ? [before] : [])].map((c) => `^${c}`), "--"];
    const r = gitRun(args, { cwd, walk: true });
    if (r.error || r.status !== 0) return { refused: `the commits ${own} brought cannot be listed: ${(r.error?.message ?? r.stderr).trim().split("\n")[0] || `git exit ${r.status}`}` };
    return { commits: r.stdout.split("\n").filter(Boolean).reverse() };
  }
}

/** What a refusal that cannot read the branch's history says when no step reads it again. */
const STUCK = "no step reads it again: the task stays open, and the closing names it (node journal-stuck-unreadable-task)";
/**
 * The next step of a refusal whose branch reflog is not the task's own: the reflog goes with a rename, so the branch
 * renamed away comes back under its name; a deleted branch's reflog is gone.
 * @param {string} name
 */
const backAgain = (name) => `if the task's branch was renamed away, move what is under ${name} now to another name and rename the task's branch back (\`git branch -m ${name} <other name> && git branch -m <its name now> ${name}\`), and write the step again; a deleted branch's reflog is gone, and then ${STUCK}`;

/** A reflog subject that puts another branch's reflog under this name: `git branch -m` or `-c` onto it. */
const ONTO = /^Branch: (renamed|copied) (\S+) to (\S+)$/;

/**
 * Each value the task's branch held from its naming on, newest first, by its own reflog: the entries down to the one
 * just past the oldest entry, in the reflog's order, stamped at or after the naming's second, which holds the value
 * the branch held then. Refused when the reflog cannot say: empty or unread, beginning after the naming (the branch
 * made again under its name, or the reflog cut), past LOG_MAX entries before reaching it, or holding, since the
 * naming, another branch renamed or copied onto this one (not this reflog's own round trip through other names, by
 * renames only);
 * the refusal names the next step, or says none reads it again.
 * @param {string} cwd @param {string} branch `refs/heads/<name>` @param {string} name @param {string | null} named
 * @returns {{ values: string[] } | { refused: string }}
 */
function heldSince(cwd, branch, name, named) {
  const second = named === null ? NaN : Math.floor(Date.parse(named) / 1000);
  if (Number.isNaN(second)) return { refused: `the journal holds no time for the naming of the task's branch ${name}, so what the branch held since cannot be read` };
  let text;
  try {
    text = gitMaybe(["reflog", "show", "--date=unix", "--format=%H %gd %gs", branch, "--"], { cwd, absent: [128] }) ?? "";
  } catch (err) {
    return { refused: `the reflog of the task's branch ${name} cannot be read (${/** @type {Error} */ (err).message.split("\n")[0]})` };
  }
  /** @type {{ hash: string, at: number, subject: string }[]} */
  const entries = [];
  for (const line of text.split("\n")) {
    const m = /^([0-9a-f]{40,64}) \S*@\{(\d+)\} ?(.*)$/.exec(line);
    if (m) entries.push({ hash: m[1], at: Number(m[2]), subject: m[3] });
  }
  if (!entries.length) return { refused: `the reflog of the task's branch ${name} is empty or unread, so what the branch held since its worktree was named cannot be read; ${STUCK}` };
  const read = entries.slice(0, LOG_MAX);
  // The window ends just past the oldest entry, in the reflog's own order, stamped at or after the naming's second
  // (whole seconds: every entry of that second may be after it): the entry past it holds the value the branch held
  // then. An entry stamped earlier than its place (a committer date set by hand, a clock stepped back) widens the
  // window, never cuts it. With none so stamped the branch has not moved since: its newest entry holds that value.
  let last = -1;
  for (let i = 0; i < read.length; i++) if (read[i].at >= second) last = i;
  const end = last === -1 ? 0 : last < read.length - 1 ? last + 1 : read[last].at === second && entries.length <= LOG_MAX ? last : -1;
  if (end === -1) {
    if (entries.length > LOG_MAX) return { refused: `the reflog of the task's branch ${name} holds more than ${LOG_MAX} entries since its worktree was named, so what the branch held then cannot be read; ${STUCK}` };
    return { refused: `the reflog of the task's branch ${name} begins at ${new Date(read[last].at * 1000).toISOString()}, after its worktree was named (${named}): a branch made again under the name, or a reflog cut since, so what the branch held before cannot be read; ${backAgain(name)}` };
  }
  // A rename or copy onto the branch brings that other branch's reflog, unless it is a rename and this same reflog
  // went out from the branch earlier by renames that lead back to it (a round trip through other names). A copy never
  // closes one: after it the original line goes on under its own name, which this reflog does not follow.
  const onto = read.slice(0, end).find((e, i) => {
    const m = ONTO.exec(e.subject);
    if (m === null || m[3] !== branch || m[2] === branch) return false;
    if (m[1] !== "renamed") return true;
    let from = m[2];
    for (const o of read.slice(i + 1)) {
      const n = ONTO.exec(o.subject);
      if (n === null || n[3] !== from) continue;
      if (n[1] !== "renamed") return true;
      if (n[2] === branch) return false;
      from = n[2];
    }
    return true;
  });
  if (onto) return { refused: `the reflog of the task's branch ${name} says another branch was ${onto.subject.startsWith("Branch: renamed") ? "renamed" : "copied"} onto it at ${new Date(onto.at * 1000).toISOString()}, after its worktree was named, so what the branch held before cannot be read; ${backAgain(name)}` };
  return { values: [...new Set(read.slice(0, end + 1).map((e) => e.hash))] };
}

/**
 * Why the task's commits refuse a landing, or null when commit-check passes each (replayCommits): past REPLAY_MAX, a
 * replay that cannot run, or a commit refused or not checked, the first few named with their lines.
 * @param {string} cwd @param {string[]} commits oldest first
 * @returns {string | null}
 */
function replayRefusal(cwd, commits) {
  if (commits.length > REPLAY_MAX) return `the moves to the task brought more than ${REPLAY_MAX} commits, past what a landing reads again with commit-check: move the main branch back, squash them on the task's branch (\`git reset --soft <base> && git commit\`, through the hook) and land again`;
  let res;
  try {
    res = replayCommits(cwd, commits);
  } catch (e) {
    return `its commits could not be checked again with commit-check: ${/** @type {Error} */ (e).message.split("\n")[0]}`;
  }
  if (!res.refused.length) return null;
  const named = res.refused.slice(0, 3).map((r) => `${r.commit.slice(0, 10)}: ${r.lines.join(" | ")}`).join("; ");
  const more = res.refused.length > 3 ? `; and ${res.refused.length - 3} more` : "";
  return `${res.refused.length} of the ${res.checked} commits the moves to the task brought fail commit-check as the commit-msg hook runs it (a commit made with --no-verify, -n, core.hooksPath, or by a cherry-pick, rebase, am or revert, which run no hook): ${named}${more}. The main branch holds them now: move it back to where it stood before the move, mend them on the task's branch through the hook, and land again`;
}

/**
 * Whether a landing may be written as done (`ennyn journal task <id> --step landed`, after the main branch moved): the
 * task's branch brought its work to HEAD (taskWork), and commit-check, run again on each of its commits as the
 * commit-msg hook runs it, passes every one (replayRefusal), with a test command set or not. Then HEAD's tree must hold a green run recorded before the branch
 * moved there. Read newest first over the runs on that tree: a red run decides; a green whole run answers, also one
 * made after the move (it tests the whole tree, whatever the branch held: `late` says so, as it says a reflog that
 * cannot date the move); a green fast run answers only when it started (a skip line: the run it rests on, by its end)
 * in a second before the move's, by the branch's reflog, and its base is in HEAD's history, and not while the newest
 * whole run on the tree is red: a narrower green does not answer for a wider red. A fast run after the move chose its
 * tests against the landed commit, whatever base it wrote. The reflog counts whole seconds, so a run started in the
 * move's own second counts as after it: a quick run chained right after the move is refused, and so is a run that
 * started and ended within the second before a move chained to it. With no test command set nothing can be recorded:
 * once taskWork gives work, unchecked, and the record is not read.
 * @param {string} cwd the repository's top @param {any} config
 * @param {Parameters<typeof taskWork>[1]} task as the journal holds it
 * @returns {{ ok: true, late?: string, unread?: string } | { unchecked: string, unread?: string } | { refused: string }}
 *   `unread`: what the main branch's reflog could not say of the task's work (taskWork)
 */
export function landingRecord(cwd, config, task) {
  const work = taskWork(cwd, task, "landed");
  // A task whose branch holds no commit of its own (an audit, a measurement, a branch reset onto main) is never
  // written landed, whatever moved main last: nothing of it is in main to land.
  if ("none" in work) return { refused: `${work.none}; a task with no commit of its own is not written landed: \`ennyn journal task ${task.id} --step closed --reason "<why>"\` closes it` };
  if ("refused" in work) return work;
  // Each commit the task brought, as the commit-msg hook would have read it: one made with no hook run (--no-verify, a
  // cherry-pick, the landing's own rebase) is read here, as it stands in HEAD (checks/commit-replay.mjs).
  const replayed = replayRefusal(cwd, work.commits);
  if (replayed) return { refused: replayed };
  // With no test command only the record goes unread: the branch's work is read above, as the closed step reads it.
  if (typeof config.commands.fastTest !== "string" && typeof config.commands.wholeTest !== "string") return { unchecked: "commands.fastTest and commands.wholeTest name no command", ...(work.unread ? { unread: work.unread } : {}) };
  const head = work.head;
  /** @param {{ late?: string }} o */
  const ok = (o) => ({ ok: /** @type {const} */ (true), ...o, ...(work.unread ? { unread: work.unread } : {}) });
  const tree = git(["rev-parse", `${head}^{tree}`], { cwd });
  const at = `the tree ${tree.slice(0, 12)} (HEAD ${head.slice(0, 10)})`;
  const movedSecond = movedAt(cwd, head);
  // A reflog that cannot date the move: no fast run can be shown to come before it, and a green whole run still answers.
  const moved = movedSecond ?? -Infinity;
  /** @type {Run[]} */
  let runs;
  try {
    runs = readRuns(cwd, config).runs;
  } catch (e) {
    return { refused: `${at} holds no green fast or whole run: the test record could not be read: ${/** @type {Error} */ (e).message.split("\n")[0]}` };
  }
  const mine = runs.filter((r) => r.tree === tree);
  const lastWhole = mine.filter((r) => r.kind === "whole").at(-1);
  /** @type {string | null} */
  let passed = null;
  for (let i = mine.length - 1; i >= 0; i--) {
    const r = mine[i];
    if (r.exit !== 0) return { refused: `${at} holds no green fast or whole run: its last run is red (${r.kind}, exit ${r.exit}, ${r.end})${tail}` };
    if (r.kind === "whole") {
      if (movedSecond === null) return ok({ late: `when the branch moved to HEAD cannot be read from its reflog; the green whole run on ${at} ended ${r.end}` });
      return Math.floor(Date.parse(r.skipOf ?? r.end) / 1000) > moved ? ok({ late: `the green whole run on ${at} ended ${r.end}, after the branch moved to HEAD` }) : ok({});
    }
    const began = Math.floor(Date.parse(r.skipOf ?? r.start) / 1000);
    if (lastWhole && lastWhole.exit !== 0) return { refused: `${at}: its newest whole run is red (exit ${lastWhole.exit}, ${lastWhole.end}), and a fast run does not answer for it${tail}` };
    if (!(r.base && within(cwd, r.base, head))) passed ??= "its green fast runs chose their tests against a commit outside HEAD's history";
    else if (movedSecond === null) passed ??= "when the branch moved to HEAD cannot be read from its reflog, so no fast run can be shown to come before the move";
    else if (began >= moved) passed ??= `its green fast runs started after the branch moved to HEAD (${new Date(moved * 1000).toISOString()}), or in its second, so they chose their tests against the landed commit`;
    else return ok({});
  }
  const found = passed ?? (runs.length ? `no run is recorded on it; the newest is a ${runs[runs.length - 1].kind} run on the tree ${runs[runs.length - 1].tree.slice(0, 12)}` : "the record holds no run");
  return { refused: `${at} holds no green fast or whole run: ${found}${tail}` };
}

/**
 * A worktree path as the landing compares it: resolved against `cwd`, then its real path as the file system names it
 * (`realpathSync.native`: one APFS folder under another case or Unicode form is one path), or the resolved path when
 * that cannot be read (a worktree that is gone). The journal compares and stores a task's worktree the same way.
 * @param {string} cwd @param {string} p
 */
export const worktreePath = (cwd, p) => realOrSelf(resolve(cwd, p));

/**
 * The repository's worktrees, the main checkout first: each one's real path (worktreePath), its HEAD and its branch
 * (`refs/heads/<name>`; null when detached), read from `git worktree list` at `cwd` (core/git.mjs worktreeList), no
 * git run in those folders. A list git cannot tell apart (a path holding a line feed, on a git without -z) throws a
 * RangeError saying so.
 * @param {string} cwd
 * @returns {{ path: string, head: string | null, branch: string | null }[]}
 */
export function worktreeEntries(cwd) {
  const list = worktreeList(cwd);
  if ("refused" in list) throw new RangeError(list.refused);
  return list.worktrees.map((w) => ({ path: realOrSelf(w.path), head: w.head, branch: w.branch }));
}

/**
 * A path's real path, or the path itself when that cannot be read; a name holding a byte that is not UTF-8 (a lone
 * surrogate, as nameText gives it) stays as it is, since Node would write U+FFFD for that byte and reach another file.
 * @param {string} p
 */
function realOrSelf(p) {
  if (/\p{Cs}/u.test(p)) return p;
  try {
    return realpathSync.native(p);
  } catch {
    return p;
  }
}

/**
 * What a push of HEAD needs, read from the commits it sends (`@{upstream}..HEAD`, by their net change): a path the
 * code globs match needs a green whole run on HEAD's tree, any other change a green fast (or whole) one. It fetches
 * the upstream remote first, unless `fetch` is false, and a branch behind its upstream gets no need: it rebases first.
 * @param {string} cwd the repository's top @param {any} config @param {{ fetch?: boolean }} [opts]
 * @returns {{ unmeasured: string } | { upstream: string, fetched: string | null, behind: number, ahead: number, need: "fast" | "whole" | null, code: string | null, tree: string, last: Run | null, red: Run | null, met: boolean }}
 *   `upstream`: the full ref the push goes to, whose `..HEAD` is what it sends (commits.* reads the same range);
 *   `fetched`: null when the fetch ran, else why not; `need` null with nothing to push; `red`: the last red run on the tree
 */
export function pushNeeds(cwd, config, { fetch = true } = {}) {
  const ref = gitMaybe(["symbolic-ref", "-q", "HEAD"], { cwd, absent: [1] });
  if (!ref) return { unmeasured: "HEAD is on no branch" };
  const branch = ref.replace(/^refs\/heads\//, "");
  const remote = gitMaybe(["config", "--get", `branch.${branch}.remote`], { cwd, absent: [1] });
  const upstream = git(["for-each-ref", "--format=%(upstream)", ref], { cwd });
  if (!upstream || !remote) return { unmeasured: "the branch has no upstream" };
  // What a bare push sends is read against where it goes: another remote (remote.pushDefault, branch.<b>.pushRemote)
  // or a destination git cannot name leaves the upstream saying nothing of it.
  const goes = gitMaybe(["rev-parse", "--symbolic-full-name", "@{push}"], { cwd, absent: [128] });
  if (goes !== upstream) return { unmeasured: `a bare git push goes ${goes ? `to ${goes}` : "where git cannot name (@{push})"}, not to the upstream ${upstream}` };
  /** @type {string | null} */
  let fetched = fetch ? null : "not asked";
  // A local upstream (remote ".") has nothing to fetch.
  if (fetch && remote !== ".") {
    try {
      git(["fetch", "--quiet", "--no-tags", "--no-recurse-submodules", remote], { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, walk: true });
    } catch (e) {
      fetched = String(/** @type {Error & { stderr?: unknown }} */ (e).stderr || /** @type {Error} */ (e).message).trim().split("\n")[0];
    }
  }
  if (!gitMaybe(["rev-parse", "--verify", "-q", upstream], { cwd, absent: [1] })) return { unmeasured: `the upstream ${upstream} is not there` };
  const count = (/** @type {string} */ range) => {
    const n = git(["rev-list", "--count", range], { cwd, walk: true });
    if (!/^\d+$/.test(n)) throw new Error(`git rev-list --count printed no count: ${JSON.stringify(n.slice(0, 80))}`);
    return Number(n);
  };
  const behind = count(`HEAD..${upstream}`);
  const ahead = count(`${upstream}..HEAD`);
  const tree = git(["rev-parse", "HEAD^{tree}"], { cwd });
  // --ignore-submodules=none: under `diff.ignoreSubmodules` or `.gitmodules` `ignore = all` git leaves a submodule
  // bump out of the list (git 2.56.0, `test/cli.test.mjs` "cli: push-check names a submodule bump"), and the push
  // would need less than it sends.
  const paths = ahead ? git(["diff", "--no-renames", "--ignore-submodules=none", "--name-only", "-z", upstream, "HEAD", "--"], { cwd, walk: true }).split("\0").filter(Boolean) : [];
  const code = paths.find((p) => matchAny(p, config.push.codeGlobs)) ?? null;
  // Commits whose net change is nothing still send commits: a fast run on that tree.
  const need = behind || !ahead ? null : code === null ? "fast" : "whole";
  const runs = need ? readRuns(cwd, config).runs : [];
  const at = git(["rev-parse", `${upstream}^{commit}`], { cwd });
  const last = need ? lastRun(runs, tree, need, (base) => within(cwd, base, at)) : null;
  // Any red run on this tree, of either kind and whatever its base: the caller's --tested word does not stand against it.
  const red = runs.filter((r) => r.tree === tree && r.exit !== 0).at(-1) ?? null;
  return { upstream, fetched, behind, ahead, need, code, tree, last, red, met: need !== null && last !== null && last.exit === 0 };
}
