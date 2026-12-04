/**
 * The cycle's journal: the state of a cycle as it goes, in the state dir, one file per work tree (see treeFile), so a
 * session that compacted, or a new one, starts from a file and not from a summary. The orchestrator writes it with
 * `ennyn journal <event>`, never by hand: a hand edit is what compaction lost.
 *
 * It is a log of events, one JSON line each, appended in one write (core/files.mjs writeState `append`), and its state
 * is the fold of its lines. Two writers at once lose nothing (measured: 2 x 400 appends kept 800; a read, change and
 * rename of one JSON file kept 402). `start` begins a cycle and replaces the file whole; the HEAD and the time it
 * began are the tree's start record's (`ennyn leftovers --start`), never a second record: `start` refuses without one.
 * A line that does not read as an event is counted and said, never folded.
 */

import { READ_LIMIT, readRegular, readTail, writeState } from "../core/files.mjs";
import { gitMaybe, repoPath, stateRoot } from "../core/git.mjs";
import { UNSHOWN, shown } from "../core/i18n.mjs";
import { readStart, startPath, treeFile } from "../metrics/leftovers.mjs";
import { landingRecord, taskWork, worktreeEntries, worktreePath } from "../checks/test-runs.mjs";

/**
 * The steps of a task, in order; the percent counts them, never time. A task ends landed, closed when it brought no
 * commit of its own (an audit, a measurement), or stopped when it ends without landing its work (the failure count
 * stopped it): closed and stopped count as ended, as landed does.
 */
export const STEPS = /** @type {const} */ (["planned", "brief", "author", "review", "landing", "landed", "closed", "stopped"]);
/** The steps that end a task: its worktree is not replaced after them, and none follows another. */
const ENDS = ["landed", "closed", "stopped"];
/** The ending steps that name their reason. */
const REASONED = ["closed", "stopped"];

/** The most bytes of a journal read: a cycle writes a few hundred lines. */
export const JOURNAL_LIMIT = 1024 * 1024;

/** The most bytes of the line the SessionStart hook gives after compaction, /clear or at startup (adapters/claude-code/hooks/conversation-style.mjs). */
export const CYCLE_LINE_MAX = 512;

/** A task or node id: what a line of the hook may name. */
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const TEXT_MAX = 300;
const ROUND_MAX = 9;
const COMMIT = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/;
const BRANCH = /^refs\/heads\/\S+$/;
/** The most characters of one value a refusal shows whole; a longer one is shown by its start and end. */
const VALUE_SHOWN = 400;

/**
 * @typedef {{ node: string | null, worktree: string | null, branch: string | null, base: string | null, head: string | null,
 *   step: typeof STEPS[number], round: number, reason: string | null, unread: boolean, landedAt: string | null, namedAt: string | null,
 *   formerly: { worktree: string | null, branch: string, base: string, namedAt: string | null }[], at: string }} Task
 *   `branch` and `base`: the worktree's branch and the merge base of its tip and HEAD when the worktree was named (null
 *   in a journal written before they were recorded); `head`: HEAD when the task was written landed; `reason`: why a
 *   closed task brought no commit, or why a stopped one stopped, while it is so; `unread`: the task was written stopped
 *   with its branch unread (`--unread`: taskWork could not read whether its work came into HEAD); `landedAt`: the time of the task's first landed line, which a
 *   later event does not move (`at` is the last line's); `formerly`: each branch the task was named on before
 *   a later name replaced it, with its worktree, base and naming time (closed and stopped read them too, so a new name
 *   never hides work that reached HEAD); `namedAt`: the time of the line that recorded `branch` (the
 *   closed and stopped steps read the branch's reflog from then on)
 * @typedef {{ cycle: number, at: string, startAt: string, release: string | null, findings: string | null,
 *   order: string[], tasks: Record<string, Task>, waits: string | null, closed: string | null }} JournalState
 */

/** The journal of the work tree at `top`. @param {string} top @param {string} stateDir @param {NodeJS.ProcessEnv} [env] */
export const journalFile = (top, stateDir, env) => treeFile(top, stateDir, "cycle-journal", ".jsonl", env);

/** @param {unknown} v */
const text = (v) => typeof v === "string" && v.length > 0 && v.length <= TEXT_MAX && !UNSHOWN.test(v);
/** @param {unknown} v */
const id = (v) => typeof v === "string" && ID.test(v);

/**
 * Why an event is no event of the journal; null when it is one. The writer and the reader ask the same.
 * @param {any} e
 * @returns {string | null}
 */
export function eventProblem(e) {
  if (!e || typeof e !== "object" || e.v !== 1 || typeof e.at !== "string" || Number.isNaN(Date.parse(e.at))) return "no event of this version";
  if (e.ev === "start") {
    if (!Number.isInteger(e.cycle) || e.cycle < 1 || e.cycle > 9999) return "the cycle is a number from 1 to 9999";
    if (typeof e.startAt !== "string") return "start names no start record";
    if (e.release !== null && !id(e.release)) return "the release is a node id";
    if (e.findings !== null && !text(e.findings)) return `the findings path is text of at most ${TEXT_MAX} characters`;
    if (!Array.isArray(e.tasks) || !e.tasks.every(id) || new Set(e.tasks).size !== e.tasks.length) return "the tasks are distinct ids";
    return null;
  }
  if (e.ev === "task") {
    if (!id(e.id)) return "a task id is letters, digits, dot, dash and underscore, at most 80";
    if (e.node !== undefined && !id(e.node)) return "the node is a node id";
    if (e.worktree !== undefined && !text(e.worktree)) return `the worktree is a path of at most ${TEXT_MAX} characters`;
    if (e.replaces !== undefined && (e.worktree === undefined || !text(e.replaces))) return "a replaced worktree is a path, beside the new one";
    if ((e.branch === undefined) !== (e.base === undefined) || (e.branch !== undefined && (e.worktree === undefined || !text(e.branch) || !BRANCH.test(e.branch) || typeof e.base !== "string" || !COMMIT.test(e.base)))) return "a branch is refs/heads/<name>, beside its worktree and the commit it was named on";
    if (e.head !== undefined && (e.step !== "landed" || typeof e.head !== "string" || !COMMIT.test(e.head))) return "a landing's HEAD is a commit, on the landed step";
    if (e.step !== undefined && !STEPS.includes(e.step)) return `the step is one of ${STEPS.join(", ")}`;
    if (REASONED.includes(e.step) !== (e.reason !== undefined) || (e.reason !== undefined && !text(e.reason))) return `the closed and stopped steps, and only they, name their reason: one line of at most ${TEXT_MAX} characters`;
    if (e.unread !== undefined && (e.unread !== true || e.step !== "stopped")) return "--unread goes with the stopped step alone";
    if (e.round !== undefined && !(Number.isInteger(e.round) && e.round >= 0 && e.round <= ROUND_MAX)) return `the round is a number from 0 to ${ROUND_MAX}`;
    return null;
  }
  if (e.ev === "wait") return e.text === null || text(e.text) ? null : `what waits is one line of at most ${TEXT_MAX} characters`;
  if (e.ev === "close") return null;
  return "no event of this version";
}

/**
 * The journal's state: null when there is none. `bad` counts the lines that did not read as events (a line cut short
 * by a write that failed, one written by hand); `error` says why the file could not be read at all.
 * @param {string} top @param {string} path
 * @returns {{ state: JournalState | null, bad: number, error?: string }}
 */
export function readJournal(top, path) {
  /** @type {Buffer | null} */
  let bytes;
  try {
    bytes = readRegular(stateRoot(top, path), path, { limit: JOURNAL_LIMIT });
  } catch (e) {
    return { state: null, bad: 0, error: /** @type {Error} */ (e).message };
  }
  if (bytes === null) return { state: null, bad: 0 };
  /** @type {JournalState | null} */
  let state = null;
  let bad = 0;
  for (const line of bytes.toString("utf8").split("\n")) {
    if (!line) continue;
    /** @type {any} */
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      e = null;
    }
    // Events before the first start belong to no cycle.
    if (eventProblem(e) !== null || (!state && e.ev !== "start")) {
      bad++;
      continue;
    }
    if (e.ev === "start") {
      const tasks = Object.fromEntries(e.tasks.map((/** @type {string} */ t) => [t, { node: null, worktree: null, branch: null, base: null, head: null, step: "planned", round: 0, reason: null, unread: false, landedAt: null, namedAt: null, formerly: [], at: e.at }]));
      state = { cycle: e.cycle, at: e.at, startAt: e.startAt, release: e.release, findings: e.findings, order: [...e.tasks], tasks, waits: null, closed: null };
    } else if (!state) continue;
    else if (e.ev === "task") {
      if (!Object.hasOwn(state.tasks, e.id)) {
        state.order.push(e.id);
        state.tasks[e.id] = { node: null, worktree: null, branch: null, base: null, head: null, step: "planned", round: 0, reason: null, unread: false, landedAt: null, namedAt: null, formerly: [], at: e.at };
      }
      const t = state.tasks[e.id];
      // A stopped task takes no later step, as the writer refuses: a line that gives it one (an older Ennyn's writer,
      // which reads no stopped line) is not folded.
      if (t.step === "stopped" && e.step !== undefined && e.step !== "stopped") {
        bad++;
        continue;
      }
      // Read before this line's step: a line that names a worktree and the landing at once is still taken.
      const open = t.head === null && !ENDS.includes(t.step);
      for (const k of /** @type {const} */ (["node", "step", "round"])) if (e[k] !== undefined) /** @type {any} */ (t)[k] = e[k];
      if (e.step !== undefined) [t.reason, t.unread] = [e.reason ?? null, e.unread === true];
      if (e.step === "landed" && t.landedAt === null) t.landedAt = e.at;
      // A task's worktree and branch change only before it lands, and only from an event that names the one it
      // replaces as stored (writeEvent writes it so), or, for a name with no branch (a journal written before branches
      // were recorded), the same name again; a line that does neither is not folded.
      if (e.worktree !== undefined && open && (t.worktree === null || e.replaces === t.worktree || (t.branch === null && e.worktree === t.worktree))) {
        if (t.branch !== null && t.base !== null && e.branch !== t.branch) t.formerly.push({ worktree: t.worktree, branch: t.branch, base: t.base, namedAt: t.namedAt });
        t.worktree = e.worktree;
        [t.branch, t.base] = [e.branch ?? null, e.base ?? null];
        t.namedAt = e.branch === undefined ? null : e.at;
      }
      if (e.head !== undefined) t.head = e.head;
      t.at = e.at;
    } else if (e.ev === "wait") state.waits = e.text;
    else if (e.ev === "close") state.closed = e.at;
  }
  return { state, bad };
}

/**
 * The work tree's top, the journal's path and its state; outside a repository, throws.
 * @param {{ cwd: string, config: any, env?: NodeJS.ProcessEnv }} opts
 */
export function journalAt({ cwd, config, env = process.env }) {
  const top = repoPath("--show-toplevel", { cwd, env });
  if (!top) throw new Error("not in a git repository");
  const path = journalFile(top, config.paths.stateDir, env);
  return { top, path, ...readJournal(top, path) };
}

/**
 * Writes one event to the journal of the work tree at `cwd`. `start` needs no open cycle and a start record of this
 * cycle (noted at the current HEAD, newer than the one the last journal began from), and replaces the journal; every
 * other event needs an open cycle, `wait` a started one, and is appended. An event that is not one (asked again with
 * the worktree's real path, branch and base in it, as the reader asks), a journal that cannot be read, or a line
 * that would take the journal past JOURNAL_LIMIT writes nothing; nor does a task event naming a worktree that is no
 * linked worktree of this repository on a branch of its own, one another task names (by real path or branch), or one
 * other than the task's once its branch is recorded (a task's worktree is named once; a name a journal written before
 * branches were recorded holds is named again, which records them); nor a task's `landed` step while no worktree was
 * journaled before it, HEAD does not hold the work of the branch recorded with it, or its tree holds no green test run
 * from before the move (landingRecord); `landing` says a record not looked for, or a whole run made after the move;
 * nor a task's `closed` step (it names its reason) unless the branch recorded with its worktree brought nothing of its
 * own to HEAD (taskWork); nor a task's `stopped` step (it names its reason) unless the journal reads that its work is not in HEAD
 * (taskWork: no value the branch held since its naming brings work), or, with `unread`, unless that reading of its
 * recorded branch, or of one it was named on before, refuses (cannot be read) and none reads work, nor any later step of a stopped task, nor a worktree for one; a task has one ending, landed, closed or stopped. A stopped task's worktree and
 * branch may be named by another task.
 * @param {{ cwd: string, config: any, event: Record<string, unknown>, env?: NodeJS.ProcessEnv, now?: Date }} opts
 * @returns {{ path: string, state: JournalState, landing?: { unchecked?: string, late?: string, unread?: string } }}
 */
export function writeEvent({ cwd, config, event, env = process.env, now = new Date() }) {
  const { top, path, state, error } = journalAt({ cwd, config, env });
  /** @type {any} */
  const e = { v: 1, at: now.toISOString(), ...event };
  if (error) throw new Error(`the cycle journal could not be read: ${error}; nothing replaces it unseen: look at ${path}`);
  if (e.ev === "start") {
    // A cycle that runs keeps its journal: a second start (after a compaction) would erase every step and round.
    if (state && !state.closed) throw new RangeError(`cycle ${state.cycle} is open in this work tree: \`ennyn journal close\` ends it before a new start`);
    const recordPath = startPath(top, config.paths.stateDir, env);
    const start = readStart(top, recordPath, READ_LIMIT);
    if (start && "bad" in start) throw new RangeError(`${recordPath} is no start record: ${start.bad}; run \`ennyn leftovers --start\` again`);
    if (!start || !("record" in start) || start.record.top !== top) throw new RangeError("no start record for this work tree: run `ennyn leftovers --start` first, so the journal names the HEAD the cycle began at");
    // An earlier cycle's record: HEAD has moved since it was noted, or the last journal began from it.
    const head = gitMaybe(["rev-parse", "--verify", "-q", "HEAD^{commit}"], { cwd: top, env, absent: [1] });
    if (start.record.head !== head || (state && Date.parse(start.record.at) <= Date.parse(state.startAt))) throw new RangeError(`the start record (HEAD ${start.record.head.slice(0, 10)}, ${start.record.at}) is an earlier cycle's: run \`ennyn leftovers --start\` again at this HEAD`);
    e.startAt = start.record.at;
  } else if (!state || (state.closed && e.ev !== "wait")) {
    // What waits for the user still changes after the close (the closing asks for the push then): `wait` alone goes on.
    throw new RangeError("no open cycle in this work tree: `ennyn journal start` first");
  }
  const problem = eventProblem(e);
  if (problem) throw new RangeError(problem);
  // A task's worktree is named when it is made, and the journal records its branch and the merge base of the branch's
  // tip and HEAD then: the landing reads that branch, never the worktree, so a worktree removed, re-added detached or
  // reset tells it nothing (landingRecord). Only a linked worktree on a branch of its own is named: not the main
  // checkout, this work tree, a detached one, one on this work tree's branch, nor another task's worktree or branch.
  // A name is replaced only before the task lands, in an event of its own that says which it `replaces` (a name given
  // to the wrong task is mended so); the landing's checks hold whatever branch is named. The same worktree a journal
  // written before branches were recorded names is named again to record its branch, also after the move: its base
  // is then read against the main branch as it was before the move that brought the tip (its reflog).
  const t = e.ev === "task" ? state?.tasks[e.id] : undefined;
  const named = t?.worktree ?? null;
  const landed = e.ev === "task" && e.step === "landed";
  // The step that ends the task, landed, closed or stopped: each reads the branch named before it, never one named with it.
  const ends = e.ev === "task" && ENDS.includes(e.step) ? /** @type {string} */ (e.step) : null;
  if (e.ev === "task") for (const k of ["branch", "base", "head", "replaces"]) delete e[k];
  if (ends && t && ENDS.includes(t.step) && t.step !== ends) throw new RangeError(`task ${e.id} is not ${ends}: it is ${t.step}${t.reason ? ` (${t.reason})` : ""}; a task has one ending: landed, closed or stopped`);
  if (ends && t?.head && ends !== "landed") throw new RangeError(`task ${e.id} is not ${ends}: it is landed on ${t.head.slice(0, 10)}; a task has one ending: landed, closed or stopped`);
  // A stopped task stays stopped: its worktree and branch may be another task's since (below), and work sent round
  // again is a new task, which may name them.
  if (e.ev === "task" && t?.step === "stopped" && e.step !== undefined && e.step !== "stopped") throw new RangeError(`task ${e.id} is stopped${t.reason ? ` (${t.reason})` : ""}: a stopped task takes no later step; work sent round again is a new task, \`ennyn journal task <new id> --worktree <path>\`, which may name the stopped task's worktree and branch`);
  if (e.ev === "task" && e.worktree !== undefined) {
    const said = ends ? `task ${e.id} is not ${ends}` : named === null ? `task ${e.id} is given no worktree` : `task ${e.id} keeps its worktree`;
    const was = named === null ? null : worktreePath(top, named);
    if (named === null && ends === "stopped") throw new RangeError(`${said}: the journal names no worktree for the task, and the stopped step names none: \`ennyn journal task ${e.id} --step stopped --reason "<why>"\` writes it without one${t && ENDS.includes(t.step) ? "" : ", or the worktree is named first, in an event of its own"}`);
    if (named === null && ends) throw new RangeError(`${said}: the journal names no worktree for the task before its ${ends} step: \`ennyn journal task ${e.id} --worktree <path>\` names it when the worktree is made`);
    const real = worktreePath(top, e.worktree);
    if (named !== null && t?.branch && was === real) delete e.worktree;
    else {
      if (ends) throw new RangeError(`${said}: the journal names ${named} as its worktree${t?.branch ? `, on the branch ${t.branch.slice(11)}` : " with no branch (written before branches were recorded)"}, and the ${ends} event names no other: \`ennyn journal task ${e.id} --worktree <path>\` names it, in an event of its own`);
      if (t?.head || (t && ENDS.includes(t.step))) throw new RangeError(`${said}: the task is ${t?.head ? "landed" : t?.step} ${named === null ? "with no worktree" : `on ${named}`}; a ${t?.head ? "landed" : t?.step} task's worktree is ${named === null ? "never named: work sent round again is a new task" : "not replaced"}`);
      const [main, ...linked] = worktreeEntries(top);
      const here = worktreePath(top, ".");
      const own = linked.find((w) => w.path === real);
      const why = real === main?.path ? "the main checkout" : real === here ? "the work tree the journal is in" : !own ? "no worktree of this repository" : !own.branch ? "a detached worktree, on no branch" : null;
      if (why) throw new RangeError(`${said}: ${e.worktree} is ${why}; a task's worktree is a linked one on a branch of its own, named when it is made`);
      const branch = /** @type {string} */ (own?.branch);
      const mine = [main, ...linked].find((w) => w.path === here)?.branch ?? null;
      if (branch === mine) throw new RangeError(`${said}: ${e.worktree} is on ${branch.slice(11)}, the branch this work tree is on, which every landing moves`);
      // A stopped task holds its names no more: it takes no later step, so its worktree and branch are free to reuse.
      const other = state ? state.order.find((o) => o !== e.id && state.tasks[o].step !== "stopped" && (state.tasks[o].branch === branch || (state.tasks[o].worktree !== null && worktreePath(top, /** @type {string} */ (state.tasks[o].worktree)) === real))) : undefined;
      if (other !== undefined) {
        const held = state?.tasks[other];
        // Only an open task's name can be mended or freed; a landed or closed task keeps its own.
        const ended = held?.head ? "landed" : held && ENDS.includes(held.step) ? held.step : null;
        const advice = ended ? `; a ${ended} task keeps its names: make this task's worktree on another path and branch` : `; a name given to the wrong task is mended first, \`ennyn journal task ${other} --worktree <its own path>\`, and a task that stopped is written so first, \`ennyn journal task ${other} --step stopped --reason "<why>"\`, which frees its names`;
        throw new RangeError(`${said}: ${e.worktree} is the worktree, or ${branch.slice(11)} the branch, of task ${other} in this journal; each task names its own${advice}`);
      }
      // The same worktree an older journal named, once main holds its tip: the merge base with the main branch as it
      // was before the move that brought the tip, read from that branch's reflog (newest first).
      let against = "HEAD";
      if (was === real && !t?.branch) {
        const tip = gitMaybe(["rev-parse", "--verify", "-q", `${branch}^{commit}`], { cwd: top, env, absent: [1] });
        const ref = gitMaybe(["symbolic-ref", "-q", "HEAD"], { cwd: top, env, absent: [1] }) ?? "HEAD";
        const log = gitMaybe(["reflog", "show", "--format=%H", ref, "--"], { cwd: top, env, absent: [128] }) ?? "";
        const before = tip ? log.split("\n").slice(0, 200).find((c) => /^[0-9a-f]{40,64}$/.test(c) && gitMaybe(["merge-base", "--is-ancestor", tip, c], { cwd: top, env, absent: [1] }) === null) : undefined;
        if (before) against = before;
      }
      const base = gitMaybe(["merge-base", branch, against], { cwd: top, env, absent: [1] });
      if (!base) throw new RangeError(`${said}: the branch ${branch.slice(11)} of ${e.worktree} has no commit in common with HEAD`);
      // The stored spelling is what the fold compares, so an older journal's spelled path is named as replaced too.
      if (named !== null && named !== real) e.replaces = named;
      Object.assign(e, { worktree: real, branch, base });
    }
  }
  // A task lands once HEAD holds its branch's work and HEAD's tree a green run recorded before the move
  // (checks/test-runs.mjs landingRecord); the landing records HEAD, so no later task lands on it again.
  /** @type {{ unchecked?: string, late?: string, unread?: string } | undefined} */
  let landing;
  // Every earlier landing of another task, by the HEAD it recorded; one an older journal wrote with none by its first
  // landed line's time (never a later event's), which taskWork reads against the main branch's reflog.
  const earlier = !ends ? [] : landingsBefore(state, e.id);
  const work = { id: e.id, worktree: named, branch: t?.branch ?? null, base: t?.base ?? null, named: t?.namedAt ?? null, landed: earlier };
  // A task with no commit of its own is closed, with its reason, once its branch brought nothing of its own to HEAD;
  // a stopped task never landed, written so only while the journal reads that its work is not in HEAD (with no
  // worktree named there is no work to read). Both by the reading the landing goes by (taskWork), of every value the
  // branch held since its naming.
  // `--unread` is the way out for a task whose branch no reading can read (gone, made again, a reflog cut, a copy onto
  // it), which no ending would take otherwise: written stopped, saying so, only where that reading refused. Work it reads
  // in HEAD refuses still, and a branch it reads is written without the flag.
  const blind = e.unread === true;
  if (blind && named === null) throw new RangeError(`task ${e.id} is not stopped --unread: the journal names no worktree for the task, so there is no branch to read: write the stopped step without --unread`);
  if (blind && !t?.branch) throw new RangeError(`task ${e.id} is not stopped --unread: the journal names ${named} with no branch (a journal written before branches were recorded), which naming it again reads: \`ennyn journal task ${e.id} --worktree ${named}\``);
  if (ends === "closed" || (ends === "stopped" && named !== null)) {
    const res = taskWork(top, work, ends);
    const rule = ends === "closed" ? "a task is closed only when its branch brought nothing of its own to HEAD" : "a task is written stopped only while the journal reads that its work is not in HEAD";
    const way = ends === "stopped" ? "; `--unread` writes it stopped all the same, saying the journal could not read its branch" : "";
    let unread = false;
    if ("refused" in res) {
      if (!blind) throw new RangeError(`task ${e.id} is not ${ends}: ${res.refused}; ${rule}${way}`);
      unread = true;
    } else if ("work" in res) throw landedNot(e.id, ends, res);
    // Every branch a later name replaced is read the same way (the stopped step's reading: its tip anywhere): a new
    // name never hides work that reached HEAD. Such a task ends landed, by its current branch, or stays open.
    for (const f of /** @type {Task} */ (t).formerly) {
      const was = taskWork(top, { ...work, worktree: f.worktree, branch: f.branch, base: f.base, named: f.namedAt }, "stopped");
      const before = `the branch ${f.branch.slice(11)} it was named on before${f.worktree ? ` (worktree ${f.worktree})` : ""}`;
      if ("refused" in was) {
        if (!blind) throw new RangeError(`task ${e.id} is not ${ends}: ${before}: ${was.refused}; ${rule}, also on each branch it was named on${way}`);
        unread = true;
        continue;
      }
      if ("work" in was) throw new RangeError(`task ${e.id} is not ${ends}: ${before}: ${was.unread ? `${was.unread}; so ` : ""}${was.was ? was.work : `${was.work} brought work to HEAD ${was.head.slice(0, 10)}`}; a task whose replaced branch's work is in HEAD ends landed or stays open: say which task that work belongs to`);
    }
    if (blind && !unread) throw new RangeError(`task ${e.id} is not stopped --unread: the journal reads its branch${t?.formerly.length ? ", and each it was named on before" : ""}${"none" in res ? ` (${res.none})` : ""}: write the stopped step without --unread`);
  }
  if (landed) {
    const res = landingRecord(top, config, work);
    if ("refused" in res) throw new RangeError(`task ${e.id} is not landed: ${res.refused}`);
    landing = "unchecked" in res ? { unchecked: res.unchecked, unread: res.unread } : res.late || res.unread ? { late: res.late, unread: res.unread } : undefined;
    const head = gitMaybe(["rev-parse", "--verify", "-q", "HEAD^{commit}"], { cwd: top, env, absent: [1] });
    if (head) e.head = head;
  }
  // The worktree's real path, its branch and base are added after the first look: the line is asked again as the
  // reader will ask it, so no line is written that the fold drops (a branch name or real path past what a line holds).
  // A refusal there names what the resolving gave, shown as a report line shows a value (quoted and escaped when it
  // holds a character a line cannot show, cut to its start and end past VALUE_SHOWN).
  const written = eventProblem(e);
  if (written) {
    const what = [];
    if (e.ev === "task" && e.worktree !== undefined && !text(e.worktree)) what.push(`its real path ${shown(e.worktree, { name: true, max: VALUE_SHOWN }).text}`);
    if (e.ev === "task" && typeof e.branch === "string" && (!text(e.branch) || !BRANCH.test(e.branch))) what.push(`its branch ${shown(e.branch.replace(/^refs\/heads\//, ""), { name: true, max: VALUE_SHOWN }).text}`);
    throw new RangeError(`${e.ev === "task" ? `task ${e.id}: ` : ""}${written}${what.length ? `: the worktree ${shown(String(event.worktree), { name: true, max: VALUE_SHOWN }).text} has ${what.join(" and ")}` : ""}`);
  }
  const line = JSON.stringify(e) + "\n";
  const root = stateRoot(top, path);
  // A line past the read cap would leave a journal no call can read: refused before it is written. Two writers at
  // once may both pass this look; the reader then says the file is past its cap, and nothing is lost.
  const size = e.ev === "start" ? 0 : (readTail(root, path, 0)?.size ?? 0);
  if (size + Buffer.byteLength(line) + 1 > JOURNAL_LIMIT) throw new RangeError(`the journal would pass its ${JOURNAL_LIMIT} bytes (${path} holds ${size})`);
  writeState(root, path, line, e.ev === "start" ? "replace" : "append");
  const after = readJournal(top, path).state;
  if (!after) throw new Error(`${path} holds no cycle after the write`);
  return { path, state: after, landing };
}

/**
 * Every landing of a task other than `id`, by the HEAD it recorded, or for one an older journal wrote with none, its
 * first landed line's time (never a later event's), which taskWork reads against the main branch's reflog.
 * @param {JournalState | null} state @param {string} id
 */
const landingsBefore = (state, id) => (!state ? [] : state.order.flatMap((o) => { const x = state.tasks[o]; return o !== id && (x.head || x.landedAt) ? [{ id: o, head: x.head, at: x.landedAt ?? x.at }] : []; }));

/**
 * The refusal of an ending other than landed for a task whose work HEAD holds: by its tip, or by a value it held before
 * it moved on (`was`).
 * @param {string} id @param {string} step @param {{ work: string, head: string, unread?: string, was?: string }} res
 */
const landedNot = (id, step, res) => {
  const so = res.unread ? `${res.unread}; so ` : "";
  if (res.was) return new RangeError(`task ${id} is not ${step}: ${so}${res.work}; it is written landed once the branch's tip is back at its work in HEAD`);
  return new RangeError(`task ${id} is not ${step}: ${res.unread ? `${so}${res.work} reads as bringing` : `${res.work} brought`} the task's work to HEAD ${res.head.slice(0, 10)}: it is landed, \`ennyn journal task ${id} --step landed\``);
};

/**
 * What `ennyn status` says, counted from files only: the journal, the start record, the release node's needs.
 * @param {{ state: JournalState, start: { head: string, at: string } | null, release: { done: number, total: number } | null, now: Date }} opts
 */
export function statusOf({ state, start, release, now }) {
  const tasks = state.order.map((t) => ({ id: t, ...state.tasks[t] }));
  const landed = tasks.filter((t) => t.step === "landed").length;
  const closed = tasks.filter((t) => t.step === "closed").length;
  const stopped = tasks.filter((t) => t.step === "stopped").length;
  // A closed or stopped task is ended, as a landed one is.
  const last = STEPS.indexOf("landed");
  const percent = tasks.length ? Math.round((100 * tasks.reduce((n, t) => n + Math.min(STEPS.indexOf(t.step), last), 0)) / (tasks.length * last)) : null;
  // The start record must be the one the journal began from: a later `leftovers --start` is another cycle's.
  const begun = start && start.at === state.startAt ? start : null;
  const end = state.closed ? Date.parse(state.closed) : now.getTime();
  const minutes = begun ? Math.max(0, Math.floor((end - Date.parse(begun.at)) / 60000)) : null;
  return { cycle: state.cycle, open: !state.closed, head: begun?.head ?? null, minutes, planned: tasks.length, landed, closed, stopped, percent, tasks, waits: state.waits, release, findings: state.findings };
}

/**
 * One task as a line names it: its id, step and round.
 * @param {{ id: string, step: string, round: number }} t
 */
export const taskWord = (t) => `${t.id} ${t.step} r${t.round}`;

/**
 * The tasks not ended (landed, closed or stopped), as many as fit in `max` characters, and how many more there are.
 * @param {{ id: string, step: string, round: number }[]} tasks @param {number} max
 */
export const tasksFit = (tasks, max) => wordsFit(tasks.filter((t) => !ENDS.includes(t.step)).map(taskWord), max);

/**
 * As many of `words` as fit in `max` characters, joined by commas, and how many more there are.
 * @param {string[]} words @param {number} max
 */
export function wordsFit(words, max) {
  const shown = [];
  let used = 0;
  for (const w of words) {
    if (used + w.length + 2 > max) break;
    shown.push(w);
    used += w.length + 2;
  }
  return { list: shown.join(", "), more: words.length - shown.length };
}
