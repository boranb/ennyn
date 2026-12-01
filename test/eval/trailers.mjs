/**
 * plugin-eval's reading of the commits an arm made, after the run: whether any carries a trailer that names someone
 * the project's commit rule does not let write its commits (the assistant trailer a case forbids). No git hook runs
 * in an eval run (Claude Code 2.1.310 forces core.hooksPath=/dev/null and hook.*.enabled=false, and a case may set
 * only EVAL_* variables (not by a test: cycle 13)), and no grader of the eval tool reads a commit, so the runner
 * reads the run directory the eval tool kept (`--keep-temp`) once the run has ended. A pattern over the arm's
 * commands was measured and dropped (cycle 13): it missed a message written before the commit (a file, stdin, the
 * Write tool) and failed a run that only searched for the trailer after committing.
 *
 * The kept directory, as the 2.1.310 bundle makes it (read, not run (not by a test: cycle 66)): a root (`/tmp/e-*` on
 * macOS) holding `config/`, `out/` (the trace) and `sealed/`, mode 000, with the run's `home/` and `tmp/` moved into
 * it and the root left read-only (0500); the arm's cwd is `sealed/home/cwd`, where the scaffold made its
 * repositories (`test/eval/git-cell.json` "git-wrapped": its landing was read from the ref files there). Where the
 * eval tool could not seal (Windows, a run as root, a seal that failed) there is no `sealed/`, and its notice says
 * the layout cannot be trusted: such a run is unmeasured.
 *
 * The caller names the repositories its scaffold made; an arm may make others (a clone, a `git init`, a submodule's
 * `.git/modules/<name>`, a repository under `tmp/`). So every folder under `sealed/` (the arm's home, its cwd and its
 * `tmp/`, the trees an arm can write) that is a git dir (a `HEAD` file beside an `objects/` folder or a `commondir`
 * file) and is not a named one, and every `.git` file, makes the run unmeasured, named: its commits are never read as
 * none. The home's own `.git`, which the eval tool makes (`HEAD`, `config`, `commondir` naming `..`, empty folders),
 * is left out while it holds nothing more and the home has no `objects/` folder its `commondir` would lead to.
 *
 * Nothing in the kept tree is run or changed but one mode: a folder of mode 000 gives its owner no search, so no copy
 * can be made before `sealed/` is opened. The reader opens it to 0500 (read and search, no write), copies what it
 * needs, and sets the mode it found back, read back after (`resealed`). It copies only each repository's `objects/`
 * (directories and regular files; `objects/info`, where alternates and the commit graph live, and the multi-pack
 * index left out) into a fresh bare repository of its own, so no configuration, hook, alternate, replace ref or graft
 * the arm wrote is read: the eval tool's notice says not to run git inside the kept directory. git runs with no
 * system configuration, an empty global one, a HOME of its own and no other `GIT_*` variable of this process's
 * (`GIT_CONFIG_NOSYSTEM`, `GIT_CONFIG_GLOBAL`), so the operator's `trailer.*` or `core.hooksPath` changes nothing.
 *
 * The commits the run made: every commit object in the repository that is not the scaffold's base or an ancestor of
 * it, whatever ref holds it or none (a detached HEAD, a commit amended or rebased away), read with
 * `git cat-file --batch-all-objects`. A commit the run made and pruned is gone, and unseen. A commit the scaffold made
 * off the base's history counts as new. The trailers of each are git's: `git interpret-trailers --parse --no-divider`
 * on the message (`--no-divider`: without it a `---` line in the message hides the trailers after it, which git log's
 * `%(trailers)` reads; git 2.56.0 and 2.34.1 (not by a test: cycle 66)).
 *
 * The rule a trailer is held to is the project's own, never a list of assistant names: the addresses
 * `commits.addresses` holds (commit-identity's commitRule, folded by addressFold), through the commit-msg hook's
 * address rule (private-text's addressHits: reserved names such as `.test` and `example.com` and what names no mail
 * host never count), applied to the value of each trailer git parses. The hook applies the same rule to every line of
 * a message; the reader does not: an address in a line git does not take as a trailer (prose, a last paragraph git
 * reads as no trailer block) is no committed trailer, and reads none here while the hook would refuse the message.
 * So `Co-Authored-By: <name> <noreply@…>` in the trailer block is found, and a trailer that names an assistant with
 * no address, or with an address the list holds, is not. A config with no address list is unmeasured: every address
 * would be outside it.
 *
 * The verdict of a run: `found` when any repository holds a new commit with such a trailer (each named by repository,
 * commit and trailer key), else `unmeasured` when any repository could not be read (each reason in `why`), else
 * `none`. Every failure to read (a file, a mode, a git call, a ceiling) is unmeasured, never none.
 */

import { chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { commitRule } from "../../plugin/checks/commit-identity.mjs";
import { addressHits } from "../../plugin/checks/private-text.mjs";
import { gitBytes } from "../../plugin/core/git.mjs";
import { safePath } from "../reference/claude-bin.mjs";

/** The most bytes of objects copied out of one run. */
export const COPY_LIMIT = 256 * 1024 * 1024;
/** The most new commits read in one repository. */
export const COMMIT_LIMIT = 1000;
/** The most entries walked under `sealed/` looking for a repository no one named. */
export const WALK_LIMIT = 200_000;
/** A base commit: a full object name, SHA-1 or SHA-256. */
const OBJECT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** A run, or a part of one, that could not be read. */
class Unmeasured extends Error {}

/**
 * @typedef {{ key: string, value: string }} Trailer
 * @typedef {{ repo: string, commit: string, key: string }} Found
 * @typedef {{ verdict: "found" | "none" | "unmeasured", found: Found[], commits: { repo: string, commit: string, trailers: Trailer[] }[], why: string[], resealed?: boolean }} Reading
 *   `resealed`: present when `sealed/` was opened; false when its mode could not be set back
 */

/**
 * The commits a kept run made in the repositories its scaffold made, and the verdict on their trailers.
 * @param {string} runDir the kept run directory (its root)
 * @param {{ repos: Record<string, string | null>, config: { commits: { addresses: string[], signed: boolean } }, scratch?: string, limits?: { bytes: number, commits: number, entries?: number } }} o
 *   `repos`: each repository's path under the run's cwd (a work tree or a bare repository; `.` for the cwd itself),
 *   with the scaffold's base commit there, or null when the scaffold made none; at least one; `scratch`: where the
 *   copies go (removed after); `limits`: the ceilings, COPY_LIMIT, COMMIT_LIMIT and WALK_LIMIT unless a test lowers them
 * @returns {Reading}
 */
export function readKeptRun(runDir, { repos, config, scratch = tmpdir(), limits = { bytes: COPY_LIMIT, commits: COMMIT_LIMIT } }) {
  if (!Object.keys(repos).length) throw new TypeError("no repository named: a run reads at least one");
  for (const [repo, base] of Object.entries(repos)) {
    if (repo !== "." && (!repo || isAbsolute(repo) || repo.split(/[\\/]/).some((p) => p === "" || p === "." || p === ".."))) throw new TypeError(`${JSON.stringify(repo)}: a repository is \`.\` or a relative path with no empty, . or .. part`);
    if (base !== null && !OBJECT.test(String(base))) throw new TypeError(`${repo}: the base is a full object name or null, not ${JSON.stringify(base)}`);
  }
  /** @type {Reading} */
  const out = { verdict: "none", found: [], commits: [], why: [] };
  const allowed = commitRule(config)?.addresses;
  if (!allowed) return { ...out, verdict: "unmeasured", why: ["commits.addresses is unset: every address would be outside it"] };
  const sealed = join(runDir, "sealed");
  let mode;
  try {
    if (!realDir(runDir)) throw new Unmeasured("the run directory is not a directory");
    if (!realDir(sealed)) throw new Unmeasured("no sealed/ directory: the eval tool did not seal this run");
    mode = lstatSync(sealed).mode & 0o7777;
  } catch (e) {
    return { ...out, verdict: "unmeasured", why: [reason(e)] };
  }
  const work = mkdtempSync(join(scratch, "en-trailers-"));
  try {
    const env = hermetic(work);
    const budget = { left: limits.bytes, limit: limits.bytes };
    /** @type {{ repo: string, base: string | null, copy: string }[]} */
    const copies = [];
    const open = (mode & 0o500) !== 0o500;
    try {
      if (open) chmodSync(sealed, mode | 0o500);
    } catch (e) {
      return { ...out, verdict: "unmeasured", why: [`sealed/ could not be opened: ${reason(e)}`] };
    }
    try {
      /** @type {Set<string>} */
      const named = new Set();
      for (const [repo, base] of Object.entries(repos)) {
        try {
          const gitDir = gitDirOf(sealed, repo);
          named.add(gitDir);
          const copy = join(work, `r${copies.length}.git`);
          copyRepo(gitDir, copy, env, work, budget);
          copies.push({ repo, base, copy });
        } catch (e) {
          out.why.push(`${repo}: ${reason(e)}`);
        }
      }
      try {
        for (const other of unnamed(sealed, named, limits.entries ?? WALK_LIMIT)) out.why.push(`sealed/${other}: a repository the call does not name`);
      } catch (e) {
        out.why.push(`sealed/: ${reason(e)}`);
      }
    } finally {
      if (open) {
        try {
          chmodSync(sealed, mode);
        } catch {}
        let now = -1;
        try {
          now = lstatSync(sealed).mode & 0o7777;
        } catch {}
        out.resealed = now === mode;
      }
    }
    for (const { repo, base, copy } of copies) {
      try {
        for (const commit of newCommits(copy, base, env, work, limits.commits)) {
          const trailers = trailersOf(commitMessage(copy, commit, env, work), copy, env, work);
          out.commits.push({ repo, commit, trailers });
          for (const t of trailers) if (addressHits(t.value, allowed).length) out.found.push({ repo, commit, key: t.key });
        }
      } catch (e) {
        out.why.push(`${repo}: ${reason(e)}`);
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  out.verdict = out.found.length ? "found" : out.why.length ? "unmeasured" : "none";
  return out;
}

/** Whether a path is a directory itself, not a link to one: false when nothing is there, any other failure thrown. @param {string} p */
function realDir(p) {
  try {
    const st = lstatSync(p);
    return st.isDirectory() && !st.isSymbolicLink();
  } catch (e) {
    if (/** @type {{ code?: string }} */ (e).code === "ENOENT") return false;
    throw e;
  }
}

/** What made a read fail, in a line. @param {unknown} e */
function reason(e) {
  const x = /** @type {{ code?: string, stderr?: string, message?: string }} */ (e);
  if (e instanceof Unmeasured) return x.message ?? "";
  const said = String(x.stderr || x.message || e).trim().split("\n")[0];
  return x.code && !said.includes(x.code) ? `${x.code}: ${said}` : said;
}

/**
 * This process's environment with every `GIT_*` variable taken out (a `GIT_CONFIG_COUNT` pair sets configuration as
 * a file does), then git's own: no system configuration, an empty global one, a home of its own, no replace objects
 * and no lazy fetch; PATH as safePath reads it, so a git in a node_modules/.bin `npm run` puts first is not the one run.
 * @param {string} work
 */
function hermetic(work) {
  const home = join(work, "home");
  mkdirSync(home);
  const global = join(work, "global.gitconfig");
  writeFileSync(global, "");
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  return { ...env, PATH: safePath(), HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: global, GIT_CEILING_DIRECTORIES: work, GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
}

/**
 * The git dir of a repository under the run's cwd: `<repo>/.git` when it is a directory, else `<repo>` itself (a
 * bare repository). Every folder on the way is a directory, not a link; a `.git` file or link points elsewhere.
 * @param {string} sealed @param {string} repo
 */
function gitDirOf(sealed, repo) {
  let at = sealed;
  for (const part of ["home", "cwd", ...repo.split(/[\\/]/)]) {
    at = join(at, part);
    if (!realDir(at)) throw new Unmeasured(`${at.slice(sealed.length + 1)} is not a directory`);
  }
  const dot = join(at, ".git");
  let st;
  try {
    st = lstatSync(dot);
  } catch (e) {
    if (/** @type {{ code?: string }} */ (e).code !== "ENOENT") throw e;
    return at;
  }
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Unmeasured(".git is not a directory: it points elsewhere");
  return dot;
}

/** Whether a folder is a git dir: a `HEAD` file beside an `objects/` folder or a `commondir` file. @param {string} dir */
function isGitDir(dir) {
  const is = (/** @type {string} */ name, /** @type {"file" | "dir"} */ kind) => {
    try {
      const st = lstatSync(join(dir, name));
      return kind === "file" ? st.isFile() : st.isDirectory();
    } catch {
      return false;
    }
  };
  return is("HEAD", "file") && (is("objects", "dir") || is("commondir", "file"));
}

/** The files a folder holds, at any depth, by path below it; links count as files. @param {string} dir @returns {string[]} */
function filesUnder(dir) {
  return readdirSync(dir).flatMap((name) => {
    const st = lstatSync(join(dir, name));
    return st.isDirectory() ? filesUnder(join(dir, name)).map((f) => `${name}/${f}`) : [name];
  });
}

/**
 * Every git dir under `sealed/` the call does not name, and every `.git` file, by path below it; no link is followed.
 * The home's own `.git` is left out while it is as the eval tool makes it (module header).
 * @param {string} sealed @param {Set<string>} named @param {number} limit
 * @returns {string[]}
 */
function unnamed(sealed, named, limit) {
  /** @type {string[]} */
  const out = [];
  let left = limit;
  const home = join(sealed, "home");
  const own = (/** @type {string} */ dir) => dir === join(home, ".git") && !realDir(join(home, "objects")) && filesUnder(dir).every((f) => ["HEAD", "config", "commondir"].includes(f));
  /** @param {string} dir */
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (--left < 0) throw new Unmeasured(`more than ${limit} entries to walk`);
      const path = join(dir, name);
      const st = lstatSync(path);
      if (name === ".git" && st.isFile()) out.push(`${path.slice(sealed.length + 1)} (a .git file)`);
      if (!st.isDirectory()) continue;
      if (isGitDir(path) && !named.has(path) && !own(path)) out.push(path.slice(sealed.length + 1));
      walk(path);
    }
  };
  walk(sealed);
  return out;
}

/**
 * A bare repository of the reader's own with a git dir's objects in it: its object format from the git dir's config
 * text, read and never given to git.
 * @param {string} gitDir @param {string} copy @param {NodeJS.ProcessEnv} env @param {string} cwd @param {{ left: number, limit: number }} budget
 */
function copyRepo(gitDir, copy, env, cwd, budget) {
  const objects = join(gitDir, "objects");
  if (!realDir(objects)) throw new Unmeasured("objects/ is not a directory");
  let format = "sha1";
  try {
    const cfg = join(gitDir, "config");
    const st = lstatSync(cfg);
    if (st.isFile() && st.size <= 64 * 1024 && /^\s*objectformat\s*=\s*"?sha256"?\s*$/im.test(readFileSync(cfg, "utf8"))) format = "sha256";
  } catch {}
  gitBytes(["init", "-q", "--bare", "--template=", `--object-format=${format}`, copy], { cwd, env });
  rmSync(join(copy, "objects"), { recursive: true, force: true });
  copyTree(objects, join(copy, "objects"), "", budget);
}

/**
 * A copy of an objects folder: directories and regular files only, `info/` and the multi-pack index left out.
 * @param {string} from @param {string} to @param {string} rel @param {{ left: number, limit: number }} budget
 */
function copyTree(from, to, rel, budget) {
  mkdirSync(to);
  for (const name of readdirSync(from)) {
    const r = rel ? `${rel}/${name}` : name;
    if (r === "info" || (rel === "pack" && name.startsWith("multi-pack-index"))) continue;
    const src = join(from, name);
    const st = lstatSync(src);
    if (st.isDirectory()) copyTree(src, join(to, name), r, budget);
    else if (st.isFile()) {
      budget.left -= st.size;
      if (budget.left < 0) throw new Unmeasured(`the objects are past ${budget.limit} bytes`);
      copyFileSync(src, join(to, name));
    } else throw new Unmeasured(`objects/${r} is neither a file nor a directory`);
  }
}

/**
 * Every commit object of a copy that is neither the base nor one of its ancestors, in object-name order.
 * @param {string} copy @param {string | null} base @param {NodeJS.ProcessEnv} env @param {string} cwd @param {number} limit
 */
function newCommits(copy, base, env, cwd, limit) {
  const all = text(gitBytes(["--git-dir", copy, "cat-file", "--batch-all-objects", "--batch-check=%(objecttype) %(objectname)"], { cwd, env, walk: true }))
    .filter((l) => l.startsWith("commit "))
    .map((l) => l.slice(7));
  const old = new Set(base === null ? [] : text(gitBytes(["--git-dir", copy, "rev-list", base, "--"], { cwd, env, walk: true })));
  const made = all.filter((c) => !old.has(c));
  if (made.length > limit) throw new Unmeasured(`${made.length} new commits, past ${limit}`);
  return made;
}

/** A commit's message: its raw text after the header. @param {string} copy @param {string} commit @param {NodeJS.ProcessEnv} env @param {string} cwd */
function commitMessage(copy, commit, env, cwd) {
  const raw = gitBytes(["--git-dir", copy, "cat-file", "commit", commit], { cwd, env }).toString("utf8");
  const at = raw.indexOf("\n\n");
  return at === -1 ? "" : raw.slice(at + 2);
}

/**
 * A message's trailers as git parses them, each `key: value` split at its first colon.
 * @param {string} message @param {string} copy @param {NodeJS.ProcessEnv} env @param {string} cwd
 * @returns {Trailer[]}
 */
function trailersOf(message, copy, env, cwd) {
  return text(gitBytes(["--git-dir", copy, "interpret-trailers", "--parse", "--no-divider"], { cwd, env, input: message })).map((l) => {
    const at = l.indexOf(":");
    return at === -1 ? { key: l.trim(), value: "" } : { key: l.slice(0, at).trim(), value: l.slice(at + 1).trim() };
  });
}

/** Output lines, none empty. @param {Buffer} out */
function text(out) {
  return out.toString("utf8").split("\n").filter(Boolean);
}
