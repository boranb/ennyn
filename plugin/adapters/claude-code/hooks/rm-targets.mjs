#!/usr/bin/env node
/**
 * Claude Code PreToolUse hook (matcher `Bash|Monitor|PowerShell`, beside the push and kill hooks): refuses an `rm -r`
 * or `-f` whose path the command does not spell out (a variable whose value is not the command's own or that starts
 * the path, a command substitution, a glob, a tilde prefix only the shell settles, paths from a pipe) and a `find`
 * that deletes under a starting point built at run time, a relative path after a `cd` to a folder a variable settles,
 * and a shell fed text the command does not spell out, in every permission mode, naming the reason and, when the
 * same command set the variable to a literal, the path to write instead. ../rm-targets.mjs is the reader and has the
 * shape and the limits.
 *
 * Why a hook: Claude Code's own check stops such a removal to ask the user, and an unattended run waits on that
 * question; in cycle 69 a brief's rule against it was broken three times. This hook's refusal comes first and says
 * what to write, so the agent rewrites the call. Its model is habit, not intent (SECURITY.md): a script the agent
 * writes and then runs gets past it, and test/reference/pretooluse.json records that a hook that crashes or times out
 * lets the call run.
 *
 * The kill hook's order and paths: no config at its place (../config-place.mjs), the hook ends, printing and writing
 * nothing; then the reader, on the command's text. It asks git nothing, does not load the project, reads text, runs
 * none of it, and makes no network call. Exit 0 on every path, the refusal included: the printed deny stops the call.
 * Input it cannot read leaves the call and says so (systemMessage), to the person, not the model; a Monitor on a
 * socket holds no command and passes.
 */

import { hookProjectDir, mayHold } from "../config-place.mjs";
import { rmTarget } from "../rm-targets.mjs";

/** @returns {Promise<string>} */
async function readStdin() {
  let data = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

/** The refusal when its catalog cannot be read: a broken file of the plugin must not turn a refusal into a pass. */
const PLAIN_REFUSAL = "ennyn: this removal is refused: its path is built when the command runs. Write the literal path instead.";

/** @param {string} key @param {Record<string, string>} [vars] */
async function text(key, vars) {
  const { t } = await import("../../../core/i18n.mjs");
  return t(key, vars, "en");
}

async function main() {
  const raw = await readStdin();
  /** @type {any} */
  let input = null;
  try {
    input = JSON.parse(raw);
  } catch {
    // Said below, in a project with a config.
  }
  const projectDir = hookProjectDir(input);
  let possible = true;
  try {
    possible = [".ennyn/config.json", process.env.ENNYN_CONFIG].some((place) => place && mayHold(projectDir, place, true));
  } catch {
    // A place that cannot be looked at may hold one.
  }
  if (!possible) return;
  const command = input?.tool_input?.command;
  if (input?.tool_name === "Monitor" && input?.tool_input?.ws !== undefined && command === undefined) return;
  /** @type {import("../rm-targets.mjs").Refusal | null} */
  let refused = null;
  let read = typeof command === "string";
  if (read) {
    try {
      refused = rmTarget(command);
    } catch {
      read = false;
    }
  }
  if (read && refused === null) return;
  if (!read) {
    process.stdout.write(JSON.stringify({ systemMessage: await text("rmTargets.hookUnread") }));
    return;
  }
  const r = /** @type {import("../rm-targets.mjs").Refusal} */ (refused);
  // Cut: what the refusal names may be long. t escapes what a line cannot hold.
  const reason = await (async () => {
    const path = r.path ? await text("rmTargets.path", { path: r.path.slice(0, 200) }) : "";
    return text(`rmTargets.${r.why}`, { word: (r.word ?? "").slice(0, 120), path, command: r.part.slice(0, 200), beside: (r.beside ?? "").slice(0, 120) });
  })().catch(() => PLAIN_REFUSAL);
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }));
}

// Claude Code stopped reading: end without a stack trace, as a process ended by SIGPIPE.
process.stdout.on("error", (e) => {
  if (/** @type {NodeJS.ErrnoException} */ (e).code === "EPIPE") process.exit(141);
  throw e;
});

main().then(
  () => {
    process.exitCode = 0;
  },
  () => {
    process.exitCode = 0;
  },
);
