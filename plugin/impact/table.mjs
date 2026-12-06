/**
 * Impact table: five questions answered by commands before a risky change
 * (shared decision, gate, accept/reject rule) is written.
 *
 *   S1 who else reads or decides this     references + twin roots + co-change
 *   S2 which other paths reach this state entry-point files referencing the symbol
 *   S3 what is newly accepted / rejected  tests and corpora next to the files, tests importing them
 *   S4 the ceiling / failed measurement   ceiling registry + catch / fallback returns
 *   S5 where fakes come from              tests mocking the module, fixtures they cite
 *
 * Every row has an answer. A row that cannot be measured says so
 * ("unmeasured: <reason>"); an empty cell would read as "nothing to worry about".
 */

import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { present, readIfThere, readRegular } from "../core/files.mjs";
import { isAbsolute, join, posix, relative } from "node:path";
import { git, gitMaybe, gitRun } from "../core/git.mjs";
import { matchAny } from "../core/glob.mjs";
import { clipped, t } from "../core/i18n.mjs";

/**
 * @typedef {{ id: string, question: string, answer: string, commands: string[] }} ImpactRow
 * @typedef {{ rows: ImpactRow[] }} ImpactTable
 * @typedef {{ label: string, text: string, measured: boolean }} Part
 */

const LIST_MAX = 10;
/** The commits a file must share with an input file to count as changing with it. */
const COCHANGE_MIN = 3;
const OUTPUT_LINES = 40;
const ENTRY_POINT_RE = /(route|handler|cron|schedul|(?:^|[/._-])cli(?:[/._-]|$)|import|webhook|job)/i;
const CATCH_RE = /\bcatch\b\s*[({]/g;
const FALLBACK_RETURN_RE = /\breturn\s+(?:\[\s*\]|null|0)(?![\w.])/g;
const SPECIFIER_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)(["'`])([^"'`\n]+)\1/g;
/**
 * An import or require statement at the start of a line (its braces may span lines), or an awaited dynamic
 * import: text quoted inside a string is not one.
 */
const STATEMENT_RE = /^[ \t]*(?:(?:import|export)\b[^"'`;]*?(?:\bfrom\s*)?|(?:const|let|var)\b[^\n"'`]*?=\s*(?:await\s+)?(?:require|import)\s*\(\s*|require\s*\(\s*)(["'])([^"'\n]+)\1|(?<![\w"'`])await\s+import\s*\(\s*(["'])([^"'\n]+)\3/gm;
/**
 * A test by its name or its place: x.test.js / x.spec.js, or a file under a top-level test directory
 * that is not a helper, fixture, mock or support file.
 */
const TEST_FILE_RE = /\.(?:test|spec)\.[^/]+$|^(?:test|tests|__tests__|spec)\/(?!(?:.*\/)?(?:helpers?|fixtures?|__fixtures__|support|mocks?|__mocks__|utils?|factories)\/)/;
const MOCK_CALL_RE = /\b(?:(?:vi|jest)\.(?:mock|doMock|unstable_mockModule)|mock\.module|mock)\s*\(\s*(["'`])([^"'`\n]+)\1/g;
const FAKE_RE = /\b(?:vi|jest)\.(?:mock|doMock|fn|spyOn|stubGlobal)\s*\(|\bmock\.(?:fn|method|module|getter|setter)\s*\(|\bmock\s*\(|\bstub\s*\(|\bsinon\./;
const CODE_EXT_RE = /\.(?:[mc]?[jt]sx?)$/;
/** The file list S3 and S5 read, as a person would run it. */
const LIST_COMMAND = "git ls-files --cached --others --exclude-standard";

/**
 * A Python test by the default names of the two runners: unittest's discovery pattern `test*.py` (`python -m unittest`,
 * Django's runner: `tests.py`, `test_x.py`) and pytest's `python_files`, `test_*.py` and `*_test.py`.
 */
const PY_TEST_FILE_RE = /(?:^|\/)(?:test[^/]*|[^/]*_test)\.py$/;
/** A Python file under a tests folder: a test under a project's own `python_files`, or a helper. A candidate only. */
const PY_TESTS_DIR_RE = /(?:^|\/)tests?\/(?:[^/]+\/)*[^/]+\.py$/;
/** pytest's shared fixtures and fakes. */
const PY_CONFTEST_RE = /(?:^|\/)conftest\.py$/;
const PY_EXCEPT_RE = /^[ \t]*except\b/gm;
const PY_FALLBACK_RETURN_RE = /\breturn[ \t]+(?:None|\[[ \t]*\]|\{[ \t]*\}|\([ \t]*\)|0|""|'')[ \t]*(?:#.*)?$/gm;
/** `from <dots><module> import <names>` (names in parentheses may span lines), and `import a.b, c as d`. */
const PY_FROM_RE = /^[ \t]*from[ \t]+(\.*)([\w.]*)[ \t]+import[ \t]+(\([^)]*\)|[^\n#;]*)/gm;
const PY_IMPORT_RE = /^[ \t]*import[ \t]+([\w.]+(?:[ \t]+as[ \t]+\w+)?(?:[ \t]*,[ \t]*[\w.]+(?:[ \t]+as[ \t]+\w+)?)*)/gm;
/** A patch target named as a string: patch("a.b.f"), mocker.patch("a.b"), monkeypatch.setattr("a.b.f", v). */
const PY_PATCH_RE = /\b(?:patch|setattr)[ \t]*\([ \t]*(["'])([\w.]+)\1/g;
const PY_FAKE_RE = /\b(?:Mock|MagicMock|AsyncMock|NonCallableMock|PropertyMock|create_autospec)[ \t]*\(|\bpatch(?:\.object|\.dict|\.multiple)?[ \t]*\(|\bmonkeypatch\.|\bmocker\./;
/** Go's error checks: `if err != nil`, `if err := f(); err != nil`. */
const GO_ERR_CHECK_RE = /\berr[ \t]*!=[ \t]*nil\b/g;
/** A zero value returned with a nil error: the failure read as an empty answer (`return nil, nil`, `return 0, nil`). */
const GO_FALLBACK_RETURN_RE = /\breturn[ \t]+(?:nil|0|""|false|[\w.[\]*]*\{[ \t]*\})[ \t]*,[ \t]*nil[ \t]*(?:$|[;}]|\/\/)/gm;

/**
 * What the rows search in a file of one language. A file of a language this table does not hold is unmeasured in each
 * row for that file, never counted with another language's words.
 * @typedef {{
 *   id: "js" | "py" | "go",
 *   catchRe: RegExp, returnRe: RegExp, fallbacks: string, grep: string,
 *   isTest: (p: string) => boolean,
 * }} Language
 */
/** @type {Record<"js" | "py" | "go", Language>} */
const LANGUAGES = {
  js: {
    id: "js",
    catchRe: CATCH_RE,
    returnRe: FALLBACK_RETURN_RE,
    fallbacks: "impact.s4.fallbacks",
    grep: "grep -nE '\\bcatch\\b|return (\\[\\]|null|0)'",
    // metrics.testRe and impact.fakeGlobs hold JavaScript's own test names.
    isTest: () => false,
  },
  py: {
    id: "py",
    catchRe: PY_EXCEPT_RE,
    returnRe: PY_FALLBACK_RETURN_RE,
    fallbacks: "impact.s4.fallbacksPython",
    grep: "grep -nE '^[[:space:]]*except\\b|return (None|\\[\\]|\\{\\}|0)'",
    isTest: (p) => PY_TEST_FILE_RE.test(p) || PY_CONFTEST_RE.test(p) || PY_TESTS_DIR_RE.test(p),
  },
  go: {
    id: "go",
    catchRe: GO_ERR_CHECK_RE,
    returnRe: GO_FALLBACK_RETURN_RE,
    fallbacks: "impact.s4.fallbacksGo",
    grep: "grep -nE 'err != nil|return .*, nil$'",
    isTest: (p) => /_test\.go$/.test(p),
  },
};
/** Extensions to a language and the name a row says. */
const BY_EXTENSION = /** @type {Record<string, [Language | null, string]>} */ ({
  js: [LANGUAGES.js, "JavaScript"],
  mjs: [LANGUAGES.js, "JavaScript"],
  cjs: [LANGUAGES.js, "JavaScript"],
  jsx: [LANGUAGES.js, "JavaScript"],
  vue: [LANGUAGES.js, "JavaScript"],
  svelte: [LANGUAGES.js, "JavaScript"],
  ts: [LANGUAGES.js, "TypeScript"],
  mts: [LANGUAGES.js, "TypeScript"],
  cts: [LANGUAGES.js, "TypeScript"],
  tsx: [LANGUAGES.js, "TypeScript"],
  py: [LANGUAGES.py, "Python"],
  pyi: [LANGUAGES.py, "Python"],
  go: [LANGUAGES.go, "Go"],
  // Named, with no search here.
  rs: [null, "Rust"],
  rb: [null, "Ruby"],
  java: [null, "Java"],
  kt: [null, "Kotlin"],
  swift: [null, "Swift"],
  c: [null, "C"],
  h: [null, "C"],
  cc: [null, "C++"],
  cpp: [null, "C++"],
  hpp: [null, "C++"],
  cs: [null, "C#"],
  php: [null, "PHP"],
  scala: [null, "Scala"],
  sh: [null, "shell"],
  bash: [null, "shell"],
});

/**
 * The language of a script with no extension, from the program its `#!` line names (`/usr/bin/env -S node` too).
 * @param {string | null} text @returns {[Language | null, string] | null}
 */
function byShebang(text) {
  const m = /^#![ \t]*(\S+)(?:[ \t]+(.*))?/.exec(text ?? "");
  if (!m) return null;
  let program = m[1].slice(m[1].lastIndexOf("/") + 1);
  if (program === "env") program = (m[2] ?? "").split(/[ \t]+/).find((a) => a && !a.startsWith("-")) ?? "";
  if (/^(?:node|nodejs|deno|bun)$/.test(program)) return [LANGUAGES.js, "JavaScript"];
  if (/^(?:ts-node|tsx)$/.test(program)) return [LANGUAGES.js, "TypeScript"];
  if (/^(?:python|pypy)[\d.]*$/.test(program)) return [LANGUAGES.py, "Python"];
  if (/^(?:sh|bash|zsh|dash|ksh)$/.test(program)) return [null, "shell"];
  if (program === "ruby") return [null, "Ruby"];
  if (program === "perl") return [null, "Perl"];
  return null;
}

/**
 * A file's language and the name a row gives its kind: by its extension, else by its `#!` line, else its extension
 * (`.json`) or "extensionless" as the kind, with no language.
 * @param {string} p @param {() => string | null} head the file's text, read only for a file with no extension
 * @param {string} lang @returns {{ language: Language | null, kind: string }}
 */
export function languageOf(p, head, lang = "en") {
  const ext = /\.([^./]+)$/.exec(base(p))?.[1];
  if (ext !== undefined) {
    const known = BY_EXTENSION[ext.toLowerCase()];
    return known ? { language: known[0], kind: known[1] } : { language: null, kind: `.${ext}` };
  }
  let text = null;
  try {
    text = head();
  } catch {
    // Unreadable: no `#!` line read, the kind stays unknown.
  }
  const found = byShebang(text);
  return found ? { language: found[0], kind: found[1] } : { language: null, kind: t("impact.lang.noExtension", {}, lang) };
}

/**
 * The imports a Python file holds, each as its leading dots (relative), the module it names and, for `from a import b,
 * c`, the names it takes from it (b and c may be modules a.b and a.c, or names a's `__init__.py` defines).
 * @param {string} src @returns {{ dots: number, name: string, names: string[] }[]}
 */
function pyImports(src) {
  /** @param {string} list */
  const names = (list) =>
    list
      .replace(/[()]/g, "")
      .split(",")
      .map((s) => s.trim().split(/\s+as\s+/)[0].trim())
      .filter((n) => /^[\w.]+$/.test(n));
  const out = [];
  for (const m of src.matchAll(PY_FROM_RE)) out.push({ dots: m[1].length, name: m[2], names: names(m[3]) });
  for (const m of src.matchAll(PY_IMPORT_RE)) for (const n of names(m[1])) out.push({ dots: 0, name: n, names: [] });
  return out;
}

/**
 * The files a Python module name written in `fromFile` may be, among `known`: `a/b.py` or `a/b/__init__.py`. A relative
 * name (leading dots) resolves from `fromFile`'s folder, one up for each dot past the first. An absolute name resolves
 * first from the roots pytest's default import mode puts on the path: the first folder upward from the test with no
 * `__init__.py` (its rootdir insertion), the top and `src/` at the top. A name also found from another folder above
 * the test (a runner started there, a pythonpath setting this does not read) is never sure: the list then holds both
 * and ANCESTOR_ONLY, so each reads as a candidate, never as tested nor as untested; `import logging` in `src/shop/tests/` resolving to `src/shop/logging.py`
 * that way is most likely the standard library. More than one file means the name cannot be pinned to one.
 * @param {string} name @param {number} dots @param {string} fromFile @param {Set<string>} known @returns {string[]}
 */
export function pyResolve(name, dots, fromFile, known) {
  const parts = name.split(".").filter(Boolean);
  /** @param {string[]} at */
  const files = (at) => {
    const stem = at.join("/");
    return stem ? [`${stem}.py`, `${stem}/__init__.py`].filter((f) => known.has(f)) : [];
  };
  const from = dirOf(fromFile).split("/").filter(Boolean);
  if (dots > 0) return dots - 1 > from.length ? [] : files([...from.slice(0, from.length - (dots - 1)), ...parts]);
  if (!parts.length) return [];
  let base = from.length;
  while (base > 0 && known.has(`${from.slice(0, base).join("/")}/__init__.py`)) base--;
  const strong = [...new Set([from.slice(0, base), [], ["src"]].flatMap((root) => files([...root, ...parts])))];
  const weak = [...new Set(from.map((_, i) => from.slice(0, from.length - i)).flatMap((root) => files([...root, ...parts])))].filter((f) => !strong.includes(f));
  return weak.length ? [...strong, ...weak, ANCESTOR_ONLY] : strong;
}

/** The mark pyResolve adds to a name found only from a folder above the test that pytest would not put on the path. */
export const ANCESTOR_ONLY = "\0ancestor-only";

/**
 * How sure a name is to name `file`: "yes" when it resolves to that file alone, "maybe" when to it and another, else
 * "no". @param {string[]} resolved @param {string} file @returns {"yes" | "maybe" | "no"}
 */
const sureOf = (resolved, file) => (!resolved.includes(file) ? "no" : resolved.length > 1 ? "maybe" : "yes");

/** The surer of two answers. @param {("yes" | "maybe" | "no")[]} all */
const surest = (all) => (all.includes("yes") ? "yes" : all.includes("maybe") ? "maybe" : "no");

/**
 * Whether a Python test patches the module `file`: a patch target string (`pkg.mod.f`) whose longest leading part that
 * is a module names it, so `pkg.mod.f` patches pkg/mod.py and not pkg/__init__.py.
 * @param {string} src @param {string} test @param {string} file @param {Set<string>} known
 */
function pyPatches(src, test, file, known) {
  return surest(
    [...src.matchAll(PY_PATCH_RE)].map((m) => {
      const parts = m[2].split(".");
      for (let i = parts.length; i > 0; i--) {
        const resolved = pyResolve(parts.slice(0, i).join("."), 0, test, known);
        if (resolved.length) return sureOf(resolved, file);
      }
      return "no";
    }),
  );
}

/**
 * Whether a Python file imports the module `file`: `import a.b` names a.b; `from a import b` names the module a.b when
 * there is one, else a itself (a package's `__init__.py`, whose name b is).
 * @param {string} src @param {string} test @param {string} file @param {Set<string>} known
 */
function pyImportsFile(src, test, file, known) {
  /** @param {string} name @param {number} dots */
  const join = (name, dots) => pyResolve(name, dots, test, known);
  return surest(
    pyImports(src).flatMap((m) => {
      if (!m.names.length) return [sureOf(join(m.name, m.dots), file)];
      return m.names.map((n) => {
        const sub = join(m.name ? `${m.name}.${n}` : n, m.dots);
        return sureOf(sub.length ? sub : join(m.name, m.dots), file);
      });
    }),
  );
}

/** @param {string} src @param {RegExp} re */
const count = (src, re) => src.match(re)?.length ?? 0;

/**
 * @param {string} p
 */
const normPath = (p) => p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");

/**
 * An input path as the repository names it: an absolute path inside `cwd` becomes relative to it (agents
 * pass absolute paths; every row compares with git's repository-relative names). The repository root may
 * be named through a link (macOS: /var is /private/var); a link inside the repository is left as it is,
 * as git leaves it. One outside stays.
 * @param {string} cwd @param {string} p
 */
export function repoPath(cwd, p) {
  if (!isAbsolute(p)) return normPath(p);
  const roots = [cwd];
  try {
    roots.push(realpathSync(cwd));
  } catch {
    // no real path: the name as given
  }
  for (const root of roots) {
    const rel = relative(root, p);
    if (!rel.startsWith("..") && !isAbsolute(rel)) return normPath(rel);
  }
  return normPath(p);
}

/** @param {string} p */
const stripExt = (p) => p.replace(CODE_EXT_RE, "");

/** @param {string} p */
const base = (p) => p.slice(p.lastIndexOf("/") + 1);

/** @param {string} p */
const dirOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

/**
 * A project file's text, null when nothing is there. Read as readIfThere reads: a device, a pipe or a directory
 * behind the path (a commit may hold a link to /dev/zero) and a file past its limit throw, naming the path, and the
 * row that reads it is unmeasured.
 * @param {string} cwd @param {string} p
 * @returns {string | null}
 */
function textOf(cwd, p) {
  try {
    return readIfThere(join(cwd, p));
  } catch (err) {
    // Said by the repository's name for it: the absolute path, twice in Node's message, would fill the line.
    throw new Error(`${p} could not be read: ${/** @type {NodeJS.ErrnoException} */ (err).code ?? errorLine(err)}`);
  }
}

/** What an empty name matches: nothing. */
const NOTHING = /(?!)/;

/** @param {string} s */
const literal = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether a file name holds `stem` as a part of it: no letter or digit right before it, no small letter or digit
 * right after (parse-rows.json and parseRows.json hold parse; ratio.json does not hold io).
 * @param {string} stem
 */
const stemPart = (stem) => (stem ? new RegExp(`(?<![A-Za-z0-9])${literal(stem)}(?![a-z0-9])`) : NOTHING);

/**
 * Whether a text names the file `name` whole: no name character or `.` or `-` right before it, none right after,
 * nor a `.` that goes on (old-data.json, data.json5 and data.json.bak do not name data.json).
 * @param {string} name
 */
const wholeName = (name) => (name ? new RegExp(`(?<![\\w.-])${literal(name)}(?![\\w-]|\\.\\w)`) : NOTHING);

/** @param {unknown} err */
function errorLine(err) {
  const e = /** @type {{ stderr?: string | Buffer, message?: string }} */ (err);
  const raw = (e.stderr ? String(e.stderr) : "") || e.message || String(err);
  return raw.trim().split("\n")[0].slice(0, 200);
}

/**
 * How a command that did not succeed ended: timed out, killed, not found, or its exit code, with the first
 * line it wrote to stderr.
 * @param {unknown} err @param {string} program @param {number} timeoutSeconds
 */
function commandEnd(err, program, timeoutSeconds) {
  const e = /** @type {{ code?: string, signal?: string | null, status?: number | null, stderr?: string | Buffer }} */ (err);
  const said = (e.stderr ? String(e.stderr) : "").trim().split("\n")[0].slice(0, 200);
  const how =
    e.code === "ETIMEDOUT" ? `timed out after ${timeoutSeconds} s` : e.code === "ENOENT" ? `${program}: not found` : e.signal ? `killed by ${e.signal}` : typeof e.status === "number" ? `exit ${e.status}` : errorLine(err);
  return said && !how.includes(said) ? `${how}: ${said}` : how;
}

/** The runner that holds the reference command's whole process group to its limit (impact/reference-run.mjs). */
const REFERENCE_RUN = fileURLToPath(new URL("./reference-run.mjs", import.meta.url));
/**
 * How long the reference command's group has between SIGTERM and SIGKILL at its limit: time for a wrapper to pass
 * SIGTERM on and a worker to clean up (a lock file, a temporary folder), and short beside the limit (120 s by default).
 * Measured with a 2 s limit (npm 10.9.9, Node 22.23.4, macOS): a worker that removes its lock on SIGTERM, under
 * `npm run`, a shell script without `exec` or alone, was gone with its lock removed and the run ended 60 to 108 ms
 * after the limit; one that ignores SIGTERM was gone 2.06 to 2.08 s after it (not by a test: no record).
 */
export const REFERENCE_GRACE_MS = 2000;
/** What the runner itself gets past the limit and the grace before it is killed: its start and its own end. */
const RUNNER_MS = 10_000;

/**
 * The reference command's output, run by REFERENCE_RUN; an ending that is not exit 0 throws, shaped as
 * execFileSync's error (`code` ETIMEDOUT or ENOENT, `signal`, `status`, `stderr`) for commandEnd.
 * @param {string[]} argv @param {string} cwd @param {number} limitMs @returns {string}
 */
function referenceRun(argv, cwd, limitMs) {
  const r = spawnSync(process.execPath, [REFERENCE_RUN, String(limitMs), String(REFERENCE_GRACE_MS), ...argv], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
    timeout: limitMs + REFERENCE_GRACE_MS + RUNNER_MS,
    killSignal: "SIGKILL",
  });
  const said = String(r.output?.[3] ?? "").split("\n");
  const pid = Number(/^pid (\d+)$/.exec(said[0] ?? "")?.[1]);
  const end = said.find((l) => /^(exit|signal|stopped|interrupted|error)\b/.test(l)) ?? "";
  const stderr = r.stderr ?? "";
  if (r.error || !end) {
    // The runner was stopped (its output past the buffer, its own limit) before it said the command's end: the
    // command's group goes too. Once the end is said the runner has stopped the group itself, and the group's id may
    // name another group by now.
    if (!end && pid > 0 && process.platform !== "win32") {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // The group is gone.
      }
    }
    throw Object.assign(r.error ?? new Error(`the reference command's runner ended with ${r.signal ?? `exit ${r.status}`}`), { stderr });
  }
  if (end === "exit 0") return r.stdout ?? "";
  if (end === "stopped") throw Object.assign(new Error("stopped at its limit"), { code: "ETIMEDOUT", stderr });
  const [kind, value] = end.split(" ");
  if (kind === "error") throw Object.assign(new Error(`${argv[0]}: ${value}`), { code: value, stderr });
  // `interrupted`: the runner was asked to stop and stopped the group itself, as at its limit.
  if (kind === "signal" || kind === "interrupted") throw Object.assign(new Error(`killed by ${value}`), { signal: value, stderr });
  throw Object.assign(new Error(`exit ${value}`), { status: Number(value), stderr });
}

/**
 * @param {string[]} items
 * @param {string} lang
 * @param {string} sep
 */
function capList(items, lang, sep = ", ") {
  if (items.length <= LIST_MAX) return items.join(sep);
  return items.slice(0, LIST_MAX).join(sep) + sep + t("impact.more", { n: items.length - LIST_MAX }, lang);
}

/**
 * @param {Part[]} parts
 * @param {string} lang
 */
function answerFrom(parts, lang) {
  if (!parts.some((p) => p.measured)) {
    return t("impact.unmeasured", { reason: parts.map((p) => (parts.length > 1 ? `${p.label}: ${p.text}` : p.text)).join("; ") }, lang);
  }
  return parts
    .map((p) => {
      const text = p.measured ? p.text : t("impact.unmeasured", { reason: p.text }, lang);
      return parts.length > 1 ? `${p.label}: ${text}` : text;
    })
    .join("\n");
}

/**
 * Lazily computed facts shared by several rows.
 */
class Context {
  /**
   * @param {{ cwd: string, config: any, symbol?: string | null, files?: string[] }} opts
   */
  constructor({ cwd, config, symbol, files = [] }) {
    this.cwd = cwd;
    this.config = config;
    this.lang = config.language;
    this.symbol = symbol && symbol.trim() ? symbol.trim() : null;
    this.files = [...new Set(files.map((f) => repoPath(cwd, f)).filter(Boolean))];
    this.testRe = new RegExp(config.metrics.testRe);
    this.excludeRe = new RegExp(config.metrics.excludeRe);
    /** @type {{ ok: true } | { ok: false, error: string } | undefined} */
    this._repo = undefined;
    /** @type {string[] | null | undefined} */
    this._tracked = undefined;
    /** @type {Set<string>} the files the index holds, read with _tracked */
    this._cached = new Set();
    /** @type {Set<string>} files refs() found only through --untracked */
    this.untrackedRefs = new Set();
    /** @type {string} */
    this.trackedError = "";
    /** @type {Map<string, number[]> | null | undefined} */
    this._refs = undefined;
    /** @type {string} */
    this.refsError = "";
    /** @type {Map<string, { language: Language | null, kind: string }>} */
    this._languages = new Map();
    /** @type {Set<string> | undefined} */
    this._pyKnown = undefined;
  }

  /** A test or test support by the config's patterns or by a language's own (Python's tests/, Go's _test.go). @param {string} p */
  isTest(p) {
    return this.testRe.test(p) || matchAny(p, this.config.impact.fakeGlobs) || Object.values(LANGUAGES).some((l) => l.isTest(p));
  }

  /** The Python files a module name can resolve to: tracked() and the input files. Call after tracked(). */
  pyKnown() {
    this._pyKnown ??= new Set([...(this._tracked ?? []), ...this.files].filter((p) => p.endsWith(".py")));
    return this._pyKnown;
  }

  /** An input file's language, its `#!` line read once when it has no extension. @param {string} p */
  languageOf(p) {
    let found = this._languages.get(p);
    if (!found) {
      found = languageOf(p, () => textOf(this.cwd, p), this.lang);
      this._languages.set(p, found);
    }
    return found;
  }

  /** @returns {string | null} error when this is not a usable git repository */
  repoError() {
    if (!this._repo) {
      try {
        git(["rev-parse", "--git-dir"], { cwd: this.cwd });
        this._repo = { ok: true };
      } catch (err) {
        this._repo = { ok: false, error: errorLine(err) };
      }
    }
    return this._repo.ok ? null : this._repo.error;
  }

  /**
   * The files git lists: tracked, and untracked but not ignored (a test written before its first commit is one), each
   * once (an unmerged path is listed once per stage). An untracked repository inside the work tree is listed by git as
   * its folder, `dir/`: no file, left out. null when git cannot list them (trackedError says why).
   * @returns {string[] | null}
   */
  tracked() {
    if (this._tracked === undefined) {
      try {
        const list = (/** @type {string[]} */ ...args) => git(["-c", "core.quotePath=false", "ls-files", "-z", ...args], { cwd: this.cwd }).split("\0").filter(Boolean);
        this._cached = new Set(list("--cached"));
        this._tracked = [...this._cached, ...list("--others", "--exclude-standard").filter((p) => !p.endsWith("/") && !this._cached.has(p))];
      } catch (err) {
        this.trackedError = errorLine(err) || "git ls-files failed";
        this._tracked = null;
      }
    }
    return this._tracked;
  }

  /**
   * Whether an untracked file is a copy of a tracked one: its path ends with a whole tracked path and its text is that
   * file's (a lab or backup copy of the tree, `lab/base/src/a.js` beside `src/a.js`). A new file that only shares a
   * tracked file's name (`src/routes/index.js` beside a root `index.js`) differs in text and is no copy; a file
   * either side that cannot be read is no copy either, so it stays named. Reads the list tracked() made.
   * @param {string} file
   */
  copyOfTracked(file) {
    /** @param {string} p */
    const text = (p) => {
      try {
        return readIfThere(join(this.cwd, p));
      } catch {
        return null;
      }
    };
    let own;
    for (let i = file.indexOf("/"); i !== -1; i = file.indexOf("/", i + 1)) {
      const tracked = file.slice(i + 1);
      if (!this._cached.has(tracked)) continue;
      own ??= text(file);
      if (own === null) return false;
      if (text(tracked) === own) return true;
    }
    return false;
  }

  /**
   * Non-test files referencing the symbol as a whole word, with line numbers, untracked ones that are not ignored
   * too (a reader written before its first commit is one); null when git grep failed
   * (refsError says why). No match is git grep's exit 1 with nothing on stderr; a file it could not read
   * (exit 1, or 0 when another file matched) or any other failure is not "no references".
   * @returns {Map<string, number[]> | null}
   */
  refs() {
    if (this._refs === undefined) {
      // --no-color: color.ui or color.grep = always would wrap every path and number in escape codes.
      // A sparse checkout leaves files out of the work tree: those are read from the index. Untracked files come from
      // a second run with --untracked, which walks the work tree past the index: it drops a tracked file under an
      // ignore rule and reads on when the index is broken, so it only adds files the first run did not list.
      let sparse;
      try {
        sparse = gitMaybe(["config", "--type=bool", "--get", "core.sparseCheckout"], { cwd: this.cwd, absent: [1] }) === "true";
      } catch (err) {
        this.refsError = errorLine(err) || "git config failed";
        this._refs = null;
        return null;
      }
      const runs = [[], ["--untracked"], ...(sparse ? [["--cached"]] : [])].map((extra) => gitRun(["grep", "--no-color", ...extra, "-n", "-w", "-F", "-I", "--null", "-e", /** @type {string} */ (this.symbol)], { cwd: this.cwd, walk: true }));
      const bad = runs.find((r) => r.error || (r.status !== 0 && r.status !== 1) || r.stderr.trim());
      if (bad) {
        this.refsError = (bad.error?.message ?? bad.stderr).trim().split("\n")[0].slice(0, 200) || (bad.signal ? `git grep was killed (${bad.signal})` : `git grep exited ${bad.status}`);
        this._refs = null;
        return null;
      }
      const fileOf = (/** @type {string} */ l) => l.slice(0, l.indexOf("\0"));
      const listed = new Set(runs[0].stdout.split("\n").filter((l) => l.includes("\0")).map(fileOf));
      const untracked = runs[1].stdout.split("\n").filter((l) => l.includes("\0") && !listed.has(fileOf(l)));
      const cachedOnly = (runs[2]?.stdout ?? "").split("\n").filter((l) => l.includes("\0") && !present(join(this.cwd, fileOf(l))));
      this.untrackedRefs = new Set(untracked.map(fileOf));
      const out = [runs[0].stdout, ...untracked, ...cachedOnly].join("\n");
      /** @type {Map<string, number[]>} */
      const refs = new Map();
      for (const line of out.split("\n")) {
        const nul = line.indexOf("\0");
        if (nul === -1) continue;
        const file = line.slice(0, nul);
        // Tests and excluded paths (docs, notes) mention a symbol without reading it.
        if (this.isTest(file) || this.excludeRe.test(file)) continue;
        // "path\0line\0content" (--null terminates the line number too)
        const n = Number(/^\d+/.exec(line.slice(nul + 1))?.[0] ?? NaN);
        refs.set(file, [...(refs.get(file) ?? []), n]);
      }
      // In path order, as git grep prints them, also when lines from the index were added.
      this._refs = new Map([...refs].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    }
    return this._refs;
  }

  grepCommands() {
    return [`git grep -n -w -F -e ${this.symbol}`, `git grep --untracked -n -w -F -e ${this.symbol}`];
  }
}

/** @param {Context} c @returns {ImpactRow} */
function rowS1(c) {
  const { lang, config } = c;
  /** @type {string[]} */
  const commands = [];
  /** @type {Part[]} */
  const parts = [];

  const refLabel = t("impact.part.references", {}, lang);
  if (!c.symbol) {
    parts.push({ label: refLabel, text: t("impact.reason.noSymbol", {}, lang), measured: false });
  } else if (config.impact.referenceCommand) {
    const argv = String(config.impact.referenceCommand)
      .split(/\s+/)
      .filter(Boolean)
      .map((a) => a.split("{symbol}").join(/** @type {string} */ (c.symbol)));
    commands.push(argv.join(" "));
    try {
      const out = referenceRun(argv, c.cwd, config.impact.referenceTimeout * 1000);
      const lines = out.replace(/\s+$/, "").split("\n");
      let text = lines.slice(0, OUTPUT_LINES).join("\n");
      if (lines.length > OUTPUT_LINES) text += "\n" + t("impact.moreLines", { n: lines.length - OUTPUT_LINES }, lang);
      parts.push({ label: refLabel, text: text.trim() ? text : t("impact.s1.noOutput", {}, lang), measured: true });
    } catch (err) {
      parts.push({ label: refLabel, text: t("impact.reason.commandFailed", { error: commandEnd(err, argv[0], config.impact.referenceTimeout) }, lang), measured: false });
    }
  } else if (c.repoError()) {
    parts.push({ label: refLabel, text: t("impact.reason.gitFailed", { error: String(c.repoError()) }, lang), measured: false });
  } else if (!c.refs()) {
    commands.push(...c.grepCommands());
    parts.push({ label: refLabel, text: t("impact.reason.gitFailed", { error: c.refsError }, lang), measured: false });
  } else {
    commands.push(...c.grepCommands());
    // "Who else": the input files themselves are not readers of their own symbol.
    // Files git does not track yet stand on a line of their own: they never push a tracked reader past the cap.
    const all = [.../** @type {Map<string, number[]>} */ (c.refs())].filter(([file]) => !c.files.includes(file));
    const refs = new Map(all.filter(([file]) => !c.untrackedRefs.has(file)));
    const fresh = all.filter(([file]) => c.untrackedRefs.has(file));
    /** @param {Map<string, number[]>} m */
    const listOf = (m) => capList([...m].map(([file, lines]) => `${file}:${lines.join(",")}`), lang, "; ");
    const n = [...refs.values()].reduce((s, l) => s + l.length, 0);
    if (n === 0) parts.push({ label: refLabel, text: t("impact.s1.noRefs", {}, lang), measured: true });
    else parts.push({ label: refLabel, text: `${t("impact.s1.refs", { n, files: refs.size }, lang)}: ${listOf(refs)}`, measured: true });
    if (fresh.length) {
      const freshLabel = t("impact.part.untracked", {}, lang);
      if (!c.tracked()) parts.push({ label: freshLabel, text: t("impact.reason.gitFailed", { error: c.trackedError }, lang), measured: false });
      else {
        // A copy of the tree (a lab, a backup) reads the symbol as the original does: counted, not listed.
        const own = new Map(fresh.filter(([file]) => !c.copyOfTracked(file)));
        const copies = fresh.length - own.size;
        const m = [...own.values()].reduce((s, l) => s + l.length, 0);
        const said = [...(own.size ? [`${t("impact.s1.untrackedRefs", { n: m, files: own.size }, lang)}: ${listOf(own)}`] : []), ...(copies ? [t("impact.s1.copies", { n: copies }, lang)] : [])];
        parts.push({ label: freshLabel, text: said.join("; "), measured: true });
      }
    }
  }

  const twinLabel = t("impact.part.twins", {}, lang);
  if (!c.files.length) parts.push({ label: twinLabel, text: t("impact.reason.noFiles", {}, lang), measured: false });
  else if (!config.impact.twins.length) parts.push({ label: twinLabel, text: t("impact.reason.noTwins", {}, lang), measured: false });
  else {
    const found = [];
    for (const file of c.files) {
      for (const pair of config.impact.twins) {
        const [a, b] = pair.map(normPath);
        for (const [from, to] of [
          [a, b],
          [b, a],
        ]) {
          if (!file.startsWith(from + "/")) continue;
          const twin = `${to}/${file.slice(from.length + 1)}`;
          found.push(present(join(c.cwd, twin)) ? `${file} ↔ ${twin}` : t("impact.s1.twinMissing", { file, twin }, lang));
        }
      }
    }
    parts.push({ label: twinLabel, text: found.length ? found.join("; ") : t("impact.s1.noTwinRoot", {}, lang), measured: true });
  }

  const coLabel = t("impact.part.coChange", {}, lang);
  if (!c.files.length) parts.push({ label: coLabel, text: t("impact.reason.noFiles", {}, lang), measured: false });
  else if (c.repoError()) parts.push({ label: coLabel, text: t("impact.reason.gitFailed", { error: String(c.repoError()) }, lang), measured: false });
  else {
    /** @type {Map<string, Set<string>>} other file -> commits it shared with an input file */
    const shared = new Map();
    let failed = "";
    for (const file of c.files) {
      // --full-diff: without it --name-only lists only the pathspec itself and no co-change is ever visible.
      const args = ["-c", "core.quotePath=false", "log", "--no-merges", "--full-diff", "--format=%x01%H", "--name-only", "--", file];
      commands.push(`git log --no-merges --full-diff --format=%H --name-only -- ${file}`);
      let out = "";
      try {
        out = git(args, { cwd: c.cwd, walk: true });
      } catch (err) {
        failed ||= errorLine(err);
      }
      for (const chunk of out.split("\x01").slice(1)) {
        const [hash, ...names] = chunk.split("\n").filter(Boolean);
        for (const name of names) {
          if (c.files.includes(name) || c.excludeRe.test(name)) continue;
          if (!shared.has(name)) shared.set(name, new Set());
          /** @type {Set<string>} */ (shared.get(name)).add(hash);
        }
      }
    }
    // A shallow clone's history stops at its boundary: what it holds is said, as part of a history, never as all of it.
    let shallow = false;
    if (!failed) {
      commands.push("git rev-parse --is-shallow-repository");
      try {
        shallow = git(["rev-parse", "--is-shallow-repository"], { cwd: c.cwd }).trim() === "true";
      } catch (err) {
        failed = errorLine(err);
      }
    }
    if (failed) parts.push({ label: coLabel, text: t("impact.reason.gitFailed", { error: failed }, lang), measured: false });
    else {
      const top = [...shared]
        .map(([name, commits]) => ({ name, n: commits.size }))
        .filter((x) => x.n >= COCHANGE_MIN)
        .sort((x, y) => y.n - x.n || (x.name < y.name ? -1 : x.name > y.name ? 1 : 0))
        .slice(0, 5);
      const text = top.length ? top.map((x) => t("impact.s1.coChange", { file: x.name, n: x.n }, lang)).join(", ") : t("impact.s1.noCoChange", { min: COCHANGE_MIN }, lang);
      parts.push({ label: coLabel, text: shallow ? t("impact.s1.shallow", { text }, lang) : text, measured: !shallow });
    }
  }

  return { id: "S1", question: t("impact.q.S1", {}, lang), answer: answerFrom(parts, lang), commands };
}

/** @param {Context} c @returns {ImpactRow} */
function rowS2(c) {
  const { lang } = c;
  const question = t("impact.q.S2", {}, lang);
  if (!c.symbol) return { id: "S2", question, answer: t("impact.unmeasured", { reason: t("impact.reason.noSymbol", {}, lang) }, lang), commands: [] };
  const repoErr = c.repoError() ?? (c.refs() ? null : c.refsError);
  if (repoErr) return { id: "S2", question, answer: t("impact.unmeasured", { reason: t("impact.reason.gitFailed", { error: repoErr }, lang) }, lang), commands: [] };
  // Tracked files only: an untracked copy of the tree would read as another entry point.
  const referencing = [.../** @type {Map<string, number[]>} */ (c.refs()).keys()].filter((f) => !c.files.includes(f) && !c.untrackedRefs.has(f));
  const entries = referencing.filter((f) => ENTRY_POINT_RE.test(f));
  const answer = entries.length
    ? `${t("impact.s2.entries", { symbol: c.symbol }, lang)} ${capList(entries, lang)}`
    : t("impact.s2.none", { n: referencing.length }, lang);
  return { id: "S2", question, answer, commands: c.grepCommands() };
}

/** @param {Context} c @returns {ImpactRow} */
function rowS3(c) {
  const { lang } = c;
  const question = t("impact.q.S3", {}, lang);
  const un = (/** @type {string} */ reason) => ({ id: "S3", question, answer: t("impact.unmeasured", { reason }, lang), commands: [] });
  if (!c.files.length) return un(t("impact.reason.noFiles", {}, lang));
  const repoErr = c.repoError() ?? (c.tracked() ? null : c.trackedError);
  if (repoErr) return un(t("impact.reason.gitFailed", { error: repoErr }, lang));
  const tracked = /** @type {string[]} */ (c.tracked());
  const found = new Set();
  /** @type {Set<string>} tests that may be of an input file and may not: said as candidates */
  const maybe = new Set();
  /** @type {string[]} Go's package tests, one line per input file */
  const packages = [];
  /** @type {string[]} input files whose language has no test search here */
  const unsearched = [];
  for (const file of c.files) {
    const dir = dirOf(file);
    const { language, kind } = c.languageOf(file);
    const stem = language?.id === "py" ? base(file).replace(/\.pyi?$/, "") : language?.id === "go" ? base(file).replace(/\.go$/, "") : stripExt(base(file));
    /** @type {string[]} */
    let near = [];
    /** @type {string[]} */
    let pkg = [];
    if (!language) unsearched.push(`${file} (${kind})`);
    else if (language.id === "py") {
      // The runners' default test names beside the file or in its tests/ folder, or any Python test that imports the
      // module. A file under a tests folder with another name, or an import that may name another file too, is a
      // candidate: said, never counted as this file's test.
      const known = c.pyKnown();
      for (const p of tracked) {
        if (c.files.includes(p)) continue;
        const test = PY_TEST_FILE_RE.test(p);
        if (!test && !(PY_TESTS_DIR_RE.test(p) && !PY_CONFTEST_RE.test(p))) continue;
        const named = base(p) === `test_${stem}.py` || base(p) === `${stem}_test.py`;
        const beside = [dir, dir ? `${dir}/tests` : "tests", dir ? `${dir}/test` : "test"].includes(dirOf(p));
        if (test && named && beside) {
          near.push(p);
          continue;
        }
        const src = textOf(c.cwd, p);
        const sure = src === null ? "no" : pyImportsFile(src, p, file, known);
        if (sure === "yes" && test) near.push(p);
        else if (sure !== "no") maybe.add(p);
      }
    } else if (language.id === "go") {
      // go test builds every _test.go of the folder into the package's tests: they are the package's, not this file's.
      pkg = tracked.filter((p) => dirOf(p) === dir && p.endsWith("_test.go") && !c.files.includes(p)).sort();
      if (pkg.length) packages.push(t("impact.s3.goPackage", { file, list: capList(pkg, lang) }, lang));
    } else near = jsTests(c, tracked, file, dir, stem);
    // Fixtures and corpora near the file count when named after it or cited by one of its tests;
    // a shared __fixtures__/ directory holds other modules' recordings too.
    const cited = [...near, ...pkg].map((p) => textOf(c.cwd, p) ?? "");
    const ofStem = stemPart(stem);
    for (const p of tracked) {
      if (c.files.includes(p) || (dir && !p.startsWith(dir + "/"))) continue;
      const rest = dir ? p.slice(dir.length + 1) : p;
      const fixture = /(?:^|\/)__fixtures__\//.test(rest) && (!rest.includes("/") || /^__fixtures__\//.test(rest));
      const corpus = /corpus|derlem/i.test(rest);
      if (!fixture && !corpus) continue;
      const named = wholeName(base(p));
      if (ofStem.test(base(p)) || rest.split("/").slice(0, -1).includes(stem) || cited.some((src) => src.includes(base(p)) && named.test(src))) near.push(p);
    }
    // Tests named after the file first.
    const own = (/** @type {string} */ p) => Number(!base(p).startsWith(stem) && !base(p).startsWith(`test_${stem}`));
    near.sort((x, y) => own(x) - own(y) || (x < y ? -1 : x > y ? 1 : 0));
    for (const p of near) found.add(p);
  }
  // A file whose language has no test search is unmeasured, never "no test": the others' answer stands beside it.
  const searched = unsearched.length < c.files.length;
  // A file with only candidates or package tests is not "no test" either.
  const candidates = [...maybe].filter((p) => !found.has(p)).sort();
  const any = found.size || candidates.length || packages.length;
  const said = found.size ? `${t("impact.s3.found", {}, lang)} ${capList([...found], lang)}` : searched && !any ? t("impact.s3.buildCorpus", {}, lang) : "";
  const unsure = candidates.length ? t("impact.s3.candidates", { list: capList(candidates, lang) }, lang) : "";
  const none = unsearched.length ? t("impact.unmeasured", { reason: t("impact.reason.noTestSearch", { list: capList(unsearched, lang) }, lang) }, lang) : "";
  return { id: "S3", question, answer: [said, ...packages, unsure, none].filter(Boolean).join("\n"), commands: [LIST_COMMAND] };
}

/**
 * The JavaScript tests of a file: beside it (named after it, or importing it), and elsewhere (a top-level test/
 * directory) when an import statement names it by a relative path.
 * @param {Context} c @param {string[]} tracked @param {string} file @param {string} dir @param {string} stem
 */
function jsTests(c, tracked, file, dir, stem) {
  const near = tracked.filter((p) => {
    if (c.files.includes(p)) return false;
    if (dir && !p.startsWith(dir + "/")) return false;
    const rest = dir ? p.slice(dir.length + 1) : p;
    const adjacent = !rest.includes("/") || /^(?:__fixtures__|__tests__|tests?)\//.test(rest);
    // A sibling test counts only when it is about this file (named after it, or importing it);
    // a neighbour's test would make an untested file look covered.
    if (!adjacent || !/\.(?:test|spec)\./.test(base(p))) return false;
    if (base(p).startsWith(stem + ".")) return true;
    const src = textOf(c.cwd, p);
    return src !== null && specifiers(SPECIFIER_RE, src).some((sp) => specifierRefersTo(sp, p, file));
  });
  // An alias ("@/x") in a test elsewhere may be another package's own file.
  for (const p of tracked) {
    if (near.includes(p) || c.files.includes(p) || !TEST_FILE_RE.test(p) || !CODE_EXT_RE.test(p)) continue;
    const src = textOf(c.cwd, p);
    if (src !== null && specifiers(STATEMENT_RE, src).some((sp) => sp.startsWith(".") && specifierRefersTo(sp, p, file))) near.push(p);
  }
  return near;
}

/**
 * Registry entries as [label, value] pairs: array items, or the members of
 * (possibly grouped) maps.
 * @param {unknown} data
 * @returns {[string, unknown][]}
 */
function registryEntries(data) {
  /** @type {[string, unknown][]} */
  const out = [];
  const isMap = (/** @type {unknown} */ v) => v !== null && typeof v === "object" && !Array.isArray(v);
  /** @param {unknown} item @param {string} fallback */
  const label = (item, fallback) => {
    if (typeof item === "string") return clipped(item, 80, 79);
    if (isMap(item)) {
      const o = /** @type {Record<string, unknown>} */ (item);
      for (const k of ["id", "name", "key"]) if (typeof o[k] === "string") return /** @type {string} */ (o[k]);
    }
    return fallback;
  };
  if (Array.isArray(data)) data.forEach((item, i) => out.push([label(item, `#${i}`), item]));
  else if (isMap(data)) {
    for (const [k, v] of Object.entries(/** @type {Record<string, unknown>} */ (data))) {
      if (Array.isArray(v)) v.forEach((item, i) => out.push([label(item, `${k}#${i}`), item]));
      else if (isMap(v) && Object.values(/** @type {object} */ (v)).every(isMap)) {
        for (const [k2, v2] of Object.entries(/** @type {Record<string, unknown>} */ (v))) out.push([k2, v2]);
      } else out.push([k, v]);
    }
  }
  return out;
}

/** @param {Context} c @returns {ImpactRow} */
function rowS4(c) {
  const { lang, config } = c;
  const question = t("impact.q.S4", {}, lang);
  /** @type {string[]} */
  const commands = [];
  /** @type {Part[]} */
  const parts = [];

  const regLabel = t("impact.part.registry", {}, lang);
  const regPath = config.impact.ceilingRegistry;
  if (!c.files.length) parts.push({ label: regLabel, text: t("impact.reason.noFiles", {}, lang), measured: false });
  else if (!regPath) parts.push({ label: regLabel, text: t("impact.reason.noRegistry", {}, lang), measured: false });
  else {
    // Read as a regular file below the project, through no link a commit may hold.
    /** @type {Buffer | null | Error} */
    let read;
    try {
      read = readRegular(c.cwd, join(c.cwd, regPath));
    } catch (err) {
      read = /** @type {Error} */ (err);
    }
    if (read === null) parts.push({ label: regLabel, text: t("impact.reason.registryMissing", { path: regPath }, lang), measured: false });
    else {
      commands.push(`grep -F -e ${c.files.join(" -e ")} ${regPath}`);
      try {
        if (read instanceof Error) throw read;
        // A byte order mark some editors write is no part of the JSON.
        const entries = registryEntries(JSON.parse(read.toString("utf8").replace(/^\uFEFF/, "")));
        const hits = entries
          .filter(([key, value]) => {
            const text = key + "\n" + JSON.stringify(value);
            return c.files.some((f) => text.includes(f));
          })
          .map(([key]) => key);
        parts.push({
          label: regLabel,
          text: hits.length ? t("impact.s4.entries", { n: hits.length, list: capList(hits, lang) }, lang) : t("impact.s4.noEntries", {}, lang),
          measured: true,
        });
      } catch (err) {
        parts.push({ label: regLabel, text: t("impact.reason.registryUnreadable", { path: regPath, error: errorLine(err) }, lang), measured: false });
      }
    }
  }

  const fbLabel = t("impact.part.fallbacks", {}, lang);
  if (!c.files.length) parts.push({ label: fbLabel, text: t("impact.reason.noFiles", {}, lang), measured: false });
  else {
    // Each file is searched with its own language's words; one of no language here is unmeasured, never "0 catch".
    /** @type {Map<string, { language: Language | null, n: number, catches: number, returns: number }>} */
    const kinds = new Map();
    /** @type {Map<Language, string[]>} */
    const greps = new Map();
    let measured = false;
    const lines = c.files.map((file) => {
      const src = textOf(c.cwd, file);
      if (src === null) {
        measured = true;
        return t("impact.s4.fileMissing", { file }, lang);
      }
      const { language, kind } = c.languageOf(file);
      const sum = kinds.get(kind) ?? { language, n: 0, catches: 0, returns: 0 };
      kinds.set(kind, sum);
      sum.n += 1;
      if (!language) return { file, reason: t("impact.reason.noFallbackSearch", { kind }, lang) };
      measured = true;
      greps.set(language, [...(greps.get(language) ?? []), file]);
      const catches = count(src, language.catchRe);
      const returns = count(src, language.returnRe);
      sum.catches += catches;
      sum.returns += returns;
      return t(language.fallbacks, { file, catches, returns }, lang);
    });
    for (const [language, files] of greps) commands.push(`${language.grep} ${files.join(" ")}`);
    // Files of more than one kind: what each kind's count covered, first.
    const covered =
      kinds.size > 1
        ? [...kinds].map(([kind, sum]) => {
            const files = t("impact.lang.files", { kind, n: sum.n }, lang);
            return sum.language ? t(sum.language.fallbacks, { file: files, catches: sum.catches, returns: sum.returns }, lang) : `${files}: ${t("impact.unmeasured", { reason: t("impact.reason.noFallbackSearch", { kind }, lang) }, lang)}`;
          })
        : [];
    // In a measured part a file of no language says its own "unmeasured"; in an unmeasured one the part says it once.
    const said = lines.map((l) => (typeof l === "string" ? l : `${l.file}: ${measured ? t("impact.unmeasured", { reason: l.reason }, lang) : l.reason}`));
    parts.push({ label: fbLabel, text: [...covered, ...said].join("; "), measured });
  }

  return { id: "S4", question, answer: answerFrom(parts, lang), commands };
}

/**
 * Does an import / mock specifier written in `fromFile` name the module `file`?
 * Relative specifiers are resolved; alias specifiers ("@/lib/x", "~/x", "lib/x")
 * match by path suffix. Bare package names never match.
 * @param {string} spec
 * @param {string} fromFile
 * @param {string} file
 */
export function specifierRefersTo(spec, fromFile, file) {
  const target = stripExt(file);
  const targets = [target];
  if (target.endsWith("/index")) targets.push(target.slice(0, -"/index".length));
  if (spec.startsWith(".")) {
    const resolved = stripExt(posix.normalize(posix.join(dirOf(fromFile) || ".", spec)));
    return targets.includes(resolved);
  }
  const aliased = /^[@~#]\//.test(spec);
  const s = stripExt(spec.replace(/^[@~#]\//, ""));
  if (!aliased && !s.includes("/")) return false;
  return targets.some((tg) => tg === s || tg.endsWith("/" + s));
}

/**
 * @param {RegExp} re global regex with the specifier in group 2 (or 4)
 * @param {string} src
 */
function specifiers(re, src) {
  return [...src.matchAll(re)].map((m) => m[2] ?? m[4]);
}

/** @param {Context} c @returns {ImpactRow} */
function rowS5(c) {
  const { lang, config } = c;
  const question = t("impact.q.S5", {}, lang);
  const un = (/** @type {string} */ reason) => ({ id: "S5", question, answer: t("impact.unmeasured", { reason }, lang), commands: [] });
  if (!c.files.length) return un(t("impact.reason.noFiles", {}, lang));
  const repoErr = c.repoError() ?? (c.tracked() ? null : c.trackedError);
  if (repoErr) return un(t("impact.reason.gitFailed", { error: repoErr }, lang));

  // Each input file is looked for in the tests of its own language: JavaScript's by impact.fakeGlobs, Python's by
  // pytest's names and conftest.py. One of another language (Go's fakes, Rust) is unmeasured, never "no test".
  /** @type {Record<string, string[]>} */
  const byLanguage = { js: [], py: [] };
  const unsearched = [];
  for (const file of c.files) {
    const { language, kind } = c.languageOf(file);
    if (language && language.id in byLanguage) byLanguage[language.id].push(file);
    else unsearched.push(`${file} (${kind})`);
  }
  const none = unsearched.length ? t("impact.unmeasured", { reason: t("impact.reason.noFakeSearch", { list: capList(unsearched, lang) }, lang) }, lang) : "";
  if (unsearched.length === c.files.length) return { id: "S5", question, answer: none, commands: [] };

  const tracked = /** @type {string[]} */ (c.tracked());
  // Python: the runners' default test names, conftest.py, and any other file under a tests folder as a candidate.
  const isPy = (/** @type {string} */ p) => PY_TEST_FILE_RE.test(p) || PY_CONFTEST_RE.test(p) || PY_TESTS_DIR_RE.test(p);
  const tests = tracked.filter((p) => !c.files.includes(p) && ((byLanguage.py.length && isPy(p)) || (byLanguage.js.length && !isPy(p) && matchAny(p, config.impact.fakeGlobs))));
  const fixtures = tracked.filter((p) => matchAny(p, config.impact.fixtureGlobs)).map((fx) => ({ fx, named: wholeName(base(fx)) }));
  const lines = [];
  const unsourced = [];
  let fakeTests = 0;
  for (const test of tests) {
    const src = textOf(c.cwd, test);
    if (src === null) continue;
    const py = isPy(test);
    // A Python name that may be another file's too, or a file that may be no test, is said as a candidate.
    const sureMocks = py ? surest(byLanguage.py.map((f) => pyPatches(src, test, f, c.pyKnown()))) : "no";
    const sureImports = py ? surest(byLanguage.py.map((f) => pyImportsFile(src, test, f, c.pyKnown()))) : "no";
    const mocks = py ? sureMocks !== "no" : specifiers(MOCK_CALL_RE, src).some((s) => byLanguage.js.some((f) => specifierRefersTo(s, test, f)));
    const imports = py ? sureImports !== "no" : specifiers(SPECIFIER_RE, src).some((s) => byLanguage.js.some((f) => specifierRefersTo(s, test, f)));
    if (!mocks && !imports) continue;
    const unsure = py && (surest([sureMocks, sureImports]) === "maybe" || !(PY_TEST_FILE_RE.test(test) || PY_CONFTEST_RE.test(test)));
    const fakes = mocks || (py ? PY_FAKE_RE : FAKE_RE).test(src);
    const cited = fixtures.filter(({ fx, named }) => src.includes(base(fx)) && named.test(src)).map(({ fx }) => fx);
    const kind = mocks ? "impact.s5.mocks" : fakes ? "impact.s5.importsWithFakes" : "impact.s5.imports";
    const source = cited.length ? t("impact.s5.fixture", { list: capList(cited, lang) }, lang) : t("impact.s5.noFixture", {}, lang);
    lines.push(`${t(kind, { test }, lang)} — ${source}${unsure ? ` ${t("impact.s5.candidate", {}, lang)}` : ""}`);
    if (fakes) fakeTests += 1;
    if (fakes && !cited.length) unsourced.push(test);
  }
  const commands = [
    LIST_COMMAND,
    ...(byLanguage.js.length ? [`grep -lE 'mock\\(|import|require' ${config.impact.fakeGlobs.join(" ")}`] : []),
    ...(byLanguage.py.length ? ["git grep -lE 'patch|Mock|monkeypatch|mocker|import' -- '*test*.py' '*_test.py' '*conftest.py' '*tests/*.py' '*test/*.py'"] : []),
  ];
  if (!lines.length) return { id: "S5", question, answer: [t("impact.s5.none", {}, lang), none].filter(Boolean).join("\n"), commands };
  const tail = unsourced.length
    ? t("impact.s5.unsourced", { list: capList(unsourced, lang) }, lang)
    : t(fakeTests ? "impact.s5.allSourced" : "impact.s5.noFakes", {}, lang);
  return { id: "S5", question, answer: [...lines.slice(0, LIST_MAX), tail, none].filter(Boolean).join("\n"), commands };
}

/**
 * @param {{ cwd: string, config: any, symbol?: string | null, files?: string[] }} opts
 * @returns {ImpactTable}
 */
export function buildImpactTable(opts) {
  const c = new Context(opts);
  // A file a row reads that is there but cannot be read leaves that row unmeasured, never "missing".
  const rows = /** @type {const} */ ([["S1", rowS1], ["S2", rowS2], ["S3", rowS3], ["S4", rowS4], ["S5", rowS5]]);
  return {
    rows: rows.map(([id, row]) => {
      try {
        return row(c);
      } catch (err) {
        const reason = errorLine(err);
        return { id, question: t(`impact.q.${id}`, {}, c.lang), answer: t("impact.unmeasured", { reason }, c.lang), commands: [] };
      }
    }),
  };
}

/** @param {string} s */
const cell = (s) => s.replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");

/**
 * @param {ImpactTable} table
 * @param {{ language: string }} config
 * @returns {string} markdown table
 */
export function formatImpactTable(table, config) {
  const lang = config.language;
  const head = ["impact.col.row", "impact.col.question", "impact.col.answer", "impact.col.commands"].map((k) => t(k, {}, lang));
  const out = [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`];
  for (const r of table.rows) {
    const cmds = r.commands.map((x) => "`" + x.replace(/`/g, "'") + "`").join("<br>");
    out.push(`| ${r.id} | ${cell(r.question)} | ${cell(r.answer)} | ${cell(cmds)} |`);
  }
  return out.join("\n");
}
