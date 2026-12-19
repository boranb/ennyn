/**
 * `npm run test:short`: the suite an author runs during a task. Every test file runs but the slow ones SLOW names,
 * and a slow file comes back when the branch changed one of its listed paths, against the main branch, committed or
 * not. The whole suite (`npm test`) is not replaced: it runs once at a cycle's closing, before the push, slow files
 * included; a landing runs this and the slow files the task touches. A path list here decides how early a slow
 * file's failure is seen, never whether it runs. Its runs take the whole suite's concurrency limit and start through
 * npm test's own runner (test/run.mjs): a stop to this script reaches the run under it, and no later run starts, and
 * a run whose test files did not all run every test they queued fails.
 *
 * The lists are narrow on purpose. The import closure of scripts/ennyn.mjs is nearly the whole tree, and a list that
 * matches every code change would make this the whole suite. Each one names what its file guards. With guards left
 * out, its one test that needs no mutant (ACCOUNTING) still runs: seconds, against minutes for the rest.
 *
 * On the main branch itself what changed is read the same way against main's upstream (the merge base of HEAD with
 * it: what a push would send, and the base `ennyn test fast` records, checks/test-runs.mjs runBase), so a push of
 * text only runs what that text reaches. When what changed cannot be read (no repository, a tree that is not the
 * repository's top, no main branch, a git that fails or answers with nothing), on main with no upstream, an upstream
 * no ref holds, or nothing changed against it, or on no branch, it runs every test file and says why: a skipped gate
 * is never silent. The files left out are printed before the run and again after it, then one
 * line per run, and the last line says passed or failed.
 *
 * The reading trusts git's index and the name `main`: an edit an index flag or a filter hides, a change a reverted
 * landing leaves below the merge base, or a main known only by another spelling reads as no change, and what it
 * misses waits for landing.
 *
 * A branch that changes no code (CODE) narrows the short set further, by the read list (READS): each short-suite
 * file runs only when its recording read a file the branch changed, or saw a read it could not name. The list is
 * recorded by `--record`, which runs the short suite's files with test/reads.mjs preloaded, and it holds a hash of
 * every code file it was recorded on: any code change, or a list that is missing, unreadable or recorded on other
 * code, runs the short set as above and says why. A file that changes what a test reads only through code is code.
 * So does a branch that changed the list itself: only the list main holds, recorded at the closing, narrows.
 *
 * Guards, once back, runs only the guards of the gates the branch touched (touchedGates): a gate whose test changed,
 * a file its guards edit, or its entry in test/guards.mjs against the merge base's. A change tied to no gate (what
 * runs or reads every gate's guards, the file outside its entries, a text in another layout or not read at the base)
 * runs every gate's, and says why; one that brings guards back for no gate (a new test file, NOT_GATES) runs its
 * accounting test only. The choice reaches the guards file in GATES_VAR; npm test drops it, so the closing's whole
 * run runs every gate's guards.
 *
 * The file list is built here, from what the branch changed; test/short.test.mjs keeps it true.
 */

import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
// By namespace: Node before 22.15 has no registerHooks (not by a test: no record), and a named import of it fails this file's load.
import * as nodeModule from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { unsettled } from "../plugin/checks/test-runs.mjs";
import { readIfThere } from "../plugin/core/files.mjs";
import { git, gitBytes, gitMaybe } from "../plugin/core/git.mjs";
import { matchAny } from "../plugin/core/glob.mjs";
import { GATES, GATES_VAR } from "./guards.mjs";
import { runCounted, suiteConcurrency } from "./run.mjs";

const { registerHooks } = nodeModule;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MAIN = "main";
const GUARDS = "test/guards.test.mjs";
/** The guards file's test that needs no mutant: every repository reader listed, every test of a gate decided, each guard's `old` once. */
export const ACCOUNTING = "^guards: every test that reads this repository has guards";

/** The read list, from the top of the tree. */
export const READS = "test/reads.json";
/** Where the list is written: a list a branch records is one it changed, so it is never used there. */
const CLOSING = `it is recorded on ${MAIN} at the closing`;
/** A change to code changes what tests read, so the read list says nothing about it. @param {string} path */
export const isCode = (path) => /\.(?:mjs|cjs|js)$/.test(path) || /(?:^|\/)package\.json$/.test(path);

/** Loaded into every test file: a change there moves all of them. */
const EVERY_FILE = { paths: ["test/hermetic.mjs", "test/hostile.mjs"], why: "loaded into every test file" };
/** The guards file, where GATES is written. */
const GUARDS_LIST = "test/guards.mjs";
/** What runs and reads every gate's guards: a change to one is tied to no gate, and every gate's guards run. */
const EVERY_GATE = ["test/guards.test.mjs", "test/declarations.mjs", "plugin/metrics/mutation.mjs", ...EVERY_FILE.paths];

/**
 * The slow files, each with the paths that bring it back and why. Guards has more ways back than paths: see reasons.
 *
 * Hook: what installs it, what a commit runs through (core/git.mjs's staged reads, the CLI's commit-check and fold
 * target) and doctor, which says what the hook does. Each fails test/hook.test.mjs when edited.
 * Fault matrix: what every git call and file read goes through, the code that most often changed with the matrix,
 * and the lists it must hold a case for. Its test of a new read in any other module waits for landing.
 * @type {Record<string, { paths: string[], why: string }[]>}
 */
export const SLOW = {
  [GUARDS]: [EVERY_FILE, { paths: ["test/guards.mjs", GUARDS, "test/declarations.mjs", "plugin/metrics/mutation.mjs"], why: "the guards, and what runs and reads them" }],
  "test/hook.test.mjs": [
    EVERY_FILE,
    { paths: ["test/hook.test.mjs"], why: "the file itself" },
    { paths: ["plugin/setup/hook.mjs", "plugin/setup/doctor.mjs", "plugin/checks/commit-shape.mjs", "plugin/core/git.mjs", "plugin/scripts/ennyn.mjs", "scripts/ennyn.mjs"], why: "what installs the hook, what it runs and what reports on it" },
    { paths: ["plugin/adapters/claude-code/hooks/plugin-root.mjs"], why: "writes the record a hook installed from the plugin follows" },
  ],
  "test/fault-injection.test.mjs": [
    EVERY_FILE,
    { paths: ["test/fault-injection.test.mjs", "test/fault-fs.mjs"], why: "the matrix and its preload" },
    { paths: ["plugin/core/git.mjs", "plugin/core/files.mjs"], why: "every git call and file read goes through them" },
    { paths: ["plugin/core/config.mjs", "plugin/setup/doctor.mjs"], why: "the code that most often changed with the matrix" },
    { paths: ["plugin/scripts/ennyn.mjs", "plugin/hooks/hooks.json", "plugin/adapters/claude-code/hooks/*.mjs"], why: "every command and hook needs a case" },
  ],
};

/** Every test file, as the shell's `test/*.test.mjs` lists it. @param {string} root @returns {string[]} */
export function testFiles(root) {
  return readdirSync(join(root, "test"))
    .filter((f) => /^[^.].*\.test\.mjs$/s.test(f))
    .map((f) => `test/${f}`)
    .sort();
}

/**
 * What the branch changed against the main branch, and the main branch against its upstream: the tree and the index
 * against their merge base, and untracked files by the repository's own .gitignore files (a machine's ignore or
 * .git/info/exclude can hide anything). `against` names what the base was read against; `unread` says why there is
 * no answer.
 * @param {string} cwd @param {NodeJS.ProcessEnv} [env]
 * @returns {{ paths: string[], added: string[], base: string, against: string, branch: string } | { unread: string }}
 */
export function whatChanged(cwd, env = process.env) {
  try {
    // The lists name paths from the top of this tree, and git names them from the top of the repository.
    const top = git(["rev-parse", "--show-toplevel"], { cwd, env });
    if (!top || realpathSync(top) !== realpathSync(cwd)) return { unread: `the repository's top is ${JSON.stringify(top)}, not this tree` };
    // The full name: --short prints heads/main when a tag is called main too.
    const ref = gitMaybe(["symbolic-ref", "--quiet", "HEAD"], { cwd, env, absent: [1] });
    if (ref === null) return { unread: "HEAD is on no branch" };
    if (!/^refs\/heads\/./.test(ref)) return { unread: `HEAD names ${JSON.stringify(ref)}, no branch` };
    const onMain = ref === `refs/heads/${MAIN}`;
    let other = `refs/heads/${MAIN}`;
    if (onMain) {
      // As checks/test-runs.mjs reads it: @{upstream} fails alike for no upstream and for a broken git, for-each-ref prints nothing for the first.
      other = git(["for-each-ref", "--format=%(upstream)", ref], { cwd, env });
      if (!other) return { unread: `on ${MAIN} itself, which has no upstream` };
      if (!gitMaybe(["rev-parse", "--verify", "-q", `${other}^{commit}`], { cwd, env, absent: [1] })) return { unread: `on ${MAIN} itself, whose upstream ${other} no ref holds` };
    }
    const against = other.replace(/^refs\/(?:heads|remotes)\//, "");
    const base = git(["merge-base", "HEAD", other], { cwd, env });
    if (!/^[0-9a-f]{40,64}$/.test(base)) return { unread: `git named ${JSON.stringify(base)} as the merge base` };
    const diff = (/** @type {string[]} */ ...how) => git(["diff", ...how, "--name-status", "--no-renames", "-z", base, "--"], { cwd, env, walk: true }).split("\0").filter(Boolean);
    const fields = [...diff(), ...diff("--cached")];
    const untracked = git(["ls-files", "--others", "--exclude-per-directory=.gitignore", "-z"], { cwd, env, walk: true }).split("\0").filter(Boolean);
    const paths = new Set(untracked);
    const added = new Set(untracked);
    for (let i = 0; i + 1 < fields.length; i += 2) {
      paths.add(fields[i + 1]);
      if (fields[i] === "A") added.add(fields[i + 1]);
    }
    // Nothing a push would send and nothing uncommitted: no change to choose by, and the suite runs whole.
    if (onMain && paths.size === 0) return { unread: `on ${MAIN} itself, with nothing changed since its upstream ${against} at ${base.slice(0, 7)}` };
    return { paths: [...paths], added: [...added], base, against, branch: ref.replace("refs/heads/", "") };
  } catch (err) {
    return { unread: `git could not say what changed (${/** @type {Error} */ (err).message})` };
  }
}

/**
 * Why each slow file comes back for these changes: its own paths; for guards also a gate test (a test added to one
 * is decided, and one rewritten may lose its kill), a new test file (GATES or NOT_GATES must list it when it finds
 * the repository), and a guarded line (a guard's `old` no longer once in its file).
 * @param {{ paths: string[], added: string[] }} changed
 * @param {(file: string) => string | null} read the file as it is now; null when it is gone
 * @param {typeof GATES} [gates]
 * @returns {Map<string, string[]>} an entry for every slow file, empty when nothing brings it back
 */
export function reasons({ paths, added }, read, gates = GATES) {
  /** @type {Map<string, string[]>} */
  const back = new Map();
  for (const [file, rules] of Object.entries(SLOW)) {
    /** @type {string[]} */
    const says = [];
    for (const { paths: globs, why } of rules) {
      const hit = paths.find((p) => matchAny(p, globs));
      if (hit !== undefined) says.push(`${hit}: ${why}`);
    }
    back.set(file, says);
  }
  const guards = /** @type {string[]} */ (back.get(GUARDS));
  const gate = gates.find((g) => paths.includes(g.test));
  if (gate) guards.push(`${gate.test}: a gate test, whose tests are decided and whose guards must still kill`);
  const fresh = added.find((p) => /^test\/[^/]+\.test\.mjs$/.test(p));
  if (fresh !== undefined) guards.push(`${fresh}: a new test file, decided in GATES or NOT_GATES`);
  for (const { guards: list } of gates) {
    for (const g of list) {
      if (!paths.includes(g.file)) continue;
      if ((read(g.file) ?? "").split(g.old).length !== 2) guards.push(`${g.file}: the line guard ${g.id} applies to`);
    }
  }
  return back;
}

/**
 * test/guards.mjs cut by its own layout: each gate's entry in GATES (from its `  {` line, whose next line is its
 * `    test: "…",`, to the next entry or the list's `];`), and the rest with NOT_GATES taken out (only the
 * accounting test reads it). Null when the text is not in that layout.
 * @param {string} text @returns {{ entries: Map<string, string>, rest: string } | null}
 */
export function gateEntries(text) {
  const lines = text.split("\n");
  const open = lines.indexOf("export const GATES = [");
  const close = lines.indexOf("];", open + 1);
  if (open < 0 || close < 0) return null;
  /** @type {Map<string, string[]>} */
  const entries = new Map();
  /** @type {string[] | null} */
  let entry = null;
  for (let i = open + 1; i < close; i++) {
    if (lines[i] === "  {") {
      const test = /^ {4}test: "([^"\\]+)",$/.exec(lines[i + 1] ?? "")?.[1];
      if (test === undefined || entries.has(test)) return null;
      entries.set(test, (entry = []));
    }
    if (!entry) return null;
    entry.push(lines[i]);
  }
  const from = lines.indexOf("export const NOT_GATES = {", close);
  const to = from < 0 ? -1 : lines.indexOf("};", from);
  const rest = [...lines.slice(0, open + 1), ...lines.slice(close, from < 0 || to < 0 ? undefined : from), ...(from < 0 || to < 0 ? [] : lines.slice(to + 1))];
  return { entries: new Map([...entries].map(([k, v]) => [k, v.join("\n")])), rest: rest.join("\n") };
}

/**
 * The gates whose guards these changes touch: a gate whose test changed, whose guards' files changed, or whose entry
 * in test/guards.mjs differs from the merge base's. A change tied to no gate (what runs the guards, what every test
 * file loads, test/guards.mjs outside its entries, a text not in its layout or not read at the base) is every gate.
 * @param {string[]} paths what changed @param {string | null} before test/guards.mjs at the merge base, null when
 *   not read there @param {string | null} now test/guards.mjs as it is @param {typeof GATES} [gates]
 * @returns {{ gates: { test: string, why: string }[] } | { all: string }}
 */
export function touchedGates(paths, before, now, gates = GATES) {
  const runner = paths.find((p) => EVERY_GATE.includes(p));
  if (runner !== undefined) return { all: `${runner} runs or is read by every gate's guards` };
  if (before === null) return { all: `${GUARDS_LIST} was not read at the merge base` };
  const was = gateEntries(before);
  const is = now === null ? null : gateEntries(now);
  if (!was || !is || JSON.stringify([...is.entries.keys()]) !== JSON.stringify(gates.map((g) => g.test))) return { all: `${GUARDS_LIST} could not be read gate by gate` };
  if (was.rest !== is.rest) return { all: `${GUARDS_LIST} changed outside the gates' entries` };
  /** @type {{ test: string, why: string }[]} */
  const out = [];
  for (const gate of gates) {
    const file = gate.guards.map((g) => g.file).find((f) => paths.includes(f));
    const why =
      paths.includes(gate.test) ? "its test changed"
      : was.entries.get(gate.test) !== is.entries.get(gate.test) ? `its entry in ${GUARDS_LIST} changed`
      : file !== undefined ? `${file}, a file its guards edit, changed`
      : null;
    if (why) out.push({ test: gate.test, why });
  }
  return { gates: out };
}

/**
 * The files to run for these changes, whether guards' accounting test runs too, the gates whose guards run when guards
 * comes back (null: every gate), and what to say about them.
 * @param {string[]} all @param {{ paths: string[], added: string[], base: string, against?: string, branch: string }} changed
 * @param {(file: string) => string | null} read
 * @param {{ tests: Record<string, Seen> } | { why: string }} [list]
 * @param {string | null} [before] test/guards.mjs at the merge base, null when not read there
 * @returns {{ files: string[], accounting: boolean, gates: string[] | null, says: string[] }}
 */
export function choose(all, changed, read, list = { why: `${READS} was not read` }, before = null) {
  const back = reasons(changed, read);
  const touched = back.get(GUARDS)?.length ? touchedGates(changed.paths, before, read(GUARDS_LIST)) : null;
  // Back for no gate (a new test file, NOT_GATES): its accounting test decides that, and no guard runs.
  const idle = touched !== null && "gates" in touched && !touched.gates.length;
  const left = all.filter((f) => back.get(f)?.length === 0 || (idle && f === GUARDS));
  const short = all.filter((f) => !left.includes(f));
  /** @type {string[]} */
  const gateSays = [];
  if (touched && "all" in touched) gateSays.push(`guards: every gate's guards run: ${touched.all}`);
  else if (touched && !idle) gateSays.push(`guards: the guards of ${touched.gates.length} of ${GATES.length} gates run, the rest at the closing`, ...touched.gates.map((g) => `guards of ${g.test}: ${g.why}`));
  const code = changed.paths.find(isCode);
  /** @type {string} */
  let mode;
  /** @type {string[]} */
  let narrowed = [];
  let files = short;
  if (code !== undefined) mode = `not used, ${code} is code`;
  else if ("why" in list) mode = `not used, ${list.why}`;
  // A list the branch wrote is the branch's word on what its tests read: one that leaves a gate test out is no reason.
  else if (changed.paths.includes(READS)) mode = `not used, ${READS} changed on this branch; ${CLOSING}`;
  else {
    /** @type {Map<string, string>} */
    const kept = new Map();
    for (const file of short) {
      const seen = list.tests[file];
      if (file in SLOW) kept.set(file, "");
      else if (seen.unseen.length) kept.set(file, `its recording saw a read it could not name (${seen.unseen[0]})`);
      else {
        const hit = changed.paths.find((p) => seen.reads.includes(p) || seen.dirs.some((d) => d === "" || p === d || p.startsWith(`${d}/`)));
        if (hit !== undefined) kept.set(file, `reads ${hit}`);
      }
    }
    files = short.filter((f) => kept.has(f));
    mode = `used, no code changed: ${files.length} of ${short.length} short-suite files read what changed`;
    narrowed = [
      ...files.flatMap((f) => (kept.get(f) ? [`kept ${f}: ${kept.get(f)}`] : [])),
      ...short.filter((f) => !kept.has(f)).map((f) => `left out ${f}: its recording read none of what changed`),
    ];
  }
  return {
    files,
    accounting: left.includes(GUARDS),
    gates: touched && "gates" in touched && !idle ? touched.gates.map((g) => g.test) : null,
    says: [
      `short suite, ${files.length} of ${all.length} test files (changed on ${changed.branch} since ${changed.against ?? MAIN} at ${changed.base.slice(0, 7)}: ${changed.paths.length})`,
      `read list: ${mode}`,
      ...files.flatMap((file) => (back.get(file) ?? []).map((why) => `added ${file}: ${why}`)),
      ...gateSays,
      ...narrowed,
      ...left.map((file) =>
        idle && file === GUARDS
          ? `left out ${file}: ${back.get(GUARDS)?.join("; ")}; no gate's guards are touched, so its accounting test runs now and every guard at the closing`
          : `left out ${file}: none of its listed paths changed, and it runs at the closing${file === GUARDS ? "; its accounting test runs now" : ""}`,
      ),
    ],
  };
}

/**
 * A hash of every code file in the tree, tracked or new (by the repository's own .gitignore files), paths and bytes.
 * @param {string} root @param {NodeJS.ProcessEnv} [env]
 */
export function codeHash(root, env = process.env) {
  const names = git(["ls-files", "--cached", "--others", "--exclude-per-directory", ".gitignore", "-z"], { cwd: root, env, walk: true }).split("\0").filter(Boolean);
  const hash = createHash("sha256");
  for (const name of [...new Set(names)].filter(isCode).sort()) {
    if (!existsSync(join(root, name))) continue;
    hash.update(`${name}\0`).update(readFileSync(join(root, name))).update("\0");
  }
  return hash.digest("hex");
}

/** @typedef {{ reads: string[], dirs: string[], unseen: string[] }} Seen */

/**
 * The read list, when it holds every short-suite file of this tree and was recorded on this tree's code; else why not.
 * @param {string} root @param {string[]} all @param {NodeJS.ProcessEnv} [env]
 * @returns {{ tests: Record<string, Seen> } | { why: string }}
 */
export function readList(root, all, env = process.env) {
  let text;
  try {
    text = readIfThere(join(root, READS));
  } catch (err) {
    return { why: `${READS} could not be read (${/** @type {Error} */ (err).message})` };
  }
  if (text === null) return { why: `${READS} is missing; ${CLOSING}` };
  /** @type {any} */
  let list;
  try {
    list = JSON.parse(text);
  } catch {
    return { why: `${READS} is not JSON` };
  }
  const strings = (/** @type {unknown} */ v) => Array.isArray(v) && v.every((x) => typeof x === "string");
  const shaped =
    list !== null && typeof list === "object" && list.version === 1 && typeof list.code === "string" && list.tests !== null && typeof list.tests === "object" && !Array.isArray(list.tests) &&
    Object.values(list.tests).every((t) => t !== null && typeof t === "object" && strings(t.reads) && strings(t.dirs) && strings(t.unseen));
  if (!shaped) return { why: `${READS} does not have the shape --record writes` };
  const short = all.filter((f) => !(f in SLOW));
  if (JSON.stringify(Object.keys(list.tests).sort()) !== JSON.stringify(short)) return { why: `${READS} was recorded on other test files; ${CLOSING}` };
  if (list.code !== codeHash(root, env)) return { why: `${READS} was recorded on other code; ${CLOSING}` };
  return { tests: list.tests };
}

/**
 * What to run and say in this tree.
 * @param {string} root @param {NodeJS.ProcessEnv} [env]
 * @returns {{ files: string[], accounting: boolean, gates: string[] | null, says: string[] }}
 */
export function decide(root, env = process.env) {
  const all = testFiles(root);
  /** @param {string} why */
  const everything = (why) => ({ files: all, accounting: false, gates: null, says: [`whole suite, ${all.length} test files: ${why}`] });
  const changed = whatChanged(root, env);
  if ("unread" in changed) return everything(changed.unread);
  let list;
  try {
    list = changed.paths.some(isCode) ? undefined : readList(root, all, env);
  } catch (err) {
    list = { why: `the code could not be read (${/** @type {Error} */ (err).message})` };
  }
  /** @type {string | null} */
  let before = null;
  try {
    // As git holds it: git() would drop a last line break the file has.
    before = gitBytes(["show", `${changed.base}:${GUARDS_LIST}`], { cwd: root, env }).toString("utf8");
  } catch {
    // Not there at the base, or git failed: every gate's guards run, and touchedGates says so.
  }
  try {
    return choose(all, changed, (file) => readIfThere(join(root, file)), list, before);
  } catch (err) {
    return everything(`a guarded file could not be read (${/** @type {Error} */ (err).message})`);
  }
}

/**
 * Records the read list: the short suite's files run once with test/reads.mjs preloaded, from a folder outside the
 * tree, in every node process they start (NODE_OPTIONS, and a `node` first on PATH for a child that drops it). A run
 * that fails, or a file with no record, writes nothing; on a tree with an operation in progress or a path unmerged
 * (unsettled) nothing runs.
 * @param {string} root @returns {Promise<number>}
 */
export async function record(root) {
  // A tree half through a rebase, merge or other operation records reads no landed tree has (checks/test-runs.mjs).
  const halfway = unsettled(root);
  if (halfway) {
    console.error(`--record runs on a settled tree: ${halfway.why}; ${READS} is not written`);
    return 1;
  }
  if (typeof registerHooks !== "function") {
    console.error(`--record needs module.registerHooks (Node 22.15 or later); this is node ${process.version}`);
    return 2;
  }
  const short = testFiles(root).filter((f) => !(f in SLOW));
  const n = suiteConcurrency();
  if (n === null) return 2;
  const dir = mkdtempSync(join(tmpdir(), "en-reads-"));
  try {
    const self = join(dir, "reads.mjs");
    writeFileSync(join(dir, "root"), `${realpathSync(root)}\n`);
    copyFileSync(join(root, "test", "reads.mjs"), self);
    mkdirSync(join(dir, "bin"));
    writeFileSync(join(dir, "bin", "node"), `#!/bin/sh\nexec '${process.execPath.replace(/'/g, "'\\''")}' --import '${self.replace(/'/g, "'\\''")}' "$@"\n`);
    chmodSync(join(dir, "bin", "node"), 0o755);
    const env = { ...process.env, ENNYN_READS: dir, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${self}`.trim(), PATH: `${join(dir, "bin")}${delimiter}${process.env.PATH ?? ""}` };
    delete env.ENNYN_READS_TEST;
    const run = await runCounted(["--test", `--test-concurrency=${n}`, "--import", "./test/hermetic.mjs", ...short], { cwd: root, env });
    if (run.status !== 0) {
      console.error(`the recording run ${run.status === null ? `did not finish (${run.error?.message ?? run.signal})` : `failed, exit ${run.status}`}; ${READS} is not written`);
      for (const line of run.unfinished) console.error(`not every test ran: ${line}`);
      return 1;
    }
    /** @type {Record<string, { reads: Set<string>, dirs: Set<string>, unseen: Set<string> }>} */
    const by = {};
    for (const name of readdirSync(dir).filter((f) => f.startsWith("p-"))) {
      const [head, ...lines] = readFileSync(join(dir, name), "utf8").split("\n").filter(Boolean);
      const test = head?.startsWith("test\t") ? head.slice(5) : "";
      const seen = (by[test] ??= { reads: new Set(), dirs: new Set(), unseen: new Set() });
      for (const line of lines) {
        const [kind, what] = [line.slice(0, line.indexOf("\t")), line.slice(line.indexOf("\t") + 1)];
        (kind === "r" ? seen.reads : kind === "d" ? seen.dirs : seen.unseen).add(what);
      }
    }
    const none = short.filter((f) => !by[f]);
    if (none.length) {
      console.error(`no record of ${none.join(", ")}; ${READS} is not written`);
      return 1;
    }
    const sorted = (/** @type {Set<string>} */ set) => [...set].sort();
    const tests = Object.fromEntries(short.map((f) => [f, { reads: sorted(by[f].reads), dirs: sorted(by[f].dirs), unseen: sorted(by[f].unseen) }]));
    writeFileSync(join(root, READS), `${JSON.stringify({ version: 1, code: codeHash(root), tests }, null, 1)}\n`);
    console.log(`${READS}: ${short.length} test files recorded`);
    return 0;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** @param {string[]} argv @returns {Promise<number>} */
async function main(argv) {
  if (argv.length === 1 && argv[0] === "--record") return record(ROOT);
  const list = argv[0] === "--list";
  if (argv.length > (list ? 1 : 0)) {
    console.error("usage: node test/short.mjs [--list | --record]");
    return 2;
  }
  const { files, accounting, gates, says } = decide(ROOT);
  const say = () => console.log(says.join("\n"));
  say();
  if (list) {
    console.log(files.join("\n"));
    return 0;
  }
  const n = suiteConcurrency();
  if (n === null) return 2;
  // node --test with no file runs every test file it finds.
  // The gates guards' mutant test runs: those chosen, or every gate (a value from outside is never passed on).
  const env = { ...process.env };
  delete env[GATES_VAR];
  if (gates) env[GATES_VAR] = gates.join(",");
  const runs = [...(files.length ? [{ name: "test files", args: files }] : []), ...(accounting ? [{ name: "guards' accounting test", args: [`--test-name-pattern=${ACCOUNTING}`, GUARDS] }] : [])];
  /** @type {({ name: string } & Awaited<ReturnType<typeof runCounted>>)[]} */
  const ended = [];
  for (const { name, args } of runs) {
    const run = await runCounted(["--test", `--test-concurrency=${n}`, "--import", "./test/hermetic.mjs", ...args], { cwd: ROOT, env });
    ended.push({ name, ...run });
    // A stop is the whole command's: the run it reached has ended, and no later run starts.
    if (run.stop) break;
  }
  // Again at the end: the run's output pushes the first copy out of a reader's tail.
  say();
  // A run node passed that did not run every test it queued: why, before the words that say it failed.
  for (const run of ended) for (const line of run.unfinished) console.log(`${run.name}: not every test ran: ${line}`);
  // The words carry the verdict: a later run's summary hides an earlier failure, and a pipe into tail loses the exit code.
  for (const run of ended) console.log(`${run.name}: ${run.status === 0 ? "passed" : run.status === null ? `did not finish, ${run.error?.message ?? run.signal}` : `failed, exit ${run.status}`}`);
  const bad = ended.find((run) => run.status !== 0);
  console.log(`test:short ${bad ? "failed" : "passed"}`);
  return bad ? (bad.status ?? 1) : 0;
}

// Run as a script, also through a link (macOS: /tmp is /private/tmp, where import.meta.url is the real path).
const invoked = (() => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (invoked) process.exitCode = await main(process.argv.slice(2));
