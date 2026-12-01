/**
 * The reader behind the rm hook (adapters/claude-code/rm-targets.mjs): an accept and a reject corpus, written by hand in
 * the shapes this project's own recorded calls hold, each refusal with the reason it gets. A refusal stalls an agent
 * and a miss is a removal Claude Code's own check stops to ask about, or one that reaches a path nobody wrote, so both
 * directions are held. Then a real bash, with a stand-in rm on PATH, runs generated texts in three environments, and
 * the reader's verdict is held against whether the paths bash hands rm move with what lies outside the text. Then the
 * hook itself, as Claude Code runs it, on temporary projects. Nothing here runs a real rm: the bash runs reach only the
 * stand-in, and every generated text is checked before it runs.
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { rmTarget } from "../plugin/adapters/claude-code/rm-targets.mjs";

/** Removals whose every path the text spells out or owns, and texts that only name rm. */
const PASS = [
  "rm -rf /tmp/en-lab/build",
  "rm -rf build dist",
  "rm -rf ./node_modules",
  "rm -f 'a b.txt'",
  "rm -rf a\\*b",
  "rm -rf '*'",
  "rm -rf {a,b}",
  "rm -rf ~/x",
  'rm "$f"',
  "rm -i *.log",
  'rm -- "$X"',
  "grm -rf build",
  "/bin/rm -rf /tmp/en-lab",
  // A variable this text set, before the rm, to a literal path, from mktemp, or by a loop over literal words, alone.
  'D=$(mktemp -d); rm -rf "$D"',
  'D=$(mktemp -d "${TMPDIR:-/tmp}/x.XXXX") && cd "$D" && rm -rf "$D"',
  "L=/tmp/lab; rm -rf $L",
  'L=~/lab; rm -rf "$L"',
  'R=$HOME/lab; rm -rf "$R"',
  "L=/tmp/lab; fx=$L/fx; rm -rf $fx",
  'for d in a b; do rm -rf "$d" tree/$d; done',
  "for i in 1 2; do rm -rf mut$i; done",
  "rm -rf /tmp/x-$$",
  // Guarded: an empty or unset value stops the command.
  'rm -rf "${X:?}/sub"',
  'rm -rf "${X:?}"',
  // Only a mention.
  "echo rm -rf $X",
  'git commit -m "rm -rf $X"',
  "grep -n 'rm -rf \"$L/x\"' notes.md",
  "cat <<'EOF'\nrm -rf $X/*\nEOF",
  'git rm -rf "$X"',
  // find under a literal starting point: what it finds is the disk's.
  "find . -name '*.tmp' -delete",
  "find /tmp/lab -type f -exec rm -f {} +",
  'D=$(mktemp -d); find "$D" -delete',
  // The task brief's snapshot script, its trap inside sh -c.
  "sh -c 'set -eu; idx=$(mktemp); trap \"rm -f \\\"$idx\\\"\" EXIT; cp a \"$idx\"'",
  "bash -c 'cd /tmp/lab && rm -rf build'",
  'D=$(mktemp -d); bash -c "rm -rf $D"',
  // The closing's wake stop, its state dir written out.
  'pid=$(cat /repo/.git/ennyn/wake.pid) && [ "$(ps -o command= -p "$pid")" = "$(cat /repo/.git/ennyn/wake.cmd)" ] && kill "$pid"; rm -f /repo/.git/ennyn/wake.pid /repo/.git/ennyn/wake.cmd',
];

/** @type {[string, string][]} each text and the reason it is refused for */
const REFUSED = [
  ['rm -rf "$X"', "variable"],
  ["rm -rf $X", "variable"],
  ['rm -rf "$L/src"', "variable"],
  ['L=/tmp/lab; rm -rf "$L/src"', "variable"],
  // Cycle 69's shape: the variable set to a literal in the same call, and starting the path.
  ["L=/tmp/lab && rm -rf $L/src-old && mv $L/src $L/src-old", "variable"],
  ['rm -rf "$X"/*', "variable"],
  ["rm -rf ${X}/build", "variable"],
  ["rm -f $SD/wake.pid", "variable"],
  ["rm -rf tree/$d", "variable"],
  ['while read d; do rm -rf "$d"; done < list.txt', "variable"],
  ['for d in a *; do rm -rf "$d"; done', "variable"],
  ['rm -rf "$D"; D=$(mktemp -d)', "variable"],
  ['D=$(mktemp -d); D=$(pwd); rm -rf "$D"', "variable"],
  ['rm -rf "${TMPDIR:-/tmp}/x"', "variable"],
  ['rm -rf "$1"', "variable"],
  ["rm --recursive $X", "variable"],
  ['rm --rec "$X"', "variable"],
  ['rm --force "$X"', "variable"],
  ["rm -R $X", "variable"],
  ['rm -vfr "$X/a"', "variable"],
  ['rm -rf -- "$X/a"', "variable"],
  ['rm -rf ok "$X/a"', "variable"],
  ['sudo rm -rf "$X"', "variable"],
  ["env rm -rf $X/a", "variable"],
  ['if true; then rm -rf "$T/a"; fi', "variable"],
  ["( cd /tmp && rm -rf $T/a )", "variable"],
  ['bash -c "rm -rf $X/a"', "variable"],
  ["bash -c 'rm -rf \"$X/a\"'", "variable"],
  ['eval "rm -rf $X/a"', "variable"],
  ["ssh host rm -rf /srv/$X", "variable"],
  ['/bin/rm -rf "$X/a"', "variable"],
  ["grm -rf $X/a", "variable"],
  ["rm -rf $(pwd)/build", "substitution"],
  ['rm -rf "$(cat a.path)"', "substitution"],
  ["rm -rf `pwd`/build", "substitution"],
  ["rm -rf *", "glob"],
  ["rm -f ./*.log", "glob"],
  ["rm -rf lab/tmp/*", "glob"],
  ["rm -rf /tmp/en-rv-*", "glob"],
  ["rm -rf file?.txt", "glob"],
  ["rm -rf [ab].txt", "glob"],
  ["rm -rf ~bob/x", "tilde"],
  ["rm -rf ~+/x", "tilde"],
  ["rm -rf ~-/x", "tilde"],
  ["find . -name x | xargs rm -rf", "piped"],
  ["xargs -0 rm -f < list", "piped"],
  ["find $X -delete", "find"],
  ["find \"$T\" -maxdepth 1 -name 'en-*' -exec rm -rf {} +", "find"],
  ["find $(pwd)/x -delete", "find"],
];

const UNREAD = ['rm -rf "unclosed', `rm -rf ${"$(".repeat(5000)}`];

test("rm reader: the accept corpus passes", () => {
  const wrong = PASS.filter((c) => rmTarget(c) !== null).map((c) => `${JSON.stringify(c)}: ${JSON.stringify(rmTarget(c))}`);
  assert.deepEqual(wrong, []);
});

test("rm reader: the reject corpus is refused, each for its reason", () => {
  const wrong = REFUSED.filter(([c, why]) => rmTarget(c)?.why !== why).map(([c, why]) => `${JSON.stringify(c)}: wanted ${why}, got ${JSON.stringify(rmTarget(c))}`);
  assert.deepEqual(wrong, []);
});

test("rm reader: text it cannot read whole is judged by an rm with -r or -f in it", () => {
  for (const c of UNREAD) assert.equal(rmTarget(c)?.why, "unread", c.slice(0, 40));
  assert.equal(rmTarget('echo "unclosed'), null, "no rm, no refusal");
  assert.equal(rmTarget('rm -i "unclosed'), null, "an rm with neither flag, no refusal");
});

test("rm reader: what it names is the command refused, the operand as written, and the literal path when this text set it", () => {
  assert.deepEqual(rmTarget('ls && rm -rf "$X/a"'), { why: "variable", part: "rm -rf $…/a", word: '"$X/a"', shape: "variable" });
  assert.equal(rmTarget('L=/tmp/lab; rm -rf "$L/src"')?.path, "/tmp/lab/src");
  assert.equal(rmTarget("L=/tmp/lab; M=$L/m; rm -rf $M/x")?.path, "/tmp/lab/m/x", "a value built on a name set so");
  assert.equal(rmTarget("L=~/lab; rm -rf $L/src")?.path, "~/lab/src", "the home as the text writes it, which passes");
  assert.equal(rmTarget("rm -rf ~/lab/src"), null, "and the named path passes");
  assert.equal(rmTarget('L=/tmp/lab; rm -rf "$L/src"; L=/x')?.path, undefined, "set twice: no value to name");
  assert.equal(rmTarget('rm -rf "$L/src"; L=/tmp/lab')?.path, undefined, "set after the rm");
  assert.equal(rmTarget("S=/tmp/s; rm -rf $S/lab-*")?.path, undefined, "a glob in it: no literal path");
  assert.equal(rmTarget("L='/a b'; rm -rf \"$L/c\"")?.path, undefined, "a value with a space is none of the text's own");
  assert.equal(rmTarget('D=$(mktemp -d); find "$D/x" -delete')?.why, "find");
});

test("rm reader: a variable is the text's own only when every setting of it is a literal path, mktemp, or a loop over literal words, before the rm", () => {
  // The decision: empty, a whole-word expansion names no file ("") or no operand; with a value the text set, it
  // names that value. Any other setting (read, a substitution, a second assignment, one after the rm) leaves the
  // value outside the text.
  assert.equal(rmTarget('D=$(mktemp -d); rm -rf "$D"'), null);
  assert.equal(rmTarget('D=$(mktemp -d); read D; rm -rf "$D"')?.why, "variable", "read counts as a setting");
  assert.equal(rmTarget('D=$(mktemp -d); unset D; rm -rf "$D"')?.why, "variable");
  assert.equal(rmTarget('D=$(mktemp -d); D+=/x; rm -rf "$D"')?.why, "variable", "an append is no literal");
  // Every setting, not the last: a branch may skip the later one.
  assert.equal(rmTarget('D=$X; [ -d /tmp ] && D=$(mktemp -d); rm -rf "$D"')?.why, "variable", "an earlier setting outside the text");
  assert.equal(rmTarget('D=$(mktemp -d)x; rm -rf "$D"')?.why, "variable", "mktemp joined to more");
  assert.equal(rmTarget('D="$X/a"; rm -rf "$D"')?.why, "variable", "built on a name the text does not own");
  assert.equal(rmTarget('D="a*"; rm -rf $D')?.why, "variable", "a glob in the value");
  assert.equal(rmTarget('D=~bob/x; rm -rf "$D"')?.why, "variable", "a tilde prefix the home does not settle");
  assert.equal(rmTarget('for d; do rm -rf "$d"; done')?.why, "variable", "a loop over the positional parameters");
  assert.equal(rmTarget('for d in $X; do rm -rf "$d"; done')?.why, "variable");
  assert.equal(rmTarget('HOME=/x; R=$HOME/lab; rm -rf "$R"'), null, "HOME set here to a literal");
  assert.equal(rmTarget('read HOME; R=$HOME/lab; rm -rf "$R"')?.why, "variable", "HOME set here by read");
  // Even a name the text set to a literal is refused where it starts the path: empty, it would turn the path into one
  // under `/`, and Claude Code's own check asks about it there.
  assert.equal(rmTarget('L=/tmp/lab; rm -rf "$L/src"')?.why, "variable");
  assert.equal(rmTarget('L=/tmp/lab; rm -rf "${L:?}/src"'), null, "unless guarded");
});

test("rm reader: flags are read as rm reads them: combined, long and abbreviated, and none after --", () => {
  for (const f of ["-r", "-R", "-f", "-rf", "-fr", "-Rf", "-vrf", "--recursive", "--recur", "--force", "--f", "-r -v"]) assert.equal(rmTarget(`rm ${f} "$X/a"`)?.why, "variable", f);
  for (const f of ["", "-i", "-v", "-d", "--dir", "--verbose", "-- -rf"]) assert.equal(rmTarget(`rm ${f} "$X/a"`), null, f);
  assert.equal(rmTarget('rm -rf -- -x "$X/a"')?.why, "variable", "an operand after -- that looks like an option");
});

test("rm reader: find deletes only with -delete or an rm it runs, and only its starting points are read", () => {
  assert.equal(rmTarget("find $X -name a"), null, "no deletion");
  assert.equal(rmTarget("find $X -exec cat {} +"), null);
  assert.equal(rmTarget("find -L $X -delete")?.why, "find", "past find's own options");
  assert.equal(rmTarget("find /tmp/lab $X -delete")?.why, "find", "every starting point");
  assert.equal(rmTarget("find /tmp/lab -name \"$X\" -delete"), null, "an expression's value is no starting point");
  assert.equal(rmTarget("find /tmp/lab -exec rm -rf {} \\;"), null);
  assert.equal(rmTarget("find $X -exec rm -rf {} \\;")?.why, "find");
  assert.equal(rmTarget('find "$X" -execdir rm {} +')?.why, "find", "an rm find runs, whatever its flags");
});

test("rm reader: 64 KB of the shapes it reads is read well inside the hook's 10 s", () => {
  const texts = [
    `L=/tmp/lab; ${'rm -rf "$L"; '.repeat(5000)}`,
    `${"for d in a b; do ".repeat(2000)}rm -rf "$d"${"; done".repeat(2000)}`,
    `bash -c "${"x=1; ".repeat(10000)}rm -rf $X/a"`,
    `${"D=$(mktemp -d); ".repeat(4000)}rm -rf "$D"`,
  ].map((t) => t.slice(0, 65536));
  for (const t of texts) {
    const at = performance.now();
    rmTarget(t);
    const ms = performance.now() - at;
    assert.ok(ms < 2000, `${t.slice(0, 30)}: ${Math.round(ms)} ms`);
  }
});

/**
 * A box for the differential run: a temporary folder whose PATH holds only a stand-in rm, which writes the words it
 * was given and removes nothing, a stand-in mktemp that names one fixed path, and wrappers that run the machine's own
 * bash, env, xargs and cat. A text runs as `bash -c <text>` with no startup file. Every text is checked before it
 * runs (`leaves`): no path, no PATH of its own, no builtin turned on, no deletion by find.
 */
function rmBox() {
  const bash = ["/bin/bash", "/usr/bin/bash"].find((p) => existsSync(p));
  assert.ok(bash, "this harness needs bash");
  const box = realpathSync(mkdtempSync(join(tmpdir(), "en-rm-bash-")));
  const bin = join(box, "bin");
  const work = join(box, "work");
  const log = join(box, "log");
  const home = join(box, "home");
  for (const d of [bin, work, home, join(box, "t")]) mkdirSync(d);
  writeFileSync(join(bin, "rm"), `#!/bin/sh\nline=$(printf 'rm'; for a in "$@"; do printf '\\037%s' "$a"; done)\nprintf '%s\\n' "$line" >> '${log}'\n`, { mode: 0o755 });
  writeFileSync(join(bin, "mktemp"), `#!/bin/sh\necho '${join(box, "t", "tmp.fixed")}'\n`, { mode: 0o755 });
  for (const name of ["bash", "sh"]) writeFileSync(join(bin, name), `#!/bin/sh\nexec '${bash}' "$@"\n`, { mode: 0o755 });
  for (const name of ["env", "xargs", "cat"]) {
    const at = ["/usr/bin", "/bin"].map((d) => join(d, name)).find((p) => existsSync(p));
    assert.ok(at, `this harness needs ${name}`);
    writeFileSync(join(bin, name), `#!/bin/sh\nexec '${at}' "$@"\n`, { mode: 0o755 });
  }
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("BASH_FUNC_") && !["ENV", "BASH_ENV", "CDPATH", "GLOBIGNORE", "SHELLOPTS", "BASHOPTS", "IFS", "X", "D", "L", "M", "d", "e"].includes(k)));
  /**
   * The paths rm was handed with -r or -f, in each of three environments that differ only outside the text: X set,
   * empty, unset; what the folder holds; what stdin gives. HOME and the working folder are the same in all three.
   * @param {string} text
   */
  const run = (text) => {
    const seen = [];
    for (const [x, files, stdin] of /** @type {[string | null, string[], string][]} */ ([["/a/x", ["f1", "f2"], "p1\n"], ["", ["g1"], "p2\n"], [null, [], ""]])) {
      rmSync(work, { recursive: true, force: true });
      mkdirSync(work);
      for (const f of files) writeFileSync(join(work, f), "");
      writeFileSync(log, "");
      // Every name a text reads, set the same way: a value, empty, unset.
      const names = x === null ? {} : Object.fromEntries(["X", "D", "L", "M", "d", "e"].map((n) => [n, x && `${x}-${n}`]));
      const env = { ...inherited, PATH: bin, HOME: home, TMPDIR: join(box, "t"), LC_ALL: "C", ...names };
      const r = spawnSync(join(bin, "bash"), ["-c", text], { cwd: work, env, input: stdin, encoding: "utf8", timeout: 10000, killSignal: "SIGKILL" });
      assert.equal(r.signal, null, `bash did not end: ${text}`);
      const calls = readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => l.split("\u001f").slice(1));
      seen.push(JSON.stringify(calls.filter((args) => args.slice(0, Math.max(0, args.indexOf("--")) || args.length).some((a) => /^-[a-zA-Z]*[rRf]|^--(recursive|force)$/.test(a)))));
    }
    return seen;
  };
  return { run, close: () => rmSync(box, { recursive: true, force: true }) };
}

/** What could reach the real rm or delete by another program: checked over every generated text before any runs. */
const LEAVES = /\/rm\b|\bcommand\b|PATH|\bhash\b|\benable\b|\bbuiltin\b|\benv\s+-|\bexec\b|-delete|\bsudo\b|\bfind\b|\bunlink\b|\brmdir\b|\bmv\b|BASH_ENV|\bsource\b|(^|\s)\.\s/;

const OPERANDS = [
  "/lit/a", "rel/b", "'q r'", "a\\*b", "'*'", "{c,d}", "~/x",
  "$X", '"$X"', '"$X/s"', "$X/s", "${X}/s", '"$X"/*', "pre$X", '"${X}"', '"${X:-/d}/s"',
  '"$D"', "$D/x", '"$L/src"', "$L", '"$d"', "tree/$d", '"$e"', "$M",
  "$(pwd)/x", "`echo $X`/y", '"$(cat)"', "$(echo a)",
  "*", "f*", "./*", "~+/x",
];
/** Every flag in the plain context; `-rf` in every context. */
const FLAGS = ["-rf", "-r", "-f", "-R", "--recursive", "-v"];
/** Each context's text around `{}`; `D`, `L`, `M` and `d` set by the text, `e` read from stdin. */
const CONTEXTS = [
  "{}", "true; {}", "( {} )", "{ {}; }", "if true; then {}; fi", "f() { {}; }; f", "env {}", "eval '{}'", "bash -c '{}'",
  "D=$(mktemp -d); {}", "L=/lit/lab; {}", "L=/lit/lab; M=$L/m; {}", "for d in a b; do {}; done", "read e; {}", "echo /p | xargs {}",
];

test("rm reader: a real bash agrees on generated texts: nothing it passes hands rm -r or -f a path that moves with what lies outside the text, and what it refuses that does not move is counted", (t) => {
  const box = rmBox();
  try {
    /** @type {string[]} */
    const texts = [];
    for (const ctx of CONTEXTS) for (const flag of ctx === "{}" ? FLAGS : ["-rf"]) for (const op of OPERANDS) {
      const cmd = `rm ${flag} ${op}`;
      if (ctx.includes("'{}'") && cmd.includes("'")) continue;
      texts.push(ctx.replace("{}", cmd));
    }
    const control = ["/bin/rm -rf x", "command rm -rf x", "PATH=/bin rm x", "find . -delete", "exec rm x", ". ./x", "env -i rm x"];
    assert.deepEqual(control.filter((t) => !LEAVES.test(t)), [], "the safety check misses a text it must refuse");
    assert.deepEqual(texts.filter((t) => LEAVES.test(t)), [], "a generated text could reach a real deletion");
    /** @type {string[]} */
    const looser = [];
    /** @type {Map<string, number>} */
    const stricter = new Map();
    let moves = 0;
    for (const text of texts) {
      const [a, b, c] = box.run(text);
      const moved = a !== b || b !== c;
      const said = rmTarget(text);
      if (moved) moves++;
      if (moved && !said) looser.push(`${JSON.stringify(text)}: ${a} | ${b} | ${c}`);
      const op = OPERANDS.find((o) => text.includes(` ${o}`)) ?? "?";
      if (!moved && said) stricter.set(`${op} (${said.why})`, (stricter.get(`${op} (${said.why})`) ?? 0) + 1);
    }
    assert.deepEqual(looser, [], "passed, and the paths bash hands rm move with what lies outside the text");
    assert.ok(texts.length >= 400, `${texts.length} texts`);
    assert.ok(moves >= texts.length / 3, `${moves} texts whose paths move`);
    // Refused by design where nothing moves here: a variable that starts the path though the text set it
    // (`L=/lit/lab; rm -rf "$L/src"`, `$D/x`), as Claude Code's own check asks there; `$(pwd)`, `$(echo a)` and `~+`,
    // which the working folder settles and this run holds still; and xargs fed by the text's own echo.
    const counted = [...stricter].map(([k, n]) => `${k}: ${n}`).sort();
    const total = [...stricter.values()].reduce((n, k) => n + k, 0);
    t.diagnostic(`${texts.length} texts, ${moves} move, ${total} refused that do not move: ${counted.join("; ")}`);
    assert.ok(total <= texts.length / 4, `${total} of ${texts.length} refused that do not move`);
  } finally {
    box.close();
  }
});

const HOOK = fileURLToPath(new URL("../plugin/adapters/claude-code/hooks/rm-targets.mjs", import.meta.url));
const neutral = mkdtempSync(join(tmpdir(), "en-rm-cwd-"));

/** A repository, with an Ennyn config as `config` says: its text, or nothing. @param {string | null} config */
function project(config) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "en-rm-hook-")));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  if (config !== null) {
    mkdirSync(join(dir, ".ennyn"));
    writeFileSync(join(dir, ".ennyn", "config.json"), config);
  }
  return dir;
}

/** The hook as Claude Code runs it. @param {string} dir @param {unknown} input @param {string[]} [before] @param {string} [hook] */
function run(dir, input, before = [], hook = HOOK) {
  const r = spawnSync(process.execPath, [...before, hook], { input: typeof input === "string" ? input : JSON.stringify(input), env: { ...process.env, CLAUDE_PROJECT_DIR: dir }, cwd: neutral, encoding: "utf8", timeout: 20000, killSignal: "SIGKILL" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "");
  return r;
}
const call = (/** @type {string} */ command, tool = "Bash") => ({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: tool, tool_input: { command, description: "x" }, cwd: neutral });
const reason = (/** @type {string} */ dir, /** @type {string} */ c, tool = "Bash") => {
  const out = JSON.parse(run(dir, call(c, tool)).stdout).hookSpecificOutput;
  assert.equal(out.hookEventName, "PreToolUse");
  assert.equal(out.permissionDecision, "deny", c);
  return /** @type {string} */ (out.permissionDecisionReason);
};

test("rm hook: with a config it denies each shape on each tool that runs a command, naming the reason, the path as written and what to write instead, and exits 0", () => {
  const dir = project("{}\n");
  for (const tool of ["Bash", "Monitor", "PowerShell"]) assert.match(reason(dir, 'rm -rf "$X/a"', tool), /^ennyn: /, tool);
  const variable = reason(dir, 'L=/tmp/lab; rm -rf "$L/src"');
  assert.ok(variable.includes('`"$L/src"`'), "names the path as written");
  assert.ok(variable.includes("(here: `/tmp/lab/src`)"), "names the literal path");
  assert.match(variable, /Claude Code's own check stops such a call to ask the user/);
  assert.match(variable, /rm -rf \$…\/src/, "names the command");
  assert.doesNotMatch(reason(dir, 'rm -rf "$X/a"'), /\(here: /, "no literal path when the text did not set one");
  for (const [c, words] of [
    ["rm -rf $(pwd)/b", /command substitution/],
    ["rm -rf lab/*", /holds a glob/],
    ["rm -rf ~bob/x", /tilde prefix/],
    ["ls | xargs rm -rf", /from a pipe/],
    ["find $X -delete", /starting point `\$X`/],
    ['rm -rf "unclosed', /could not read this command whole/],
  ]) assert.match(reason(dir, /** @type {string} */ (c)), /** @type {RegExp} */ (words), /** @type {string} */ (c));
});

test("rm hook: every other command passes, printing nothing; what it names is one line, cut", () => {
  const dir = project("{}\n");
  for (const c of ["rm -rf build", 'D=$(mktemp -d); rm -rf "$D"', "ls", "kill 1234", "git push origin main"]) assert.equal(run(dir, call(c)).stdout, "", c);
  assert.doesNotMatch(reason(dir, 'rm -rf "$X/a\nb"'), /\n/);
  assert.ok(reason(dir, `rm -rf ${"x ".repeat(5000)}$X/a`).length < 1200);
  // eslint-disable-next-line no-control-regex
  assert.doesNotMatch(reason(dir, 'rm -rf "$X/\u001b[2J"'), /\u001b/);
});

test("rm hook: with no config it ends at once, printing nothing, on a refused rm and on input it cannot read", () => {
  const dir = project(null);
  for (const input of [call('rm -rf "$X/a"'), "not json", {}, { tool_input: {} }]) assert.equal(run(dir, input).stdout, "", JSON.stringify(input));
});

test("rm hook: input it cannot read leaves the call and says so; a Monitor on a socket holds no command and passes", () => {
  const dir = project("{}\n");
  for (const input of ["not json", "", "null", "[]", "{}", { tool_input: {} }, { tool_input: { command: 1 } }, { tool_input: null }]) {
    const out = JSON.parse(run(dir, input).stdout);
    assert.deepEqual(Object.keys(out), ["systemMessage"], JSON.stringify(input));
    assert.match(out.systemMessage, /rm hook could not read/);
  }
  assert.equal(run(dir, { tool_name: "Monitor", tool_input: { ws: "ws://127.0.0.1:1" } }).stdout, "");
});

test("rm hook: a reader that fails is input it cannot read: the call runs and it is said, never a silent pass", () => {
  const dir = project("{}\n");
  const fault = join(neutral, "reader-fault.mjs");
  writeFileSync(fault, 'const split = String.prototype.split;\nString.prototype.split = function (a, ...r) {\n  if (a === "\\u0000") throw new Error("reader fault");\n  return split.call(this, a, ...r);\n};\n');
  const out = JSON.parse(run(dir, call('rm -rf "$X/a"'), ["--import", fault]).stdout);
  assert.deepEqual(Object.keys(out), ["systemMessage"]);
});

test("rm hook: a broken or missing catalog still refuses, with a plain English line", () => {
  const box = realpathSync(mkdtempSync(join(tmpdir(), "en-rm-copy-")));
  const top = fileURLToPath(new URL("../plugin", import.meta.url));
  for (const d of ["adapters", "core", "i18n"]) cpSync(join(top, d), join(box, d), { recursive: true });
  const repo = project("{}\n");
  for (const damage of [() => writeFileSync(join(box, "i18n", "en.json"), "{ broken"), () => rmSync(join(box, "i18n", "en.json"))]) {
    damage();
    const out = JSON.parse(run(repo, call('rm -rf "$X/a"'), [], join(box, "adapters/claude-code/hooks/rm-targets.mjs")).stdout).hookSpecificOutput;
    assert.equal(out.permissionDecision, "deny");
    assert.match(out.permissionDecisionReason, /^ennyn: .*Write the literal path instead/);
  }
});

test("rm hook: the header and SECURITY.md name what gets past it", () => {
  const header = readFileSync(fileURLToPath(new URL("../plugin/adapters/claude-code/rm-targets.mjs", import.meta.url)), "utf8").split("*/")[0];
  const security = readFileSync(fileURLToPath(new URL("../SECURITY.md", import.meta.url)), "utf8");
  for (const limit of ["a script the agent writes and then runs", "flags held in a variable", "other programs that delete"]) {
    assert.ok(header.includes(limit), `header: ${limit}`);
    assert.ok(security.includes(limit), `SECURITY.md: ${limit}`);
  }
});
