// Removed config keys: every key a release's defaults held is in today's defaults or in REMOVED_KEYS, and a config
// holding one fails naming what replaces it, not as an unknown key. The keys each release held are
// test/__fixtures__/config-keys/<tag>.json, written once from that tag's DEFAULTS.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigError, DEFAULTS, REMOVED_KEYS, configFrom } from "../plugin/core/config.mjs";

const KEYS = join(dirname(fileURLToPath(import.meta.url)), "__fixtures__", "config-keys");

/** Free-form maps: what is below them is the project's, no config key (core/config.mjs OPEN_MAPS). */
const OPEN = new Set(["graph.exports", "graph.fields", "security.deps.registries"]);

/** Every dotted key path an object of defaults holds, a section and what is in it. @param {object} o @returns {string[]} */
function keyPaths(o, pre = "") {
  return Object.entries(o).flatMap(([k, v]) => {
    const p = pre ? `${pre}.${k}` : k;
    return v && typeof v === "object" && !Array.isArray(v) && !OPEN.has(p) ? [p, ...keyPaths(v, p)] : [p];
  });
}

/** A tag's three numbers. @param {string} v */
const parts = (v) => v.slice(1).split(".").map(Number);
/** @param {string} a @param {string} b */
const before = (a, b) => {
  const [x, y] = [parts(a), parts(b)];
  const i = x.findIndex((n, j) => n !== y[j]);
  return i !== -1 && x[i] < y[i];
};

/** Each release's keys, oldest first. */
const RELEASES = readdirSync(KEYS)
  .filter((f) => f.endsWith(".json"))
  .map((f) => ({ tag: f.slice(0, -".json".length), keys: /** @type {string[]} */ (JSON.parse(readFileSync(join(KEYS, f), "utf8"))) }))
  .sort((a, b) => (before(a.tag, b.tag) ? -1 : 1));

const TODAY = new Set(keyPaths(DEFAULTS));

/** A config of the given JSON object, as configFrom loads it, and its problems; [] when it loads. With no map given, configFrom's own (REMOVED_KEYS). */
function problemsOf(/** @type {unknown} */ user, /** @type {any} */ removed = undefined) {
  try {
    configFrom(JSON.stringify(user), { cwd: "/nonexistent-ennyn-project", configPath: ".ennyn/config.json", ...(removed === undefined ? {} : { removed }) });
    return [];
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    return e.problems;
  }
}

/** The smallest config that holds a dotted key, with a placeholder value. @param {string} key */
const holding = (key) => key.split(".").reduceRight((/** @type {unknown} */ v, k) => ({ [k]: v }), 1);

/** The first part of a key that today's defaults lack: where the loader stops and says what is wrong. @param {string} key */
const firstGone = (key) => {
  const p = key.split(".");
  for (let i = 1; i <= p.length; i++) if (!TODAY.has(p.slice(0, i).join("."))) return p.slice(0, i).join(".");
  return null;
};

test("config keys: a fixture for each release from v0.1.0, each a sorted list of dotted keys with no repeat", () => {
  assert.deepEqual(RELEASES.slice(0, 4).map((r) => r.tag), ["v0.1.0", "v0.1.1", "v0.1.2", "v0.1.3"]);
  for (const { tag, keys } of RELEASES) {
    assert.match(tag, /^v\d+\.\d+\.\d+$/, tag);
    assert.ok(keys.length > 0 && keys.every((k) => typeof k === "string" && /^[A-Za-z][A-Za-z0-9]*(\.[A-Za-z][A-Za-z0-9]*)*$/.test(k)), `${tag}: dotted keys`);
    assert.deepEqual(keys, [...new Set(keys)].sort(), `${tag}: sorted, each once`);
  }
});

test("config keys: every key a release held is in today's defaults or removed, and a config holding it fails naming its replacement", () => {
  let gone = 0;
  for (const { tag, keys } of RELEASES) {
    for (const key of keys) {
      const at = firstGone(key);
      if (at === null) continue;
      gone++;
      assert.ok(Object.hasOwn(REMOVED_KEYS, at), `${tag} held "${key}", which today's defaults do not: "${at}" goes in REMOVED_KEYS (core/config.mjs) with what replaces it`);
      const said = problemsOf(holding(key));
      assert.ok(said.length >= 1, `${key}: a config holding it does not load`);
      assert.ok(!said.some((p) => p.startsWith("unknown key")), `${key}: said as an unknown key: ${said.join("; ")}`);
      assert.equal(said[0], `"${at}" was removed in ${REMOVED_KEYS[at].version}: ${"use" in REMOVED_KEYS[at] ? `use "${REMOVED_KEYS[at].use}"` : REMOVED_KEYS[at].instead}`);
    }
  }
  // Measured when this test was written (cycle 95): no key a release held is gone, so the map is empty.
  assert.equal(gone === 0, Object.keys(REMOVED_KEYS).length === 0, "an empty map while nothing is gone");
});

test("config keys: each entry of the map is a key a release held and today's defaults do not, gone in a later version, with a replacement today's defaults hold or what to do", () => {
  for (const [key, entry] of Object.entries(REMOVED_KEYS)) {
    assert.ok(!TODAY.has(key), `${key}: still in today's defaults`);
    const held = RELEASES.filter((r) => r.keys.includes(key));
    assert.ok(held.length > 0, `${key}: no release held it, so it is no removal to list`);
    assert.match(entry.version, /^v\d+\.\d+\.\d+$/, `${key}: version`);
    assert.ok(held.every((r) => before(r.tag, entry.version)), `${key}: held by a release at or after ${entry.version}`);
    const keys = Object.keys(entry).sort();
    if ("use" in entry) {
      assert.deepEqual(keys, ["use", "version"], `${key}: fields`);
      assert.ok(TODAY.has(entry.use), `${key}: its replacement "${entry.use}" is in today's defaults`);
    } else {
      assert.deepEqual(keys, ["instead", "version"], `${key}: fields`);
      assert.ok(typeof entry.instead === "string" && /\p{L}/u.test(entry.instead) && !/[\r\n]/.test(entry.instead), `${key}: what to do, on one line`);
    }
  }
});

test("config keys: a removed key fails with what replaces it before the unknown-key error, each where it stands, with the rest of what is wrong", () => {
  // Made-up entries: the map at HEAD is empty, so the lookup is held here.
  const removed = {
    "planner.oldKnob": { version: "v0.1.4", use: "planner.goal" },
    oldSection: { version: "v0.2.0", instead: "take it out: nothing reads it" },
  };
  assert.deepEqual(problemsOf({ planner: { oldKnob: 1 } }, removed), ['"planner.oldKnob" was removed in v0.1.4: use "planner.goal"']);
  assert.deepEqual(problemsOf({ oldSection: { a: 1 } }, removed), ['"oldSection" was removed in v0.2.0: take it out: nothing reads it'], "a section, said where the loader stops");
  assert.deepEqual(problemsOf({ language: "xx", planner: { oldKnob: 1, typo: 2 } }, removed), ['"planner.oldKnob" was removed in v0.1.4: use "planner.goal"', 'unknown key "planner.typo"', '"language" must be "en" or "tr"']);
  // The map names a dotted path: the same name elsewhere is an unknown key, and a name every object inherits is no entry.
  assert.deepEqual(problemsOf({ oldKnob: 1 }, removed), ['unknown key "oldKnob"']);
  assert.deepEqual(problemsOf({ planner: { goal: null } }, { ...removed, "planner.goal": { version: "v0.1.4", use: "x" } }), [], "a key today's defaults hold loads, whatever the map says");
  assert.deepEqual(problemsOf({ planner: { inherited: 1 } }, Object.create({ "planner.inherited": { version: "v0.1.4", use: "planner.goal" } })), ['unknown key "planner.inherited"'], "only the map's own entries are looked up");
  assert.throws(() => configFrom(null, { cwd: "/nonexistent-ennyn-project", configPath: ".ennyn/config.json", override: { planner: { oldKnob: 1 } }, removed }), (e) => e instanceof ConfigError && e.problems.join("; ") === '"planner.oldKnob" was removed in v0.1.4: use "planner.goal"', "an override is held to the map too");
  // Control: with no map, the same config is an unknown key.
  assert.deepEqual(problemsOf({ planner: { oldKnob: 1 } }, {}), ['unknown key "planner.oldKnob"']);
});
