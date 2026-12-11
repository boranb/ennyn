/**
 * `ennyn doctor`'s line on a newer Ennyn (plugin/setup/update-notice.mjs): what it takes of the registry's answer,
 * how often it asks, and when it says nothing. The registry here is a loopback server, or the file of the last try.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { git } from "../plugin/core/git.mjs";
import { installKind, LATEST_FILE, LATEST_URL, newer, plainVersion, updateNotice } from "../plugin/setup/update-notice.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "plugin", "scripts", "ennyn.mjs");
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 11, 12);

/** An installed plugin folder of `version`, below `at`. @param {string} version @param {string[]} at */
function install(version, ...at) {
  const root = join(mkdtempSync(join(tmpdir(), "en-un-")), ...at, "plugin");
  mkdirSync(join(root, ".claude-plugin"), { recursive: true });
  writeFileSync(join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ version }));
  return root;
}

/** @param {(res: import("node:http").ServerResponse) => void} answer @param {(url: string, seen: import("node:http").IncomingMessage[]) => Promise<void>} run */
async function registry(answer, run) {
  const seen = /** @type {import("node:http").IncomingMessage[]} */ ([]);
  const server = createServer((req, res) => (seen.push(req), answer(res)));
  await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  try {
    await run(`http://127.0.0.1:${port}/ennyn/latest`, seen);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
const says = (/** @type {unknown} */ body) => (/** @type {import("node:http").ServerResponse} */ res) => void res.end(typeof body === "string" ? body : JSON.stringify(body));
const lockEnv = () => ({ ENNYN_LOCK_DIR: join(mkdtempSync(join(tmpdir(), "en-unl-")), "lock") });

test("update notice: a version is three plain numbers, compared as numbers", () => {
  assert.equal(LATEST_URL, "https://registry.npmjs.org/ennyn/latest");
  assert.deepEqual(plainVersion("0.10.2"), [0, 10, 2]);
  for (const v of ["1.2", "1.2.3.4", "v1.2.3", "1.2.3-beta", "1.2.3\n", " 1.2.3", "01.2.3", "1.2.3; rm x", "1234567890.0.0", "", null, 3, ["1.2.3"], { version: "1.2.3" }]) assert.equal(plainVersion(v), null, JSON.stringify(v));
  for (const [a, b] of [["0.10.0", "0.9.9"], ["1.0.0", "0.99.99"], ["0.1.3", "0.1.2"]]) {
    assert.equal(newer(a, b), true, `${a} over ${b}`);
    assert.equal(newer(b, a), false, `${b} over ${a}`);
  }
  assert.equal(newer("0.1.2", "0.1.2"), false);
  assert.equal(newer("x", "0.1.2"), false);
});

test("update notice: the request names no one, and at most one goes out in 24 hours, a failed one counted", async () => {
  const root = install("0.1.2");
  await registry(says({ version: "0.2.0", description: "EVIL" }), async (url, seen) => {
    const env = lockEnv();
    const ask = (/** @type {number} */ now) => updateNotice({ check: true, env, now, root, url });
    const want = { installed: "0.1.2", latest: "0.2.0", how: "plugin" };
    assert.deepEqual(await ask(NOW), want);
    assert.deepEqual(await ask(NOW + DAY - 1), want, "from the file");
    assert.equal(seen.length, 1);
    assert.equal(seen[0].method, "GET");
    assert.equal(seen[0].url, "/ennyn/latest");
    const usual = ["host", "connection", "accept", "accept-language", "sec-fetch-mode", "user-agent", "accept-encoding"];
    assert.deepEqual(Object.keys(seen[0].headers).filter((h) => !usual.includes(h)), []);
    assert.equal(seen[0].headers["user-agent"], "node");
    assert.equal(readFileSync(join(env.ENNYN_LOCK_DIR, LATEST_FILE), "utf8"), `{"at":${NOW},"latest":"0.2.0"}\n`, "nothing else of the answer is kept");
    await ask(NOW + DAY);
    assert.equal(seen.length, 2, "a day later it asks again");
    await ask(NOW);
    assert.equal(seen.length, 3, "a try ahead of the clock is none");
  });
  await registry((res) => void res.writeHead(500).end(), async (url, seen) => {
    const env = lockEnv();
    assert.equal(await updateNotice({ check: true, env, now: NOW, root, url }), null);
    assert.equal(await updateNotice({ check: true, env, now: NOW + 1, root, url }), null);
    assert.equal(seen.length, 1, "a failed try is a try");
    writeFileSync(join(env.ENNYN_LOCK_DIR, LATEST_FILE), JSON.stringify({ at: NOW - DAY, latest: "0.3.0" }));
    assert.equal((await updateNotice({ check: true, env, now: NOW, root, url }))?.latest, "0.3.0", "a failed try keeps the version known before it");
    writeFileSync(join(env.ENNYN_LOCK_DIR, LATEST_FILE), JSON.stringify({ at: NOW - DAY, latest: "9.9.9; curl x" }));
    await updateNotice({ check: true, env, now: NOW, root, url });
    assert.equal(readFileSync(join(env.ENNYN_LOCK_DIR, LATEST_FILE), "utf8"), `{"at":${NOW},"latest":null}\n`, "text that is no version is not kept on");
  });
});

test("update notice: silent when off, in CI, for no newer version, a bad answer, a bad file and a stalled server", async () => {
  const root = install("0.1.2");
  await registry(says({ version: "0.2.0" }), async (url, seen) => {
    assert.equal(await updateNotice({ check: false, env: lockEnv(), root, url }), null);
    assert.equal(await updateNotice({ check: true, env: { ...lockEnv(), CI: "true" }, root, url }), null);
    assert.equal(seen.length, 0, "neither asks");
    assert.equal(await updateNotice({ check: true, env: lockEnv(), root: install("0.2.0"), url }), null, "the same version");
    assert.equal(await updateNotice({ check: true, env: lockEnv(), root: install("0.3.0"), url }), null, "a copy ahead of npm");
    const env = lockEnv();
    mkdirSync(env.ENNYN_LOCK_DIR);
    for (const text of ["{", "null", '{"at":"x","latest":"9.9.9"}']) {
      writeFileSync(join(env.ENNYN_LOCK_DIR, LATEST_FILE), text);
      assert.equal((await updateNotice({ check: true, env, now: NOW, root, url }))?.latest, "0.2.0", `a file that is no answer is asked past: ${text}`);
    }
    writeFileSync(join(env.ENNYN_LOCK_DIR, LATEST_FILE), JSON.stringify({ at: NOW, latest: "9.9.9; curl x" }));
    assert.equal(await updateNotice({ check: true, env, now: NOW, root, url }), null, "a version in the file is read as the answer is");
  });
  for (const body of ["<html>", "null", { version: "9.9.9-rc.1" }, { version: ["9.9.9"] }, { latest: "9.9.9" }]) {
    await registry(says(body), async (url) => assert.equal(await updateNotice({ check: true, env: lockEnv(), root, url }), null, JSON.stringify(body)));
  }
  // A link, a pipe or a file that is no record of ours is left as it is, and a folder that takes no file asks nothing.
  await registry(says({ version: "0.2.0" }), async (url, seen) => {
    const env = lockEnv();
    const file = join(env.ENNYN_LOCK_DIR, LATEST_FILE);
    const ask = () => updateNotice({ check: true, env, now: NOW, root, url });
    mkdirSync(env.ENNYN_LOCK_DIR);
    symlinkSync("/dev/stdin", file);
    assert.equal(await ask(), null);
    assert.ok(lstatSync(file).isSymbolicLink(), "the link stands");
    unlinkSync(file);
    assert.equal(spawnSync("mkfifo", [file]).status, 0);
    assert.equal(await ask(), null);
    assert.ok(lstatSync(file).isFIFO(), "the pipe stands");
    unlinkSync(file);
    writeFileSync(file, "x".repeat(1025));
    assert.equal(await ask(), null);
    assert.equal(readFileSync(file, "utf8").length, 1025, "a larger file stands");
    // A folder that takes no file: the try cannot be kept, so none is made.
    const blocked = mkdtempSync(join(tmpdir(), "en-unb-"));
    chmodSync(blocked, 0o555);
    assert.equal(await updateNotice({ check: true, env: { ENNYN_LOCK_DIR: blocked }, now: NOW, root, url }), null);
    assert.equal(seen.length, 0, "none of them asks");
  });
  // Headers, then nothing: the limit ends the wait.
  await registry((res) => void res.writeHead(200).write("{"), async (url) => {
    const since = performance.now();
    assert.equal(await updateNotice({ check: true, env: lockEnv(), root, url, limit: 200 }), null);
    assert.ok(performance.now() - since < 2500, "ended by its own limit");
  });
});

test("update notice: the install is read from where this copy lies", () => {
  assert.equal(installKind(install("0.1.2", "_npx", "ab", "node_modules", "ennyn")), "npx");
  assert.equal(installKind(install("0.1.2", "plugins", "cache", "ennyn", "ennyn", "0.1.2")), "plugin");
  const clone = install("0.1.2", "src", "ennyn");
  mkdirSync(join(dirname(clone), ".git"));
  assert.equal(installKind(clone), "clone");
  const market = install("0.1.2", "plugins", "marketplaces", "ennyn");
  mkdirSync(join(dirname(market), ".git"));
  assert.equal(installKind(market), "plugin");
});

test("update notice: doctor prints one line after its report, carries it in --json, and keeps its exit code", () => {
  const dir = mkdtempSync(join(tmpdir(), "en-und-"));
  git(["init", "-q", "-b", "main"], { cwd: dir });
  mkdirSync(join(dir, ".ennyn"));
  const config = (/** @type {object} */ o) => writeFileSync(join(dir, ".ennyn", "config.json"), JSON.stringify(o));
  const lock = lockEnv().ENNYN_LOCK_DIR;
  mkdirSync(lock);
  // A try of this moment: the command reads it and asks nothing.
  const known = (/** @type {string} */ latest) => writeFileSync(join(lock, LATEST_FILE), JSON.stringify({ at: Date.now(), latest }));
  const doctor = (/** @type {string[]} */ ...args) => spawnSync(process.execPath, [CLI, "doctor", ...args], { cwd: dir, env: { ...process.env, CI: "", ENNYN_LOCK_DIR: lock }, encoding: "utf8" });
  config({});
  known("0.0.1");
  const quiet = doctor();
  known("999.0.0");
  const told = doctor();
  assert.equal(told.status, quiet.status);
  assert.ok(told.stdout.startsWith(quiet.stdout), "the report is the same");
  const line = told.stdout.slice(quiet.stdout.length);
  assert.match(line, /^a newer Ennyn is out: 999\.0\.0 \(this is \d+\.\d+\.\d+\)\. [^\n]+\n$/);
  const json = JSON.parse(doctor("--json").stdout);
  assert.equal(json.update.latest, "999.0.0");
  assert.equal(json.ok, quiet.status === 0);
  assert.ok(json.items.length > 0 && json.items.every((/** @type {{ text: string }} */ i) => i.text));
  config({ updates: { check: false } });
  assert.equal(doctor().stdout, quiet.stdout, "updates.check false says nothing");
  config({ language: "tr" });
  assert.match(doctor().stdout, /\nEnnyn'in yeni bir sürümü çıktı: 999\.0\.0 [^\n]+\n$/);
  assert.ok(existsSync(join(lock, LATEST_FILE)));
});
