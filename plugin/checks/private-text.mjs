/**
 * Private text in what a commit brings (`security.privateText`): commit-check refuses a commit whose added lines, the
 * names of the files it adds, or its message hold a word of the clone's private list, a home directory path, an
 * e-mail address `commits.addresses` does not hold, or text shaped like a conversation with the user; and, in the
 * graph file, a node `source` the commit adds that names the user outside the closed provenance form. A refusal names
 * the place and the rule with a length, never the text it matched: a terminal, a log or an agent's transcript would
 * publish it again.
 *
 * The list of private words lives in the state dir (`paths.stateDir`, under `.git/`: never tracked), one SHA-256
 * digest a line, written by `ennyn private-text add` from stdin. A digest of a short word is reversed by trying a list
 * of names, so a digest in a tracked file names what it hides to anyone with such a list; the state dir keeps the
 * list on the machines that hold it, and a clone without the file checks no word: a second clone, a CI runner or a
 * fresh machine gets its own list, by hand. With `listExpected` on, such a clone is said on every commit and by doctor
 * (listMissing), never refused.
 * Words are matched as test/hygiene.test.mjs matches them (it imports literalHits): each word whole, in its parts
 * (`name.md`, `name-server`, `NAME_HOME`), in an identifier's pieces (`nameServer`, `name2`), in its ASCII runs and
 * less a Turkish suffix (`nameın`, `Şahinin`, `Namein`), exactly or in lower case. The suffix reading's reach is one
 * decision (stemsOf): a stem of fewer than four letters only less one suffix, an ASCII stem of five letters or more.
 *
 * Every rule reads two texts: the text as written and its view (textView), where string escapes are decoded (the one
 * set core/encoding.mjs gives secrets.mjs too: `"a\nname"`, `A`) and each run of characters outside ASCII is in
 * NFKC with the default-ignorable characters removed and Cyrillic and Greek look-alikes in a word with a Latin letter
 * as the Latin letter (a fullwidth, styled, ligature, zero-width, soft-hyphen or look-alike spelling reads as the plain
 * word). A hit in either is a hit, named at the span of the text as written: a list hashed
 * before the view (NFC) still matches, and a word added now is hashed in the view's form (literalEntry).
 *
 * The conversation shapes and the address exemptions are measured: the history kept from before the rewrite, every
 * added line, file name and message of its 348 commits, against the full read's findings and the rewrite's tables
 * (docs/evidence.md has the counts). A paraphrase of what the user said fits no shape and passes: the prose rule
 * against it stays.
 */

import { createHash } from "node:crypto";
import { join, posix } from "node:path";
import { unescaped } from "../core/encoding.mjs";
import { readRegular } from "../core/files.mjs";
import { resolveStateDir, stateRoot } from "../core/git.mjs";
import { shown, t } from "../core/i18n.mjs";
import { addressFold, commitRule } from "./commit-identity.mjs";
import { masked } from "./secrets.mjs";

/** @typedef {{ exact: Set<string>, folded: Set<string>, lengths?: Set<number>, sized?: Set<number>, unsized?: number }} Literals digests; `lengths`: of the strings hashed, to hash only words of those lengths, when every entry has one; `sized`: the lengths the entries that have one give; `unsized`: how many digests have no length */
/** @typedef {{ text: string, from: number[] | null, to: number[] | null }} Reading a text a rule reads; `from[i]`, `to[i]`: the span of the text as written its i-th code unit stands for (null: the text itself) */
/** @typedef {{ literals: Literals | null, home: boolean, addresses: string[] | null, conversation: boolean }} TextRules */
/** @typedef {"literal" | "home" | "address" | "conversation"} Rule */
/** @typedef {{ rule: Rule, at: number, end: number, length: number, shape?: string }} Hit `at`..`end`: the span to cut when shown; `length`: of what matched */

/**
 * A word as hygiene reads it: letters and digits, joined by `.`, `_` or `-`; a combining mark stays in its word, so a
 * letter written decomposed (`s` and U+0327) is read with the rest and composed (NFC) before it is hashed.
 */
const WORD = /[\p{L}\p{N}][\p{L}\p{M}\p{N}._-]*/gu;

/** A character no reader sees: a zero-width space or joiner, a soft hyphen, a bidi control, a variation selector. */
const IGNORABLE = /\p{Default_Ignorable_Code_Point}/gu;

/**
 * A character outside ASCII, or an ASCII one with marks after it, with its marks and the vowel and final jamo that
 * compose a Hangul syllable with it: a letter written decomposed (`s` and U+0327) is normalised whole. Nothing composes
 * across two of them, so each normalised alone is the text normalised whole, and a word in the view starts and ends
 * where it does in the text.
 */
const OUTSIDE = /[^\0-\x7f][\p{M}\u1160-\u11ff]*|[\0-\x7f]\p{M}+/gu;

/**
 * A reading with each ASCII stretch through `ascii` (one code unit for one) and each OUTSIDE character through `run`;
 * the code units it gives all stand for its span.
 * @param {Reading} r @param {(s: string) => string} ascii @param {(s: string) => string} run
 * @returns {Reading}
 */
function runWise(r, ascii, run) {
  /** @type {string[]} */
  const parts = [];
  /** @type {number[]} */
  const from = [];
  /** @type {number[]} */
  const to = [];
  const src = r.text;
  /** @param {number} a @param {number} b */
  const keep = (a, b) => {
    parts.push(ascii(src.slice(a, b)));
    for (let i = a; i < b; i++) from.push(r.from ? r.from[i] : i), to.push(r.to ? r.to[i] : i + 1);
  };
  let last = 0;
  for (const m of src.matchAll(OUTSIDE)) {
    keep(last, m.index);
    const n = run(m[0]);
    const end = m.index + m[0].length;
    const a = r.from ? r.from[m.index] : m.index;
    const b = r.to ? r.to[end - 1] : end;
    parts.push(n);
    for (let i = 0; i < n.length; i++) from.push(a), to.push(b);
    last = end;
  }
  keep(last, src.length);
  return { text: parts.join(""), from, to };
}

/**
 * The Cyrillic and Greek letters Unicode's confusables (UTS #39, confusables.txt) map to one ASCII letter, and
 * that letter: a Latin word spelled with look-alikes (a Cyrillic `\u0435` for `e`) reads as the Latin word. The
 * file maps capital iota, Cyrillic I and palochka to `l`; here they are `I`, the letter they stand for. Look-alikes of
 * other scripts are not folded. Only a word that mixes them with a Latin letter is folded (UTS #39's mixed-script
 * case): a word wholly in Cyrillic or Greek is that script's own word, and stays as written.
 */
const LOOKALIKE_FROM = "\u03b1\u0430\u0391\u0410\u042c\u0392\u0412\u03f2\u0441\u1c83\u03f9\u0421\u0501\u0435\u04bd\u0395\u0415\u03dc\u050c\u04bb\u04ba\u0397\u041d\u03b9\u0456\ua647\u03f3\u0458\u037f\u0408\u039a\u041a\u0399\u0406\u04cf\u04c0\u039c\u03fa\u041c\u039d\u03bf\u03c3\u043e\u1c82\u039f\u041e\u03c1\u03f1\u03f8\u0440\u03a1\u0420\u051b\u051a\u1d26\u0433\u0455\u0405\u03a4\u0422\u03c5\u03bd\u0475\u0474\u0461\u0448\u051d\u051c\u0445\u03a7\u0425\u03b3\u0443\u04af\u03a5\u03d2\u0423\u04ae\u0396";
const LOOKALIKE_TO = "aaAAbBBcccCCdeeEEFGhhHHiiijjJJKKIIlIMMMNooooOOppppPPqQrrsSTTuvvVwwwWxXXyyyYYYYZ";
const LOOKALIKES = new Map([...LOOKALIKE_FROM].map((c, i) => [c, LOOKALIKE_TO[i]]));
const LOOKALIKE = new RegExp(`[${LOOKALIKE_FROM}]`, "gu");

/** A run of letters, marks and digits, the unit a look-alike is judged in, and a Latin letter in it. */
const LETTERS = /[\p{L}\p{M}\p{N}]+/gu;
const LATIN = /\p{Script=Latin}/u;

/**
 * A text with each look-alike (LOOKALIKES) as its ASCII letter, in each run of letters that also holds a Latin one;
 * one code unit for one, so a reading's spans stand. @param {string} s
 */
const unmixed = (s) => {
  LOOKALIKE.lastIndex = 0;
  if (!LOOKALIKE.test(s)) return s;
  return s.replace(LETTERS, (w) => (LATIN.test(w) ? w.replace(LOOKALIKE, (c) => /** @type {string} */ (LOOKALIKES.get(c))) : w));
};

/** The normal form of a run: NFKC, with the default-ignorable characters removed. @param {string} s */
const normal = (s) => s.replace(IGNORABLE, "").normalize("NFKC");

/**
 * The view of a text every rule reads beside it: string escapes decoded (core/encoding.mjs, unescaped), then each run
 * outside ASCII (OUTSIDE) in its normal form, and a look-alike in a word that mixes it with Latin as the Latin letter
 * (unmixed); null when it is the text (no backslash, nothing outside ASCII, or nothing changed).
 * @param {string} text
 * @returns {Reading | null}
 */
export function textView(text) {
  if (!/[\\\u0080-\uffff]/.test(text)) return null;
  // The rules of one line read it one after another: the last view is kept.
  if (lastView.text !== text) {
    const decoded = unescaped(text);
    const view = runWise(decoded ?? { text, from: null, to: null }, (s) => s, normal);
    // Look-alikes after the normal form, judged by the word they stand in (unmixed).
    view.text = unmixed(view.text);
    lastView = { text, view: view.text === text ? null : view };
  }
  return lastView.view;
}
/** @type {{ text: string | null, view: Reading | null }} */
let lastView = { text: null, view: null };

/** The texts a rule reads: the text as written, and its view when that differs. @param {string} text @returns {Reading[]} */
const readings = (text) => {
  const view = textView(text);
  return view ? [{ text, from: null, to: null }, view] : [{ text, from: null, to: null }];
};

/**
 * The hits of `find` in every reading of a text, each at the span of the text as written, once per rule, shape and
 * span, in order.
 * @param {string} text @param {(s: string) => Hit[]} find
 * @returns {Hit[]}
 */
function everyReading(text, find) {
  /** @type {Map<string, Hit>} */
  const out = new Map();
  for (const r of readings(text)) {
    for (const h of find(r.text)) {
      const at = r.from ? r.from[h.at] : h.at;
      const end = r.to ? r.to[h.end - 1] : h.end;
      const key = `${h.rule}:${h.shape ?? ""}:${at}:${end}`;
      if (!out.has(key)) out.set(key, { ...h, at, end });
    }
  }
  return [...out.values()].sort((a, b) => a.at - b.at || a.end - b.end);
}

/**
 * A home directory: /Users/<name> or /home/<name>, C:\Users\ with any number of backslashes (prose, a JS string, JSON in
 * a string); at a word's start. One after a string's escape (`"a\n/Users/<name>"`) starts a word in the view.
 */
export const HOME_PATH = /(?<![\w.-])(\/(?:Users|home)\/[^\s/\\"'`<>]+|[A-Za-z]:\\+Users\\+[^\s\\"']+)/gu;

/** @param {string} s */
export const digest = (s) => createHash("sha256").update(s).digest("hex");

/**
 * A word in the one case `folded` entries are kept in: NFC, the four Turkish i's (I, ı, İ, i) as `i`, then lower
 * case, an `i` with a combining dot above as `i` (what `toLowerCase` makes of `İ`). `toLowerCase` alone keeps `ı` apart
 * from `I` and turns `İ` into `i` and a combining dot. A word with its
 * diacritics dropped (`isivetrup` for `ışıvetrup`) is another word.
 * @param {string} s
 */
export const foldCase = (s) => s.normalize("NFC").replace(/[Iıİ]/g, "i").toLowerCase().replace(/i\u0307/g, "i");

/**
 * Where an identifier joins two words: a lower-case letter then a capital (`nameServer`), a run of capitals then a
 * capitalised word (`NAMEConfig`), a letter beside a digit (`name2`, `v2name`). Each side one character, so a long run
 * of combining marks costs no rescan; a mark counts as the letter it sits on.
 */
const JOINS = /(?<=[\p{Ll}\p{M}])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})|(?<=[\p{L}\p{M}])(?=\p{N})|(?<=\p{N})(?=\p{L})/gu;
const JOINABLE = /\p{N}|.\p{Lu}/su;
/**
 * The most characters a run of an identifier's pieces is read as one word in, and the most pieces when the run's
 * length is no listed one: a digest with no length is read in runs of up to RUN_PIECES pieces, since hashing every run
 * of RUN_CHARS characters from each piece costs more than a tree of base64 runs can pay.
 */
const RUN_PIECES = 6;
const RUN_CHARS = 64;

/**
 * Turkish suffixes a name takes, written without the apostrophe (`Şahinin`, `İzmir'de` as `İzmirde`): case, with their
 * buffer letters, the plural, the possessive, `-ki`, `-ce`; taken off one after another (SUFFIX_DEPTH), as stemsOf
 * reads them: an ending that is none of these is a longer word (`Namees`).
 */
const SUFFIXES = [...new Set(["lerden", "lardan", "lerde", "larda", "lerin", "ların", "lerle", "larla", "leri", "ları", "lere", "lara", "daki", "deki", "taki", "teki", "nın", "nin", "nun", "nün", "dan", "den", "tan", "ten", "yla", "yle", "ler", "lar", "ın", "in", "un", "ün", "yı", "yi", "yu", "yü", "ya", "ye", "da", "de", "ta", "te", "la", "le", "ı", "i", "u", "ü", "a", "e", "ki", "ca", "ce", "ça", "çe", "imiz", "ımız", "umuz", "ümüz", "iniz", "ınız", "unuz", "ünüz", "im", "ım", "um", "üm", "sı", "si", "su", "sü", "na", "ne", "nda", "nde", "ndan", "nden"].map((x) => foldCase(x)))];
/** How many suffixes are taken off one after another: plural, possessive, case and `-ki` stack (`Şahinlerindeki`). */
const SUFFIX_DEPTH = 4;

/**
 * The fewest letters a stem keeps to be read less a stack of suffixes, and an ASCII run inside a part with a letter
 * outside ASCII to be read at all: a shorter one is read only as the part less one suffix (`ayın` for `Ay`). Two or three
 * letters stand in many ordinary words (`aynası` is `ay` less `-na` and `-sı`, `tanımlı` holds the run `tan`).
 */
const SHORT = 4;

/**
 * The fewest letters an ASCII part keeps at each suffix taken off (`Namein`, `Namelerinde`): a shorter ASCII name with
 * an ASCII ending is an ordinary English word as often (`done`, `same`, `time` for `Don`, `Sam`, `Tim`).
 */
const ASCII_STEM = 5;

/** The suffixes by their last letter. @type {Map<string, string[]>} */
const BY_LAST = new Map();
for (const x of SUFFIXES) BY_LAST.set(x[x.length - 1], [...(BY_LAST.get(x[x.length - 1]) ?? []), x]);

/**
 * The lengths of the stems a part is read as, less a stack of suffixes (SUFFIXES, up to SUFFIX_DEPTH): each stem one
 * suffix shorter than the last, each once. A part with a letter outside ASCII keeps two letters, and a stem of fewer
 * than SHORT only with one suffix off; an ASCII part keeps ASCII_STEM letters at each step.
 * @param {string} part @param {boolean} wide whether the part holds a letter outside ASCII
 * @returns {number[]}
 */
function stemsOf(part, wide) {
  const min = wide ? 2 : ASCII_STEM;
  const f = foldCase(part);
  // Folded one code unit for one (composed already, no dotted i): each suffix is compared in place, found by its last
  // letter; else each slice is folded alone.
  const aligned = f.length === part.length && part === part.normalize("NFC");
  /** @type {number[]} */
  const out = [];
  /** @type {Set<number>} */
  const seen = new Set();
  let stems = [part.length];
  for (let d = 0; d < SUFFIX_DEPTH && stems.length; d++) {
    /** @type {number[]} */
    const next = [];
    for (const len of stems) {
      for (const x of aligned ? (BY_LAST.get(f[len - 1]) ?? []) : SUFFIXES) {
        const stem = len - x.length;
        if (stem < min || seen.has(stem)) continue;
        if (aligned ? !f.startsWith(x, stem) : foldCase(part.slice(stem, len)) !== x) continue;
        const short = part.slice(0, stem).normalize("NFC").length < SHORT;
        if (short && d > 0) continue;
        seen.add(stem);
        out.push(stem);
        if (!short) next.push(stem);
      }
    }
    stems = next;
  }
  return out;
}

/** A word with its trailing `.`, `_` and `-` off, a character at a time: a run of them inside costs its length once. @param {string} w */
const trimMarks = (w) => {
  let end = w.length;
  while (end > 0 && (w[end - 1] === "." || w[end - 1] === "_" || w[end - 1] === "-")) end--;
  return w.slice(0, end);
};

/**
 * The listed words a text holds, in every reading (everyReading: as written and its view): each word whole, in its
 * parts, in an identifier's pieces (JOINS), in its ASCII runs and less a Turkish suffix (stemsOf) (a suffix written
 * without its apostrophe), composed (NFC), compared as written with `exact` and folded (foldCase) with `folded`. One
 * hit for each place a candidate stands.
 * @param {string} text @param {Literals} list
 * @returns {Hit[]}
 */
export const literalHits = (text, list) => everyReading(text, (s) => wordHits(s, list));

/** literalHits in one reading. @param {string} text @param {Literals} list @returns {Hit[]} */
function wordHits(text, list) {
  /** @type {Hit[]} */
  const out = [];
  // The lengths a run past RUN_PIECES pieces is hashed at.
  const longRuns = list.lengths ?? list.sized;
  for (const m of text.matchAll(WORD)) {
    const word = trimMarks(m[0]);
    /**
     * Each candidate hashed once, with every place it stands in the word: a word written twice in one (`name-name`)
     * is two hits, so a name shown with its hits cut keeps neither. @type {Map<string, Set<number>>}
     */
    const at = new Map();
    const add = (/** @type {string} */ w, /** @type {number} */ i) => at.set(w, (at.get(w) ?? new Set()).add(i));
    add(word, 0);
    for (const p of word.matchAll(/[^._-]+/g)) {
      const base = p.index;
      add(p[0], base);
      // A join needs a digit, or a capital past the first letter: most parts hold neither, and skip the search.
      const cuts = [0, ...(JOINABLE.test(p[0]) ? [...p[0].matchAll(JOINS)].map((j) => /** @type {number} */ (j.index)) : []), p[0].length];
      // Each run of adjacent pieces, a listed word with a join of its own too (`name42` in `name42Config`), up to
      // RUN_CHARS characters from each start, past RUN_PIECES pieces only at a listed length: linear in the part.
      for (let a = 0; cuts.length > 2 && a < cuts.length - 1; a++) {
        for (let b = a + 1; b < cuts.length && cuts[b] - cuts[a] <= RUN_CHARS; b++) {
          if (a === 0 && b === cuts.length - 1) continue;
          if (b - a > RUN_PIECES && !longRuns?.has(cuts[b] - cuts[a])) continue;
          add(p[0].slice(cuts[a], cuts[b]), base + cuts[a]);
        }
      }
      // A part with a letter outside ASCII: its ASCII runs of SHORT letters or more, and the part less suffixes (stemsOf).
      const wide = /[^\0-\x7f]/.test(p[0]);
      for (const r of p[0].matchAll(/[A-Za-z0-9]+/g)) if (!wide || r[0].length >= SHORT) add(r[0], base + r.index);
      if (wide || p[0].length > ASCII_STEM) for (const len of stemsOf(p[0], wide)) add(p[0].slice(0, len), base);
    }
    for (const [w, places] of at) {
      const nfc = w.normalize("NFC");
      const low = foldCase(w);
      if (list.lengths && !list.lengths.has(nfc.length) && !list.lengths.has(low.length)) continue;
      if (!list.exact.has(digest(nfc)) && !list.folded.has(digest(low))) continue;
      for (const i of places) out.push({ rule: "literal", at: m.index + i, end: m.index + i + w.length, length: w.length });
    }
  }
  return out;
}

/** @param {string} text @returns {Hit[]} */
export const homeHits = (text) =>
  everyReading(text, (s) => [...s.matchAll(HOME_PATH)].map((m) => ({ rule: /** @type {Rule} */ ("home"), at: m.index, end: m.index + m[0].length, length: m[0].length })));

/**
 * An e-mail address: a local part that starts the word (after a space or a mark; after a backslash only in the view,
 * where an escape such as `\n` in a quoted string is decoded: `\n@a.md` is no address), a domain whose last label is letters. The local part may end in
 * bracketed words, as a GitHub app's noreply address does with one (`<id>+<app>[bot]@users.noreply.github.com`); a bracket
 * anywhere else is no part of it, so `[a@x.test]` reads as `a@x.test`.
 */
const ADDRESS = /(?<=^|[^\w.%+\\-])[A-Za-z0-9._%+-]+(?:\[[A-Za-z0-9._-]+\])*@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![\w-])/g;

/** The names RFC 2606 (sections 2, 3) and RFC 6761 (6.2-6.5) reserve for tests and examples, and every name below them. */
const RESERVED = /(?:^|\.)(?:test|example|invalid|localhost|example\.com|example\.net|example\.org)$/i;

/**
 * A domain that names no mail host: a last label that is a file's extension and no mail host's (`logo@2x.png`,
 * `icon@1.5x.webp`, `.md`, `.js`; `.md` is also a country's, and an address there is missed; a density on a mail host,
 * `<name>@2x.com`, is an address), or `openssh.com`, under which OpenSSH names its algorithms
 * (`chacha20-poly1305@openssh.com`, `sk-ssh-ed25519@openssh.com`: RFC 4251, section 6).
 */
const NOT_MAIL_HOST = /^(?:.*\.(?:png|jpe?g|gif|webp|svg|avif|heic|heif|jxl|ico|bmp|tiff?|md|mdx|js|mjs|cjs|ts|tsx|jsx|json|css|scss|html?|txt)$|openssh\.com$)/i;

/**
 * Whether an address match is no mailbox: a URL's user (`https://tok@host/`, `git+ssh://git@host/o/r`), a host
 * followed by a path (`git@host:o/r`, scp's form; `user:pw@host/o/r`), or a domain that names no mail host.
 * @param {string} text @param {number} at @param {number} end @param {string} domain
 */
const notMailbox = (text, at, end, domain) => NOT_MAIL_HOST.test(domain) || /:\/\/[^\s/@]*$/.test(text.slice(Math.max(0, at - 512), at)) || /^(?::[\w~./-]|\/)/.test(text.slice(end, end + 2));

/**
 * The addresses a text holds that `allowed` does not, as written and in its view (textView), folded by commits.addresses'
 * own fold (addressFold), past reserved names and what is no mailbox.
 * @param {string} text @param {string[]} allowed folded, as commitRule gives them
 * @returns {Hit[]}
 */
export function addressHits(text, allowed) {
  const view = textView(text);
  if (!view) return addressesIn(text, allowed);
  /** @type {Map<string, Hit>} */
  const out = new Map(addressesIn(text, allowed).map((h) => [`${h.at}:${h.end}`, h]));
  for (const h of addressesIn(view.text, allowed)) {
    let at = /** @type {number[]} */ (view.from)[h.at];
    const end = /** @type {number[]} */ (view.to)[h.end - 1];
    // Right after an escape the written letters may be the address's own (`x\bob@…` is `bob@…` or `\b` and `ob@…`): read
    // whole, from the escape's letter, and let through when either spelling is allowed or no mailbox.
    const before = h.at - 1;
    if (before >= 0 && /** @type {number[]} */ (view.to)[before] === at && text[/** @type {number[]} */ (view.from)[before]] === "\\") {
      let letter = /** @type {number[]} */ (view.from)[before];
      while (text[letter] === "\\") letter++;
      const written = ` ${text.slice(letter, end)}`;
      const ends = (/** @type {{ index: number, 0: string } | Hit} */ m) => ("end" in m ? m.end : m.index + m[0].length) === written.length;
      if ([...written.matchAll(ADDRESS)].some(ends) && !addressesIn(written, allowed).some(ends)) continue;
      at = letter;
    }
    const key = `${at}:${end}`;
    if (!out.has(key)) out.set(key, { ...h, at, end });
  }
  return [...out.values()].sort((a, b) => a.at - b.at || a.end - b.end);
}

/** addressHits in one reading. @param {string} text @param {string[]} allowed @returns {Hit[]} */
function addressesIn(text, allowed) {
  /** @type {Hit[]} */
  const out = [];
  for (const m of text.matchAll(ADDRESS)) {
    const end = m.index + m[0].length;
    const domain = m[0].slice(m[0].indexOf("@") + 1);
    if (RESERVED.test(domain) || notMailbox(text, m.index, end, domain)) continue;
    if (allowed.includes(addressFold(m[0]))) continue;
    out.push({ rule: "address", at: m.index, end, length: m[0].length });
  }
  return out;
}

/** The closed provenance form a graph node names the user in (skills/cycle/report-formats.md, **An ask of the user**). */
const FORM = String.raw`(?:the )?user, \d{4}-\d{2}-\d{2}: (?:a request|approved|left to the session)`;

/** A mark that opens a quote: straight, curly, or a code span's. */
const OPENS = String.raw`["“‘'\x60]`;

/** A quote that opens words: the mark, then a letter or a digit. A quote then `,`, `}` or the end closes a string. */
const OPENING = String.raw`\s*${OPENS}[\w\u00C0-\uFFFF]`;

/**
 * Where the form ends, in a value and in a line: the end, `;`, a `.` before a space or the end, a clarification marker.
 * None with a quote right after it: a quote there is the user's words after the label (`…: a request; "<words>"`).
 * The rest of the text after an end is read as any text is: for the user named again and for every shape.
 */
const ENDS = String.raw`\s*$|\s*;(?!${OPENING})|\.(?:$|\s(?!${OPENING}))|\s+\[NEEDS CLARIFICATION:`;

/** The form in a value (a graph source, parsed). */
const CLOSED_VALUE = new RegExp(`${FORM}(?=${ENDS})`, "iy");

/**
 * The form in a value that opened a bracket before it (`(the user, <date>: a request)`): the bracket's close ends it too.
 * A quote after the close is the line reading's to refuse (closedSource reads the value's shapes as a line's).
 */
const CLOSED_BRACKETED = new RegExp(`${FORM}(?=${ENDS}|\\s*[)\\]])`, "iy");

/**
 * The form in a line of a file, where the value sits in its quotes or a code span: also a bracket's close, and a quote
 * or a code span closed right after the label (`",`, `` ` in the node``, `."`), each but with a quote opening after it.
 */
const CLOSED_LINE = new RegExp(`${FORM}(?=${ENDS}|\\s*[)\\]](?!${OPENING})|\\.?\\\\?["'\x60’”](?!${OPENING}))`, "iy");

/**
 * The user named in a source: `user` (`the user`, `user's`, `User`), never `users` or `user-…`. The name is an
 * attribution when it opens the closed form, or when what stands at it says who asked: a mark after it (`user:`,
 * `user,`, a bracketed date), a verb or noun of asking or deciding after it (`user asked`, `the user's call`,
 * `user request`), `by`, `from` or `per` before it (`requested by user`, `per the user`), or a date within the clause after it. None of these
 * holds for a role: a user in general (`a user`, `per user`, `each user`), the user as the object of a verb (`asks the
 * user:`, `waits for the user,`), or what the user has (`from the user's own machine`).
 */
const NAMED = /\buser(?:'s)?\b(?!-)/gi;
const MARKED = /^(?:'s)?\s*(?::|,|\(\s*\d{4}-\d{2}-\d{2})/;
const ASKING = /^(?:'s)?\s+(?:ask|asks|asked|request|requests|requested|want|wants|wanted|say|says|said|word|words|call|decision|decided|delegation|delegated|choice|chose|rule|left|prefers?|preferred|declined|approved|agreed|told|typed|messages?)\b/i;
const BY = /\b(?:by|from|per)\s+(?:the\s+)?$/i;
const DATED_AFTER = /^[^.;\n]{0,40}?\b\d{4}-\d{2}-\d{2}\b/;
const GENERIC = /\b(?:a|an|any|each|every|one|per|no|some)\s+$/i;
const OBJECT = /\b(?:asks?|asked|asking|prompts?|prompted|tells?|told|shows?|showed|gives?|gave|lets?|warns?|warned|notif(?:y|ies|ied)|for|to|with)\s+(?:the\s+)?$/i;

/**
 * Whether a graph source names the user as its provenance only in the closed form: every attribution (NAMED) opens
 * the form, and the source holds no conversation shape. A role is no provenance.
 * @param {string} text
 */
export function closedSource(text) {
  // A curly apostrophe is the straight one (`the user’s call`), one character for one.
  const source = text.replace(/\u2019/g, "'");
  for (const m of source.matchAll(NAMED)) {
    const before = source.slice(Math.max(0, m.index - 24), m.index);
    // The form opens with `the` or without it, so it is tried where `user` stands; a bracket before it may close it.
    const closed = /[([]\s*(?:the\s+)?$/i.test(before) ? CLOSED_BRACKETED : CLOSED_VALUE;
    closed.lastIndex = m.index;
    if (closed.test(source)) continue;
    if (GENERIC.test(before)) continue;
    const after = source.slice(m.index + 4);
    const owned = after.startsWith("'s");
    if ((MARKED.test(after) && !OBJECT.test(before)) || ASKING.test(after) || (BY.test(before) && !owned) || DATED_AFTER.test(after)) return false;
  }
  // A shape the attributions above leave (the user's messages counted). Each shape that opens with the user is one of them
  // first, so the line's ending of the form, read here, decides nothing the value's has not.
  return !conversationHits(source).length;
}

const SPACE = /\s/;

/**
 * Whether a clause starts at `i`: a line's start (spaces and a list marker before it), after a mark that ends a sentence
 * and a space, right after a mark that opens a quote or a bracket, after a dash between spaces. A walk back over the
 * spaces before `i`, once a match: the spaces before one match lie after the one before it, so a line costs its length.
 * @param {string} text @param {number} i
 */
function clauseStart(text, i) {
  let j = i;
  while (j > 0 && SPACE.test(text[j - 1])) j--;
  if (j === 0) return true;
  const c = text[j - 1];
  if (j === i) return "\"'“‘([".includes(c);
  if (".;:!?".includes(c)) return true;
  if (i >= 3 && "—–".includes(text[i - 2]) && SPACE.test(text[i - 3])) return true;
  if (!"-*>".includes(c)) return false;
  let k = j - 1;
  while (k > 0 && SPACE.test(text[k - 1])) k--;
  return k === 0;
}

/**
 * Conversation shapes, each bound to a structure (docs/evidence.md counts them on the pre-rewrite history):
 * `dated`: the user and a date in one clause, in any order, outside the closed form; `act`: the user as a clause's subject with a
 * verb of asking, deciding or saying in the past; `word`: the user's word, ask or decision named as a step's reason; `messages`: the
 * user's messages counted or quoted; `speaker`: a line opened by a speaker's label.
 */
const SHAPES = /** @type {[string, RegExp][]} */ ([
  ["dated", /\b(?:the )?user, \d{4}-\d{2}-\d{2}\b|\bthe user(?:'s)?\b[^.;\n"]{0,40}?\b\d{4}-\d{2}-\d{2}\b|\b\d{4}-\d{2}-\d{2},? the user\b/gi],
  // At a clause's start (clauseStart), read after the match.
  ["act", /the user (?:asked|wanted|said|declined|delegated|left|chose|moved|typed|told|preferred|decided|requested|insisted|wants|prefers)\b/gi],
  // `\s`, not a space: in the view, where `\b` reads as one, the pattern would be the shape it finds.
  ["word", /\b(?:on|by|at) the user's (?:word|ask|decision|request|delegation|rule)\b|\bthe user's\sdelegation\b/gi],
  ["messages", /\b(?:messages?|words) the user (?:typed|sent|wrote)\b|\bthe user's \d+ messages\b/gi],
  ["speaker", /^\s*(?:[-*>]\s*)*(?:\*\*|__)?(?:User|Human|Assistant|AI)(?:\*\*|__)?\s*:\s+\S/g],
]);

/**
 * The conversation shapes in one line as written, whole and split at its line breaks (a parsed value holds real ones),
 * and in each line of its view (textView, where an escaped `\n` is one): a speaker's label or a clause after one is at a
 * line's start.
 * @param {string} raw one line @returns {Hit[]}
 */
export function conversationHits(raw) {
  /** @type {Map<string, Hit>} */
  const out = new Map();
  /** @param {Hit} h */
  const put = (h) => out.has(`${h.shape}:${h.at}:${h.end}`) || out.set(`${h.shape}:${h.at}:${h.end}`, h);
  shapesIn(raw).forEach(put);
  const view = textView(raw);
  // The text as written split at its own line breaks too: a parsed value holds real ones and may have no view.
  for (const r of view ? [{ text: raw, from: null, to: null }, view] : [{ text: raw, from: null, to: null }]) {
    if (r === view || /[\n\r]/.test(raw)) {
      for (const line of r.text.matchAll(/[^\n\r]+/g)) {
        for (const h of shapesIn(line[0])) {
          const a = line.index + h.at;
          const b = line.index + h.end;
          put({ ...h, at: r.from ? r.from[a] : a, end: r.to ? r.to[b - 1] : b });
        }
      }
    }
  }
  return [...out.values()];
}

/** The conversation shapes in one reading of a line. @param {string} raw @returns {Hit[]} */
function shapesIn(raw) {
  // A curly apostrophe is the straight one, one character for one: the spans stand.
  const text = raw.replace(/\u2019/g, "'");
  /** @type {Hit[]} */
  const out = [];
  for (const [shape, re] of SHAPES) {
    for (const m of text.matchAll(re)) {
      if (shape === "act" && !clauseStart(text, m.index)) continue;
      if (shape === "dated" && /^(?:the )?user/i.test(m[0])) {
        CLOSED_LINE.lastIndex = m.index;
        if (CLOSED_LINE.test(text)) continue;
      }
      out.push({ rule: "conversation", shape, at: m.index, end: m.index + m[0].length, length: m[0].length });
    }
  }
  return out;
}

/**
 * Every hit of the rules that are on in one line of text.
 * @param {string} line @param {TextRules} rules
 * @returns {Hit[]}
 */
export function lineHits(line, rules) {
  return [
    ...(rules.literals ? literalHits(line, rules.literals) : []),
    ...(rules.home ? homeHits(line) : []),
    ...(rules.addresses ? addressHits(line, rules.addresses) : []),
    ...(rules.conversation ? conversationHits(line) : []),
  ];
}

/** @typedef {{ field: string, hits: Hit[] }} FieldHit */

/**
 * The private text in a parsed JSON value, field by field, under the rules a commit is held to: each string, in an
 * object's fields and an array's items at any depth, and each field's name, read as lineHits reads a line. A field is
 * named by its path (`fingerprint`, `class[0]`, `a.b`); a name that hits is named by where it stands
 * (`a field name in class[0]`), never as written. What `JSON.stringify` writes of the value is these strings: the
 * line a commit would stage holds nothing they do not.
 * @param {unknown} value @param {TextRules} rules @param {string} [path] the value's own path, "" for the whole
 * @returns {FieldHit[]}
 */
export function privateFields(value, rules, path = "") {
  if (typeof value === "string") {
    const hits = lineHits(value, rules);
    return hits.length ? [{ field: path, hits }] : [];
  }
  if (Array.isArray(value)) return value.flatMap((v, i) => privateFields(v, rules, `${path}[${i}]`));
  if (value === null || typeof value !== "object") return [];
  /** @type {FieldHit[]} */
  const out = [];
  for (const [key, v] of Object.entries(value)) {
    const hits = lineHits(key, rules);
    if (hits.length) out.push({ field: `a field name in ${path || "the row"}`, hits });
    // A name that hits is no name to show: its value is named by where the name stands.
    out.push(...privateFields(v, rules, hits.length ? `${path || "the row"}'s field of that name` : path ? `${path}.${key}` : key));
  }
  return out;
}

/**
 * The rules a commit is held to: the config's switches, the list of words (null: none read), and the allowed addresses
 * from commits.addresses, read through commitRule; with that list unset the address rule does not run, since every
 * address would be outside it.
 * @param {any} config @param {Literals | null} literals
 * @returns {TextRules}
 */
export function textRules(config, literals) {
  const p = config.security.privateText;
  return {
    literals: literals && (literals.exact.size || literals.folded.size) ? literals : null,
    home: p.home,
    addresses: (p.addresses && commitRule(config)?.addresses) || null,
    conversation: p.conversation,
  };
}

/** Whether any rule on a text is on. @param {TextRules} rules */
export const anyTextRule = (rules) => Boolean(rules.literals || rules.home || rules.addresses || rules.conversation);

/** The file of the list in the state dir. */
export const LITERALS_FILE = "private-literals";

/**
 * A line of the list: `exact` or `folded`, the length of the string hashed, its SHA-256. The length may be left out
 * (a digest from elsewhere, as those taken over from the hygiene test): then every word is hashed, and a run of an
 * identifier's pieces is read for such a digest up to RUN_PIECES pieces only. The same digest on a line with its
 * length (`private-text add` of the word again) gives it that length.
 */
const ENTRY = /^(exact|folded) (?:(\d{1,4}) )?([0-9a-f]{64})$/;

/**
 * The list from the file's text. A line that is no entry throws, naming its number: a list read in part is no list.
 * `#` lines and blank lines are passed over.
 * @param {string} text
 * @returns {Literals}
 */
export function parseLiterals(text) {
  /** @type {Literals} */
  const list = { exact: new Set(), folded: new Set(), lengths: new Set(), sized: new Set(), unsized: 0 };
  /** The digests with a length and with none, by kind (`exact 9f…`). */
  const withLength = new Set();
  const bare = new Set();
  text.split("\n").forEach((raw, i) => {
    const line = raw.replace(/\r$/, "").trim();
    if (!line || line.startsWith("#")) return;
    const m = ENTRY.exec(line);
    if (!m) throw new Error(`line ${i + 1} is not "exact|folded <length> <sha256>"`);
    (m[1] === "exact" ? list.exact : list.folded).add(m[3]);
    if (m[2] === undefined) bare.add(`${m[1]} ${m[3]}`);
    else {
      withLength.add(`${m[1]} ${m[3]}`);
      /** @type {Set<number>} */ (list.lengths).add(Number(m[2]));
      /** @type {Set<number>} */ (list.sized).add(Number(m[2]));
    }
  });
  list.unsized = [...bare].filter((d) => !withLength.has(d)).length;
  if (list.unsized) delete list.lengths;
  return list;
}

/** The list's file: in the state dir, which the main checkout and its worktrees share. @param {string} cwd @param {any} config */
export const literalsPath = (cwd, config) => join(resolveStateDir(cwd, config.paths.stateDir), LITERALS_FILE);

/**
 * The clone's list, null when it has none. A file that is there and cannot be read, or holds a line that is no
 * entry, throws: unread is never an empty list.
 * @param {string} cwd @param {any} config
 * @returns {Literals | null}
 */
export function readLiterals(cwd, config) {
  const path = literalsPath(cwd, config);
  const bytes = readRegular(stateRoot(cwd, path), path);
  return bytes === null ? null : parseLiterals(bytes.toString("utf8"));
}

/**
 * Whether the project expects a list (`security.privateText.listExpected`) and the clone's holds no entry: no file, or
 * one with no entry, which checks no word either. A list that cannot be read is no missing one: readLiterals throws,
 * and that is said on its own.
 * @param {any} config @param {Literals | null} literals
 */
export const listMissing = (config, literals) => config.security.privateText.listExpected === true && !(literals && (literals.exact.size || literals.folded.size));

/** The list's place as the config spells it (`<paths.stateDir>/private-literals`): a line names no machine's path. @param {any} config */
export const listShown = (config) => posix.join(String(config.paths.stateDir).replace(/\\/g, "/"), LITERALS_FILE);

/**
 * The entry for a word: one word as the matcher reads it (no space, no mark at its ends), else null, in the view's
 * normal form (NFKC, the default-ignorable characters removed, look-alikes in a word mixed with Latin: textView), which the view of a text is read in. `folded`
 * holds it in any case.
 * @param {string} word @param {boolean} fold
 */
export function literalEntry(word, fold) {
  const w = unmixed(normal(word.trim()));
  if (!/^[\p{L}\p{N}](?:[\p{L}\p{M}\p{N}._-]*[\p{L}\p{M}\p{N}])?$/u.test(w)) return null;
  const s = fold ? foldCase(w) : w;
  return `${fold ? "folded" : "exact"} ${s.length} ${digest(s)}`;
}

/**
 * JSON.parse with an error that quotes nothing of the text: V8's message shows the characters around the fault, which
 * may hold a private word. The line and column only, when the parser gives a position.
 * @param {string} text
 */
function parsed(text) {
  try {
    return JSON.parse(text);
  } catch (e) {
    const at = /\bposition (\d+)/.exec(String(/** @type {Error} */ (e).message));
    if (!at) throw new SyntaxError("it does not parse");
    const before = text.slice(0, Number(at[1])).split("\n");
    throw new SyntaxError(`it does not parse at line ${before.length}, column ${before[before.length - 1].length + 1}`);
  }
}

/** The graph's sources, in its open, done and declined lists. @param {string} text @param {any} config */
function sourcesOf(text, config) {
  const { exports: lists, fields } = config.graph;
  const data = parsed(text.replace(/^\uFEFF/, ""));
  /** @type {string[]} */
  const out = [];
  for (const name of [lists.open, lists.done, lists.declined]) {
    const list = data?.[name];
    if (!Array.isArray(list)) continue;
    for (const node of list) if (typeof node?.[fields.source] === "string") out.push(node[fields.source]);
  }
  return out;
}

/**
 * The sources a commit adds to the graph that name the user outside the closed form, each with the line its text
 * is on in the staged file (0 when it is not found as written there). Only a source HEAD's graph does not hold is
 * judged: an old node is not the commit's to fix. A staged graph that is no JSON throws (the commit's own content);
 * a HEAD graph that is none holds no source.
 * @param {string} staged @param {string | null} head @param {any} config
 * @returns {{ line: number, length: number }[]}
 */
export function sourceHits(staged, head, config) {
  /** @type {Set<string>} */
  let before = new Set();
  try {
    if (head !== null) before = new Set(sourcesOf(head, config));
  } catch {
    // HEAD's graph unread as JSON: every staged source is judged.
  }
  const lines = staged.split("\n");
  return [...new Set(sourcesOf(staged, config))]
    .filter((s) => !before.has(s) && !closedSource(s))
    .map((s) => {
      const at = lines.findIndex((l) => l.includes(JSON.stringify(s)));
      return { line: at + 1, length: s.length };
    });
}

/** A line as a move leaves it: the indent and a list's trailing comma are the place's, not the line's. @param {string} line */
const moved = (line) => line.trim().replace(/,$/, "");

/**
 * The added lines HEAD's version of their file does not already hold, wherever the commit moves them: a node moved from
 * one list of the graph to another, or a line that gains a trailing comma, is no new text, and not the commit's to fix.
 * A path with no HEAD version (`heads` without it, or null) keeps every line.
 * @param {Map<string, import("../core/git.mjs").AddedLine[]>} added @param {Map<string, string | null>} heads
 */
export function newLines(added, heads) {
  /** @type {Map<string, import("../core/git.mjs").AddedLine[]>} */
  const out = new Map();
  for (const [path, lines] of added) {
    const head = heads.get(path);
    const held = head ? new Set(head.split("\n").map(moved)) : null;
    out.set(path, held ? lines.filter((l) => !held.has(moved(l.text))) : lines);
  }
  return out;
}

/** A name as the gate's lines show it: every span a rule matches cut. @param {string} path @param {TextRules} rules */
export const privateShown = (path, rules) => cutShown(path, lineHits(path, rules));

/**
 * A text with every span cut, shown as a name: what a hit matched is never printed, neither where it hit nor at any
 * other place the same text stands, compared folded (foldCase) in every reading (as written and its view), so a place
 * written in another normal form is cut too: `<word>s/<word>.md` hits only the second, and the first is cut too.
 * Overlapping spans are cut as one.
 * @param {string} text @param {Hit[]} hits
 */
const cutShown = (text, hits) => {
  /** @type {[number, number][]} */
  const spans = hits.map((h) => [h.at, h.end]);
  const folded = readings(text).map((r) => runWise(r, (s) => s.toLowerCase(), foldCase));
  for (const h of hits) {
    const piece = text.slice(h.at, h.end);
    for (const needle of new Set([foldCase(piece), foldCase(textView(piece)?.text ?? piece)])) {
      for (const r of folded) {
        for (let i = needle ? r.text.indexOf(needle) : -1; i !== -1; i = r.text.indexOf(needle, i + 1)) {
          spans.push([/** @type {number[]} */ (r.from)[i], /** @type {number[]} */ (r.to)[i + needle.length - 1]]);
        }
      }
    }
  }
  /** @type {[number, number][]} */
  const merged = [];
  for (const [a, b] of spans.sort((x, y) => x[0] - y[0])) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  let out = text;
  for (const [a, b] of merged.reverse()) out = `${out.slice(0, a)}…${out.slice(b)}`;
  return shown(masked(out), { name: true }).text;
};

/** The words for a place's hits: each rule once, with the lengths it matched. @param {Hit[]} hits @param {string} lang */
export const ruleWords = (hits, lang) => {
  /** @type {Map<string, number[]>} */
  const by = new Map();
  for (const h of hits) {
    const key = h.rule === "conversation" ? `conversation.${h.shape}` : h.rule;
    by.set(key, [...(by.get(key) ?? []), h.length]);
  }
  return [...by].map(([key, n]) => t(`shape.privateRule.${key}`, { n: n.join(", ") }, lang)).join("; ");
};

/** At most this many places are named, one line each; the rest are counted (docs/modules.md says the number). */
export const PLACES = 10;

/**
 * The private text a commit brings: a line for each place (up to PLACES, the rest counted), with its rules and
 * lengths, then the remedy once. A place a line apart, so a read that fails costs its own places and leaves every other
 * line as it was. `lines`: the added lines, per staged path; `names`: the names of the files the commit adds;
 * `message`: the message as git will store it (storedMessage); `graph`: its path and its sources' hits.
 * @param {{ rules: TextRules, lang: string, lines?: Map<string, import("../core/git.mjs").AddedLine[]>, names?: string[], message?: string, graph?: { path: string, hits: { line: number, length: number }[] } }} opts
 * @returns {string[]}
 */
export function privateErrors({ rules, lang, lines = new Map(), names = [], message, graph }) {
  /** @type {string[]} */
  const places = [];
  const pathOf = (/** @type {string} */ p) => privateShown(p, rules);
  for (const [path, added] of lines) {
    for (const l of added) {
      const hits = lineHits(l.text, rules);
      if (hits.length) places.push(`${pathOf(path)}:${l.line} (${ruleWords(hits, lang)})`);
    }
  }
  for (const name of names) {
    const hits = lineHits(name, rules);
    if (hits.length) places.push(t("shape.privateName", { path: cutShown(name, hits), rules: ruleWords(hits, lang) }, lang));
  }
  if (message !== undefined) {
    message.split("\n").forEach((l, i) => {
      const hits = lineHits(l, rules);
      if (hits.length) places.push(t("shape.privateMessage", { line: i + 1, rules: ruleWords(hits, lang) }, lang));
    });
  }
  for (const h of graph?.hits ?? []) places.push(`${pathOf(/** @type {{ path: string }} */ (graph).path)}${h.line ? `:${h.line}` : ""} (${t("shape.privateRule.provenance", { n: h.length }, lang)})`);
  if (!places.length) return [];
  return [
    ...places.slice(0, PLACES).map((where) => t("shape.private", { where }, lang)),
    ...(places.length > PLACES ? [t("shape.privateMore", { n: places.length - PLACES }, lang)] : []),
    t("shape.privateRemedy", {}, lang),
  ];
}
