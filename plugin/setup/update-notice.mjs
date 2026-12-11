/**
 * Whether a newer Ennyn is out, for the line `ennyn doctor` prints after its own report (graph node update-notice).
 *
 * One GET of the package's latest version on the npm registry, with nothing of the project or the user in it, at most
 * once in DAY a machine user: the try is kept in `ennyn-latest.json` in the folder `ennyn lock` uses (ENNYN_LOCK_DIR, else
 * ~/.ennyn-lock), written before the question is asked, so a machine off line does not wait at each doctor and a
 * folder that cannot be written asks nothing. No hook calls this. Nothing
 * is asked or said with `CI` set or `updates.check` false, and every failure is silence: the notice never changes what
 * doctor answers.
 *
 * The answer, and the file, are untrusted text: a version of three plain numbers is taken, and nothing else of either
 * is kept or shown.
 */

import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_REGISTRY, fetchJson } from "../checks/deps.mjs";
import { lockDir } from "../core/heavy-lock.mjs";

/** Where the version is asked. */
export const LATEST_URL = `${DEFAULT_REGISTRY}/ennyn/latest`;
/** The file of the last try, in the lock folder. */
export const LATEST_FILE = "ennyn-latest.json";
const DAY = 24 * 60 * 60 * 1000;
const LIMIT = 3000;
const OWN_ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");

/** A version of three plain numbers, or null. @param {unknown} v @returns {number[] | null} */
export function plainVersion(v) {
  const m = typeof v === "string" ? /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.exec(v) : null;
  return m ? m.slice(1).map(Number) : null;
}

/** Whether version `a` is above `b`; false when either is no plain version. @param {unknown} a @param {unknown} b */
export function newer(a, b) {
  const [x, y] = [plainVersion(a), plainVersion(b)];
  if (!x || !y) return false;
  const i = x.findIndex((n, at) => n !== y[at]);
  return i >= 0 && x[i] > y[i];
}

/**
 * How this copy was installed, from where it lies: under `node_modules` by npm (npx, or a global install), in a git
 * checkout of its own a clone, else the plugin (Claude Code's copy; its marketplace folder is a checkout too).
 * @param {string} root the `plugin/` folder this code runs from @returns {"npx" | "clone" | "plugin"}
 */
export function installKind(root) {
  const parts = root.split(/[\\/]/);
  if (parts.includes("node_modules")) return "npx";
  const market = parts.some((p, i) => p === "plugins" && parts[i + 1] === "marketplaces");
  return !market && existsSync(join(dirname(root), ".git")) ? "clone" : "plugin";
}

/** The last try: its time and the version it left known; null when there is none to go by. @param {string} file */
function lastTry(file) {
  try {
    const { at, latest } = JSON.parse(readFileSync(file, "utf8"));
    return Number.isFinite(at) ? { at: Number(at), latest: plainVersion(latest) ? String(latest) : null } : null;
  } catch {
    return null;
  }
}

/** Whether the path is free or a small regular file: a link, a pipe or a device is neither read nor replaced. @param {string} file */
function plainOrFree(file) {
  const s = lstatSync(file, { throwIfNoEntry: false });
  return !s || (s.isFile() && s.size <= 1024);
}

/** Keeps a try, whole or not at all: whether it is kept. @param {string} file @param {{ at: number, latest: string | null }} record */
function keep(file, record) {
  const part = `${file}.${process.pid}`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(part, `${JSON.stringify(record)}\n`, { flag: "wx" });
    renameSync(part, file);
    return true;
  } catch {
    try {
      unlinkSync(part);
    } catch {
      // never written
    }
    return false;
  }
}

/** The registry's answer, within LIMIT whatever the connection does. @param {string} url @param {number} limit */
async function askLatest(url, limit) {
  const stop = new AbortController();
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  const late = new Promise((_, fail) => {
    timer = setTimeout(() => (stop.abort(), fail(new Error("deadline"))), limit);
  });
  try {
    return /** @type {{ version?: unknown } | null} */ (await Promise.race([fetchJson(url, stop.signal, { held: 0 }), late]));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The newer version to tell of, or null: none is out, none could be read, or nobody is to be told.
 * @param {{ check: boolean, env?: NodeJS.ProcessEnv, now?: number, root?: string, url?: string, limit?: number }} o
 *   `check`: the config's `updates.check`; `url` and `limit` are the tests'
 * @returns {Promise<{ installed: string, latest: string, how: "npx" | "clone" | "plugin" } | null>}
 */
export async function updateNotice({ check, env = process.env, now = Date.now(), root = OWN_ROOT, url = LATEST_URL, limit = LIMIT }) {
  if (!check || env.CI) return null;
  try {
    const installed = JSON.parse(readFileSync(join(root, ".claude-plugin", "plugin.json"), "utf8")).version;
    if (!plainVersion(installed)) return null;
    const file = join(lockDir(env), LATEST_FILE);
    if (!plainOrFree(file)) return null;
    const last = lastTry(file);
    let latest = last?.latest ?? null;
    // A time ahead of the clock is no try of today's: the clock moved.
    if (!last || now - last.at >= DAY || last.at > now) {
      if (!keep(file, { at: now, latest })) return null;
      const version = await askLatest(url, limit).then((a) => a?.version, () => null);
      if (plainVersion(version)) keep(file, { at: now, latest: (latest = String(version)) });
    }
    return latest !== null && newer(latest, installed) ? { installed, latest, how: installKind(root) } : null;
  } catch {
    return null;
  }
}
