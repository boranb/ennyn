/**
 * The closing's states, each with the line of the skill text that says what the closing does in it. The states
 * are written here as a table: each dimension a closing step meets (an earlier push waiting or not, how the push is
 * answered, the wake record, the journal, the whole run, the rows file) with its values, and for every value the
 * file that owns the step and the sentence or clause there that answers it, word for word. The test fails when a
 * value has no line, when a line is gone or reworded, or when a line leaves the file (or SKILL.md's section 3)
 * that owns it. Nothing here reads meaning: a line that is there but says the wrong thing passes.
 *
 * The states come from the records of the closings of cycles 61 to 65 and from the nodes: `seen` names the
 * closing that met a state, `text` one only the skill text and the node name; `breached` a closing that met it and
 * did otherwise. Of the 27 states first listed, 3 had no line before this test (the whole run left behind by a moved
 * HEAD under `ask`, a refused close, an append the closing cannot commit); review added 4 (the wake kept into the
 * next cycle, a first close's ledger, push-check's exit 1 for a branch behind or a refused commit).
 *
 * A run of cycles (node closing-standing-orders-design-decision, cycle 66): the closings of cycles 62 to 65 each went
 * on into the next cycle in their own turn, with no push question, where every line said the question ended the turn;
 * a clause for the wake alone (cycle 64) left the rest open. The run is now said once in handover.md and once in
 * push.md, and its states read those lines. The records of 62 and 65 do not show their wait line, so only 64 is seen.
 *
 * Origin: procedure-leaves-case-open, which came back five times in cycles 61 to 63; node
 * handover-closing-cases-test, the next rung above handover.md's prose (rung 2 since cycle 2026-11-17 (43)).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = "plugin/skills/cycle/";
/** SKILL.md is read from its closing on: a line elsewhere in it is not the closing's. */
const SKILL = "SKILL.md";
const SECTION = "## 3. End of cycle";

/** Each dimension of the closing and the states it takes. A state the table drops fails as one with no line. */
const DIMENSIONS = {
  "earlier push": ["waiting", "none"],
  "push answer": ["asked", "yes to this question", "yes, HEAD moved since", "yes, the upstream moved since", "no yes", "earlier or standing yes", "after a clear", "push failed on the yes", "after-closing", "after-closing, a push rule held", "after-closing, a settings file unmeasured"],
  wake: ["record, the run's last closing", "next cycle in the same session, wake kept", "record, PID reused", "held by another, no record", "not held, no record"],
  journal: ["open", "closed", "compaction at the closing", "new session after the close"],
  "whole run": ["green on HEAD's tree", "red", "no whole command", "HEAD moved, after-closing", "HEAD moved, ask"],
  "rows file": ["appended", "a new: class", "refused", "appended, not committable", "appended, not committable, first close"],
  "push-check exit 1": ["branch behind", "a refused commit"],
  "run of cycles": ["no run", "a run the session starts itself", "a closing inside the run", "the report of a held question", "the run's last closing", "bypasses since the last push", "bypasses read before a rebase", "a run under after-closing"],
};

/**
 * @typedef {{ dim: string, state: string, seen: string, breached?: string, says: [string, string][] }} Case
 * `says`: [file under plugin/skills/cycle/, the sentence or clause it holds, `**` dropped]; `seen`: a closing
 * whose record follows the line, or `text` when only the text and the node name the state; `breached`: a closing
 * whose record met the state and did not do what the line says (the rule kept, the record not counted as seen).
 * @type {Case[]}
 */
const CASES = [
  { dim: "earlier push", state: "waiting", seen: "cycle 63", says: [["push.md", "A push that waits holds nothing."], ["push.md", "One later `git push` sends every waiting commit, and push-check judges them together: the paths of all of them, the test record on HEAD's tree."]] },
  { dim: "earlier push", state: "none", seen: "cycles 61, 62", says: [["push.md", "(push-check's count of every unpushed commit, HEAD's short hash)"]] },
  { dim: "push answer", state: "asked", seen: "cycle 62", says: [["push.md", "`ask`: the closing ends before the question, and nothing waits on the answer."]] },
  { dim: "push answer", state: "yes to this question", seen: "text", says: [["push.md", "Under `ask` the agent runs `git push` only as the direct answer to the user's yes to that question, in the same exchange"], ["handover.md", "The user's yes to it, in the next message, gets the push as the last call of that turn"]] },
  { dim: "push answer", state: "yes, HEAD moved since", seen: "text", says: [["push.md", "with HEAD still the hash asked about (moved: ask again)"]] },
  { dim: "push answer", state: "yes, the upstream moved since", seen: "text", says: [["push.md", "A yes binds the count and hash asked, and the push on it rechecks only the hash: an upstream that moved since the question changes what the push sends (moved ahead, git refuses the push; moved back, it sends more commits than the count named)."]] },
  { dim: "push answer", state: "no yes", seen: "cycle 62", says: [["handover.md", "any other word goes on, and the next cycle starts on the unpushed branch."]] },
  { dim: "push answer", state: "earlier or standing yes", seen: "text", breached: "cycle 63: pushed on a yes given that morning for a named later push, no hash asked", says: [["push.md", "Never on an earlier yes or a standing one"], ["push.md", "A yes covers only the push its question named, the count and hash asked: a yes given before a closing, to an earlier question or for a push not asked yet (this closing's, the run's end), pushes nothing there, and that closing asks its own question where this file says."]] },
  { dim: "push answer", state: "after a clear", seen: "text", says: [["handover.md", "The waiting line is data: after a clear or in a new chat, a push is asked again before it runs."]] },
  { dim: "push answer", state: "push failed on the yes", seen: "text", says: [["push.md", "any other failure is followed only by `journal wait` writing the line again."]] },
  { dim: "push answer", state: "after-closing, a push rule held", seen: "text", says: [["push.md", "a line that a settings file holds a git push rule (the project's two, the user's own in Claude Code's config folder, or a managed one) means the bare push would wait on a prompt with nobody there, so ask, as in `ask`."]] },
  { dim: "push answer", state: "after-closing, a settings file unmeasured", seen: "text", says: [["push.md", "An unmeasured line about such a file (one that could not be read or gives no rule) is no clean reading: ask, as in `ask`."]] },
  { dim: "push answer", state: "after-closing", seen: "text", says: [["push.md", "Exit 0: push with a bare `git push` (those two words, nothing after them), in a call of its own, from the repository's top, and name the push in the report (remote, branch, hash)."]] },
  { dim: "wake", state: "record, the run's last closing", seen: "cycle 61", says: [["handover.md", "Before the last message of a closing that is a seam, never one inside a run (above), the run's wake process is stopped by its recorded PID"]] },
  { dim: "wake", state: "next cycle in the same session, wake kept", seen: "cycles 62, 63, 64, 65", says: [["handover.md", "It keeps the wake process and its record, names no context step and asks no question;"]] },
  { dim: "wake", state: "record, PID reused", seen: "text", says: [["task-brief.md", "only while that PID still runs the recorded command (after a restart it may be another's), and the record goes"]] },
  { dim: "wake", state: "held by another, no record", seen: "text", says: [["task-brief.md", "A session already held awake (a runner's `caffeinate`, a hand hold, a wake an earlier start left) starts none and records none."], ["task-brief.md", "holds only the PID this start's `$!` gave."]] },
  { dim: "wake", state: "not held, no record", seen: "text", says: [["handover.md", "Before the last message of a closing that is a seam, never one inside a run (above), the run's wake process is stopped by its recorded PID"], ["task-brief.md", "holds only the PID this start's `$!` gave."]] },
  { dim: "journal", state: "open", seen: "cycles 61, 62", breached: "cycle 63: pushed before journal close", says: [["journal.md", "| The closing's last commit | `journal close` |"], ["push.md", "Report, handoff and `journal close` come first"], ["push.md", "A push on a yes runs after `journal close`, never before it."]] },
  { dim: "journal", state: "closed", seen: "text", says: [["journal.md", "Something waits for the user (the push, another question), also after `journal close`; the next `journal start` drops it"]] },
  { dim: "journal", state: "compaction at the closing", seen: "text", says: [["journal.md", "After a compaction the SessionStart hook gives one line of this state when the work tree's journal is open: run `ennyn.mjs status` before the next step and go on from what it prints."]] },
  { dim: "journal", state: "new session after the close", seen: "text", says: [["handover.md", "After any clear or in a new chat, the SessionStart hook gives one line from the journal and the handoff"]] },
  { dim: "whole run", state: "green on HEAD's tree", seen: "cycle 63", says: [["push.md", "a path `push.codeGlobs` matches needs a green whole run recorded on HEAD's tree, any other change a fast one"]] },
  { dim: "whole run", state: "red", seen: "text", says: [[SKILL, "`ennyn.mjs test whole`, once (red: task-brief.md's Landing row)"], ["task-brief.md", "A red closing run is a landed task's defect"]] },
  { dim: "whole run", state: "no whole command", seen: "text", says: [["push.md", "With no `commands.wholeTest` set, `test whole` runs nothing and exits 78: run the handoff's whole command instead; push-check then finds no whole run recorded, and the push is asked."]] },
  { dim: "whole run", state: "HEAD moved, after-closing", seen: "text", says: [["push.md", "A red suite, a fix after the suite or a commit after it moves HEAD: the suite runs again before the push goes by itself."]] },
  { dim: "whole run", state: "HEAD moved, ask", seen: "text", says: [["push.md", "A push-check exit 1 under `ask` is met first where the closing can (a whole run again on a HEAD that moved since it, a rebase), then push-check runs again; what stays unmet is said under `### Push`."]] },
  { dim: "rows file", state: "appended", seen: "cycle 63", says: [[SKILL, "`ennyn.mjs findings close --cycle <N> <files>` does it, or appends nothing and says why"]] },
  { dim: "rows file", state: "a new: class", seen: "text", says: [[SKILL, "before it, each `new:` class joins the registry or links to an entry"]] },
  { dim: "rows file", state: "refused", seen: "text", says: [["report-formats.md", "A close refused: the closing fixes what `findings close` names (a row in its rows file, the class registry) and runs it again, before convergence."]] },
  { dim: "rows file", state: "appended, not committable", seen: "text", says: [["report-formats.md", "An append the closing cannot commit (a write cut short, a row the commit-msg hook refuses) is undone first with `git restore --staged --worktree` of `paths.findings` (a plain `git restore` keeps a staged append)"]] },
  { dim: "rows file", state: "appended, not committable, first close", seen: "text", says: [["report-formats.md", "or, for a ledger no commit holds yet, by deleting it (`git rm -f` once staged): a second close refuses every row the first one appended."]] },
  { dim: "push-check exit 1", state: "branch behind", seen: "text", says: [["push.md", "A branch behind its upstream is not pushed; rebase, and the tests run on the new tree."]] },
  { dim: "push-check exit 1", state: "a refused commit", seen: "text", says: [["push.md", "Such a commit is made again (amend, rebase) and signed"]] },
  { dim: "run of cycles", state: "no run", seen: "text", says: [["handover.md", "A closing that asks ends its turn on the push question"], ["push.md", "It is the turn's last words: no tool call waits on the push, and none runs after the question."]] },
  { dim: "run of cycles", state: "a run the session starts itself", seen: "text", says: [["handover.md", "A run of cycles. A run is a standing order of the user's: a number of cycles back to back, or cycles until told, with the push question held for the run's end; the session never starts one on its own."]] },
  { dim: "run of cycles", state: "a closing inside the run", seen: "cycle 64", says: [
    ["handover.md", "A closing inside the run, any but its last, is no seam: it ends no session's work."],
    ["handover.md", "once its `journal wait` line names the commits held ([push.md](push.md), A run of cycles), the next cycle starts at section 1 in the closing's own turn."],
    ["push.md", "A closing inside a run of cycles stops at that `journal wait` call instead, its question held: A run of cycles, below."],
    [SKILL, "the push question its last words ([push.md](push.md)), or held for a run's end."],
    ["push.md", "A run of cycles. In a run the user ordered, with the push question at its end ([handover.md](handover.md), A run of cycles), every closing writes step 3's `journal wait` line, its count every commit held since the last push, and its report names them under `### Push`, the question held for the run's last closing."],
  ] },
  { dim: "run of cycles", state: "the report of a held question", seen: "text", says: [
    ["push.md", "the question held for a run's end (the count and hash: A run of cycles, below)"],
    ["report-formats.md", "or inside a run of cycles the question held for the run's end, with the count and hash"],
  ] },
  { dim: "run of cycles", state: "bypasses since the last push", seen: "text", says: [
    [SKILL, "Show the user what `ennyn.mjs bypass --from <that HEAD>` lists (at a run's end `@{upstream}`)."],
    ["push.md", "The bypasses and loosened keys it shows the user before the question are read from the last push, `ennyn.mjs bypass --from @{upstream}`, so they cover every commit the question names; with no upstream it exits 1, which is unmeasured, never none."],
    ["report-formats.md", "(`ennyn.mjs bypass --from <cycle start>`, at a run's end `--from @{upstream}`, pasted:"],
  ] },
  { dim: "run of cycles", state: "bypasses read before a rebase", seen: "text", says: [["push.md", "A rebase at this file's step 1 after that reading rewrites the hashes it named: the list is read again on the rebased branch before the question."]] },
  { dim: "run of cycles", state: "a run under after-closing", seen: "text", says: [["push.md", "Under `after-closing` a run holds back nothing step 4 lets go: each closing whose push-check exits 0 pushes by itself, and only a closing that step 4 sends to ask holds its question for the run's end."]] },
  { dim: "run of cycles", state: "the run's last closing", seen: "text", says: [
    ["handover.md", "The run's last closing, the number reached or the run ended early, is a closing as any other: it stops the wake, names the context step, and asks the push question last."],
    ["push.md", "Only the run's last closing asks, as step 3 says, for every commit the run holds."],
  ] },
];

/** A file's text as the lines are matched: `**` dropped; SKILL.md from its closing on. @param {string} file @param {string} raw */
function closingText(file, raw) {
  const text = raw.replaceAll("**", "");
  if (file !== SKILL) return text;
  const at = text.indexOf(SECTION);
  return at < 0 ? "" : text.slice(at);
}

/**
 * What the table leaves open: a state with no case, a case outside the table or with no line, a line its file
 * no longer holds word for word.
 * @param {Case[]} cases @param {(file: string) => string} read the raw text of a file under plugin/skills/cycle/
 * @param {Record<string, string[]>} dims
 */
function open(cases, read, dims = DIMENSIONS) {
  const wrong = [];
  for (const [dim, states] of Object.entries(dims)) {
    for (const state of states) if (!cases.some((c) => c.dim === dim && c.state === state)) wrong.push(`${dim} / ${state}: no line says what the closing does`);
  }
  /** @type {Map<string, string>} */
  const texts = new Map();
  for (const c of cases) {
    const where = `${c.dim} / ${c.state}`;
    if (!(dims[c.dim] ?? []).includes(c.state)) wrong.push(`${where}: a case outside the table`);
    if (c.says.length === 0) wrong.push(`${where}: no line says what the closing does`);
    const cycles = (/** @type {string} */ s) => [...s.split(":")[0].matchAll(/\d+/g)].map((m) => m[0]);
    if (c.breached && cycles(c.breached).some((n) => cycles(c.seen).includes(n))) wrong.push(`${where}: one closing both seen and breached`);
    for (const [file, line] of c.says) {
      if (!texts.has(file)) texts.set(file, closingText(file, read(file)));
      if (!texts.get(file)?.includes(line)) wrong.push(`${where}: ${file} no longer holds: ${line.slice(0, 60)}`);
    }
  }
  return wrong;
}

/** @param {string} file */
const readSkill = (file) => readFileSync(join(ROOT, DIR, file), "utf8");

test("closing cases: every state of the closing has a line in the skill file that owns its step, word for word", () => {
  const wrong = open(CASES, readSkill);
  assert.deepEqual(wrong, [], `\n${wrong.join("\n")}`);
});

test("closing cases control: a state with no case, a case with no line or outside the table, a line gone, reworded or moved out of SKILL.md's closing are each reported", () => {
  const real = new Map(Object.values(CASES).flatMap((c) => c.says.map(([f]) => [f, readSkill(f)])));
  /** @param {Record<string, (t: string) => string>} edits @param {Case[]} [cases] @param {Record<string, string[]>} [dims] */
  const run = (edits, cases = CASES, dims = DIMENSIONS) => open(cases, (f) => (edits[f] ?? ((t) => t))(real.get(f) ?? ""), dims);
  assert.deepEqual(run({}), []);
  const has = (/** @type {string[]} */ w, /** @type {string} */ s) => w.some((x) => x.startsWith(s));

  // A state the table names with no case.
  const dims = { ...DIMENSIONS, wake: [...DIMENSIONS.wake, "two records"] };
  assert.ok(has(run({}, CASES, dims), "wake / two records: no line says"));
  // A case dropped from the table's data.
  assert.ok(has(run({}, CASES.filter((c) => c.state !== "refused")), "rows file / refused: no line says"));
  // A case with no line, and one the table does not hold.
  assert.ok(has(run({}, CASES.map((c) => (c.state === "asked" ? { ...c, says: [] } : c))), "push answer / asked: no line says"));
  assert.ok(has(run({}, [...CASES, { dim: "wake", state: "asleep", seen: "text", says: [] }]), "wake / asleep: a case outside the table"));
  // A closing counted as following a line it breached.
  assert.ok(has(run({}, CASES.map((c) => (c.state === "earlier or standing yes" ? { ...c, seen: "cycle 63" } : c))), "push answer / earlier or standing yes: one closing both seen and breached"));
  // A line gone.
  const line = "A push that waits holds nothing.";
  assert.ok(has(run({ "push.md": (t) => t.replace(`**${line}**`, "") }), "earlier push / waiting: push.md no longer holds"));
  // A line reworded by one word.
  assert.ok(has(run({ "report-formats.md": (t) => t.replace("and runs it again, before convergence", "and runs it again, after convergence") }), "rows file / refused: report-formats.md no longer holds"));
  // A line of SKILL.md moved out of its closing section.
  const step = "before it, each `new:` class joins the registry or links to an entry";
  assert.ok(has(run({ [SKILL]: (t) => `${step}\n${t.replace(step, "")}` }), "rows file / a new: class: SKILL.md no longer holds"));
  // SKILL.md with no closing section holds none of its lines.
  assert.ok(has(run({ [SKILL]: (t) => t.replace(SECTION, "## 3. Afterwards") }), "whole run / red: SKILL.md no longer holds"));
});
