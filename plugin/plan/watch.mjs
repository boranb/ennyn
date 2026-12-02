/**
 * `ennyn watch <silentMin> <maxMin> <dir>...`: a wait on a background agent or job that ends by itself. It reads the
 * newest modification time under the folders it is given, never a success file, and ends when nothing there changed
 * for `silentMin` minutes or when `maxMin` minutes have passed since it started, whichever comes first. Silence counts
 * from the newest change or from the start, whichever is later: a watch started on an agent resumed in an old
 * worktree gives it `silentMin` minutes before it calls it silent.
 *
 * The walk takes Node's file system calls only (no shell, no glob, no `find`), so it reads alike on macOS, Linux
 * and Windows. Each folder and each entry below it counts with its own time, read with lstat (a link is not
 * followed); `.git` and `node_modules` are skipped whole, and folders deeper than MAX_DEPTH are counted, not entered.
 * An entry gone between the listing and its stat is skipped: its folder's time shows the delete. Any other read
 * that fails is counted and named in the result, never read as no change: a change there was not seen, so the
 * silence the walk reports may be earlier than the truth, which wakes the waiter sooner, never later.
 *
 * A third end, `failed`, is the caller's: a `stop` check run at each check, before the other two, whose answer other
 * than null ends the wait at once (the CLI's: the watched agent's record ends on an API error).
 */

import { lstatSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** Names never entered nor counted: git's own writes and installed dependencies are no sign of an agent's work. */
export const SKIPPED = new Set([".git", "node_modules"]);
/** Levels below a named folder that are entered (the measured prototype's). */
export const MAX_DEPTH = 12;
/** The longest wait between two checks: a deadline is seen this soon after the wall clock passes it. */
export const CHECK_MS = 2 * 60_000;

/** @typedef {{ ms: number, path: string | null, unread: number, firstUnread: string | null }} Newest `ms` 0 and `path` null when nothing was read */

/** Whether an error says the entry is gone or no longer a folder: a change, never a failed read. @param {unknown} e */
const gone = (e) => ["ENOENT", "ENOTDIR"].includes(String(/** @type {NodeJS.ErrnoException} */ (e)?.code));

/**
 * The newest modification time under `dirs`, each folder's own time included.
 * @param {string[]} dirs
 * @param {{ depth?: number }} [opts]
 * @returns {Newest}
 */
export function newestUnder(dirs, { depth = MAX_DEPTH } = {}) {
  /** @type {Newest} */
  const found = { ms: 0, path: null, unread: 0, firstUnread: null };
  /** @param {string} path */
  const unread = (path) => {
    found.unread++;
    found.firstUnread ??= path;
  };
  /** @param {string} path @param {number} ms */
  const seen = (path, ms) => {
    if (ms > found.ms) {
      found.ms = ms;
      found.path = path;
    }
  };
  /** @param {string} dir @param {number} level */
  const walk = (dir, level) => {
    let names;
    try {
      names = readdirSync(dir);
    } catch (e) {
      if (!gone(e)) unread(dir);
      return;
    }
    for (const name of names) {
      if (SKIPPED.has(name)) continue;
      const path = join(dir, name);
      let st;
      try {
        st = lstatSync(path);
      } catch (e) {
        if (!gone(e)) unread(path);
        continue;
      }
      seen(path, st.mtimeMs);
      if (st.isDirectory() && level < depth) walk(path, level + 1);
    }
  };
  for (const dir of dirs) {
    try {
      // A named folder may be a link to one: followed, as the caller named it.
      seen(dir, statSync(dir).mtimeMs);
    } catch (e) {
      unread(dir);
      continue;
    }
    walk(dir, 1);
  }
  return found;
}

/**
 * Whether each named folder is one and can be listed, before the first check: `null` when all are, else the first that
 * is not and why: `missing` (not there, or not a folder: a mistake in the command) or `unread` with the error.
 * @param {string[]} dirs
 * @returns {null | { dir: string, why: "missing" } | { dir: string, why: "unread", error: string }}
 */
export function badFolder(dirs) {
  for (const dir of dirs) {
    try {
      if (!statSync(dir).isDirectory()) return { dir, why: "missing" };
      // A folder looked at but not listed (no read permission) would be read as no change for the whole wait.
      readdirSync(dir);
    } catch (e) {
      if (gone(e)) return { dir, why: "missing" };
      return { dir, why: "unread", error: String(/** @type {Error} */ (e)?.message ?? e) };
    }
  }
  return null;
}

/**
 * Checks the folders until one end holds: `failed` when `stop` answers other than null, else `silent` when the later of the newest time read and the start is `silentMs`
 * or more before now, else
 * `max` once `maxMs` has passed since the start; silent wins when both hold at one check. Between checks it sleeps
 * until the next deadline, at most `checkMs`, and every deadline is read against `now`, the wall clock.
 * @template T
 * @param {{ dirs: string[], silentMs: number, maxMs: number, checkMs?: number, now?: () => number, sleep?: (ms: number) => Promise<void>, read?: (dirs: string[]) => Newest, stop?: () => T | null }} opts
 * @returns {Promise<{ end: "failed" | "silent" | "max", newest: Newest, at: number, quietMs: number, ranMs: number, failed: T | null }>}
 */
export async function watchFolders({ dirs, silentMs, maxMs, checkMs = CHECK_MS, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), read = newestUnder, stop = () => null }) {
  const start = now();
  for (;;) {
    const newest = read(dirs);
    const failed = stop();
    const at = now();
    const quietMs = at - Math.max(newest.ms, start);
    const ranMs = at - start;
    if (failed !== null) return { end: "failed", newest, at, quietMs, ranMs, failed };
    if (quietMs >= silentMs) return { end: "silent", newest, at, quietMs, ranMs, failed };
    if (ranMs >= maxMs) return { end: "max", newest, at, quietMs, ranMs, failed };
    await sleep(Math.max(1, Math.min(checkMs, silentMs - quietMs, maxMs - ranMs)));
  }
}
