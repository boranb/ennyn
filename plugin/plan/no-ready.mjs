/**
 * A graph that gives the core slots fewer nodes than they hold: why none is ready (`whyNone`), how many slots the next
 * cycle has (`coreSlots`), what could come next, read from evidence (`candidates`), and the nodes that wait on the user
 * (`waitingOnUser`). `ennyn core` prints them; skills/cycle/thin-graph.md says what the cycle does with them. Nothing
 * here picks a node or writes one: a candidate enters the graph only on the user's yes.
 */

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { git, gitMaybe } from "../core/git.mjs";
import { readRegular } from "../core/files.mjs";
import { currentClass } from "../metrics/classes.mjs";
import { cycleReport, loadLedger } from "../metrics/findings.mjs";
import { remotesByHost, roadmapFiles } from "../setup/scan.mjs";
import { byAge, doneIds, heldNodes, needsOf, readyMechanization, readyNodes, sinceOf } from "./mechanization.mjs";
import { settledView } from "./settled.mjs";

/**
 * The gate value finding-schema.md gives a task's low findings node: it closes beside a task that touches the same
 * file, so it waits on no one's word. Every other closed gate is an item the user must start (skills/init/graph.md).
 */
export const BESIDE = "beside";
/** The core slots of a cycle; one more when no mechanization node is ready (skills/cycle/full.md, section 1). */
export const CORE_SLOTS = 2;
/** The most candidates a thin graph proposes at once. */
export const CANDIDATES_MAX = 5;
/** How long `gh issue list` may take, ms. */
export const GH_LIMIT = 30_000;
/** The issues asked for, as init's question 5 asks. */
const ISSUES_ASKED = 50;
/** The candidate sources, in the order a round takes one from each. */
export const SOURCES = ["roadmap", "issue", "finding", "class", "gate", "held"];
const SEVERITY_RANK = { critical: 0, high: 1, medium: 2, low: 3 };

/** @typedef {import("./mechanization.mjs").Graph} Graph @typedef {import("./mechanization.mjs").GraphNode} GraphNode */

/** @param {Graph} graph @param {any} config */
function openNodes(graph, config) {
  const f = config.graph.fields;
  const declined = new Set((graph.declined ?? []).map((n) => n[f.id]));
  return graph.open.filter((n) => n[f.status] !== config.graph.doneStatus && !declined.has(n[f.id]));
}

/** @param {GraphNode} n @param {any} config */
const gateClosed = (n, config) => n[config.graph.fields.gate] !== undefined && n[config.graph.fields.gate] !== config.graph.openGateValue;

/**
 * Why no core node is ready, read from the same predicates readyNodes reads. Each open core node (not done, declined or
 * flagged for the mechanization slot), oldest first, falls under the first that holds: its gate is closed (`gated`), it
 * holds a clarification marker (`held`, with the question), or a need of it, at any depth, waits behind a node with a
 * closed gate, a held node or a mechanization node (`waiting`, with those nodes' ids). `open` counts the open core
 * nodes: 0 is a graph with nothing left. Asked when no core node is ready, as core asks it, every open core node is on
 * one list; a ready node, and one whose open needs reach only ready nodes, is on none.
 * @param {Graph} graph
 * @param {any} config
 * @returns {{ open: number, gated: unknown[], held: { id: unknown, question: string }[], waiting: { id: unknown, behind: unknown[] }[] }}
 */
export function whyNone(graph, config) {
  const f = config.graph.fields;
  const done = doneIds(graph, config);
  const open = openNodes(graph, config);
  const byId = new Map(open.map((n) => [n[f.id], n]));
  const held = new Map(heldNodes(graph, config).map((h) => [h.node, h.question]));
  const flagged = (/** @type {GraphNode} */ n) => n[f.mechanization] === true;
  const stops = (/** @type {GraphNode} */ n) => gateClosed(n, config) || held.has(n) || flagged(n);
  const core = byAge(open.filter((n) => !flagged(n)), config);
  /** @type {ReturnType<typeof whyNone>} */
  const out = { open: core.length, gated: [], held: [], waiting: [] };
  for (const n of core) {
    if (gateClosed(n, config)) out.gated.push(n[f.id]);
    else if (held.has(n)) out.held.push({ id: n[f.id], question: /** @type {string} */ (held.get(n)) });
    else {
      // Breadth first with a queue of its own, as pickOldest walks: what the node's open needs wait behind.
      /** @type {unknown[]} */
      const behind = [];
      const seen = new Set([n]);
      const queue = [n];
      for (let i = 0; i < queue.length; i++) {
        for (const id of needsOf(queue[i], config)) {
          const need = done.has(id) ? undefined : byId.get(id);
          if (need === undefined || seen.has(need)) continue;
          seen.add(need);
          if (stops(need)) behind.push(need[f.id]);
          else queue.push(need);
        }
      }
      if (behind.length) out.waiting.push({ id: n[f.id], behind });
    }
  }
  return out;
}

/**
 * The next cycle's core slots: CORE_SLOTS, one more when no mechanization node is ready (the slot becomes a core task).
 * @param {Graph} graph @param {any} config
 */
export function coreSlots(graph, config) {
  return readyMechanization(graph, config).length ? CORE_SLOTS : CORE_SLOTS + 1;
}

/** The ready core nodes (readyNodes, the flagged ones aside). @param {Graph} graph @param {any} config */
export function readyCore(graph, config) {
  return readyNodes(graph, config).filter((n) => n[config.graph.fields.mechanization] !== true).length;
}

/**
 * How many open nodes need each node, at any depth (a node that needs one that needs it counts once).
 * @param {GraphNode[]} open @param {any} config
 * @returns {(node: GraphNode) => number}
 */
function neededBy(open, config) {
  const f = config.graph.fields;
  const byId = new Map(open.map((n) => [n[f.id], n]));
  /** @type {Map<GraphNode, GraphNode[]>} */
  const users = new Map();
  for (const n of open) {
    for (const id of needsOf(n, config)) {
      const need = byId.get(id);
      if (need !== undefined) users.set(need, [...(users.get(need) ?? []), n]);
    }
  }
  return (node) => {
    const seen = new Set([node]);
    const queue = [node];
    for (let i = 0; i < queue.length; i++) for (const u of users.get(queue[i]) ?? []) if (!seen.has(u)) (seen.add(u), queue.push(u));
    return seen.size - 1;
  };
}

/** A node id as a whole word of a text: no letter, digit, `_` or `-` on either side. @param {string} text @param {unknown} id */
function names(text, id) {
  const s = String(id);
  if (s === "") return false;
  return new RegExp(`(?<![\\p{L}\\p{N}_-])${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_-])`, "u").test(text);
}

/**
 * The open nodes that wait on the user, oldest first (byAge): a closed gate other than BESIDE, or a clarification
 * marker. Each with its date (sinceOf: null when it has none), its gate and its question (null when it has none), how
 * many open nodes need it at any depth, and `named`: whether the handoff names its id as a whole word. Whether a wait
 * is over is never read here: a step recorded as "done" in one language, "yapıldı" in another, or in other words, is no
 * fact a program reads, and a wait can be over with the node never named. So every node is for the closer to check, and
 * `named` is a hint where to start, never a verdict. `handoff` null (not read): every `named` is null.
 * @param {Graph} graph
 * @param {any} config
 * @param {string | null} handoff the handoff's text
 * @returns {{ node: GraphNode, id: unknown, since: number | null, gate: unknown, question: string | null, neededBy: number, named: boolean | null }[]}
 */
export function waitingOnUser(graph, config, handoff) {
  const f = config.graph.fields;
  const open = openNodes(graph, config);
  const held = new Map(heldNodes(graph, config).map((h) => [h.node, h.question]));
  const count = neededBy(open, config);
  const waits = open.filter((n) => (gateClosed(n, config) && n[f.gate] !== BESIDE) || held.has(n));
  return byAge(waits, config).map((node) => ({
    node,
    id: node[f.id],
    since: sinceOf(node, config),
    gate: gateClosed(node, config) && node[f.gate] !== BESIDE ? node[f.gate] : null,
    question: held.get(node) ?? null,
    neededBy: count(node),
    named: handoff === null ? null : names(handoff, node[f.id]),
  }));
}

/**
 * The handoff's text, or why it could not be read (a link, a directory, no UTF-8 is read as it is); null text and null
 * why when there is none.
 * @param {string} cwd @param {any} config
 * @returns {{ text: string | null, why: string | null }}
 */
export function readHandoff(cwd, config) {
  try {
    const bytes = readRegular(cwd, resolve(cwd, config.paths.handoff));
    return bytes === null ? { text: null, why: "none" } : { text: bytes.toString("utf8"), why: null };
  } catch (e) {
    return { text: null, why: String(/** @type {Error} */ (e).message).split("\n")[0] };
  }
}

/** @typedef {{ source: string, [k: string]: unknown }} Candidate @typedef {{ source: string, why: string, vars?: Record<string, unknown> }} Unmeasured */

/**
 * Roadmap files (init-scan's reading) changed since the last commit that wrote the work graph: a tracked one whose
 * content differs from that commit's, in the work tree, or one not tracked yet.
 * @param {string} cwd @param {any} config
 * @returns {Candidate[] | Unmeasured}
 */
function roadmapChanged(cwd, config) {
  const list = (/** @type {string[]} */ args) => git(["-c", "core.quotePath=false", ...args], { cwd }).split("\0").filter(Boolean);
  const tracked = list(["ls-files", "-z", "--cached"]);
  const untracked = new Set(list(["ls-files", "-z", "--others", "--exclude-standard"]));
  const roadmap = roadmapFiles(cwd, [...tracked, ...untracked]).filter((r) => !r.absent && !r.outside).map((r) => r.path);
  if (!roadmap.length) return [];
  const commit = git(["log", "-1", "--format=%H", "--", config.paths.graph], { cwd });
  if (commit === "") return { source: "roadmap", why: "graphUncommitted", vars: { path: config.paths.graph } };
  const changed = new Set(git(["-c", "core.quotePath=false", "diff", "-z", "--name-only", commit, "--", ...roadmap.filter((p) => !untracked.has(p))], { cwd }).split("\0").filter(Boolean));
  return roadmap.filter((p) => untracked.has(p) || changed.has(p)).map((path) => ({ source: "roadmap", path, since: commit.slice(0, 10) }));
}

/**
 * Open issues, as init's question 5 reads them: only with a GitHub remote and a `gh` that answers. The answer is
 * read by the shape `--json number,title` gives (a list of objects, a positive whole number and a string), refused
 * whole otherwise.
 * @param {string} cwd
 * @param {{ gh?: string, env?: NodeJS.ProcessEnv }} opts
 * @returns {Candidate[] | Unmeasured}
 */
function openIssues(cwd, { gh = "gh", env = process.env }) {
  if (!remotesByHost(cwd).github.length) return { source: "issue", why: "noRemote" };
  const r = spawnSync(gh, ["issue", "list", "--state", "open", "--limit", String(ISSUES_ASKED), "--json", "number,title"], { cwd, env, encoding: "utf8", timeout: GH_LIMIT, killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024 });
  const code = /** @type {NodeJS.ErrnoException | undefined} */ (r.error)?.code;
  if (code === "ENOENT") return { source: "issue", why: "noGh" };
  if (r.error || r.status !== 0) return { source: "issue", why: "ghFailed", vars: { error: r.error ? (code === "ETIMEDOUT" ? `no answer in ${GH_LIMIT / 1000} s` : r.error.message) : String(r.stderr ?? "").trim().split("\n")[0] || `exit ${r.status ?? r.signal}` } };
  /** @type {unknown} */
  let issues;
  try {
    issues = JSON.parse(r.stdout);
  } catch {
    return { source: "issue", why: "ghShape" };
  }
  const fits = (/** @type {any} */ i) => i !== null && typeof i === "object" && Number.isSafeInteger(i.number) && i.number > 0 && typeof i.title === "string";
  if (!Array.isArray(issues) || !issues.every(fits)) return { source: "issue", why: "ghShape" };
  return issues.map((i) => ({ source: "issue", number: i.number, title: i.title }));
}

/**
 * The ledger's leftovers no node carries (a row not a duplicate, `open`, or `node:<id>` naming no node of the graph,
 * open, done or declined), the most severe first, then in the ledger's order, none of a settled file (plan/settled.mjs)
 * but a low re-found from use since; with no class registry, unmeasured (the brake reads one); and the convergence report's most
 * recurring class (cycleReport, the ledger's newest cycle) when no open node carries it (`graph.fields.sourceClass`).
 * @param {string} cwd @param {any} config @param {Graph} graph the whole graph
 * @returns {{ finding: Candidate[] | Unmeasured, class: Candidate[] | Unmeasured }}
 */
function ledgerCandidates(cwd, config, graph) {
  const f = config.graph.fields;
  /** @type {ReturnType<typeof loadLedger>} */
  let led;
  try {
    led = loadLedger({ cwd, config });
  } catch (e) {
    const why = { why: "ledgerUnread", vars: { error: String(/** @type {Error} */ (e).message).trim().split("\n")[0] } };
    return { finding: { source: "finding", ...why }, class: { source: "class", ...why } };
  }
  if (!led.there) return { finding: { source: "finding", why: "noLedger", vars: { path: led.path } }, class: { source: "class", why: "noLedger", vars: { path: led.path } } };
  if (led.refusedCount) return { finding: { source: "finding", why: "ledgerRefused", vars: { n: led.refusedCount } }, class: { source: "class", why: "ledgerRefused", vars: { n: led.refusedCount } } };
  const ids = new Set([...graph.open, ...graph.done, ...(graph.declined ?? [])].map((n) => String(n[f.id])));
  const byRow = new Map(led.rows.map((r) => [r.id, r]));
  const carried = (/** @type {string} */ outcome) => outcome.startsWith("node:") && ids.has(outcome.slice("node:".length));
  const left = led.rows
    .map((row, at) => ({ row, at }))
    .filter(({ row }) => row.dupOf === null && (row.outcome === "open" || (row.outcome.startsWith("node:") && !carried(row.outcome))))
    .sort((a, b) => (SEVERITY_RANK[/** @type {keyof typeof SEVERITY_RANK} */ (a.row.severity)] ?? 9) - (SEVERITY_RANK[/** @type {keyof typeof SEVERITY_RANK} */ (b.row.severity)] ?? 9) || a.at - b.at)
    .map(({ row }) => ({ source: "finding", id: row.id, severity: row.severity, outcome: row.outcome, fingerprint: row.fingerprint, cycle: row.cycle }));
  const reg = led.reg;
  const newest = led.rows.reduce((most, r) => Math.max(most, r.cycle), 0);
  // Which rows are patches to a settled file is read through the brake, which needs the registry: none, none told.
  if (reg === null) return { finding: { source: "finding", why: "noRegistry" }, class: { source: "class", why: "noRegistry" } };
  // A leftover of a settled file is no candidate (plan/settled.mjs), but a low re-found from use since it settled.
  const { files, mayStand } = settledView({ rows: led.rows, reg, config, decisionsFrom: graph, now: graph });
  const kept = left.filter((c) => {
    const r = /** @type {import("../metrics/findings.mjs").Row} */ (byRow.get(c.id));
    return r.file === null || !files.has(r.file) || mayStand(r);
  });
  if (!newest) return { finding: kept, class: [] };
  const report = cycleReport({ cwd, config, cycle: newest });
  if (!report.recurring.exact) return { finding: kept, class: { source: "class", why: "classInexact", vars: { cycle: newest } } };
  const nodeClasses = new Set(openNodes(graph, config).map((n) => (n[f.sourceClass] === undefined ? null : currentClass(reg, n[f.sourceClass]))));
  const top = report.recurring.top.filter((c) => !nodeClasses.has(c.id)).map((c) => ({ source: "class", id: c.id, times: c.times, cycle: newest }));
  return { finding: kept, class: top };
}

/**
 * At most CANDIDATES_MAX candidates for the user, read from evidence, each naming its source (SOURCES): roadmap files
 * changed since the graph was written, open GitHub issues, ledger leftovers no node carries, the most recurring class no
 * open node carries, nodes behind a closed gate the user could open (BESIDE aside: those close beside a task), and held
 * nodes' questions; the gated and held ones from `view` (the goal's scope under planner.goal), oldest first. One from
 * each source in turn, so no source fills the list alone. A source that could not be read is `unmeasured`, with why,
 * never read as no candidate.
 * @param {{ cwd: string, config: any, graph: Graph, view: Graph, gh?: string, env?: NodeJS.ProcessEnv }} opts
 * @returns {{ list: Candidate[], unmeasured: Unmeasured[] }}
 */
export function candidates({ cwd, config, graph, view, gh, env }) {
  const f = config.graph.fields;
  /** @type {Unmeasured[]} */
  const unmeasured = [];
  /** @type {Map<string, Candidate[]>} */
  const by = new Map();
  const put = (/** @type {string} */ source, /** @type {Candidate[] | Unmeasured} */ got) => {
    if (Array.isArray(got)) by.set(source, got);
    else unmeasured.push(got);
  };
  const inRepo = gitMaybe(["rev-parse", "--is-inside-work-tree"], { cwd, absent: [128] }) === "true";
  if (inRepo) {
    // A git that fails (a shallow clone without the graph's commit, a killed git) leaves the source unmeasured.
    const tried = (/** @type {string} */ source, /** @type {() => Candidate[] | Unmeasured} */ read) => {
      try {
        return read();
      } catch (e) {
        return { source, why: "gitFailed", vars: { error: String(/** @type {any} */ (e).stderr || /** @type {Error} */ (e).message).trim().split("\n")[0] } };
      }
    };
    put("roadmap", tried("roadmap", () => roadmapChanged(cwd, config)));
    put("issue", tried("issue", () => openIssues(cwd, { gh, env })));
  } else for (const source of ["roadmap", "issue"]) unmeasured.push({ source, why: "noRepo" });
  const led = ledgerCandidates(cwd, config, graph);
  put("finding", led.finding);
  put("class", led.class);
  const open = openNodes(view, config);
  const count = neededBy(openNodes(graph, config), config);
  put("gate", byAge(open.filter((n) => gateClosed(n, config) && n[f.gate] !== BESIDE), config).map((n) => ({ source: "gate", id: n[f.id], gate: n[f.gate], neededBy: count(n) })));
  const questions = new Map(heldNodes(view, config).map((h) => [h.node, h.question]));
  put("held", byAge([...questions.keys()], config).map((n) => ({ source: "held", id: n[f.id], question: questions.get(n) })));
  /** @type {Candidate[]} */
  const list = [];
  for (let round = 0; list.length < CANDIDATES_MAX; round++) {
    const before = list.length;
    for (const source of SOURCES) {
      const one = by.get(source)?.[round];
      if (one !== undefined && list.length < CANDIDATES_MAX) list.push(one);
    }
    if (list.length === before) break;
  }
  return { list, unmeasured };
}
