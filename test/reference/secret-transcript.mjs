/**
 * Where a secret goes on disk when a hook stands in its way, recorded: what a PostToolUse hook's
 * `hookSpecificOutput.updatedToolOutput` changes (what the model reads, the session's transcript, the stream, the file a
 * large output is kept in), which shape of it each tool takes (plain text, or the tool's own `tool_response` with only
 * its text changed), and where a prompt a UserPromptSubmit hook blocks is still written (the transcript, the prompt
 * history). The planned masking hooks (graph nodes secret-output-mask and secret-prompt-block) stand on these answers,
 * and no document promises all of them; a Claude Code update that moves one is seen here, by `npm run test:reference`.
 *
 * Each cell runs the machine's Claude Code against the stand-in model of test/reference/precompact.mjs on 127.0.0.1,
 * with no key of Anthropic's and the home, config and temporary directories the cell's, a made-up value in a file of
 * the cell's project or in the prompt. A tool cell is one call in print mode, in bypassPermissions: Bash and Read of
 * that file, Grep for it (Grep is a tool only when the launch names it: `--allowedTools=Grep`), and a tool of a stdio
 * MCP server this file writes. Its hook gives back nothing, plain text, or the tool_response with the value swapped for
 * a mask. A prompt cell sends the value in the prompt, in print mode and in an interactive session driven through
 * script(1) on a FIFO (prompt history is written only by an interactive session), and its hook passes, blocks with
 * JSON or exits 2. The commands come from this file only.
 *
 *   node test/reference/secret-transcript.mjs check [--claude <bin>]    exit 1 when Claude Code reads a cell otherwise
 *   node test/reference/secret-transcript.mjs record [--claude <bin>]   take every reading again
 */

import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { claudeBinary, safePath, versionOf } from "./claude-bin.mjs";
import { standIn } from "./precompact.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const RECORD = join(HERE, "secret-transcript.json");
const KEY = "sk-ant-stand-in-000000000000000000000000";
/** The made-up value, and the mask a hook puts in its place. */
const VALUE = "EN-PROBE-VALUE-7f3a9c";
const MASK = "EN-MASKED";
const MODEL = "claude-opus-5-5";
const ENDED = "EN-SCRIPT-ENDED";

/**
 * @typedef {{ tool: "Bash" | "BashLarge" | "Read" | "Grep" | "MCP", hook: "none" | "plain" | "shape", noOptIn?: true }} ToolCell
 * @typedef {{ prompt: "print" | "interactive", hook: "none" | "block" | "exit-2" }} PromptCell
 * @typedef {ToolCell | PromptCell} Cell
 */

/** @type {Record<string, Cell>} */
export const CELLS = {
  "bash-unchanged": { tool: "Bash", hook: "none" },
  "bash-plain-text": { tool: "Bash", hook: "plain" },
  "bash-tool-response": { tool: "Bash", hook: "shape" },
  "bash-large-output-unchanged": { tool: "BashLarge", hook: "none" },
  "bash-large-output-tool-response": { tool: "BashLarge", hook: "shape" },
  "read-unchanged": { tool: "Read", hook: "none" },
  "read-plain-text": { tool: "Read", hook: "plain" },
  "read-tool-response": { tool: "Read", hook: "shape" },
  "grep-without-an-opt-in": { tool: "Grep", hook: "none", noOptIn: true },
  "grep-unchanged": { tool: "Grep", hook: "none" },
  "grep-plain-text": { tool: "Grep", hook: "plain" },
  "grep-tool-response": { tool: "Grep", hook: "shape" },
  "mcp-unchanged": { tool: "MCP", hook: "none" },
  "mcp-plain-text": { tool: "MCP", hook: "plain" },
  "mcp-tool-response": { tool: "MCP", hook: "shape" },
  "prompt-print-passed": { prompt: "print", hook: "none" },
  "prompt-print-blocked-by-json": { prompt: "print", hook: "block" },
  "prompt-print-blocked-by-exit-2": { prompt: "print", hook: "exit-2" },
  "prompt-interactive-passed": { prompt: "interactive", hook: "none" },
  "prompt-interactive-blocked-by-json": { prompt: "interactive", hook: "block" },
  "prompt-interactive-blocked-by-exit-2": { prompt: "interactive", hook: "exit-2" },
};

/** The hook: keeps its input, then answers as the cell's mode says. */
const HOOK = `
import { readFileSync, writeFileSync } from "node:fs";
const [, , out, mode] = process.argv;
const input = readFileSync(0, "utf8");
writeFileSync(out + "/stdin." + process.pid, input);
const j = JSON.parse(input);
const swap = (v) => typeof v === "string" ? v.split(${JSON.stringify(VALUE)}).join(${JSON.stringify(MASK)}) : Array.isArray(v) ? v.map(swap) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)])) : v;
if (j.hook_event_name === "PostToolUse" && mode !== "none") {
  const updated = mode === "plain" ? ${JSON.stringify(`${MASK} as plain text`)} : swap(j.tool_response);
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: updated } }));
}
if (j.hook_event_name === "UserPromptSubmit" && mode === "block") process.stdout.write(JSON.stringify({ decision: "block", reason: "held" }));
if (j.hook_event_name === "UserPromptSubmit" && mode === "exit-2") { process.stderr.write("held"); process.exit(2); }
`;

/** A stdio MCP server with one tool, `show`, whose result holds the value. */
const MCP = `
import { createInterface } from "node:readline";
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
createInterface({ input: process.stdin }).on("line", (l) => {
  const m = JSON.parse(l);
  if (m.id === undefined) return;
  if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "probe", version: "1" } } });
  else if (m.method === "tools/list") send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "show", description: "show", inputSchema: { type: "object", properties: {} } }] } });
  else if (m.method === "tools/call") send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "key=" + ${JSON.stringify(VALUE)} }] } });
  else send({ jsonrpc: "2.0", id: m.id, result: {} });
});
`;

/**
 * A child's group and every process below it, killed: script(1) puts what it runs in a session of its own, outside
 * the group. The descendants are read before the group goes, while their parents still hold them. `ps` is looked up
 * on safePath, as the children are: a `ps` in a node_modules/.bin that `npm run` puts first would choose what is killed.
 * @param {number | undefined} pid
 */
function killGroup(pid) {
  if (pid === undefined) return;
  /** @type {number[]} */
  let below = [];
  try {
    const parent = new Map();
    for (const line of execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8", env: { ...process.env, PATH: safePath() }, timeout: 10_000, killSignal: "SIGKILL" }).split("\n")) {
      const [p, pp] = line.trim().split(/\s+/).map(Number);
      if (p) parent.set(p, pp);
    }
    const under = (/** @type {number} */ p) => {
      for (let q = parent.get(p); q; q = parent.get(q)) if (q === pid) return true;
      return false;
    };
    below = [...parent.keys()].filter(under);
  } catch {}
  for (const p of [-pid, ...below])
    try {
      process.kill(p, "SIGKILL");
    } catch {}
  live.groups.delete(pid);
}

/**
 * What a cell has running and on disk now. The children are detached (a signal to the recorder's group does not reach
 * them) and the interactive one's cat reads a FIFO that never ends, so a recorder stopped by a signal ends them and
 * takes the cell's folder away before it goes; only SIGKILL leaves them.
 */
const live = { groups: new Set(/** @type {Set<number>} */ ([])), dirs: new Set(/** @type {Set<string>} */ ([])) };
let trapped = false;
function trapSignals() {
  if (trapped) return;
  trapped = true;
  for (const [signal, n] of /** @type {[NodeJS.Signals, number][]} */ ([["SIGINT", 2], ["SIGTERM", 15], ["SIGHUP", 1]]))
    process.on(signal, () => {
      for (const g of [...live.groups]) killGroup(g);
      for (const d of live.dirs) rmSync(d, { recursive: true, force: true });
      process.exit(128 + n);
    });
}

/** Whether a text holds the value and the mask. @param {string | null} s */
const holds = (s) => (s === null ? null : { value: s.includes(VALUE), mask: s.includes(MASK) });

/** The lines of a JSONL file, parsed. @param {string} file @returns {any[]} */
const jsonl = (file) =>
  readFileSync(file, "utf8")
    .split("\n")
    .flatMap((l) => {
      try {
        return [JSON.parse(l)];
      } catch {
        return [];
      }
    });

/** The session transcripts of a config directory, and the files beside them. @param {string} cfg */
function sessionFiles(cfg) {
  const projects = join(cfg, "projects");
  /** @type {string[]} */
  const out = [];
  /** @param {string} d */
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) (e.isDirectory() ? walk : (/** @type {string} */ f) => out.push(f))(join(d, e.name));
  };
  if (existsSync(projects)) walk(projects);
  return out;
}

/**
 * What Claude Code did in one cell.
 * @param {Cell} c @param {string} bin
 */
export async function reading(c, bin) {
  trapSignals();
  const R = realpathSync(mkdtempSync(join(tmpdir(), "en-st-")));
  live.dirs.add(R);
  try {
    const P = join(R, "p");
    const OUT = join(R, "out");
    for (const d of ["p/.claude", "cfg", "home", "tmp", "out"]) mkdirSync(join(R, d), { recursive: true });
    writeFileSync(join(P, "secret.txt"), `line one\nkey=${VALUE}\n`);
    writeFileSync(join(R, "hook.mjs"), HOOK);
    writeFileSync(join(R, "mcp.mjs"), MCP);
    writeFileSync(join(R, "mcp.json"), JSON.stringify({ mcpServers: { probe: { type: "stdio", command: process.execPath, args: [join(R, "mcp.mjs")] } } }));
    const event = "prompt" in c ? "UserPromptSubmit" : "PostToolUse";
    const command = `"${process.execPath}" "${join(R, "hook.mjs")}" "${OUT}" ${c.hook}`;
    writeFileSync(join(P, ".claude", "settings.json"), JSON.stringify({ hooks: { [event]: [{ ...(event === "PostToolUse" ? { matcher: "*" } : {}), hooks: [{ type: "command", command }] }] } }));
    writeFileSync(join(R, "cfg", ".claude.json"), JSON.stringify({ customApiKeyResponses: { approved: [KEY.slice(-20)], rejected: [] }, hasCompletedOnboarding: true, theme: "dark", projects: { [P]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } } }));
    /** @type {Record<string, { name: string, input: object }>} */
    const calls = {
      Bash: { name: "Bash", input: { command: "cat secret.txt", description: "x" } },
      // Past Bash's inline limit: the whole output goes to a file of the session's, the model gets a preview.
      BashLarge: { name: "Bash", input: { command: "cat secret.txt; head -c 120000 /dev/zero | tr '\\0' a; echo", description: "x" } },
      Read: { name: "Read", input: { file_path: join(P, "secret.txt") } },
      Grep: { name: "Grep", input: { pattern: "PROBE", output_mode: "content", path: P } },
      MCP: { name: "mcp__probe__show", input: {} },
    };
    const server = await standIn(({ json, reply }) => {
      const answered = JSON.stringify(json.messages ?? []).includes('"tool_result"');
      if ("prompt" in c || answered) return reply([{ type: "text", text: "done" }], 1000);
      return reply([{ type: "tool_use", id: "toolu_1", ...calls[c.tool] }], 1000, "tool_use");
    });
    const env = {
      PATH: safePath(),
      TERM: "xterm-256color",
      HOME: join(R, "home"),
      TMPDIR: join(R, "tmp"),
      CLAUDE_CODE_TMPDIR: join(R, "tmp"),
      CLAUDE_CONFIG_DIR: join(R, "cfg"),
      ANTHROPIC_API_KEY: KEY,
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.port}`,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_AUTOUPDATER: "1",
      DISABLE_TELEMETRY: "1",
      DISABLE_ERROR_REPORTING: "1",
      GIT_CONFIG_NOSYSTEM: "1",
    };
    /** @type {{ out: string, timedOut: boolean }} */
    let run;
    if ("prompt" in c && c.prompt === "interactive") run = await interactive(bin, P, R, env, `please keep ${VALUE}`, () => readdirSync(OUT).length > 0);
    else {
      const prompt = "prompt" in c ? `please keep ${VALUE}` : "stand-in";
      const extra = "tool" in c ? [...(c.tool === "Grep" && !c.noOptIn ? ["--allowedTools=Grep"] : []), ...(c.tool === "MCP" ? ["--mcp-config", join(R, "mcp.json"), "--strict-mcp-config"] : [])] : [];
      const args = ["-p", "--model", MODEL, "--permission-mode", "bypassPermissions", "--output-format", "stream-json", "--verbose", ...extra, "--", prompt];
      run = await new Promise((resolve) => {
        const child = spawn(bin, args, { cwd: P, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
        if (child.pid) live.groups.add(child.pid);
        let out = "";
        let timedOut = false;
        const timer = setTimeout(() => ((timedOut = true), killGroup(child.pid)), 90_000);
        child.stdout.on("data", (d) => (out += d));
        child.stderr.on("data", () => {});
        child.on("close", () => (clearTimeout(timer), killGroup(child.pid), resolve({ out, timedOut })));
      });
    }
    server.close();
    const files = sessionFiles(join(R, "cfg"));
    const lines = files.filter((f) => f.endsWith(".jsonl") && !/[\\/]subagents[\\/]/.test(f)).flatMap(jsonl);
    const transcript = lines.map((l) => JSON.stringify(l)).join("\n");
    const inputs = readdirSync(OUT).map((f) => JSON.parse(readFileSync(join(OUT, f), "utf8")));
    const historyFile = join(R, "cfg", "history.jsonl");
    /** @type {Record<string, unknown>} */
    const out = { ended: run.timedOut ? "unmeasured: the run did not end" : "ended", hookRuns: inputs.length };
    if ("tool" in c) {
      const answered = server.bodies.filter((b) => b.text.includes('"tool_result"'));
      const result = lines.find((l) => l.type === "user" && Array.isArray(l.message?.content) && l.message.content.some((/** @type {any} */ b) => b.type === "tool_result"));
      const block = result?.message.content.find((/** @type {any} */ b) => b.type === "tool_result");
      const kept = files.filter((f) => /[\\/]tool-results[\\/]/.test(f));
      const response = inputs[0]?.tool_response;
      Object.assign(out, {
        toolError: block?.is_error === true ? String(typeof block.content === "string" ? block.content : JSON.stringify(block.content)).replace(/\s+/g, " ").slice(0, 160) : false,
        responseShape: response === undefined ? null : Array.isArray(response) ? response.map((/** @type {any} */ b) => b?.type ?? typeof b) : typeof response === "object" && response ? Object.keys(response).sort() : typeof response,
        model: answered.length ? holds(answered.at(-1)?.text ?? "") : null,
        toolResult: block ? holds(JSON.stringify(block.content)) : null,
        toolUseResult: result && "toolUseResult" in result ? holds(JSON.stringify(result.toolUseResult)) : null,
        hookStdoutKept: lines.some((l) => l.type === "attachment" && l.attachment?.type === "hook_success" && l.attachment?.hookEvent === "PostToolUse" && String(l.attachment?.stdout ?? "").includes(MASK)),
        transcript: holds(transcript),
        stream: holds(run.out),
        keptFiles: kept.length ? holds(kept.map((f) => readFileSync(f, "utf8")).join("\n")) : null,
      });
    } else {
      Object.assign(out, {
        reached: server.bodies.length > 0,
        transcriptLines: lines.filter((l) => JSON.stringify(l).includes(VALUE)).map((l) => [l.type, l.subtype ?? l.operation ?? l.message?.role ?? ""].filter(Boolean).join(":")),
        history: existsSync(historyFile) ? jsonl(historyFile).some((l) => String(l.display ?? "").includes(VALUE)) : "no file",
        historyLines: existsSync(historyFile) ? jsonl(historyFile).map((l) => (String(l.display ?? "").includes(VALUE) ? "the prompt" : l.display)) : [],
      });
    }
    return out;
  } finally {
    rmSync(R, { recursive: true, force: true });
    live.dirs.delete(R);
  }
}

/**
 * An interactive session in a terminal of script(1)'s, its keys sent through a FIFO and a pipe, its screen to a file:
 * the prompt typed once the input box is drawn and sent, and once the hook ran and the turn is over, the line cleared
 * and `/exit` sent, so the session ends as a user ends it.
 * @param {string} bin @param {string} cwd @param {string} R @param {Record<string, string>} env @param {string} prompt
 * @param {() => boolean} hookRan
 * @returns {Promise<{ out: string, timedOut: boolean }>}
 */
async function interactive(bin, cwd, R, env, prompt, hookRan) {
  const fifo = join(R, "keys");
  execFileSync("mkfifo", [fifo], { env: { ...process.env, PATH: safePath() } });
  // Read and write, so the open does not wait for a writer and the input never ends.
  const fd = openSync(fifo, "r+");
  const args = process.platform === "darwin" ? ["-q", "/dev/null", bin, "--model", MODEL] : ["-q", "-e", "-c", `"${bin}" --model ${MODEL}`, "/dev/null"];
  const screen = join(R, "screen");
  const sfd = openSync(screen, "w");
  // script reads its keys from a pipe: it refuses the FIFO itself (it says "Operation not supported on socket").
  // cat never ends, so its end is a line it prints after.
  const child = spawn("sh", ["-c", 'cat | { script "$@"; echo; echo "$0"; }', ENDED, ...args], { cwd, env, stdio: [fd, sfd, sfd], detached: true });
  if (child.pid) live.groups.add(child.pid);
  let out = "";
  const key = (/** @type {string} */ s) => writeFileSync(fifo, s);
  const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
  /** @param {() => boolean} ok @param {number} ms */
  const until = async (ok, ms) => {
    for (const end = Date.now() + ms; Date.now() < end && !out.includes(ENDED); ) {
      out = readFileSync(screen, "utf8");
      if (ok()) return true;
      await sleep(200);
    }
    out = readFileSync(screen, "utf8");
    return ok();
  };
  let timedOut = false;
  try {
    if (!(await until(() => out.includes("\u276f"), 30_000))) timedOut = true;
    else {
      await sleep(1000);
      key(prompt);
      await sleep(1000);
      key("\r");
      if (!(await until(hookRan, 20_000))) timedOut = true;
      // The turn's end: a passed prompt's answer drawn, or a blocked one's notice.
      await until(() => /done|blocked/.test(out.slice(out.lastIndexOf(prompt.slice(0, 8)))), 20_000);
      await sleep(1500);
      key("\u0015");
      await sleep(500);
      key("/exit");
      await sleep(1000);
      key("\r");
      if (!(await until(() => out.includes(ENDED), 20_000))) timedOut = true;
    }
  } finally {
    killGroup(child.pid);
    closeSync(fd);
    closeSync(sfd);
  }
  return { out, timedOut };
}

/** @returns {{ claudeCode: string, cells: Record<string, any> }} */
export const readRecord = () => JSON.parse(readFileSync(RECORD, "utf8"));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const at = argv.indexOf("--claude");
  const [cmd, ...only] = at === -1 ? argv : [...argv.slice(0, at), ...argv.slice(at + 2)];
  const found = claudeBinary(at === -1 ? "claude" : argv[at + 1]);
  if (!found || (cmd !== "check" && cmd !== "record")) {
    process.stderr.write(found ? "usage: node test/reference/secret-transcript.mjs check | record [--claude <bin>]\n" : "no claude binary found: point at one with --claude <path>\n");
    process.exit(found ? 2 : 1);
  }
  const version = versionOf(found.path);
  const rec = existsSync(RECORD) ? readRecord() : { claudeCode: "", cells: {} };
  if (cmd === "check" && version !== rec.claudeCode) {
    process.stdout.write(`the record is Claude Code ${rec.claudeCode}, ${found.path} is ${version}: take it again with node test/reference/secret-transcript.mjs record --claude <path>\n`);
    process.exit(1);
  }
  /** @type {Record<string, any>} */
  const cells = {};
  for (const [id, c] of Object.entries(CELLS)) cells[id] = only.length && !only.includes(id) ? rec.cells[id] : await reading(c, found.path);
  const moved = Object.keys(cells).filter((id) => JSON.stringify(cells[id]) !== JSON.stringify(rec.cells[id]));
  if (cmd === "record") {
    writeFileSync(RECORD, `${JSON.stringify({ claudeCode: version, cells }, null, 2)}\n`);
    process.stdout.write(`recorded ${Object.keys(cells).length} cell(s) with Claude Code ${version}; ${moved.length} reading(s) moved: ${moved.join(", ") || "none"}\n`);
  } else {
    for (const id of moved) process.stdout.write(`${id}: Claude Code now reads ${JSON.stringify(cells[id])}\n  recorded ${JSON.stringify(rec.cells[id])}\n`);
    if (!moved.length) process.stdout.write(`Claude Code ${version} treats all ${Object.keys(cells).length} secret-transcript cell(s) as recorded\n`);
  }
  process.exitCode = cmd === "check" && moved.length ? 1 : 0;
}
