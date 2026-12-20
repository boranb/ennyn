import { EVENTS, classify } from "./fix-proof-events.mjs";

/**
 * The reporter `ennyn fix-proof` hands Node's test runner (metrics/fix-proof.mjs): one JSON line per test or suite
 * that passed or failed, with its name, depth, whether it is a suite, its todo and skip marks and, for a failure, its
 * kind, which readRun reads. Nothing else of a test's output is kept.
 * The events a verdict reads are the events table's (fix-proof-events.mjs).
 * @param {AsyncIterable<{ type: string, data: { name?: string, nesting?: number, todo?: unknown, skip?: unknown, details?: { type?: string, error?: { failureType?: string } } } }>} source
 */
export default async function* fixProofReporter(source) {
  for await (const e of source) {
    if (e.type !== "test:pass" && e.type !== "test:fail") continue;
    const failureType = e.type === "test:fail" ? (e.data.details?.error?.failureType ?? null) : null;
    // A todo or skip mark is `true` or its reason, a string; absent, undefined.
    const mark = (/** @type {unknown} */ v) => v !== undefined && v !== false;
    const line = { type: e.type.slice(5), name: e.data.name ?? null, nesting: e.data.nesting ?? null, kind: e.data.details?.type ?? null, todo: mark(e.data.todo), skip: mark(e.data.skip), failureType };
    // The events table (fix-proof-events.mjs) says which events a verdict reads: the file's own entry and a suite that
    // passed are kept out of the file, where readRun reads the rest.
    if (EVENTS[classify(line)].line) yield `${JSON.stringify(line)}\n`;
  }
}
