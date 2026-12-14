/**
 * The agent's secret setup, as the settings files and the environment hold it: the mode Claude Code runs in (the
 * no-bypass mode /ennyn:init offers, or the agent as it is), the sandbox and its `credentials`, the Read deny rules for
 * `.env*`, `~/.ssh` and `~/.aws`, CLAUDE_CODE_SUBPROCESS_ENV_SCRUB, the Claude Code config folder inside a git work
 * tree (transcripts are plaintext there), and literal secrets in `.mcp.json`. init-scan and doctor report it; init
 * writes the no-bypass block only on the user's yes (skills/init/agent-mode.md).
 *
 * It says what the files hold, not what Claude Code will do: managed settings and command-line flags are not read.
 * The values that keep a file and those that make Claude Code skip it whole were measured on Claude Code 2.1.310
 * (`test/reference.test.mjs` "reference: the no-bypass block /ennyn:init writes") and 2.1.319 (not by a test: no record; permissions.mjs KEPT holds the first; any other value of those keys may make it skip the file); the block
 * is written with kept values only. A reading of the files, not proof: Claude Code skips a file whole for a wrong value
 * of any of its keys, and Ennyn checks only the keys it reads; a session started in a subdirectory reads that
 * directory's .claude/.
 */

import { lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { readIfThere } from "../core/files.mjs";
import { gitRun, repoPath } from "../core/git.mjs";
import { textSecrets } from "../checks/secrets.mjs";
import { githubHosts, KEPT, parseSettings, SETTINGS, SETTINGS_LIMIT } from "./permissions.mjs";

/** Each Read deny rule proposed, with the spellings counted as it; any other spelling is a rule missing (a warning). */
export const READ_DENY = /** @type {const} */ ([
  { rule: "Read(.env*)", same: ["Read(**/.env*)"] },
  { rule: "Read(~/.ssh/**)", same: [] },
  { rule: "Read(~/.aws/**)", same: [] },
]);
/** Credential folders a sandboxed command reads unless they are denied. */
export const CREDENTIAL_FILES = /** @type {const} */ (["~/.ssh", "~/.aws"]);
/** Variables proposed for a `deny` entry when the environment sets them: Claude Code has no built-in list. */
export const CREDENTIAL_VARS = /** @type {const} */ (["GITHUB_TOKEN", "GH_TOKEN", "NPM_TOKEN", "NODE_AUTH_TOKEN", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "ANTHROPIC_API_KEY", "OPENAI_API_KEY"]);
export const SCRUB = "CLAUDE_CODE_SUBPROCESS_ENV_SCRUB";

/**
 * Whether Claude Code reads the scrub variable as set: 1, true, yes or on, any case, trimmed (2.1.310 and 2.1.319)
 * (not by a test: no record).
 * In the process environment it also forces the permission mode to `default` at start, over bypassPermissions,
 * --dangerously-skip-permissions and `permissions.defaultMode` (measured on 2.1.310; the same code is in 2.1.319)
 * (not by a test: no record).
 * Set only in a project file's `env` it did not change the mode (2.1.310); whether it scrubs from there is not
 * measured (not by a test: no record).
 * @param {unknown} v
 */
export const scrubOn = (v) => typeof v === "string" && ["1", "true", "yes", "on"].includes(v.trim().toLowerCase());

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
/** @param {unknown} v @returns {any[]} */
const list = (v) => (Array.isArray(v) ? v : []);
/** @param {unknown} e */
const firstLine = (e) => String(/** @type {Error} */ (e)?.message ?? e).split("\n")[0];

/**
 * The Claude Code config folder: CLAUDE_CONFIG_DIR, else `.claude` in the home folder.
 * @param {NodeJS.ProcessEnv} env
 */
export const configDir = (env) => env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), ".claude");

/**
 * The block the no-bypass mode writes, exact: every key and value kind one Claude Code keeps the file with, measured
 * on 2.1.310 (`test/reference/claude-code.json`, its cell `settings-no-bypass-block`) for one allowWrite entry
 * and no allow list; lists of strings in `allowWrite` and `permissions.allow` are kinds it keeps; this block whole is
 * not recorded. `credentials` holds `deny` entries only:
 * a project file's `mask` entries are not honored (Claude Code docs, sandboxing).
 *
 * What a cycle's own steps need beyond what the sandbox allows anyway (the working directory, with its `.git` but for
 * `hooks` and `config`, and the per-user temp folder whose path Claude Code puts in TMPDIR for sandboxed commands, docs
 * of 2.1.332 (not by a test: no record)): writes to `folder` (`cycle.folder`: the cycle's worktrees, briefs and labs), to the lock folder (`lock`,
 * heavy-lock.mjs lockDir) and to the state dir (`stateDir`, absolute: a git dir outside the work tree is no part of the
 * working directory); Edit and Write in `folder` (an `Edit` allow rule: outside the working directories acceptEdits
 * asks); Read of the plugin's own files (`pluginRoot`, a `Read` allow rule, absolute; skipped when it is no POSIX path
 * or holds a pattern character); the hosts the project's commands reach (hostSources). What it cannot cover is named
 * in skills/init/agent-mode.md, and test/no-bypass-coverage.test.mjs holds every command a cycle runs to this block.
 * @param {{ folder: string | null, hosts: readonly string[], vars: readonly string[], lock?: string | null, stateDir?: string | null, pluginRoot?: string | null }} facts
 */
export function noBypassBlock({ folder, hosts, vars, lock = null, stateDir = null, pluginRoot = null }) {
  const root = pluginRoot?.replace(/\/+$/, "") ?? "";
  const allow = [
    ...(root.startsWith("/") && !/[*?[\]()]/.test(root) ? [`Read(/${root}/**)`] : []),
    ...(folder !== null ? [`Edit(${folder.startsWith("/") ? "/" : ""}${folder}/**)`] : []),
  ];
  return {
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: true,
      filesystem: { allowWrite: [...new Set([folder, lock, stateDir].filter((p) => p !== null))] },
      network: { allowedDomains: [...hosts] },
      credentials: { files: CREDENTIAL_FILES.map((path) => ({ path, mode: "deny" })), envVars: vars.map((name) => ({ name, mode: "deny" })) },
    },
    permissions: { defaultMode: "acceptEdits", disableBypassPermissionsMode: "disable", ...(allow.length ? { allow } : {}), deny: READ_DENY.map((r) => r.rule) },
  };
}

/**
 * @typedef {{ path: string, result: "made", made: string }
 *   | { path: string, result: "there" }
 *   | { path: string, result: "outside" | "link" | "notFolder" }
 *   | { path: string, result: "failed", why: string }} FolderMade
 */

/**
 * Makes each folder of a no-bypass block's `allowWrite` (`~/…` from `home`, or absolute) that is not there yet: on Linux
 * and WSL2 an entry for a path that does not exist has no effect (Claude Code's settings docs, read 2026-12-15), so
 * init makes them before it writes the block (skills/init/agent-mode.md). Only below a folder of `home` whose name
 * starts with `.ennyn`, or in `gitDir` (the project's common git dir, real path), as spelled and again as the real path
 * of the nearest part that is there, so a link on the way does not lead out (`outside`, `link`). A missing folder is
 * made with every missing part 0700 (Node's recursive mkdir gives the mode to each); one that is there is left as it
 * is, a link to a folder too; something else in its place is `notFolder`. Any other error is `failed`.
 * @param {readonly string[]} paths @param {{ home: string, gitDir: string | null }} where
 * @returns {FolderMade[]}
 */
export function makeFolders(paths, { home, gitDir }) {
  /** Whether `p` is a place Ennyn may make a folder in, against the home folder and git dir given. @param {string} p @param {string} h @param {string | null} g */
  const allowed = (p, h, g) => {
    const below = (/** @type {string} */ root) => {
      const rel = relative(root, p);
      return rel !== "" && !isAbsolute(rel) && !rel.split(sep).includes("..") ? rel.split(sep) : null;
    };
    return below(h)?.[0].startsWith(".ennyn") === true || (g !== null && below(g) !== null);
  };
  return paths.map((entry) => {
    const path = entry.startsWith("~/") ? join(home, entry.slice(2)) : entry;
    if (!isAbsolute(path) || !allowed(resolve(path), resolve(home), gitDir)) return { path, result: "outside" };
    try {
      let there = resolve(path);
      for (;;) {
        try {
          lstatSync(there);
          break;
        } catch (e) {
          if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ENOENT" || dirname(there) === there) throw e;
          there = dirname(there);
        }
      }
      if (there === resolve(path)) return statSync(path).isDirectory() ? { path, result: "there" } : { path, result: "notFolder" };
      // The part that is there, as the file system reads it, with the rest after it.
      const real = join(realpathSync(there), relative(there, resolve(path)));
      if (!allowed(real, realpathSync(home), gitDir)) return { path, result: "link" };
      const made = mkdirSync(path, { recursive: true, mode: 0o700 });
      return made === undefined ? { path, result: "there" } : { path, result: "made", made };
    } catch (e) {
      return { path, result: "failed", why: firstLine(e) };
    }
  });
}

/**
 * The hosts the project's own commands reach, each once with where it came from: `package`, the npm registry with a
 * package.json; `github`, for each GitHub host a remote names, that host and the API host gh sends to (githubHosts);
 * with `deps` (security.deps, when the project has a lock file its paths match and `online` is on) the host of each
 * registry and of its downloads API, and of `advisories`, as `ennyn deps` contacts them: `default` for a host Ennyn's
 * own defaults name (`defaults`, DEFAULTS.security.deps), `config` for one only the project's config names, which a
 * commit can set, so init shows it as the config's. A value that is no URL gives none. Others the user names.
 * @param {{ npm: boolean, github: readonly string[], deps?: DepsHosts | null, defaults?: DepsHosts | null }} has `github`: the GitHub hosts of the remotes (remotesByHost)
 * @returns {{ host: string, from: "package" | "github" | "default" | "config" }[]}
 */
export function hostSources({ npm, github, deps = null, defaults = null }) {
  const own = new Set(defaults ? depsHosts(defaults) : []);
  /** @type {{ host: string, from: "package" | "github" | "default" | "config" }[]} */
  const out = [];
  const add = (/** @type {string} */ host, /** @type {"package" | "github" | "default" | "config"} */ from) => {
    if (!out.some((h) => h.host === host)) out.push({ host, from });
  };
  if (npm) add("registry.npmjs.org", "package");
  for (const h of github.flatMap(githubHosts)) add(h, "github");
  if (deps) for (const h of depsHosts(deps)) add(h, own.has(h) ? "default" : "config");
  return out;
}

/** @typedef {{ registries: Record<string, string | null>, advisories: string }} DepsHosts */

/** The hosts `ennyn deps` asks under a deps config. @param {DepsHosts} deps */
const depsHosts = (deps) => [...Object.entries(deps.registries).flat(), deps.advisories].flatMap(hostOf);

/** A URL's host as allowedDomains takes it (brackets kept on an IPv6 address); none for "", null or no URL. @param {unknown} url */
function hostOf(url) {
  if (typeof url !== "string" || url === "") return [];
  try {
    const host = new URL(url).hostname;
    return host ? [host] : [];
  } catch {
    return [];
  }
}

/**
 * What the files and the environment hold. `pf` reads the project's own files (setup/scan.mjs projectFiles); the
 * user's settings are read from the config folder. A read that fails, or a file that leads out of the
 * repository, is in `unmeasured`, never read as absent; a file holding a value of a key KEPT names that is not a kept
 * kind is in `drops` (Claude Code may skip it whole), any other it skips in `unread`. With any of these among the
 * settings files the mode is not claimed (`mode` `unmeasured`).
 * @param {{ env?: NodeJS.ProcessEnv, pf: { read: (rel: string, opts?: { limit?: number }) => string | null | undefined } }} opts
 */
export function secretSetup({ env = process.env, pf }) {
  /** @type {string[]} */
  const unmeasured = [];
  /** @type {string[]} */
  const drops = [];
  /** @type {string[]} */
  const unread = [];
  const dir = configDir(env);
  const userPath = join(dir, "settings.json");
  // Highest first: local, then shared, then the user's (Claude Code's order below managed settings and flags).
  /** @type {{ path: string, user: boolean, read: () => string | null | undefined }[]} */
  const files = [
    { path: SETTINGS[1], user: false, read: () => pf.read(SETTINGS[1], { limit: SETTINGS_LIMIT }) },
    { path: SETTINGS[0], user: false, read: () => pf.read(SETTINGS[0], { limit: SETTINGS_LIMIT }) },
    { path: userPath, user: true, read: () => readIfThere(userPath, { limit: SETTINGS_LIMIT }) },
  ];
  /** @type {{ path: string, user: boolean, json: Record<string, any> }[]} */
  const read = [];
  for (const f of files) {
    /** @type {string | null | undefined} */
    let text;
    try {
      text = f.read();
    } catch (e) {
      unmeasured.push(/** @type {NodeJS.ErrnoException} */ (e)?.code === "EFBIG" ? `${f.path} could not be read: over 2 MB` : firstLine(e));
      continue;
    }
    // A link out of the repository is not followed (projectFiles), and is no absent file.
    if (text === undefined) unmeasured.push(`${f.path} leads out of the repository, not read`);
    if (text === null || text === undefined) continue;
    const parsed = parseSettings(text, f.path);
    if ("json" in parsed) read.push({ ...f, json: parsed.json });
    else if (KEPT.some((k) => parsed.unread === `${f.path} ${k.key}`)) drops.push(parsed.unread);
    else unread.push(parsed.unread);
  }
  /** The value at `keys` in the first file, highest first, that defines it. @param {string[]} keys */
  const first = (keys) => {
    for (const f of read) {
      const v = keys.reduce((/** @type {any} */ o, k) => (isObject(o) ? o[k] : undefined), f.json);
      if (v !== undefined) return v;
    }
    return undefined;
  };
  const enabled = first(["sandbox", "enabled"]) === true;
  const failIfUnavailable = first(["sandbox", "failIfUnavailable"]) === true;
  const bypassOff = first(["permissions", "disableBypassPermissionsMode"]) === "disable";
  // The sandbox's network lists as Claude Code 2.1.332 builds them, read in its binary (not by a test: no record):
  // allowedDomains merged across the files with each WebFetch(domain:…) allow rule; with strictAllowlist true in the
  // user's file (a project file's is ignored), the project files' entries are left out; deniedDomains and each
  // WebFetch(domain:…) deny rule from every file.
  const strict = read.some((f) => f.user && f.json.sandbox?.network?.strictAllowlist === true);
  const domains = (/** @type {Record<string, any>} */ json, /** @type {"allowedDomains" | "deniedDomains"} */ key, /** @type {"allow" | "deny"} */ rules) => [
    ...list(json.sandbox?.network?.[key]).filter((d) => typeof d === "string"),
    ...list(json.permissions?.[rules]).flatMap((r) => /^WebFetch\(domain:(.+)\)$/s.exec(typeof r === "string" ? r : "")?.[1] ?? []),
  ];
  const network = {
    allowed: read.filter((f) => f.user || !strict).flatMap((f) => domains(f.json, "allowedDomains", "allow")),
    denied: read.flatMap((f) => domains(f.json, "deniedDomains", "deny")),
  };
  const defaultMode = first(["permissions", "defaultMode"]);

  const deny = read.flatMap((f) => list(f.json.permissions?.deny));
  const readDeny = READ_DENY.filter((r) => ![r.rule, ...r.same].some((s) => deny.includes(s))).map((r) => r.rule);

  const home = env.HOME || homedir();
  // Credential entries Claude Code applies from each file: a project file's mask entries it does not.
  const applied = (/** @type {"files" | "envVars"} */ kind) =>
    read.flatMap((f) => list(f.json.sandbox?.credentials?.[kind]).filter((e) => isObject(e) && (e.mode === "deny" || (e.mode === "mask" && f.user))));
  // Named by file, list and index, never by a value from the file: a name pasted wrong can be the token itself.
  const maskIgnored = read
    .filter((f) => !f.user)
    .flatMap((f) => ["files", "envVars"].flatMap((k) => list(f.json.sandbox?.credentials?.[k]).flatMap((e, i) => (isObject(e) && e.mode === "mask" ? [`${f.path} sandbox.credentials.${k}[${i}]`] : []))));
  const names = new Set(applied("envVars").map((e) => e.name));
  const paths = new Set(applied("files").map((e) => String(e.path).replace(/\/+$/, "").replace(/^\/\//, "/").replace(home, "~")));
  const unprotected = [...CREDENTIAL_FILES.filter((p) => !paths.has(p)), ...CREDENTIAL_VARS.filter((n) => env[n] && !names.has(n))];

  const settingsUnread = unmeasured.length > 0 || drops.length > 0 || unread.length > 0;
  const mcp = mcpSecrets(pf, unmeasured);
  return {
    // Not claimed when a settings file was not read whole: what it holds may decide the mode.
    mode: settingsUnread ? "unmeasured" : enabled && failIfUnavailable && bypassOff ? "noBypass" : "asIs",
    sandbox: { enabled, failIfUnavailable, network },
    bypassOff,
    defaultMode: typeof defaultMode === "string" ? defaultMode : null,
    readDeny,
    // Only where a sandbox runs the commands: with none, every command reads them anyway, and the mode line says so.
    unprotected: enabled ? unprotected : [],
    maskIgnored,
    scrub: { env: scrubOn(env[SCRUB]), files: read.filter((f) => isObject(f.json.env) && scrubOn(f.json.env[SCRUB])).map((f) => f.path) },
    // git gets the process environment with the given one over it: a caller that gives only a few variables still runs git.
    configFolder: configFolder(dir, { ...process.env, ...env }),
    mcp,
    drops,
    unread,
    unmeasured,
    userSettings: userPath,
  };
}

/**
 * The config folder, the git work tree it lies in (`top`, null when none) and the transcripts git would take: files
 * under its `projects` folder that git tracks (`git ls-files`) and that it lists as untracked and not ignored (`git
 * ls-files --others --exclude-standard`, which `git add -A` adds). `error` when git could not say: never read as none.
 * @param {string} dir @param {NodeJS.ProcessEnv} env
 * @returns {{ path: string, top: string | null, tracked: number, untracked: number, error?: string }}
 */
export function configFolder(dir, env) {
  const none = { path: dir, top: null, tracked: 0, untracked: 0 };
  // No such folder: there are no transcripts to hold.
  if (!isFolder(dir)) return none;
  /** @type {string | null} */
  let top;
  try {
    top = repoPath("--show-toplevel", { cwd: dir, env });
  } catch (e) {
    return { ...none, error: firstLine(e) };
  }
  if (top === null) return none;
  if (!isFolder(join(dir, "projects"))) return { ...none, top };
  /** @type {number[]} */
  const counts = [];
  for (const args of [["ls-files", "-z", "--", "projects"], ["ls-files", "-z", "--others", "--exclude-standard", "--", "projects"]]) {
    const r = gitRun(args, { cwd: dir, env });
    if (r.error || r.status !== 0) return { ...none, top, error: (r.stderr || firstLine(r.error ?? r.status)).trim().split("\n")[0] };
    counts.push(r.stdout.split("\0").filter(Boolean).length);
  }
  return { path: dir, top, tracked: counts[0], untracked: counts[1] };
}

/** Whether a folder is there. @param {string} dir */
function isFolder(dir) {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The literal secrets `.mcp.json` holds: kind and line, never the value. Read as text, and each JSON string written
 * with a backslash decoded, where a `\u` escape can hide one from the text: scanned as `<key>: <value>`, so a kind
 * that needs its label (an AWS secret key) is found, at the string's own line. One pass over the text's strings: a
 * large file costs its length, not its length times its strings. null when there is no file; a file that leads out of
 * the repository is said in `unmeasured`.
 * @param {{ read: (rel: string, opts?: { limit?: number }) => string | null | undefined }} pf @param {string[]} unmeasured
 * @returns {{ kind: string, line: number }[] | null}
 */
function mcpSecrets(pf, unmeasured) {
  /** @type {string | null | undefined} */
  let text;
  try {
    text = pf.read(".mcp.json", { limit: SETTINGS_LIMIT });
  } catch (e) {
    unmeasured.push(/** @type {NodeJS.ErrnoException} */ (e)?.code === "EFBIG" ? ".mcp.json could not be read: over 2 MB" : firstLine(e));
    return null;
  }
  if (text === undefined) unmeasured.push(".mcp.json leads out of the repository, not read");
  if (typeof text !== "string") return null;
  /** @type {{ kind: string, line: number }[]} */
  const hits = textSecrets(text).map((s) => ({ kind: s.kind, line: s.line }));
  let line = 1;
  let at = 0;
  let key = "";
  for (const m of text.matchAll(/"(?:[^"\\\n]|\\.)*"/g)) {
    for (let i = at; i < /** @type {number} */ (m.index); i++) if (text.charCodeAt(i) === 10) line++;
    at = /** @type {number} */ (m.index);
    /** @type {string} */
    let decoded;
    try {
      decoded = JSON.parse(m[0]);
    } catch {
      continue;
    }
    const isKey = /^\s*:/.test(text.slice(at + m[0].length, at + m[0].length + 64));
    // A string with no backslash reads as written: the text scan above saw it.
    if (m[0].includes("\\")) for (const s of textSecrets(isKey ? decoded : `${key}: ${decoded}`)) hits.push({ kind: s.kind, line });
    if (isKey) key = decoded;
  }
  // A string both scans see (a token before an escape) is one hit.
  return [...new Map(hits.map((h) => [`${h.line} ${h.kind}`, h])).values()];
}
