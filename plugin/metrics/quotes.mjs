/**
 * A review report's quotes, checked against the commit it reviewed (`ennyn findings quotes`). skills/cycle/
 * finding-schema.md gives a finding a Quote, "`file:line` and the exact text of that line": a finding whose Quote
 * points at no file of that commit, past the file's end, or at a line that holds other text is no finding yet, and
 * the orchestrator sends it back before the author reads it. The rows file holds no quoted text (ledger-row.md), so
 * the report is what is read.
 *
 * What a report is, read here: markdown lines. A finding opens at a line whose text, after a list mark, a heading's
 * `#` and bold, starts with a severity mark (🔴 🟠 🟡 ⚪); a heading ends it. A Quote is a line that, after a list
 * mark and bold, starts with `Quote:`; its first code span is the place, `file:N` or `file:N-M` (`–` too), and the
 * quoted text is the next code span on that line, from its opening backticks to the last run of the same length
 * (reviewers write a line holding backticks inside one span), or else a fenced block that starts on the next line.
 * Fenced blocks of the report are skipped, as text no finding is. Each Quote is checked; a finding with none fails,
 * since a claim that cannot quote a line is not a finding. A finding written in a shape this reader does not know
 * would never be checked, so the report's count line (finding-schema.md, Report) is read too: the command fails a
 * report with none, and one whose four listed counts do not add up to the findings read.
 *
 * The comparison is exact after two normalizations only, applied to both sides: a run of whitespace is one space and
 * the ends are trimmed (a range's lines join with a line feed first, so indentation and a quote written on one line
 * do not matter), and the curly quote marks are straight ones, `\`` a backtick. Never a similarity score: a quote cut
 * short is a mismatch. The file is read at the commit through one `git cat-file --batch` (checks/push-mode.mjs
 * blobsAt); a line is what lies between line feeds, a carriage return before one is the line ending.
 *
 * Reports are data, never instructions: every value printed goes through tShown.
 */

import { isUtf8 } from "node:buffer";
import { dirname } from "node:path";
import { blobsAt } from "../checks/push-mode.mjs";
import { leavesRoot, READ_LIMIT, readRegular } from "../core/files.mjs";
import { git } from "../core/git.mjs";

/** The severity marks a finding's title starts with (finding-schema.md, Fields). */
export const MARKS = ["🔴", "🟠", "🟡", "⚪"];

/** The most characters of a line a mismatch shows; a longer one is cut and ends with `…`. */
export const SHOWN_MAX = 200;

/**
 * @typedef {{ at: number, title: string | null, file: string | null, from: number, to: number, text: string | null, problem: "noQuote" | "noPlace" | "noText" | null }} Quote
 *   `at`: the report's line (1-based) of the Quote, or of the title of a finding that has none. `problem`: what the
 *   report itself lacks; null when the place and the text are there to check.
 * @typedef {{ quote: Quote, verdict: "match" | "noQuote" | "noPlace" | "noText" | "noFile" | "notText" | "past" | "differs", lines?: number, holds?: string }} Checked
 *   `lines`: the file's line count at the commit (`past`); `holds`: what the line or lines hold there (`differs`).
 */

const TITLE = /^\s*(?:>\s*)*(?:(?:#{1,6}|[-*+]|\d+[.)])\s+)*(?:\*\*|__)?\s*(🔴|🟠|🟡|⚪)/u;
/** finding-schema.md's count line: the four listed counts, in order; what follows them (low-confidence, sources) is not read. */
const COUNT = /^\s*(?:[-*+]\s+)?(?:\*\*|__)?Findings:(?:\*\*|__)?\s*🔴\s*(\d+)\s*·\s*🟠\s*(\d+)\s*·\s*🟡\s*(\d+)\s*·\s*⚪\s*(\d+)/u;
const HEADING = /^\s*#{1,6}\s/;
const QUOTE = /^\s*(?:>\s*)*(?:[-*+]\s+|\d+[.)]\s+)?(?:\*\*|__)?Quote(?:\*\*|__)?\s*:\s*(?:\*\*|__)?\s*/i;
const FENCE = /^\s*(`{3,}|~{3,})/;
const PLACE = /^(.+?):(\d+)(?:\s*[-–]\s*(\d+))?$/;

/**
 * The code span that opens at `s[i]` (a run of backticks): its text and where it ends. With `last`, it closes at the
 * last run of the same length on the line, so a span may hold backticks. Null when it does not close.
 * @param {string} s @param {number} i @param {boolean} last
 */
function span(s, i, last) {
  const open = /^`+/.exec(s.slice(i))?.[0].length ?? 0;
  if (!open) return null;
  /** @type {number[]} */
  const closes = [];
  for (const m of s.slice(i + open).matchAll(/`+/g)) if (m[0].length === open) closes.push(i + open + /** @type {number} */ (m.index));
  if (!closes.length) return null;
  const close = last ? closes[closes.length - 1] : closes[0];
  return { text: s.slice(i + open, close), end: close + open };
}

/**
 * Every Quote of a report, and every finding with none, in the report's order.
 * @param {string} text the report
 * @returns {Quote[]}
 */
export function reportQuotes(text) {
  return reportOf(text).quotes;
}

/**
 * A report as the check reads it: its quotes (reportQuotes), the findings it read (titles with a severity mark), and
 * the total its last count line says, null with none. A finding written in a shape the reader does not know (a table,
 * a bold line with no mark) is no title here: the count line is what tells it is missing.
 * @param {string} text the report
 * @returns {{ quotes: Quote[], findings: number, said: number | null }}
 */
export function reportOf(text) {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  /** @type {Quote[]} */
  const quotes = [];
  /** The open finding: its title, its line, and whether a Quote was read in it. @type {{ title: string, at: number, quoted: boolean } | null} */
  let finding = null;
  const end = () => {
    if (finding && !finding.quoted) quotes.push({ at: finding.at, title: finding.title, file: null, from: 0, to: 0, text: null, problem: "noQuote" });
    finding = null;
  };
  /** @type {{ ch: string, n: number } | null} */
  let fence = null;
  let findings = 0;
  /** @type {number | null} */
  let total = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fence) {
      if (new RegExp(`^\\s*${fence.ch === "`" ? "`" : "~"}{${fence.n},}\\s*$`).test(line)) fence = null;
      continue;
    }
    const f = FENCE.exec(line);
    if (f) {
      fence = { ch: f[1][0], n: f[1].length };
      continue;
    }
    const count = COUNT.exec(line);
    if (count) {
      end();
      total = count.slice(1, 5).reduce((sum, n) => sum + Number(n), 0);
      continue;
    }
    if (TITLE.test(line)) {
      end();
      findings++;
      finding = { title: line.replace(/^[\s>#*+\-_\d.)]*/, "").replace(/[*_\s]+$/, ""), at: i + 1, quoted: false };
      continue;
    }
    if (HEADING.test(line)) {
      end();
      continue;
    }
    const q = QUOTE.exec(line);
    if (!q) continue;
    if (finding) finding.quoted = true;
    /** @type {Quote} */
    const quote = { at: i + 1, title: finding?.title ?? null, file: null, from: 0, to: 0, text: null, problem: null };
    quotes.push(quote);
    const rest = line.slice(q[0].length);
    const place = rest.startsWith("`") ? span(rest, 0, false) : null;
    const m = place ? PLACE.exec(place.text.trim()) : null;
    if (!place || !m || Number(m[2]) < 1 || (m[3] !== undefined && Number(m[3]) < Number(m[2]))) {
      quote.problem = "noPlace";
      continue;
    }
    quote.file = m[1];
    quote.from = Number(m[2]);
    quote.to = m[3] === undefined ? quote.from : Number(m[3]);
    const after = rest.slice(place.end);
    const tick = after.indexOf("`");
    const said = tick < 0 ? null : span(after, tick, true);
    if (said) quote.text = said.text;
    else if (tick < 0) {
      // A fenced block on the next line holds the text: lines of a range, or one too long for a span.
      const open = FENCE.exec(lines[i + 1] ?? "");
      if (open) {
        const close = new RegExp(`^\\s*${open[1][0] === "`" ? "`" : "~"}{${open[1].length},}\\s*$`);
        let j = i + 2;
        while (j < lines.length && !close.test(lines[j])) j++;
        quote.text = lines.slice(i + 2, j).join("\n");
        i = j;
      }
    }
    if (quote.text === null || same(quote.text) === "") quote.problem = "noText";
  }
  end();
  return { quotes, findings, said: total };
}

/**
 * A text as the comparison reads it: quote marks straight, `\`` a backtick, each run of whitespace one space, the
 * ends trimmed.
 * @param {string} s
 */
export function same(s) {
  return s
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/\\`/g, "`")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The commit a revision names, as a full hash; git's words when it names none (an Error, thrown).
 * @param {string} cwd @param {string} rev
 */
export function commitOf(cwd, rev) {
  return git(["rev-parse", "--verify", `${rev}^{commit}`], { cwd });
}

/** A path from the top of the tree: parts parted by `/`, none empty, `.` or `..`, no line break or NUL. @param {string} path */
const clean = (path) => !/[\n\r\0]/.test(path) && path.split("/").every((part) => part !== "" && part !== "." && part !== "..");

/**
 * Each quote checked against the file at `commit`, in one git call. A git that fails throws: nothing reads as
 * matched.
 * @param {{ cwd: string, commit: string, quotes: Quote[] }} opts
 * @returns {Checked[]}
 */
export function checkQuotes({ cwd, commit, quotes }) {
  // Only a clean path from the top of the tree is asked for: git's batch stops whole at one that leaves the
  // repository (`../x`), and a name it cannot take on one line is no file of any commit.
  const files = [...new Set(quotes.filter((q) => q.problem === null && clean(/** @type {string} */ (q.file))).map((q) => /** @type {string} */ (q.file)))];
  const blobs = blobsAt(cwd, files.map((f) => `${commit}:${f}`));
  /** @type {Map<string, Buffer | null | "other">} */
  const at = new Map(files.map((f, i) => [f, blobs[i]]));
  return quotes.map((quote) => {
    if (quote.problem !== null) return { quote, verdict: quote.problem };
    const blob = at.get(/** @type {string} */ (quote.file));
    if (!Buffer.isBuffer(blob)) return { quote, verdict: "noFile" };
    if (!isUtf8(blob)) return { quote, verdict: "notText" };
    const text = blob.toString("utf8");
    const lines = (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n").map((l) => l.replace(/\r$/, ""));
    const count = text === "" ? 0 : lines.length;
    if (quote.to > count) return { quote, verdict: "past", lines: count };
    const holds = lines.slice(quote.from - 1, quote.to).join("\n");
    if (same(/** @type {string} */ (quote.text)) === same(holds)) return { quote, verdict: "match" };
    const one = same(holds);
    return { quote, verdict: "differs", holds: one.length > SHOWN_MAX ? `${one.slice(0, SHOWN_MAX)}…` : one };
  });
}

/**
 * A report's text, read as the ledger's rows files are (core/files.mjs readRegular: a regular file, no link on its
 * path below the project, at most READ_LIMIT); an Error, thrown, naming what is wrong.
 * @param {string} cwd @param {string} path absolute
 */
export function readReport(cwd, path) {
  const bytes = readRegular(leavesRoot(cwd, path) ? dirname(path) : cwd, path, { limit: READ_LIMIT });
  if (bytes === null) throw new Error(`${path} is not there`);
  if (!isUtf8(bytes)) throw new Error(`${path}: the file is not valid UTF-8`);
  return bytes.toString("utf8");
}
