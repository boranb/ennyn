/**
 * Dependencies a commit brings (security.deps): the entries of an npm lock file that HEAD's version does not
 * hold. Three rules, each a way the 2026 npm worms spread: an install script runs on every `npm install` with the
 * user's rights (the worms ran theirs from preinstall and from a binding.gyp, which npm runs as `node-gyp
 * rebuild`); a version only days old has not been looked at by anyone (the malicious versions were pulled within
 * hours or days); a version almost nobody installs has not been either.
 *
 * What is checked is what npm installs: the tarball `resolved` names, sealed by `integrity`. An entry from a
 * listed registry whose tarball path, in npm's layout (`…/<name>/-/<name without scope>-<version>.tgz`), names
 * another package or version fails, as does one with no integrity, two digests of one algorithm, an integrity
 * that is not the registry's, or install scripts the registry's manifest shows and the lock leaves out. A path
 * in another layout or spelling on a listed origin proves nothing and fails. Before the name is read, the source
 * must have one meaning the check can prove (judgeEntry): a listed registry's tarball, a path inside the
 * repository the index tracks, an exact `sources` entry, or no `resolved` and a registry the `.npmrc` beside the
 * lock decides over a user's and the machine's `.npmrc` (a lock of version 2 or later; the environment, which
 * outranks it, is not read). Everything else fails,
 * whatever npm would make of it: re-reading npm-package-arg's spellings is how a gate opens holes. A staged
 * `.npmrc` that points npm at a registry no list names fails too, read as npm reads it. `allow` and `allowScripts` name an identity the tarball path
 * proves (or, for scripts, an exact `resolved`), never a name the lock merely writes.
 * Install scripts are read from the lock (npm writes `hasInstallScript`); age, adoption, the registry's
 * integrity and manifest come from the registry the entry was resolved from: the full packument (`time`,
 * `versions`; the abbreviated install document has no `time`) and last week's downloads per version. Only
 * origins `registries` lists are contacted; what is not measured is said, never counted as clean. `ennyn deps`
 * asks OSV for known advisories, and only about packages from the public registries `advisoryRegistries` names.
 *
 * Calibration (2026-10-24): versions 7 to 21 days old of busy packages held 0.66% to 12% of their package's
 * downloads (vite, eslint, zod, @aws-sdk/client-s3, @types/node), but the parallel lines of undici-types held
 * 0.03% to 0.22% with 1,554 to 527,064 downloads, and react 19.0.9 0.00% with 5,791: a share alone would refuse
 * them, so a version is refused only when both its share and its own downloads are low.
 */

import { isUtf8 } from "node:buffer";
import { posix } from "node:path";
import { matchAny } from "../core/glob.mjs";
import { brings } from "./ci.mjs";
import { machineFault } from "../core/git.mjs";
import { t, tShown } from "../core/i18n.mjs";

/**
 * @typedef {{ key: string, name: string, version: string, resolved: string | null, integrity: string | null, scripts: boolean, bundled: boolean, odd?: { field: string, kind: string, raw?: string } | null, spec?: { from: string, dir: string, raw?: string, tag?: string, overridden?: true }, shrinkwrap?: true, wrapped?: true, v1?: true }} LockEntry
 *   `spec`: a dependency's spec npm may fetch from, as a `resolved` (specsOf), not the lock's entry; `shrinkwrap`:
 *   it carries its own npm-shrinkwrap.json (`hasShrinkwrap`), `wrapped`: it sits under one that does; `v1`: read from a
 *   version 1 lock's `dependencies` tree
 * @typedef {{ paths: string[], cooldownDays: number, minShare: number, minWeekly: number, allow: string[], allowScripts: string[], sources: string[], online: boolean, timeout: number, registries: Record<string, string | null>, advisories: string, advisoryRegistries: string[] }} DepsRule
 * @typedef {{ key: string, vars?: Record<string, string | number>, inner?: Reason }} Reason why something was not measured: `deps.reason.<key>`, after `inner`'s
 * @typedef {{ held: number }} Meter the answer bytes held at once in one run
 */

/** A name the npm registry serves: url-safe, one scope at most (old names may hold capitals). */
const NAME = /^(?:@[A-Za-z0-9~-][A-Za-z0-9._~-]*\/)?[A-Za-z0-9~-][A-Za-z0-9._~-]*$/;

/** The largest answer read: the largest packument measured (renovate, 2026-10-24) is 73.2 MB, next 31.5 MB. */
export const ANSWER_LIMIT = 160 * 1024 * 1024;
/** The answer bytes one run holds at once, whatever the number of requests: memory stays bounded. */
export const HELD_LIMIT = 256 * 1024 * 1024;

/** A reason as shown, after its `inner` one. @type {(r: Reason, lang: string) => string} */
export const reasonText = (r, lang) => (r.inner ? `${reasonText(r.inner, lang)}; ${t(`deps.reason.${r.key}`, r.vars ?? {}, lang)}` : t(`deps.reason.${r.key}`, r.vars ?? {}, lang));

/**
 * Whether npm reads `path` as one of the lock files `paths` names. A case-insensitive file system (macOS,
 * Windows) opens `Package-Lock.json` as `package-lock.json`, so a path is also matched in lower case.
 * @param {string} path @param {string[]} paths
 */
export function lockPath(path, paths) {
  return matchAny(path, paths) || matchAny(path.toLowerCase(), paths.map((g) => g.toLowerCase()));
}

/**
 * Manifests and lock files of ecosystems the check does not read, by file name: deps reads npm's lock files only,
 * so the dependencies these hold are unmeasured, never clean.
 * @type {[string, RegExp][]}
 */
export const OTHER_MANIFESTS = [
  ["Python", /^(?:[^/]*(?:requirements|constraints)[^/]*\.(?:txt|in)|pyproject\.toml|setup\.py|setup\.cfg|Pipfile|Pipfile\.lock|poetry\.lock|uv\.lock|pdm\.lock|environment\.ya?ml)$/],
  ["Go", /^go\.(?:mod|sum)$/],
  ["Rust", /^Cargo\.(?:toml|lock)$/],
  ["Ruby", /^(?:Gemfile(?:\.lock)?|gems\.locked|[^/]+\.gemspec)$/],
  ["PHP", /^composer\.(?:json|lock)$/],
  ["Java", /^(?:pom\.xml|(?:build|settings)\.gradle(?:\.kts)?|gradle\.lockfile|libs\.versions\.toml)$/],
  ["Scala", /^build\.sbt$/],
  [".NET", /^(?:packages\.config|packages\.lock\.json|Directory\.Packages\.props|paket\.lock|[^/]+\.(?:cs|fs|vb)proj)$/],
  ["C/C++", /^(?:conanfile\.(?:txt|py)|vcpkg\.json)$/],
  ["Haskell", /^(?:[^/]+\.cabal|stack\.yaml)$/],
  ["Julia", /^(?:Project|Manifest)\.toml$/],
  ["R", /^renv\.lock$/],
  ["Clojure", /^deps\.edn$/],
  ["Nix", /^flake\.lock$/],
  ["Dart", /^pubspec\.(?:yaml|lock)$/],
  ["Elixir", /^mix\.(?:exs|lock)$/],
  ["Swift", /^(?:Package\.swift|Package\.resolved|Podfile(?:\.lock)?)$/],
];

/** Folder names whose manifests are test data or vendored code, not the project's dependencies: said apart, not counted. */
export const SET_APART_DIRS = ["test", "tests", "fixtures", "__fixtures__", "testdata", "examples", "vendor"];

/** Whether a folder on `path`'s way (not its file name) is one SET_APART_DIRS names, in any case. @param {string} path */
export const setApart = (path) => path.split("/").slice(0, -1).some((d) => SET_APART_DIRS.includes(d.toLowerCase()));

/**
 * The ecosystem whose manifest or lock file `path` is, among those the check does not read, or null. A path under
 * node_modules is a package's own file, skipped as the package.json folders are; a `.txt` in a `requirements` folder is
 * pip's too.
 * @param {string} path a repository path, `/` between folders
 */
export function otherManifest(path) {
  const parts = path.split("/");
  if (parts.includes("node_modules")) return null;
  const name = /** @type {string} */ (parts.at(-1));
  if (parts.at(-2) === "requirements" && name.endsWith(".txt")) return "Python";
  return OTHER_MANIFESTS.find(([, re]) => re.test(name))?.[0] ?? null;
}

/** An `.npmrc`, in any case: the caller decides which ones npm reads for the project. @param {string} path */
export const npmrcPath = (path) => /(^|\/)\.npmrc$/i.test(path);

/** A package.json, as npm names it (the root's dependencies beside a lock). @param {string} path */
export const pkgJsonPath = (path) => /(^|\/)package\.json$/.test(path);

/** The package.json of a folder a lock at `path` names ("" its own), as a repository path. @param {string} path @param {string} folder */
export const pkgPathOf = (path, folder) => posix.normalize([dirOf(path), folder, "package.json"].filter(Boolean).join("/"));

/**
 * The folders a lock names whose package.json npm reads (specsOf): `packages` keys outside node_modules, no link,
 * none outside the lock's own folder; none from a lock that does not parse.
 * @param {string} text
 */
export function folderKeys(text) {
  try {
    const p = JSON.parse(text)?.packages;
    if (!p || typeof p !== "object" || Array.isArray(p)) return [];
    return Object.keys(p).filter((k) => k && !k.replace(/\\/g, "/").includes("node_modules/") && p[k]?.link !== true && !/^(?:\.\.(?:\/|$)|\/)/.test(posix.normalize(k.replace(/\\/g, "/"))));
  } catch {
    return [];
  }
}

/** The directory of a repository path, "" at the top. @param {string} path */
export const dirOf = (path) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/**
 * The text of a file the rules can read: UTF-8 with no NUL (a byte order mark is dropped); null otherwise.
 * @param {Buffer} bytes
 */
export function lockText(bytes) {
  if (bytes.includes(0) || !isUtf8(bytes)) return null;
  return bytes.toString("utf8").replace(/^﻿/, "");
}

/** The fields npm reads from a lock entry as text, and as a flag (arborist's shrinkwrap.js and load-virtual.js). */
const TEXT_FIELDS = ["resolved", "version", "integrity", "name", "from"];
const FLAG_FIELDS = ["link", "inBundle", "bundled", "hasInstallScript", "hasShrinkwrap"];
/**
 * Fields npm reads from a lock entry and never writes there (arborist's node.js reads `_resolved` when `resolved` is
 * none, `_integrity` and `_hasShrinkwrap`; shrinkwrap.js writes them without the underscore): a hand edit, refused
 * in any value. Measured with npm ci 10.9.9 (not by a test: cycle 67 lab): `_resolved` fetched its own URL, a
 * truthy `_hasShrinkwrap` installed what a tarball's npm-shrinkwrap.json named, `_integrity` was checked.
 */
const HAND_FIELDS = ["_resolved", "_integrity", "_hasShrinkwrap"];

/**
 * A lock entry as the checks read it: its name (an alias's `name`, else its folder), version, resolved and
 * integrity; `odd` the first field npm reads that is not the kind it reads (a string, or a boolean flag): npm
 * still makes something of it (`String()` of an array, a truthy flag), so the entry is refused, never read as
 * absent; its value as written (`raw`) is part of what makes the entry new.
 * @param {any} v @param {string} key @param {string} name @returns {LockEntry}
 */
function entryOf(v, key, name) {
  const kind = (/** @type {unknown} */ x) => (Array.isArray(x) ? "array" : x === null ? "null" : typeof x);
  const odd =
    TEXT_FIELDS.filter((k) => v[k] !== undefined && v[k] !== null && typeof v[k] !== "string").map((field) => ({ field, kind: kind(v[field]), raw: JSON.stringify(v[field]) }))[0] ??
    FLAG_FIELDS.filter((k) => v[k] !== undefined && typeof v[k] !== "boolean").map((field) => ({ field, kind: kind(v[field]), raw: JSON.stringify(v[field]) }))[0] ??
    HAND_FIELDS.filter((k) => v[k] !== undefined).map((field) => ({ field, kind: kind(v[field]), raw: JSON.stringify(v[field]) }))[0] ??
    null;
  return {
    key,
    name: typeof v.name === "string" ? v.name : name,
    version: typeof v.version === "string" ? v.version : "",
    // An empty or null resolved is none: npm then asks the registry for name@version.
    resolved: typeof v.resolved === "string" && v.resolved !== "" ? v.resolved : null,
    integrity: typeof v.integrity === "string" ? v.integrity : null,
    scripts: v.hasInstallScript === true,
    bundled: false,
    odd,
    ...(v.hasShrinkwrap === true ? { shrinkwrap: /** @type {const} */ (true) } : {}),
  };
}

/** An exact version, as npm writes one for a registry package (semver 2.0, no range, no leading `v`). */
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;
export const exactVersion = (/** @type {string} */ v) => SEMVER.test(v);

/**
 * A version 1 entry as npm 10 converts it (arborist's spec-from-lock.js and #metaFromLock): a `version` that is
 * no exact version is the source itself, `lock.resolved` then ignored: `file:` to a directory is a link, `file:`
 * to a tarball or a URL the entry's `resolved`, an alias (`npm:real@5.0.0`) the package it names; anything else
 * stays a source to judge (not by a test: no record). With no integrity, npm reads `from` before `resolved`: such an
 * entry is `odd`.
 * @param {any} v @param {string} key @param {string} name
 * @returns {{ entry?: LockEntry, link?: LockEntry }}
 */
function v1Entry(v, key, name) {
  const e = entryOf(v, key, name);
  const alias = /^npm:(.+)@([^@]+)$/.exec(e.version);
  if (alias) return { entry: { ...e, name: alias[1], version: alias[2] } };
  if (!e.version || exactVersion(e.version)) return { entry: !e.odd && !e.integrity && typeof v.from === "string" ? { ...e, odd: { field: "from", kind: "from", raw: JSON.stringify(v.from) } } : e };
  if (/^file:/.test(e.version) && !/\.(?:tgz|tar\.gz|tar)$/i.test(e.version)) return { link: { ...e, resolved: e.version.slice(5), version: "" } };
  return { entry: { ...e, resolved: e.version, version: "" } };
}

/**
 * Whether an entry comes inside a dependency's tarball, as npm 10 decides it: each package's bundle list as
 * read-package-json-fast normalizes it (the old spelling `bundledDependencies`, `true`, an object); in a lock
 * whose lockfileVersion is not 2 or more (`reconstruct`: npm 6's, or none given) arborist's load-virtual.js then
 * adds back to a parent's `bundleDependencies` an entry the lock flags `inBundle` when the parent is not so
 * flagged and depends on it (a later lock's flag counts for nothing); then node.js getBundler: an entry is bundled by its parent's bundler, else by its parent when the
 * parent lists it, else by its parent when something bundled by that parent, at any depth of its tree, depends on
 * it and resolves to it (`test/deps.test.mjs` "deps bundles: npm's own bundled tree"). An entry the root project (or
 * nobody) bundles is installed like
 * any other. Edges are a
 * package's `dependencies` and `optionalDependencies` (a top's `devDependencies` too); peer edges, which npm
 * leaves out under legacy-peer-deps, are not counted, so an entry they alone would bundle is judged. Computed
 * over the whole lock in passes until nothing changes, with no recursion.
 * @param {Record<string, any>} packages @param {{ reconstruct: boolean }} opts @returns {(key: string) => boolean}
 */
function bundledIn(packages, { reconstruct }) {
  const has = (/** @type {string} */ k) => Object.hasOwn(packages, k) && packages[k] !== null && typeof packages[k] === "object" && !Array.isArray(packages[k]);
  const keys = Object.keys(packages).filter(has);
  const nameOf = (/** @type {string} */ key) => key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
  /** The tree parent: "" the root; null for the root and a top folder (a workspace), which have none. */
  const parentOf = (/** @type {string} */ key) => {
    const at = key.lastIndexOf("/node_modules/");
    return at !== -1 ? key.slice(0, at) : key.startsWith("node_modules/") ? "" : null;
  };
  const names = (/** @type {any} */ x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.keys(x) : []);
  const edgesOut = (/** @type {string} */ k) => {
    const m = packages[k];
    return new Set([...names(m.dependencies), ...names(m.optionalDependencies), ...(parentOf(k) === null ? names(m.devDependencies) : [])]);
  };
  // A package's bundle list as npm normalizes it (read-package-json-fast's fixBundled): bundledDependencies when
  // bundleDependencies is not given, `true` for every dependency, an object's keys, an array as it is.
  const listOf = (/** @type {any} */ m) => {
    const bd = m.bundleDependencies === undefined ? m.bundledDependencies : m.bundleDependencies;
    if (bd === true) return names(m.dependencies);
    if (!bd || typeof bd !== "object") return [];
    return Array.isArray(bd) ? bd.filter((n) => typeof n === "string") : Object.keys(bd);
  };
  /** @type {Map<string, Set<string>>} */
  const lists = new Map(keys.map((k) => [k, new Set(listOf(packages[k]))]));
  for (const k of reconstruct ? keys : []) {
    const p = parentOf(k);
    if (p !== null && has(p) && packages[k].inBundle === true && packages[p].inBundle !== true && edgesOut(p).has(nameOf(k))) lists.get(p)?.add(nameOf(k));
  }
  // An edge resolves as node resolution walks: the node's own node_modules, then each parent's, a top folder's to the root.
  const resolveFrom = (/** @type {string} */ from, /** @type {string} */ name) => {
    for (let at = from; ; ) {
      const k = at === "" ? `node_modules/${name}` : `${at}/node_modules/${name}`;
      if (has(k)) return k;
      if (at === "") return null;
      at = parentOf(at) ?? "";
    }
  };
  /** Edges into entries below another package's node_modules, the only ones a dependency can bundle. @type {Map<string, string[]>} */
  const edgesIn = new Map();
  for (const k of keys) {
    for (const n of edgesOut(k)) {
      const to = resolveFrom(k, n);
      if (!to || !parentOf(to)) continue;
      const from = edgesIn.get(to);
      if (from) from.push(k);
      else edgesIn.set(to, [k]);
    }
  }
  const nested = keys.filter((k) => parentOf(k)).sort((a, b) => a.split("node_modules/").length - b.split("node_modules/").length);
  /** @type {Map<string, string>} the bundler of each entry a dependency bundles */
  const bundler = new Map();
  for (let changed = true; changed; ) {
    changed = false;
    for (const k of nested) {
      if (bundler.has(k)) continue;
      const p = /** @type {string} */ (parentOf(k));
      const by = bundler.get(p) ?? (lists.get(p)?.has(nameOf(k)) || (edgesIn.get(k) ?? []).some((f) => bundler.get(f) === p) ? p : undefined);
      if (by !== undefined) {
        bundler.set(k, by);
        changed = true;
      }
    }
  }
  return (key) => bundler.has(key);
}

/** The dependency fields npm reads of a package: a top one (the root, a workspace folder) also its dev dependencies. */
const EDGE_FIELDS = ["dependencies", "optionalDependencies", "peerDependencies"];
const TOP_EDGE_FIELDS = [...EDGE_FIELDS, "devDependencies"];

/**
 * A spec as the source npm would fetch it from, judged as a `resolved` is (npm-package-arg's order: a path, an
 * alias, git, a URL, a path again): null for a registry spec (a version, range or tag, an `npm:` alias, which npm
 * takes only to a registry name), which goes to the registry the configured `.npmrc` names (registryResolver,
 * npmrcFindings) and whose version validateLockfile holds npm ci to; else the spec trimmed (npm trims it), a path
 * written as `file:`.
 * @param {string} spec
 */
export function specSource(spec) {
  const s = spec.trim();
  if (/^npm:/i.test(s)) return null;
  if (/^file:/i.test(s)) return s;
  if (/^(?:\.|~\/|\/|[a-zA-Z]:)/.test(s)) return `file:${s}`;
  if (gitLooking(s) || /^[a-z][a-z0-9+.-]*:/i.test(s)) return s;
  if (/[\\/]/.test(s) || TARBALL.test(s)) return `file:${s}`;
  return null;
}

/**
 * Whether a registry spec is a tag, as npm-package-arg tells one from a version or range without asking semver: a
 * word that starts with a letter, not `v` and a digit (a loose version) nor an x-range.
 * @param {string} s
 */
export const specTag = (s) => /^[A-Za-z][\w.~-]*$/.test(s) && !/^v\d/.test(s) && !/^[xX](?:\.(?:[xX*]|\d+))*$/.test(s);

/**
 * A package.json as npm reads it, from its bytes, for the hook and `ennyn deps` alike: its text (UTF-8, a byte
 * order mark dropped: lockText), null when there is none, or why it cannot be read (`unread`, the reader's reason:
 * a link, a file past the limit; `notText`).
 * @param {Buffer | null} bytes @param {Reason} [unread] @returns {Pkg}
 */
export function pkgJson(bytes, unread) {
  if (unread) return { unread };
  if (bytes === null) return null;
  const text = lockText(bytes);
  return text === null ? { unread: { key: "notText" } } : text;
}

/**
 * Every dependency spec npm may fetch from that is no registry spec (specSource), wherever npm reads one: each
 * lock entry's dependencies, optional and peer dependencies; the root's package.json (`root`), with its overrides
 * at any depth, else, with none, the lock's root entry; and the package.json of each folder the lock names outside
 * node_modules (a workspace, a link's target), which npm reads from disk (`folders`), else the lock's entry for
 * it. The gate does not decide whether npm keeps the entry a spec resolves to (arborist's dep-valid.js): each such
 * spec is judged by its own source, as an entry keyed at the place it names with `spec` (`from`: what asks, `dir`:
 * the folder its paths are read from). A package.json given that cannot be read is `pkgUnread`, never no
 * dependencies.
 * @param {Record<string, any>} packages lock keys, or a version 1 tree as lockEntries builds it
 * @param {Pkg} root @param {(key: string) => Pkg} folders
 * A registry spec that is a tag, over an entry resolved from no URL, is such an entry too (`spec.tag`: what the lock
 * holds there), which judgeEntry refuses: npm fetches the tag from the registry.
 * @returns {{ specs: LockEntry[], pkgUnread: { folder: string, reason: Reason }[] }}
 * @typedef {string | null | undefined | { unread: Reason }} Pkg a package.json as read (pkgJson): text, none (null), not read (undefined), or why it could not be
 */
function specsOf(packages, root, folders) {
  const isObj = (/** @type {any} */ x) => x !== null && typeof x === "object" && !Array.isArray(x);
  const has = (/** @type {string} */ k) => k !== "" && Object.hasOwn(packages, k) && isObj(packages[k]);
  const parentOf = (/** @type {string} */ key) => {
    const at = key.lastIndexOf("/node_modules/");
    return at !== -1 ? key.slice(0, at) : key.startsWith("node_modules/") ? "" : null;
  };
  const outside = (/** @type {string} */ k) => /^(?:\.\.(?:\/|$)|\/)/.test(posix.normalize(k.replace(/\\/g, "/")));
  /** The place a name resolves to from a folder, as node resolution walks; where none, the top's. */
  const placeOf = (/** @type {string} */ from, /** @type {string} */ name) => {
    for (let at = from; ; ) {
      const k = at === "" ? `node_modules/${name}` : `${at}/node_modules/${name}`;
      if (has(k)) return k;
      if (at === "") return k;
      at = parentOf(at) ?? "";
    }
  };
  /** @type {Map<string, LockEntry>} */
  const out = new Map();
  /** @type {{ folder: string, reason: Reason }[]} */
  const pkgUnread = [];
  /** @type {Set<string>} */
  const overridden = new Set();
  /** @param {string} from @param {string} dir @param {string} name @param {unknown} spec */
  const add = (from, dir, name, spec) => {
    if (typeof spec !== "string") return;
    const source = specSource(spec);
    const key = placeOf(dir, name);
    const by = from === "" ? "package.json" : from;
    if (source !== null) {
      out.set(`${key}\0${by}\0${source}`, { key, name, version: "", resolved: source, integrity: null, scripts: false, bundled: false, odd: null, spec: { from: by, dir, raw: spec.trim() } });
      return;
    }
    // A registry spec goes to the configured registry, and validateLockfile holds a version or range to the lock's
    // version. A tag holds only an entry resolved from a URL (dep-valid.js): over a link, a file, git or none npm
    // fetches the tag from the registry, whatever version it names, the alias's package too.
    const s = spec.trim();
    // An alias with no spec of its own is `*` (recorded: npm keeps a file entry under `npm:x`).
    const sub = /^npm:/i.test(s) ? (s.lastIndexOf("@") > 4 ? s.slice(s.lastIndexOf("@") + 1) : "*") : s;
    const held = has(key) ? packages[key].resolved : undefined;
    if (has(key) && specTag(sub) && !(typeof held === "string" && /^https?:\/\//i.test(held))) {
      out.set(`${key}\0${by}\0${s}`, { key, name, version: "", resolved: s, integrity: null, scripts: false, bundled: false, odd: null, spec: { from: by, dir, tag: typeof held === "string" && held ? held : "—" } });
    }
  };
  /** @param {string} from @param {Record<string, any>} pkg @param {string[]} fields */
  const edges = (from, pkg, fields) => {
    for (const field of fields) if (isObj(pkg[field])) for (const [name, spec] of Object.entries(pkg[field])) add(from, from, name, spec);
  };
  /** overrides: a key is a name, with a spec after its last `@`; a value a spec, or more overrides with "." for its own. */
  const overrides = (/** @type {any} */ o) => {
    if (!isObj(o)) return;
    for (const [k, v] of Object.entries(o)) {
      const at = k.lastIndexOf("@");
      const name = at > 0 ? k.slice(0, at) : k;
      if (isObj(v)) {
        if (k !== ".") overrides(v);
        if (typeof v["."] === "string" && !v["."].startsWith("$")) add("", "", name, v["."]);
      } else if (k !== "." && !(typeof v === "string" && v.startsWith("$"))) add("", "", name, v);
      // An override replaces what it names, which the check does not model: its refusals say so.
      if (k !== ".") overridden.add(name);
    }
  };
  /** A package.json as npm reads it: the dependencies of `from`, or why it cannot be read. @param {string} from @param {Pkg} text @param {any} fallback */
  const top = (from, text, fallback) => {
    if (text !== null && typeof text === "object") return void pkgUnread.push({ folder: from, reason: text.unread });
    if (typeof text !== "string") {
      if (isObj(fallback)) edges(from, fallback, TOP_EDGE_FIELDS);
      return;
    }
    let pkg;
    try {
      pkg = JSON.parse(text.replace(/^\uFEFF/, ""));
    } catch {
      return void pkgUnread.push({ folder: from, reason: { key: "notJson" } });
    }
    if (!isObj(pkg)) return void pkgUnread.push({ folder: from, reason: { key: "notObject" } });
    edges(from, pkg, TOP_EDGE_FIELDS);
    if (from === "") overrides(pkg.overrides);
  };
  top("", root, packages[""]);
  for (const k of Object.keys(packages)) {
    // npm reads no folder outside the lock's own. A bundled entry's specs are read too: npm asks a git one for
    // its manifest, cloning it (recorded), though it installs the bundle from its parent's tarball.
    if (!has(k) || packages[k].link === true || outside(k)) continue;
    if (parentOf(k) === null) top(k, folders(k), packages[k]);
    else edges(k, packages[k], EDGE_FIELDS);
  }
  return { specs: [...out.values()].map((e) => (overridden.has(e.name) && e.spec ? { ...e, spec: { ...e.spec, overridden: true } } : e)), pkgUnread };
}

/**
 * The installed packages a lock file names, read as npm 10 reads it: `packages` whenever it is there, whatever
 * `lockfileVersion` says, every entry under a `node_modules/` path (a `\` read as `/`, as npm on Windows reads
 * it), a link (`link`) in `links` with the directory it points at; else the `dependencies` tree (npm 6, `v1`:
 * it records no install scripts), converted as npm converts it (v1Entry); neither is an empty lock (not by a test: no
 * record). `bundled`
 * as npm decides it (bundledIn). A lock that is not JSON (a merge left its conflict markers), not an object, or whose
 * `packages` is not an object (npm installs nothing from it) is `unread`.
 * `specs` and `pkgUnread` (specsOf): the dependency specs npm may fetch from that are no registry spec, from the
 * lock, the root's package.json (`pkg`, as the commit holds it) and each folder's (`folders`, by its lock key).
 * @param {string} text @param {{ pkg?: Pkg, folders?: (key: string) => Pkg }} [opts]
 * @returns {{ entries: LockEntry[], links: LockEntry[], specs: LockEntry[], pkgUnread: { folder: string, reason: Reason }[], v1?: boolean, unread?: undefined } | { unread: Reason, entries?: undefined, links?: undefined, specs?: undefined, pkgUnread?: undefined, v1?: undefined }}
 */
export function lockEntries(text, { pkg, folders = () => undefined } = {}) {
  /** @type {any} */
  let lock;
  try {
    lock = JSON.parse(text);
  } catch {
    return { unread: { key: "notJson" } };
  }
  if (!lock || typeof lock !== "object" || Array.isArray(lock)) return { unread: { key: "notObject" } };
  /** @type {LockEntry[]} */
  const entries = [];
  /** @type {LockEntry[]} */
  const links = [];
  const packages = lock.packages;
  if (packages) {
    if (typeof packages !== "object" || Array.isArray(packages)) return { unread: { key: "noPackages" } };
    // npm's own test: load-virtual.js reads the flags back when `!(originalLockfileVersion >= 2)`, the raw value.
    const bundled = bundledIn(packages, { reconstruct: !(lock.lockfileVersion >= 2) });
    // npm installs under an entry that carries its own npm-shrinkwrap.json what that file, in its tarball, names.
    const wrappers = Object.entries(packages).filter(([k, v]) => k && v && typeof v === "object" && v.hasShrinkwrap === true).map(([k]) => `${k.replace(/\\/g, "/")}/node_modules/`);
    for (const [raw, v] of Object.entries(packages)) {
      const key = raw.replace(/\\/g, "/");
      const at = key.lastIndexOf("node_modules/");
      if (at === -1 || !v || typeof v !== "object") continue;
      const e = entryOf(v, key, key.slice(at + "node_modules/".length));
      const under = wrappers.some((w) => key.startsWith(w)) ? { wrapped: /** @type {const} */ (true) } : {};
      (v.link ? links : entries).push(v.link ? e : { ...e, bundled: bundled(raw), ...under });
    }
    return { entries, links, ...specsOf(packages, pkg, folders) };
  }
  const deps = lock.dependencies;
  if (!deps || typeof deps !== "object" || Array.isArray(deps)) return { entries, links, ...specsOf({}, pkg, folders) };
  // npm 6's tree as npm converts it: `bundled` the flag, `requires` the edges; bundles read back as below version 2
  // (`test/deps.test.mjs` "deps bundles: npm's own bundled tree").
  /** @type {Record<string, any>} */
  const tree = {};
  const walk = (/** @type {any} */ level, /** @type {string} */ at, /** @type {number} */ depth) => {
    if (!level || typeof level !== "object" || Array.isArray(level) || depth > 200) return;
    for (const [name, v] of Object.entries(level)) {
      if (!v || typeof v !== "object") continue;
      const key = `${at}node_modules/${name}`;
      const { entry, link } = v1Entry(v, key, name);
      tree[key] = { inBundle: v.bundled === true, dependencies: v.requires, version: (entry ?? link)?.version, resolved: (entry ?? link)?.resolved, link: Boolean(link) };
      if (link) links.push(link);
      if (entry) entries.push(entry);
      walk(v.dependencies, `${key}/`, depth + 1);
    }
  };
  walk(deps, "", 0);
  const bundled = bundledIn(tree, { reconstruct: true });
  return { entries: entries.map((e) => ({ ...e, bundled: bundled(e.key), v1: /** @type {const} */ (true) })), links, ...specsOf(tree, pkg, folders), v1: true };
}

/** name@version, or the name alone for an entry with no version (a link, a version 1 source). @param {LockEntry} e */
const idOf = (e) => (e.version ? `${e.name}@${e.version}` : e.name);
/** @param {LockEntry} e */
const sealOf = (e) => `${idOf(e)} ${e.resolved ?? ""} ${e.integrity ?? ""} ${e.odd?.raw ?? ""} ${e.bundled ? "bundled" : ""} ${e.spec ? `spec ${e.key} ${e.spec.from}` : ""} ${e.shrinkwrap ? "shrinkwrap" : ""} ${e.wrapped ? "wrapped" : ""}`;
/** Sorted by name, then version: messages do not depend on the order answers arrived in. @param {LockEntry} a @param {LockEntry} b */
const byIdentity = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : a.version > b.version ? 1 : 0);

/**
 * The entries of `staged` that `head` does not hold: a name@version from the same `resolved` with the same
 * `integrity` (a hoisted package that moves is no new one; one whose `resolved` or `integrity` changed is), once each.
 * @param {LockEntry[]} staged @param {LockEntry[]} head
 */
export function newEntries(staged, head) {
  const had = new Set(head.map(sealOf));
  /** @type {Map<string, LockEntry>} */
  const out = new Map();
  for (const e of staged) if (!had.has(sealOf(e)) && !out.has(sealOf(e))) out.set(sealOf(e), e);
  return [...out.values()];
}

/** npm's tarball layout at the end of a path: the prefix, the package (a scope's slash written or encoded), the file. */
const LAYOUT = /^(.*?)\/((?:@[^/]+(?:\/|%2[fF]))?[^/]+)\/-\/([^/]+)\.tgz$/;

/** @param {string} s */
const decoded = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/**
 * The registry an entry was resolved from: a URL `registries` lists (an origin, or an origin and a path, as
 * Artifactory and Nexus serve one), when `resolved` is, right after that URL, npm's tarball of this very package
 * and version (`/<name>/-/<name without scope>-<version>.tgz`, a scope's slash written or encoded): `{ origin,
 * registry }`, the registry asked about it being that configured URL, never one the lock spells. The path is
 * compared as npm writes it, the scope's slash alone written or encoded (`%2f`, as a registry may serve it and npm
 * then writes it): another spelling of that tarball (`%2Etgz`, `%2D`, `.TGZ`, a trailing `/`) is no proof, whatever
 * the host serves there. Otherwise why it is not asked: `refuse` when npm's layout at the end of the path names
 * another package or version; any other place on a listed origin (another repository of a shared registry,
 * GitHub Packages' `/download/…`, another spelling) is `unproven`, which judgeEntry refuses unless `sources`
 * names that exact `resolved`.
 * @param {LockEntry} e @param {DepsRule} rule
 * @returns {{ origin: string, registry: string } | { reason: Reason, refuse?: boolean }}
 */
export function registryOf(e, rule) {
  if (!NAME.test(e.name)) return { reason: { key: "notName" } };
  if (!e.version) return { reason: { key: "noVersion" } };
  if (!e.resolved) return { reason: { key: e.bundled ? "bundled" : "noResolved" } };
  let url;
  try {
    url = new URL(e.resolved);
  } catch {
    return { reason: { key: "badUrl" } };
  }
  const listed = Object.keys(rule.registries).filter((k) => new URL(k).origin === url.origin);
  if (url.origin === "null" || !listed.length) return { reason: { key: "unlisted", vars: { from: url.origin === "null" ? shownSource(e.resolved.split(/[#?]/)[0]) : url.origin } } };
  const href = `${url.origin}${url.pathname}`;
  // The longest listed URL the tarball sits under.
  const registry = listed.filter((k) => href.startsWith(`${k}/`)).sort((a, b) => b.length - a.length)[0];
  const file = `${e.name.replace(/^@[^/]+\//, "")}-${e.version}`;
  const want = `${registry ? new URL(registry).pathname.replace(/\/$/, "") : ""}/${e.name}/-/${file}.tgz`;
  const mismatch = { reason: { key: "mismatch", vars: { path: `${url.pathname}${url.search}${url.hash}`, want } }, refuse: true };
  if (url.search || url.hash) return mismatch;
  const right = registry ? /^\/((?:@[^/]+(?:\/|%2[fF]))?[^/]+)\/-\/([^/]+)\.tgz$/.exec(href.slice(registry.length)) : null;
  if (right && right[1].replace(/^(@[^/%]+)%2[fF]/, "$1/") === e.name && right[2] === file) return { origin: url.origin, registry };
  const end = LAYOUT.exec(url.pathname);
  if (end && !(decoded(end[2]) === e.name && decoded(end[3]) === file)) return mismatch;
  return { reason: { key: "unproven", vars: { path: url.pathname } } };
}

/**
 * The `.npmrc` lines that decide which registry npm asks for a package with no `resolved`, over a user's and the
 * global `.npmrc` (npm 10.9.9, measured; the environment outranks them): a scoped package's own `@scope:registry`; else `registry` and an empty
 * `scope`, which a user's `scope` would otherwise route through its own `@scope:registry` (not by a test: no record).
 * @param {string} name @param {string} url a registry URL with no trailing slash
 */
const decidingLines = (name, url) => (name.startsWith("@") ? `${name.slice(0, name.indexOf("/"))}:registry=${url}/` : `registry=${url}/, scope=`);

/** npm's default registry: what it asks for an entry with no `resolved` when no config names another. */
export const DEFAULT_REGISTRY = "https://registry.npmjs.org";

/** The hosts whose repository URLs npm reads as git (hosted-git-info 8), `www.` aside. */
const GIT_HOSTS = new Set(["github.com", "bitbucket.org", "gitlab.com", "gist.github.com", "git.sr.ht"]);
/** A full commit id: 40 hex digits (SHA-1) or 64 (SHA-256), lower case, as npm compares one. */
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** A tarball's name, as npm-package-arg tells a file from a directory. */
const TARBALL = /\.(?:tgz|tar\.gz|tar)$/i;
/** @param {URL} u */
const hostOf = (u) => u.hostname.toLowerCase().replace(/^www\./, "");

/**
 * A path npm reads from the lock's directory, as a repository path ("" the top), or null when it leaves the
 * repository (a root, `~`, `..` past the top) or holds a `\` or a `:` (npm on Windows reads them as a separator
 * and a drive). npm escapes `%`, `#` and `?` before it resolves a path: they are letters of a name.
 * @param {string} path @param {string} lockDir the lock file's directory, "" at the top
 */
export function pathFromLock(path, lockDir) {
  if (/[\\:]/.test(path) || /^[/~]/.test(path)) return null;
  const parts = lockDir ? lockDir.split("/") : [];
  for (const seg of path.split("/")) {
    if (seg === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else if (seg !== "." && seg !== "") parts.push(seg);
  }
  return parts.join("/");
}

/** Whether pathFromLock reads a path inside the repository. @param {string} path @param {string} lockDir */
export const pathInside = (path, lockDir) => pathFromLock(path, lockDir) !== null;

/**
 * Why pathFromLock refused a path: true when it leaves the repository however its `\` and `:` are read (outside
 * everywhere), false when only a `\` or a `:` keeps it from being read one way (notPortable).
 * @param {string} path @param {string} lockDir
 */
const leaves = (path, lockDir) => pathFromLock(path.replace(/[\\:]/g, "_"), lockDir) === null;

/**
 * A `resolved` npm would read as git, loosely: a git protocol, a hosted shortcut or repository URL, ssh,
 * scp-like `user@host:path`, GitHub shorthand. It chooses the message only: whatever it says, an entry it is
 * asked about is refused. test/reference/npm.json holds npm's own reading of each spelling.
 * @param {string} s
 */
function gitLooking(s) {
  // scp-like `user@host.tld:path`: npm-package-arg's isGit, which it asks before it reads a `name@` but after
  // its isURL; what isURL takes (`user:token@…`) is git when hosted-git-info knows the host.
  if (/^[^@]+@[^:.]+\.[^:]+:.+$/i.test(s) && (!/^(?:git[+])?[a-z]+:/i.test(s) || /^[^@]+@(?:www\.)?(?:github\.com|gitlab\.com|bitbucket\.org|gist\.github\.com|git\.sr\.ht):/i.test(s))) return true;
  // consistentResolve reads `name@spec` as the spec.
  const spec = s.replace(/^(?:@[^/@]+\/)?[^/@:]+@(?=[a-z][a-z0-9+.-]*:)/i, "");
  if (/^(?:git[+:]|ssh:|(?:github|gitlab|bitbucket|gist|sourcehut):)/i.test(spec)) return true;
  // npm-package-arg reads `~/` as a path in the home directory.
  if (spec.startsWith("~/")) return false;
  // `host.tld:path` with no user: npm reads it as a path when it holds a `/` or names a tarball; otherwise the
  // `name@` reify puts before it makes it scp-like.
  if (/^[^/@:]+\.[^/@:]+:[^/]*$/.test(spec) && !TARBALL.test(spec)) return true;
  if (/^[^/:@\s.][^/:@\s]*\/[^/:@\s]+(?:#.*)?$/.test(spec)) return true;
  // A repository URL on a hosted domain (user and project, a gist's id), in any spelling.
  const hosted = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/@]*@)?(?:www\.)?(?:github\.com|gitlab\.com|bitbucket\.org|gist\.github\.com|git\.sr\.ht)(?:[:/](.*))?$/i.exec(spec);
  return Boolean(hosted && (hosted[1] ?? "").split(/[?#]/)[0].split("/").filter(Boolean).length <= 2);
}

/** An http or https URL written as a URL reads it, case aside (no tab, space, default port or other spelling npm reads otherwise). @param {string} s */
function canonicalUrl(s) {
  if (!/^https?:\/\//i.test(s)) return null;
  try {
    const u = new URL(s);
    return u.href.toLowerCase() === s.toLowerCase() ? u : null;
  } catch {
    return null;
  }
}

/**
 * The form of a `sources` entry, when it has one reading only: `git`, a URL npm writes for git
 * (`git+ssh://` or `git+https://`) pinned to a full commit; `tarball`, an http or https URL as a URL writes it,
 * with no fragment, on no host whose URLs npm reads as git; `path`, `file:` and a path, or a path that starts
 * with `./`, `../` or `/`, with no `:` or `\` in it. Any other entry is not honored.
 * @param {string} s @returns {"git" | "tarball" | "path" | null}
 */
export function sourceForm(s) {
  if (/^git\+(?:ssh|https):\/\/[^\s#\\]+#[0-9a-f]+$/.test(s)) return COMMIT.test(s.slice(s.indexOf("#") + 1)) ? "git" : null;
  if (/^https?:\/\//.test(s)) {
    try {
      const u = new URL(s);
      return u.href === s && !u.hash && !GIT_HOSTS.has(hostOf(u)) ? "tarball" : null;
    } catch {
      return null;
    }
  }
  const p = s.startsWith("file:") ? s.slice(5) : /^\.{0,2}\//.test(s) ? s : null;
  return p !== null && p !== "" && !/[\\:]/.test(p) ? "path" : null;
}

/**
 * A source as shown: no credential in it is printed. A URL's user and password (up to its last `@`), its query
 * values, and the user of a source written without a scheme (`token@host:path`) are cut; ssh's conventional user
 * `git` is none.
 * @param {string} s
 */
export const shownSource = (s) =>
  s
    .replace(/^([a-z][a-z0-9+.-]*:\/\/)(?!git@[^@/]*(?:[/?#]|$))[^/?#]*@/i, "$1…@")
    .replace(/^(?![a-z][a-z0-9+.-]*:\/\/)(?!git@[^@/]*:)[^/]*@(?=[^/@:]+\.[^/@:]*[:/])/i, "…@")
    .replace(/([?&][^=&#]*=)[^&#]*/g, "$1…");

/**
 * Where npm asks a registry for an entry with no `resolved`, as npm-registry-fetch's pickRegistry picks it from
 * the `.npmrc` beside the lock (as the commit holds it; npm reads a key as written, the last line of it wins): the
 * package's own `@scope:registry`, else that of the project's `scope` (which takes every other package, an
 * unscoped one too), else `registry`; an empty value is none. Read once for every entry. The project's config
 * decides only what it sets: where it leaves the package's `@scope:registry`, the `scope` line or the scope's
 * registry unset, a user's or the global `.npmrc` may set it, and npm 10.9.9 then asks that one (measured: a project
 * line, an empty one too, overrides both; `npm_config_*` in the environment outranks the project's, and is not
 * read either), which the check does not read (`user`: judgeEntry refuses an entry it
 * would prove, `noResolvedUser`, naming the lines that decide it); with no `.npmrc` naming a registry, what npm asks
 * is not told (`noResolvedNone`) (not by a test: no record). A value npm's ini reads as no plain text (`true`,
 * `false`, `null`, a `key[]` list)
 * is refused (`noResolvedPlain`), as is one from the environment.
 * @param {{ staged: Buffer | null, unread?: string } | undefined} npmrc
 * @returns {(name: string) => { url: string, user?: string } | { reason: Reason }} `user`: the key the project
 *   leaves to a user's config on the way to `url`
 */
export function registryResolver(npmrc) {
  /** @type {Reason | null} */
  let failed = null;
  /** @type {Map<string, { value: string, list: boolean }>} */
  const set = new Map();
  if (!npmrc || (!npmrc.staged && !npmrc.unread)) failed = { key: "noResolvedNone" };
  else {
    const text = npmrc.staged ? lockText(npmrc.staged) : null;
    if (text === null) failed = { key: "noResolvedUnread" };
    else
      for (const x of npmrcEntries(text)) {
        if (!x.top) continue;
        if (x.key.includes("${")) failed = { key: "noResolvedEnv" };
        else if (x.key === "registry" || x.key === "scope" || x.key.endsWith(":registry")) set.set(x.key, x);
      }
  }
  /**
   * A value as npm reads it: null when unset, a reason when it is no plain text or comes from the environment.
   * @param {string} key @returns {string | null | { reason: Reason }}
   */
  const plain = (key) => {
    const x = set.get(key);
    if (!x) return null;
    if (x.list || ["true", "false", "null"].includes(x.value)) return { reason: { key: "noResolvedPlain", vars: { what: key } } };
    if (x.value.includes("${")) return { reason: { key: "noResolvedEnv" } };
    return x.value;
  };
  /** @param {string} value @returns {{ url: string } | { reason: Reason }} */
  const urlOf = (value) => {
    try {
      const url = new URL(value);
      return { url: `${url.origin}${url.pathname.replace(/\/+$/, "")}${url.search}${url.hash}` };
    } catch {
      return { reason: { key: "noResolvedNotUrl" } };
    }
  };
  return (name) => {
    if (failed) return { reason: failed };
    /** The first key the project leaves unset that a user's config may set, on the way to the registry. */
    let user = "";
    /** @param {string} key */
    const step = (key) => {
      const v = plain(key);
      if (v === null && !user) user = key;
      return v;
    };
    // The package's own scope first, whatever the project's scope says; set empty it is none.
    if (name.startsWith("@")) {
      const own = step(`${name.slice(0, name.indexOf("/"))}:registry`);
      if (typeof own === "object" && own) return own;
      if (own) return urlOf(own);
    }
    const scope = step("scope");
    if (typeof scope === "object" && scope) return scope;
    if (scope) {
      const its = step(`${scope.replace(/^@?/, "@")}:registry`);
      if (typeof its === "object" && its) return its;
      if (its) return { ...urlOf(its), ...(user ? { user } : {}) };
    }
    const registry = plain("registry");
    if (typeof registry === "object" && registry) return registry;
    if (registry === null) return { reason: { key: "noResolvedNone" } };
    const url = urlOf(registry);
    return "url" in url && user ? { ...url, user } : url;
  };
}

/**
 * Whether a new entry's source is accepted. An entry passes only on a reading that has one meaning, whatever
 * else npm might make of it: (a) `listed`, a `resolved` that is, as a URL reads it, npm's tarball of this name
 * and version right after a registry `registries` lists (a version 1 entry's version taken from that tarball's
 * name); (b) `inside`, a link's directory or `file:` and a path inside the repository (the caller then asks the
 * index whether a commit holds it); (c) `sourced`, the exact `resolved` in `sources`, in a form with one reading
 * (sourceForm; a tarball still needs its integrity); (d) `listed`, no `resolved`, an exact version and a name
 * the registry serves, in a lock of version 2 or later, proven as the tarball of the registry the `.npmrc` beside
 * the lock names (`registry`) with no key on the way left to a user's config.
 * Everything else is refused, naming what was seen and what to do: a field of the wrong kind, a host or path no
 * list names, git, a registry spec, another package's tarball (`mismatch`), any other place or spelling on a
 * listed origin (`unproven`: `sources` naming the exact `resolved` is the opt-in), no `resolved` where the
 * `.npmrc` beside the lock names no registry or leaves one key on the way open (`noResolvedNone`,
 * `noResolvedUser`: the lines that decide it are printed) and no `resolved` in a version 1 lock, which npm fills in
 * from whatever registry it is set to (`noResolvedV1`). Said: an entry inside a dependency's tarball (`bundled`,
 * fetched by nobody) and an `.npmrc` beside the lock that could not be read; every key said and why: `test/deps.test.mjs`
 * "deps said".
 * @param {LockEntry} e @param {DepsRule} rule
 * @param {{ lockDir?: string, registry?: { url: string, user?: string } | { reason: Reason }, link?: boolean }} [opts]
 * @returns {{ listed: LockEntry } | { sourced: LockEntry, sealed: boolean } | { inside: string, tarball: boolean } | { refuse: "unlisted" | "git" | "mismatch", reason: Reason } | { said: Reason }}
 */
export function judgeEntry(e, rule, { lockDir = "", registry = { reason: { key: "noResolvedNone" } }, link = false } = {}) {
  const from = shownSource(e.resolved ?? "");
  // A spec npm may fetch from: its source judged as a resolved is, its paths read from the folder that asks.
  if (e.spec?.tag) return { refuse: "unlisted", reason: { key: "specTag", vars: { from: shownSource(e.resolved ?? ""), held: shownSource(e.spec.tag) } } };
  if (e.spec) {
    // `sources` may name a spec exactly as written (a hosted shortcut, an unpinned git spec): the project's word.
    if (e.spec.raw !== undefined && rule.sources.includes(e.spec.raw)) return { sourced: e, sealed: false };
    const j = judgeEntry({ ...e, spec: undefined }, rule, { lockDir: e.spec.dir ? (lockDir ? `${lockDir}/${e.spec.dir}` : e.spec.dir) : lockDir, registry });
    return "refuse" in j ? { ...j, reason: { key: "specSources", vars: { spec: shownSource(e.spec.raw ?? "") }, inner: j.reason } } : j;
  }
  if (e.odd) return { refuse: "unlisted", reason: e.odd.kind === "from" ? { key: "fromNoIntegrity" } : { key: "odd", vars: { field: e.odd.field, kind: e.odd.kind } } };
  // An entry under one that carries its own npm-shrinkwrap.json is judged as any other: npm fetches its resolved when
  // that tarball holds no such file, with npm 10.9.9 (not by a test: no record); the carrier itself is judgeLock's.
  if (e.bundled && !link) return { said: { key: "bundled" } };
  const form = e.resolved !== null && rule.sources.includes(e.resolved) ? sourceForm(e.resolved) : null;
  if (form) return { sourced: e, sealed: form === "tarball" || (form === "path" && !link && TARBALL.test(/** @type {string} */ (e.resolved))) };
  if (link) {
    // A link with no resolved points at nothing outside the project.
    if (e.resolved === null) return { inside: "", tarball: false };
    const at = pathFromLock(e.resolved, lockDir);
    return at === null ? { refuse: "unlisted", reason: { key: leaves(e.resolved, lockDir) ? "outside" : "notPortable", vars: { from } } } : { inside: at, tarball: false };
  }
  if (e.resolved === null) {
    if (!exactVersion(e.version)) return { refuse: "unlisted", reason: { key: "noResolvedVersion", vars: { version: shownSource(e.version) || "—" } } };
    if (!NAME.test(e.name)) return { refuse: "unlisted", reason: { key: "noResolvedName", vars: { name: shownSource(e.name) } } };
    // npm ci fills a version 1 entry's missing resolved in from whatever registry it is set to, and the lock records no install scripts.
    if (e.v1) return { refuse: "unlisted", reason: { key: "noResolvedV1" } };
    const file = lockDir ? `${lockDir}/.npmrc` : ".npmrc";
    if ("reason" in registry) {
      // A .npmrc that could not be read is unmeasured, never refused; one read that proves nothing is refused, with the lines to write.
      /** @type {Reason} */
      const reason = { ...registry.reason, vars: { ...registry.reason.vars, file } };
      if (reason.key === "noResolvedNone") reason.vars = { ...reason.vars, lines: decidingLines(e.name, Object.keys(rule.registries)[0] ?? DEFAULT_REGISTRY) };
      return registry.reason.key === "noResolvedUnread" ? { said: reason } : { refuse: "unlisted", reason };
    }
    // Proven only right after a registry the list names, as that URL (registryOf), never a prefix of one; a key on
    // the way that a user's config may set leaves it open: refused, with the lines that decide it.
    const proven = { ...e, resolved: `${registry.url}/${e.name}/-/${e.name.replace(/^@[^/]+\//, "")}-${e.version}.tgz` };
    if (!(Object.hasOwn(rule.registries, registry.url) && "origin" in registryOf(proven, rule))) return { refuse: "unlisted", reason: { key: "noResolvedUnlisted", vars: { from: shownSource(registry.url) } } };
    return registry.user ? { refuse: "unlisted", reason: { key: "noResolvedUser", vars: { what: registry.user, file, lines: decidingLines(e.name, registry.url) } } } : { listed: proven };
  }
  const url = canonicalUrl(e.resolved);
  if (url) {
    if (!Object.keys(rule.registries).some((k) => new URL(k).origin === url.origin)) {
      return gitLooking(e.resolved) ? { refuse: "git", reason: { key: COMMIT.test(url.hash.slice(1)) ? "git" : "gitMoving", vars: { from } } } : { refuse: "unlisted", reason: { key: "from", vars: { from: shownSource(url.origin) } } };
    }
    // A version 1 entry holds its version in the tarball's name, as npm reads it back (versionFromTgz).
    const tail = /\/-\/([^/]+)\.tgz$/.exec(url.pathname);
    const stem = `${e.name.replace(/^@[^/]+\//, "")}-`;
    const file = tail ? decoded(tail[1]) : "";
    const version = e.version || (file.startsWith(stem) ? file.slice(stem.length) : "");
    if (!exactVersion(version)) return { refuse: "unlisted", reason: { key: "noExactVersion", vars: { from } } };
    const where = registryOf({ ...e, version }, rule);
    if ("origin" in where) return { listed: { ...e, version } };
    if (where.refuse) return { refuse: "mismatch", reason: where.reason };
    // Another place or spelling on a registry the list names (another repository of the host, GitHub Packages'
    // /download/…, %2Etgz): what the host serves there is not known. The exact resolved in sources is the opt-in.
    return { refuse: "unlisted", reason: where.reason.key === "unproven" ? { key: "sourcesExact", inner: where.reason } : where.reason };
  }
  if (e.resolved.startsWith("file:")) {
    const at = pathFromLock(e.resolved.slice(5), lockDir);
    return at === null ? { refuse: "unlisted", reason: { key: leaves(e.resolved.slice(5), lockDir) ? "outside" : "notPortable", vars: { from } } } : { inside: at, tarball: TARBALL.test(e.resolved) };
  }
  if (gitLooking(e.resolved)) {
    const hash = e.resolved.indexOf("#");
    return { refuse: "git", reason: { key: hash !== -1 && COMMIT.test(e.resolved.slice(hash + 1)) ? "git" : "gitMoving", vars: { from } } };
  }
  return { refuse: "unlisted", reason: { key: "notSource", vars: { from } } };
}

/**
 * Each repository path as the index holds it, its symbolic links followed (at most 8): a link whose target stays
 * inside the repository is followed to what it names (`via` the first link), one that leaves it, or a chain past
 * 8 links, is `symlink`; `tracked`, `absent` or `submodule` where the walk ends.
 * @param {string[]} paths
 * @param {(paths: string[]) => Map<string, { kind: string, link?: string, target?: string | null, rest?: string }>} kinds
 * @returns {Map<string, { kind: string, via?: string }>}
 */
function followLinks(paths, kinds) {
  /** @type {Map<string, { kind: string, via?: string }>} */
  const out = new Map();
  /** @type {Map<string, string>} */
  const via = new Map();
  let pending = new Map(paths.map((p) => [p, p]));
  for (let hop = 0; pending.size; hop++) {
    const now = kinds([...new Set(pending.values())]);
    /** @type {Map<string, string>} */
    const next = new Map();
    for (const [path, at] of pending) {
      const k = now.get(at) ?? { kind: "absent" };
      if (k.kind !== "symlink") {
        out.set(path, { kind: k.kind, via: via.get(path) });
        continue;
      }
      const to = typeof k.target === "string" && k.link ? pathFromLock(k.target, dirOf(k.link)) : null;
      // Eight links followed, a ninth met: refused, as a link that leaves.
      if (to === null || hop === 8) out.set(path, { kind: "symlink" });
      else {
        if (!via.has(path)) via.set(path, /** @type {string} */ (k.link));
        next.set(path, [to, k.rest].filter(Boolean).join("/"));
      }
    }
    pending = next;
  }
  return out;
}

/**
 * A lock's new entries and links judged (judgeEntry), the registry for an entry with no resolved URL from
 * `registryFor` (asked only for such an entry), and a path inside the repository asked of the index (`kinds`):
 * it holds what the commit holds there only when the index tracks it and no symbolic link or submodule is on the
 * way; with no `kinds`, not asked. An index read that fails is said for a fault of the machine (machineFault) and
 * refuses every path inside otherwise. The hook and `ennyn deps` read one judgment.
 * @param {LockEntry[]} entries @param {LockEntry[]} links @param {DepsRule} rule
 * @param {{ lockDir: string, registryFor: (name: string) => { url: string, user?: string } | { reason: Reason }, kinds?: (paths: string[]) => Map<string, { kind: string, link?: string, target?: string | null, rest?: string }> }} opts
 */
export function judgeLock(entries, links, rule, { lockDir, registryFor, kinds }) {
  /** @type {Map<LockEntry, ReturnType<typeof judgeEntry>>} */
  const judged = new Map(entries.map((e) => [e, judgeEntry(e, rule, { lockDir, registry: e.resolved === null && !e.odd && !e.bundled ? registryFor(e.name) : undefined })]));
  for (const entry of links) judged.set(entry, judgeEntry(entry, rule, { lockDir, link: true }));
  /** @type {Record<"mismatch" | "unlisted" | "git", { entry: LockEntry, reason: Reason }[]>} */
  const refused = { mismatch: [], unlisted: [], git: [] };
  /** @type {LockEntry[]} */
  const listed = [];
  /** @type {LockEntry[]} */
  const sealed = [];
  /** @type {{ entry: LockEntry, reason: Reason, part: "all" | "age" | "adoption" }[]} */
  const unread = [];
  const insides = [...judged.values()].flatMap((j) => ("inside" in j && j.inside !== "" ? [j.inside] : []));
  /** @type {Map<string, { kind: string, via?: string }> | null} */
  let held = null;
  /** @type {Reason | null} */
  let heldUnread = null;
  /** The index read failed for a reason no fault of the machine explains: the commit's content may pick it (a NUL in a path, a name past the argument limit), so every path inside is refused (principle 7). */
  let picked = false;
  if (kinds && insides.length) {
    try {
      held = followLinks([...new Set(insides)], kinds);
    } catch (e) {
      heldUnread = { key: "indexUnread", vars: { error: String(/** @type {Error & { stderr?: unknown }} */ (e).stderr || /** @type {Error} */ (e).message).trim().split("\n")[0] } };
      picked = !machineFault(e);
    }
  }
  for (const [entry, j] of judged) {
    const from = shownSource(entry.resolved ?? "");
    // A spec proven by its source is no lock entry: nothing of it is asked of a registry or sealed by the lock.
    if ("listed" in j) {
      if (!entry.spec) listed.push(j.listed);
    } else if ("sourced" in j) {
      if (j.sealed && !entry.spec) sealed.push(entry);
    } else if ("refuse" in j) refused[j.refuse].push({ entry, reason: j.reason });
    else if ("said" in j) unread.push({ entry, reason: j.said, part: "all" });
    else if (j.inside !== "" && heldUnread && picked) refused.unlisted.push({ entry, reason: heldUnread });
    else if (j.inside !== "" && heldUnread) unread.push({ entry, reason: heldUnread, part: "all" });
    else {
      const at = j.inside === "" || !held ? { kind: "tracked" } : (held.get(j.inside) ?? { kind: "absent" });
      if (at.kind === "symlink" || at.kind === "submodule") refused.unlisted.push({ entry, reason: { key: at.kind === "symlink" ? "throughSymlink" : "throughSubmodule", vars: { from } } });
      else if (at.kind === "absent") refused.unlisted.push({ entry, reason: { key: "untracked", vars: { from } } });
      else if (at.via) unread.push({ entry, reason: { key: "symlinkInside", vars: { from, link: shownSource(at.via) } }, part: "all" });
      else if (j.tarball) unread.push({ entry, reason: { key: "inRepo" }, part: "all" });
    }
  }
  // A package flagged as carrying its own npm-shrinkwrap.json: npm installs what that file names under it, on any host.
  // Said only for a listed registry's package, where npm writes the flag from the registry's own metadata; refused
  // anywhere else: npm install 10.9.9 wrote no such flag for a file: tarball, a folder or a tarball URL, and npm ci
  // 10.9.9 fetched what a hand-flagged file: tarball's shrinkwrap named on another host (not by a test: cycle 67 lab).
  for (const [entry, j] of judged) {
    if (!entry.shrinkwrap || entry.spec) continue;
    const from = shownSource(entry.resolved ?? "");
    if ("listed" in j) unread.push({ entry, reason: { key: "shrinkwrap" }, part: "all" });
    else if ("sourced" in j) refused.unlisted.push({ entry, reason: { key: "shrinkwrapSourced", vars: { from } } });
    else if ("inside" in j && !refused.unlisted.some((x) => x.entry === entry)) refused.unlisted.push({ entry, reason: { key: "shrinkwrapInside", vars: { from } } });
  }
  return { judged, listed, sealed, refused, unread };
}

/** Whether an install script may run: the proven name, or the exact `resolved`, is in `allowScripts`. @param {LockEntry} e @param {DepsRule} rule */
const scriptsAllowed = (e, rule) => rule.allowScripts.includes(String(e.resolved)) || ("origin" in registryOf(e, rule) && rule.allowScripts.includes(e.name));

/** The digests of an integrity, in order: ssri accepts content that matches any one of the strongest algorithm's. @param {string | null} integrity */
const digests = (integrity) =>
  (integrity ?? "")
    .split(/\s+/)
    .filter((p) => /^[a-z0-9]+-/.test(p))
    .map((part) => ({ algo: part.slice(0, part.indexOf("-")), digest: part.slice(part.indexOf("-") + 1).replace(/\?.*$/, "") }));

/** An integrity with two digests of one algorithm: one of them may seal other bytes. @param {string | null} integrity */
const doubled = (integrity) => {
  const algos = digests(integrity).map((d) => d.algo);
  return algos.some((a, i) => algos.indexOf(a) !== i);
};

/** The name in a registry path: a scope's slash encoded, as the registry expects. @param {string} name */
const pathName = (name) => (name.startsWith("@") ? `@${encodeURIComponent(name.slice(1))}` : encodeURIComponent(name));

/**
 * Why a request ended without an answer.
 * @param {unknown} e @param {number} seconds @returns {Reason}
 */
function failure(e, seconds) {
  const err = /** @type {Error & { cause?: { code?: string, message?: string }, reason?: Reason }} */ (e);
  if (err?.name === "TimeoutError" || err?.name === "AbortError") return { key: "timeout", vars: { s: seconds } };
  if (err?.reason) return err.reason;
  return { key: "network", vars: { error: String(err?.cause?.code || err?.cause?.message || err?.message || e).split("\n")[0] } };
}

/** @param {Reason} reason */
const fail = (reason) => Object.assign(new Error(reason.key), { reason });

/**
 * GET or POST JSON, following no redirect (one could lead to a host no list names), reading the answer as it
 * arrives: at most ANSWER_LIMIT bytes of it (a compressed answer can unpack to any size), and at most HELD_LIMIT
 * bytes of all the answers `meter` counts at once.
 * @param {string} url @param {AbortSignal} signal @param {Meter} meter @param {unknown} [body]
 */
export async function fetchJson(url, signal, meter, body) {
  const res = await fetch(url, {
    signal,
    redirect: "error",
    method: body === undefined ? "GET" : "POST",
    headers: { accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!res.ok || !res.body) {
    // The body is not read: drop it, so the connection is let go.
    await res.body?.cancel().catch(() => {});
    throw fail(res.status === 404 ? { key: "notFound" } : { key: "http", vars: { status: res.status } });
  }
  const reader = res.body.getReader();
  /** @type {Uint8Array[]} */
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      meter.held += value.length;
      if (size > ANSWER_LIMIT || meter.held > HELD_LIMIT) {
        await reader.cancel().catch(() => {});
        throw fail(size > ANSWER_LIMIT ? { key: "tooLarge", vars: { mb: ANSWER_LIMIT / 1024 / 1024 } } : { key: "heldTooMuch", vars: { mb: HELD_LIMIT / 1024 / 1024 } });
      }
      chunks.push(value);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw fail({ key: "notJsonAnswer" });
    }
  } finally {
    meter.held -= size;
  }
}

/** A property of an answer only when it is the answer's own. @param {unknown} o @param {string} k */
const own = (o, k) => (o && typeof o === "object" && Object.hasOwn(o, k) ? /** @type {any} */ (o)[k] : undefined);

/**
 * Runs the jobs, at most `n` at a time.
 * @template T @param {(() => Promise<T>)[]} jobs @param {number} n
 */
async function pool(jobs, n) {
  /** @type {T[]} */
  const out = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, jobs.length) }, async () => {
      while (next < jobs.length) {
        const i = next++;
        out[i] = await jobs[i]();
      }
    }),
  );
  return out;
}

/** The time since publication in tenths of a day, floored, at least 0 (a publish time in the future counts as now). @param {number} now @param {number} published */
const tenthsOld = (now, published) => Math.max(0, Math.floor((now - published) / 8640000));

/**
 * What the registry says of new entries whose identity registryOf proved: `tampered` when a digest of its
 * integrity is not the registry's for that algorithm; `hiddenScripts` when the registry's manifest runs install
 * scripts (preinstall, install, postinstall, a binding.gyp) and the lock says none; `young` when published less
 * than `cooldownDays` ago (`tenths`: its age in tenths of a day, floored); `unadopted` when older, with less
 * than `minShare` of its package's downloads last week and fewer than `minWeekly` of its own; `unread` with why
 * and which `part` was not measured: `all` (no manifest: age, adoption, the registry's integrity and install
 * scripts), `age` (the manifest was read: age and adoption) or `adoption`. An entry `allow` names is asked only
 * for its integrity and scripts. One packument and one downloads answer a package; at most eight requests at a
 * time; all within `signal`. Every value of an answer is checked for its kind: a malformed answer is unread.
 * @param {LockEntry[]} entries
 * @param {DepsRule} rule
 * @param {{ now?: number, signal?: AbortSignal, meter?: Meter }} [opts]
 */
export async function registryVerdicts(entries, rule, { now = Date.now(), signal = AbortSignal.timeout(rule.timeout * 1000), meter = { held: 0 } } = {}) {
  /** @type {{ entry: LockEntry, tenths: number }[]} */
  const young = [];
  /** @type {{ entry: LockEntry, weekly: number, total: number }[]} */
  const unadopted = [];
  /** @type {{ entry: LockEntry }[]} */
  const tampered = [];
  /** @type {{ entry: LockEntry }[]} */
  const hiddenScripts = [];
  /** @type {{ entry: LockEntry, reason: Reason, part: "all" | "age" | "adoption" }[]} */
  const unread = [];
  /** @type {Map<string, { registry: string, name: string, entries: LockEntry[] }>} */
  const packages = new Map();
  for (const e of entries) {
    const where = registryOf(e, rule);
    if ("reason" in where) {
      unread.push({ entry: e, reason: where.reason, part: "all" });
      continue;
    }
    const k = `${where.registry} ${e.name}`;
    const p = packages.get(k) ?? { registry: where.registry, name: e.name, entries: [] };
    p.entries.push(e);
    packages.set(k, p);
  }
  await pool(
    [...packages.values()].map((p) => async () => {
      /** @type {unknown} */
      let doc;
      try {
        doc = await fetchJson(`${p.registry}/${pathName(p.name)}`, signal, meter);
      } catch (e) {
        for (const entry of p.entries) unread.push({ entry, reason: failure(e, rule.timeout), part: "all" });
        return;
      }
      const old = [];
      for (const entry of p.entries) {
        const manifest = own(own(doc, "versions"), entry.version);
        if (!manifest || typeof manifest !== "object") {
          unread.push({ entry, reason: { key: "noSuchVersion" }, part: "all" });
          continue;
        }
        const sealed = own(own(manifest, "dist"), "integrity");
        const theirs = digests(typeof sealed === "string" ? sealed : null);
        if (digests(entry.integrity).some((d) => theirs.some((x) => x.algo === d.algo) && !theirs.some((x) => x.algo === d.algo && x.digest === d.digest))) tampered.push({ entry });
        const scripts = own(manifest, "scripts");
        const runs = own(manifest, "hasInstallScript") === true || own(manifest, "gypfile") === true || ["preinstall", "install", "postinstall"].some((k) => typeof own(scripts, k) === "string");
        if (runs && !entry.scripts && !scriptsAllowed(entry, rule)) hiddenScripts.push({ entry });
        if (rule.allow.includes(idOf(entry))) continue;
        const time = own(own(doc, "time"), entry.version);
        const published = typeof time === "string" ? Date.parse(time) : NaN;
        if (!Number.isFinite(published)) unread.push({ entry, reason: { key: "noTime" }, part: "age" });
        else if (now - published < rule.cooldownDays * 86400e3) young.push({ entry, tenths: tenthsOld(now, published) });
        else old.push(entry);
      }
      if (!old.length) return;
      const api = rule.registries[p.registry];
      if (!api) {
        for (const entry of old) unread.push({ entry, reason: { key: "noDownloadsApi", vars: { registry: p.registry } }, part: "adoption" });
        return;
      }
      /** @type {unknown} */
      let counts;
      try {
        counts = own(await fetchJson(`${api}/versions/${pathName(p.name)}/last-week`, signal, meter), "downloads");
        if (!counts || typeof counts !== "object" || Array.isArray(counts)) throw fail({ key: "noDownloads" });
      } catch (e) {
        for (const entry of old) unread.push({ entry, reason: failure(e, rule.timeout), part: "adoption" });
        return;
      }
      const whole = (/** @type {unknown} */ n) => (typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : 0);
      const total = Object.values(/** @type {object} */ (counts)).reduce((a, n) => a + whole(n), 0);
      for (const entry of old) {
        const weekly = whole(own(counts, entry.version));
        const share = total ? weekly / total : 0;
        if (share < rule.minShare && weekly < rule.minWeekly) unadopted.push({ entry, weekly, total });
      }
    }),
    8,
  );
  return { young, unadopted, tampered, hiddenScripts, unread };
}

/** @param {string} val @param {boolean} [keyValue] a key's whole value, not a key or one element of a list */
function iniUnsafe(val, keyValue = false) {
  // npm's ini (5.0, npm 10): trimmed; quoted, unquoted and JSON-parsed; else cut at the first ; or # not escaped (not
  // by a test: no record).
  let v = (val || "").trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    if (v.charAt(0) === "'") v = v.slice(1, -1);
    try {
      v = JSON.parse(v);
    } catch {
      // as written
    }
    // A key's value `'[]'` parses to an empty list and npm then unsets the key, as `undefined` does; String would give "", a true.
    return keyValue && Array.isArray(v) && !v.length ? "undefined" : String(v);
  }
  let esc = false;
  let out = "";
  for (const c of v) {
    if (esc) {
      out += "\\;#".includes(c) ? c : `\\${c}`;
      esc = false;
    } else if (";#".includes(c)) break;
    else if (c === "\\") esc = true;
    else out += c;
  }
  if (esc) out += "\\";
  return out.trim();
}

/**
 * The settings of an `.npmrc`, read as npm's ini reads them: lines end at CR, LF or both; a line whose first
 * character past spaces is `;` or `#` is a comment; keys and values are unquoted and unescaped, and a `;` or `#`
 * ends an unquoted one; `key[]` is the key, a list (`list`); a key under a `[section]` is not one of npm's (`top` false).
 * @param {string} text
 * @returns {{ n: number, line: string, key: string, value: string, top: boolean, list: boolean }[]}
 */
export function npmrcEntries(text) {
  /** @type {{ n: number, line: string, key: string, value: string, top: boolean, list: boolean }[]} */
  const out = [];
  let section = false;
  text.split(/\r\n|\r|\n/).forEach((line, i) => {
    if (!line || /^\s*[;#]/.test(line) || /^\s*$/.test(line)) return;
    const m = /^\[([^\]]*)\]\s*$|^([^=]+)(=(.*))?$/.exec(line);
    if (!m) return;
    if (m[1] !== undefined) {
      section = true;
      return;
    }
    let key = iniUnsafe(m[2]);
    const list = key.length > 2 && key.endsWith("[]");
    if (list) key = key.slice(0, -2);
    // The line as shown: credentials in a URL are not printed.
    out.push({ n: i + 1, line: line.trim().replace(/(\/\/)[^/@\s]*@/g, "$1…@"), key, value: m[3] ? iniUnsafe(m[4], !list) : "true", top: !section, list });
  });
  return out;
}

/**
 * Whether npm reads a boolean's value as false: `false`, `null` and a number that is zero, once trimmed as npm's own
 * reader does first (white space a quote kept). Any other text is true to it, `no` and `off` and an empty value too.
 * Measured with npm ci, 10.9.9: `ignore-scripts=0` runs install scripts, `ignore-scripts=no` does not; `npm config get`
 * shows only the text (`test/deps.test.mjs` "deps: a boolean is read key by key as npm does").
 * @param {string} value
 */
function npmFalse(value) {
  const text = value.trim();
  return text === "false" || text === "null" || (text !== "" && Number(text) === 0);
}

/** npmFalse for a key npm defaults to false: `undefined` unsets a key, so it falls back to false too. `strict-ssl`, default true, is the one key here it does not fit. @param {string} value */
const npmOff = (value) => npmFalse(value) || value.trim() === "undefined";

/** Keys an `.npmrc` sets that let other bytes in, or run code, said when a commit adds them. @type {Record<string, (value: string) => string | null>} */
const SAID_KEYS = {
  "replace-registry-host": (v) => (["npmjs", "never"].includes(v) ? null : "replaceHost"),
  proxy: (v) => (v && v !== "false" && v !== "null" ? "proxy" : null),
  "https-proxy": (v) => (v && v !== "false" && v !== "null" ? "proxy" : null),
  "http-proxy": (v) => (v && v !== "false" && v !== "null" ? "proxy" : null),
  // A real handshake, 10.9.9: only `false` turned the check off (make-fetch-happen asks `!== false`); `0`, `null` and
  // every `${…}` tried left it on (`test/deps.test.mjs` "deps: a boolean is read key by key as npm does"). Those stay
  // said: a said line stops nothing, and the
  // next npm may read them otherwise.
  "strict-ssl": (v) => (v.includes("${") ? "fromEnv" : npmFalse(v) ? "tls" : null),
  ca: () => "tls",
  cafile: () => "tls",
  "script-shell": () => "runsCode",
  "node-options": () => "runsCode",
  git: () => "runsCode",
  shell: () => "runsCode",
  "ignore-scripts": (v) => (v.includes("${") ? "fromEnv" : npmOff(v) ? "scriptsOn" : null),
};

/** Keys that make npm read another config file, which the check does not read: a project has no use for them. */
const INDIRECT_KEYS = new Set(["userconfig", "globalconfig", "prefix"]);

/** Whether a registry value is, as npm parses it, one `registries` lists (its origin and path, a trailing slash aside). @param {string} value @param {string[]} listed */
function registryListed(value, listed) {
  try {
    const url = new URL(value);
    return url.origin !== "null" && !url.search && !url.hash && listed.includes(`${url.origin}${url.pathname.replace(/\/+$/, "")}`);
  } catch {
    return false;
  }
}

/**
 * The line of HEAD's `.npmrc` that keeps install scripts off, when the staged version no longer reads that way: npm runs
 * them by default, so a deleted file or a dropped line turns them on as `ignore-scripts=false` does, and neither leaves
 * a line for npmrcFindings to read. Nor does a commit that leaves npm on an older line, which is no new line to it (npm
 * reads the last). null otherwise, a line the commit adds being npmrcFindings' to say.
 * @param {string} before HEAD's text @param {string | null} text the staged text, null when the commit deletes the file
 */
export function scriptsGuardDropped(before, text) {
  const last = (/** @type {string} */ s) => npmrcEntries(s).filter((x) => x.top && x.key === "ignore-scripts").at(-1);
  const kept = last(before);
  if (!kept || npmOff(kept.value)) return null;
  const now = text === null ? undefined : last(text);
  return !now || (SAID_KEYS["ignore-scripts"](now.value) && npmrcEntries(before).some((x) => x.line === now.line)) ? kept : null;
}

/**
 * The lines of an `.npmrc` that change where npm fetches packages from, which config it reads, or what it runs.
 * `refuse` (`kind`): a `registry` or `<scope>:registry` (any spelling npm reads as one), or a `scope` whose
 * `<scope>:registry` in the file is such a line, whose URL, parsed as npm parses it, is not one `registries` lists (its origin and its path, a trailing slash aside: another path on a
 * listed origin is another registry, npmjs answers `/@x/<name>` with the scoped package); `userconfig`,
 * `globalconfig` and `prefix` (`indirect`: npm would read a file the check does not). `said`: a key or value read
 * from the environment (`${…}`), a registry value that is no URL, a `scope` whose registry the file leaves to a
 * user's config (`scopeUnset`), the keys in SAID_KEYS, and `cache` beside
 * `offline` or `prefer-offline` (a cache committed with the project would be what npm installs).
 * @param {string} text @param {DepsRule} rule
 */
export function npmrcFindings(text, rule) {
  /** @type {{ n: number, line: string, kind: "registry" | "indirect" }[]} */
  const refuse = [];
  /** @type {{ n: number, line: string, reason: Reason }[]} */
  const said = [];
  const entries = npmrcEntries(text).filter((x) => x.top);
  const listed = Object.keys(rule.registries);
  for (const { n, line, key: raw, value, list } of entries) {
    if (raw.includes("${")) {
      said.push({ n, line, reason: { key: "fromEnvKey" } });
      continue;
    }
    const key = raw.toLowerCase();
    if (INDIRECT_KEYS.has(key)) {
      refuse.push({ n, line, kind: "indirect" });
      continue;
    }
    // A `scope` sends every package with no scope of its own to that scope's registry: judged as that registry.
    // One npm's ini reads as no plain text names none (registryResolver refuses what it would decide).
    if (raw === "scope") {
      const scope = value.replace(/^@?/, "@");
      const its = entries.filter((x) => x.key === `${scope}:registry`).at(-1);
      if (value === "" || list || ["true", "false", "null"].includes(value) || its?.value === "") continue;
      if (value.includes("${")) said.push({ n, line, reason: { key: "fromEnv" } });
      else if (!its) said.push({ n, line, reason: { key: "scopeUnset", vars: { what: `${scope}:registry` } } });
      else if (!registryListed(its.value, listed)) refuse.push({ n, line, kind: "registry" });
      continue;
    }
    if (key === "registry" || key.endsWith(":registry")) {
      // An empty value is none to npm: it goes on to the scope's or the default registry.
      if (value === "") continue;
      if (value.includes("${")) {
        said.push({ n, line, reason: { key: "fromEnv" } });
        continue;
      }
      try {
        new URL(value);
      } catch {
        said.push({ n, line, reason: { key: "notUrl" } });
        continue;
      }
      if (!registryListed(value, listed)) refuse.push({ n, line, kind: "registry" });
      continue;
    }
    const why = Object.hasOwn(SAID_KEYS, key) ? SAID_KEYS[key](value) : null;
    if (why) said.push({ n, line, reason: { key: why } });
  }
  const offline = entries.some((x) => ["offline", "prefer-offline"].includes(x.key.toLowerCase()) && !npmOff(x.value));
  for (const x of entries) if (offline && x.key.toLowerCase() === "cache") said.push({ n: x.n, line: x.line, reason: { key: "offlineCache" } });
  return { refuse, said };
}

/** A threshold as a plain percent: no exponent, no noise of binary fractions (0.07 × 100 is 7.000000000000001). @param {number} share */
export const thresholdPercent = (share) => Number((share * 100).toPrecision(12)).toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 20 });

/**
 * weekly / total as a percent, floored, with as many decimals as the threshold needs (at least two), from the
 * counts themselves: a value under the threshold never prints as it.
 * @param {number} weekly @param {number} total @param {number} threshold
 */
function percent(weekly, total, threshold) {
  const d = Math.max(2, (thresholdPercent(threshold).split(".")[1] ?? "").length);
  if (!total) return `${(0).toFixed(d)}%`;
  const scaled = (BigInt(weekly) * 100n * 10n ** BigInt(d)) / BigInt(total);
  const digits = scaled.toString().padStart(d + 1, "0");
  return `${digits.slice(0, -d)}.${digits.slice(-d)}%`;
}

/** name@version as shown: a credential a name or version holds (a lock's spec) is cut. @param {LockEntry} e */
const shownId = (e) => (e.spec ? `${shownSource(e.name)} ← ${shownSource(e.spec.from)}` : e.version ? `${shownSource(e.name)}@${shownSource(e.version)}` : shownSource(e.name));

/** The first three of a list as "name@version (detail)", sorted, and how many more. */
function places(/** @type {{ entry: LockEntry }[]} */ list, /** @type {(x: any) => string} */ detail, /** @type {string} */ lang) {
  const sorted = [...list].sort((a, b) => byIdentity(a.entry, b.entry));
  const shown = sorted.slice(0, 3).map((x) => `${shownId(x.entry)}${detail(x) ? ` (${detail(x)})` : ""}`);
  return list.length > 3 ? [...shown, t("deps.more", { n: list.length - 3 }, lang)] : shown;
}

/** The message key for what was not measured. */
const UNREAD_KEYS = { all: "deps.unread", age: "deps.unreadAge", adoption: "deps.unreadAdoption" };

/**
 * The hook's errors and warnings for the lock files and `.npmrc` files a commit stages (`versions` from
 * stagedVersions; the caller passes only the `.npmrc` files npm reads), in path order: per file, one error per
 * rule its new entries (or new lines) break, the first three places; what was not checked is a warning, but a file
 * npm reads and the check cannot (not UTF-8 text, a symbolic link, past 16 MB) is an error when the commit brings
 * it (`brings`: its bytes, object or kind differ from HEAD's). A file the commit deletes is skipped. A HEAD version
 * that cannot be read is said, and every entry (or line) then counts as new. One time budget, and one answer meter,
 * for every request of the commit. Values from the files are shown as one line each (tShown). `beside(dir)` gives
 * the `.npmrc` beside a lock that `versions` does not hold, asked only for an entry with no resolved URL;
 * `kinds(paths)` says, for repository paths, what the index holds there (`tracked`, `absent`, `symlink`,
 * `submodule` on the way).
 * @param {Map<string, import("../core/git.mjs").StagedVersion>} versions
 * @param {DepsRule} rule
 * @param {string} lang
 * @param {{ now?: number, beside?: (dir: string) => { staged: Buffer | null, unread?: string } | undefined, kinds?: (paths: string[]) => Map<string, { kind: string, link?: string, target?: string | null, rest?: string }>, pkgRead?: (paths: string[]) => Map<string, { staged: Pkg, head: Pkg }> }} [opts]
 *   `pkgRead(paths)`: both sides of the package.json files the paths given do not hold, read with pkgJson in one go (the hook reads the index)
 * @returns {Promise<{ errors: string[], warnings: string[] }>}
 */
export async function depsMessages(versions, rule, lang, { now = Date.now(), beside, kinds, pkgRead } = {}) {
  /** @type {string[]} */
  const errors = [];
  /** @type {string[]} */
  const warnings = [];
  const signal = AbortSignal.timeout(rule.timeout * 1000);
  const meter = { held: 0 };
  const said = (/** @type {string} */ path, /** @type {Reason} */ reason) => warnings.push(tShown("deps.lockUnread", { path: [path], reason: reasonText(reason, lang) }, lang));
  // A file npm reads all the same and the check cannot (not UTF-8 text, a symbolic link, past 16 MB): refused when the
  // commit brings it, as ciMessages refuses a CI file; said when HEAD holds it as it is (principle 7). The others
  // (a submodule, a conflict not resolved, an object not on this machine, a read that failed) are said, as there.
  const unreadFile = (/** @type {string} */ path, /** @type {import("../core/git.mjs").StagedVersion} */ v, /** @type {string} */ key) => {
    if ((key === "notText" || key === "symlink" || key === "large") && brings(v)) errors.push(tShown("deps.unreadNew", { path: [path], reason: reasonText({ key }, lang) }, lang));
    else said(path, { key });
  };
  // The .npmrc npm reads beside each lock, as the commit holds it (`.npmrc` itself before another case of it):
  // it names the registry npm asks for an entry with no resolved URL.
  /** @type {Map<string, import("../core/git.mjs").StagedVersion>} */
  const npmrcBeside = new Map();
  const rcs = [...versions].filter(([p]) => npmrcPath(p));
  const exact = (/** @type {string} */ p) => p === ".npmrc" || p.endsWith("/.npmrc");
  for (const [path, v] of [...rcs.filter(([p]) => !exact(p)), ...rcs.filter(([p]) => exact(p))]) npmrcBeside.set(dirOf(path), v);
  // One reading of it per directory, asked for only when an entry has no resolved URL (`beside` gives one the
  // commit does not stage).
  /** @type {Map<string, ReturnType<typeof registryResolver>>} */
  const resolvers = new Map();
  const resolverFor = (/** @type {string} */ dir) => {
    let r = resolvers.get(dir);
    if (!r) resolvers.set(dir, (r = registryResolver(npmrcBeside.has(dir) ? npmrcBeside.get(dir) : beside?.(dir))));
    return r;
  };
  /** @type {Map<string, { staged: Pkg, head: Pkg }>} */
  let read = new Map();
  /** The package.json of a folder a lock names ("" its own), as one side of the commit holds it. @param {string} path @param {string} folder @param {"staged" | "head"} side @returns {Pkg} */
  const pkgAt = (path, folder, side) => {
    const at = pkgPathOf(path, folder);
    const v = versions.get(at);
    if (!v) return read.get(at)?.[side];
    const why = side === "staged" ? v.unread : v.headUnread;
    return pkgJson(v[side], why ? { key: why } : undefined);
  };
  const pkgs = (/** @type {string} */ path, /** @type {"staged" | "head"} */ side) => ({ pkg: pkgAt(path, "", side), folders: (/** @type {string} */ k) => pkgAt(path, k, side) });
  for (const [path, v] of [...versions].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    // A package.json is read beside its lock, for the root's dependencies.
    if (pkgJsonPath(path)) continue;
    if (v.unread) {
      unreadFile(path, v, v.unread);
      continue;
    }
    if (npmrcPath(path) && v.head && !v.headUnread) {
      const dropped = scriptsGuardDropped(lockText(v.head) ?? "", v.staged ? lockText(v.staged) : null);
      if (dropped) warnings.push(tShown("deps.npmrcSaid", { path: [path], where: [`${dropped.n}: ${dropped.line}`], why: reasonText({ key: "scriptsDropped" }, lang) }, lang));
    }
    if (!v.staged) continue;
    const text = lockText(v.staged);
    if (text === null) {
      unreadFile(path, v, "notText");
      continue;
    }
    const before = v.head ? lockText(v.head) : null;
    /** HEAD has a version that cannot be read: said, and everything staged counts as new. @type {Reason | null} */
    let lost = v.headUnread ? { key: v.headUnread } : v.head && before === null ? { key: "notText" } : null;
    if (npmrcPath(path)) {
      if (lost) warnings.push(tShown("deps.baselineUnread", { path: [path], reason: reasonText(lost, lang) }, lang));
      const had = before === null ? { refuse: [], said: [] } : npmrcFindings(before, rule);
      const current = npmrcFindings(text, rule);
      const fresh = (/** @type {{ line: string }[]} */ list, /** @type {{ line: string }[]} */ old) => list.filter((x) => !old.some((o) => o.line === x.line));
      const refuse = /** @type {{ n: number, line: string, kind: "registry" | "indirect" }[]} */ (fresh(current.refuse, had.refuse));
      for (const [kind, key] of [["registry", "deps.npmrc"], ["indirect", "deps.npmrcIndirect"]]) {
        const lines = refuse.filter((r) => r.kind === kind);
        if (lines.length) errors.push(tShown(key, { path: [path], where: lines.slice(0, 3).map((r) => `${r.n}: ${r.line}`) }, lang));
      }
      for (const s of /** @type {{ n: number, line: string, reason: Reason }[]} */ (fresh(current.said, had.said))) warnings.push(tShown("deps.npmrcSaid", { path: [path], where: [`${s.n}: ${s.line}`], why: reasonText(s.reason, lang) }, lang));
      continue;
    }
    // The folders' package.json files both sides name, read in one go.
    const want = [...new Set([...folderKeys(text), ...(before === null ? [] : folderKeys(before))].map((k) => pkgPathOf(path, k)))].filter((p) => !versions.has(p));
    read = want.length && pkgRead ? pkgRead(want) : new Map();
    const staged = lockEntries(text, pkgs(path, "staged"));
    if (staged.unread !== undefined) {
      said(path, staged.unread);
      continue;
    }
    if (staged.v1) warnings.push(tShown("deps.v1", { path: [path] }, lang));
    const headLock = before === null ? null : lockEntries(before, pkgs(path, "head"));
    if (!lost && headLock?.unread) lost = headLock.unread;
    if (lost) warnings.push(tShown("deps.baselineUnread", { path: [path], reason: reasonText(lost, lang) }, lang));
    const fresh = newEntries(staged.entries, lost ? [] : (headLock?.entries ?? []));
    // The places npm fetches anew from a dependency's own spec, new against HEAD's lock and package.json.
    const specs = newEntries(staged.specs, lost ? [] : (headLock?.specs ?? []));
    // A package.json npm reads for the specs it fetches that cannot be read: refused when it turns so, said after.
    const pkgLine = (/** @type {{ folder: string, reason: Reason }} */ u) => `${pkgPathOf(path, u.folder)} (${reasonText(u.reason, lang)})`;
    const known = new Set((headLock?.pkgUnread ?? []).map(pkgLine));
    const unreadNew = staged.pkgUnread.filter((u) => !known.has(pkgLine(u)));
    if (unreadNew.length) errors.push(tShown("deps.pkgUnread", { path: [path], where: unreadNew.map(pkgLine) }, lang));
    const unreadOld = staged.pkgUnread.filter((u) => known.has(pkgLine(u)));
    if (unreadOld.length) warnings.push(tShown("deps.pkgUnreadStill", { path: [path], where: unreadOld.map(pkgLine) }, lang));
    // From the lock alone, online or not: where npm fetches each new entry from, judged before its name.
    const lockDir = dirOf(path);
    const links = newEntries(staged.links, lost ? [] : (headLock?.links ?? []));
    const { judged, listed, sealed, refused, unread: saidHere } = judgeLock([...fresh, ...specs], links, rule, { lockDir, registryFor: (name) => resolverFor(lockDir)(name), kinds });
    /** @type {{ entry: LockEntry, reason: Reason, part: "all" | "age" | "adoption" }[]} */
    let unread = [...saidHere];
    const proven = (/** @type {LockEntry} */ e) => {
      const j = judged.get(e);
      return j && "listed" in j ? j.listed : e;
    };
    const scripts = fresh.filter((e) => e.scripts && !scriptsAllowed(proven(e), rule));
    if (scripts.length) errors.push(tShown("deps.scripts", { path: [path], n: scripts.length, where: places(scripts.map((entry) => ({ entry })), () => "", lang) }, lang));
    for (const [kind, key] of /** @type {const} */ ([["mismatch", "deps.mismatch"], ["unlisted", "deps.unlisted"], ["git", "deps.git"]])) {
      const list = refused[kind];
      if (list.length) errors.push(tShown(key, { path: [path], n: list.length, where: places(list, (m) => reasonText(m.reason, lang), lang) }, lang));
    }
    const overridden = [...refused.unlisted, ...refused.git].filter((x) => x.entry.spec?.overridden);
    if (overridden.length) errors.push(tShown("deps.overrideNotLifted", { path: [path], where: [...new Set(overridden.map((x) => shownId(x.entry)))].slice(0, 3) }, lang));
    const unsealed = [...listed, ...sealed].filter((e) => !digests(e.integrity).length);
    if (unsealed.length) errors.push(tShown("deps.integrity", { path: [path], n: unsealed.length, where: places(unsealed.map((entry) => ({ entry })), () => "", lang) }, lang));
    const twice = [...listed, ...sealed].filter((e) => doubled(e.integrity));
    if (twice.length) errors.push(tShown("deps.integrityDouble", { path: [path], n: twice.length, where: places(twice.map((entry) => ({ entry })), () => "", lang) }, lang));
    const weak = listed.filter((e) => digests(e.integrity).length && !digests(e.integrity).some((d) => d.algo === "sha512"));
    if (weak.length) warnings.push(tShown("deps.integrityWeak", { path: [path], n: weak.length, where: places(weak.map((entry) => ({ entry })), () => "", lang) }, lang));
    const asked = listed.filter((e) => digests(e.integrity).length && !doubled(e.integrity));
    // The mode, with no count: which entries reach this line depends on reads that may fail, and each of those says so.
    if (asked.length && !rule.online) warnings.push(tShown("deps.offline", { path: [path] }, lang));
    else if (asked.length) {
      const r = await registryVerdicts(asked, rule, { now, signal, meter });
      if (r.tampered.length) errors.push(tShown("deps.tampered", { path: [path], n: r.tampered.length, where: places(r.tampered, () => "", lang) }, lang));
      if (r.hiddenScripts.length) errors.push(tShown("deps.hiddenScripts", { path: [path], n: r.hiddenScripts.length, where: places(r.hiddenScripts, () => "", lang) }, lang));
      // Floored: a version 6.96 days old shows 6.9, under the 7 it is younger than.
      if (r.young.length) errors.push(tShown("deps.young", { path: [path], n: r.young.length, days: rule.cooldownDays, where: places(r.young, (y) => t("deps.daysOld", { n: `${Math.floor(y.tenths / 10)}.${y.tenths % 10}` }, lang), lang) }, lang));
      if (r.unadopted.length) errors.push(tShown("deps.unadopted", { path: [path], n: r.unadopted.length, share: `${thresholdPercent(rule.minShare)}%`, weekly: rule.minWeekly, where: places(r.unadopted, (u) => `${percent(u.weekly, u.total, rule.minShare)}; ${u.weekly}`, lang) }, lang));
      unread = [...unread, ...r.unread];
    }
    /** @type {Map<string, { entry: LockEntry }[]>} */
    const groups = new Map();
    for (const u of unread) {
      const k = `${u.part}\0${reasonText(u.reason, lang)}`;
      groups.set(k, [...(groups.get(k) ?? []), u]);
    }
    for (const [k, list] of [...groups].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const [part, reason] = /** @type {["all" | "age" | "adoption", string]} */ (k.split("\0"));
      warnings.push(tShown(UNREAD_KEYS[part], { path: [path], n: list.length, reason, where: places(list, () => "", lang) }, lang));
    }
  }
  return { errors, warnings };
}

/**
 * Known advisories of the given entries, from OSV (`advisories`: its API origin): one querybatch call per
 * 1,000 name@versions, then each advisory's own record (a withdrawn one is dropped). What leaves the machine is
 * the name and version of entries from the public registries `advisoryRegistries` names whose `resolved` proves
 * them; a project's private registry, even one `registries` lists, is never named to OSV. A bundled entry is
 * not asked about: the lock cannot prove which version its parent's tarball holds, so it is said. Each advisory
 * names every entry that holds the version.
 * @param {(LockEntry & { path?: string })[]} entries
 * @param {DepsRule} rule
 * @returns {Promise<{ advisories: Advisory[], unread: { entry: (LockEntry & { path?: string }) | null, reason: Reason }[] }>}
 * @typedef {{ id: string, summary: string, severity: string, aliases: string[], entries: (LockEntry & { path?: string })[], unread?: Reason }} Advisory
 *   `unread`: why the advisory's own record could not be read (its id still counts)
 */
export async function advisoriesOf(entries, rule) {
  /** @type {{ entry: (LockEntry & { path?: string }) | null, reason: Reason }[]} */
  const unread = [];
  if (!entries.length) return { advisories: [], unread };
  if (!rule.advisories) return { advisories: [], unread: [{ entry: null, reason: { key: "advisoriesOff" } }] };
  const signal = AbortSignal.timeout(rule.timeout * 1000);
  const meter = { held: 0 };
  /** @type {Map<string, (LockEntry & { path?: string })[]>} */
  const asked = new Map();
  for (const e of entries) {
    const where = e.bundled ? { reason: { key: "bundledUnproven" } } : registryOf(e, rule);
    if ("reason" in where) unread.push({ entry: e, reason: where.reason });
    else if (!rule.advisoryRegistries.includes(where.registry)) unread.push({ entry: e, reason: { key: "private", vars: { registry: where.registry } } });
    else asked.set(idOf(e), [...(asked.get(idOf(e)) ?? []), e]);
  }
  const list = [...asked.keys()];
  /** @type {Map<string, (LockEntry & { path?: string })[]>} */
  const byId = new Map();
  for (let at = 0; at < list.length; at += 1000) {
    const batch = list.slice(at, at + 1000).map((id) => /** @type {LockEntry[]} */ (asked.get(id)));
    /** @type {unknown} */
    let res;
    try {
      res = await fetchJson(`${rule.advisories}/v1/querybatch`, signal, meter, { queries: batch.map(([e]) => ({ package: { name: e.name, ecosystem: "npm" }, version: e.version })) });
      const results = own(res, "results");
      if (!Array.isArray(results) || results.length !== batch.length) throw fail({ key: "countMismatch" });
    } catch (e) {
      for (const holders of batch) for (const entry of holders) unread.push({ entry, reason: failure(e, rule.timeout) });
      continue;
    }
    const results = /** @type {unknown[]} */ (own(res, "results"));
    batch.forEach((holders, i) => {
      // More advisories than one page holds: the rest would need the token, and are not asked for.
      if (own(results[i], "next_page_token")) for (const entry of holders) unread.push({ entry, reason: { key: "paged" } });
      const vulns = own(results[i], "vulns");
      for (const v of Array.isArray(vulns) ? vulns : []) {
        const id = own(v, "id");
        if (typeof id === "string") byId.set(id, [...(byId.get(id) ?? []), ...holders]);
      }
    });
  }
  /** @type {Advisory[]} */
  const advisories = [];
  await pool(
    [...byId].map(([id, hit]) => async () => {
      /** @type {unknown} */
      let doc;
      try {
        doc = await fetchJson(`${rule.advisories}/v1/vulns/${encodeURIComponent(id)}`, signal, meter);
      } catch (e) {
        // Known by its id even without its record: an advisory, not an unread entry.
        advisories.push({ id, summary: "", severity: "", aliases: [], entries: hit, unread: failure(e, rule.timeout) });
        return;
      }
      if (own(doc, "withdrawn")) return;
      const level = own(own(doc, "database_specific"), "severity");
      const scores = own(doc, "severity");
      const score = Array.isArray(scores) ? own(scores[0], "score") : undefined;
      const summary = own(doc, "summary");
      const aliases = own(doc, "aliases");
      advisories.push({
        id,
        summary: typeof summary === "string" ? summary : "",
        severity: typeof level === "string" ? level : typeof score === "string" ? score : "",
        aliases: Array.isArray(aliases) ? aliases.filter((a) => typeof a === "string") : [],
        entries: hit,
      });
    }),
    8,
  );
  advisories.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { advisories, unread };
}
