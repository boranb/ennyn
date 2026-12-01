/**
 * Which command text deletes a path it does not spell out: `rm` with `-r`, `-R`, `--recursive` or `-f` (`--force`)
 * whose path holds an expansion the shell fills in only when the command runs. The PreToolUse hook
 * (hooks/rm-targets.mjs) refuses what this names, in every permission mode, and names the reason and the literal path
 * to write instead. It reads text and runs nothing. In cycle 69 an author ran `rm -rf` on a variable's path twice, and
 * the orchestrator once, minutes after writing the rule against it down: an unset or empty variable turns
 * `rm -rf "$X/"` into `rm -rf /`, and a glob or `~` reaches whatever the folder or the home holds at run time.
 *
 * The text goes through the push reader's one pass (push-spellings.mjs `commandsOf`) and the kill reader's program
 * places (kill-targets.mjs `programs`): a program's name at a command's head, past assignments and shell grammar, and
 * at any word after a head that runs its words (a wrapper such as `sudo`, `env`, `nohup`, `time`; a shell; `xargs`;
 * `find`; `ssh`). A shell's text (`bash -c "…"`, `ssh host '…'`, `eval "…"`) is read again, an expansion of the outer
 * text standing as one there, up to the kill reader's depth.
 *
 * - Refused, `variable`: an operand with a parameter or arithmetic expansion in it, quoted or not (`$X`, `"${X}/b"`,
 *   `$1`, `$$`). Refused, `substitution`: a command or process substitution (`$(pwd)/x`, a backtick). Refused, `glob`:
 *   `*`, `?` or a bracket expression no quote or backslash covers. Refused, `tilde`: a leading `~` no quote covers
 *   (`~/x`, `~user`), which is the home of whoever runs it.
 * - Refused, `piped`: `rm -r`/`-f` after `xargs` or `parallel`, whose paths come from a pipe at run time; refused,
 *   `find`: `find` with `-delete`, or `-exec`/`-execdir`/`-ok` running `rm`, whose starting point holds any of the
 *   shapes above (an empty one is no starting point, and GNU find then starts at `.`). The paths a literal starting
 *   point leads to are find's, read from the disk, and pass: the starting point is what an empty variable would move.
 * - Refused, `unread`: text it cannot read whole (not closed, over the ceiling) that holds `rm` with such a flag.
 * - Passes: every operand a literal path, absolute or relative, quoted or not, brace expansion included (`{a,b}`
 *   names its words); `rm` with none of those flags (`rm "$f"`, `rm -i *.log`); `--` ends the options; a word that
 *   only mentions rm (`echo rm -rf $X`, `git commit -m "rm -rf $X"`, a quoted here-document).
 *
 * When the same text set the variable once, to a literal value, before the rm (`D=/tmp/a; rm -rf "$D/b"`), the
 * refusal names the path that value gives (`/tmp/a/b`); otherwise it asks for the literal path the variable holds.
 *
 * Stated limits, not chased: a script the agent writes and then runs, an interpreter (`python -c`, `node -e`), an
 * alias or a function defined earlier, flags held in a variable (`rm $OPTS x`), a command held in a variable, a path
 * a literal symbolic link leads elsewhere, PowerShell's `Remove-Item` and its `rm` alias (read only where its words
 * look like rm's), other programs that delete (`rimraf`, `git clean`, `rsync --delete`), and a hook that crashes or
 * times out: Claude Code runs the call.
 */

import { GAP, RUNS, WRAPS, commandsOf } from "./push-spellings.mjs";
import { is, programs, unglued } from "./kill-targets.mjs";

/** rm, and coreutils' `grm` as Homebrew installs it on macOS. */
const RM = /^g?rm$/i;
const FIND = /^g?find$/i;
/** Programs that hand their words input from a pipe. */
const FEEDS = /^(xargs|parallel)$/i;
/** Heads after which a word holding a space or an expansion is a shell's text: read again. */
const OPENS = /^(ssh|sudo|doas|find|xargs|parallel)$/i;
/** An rm with a recursive or force flag, for text it cannot read whole. */
const RM_WORD = /(?<![\w.-])g?rm\s+(?:-\S*\s+)*?(?:-[a-zA-Z]*[rRf]|--(?:r|f))/;
/** find's options before its starting points: `-H`, `-L`, `-P` (GNU, BSD), BSD's `-E`, `-X`, `-s`, `-x`, `-d`, GNU's `-D <debug>` and `-O<n>`. */
const FIND_OPTION = /^-([HLPEXsxd]+|O\d*)$/;
/** find's actions that delete: `-delete`, and a run of rm. */
const FIND_RUNS = /^-(exec|execdir|ok|okdir)$/;
/** How deep a shell's text is read again: the kill reader's depth. */
const DEPTH = 4;

/**
 * @typedef {import("./push-spellings.mjs").Word} Word
 * @typedef {"variable" | "substitution" | "glob" | "tilde"} Shape
 * @typedef {{ why: Shape | "piped" | "find" | "unread", part: string, word?: string, shape?: Shape, path?: string }} Refusal
 *   `word`: the operand as written; `shape`: what in it the shell fills in (for `find`, its starting point's); `path`:
 *   the literal path the same text's assignment gives it
 */

/**
 * The characters of a word's spelling no quote or backslash covers, each covered one as U+0001: `"$X"/*` gives
 * `\u0001\u0001\u0001\u0001/*`.
 * @param {string} raw
 */
function bare(raw) {
  let out = "";
  /** @type {string | null} */
  let q = null;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (q === "'") {
      if (c === "'") q = null;
      else out += "\u0001";
    } else if (q === "$'") {
      if (c === "\\") i++;
      else if (c === "'") q = null;
      out += "\u0001";
    } else if (q === '"') {
      if (c === '"') q = null;
      else {
        if (c === "\\") i++;
        out += "\u0001";
      }
    } else if (c === "\\") {
      i++;
      out += "\u0001";
    } else if (c === "$" && raw[i + 1] === "'") {
      q = "$'";
      i++;
    } else if (c === "'" || c === '"') q = c;
    else out += c;
  }
  return out;
}

/** `${X:?}`: an empty or unset value stops the command before rm runs. */
const GUARDED = /^\$\{[A-Za-z_]\w*:\?[^}]*\}$/;
/** A plain expansion of a name: `$X`, `${X}`. */
const PLAIN = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})$/;
/** The shell's own PID, never empty: `/tmp/x-$$`. */
const OWN_PID = /^\$(\$|\{\$\})$/;
/** Names the shell sets to a folder: a value built on them is the session's. */
const SHELL_SET = /^(HOME|PWD)$/;
/** A tilde prefix the home does not settle: `~user`, `~+` (the working folder), `~-` (the last one), `~2` (the folder stack). */
const TILDE = /^~[^/\u0001]/;

/**
 * @typedef {{ safe: boolean, value: string | null, at: number }} Setting how this text sets a name: `safe`, its value
 *   is the text's own, every setting a literal path, one built only on `~`, `$HOME`, `$PWD` and names set so, a
 *   `$(mktemp …)`, or a `for` loop over literal words; `value`, the literal of its one setting; `at`, where its first
 *   setting starts
 */

/** The expansions of a word that stand in it, not inside another: `$(mktemp -d "${T}/x")` and not `${T}`. @param {Word} w */
const outermost = (w) => w.exps.filter((e) => !w.exps.some((o) => o !== e && o.includes(e)));

/**
 * Whether each expansion of a word (its outermost, in order) is one `ok` accepts, with the word's text between them
 * left: null when the GAPs and the expansions do not pair (a backtick, a nested one).
 * @param {Word} w @param {(e: string) => boolean} ok @returns {{ ok: boolean, rest: string } | null}
 */
function expansions(w, ok) {
  const exps = outermost(w);
  let k = 0;
  let rest = "";
  let good = true;
  for (let i = 0; i < w.text.length; i++) {
    if (w.text[i] !== GAP) {
      rest += w.text[i];
      continue;
    }
    const e = exps[k++];
    if (e === undefined) return null;
    if (e.startsWith("${")) {
      if (w.text[i + 1] !== GAP) return null;
      i++;
    }
    good &&= ok(e);
    rest += "\u0001";
  }
  return k === exps.length ? { ok: good, rest } : null;
}

/**
 * How this text sets each name, in its order: every assignment (`X=…`, after `export`, `local` or `readonly` too),
 * loop (`for`, `select`) and read (`read`, `mapfile`, `readarray`, `getopts`, and `unset`) of it.
 * @param {import("./push-spellings.mjs").Cmd[]} cmds @param {Map<string, Setting>} outer @returns {Map<string, Setting>}
 */
function settings(cmds, outer) {
  /** @type {Map<string, Setting>} */
  const out = new Map();
  /** @param {string} name @param {boolean} safe @param {string | null} value @param {number} at */
  const set = (name, safe, value, at) => {
    const was = out.get(name);
    out.set(name, was ? { safe: was.safe && safe, value: null, at: Math.min(was.at, at) } : { safe, value, at });
  };
  /** A name whose value is the session's or this text's own, set before `at`. @param {string} e @param {number} at */
  const known = (e, at) => {
    const m = PLAIN.exec(e);
    const name = m ? (m[1] ?? m[2]) : null;
    if (name === null) return OWN_PID.test(e);
    if (SHELL_SET.test(name) && !out.has(name) && !outer.has(name)) return true;
    const s = out.get(name) ?? outer.get(name);
    return Boolean(s?.safe && s.at < at);
  };
  const NAME = /^[A-Za-z_]\w*$/;
  for (const cmd of cmds) {
    const ws = cmd.words;
    ws.forEach((w, i) => {
      const t = w.text;
      if (/^(for|select)$/.test(t) && w.literal && NAME.test(ws[i + 1]?.text ?? "")) {
        const list = ws[i + 2]?.text === "in" ? ws.slice(i + 3) : null;
        set(ws[i + 1].text, list !== null && list.every((x) => !x.text.includes(GAP) && !/[*?[~]/.test(bare(x.raw ?? x.text))), null, cmd.at);
      } else if (/^(read|mapfile|readarray|getopts|unset)$/.test(t) && w.literal) {
        for (const x of ws.slice(i + 1)) if (NAME.test(x.text)) set(x.text, false, null, cmd.at);
      } else {
        const m = /^([A-Za-z_]\w*)(\+?)=/.exec(t);
        if (!m) return;
        const value = { ...w, text: t.slice(m[0].length), raw: (w.raw ?? t).slice(m[0].length) };
        const exps = outermost(w);
        const mktemp = value.text === GAP && exps.length === 1 && /^\$\(\s*mktemp(\s|\))/.test(exps[0]);
        const built = expansions(value, (e) => known(e, cmd.at));
        // `~` and `~/…` at the start, unquoted: the home, as an assignment expands it.
        const open = bare(value.raw).replace(/^~(?=\/|$)/, "");
        const plain = built !== null && built.ok && value.text !== "" && !/[*?[\]\s]/.test(built.rest) && !open.includes("~");
        const merged = new Map([...outer, ...out]);
        const path = !m[2] && plain ? literalPath(value, merged, cmd.at) : undefined;
        set(m[1], !m[2] && (mktemp || plain), path ?? null, cmd.at);
      }
    });
  }
  for (const [name, v] of outer) if (!out.has(name)) out.set(name, v);
  return out;
}

/**
 * What in a path operand the shell fills in when the command runs, so the path can be one the text does not spell
 * out, or null. An expansion that starts the path and is followed by `/` is one always, unless `${X:?}` guards it:
 * empty, it turns the path into one under `/` (Claude Code's own check asks about it, and an unattended run waits). Any
 * other expansion is one when its value is not this text's own (Setting), set before `at`.
 * @param {Word} w @param {Map<string, Setting>} names @param {number} at @returns {Shape | null}
 */
function shapeOf(w, names, at) {
  const raw = w.raw ?? w.text;
  const gaps = w.text.split(GAP).length - 1;
  if (gaps) {
    // A backtick leaves a GAP no `$` expansion accounts for (`${…}` leaves two).
    const counted = w.exps.reduce((n, e) => n + (e.startsWith("${") ? 2 : 1), 0);
    if (gaps > counted || w.exps.some((e) => /^[$<>]\((?!\()/.test(e))) return "substitution";
    const first = outermost(w)[0];
    if (/^\u0000+\//.test(w.text) && !GUARDED.test(first)) return "variable";
    const own = (/** @type {string} */ e) => {
      if (GUARDED.test(e) || OWN_PID.test(e)) return true;
      const m = PLAIN.exec(e);
      const s = m ? names.get(m[1] ?? m[2]) : undefined;
      return Boolean(s?.safe && s.at < at);
    };
    if (!expansions(w, own)?.ok) return "variable";
  }
  let open = raw;
  for (const e of [...w.exps].sort((a, b) => b.length - a.length)) open = open.split(e).join("\u0001");
  open = bare(open);
  if (/[*?]|\[[^\]]*\]/.test(open)) return "glob";
  if (TILDE.test(open)) return "tilde";
  return null;
}

/** A word's spelling with its quote marks and backslashes taken out, as the shell passes it. @param {string} raw */
function unquoted(raw) {
  let out = "";
  /** @type {string | null} */
  let q = null;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (q === "'" ? c === "'" : q === '"' ? c === '"' : c === "'" || c === '"') {
      q = q ? null : c;
      continue;
    }
    if (c === "\\" && q !== "'") {
      out += raw[++i] ?? "";
      continue;
    }
    out += c;
  }
  return out;
}

/**
 * The literal path a word gives when every expansion in it is `$NAME` or `${NAME}` of a name this text set, before
 * `at`, to a value it knows, or undefined; a path with a glob or a tilde it does not settle is none.
 * @param {Word} w @param {Map<string, Setting>} values @param {number} at
 */
function literalPath(w, values, at) {
  let raw = w.raw ?? "";
  for (const e of w.exps) {
    const m = PLAIN.exec(e);
    const v = m && values.get(m[1] ?? m[2]);
    if (!v || v.value === null || v.at >= at) return undefined;
    raw = raw.split(e).join(v.value.replace(/[\\"$`*?[\]]/g, "\\$&"));
  }
  const open = bare(raw);
  if (/[*?$`]|\[[^\]]*\]/.test(open) || TILDE.test(open)) return undefined;
  return unquoted(raw);
}

/**
 * The flags and operands of an rm's words: whether it recurses or forces, and the words that name paths.
 * @param {Word[]} args
 */
function rmArgs(args) {
  let flagged = false;
  let ended = false;
  /** @type {Word[]} */
  const paths = [];
  for (const w of args) {
    const t = w.text;
    if (!ended && t === "--") ended = true;
    else if (!ended && t.startsWith("--") && t.length > 2) {
      const name = t.slice(2).split("=")[0].toLowerCase();
      // GNU takes an unambiguous prefix of a long option: `--rec`, `--f`.
      if ("recursive".startsWith(name) || "force".startsWith(name) || name.includes(GAP)) flagged = true;
    } else if (!ended && t.startsWith("-") && t.length > 1) {
      if (/[rRf\u0000]/.test(t.slice(1))) flagged = true;
    } else paths.push(w);
  }
  return { flagged, paths };
}

/** @param {Word[]} words */
const shown = (words) => words.map((w) => w.text.replace(/\u0000+/g, "$…")).join(" ").slice(0, 200);

/**
 * A word of this text as the shell it runs is given it: each expansion's source where it stands, so that shell's reading
 * sees `$X` where this one expands X; `${E}` for each when the word's expansions cannot be told apart (a backtick, a
 * nested one).
 * @param {Word} w
 */
function spelled(w) {
  const fallback = w.text.replace(/\u0000+/g, "${E}");
  const exps = outermost(w);
  let out = "";
  let k = 0;
  for (let i = 0; i < w.text.length; i++) {
    if (w.text[i] !== GAP) {
      out += w.text[i];
      continue;
    }
    const e = exps[k++];
    if (e === undefined) return fallback;
    out += e;
    if (e.startsWith("${")) {
      if (w.text[i + 1] !== GAP) return fallback;
      i++;
    }
  }
  return k === exps.length ? out : fallback;
}

/**
 * @param {string} command @param {number} depth @param {Map<string, Setting>} outer the settings of the text that
 *   runs this one, each counted as made before it
 * @returns {Refusal | null}
 */
function read(command, depth, outer) {
  const parsed = commandsOf(command);
  if (!parsed) return RM_WORD.test(command) ? { why: "unread", part: command.slice(0, 200) } : null;
  const values = settings(parsed.cmds, outer);
  for (const cmd of parsed.cmds) {
    const words = unglued(cmd.words);
    const { at } = programs(words);
    if (!at.length) continue;
    const part = () => shown(cmd.words);
    for (const k of at) {
      const w = words[k];
      if (is(w, RM)) {
        const { flagged, paths } = rmArgs(words.slice(k + 1));
        if (!flagged) continue;
        // A run of `xargs` or `parallel` before this rm hands it paths from a pipe.
        if (at.some((j) => j < k && is(words[j], FEEDS))) return { why: "piped", part: part() };
        for (const p of paths) {
          const shape = shapeOf(p, values, cmd.at);
          if (!shape) continue;
          const path = shape === "variable" ? literalPath(p, values, cmd.at) : undefined;
          return { why: shape, part: part(), word: p.raw.slice(0, 120), shape, ...(path ? { path } : {}) };
        }
      } else if (is(w, FIND)) {
        const args = words.slice(k + 1);
        let i = 0;
        while (i < args.length && FIND_OPTION.test(args[i].text)) i++;
        /** @type {Word[]} */
        const roots = [];
        for (; i < args.length && !/^[-(!,]/.test(args[i].text); i++) roots.push(args[i]);
        const rest = args.slice(i);
        const deletes = rest.some((a, j) => a.text === "-delete" || (FIND_RUNS.test(a.text) && rest[j + 1] !== undefined && is(rest[j + 1], RM)));
        if (!deletes) continue;
        for (const r of roots) {
          const shape = shapeOf(r, values, cmd.at);
          if (!shape) continue;
          const path = shape === "variable" ? literalPath(r, values, cmd.at) : undefined;
          return { why: "find", part: part(), word: r.raw.slice(0, 120), shape, ...(path ? { path } : {}) };
        }
      }
    }
    // A shell's text, read again: `bash -c "rm -rf $X"`, ssh's command words, `eval "…"`, a trap's. An expansion of
    // this text stands as its source there.
    const runs = words.slice(at[0]).some((x) => is(x, RUNS) || is(x, WRAPS) || is(x, OPENS));
    if (runs && depth < DEPTH) {
      for (const x of cmd.words.slice(cmd.words.indexOf(words[at[0]]) + 1)) {
        if (!/[\s$`]/.test(x.text)) continue;
        // What this text set before the shell runs is set there: its first setting counts as made before any command.
        const made = new Map([...values].map(([name, v]) => [name, { ...v, at: v.at < cmd.at ? -1 : Infinity }]));
        const inner = read(spelled(x), depth + 1, made);
        if (inner) return { ...inner, part: part() };
      }
    }
  }
  return null;
}

/**
 * Why `command` deletes a path it does not spell out, and the part refused, or null.
 * @param {string} command what the tool will run
 * @returns {Refusal | null}
 */
export function rmTarget(command) {
  return read(command, 0, new Map());
}
