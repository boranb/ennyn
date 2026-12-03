import { test } from "node:test";
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { CAP, QUIET_START_MS, assertCpuUnder, assertGrowth, assertUnder, cpuMs, cpuSince, scaledLimit, slowdown, startMs } from "./timing.mjs";

/** A reference read that must not happen. */
const unread = () => {
  throw new Error("the slowdown was read");
};
/** A machine `n` times slower than quiet. @param {number} n */
const slower = (n) => () => n * QUIET_START_MS;

test("timing: a node start is timed, and a machine no slower than quiet, or one that cannot be timed, reads as quiet", () => {
  const ms = startMs();
  assert.ok(Number.isFinite(ms) && ms > 0, String(ms));
  const times = [30, 10, 90];
  assert.equal(startMs(() => /** @type {number} */ (times.shift())), 30, "the median of three");
  const digits = [10, 2, 3];
  assert.equal(startMs(() => /** @type {number} */ (digits.shift())), 3, "by number, not by text");
  assert.equal(slowdown(slower(3)), 3);
  for (const read of [slower(0.5), slower(1), () => NaN, () => Infinity, () => -1]) assert.equal(slowdown(read), 1, String(read()));
});

test("timing: a time under its bound passes without reading the machine; past it, only the bound at the machine's speed then lets it pass", () => {
  assertUnder(999, 1000, "x", { read: unread });
  assertUnder(2999, 1000, "x", { read: slower(3) });
  assert.throws(() => assertUnder(1000, 1000, "the wait", { read: slower(1) }), /^AssertionError.*the wait: 1000 ms, past 1000 ms and past 1000 ms, the bound at the machine's speed then \(a node start 1\.0 times its quiet time\)/s);
  assert.throws(() => assertUnder(3000, 1000, "x", { read: slower(3) }), /past 3000 ms/);
  // At most CAP times: a time past that is too long at any load.
  assertUnder(CAP * 1000 - 1, 1000, "x", { read: slower(CAP * 4) });
  assert.throws(() => assertUnder(CAP * 1000, 1000, "x", { read: slower(CAP * 4) }), new RegExp(`past ${CAP * 1000} ms, the bound`));
});

test("timing: a CPU-time bound stays as given whatever the slowdown: it stands for the hook's own limit", () => {
  assertCpuUnder(1999, 2000, "x", { read: unread });
  assert.throws(() => assertCpuUnder(2000, 2000, "the reader", { read: slower(10) }), /^AssertionError.*the reader: 2000 ms of CPU, past 2000 ms/s);
  assert.throws(() => assertCpuUnder(2001, 2000, "x", { read: slower(CAP) }), /past 2000 ms/);
});

test("timing: a limit handed to the code under test grows with the slowdown, up to its cap", () => {
  assert.equal(scaledLimit(1500, { read: slower(1) }), 1500);
  assert.equal(scaledLimit(1500, { read: slower(2.5) }), 3750);
  assert.equal(scaledLimit(1500, { read: slower(50) }), 1500 * CAP);
  assert.equal(scaledLimit(1500, { cap: 3, read: slower(50) }), 4500);
});

test("timing: growth takes the best of runs made in turns, reads again past the bound, and fails only when every reading is past it", () => {
  // A measure that answers from a script: each call takes the next time of the function asked.
  const script = (/** @type {Record<string, number[]>} */ times) => {
    /** @type {string[]} */
    const calls = [];
    const measure = (/** @type {() => unknown} */ f) => {
      const name = String(f());
      calls.push(name);
      return /** @type {number} */ (times[name].shift());
    };
    return { measure, calls };
  };
  const small = () => "s";
  const large = () => "l";
  // Linear: eight times the input, eight times the time, at the first reading; small and large in turns.
  const linear = script({ s: [10, 9, 12], l: [80, 75, 90] });
  assert.equal(assertGrowth("x", small, large, 24, { measure: linear.measure }), (75 + 5) / (9 + 5));
  assert.deepEqual(linear.calls, ["s", "l", "s", "l", "s", "l"]);
  // One reading past the bound (a load), the next under it: a pass.
  const once = script({ s: [10, 10, 10, 10], l: [900, 900, 80, 80] });
  assert.equal(assertGrowth("x", small, large, 24, { runs: 2, measure: once.measure }), 85 / 15);
  // Past the bound at every reading: a step that grows faster than linear.
  const square = script({ s: [10, 10, 10], l: [640, 650, 660] });
  assert.throws(() => assertGrowth("dots: eight times the text", small, large, 24, { runs: 1, measure: square.measure }), /^AssertionError.*dots: eight times the text took 43\.0, then 43\.7, then 44\.3 times as long: 3 readings, each 24 or more/s);
  // The floor: a run of a few milliseconds does not decide.
  assert.equal(assertGrowth("x", small, large, 4, { runs: 1, tries: 1, floor: 10, measure: script({ s: [0], l: [20] }).measure }), 3);
  assert.throws(() => assertGrowth("x", small, large, 3, { runs: 1, tries: 1, floor: 10, measure: script({ s: [0], l: [20] }).measure }), /took 3\.0 times as long: 1 readings/);
  // The real measure: CPU time of a call, a number of milliseconds.
  const spent = cpuMs(() => {
    let x = 0;
    for (let i = 0; i < 1e6; i++) x += i;
    return x;
  });
  assert.ok(Number.isFinite(spent) && spent >= 0, String(spent));
  let called = 0;
  cpuMs(() => called++);
  assert.equal(called, 1, "the function is run once");
  // System time counts too: the kernel's work for the process is work done for it.
  const sys = process.cpuUsage();
  for (let i = 0; i < 20000; i++) statSync(".");
  const read = process.cpuUsage(sys);
  assert.ok(read.system > 0 && cpuSince(sys) >= (read.user + read.system) / 1000, JSON.stringify(read));
  // A wait is no CPU time: what a loaded machine makes the process wait for is not counted.
  const t0 = process.cpuUsage();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
  assert.ok(cpuSince(t0) < 150, `${cpuSince(t0)} ms of CPU in a 300 ms wait`);
});
