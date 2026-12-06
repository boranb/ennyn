/**
 * First read: whether what Ennyn shows a person or a next agent is grasped on a first read (skills/cycle/first-read.md).
 * A corpus of cases (`.ennyn/first-read.json`), each the first screen of one surface and the words its next step must
 * hold; a fresh reader with no tools (agents/first-reader.md) answers What / Next / Unclear; this module loads and
 * refuses cases, cuts a capture to its first screen, picks the cases a closing reads, scores recorded answers with no
 * model, and keeps the closing's result in the metrics log for `ennyn convergence`.
 */

import { resolve } from "node:path";
import { readRegular, writeState } from "../core/files.mjs";
import { logLines } from "../setup/budget.mjs";

/** The corpus's place from the repository's top. */
export const CORPUS_PATH = ".ennyn/first-read.json";

/**
 * Each kind of surface and the question its reader is asked with the first screen. agents/first-reader.md answers it
 * in three lines; skills/cycle/first-read.md lists the same questions (test/first-read.test.mjs holds them equal).
 */
export const KINDS = Object.freeze({
  "cli-error": "What went wrong, and what do you do next to get past it?",
  "cli-report": "What does this report tell you, and what do you do next?",
  handoff: "What state is the work in, and what is the next step?",
  docs: "What is this for, and what do you do first to use it?",
  "ui-screen": "What is this screen for, and what do you do next on it?",
  "api-help": "What does this command or endpoint do, and how do you call it for a first use?",
});

/**
 * The first screen: 24 rows of 80 columns, the size a terminal opens at (xterm's and macOS Terminal's default window),
 * so what a person sees before scrolling. A longer line wraps onto the next rows as the terminal wraps it; a tab goes
 * to the next multiple of 8. Columns are code points: a wide character (CJK, most emoji) takes two columns on a
 * terminal and is counted as one here, so such a screen holds a little more than a terminal shows.
 */
export const SCREEN = Object.freeze({ rows: 24, columns: 80 });

/** How many cases a corpus may hold, and the bounds of a case's words. */
export const CASES_MAX = 500;
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ID_MAX = 80;
const WORD_MAX = 80;
const LIST_MAX = 50;
const PATH_MAX = 400;
const FIELDS = ["id", "kind", "capture", "paths", "expect", "goal"];

/**
 * The first screen of a text: its lines wrapped at SCREEN.columns, the first SCREEN.rows rows, joined by line feeds.
 * A carriage return before a line feed is dropped; a trailing line feed adds no row.
 * @param {string} text
 */
export function firstScreen(text) {
  const rows = [];
  for (const raw of text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n")) {
    let line = "";
    for (const ch of raw) line += ch === "\t" ? " ".repeat(8 - ([...line].length % 8)) : ch;
    const points = [...line];
    if (!points.length) rows.push("");
    for (let i = 0; i < points.length; i += SCREEN.columns) rows.push(points.slice(i, i + SCREEN.columns).join(""));
    if (rows.length >= SCREEN.rows) break;
  }
  return rows.slice(0, SCREEN.rows).join("\n");
}

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** One line of text, at most `max` characters, with something in it. @param {unknown} v @param {number} max */
const plain = (v, max) => typeof v === "string" && v.trim() !== "" && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);

/** A path from the repository's top, as git spells it, or a glob of such paths (core/glob.mjs). @param {unknown} v */
const cleanPath = (v) => plain(v, PATH_MAX) && !/^~|^[A-Za-z]:|\\|^\//.test(/** @type {string} */ (v)) && /** @type {string} */ (v).split("/").every((p) => p !== "" && p !== "." && p !== ".." && p === p.trim());

/**
 * The words of a text as the scorer reads them: NFKC, lower case, runs of letters and digits. `first-read.md` is
 * `first`, `read`, `md`.
 * @param {string} text
 */
export const words = (text) => text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * Why an expected word is refused, or null: one or more words as `words` reads them, with a `*` only at its end.
 * @param {unknown} w
 */
function wordProblem(w) {
  if (!plain(w, WORD_MAX)) return `a word must be one line of at most ${WORD_MAX} characters`;
  const s = /** @type {string} */ (w);
  const body = s.endsWith("*") ? s.slice(0, -1) : s;
  if (body.includes("*")) return `${JSON.stringify(s)}: a * stands only at a word's end`;
  if (!words(body).length) return `${JSON.stringify(s)} holds no letter or digit`;
  return null;
}

/**
 * Every problem of one case, as the ledger's validator names a row's: none means the case is taken.
 * @param {Record<string, unknown>} c
 * @returns {string[]}
 */
export function caseProblems(c) {
  const problems = Object.keys(c).filter((k) => !FIELDS.includes(k)).map((k) => `unknown field ${JSON.stringify(k)}`);
  for (const f of FIELDS) if (!Object.hasOwn(c, f)) problems.push(`no ${f}`);
  if (Object.hasOwn(c, "id") && !(typeof c.id === "string" && c.id.length <= ID_MAX && ID.test(c.id))) problems.push(`id must be lower-case words and digits parted by dashes, at most ${ID_MAX} characters`);
  if (Object.hasOwn(c, "kind") && !Object.hasOwn(KINDS, /** @type {string} */ (c.kind))) problems.push(`kind must be one of ${Object.keys(KINDS).join(", ")}`);
  if (Object.hasOwn(c, "capture")) {
    const cap = c.capture;
    if (!isObject(cap)) problems.push('capture must be { "file": <path> } or { "section": <heading of the handoff> }');
    else {
      const keys = Object.keys(cap);
      if (keys.length !== 1 || !["file", "section"].includes(keys[0])) problems.push('capture must hold one key, "file" or "section"');
      else if (keys[0] === "file" && !cleanPath(cap.file)) problems.push("capture.file must be a clean path from the repository's top");
      else if (keys[0] === "section" && !plain(cap.section, 200)) problems.push("capture.section must be a heading's text on one line");
    }
  }
  if (Object.hasOwn(c, "paths") && !(Array.isArray(c.paths) && c.paths.length >= 1 && c.paths.length <= LIST_MAX && c.paths.every(cleanPath))) problems.push(`paths must list 1 to ${LIST_MAX} clean paths or globs from the repository's top`);
  if (Object.hasOwn(c, "expect")) {
    const e = c.expect;
    const groups = isObject(e) ? e.next : undefined;
    if (!isObject(e) || Object.keys(e).some((k) => k !== "next" && k !== "not")) problems.push('expect must be { "next": [[word, ...], ...], "not"?: [word, ...] }');
    else if (!(Array.isArray(groups) && groups.length >= 1 && groups.length <= LIST_MAX)) problems.push(`expect.next must list 1 to ${LIST_MAX} groups of words`);
    else
      for (const [i, g] of groups.entries()) {
        if (!(Array.isArray(g) && g.length >= 1 && g.length <= LIST_MAX)) problems.push(`expect.next[${i}] must list 1 to ${LIST_MAX} words`);
        else for (const w of g) if (wordProblem(w)) problems.push(`expect.next[${i}]: ${wordProblem(w)}`);
      }
    if (isObject(e) && Object.hasOwn(e, "not")) {
      if (!(Array.isArray(e.not) && e.not.length >= 1 && e.not.length <= LIST_MAX)) problems.push(`expect.not must list 1 to ${LIST_MAX} words`);
      else for (const w of e.not) if (wordProblem(w)) problems.push(`expect.not: ${wordProblem(w)}`);
    }
  }
  if (Object.hasOwn(c, "goal") && !(c.goal === null || plain(c.goal, 200))) problems.push("goal must be a graph node's id, or null");
  return problems;
}

/**
 * @typedef {{ id: string, kind: keyof typeof KINDS, capture: { file: string } | { section: string }, paths: string[], expect: { next: string[][], not?: string[] }, goal: string | null }} Case
 * @typedef {{ at: string, problems: string[] }} Refused
 */

/**
 * The corpus from its text: the cases taken and each refused with every problem, as the ledger's validator refuses a
 * row. A text that does not parse, is not `{ "cases": [...] }` or holds more than CASES_MAX cases is refused whole
 * (`whole`), and no case is taken from it. An id twice refuses both.
 * @param {string} text
 * @returns {{ cases: Case[], refused: Refused[], whole: string | null }}
 */
export function parseCorpus(text) {
  /** @type {unknown} */
  let raw;
  try {
    raw = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    return { cases: [], refused: [], whole: "the corpus does not parse as JSON" };
  }
  if (!isObject(raw) || Object.keys(raw).some((k) => k !== "cases") || !Array.isArray(raw.cases)) return { cases: [], refused: [], whole: 'the corpus must be { "cases": [ ... ] }' };
  if (raw.cases.length > CASES_MAX) return { cases: [], refused: [], whole: `the corpus holds ${raw.cases.length} cases, more than ${CASES_MAX}` };
  const seen = new Map();
  for (const c of raw.cases) if (isObject(c) && typeof c.id === "string") seen.set(c.id, (seen.get(c.id) ?? 0) + 1);
  /** @type {Case[]} */
  const cases = [];
  /** @type {Refused[]} */
  const refused = [];
  for (const [i, c] of raw.cases.entries()) {
    const at = isObject(c) && typeof c.id === "string" && ID.test(c.id) ? `case ${i + 1} (${c.id})` : `case ${i + 1}`;
    if (!isObject(c)) {
      refused.push({ at, problems: ["a case must be a JSON object"] });
      continue;
    }
    const problems = caseProblems(c);
    if (typeof c.id === "string" && seen.get(c.id) > 1) problems.push("id is there twice");
    if (problems.length) refused.push({ at, problems });
    else cases.push(/** @type {Case} */ (/** @type {unknown} */ (c)));
  }
  return { cases, refused, whole: null };
}

/**
 * The project's corpus, read as a regular file through no link (core/files.mjs readRegular): `missing` when there is
 * none. A file that cannot be read throws, naming it.
 * @param {string} cwd the repository's top
 * @returns {{ cases: Case[], refused: Refused[], whole: string | null, missing: boolean }}
 */
export function loadCorpus(cwd) {
  const bytes = readRegular(cwd, resolve(cwd, CORPUS_PATH));
  if (bytes === null) return { cases: [], refused: [], whole: null, missing: true };
  return { ...parseCorpus(bytes.toString("utf8")), missing: false };
}

/**
 * The lines below a `## <heading>` of a Markdown text, up to the next heading of level two or above; null when no such
 * heading is there. The newest entry of a handoff that writes its newest first under one heading is its start.
 * @param {string} text @param {string} heading
 */
export function handoffSection(text, heading) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const at = lines.findIndex((l) => /^##\s/.test(l) && l.replace(/^##\s+/, "").trim() === heading.trim());
  if (at === -1) return null;
  const end = lines.findIndex((l, i) => i > at && /^#{1,2}\s/.test(l));
  return lines.slice(at + 1, end === -1 ? lines.length : end).join("\n").replace(/^\n+/, "");
}

/**
 * The first screen a case's reader gets: its capture file, or its section of the handoff, cut by firstScreen. An
 * unread capture throws, naming why: it is never read as an empty screen.
 * @param {string} cwd @param {{ paths: { handoff: string } }} config @param {Case} c
 */
export function captureScreen(cwd, config, c) {
  if ("file" in c.capture) {
    const bytes = readRegular(cwd, resolve(cwd, c.capture.file));
    if (bytes === null) throw new Error(`${c.capture.file} is not there`);
    return firstScreen(bytes.toString("utf8"));
  }
  const bytes = readRegular(cwd, resolve(cwd, config.paths.handoff));
  if (bytes === null) throw new Error(`${config.paths.handoff} is not there`);
  const section = handoffSection(bytes.toString("utf8"), c.capture.section);
  if (section === null) throw new Error(`${config.paths.handoff} has no heading "## ${c.capture.section}"`);
  return firstScreen(section);
}

/**
 * The cases a closing reads: those due, the goal's first, and within each part the one read longest ago first (never
 * read before all), then the corpus's order; at most `perCycle`; and how many due ones are left. So the cap rotates: a
 * case left this cycle is read before the ones just read. `due`: the ids pickIds gives; `lastRead`: each case's last
 * read cycle (lastReads).
 * @param {Case[]} cases @param {Set<string>} due @param {string | null} goal @param {number} perCycle
 * @param {Map<string, number>} [lastRead]
 */
export function pickCases(cases, due, goal, perCycle, lastRead = new Map()) {
  const at = new Map(cases.map((c, i) => [c.id, i]));
  const age = (/** @type {Case} */ c) => lastRead.get(c.id) ?? -1;
  const order = (/** @type {Case[]} */ list) => [...list].sort((a, b) => age(a) - age(b) || /** @type {number} */ (at.get(a.id)) - /** @type {number} */ (at.get(b.id)));
  const those = cases.filter((c) => due.has(c.id));
  const ordered = [...order(those.filter((c) => goal !== null && c.goal === goal)), ...order(those.filter((c) => goal === null || c.goal !== goal))];
  return { picked: ordered.slice(0, perCycle), left: Math.max(0, ordered.length - perCycle) };
}

/**
 * The ids of the cases due for a read: a case not in the corpus at the cycle's start, or written otherwise; one whose
 * capture file or one of whose paths a changed file is; every section capture, as the closing writes the handoff anew
 * each cycle; and every case no record says was read (`lastRead`), so a case left by the cap is read later.
 * @param {Case[]} cases @param {Case[] | null} before the corpus at the cycle's start, null when it had none
 * @param {string[]} changedFiles @param {(path: string, patterns: string[]) => boolean} matchAny
 * @param {Map<string, number>} [lastRead]
 */
export function changedIds(cases, before, changedFiles, matchAny, lastRead = new Map()) {
  const was = new Map((before ?? []).map((c) => [c.id, JSON.stringify(c)]));
  const ids = new Set();
  for (const c of cases) {
    if (was.get(c.id) !== JSON.stringify(c) || "section" in c.capture || !lastRead.has(c.id)) ids.add(c.id);
    else if (changedFiles.some((f) => ("file" in c.capture && f === c.capture.file) || matchAny(f, c.paths))) ids.add(c.id);
  }
  return ids;
}

/** A line that starts a label: `What:`, `**Next:**`, `- Unclear:`; its label and the text after it. */
const LABEL = /^\s*(?:[-*]\s+)?\**\s*(what|next|unclear)\s*\**\s*:\s*\**\s*(.*)$/i;

/**
 * A reader's answer, read tolerantly: one fence around the whole reply is dropped; the lines that start a label
 * (`What:`, `Next:`, `Unclear:`, in any case, in `**` or after a list mark) must be the three labels, each once, in
 * that order; a label's text runs on over the lines right below it up to a blank line or the next label, joined by
 * spaces; any other line (a greeting, a closing sentence) is not read. Null for any other shape: a label missing,
 * twice or out of order, or nothing labelled.
 * @param {unknown} text
 * @returns {{ what: string, next: string, unclear: string } | null}
 */
export function parseAnswer(text) {
  if (typeof text !== "string") return null;
  let lines = text.replace(/\r\n/g, "\n").split("\n");
  const filled = lines.map((l, i) => [l, i]).filter(([l]) => /** @type {string} */ (l).trim() !== "");
  if (filled.length >= 2 && /^\s*```/.test(/** @type {string} */ (filled[0][0])) && /^\s*```\s*$/.test(/** @type {string} */ (filled.at(-1)?.[0]))) {
    lines = lines.slice(/** @type {number} */ (filled[0][1]) + 1, /** @type {number} */ (filled.at(-1)?.[1]));
  }
  /** @type {[string, string][]} */
  const found = [];
  let open = false;
  for (const line of lines) {
    const m = LABEL.exec(line);
    if (m) {
      found.push([m[1].toLowerCase(), m[2].trim()]);
      open = true;
    } else if (line.trim() === "") open = false;
    else if (open) {
      const last = /** @type {[string, string]} */ (found.at(-1));
      last[1] = `${last[1]} ${line.trim()}`.trim();
    }
  }
  if (found.map(([l]) => l).join(",") !== "what,next,unclear") return null;
  return { what: found[0][1], next: found[1][1], unclear: found[2][1] };
}

/**
 * Whether one expected word stands in a list of words: its words in a row, the last matching a word's start when the
 * expected word ends in `*`. @param {string[]} have @param {string} expected
 */
function holds(have, expected) {
  return covered(have, expected).length > 0;
}

/**
 * The places in `have` one expected word covers, each the index of a word it takes. @param {string[]} have @param {string} expected
 * @returns {number[]}
 */
function covered(have, expected) {
  const stem = expected.endsWith("*");
  const want = words(stem ? expected.slice(0, -1) : expected);
  /** @type {number[]} */
  const at = [];
  for (let i = 0; i + want.length <= have.length; i++) {
    if (want.every((w, j) => (stem && j === want.length - 1 ? have[i + j].startsWith(w) : have[i + j] === w))) for (let j = 0; j < want.length; j++) at.push(i + j);
  }
  return at;
}

/**
 * The groups of `expect.next` a Next line misses: a group is met when the line holds any one of its words (words(),
 * `*` a word's start). Empty: every group is met. An empty Next misses every group.
 * @param {string} next @param {{ next: string[][] }} expect
 * @returns {string[][]}
 */
export function missedGroups(next, expect) {
  const have = words(next);
  return expect.next.filter((group) => !group.some((w) => holds(have, w)));
}

/**
 * Words that turn a next step around or drop it, read in every case's Next: an answer that holds one fails, whatever
 * else it says. A negation (not, no, never, nothing, none, cannot and the n't forms, read as the words `words` makes of
 * them) says the act is not to be done; ignore, skip, avoid, harmless and anyway say the screen can be passed over. A
 * right answer that holds one fails too ("no further step"): that false fail costs one finding a person reads, where a
 * false pass hides a screen nobody understood.
 */
export const NEGATIONS = Object.freeze(["not", "no", "never", "nothing", "none", "nobody", "neither", "nor", "cannot", "can't", "don't", "doesn't", "didn't", "won't", "shouldn't", "isn't", "aren't", "mustn't", "ignor*", "skip*", "avoid*", "harmless", "anyway", "anyways"]);

/** The fewest words a Next must hold: a step said as a sentence, not a list of words. */
export const NEXT_MIN_WORDS = 5;
/** The largest share of a Next's words its expected words may take: past it the line is a list of the case's words. */
export const NEXT_MAX_SHARE = 2 / 3;

/**
 * The verdict on one Next line: `missed` when it lacks a group of `expect.next`; `negated` when it holds a word of
 * NEGATIONS, `excluded` when it holds one of the case's `expect.not` (the wrong acts its writer named); `salad` when
 * it holds fewer than NEXT_MIN_WORDS words, or the words its expected words cover are more than NEXT_MAX_SHARE of
 * them (a row of keywords, "login gate design unblock"). The first that holds, in that order, is the why; none: pass.
 * @param {string} next @param {{ next: string[][], not?: string[] }} expect
 * @returns {{ pass: boolean, why: "missed" | "negated" | "excluded" | "salad" | null, missed: string[][], word: string | null }}
 */
export function judgeNext(next, expect) {
  const have = words(next);
  const missed = missedGroups(next, expect);
  if (missed.length) return { pass: false, why: "missed", missed, word: null };
  const negation = NEGATIONS.find((w) => holds(have, w));
  if (negation) return { pass: false, why: "negated", missed, word: negation };
  const excluded = (expect.not ?? []).find((w) => holds(have, w));
  if (excluded) return { pass: false, why: "excluded", missed, word: excluded };
  const taken = new Set(expect.next.flat().flatMap((w) => covered(have, w)));
  if (have.length < NEXT_MIN_WORDS || taken.size > have.length * NEXT_MAX_SHARE) return { pass: false, why: "salad", missed, word: null };
  return { pass: true, why: null, missed, word: null };
}

/**
 * @typedef {{ case: string, reader: string, answer: string }} Answer
 * @typedef {{ reader: string, pass: boolean, why: "malformed" | "missed" | "negated" | "excluded" | "salad" | null, missed: string[][], word: string | null, unclear: string | null }} ReaderScore
 * @typedef {{ id: string, goal: string | null, pass: boolean, unmeasured: string | null, readers: ReaderScore[] }} CaseScore
 *   `unmeasured`: why the case was handed out and not measured (no answer, too few readers); such a case never passes
 */

/**
 * The answers file: a JSON list of { case, reader?, answer }, `answer` the reader's three lines as given. Refused whole
 * when it does not parse, is no list, holds an entry of another shape, or names no case.
 * @param {string} text
 * @returns {{ answers: Answer[], problem: string | null }}
 */
export function parseAnswers(text) {
  /** @type {unknown} */
  let raw;
  try {
    raw = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    return { answers: [], problem: "the answers file does not parse as JSON" };
  }
  if (!Array.isArray(raw) || !raw.length) return { answers: [], problem: 'the answers file must be a non-empty list of { "case", "reader", "answer" }' };
  /** @type {Answer[]} */
  const answers = [];
  for (const [i, a] of raw.entries()) {
    const ok = isObject(a) && Object.keys(a).every((k) => ["case", "reader", "answer"].includes(k)) && typeof a.case === "string" && typeof a.answer === "string" && (a.reader === undefined || plain(a.reader, ID_MAX));
    if (!ok) return { answers: [], problem: `answer ${i + 1} must be { "case": <id>, "reader"?: <name>, "answer": <the three lines> }` };
    answers.push({ case: /** @type {string} */ (a.case), reader: /** @type {string | undefined} */ (a.reader) ?? `reader ${i + 1}`, answer: /** @type {string} */ (a.answer) });
  }
  return { answers, problem: null };
}

/** Readers a release run's score needs: release step 3. */
export const RELEASE_READERS = 3;

/**
 * The ids pick handed out, from its --json output: refused whole when it does not parse or is not `{ cases: [{ id }] }`
 * with at least one case. `release`: pick --release printed it (perCycle null).
 * @param {string} text
 * @returns {{ ids: string[], problem: string | null, release: boolean }}
 */
export function parsePicked(text) {
  /** @type {unknown} */
  let raw;
  try {
    raw = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    return { ids: [], problem: "the picked file does not parse as JSON", release: false };
  }
  const list = isObject(raw) ? raw.cases : undefined;
  if (!Array.isArray(list) || !list.length || !list.every((c) => isObject(c) && typeof c.id === "string")) return { ids: [], problem: "the picked file must be what first-read pick --json printed, with at least one case", release: false };
  // pick --release prints perCycle null: its score needs RELEASE_READERS readers.
  return { ids: [...new Set(list.map((c) => /** @type {string} */ (/** @type {any} */ (c).id)))], problem: null, release: /** @type {any} */ (raw).perCycle === null };
}

/**
 * Each handed-out case scored. An answer passes when parseAnswer reads it and judgeNext passes its Next; a malformed
 * answer fails. A case passes when it has answers from at least `readers` distinct reader names (a name given twice
 * counts once) and every answer passes; a case with no answer, or with fewer readers, is unmeasured and never passes.
 * `unknown`: case ids of answers that were not handed out, which the caller refuses.
 * @param {Case[]} cases @param {Answer[]} answers @param {string[]} handedOut @param {number} readers
 * @returns {{ scores: CaseScore[], unknown: string[] }}
 */
export function scoreAnswers(cases, answers, handedOut, readers) {
  const byId = new Map(cases.map((c) => [c.id, c]));
  const out = new Set(handedOut);
  const unknown = [...new Set(answers.filter((a) => !out.has(a.case) || !byId.has(a.case)).map((a) => a.case))];
  /** @type {CaseScore[]} */
  const scores = [];
  for (const id of handedOut) {
    const c = byId.get(id);
    if (!c) continue;
    const mine = answers.filter((a) => a.case === id);
    const judged = mine.map((a) => {
      const parsed = parseAnswer(a.answer);
      if (parsed === null) return { reader: a.reader, pass: false, why: /** @type {const} */ ("malformed"), missed: [], word: null, unclear: null };
      const v = judgeNext(parsed.next, c.expect);
      return { reader: a.reader, pass: v.pass, why: v.why, missed: v.missed, word: v.word, unclear: parsed.unclear };
    });
    const distinct = new Set(mine.map((a) => a.reader)).size;
    const unmeasured = !mine.length ? "no answer" : distinct < readers ? `${distinct} of ${readers} readers` : null;
    scores.push({ id, goal: c.goal, pass: unmeasured === null && judged.every((r) => r.pass), unmeasured, readers: judged });
  }
  return { scores, unknown };
}

/**
 * Append the closing's first-read result for a cycle to the metrics log, a line of its own (`kind: "first-read"`): the
 * budget's and the audit's readers keep only their own kind. A later record of the same cycle is the one read. `read`:
 * the measured cases (an unmeasured one stays due), which pick's rotation reads (lastReads).
 * @param {string} cwd @param {string} metricsLog `paths.metricsLog`
 * @param {{ cycle: number, date: string, commit: string, scores: CaseScore[] }} at
 */
export function recordFirstRead(cwd, metricsLog, { cycle, date, commit, scores }) {
  const entry = {
    kind: "first-read",
    cycle,
    date,
    commit,
    run: scores.length,
    passed: scores.filter((s) => s.pass).length,
    failed: scores.filter((s) => !s.pass && s.unmeasured === null).map((s) => s.id),
    unmeasured: scores.filter((s) => s.unmeasured !== null).map((s) => s.id),
    // Only a measured case counts as read: one left unmeasured stays due for the next pick.
    read: scores.filter((s) => s.unmeasured === null).map((s) => s.id),
  };
  writeState(cwd, resolve(cwd, metricsLog), JSON.stringify(entry) + "\n", "append", { sole: true });
  return entry;
}

/** The first-read records of a metrics log, oldest first, each whose counts are whole numbers with passed at most run. @param {string} cwd @param {string} metricsLog */
function firstReadRecords(cwd, metricsLog) {
  return logLines(readRegular(cwd, resolve(cwd, metricsLog)))
    .map((l) => l.value)
    .filter((v) => v !== null && typeof v === "object" && v.kind === "first-read" && Number.isSafeInteger(v.cycle) && Number.isSafeInteger(v.run) && Number.isSafeInteger(v.passed) && v.passed >= 0 && v.passed <= v.run);
}

/**
 * The newest first-read record of a cycle in the metrics log, or null when none is there. A record whose counts are not
 * whole numbers with passed at most run is not one. `unmeasured`: how many handed-out cases it could not measure.
 * @param {string} cwd @param {string} metricsLog
 * @param {number} cycle
 * @returns {{ passed: number, run: number, unmeasured: number } | null}
 */
export function readFirstRead(cwd, metricsLog, cycle) {
  const last = firstReadRecords(cwd, metricsLog).filter((v) => v.cycle === cycle).at(-1);
  return last ? { passed: last.passed, run: last.run, unmeasured: Array.isArray(last.unmeasured) ? last.unmeasured.length : 0 } : null;
}

/**
 * Each case's last read cycle, from the records' `read` lists (a record written before the field names only its failed
 * cases as read).
 * @param {string} cwd @param {string} metricsLog
 * @returns {Map<string, number>}
 */
export function lastReads(cwd, metricsLog) {
  /** @type {Map<string, number>} */
  const at = new Map();
  for (const v of firstReadRecords(cwd, metricsLog)) {
    const ids = Array.isArray(v.read) ? v.read : Array.isArray(v.failed) ? v.failed : [];
    for (const id of ids) if (typeof id === "string" && (at.get(id) ?? -1) < v.cycle) at.set(id, v.cycle);
  }
  return at;
}
