/**
 * `ennyn siblings`: the impact table's S1 row for a changed function or literal, by what it decides rather than by
 * its name. Every other site in the repository that answers the same question, found by the same string literals,
 * regular expression sources and called names, ranked by how rare what they share is.
 *
 * A site is a function (a declaration, a method, a `const` that holds an arrow or a function expression) or a
 * top-level `const`; a local `const` that holds no function belongs to its function, so a copy written inline in a
 * larger function is found as that function. A site's features: each string literal and template text (not a module
 * specifier, not empty), each regular expression literal's source and, inside it, each character class and each
 * innermost group (two patterns that differ by one class still share their groups), each name it calls (its own name
 * where it is declared is no call), and each property name it reads, at half weight. A feature weighs
 * ln((sites + 1) / (sites holding it + 1)): a literal every file holds weighs nearly nothing, so there is no list of
 * common words and no cutoff on them. A candidate's score is the weighted share of the query's features it holds, so
 * an inline copy inside a long function scores as the copy does. The query's features are its whole text, its nested
 * functions too.
 *
 * Measured before it was written (cycle 68, impact table T3), on this repository: the two `groupLives`, the
 * `oneLineOf` copies and the two ADDRESS patterns each listed their named sibling within the first 15, both ways;
 * the rest of a list are sites that share rarer calls or literals, which a person reads. A ranking for a person to
 * read, no verdict: a site it misses (another language, a copy built from other words) stays the reviewer's.
 *
 * It reads JavaScript and TypeScript files only (core/js-tokens.mjs), tracked or untracked and not ignored, outside
 * tests and `metrics.excludeRe`. A link is not followed and a file past FILE_LIMIT is not read, both counted and said;
 * a file listed but not on disk (a sparse checkout, a deletion) is counted and said. Any other failure, a git call
 * or a read, ends the command: a ranking over part of the files would weigh every feature differently.
 */

import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { gone, readRegular } from "../core/files.mjs";
import { git } from "../core/git.mjs";
import { brackets, tokens } from "../core/js-tokens.mjs";
import { repoPath } from "./table.mjs";

/** @typedef {import("../core/js-tokens.mjs").Token} Token */
/**
 * @typedef {{ file: string, name: string, line: number, end: number, from: number, to: number, features: Set<string> }} Site
 *   `features`: its own, without its nested sites'; `from` and `to`: its first and last token
 * @typedef {{ site: Site, score: number, shared: string[] }} Hit
 */

/** Files read: JavaScript and TypeScript in every module flavour. */
export const CODE_RE = /\.(?:[mc]?[jt]sx?)$/;
/** The largest file read; past it a file is generated or bundled code, counted and said. */
export const FILE_LIMIT = 2 * 1024 * 1024;
/** The lowest score listed. Measured on this repository (cycle 68): the named siblings scored 0.33 to 1.00. */
export const FLOOR = 0.3;
/** The most hits printed; the rest are counted. */
export const SHOWN = 20;

/** Words that are no function's name before `(`. */
const KEYWORDS = new Set(["async", "if", "for", "while", "switch", "catch", "function", "return", "typeof", "instanceof", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await", "in", "of", "import", "export", "class", "const", "let", "var", "super", "this", "try", "finally", "with", "default", "break", "continue"]);
/** Words that start a statement: on a new line at the top level they end a `const`'s value written without `;`. */
const STATEMENT = new Set(["const", "let", "var", "function", "export", "import", "class", "if", "for", "while", "return", "throw", "try", "switch", "do", "async"]);
/** A token after which a value goes on on the next line. */
const GOES_ON = /^(?:[=+\-*/%&|^!?:<>(,[{.~]|=>|\?\.|\.\.\.)/;

/** Words that never stand inside a value at its top level: a value that meets one has ended, on any line. */
const NEVER_IN_VALUE = new Set(["const", "let", "var", "import", "export"]);
/** The most tokens a TypeScript return type or a type parameter list is read for: past it the head is no site. */
const TYPE_TOKENS = 64;

/**
 * Where a `const`'s value that is no function ends: the token before a `;` or `,` at its top level, before the
 * bracket that closes its surroundings, before a declaration word, or before a statement word on a new line that no
 * operator carries on to. A bracket is passed by its match (`match`, from `brackets`); one left open runs to the end.
 * @param {Token[]} ts @param {Int32Array} match @param {number} from
 */
function valueEnd(ts, match, from) {
  for (let k = from; k < ts.length; k++) {
    const { t, v } = ts[k];
    if (t === "p" && (v === "(" || v === "[" || v === "{")) {
      if (match[k] < 0) return ts.length - 1;
      k = match[k];
    } else if (t === "p" && (v === ")" || v === "]" || v === "}")) return k - 1;
    else if (t === "p" && (v === ";" || v === ",")) return k - 1;
    else if (k > from && t === "id" && NEVER_IN_VALUE.has(v)) return k - 1;
    else if (k > from && t === "id" && STATEMENT.has(v) && ts[k].line > ts[k - 1].line) {
      const prev = ts[k - 1];
      if (!(prev.t === "p" && GOES_ON.test(prev.v))) return k - 1;
    }
  }
  return ts.length - 1;
}

/**
 * Past a TypeScript annotation at `k` (`: type`, read up to TYPE_TOKENS tokens): the index of the first `{` or `=>`
 * that follows it at the top level, `k` itself when no `:` stands there, or -1. A `{` right after `:`, `|`, `&`, `<`,
 * `,` or `=>` opens an object type and is passed by its match.
 * @param {Token[]} ts @param {Int32Array} match @param {number} k
 */
function pastReturnType(ts, match, k) {
  if (ts[k]?.v !== ":") return k;
  let depth = 0;
  for (let j = k + 1, n = 0; j < ts.length && n < TYPE_TOKENS; j++, n++) {
    const { t, v } = ts[j];
    if (t !== "p") continue;
    if (v === "{" && depth === 0) {
      if (![":", "|", "&", "<", ",", "=>"].includes(ts[j - 1].v)) return j;
      if (match[j] < 0) return -1;
      j = match[j];
    } else if (v === "=>" && depth === 0) return j;
    else if (v === "(" || v === "[" || v === "<") depth++;
    else if (v === ")" || v === "]" || v === ">") {
      if (depth === 0) return -1;
      depth--;
    } else if (depth === 0 && (v === ";" || v === "=" || v === "}" || v === ",")) return -1;
  }
  return -1;
}

/**
 * A function's body from its parameters' `(` at `at`, past a return type: the index of the body's closing `}`, or -1.
 * @param {Token[]} ts @param {Int32Array} match @param {number} at
 */
function bodyEnd(ts, match, at) {
  if (ts[at]?.v !== "(" || match[at] < 0) return -1;
  const open = pastReturnType(ts, match, match[at] + 1);
  return open >= 0 && ts[open]?.v === "{" ? match[open] : -1;
}

/**
 * Past a type parameter list `<…>` at `k` (up to TYPE_TOKENS tokens): the index after its `>`, `k` itself when no `<`
 * stands there, or -1.
 * @param {Token[]} ts @param {number} k
 */
function pastTypeParameters(ts, k) {
  if (ts[k]?.v !== "<") return k;
  let depth = 0;
  for (let j = k, n = 0; j < ts.length && n < TYPE_TOKENS; j++, n++) {
    if (ts[j].v === "<") depth++;
    else if (ts[j].v === ">" && --depth === 0) return j + 1;
  }
  return -1;
}

/** Character classes and innermost groups of a regular expression's source. @param {string} source */
export function regexParts(source) {
  /** @type {string[]} */
  const out = [];
  /** @type {{ at: number, inner: boolean }[]} */
  const open = [];
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === "\\") i++;
    else if (c === "[") {
      let j = i + 1;
      while (j < source.length && source[j] !== "]") j += source[j] === "\\" ? 2 : 1;
      out.push(`rec:${source.slice(i, j + 1)}`);
      i = j;
    } else if (c === "(") open.push({ at: i, inner: false });
    else if (c === ")") {
      const g = open.pop();
      if (g && !g.inner) out.push(`reg:${source.slice(g.at, i + 1)}`);
      if (open.length) open[open.length - 1].inner = true;
    }
  }
  return out;
}

/** A regular expression literal's source, between its slashes. @param {string} literal */
const regexSource = (literal) => literal.slice(1, literal.lastIndexOf("/"));

/**
 * The features token `k` gives.
 * @param {Token[]} ts @param {number} k @returns {string[]}
 */
function featuresAt(ts, k) {
  const { t, v } = ts[k];
  const prev = ts[k - 1];
  if (t === "str" || t === "tmpl") {
    if (!v) return [];
    // A module specifier names a file, no decision.
    if (prev && (prev.v === "from" || prev.v === "import" || (prev.v === "(" && (ts[k - 2]?.v === "import" || ts[k - 2]?.v === "require")))) return [];
    return [`str:${v}`];
  }
  if (t === "re") {
    const source = regexSource(v);
    return [`re:${source}`, ...regexParts(source)];
  }
  if (t !== "id") return [];
  if (ts[k + 1]?.v === "(" && !KEYWORDS.has(v)) return [`call:${v}`];
  if (prev?.t === "p" && (prev.v === "." || prev.v === "?.")) return [`prop:${v}`];
  return [];
}

/**
 * The sites of a source text, with the place of each and its features. One more site holds what no other does: the
 * file's top level, named `(top level)`.
 * @param {string} source @param {string} file
 * @returns {Site[]}
 */
export function sitesOf(source, file) {
  const ts = tokens(source);
  const match = brackets(ts);
  /** @type {{ name: string, from: number, to: number, head: number }[]} */
  const found = [];
  /** The sites that hold the token being read: they nest, so a stack (popped as each one ends) answers in one pass. */
  /** @type {number[]} */
  const holding = [];
  for (let k = 0; k < ts.length; k++) {
    while (holding.length && found[holding[holding.length - 1]].to < k) holding.pop();
    const before = found.length;
    const a = ts[k];
    if (a.t === "id" && a.v === "function" && ts[k - 1]?.v !== "=") {
      // A declaration: `function name(…) {…}` (a function expression is named by its `const`).
      const n = ts[k + 1]?.v === "*" ? k + 2 : k + 1;
      if (ts[n]?.t !== "id") continue;
      const end = bodyEnd(ts, match, pastTypeParameters(ts, n + 1));
      if (end >= 0) found.push({ name: ts[n].v, from: k, to: end, head: n });
    } else if (a.t === "id" && (a.v === "const" || a.v === "let" || a.v === "var") && ts[k + 1]?.t === "id" && ts[k + 2]?.v === "=") {
      let s = k + 3;
      if (ts[s]?.v === "async") s++;
      let end = -1;
      let fn = false;
      if (ts[s]?.v === "function") {
        const n = ts[s + 1]?.v === "*" ? s + 2 : s + 1;
        end = bodyEnd(ts, match, pastTypeParameters(ts, ts[n]?.t === "id" ? n + 1 : n));
        fn = true;
      } else {
        let arrow = -1;
        const params = pastTypeParameters(ts, s);
        if (ts[params]?.v === "(" && match[params] >= 0) {
          const at = pastReturnType(ts, match, match[params] + 1);
          if (ts[at]?.v === "=>") arrow = at;
        } else if (ts[s]?.t === "id" && ts[s + 1]?.v === "=>") arrow = s + 1;
        fn = arrow >= 0;
        end = fn && ts[arrow + 1]?.v === "{" ? match[arrow + 1] : valueEnd(ts, match, k + 3);
      }
      // A local value that is no function is part of its function.
      if (end >= 0 && (fn || !holding.length)) found.push({ name: ts[k + 1].v, from: k, to: end, head: k + 1 });
    } else if (((a.t === "id" && !KEYWORDS.has(a.v)) || a.t === "str") && ts[k + 1]?.v === "(") {
      // A method: `name(…) {…}` where a member starts (a class body, an object literal); `"name"(…) {…}` too.
      const prev = ts[k - 1];
      const starts = !prev || (prev.t === "p" && (prev.v === "{" || prev.v === "}" || prev.v === ";" || prev.v === ",")) || (prev.t === "id" && ["async", "static", "get", "set"].includes(prev.v));
      if (!starts) continue;
      const end = bodyEnd(ts, match, k + 1);
      if (end >= 0) found.push({ name: a.v, from: k, to: end, head: k });
    }
    if (found.length > before) holding.push(found.length - 1);
  }
  const all = [...found, { name: "(top level)", from: 0, to: ts.length - 1, head: -1 }];
  // Each token's owner: the innermost site that holds it, read in one pass (sites start in token order and nest).
  const owner = new Int32Array(ts.length).fill(all.length - 1);
  /** @type {number[]} */
  const open = [];
  for (let k = 0, next = 0; k < ts.length; k++) {
    while (open.length && found[open[open.length - 1]].to < k) open.pop();
    while (next < found.length && found[next].from === k) open.push(next++);
    if (open.length) owner[k] = open[open.length - 1];
  }
  const heads = new Set(found.map((s) => s.head));
  const own = all.map(() => /** @type {Set<string>} */ (new Set()));
  for (let k = 0; k < ts.length; k++) if (!heads.has(k)) for (const f of featuresAt(ts, k)) own[owner[k]].add(f);
  return all.map((s, i) => ({
    file,
    name: s.name,
    line: s.head >= 0 ? ts[s.from].line : 1,
    end: ts[s.to]?.line ?? 1,
    from: s.from,
    to: s.to,
    features: own[i],
  }));
}

/**
 * Whether `inner` lies within `outer` (the same site too).
 * @param {Site} outer @param {Site} inner
 */
export const within = (outer, inner) => inner.file === outer.file && outer.from <= inner.from && inner.to <= outer.to;

/**
 * A site's whole text's features: its own and those of every site nested in it.
 * @param {Site[]} sites @param {Site} site
 */
export function wholeFeatures(sites, site) {
  const out = new Set(site.features);
  for (const s of sites) if (s !== site && within(site, s)) for (const f of s.features) out.add(f);
  return out;
}

/**
 * The features of a literal given by hand: `/source/flags` is a regular expression, anything else a string as the
 * source writes it between its quotes (escapes as written: `\n` is two characters). A text that also stands in the
 * corpus as a regular expression's source, class or group is that feature too.
 * @param {string} text @param {Site[]} sites
 */
export function literalFeatures(text, sites) {
  const m = /^\/(.+)\/[a-z]*$/s.exec(text);
  if (m) return new Set([`re:${m[1]}`, ...regexParts(m[1])]);
  const held = new Set();
  for (const kind of ["re", "rec", "reg"]) if (sites.some((s) => s.features.has(`${kind}:${text}`))) held.add(`${kind}:${text}`);
  return new Set([`str:${text}`, ...held]);
}

/**
 * Every site scoring FLOOR or more against the query's features, best first; at one score the site with fewer
 * features of its own first (the closer copy), then by file and line. `skip` leaves
 * out the query itself and what it holds.
 * @param {Site[]} sites @param {Set<string>} query @param {(s: Site) => boolean} [skip]
 * @returns {Hit[]}
 */
export function rankSiblings(sites, query, skip = () => false) {
  /** @type {Map<string, number>} */
  const df = new Map();
  for (const s of sites) for (const f of s.features) df.set(f, (df.get(f) ?? 0) + 1);
  const n = sites.length;
  const weight = (/** @type {string} */ f) => Math.log((n + 1) / ((df.get(f) ?? 0) + 1)) * (f.startsWith("prop:") ? 0.5 : 1);
  const total = [...query].reduce((sum, f) => sum + weight(f), 0);
  /** @type {Hit[]} */
  const hits = [];
  if (total <= 0) return hits;
  for (const site of sites) {
    if (skip(site)) continue;
    const shared = [...query].filter((f) => site.features.has(f));
    if (!shared.length) continue;
    const score = shared.reduce((sum, f) => sum + weight(f), 0) / total;
    if (score >= FLOOR) hits.push({ site, score, shared: shared.sort((x, y) => weight(y) - weight(x) || (x < y ? -1 : 1)) });
  }
  return hits.sort((x, y) => y.score - x.score || x.site.features.size - y.site.features.size || (x.site.file < y.site.file ? -1 : x.site.file > y.site.file ? 1 : x.site.line - y.site.line));
}

/** A path inside an installed package: dependencies' code, which an untracked folder no ignore rule names would bring in whole. */
const MODULES_RE = /(?:^|\/)node_modules\//;

/**
 * The code files git lists (tracked, and untracked but not ignored) outside tests, `metrics.excludeRe` and
 * node_modules/, and `also` whatever it is; and the code files under node_modules/ left out. A git call that fails
 * throws.
 * @param {string} cwd @param {any} config @param {string | null} also
 */
function codeFiles(cwd, config, also) {
  const testRe = new RegExp(config.metrics.testRe);
  const excludeRe = new RegExp(config.metrics.excludeRe);
  // core/git.mjs reads every pathspec literally: the names are filtered here.
  const listed = git(["-c", "core.quotePath=false", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd }).split("\0");
  const code = [...new Set(listed.filter((f) => CODE_RE.test(f) && !testRe.test(f) && !excludeRe.test(f) && f !== also))];
  const files = code.filter((f) => !MODULES_RE.test(f));
  if (also) files.push(also);
  return { files: files.sort(), modules: code.filter((f) => MODULES_RE.test(f)).sort() };
}

/**
 * Every site of the code files, and the files left unread: links, files past FILE_LIMIT, files not on disk, files
 * under node_modules/. A read
 * that fails otherwise throws, naming the file.
 * @param {string} cwd @param {any} config @param {string | null} [also] a file read whatever the filters say (the query's)
 */
export function readSites(cwd, config, also = null) {
  /** @type {Site[]} */
  const sites = [];
  const { files, modules } = codeFiles(cwd, config, also);
  const skipped = { links: /** @type {string[]} */ ([]), large: /** @type {string[]} */ ([]), gone: /** @type {string[]} */ ([]), modules };
  let read = 0;
  for (const file of files) {
    const path = join(cwd, file);
    try {
      if (lstatSync(path).isSymbolicLink()) {
        skipped.links.push(file);
        continue;
      }
    } catch (err) {
      if (!gone(err)) throw Object.assign(new Error(`${file} could not be read: ${/** @type {Error} */ (err).message}`), { code: /** @type {NodeJS.ErrnoException} */ (err).code });
    }
    let bytes;
    try {
      bytes = readRegular(cwd, path, { limit: FILE_LIMIT });
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err).code !== "EFBIG") throw err;
      skipped.large.push(file);
      continue;
    }
    if (bytes === null) {
      skipped.gone.push(file);
      continue;
    }
    read++;
    sites.push(...sitesOf(bytes.toString("utf8"), file));
  }
  return { sites, files: read, skipped };
}

/**
 * An absolute path with its folder's real path (macOS: /tmp is /private/tmp, the name git gives the repository's
 * top); the file itself stays as named, a link too. A path whose folder cannot be resolved stays as it is.
 * @param {string} p
 */
function realFolder(p) {
  if (!isAbsolute(p)) return p;
  try {
    return join(realpathSync(dirname(p)), basename(p));
  } catch {
    return p;
  }
}

/** The site that holds a file's top level: never a query by name. */
const TOP = "(top level)";

/** A query that cannot be answered, by its catalog key (`siblings.*`) and the values the key names. */
export class SiblingsError extends Error {
  /** @param {string} key @param {Record<string, string | number | string[]>} vars */
  constructor(key, vars) {
    super(key);
    this.key = key;
    this.vars = vars;
  }
}

/**
 * The sites that answer the same question as the function, method or constant `symbol` of `file` (at `line` when the
 * file declares the name more than once), or as `literal`. `file` may be absolute; it is read relative to `cwd`.
 * @param {{ cwd: string, config: any, file?: string | null, symbol?: string | null, line?: number | null, literal?: string | null }} opts
 */
export function findSiblings({ cwd, config, file: given = null, symbol = null, line = null, literal = null }) {
  const file = given === null ? null : repoPath(cwd, realFolder(given));
  if (file !== null && !CODE_RE.test(file)) throw new SiblingsError("siblings.notCode", { file });
  const { sites, files, skipped } = readSites(cwd, config, file);
  /** @type {Set<string>} */
  let features;
  /** @type {(s: Site) => boolean} */
  let skip = () => false;
  /** @type {{ file: string, name: string, line: number } | { literal: string }} */
  let query;
  if (literal !== null) {
    features = literalFeatures(literal, sites);
    query = { literal };
  } else {
    const at = /** @type {string} */ (file);
    for (const [kind, list] of Object.entries(skipped)) if (list.includes(at)) throw new SiblingsError(`siblings.query.${kind}`, { file: at });
    const named = sites.filter((s) => s.file === at && s.name === symbol && s.name !== TOP);
    const held = line === null ? named : named.filter((s) => s.line <= line && line <= s.end);
    if (!held.length) throw new SiblingsError(line === null ? "siblings.noSite" : "siblings.noSiteAt", { symbol: String(symbol), file: at, line: line ?? 0 });
    // At a line inside a nested site of the same name, the innermost; without a line, one site or a refusal.
    const q = held.sort((x, y) => x.to - x.from - (y.to - y.from))[0];
    if (line === null && held.length > 1) throw new SiblingsError("siblings.several", { symbol: String(symbol), file: at, lines: named.map((s) => String(s.line)) });
    features = wholeFeatures(sites, q);
    skip = (s) => within(q, s);
    query = { file: at, name: q.name, line: q.line };
    if (!features.size) throw new SiblingsError("siblings.noFeatures", { symbol: q.name, file: at, line: q.line });
  }
  return { query, features: features.size, sites: sites.length, files, skipped, hits: rankSiblings(sites, features, skip) };
}

/**
 * A feature as a reader writes it: a string in quotes, a pattern or its part between slashes, a call with its
 * parentheses, a property with its dot; long text cut.
 * @param {string} f
 */
export function featureText(f) {
  const at = f.indexOf(":");
  const kind = f.slice(0, at);
  const raw = f.slice(at + 1);
  const v = raw.length > 40 ? `${raw.slice(0, 39)}…` : raw;
  return kind === "str" ? `"${v}"` : kind === "call" ? `${v}()` : kind === "prop" ? `.${v}` : kind === "re" ? `/${v}/` : `/…${v}…/`;
}
