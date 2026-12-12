/**
 * The agent plan: which model and effort the orchestrator passes on each Agent call it makes, by the agent's role and the
 * task's kind, with the node's cost as an optional modifier (`agents.plan`, `ennyn agents plan`). The shipped rows
 * reproduce the split skills/cycle/task-brief.md's Model row states, with no effort set; a project's rows come first.
 */

/** The roles Ennyn starts an agent for: the task's author, its reviewers, and the helpers of plugin/agents. */
export const ROLES = ["author", "code-reviewer", "security-reviewer", "data-reviewer", "scout", "summarizer", "first-reader"];
/** The kinds of task a row may name. */
export const KINDS = ["code", "gate", "security", "method-text", "docs", "audit", "measurement"];
/** The cost words of a graph node. */
export const COSTS = ["S", "M", "L"];
/** What the Agent call's `effort` takes (Claude Code 2.1.332's schema) (not by a test: no record); null: none passed. */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
/** The aliases the Agent call takes, as adapters/claude-code/agent-usage.mjs's ALIASES (test/agent-plan.test.mjs holds them equal): core reads no adapter. */
export const ALIASES = ["opus", "sonnet", "haiku", "fable"];
/** `session`: the session's model, passed by name; `inherit`: no model on the call, so the agent's file and then the session decide. */
export const MODEL_WORDS = ["session", "inherit"];

const KEYS = ["role", "kind", "cost", "model", "effort"];

/**
 * @typedef {{ role: string, kind?: string, cost?: string, model: string, effort: string | null }} PlanRow
 */

/** Today's split, as rows: every role has one row with no kind and no cost, so every lookup finds one. @type {readonly PlanRow[]} */
export const DEFAULT_PLAN = Object.freeze([
  { role: "author", model: "session", effort: null },
  { role: "author", kind: "method-text", model: "sonnet", effort: null },
  { role: "author", kind: "docs", model: "sonnet", effort: null },
  { role: "code-reviewer", model: "inherit", effort: null },
  { role: "security-reviewer", model: "inherit", effort: null },
  { role: "data-reviewer", model: "inherit", effort: null },
  { role: "scout", model: "haiku", effort: null },
  { role: "summarizer", model: "haiku", effort: null },
  { role: "first-reader", model: "haiku", effort: null },
]);

/** @param {string[]} words */
const listed = (words) => words.map((w) => `"${w}"`).join(", ");

/**
 * What is wrong with `agents.plan`, each problem named with its row: a row that is no object, a key it does not take, a
 * role, kind, cost, model or effort outside its list, an author on Fable or on `inherit` (no model on the call: a Fable session's), two rows for one role, kind and cost.
 * @param {unknown} rows
 * @returns {string[]}
 */
export function planProblems(rows) {
  if (!Array.isArray(rows)) return [`"agents.plan" must be a list of rows { role, kind?, cost?, model, effort }`];
  /** @type {string[]} */
  const problems = [];
  const seen = new Map();
  rows.forEach((r, i) => {
    const at = `"agents.plan"[${i}]`;
    if (r === null || typeof r !== "object" || Array.isArray(r)) return problems.push(`${at} must be an object { role, kind?, cost?, model, effort }`);
    const row = /** @type {Record<string, unknown>} */ (r);
    for (const k of Object.keys(row)) if (!KEYS.includes(k)) problems.push(`${at}: unknown key "${k}"`);
    if (!ROLES.includes(/** @type {string} */ (row.role))) problems.push(`${at}.role must be one of ${listed(ROLES)}, got ${JSON.stringify(row.role)}`);
    if (row.kind !== undefined && !KINDS.includes(/** @type {string} */ (row.kind))) problems.push(`${at}.kind must be one of ${listed(KINDS)}, got ${JSON.stringify(row.kind)}`);
    if (row.cost !== undefined && !COSTS.includes(/** @type {string} */ (row.cost))) problems.push(`${at}.cost must be one of ${listed(COSTS)}, got ${JSON.stringify(row.cost)}`);
    const models = [...MODEL_WORDS, ...ALIASES];
    if (!models.includes(/** @type {string} */ (row.model))) problems.push(`${at}.model must be one of ${listed(models)}, got ${JSON.stringify(row.model)}`);
    else if (row.role === "author" && row.model === "fable") problems.push(`${at}: an author never runs on Fable; give it "session" or another alias`);
    else if (row.role === "author" && row.model === "inherit") problems.push(`${at}: an author never runs on "inherit": with no model on the call it runs on the session's, Fable under a Fable session; give it "session" or an alias`);
    if (row.effort !== null && !EFFORTS.includes(/** @type {string} */ (row.effort))) problems.push(`${at}.effort must be one of ${listed(EFFORTS)} or null, got ${JSON.stringify(row.effort)}`);
    const key = JSON.stringify([row.role, row.kind ?? null, row.cost ?? null]);
    if (seen.has(key)) problems.push(`${at} names the same role, kind and cost as "agents.plan"[${seen.get(key)}]`);
    else seen.set(key, i);
  });
  return problems;
}

/**
 * The row that plans one role for a task: a project's rows before the shipped ones; among those that match (no kind or
 * the task's, no cost or the task's), the one that names the kind, then the one that names the cost.
 * @param {readonly PlanRow[]} own the project's rows, checked by planProblems
 * @param {string} role
 * @param {string} kind
 * @param {string | null} cost
 * @returns {{ row: PlanRow, from: "config" | "default" }}
 */
export function planFor(own, role, kind, cost) {
  const rank = (/** @type {PlanRow} */ r) => (r.kind === undefined ? 0 : 2) + (r.cost === undefined ? 0 : 1);
  for (const [rows, from] of /** @type {const} */ ([[own, "config"], [DEFAULT_PLAN, "default"]])) {
    const match = rows.filter((r) => r.role === role && (r.kind === undefined || r.kind === kind) && (r.cost === undefined || r.cost === cost));
    if (match.length) return { row: match.reduce((best, r) => (rank(r) > rank(best) ? r : best)), from };
  }
  throw new Error(`no plan row for ${role}`);
}
