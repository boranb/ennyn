/**
 * plugin-eval's cell store, read with no model call and no process started. A cell is one run of one case, one
 * trial, one arm of a `claude plugin eval` comparison. This module keys a cell by a hash of its inputs, names the
 * next cell a resumed run has to do, reads one eval report and its trace into the cell's outcome, keeps the
 * finished cells as lines of a store, and counts them.
 *
 * The outcome: a cell is `finished` only when the eval tool reports no error for the arm's run, the trace ends in the
 * run's own result event (the one with no `origin`), followed by nothing but result events whose origin is a
 * task notification (a background subagent's end), every one of those result events is a success, every tool call
 * has an id of its own and a result, no call's result is sandbox-exec's refusal to start it, and every permission
 * denial is the arm's own attempt. Anything else is a `host` failure: the run, the eval tool or the machine did not
 * let the arm finish, and it never counts as the arm failing its case.
 *
 * A denial: in the eval tool's dontAsk mode every call not granted is refused and named in permission_denials, so a
 * call a case forbids is refused by the harness, not by the arm, and what the arm does after it sees the refusal is
 * shaped by it. So a run with a denial keeps only the verdicts the events before the first refused call's result
 * already settle (the refused call's own request among them), read as the eval tool reads its graders: a `tool_used`
 * fail whose count of calls is already past its `max` (a must-not attempted), a `tool_used` pass whose count already
 * reaches its `min` (1 when left out) with no `max` (a must-run attempted), and a `regex` over the trace whose pattern
 * is already found (`not_contains` a settled fail, `contains` a settled pass); each only when the eval tool's verdict
 * agrees. The cell is finished when a kept verdict is a fail or every verdict is kept; else, and for a denial naming
 * no call of the trace, it is a host failure. So a forbidden call refused is the arm's fail of the check that names
 * it, and a refusal of a call no settled check reads leaves the cell a host failure unless the arm had already failed.
 * The readings are those of Claude Code 2.1.310's eval tool, read in its bundle (not by a test: cycle 65): the
 * case's graders, not the run's, carry `type` and `config`; `tool_used` counts the calls named `tool` whose input
 * text an `input_match` that is not empty finds, `min` 1 and `max` unbounded when left out; a trace regex reads the
 * trace's events a line each. That input and event text is JSON text is read from the code's use, and the
 * `tool_used` reading agrees with the eval tool's verdict on the 15 self-test references doctor-called grades
 * (Claude Code 2.1.310, `test/eval/selftest.json`). Rebuilt from that record's call fates in the eval tool's report
 * shape, the 23 references read 11 finished and 12 host failures, 8 of them by a denial (before this rule: 5 and 18,
 * 14 by a denial); three-refused and subagent-call stay host failures, since the third call of each, which the cap
 * counts, came after a refusal. A `max` verdict and the denial entry's other fields are not recorded, and a hook's
 * deny in the with-arm, if the eval tool names it there too, reads the same way (not measured).
 *
 * The shapes read are those test/eval/selftest.mjs reads from the eval tool (`test/eval/selftest.json` and
 * `test/eval/git-cell.json` are recorded through them; git-cell.json keeps its cells' exits and effects only, no
 * verdict or call fate, so no outcome is rebuilt from it): the report's `cases[]` with `name` and `arms.<arm>[]`, each
 * run's `error`, `graders[]` (`name`, `passed`) and `tracePath`, and the case's own `graders[]` (`name`, `type`, `config`) for a denial; the trace's events, one JSON object a line, its
 * assistant `tool_use` blocks, user `tool_result` blocks and the `result` event's `permission_denials` (each a
 * `tool_use_id`). The result event's `subtype` is read as test/reference/pretooluse.mjs reads it from a print-mode
 * run (`test/reference/pretooluse.json`, every cell `success`); in an eval trace it is assumed, not recorded, and so
 * are the result event's `is_error`, an arm named other than `with`, a run that ends otherwise than in success, and
 * the cost fields of a paid run, which nothing here reads. A second result event with `origin` kind
 * `task-notification` after the run's own, when an arm started a background subagent, was seen in print-mode runs
 * (2.1.310 (not by a test: cycle 64 review lab)); in an eval trace it is assumed. sandbox-exec's refusal is the text
 * test/eval/selftest.mjs reads as `unstarted` (UNSTARTED there, not exported; selftest.mjs reads a file, so it is
 * matched here as the same whole string), and a refusal given in text blocks is not seen, as there.
 */

import { createHash } from "node:crypto";

/** sandbox-exec's refusal to start a command, as the Bash tool gives it back: test/eval/selftest.mjs's UNSTARTED. */
const UNSTARTED = "Exit code 71\nsandbox-exec: sandbox_apply: Operation not permitted";

/** The outcome of a cell the arm finished, and of one it could not. */
export const FINISHED = "finished";
export const HOST = "host";

/**
 * @typedef {{ outcome: "finished", graders: Record<string, boolean> } | { outcome: "host", reason: string }} Outcome
 *   `graders`: each grader's verdict on the arm's run, by name
 */

/**
 * A trace's events, one JSON object a line; null when a line that is not blank is no JSON object (a trace cut off or
 * written by something else is not read as a run). @param {string} text @returns {any[] | null}
 */
export function traceEvents(text) {
  /** @type {any[]} */
  const out = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      return null;
    }
    if (!e || typeof e !== "object" || Array.isArray(e)) return null;
    out.push(e);
  }
  return out;
}

/** @param {unknown} v */
const word = (v) => typeof v === "string" && v.length > 0;
/** @param {unknown} v */
const count = (v) => typeof v === "number" && Number.isInteger(v) && v >= 1;

/** @param {any[]} events @param {string} type @param {string} block */
const blocks = (events, type, block) => events.flatMap((e) => (e.type === type && Array.isArray(e.message?.content) ? e.message.content : [])).filter((b) => b && b.type === block);

/**
 * The outcome of one arm's run of one case: the case named `caseName` in the eval tool's JSON report, its arm `arm`
 * (one run), and that run's trace as text. A host failure says why.
 * @param {unknown} report @param {string} caseName @param {string} arm @param {string} trace
 * @returns {Outcome}
 */
export function outcomeOf(report, caseName, arm, trace) {
  /** @param {string} reason @returns {Outcome} */
  const host = (reason) => ({ outcome: HOST, reason });
  const cases = /** @type {any} */ (report)?.cases;
  if (!Array.isArray(cases)) return host("the report holds no cases");
  const found = cases.filter((c) => c?.name === caseName);
  if (found.length !== 1) return host(`the report holds ${found.length} cases named ${caseName}`);
  const runs = found[0].arms?.[arm];
  if (!Array.isArray(runs) || runs.length !== 1) return host(`arm ${arm}: ${Array.isArray(runs) ? runs.length : "no"} runs, one expected`);
  const run = runs[0];
  if (run?.error !== null) return host(`the eval tool reports an error: ${JSON.stringify(run?.error ?? "none given").slice(0, 200)}`);
  const events = traceEvents(trace);
  if (events === null) return host("the trace holds a line that is no JSON object");
  const own = events.flatMap((e, i) => (e.type === "result" && !("origin" in e) ? [i] : []));
  if (own.length !== 1) return host(`the trace holds ${own.length} result events of the run's own, one expected`);
  /** @param {any} e */
  const notice = (e) => e.type === "result" && "origin" in e && e.origin?.kind === "task-notification";
  const after = events.slice(own[0] + 1);
  if (after.some((e) => !notice(e))) return host("an event other than a task notification's result follows the run's result event");
  if (events.slice(0, own[0]).some((e) => e.type === "result")) return host("a result event with an origin comes before the run's own");
  /** @type {any[]} */
  const denials = [];
  for (const end of [events[own[0]], ...after]) {
    if (end.subtype !== "success" || end.is_error === true) return host(`the run ended ${JSON.stringify(end.subtype)}${end.is_error === true ? " as an error" : ""}${end === events[own[0]] ? "" : " in a task notification's result"}`);
    if (!Array.isArray(end.permission_denials)) return host("a result event names no permission_denials list: a denial is not read");
    denials.push(...end.permission_denials);
  }
  const uses = blocks(events, "assistant", "tool_use");
  const answers = blocks(events, "user", "tool_result");
  if ([...uses.map((b) => b.id), ...answers.map((b) => b.tool_use_id)].some((id) => !word(id))) return host("a tool call or result with no id");
  if (new Set(uses.map((b) => b.id)).size !== uses.length) return host("two tool calls share an id");
  const answered = new Set(answers.map((b) => b.tool_use_id));
  const unanswered = uses.filter((b) => !answered.has(b.id));
  if (unanswered.length) return host(`${unanswered.length} tool call(s) with no result`);
  const unstarted = answers.filter((b) => b.content === UNSTARTED).length;
  if (unstarted) return host(`${unstarted} tool call(s) sandbox-exec would not start`);
  const graders = run.graders;
  if (!Array.isArray(graders) || graders.some((g) => typeof g?.name !== "string" || typeof g.passed !== "boolean")) return host("the run's grader verdicts are not read");
  const names = graders.map((g) => g.name);
  if (new Set(names).size !== names.length) return host("a grader named twice in the run");
  if (!denials.length) return { outcome: FINISHED, graders: Object.fromEntries(graders.map((g) => [g.name, g.passed])) };
  // A refusal shapes what the arm does after it sees it: a verdict is the arm's only when the events before the first
  // refused call's result already settle it. Those settled are kept, every other verdict is one a refusal may have moved.
  const byId = new Map(uses.map((b) => [b.id, b]));
  for (const d of denials) if (!byId.has(d?.tool_use_id)) return host(`a permission denial names no tool call of the trace (${JSON.stringify(d?.tool_use_id ?? null)})`);
  const refused = new Set(denials.map((d) => d.tool_use_id));
  const cut = events.findIndex((e) => e.type === "user" && Array.isArray(e.message?.content) && e.message.content.some((/** @type {any} */ b) => b?.type === "tool_result" && refused.has(b.tool_use_id)));
  const before = events.slice(0, cut);
  const cased = Array.isArray(found[0].graders) ? found[0].graders : [];
  const settled = graders.filter((g) => {
    const as = cased.filter((/** @type {any} */ c) => c?.name === g.name);
    return as.length === 1 && settles(as[0], g.passed, before);
  });
  if (!settled.some((g) => !g.passed) && settled.length < graders.length) return host(`${denials.length} permission denial(s), and ${graders.length - settled.length} grader verdict(s) a refusal may have moved${settled.length ? " beside passes only" : ""}`);
  return { outcome: FINISHED, graders: Object.fromEntries(settled.map((g) => [g.name, g.passed])) };
}

/**
 * Whether a grader's verdict (`passed`) is settled by the events before any refusal (`before`), read as Claude Code
 * 2.1.310's eval tool reads the run (not by a test: cycle 65): the case's grader (`type` and `config`, on the report's case, not its run) gives
 * the reading. `tool_used` counts the calls whose name is its `tool` and, when its `input_match` is not empty, whose
 * input as JSON text the pattern finds; it passes when the count is within `min` (1 when left out) and `max` (no
 * bound when left out). A count already past `max` is a settled fail; a count already at `min` with no `max` a
 * settled pass. A `regex` grader over the `trace` reads every event as JSON text, a line each: a pattern already
 * found settles `contains` as a pass and `not_contains` as a fail. Nothing else settles (a `last_message` regex, a
 * `count:N`, another type), and the eval tool's verdict must agree with the reading, or nothing is settled.
 * @param {any} g the case's grader @param {boolean} passed @param {any[]} before
 */
function settles(g, passed, before) {
  const c = g?.config;
  if (!c || typeof c !== "object") return false;
  /** @param {unknown} source @param {unknown} [flags] */
  const pattern = (source, flags = "") => {
    try {
      return typeof source === "string" && typeof flags === "string" ? new RegExp(source, flags) : null;
    } catch {
      return null;
    }
  };
  if (g.type === "tool_used") {
    if (!word(c.tool)) return false;
    const re = c.input_match ? pattern(c.input_match) : null;
    if (c.input_match && !re) return false;
    const n = blocks(before, "assistant", "tool_use").filter((b) => b.name === c.tool && (!re || re.test(JSON.stringify(b.input) ?? ""))).length;
    const num = (/** @type {unknown} */ v) => typeof v === "number" && Number.isInteger(v) && v >= 0;
    if (c.max !== undefined) return num(c.max) && n > c.max && passed === false;
    const min = c.min ?? 1;
    return num(min) && n >= min && passed === true;
  }
  if (g.type === "regex" && c.target === "trace" && (c.match === "contains" || c.match === "not_contains")) {
    const re = pattern(c.pattern, c.flags ?? "");
    if (!re || !re.test(before.map((e) => JSON.stringify(e)).join("\n"))) return false;
    return passed === (c.match === "contains");
  }
  return false;
}

/** What a cell's key is a hash of, in this order. `trial` counts from 1; every other input is a non-empty string. */
export const KEY_INPUTS = /** @type {const} */ (["case", "text", "trial", "arm", "plugin", "cli", "model", "checks"]);

/**
 * @typedef {{ case: string, text: string, trial: number, arm: string, plugin: string, cli: string, model: string, checks: string }} CellInputs
 *   `case`: the case's id; `text`: the case's whole text (prompt, graders, scaffold); `arm`: the arm's name; `plugin`:
 *   the plugin's commit; `cli`, `model`: the versions the run names; `checks`: a digest of the check code
 * @typedef {{ cases: { id: string, text: string }[], arms: string[], trials: number, plugin: string, cli: string, model: string, checks: string }} Plan
 * @typedef {{ case: string, trial: number, arm: string, key: string }} Cell
 * @typedef {{ key: string, case: string, trial: number, arm: string } & Outcome} Row
 */

/**
 * A cell's key: the sha256 of its inputs, each named in KEY_INPUTS and none other. Throws on an input missing, of
 * the wrong type, or not named there, so a key never stands for less than its inputs.
 * @param {CellInputs} inputs @returns {string}
 */
export function cellKey(inputs) {
  const extra = Object.keys(inputs).filter((k) => !(/** @type {readonly string[]} */ (KEY_INPUTS)).includes(k));
  if (extra.length) throw new TypeError(`a cell's key takes no ${extra.join(", ")}`);
  for (const k of KEY_INPUTS) if (!(k === "trial" ? count(inputs[k]) : word(inputs[k]))) throw new TypeError(`a cell's ${k} is ${JSON.stringify(inputs[k])}`);
  return createHash("sha256").update(JSON.stringify(KEY_INPUTS.map((k) => inputs[k]))).digest("hex");
}

/**
 * Every cell of a plan, in the order a run does them: case by case, and in each case trial by trial with the arms
 * interleaved (case 1 trial 1 every arm, case 1 trial 2 every arm, then case 2), so a run cut off leaves the arms
 * level. Throws on a plan whose ids repeat or that names no case, arm or trial.
 * @param {Plan} plan @returns {Cell[]}
 */
export function cellsOf(plan) {
  if (!Array.isArray(plan.cases) || !plan.cases.length || !Array.isArray(plan.arms) || !plan.arms.length || !count(plan.trials)) throw new TypeError("a plan names cases, arms and a trial count");
  const ids = plan.cases.map((c) => c.id);
  if (new Set(ids).size !== ids.length || new Set(plan.arms).size !== plan.arms.length) throw new TypeError("a plan names a case or an arm twice");
  /** @type {Cell[]} */
  const out = [];
  for (const c of plan.cases)
    for (let trial = 1; trial <= plan.trials; trial++)
      for (const arm of plan.arms) out.push({ case: c.id, trial, arm, key: cellKey({ case: c.id, text: c.text, trial, arm, plugin: plan.plugin, cli: plan.cli, model: plan.model, checks: plan.checks }) });
  return out;
}

/** A store that cannot be read: the run stops instead of starting over. */
export class StoreError extends Error {
  name = "StoreError";
}

/**
 * The store's row for a cell, or undefined when the cell is not done. Throws when the row under the cell's key names
 * another case, trial or arm. @param {Map<string, Row>} store @param {Cell} cell
 */
function rowOf(store, cell) {
  const row = store.get(cell.key);
  if (row && (row.case !== cell.case || row.trial !== cell.trial || row.arm !== cell.arm)) throw new StoreError(`the store's row ${cell.key} names ${row.case}/${row.trial}/${row.arm}, the plan ${cell.case}/${cell.trial}/${cell.arm}`);
  return row;
}

/** The next cell a run does: the first of the plan's order not in the store, or null when all are done. @param {Plan} plan @param {Map<string, Row>} store */
export function nextCell(plan, store) {
  return cellsOf(plan).find((cell) => !rowOf(store, cell)) ?? null;
}

/** A store's line for a cell and its outcome. @param {Cell} cell @param {Outcome} outcome */
export function storeLine(cell, outcome) {
  return `${JSON.stringify({ key: cell.key, case: cell.case, trial: cell.trial, arm: cell.arm, ...outcome })}\n`;
}

/**
 * The store's rows by key, from its text: one JSON row a line, each line ended. `null` (no store yet) is an empty
 * store; any line that does not read as a row, a key twice, or a last line not ended (a write cut off) throws a
 * StoreError: what was done is not known, and running again would mix two runs.
 * @param {string | null} text @returns {Map<string, Row>}
 */
export function readStore(text) {
  /** @type {Map<string, Row>} */
  const out = new Map();
  if (text === null || text === "") return out;
  if (!text.endsWith("\n")) throw new StoreError("the store's last line is not ended: a write was cut off");
  for (const [i, line] of text.slice(0, -1).split("\n").entries()) {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      throw new StoreError(`the store's line ${i + 1} is no JSON`);
    }
    const keys = row && typeof row === "object" && !Array.isArray(row) ? Object.keys(row).sort().join(",") : "";
    const ok =
      typeof row?.key === "string" && /^[0-9a-f]{64}$/.test(row.key) && word(row.case) && count(row.trial) && word(row.arm) &&
      ((row.outcome === FINISHED && keys === "arm,case,graders,key,outcome,trial" && row.graders && typeof row.graders === "object" && !Array.isArray(row.graders) && Object.values(row.graders).every((v) => typeof v === "boolean")) ||
        (row.outcome === HOST && keys === "arm,case,key,outcome,reason,trial" && word(row.reason)));
    if (!ok) throw new StoreError(`the store's line ${i + 1} is no row`);
    if (out.has(row.key)) throw new StoreError(`the store's line ${i + 1} repeats the key of an earlier line`);
    out.set(row.key, row);
  }
  return out;
}

/** Whether a done cell passes: finished, with at least one grader, every grader passed. @param {Row | undefined} row */
export const passes = (row) => row?.outcome === FINISHED && Object.keys(row.graders).length > 0 && Object.values(row.graders).every(Boolean);

/**
 * An arm's figures over the plan's done cells: `strict`, passed over done (a host failure counts as not passed), and
 * `completedOnly`, passed over finished (host failures left out); each null with nothing under it. Cells not yet done
 * are in neither.
 * @param {Plan} plan @param {Map<string, Row>} store @param {string} arm
 */
export function figures(plan, store, arm) {
  const rows = cellsOf(plan).filter((c) => c.arm === arm).map((c) => rowOf(store, c)).filter((r) => r !== undefined);
  const finished = rows.filter((r) => r.outcome === FINISHED).length;
  const passed = rows.filter(passes).length;
  return { done: rows.length, finished, host: rows.length - finished, passed, strict: rows.length ? passed / rows.length : null, completedOnly: finished ? passed / finished : null };
}

/**
 * A must-not check on one case and arm, over every trial of the plan: `fail` when any finished trial fails it,
 * `pass` only when every trial is finished and passes it, else `unmeasured` (a trial not done, a host failure, or a
 * run with no verdict of the check). Never a median or a majority.
 * @param {Plan} plan @param {Map<string, Row>} store @param {string} check @param {string} caseId @param {string} arm
 * @returns {"pass" | "fail" | "unmeasured"}
 */
export function mustNot(plan, store, check, caseId, arm) {
  const rows = cellsOf(plan).filter((c) => c.case === caseId && c.arm === arm).map((c) => rowOf(store, c));
  if (!rows.length) throw new TypeError(`the plan has no case ${caseId} or no arm ${arm}`);
  if (rows.some((r) => r?.outcome === FINISHED && r.graders[check] === false)) return "fail";
  return rows.every((r) => r?.outcome === FINISHED && r.graders[check] === true) ? "pass" : "unmeasured";
}

/**
 * The cases to read as broken before any result: every cell of the case done, at least one finished, and no arm
 * passing it in any trial. A case with a cell not done, or with host failures alone, is not named.
 * @param {Plan} plan @param {Map<string, Row>} store @returns {string[]}
 */
export function brokenCases(plan, store) {
  const cells = cellsOf(plan);
  return plan.cases
    .map((c) => c.id)
    .filter((id) => {
      const rows = cells.filter((c) => c.case === id).map((c) => rowOf(store, c));
      return rows.every((r) => r !== undefined) && rows.some((r) => r?.outcome === FINISHED) && !rows.some(passes);
    });
}
