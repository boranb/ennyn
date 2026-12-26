# Briefs under `cycle.depth: core`

The session fills these rows in a file per agent, in a folder a restart keeps (`cycle.folder`, `~/.ennyn-cycles` by default; never the system temp folder), and hands over its absolute path. An agent sees no conversation: what is not in its brief it does not know. A row with nothing to say reads `none` and why.

## The author's brief

| Row | Holds |
|---|---|
| **Task** | the node, what to deliver, where its evidence is, the commit type, the report's language. The user's own sentence never stands here: the ask in the session's words, by its date |
| **Place** | the worktree, its branch, the base branch, the absolute paths of the Ennyn CLI and of the files to read first. Not to touch: the main checkout, the graph, the handoff, the changelog (its line goes into the report and the session writes it at landing) |
| **Gate** | the one command that exercises this change end to end, which the session reruns |
| **Stop condition** | the measurement the task rests on, run before anything else is written, and the result that refutes it; for a fix, its failing test. Refuted, or not runnable: stop and report, with no design of your own in its place |
| **Triggers** | which rows of the skill's trigger table the task meets, with the file each one names |
| **Commands** | the test, lint and typecheck commands as they run in this worktree, and how installed dependencies get there (a link to the main copy's folder). The link stays out of git by the line `/node_modules` with no slash after it, in the clone's `.git/info/exclude`: a rule ending in a slash matches a folder, never a link to one, and a run beside an untracked link is not recorded |

What every author does, in this order: the stop condition; the new test alone, seen failing (no new test where `commands.fastTest` is `none`: Landing, below); the change, in the patterns already there; each changed test file alone, lint and typecheck; the documents the change makes wrong; one commit on the branch. No whole suite, no push, no landing, no reviewer of its own. Still red after three tries at one failure: stop and report.

A commit refused for loosening a gate: do not write the approval line, retry or reword around the gate. Report the keys and why the task needs them; the session asks the user.

**Report,** its last message: the stop condition's result · what changed · the commit · the gate's command and result · each check run, with its result · what was not run · the changelog line · doubts and proposed work, one line each.

## The reviewer's brief

| Row | Holds |
|---|---|
| **Ask** | the node and what it asks for, not the author's reasoning |
| **Change** | the commit, its base, and a folder of its own with a real copy of that commit |
| **Table** | the impact table's path when there is one: first look for the row it does not hold |
| **Round** | one: the whole change. Two: only the diff of the fixes, and what each fix opened |

The questions are how this breaks, and whether every part of the ask is met. Style, naming and refactoring are out of scope. Running beats reading: a test, a command or a probe over a code path read.

Each finding holds:

- **Title:** `🔴/🟠/🟡/⚪ <short name>` (critical, high, medium, low). A defect in what a gate accepts or refuses is never ⚪.
- **Quote:** `file:line` and that line's exact text; with no line to quote it is no finding.
- **Scenario:** the input or state that breaks it and who produces it; expected and actual. A security finding names the lower-trust party and the boundary crossed.
- **Source:** `first-write`, `previous-fix` or `pre-existing`.
- **Check:** the command or test that showed it, or `unverified`.

The last line counts them: `Findings: 🔴 a · 🟠 b · 🟡 c · ⚪ d`. A reviewer changes nothing in the author's worktree and leaves its probes in its own folder for the author to rerun. A `security-reviewer` starts from the list of every way to reach what is protected.

**Sensitive paths:** agent and plugin setup and instructions, git hooks, CI files, package manifests, locks and package manager settings, build and script files, dev environment files, env files, keys and other secrets, Ennyn's own config and metrics log, `.gitattributes`, `.gitmodules`, a symlink, the paths init marked risky (`review.impactRequiredGlobs`), and what `security.ci.paths` and `security.deps.paths` name.

## The fix list

Every 🔴, 🟠 and 🟡 goes to the same author in one message (a ⚪ is only counted), each as the reviewer wrote it, with the path of its probe. The author writes a failing test for each, fixes it, runs the brief's gate, amends its commit, and reports each finding as fixed, refuted with the command that showed it, or larger than the task, which the session makes a node. If the author is gone, a fresh agent gets the same brief, worktree and list.

## Landing

For the session, when a run or the landing is not the plain case.

- **The run is not recorded:** `ennyn.mjs test` says why (most often an untracked file). Clear the cause and run it again before the main branch moves.
- **Before the move** `git status --short` in the main checkout is empty, else no later run there is recorded: commit what is the cycle's own, ask about the rest, move nothing yet.
- **`landed` refuses:** it can be asked only after the move. For want of a recorded run: `ennyn.mjs test whole` on the main branch, then ask again. Anything else, a red whole run too: with nothing staged, `git reset --keep <the commit before the move>` on the main branch, then mend and land again, or `--step stopped`.
- **A task with no commit of its own** (an audit, a measurement): `ennyn.mjs journal task <id> --step closed --reason "<result>"`, never `landed`.
- **`commands.fastTest` is `{ "none": "<why>" }`:** no new test, no fast run and no mutation pass; the report gives the reason, and the brief's gate still proves the change. `landed` takes that as it is while `commands.wholeTest` is not set either; with one set, `ennyn.mjs test whole` is the run before the move.
- **`commands.fastTest` is not set:** the handoff's command, else ask the user; never red. `landed` then reads the record as in the line above.
- **`ennyn.mjs test` exits 78 at the closing:** the handoff's command for that run is run instead. push-check cannot see it and still exits 1, so the push is asked, also under `after-closing`: the question says which run is not on record. A commit push-check refuses, or a branch behind, is still no push.

## Rules for every agent

Copy these into each brief.

- What another program does (git, a shell, npm) is shown by running it, never from memory.
- Never report a command as run that was not run.
- Stop only a process you started, by its PID: never by a name, a filter or a port.
- A probe text that holds a deletion (`rm`, `find -delete`, `git clean`) runs only in a container or as a throwaway user, never in a shell on the host.
- Never write `git push` in a command, not even toward a local test repository.
- No `git stash`: every worktree of the clone shares it.
- A test writes only in temporary folders it made, with a temporary `HOME` when it reads the user's settings.
- One heavy job at a time on the machine (a whole suite, a mutation run, a platform image), through `ennyn.mjs lock --who <task>-<role> -- <command>`.
- Do not end your turn while a job you started still runs.
- No sentence of the user in a file, a commit message, a test name or a report.
