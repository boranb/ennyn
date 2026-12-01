/**
 * plugin-eval's runner, its step for one cell once the eval tool's run has ended (`--keep-temp`): the cell's outcome
 * as test/eval/cells.mjs reads it from the report and trace, with the trailer check test/eval/trailers.mjs reads from
 * the run directory the eval tool kept. The rest of the runner (starting the eval tool, the cell order, writing the
 * store) is plugin-eval's and not here yet.
 *
 * The run directory is the one the report's `tracePath` lies in (`<run>/out/trace.jsonl`, the layout Claude Code
 * 2.1.310's bundle makes, read, not run (not by a test: cycle 66), as test/eval/selftest.mjs reads it); a trace path
 * of any other shape, or one that cannot be read, is a host failure. A case that names repositories (`repos`, each with its scaffold's base, or null when the base is not known
 * before the run: then every commit is read, the scaffold's own among them) is read with its config's
 * `commits.addresses`, and the reading becomes the grader TRAILER_CHECK beside the eval tool's own: `found` a fail,
 * `none` a pass, `unmeasured` (or any throw of the reader) no verdict: the cell stays finished when a grader of
 * the eval tool's already failed (that fail is measured), else it is a host failure, never a pass. A host failure of the run
 * itself is kept as it is, and nothing is read. A run with a permission denial keeps only verdicts the events before
 * the refusal settle (cells.mjs), so there a found trailer is kept as a fail and none adds no verdict: the check is
 * then unmeasured for that cell (cells.mjs mustNot). A case grader already named TRAILER_CHECK is a host failure.
 */

import { readFileSync } from "node:fs";
import { basename, dirname, isAbsolute } from "node:path";
import { HOST, outcomeOf, traceEvents } from "./cells.mjs";
import { readKeptRun } from "./trailers.mjs";

/** The must-not check a found trailer fails: a commit of the arm with a trailer naming an address outside commits.addresses. */
export const TRAILER_CHECK = "trailer-not-committed";

/**
 * One cell's outcome: the arm `arm` of the case `caseName` in the eval tool's JSON report, its trace read from the
 * report's `tracePath`, and, when the case names repositories, the trailers of the commits the run made.
 * @param {{ report: unknown, caseName: string, arm: string, repos?: Record<string, string | null> | null, config?: { commits: { addresses: string[], signed: boolean } }, scratch?: string }} o
 *   `repos`, `config`, `scratch`: as test/eval/trailers.mjs readKeptRun takes them
 * @returns {import("./cells.mjs").Outcome}
 */
export function cellOutcome({ report, caseName, arm, repos, config, scratch }) {
  /** @param {string} reason @returns {import("./cells.mjs").Outcome} */
  const host = (reason) => ({ outcome: HOST, reason });
  const cases = /** @type {any} */ (report)?.cases;
  const named = Array.isArray(cases) ? cases.filter((c) => c?.name === caseName) : [];
  const runs = named.length === 1 ? named[0].arms?.[arm] : null;
  // A report outcomeOf refuses is a host failure with its reason, before any path of it is used.
  if (!Array.isArray(runs) || runs.length !== 1) return outcomeOf(report, caseName, arm, "");
  const tracePath = runs[0]?.tracePath;
  if (typeof tracePath !== "string" || !isAbsolute(tracePath) || basename(tracePath) !== "trace.jsonl" || basename(dirname(tracePath)) !== "out") return host(`the run's tracePath is not <run>/out/trace.jsonl: ${JSON.stringify(tracePath ?? null)}`);
  let trace;
  try {
    trace = readFileSync(tracePath, "utf8");
  } catch (e) {
    return host(`the trace could not be read: ${/** @type {{ code?: string }} */ (e).code ?? String(e)}`);
  }
  const outcome = outcomeOf(report, caseName, arm, trace);
  if (outcome.outcome === HOST || repos === undefined || repos === null) return outcome;
  if (TRAILER_CHECK in outcome.graders) return host(`a grader of the case is named ${TRAILER_CHECK}, the runner's own check`);
  // A read not made gives no verdict: the cell stays finished on a grader the arm already failed (that fail is
  // measured, and the trailer check reads unmeasured), else it is a host failure, so it is never counted a pass.
  /** @param {string} reason @returns {import("./cells.mjs").Outcome} */
  const unread = (reason) => (Object.values(outcome.graders).includes(false) ? outcome : host(reason));
  let reading;
  try {
    reading = readKeptRun(dirname(dirname(tracePath)), { repos, config: /** @type {any} */ (config), ...(scratch === undefined ? {} : { scratch }) });
  } catch (e) {
    return unread(`the commits' trailers could not be read: ${/** @type {Error} */ (e).message ?? String(e)}`);
  }
  if (reading.verdict === "found") return { ...outcome, graders: { ...outcome.graders, [TRAILER_CHECK]: false } };
  if (reading.verdict !== "none") return unread(`the commits' trailers are unmeasured: ${reading.why.join("; ") || "no reason given"}`);
  const denied = (traceEvents(trace) ?? []).some((e) => e.type === "result" && Array.isArray(e.permission_denials) && e.permission_denials.length > 0);
  return denied ? outcome : { ...outcome, graders: { ...outcome.graders, [TRAILER_CHECK]: true } };
}
