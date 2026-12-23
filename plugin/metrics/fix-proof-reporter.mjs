/**
 * The node --test reporter `ennyn fix-proof` runs a test file with (metrics/fix-proof.mjs): one JSON object once the run
 * is over, `{ rows, stderr }`. Loaded in the node --test process itself: Node's modules only.
 *
 * A row is a test that ended: its names from the top down, numbered where two siblings share one, so the same test is
 * found again in another run of the file. `kind`: pass, fail, skip or todo; a suite is no row unless it failed. `bare`:
 * node's own row for the file, which it gives a file that reported no test: passed when its process ended at exit 0,
 * failed when it did not load or ended early. An older runner wraps every file's tests in that row: there it is no name
 * above them, and no row when it failed only by them. `failure`: node's failureType, but `hookFailed` for a test a hook of its own
 * (`t.before`) failed, which node reports as the test's code (test/fix-proof.test.mjs "a hook that fails inside a test"):
 * the error's stack passes through node's TestHook, or a subtest failed in a hook with the same message. A hook whose
 * error shows neither (no subtest, thrown under more calls than a stack keeps) still reads as the test's own.
 * A suite whose own body failed is `suiteBody`.
 */

import { resolve } from "node:path";

/** @typedef {{ name: string, kind: "pass" | "fail" | "skip" | "todo", bare: boolean, failure: string | null }} Row */
/** @typedef {{ nesting: number, name: string, file?: string, line?: number, column?: number, skip?: string | boolean, todo?: string | boolean, message?: string, details?: { type?: string, error?: { failureType?: string, message?: string, cause?: { message?: string, stack?: string } | string } } }} EventData */

/** The most of the file's stderr kept: it only words a reason. */
const STDERR_KEPT = 64 * 1024;
const HOOK_FRAME = /\bTestHook\.run \(node:internal\/test_runner\//;
/** Whether an event is node's own entry for the file, which stands at its first character, as no test so named does. @param {EventData} data */
const ofFile = (data) => data.nesting === 0 && data.file !== undefined && (data.line ?? 1) === 1 && (data.column ?? 1) === 1 && resolve(data.name) === resolve(data.file);
const marked = (/** @type {string | boolean | undefined} */ v) => v !== undefined && v !== false;

/** @param {EventData} data */
function messageOf({ details }) {
  const cause = details?.error?.cause;
  return typeof cause === "object" && cause ? cause.message : (cause ?? details?.error?.message);
}

/** @param {EventData} data @param {(string | undefined)[]} below what hooks failed its subtests with */
function failureOf(data, below) {
  const error = data.details?.error;
  const type = error?.failureType ?? "unknown";
  if (type !== "testCodeFailure") return type;
  if (data.details?.type === "suite") return "suiteBody";
  const stack = typeof error?.cause === "object" ? error.cause?.stack : undefined;
  return HOOK_FRAME.test(stack ?? "") || below.includes(messageOf(data)) ? "hookFailed" : type;
}

/** @param {AsyncIterable<{ type: string, data: EventData }>} source @returns {AsyncGenerator<string>} */
export default async function* fixProofReporter(source) {
  /** @type {Row[]} */
  const rows = [];
  /** The names above the test that runs, each with the siblings seen under it. @type {{ name: string, seen: Map<string, number> }[]} */
  const above = [{ name: "", seen: new Map() }];
  let stderr = "";
  /** What hooks failed with, by the nesting of the test they failed. @type {(string | undefined)[][]} */
  const hooks = [];
  for await (const { type, data } of source) {
    if (type === "test:stderr") stderr = (stderr + data.message).slice(0, STDERR_KEPT);
    else if (type === "test:start") {
      above.length = data.nesting + 1;
      const parent = above[data.nesting];
      const n = (parent.seen.get(data.name) ?? 0) + 1;
      parent.seen.set(data.name, n);
      const own = n === 1 ? data.name : `${data.name} (${n})`;
      above.push({ name: ofFile(data) ? "" : parent.name ? `${parent.name} > ${own}` : own, seen: new Map() });
    } else if (type === "test:pass" || type === "test:fail") {
      const kind = marked(data.todo) ? "todo" : marked(data.skip) ? "skip" : type === "test:pass" ? "pass" : "fail";
      const failure = type === "test:fail" ? failureOf(data, hooks[data.nesting + 1] ?? []) : null;
      // The subtests this test had are told; what its own hooks failed with is for the test above it.
      hooks.length = Math.min(hooks.length, data.nesting + 1);
      if (failure === "hookFailed") (hooks[data.nesting] ??= []).push(messageOf(data));
      const bare = ofFile(data);
      if (kind === "fail" ? bare && failure === "subtestsFailed" : data.details?.type === "suite") continue;
      rows.push({ name: above[data.nesting + 1]?.name ?? data.name, kind, bare, failure });
    }
  }
  yield JSON.stringify({ rows, stderr });
}
