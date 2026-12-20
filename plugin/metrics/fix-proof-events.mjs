/**
 * What `ennyn fix-proof` makes of Node's test runner events, written once (metrics/fix-proof.mjs reads a run with
 * it, metrics/fix-proof-reporter.mjs drops with it what no verdict reads): which event counts as a test that ran,
 * which stops nothing but is no test, and which verdict a pair of run outcomes gives. Node 22.23.4's event shapes,
 * probed (not by a test: cycle 96); a change of either table is a design change, not a patch (node
 * fix-proof-design-decision).
 */

/**
 * The class of an event, and what it adds to a run's tally. `line`: the reporter writes it down.
 *  - passed: a test body that ran and passed; failed: one that ran and failed; timedOut: one that hit its time limit.
 *    Each is a test that ran.
 *  - skipped: a test marked skip or todo, passed or failed. It is no test that ran: a run of nothing else is
 *    inconclusive, and a todo test that fails fails nothing, as the runner counts it.
 *  - stopped: a test a hook failed (`hookFailed`) or its parent cancelled, at any depth, and a suite whose body
 *    failed: no body of its own ran. Left unrun, so the run is never a pass, and a run of nothing else is unrun.
 *  - container: a suite that passed, a parent that failed only through its subtests: nothing of its own.
 */
export const EVENTS = Object.freeze({
  passed: Object.freeze({ ran: 1, line: true }),
  failed: Object.freeze({ ran: 1, failed: 1, line: true }),
  timedOut: Object.freeze({ ran: 1, timeouts: 1, line: true }),
  skipped: Object.freeze({ skipped: 1, line: true }),
  stopped: Object.freeze({ stopped: 1, line: true }),
  container: Object.freeze({ line: false }),
});

/**
 * @typedef {{ type: string, kind?: string | null, todo?: boolean, skip?: boolean, failureType?: string | null }} RunnerEvent
 * @param {RunnerEvent} e a reporter line (the reporter's fields)
 * @returns {keyof typeof EVENTS}
 */
export function classify(e) {
  if (e.type !== "fail") return e.kind === "suite" ? "container" : e.todo || e.skip ? "skipped" : "passed";
  if (e.failureType === "subtestsFailed") return "container";
  if (e.kind === "suite" || e.failureType === "hookFailed" || e.failureType === "cancelledByParent") return "stopped";
  if (e.todo || e.skip) return "skipped";
  return e.failureType === "testTimeoutFailure" ? "timedOut" : "failed";
}

/**
 * The verdict of a pair of run outcomes (`pass`, `fail`, `unrun`), the fix's run first, then the base's. `why`
 * is the reason the verdict is given with; `"run"` stands for the unrun side's own cause (`fix:<cause>`,
 * `base:<cause>`). A fix that does not pass is never proven; a base that did not fail is never proven.
 */
export const VERDICTS = Object.freeze({
  pass: Object.freeze({
    fail: Object.freeze({ verdict: "proven", why: "provenRun" }),
    pass: Object.freeze({ verdict: "weak", why: "passesAtBase" }),
    unrun: Object.freeze({ verdict: "inconclusive", why: "run" }),
  }),
  fail: Object.freeze(Object.fromEntries(["fail", "pass", "unrun"].map((b) => [b, Object.freeze({ verdict: "inconclusive", why: "fixFails" })]))),
  unrun: Object.freeze(Object.fromEntries(["fail", "pass", "unrun"].map((b) => [b, Object.freeze({ verdict: "inconclusive", why: "run" })]))),
});
