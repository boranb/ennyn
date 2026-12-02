import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { git } from "../plugin/core/git.mjs";
import { loadConfig } from "../plugin/core/config.mjs";
import { LOOSENING_LINE, gateKeyKind, loosenedKeys } from "../plugin/checks/loosening.mjs";
import { installHook } from "../plugin/setup/hook.mjs";
import { PLACES, addressHits, closedSource, conversationHits, digest, foldCase, homeHits, lineHits, literalEntry, literalHits, newLines, parseLiterals, privateErrors, privateFields, privateShown, sourceHits, textRules } from "../plugin/checks/private-text.mjs";

// Every fixture that a rule refuses is built from parts at run time, as test/hygiene.test.mjs builds its own: this
// file holds no word, path, address or shape the gate refuses, so a commit that changes it passes the gate.
const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "plugin", "scripts", "ennyn.mjs");
const NAME = "Vex" + "moorle";
const HOME = "/" + "Users/" + "someone";
const HOME_WIN = "C:" + "\\" + "Users" + "\\" + "dev";
const MAILBOX = "carol" + "@" + "mailhost" + ".co" + "m";
const U = "the " + "user";
const DAY = "2026-01-" + "02";
const list = parseLiterals(literalEntry(NAME, true) ?? "");
const ALL = { literals: list, home: true, addresses: ["me@x.test"], conversation: true };
/** The rules a line breaks, as names. @param {string} line */
const rulesOf = (line) => lineHits(line, ALL).map((h) => (h.rule === "conversation" ? `conversation.${h.shape}` : h.rule));
const eff = (/** @type {Record<string, unknown>} */ over = {}) => loadConfig({ cwd: mkdtempSync(join(tmpdir(), "en-pt-cfg-")), env: {}, override: over });

test("private text: a listed word is found whole, in its parts and runs, in the case it is listed for; a longer word is not", () => {
  for (const s of [`see ${NAME}.`, `${NAME}.md`, `${NAME}-server`, `the-${NAME}`, `docs.${NAME}.md`, `x_${NAME.toLowerCase()}ın`, `${NAME.toUpperCase()}_HOME`, `the ${NAME}'in notes`, `${NAME}ın raporu`, `https://x.io/${NAME.toLowerCase()}/a`]) {
    assert.equal(literalHits(s, list).length, 1, s);
  }
  assert.deepEqual(literalHits(`${NAME}es and moorle`, list), [], "a longer word, and a part of the word, are not it");
  const exact = parseLiterals(literalEntry(NAME, false) ?? "");
  assert.equal(literalHits(NAME, exact).length, 1);
  assert.deepEqual(literalHits(NAME.toLowerCase(), exact), [], "an exact word in another case");
  // A digest with no length (the form of those taken over from the hygiene test): every word is hashed.
  const bare = parseLiterals(`folded ${digest(NAME.toLowerCase())}\n`);
  assert.equal(bare.lengths, undefined);
  assert.equal(literalHits(`x ${NAME} y`, bare).length, 1);
  // The length filter keeps the hash to words of a listed length, and still finds the word.
  assert.deepEqual([...(list.lengths ?? [])], [NAME.length]);
});

test("private text: a folded word matches across the Turkish i's, both ways; an ASCII word in any case; a word without its diacritics does not", () => {
  // Made-up words: one holding the dotless ı and capital I, one opening with the dotted İ.
  const dotless = "I" + "şıvetrup";
  const dotted = "\u0130" + "mprazelk";
  for (const [listed, written] of [[dotless, "ışıvetrup"], [dotless, "IŞIVETRUP"], ["ışıvetrup", dotless], [dotted, "imprazelk"], [dotted, "\u0130MPRAZELK"], ["imprazelk", dotted], [dotted, `${"imprazelk"}-notes.md`], [NAME, NAME.toUpperCase()]]) {
    assert.equal(literalHits(`about ${written} here`, parseLiterals(literalEntry(listed, true) ?? "")).length, 1, `${listed} / ${written}`);
  }
  // NFC first: a decomposed ş is the same letter.
  assert.equal(literalHits("about ı" + "s\u0327" + "ıvetrup", parseLiterals(literalEntry(dotless, true) ?? "")).length, 1);
  assert.equal(foldCase("ABC"), "abc");
  // What toLowerCase makes of the dotted İ: an i and a combining dot above.
  assert.equal(literalHits("about i\u0307mprazelk", parseLiterals(literalEntry(dotted, true) ?? "")).length, 1);
  assert.equal(literalHits("about IMPRAZELK", parseLiterals(literalEntry("i\u0307mprazelk", true) ?? "")).length, 1);
  // An exact entry is composed too: the same word written decomposed is it.
  assert.equal(literalHits("about ı" + "s\u0327" + "ıvetrup", parseLiterals(literalEntry("ışıvetrup", false) ?? "")).length, 1);
  assert.deepEqual(literalHits("about isivetrup here", parseLiterals(literalEntry(dotless, true) ?? "")), [], "a limit: diacritics dropped make another word");
  assert.deepEqual(literalHits(`about ${dotted.toLowerCase()} here`.replace("i\u0307", "x"), parseLiterals(literalEntry(dotted, false) ?? "")), [], "an exact entry stays exact");
});

test("private text: the list's file reads only whole entries; a word to add is one word", () => {
  assert.throws(() => parseLiterals(`# mine\n\n${literalEntry(NAME, true)}\nfolded 7 nothex\n`), /line 4 is not/);
  assert.throws(() => parseLiterals(`plain ${digest("x")}\n`), /line 1 is not/);
  assert.equal(parseLiterals(`# only a note\n\n`).exact.size, 0);
  for (const w of ["two words", "-lead", "trail.", "", "a/b"]) assert.equal(literalEntry(w, true), null, w);
  assert.match(String(literalEntry(" Word-x.y ", false)), /^exact 8 [0-9a-f]{64}$/);
  assert.equal(literalEntry("ABC", true), `folded 3 ${digest("abc")}`);
});

test("private text: a listed word after a string's escape or joined into an identifier is found; a longer word is still not", () => {
  // Audit 73: `"a\nName"` in a JSON or JS string, and `nameServer`, `myNamePath`, `NAMEConfig`, `name2` in code.
  const low = NAME.toLowerCase();
  for (const s of [`"a\\n${NAME}"`, `"\\t${low} x"`, `x\\r\\n${NAME}`, `const ${low}Server = 1`, `my${NAME}Path`, `${NAME.toUpperCase()}Config`, `${low}2`, `v2${low}`, `"\\n${low}Server"`, `x_my${NAME}`]) {
    assert.equal(literalHits(s, list).length, 1, s);
  }
  // At the place of the word: the escape is not in the span, nor the identifier's other piece.
  for (const w of [NAME, low]) {
    const at = literalHits(`"a\\n${w}"`, list)[0];
    assert.deepEqual([at.at, at.end], [4, 4 + NAME.length], w);
  }
  const twice = literalHits(`x \\n${low}_v2${low}`, list).map((h) => [h.at, h.end]);
  assert.deepEqual(twice, [[4, 4 + NAME.length], [16, 16 + NAME.length]], "each place the word stands, once");
  const piece = literalHits(`my${NAME}Path`, list)[0];
  assert.deepEqual([piece.at, piece.end], [2, 2 + NAME.length]);
  for (const s of [`${NAME}es`, `un${low}`, `\\q${low}`, `${low}s2`, "moorle"]) assert.deepEqual(literalHits(s, list), [], s);
  const exact = parseLiterals(literalEntry(NAME, false) ?? "");
  assert.equal(literalHits(`my${NAME}Path`, exact).length, 1);
  assert.deepEqual(literalHits(`${low}Server`, exact), [], "an exact word in another case stays apart in an identifier too");
});

test("private text: a name shown in a refusal keeps no place of a listed word, written twice in one word too", () => {
  // Audit 73: one hit a candidate cut the first of `name-name` and showed the second.
  const rules = { ...ALL, addresses: null };
  // Review round 1: the same text where no hit stands (`<word>s`, `<word>board`) is cut too, in any case.
  const low = NAME.toLowerCase();
  for (const p of [`docs/${NAME}-${low}.md`, `${NAME}.${NAME}/x.md`, `a/${NAME}_notes_${NAME}.md`, `a/${NAME}/${NAME}.md`, `src/my${NAME}Path${NAME}.js`, `src/${NAME}s/${NAME}.md`, `docs/${low}board-${NAME}.md`, `a/${NAME}x/${NAME}2.md`, `a/${NAME}/un${low}`]) {
    const shownName = privateShown(p, rules);
    assert.ok(!foldCase(shownName).includes(foldCase(NAME)), `${p}: ${shownName}`);
    assert.ok(shownName.includes("…"), p);
  }
  // Only the hit's text is cut, overlapping spans as one: the rest of the name stays readable.
  assert.equal(privateShown(`src/${NAME}s/${low}.md`, rules), "src/…s/….md");
  assert.equal(privateShown(`docs/plain/notes.md`, rules), "docs/plain/notes.md");
  assert.equal(privateShown(`${"/" + "Users/"}${NAME}/a.md`, rules), "…/a.md", "a home path and the word in it, one cut");
});

test("private text: a listed word with a join of its own is found inside an identifier; its pieces alone are not it", () => {
  // Review round 1: runs of adjacent pieces, for a listed word holding a digit or an inner capital.
  const digit = "zor" + "kel42";
  const capital = "Quan" + "Tiller";
  const both = parseLiterals([literalEntry(digit, true), literalEntry(capital, false)].join("\n"));
  for (const s of [`const ${digit}Config = 1`, `get${"Z" + digit.slice(1)}Path`, `use${capital}Hook`, `x_my${capital}2`, `${digit}_path`, `${capital}`]) assert.equal(literalHits(s, both).length, 1, s);
  for (const s of [`zor${"kel4"}Config`, `use${"Quan"}Hook${"Tiller"}`, `use${capital.toLowerCase()}Hook`, `${digit}3Config`, "quanTill" + "erX"]) assert.deepEqual(literalHits(s, both), [], s);
  const at = literalHits(`get${"Z" + digit.slice(1)}Path`, both)[0];
  assert.deepEqual([at.at, at.end], [3, 3 + digit.length]);
});

/** Fullwidth letters for ASCII ones. @param {string} s */
const fullwidth = (s) => [...s].map((c) => String.fromCodePoint(/** @type {number} */ (c.codePointAt(0)) + 0xfee0)).join("");
/** Mathematical bold letters for ASCII ones. @param {string} s */
const bold = (s) => [...s].map((c) => String.fromCodePoint(/[A-Z]/.test(c) ? 0x1d400 + c.charCodeAt(0) - 65 : 0x1d41a + c.charCodeAt(0) - 97)).join("");
/** The places of a word's hits. @param {string} s @param {import("../plugin/checks/private-text.mjs").Literals} l */
const spans = (s, l) => literalHits(s, l).map((h) => [h.at, h.end]);

test("private text: a listed word in a compatibility or invisible spelling is found where it is written; an old digest still matches", () => {
  // Audit 73 (r0-07): fullwidth, styled, ligature, zero-width, soft hyphen and other default-ignorable spellings.
  const zw = (/** @type {string} */ sep) => `${NAME.slice(0, 3)}${sep}${NAME.slice(3)}`;
  for (const w of [fullwidth(NAME), bold(NAME), zw("\u200b"), zw("\u00ad"), zw("\u200d"), zw("\u2060"), zw("\ufeff"), zw("\u034f"), `${NAME.slice(0, 4)}\ufe0f${NAME.slice(4)}`, fullwidth(NAME.toUpperCase())]) {
    assert.deepEqual(spans(`see ${w} here`, list), [[4, 4 + w.length]], JSON.stringify(w));
  }
  // A ligature: a made-up word holding `fi`, listed plainly and written with U+FB01.
  const lig = "Quel" + "firn";
  assert.deepEqual(spans(`a Quel\ufb01rn.md`, parseLiterals(literalEntry(lig, true) ?? "")), [[2, 9]]);
  // A word added in a compatibility spelling is hashed in the normal form; the plain word is it.
  assert.equal(literalEntry(fullwidth(NAME), true), literalEntry(NAME, true));
  assert.equal(literalEntry(`Quel\ufb01rn`, false), literalEntry(lig, false));
  assert.equal(literalEntry(zw("\u00ad"), true), literalEntry(NAME, true));
  // A digest made before the normal form (NFC, the ligature kept) still matches the text as written.
  const before = parseLiterals(`exact 7 ${digest("Quel\ufb01rn")}\n`);
  assert.deepEqual(spans("x Quel\ufb01rn y", before), [[2, 9]]);
  // Cycle 75: a Cyrillic or Greek look-alike letter reads as the Latin one, where it is written; the word added with
  // one is the Latin word.
  for (const w of [NAME.replace("o", "\u043e"), NAME.replace("e", "\u0435"), NAME.replace("o", "\u03bf"), NAME.toUpperCase().replace("E", "\u0395").replace("X", "\u03a7"), `${NAME.slice(0, 2)}\u0445${NAME.slice(3)}`]) {
    assert.deepEqual(spans(`see ${w} here`, list), [[4, 4 + w.length]], JSON.stringify(w));
  }
  assert.equal(literalEntry(NAME.replace("o", "\u043e"), true), literalEntry(NAME, true));
  assert.equal(literalEntry("\u0406" + "vrak", false), literalEntry("Ivrak", false), "Cyrillic I is I, not l");
  // Review c75-t2-code-r1-01: a word wholly in Cyrillic or Greek is that script's word, listed or written: a name
  // listed so does not refuse the Latin word it looks like, and a Latin name is not found in it.
  const cyr = "\u0422\u043e\u0440";
  const greek = "\u039a\u039f\u03a1\u0391";
  for (const w of [cyr, greek]) {
    assert.notEqual(literalEntry(w, true), literalEntry(w.replace(/./g, (c) => ({ "\u0422": "T", "\u043e": "o", "\u0440": "p", "\u039a": "K", "\u039f": "O", "\u03a1": "P", "\u0391": "A" })[c] ?? c), true), w);
    const own = parseLiterals(literalEntry(w, true) ?? "");
    assert.deepEqual(spans(`see ${w}.md here`, own), [[4, 4 + w.length]], "found as written");
  }
  const own = parseLiterals([literalEntry(cyr, true), literalEntry(greek, true)].join("\n"));
  for (const s of ["see top here", "Top", "KOPA", "kopa.md"]) assert.deepEqual(literalHits(s, own), [], s);
  const latin = parseLiterals(["Top", "Kopa"].map((w) => literalEntry(w, true)).join("\n"));
  for (const s of [`see ${cyr} here`, `${greek}.md`, `${cyr}-${greek}`]) assert.deepEqual(literalHits(s, latin), [], s);
  // Mixed with a Latin letter in one run of letters, it is folded: `x` and the Cyrillic word.
  assert.deepEqual(spans(`x${cyr}`, latin), [[1, 4]]);
  // A Latin letter outside ASCII mixes too.
  assert.equal(literalHits("\u015e\u043e\u0440", parseLiterals(literalEntry("\u015eop", true) ?? "")).length, 1);
  assert.deepEqual(rulesOf(`ok. ${U.replace("e", "\u0435")} asked for it`), ["conversation.act"], "a shape is read in the view too");
  assert.equal(privateShown(`a/${NAME.replace("o", "\u043e")}.md`, { literals: list, home: false, addresses: null, conversation: false }), "a/\u2026.md");
  // Still other words: a word that only looks split.
  for (const s of [`${NAME.slice(0, 3)} ${NAME.slice(3)}`, `${NAME.slice(0, 3)}\u2009${NAME.slice(3)}`]) assert.deepEqual(literalHits(s, list), [], JSON.stringify(s));
  // A no-break space is a space: the word beside it is read whole.
  assert.deepEqual(spans(`a\u00a0${NAME}\u00a0b`, list), [[2, 2 + NAME.length]]);
});

test("private text: a listed word, home path, address or shape written with a string's escapes is read decoded, at the escapes' place", () => {
  // Audit 73 (r0-08): one escape set, core/encoding.mjs's, read by every rule.
  const tail = NAME.slice(1);
  const cases = /** @type {[string, number, number][]} */ ([
    [`a \\x56${tail}`, 2, 6 + tail.length],
    [`a \\u0056${tail}`, 2, 8 + tail.length],
    [`a \\u{56}${tail}`, 2, 8 + tail.length],
    [`a \\126${tail}`, 2, 6 + tail.length],
    [`a\\b${NAME}`, 3, 3 + NAME.length],
    [`a\\v${NAME}`, 3, 3 + NAME.length],
    // In lower case no identifier join reads it: only the decoded view does.
    [`a\\b${NAME.toLowerCase()}`, 3, 3 + NAME.length],
    [`a\\f${NAME.toLowerCase()}`, 3, 3 + NAME.length],
    [`a\\v${NAME.toLowerCase()}`, 3, 3 + NAME.length],
    [`"a\\\\n${NAME}"`, 5, 5 + NAME.length],
    [`"a\\n${NAME}"`, 4, 4 + NAME.length],
    [`x \\u0056\\u0065${tail.slice(1)}`, 2, 14 + tail.length - 1],
  ]);
  for (const [s, at, end] of cases) assert.deepEqual(spans(s, list), [[at, end]], s);
  // An escape that names no character, or a letter no escape has, reads as written.
  for (const s of [`a\\q${NAME.toLowerCase()}s`, `a\\u{110000}x`, `\\x5${tail}`]) assert.deepEqual(literalHits(s, list), [], s);
  // A home path and an address spelled with escapes; a Windows path whose name opens with an escape's letter still reads.
  const slash = "\\u002" + "F";
  assert.deepEqual(homeHits(`cd ${slash}Users${slash}someone`).map((h) => [h.at, h.end]), [[3, 3 + 24]]);
  assert.equal(homeHits("C:" + "\\" + "Users" + "\\" + "nora").length, 1);
  assert.equal(addressHits(`ask carol\\u0040mail${"host"}.co${"m"}`, []).length, 1);
  assert.deepEqual(addressHits("a\\x40b", []), [], "no domain");
  // A run of backslashes before an escape is that escape, whole: no backslash is left before the address's start.
  assert.equal(addressHits(`ask \\\\x41carol@mail${"host"}.co${"m"}`, []).length, 1);
  // Review c74-t1-code-r1-02: after a backslash, an address is read whole: from the escape's letter, let through when
  // either spelling is allowed.
  const bob = "bob@" + "mailhost.co" + "m";
  assert.deepEqual(addressHits(`x\\${bob}`, [bob]), [], "the written spelling allowed");
  assert.deepEqual(addressHits(`x\\${bob}`, []).map((h) => [h.at, h.end]), [[2, 2 + bob.length]], "the cut keeps no letter of it");
  assert.deepEqual(addressHits(`"a\\n${bob}"`, [bob]), [], "the decoded spelling allowed");
  assert.deepEqual(addressHits(`"a\\n${bob}"`, []).map((h) => [h.at, h.end]), [[3, 4 + bob.length]]);
  assert.deepEqual(addressHits(`x \\u0062ob@mail${"host"}.co${"m"}`, [bob]), [], "an escape that is the letter itself");
  // The written spelling no address (an escape inside it too): the decoded one is read, and refused.
  assert.equal(addressHits(`"a\\nb\\x6fb@mail${"host"}.co${"m"}"`, []).length, 1);
  // A view (a fullwidth letter) with no escape before the address: the address alone, once.
  assert.deepEqual(addressHits(`\uff41 ${bob}`, []).map((h) => [h.at, h.end]), [[2, 2 + bob.length]]);
  // An invisible character between the escape and the address parts them: the address starts at its own letter.
  assert.deepEqual(addressHits(`"a\\n\u200b${bob}"`, []).map((h) => [h.at, h.end]), [[5, 5 + bob.length]]);
  // A speaker's label and a retold act after an escaped line break are at a line's start.
  assert.deepEqual(rulesOf(`"note": "done\\n${"User"}: please do it"`), ["conversation.speaker"]);
  assert.deepEqual(rulesOf(`"note": "done\\n${U} asked for it"`), ["conversation.act"]);
  const at = conversationHits(`"x\\n${"User"}: go"`)[0];
  assert.deepEqual([at.at, at.end], [4, 11]);
  assert.deepEqual(rulesOf(`"done\\nsee ${U} asked"`), [], "not a clause's start in the view either");
  // Review c74-t1-code-r1-01: a parsed value holds real line breaks, with or without a view.
  const shapes = { literals: null, home: false, addresses: null, conversation: true };
  for (const [v, shape] of [[`ok\n${"User"}: hello`, "speaker"], [`ok\n${U} asked for it`, "act"], [`ok\u00e9\n${"User"}: hello`, "speaker"], [`ok\u00e9\n${U} asked for it`, "act"], [`ok\r\n${U} asked for it`, "act"]]) {
    assert.deepEqual(privateFields({ a: v }, shapes).map((f) => f.hits.map((h) => h.shape)), [[shape]], JSON.stringify(v));
  }
  const real = conversationHits(`ok\n${"User"}: go`)[0];
  assert.deepEqual([real.at, real.end], [3, 10]);
  assert.deepEqual(conversationHits(`ok\nsee ${U} asked`), [], "a line's start only");
});

test("private text: a long run of spaces or marks costs its length, not its square", () => {
  // Audit 73 (r0-05, r0-06): the clause's start and the trailing marks were read again at every position.
  const n = 200000;
  const start = performance.now();
  assert.deepEqual(rulesOf(`${" ".repeat(n)}${U} asked`), ["conversation.act"]);
  assert.deepEqual(rulesOf(`:${" ".repeat(n)}${U} asked`), ["conversation.act"]);
  assert.deepEqual(rulesOf(`${"- ".repeat(n / 2)}${U} asked`), [], "a list marker opens a clause once, at the line's start");
  assert.deepEqual(rulesOf(`- ${" ".repeat(n)}${U} asked`), ["conversation.act"]);
  assert.deepEqual(spans(`a${".".repeat(n)}${NAME}`, list), [[n + 1, n + 1 + NAME.length]]);
  assert.deepEqual(literalHits(`${NAME}${"-".repeat(n)}x`, list).length, 1);
  assert.deepEqual(literalHits(`a${"\\".repeat(n)}q`, list), []);
  // The trailing marks are off the whole word, a listed word with a mark inside it too.
  const marked = parseLiterals(literalEntry("quil" + "-varn", true) ?? "");
  for (const s of ["see quil" + "-varn--", "quil" + "-varn._-.", "quil" + "-varn_"]) assert.equal(literalHits(s, marked).length, 1, s);
  // Before: about 50 s for these on the machine that measured it; now well under one.
  assert.ok(performance.now() - start < 10000, `${(performance.now() - start).toFixed(0)} ms`);
  // The clause's other starts, as the lookbehind read them.
  for (const s of [`ok. ${U} asked`, `"${U} asked"`, `(${U} asked)`, `x \u2014 ${U} asked`, `x \u2013 ${U} asked`, `> ${U} asked`]) assert.deepEqual(rulesOf(s), ["conversation.act"], s);
  for (const s of [`x ${U} asked`, `x \u2014${U} asked`, `x  \u2014 ${U} asked`.replace("  \u2014", "\u2014"), `a-${U} asked`]) assert.deepEqual(rulesOf(s), [], s);
});

test("private text: a listed word with a letter outside ASCII is found with a Turkish suffix written without its apostrophe", () => {
  // Audit 73 (r0-11): the ASCII runs read an ASCII word with such a suffix; this is the other half.
  const tr = "\u015e" + "emvar";
  const l = parseLiterals(literalEntry(tr, true) ?? "");
  for (const s of [`${tr}\u0131n`, `${tr}lardan`, `${tr.toUpperCase()}DA`, `${tr}e`, `${tr}deki`, `S\u0327emvar\u0131n`, `x/${tr}ler.md`]) assert.equal(literalHits(s, l).length, 1, s);
  for (const s of [`${tr}xyz`, `${tr}ab`, `${tr.slice(0, 2)}`]) assert.deepEqual(literalHits(s, l), [], s);
  // Review c74-t1-code-r1-03: suffixes stack (plural, possessive, case, -ki), taken off one after another.
  const sm = "\u015e" + "ermet";
  const ls = parseLiterals(literalEntry(sm, true) ?? "");
  for (const x of ["lerine", "lerinde", "lerinden", "lerdeki", "indeki", "inki", "tekiler", "\u00e7e", "imiz"]) assert.equal(literalHits(`${sm}${x}`, ls).length, 1, x);
  for (const x of ["lerxine", "q", "ler" + "xyz"]) assert.deepEqual(literalHits(`${sm}${x}`, ls), [], x);
  // Two letters at least stay: a two-letter word with a suffix of its own is not read less it.
  const short = parseLiterals(literalEntry("\u00e7a", true) ?? "");
  assert.equal(literalHits("\u00e7ada", short).length, 1);
  assert.deepEqual(literalHits("\u00e7a", parseLiterals(literalEntry("\u00e7", true) ?? "")), []);
  // With a suffix outside ASCII it is found; an ASCII one: the next test.
  assert.equal(literalHits(`${NAME}\u0131n`, list).length, 1);
});

test("private text: a short stem is read less one suffix only, an ASCII stem of five letters or more less any stack", () => {
  // Cycle 75 (private-text-reach-design-decision): ordinary words beside a 2-3 letter name were refused.
  const two = "Q" + "o";
  const three = "Z" + "an";
  const wide = "Q" + "\u00fcl";
  const short = parseLiterals([two, three, wide].map((w) => literalEntry(w, true)).join("\n"));
  // One suffix off: the name's own inflection.
  for (const s of [`${two.toLowerCase()}\u0131n`, `${three}\u0131m\u0131z`, `${three.toLowerCase()}\u0131n`, `${wide}\u00fcn`, `${wide}lerin`, `${wide.toUpperCase()}DA`]) assert.equal(literalHits(s, short).length, 1, s);
  // A stack, or a run of fewer than four letters inside a longer word with a letter outside ASCII: another word.
  // A letter written decomposed counts once: `Qu` and U+0308 then `l` is three letters, stacked or not.
  for (const s of [`${two.toLowerCase()}nas\u0131`, "Qu\u0308llerinde", `${three.toLowerCase()}\u0131m\u0131`, `${three.toLowerCase()}\u0131d\u0131k`, `${three.toLowerCase()}\u00e7\u0131k`, `de\u011f${three.toLowerCase()}`, `${wide}lerinde`, `${three.toLowerCase()}umlar\u0131`]) {
    assert.deepEqual(literalHits(s, short), [], s);
  }
  // Four letters and more: stacked suffixes and an ASCII run read as before.
  const four = "Q" + "orv";
  const l4 = parseLiterals(literalEntry(four, true) ?? "");
  for (const s of [`${four}lar\u0131nda`, `${four.toLowerCase()}\u00e7`, `${four}\u0131m\u0131z\u0131`]) assert.equal(literalHits(s, l4).length, 1, s);
  // An ASCII word with an ASCII suffix (`Namein`), stacked too, at five letters or more; shorter, an ordinary word's shape.
  for (const s of [`${NAME}in`, `${NAME.toLowerCase()}lerinde`, `${NAME}ye`, `x_${NAME}den.md`]) assert.equal(literalHits(s, list).length, 1, s);
  assert.deepEqual(spans(`${NAME}lerinde`, list), [[0, NAME.length]]);
  // A stem whose fold is shorter than it (an `i` with a combining dot above, what toLowerCase makes of the dotted I):
  // each suffix compared on its own slice.
  const dotted = parseLiterals(literalEntry("\u0130" + "mprazelk", true) ?? "");
  assert.deepEqual(spans("i\u0307mprazelkte", dotted), [[0, 10]]);
  const five = "Q" + "orvi";
  assert.equal(literalHits(`${five}nin`, parseLiterals(literalEntry(five, true) ?? "")).length, 1);
  for (const s of [`${four}in`, `${four}e`, `${four.toLowerCase()}lerde`]) assert.deepEqual(literalHits(s, l4), [], s);
  for (const s of [`${NAME}es`, `${NAME}xin`]) assert.deepEqual(literalHits(s, list), [], s);
});

test("private text: a listed word made of more than six identifier pieces is found at its listed length; a digest with no length is not", () => {
  const word = "q1w2" + "e3r4";
  const sized = parseLiterals(literalEntry(word, true) ?? "");
  assert.deepEqual(spans(`get${"Q" + word.slice(1)}Path`, sized), [[3, 11]]);
  assert.deepEqual(spans(`x_my${"Q" + word.slice(1)}Config2`, sized), [[4, 12]]);
  // Beside a digest with no length, the sized entry's length still reads long runs.
  const mixed = parseLiterals(`${literalEntry(word, true)}\nfolded ${digest("other")}\n`);
  assert.equal(mixed.lengths, undefined);
  assert.equal(literalHits(`get${"Q" + word.slice(1)}Path`, mixed).length, 1);
  // A limit: a digest with no length is read in runs of six pieces at most.
  const bare = parseLiterals(`folded ${digest(word)}\n`);
  assert.deepEqual(literalHits(`get${"Q" + word.slice(1)}Path`, bare), []);
  assert.equal(bare.unsized, 1);
  // The same digest with its length (the word added again) gives it the length: the list is sized again.
  const twin = parseLiterals(`folded ${digest(word)}\n${literalEntry(word, true)}\n`);
  assert.deepEqual([twin.unsized, [...(twin.lengths ?? [])]], [0, [word.length]]);
  assert.equal(literalHits(`get${"Q" + word.slice(1)}Path`, twin).length, 1);
  // An exact twin does not size a folded digest.
  assert.equal(parseLiterals(`folded ${digest(word)}\n${literalEntry(word, false)}\n`).unsized, 1);
  assert.equal(literalHits(word, parseLiterals(`folded ${digest(word)}\n`)).length, 1, "whole, it is read");
  // Two listed words that start at one place, one a run of the other's pieces: both are hits.
  const two = parseLiterals(["zor" + "kel", "zor" + "kel42"].map((w) => literalEntry(w, true)).join("\n"));
  assert.deepEqual(spans(`${"zor" + "kel42"}Config`, two), [[0, 6], [0, 8]]);
});

test("private text: a name shown in a refusal keeps no place of the word in another normal form", () => {
  // Review c73-t4-code-r2-01: the cut compared windows of the hit's raw length.
  const tr = "\u015e" + "emvar";
  const rules = { literals: parseLiterals([literalEntry(tr, true), literalEntry(NAME, true)].join("\n")), home: false, addresses: null, conversation: false };
  const plain = (/** @type {string} */ s) => foldCase(s.normalize("NFKC"));
  for (const p of [`a/${tr}s/S\u0327emvar.md`, `a/S\u0327emvars/${tr}.md`, `a/${NAME}s/${fullwidth(NAME)}.md`, `a/${fullwidth(NAME)}x/${NAME}.md`, `a/${NAME.slice(0, 3)}\u200b${NAME.slice(3)}x/${NAME}.md`]) {
    const shownName = privateShown(p, rules);
    for (const w of [tr, NAME]) assert.ok(!plain(shownName).replace(/\u200b/g, "").includes(plain(w)), `${JSON.stringify(p)}: ${JSON.stringify(shownName)}`);
  }
  assert.equal(privateShown(`a/${tr}s/S\u0327emvar.md`, rules), "a/\u2026s/\u2026.md");
});

test("private text: a home path in its usual forms; other absolute paths and a tilde are not one", () => {
  for (const s of [HOME, `file://${HOME}/x`, `cd /` + `home/dev/app`, HOME_WIN, "C:" + "\\\\" + "Users" + "\\\\" + "dev"]) assert.equal(homeHits(s).length, 1, s);
  assert.deepEqual(homeHits("tmpdir() and /opt/tool and ~/notes and /usr/local and /Users alone"), []);
  // After a string's escape, as the address rule reads one (audit 73); a word or a mark before it is still no start.
  for (const s of [`"a\\n${HOME}/x"`, `"\\t${HOME}"`, `x\\r\\n${HOME_WIN}`]) assert.equal(homeHits(s).length, 1, s);
  for (const s of [`a${HOME}`, `x\\q${HOME}`, `.${HOME}`, `in${HOME}`]) assert.deepEqual(homeHits(s), [], s);
});

test("private text: an address outside the list is refused; reserved names, the list, a URL's user and scp's form are not", () => {
  const allowed = ["me@x.test", "61+login@" + "users.noreply.github.com"];
  for (const s of [`write to ${MAILBOX}.`, `<${MAILBOX}>`, `"${MAILBOX}"`, `a\\n${MAILBOX}`, `mailto:${MAILBOX}`, `Co-Authored-By: Someone <${MAILBOX}>`, "Co-authored-by: helper[bot] <41+helper[bot]@" + "users.noreply.github.com>", "app[bot]@" + "qzvagent.io", "app[x][bot]@" + "qzvagent.io", "carol@" + "mail2x.com", "carol@" + "pngs.org", "dev@" + "openssh.org", "jane@2x" + ".com", "jane@10x" + ".dev", "jane@1.5x" + ".io"]) assert.equal(addressHits(s, allowed).length, 1, s);
  const accepted = [
    "a@x.test", "b@host.example", "c@nowhere.invalid", "d@box.localhost", "e@example" + ".com", "f@mail.example.org", "g@example" + ".net",
    "ME@X.Test", "61+Login@" + "users.noreply.github.com",
    // A bracket outside the one bracketed word before the at sign is no part of the address: the address inside is read.
    "[61+login@" + "users.noreply.github.com]", "see [61+login@" + "users.noreply.github.com](mailto:me@x.test)", "(61+login@" + "users.noreply.github.com)",
    "https://tok@github" + ".com/o/r", "git+ssh://git@github" + ".com/o/r.git", "https://user:pw@registry.npmjs" + ".org/x",
    // A URL's user with nothing after the host: only the scheme says it is no mailbox.
    "https://tok@" + "github.com", "see git+ssh://git@" + "github.com.", "https://user:pw@" + "registry.npmjs.org?x=1",
    "git@github" + ".com:o/r.git", "user:pw@github" + ".com/o/r",
    "\\n@x.md", "\\t@m.md", "t@t", "name@1.2.3",
    // An image's density, a file's extension, OpenSSH's algorithm names, npm's versions: no mailbox.
    '<img src="img/logo@2x.png">', "img/logo@2x.png", ".x{background:url(icon@3x.webp)}", "icon@1.5x.png", "mail@l.md", "see notes@v2.js", "banner@2x.heic", "shot@3x.heif",
    "Ciphers chacha20-poly1305@openssh" + ".com,aes256-gcm@openssh" + ".com", "A key of type `sk-ssh-ed25519@openssh" + ".com` works too.",
    "npm i lodash@4.17.21 react@18.3.1 @types/node@22.0.0",
  ];
  for (const s of accepted) assert.deepEqual(addressHits(s, allowed), [], s);
  // commits.addresses unset: the rule does not run (every address would be outside it); set, it runs.
  assert.equal(textRules(eff(), null).addresses, null);
  assert.deepEqual([textRules(eff(), null).home, textRules(eff(), null).conversation], [false, false], "home and conversation are opt-in");
  assert.deepEqual(textRules(eff({ commits: { addresses: ["Me@X.test"] } }), null).addresses, ["me@x.test"]);
  assert.equal(textRules(eff({ commits: { addresses: ["me@x.test"] }, security: { privateText: { addresses: false } } }), null).addresses, null);
});

test("private text: conversation shapes refuse a retelling and pass the user named as a role", () => {
  const refused = [
    [`${U}, ${DAY}: some words they wrote`, "conversation.dated"],
    [`${U}, ${DAY} (a quote): split`, "conversation.dated"],
    [`${U}, ${DAY}: a request after a long wait`, "conversation.dated"],
    [`${U}, ${DAY}: left to the session: then more`, "conversation.dated"],
    [`decided ${DAY}, ${U}: go on`, "conversation.dated"],
    [`${U} also asked on ${DAY} whether it runs`, "conversation.dated"],
    [`Value not lowered: ${U} asked for it`, "conversation.act"],
    [`${U[0].toUpperCase()}${U.slice(1)} declined the plan, so it waits`, "conversation.act"],
    [`- ${U} wants no prose there`, "conversation.act"],
    [`stopped on ${U}'s word`, "conversation.word"],
    [`moved there by ${U}'s decision`, "conversation.word"],
    [`every message ${U} typed here`, "conversation.messages"],
    [`8 of ${U}'s 9 messages`, "conversation.messages"],
    ["User" + ": please do it", "conversation.speaker"],
    ["> **Assistant**" + ": done", "conversation.speaker"],
    // A quote after the label opens one: on a Markdown line, and escaped inside a JSON string.
    [`- ${U}, ${DAY}: a request "make the loop faster, now"`, "conversation.dated"],
    [`"note": "${U}, ${DAY}: approved \\"ship it tonight\\""`, "conversation.dated"],
    [`"${U}, ${DAY}: a request" "make it faster"`, "conversation.dated"],
    // A quote right after the form's end mark is the user's words.
    [`- ${U}, ${DAY}: a request; "make the loop faster"`, "conversation.dated"],
    [`- (${U}, ${DAY}: a request) "make it faster"`, "conversation.dated"],
    [`- ${U}, ${DAY}: approved. "ship it tonight"`, "conversation.dated"],
    // A curly apostrophe is the straight one.
    [`stopped on ${U}\u2019s word`, "conversation.word"],
  ];
  for (const [s, rule] of refused) assert.ok(rulesOf(s).includes(rule), `${s} -> ${rulesOf(s).join(",")}`);
  const passed = [
    `${U}, ${DAY}: a request`,
    `${U}, ${DAY}: a request; release preparation`,
    `"${U}, ${DAY}: approved",`,
    `  "source": "${U}, ${DAY}: a request"`,
    `{ "source": "${U}, ${DAY}: a request", "x": 1 }`,
    `x = "${U}, ${DAY}: a request.";`,
    `(${U}, ${DAY}: a request): then`,
    // A code span or a quote closed right after the label, words after it: the form ended.
    `source \`${U}, ${DAY}: a request\` in the node`,
    `      "source": "(${U}, ${DAY}: a request)",`,
    `      "source": "[${U}, ${DAY}: approved]"`,
    `"${U}, ${DAY}: a request" make it faster`,
    `(${U}, ${DAY}: a request) make it so`,
    `(${U}, ${DAY}: left to the session).`,
    `${U}, ${DAY}: a request [NEEDS CLARIFICATION: which one?]`,
    `user, ${DAY}: a request. Measured later`,
    `the user, <YYYY-MM-DD>: a request`,
    `a fix ${U} asked for`,
    `what ${U} said stays out`,
    `a line ${U} agreed to`,
    `${U}'s own settings`,
    `any step that needs ${U}'s word`,
    `asks ${U}, then waits`,
    `${U}s of the tool`,
    `user-invoked skills`,
    `Username: x`,
  ];
  for (const s of passed) assert.deepEqual(rulesOf(s), [], s);
  assert.equal(conversationHits(`${U} asked`).length, 1);
});

test("private text: a graph source names the user only in the closed form; a role is no provenance", () => {
  for (const s of [
    `${U}, ${DAY}: a request`, `cycle 3; ${U}, ${DAY}: approved; amended: ${U}, ${DAY}: a request`, `${U}, ${DAY}: a request [NEEDS CLARIFICATION: ]`, `${U}, ${DAY}: a request. Docs read later`,
    `the flip waits for ${U}`, `docs read; ${U}'s own environment`, "review, cycle 2", `a finding ${U}'s own settings expose`, "a user of the tool", `the flip waits for ${U} (a note); x`,
    `left for ${U} to decide; decided ${DAY} by the session`,
    // A user in general, the user as an object, what the user has; the form in brackets.
    "cycle 30 audit: one lock per user", `a report from ${U}'s own machine`, `a hook prompt asks ${U}: allow or deny`, `waits for ${U}, then retries`, "a user request path in the server", `the view ${U} (on a phone) sees`,
    `(${U}, ${DAY}: a request)`, `[${U}, ${DAY}: approved]`, `${U}, ${DAY}: a request; claude-code#1: 'an issue quoted' later`, `Codex asks ${U} to trust a plugin's hooks`, "user-invoked skills", "a non-root user with a PATH", "hit the per-user limit",
  ]) {
    assert.ok(closedSource(s), s);
  }
  for (const s of [
    `${U}, ${DAY}: their words`, `user, ${DAY}, on a thing: a request`, `${U}, after a run: a request`, `audit: ${U}'s call`, `decisions on ${U} ask (a retelling)`, `on ${U}'s word`, `review; ${U} asked for it`, `decided ${DAY}, ${U}: go on`, `every message ${U} typed`,
    // A quote after the label is no end of the form.
    `${U}, ${DAY}: a request "make the loop faster, now"`, `${U}, ${DAY}: approved 'ship it tonight'`, `${U}, ${DAY}: a request) more`,
    // The user named as who asked, with no comma after the name.
    `${U}: make the loop faster, now`, `cycle ${DAY} (50), user: keep it short`, `user request (${DAY}): make it faster`, `User ask ${DAY}: make it faster`,
    `requested by user on ${DAY}`, `cycle (50): user asked for it`, `${U} (${DAY}): a request`, `from ${U}: keep it`, `${U} said so`,
    `requested by ${U}`, `changed per ${U}`, `user on ${DAY} keep it short`, `8 of ${U}'s 9 messages`, `${U}, ${DAY}: a request.Make it faster`,
    // A quote right after the form's end mark: the user's words after the label.
    `${U}, ${DAY}: a request; "make the loop faster, now"`, `${U}, ${DAY}: approved. "ship it tonight"`, `${U}, ${DAY}: a request; \u201cmake it\u201d`, `(${U}, ${DAY}: a request) "make it"`,
    `audit: ${U}\u2019s call`,
    // A quote that would end a JSON string in a line ends nothing in a parsed value.
    `${U}, ${DAY}: a request", make the loop faster`, `${U}, ${DAY}: a request."make it faster"`,
  ]) {
    assert.equal(closedSource(s), false, s);
  }
  const config = eff();
  const node = (/** @type {string} */ id, /** @type {string} */ source) => ({ id, title: "t", source });
  const head = JSON.stringify({ nodes: [node("a", `${U}, ${DAY}: old words`)] }, null, 2);
  const staged = JSON.stringify({ nodes: [node("a", `${U}, ${DAY}: old words`), node("b", `${U}, ${DAY}: a request`)], done: [node("c", `${U}, ${DAY}: new words`)] }, null, 2);
  // Only a source HEAD does not hold is judged, with the line it is on.
  const hits = sourceHits(staged, head, config);
  assert.equal(hits.length, 1);
  assert.equal(staged.split("\n")[hits[0].line - 1].includes("new words"), true);
  assert.equal(sourceHits(staged, null, config).length, 2, "no HEAD graph: every source is new");
  assert.equal(sourceHits(staged, "{ not json", config).length, 2, "a HEAD graph that is no JSON holds no source");
  assert.equal(sourceHits(`﻿${staged}`, head, config).length, 1, "a byte order mark");
  assert.throws(() => sourceHits("{ nodes: [", head, config), /^SyntaxError: it does not parse at line 1, column 3$/);
  // The parser's own message quotes the text around the fault: never passed on.
  for (const bad of [`{\n  "nodes": [\n    { "id": "n", "source": "notes from ${NAME}" },\n  ]\n}\n`, `{ "nodes": [ { "id": "n", "source": ${NAME} } ] }`]) {
    assert.throws(() => sourceHits(bad, head, config), (/** @type {Error} */ e) => !e.message.includes(NAME) && /^it does not parse/.test(e.message));
  }
  // The field and the lists the config names.
  const renamed = eff({ graph: { exports: { open: "items" }, fields: { source: "from" } } });
  assert.equal(sourceHits(JSON.stringify({ items: [{ id: "x", from: `${U}, ${DAY}: words` }] }), null, renamed).length, 1);
});

test("private text: a refusal names each place and rule with a length and never the text it matched", () => {
  const lines = new Map([
    [`docs/${NAME}.md`, [{ line: 3, text: `see ${HOME}/notes` }]],
    ["b.txt", [{ line: 1, text: "clean" }, { line: 2, text: `mail ${MAILBOX}` }]],
  ]);
  const out = privateErrors({ rules: ALL, lang: "en", lines, names: [`docs/${NAME}.md`], message: `feat: x\n\n${U}, ${DAY}: words\n`, graph: { path: ".ennyn/graph.json", hits: [{ line: 9, length: 31 }] } });
  // A line a place, so a read that fails costs its own places only; the remedy once, last.
  assert.equal(out.length, 6);
  assert.match(out[5], /^Take the private text out/);
  const e = out.join("\n");
  for (const secret of [NAME, NAME.toLowerCase(), HOME, MAILBOX, DAY]) assert.ok(!e.includes(secret), `${secret} echoed: ${e}`);
  assert.match(e, /docs\/….md:3 \(a home path, 14 characters\)/);
  assert.match(e, /b\.txt:2 \(an address commits\.addresses does not hold, 18 characters\)/);
  assert.match(e, /the name docs\/….md \(a word of this clone's private list, 9 characters\)/);
  assert.match(e, /the commit message, line 3 \(the user and a date outside/);
  assert.match(e, /\.ennyn\/graph\.json:9 \(a graph source that names the user/);
  assert.deepEqual(privateErrors({ rules: ALL, lang: "en", lines: new Map([["a", [{ line: 1, text: "clean" }]]]), names: ["a"], message: "feat: x" }), []);
  // Past PLACES places, the rest is counted.
  const many = new Map([["m.txt", Array.from({ length: PLACES + 3 }, (_, i) => ({ line: i + 1, text: HOME }))]]);
  const capped = privateErrors({ rules: ALL, lang: "en", lines: many });
  assert.equal(capped.length, PLACES + 2);
  assert.match(capped[PLACES], /^3 more place\(s\) hold private text/);
  assert.match(capped[PLACES - 1], new RegExp(`^m\\.txt:${PLACES} \\(a home path`));
});

test("private text: the number of places a refusal names is the one docs/modules.md gives", () => {
  const doc = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "docs", "modules.md"), "utf8");
  const said = [...doc.matchAll(/a line for each of the first (\w+) places/g)].map((m) => m[1]);
  assert.equal(said.length, 1, "docs/modules.md names the places once");
  const NUMBERS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];
  assert.equal(NUMBERS.indexOf(said[0]) === -1 ? Number(said[0]) : NUMBERS.indexOf(said[0]), PLACES, said[0]);
});

test("private text: a line HEAD's file already holds, moved or given a trailing comma, is not the commit's; a new one is", () => {
  const old = `  "source": "${U}, ${DAY}: old words"`;
  const added = new Map([
    ["g.json", [{ line: 4, text: `${old},` }, { line: 5, text: `    "source": "${U}, ${DAY}: new words"` }]],
    ["new.txt", [{ line: 1, text: old }]],
  ]);
  const kept = newLines(added, new Map([["g.json", `{\n${old}\n}`], ["new.txt", null]]));
  assert.deepEqual(kept.get("g.json")?.map((l) => l.line), [5]);
  assert.deepEqual(kept.get("new.txt")?.map((l) => l.line), [1], "no HEAD version: every line is new");
});

test("private text: the switches are loosened only when turned off, and the places the gate reads count on any change", () => {
  for (const k of ["home", "conversation", "addresses", "provenance", "listExpected"]) {
    assert.equal(gateKeyKind(`security.privateText.${k}`), "gate");
    const on = eff({ security: { privateText: { [k]: true } } });
    const off = eff({ security: { privateText: { [k]: false } } });
    assert.deepEqual(loosenedKeys(on, off), [`security.privateText.${k}`]);
    assert.deepEqual(loosenedKeys(off, on), []);
  }
  const off = { security: { privateText: { provenance: false } } };
  for (const [key, over] of /** @type {[string, Record<string, unknown>][]} */ ([["paths.graph", { paths: { graph: "plan.json" } }], ["paths.stateDir", { paths: { stateDir: ".git/ennyn/other" } }], ["graph.fields.source", { graph: { fields: { source: "from" } } }], ["graph.exports.done", { graph: { exports: { done: "closed" } } }], ["graph.exports.open", { graph: { exports: { open: "items" } } }], ["graph.exports.declined", { graph: { exports: { declined: "no" } } }]])) {
    assert.deepEqual(loosenedKeys(eff(), eff(over)), [key]);
    // With provenance off in both versions no rule reads the graph's place; the list's place is read whatever the switches.
    assert.deepEqual(loosenedKeys(eff(off), eff({ ...off, ...over })), key === "paths.stateDir" ? [key] : [], `${key}, provenance off in both`);
    // On in either version, the move counts: turned on with it, or turned off with it.
    assert.deepEqual(loosenedKeys(eff(off), eff(over)), [key], `${key}, provenance turned on`);
    assert.ok(loosenedKeys(eff(), eff({ ...off, ...over })).includes(key), `${key}, provenance turned off with it`);
  }
  const d = eff().security.privateText;
  assert.deepEqual(d, { home: false, conversation: false, addresses: true, provenance: true, listExpected: false });
  // Removed, the key merges to its default: a key that was on is turned off.
  assert.deepEqual(loosenedKeys(eff({ security: { privateText: { listExpected: true } } }), eff()), ["security.privateText.listExpected"]);
});

/** A repository whose first commit holds `config`, with the real commit-msg hook. @param {Record<string, unknown>} config */
function repo(config) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "en-pt-repo-")));
  git(["init", "-q", "-b", "main"], { cwd: dir });
  mkdirSync(join(dir, ".ennyn"));
  writeFileSync(join(dir, ".ennyn", "config.json"), JSON.stringify(config));
  writeFileSync(join(dir, ".ennyn", "graph.json"), JSON.stringify({ nodes: [{ id: "old", title: "t", source: `${U}, ${DAY}: old words` }] }, null, 2));
  git(["add", "-A"], { cwd: dir });
  const id = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"];
  git([...id, "commit", "-q", "--no-verify", "-m", "chore: base"], { cwd: dir });
  installHook({ cwd: dir, cliPath: CLI });
  /** Stage `files`, commit with `message`, then leave the tree as HEAD has it. @param {Record<string, string>} files @param {string} [message] */
  const attempt = (files, message = "feat: probe") => {
    for (const [p, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), text);
    }
    git(["add", "-A"], { cwd: dir });
    const r = spawnSync("git", [...id, "commit", "-q", "-m", message], { cwd: dir, encoding: "utf8" });
    if (r.status !== 0) {
      git(["reset", "-q", "--hard", "HEAD"], { cwd: dir });
      for (const p of Object.keys(files)) if (existsSync(join(dir, p))) rmSync(join(dir, p));
    }
    return r;
  };
  const add = (/** @type {string} */ input, /** @type {string[]} */ flags = []) => spawnSync(process.execPath, [CLI, "private-text", "add", ...flags], { cwd: dir, input, encoding: "utf8" });
  return { dir, attempt, add };
}

test("private text hook: each rule refuses a commit by place and rule, never the text; a clean commit passes", () => {
  const r = repo({ commits: { addresses: ["me@x.test"] }, security: { privateText: { home: true, conversation: true } } });
  const added = r.add(`${NAME}\n`);
  assert.equal(added.status, 0, added.stderr);
  const file = readFileSync(join(r.dir, ".git", "ennyn", "private-literals"), "utf8");
  assert.ok(!file.toLowerCase().includes(NAME.toLowerCase()), "the list holds digests, not the word");
  const cases = /** @type {[string, Record<string, string>, string, RegExp][]} */ ([
    ["a listed word in a line", { "a.txt": `about ${NAME.toUpperCase()}\n` }, "feat: probe", /a\.txt:1 \(a word of this clone's private list, 9 characters\)/],
    ["a listed word in a name", { [`docs/${NAME.toLowerCase()}-notes.md`]: "plain\n" }, "feat: probe", /the name "?docs\/…-notes\.md"? \(a word of this clone's private list/],
    ["a home path", { "b.txt": `cd ${HOME}/app\n` }, "feat: probe", /b\.txt:1 \(a home path/],
    ["an address", { "c.txt": `ask ${MAILBOX}\n` }, "feat: probe", /c\.txt:1 \(an address commits\.addresses does not hold/],
    ["a conversation shape", { "d.txt": `ok\nValue kept: ${U} asked for it\n` }, "feat: probe", /d\.txt:2 \(an act of the user retold/],
    ["the message", { "e.txt": "plain\n" }, `feat: probe\n\nsee ${HOME}/x\n`, /the commit message, line 3 \(a home path/],
    ["a GitHub app's co-author trailer", { "e.txt": "plain\n" }, `feat: probe\n\nCo-authored-by: helper[bot] <41+helper[bot]@${"users.noreply.github"}.com>\n`, /the commit message, line 3 \(an address commits\.addresses does not hold/],
    ["a graph source", { ".ennyn/graph.json": JSON.stringify({ nodes: [{ id: "old", title: "t", source: `${U}, ${DAY}: old words` }, { id: "new", title: "t", source: `audit: ${U}'s call` }] }, null, 2) }, "feat: probe", /\.ennyn\/graph\.json:\d+ \(a graph source that names the user/],
  ]);
  for (const [what, files, message, place] of cases) {
    const c = r.attempt(files, message);
    assert.equal(c.status, 1, `${what}: ${c.stderr}`);
    assert.match(c.stderr, place, what);
    assert.match(c.stderr, /private text \(security\.privateText\)/, what);
    for (const secret of [NAME, NAME.toLowerCase(), NAME.toUpperCase(), HOME, MAILBOX, `${U} asked`, `${U}'s call`]) assert.ok(!c.stderr.includes(secret), `${what}: echoed`);
  }
  // A node HEAD already holds is not the commit's to fix; a new one in the closed form passes, and so does clean text.
  const graph = JSON.stringify({ nodes: [{ id: "old", title: "t", source: `${U}, ${DAY}: old words`, status: "planned" }, { id: "new", title: "t", source: `${U}, ${DAY}: a request` }, { id: "br", title: "t", source: `(${U}, ${DAY}: a request)` }] }, null, 2);
  const clean = r.attempt({ ".ennyn/graph.json": graph, "f.txt": `mail a@x.test, me@X.test; ${U}'s own settings\n` }, "feat: clean");
  assert.equal(clean.status, 0, clean.stderr);
  assert.doesNotMatch(clean.stderr, /private/);
  // The old node moved to another list, its source line given a comma: the line is HEAD's; a new line with a hit is not.
  const moved = JSON.stringify({ nodes: [{ id: "new", title: "t", source: `${U}, ${DAY}: a request` }, { id: "br", title: "t", source: `(${U}, ${DAY}: a request)` }], done: [{ id: "old", title: "t", source: `${U}, ${DAY}: old words`, status: "done" }] }, null, 2);
  const move = r.attempt({ ".ennyn/graph.json": moved }, "chore: move");
  assert.equal(move.status, 0, move.stderr);
  const beside = r.attempt({ "g.txt": `${U}, ${DAY}: old words, again\n` });
  assert.equal(beside.status, 1, "the same words in a new line");
});

test("private text hook: the defaults run provenance alone; a broken list is said and the rest still runs", () => {
  const r = repo({});
  const home = r.attempt({ "a.txt": `${HOME} ${U} asked ${MAILBOX}\nKept: ${U} asked for it\n` });
  assert.equal(home.status, 0, home.stderr);
  const source = r.attempt({ ".ennyn/graph.json": JSON.stringify({ nodes: [{ id: "n", title: "t", source: `${U}, ${DAY}: words` }] }) });
  assert.equal(source.status, 1, source.stderr);
  assert.match(source.stderr, /\.ennyn\/graph\.json:1 \(a graph source/);
  const notJson = r.attempt({ ".ennyn/graph.json": "{ nodes: [" });
  assert.equal(notJson.status, 1);
  assert.match(notJson.stderr, /was not checked for the graph's sources: the staged \.ennyn\/graph\.json is no JSON \(it does not parse at line 1, column 3\)/);
  for (const bad of [`{\n  "nodes": [\n    { "id": "n", "source": "notes from ${NAME}" },\n  ]\n}\n`, `{ "nodes": [ { "id": "n", "source": ${NAME} } ] }`]) {
    const c = r.attempt({ ".ennyn/graph.json": bad });
    assert.equal(c.status, 1);
    assert.ok(!c.stderr.includes(NAME), "the parser's excerpt is not printed");
  }
  mkdirSync(join(r.dir, ".git", "ennyn"), { recursive: true });
  writeFileSync(join(r.dir, ".git", "ennyn", "private-literals"), "folded nothex\n");
  const said = r.attempt({ "b.txt": "plain\n" });
  assert.equal(said.status, 0, said.stderr);
  assert.match(said.stderr, /list of private words was not checked: it could not be read \(line 1 is not/);
  // By hand a list that does not read fails the command.
  writeFileSync(join(r.dir, ".git", "MSG"), "feat: x\n");
  const byHand = spawnSync(process.execPath, [CLI, "commit-check", ".git/MSG"], { cwd: r.dir, encoding: "utf8" });
  assert.notEqual(byHand.status, 0);
  assert.match(byHand.stderr, /list of private words was not checked/);
});

test("private text hook: with provenance off a graph source passes; with it on the same source is refused", () => {
  const graph = { ".ennyn/graph.json": JSON.stringify({ nodes: [{ id: "n", title: "t", source: `audit: ${U}'s call` }] }) };
  assert.equal(repo({ security: { privateText: { provenance: false } } }).attempt(graph).status, 0);
  assert.equal(repo({}).attempt(graph).status, 1);
});

test("private text hook: the message is read as git stores it: a template line git strips holds no private text; a line it keeps does", () => {
  const r = repo({});
  r.add(`${NAME}\n`);
  git(["checkout", "-q", "-b", `feature/${NAME.toLowerCase()}-x`], { cwd: r.dir });
  const editor = join(r.dir, ".git", "editor.sh");
  // The editor writes a subject above git's template and keeps the template, as a person typing does.
  writeFileSync(editor, `#!/bin/sh\nf="$1"\n{ printf 'feat: from the editor\\n\\n%s\\n' "$EXTRA"; cat "$f"; } > "$f.new" && mv "$f.new" "$f"\n`);
  chmodSync(editor, 0o755);
  writeFileSync(join(r.dir, "a.txt"), "plain\n");
  git(["add", "a.txt"], { cwd: r.dir });
  const id = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"];
  const run = (/** @type {string} */ extra) => spawnSync("git", [...id, "commit", "-q"], { cwd: r.dir, encoding: "utf8", env: { ...process.env, GIT_EDITOR: editor, EXTRA: extra } });
  const kept = run(`about ${NAME}`);
  assert.equal(kept.status, 1, "a line git keeps");
  assert.match(kept.stderr, /the commit message, line 3 \(a word of this clone's private list/);
  const stripped = run("plain body");
  assert.equal(stripped.status, 0, stripped.stderr);
  assert.match(git(["log", "-1", "--format=%B"], { cwd: r.dir }), /^feat: from the editor\n\nplain body\n/);
  assert.ok(!git(["log", "-1", "--format=%B"], { cwd: r.dir }).includes(NAME.toLowerCase()), "git stored no template line");
});

test("private text add: words from stdin, one a line, hashed; no word is printed; a line that is no word adds nothing", () => {
  const r = repo({});
  const bad = r.add(`${NAME}\ntwo words\n`);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /line\(s\) 2 of the input are no single word/);
  assert.ok(!bad.stderr.includes("two words") && !bad.stderr.includes(NAME));
  assert.equal(existsSync(join(r.dir, ".git", "ennyn", "private-literals")), false, "nothing written");
  assert.equal(r.add("\n\n").status, 1, "no word");
  const ok = r.add(`${NAME}\n${NAME}\nOther\n`, ["--exact"]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /Added 2 word\(s\) to .*private-literals, hashed; 1 already there/);
  assert.ok(!ok.stdout.includes(NAME) && !ok.stderr.includes(NAME));
  const again = r.add(`${NAME}\n`, ["--exact"]);
  assert.match(again.stdout, /Added 0 word\(s\).*1 already there/);
  const text = readFileSync(join(r.dir, ".git", "ennyn", "private-literals"), "utf8");
  assert.deepEqual(text.trim().split("\n"), [`exact 9 ${digest(NAME)}`, `exact 5 ${digest("Other")}`]);
  writeFileSync(join(r.dir, ".git", "ennyn", "private-literals"), "broken\n");
  const refused = r.add("Another\n");
  assert.notEqual(refused.status, 0);
  assert.equal(readFileSync(join(r.dir, ".git", "ennyn", "private-literals"), "utf8"), "broken\n", "a broken list is not added to");
});

const EXPECTED = { security: { privateText: { listExpected: true } } };
/** The missing-list line of commit-check, as it opens. */
const MISSING = /security\.privateText: no word of a private list was checked/;
/** doctor's lines on the list, as `<mark> <text>`. @param {string} dir */
const doctorList = (dir) => {
  const r = spawnSync(process.execPath, [CLI, "doctor"], { cwd: dir, encoding: "utf8" });
  return r.stdout.split("\n").filter((l) => /private words/.test(l));
};

test("private list expected: with the key on and no list, each commit and doctor say no word was checked, and the commit passes", () => {
  const r = repo(EXPECTED);
  const c = r.attempt({ "a.txt": "plain\n" });
  assert.equal(c.status, 0, c.stderr);
  assert.match(c.stderr, MISSING);
  assert.match(c.stderr, /\.git\/ennyn\/private-literals/, "the place, as the config spells it");
  assert.match(c.stderr, /copy the file from another clone's state dir over a private channel, or run ennyn private-text add/);
  assert.ok(!c.stderr.includes(r.dir), "no machine's path");
  // Every commit, not the first only.
  const again = r.attempt({ "b.txt": "plain\n" });
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stderr, MISSING);
  // By hand too, and it fails nothing.
  writeFileSync(join(r.dir, ".git", "MSG"), "feat: x\n");
  const byHand = spawnSync(process.execPath, [CLI, "commit-check", ".git/MSG"], { cwd: r.dir, encoding: "utf8" });
  assert.equal(byHand.status, 0, byHand.stderr);
  assert.match(byHand.stderr, MISSING);
  const said = doctorList(r.dir);
  assert.equal(said.length, 1, said.join("\n"));
  assert.match(said[0], /^! security\.privateText: the clone .* has no list of private words at \.git\/ennyn\/private-literals/);
  // A file with no entry checks no word either.
  mkdirSync(join(r.dir, ".git", "ennyn"), { recursive: true });
  writeFileSync(join(r.dir, ".git", "ennyn", "private-literals"), "# none yet\n");
  assert.match(r.attempt({ "c.txt": "plain\n" }).stderr, MISSING, "an empty list");
  assert.match(doctorList(r.dir)[0] ?? "", /^! /, "doctor, an empty list");
});

test("private list expected: with a list, or with the key off, neither line; an unread list is said as before, never as missing", () => {
  const r = repo(EXPECTED);
  assert.equal(r.add(`${NAME}\n`).status, 0);
  const c = r.attempt({ "a.txt": "plain\n" });
  assert.equal(c.status, 0, c.stderr);
  assert.doesNotMatch(c.stderr, MISSING);
  const listed = doctorList(r.dir);
  assert.equal(listed.length, 1, listed.join("\n"));
  assert.match(listed[0], /^✓ security\.privateText: this clone holds a list of private words/);
  // A digest with no length (the hygiene test's old form): doctor counts it; the word added again sizes it.
  const file = join(r.dir, ".git", "ennyn", "private-literals");
  writeFileSync(file, `${readFileSync(file, "utf8")}folded ${digest("q1w2" + "e3r4")}\n`);
  const unsized = doctorList(r.dir);
  assert.equal(unsized.length, 1, unsized.join("\n"));
  assert.match(unsized[0], /^! security\.privateText: 1 entr\(ies\) of the list of private words at \.git\/ennyn\/private-literals carry no length/);
  assert.equal(r.add(`${"q1w2" + "e3r4"}\n`).status, 0);
  assert.match(doctorList(r.dir)[0] ?? "", /^✓ /, "added again, the entry has its length");
  const off = repo({});
  const plain = off.attempt({ "a.txt": "plain\n" });
  assert.equal(plain.status, 0, plain.stderr);
  assert.doesNotMatch(plain.stderr, MISSING);
  assert.deepEqual(doctorList(off.dir), [], "the key off: doctor reads no list");
  writeFileSync(join(r.dir, ".git", "ennyn", "private-literals"), "folded nothex\n");
  const broken = r.attempt({ "b.txt": "plain\n" });
  assert.equal(broken.status, 0, broken.stderr);
  assert.match(broken.stderr, /list of private words was not checked: it could not be read/);
  assert.doesNotMatch(broken.stderr, MISSING);
  const unread = doctorList(r.dir);
  assert.equal(unread.length, 1, unread.join("\n"));
  assert.match(unread[0], /^✗ security\.privateText: the list of private words could not be read \(line 1 is not/);
});

test("private list expected: turning the key off, or removing it, is a loosening the hook refuses without the approval line", () => {
  const r = repo(EXPECTED);
  const KEY = "security.privateText.listExpected";
  for (const [what, config] of /** @type {[string, Record<string, unknown>][]} */ ([["turned off", { security: { privateText: { listExpected: false } } }], ["removed", {}]])) {
    const refused = r.attempt({ ".ennyn/config.json": JSON.stringify(config) }, "chore: drop the list");
    assert.equal(refused.status, 1, `${what}: ${refused.stderr}`);
    assert.match(refused.stderr, /This commit loosens security\.privateText\.listExpected\b/, what);
  }
  const approved = r.attempt({ ".ennyn/config.json": JSON.stringify({}) }, `chore: drop the list\n\n${LOOSENING_LINE} ${KEY}\n`);
  assert.equal(approved.status, 0, approved.stderr);
  // Turned on again: a tightening, no line asked.
  const on = r.attempt({ ".ennyn/config.json": JSON.stringify(EXPECTED) }, "chore: expect the list");
  assert.equal(on.status, 0, on.stderr);
});
