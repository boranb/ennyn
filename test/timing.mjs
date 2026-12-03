/**
 * Time in tests: one rule for every bound a load can move (node suite-wall-clock-limits). A file alone passed and the
 * same file failed in a whole suite on a loaded machine, for years of cycles: a linear-time check read 41.1 times where
 * it read 3.4 alone, and a node start that takes about 20 ms here took past 1 s. So a bound is judged at the speed the
 * machine has when it is read, and the speed is read the same way everywhere, from here:
 *
 * - the slowdown: how many times longer a node start that runs nothing takes now than on a quiet machine (the median of
 *   three starts, at least 1; a start that cannot be timed reads quiet, so nothing is loosened unmeasured);
 * - work done inside the test's own process is timed in CPU time (`cpuMs`, `cpuSince`), which a load moves little, and
 *   its bound (`assertCpuUnder`) is never scaled: it stands for a limit the code must meet at any load (a hook's 10 s);
 * - a wall-clock bound (`assertUnder`) holds when the time is under it, or under it times the slowdown read right after
 *   the time was past it (at most CAP times);
 * - a time limit handed to the code under test (`scaledLimit`) is the limit times the slowdown read before it, at most
 *   `cap` times, so a test can keep what must stay longer than it (a sleep the limit has to cut);
 * - a linear-time check (`assertGrowth`) compares CPU times, the small and the large input run in turns, the best of
 *   each, and a reading past the bound is taken again, up to three readings: a load moves one reading, a step that
 *   grows faster than linear moves every one.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

/** A node start that runs nothing, on a quiet machine: about 17 ms on the development Mac, rounded up. */
export const QUIET_START_MS = 20;
/** The most a wall-clock bound grows: past this a time is too long at any load. */
export const CAP = 10;

/** Wall-clock milliseconds of one node start that runs nothing. */
function nodeStart() {
  const t0 = performance.now();
  spawnSync(process.execPath, ["-e", ""], { stdio: "ignore" });
  return performance.now() - t0;
}

/**
 * Wall-clock milliseconds of a node start that runs nothing, the median of three: one start alone may meet a moment
 * of the load that the next does not.
 * @param {() => number} [once] one start's time
 */
export function startMs(once = nodeStart) {
  return [once(), once(), once()].sort((a, b) => a - b)[1];
}

/**
 * How many times slower than quiet the machine runs a node start now, at least 1.
 * @param {() => number} [read] the reference's time now, in ms
 */
export function slowdown(read = startMs) {
  const ms = read();
  return Number.isFinite(ms) && ms > QUIET_START_MS ? ms / QUIET_START_MS : 1;
}

/**
 * A time limit to give the code under test: `ms` times the slowdown now, at most `cap` times `ms`.
 * @param {number} ms @param {{ cap?: number, read?: () => number }} [o]
 */
export function scaledLimit(ms, { cap = CAP, read = startMs } = {}) {
  return Math.round(ms * Math.min(cap, slowdown(read)));
}

/**
 * Asserts a wall-clock time is under its bound at the machine's speed: under `ms`, or, read only once it is past, under
 * `ms` times the slowdown now (at most CAP times).
 * @param {number} took ms @param {number} ms the bound on a quiet machine @param {string} what what took the time
 * @param {{ read?: () => number }} [o]
 */
export function assertUnder(took, ms, what, { read = startMs } = {}) {
  if (took < ms) return;
  const s = Math.min(CAP, slowdown(read));
  assert.ok(took < ms * s, `${what}: ${Math.round(took)} ms, past ${ms} ms and past ${Math.round(ms * s)} ms, the bound at the machine's speed then (a node start ${s.toFixed(1)} times its quiet time)`);
}

/**
 * Asserts a CPU time is under its bound, as given at any load: the slowdown is a wall-clock reading, and a CPU time a
 * load hardly moves would otherwise pass at up to CAP times a hook's limit.
 * @param {number} took CPU ms @param {number} ms @param {string} what
 * @param {{ read?: () => number }} [_o] accepted and never read
 */
export function assertCpuUnder(took, ms, what, _o = {}) {
  assert.ok(took < ms, `${what}: ${Math.round(took)} ms of CPU, past ${ms} ms`);
}

/**
 * CPU milliseconds this process spent since `t0` (a `process.cpuUsage()`), user and system time: work done in the
 * process itself is timed by it, since a loaded machine makes its wall-clock time many times longer (a reader's 98 ms
 * alone read 1251 ms at load 73).
 * @param {NodeJS.CpuUsage} t0
 */
export function cpuSince(t0) {
  const { user, system } = process.cpuUsage(t0);
  return (user + system) / 1000;
}

/**
 * CPU milliseconds of one call of `f`.
 * @param {() => unknown} f
 */
export function cpuMs(f) {
  const t0 = process.cpuUsage();
  f();
  return cpuSince(t0);
}

/**
 * Asserts that `large` costs less than `bound` times what `small` costs: each run `runs` times in turns, the best of
 * each, `floor` ms added to both so a run of a few milliseconds does not decide. A reading past the bound is taken
 * again, `tries` readings in all; the last reading is returned.
 * @param {string} what the message's start, e.g. "spaces in a line: eight times the text"
 * @param {() => unknown} small @param {() => unknown} large @param {number} bound
 * @param {{ runs?: number, tries?: number, floor?: number, measure?: (f: () => unknown) => number }} [o]
 * @returns {number}
 */
export function assertGrowth(what, small, large, bound, { runs = 3, tries = 3, floor = 5, measure = cpuMs } = {}) {
  /** @type {number[]} */
  const readings = [];
  for (let i = 0; i < tries; i++) {
    let s = Infinity;
    let l = Infinity;
    for (let k = 0; k < runs; k++) {
      s = Math.min(s, measure(small));
      l = Math.min(l, measure(large));
    }
    const g = (l + floor) / (s + floor);
    readings.push(g);
    if (g < bound) return g;
  }
  assert.fail(`${what} took ${readings.map((g) => g.toFixed(1)).join(", then ")} times as long: ${tries} readings, each ${bound} or more`);
}
