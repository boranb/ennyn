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
 * text standing as one there, up to the kill reader's depth. So is the text a shell (`sh`, `bash`, `zsh`, …, or
 * `source /dev/stdin`) is fed when it names no script and no `-c` text: a here-document's body (an unquoted one's
 * backslashes taken as the outer shell takes them), a here-string's word, the output of a pipe's writer whose words
 * spell it (`echo` with no backslash, `printf` of a plain format or of `%s\n`, `cat` of a here-document), and the
 * same output given whole by a run (`bash <(echo …)`, `bash -c "$(cat <<'X' … X)"`). An expansion the outer shell
 * makes in such text (an unquoted here-document, a double-quoted word) is owned only by the settings of the text that
 * wrote it, and a program's name it or a run fills in whole there (`bash <<< "$CMD"`, `bash -c "$CMD"`) is text no
 * reader sees. One the inner shell makes itself is owned by the inner text's settings; by the outer text's only when it
 * runs the text in its own process (`eval`, `source`, `trap`), else only when it exported the name (`export`,
 * `declare -x`) or set it before that program (`X=/a bash -c …`), and only through programs known to keep the
 * environment, found where each runner's row in one table (KEEPERS) says its program stands, never past one that drops
 * it (`env -i`, `exec -c`, `su -`, `runuser -l`; `env -u D` drops D) or runs the text elsewhere (`sudo`, `ssh`, `wsl`,
 * `docker run`, `systemd-run`, a program not known): `D=lab; bash -c 'rm -rf "/tmp/$D"'` runs rm -rf /tmp/.
 *
 * - Refused, `variable`: an operand with a parameter or arithmetic expansion in it, quoted or not (`$X`, `"${X}/b"`,
 *   `$1`, `$$`). Refused, `substitution`: a command or process substitution (`$(pwd)/x`, a backtick). Refused, `glob`:
 *   `*`, `?` or a bracket expression no quote or backslash covers. Refused, `tilde`: a tilde prefix only the shell
 *   settles, no quote covering it (`~user`, `~+`, `~-`, `~2`); `~` and `~/x` name the home and pass.
 * - Refused, `piped`: `rm -r`/`-f` after `xargs` or `parallel`, whose paths come from a pipe at run time; refused,
 *   `find`: `find` with `-delete`, or `-exec`/`-execdir`/`-ok` running `rm`, whose starting point holds any of the
 *   shapes above (an empty one is no starting point, and GNU find then starts at `.`). The paths a literal starting
 *   point leads to are find's, read from the disk, and pass: the starting point is what an empty variable would move.
 * - Refused, `cd`: an rm's relative operand, or a find's relative or missing starting point, after a `cd` or `pushd`
 *   to a folder a variable the text does not own is or starts (`cd $D && rm -rf build`: unset and unquoted, the shell
 *   goes to the home; test/rm-targets.test.mjs runs it in bash), until a `cd` to a literal absolute path or the home; a shell read again keeps it.
 * - Refused, `unread`: text it cannot read whole (not closed, over the ceiling, a name spelled as its own mark) that holds `rm` with such a flag;
 *   refused, `fed`: with such an rm anywhere in the text, a shell fed text the command does not spell out (a file, a
 *   download, another program's output, a variable's value, `echo -e`, a format with `%`, past the depth).
 * - Passes: every operand a literal path, absolute or relative, quoted or not, brace expansion included (`{a,b}`
 *   names its words); `rm` with none of those flags (`rm "$f"`, `rm -i *.log`); `--` ends the options; a word that
 *   only mentions rm (`echo rm -rf $X`, `git commit -m "rm -rf $X"`, a quoted here-document).
 *
 * When the same text set the variable once, to a literal value, before the rm (`D=/tmp/a; rm -rf "$D/b"`), the
 * refusal names the path that value gives (`/tmp/a/b`); otherwise it asks for the literal path the variable holds. A
 * setting counts where the shell makes it in its own process before the rm on the way there: a command of assignments
 * alone, or after `export`, `readonly`, `declare`, `typeset`; in the rm's block or one that holds it; not after `||`,
 * nor a pipe's side or the background. A prefix assignment (`X=/a make`) sets only that program's environment and an
 * argument (`echo X=/a`) sets nothing; `local` and `printf -v` count against the name.
 *
 * Stated limits, not chased: a script the agent writes and then runs, an interpreter (`python -c`, `node -e`), an
 * alias or a function defined earlier, flags held in a variable (`rm $OPTS x`), a command held in a variable, a path
 * a literal symbolic link leads elsewhere, PowerShell's `Remove-Item` and its `rm` alias (read only where its words
 * look like rm's), other programs that delete (`rimraf`, `git clean`, `rsync --delete`), text ssh feeds a remote
 * shell, a setting after `&&` whose earlier command fails (`cd x && D=/a; rm -rf "$D"`), `cd -` and `CDPATH`, a
 * runner's option KEEPERS does not list (taken as a flag, so a value of it is read as the program), `docker run -e D` and
 * `sudo -E` (they clear every name: refused), and a hook that crashes or times out: Claude Code runs the call.
 */

import { ASSIGNMENT, GAP, KEYWORD, RUNS, WRAPS, commandsOf } from "./push-spellings.mjs";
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
/** Shells that run what their standard input gives them when no script and no `-c` text is named. */
const SH = /^(ba|z|da|k|mk|a|rba)?sh$/i;
/** Builtins that run a file's text in this shell: `source /dev/stdin`, `. <(…)`. */
const SOURCE = /^(source|\.)$/;
/** Heads that change the working folder. */
const CD = /^(cd|pushd)$/;
/** Heads after which an assignment sets the shell's variable; `local` sets one only inside its function. */
const DECLARES = /^(export|readonly|declare|typeset)$/;
/**
 * @typedef {"value" | "unset" | "clear" | "away" | "flag"} Kind what an option does: `flag`, it takes no value (listed so
 *   that a white-space word after it is the runner's own text, not a value); `value`, it takes a value (the rest of
 *   its word, after `=` for a long one, or the next word; flock's and script's `-c` text is read again on its own);
 *   `unset`, it takes a name and leaves it out of the environment (one the shell builds, any name); `clear`, it leaves
 *   out every name (env's `-S` too: its text becomes env's own options and program); `away`, it takes a value and runs the program on another machine
 * @typedef {{ short?: Record<string, Kind>, long?: Record<string, Kind>, before?: number, settings?: boolean }} Keeper
 *   `before`: the words that are no option and no program between the options and the program; `settings`: `NAME=value`
 *   words before the program are settings (env)
 */
/** Options that take a value, by name, parted by spaces. @param {string} names @returns {Record<string, Kind>} */
const valued = (names) => Object.fromEntries(names.split(" ").map((n) => [n, "value"]));
/** Options that take no value, by name, parted by spaces. @param {string} names @returns {Record<string, Kind>} */
const flags = (names) => Object.fromEntries(names.split(" ").map((n) => [n, "flag"]));
/** timeout's and gtimeout's row: the duration stands before the program. */
const TIMEOUT = { short: valued("s k"), long: valued("signal kill-after"), before: 1 };
/**
 * The heads that hand a program they start this shell's environment, and where that program's name stands in their
 * words: past their options (one not listed here is a flag), past `before` words (timeout's duration, flock's lock
 * file, chroot's new root, script's file), and for env past its settings. The one place that says which words of a
 * command are programs, read by clearsAt and nothing else. From each program's usage text: coreutils' env, nice, time,
 * timeout, stdbuf and chroot, findutils' and BSD's xargs, GNU parallel, procps' watch, util-linux' flock, script, setsid
 * and ionice, BSD's script, bash's exec, command and builtin, macOS caffeinate. A shell, `eval`, `source`, `.`, `trap`,
 * `su` and `runuser` keep it too, and their words are their text and its arguments (LAST); find, after each `-exec`.
 * @type {Record<string, Keeper>}
 */
const KEEPERS = {
  env: { short: { ...valued("C P a"), u: "unset", i: "clear", S: "clear" }, long: { ...valued("chdir argv0"), unset: "unset", "ignore-environment": "clear", "split-string": "clear" }, settings: true },
  exec: { short: { a: "value", c: "clear" } },
  command: {},
  builtin: {},
  nohup: {},
  noglob: {},
  nocorrect: {},
  busybox: {},
  toybox: {},
  setsid: {},
  coproc: {},
  nice: { short: valued("n"), long: valued("adjustment") },
  ionice: { short: valued("c n p P u"), long: valued("class classdata pid pgid uid") },
  time: { short: valued("f o"), long: valued("format output") },
  timeout: TIMEOUT,
  gtimeout: TIMEOUT,
  stdbuf: { short: valued("i o e"), long: valued("input output error") },
  caffeinate: { short: valued("t w") },
  chroot: { short: valued("u g G"), long: valued("userspec groups"), before: 1 },
  xargs: { short: valued("I E L P a d n s J R S"), long: valued("arg-file delimiter max-args max-procs max-chars process-slot-var") },
  parallel: {
    short: { ...flags("0 X g k m p q r t u v"), ...valued("a C d E I J j L N n P s"), S: "away" },
    long: {
      ...flags("bar dry-run eta group keep-order lb line-buffer no-notice no-run-if-empty null progress quote shuf tag ungroup verbose will-cite xargs"),
      ...valued("arg-file colsep delimiter jobs max-args max-replace-args tmpdir joblog results env halt delay timeout retries workdir wd basefile bf transferfile tf return tagstring block memfree load nice rpl sshdelay termseq limit id semaphorename profile"),
      sshlogin: "away",
      sshloginfile: "away",
      slf: "away",
    },
  },
  watch: { short: { ...flags("b c C d e g p r t w x"), ...valued("n q") }, long: { ...flags("beep color no-color differences errexit chgexit precise no-rerun no-title no-wrap exec"), ...valued("interval equexit") } },
  flock: { short: valued("w E c"), long: valued("timeout conflict-exit-code command"), before: 1 },
  script: { short: valued("E I O B T m o t c"), long: valued("echo log-in log-out log-io log-timing logging-format output-limit command"), before: 1 },
};
const KEEPER_NAMES = Object.keys(KEEPERS).map((n) => /** @type {[string, RegExp]} */ ([n, new RegExp(`^${n}$`, "i")]));

/**
 * Heads after which the words are their text and its arguments, no program on the way: a shell, `eval`, `source`, `.`,
 * `trap`, `su`, `runuser`.
 */
const LAST = /^((ba|z|da|k|mk|c|tc|fi|a|rba)?sh|eval|source|\.|trap|su|runuser)$/i;

/**
 * Which of this text's names a new process the command starts gets none of: `true` for every name, else the names an
 * `env -u` leaves out. The walk goes from the head along the program words only, each found by its runner's row in
 * KEEPERS; at each it stops at a shell, `su` or `runuser` (LAST: with `-`, `-l` or `--login` anywhere, they keep only
 * TERM, `man su`) or at a word holding white space (a shell's text: `watch` and `parallel` join their words into one,
 * and no other runner has a program of that name; `read` reads it again), walks each of find's `-exec`, `-execdir`,
 * `-ok`, `-okdir` from the word after it, and clears every name at any other program (`sudo`, `ssh`, `wsl`, `docker`, a
 * program not known, a name a run builds), at the head and after a wrapper alike. So a runner's own text and arguments
 * (`parallel '…' ::: docker`, `bash -c '…' _ docker`) and an option's value (`timeout -s sh`, `xargs -I sh`) are no
 * program. An option the table does not list is taken as a flag (stated limit: its value is then read as the program),
 * and a word holding white space right after one clears every name (it may be that option's value).
 * @param {Word[]} words @param {number} k the head @returns {true | Set<string>}
 */
function clearsAt(words, k) {
  /** @type {Set<string>} */
  const gone = new Set();
  // Whether the word before the program place was an option the table does not list: it may be that option's value.
  let loose = false;
  while (k < words.length) {
    const w = words[k];
    if (is(w, LAST)) {
      if (!is(w, /^(su|runuser)$/i)) return gone;
      for (let j = k + 1; j < words.length && words[j].text !== "--"; j++) if (/^(-|-[a-zA-Z]*l[a-zA-Z]*|--l[a-z]*)$/.test(words[j].text)) return true;
      return gone;
    }
    if (/\s/.test(w.text)) return loose || gone;
    if (is(w, FIND)) {
      for (let j = k + 1; j < words.length; j++) {
        if (!FIND_RUNS.test(words[j].text)) continue;
        const r = clearsAt(words, j + 1);
        if (r === true) return true;
        for (const n of r) gone.add(n);
      }
      return gone;
    }
    const row = KEEPER_NAMES.find(([, re]) => is(w, re));
    if (!row) return true;
    const { short = {}, long = {}, before = 0, settings = false } = KEEPERS[row[0]];
    let left = before;
    let j = k + 1;
    for (; j < words.length; j++) {
      const t = words[j].text;
      // `--` is an option of no name, a flag; a program named like an option after it runs nothing.
      if (/^-./s.test(t)) {
        /** @type {Kind | undefined} */
        let kind;
        /** @type {string | undefined} */
        let value;
        if (t.startsWith("--")) {
          const [name, ...rest] = t.slice(2).split("=");
          // GNU takes an unambiguous prefix of a long option: `--unset`, `--uns`.
          const hits = Object.keys(long).filter((n) => n.startsWith(name));
          kind = Object.hasOwn(long, name) ? long[name] : name && hits.length === 1 ? long[hits[0]] : undefined;
          if (kind && kind !== "clear" && kind !== "flag") value = rest.length ? rest.join("=") : words[++j]?.text;
        } else {
          // Letters joined after one another (`-kv`): flags go on, the first that takes a value ends the word.
          let unlisted = false;
          for (let i = 1; i < t.length; i++) {
            kind = short[t[i]];
            if (!kind) unlisted = true;
            if (!kind || kind === "flag") continue;
            if (kind !== "clear") value = i + 1 < t.length ? t.slice(i + 1) : words[++j]?.text;
            break;
          }
          if (kind === "flag" && unlisted) kind = undefined;
        }
        if (kind === "clear" || kind === "away") return true;
        // A name the shell builds (`-u "$N"`, `-u{A,D}`) could be any name.
        if (kind === "unset") {
          if (value === undefined || !/^[A-Za-z_]\w*$/.test(value)) return true;
          gone.add(value);
        }
        loose = kind === undefined;
        continue;
      }
      // env's `-` (its -i) stands where the program would: no program known, every name cleared.
      if ((settings && ASSIGNMENT.test(t)) || left-- > 0) {
        loose = false;
        continue;
      }
      break;
    }
    k = j;
  }
  return gone;
}

/**
 * @typedef {import("./push-spellings.mjs").Word} Word
 * @typedef {"variable" | "substitution" | "glob" | "tilde"} Shape
 * @typedef {{ why: Shape | "piped" | "find" | "unread" | "fed" | "cd", part: string, word?: string, shape?: Shape, path?: string, beside?: string }} Refusal
 *   `word`: the operand as written (for `fed`, the shell); `shape`: what in it the shell fills in (for `find`, its
 *   starting point's); `path`: the literal path the same text's assignment gives it; `beside`: for `cd`, the target
 *   of the `cd` before it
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
 * @typedef {import("./push-spellings.mjs").Cmd} Cmd
 * @typedef {{ safe: boolean, fixed: boolean, value: string | null, at: number, sites: Cmd[] | null, exported?: boolean }} Setting how this
 *   text sets a name: `safe`, its value is the text's own, every setting a literal path, one built only on `~`, `$HOME`,
 *   `$PWD` and names set so, a `$(mktemp …)`, or a `for` loop over literal words; `fixed`, so, or a literal with a
 *   space in it (a folder to `cd` to, not an rm operand); `value`, the literal of its one setting; `at`, where
 *   its first setting starts; `sites`, the commands that set it, or null for a setting the text that runs this one made
 *   (made before `at` on every way); `exported`, on such a setting, whether a new process that text starts there gets it
 */

/**
 * Whether the shell runs `s` in its own process before `r` on the way to it: `s` in r's block or one holding it, not
 * after `||`, never a pipe's side or the background. After `&&` it counts as run: it is skipped only when the command
 * before it fails (`cd x && D=…`), a stated limit.
 * @param {Cmd} s @param {Cmd} r
 */
const reaches = (s, r) => !s.apart && s.joined !== "||" && s.joined !== "|" && Boolean(s.block && r.block && s.block.id <= r.block.id && r.block.id <= s.block.last);

/**
 * Whether a name's value is this text's own where `cmd` runs: every setting of it safe (`fixed` for a folder), and one
 * made before it on every way the shell reaches it.
 * @param {Setting | undefined} s @param {Cmd} cmd @param {"safe" | "fixed"} [key]
 */
const holds = (s, cmd, key = "safe") => Boolean(s?.[key] && (s.sites === null ? s.at < cmd.at : s.sites.some((x) => x.at < cmd.at && reaches(x, cmd))));

/**
 * The mark an expansion of a text gets in the text a shell it runs is given (`bash -c "rm -rf $D"`, an unquoted
 * here-document, an echo piped to sh): the outer shell expands it, so only that text's settings own it, never the
 * inner text's (`bash <<EOF` \n `D=lab; rm -rf "/tmp/$D"` runs rm -rf /tmp/), nor those of a level between them
 * (`bash -c "D=lab; bash -c 'rm -rf /tmp/$D'"`: the outermost shell expands it). The mark holds the depth of the text
 * that wrote it, and that text's settings resolve it. No inner setting sets a marked name.
 */
const OUTER = "ENNYN_OUTER";
const MARKED = /^ENNYN_OUTER(\d)_(\w+)$/;
const MARKS = /ENNYN_OUTER\d_/g;
/**
 * An expansion of a name marked as the text's at `depth`: `$D` is `$ENNYN_OUTER0_D`, `${D:-x}` is `${ENNYN_OUTER0_D:-x}`.
 * @param {string} e @param {number} depth
 */
const marked = (e, depth) => e.replace(/^\$(\{?)(?=[A-Za-z_])/, `$$$1${OUTER}${depth}_`);
/** A refusal from a text read again, its words as the outer text wrote them. @param {Refusal} r @returns {Refusal} */
const unmarked = (r) => ({ ...r, ...(r.word ? { word: r.word.replace(MARKS, "") } : {}), ...(r.beside ? { beside: r.beside.replace(MARKS, "") } : {}) });
/** A name with its marks off, for the names the shell sets itself (HOME, PWD). @param {string} name */
const unmarkedName = (name) => name.replace(MARKS, "");

/** @typedef {(name: string) => Setting | undefined} Names each name's Setting, this text's or the one that runs it */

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
 * @typedef {{ lookup: Names, own: (name: string) => Setting | undefined, exported: (name: string, cmd: Cmd) => boolean, prefix: (cmd: Cmd) => Map<string, Setting> | undefined }} Settings
 *   `lookup`, each name's Setting, this text's or the one that runs it; `own`, this text's alone; `exported`, whether
 *   an export of it (`export X`, `declare -x X=…`) reaches `cmd` and none takes it back; `prefix`, what the assignments
 *   before `cmd`'s program set for that program alone (`X=/a bash …`)
 */

/**
 * How this text sets each name, in its order: every assignment (`X=…`, after `export`, `local` or `readonly` too),
 * loop (`for`, `select`) and read (`read`, `mapfile`, `readarray`, `getopts`, `printf -v`, and `unset`) of it.
 * @param {import("./push-spellings.mjs").Cmd[]} cmds @param {Names} outer @returns {Settings}
 */
function settings(cmds, outer) {
  /** @type {Map<string, Setting>} */
  const out = new Map();
  /** @type {Map<string, Cmd[]>} */
  const exports = new Map();
  /** @type {Set<string>} */
  const unexported = new Set();
  /** @type {Map<Cmd, Map<string, Setting>>} */
  const prefixes = new Map();
  /** @type {Names} */
  const lookup = (name) => out.get(name) ?? outer(name);
  /** @param {string} name @param {boolean} safe @param {string | null} value @param {Cmd} cmd @param {boolean} [fixed] */
  const set = (name, safe, value, cmd, fixed = safe) => {
    if (name.startsWith(OUTER)) return;
    const was = out.get(name);
    out.set(name, was ? { safe: was.safe && safe, fixed: was.fixed && fixed, value: null, at: Math.min(was.at, cmd.at), sites: [...(was.sites ?? []), cmd] } : { safe, fixed, value, at: cmd.at, sites: [cmd] });
  };
  /** A name whose value is the session's or this text's own where `cmd` runs. @param {string} e @param {Cmd} cmd */
  const known = (e, cmd) => {
    const m = PLAIN.exec(e);
    const name = m ? (m[1] ?? m[2]) : null;
    if (name === null) return OWN_PID.test(e);
    const s = lookup(name);
    if (SHELL_SET.test(unmarkedName(name)) && s === undefined) return true;
    return holds(s, cmd);
  };
  const NAME = /^[A-Za-z_]\w*$/;
  for (const cmd of cmds) {
    const ws = cmd.words;
    // Past the keywords, the assignments at the head: alone they set the shell's variables; before a program, only that
    // program's environment. After export, readonly, declare or typeset each one sets the variable; after local, only
    // inside a function, and so it counts against the name. Any other `NAME=` word is an argument and sets nothing (a
    // shell it runs is read with this text's settings only). Where a setting counts is `reaches`'s.
    let h = 0;
    while (h < ws.length && ws[h].literal && KEYWORD.test(ws[h].text)) h++;
    let a = h;
    while (a < ws.length && ASSIGNMENT.test(ws[a].raw ?? ws[a].text)) a++;
    const declares = a < ws.length && ws[a].literal && DECLARES.test(ws[a].text);
    const local = a < ws.length && ws[a].literal && ws[a].text === "local";
    /** Whether the word at i sets the shell's variable. @param {number} i */
    const sets = (i) => (i >= h && i < a && a === ws.length) || (declares && i > a);
    // `export X`, `declare -x X=…` hand X to every process the shell starts after it; `export -n`, `declare +x` take it back.
    const options = declares ? ws.slice(a + 1).filter((w) => /^[-+]/.test(w.text)).map((w) => w.text) : [];
    const exporting = declares && (ws[a].text === "export" ? !options.some((o) => /^-\w*n/.test(o)) : options.some((o) => /^-\w*x/.test(o)));
    const unexporting = declares && (ws[a].text === "export" ? !exporting : options.some((o) => /^\+\w*x/.test(o)));
    if (exporting || unexporting)
      for (const w of ws.slice(a + 1)) {
        const name = /^([A-Za-z_]\w*)(\+?=|$)/.exec(w.text)?.[1];
        if (!name) continue;
        if (unexporting) unexported.add(name);
        else exports.set(name, [...(exports.get(name) ?? []), cmd]);
      }
    ws.forEach((w, i) => {
      const t = w.text;
      if (/^(for|select)$/.test(t) && w.literal && NAME.test(ws[i + 1]?.text ?? "")) {
        const list = ws[i + 2]?.text === "in" ? ws.slice(i + 3) : null;
        set(ws[i + 1].text, list !== null && list.every((x) => !x.text.includes(GAP) && !/[*?[~]/.test(bare(x.raw ?? x.text))), null, cmd);
      } else if (/^(read|mapfile|readarray|getopts|unset)$/.test(t) && w.literal) {
        for (const x of ws.slice(i + 1)) if (NAME.test(x.text)) set(x.text, false, null, cmd);
      } else if (t === "-v" && i > 0 && ws[i - 1].text === "printf" && NAME.test(ws[i + 1]?.text ?? "")) {
        set(ws[i + 1].text, false, null, cmd);
      } else if (local && i > a && NAME.test(t)) set(t, false, null, cmd);
      else {
        const m = /^([A-Za-z_]\w*)(\+?)=/.exec(t);
        if (!m) return;
        const prefix = i >= h && i < a && a < ws.length && !declares && !local;
        if (!sets(i) && !prefix) {
          if (local && i > a) set(m[1], false, null, cmd);
          return;
        }
        const value = { ...w, text: t.slice(m[0].length), raw: (w.raw ?? t).slice(m[0].length) };
        const exps = outermost(w);
        const mktemp = value.text === GAP && exps.length === 1 && /^\$\(\s*mktemp(\s|\))/.test(exps[0]);
        const built = expansions(value, (e) => known(e, cmd));
        // `~` and `~/…` at the start, unquoted: the home, as an assignment expands it.
        const open = bare(value.raw).replace(/^~(?=\/|$)/, "");
        const plain = built !== null && built.ok && value.text !== "" && !/[*?[\]\s]/.test(built.rest) && !open.includes("~");
        const path = !m[2] && plain ? literalPath(value, lookup, cmd) : undefined;
        const fixed = !m[2] && (mktemp || (built !== null && built.ok && value.text !== "" && !/[*?[\]]/.test(built.rest) && !open.includes("~")));
        if (prefix) {
          const mine = prefixes.get(cmd) ?? new Map();
          // The last one before the program is the one it gets.
          mine.set(m[1], { safe: !m[2] && (mktemp || plain), fixed, value: path ?? null, at: -1, sites: null, exported: true });
          prefixes.set(cmd, mine);
        } else set(m[1], !m[2] && (mktemp || plain), path ?? null, cmd, fixed);
      }
    });
  }
  return {
    lookup,
    own: (name) => out.get(name),
    exported: (name, cmd) => !unexported.has(name) && (exports.get(name) ?? []).some((x) => x.at < cmd.at && reaches(x, cmd)),
    prefix: (cmd) => prefixes.get(cmd),
  };
}

/**
 * Whether an expansion's value is this text's own where `cmd` runs: guarded, the shell's PID, or a name set so (Setting).
 * @param {string} e @param {Names} names @param {Cmd} cmd @param {"safe" | "fixed"} [key]
 */
function own(e, names, cmd, key = "safe") {
  if (GUARDED.test(e) || OWN_PID.test(e)) return true;
  const m = PLAIN.exec(e);
  return holds(m ? names(m[1] ?? m[2]) : undefined, cmd, key);
}

/**
 * What in a path operand the shell fills in when the command runs, so the path can be one the text does not spell
 * out, or null. An expansion that starts the path and is followed by `/` is one always, unless `${X:?}` guards it:
 * empty, it turns the path into one under `/` (Claude Code's own check asks about it, and an unattended run waits). Any
 * other expansion is one when its value is not this text's own where `cmd` runs (Setting).
 * @param {Word} w @param {Names} names @param {Cmd} cmd @returns {Shape | null}
 */
function shapeOf(w, names, cmd) {
  const raw = w.raw ?? w.text;
  const gaps = w.text.split(GAP).length - 1;
  if (gaps) {
    // A backtick leaves a GAP no `$` expansion accounts for (`${…}` leaves two).
    const counted = w.exps.reduce((n, e) => n + (e.startsWith("${") ? 2 : 1), 0);
    if (gaps > counted || w.exps.some((e) => /^[$<>]\((?!\()/.test(e))) return "substitution";
    const first = outermost(w)[0];
    if (/^\u0000+\//.test(w.text) && !GUARDED.test(first)) return "variable";
    if (!expansions(w, (e) => own(e, names, cmd))?.ok) return "variable";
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
 * The literal path a word gives when every expansion in it is `$NAME` or `${NAME}` of a name this text set, where
 * `cmd` runs, to a value it knows, or undefined; a path with a glob or a tilde it does not settle is none.
 * @param {Word} w @param {Names} values @param {Cmd} cmd
 */
function literalPath(w, values, cmd) {
  let raw = w.raw ?? "";
  for (const e of w.exps) {
    const m = PLAIN.exec(e);
    const v = m && values(m[1] ?? m[2]);
    if (!v || v.value === null || !holds(v, cmd)) return undefined;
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
 * A word of this text as the shell it runs is given it: each expansion's source where it stands, a name's marked as
 * this text's (OUTER), so that shell's reading sees `$X` where this one expands X; `${E}` for each when the word's
 * expansions cannot be told apart (a backtick, a nested one).
 * @param {Word} w @param {number} depth this text's
 */
function spelled(w, depth) {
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
    out += marked(e, depth);
    if (e.startsWith("${")) {
      if (w.text[i + 1] !== GAP) return fallback;
      i++;
    }
  }
  return k === exps.length ? out : fallback;
}

/**
 * A here-document's or a here-string's text as the shell it feeds reads it: a quoted delimiter's body as written; an
 * unquoted one's with `\$`, `\``, `\\` and a backslash before a line feed taken as this shell takes them, its names'
 * expansions marked as this text's (as `spelled` marks them); a here-string's word spelled; a file's, null.
 * @param {import("./push-spellings.mjs").Doc} doc @param {number} depth this text's @returns {string | null}
 */
function docText(doc, depth) {
  if (doc.body !== undefined) return doc.quoted ? doc.body : doc.body.replace(/\\(\n|[$`\\])|\$(\{?)(?=[A-Za-z_])/g, (_, c, brace) => (c === undefined ? `$${brace}${OUTER}${depth}_` : c === "\n" ? "" : c));
  return doc.word ? spelled(doc.word, depth) : null;
}

/**
 * What a command writes, when its words spell it out: `echo` with no backslash in its words (zsh's and dash's echo read
 * escapes), `printf` of one format with no `%` or backslash, or of `%s\n` and its words, `cat` of a here-document
 * or a here-string. Null for anything else.
 * @param {import("./push-spellings.mjs").Cmd} cmd @param {number} depth this text's
 */
function outputOf(cmd, depth) {
  const words = unglued(cmd.words);
  const { at } = programs(words);
  if (!at.length) return null;
  const args = words.slice(at[0] + 1);
  const head = words[at[0]];
  if (is(head, /^echo$/)) {
    const text = args.slice(args.findIndex((w) => !/^-[neE]+$/.test(w.text)) >>> 0);
    return text.some((w) => w.text.includes("\\")) ? null : text.map((w) => spelled(w, depth)).join(" ");
  }
  if (is(head, /^printf$/)) {
    const format = args[0]?.text;
    if (args.length === 1 && !/[%\\]/.test(format)) return spelled(args[0], depth);
    return format === "%s\\n" ? args.slice(1).map((w) => spelled(w, depth)).join("\n") : null;
  }
  if (is(head, /^cat$/) && args.every((w) => w.text === "-") && cmd.docs?.length) return docText(cmd.docs[cmd.docs.length - 1], depth);
  return null;
}

/**
 * The text a word built whole by one run hands a shell (`<(echo …)`, `"$(cat <<'X' … X)"`): what that run's one command
 * writes (outputOf), or null.
 * @param {Word} w @param {number} depth this text's
 */
function runText(w, depth) {
  const exps = outermost(w);
  if (exps.length !== 1 || !/^\u0000+$/.test(w.text) || !/^[$<]\((?!\()[\s\S]*\)$/.test(exps[0])) return null;
  const inner = commandsOf(exps[0].slice(2, -1));
  const top = inner?.cmds.filter((c) => c.block?.id === 0) ?? [];
  return top.length === 1 ? outputOf(top[0], depth) : null;
}

/**
 * What a shell at words[k] reads as its script from its standard input: `undefined` when it reads a script named in its
 * words or `-c` text (the first word no option takes: the text after `-c` is one) or nothing feeds it, the text when the command spells it out (a here-document, a here-string,
 * a pipe from a command outputOf reads, a process substitution of one), null when it does not.
 * @param {Word[]} words @param {number} k @param {import("./push-spellings.mjs").Cmd} cmd @param {number} depth this text's
 * @returns {string | null | undefined}
 */
function fedText(words, k, cmd, depth) {
  const args = words.slice(k + 1);
  let i = 0;
  if (is(words[k], SH)) {
    for (; i < args.length; i++) {
      const t = args[i].text;
      if (t === "-" || t === "--") {
        i++;
        break;
      }
      if (!/^[-+]./.test(t) || t.startsWith("--")) {
        // bash's long options that take the next word: `--rcfile <file>`, `--init-file <file>`.
        if (/^--(rcfile|init-file)$/.test(t)) i++;
        if (t.startsWith("--")) continue;
        break;
      }
      if (/s/.test(t.slice(1))) {
        i = args.length;
        break;
      }
      if (/[oO]$/.test(t)) i++;
    }
  } else if (args[0]?.text === "/dev/stdin") i = args.length;
  const script = args[i];
  if (script) return /^\u0000+$/.test(script.text) && script.exps[0]?.startsWith("<(") ? runText(script, depth) : undefined;
  const doc = cmd.docs?.[cmd.docs.length - 1];
  if (doc) return docText(doc, depth);
  if (cmd.from) return outputOf(cmd.from, depth);
  return cmd.fed ? null : undefined;
}

/** Whether an rm operand or a find starting point names a path from the working folder. @param {Word} p @param {Names} names @param {Cmd} cmd */
const relative = (p, names, cmd) => (p.text.startsWith(GAP) ? !(literalPath(p, names, cmd) ?? "/").startsWith("/") : !/^[/~]/.test(p.text));

/**
 * @param {string} command @param {number} depth @param {Names} outer the settings of the text that runs this one,
 *   each counted as made before it: a name this text expands itself, as that text leaves it there (`made`); one that
 *   text or one around it expanded, under its mark @param {string | null} movedIn the target, as written, of a `cd` the
 *   text that runs this one made to a folder its value does not settle @param {string} whole the text the hook was given
 * @returns {Refusal | null}
 */
function read(command, depth, outer, movedIn, whole) {
  const parsed = commandsOf(command);
  if (!parsed) return RM_WORD.test(command) ? { why: "unread", part: command.slice(0, 200) } : null;
  const env = settings(parsed.cmds, outer);
  const values = env.lookup;
  let moved = movedIn;
  for (const cmd of parsed.cmds) {
    const words = unglued(cmd.words);
    const { at } = programs(words);
    if (!at.length) continue;
    const part = () => shown(cmd.words);
    // In a shell's text read again, a program's name a run or the outer text fills in whole is text no reader here sees
    // (`sh <<< "$(cat list)"`, `bash <<< "$CMD"`, `echo "$CMD" | sh`, `bash <<EOF` with `$(…)` on a line).
    if (depth > 0 && /^\u0000+$/.test(words[at[0]].text) && /^\$(\((?!\()|\{?ENNYN_OUTER\d_)/.test(outermost(words[at[0]])[0] ?? "") && RM_WORD.test(whole)) return { why: "fed", part: part(), word: words[at[0]].raw.replace(MARKS, "").slice(0, 40) };
    // What the settings of this text before the shell runs leave there, each counted as made before any command, looked
    // up only when asked. A name this text marked (it expands it) is this text's whatever it runs; one another level
    // marked goes on to that level. A name the inner text expands itself is this text's in a run in this process
    // (`eval`, `source`, `trap`); a new process gets only what this text exported or set before the program (`X=… bash`),
    // or what this text got so and did not set; nothing unless every program on the way keeps the environment
    // (KEEPERS, clearsAt) and none drops it by an option (`env -i`, `exec -c`, `su -`), and not a name `env -u` took out.
    // On the words as the shell splits them (`xargs -I{}` is one word); a head a PowerShell brace was split from is no
    // program known.
    const head = cmd.words.indexOf(words[at[0]]);
    const clears = head < 0 ? true : clearsAt(cmd.words, head);
    /** @param {boolean} same the inner text runs in this shell's process @returns {Names} */
    const made = (same) => (name) => {
      const m = MARKED.exec(name);
      if (m) {
        const v = values(Number(m[1]) === depth ? m[2] : name);
        return v && { ...v, at: holds(v, cmd) ? -1 : Infinity, sites: null, exported: false };
      }
      const mine = env.own(name);
      if (same) {
        const v = values(name);
        return v && { ...v, at: holds(v, cmd) ? -1 : Infinity, sites: null, exported: mine ? env.exported(name, cmd) : Boolean(v.exported) };
      }
      // In the new process every name it got is exported again.
      if (clears === true || clears.has(name)) return undefined;
      const pre = env.prefix(cmd)?.get(name);
      if (pre) return pre;
      if (!mine) return outer(name)?.exported ? outer(name) : undefined;
      // Set here and not exported: the new process gets it only if this text got it exported (unknown here), so its value is none of the text's own.
      const v = env.exported(name, cmd) ? mine : { ...mine, safe: false, fixed: false, value: null };
      return { ...v, at: holds(v, cmd) ? -1 : Infinity, sites: null, exported: true };
    };
    // A `cd` to a folder a value outside the text settles (unset and unquoted, the home) moves every relative path after it.
    const cd = at.find((k) => is(words[k], CD));
    if (cd !== undefined) {
      const target = words.slice(cd + 1).find((w) => !/^-./.test(w.text));
      if (!target || /^[/~]/.test(target.text)) {
        moved = null;
        continue;
      }
      // A folder the text owns, the home or working folder the shell set, or a name with a non-empty default
      // (`"${TMPDIR:-/tmp}"`) is never empty.
      const ownFolder = (/** @type {string} */ e) => {
        const m = PLAIN.exec(e);
        const name = m ? (m[1] ?? m[2]) : "";
        return own(e, values, cmd, "fixed") || (SHELL_SET.test(unmarkedName(name)) && values(name) === undefined);
      };
      const exps = outermost(target);
      const defaulted = exps.length === 1 && /^\$\{[A-Za-z_]\w*:-[^}$`]+\}$/.test(exps[0]);
      if (target.text.includes(GAP) && !defaulted && !expansions(target, ownFolder)?.ok) moved = target.raw.slice(0, 120);
      continue;
    }
    // A shell this machine runs here keeps the folder a cd moved to (xargs, find, parallel and sudo start theirs in it too);
    // one run elsewhere (`docker run … bash`, ssh's) does not.
    const here = is(words[at[0]], SH) || is(words[at[0]], SOURCE) || is(words[at[0]], WRAPS) || is(words[at[0]], /^(eval|xargs|find|parallel|sudo|doas)$/i) ? moved : null;
    // A shell fed its text: read the text when the command spells it out; refuse it when it does not and the command
    // holds an rm with -r or -f.
    for (const k of at) {
      if (!is(words[k], SH) && !is(words[k], SOURCE)) continue;
      const text = fedText(words, k, cmd, depth);
      if (text === undefined) continue;
      if (text === null || depth >= DEPTH) {
        if (RM_WORD.test(whole)) return { why: "fed", part: part(), word: words[k].raw.slice(0, 40) };
        continue;
      }
      const inner = read(text, depth + 1, made(is(words[k], SOURCE)), here, whole);
      if (inner) return { ...unmarked(inner), part: part() };
    }
    for (const k of at) {
      const w = words[k];
      if (is(w, RM)) {
        const { flagged, paths } = rmArgs(words.slice(k + 1));
        if (!flagged) continue;
        // A run of `xargs` or `parallel` before this rm hands it paths from a pipe.
        if (at.some((j) => j < k && is(words[j], FEEDS))) return { why: "piped", part: part() };
        for (const p of paths) {
          const shape = shapeOf(p, values, cmd);
          if (!shape) {
            if (moved !== null && relative(p, values, cmd)) return { why: "cd", part: part(), word: p.raw.slice(0, 120), beside: moved };
            continue;
          }
          const path = shape === "variable" ? literalPath(p, values, cmd) : undefined;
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
        // No starting point: GNU find starts at the working folder.
        if (moved !== null && !roots.length) return { why: "cd", part: part(), word: ".", beside: moved };
        for (const r of roots) {
          const shape = shapeOf(r, values, cmd);
          if (!shape) {
            if (moved !== null && relative(r, values, cmd)) return { why: "cd", part: part(), word: r.raw.slice(0, 120), beside: moved };
            continue;
          }
          const path = shape === "variable" ? literalPath(r, values, cmd) : undefined;
          return { why: "find", part: part(), word: r.raw.slice(0, 120), shape, ...(path ? { path } : {}) };
        }
      }
    }
    // A shell's text, read again: `bash -c "rm -rf $X"`, ssh's command words, `eval "…"`, a trap's. An expansion of
    // this text stands as its source there.
    const runs = words.slice(at[0]).some((x) => is(x, RUNS) || is(x, WRAPS) || is(x, OPENS));
    if (runs && depth < DEPTH) {
      const shell = at.some((k) => is(words[k], SH) || is(words[k], SOURCE) || is(words[k], /^eval$/));
      // `eval`, `trap` and `source` run the text in this process; any other program in a new one.
      const runner = at.map((k) => words[k]).find((w) => !is(w, WRAPS));
      const names = made(Boolean(runner && is(runner, /^(eval|trap|source|\.)$/)));
      for (const x of cmd.words.slice(cmd.words.indexOf(words[at[0]]) + 1)) {
        // A shell's whole text built by a run (`bash -c "$(…)"`, `eval "$(…)"`): what the run writes, when its words say.
        const ran = shell && /^\u0000+$/.test(x.text) && /^\$\((?!\()/.test(outermost(x)[0] ?? "");
        // A shell's text a variable holds whole (`bash -c "$CMD"`, `eval "$CMD"`) is read too: its name stands at the
        // program's place there. A script at a variable's path (`sh $L/x.sh`) is no such text.
        const prev = cmd.words[cmd.words.indexOf(x) - 1];
        const held = /^\u0000+$/.test(x.text) && (/^-[a-z]*c[a-z]*$/.test(prev?.text ?? "") || is(prev, /^eval$/));
        if (!held && !/[\s$`]/.test(x.text)) continue;
        const text = ran ? runText(x, depth) : spelled(x, depth);
        if (text === null) {
          if (RM_WORD.test(whole)) return { why: "fed", part: part(), word: x.raw.slice(0, 40) };
          continue;
        }
        const inner = read(text, depth + 1, names, here, whole);
        if (inner) return { ...unmarked(inner), part: part() };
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
  // A name spelled as this reader's own mark would be resolved as one.
  if (command.includes(OUTER) && RM_WORD.test(command)) return { why: "unread", part: command.slice(0, 200) };
  return read(command, 0, () => undefined, null, command);
}
