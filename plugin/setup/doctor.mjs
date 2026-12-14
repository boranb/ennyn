/**
 * Setup check: is git as new as the one the suite runs on, does the config
 * load, do its patterns compile, does the work graph load with unique ids and
 * known needs, can a cycle pick anything, and does the fix label separate
 * repairs from ordinary work? Run after /init and whenever the config or the
 * graph is edited by hand.
 *
 * Returns message keys, not text: the CLI renders them in the config language.
 */

import { loadConfig, ConfigError } from "../core/config.mjs";
import { loadGraph, readyNodes, readyMechanization, graphProblems, heldNodes, GraphError } from "../plan/mechanization.mjs";
import { MAYBE_TEST_COMMAND, MIN_HISTORY, TEST_COMMAND, indexMatches, recentCommits, productionSubjects, projectCommands, projectFiles, remotesByHost } from "./scan.mjs";
import { askRules, capped, ghApplies, managedDir, outwardCommands, pushRulesIn, readScope, readSettings, scopeFiles, sshUrl, GH_COMMANDS, SETTINGS, SETTINGS_LIMIT } from "./permissions.mjs";
import { configDir, secretSetup } from "./secret-setup.mjs";
import { ORPHANED, PLUGIN_RECORD, SESSION_DATA, bareSubmodules, bareWorkTree, claudePid, hookStatus, idleReason, npxHook, pidSpace, readSession, replacedRoot, sessionOf, testHooks, versionNote } from "./hook.mjs";
import { processStart } from "../core/heavy-lock.mjs";
import { instructionBudget, readBudgets } from "./budget.mjs";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gone, present, readRegular } from "../core/files.mjs";
import { commonDir, git, gitBytes, repoPath, gitVersion, parseVersion, versionAtLeast, stagedVersions, headCommit, headFile, HOOK_READ_ENV, GIT_FLOOR } from "../core/git.mjs";
import { ciSet, ciText } from "../checks/ci.mjs";
import { t, tShown } from "../core/i18n.mjs";
import { literalGlob, matchAny } from "../core/glob.mjs";
import { secretsOff } from "../checks/secrets.mjs";
import { listMissing, listShown, readLiterals } from "../checks/private-text.mjs";
import { closingPush } from "../checks/push-mode.mjs";
import { cloneGaps, commitRule } from "../checks/commit-identity.mjs";
import { checkProofs, loadClasses, registryLine } from "../metrics/classes.mjs";
import { ledgerLine, loadLedger } from "../metrics/findings.mjs";

/**
 * @typedef {{ level: "ok" | "warn" | "fail" | "unmeasured", key: string, vars: import("../core/i18n.mjs").Vars }} DoctorItem
 *   `unmeasured`: a check that could not be made (a file or git that failed); counted apart from warnings.
 *   A list in `vars` is names (paths, ids): the CLI shows each one on its own (tShown).
 * @typedef {{ ok: boolean, items: DoctorItem[], language: string }} DoctorResult
 */

/** An error as one line of the report. @param {unknown} e */
const oneLine = (e) => String(/** @type {Error & { stderr?: unknown }} */ (e)?.stderr || /** @type {Error} */ (e)?.message || e).trim().split("\n")[0];

/** Config keys holding a regular expression (as metrics/szz.mjs and checks/commit-shape.mjs compile them). */
const REGEX_KEYS = /** @type {const} */ (["fixSubject", "excludeRe", "testRe", "moveSubject"]);

/**
 * What the CI files the index holds today bring (security.ci), read together as the hook reads them: the hook
 * refuses new ones, these stay until the file is fixed. A file that cannot be read is unmeasured, never clean; a
 * file security.ci.except skips is named, so a skipped file is not taken for a clean one.
 * @param {string} cwd @param {string[]} tracked @param {any} config
 * @param {(level: DoctorItem["level"], key: string, vars?: DoctorItem["vars"]) => void} add
 */
function ciReport(cwd, tracked, config, add) {
  const rule = config.security.ci;
  const lang = config.language;
  const files = tracked.filter((f) => matchAny(f, rule.paths) && !matchAny(f, rule.except));
  const skipped = tracked.filter((f) => matchAny(f, rule.paths) && matchAny(f, rule.except));
  if (skipped.length) add("warn", "doctor.ciExcepted", { list: skipped });
  if (!files.length) return;
  let versions;
  try {
    versions = stagedVersions(cwd, files);
  } catch (e) {
    return add("unmeasured", "doctor.ciUnmeasured", { error: oneLine(e) });
  }
  /** @type {Map<string, string>} */
  const texts = new Map();
  /** @type {Map<string, string[]>} */
  const unread = new Map();
  const skip = (/** @type {string} */ reason, /** @type {string} */ path) => unread.set(reason, [...(unread.get(reason) ?? []), path]);
  for (const [path, v] of versions) {
    // A tracked name the index does not list as asked (one that is not UTF-8) was not read.
    const text = v.staged ? ciText(v.staged) : null;
    if (v.unread) skip(t(`ci.reason.${v.unread}`, {}, lang), path);
    else if (!v.staged) skip(t("ci.reason.notFound", {}, lang), path);
    else if (text === null) skip(t("ci.reason.notText", {}, lang), path);
    else texts.set(path, text);
  }
  const { findings, missing } = ciSet(texts);
  /** @type {{ path: string, value: string }[]} */
  const unpinned = [];
  /** @type {Set<string>} */
  const pwn = new Set();
  /** @type {{ path: string, job: string }[]} */
  const unpermitted = [];
  /** @type {Set<string>} */
  const writeAll = new Set();
  /** @type {Set<string>} */
  const forms = new Set();
  for (const [path, f] of findings) {
    for (const u of f.uses) if (!u.pinned) unpinned.push({ path, value: u.value });
    if (f.pwn.length) pwn.add(path);
    for (const j of f.unpermitted) unpermitted.push({ path, job: j.job });
    if (f.writeAll.length) writeAll.add(path);
    if (f.unread.length) forms.add(path);
  }

  const fileCount = (/** @type {{ path: string }[]} */ list) => new Set(list.map((x) => x.path)).size;
  if (unpinned.length) add("warn", "doctor.ciUnpinned", { n: unpinned.length, files: fileCount(unpinned), examples: unpinned.slice(0, 3).map((u) => `${u.path}: ${u.value}`) });
  if (pwn.size) add("warn", "doctor.ciPwn", { list: [...pwn] });
  if (unpermitted.length) add("warn", "doctor.ciPermissions", { n: unpermitted.length, list: [...new Set(unpermitted.map((j) => j.path))] });
  if (writeAll.size) add("warn", "doctor.ciWriteAll", { list: [...writeAll] });
  if (forms.size) add("warn", "doctor.ciForms", { list: [...forms] });
  for (const [reason, paths] of unread) add("unmeasured", "doctor.ciUnread", { list: paths, reason });
  // The caller was read; what its callee checks out was not.
  for (const m of missing) add("unmeasured", "doctor.ciCalleeMissing", { path: [m.path], callee: [m.callee || "./"] });
  if (!unpinned.length && !pwn.size && !unpermitted.length && !writeAll.size && !forms.size && !unread.size && !missing.length) add("ok", "doctor.ciClean", { files: files.length });
}

/**
 * A command that exits 0 whatever runs, so every test and mutant passes, read as dash and bash 5.2 give its status: the
 * status of the last command of the list (`test/setup.test.mjs` "doctor: the fast test is a test command"). A
 * trailing `;` ends nothing; one trailing `&`
 * puts the last command in the
 * background, which gives 0; after the last `;`, `&` or `||`, `true` or `:` (with any words), `exit 0` or an echo,
 * its redirects (`>&2`, `2>&1`) its own, with no pipe or `&&`. Read by shape, in the safe direction: a command that
 * holds `set` is not judged (`set -e` stops the list at a failure), and a last part with an odd count of either quote
 * lies inside one and is no command; `&>` is a redirect to bash and a background job to dash (`sh`, which `mutate`
 * runs), so it is not judged either (measured in dash 0.5.11 and bash 5.1.16) (not by a test: no record). A pipe to
 * tee is `pipes`' to say; a
 * program that exits 0 (`env true`) and a script that does are not seen.
 */
const NO_OP = /^(?:(?:(?:\/usr)?\/bin\/)?true|:|echo)(?:\s(?:(?!&&)[^|])*)?$|^exit\s+0$/;
/** A list separator: `;`, `||` and `&`, but not the `&` of `&&` or of a redirect (`>&2`, `2>&1`, `&>`). */
const SEPARATOR = /;|\|\||(?<![&<>])&(?![&>])/;
/** @param {string} command */
export function cannotFail(command) {
  if (/\bset\s/.test(command)) return false;
  const text = command.replace(/[\s;]+$/, "");
  if (/(?<![&<>])&$/.test(text)) return true;
  const last = String(text.split(SEPARATOR).at(-1)).trim();
  const balanced = [/"/g, /'/g].every((q) => (last.match(q) ?? []).length % 2 === 0);
  return balanced && NO_OP.test(last);
}

/**
 * Whether a command holds a pipe outside quotes: `|` or bash's `|&`, not `||` and not the `>|` redirect. A pipeline's
 * status is its last program's (`a | tail` is green when `a` fails); `set -o pipefail` is bash's, and the shell may be
 * dash, so it is not read. By shape, in the safe direction: a pipe inside `$( )` or after `#` counts too.
 * @param {string} command
 */
export function pipes(command) {
  let quote = "";
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      if (c === quote) quote = "";
      else if (c === "\\" && quote === '"') i++;
    } else if (c === "\\") i++;
    else if (c === "'" || c === '"') quote = c;
    else if (c === "|" && command[i + 1] === "|") i++;
    else if (c === "|" && command[i - 1] !== ">") return true;
  }
  return false;
}

/**
 * The fast test the cycle runs (`commands.fastTest`): a command that cannot fail is a ✗, as no fast test would be. Unset
 * is a warning naming the test commands the project declares (TEST_COMMAND; the cycle takes the handoff's meanwhile),
 * else those that may run the tests (MAYBE_TEST_COMMAND: a check script or a gate script is no proof of none), else
 * saying what could not be read: a declaring file not read is unmeasured, never "declares none". A ✗ only when the
 * reading proves no command that runs or may run tests, lint and typecheck alone, since a cycle would reach its test
 * and mutation steps with nothing to run. A project with no tests, said with its reason, warns.
 * @param {string} cwd @param {any} config
 * @param {(level: DoctorItem["level"], key: string, vars?: DoctorItem["vars"]) => void} add
 */
function fastTestReport(cwd, config, add) {
  // The whole test command: one that cannot fail would record a green run for any push (`ennyn test whole`).
  const whole = config.commands.wholeTest;
  if (whole === null) add("warn", "doctor.wholeTestUnset", {});
  else if (cannotFail(whole)) add("fail", "doctor.wholeTestNoop", { command: whole });
  // A pipeline's status is its last program's: `ennyn test` runs such a command and records no run.
  const lang = config.language;
  for (const [kind, command] of [["fast", config.commands.fastTest], ["whole", whole]]) {
    if (typeof command === "string" && pipes(command)) add("warn", "doctor.testPipe", { label: { shown: tShown(`doctor.${kind}Label`, {}, lang) }, key: `commands.${kind}Test`, command });
  }
  const fast = config.commands.fastTest;
  if (typeof fast === "string") return cannotFail(fast) ? add("fail", "doctor.fastTestNoop", { command: fast }) : add("ok", "doctor.fastTest", { command: fast });
  if (fast !== null) return add("warn", "doctor.fastTestNone", { reason: fast.none });
  /** @type {ReturnType<typeof projectCommands>} */
  let declared;
  try {
    declared = projectCommands(cwd);
  } catch (e) {
    return add("warn", "doctor.fastTestUnread", { why: oneLine(e) });
  }
  const unread = declared.unmeasured.commands ?? [];
  const tests = declared.commands.filter((c) => TEST_COMMAND.test(c));
  const maybe = declared.commands.filter((c) => MAYBE_TEST_COMMAND.test(c));
  if (tests.length) add("warn", "doctor.fastTestUnset", { list: tests });
  else if (maybe.length) add("warn", "doctor.fastTestMaybe", { list: maybe });
  else if (unread.length) add("warn", "doctor.fastTestUnread", { why: { shown: unread.map((u) => tShown(`scan.why.${u.reason}`, { path: [u.path ?? ""], name: u.name ?? "" }, lang)).join("; ") } });
  else add("fail", "doctor.fastTestMissing", { others: declared.commands.length ? { shown: tShown("doctor.fastTestOthers", { list: declared.commands }, lang) } : "" });
}

/**
 * Which of the project's settings files holds an ask or deny rule for each command that leaves the machine, and
 * whether git holds that file as committed. It says what it read, not what Claude Code will do: the ok line
 * carries where Claude Code applies the file and what a rule does not match. A read or a git call that fails
 * is said with its error, and what it would have decided is unmeasured, never judged: a file not read is not
 * "missing", a HEAD not read is not "uncommitted", a remote list not read names the gh commands not checked.
 * `read` replaces the readers (tests).
 * @param {string} cwd @param {string[] | null} files tracked files; null when git could not list them
 * @param {(level: DoctorItem["level"], key: string, vars?: DoctorItem["vars"]) => void} add
 * @param {{ read?: (rel: string, opts?: { limit?: number }) => string | null | undefined, remotes?: (cwd: string) => { github: string[], others: string[] }, headFile?: typeof headFile, configured?: boolean, pushMode?: string, env?: NodeJS.ProcessEnv, managed?: string }} [readers] `configured`: an Ennyn config was found, where the push hook acts; `pushMode`: the push mode the closing acts on (checks/push-mode.mjs); `env` and `managed`: pushRuleScopes's
 */
export function askReport(cwd, files, add, readers = {}) {
  const project = projectFiles(cwd);
  const read = readers.read ?? project.read;
  /** @type {Set<string>} */
  const failed = new Set();
  /** @type {string[]} */
  const errors = [];
  const pf = {
    read: (/** @type {string} */ rel, /** @type {{ limit?: number } | undefined} */ opts) => {
      try {
        return read(rel, opts);
      } catch (e) {
        // Too large is no failure: readSettings says it.
        if (/** @type {NodeJS.ErrnoException} */ (e)?.code === "EFBIG") throw e;
        failed.add(rel);
        errors.push(oneLine(e));
        return undefined;
      }
    },
  };
  let gh = false;
  /** Remotes are there and none is on a GitHub host: the gh commands are not checked, said as init-scan says it. */
  let elsewhere = false;
  /** @type {string | null} */
  let remotesError = null;
  try {
    const remotes = (readers.remotes ?? remotesByHost)(cwd);
    gh = ghApplies(remotes);
    elsewhere = !gh;
  } catch (e) {
    remotesError = oneLine(e);
  }
  const committed = (/** @type {string} */ path) => {
    try {
      return (readers.headFile ?? headFile)(cwd, path, SETTINGS_LIMIT);
    } catch (e) {
      errors.push(oneLine(e));
      return undefined;
    }
  };
  const after = readers.pushMode === "after-closing";
  const { rules, unread, head } = askRules(pf, outwardCommands(files, gh, (rel) => project.present(rel), readers.pushMode), { committed, failed });
  const left = unread.filter((p) => !failed.has(p));
  if (left.length) add("unmeasured", "doctor.askUnread", { list: left });
  for (const error of errors) add("unmeasured", "doctor.askUnmeasured", { error });
  if (remotesError !== null) add("unmeasured", "doctor.askGithubUnmeasured", { error: remotesError, commands: capped(GH_COMMANDS) });
  if (elsewhere) add("unmeasured", "doctor.askNoGithub", { commands: capped(GH_COMMANDS) });
  if (head) add("unmeasured", "doctor.askHeadKind", { path: [SETTINGS[0]] });
  const at = (/** @type {string | null} */ where) => rules.filter((r) => r.where === where);
  const named = (/** @type {typeof rules} */ list) => capped(list.map((r) => r.rule));
  if (at("unknown").length) add("unmeasured", "doctor.askUnknown", { rules: named(at("unknown")) });
  if (at(null).length) add("warn", "doctor.askMissing", { rules: named(at(null)) });
  if (at("uncommitted").length) add("warn", "doctor.askUncommitted", { rules: named(at("uncommitted")) });
  if (at("local").length) add("warn", "doctor.askLocal", { rules: named(at("local")) });
  // Counted: the warnings above name what is missing, and the limits below are what this line is read for.
  if (at("shared").length) add("ok", "doctor.askOk", { n: at("shared").length });
  // Another question from the same text: what the hook does. It acts only with a config, and speaks of a rule on push.
  if (readers.configured && rules.some((r) => r.where !== null && /\(git push\b/.test(r.rule))) add("ok", "doctor.pushHook", {});
  if (after) pushRuleScopes(pf, add, readers);
}

/**
 * Under after-closing, a git push rule in any settings file Claude Code applies stops the closing's own push: each is
 * said with its file and its rules as the file spells them, the project's two files (as the work tree holds them),
 * the user's file and the managed ones (permissions.mjs scopeFiles). A file not read, or one that gives no rule, is
 * unmeasured, never read as holding none.
 * @param {{ read: (rel: string, opts?: { limit?: number }) => string | null | undefined }} pf
 * @param {(level: DoctorItem["level"], key: string, vars?: DoctorItem["vars"]) => void} add
 * @param {{ env?: NodeJS.ProcessEnv, managed?: string }} readers `env`: where the user's config folder is; `managed`: the managed folder (tests)
 */
function pushRuleScopes(pf, add, { env = process.env, managed = managedDir() }) {
  for (const path of SETTINGS) {
    // A read that failed or gave nothing is said by the ask lines above.
    const read = readSettings(pf, path);
    const rules = read && "json" in read ? pushRulesIn(read.json) : [];
    if (rules.length) add("warn", "doctor.pushModeRule", { path: [path], rules: capped(rules) });
  }
  const { files, errors } = scopeFiles({ user: configDir(env), managed });
  for (const error of errors) add("unmeasured", "doctor.pushModeRuleUnread", { error });
  for (const file of files) {
    /** @type {ReturnType<typeof readScope>} */
    let read;
    try {
      read = readScope(file.path);
    } catch (e) {
      add("unmeasured", "doctor.pushModeRuleUnread", { error: oneLine(e) });
      continue;
    }
    if (read === null) continue;
    if ("unread" in read) {
      add("unmeasured", "doctor.pushModeRuleSkipped", { list: [read.unread] });
      continue;
    }
    const rules = pushRulesIn(read.json);
    if (rules.length) add("warn", file.scope === "user" ? "doctor.pushModeRuleUser" : "doctor.pushModeRuleManaged", { path: [file.path], rules: capped(rules) });
  }
}

/**
 * Under after-closing, with the closing's push otherwise its own (closingPush ok): whether that bare push meets the
 * sandbox. A sandboxed push over SSH fails (init's block denies ~/.ssh to sandboxed commands), and Claude
 * Code 2.1.332 has the model retry it outside the sandbox through the permission gate, which asks unless a rule allows
 * it, read in its binary (not by a test: no record): the closing's push waits for a person, so the closing asks.
 * A push over HTTP(S) goes through the sandbox's proxy, and Claude Code 2.1.332, read in its binary (not by a test: no
 * record), lets a host through without asking only when an allowedDomains entry or a WebFetch(domain:…) allow rule
 * covers it and no deny entry does (hostCovered); any other host it asks about, in every mode but bypassPermissions
 * (allowed), auto (a classifier decides) and dontAsk (refused), or refuses under strictAllowlist: warned for too.
 * The sandbox is read as the agent mode line reads it (secretSetup: the project's two files and the user's); a URL
 * git does not give or that does not parse, or a settings file not read whole where none read turns the sandbox on,
 * is unmeasured.
 * @param {string} cwd @param {NodeJS.ProcessEnv} env @param {string} branch the branch closingPush read
 * @param {(level: DoctorItem["level"], key: string, vars?: DoctorItem["vars"]) => void} add
 * @param {{ setup?: () => { mode: string, sandbox: { enabled: boolean, network: { allowed: string[], denied: string[] } }, drops: string[], unread: string[], unmeasured: string[] } }} [readers] tests
 */
export function sandboxPushReport(cwd, env, branch, add, readers = {}) {
  /** @type {string} */
  let remote;
  /** @type {string} */
  let url;
  try {
    remote = git(["config", "--get", `branch.${branch}.remote`], { cwd }).trim();
    url = git(["remote", "get-url", "--push", remote], { cwd }).trim();
  } catch (e) {
    return add("unmeasured", "doctor.pushModeSandboxUnread", { error: oneLine(e) });
  }
  const ssh = sshUrl(url);
  // git takes the scheme in any case here (git-remote-https found on a case-insensitive disk, git 2.56.0 on macOS)
  // (not by a test: no record).
  const http = !ssh && /^https?:\/\//i.test(url);
  if (!ssh && !http) return;
  /** @type {{ host: string, port: number } | undefined} */
  let target;
  if (http) {
    try {
      const u = new URL(url);
      target = { host: u.hostname, port: Number(u.port || (u.protocol === "https:" ? 443 : 80)) };
    } catch (e) {
      return add("unmeasured", "doctor.pushModeSandboxUnread", { error: oneLine(e) });
    }
  }
  /** @type {ReturnType<NonNullable<typeof readers.setup>>} */
  let s;
  try {
    s = (readers.setup ?? (() => secretSetup({ env, pf: projectFiles(cwd) })))();
  } catch (e) {
    return add("unmeasured", "doctor.pushModeSandboxUnread", { error: oneLine(e) });
  }
  if (s.sandbox.enabled) {
    if (!target) add("warn", "doctor.pushModeSandboxSsh", { remote: [remote] });
    else if (!hostCovered(s.sandbox.network, target.host, target.port)) add("warn", "doctor.pushModeSandboxHost", { remote: [remote], host: [target.host] });
  } else if (s.mode === "unmeasured") add("unmeasured", "doctor.pushModeSandboxUnread", { error: [...s.drops, ...s.unread, ...s.unmeasured].join("; ") });
}

/**
 * Whether the sandbox lets a sandboxed command reach host:port without asking, as Claude Code 2.1.332 matches its
 * lists, read in its binary (not by a test: no record): a deny entry that matches refuses it; else an allow entry
 * that matches lets it through. An entry's last `:<1-65535>` is a port the connection must use (Claude Code reads
 * none after a name with a colon and no brackets; no host URL gives holds one, so the two readings agree);
 * `*.example.com` matches any name under example.com but not example.com itself, nor an IPv4 address (a bracketed IPv6
 * one never ends in a dotted name); `*` matches every host (in the deny list only: Claude Code's validation refuses it as
 * an allow entry); any other entry the whole name, in any case.
 * @param {{ allowed: string[], denied: string[] }} lists @param {string} host lowercased, as URL gives it @param {number} port
 */
export function hostCovered({ allowed, denied }, host, port) {
  const matches = (/** @type {string} */ entry) => {
    const m = /^(.*):([1-9][0-9]{0,4})$/.exec(entry);
    const withPort = m !== null && Number(m[2]) <= 65535;
    if (withPort && Number(m[2]) !== port) return false;
    const pattern = (withPort ? m[1] : entry).toLowerCase();
    if (pattern === "*") return true;
    if (pattern.startsWith("*.")) return host.endsWith(pattern.slice(1)) && !/^[0-9.]+$/.test(host);
    return host === pattern;
  };
  return !denied.some(matches) && allowed.some((e) => !/^\*(:|$)/.test(e) && matches(e));
}

/**
 * The agent's secret setup (setup/secret-setup.mjs): the mode first, then each thing that leaves a secret open. What
 * /ennyn:init writes is the user's choice: whoever keeps bypass gets the open items as warnings, never a fail.
 * @param {string} cwd @param {NodeJS.ProcessEnv} env
 * @param {(level: DoctorItem["level"], key: string, vars?: DoctorItem["vars"]) => void} add
 */
export function secretReport(cwd, env, add) {
  /** @type {ReturnType<typeof secretSetup>} */
  let s;
  try {
    s = secretSetup({ env, pf: projectFiles(cwd) });
  } catch (e) {
    return add("unmeasured", "doctor.agentUnmeasured", { error: oneLine(e) });
  }
  // The mode is what the files ask for, never proof: one not read whole leaves it unclaimed.
  if (s.mode === "unmeasured") add("unmeasured", "doctor.agentModeUnread", { list: [...s.drops, ...s.unread, ...s.unmeasured] });
  else if (s.mode === "noBypass") add("ok", "doctor.agentModeNoBypass", { mode: s.defaultMode ?? "default" });
  else add("ok", s.sandbox.enabled ? "doctor.agentModeAsIsSandbox" : "doctor.agentModeAsIs", {});
  for (const error of s.unmeasured) add("unmeasured", "doctor.agentUnmeasured", { error });
  if (s.drops.length) add("warn", "doctor.agentDrops", { list: s.drops });
  // The project's files the ask line names; the user's is named here.
  const user = s.unread.filter((p) => p.startsWith(s.userSettings));
  if (user.length) add("unmeasured", "doctor.agentUserUnread", { list: user });
  if (s.readDeny.length) add("warn", "doctor.agentReadDeny", { rules: s.readDeny });
  if (s.unprotected.length) add("warn", "doctor.agentUnprotected", { names: s.unprotected });
  if (s.maskIgnored.length) add("warn", "doctor.agentMaskIgnored", { list: s.maskIgnored });
  if (s.scrub.env) add("warn", "doctor.agentScrubEnv", {});
  if (s.scrub.files.length) add("warn", "doctor.agentScrubFile", { path: s.scrub.files });
  const c = s.configFolder;
  if (c.error !== undefined) add("unmeasured", "doctor.agentConfigUnmeasured", { path: [c.path], error: c.error });
  else if (c.top !== null && c.tracked + c.untracked > 0) add("warn", "doctor.agentConfigInRepo", { path: [c.path], top: [c.top], tracked: c.tracked, untracked: c.untracked });
  if (s.mcp?.length) add("warn", "doctor.agentMcpSecret", { lines: s.mcp.map((h) => `${h.line ?? "?"} (${h.kind})`) });
}

/**
 * Where Claude Code puts the worktrees of agents (`isolation: worktree`), --worktree and EnterWorktree: below the
 * main checkout's top (2.1.310; only a WorktreeCreate hook puts them elsewhere) (not by a test: no record). Each is a
 * whole checkout holding an
 * agent's unfinished code.
 */
export const AGENT_WORKTREES = ".claude/worktrees/";
/**
 * The names asked about, each a real folder. A pattern may hold a name, a shape of one (`*-*`, `?????*`) or a first
 * letter (`[a-z]*`), so no name stands for the next: two letters with no hyphen; a long one with a hyphen, a dot, a
 * capital and a digit first; Claude Code's own for an agent, `agent-a` and 16 hexadecimal digits.
 */
const WORKTREE_NAMES = ["qx", "7-Ennyn.no_pattern-names-this", "agent-a0123456789abcdef"];
/** The names as made-up directories, for check-ignore: the / has git read a pattern for directories. */
const WORKTREES_AS_DIRECTORIES = WORKTREE_NAMES.map((name) => `${AGENT_WORKTREES}${name}/`);
/** The lists above the folder that a checkout of a commit holds: any other reads as this machine's. */
const WORKTREES_GITIGNORES = [".gitignore", ".claude/.gitignore", `${AGENT_WORKTREES}.gitignore`];
/**
 * The rule that decides each path, from `check-ignore -v -n`: the empty pattern when none does.
 * @param {string} cwd @param {string[]} paths @param {NodeJS.ProcessEnv} [env]
 * @returns {IgnoreRule[]}
 * @typedef {{ source: string, line: number, pattern: string }} IgnoreRule
 */
function ignoreRules(cwd, paths, env = process.env) {
  // check-ignore refuses literal pathspecs, which every call gets; these paths hold no glob or magic either way.
  const args = ["--no-literal-pathspecs", "check-ignore", "--stdin", "-z", "-v", "-n"];
  /** @type {string} */
  let out;
  try {
    out = gitBytes(args, { cwd, env, input: paths.map((p) => `${p}\0`).join("") }).toString("utf8");
  } catch (e) {
    // Exit 1 is git's "none of them is ignored"; a git stopped at its limit has no status.
    if (/** @type {{ status?: number | null }} */ (e).status !== 1) throw e;
    return paths.map(() => ({ source: "", line: 0, pattern: "" }));
  }
  const fields = out.split("\0");
  return paths.map((_, i) => ({ source: fields[i * 4], line: Number(fields[i * 4 + 1]), pattern: fields[i * 4 + 2] }));
}

/**
 * The lists of WORKTREES_GITIGNORES that the main checkout's HEAD holds, as bytes: Claude Code puts the folder at
 * that checkout's top, whichever one doctor runs in. None with no commit yet. A symbolic link gives none: git follows
 * no .gitignore through one.
 * @param {string} cwd
 * @returns {[string, Buffer][]}
 */
function headLists(cwd) {
  const head = headCommit(cwd, { gitDir: /** @type {string} */ (commonDir(cwd)) });
  if (!head) return [];
  const env = { ...process.env, ...HOOK_READ_ENV };
  return git(["ls-tree", "-z", head, "--", ...WORKTREES_GITIGNORES], { cwd, env }).split("\0").flatMap((entry) => {
    const m = /^100\d{3} blob ([0-9a-f]+)\t(.*)$/s.exec(entry);
    return m ? [/** @type {[string, Buffer]} */ ([m[2], gitBytes(["cat-file", "blob", m[1]], { cwd, env })])] : [];
  });
}

/**
 * What HEAD's lists do with a worktree of any name, with nothing of this machine's: `git status` in a scratch
 * repository of its own that holds those lists and a folder of each of WORKTREE_NAMES, shaped as a linked worktree.
 * The .git file must lead to a real git dir: git then takes the folder whole and asks only whether it is excluded,
 * as it does a worktree. With no such .git it goes through the files: of 46 patterns 7 read as ignored, an allow list
 * that keeps directories or a pattern for what the folders hold; an empty folder read 26 wrong. `ignored` when git
 * lists none of them; `rule` is the first it lists, or the folder's when no rule names that one; `asked` is what
 * these lists alone answer for made-up names, before any folder of those names is there.
 *
 * Its git reads no config, ignore file or template of this machine or of the project: no git variable, no global or
 * system config, an XDG folder with nothing in it, an empty template. So no hook or fsmonitor of the project runs.
 * @param {string} cwd
 * @returns {{ ignored: boolean, rule: IgnoreRule, asked: IgnoreRule[] }}
 */
function headReading(cwd) {
  const lists = headLists(cwd);
  let scratch = "";
  try {
    scratch = mkdtempSync(join(tmpdir(), "ennyn-worktrees-"));
    /** @type {NodeJS.ProcessEnv} */
    const env = {
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))),
      XDG_CONFIG_HOME: scratch,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CEILING_DIRECTORIES: dirname(scratch),
    };
    git(["init", "-q", "--template="], { cwd: scratch, env });
    mkdirSync(join(scratch, AGENT_WORKTREES), { recursive: true });
    for (const [path, bytes] of lists) writeFileSync(join(scratch, path), bytes);
    const asked = ignoreRules(scratch, WORKTREES_AS_DIRECTORIES, env);
    const folders = WORKTREE_NAMES.map((name) => `${AGENT_WORKTREES}${name}`);
    for (const folder of folders) {
      mkdirSync(join(scratch, folder));
      writeFileSync(join(scratch, folder, ".git"), "gitdir: ../../../.git\n");
      // A checkout's file: a git that did not take the .git for a worktree still lists the folder.
      writeFileSync(join(scratch, folder, "README.md"), "");
    }
    const listed = git(["status", "--porcelain", "-z", "--untracked-files=all"], { cwd: scratch, env }).split("\0");
    const open = folders.findIndex((folder) => listed.some((e) => e.slice(3).startsWith(`${folder}/`)));
    const rules = ignoreRules(scratch, [...folders, AGENT_WORKTREES.slice(0, -1)], env);
    if (open === -1) return { ignored: true, rule: rules[0], asked };
    return { ignored: false, rule: rules[open].pattern ? rules[open] : rules[rules.length - 1], asked };
  } catch (e) {
    throw new Error(`the scratch repository in ${tmpdir()} failed: ${oneLine(e)}`);
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * What git does with what Claude Code puts in AGENT_WORKTREES. `tracked`: the index holds a worktree's files or a
 * gitlink there, which no ignore line undoes; a plain file directly in the folder (.gitkeep, a README, its own
 * .gitignore) holds no worktree. `listed`: git lists something untracked there, in this checkout. `ignored`: HEAD's
 * lists ignore a worktree of any name (headReading), which is the question: not what this checkout or machine does
 * with today's folders, and not what status says of the file. Otherwise `local`: this machine ignores it, asked of
 * the real repository with made-up names, each as a directory; `negated`: a negation in HEAD's lists decided it;
 * `none`. A git that fails, or a scratch repository that cannot be made, throws.
 * @param {string} cwd the repository's top
 * @returns {{ state: "tracked", paths: string[] } | { state: "listed", paths: string[] } | { state: "none" } | { state: "negated" | "local" | "ignored", source: string, line: number, pattern: string }}
 */
export function worktreesIgnored(cwd) {
  const entries = (/** @type {string} */ out) => out.split("\0").filter(Boolean);
  const name = (/** @type {string} */ entry) => entry.slice(entry.indexOf("\t") + 1);
  const index = entries(git(["ls-files", "-s", "-z", "--", AGENT_WORKTREES], { cwd }));
  const held = index.filter((e) => e.startsWith("160000 ") || name(e).slice(AGENT_WORKTREES.length).includes("/"));
  // A conflict lists a path once for each stage.
  if (held.length) return { state: "tracked", paths: [...new Set(held.map(name))] };
  // A read: status takes no lock to refresh the index. A tracked file changed is no listing, so only `??`.
  const status = git(["status", "--porcelain", "-z", "--untracked-files=all", "--", AGENT_WORKTREES], { cwd, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
  const listed = entries(status).filter((e) => e.startsWith("?? ")).map((e) => e.slice(3));
  if (listed.length) return { state: "listed", paths: listed };
  const { ignored, rule, asked } = headReading(cwd);
  if (ignored) return { state: "ignored", ...rule };
  const here = ignoreRules(cwd, WORKTREES_AS_DIRECTORIES);
  // Of a folder that is not there git cannot say all: an allow list or a pattern for what the folders hold reads as
  // ignored (of 46 patterns, 8). So what HEAD's lists answer in the same words is no rule of this machine's.
  const own = here.find((r, i) => r.pattern !== asked[i].pattern);
  if (own && here.every((r) => r.pattern && !r.pattern.startsWith("!"))) return { state: "local", ...own };
  return rule.pattern.startsWith("!") ? { state: "negated", ...rule } : { state: "none" };
}

/**
 * The worktrees line: a warning for each way a worktree is not ignored. Never a ✗: no reading or gate of
 * Ennyn's depends on it; what reads the agents' code is git status, git add -A and the project's own tools.
 * @param {string} cwd @param {(level: DoctorItem["level"], key: string, vars?: DoctorItem["vars"]) => void} add
 */
function worktreesReport(cwd, add) {
  const path = [AGENT_WORKTREES];
  /** @type {ReturnType<typeof worktreesIgnored>} */
  let found;
  try {
    found = worktreesIgnored(cwd);
  } catch (e) {
    return add("unmeasured", "doctor.worktreesUnmeasured", { path, error: oneLine(e) });
  }
  if (found.state === "tracked" || found.state === "listed") {
    return add("warn", found.state === "tracked" ? "doctor.worktreesTracked" : "doctor.worktreesListed", { path, n: found.paths.length, examples: found.paths.slice(0, 3) });
  }
  if (found.state === "none") return add("warn", "doctor.worktreesNotIgnored", { path });
  const vars = { path, source: [found.source], line: found.line, pattern: [found.pattern] };
  if (found.state === "negated") add("warn", "doctor.worktreesNegated", vars);
  else if (found.state === "local") add("warn", "doctor.worktreesLocal", vars);
  else add("ok", "doctor.worktreesIgnored", vars);
}

/**
 * A path as a line of an ignore file: anchored with a leading /, and `\ * ? [` escaped, as is a trailing space.
 * @param {string} rel the path from the ignore file's base (its folder; the top for .git/info/exclude and a global file)
 */
const ignoreLine = (rel) => `/${rel.replace(/[\\*?[]/g, "\\$&").replace(/ $/, "\\ ")}`;

/**
 * The files Ennyn keeps in the project that git ignores, so `git add` refuses them and no commit holds them: the
 * config, and each file `paths` names but the state dir (in .git/, never committed). Asked of the real repository
 * with check-ignore, every ignore source this clone reads (a tracked path reads as not ignored: git commits its
 * changes). `folder`: the topmost folder above it that a rule ignores; git re-includes no file below an ignored
 * folder, so a negation for the file alone does not help; git names the folder's rule for a file below it, not a
 * later line that names the file (`test/setup.test.mjs` "doctor: each fix it prints"). The fix goes in the file
 * that holds the rule, at its end (after every line there that names the file), as git reads that file: a .gitignore of the work tree reads a pattern from its own
 * folder (`repo`: a file to commit); .git/info/exclude and a global excludes file read from the top and are this
 * clone's or this machine's own. `negation` is the line that brings the file back; `folderLine` the line that
 * replaces the folder's, so it ignores what the folder holds and not the folder. A path outside the top (a config
 * ENNYN_CONFIG names elsewhere) is not asked. A git that fails (128: one path beyond a symbolic link fails the whole
 * call) throws.
 * @param {string} cwd the repository's top @param {any} config @param {NodeJS.ProcessEnv} env doctor's: only ENNYN_CONFIG is read
 * @returns {{ key: string, path: string, rule: IgnoreRule, folder: string | null, repo: boolean, negation: string, folderLine: string | null }[]}
 */
export function ignoredFiles(cwd, config, env) {
  const inTop = (/** @type {string} */ p) => {
    const rel = relative(cwd, resolve(cwd, p)).split(sep).join("/");
    return rel && !rel.startsWith("../") && rel !== ".." && !isAbsolute(rel) ? rel : null;
  };
  const configPath = config.configPath ?? (env.ENNYN_CONFIG ? null : ".ennyn/config.json");
  const asked = [
    ["config", configPath ? inTop(configPath) : null],
    ...Object.entries(config.paths).filter(([k]) => k !== "stateDir").map(([k, v]) => [`paths.${k}`, inTop(String(v))]),
  ].filter((e) => e[1] !== null);
  const paths = /** @type {string[]} */ (asked.map((e) => e[1]));
  const ignored = (/** @type {IgnoreRule} */ r) => r.pattern !== "" && !r.pattern.startsWith("!");
  const rules = ignoreRules(cwd, paths);
  const hit = paths.flatMap((path, i) => (ignored(rules[i]) ? [{ key: String(asked[i][0]), path, rule: rules[i] }] : []));
  if (!hit.length) return [];
  // Each folder above a file, as a directory (the / has git read a pattern for directories), topmost first.
  const above = (/** @type {string} */ path) => path.split("/").slice(0, -1).map((_, i, parts) => `${parts.slice(0, i + 1).join("/")}/`);
  const folders = [...new Set(hit.flatMap((h) => above(h.path)))];
  const folderRules = folders.length ? ignoreRules(cwd, folders) : [];
  return hit.map((h) => {
    const folder = above(h.path).find((f) => ignored(folderRules[folders.indexOf(f)])) ?? null;
    // A .gitignore of the work tree, as check-ignore names it: relative (a global excludes file is named absolute, and
    // may be called .gitignore too). Anything else (.git/info/exclude, a global file) reads from the top.
    const { rule } = h;
    const repo = !isAbsolute(rule.source) && (rule.source === ".gitignore" || rule.source.endsWith("/.gitignore"));
    const base = repo ? rule.source.slice(0, -".gitignore".length) : "";
    const from = (/** @type {string} */ p) => p.slice(base.length);
    return { ...h, folder, repo, negation: `!${ignoreLine(from(h.path))}`, folderLine: folder ? `${ignoreLine(from(folder))}*` : null };
  });
}

/**
 * The ignored-files lines: a warning for each file Ennyn keeps that git ignores. Each one is committed: commit-check and
 * push-check read the config as a commit holds it, and the setup commit and every closing commit the graph, the logs,
 * the ledgers and the handoff, a `git add` that names an ignored one failing whole. Never a ✗: nothing fails today, the
 * next `git add` does.
 * @param {string} cwd @param {any} config @param {NodeJS.ProcessEnv} env
 * @param {(level: DoctorItem["level"], key: string, vars?: DoctorItem["vars"]) => void} add
 */
function ignoredReport(cwd, config, env, add) {
  /** @type {ReturnType<typeof ignoredFiles>} */
  let found;
  try {
    found = ignoredFiles(cwd, config, env);
  } catch (e) {
    return add("unmeasured", "doctor.ignoredUnmeasured", { error: oneLine(e) });
  }
  for (const f of found) {
    const vars = { key: f.key, path: [f.path], source: [f.rule.source], line: f.rule.line, pattern: [f.rule.pattern], folder: [f.folder ?? ""], negation: [f.negation], folderLine: [f.folderLine ?? ""] };
    if (f.folder) add("warn", f.repo ? "doctor.ignoredFolder" : "doctor.ignoredFolderHere", vars);
    else add("warn", f.repo ? "doctor.ignored" : "doctor.ignoredHere", vars);
  }
}

/** The Ennyn root this doctor runs from. */
const OWN_ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");

/**
 * Whether a settings file the session merges turns every hook off (`disableAllHooks`), read as the session would
 * merge it: the user's file, the session's project folder's `.claude/settings.json` and `.claude/settings.local.json`,
 * then the managed files (permissions.mjs scopeFiles), each over the one before; the last file that holds the key as
 * a boolean decides. Measured on Claude Code 2.1.310 in a lab (not by a test: cycle 81, and cycle 82 for the folder and the live change): `true` in the
 * user's or the project's file keeps a plugin's SessionStart hook from running, a `false` in the local file over it
 * lets it run, the string `"true"` turns nothing off; the project files are the folder the session started in
 * (CLAUDE_PROJECT_DIR; one started in a subfolder reads that subfolder's, not the repository top's), never the one a
 * command moved to; a `true` written while the session runs stops its hooks within seconds, and removing it starts
 * them again. A project file is read as it is on disk, through a link too (Claude Code's own read of a link not
 * measured). The managed files are read as the permission rules are (not measured: a system folder). `off`: the file
 * whose `true` decides; `unread`: every file or value not read (parseSettings's `unread`, a read that failed, a
 * value that is no boolean), never read as leaving hooks on. Not read: a `--settings` file, managed settings from
 * MDM, the registry or the server.
 * @param {{ project: string, env: NodeJS.ProcessEnv | Record<string, string | undefined>, managed: string }} where
 * @returns {{ off: string | null, unread: string[] }}
 */
export function hooksSetting({ project, env, managed }) {
  /** @type {string[]} */
  const unread = [];
  const { files: scoped, errors } = scopeFiles({ user: configDir(env), managed });
  unread.push(...errors);
  const [user, ...managedFiles] = scoped;
  const files = [user.path, ...SETTINGS.map((rel) => join(project, rel)), ...managedFiles.map((m) => m.path)];
  /** @type {string | null} */
  let off = null;
  for (const path of files) {
    /** @type {ReturnType<typeof readScope>} */
    let read;
    try {
      read = readScope(path);
    } catch (e) {
      unread.push(`${path}: ${oneLine(e)}`);
      continue;
    }
    if (read === null) continue;
    if ("unread" in read) {
      unread.push(read.unread);
      continue;
    }
    const value = read.json.disableAllHooks;
    if (value === undefined) continue;
    if (typeof value !== "boolean") unread.push(`${path} disableAllHooks`);
    else off = value ? path : null;
  }
  return { off, unread };
}

/**
 * The record the plugin's SessionStart hook left for Claude Code process `pid` and session `session` (hook.mjs
 * recordSession), looked for in the data folder the command names (ENNYN_PLUGIN_DATA) and in every
 * `<config>/plugins/data/ennyn-*` (the `<plugin>-<marketplace>` layout sessionRoot in hook.mjs reads): a `--continue` runs its
 * commands with the env file of the session it continues, written by an earlier process or by none (lab, cycle 82).
 * It is this process's only under this pid space's name and with this process's start: a record an ended process left
 * under a pid a later one got (lab, cycle 83: a resume without the plugin, a container started again) is not. A record
 * of another session is not this one's. `unread`: this process's start or pid space that could not be read, a
 * CLAUDE_PID that names no process this command sees (a pid namespace of its own: Claude Code's sandbox on Linux), a
 * data folder or a record that could not be read, or a record that is none; said only when no record holds. In Claude
 * Code's sandbox (SANDBOX_RUNTIME=1) the line names it.
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env @param {string} pid @param {string} session
 * @param {{ space?: () => string, startOf?: (pid: number) => string | null }} [seams] a test gives a space
 * @returns {{ found: { data: string, session: string, project: string, root: string } | null, unread: string[] }}
 */
export function sessionRecord(env, pid, session, { space = pidSpace, startOf = processStart } = {}) {
  /** @type {string} */
  let at;
  /** @type {string | null} */
  let start;
  try {
    at = space();
    start = startOf(Number(pid));
  } catch (e) {
    return { found: null, unread: [`CLAUDE_PID ${pid}: ${sandboxNote(env)}${oneLine(e)}`] };
  }
  // No such process seen from here: on Linux Claude Code's sandbox runs commands in a pid namespace of their own, where
  // the claude process is not there to see (review lab, cycle 83); never read as gone, so never as off.
  if (start === null) return { found: null, unread: [`CLAUDE_PID ${pid}: ${sandboxNote(env)}no such process seen from this command (a sandbox that gives commands a pid namespace of their own, or a CLAUDE_PID from elsewhere)`] };
  /** @type {string[]} */
  const unread = [];
  /** @type {string[]} */
  const dirs = [];
  const named = env[SESSION_DATA];
  if (named && isAbsolute(named)) dirs.push(named);
  const all = join(configDir(env), "plugins", "data");
  try {
    for (const d of readdirSync(all, { withFileTypes: true })) if (d.isDirectory() && d.name.startsWith("ennyn-")) dirs.push(join(all, d.name));
  } catch (e) {
    if (!gone(e)) unread.push(`${all}: ${oneLine(e)}`);
  }
  for (const data of new Set(dirs)) {
    /** @type {ReturnType<typeof readSession>} */
    let read;
    try {
      read = readSession(data, pid, at);
    } catch (e) {
      unread.push(oneLine(e));
      continue;
    }
    if (read === null) continue;
    if (read.record === null) unread.push(read.path);
    else if (read.record.session === session && read.record.start === start) return { found: { data, session, project: read.record.project, root: read.record.root }, unread: [] };
  }
  return { found: null, unread };
}

/**
 * Said before what a command could not read when it runs in Claude Code's sandbox (SANDBOX_RUNTIME=1 in its commands;
 * measured on macOS, Claude Code 2.1.310 (not by a test: cycle 83): the seatbelt refuses /usr/sbin/sysctl and /bin/ps).
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 */
const sandboxNote = (env) => (env.SANDBOX_RUNTIME === "1" ? "Claude Code's sandbox keeps this command from reading it: " : "");

/**
 * The plugin session a command runs in, for install-hook and doctor's hook-version line: in a Claude Code process
 * that names itself (CLAUDECODE=1 and a CLAUDE_PID of digits), the one its own record names (sessionRecord: the
 * folder the record is in, the version it ran), or none; the variables the env file names are not read there, since
 * a `--continue` gets an earlier process's (lab, cycle 83: a session continued on a newer version named the older one)
 * and a nested claude its parent's. Elsewhere (no CLAUDE_PID), and where its record cannot be judged (sessionRecord's
 * `unread`: a sandbox, a file not read), the variables as hook.mjs sessionOf reads them.
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @param {(pid: string, session: string) => ReturnType<typeof sessionRecord>} [find]
 * @returns {{ data: string, root: string } | null}
 */
export function processSession(env, find = (pid, session) => sessionRecord(env, pid, session)) {
  const pid = claudePid(env.CLAUDE_PID);
  if (env.CLAUDECODE !== "1" || !pid) return sessionOf(env);
  const session = env.CLAUDE_CODE_SESSION_ID;
  if (!session) return null;
  const { found, unread } = find(pid, session);
  // A record that could not be judged (a sandbox, a file not read): the variables, as before the record, not "no session".
  if (found === null) return unread.length ? sessionOf(env) : null;
  return { data: found.data, root: found.root };
}

/**
 * Whether the Claude Code session doctor runs in has Ennyn's hooks, decided here only: null outside a Claude Code
 * session (Claude Code sets CLAUDECODE=1 in every Bash command, a subagent's too). `on` only from the record the
 * plugin's SessionStart hook wrote for the very Claude Code process that runs this command (its CLAUDE_PID) and for
 * this session (CLAUDE_CODE_SESSION_ID), with no settings file of that session turning hooks off (hooksSetting, its
 * project folder the record's). The variables the hook names in the session's env file are not read for it: Claude
 * Code runs the commands of every later process of the session with that file, a nested claude with no plugin
 * inherits them, and a `--continue` gets the file of an earlier process (lab, cycle 82).
 * `off`: no such record (the plugin not loaded, hooks off when the process started, a claude started from another
 * session's commands, a record an ended process left under this pid, or a session forked on resume
 * (`--fork-session`), which runs no SessionStart hook: there it reads off while its hooks run, and the line says so).
 * `disabled`: a settings file sets `disableAllHooks`, read now. `unread`: no CLAUDE_PID or CLAUDE_CODE_SESSION_ID,
 * this process's start or pid space not read, a CLAUDE_PID this command cannot see (Claude Code's sandbox), or a
 * record, data folder or settings file not read.
 * Not seen: a project's own hook (a SessionStart command in its settings) runs code as the user and can write the
 * record as the plugin's does; a `--settings` file or managed settings from MDM that turn hooks off.
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @param {(pid: string, session: string) => ReturnType<typeof sessionRecord>} find
 * @param {(project: string) => ReturnType<typeof hooksSetting>} setting read only when the record holds
 * @returns {null | { state: "on", root: string } | { state: "off", pid: string } | { state: "disabled", path: string } | { state: "unread", why: string[] }}
 */
export function sessionHooks(env, find, setting) {
  if (env.CLAUDECODE !== "1") return null;
  const pid = claudePid(env.CLAUDE_PID);
  const session = env.CLAUDE_CODE_SESSION_ID;
  if (!pid || !session) return { state: "unread", why: [...(pid ? [] : ["CLAUDE_PID"]), ...(session ? [] : ["CLAUDE_CODE_SESSION_ID"])] };
  const { found, unread } = find(pid, session);
  if (found === null) return unread.length ? { state: "unread", why: unread } : { state: "off", pid };
  const { off, unread: notRead } = setting(found.project);
  if (off !== null) return { state: "disabled", path: off };
  if (notRead.length) return { state: "unread", why: notRead };
  return { state: "on", root: found.root };
}

/**
 * The session's hooks, one line; none outside Claude Code.
 * @param {Parameters<typeof sessionHooks>} args
 * @param {(level: DoctorItem["level"], key: string, vars?: DoctorItem["vars"]) => void} add
 */
function sessionHooksReport(args, add) {
  const found = sessionHooks(...args);
  if (found === null) return;
  if (found.state === "on") add("ok", "doctor.sessionHooksOn", { root: [found.root] });
  else if (found.state === "disabled") add("warn", "doctor.sessionHooksDisabled", { path: [found.path] });
  else if (found.state === "unread") add("unmeasured", "doctor.sessionHooksUnread", { list: capped(found.why) });
  else add("warn", "doctor.sessionHooksOff", { pid: found.pid });
}

/**
 * @param {{ cwd: string, env?: NodeJS.ProcessEnv, self?: string, managed?: string }} opts `self`: the Ennyn root doctor runs
 *   from (this file's own; a test gives a plugin version of its making); `managed`: the folder Claude Code's managed
 *   settings are read from (this platform's; a test gives one of its making)
 * @returns {Promise<DoctorResult>}
 */
export async function checkSetup({ cwd, env = process.env, self = OWN_ROOT, managed }) {
  /** @type {DoctorItem[]} */
  const items = [];
  /** @param {DoctorItem["level"]} level @param {string} key @param {DoctorItem["vars"]} [vars] */
  const add = (level, key, vars = {}) => items.push({ level, key, vars });
  const done = (/** @type {string} */ language) => ({ ok: !items.some((i) => i.level === "fail"), items, language });

  // A git older than the suite runs on gives numbers nobody checked, with no error to say so.
  const installed = gitVersion({ cwd });
  const floor = /** @type {number[]} */ (parseVersion(GIT_FLOOR));
  if (!installed.version) add("warn", "doctor.gitVersionUnknown", { text: installed.text.split("\n")[0].slice(0, 80), floor: GIT_FLOOR });
  else if (!versionAtLeast(installed.version, floor)) add("fail", "doctor.gitOld", { version: installed.version.join("."), floor: GIT_FLOOR });
  else add("ok", "doctor.gitOk", { version: installed.version.join(".") });

  /** @type {any} */
  let config;
  try {
    config = loadConfig({ cwd, env });
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    add("fail", "doctor.configBad", { problems: e.problems.join("; ") });
    return done("en");
  }
  if (config.configPath) add("ok", "doctor.configOk", { path: [config.configPath] });
  else add("warn", "doctor.configDefault", { path: [env.ENNYN_CONFIG || ".ennyn/config.json"] });
  // core.bare true with a work tree: in the main checkout git reads no work tree, so nothing after this can be read.
  try {
    const bare = bareWorkTree(cwd);
    if (bare !== null) add("fail", "doctor.coreBare", {});
    if (bare === "checkout") return done(config.language);
    for (const path of bareSubmodules(cwd)) add("fail", "doctor.coreBareSubmodule", { path });
  } catch (e) {
    add("unmeasured", "doctor.coreBareUnmeasured", { error: oneLine(e) });
  }

  // One look for this process's record: the hooks line and the hook-version line read it.
  /** @type {Map<string, ReturnType<typeof sessionRecord>>} */
  const looked = new Map();
  /** @param {string} pid @param {string} session */
  const find = (pid, session) => {
    const key = `${pid} ${session}`;
    if (!looked.has(key)) looked.set(key, sessionRecord(env, pid, session));
    return /** @type {ReturnType<typeof sessionRecord>} */ (looked.get(key));
  };
  sessionHooksReport([env, find, (project) => hooksSetting({ project, env, managed: managed ?? managedDir() })], add);

  // Claude Code keeps a hook's added context to 10,000 characters: a larger budget is held to that.
  if (config.sideCopy.maxInjectBytes > 10000) add("warn", "doctor.injectAboveCap", { n: config.sideCopy.maxInjectBytes });

  /** @type {Record<string, RegExp>} */
  const compiled = {};
  const patterns = [
    ...REGEX_KEYS.map((k) => [`metrics.${k}`, config.metrics[k]]),
    ...config.commitMsg.skipSubjects.map((/** @type {string} */ p, /** @type {number} */ i) => [`commitMsg.skipSubjects[${i}]`, p]),
  ];
  for (const [key, pattern] of patterns) {
    try {
      compiled[key] = new RegExp(pattern);
    } catch (e) {
      add("fail", "doctor.regexBad", { key, error: /** @type {Error} */ (e).message });
    }
  }

  let graph;
  try {
    graph = await loadGraph({ cwd, config });
  } catch (e) {
    if (!(e instanceof GraphError)) throw e;
    add("fail", "doctor.graphBad", { error: e.message });
  }
  if (graph) {
    add("ok", "doctor.graphOk", { open: graph.open.length, done: graph.done.length, declined: (graph.declined ?? []).length, path: [config.paths.graph] });
    const f = config.graph.fields;
    // The same list the mechanization command refuses a graph by.
    for (const p of graphProblems(graph, config)) add(p.level, p.key, p.vars);
    const core = readyNodes(graph, config).filter((n) => n[f.mechanization] !== true).length;
    const mech = readyMechanization(graph, config).length;
    if (core + mech === 0) add("warn", "doctor.readyNone");
    else add("ok", "doctor.ready", { core, mech });
    // A held node waits on the user's answer: named, so the count is not read as all there is.
    const held = heldNodes(graph, config);
    if (held.length) add("warn", "doctor.held", { n: held.length, list: held.map((h) => String(h.node[f.id])) });
    // A near spelling holds too (the folded reading): named, so it is written as the marker.
    const near = held.filter((h) => h.near).map((h) => String(h.node[f.id]));
    if (near.length) add("warn", "doctor.heldNear", { n: near.length, list: near });
  }
  // The cycle reads the handoff, and writes it at its end: a link a commit holds would lead that read and that
  // write anywhere. Looked at as the graph is read; none there yet is fine.
  try {
    readRegular(cwd, resolve(cwd, config.paths.handoff));
  } catch (e) {
    add("fail", "doctor.handoffBad", { error: /** @type {Error} */ (e).message });
  }
  fastTestReport(cwd, config, add);

  // One line on the class registry; none there yet is fine. A file refused or unreadable fails: nothing can read it.
  try {
    const reg = loadClasses({ cwd, config });
    const line = registryLine(reg, checkProofs(reg, { cwd }));
    add(line.level, line.key, line.vars);
  } catch (e) {
    add("fail", "classes.unread", { error: oneLine(e) });
  }

  // One line on the findings ledger; none there yet is fine. A row refused fails: its cycle's counts read `?`.
  try {
    const line = ledgerLine(loadLedger({ cwd, config }));
    add(line.level, line.key, line.vars);
  } catch (e) {
    add("fail", "findings.unread", { error: oneLine(e) });
  }

  const cm = config.commitMsg;
  const commitLanguage = cm.language ?? config.language;
  if (cm.types.length) add("ok", "doctor.commitStyle", { language: commitLanguage, types: cm.types.join(", "), type: cm.fixType });
  else add("ok", "doctor.commitStyleFree", { language: commitLanguage });
  add("ok", "doctor.afterCycle", { mode: config.context.afterCycle });

  // The rules only the commit-msg hook checks: set, with no hook to check them, they are rules on paper again.
  const repo = repoPath("--git-dir", { cwd }) !== null;
  const forbidden = config.review.forbidden;
  const onPaper = [
    ...(cm.types.length ? ["commitMsg.types"] : []),
    ...(cm.style === "terse" ? ["commitMsg.style"] : []),
    ...(forbidden.length ? ["review.forbidden"] : []),
    ...(config.review.impactRequiredGlobs.length ? ["review.impactRequiredGlobs"] : []),
    ...(config.review.cochange.length ? ["review.cochange"] : []),
    // On by default: off only when except names every path.
    ...(secretsOff(config.security.secrets.except) ? [] : ["security.secrets"]),
  ];
  if (onPaper.length && repo) {
    /** @type {ReturnType<typeof hookStatus> | null} */
    let hook = null;
    /** @type {ReturnType<typeof idleReason>} */
    let idle = null;
    /** @type {string | null} */
    let replaced = null;
    /** @type {ReturnType<typeof versionNote>} */
    let version = null;
    let selfReplaced = false;
    /** @type {ReturnType<typeof processSession>} */
    let own = null;
    try {
      hook = hookStatus(cwd, env);
      if (hook.state === "ennyn" || hook.state === "wired") idle = idleReason(hook);
      if (hook.state === "ennyn" && idle === null) replaced = replacedRoot(hook);
      // Run from a version Claude Code has replaced (an old session): its view of "this session's version" is stale.
      selfReplaced = present(join(self, ORPHANED));
      if (hook.state === "ennyn" && idle === null && replaced === null && !selfReplaced) version = versionNote(hook, (own = processSession(env, find)));
    } catch (e) {
      // One check that cannot be made is said on its own line; the rest of the report stands.
      hook = null;
      add("unmeasured", "doctor.hookUnmeasured", { error: oneLine(e) });
    }
    if (!hook) {
      // said above
    } else if (hook.state === "ennyn" || hook.state === "wired") {
      // A hook git skips (husky's stub not generated yet, not executable) or one whose CLI moved checks nothing.
      if (idle === "absent") add("warn", "doctor.hookAbsent", { path: [hook.path] });
      else if (idle === "mode") add("warn", "doctor.hookNotRun", { path: [hook.path] });
      // A project's own hook that names the check: only what install-hook printed counts, exact and first.
      else if (idle === "unread") add("warn", "doctor.hookUnread", { path: [String(hook.unread)] });
      // Printed, behind a stub the index holds.
      else if (idle === "late") add("warn", "doctor.hookLate", { path: [String(hook.late)] });
      // The block, exact and first: what it finds decides what each commit gets, in its own order.
      else if (hook.block !== null && idle === "noNode") add("warn", "doctor.hookBlockNoNode", { path: [hook.block] });
      else if (hook.block !== null && idle === "noData") add("warn", "doctor.hookBlockNoData", { path: [hook.block] });
      else if (hook.block !== null && idle === "unrecorded") add("warn", "doctor.hookBlockUnrecorded", { path: [hook.block], data: [String(hook.data)] });
      // The version its record names was deleted by Claude Code after an uninstall that kept the data: every commit passes.
      else if (hook.block !== null && idle === "removed") add("warn", "hook.keepDataDoctorBlock", { path: [hook.block], data: [String(hook.data)], root: [String(hook.recorded)] });
      else if (hook.block !== null && idle !== null) add("warn", "doctor.hookBlockStale", { path: [hook.block], data: [String(hook.data)] });
      // A CLI in npm's npx cache, there or already cleaned: the remedy is a stable install, not install-hook through npx again.
      else if ((idle === null || idle === "cli") && npxHook(hook)) add("warn", "doctor.hookNpxCache", { path: [hook.path], cli: [String(hook.cli)] });
      else if (idle === "cli") add("warn", "doctor.hookCliGone", { path: [hook.path], cli: [String(hook.cli)] });
      // Installed from the plugin: uninstalled (every commit passes) or the version its link names deleted (every commit is refused).
      else if (idle === "unrecorded") add("warn", "doctor.hookPluginUnrecorded", { path: [hook.path], data: [String(hook.data)] });
      else if (idle === "removed") add("warn", "hook.keepDataDoctor", { path: [hook.path], data: [String(hook.data)], root: [String(hook.recorded)] });
      else if (idle === "stale") add("warn", "doctor.hookPluginStale", { path: [hook.path], data: [String(hook.data)], root: [String(hook.recorded)] });
      else if (idle === "foreign") add("warn", "doctor.hookRecordForeign", { path: [hook.path], record: [join(String(hook.data), PLUGIN_RECORD)] });
      // No record, and the hook checks with the plugin session's version: in this session only.
      else if (hook.fromSession) add("warn", "doctor.hookPluginSession", { path: [hook.block ?? hook.path], data: [String(hook.data)] });
      else if (replaced !== null) add("warn", "doctor.hookReplaced", { path: [hook.path], root: [replaced] });
      else if (selfReplaced && hook.state === "ennyn") add("warn", "doctor.hookSelfReplaced", { path: [hook.path], own: [self] });
      else if (version === "pinned") add("warn", "doctor.hookPinned", { path: [hook.path], cli: [String(hook.cli)] });
      else if (version === "other") add("warn", "doctor.hookOtherVersion", { path: [hook.path], root: [String(hook.recorded)], own: [String(own?.root)] });
      else add("ok", "doctor.hookOk", { path: [hook.path] });
    } else if (hook.hooksPath) add("warn", "doctor.hookPath", { dir: [hook.hooksPath] });
    else if (hook.state === "other") add("warn", "doctor.hookOther", { path: [hook.path] });
    else add("warn", "doctor.hookMissing", { rules: onPaper });
  }
  // git's hook environment: a hook that runs the configured tests hands them GIT_INDEX_FILE or GIT_DIR, and a test's
  // git command in a temporary repository acts on this one (`git init --bare` there sets core.bare, said above).
  if (repo) {
    try {
      for (const h of testHooks(cwd, [config.commands.fastTest, config.commands.wholeTest])) add("warn", "doctor.testHookEnv", { path: [h.path], command: h.command });
    } catch (e) {
      add("unmeasured", "doctor.testHookEnvUnmeasured", { error: oneLine(e) });
    }
  }

  // Text loaded in every session only shrinks: growth since the last recorded budget is a warning.
  if (repo) {
    // The file list the budget, cochange and forbidden checks read: one git cannot give (it failed, or its
    // output passed git()'s buffer) is said once, and those checks are skipped.
    /** @type {string[] | null} */
    let files = null;
    try {
      files = git(["-c", "core.quotePath=false", "ls-files", "-z"], { cwd }).split("\0").filter(Boolean);
    } catch (e) {
      add("unmeasured", "doctor.filesUnmeasured", { error: oneLine(e) });
    }
    // The cycle asks the user before any push unless push.mode says after-closing; an ask rule is the harness's backstop.
    // closingPush only: the rest of the verdict (the commits rule, the record, what the push sends, a clean tree) is
    // the moment's, read at the push; the after-closing line says so. The commits rule's setup is cloneGaps' below.
    const push = closingPush(cwd, env);
    if (push.error !== undefined) add("unmeasured", "doctor.pushModeUnread", { error: push.error });
    else if (push.head !== push.work) add("warn", "doctor.pushModeSplit", { head: push.head, work: push.work });
    add("ok", push.mode === "after-closing" ? "doctor.pushModeAfter" : "doctor.pushModeAsk", {});
    if (push.mode === "after-closing" && !push.ok) add("warn", "doctor.pushModeHeld", { why: { shown: push.said.map((l) => tShown(l.key, l.vars, config.language)).join(" ") } });
    if (push.mode === "after-closing" && push.ok && push.branch) sandboxPushReport(cwd, env, push.branch, add);
    // commits.*: push-check refuses what this clone's settings would make (checks/commit-identity.mjs); unset, no line.
    const rule = commitRule(config);
    if (rule) {
      try {
        const gaps = cloneGaps(cwd, rule);
        if (gaps.length) add("warn", "doctor.cloneGaps", { settings: gaps });
        else add("ok", rule.signed ? "doctor.cloneSigningOk" : "doctor.cloneAddressOk", {});
      } catch (e) {
        add("unmeasured", "doctor.cloneUnmeasured", { error: oneLine(e) });
      }
    }
    // security.privateText.listExpected: the project keeps a list of private words; a clone with none checks no word.
    // Off, no line: the list is read only when the project says it expects one.
    // A digest with no length is read in short runs only, and has every word hashed: adding the word again gives it one.
    if (config.security.privateText.listExpected) {
      try {
        const literals = readLiterals(cwd, config);
        if (listMissing(config, literals)) add("warn", "doctor.privateListMissing", { clone: [cwd], path: [listShown(config)] });
        else if (literals?.unsized) add("warn", "doctor.privateListUnsized", { n: literals.unsized, path: [listShown(config)] });
        else add("ok", "doctor.privateListOk", {});
      } catch (e) {
        add("fail", "doctor.privateListUnread", { error: oneLine(e) });
      }
    }
    askReport(cwd, files, add, { configured: Boolean(config.configPath), pushMode: push.mode, env, ...(managed === undefined ? {} : { managed }) });
    worktreesReport(cwd, add);
    ignoredReport(cwd, config, env, add);
    secretReport(cwd, env, add);
    /** @type {ReturnType<typeof instructionBudget> | null} */
    let b = null;
    try {
      if (files) b = instructionBudget(cwd, files);
    } catch (e) {
      add("unmeasured", "doctor.budgetUnmeasured", { error: oneLine(e) });
    }
    const kb = (/** @type {number} */ n) => `${(n / 1024).toFixed(1)} KB`;
    /** @type {ReturnType<typeof readBudgets> | null} */
    let log = null;
    try {
      log = readBudgets(resolve(cwd, config.paths.metricsLog), cwd);
    } catch (e) {
      // A log that is there but cannot be read is no empty log: growth since its last record is unmeasured.
      add("unmeasured", "doctor.budgetLogUnmeasured", { error: oneLine(e) });
    }
    const last = log?.records.at(-1);
    if (!b) {
      // said above
    } else if (last && b.always > last.always) add("warn", "doctor.budgetGrew", { now: kb(b.always), before: kb(last.always), bytes: b.always - last.always, commit: last.commit.slice(0, 10) || "—" });
    else add("ok", "doctor.budget", { always: kb(b.always), repeated: b.repeatedLines });
    if (log?.skipped) add("warn", "doctor.budgetLogBroken", { n: log.skipped, path: [config.paths.metricsLog] });
    if (log?.unusable) add("warn", "doctor.budgetLogUnusable", { n: log.unusable, path: [config.paths.metricsLog] });
    // A glob that names no file: in `paths` the rule never warns, in `docs` it warns on every change. A rule whose
    // documents are all the files its paths name can never warn. No file list: nothing to judge by.
    if (files?.length) {
      const tracked = files;
      config.review.cochange.forEach((/** @type {{ paths: string[], docs: string[] }} */ rule, /** @type {number} */ i) => {
        const unmatched = [...rule.paths, ...rule.docs].filter((g) => !tracked.some((f) => matchAny(f, [g])));
        if (unmatched.length) add("warn", "doctor.cochangeUnmatched", { rule: i + 1, globs: unmatched });
        else if (!tracked.some((f) => matchAny(f, rule.paths) && !matchAny(f, rule.docs))) add("warn", "doctor.cochangeSilent", { rule: i + 1 });
      });
      // An impact glob that names no file never asks for the line. One written from a directory holding glob
      // syntax (init-scan proposed `app/[locale]/auth/**` so before it escaped it) reads as a class: when the
      // glob read as a path names files, that literal glob is named with it.
      for (const g of config.review.impactRequiredGlobs) {
        if (tracked.some((f) => matchAny(f, [g]))) continue;
        const below = g.endsWith("/**");
        const meant = below ? `${literalGlob(g.slice(0, -3))}/**` : literalGlob(g);
        if (meant !== g && tracked.some((f) => matchAny(f, [meant]))) add("warn", "doctor.impactLiteral", { glob: [g], meant: [meant] });
        else add("warn", "doctor.impactUnmatched", { glob: [g] });
      }
      // What each rule covers holds today: new lines fail the commit, these stay until the file is touched.
      const configRel = config.configPath ? relative(cwd, config.configPath).split(sep).join("/") : null;
      /** @type {Map<string, { path: string, n: number }[]> | null} */
      let all = null;
      /** @type {unknown} */
      let failed = null;
      try {
        if (forbidden.length) all = indexMatches(cwd, forbidden.map((/** @type {{ text: string }} */ r) => r.text));
      } catch (e) {
        failed = e;
      }
      forbidden.forEach((/** @type {{ text: string, paths: string[], except?: string[] }} */ rule, /** @type {number} */ i) => {
        const unmatched = [...rule.paths, ...(rule.except ?? [])].filter((g) => !tracked.some((f) => matchAny(f, [g])));
        if (unmatched.length) add("warn", "doctor.forbiddenUnmatched", { rule: i + 1, globs: unmatched });
        if (!all) return add("unmeasured", "doctor.forbiddenUnmeasured", { rule: i + 1, text: rule.text, error: oneLine(failed) });
        const held = (all.get(rule.text) ?? []).filter((h) => h.path !== configRel && matchAny(h.path, rule.paths) && !matchAny(h.path, rule.except ?? []));
        const lines = held.reduce((a, h) => a + h.n, 0);
        if (lines) add("warn", "doctor.forbiddenHeld", { rule: i + 1, text: rule.text, lines, files: held.length, examples: held.slice(0, 3).map((h) => h.path) });
        else add("ok", "doctor.forbiddenClean", { rule: i + 1, text: rule.text });
      });
      ciReport(cwd, tracked, config, add);
    }
  }

  // Same denominator as the rework rate: recent commits touching a production path.
  const fixRe = compiled["metrics.fixSubject"];
  // With declared types, a repair is written as the commit gate admits it; a label that misses a form hides those repairs.
  if (fixRe && cm.types.length) {
    const missed = (/** @type {string[]} */ forms) => forms.filter((f) => !fixRe.test(`${cm.fixType}${f}: x`)).map((f) => `${cm.fixType}${f}: …`);
    const [plain, breaking] = [missed(["", "(x)"]), missed(["!", "(x)!"])];
    if (plain.length) add("warn", "doctor.fixTypeUnseen", { pattern: config.metrics.fixSubject, forms: plain });
    else if (breaking.length) add("warn", "doctor.fixBangUnseen", { pattern: config.metrics.fixSubject, forms: breaking });
  }
  const exclude = compiled["metrics.excludeRe"];
  const test = compiled["metrics.testRe"];
  if (fixRe && exclude && test && !repo) add("unmeasured", "doctor.fixNoRepo");
  else if (fixRe && exclude && test) {
    /** @type {string[]} */
    let subjects;
    try {
      subjects = productionSubjects(recentCommits(cwd), { exclude, test });
    } catch (e) {
      add("unmeasured", "doctor.fixUnmeasured", { error: oneLine(e) });
      return done(config.language);
    }
    const matches = subjects.filter((s) => fixRe.test(s)).length;
    const vars = { pattern: config.metrics.fixSubject, matches, commits: subjects.length };
    // Too few commits to judge is no verdict.
    if (subjects.length < MIN_HISTORY) add("unmeasured", "doctor.fixTooFew", vars);
    else if (matches === 0) add("warn", "doctor.fixNone", vars);
    else if (matches * 2 > subjects.length) add("warn", "doctor.fixMajority", vars);
    else add("ok", "doctor.fixOk", vars);
  }
  return done(config.language);
}
