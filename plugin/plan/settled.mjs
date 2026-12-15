/**
 * Settled files: a file the fix-loop brake stopped, once its one `-design-decision` node is in the graph
 * (skills/cycle/report-formats.md, **Fix-loop brake**). A node is tied to a file only by the ledger's rows
 * (metrics/findings.mjs tieOf), the brake's own reading; a node no row ties is never judged here.
 *
 * - A file is settled by a row of cycle C that ties it to a node whose id ends in DECISION_SUFFIX, that the graph
 *   holds (open, done or declined), while the file was at the brake in cycle C (ladderOf over C and the two before).
 *   A tie to a decision node while the file was not at the brake settles nothing: a decision node also names the
 *   files beside the braked one, and a shared file (the CLI, the message catalog) would be settled by any of them.
 * - It reopens on a user report: a row of a later cycle that ties it to a node whose source holds the user's closed
 *   form (USER_WORD, `the user, <YYYY-MM-DD>: a request`, the form the private-text check lets a tracked file hold).
 *   Per file, the later of the two decides; in one cycle, the report. A later decision settles it again.
 * - A node tied to a settled file is exempt when its source holds the user's closed form (a tie older than the
 *   decision: the user's ask is theirs to weigh, never declined here), or when every row that ties it there is low
 *   and was re-found from use (`input` `use`) in REFINDS cycles after the file was settled, by root fingerprint
 *   (refoundKeys).
 * - Any other node tied to a settled file is a patch: refused when new (the closing), declined when it was already
 *   open, with the stated limit, or as a low nobody saw in use when every row that ties it there is low and none
 *   is from use (`lowUnseen`). A node also tied to a file that is not settled is no leftover: it is kept.
 *
 * Nothing here writes: the closing applies what `ennyn settled` lists.
 */

import { DECISION_SUFFIX, foldPrint, graphAtStart, goalTrend, ladderOf, loadLedger, tieOf } from "../metrics/findings.mjs";
import { loadGraph } from "./mechanization.mjs";

/** The user's closed source form (report-formats.md, An ask of the user), first in a source or after a "; ". */
export const USER_WORD = /(?:^|;\s*)the user, \d{4}-\d{2}-\d{2}:/;
/** The later cycles a low must be re-found in from use before it becomes a node of a settled file. */
export const REFINDS = 2;

/**
 * @typedef {import("../metrics/findings.mjs").Row} Row
 * @typedef {import("../metrics/findings.mjs").Reason} Reason
 * @typedef {import("./mechanization.mjs").Graph} Graph
 * @typedef {import("./mechanization.mjs").GraphNode} GraphNode
 * @typedef {{ decision: string, cycle: number }} Settled  the decision node that settled the file, and its row's cycle
 * @typedef {{ files: { file: string, decision: string, cycle: number }[], exempt: "user" | "refound" | null, reason: "limit" | "lowUnseen", all: boolean }} Verdict
 *   `files`: the settled files the node is tied to; `all`: every file it is tied to is settled
 */

/** @param {GraphNode} n @param {any} config */
const sourceOf = (n, config) => {
  const source = n[config.graph.fields.source];
  return typeof source === "string" ? source : "";
};

/** Every node of a graph's lists by id (open, done, declined). @param {Graph} graph @param {any} config */
function byId(graph, config) {
  const f = config.graph.fields;
  /** @type {Map<string, GraphNode>} */
  const all = new Map();
  for (const n of [...graph.open, ...graph.done, ...(graph.declined ?? [])]) {
    const id = n[f.id];
    if (typeof id === "string") all.set(id, n);
  }
  return all;
}

/**
 * The settled files, read from the rows. `decisions`: the decision nodes that may settle (by id); `reports`: the
 * nodes whose source holds the user's word (USER_WORD).
 * @param {Row[]} rows every row the ledger holds @param {import("../metrics/classes.mjs").Registry} reg
 * @param {{ decisions: Set<string>, reports: Set<string> }} nodes
 * @returns {Map<string, Settled>}
 */
export function settledFiles(rows, reg, { decisions, reports }) {
  /** @type {Map<number, Set<string>>} */
  const braked = new Map();
  const atBrake = (/** @type {number} */ cycle) => {
    if (!braked.has(cycle)) braked.set(cycle, new Set(ladderOf(rows, cycle, reg).brake.map((b) => b.file)));
    return /** @type {Set<string>} */ (braked.get(cycle));
  };
  /** @type {Map<string, { cycle: number, report: boolean, decision: string }[]>} */
  const events = new Map();
  for (const r of rows) {
    const tie = tieOf(r);
    if (tie === null) continue;
    const settles = tie.node.endsWith(DECISION_SUFFIX) && decisions.has(tie.node) && atBrake(r.cycle).has(tie.file);
    // A decision node is never a report, whatever its source says: it settles.
    const report = !tie.node.endsWith(DECISION_SUFFIX) && reports.has(tie.node);
    if (!settles && !report) continue;
    const list = events.get(tie.file) ?? [];
    list.push({ cycle: r.cycle, report, decision: tie.node });
    events.set(tie.file, list);
  }
  /** @type {Map<string, Settled>} */
  const out = new Map();
  for (const [file, list] of [...events].sort(([a], [b]) => (a < b ? -1 : 1))) {
    // Oldest first; in one cycle a report comes after a decision, so the report decides.
    list.sort((a, b) => a.cycle - b.cycle || Number(a.report) - Number(b.report));
    const last = list[list.length - 1];
    if (last.report) continue;
    // The settling decision is the first one after the last reopening (or the first of all).
    const reopened = list.filter((e) => e.report).at(-1)?.cycle ?? -Infinity;
    const first = /** @type {{ cycle: number, decision: string }} */ (list.find((e) => !e.report && e.cycle > reopened) ?? last);
    out.set(file, { decision: first.decision, cycle: first.cycle });
  }
  return out;
}

/**
 * Root fingerprints of a file's rows re-found from use: rows (duplicates too) of the file with `input` `use`, of a
 * cycle after `since`, grouped by the fingerprint of the row their dupOf chain ends at, folded as `refound` folds it;
 * a group seen in REFINDS cycles or more.
 * @param {Row[]} rows @param {string} file @param {number} since
 * @returns {Set<string>}
 */
function refoundKeys(rows, file, since) {
  const ids = new Map(rows.map((r) => [r.id, r]));
  /** @type {Map<string, Set<number>>} */
  const seen = new Map();
  for (const r of rows) {
    if (r.file !== file || r.input !== "use" || r.cycle <= since || r.outcome === "refuted") continue;
    const k = keyOf(r, ids);
    const at = seen.get(k) ?? new Set();
    at.add(r.cycle);
    seen.set(k, at);
  }
  return new Set([...seen].filter(([, at]) => at.size >= REFINDS).map(([k]) => k));
}

/** The folded fingerprint of the row a dupOf chain ends at (a loop or a lost id ends where it stops). @param {Row} row @param {Map<string, Row>} ids */
function keyOf(row, ids) {
  let at = row;
  const met = new Set();
  while (at.dupOf !== null && ids.has(at.dupOf) && !met.has(at.id)) {
    met.add(at.id);
    at = /** @type {Row} */ (ids.get(at.dupOf));
  }
  return foldPrint(at.fingerprint);
}

/**
 * The settled state over a ledger and the graphs, and a verdict per node.
 * @param {{ rows: Row[], reg: import("../metrics/classes.mjs").Registry, config: any, decisionsFrom: Graph, now: Graph }} opts
 *   `decisionsFrom`: the graph whose decision nodes may settle (the start's, for what a closing refuses; now's, for
 *   leftovers and candidates); `now`: the graph whose sources say user words and reports
 */
export function settledView({ rows, reg, config, decisionsFrom, now }) {
  const nowById = byId(now, config);
  const decisions = new Set([...byId(decisionsFrom, config).keys()].filter((id) => id.endsWith(DECISION_SUFFIX)));
  const reports = new Set([...nowById].filter(([, n]) => USER_WORD.test(sourceOf(n, config))).map(([id]) => id));
  const files = settledFiles(rows, reg, { decisions, reports });
  /** @type {Map<string, Row[]>} */
  const ties = new Map();
  for (const r of rows) {
    const tie = tieOf(r);
    if (tie === null) continue;
    const list = ties.get(tie.node) ?? [];
    list.push(r);
    ties.set(tie.node, list);
  }
  /** @type {Map<string, Set<string>>} */
  const refound = new Map();
  const refoundIn = (/** @type {string} */ file) => {
    if (!refound.has(file)) refound.set(file, refoundKeys(rows, file, /** @type {Settled} */ (files.get(file)).cycle));
    return /** @type {Set<string>} */ (refound.get(file));
  };
  const ids = new Map(rows.map((r) => [r.id, r]));
  /**
   * Whether a row of a settled file may stand for a node: low, and re-found from use since the file was settled.
   * @param {Row} r
   */
  const mayStand = (r) => r.file !== null && files.has(r.file) && r.severity === "low" && refoundIn(r.file).has(keyOf(r, ids));
  /**
   * The verdict on one node, or null when no row ties it to a settled file.
   * @param {string} id
   * @returns {Verdict | null}
   */
  const judge = (id) => {
    const held = ties.get(id) ?? [];
    const on = held.filter((r) => files.has(/** @type {string} */ (r.file)));
    if (!on.length) return null;
    const node = nowById.get(id);
    const named = [...new Set(on.map((r) => /** @type {string} */ (r.file)))].sort();
    const exempt = node !== undefined && USER_WORD.test(sourceOf(node, config)) ? "user" : on.every(mayStand) ? "refound" : null;
    const lowUnseen = on.every((r) => r.severity === "low" && r.input !== "use");
    return {
      files: named.map((file) => ({ file, .../** @type {Settled} */ (files.get(file)) })),
      exempt,
      reason: lowUnseen ? "lowUnseen" : "limit",
      all: held.every((r) => files.has(/** @type {string} */ (r.file))),
    };
  };
  return { files, judge, mayStand };
}

/**
 * @typedef {{ id: string, files: Verdict["files"] }} Refusal
 * @typedef {{ id: string, files: Verdict["files"], reason: Verdict["reason"] }} Leftover
 * @typedef {{ settled: { file: string, decision: string, cycle: number }[], refused: Refusal[], leftovers: Leftover[], exempt: { id: string, why: "user" | "refound" }[], startWhy: Reason | null, ledgerWhy: Reason | null, goal: import("../metrics/findings.mjs").GoalTrend | null }} Check
 */

/**
 * The closing's check (`ennyn settled --from <start>`): the settled files now; the nodes new since the start (in the
 * open or done list now, in no list at the start) tied to a file settled at the start, not exempt, refused (a new
 * decision node only when every file it is tied to was settled: one per file); the open nodes, not new and no decision
 * node, whose every tied file is settled now and that are not exempt, to decline with their reason; and, with
 * planner.goal set, goalTrend (its `grew`). What cannot be read is a reason, never an empty list: a ledger that
 * cannot be read, holds a refused row or has no class registry (`ledgerWhy`); a start that cannot be read
 * (`startWhy`: no new node is judged then).
 * @param {{ cwd: string, config: any, from?: string, head: string | null }} opts
 * @returns {Promise<Check>}
 */
export async function settledCheck({ cwd, config, from, head }) {
  const f = config.graph.fields;
  const now = await loadGraph({ cwd, config });
  const goal = config.planner.goal === null ? null : await goalTrend({ cwd, config, from, head });
  /** @type {Check} */
  const check = { settled: [], refused: [], leftovers: [], exempt: [], startWhy: null, ledgerWhy: null, goal };
  /** @type {ReturnType<typeof loadLedger>} */
  let led;
  try {
    led = loadLedger({ cwd, config });
  } catch (e) {
    check.ledgerWhy = { key: "unread", vars: { error: String(/** @type {Error} */ (e).message).trim().split("\n")[0] } };
    return check;
  }
  if (!led.there) return check;
  if (led.refusedCount) return ((check.ledgerWhy = { key: "refused", vars: { n: led.refusedCount } }), check);
  if (led.reg === null) return ((check.ledgerWhy = { key: "registry", vars: { error: String(led.classError) } }), check);
  const current = settledView({ rows: led.rows, reg: led.reg, config, decisionsFrom: now, now });
  check.settled = [...current.files].map(([file, s]) => ({ file, ...s }));
  const at = graphAtStart({ cwd, config, from });
  const before = at.graph === null ? null : new Set(byId(at.graph, config).keys());
  if (at.graph === null) check.startWhy = at.why;
  const done = new Set([...now.done, ...now.open.filter((n) => n[f.status] === config.graph.doneStatus)].map((n) => n[f.id]));
  if (at.graph !== null && before !== null) {
    const started = settledView({ rows: led.rows, reg: led.reg, config, decisionsFrom: at.graph, now });
    for (const n of [...now.open, ...now.done]) {
      const id = n[f.id];
      if (typeof id !== "string" || before.has(id)) continue;
      const v = started.judge(id);
      if (v === null) continue;
      if (v.exempt !== null) check.exempt.push({ id, why: v.exempt });
      // A node also tied to a file that is not settled is kept, a decision node too.
      else if (v.all) check.refused.push({ id, files: v.files });
    }
  }
  for (const n of now.open) {
    const id = n[f.id];
    if (typeof id !== "string" || done.has(id) || id.endsWith(DECISION_SUFFIX) || (before !== null && !before.has(id))) continue;
    const v = current.judge(id);
    if (v === null) continue;
    if (v.exempt !== null) check.exempt.push({ id, why: v.exempt });
    else if (v.all) check.leftovers.push({ id, files: v.files, reason: v.reason });
  }
  return check;
}
