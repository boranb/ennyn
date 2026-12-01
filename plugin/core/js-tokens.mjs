/**
 * A JavaScript tokenizer that reads text, with no parser: comments dropped, a string's value without its quotes, a
 * template's text parts as `tmpl` and its `${}` as code, a regular expression literal as `re` with its slashes and
 * flags. A `/` starts a regular expression at the start, after punctuation other than `)` and `]`, after a keyword
 * that takes an expression and after a template part; elsewhere it is a division. A regular expression it takes for a
 * division is read as code, and a backtick in it opens a template that hides the lines after it up to the next
 * backtick. TypeScript reads as JavaScript with its types as more words. Read by test/kill-signal.mjs (the kill
 * signal reader) and impact/siblings.mjs (`ennyn siblings`).
 */

/** Words after which a `/` starts a regular expression. */
const BEFORE_REGEX = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);

/** @typedef {{ t: "id" | "num" | "str" | "tmpl" | "re" | "p", v: string, line: number }} Token */

/**
 * The source's tokens; comments dropped, a string's value without its quotes, a template's text parts as `tmpl`.
 * @param {string} s @returns {Token[]}
 */
export function tokens(s) {
  /** @type {Token[]} */
  const out = [];
  /** @type {string[]} what each open `{` is: a block or object, or a template's `${` */
  const braces = [];
  let i = 0;
  let line = 1;
  const push = (/** @type {Token["t"]} */ t, /** @type {string} */ v, /** @type {number} */ at) => out.push({ t, v, line: at });
  /** A template's text from `i` to its end or its next `${`. */
  const template = () => {
    const at = line;
    let text = "";
    while (i < s.length) {
      const c = s[i];
      if (c === "\\") {
        text += s.slice(i, i + 2);
        if (s[i + 1] === "\n") line++;
        i += 2;
      } else if (c === "`") {
        i++;
        push("tmpl", text, at);
        return;
      } else if (c === "$" && s[i + 1] === "{") {
        i += 2;
        braces.push("${");
        push("tmpl", text, at);
        return;
      } else {
        if (c === "\n") line++;
        text += c;
        i++;
      }
    }
    push("tmpl", text, at);
  };
  if (s.startsWith("#!")) i = s.indexOf("\n") < 0 ? s.length : s.indexOf("\n");
  while (i < s.length) {
    const c = s[i];
    if (c === "\n") {
      line++;
      i++;
    } else if (/\s/.test(c)) i++;
    else if (c === "/" && s[i + 1] === "/") {
      while (i < s.length && s[i] !== "\n") i++;
    } else if (c === "/" && s[i + 1] === "*") {
      const end = s.indexOf("*/", i + 2);
      const stop = end < 0 ? s.length : end + 2;
      for (let k = i; k < stop; k++) if (s[k] === "\n") line++;
      i = stop;
    } else if (c === '"' || c === "'") {
      const at = line;
      let k = i + 1;
      let text = "";
      while (k < s.length && s[k] !== c && s[k] !== "\n") {
        if (s[k] === "\\") {
          if (s[k + 1] === "\n") line++;
          text += s.slice(k, k + 2);
          k += 2;
        } else text += s[k++];
      }
      i = k + 1;
      push("str", text, at);
    } else if (c === "`") {
      i++;
      template();
    } else if (c === "/") {
      const prev = out[out.length - 1];
      const regex = !prev || (prev.t === "p" && prev.v !== ")" && prev.v !== "]") || (prev.t === "id" && BEFORE_REGEX.has(prev.v)) || prev.t === "tmpl";
      if (!regex) {
        push("p", "/", line);
        i++;
        continue;
      }
      let k = i + 1;
      let inClass = false;
      while (k < s.length && s[k] !== "\n") {
        if (s[k] === "\\") k += 2;
        else if (s[k] === "[") (inClass = true), k++;
        else if (s[k] === "]") (inClass = false), k++;
        else if (s[k] === "/" && !inClass) break;
        else k++;
      }
      k++;
      while (k < s.length && /[a-z]/i.test(s[k])) k++;
      push("re", s.slice(i, k), line);
      i = k;
    } else if (/[A-Za-z_$]/.test(c)) {
      const m = /^[\w$]+/.exec(s.slice(i, i + 200));
      const word = m ? m[0] : c;
      push("id", word, line);
      i += word.length;
    } else if (/\d/.test(c) || (c === "." && /\d/.test(s[i + 1] ?? ""))) {
      const m = /^[\w.]+/.exec(s.slice(i, i + 100));
      const num = m ? m[0] : c;
      push("num", num, line);
      i += num.length;
    } else if (c === "{") {
      braces.push("{");
      push("p", c, line);
      i++;
    } else if (c === "}") {
      i++;
      if (braces.pop() === "${") template();
      else push("p", c, line);
    } else if (s.startsWith("...", i)) {
      push("p", "...", line);
      i += 3;
    } else if (s.startsWith("=>", i) || s.startsWith("?.", i)) {
      push("p", s.slice(i, i + 2), line);
      i += 2;
    } else {
      push("p", c, line);
      i++;
    }
  }
  return out;
}

export const OPEN = { "(": ")", "[": "]", "{": "}" };

/**
 * The index of the token that closes the one at `at`, or -1.
 * @param {Token[]} ts @param {number} at
 */
export function closing(ts, at) {
  /** @type {string[]} */
  const want = [];
  for (let k = at; k < ts.length; k++) {
    const { t, v } = ts[k];
    if (t !== "p") continue;
    if (v in OPEN) want.push(OPEN[/** @type {keyof typeof OPEN} */ (v)]);
    else if (v === ")" || v === "]" || v === "}") {
      if (want.pop() !== v) return -1;
      if (!want.length) return k;
    }
  }
  return -1;
}

/**
 * For every token, the index of the token that closes it, as `closing` answers for each opening bracket, in one pass:
 * -1 for a bracket left open, for every bracket open when a closer of another kind comes, and for every token that
 * opens nothing. `closing` scans from its bracket to the end, so asked of every bracket of a text whose brackets never
 * close it takes time in the square of its length; this does not.
 * @param {Token[]} ts @returns {Int32Array}
 */
export function brackets(ts) {
  const out = new Int32Array(ts.length).fill(-1);
  /** @type {number[]} */
  const open = [];
  for (let k = 0; k < ts.length; k++) {
    const { t, v } = ts[k];
    if (t !== "p") continue;
    if (v in OPEN) open.push(k);
    else if (v === ")" || v === "]" || v === "}") {
      const at = open.pop();
      // A closer of another kind: every bracket still open meets it before its own, and `closing` gives each -1.
      if (at === undefined || OPEN[/** @type {keyof typeof OPEN} */ (ts[at].v)] !== v) open.length = 0;
      else out[at] = k;
    }
  }
  return out;
}
