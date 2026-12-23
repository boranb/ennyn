# Evidence

Ennyn was extracted from a production project (a web application, one author, one coding agent) where the loop ran for nearly 700 sessions; in October 2026 its last 21 cycles were measured to answer one question (origin study, October 2026): why do review rounds and mutation runs keep finding so many defects, and what would reduce them? This page gives the numbers behind each part of the package, their limits, and the published work they were checked against. Whether the loop works on Ennyn itself so far is under [Does it work yet?](#does-it-work-yet).

## Method and limits

Source: the origin study (origin project, October 2026) and the outside sources it read, listed under [Sources](#sources).

Twelve studies: six on the origin project, six on outside sources.

- **Origin project.** Session transcripts, git history and cycle handoff notes for 21 cycles (October), with an earlier stretch (September) for comparison. Every review finding was entered in a ledger: who found it, where it came from, which defect family it belongs to, whether it repeats. 539 rows.
- **Second rater.** A blind second rating of "could this have been asked before writing?".
- **Outside sources.** Defect-prevention research, process measurement, agent loops used by other teams, and a primary-source check of 16 academic and 9 practitioner claims.

**Limits.** One author and one model; tasks were not assigned at random, and hard tasks get both more research and more review, so the relations below are not causal. 89% of thinking blocks are empty in the transcripts, so "did the author ask?" only sees questions asked visibly (a lower bound). Classification labels are model judgments; the second rater did not agree on "fully" vs "partly" answerable (κ≈0) but did agree on "at least partly". SZZ-style links were 60-67% precise in a hand check of 15; comparisons between months are more reliable than absolute rates.

## Where findings came from

Source: the origin study (origin project, October 2026).

539 findings in 21 cycles, 398 of them product defects (the rest: test blindness, mechanical gate hits, process slips).

| Origin | Product defects |
|---|---|
| Pre-existing (there before the change) | 218 (81 serious) |
| Introduced by a fix | 99 |
| Missed by the first draft | 80 |

| Found by | Findings |
|---|---|
| Review agents (all rounds) | 263 (49%) |
| The author (tests, running it, mutation) | 186 (35%) |
| Commit gate | 44 (8%) |
| CI and production | 17 (2 were escapes of code written in the period) |

76% of serious findings (115 of 152) were found in the expensive layers. Mutation runs and the gate found no serious product defects (none of 64 mutation rows); they find blind tests, dead conditions and latches, which is their job. The pre-existing defects come from the legacy audit and should not go down.

## Fixing findings creates new defects

Source: the origin study (origin project, October 2026).

- 41% of tasks (22/54) took at least two review rounds, 17% at least three.
- Of 32 serious findings in the second and later rounds, 21 (66%) were side effects of the previous round's fix; in tasks that change a heuristic rule, 20 of 23.
- Third and later rounds found a new defect class only twice (sample of 7).
- In security and authentication work, later rounds kept finding other paths of the same class ("the check was added to one path, the sibling path is open"). The problem there was that the paths were not listed up front, not the number of rounds.
- 45% of a task's tool calls came after the first review result. First review to commit: median 43 min with one round, 72 min with two, 77 min with three or more.
- One family, a change that loosens or tightens a rejection rule and newly accepts or rejects the wrong input, was fix-introduced in 43 of 49 rows.

→ Review is one round and one fix pass, with a second round only on a high finding or a security surface; the full loop caps it at two, and a third needs an independent signal (`plugin/skills/cycle/`, `plugin/agents/`).

## The questions were known, but asked too late

Source: the origin study (origin project, October 2026).

- Analysis before writing was almost absent: an impact script ran in 2 of 60 tasks, a caller table was written in none. The one common step, a grep for the changed symbol (47/60), did not correlate with the number of findings (ρ=+0.14). A grep finds the symbol's callers; what escaped was a second place making the same decision with another rule, a client/server twin, or another path to the same state.
- The questions themselves were known: 57% of review prompts asked "who else reads this decision?", 22% asked "does this fake come from the real producer?". The author asked the reviewer and did not answer them first.
- The 71 serious new defects by question: newly accepted or rejected inputs 25, who else reads this 15, other paths to this state 10, behaviour at the ceiling or when measurement fails 10, where the fakes come from 4.
- Two raters, 40 change-caused findings: "at least partly answerable before writing" 33/40 and 40/40. On 30 serious defects the blind rater said 10 fully, 18 partly, 2 no (both were outputs of a real model in production).
- Asking before writing directly prevents about a third; for the rest the question needs a measured answer (a corpus, a trial, a failing test).

→ Five-row impact table before the first edit, each row answered by a command (`ennyn impact`, `plugin/skills/cycle/impact-table.md`); for heuristic rules, an accept and reject corpus and a failing test come first.

## Code the task did not ask for

Source: outside sources on ponytail, its repository and two runs of it (ponytail, read 2026-10-25); Ennyn has not measured this on its own tasks.

- ponytail, an open-source agent skill (MIT), asks a ladder before code is written: does it need to exist, is it already in this codebase, does the platform do it, does an installed dependency, can it be one line, and only then the minimum.
- In its author's own run the ladder cut delivered code by 53% over 38 tasks. The code of 18 of the 38 was run: there the cut was 30%, and the hidden checks' pass rate stayed flat (87/90 against 86/90). The other 20 were judged by a model only.
- An independent run of an older version wrote 53% fewer statements, and robustness fell from 96.7 to 82.5 on stdin scripts whose task did not mention bad input.
- Its rung "already in this codebase" came from duplicated code (its issue 217).
- Two of its figures, 98.9% and 94.4%, come from a file its author marked superseded: the plugin's hook fired in every arm, the baseline's too. They are not used here, and the never-cut list rests on the independent run.
- Ennyn's own source, the lines of its `.mjs` files outside `test/`, grew from 5,593 lines at cycle 5's closing to 12,680 lines in cycle 11 (sources: `git ls-tree -r --name-only ac098a1 | grep '\.mjs$' | grep -v '^test/' | sed 's/^/ac098a1:/' | xargs git show | wc -l`, the same with 09c5416).

**Limits.** One author's run, partly judged by a model, and one independent run of an older version. Both count code size and a pass rate, not defects or later rework, and the robustness drop was measured on one kind of program. The row is asked in prose; whether it changes what Ennyn's tasks write is not yet measured.

→ Before its first edit, a core task answers a smallest-change row: the line of the task that asks for each new piece, what the repository already has (`git grep -w`), what the platform, git or an installed dependency does, and only then new code. Validation of input from outside the process, data-loss handling, security, accessibility and anything the task asks for are never cut (`plugin/skills/cycle/impact-table.md`).

## Gates stop recurrence, prose does not

Source: the origin study (origin project, October 2026).

| Defect family | Mechanism | Written rule | Result |
|---|---|---|---|
| Late cache write | dedicated check | — | zero for 11 cycles |
| Silent ceiling | ceiling registry check | one rule | caught before the gate |
| First-load size budget | budget gate | a note | gate catches it in seconds |
| Same decision in several places / sibling path | piecemeal only | rule text since 2026-09, two notes | came back in 13 of 14 cycles |
| Fake not taken from the real producer | none | one line | came back in 4 of the last 4 cycles |

- Of 38 "repeats" in the last four cycles, 9 were caught by the gate before the commit hook, 11 were pre-existing defects found by the audit and 4 were the subject of the task. Only 12 were born in new code and caught in an expensive layer. The old single repeat ratio (70-81%) counted gate successes as repeats.
- Proposals that became work-graph nodes were done 8 times out of 11, within 1-4 cycles. Proposals without a node were done 0 times out of 5; one was proposed four cycles in a row.
- A size latch on the rules file kept new lessons out of it; they lived only in a searchable catalog.

→ One slot per cycle for a mechanization node (`ennyn mechanization`); convergence counted in columns that separate these: found in review, fix-introduced, pre-existing, gate-caught, escaped past commit (`plugin/skills/cycle/report-formats.md`, `plugin/metrics/convergence.mjs`); a lesson whose reason lives in a test is deleted from the rules.

## Context and rules

Source: the origin study (origin project, October 2026).

- Always-loaded rule text was 72-74% of a session's first request and a median 27% of context in later turns. The project's rule text measured 1.98 bytes per token; a size check that assumed 2.4 undercounted by 21%.
- **Path-scoped rules did not load in side copies** (git worktrees, plain copies). In the main tree a Read loaded them in 24 of 24 cases; in side copies, 4 times in more than 2,000 turns. A controlled headless session confirmed it. One cycle wrote seven code commits with no rule in context; it was the cycle with the most "same decision in several places" defects.
- Reading files in parallel could save at most 12.7% of task turns (about 3 minutes per task). A small lever.
- Earlier cycles ran tasks in forks of the orchestrator; the second project's orchestrator stood at about 652K tokens in the middle of its cycle 2. In cycle 15, tasks ran in fresh agents on a written brief; two tasks that reached a third correction (566K and 533K tokens) moved to a new agent with one consolidated brief, and the first passed both reviewers' checks at once. Two tasks, one author: an example, not a measurement.

→ The side-copy hook maps a side-copy path back to the project and injects the matching rules (`plugin/hooks/hooks.json`, `plugin/adapters/claude-code/`). Each task runs in a fresh agent on a written brief (`plugin/skills/cycle/task-brief.md`).

## Speed and rework

Source: the origin study (origin project, October 2026).

| Per task | September | October |
|---|---|---|
| First draft to commit, active time (median) | 22 min (n=49) | 78 min (n=62) |
| Production code lines | 141 | 158 |
| Test lines | 192 | 346 |
| Documentation lines | ~100 | ~200 |
| Review agents | 0.3 | 2.5 |
| Commit message (characters) | 948 | 1,707 |

- With task type and size held fixed, October was 3.07× slower (90% interval 2.30-4.05); with the number of review agents in the model, 2.23×. Task mix explains at most 14%.
- Production code stayed flat while process output doubled.
- Cost: a median 27.3 million tokens per task, nearly all cache reads; cost grows with rounds × context length.
- SZZ-style rework (commits linked to a later fix within 7 days): 8% (14/180) in September, 39% (11/28) in October; 4-5× at all five thresholds tried. Medium confidence: small n.

**Caveat on the rework rate.** On the origin project the "fix" label did not separate defect repair from other work: 233 of the last 348 commits started with `fix(`, and generated files were rewritten in nearly every commit. Over the whole history the same measurement gives 90.8%, and 61.2% with generated files excluded. The absolute rate therefore also counts how often code changes. The September/October comparison uses the same signal on both sides, so it shows direction, not size. `ennyn rework` prints a note when most candidates are fixes; set `metrics.fixSubject` so it matches only real defect repairs. The lasting measure is the source each finding carries when it is written (fix of the previous round, first write, already on the branch), not the commit subject.

→ Commit messages are a subject and a short body, checked before the expensive hook runs (`ennyn commit-check`); `ennyn rework` measures rework every cycle.

## Batch size and the commit gate

Source: the origin study (origin project, October 2026).

- 8 production escapes found in October came from September-October work; 6 of them from work outside the loop, and all of them after one push of 221 commits.
- From the loop itself: 2 production escapes (both had seen 2-3 review rounds) and 4 test or gate escapes visible only in CI.
- The September numbers were partly blind: the end-to-end CI job on the main branch was red for ten pushes and nobody read it.
- Waiting for the hook and its load was 22% of active time; the full gate ran on every commit.

→ Push approval is asked at the end of each cycle and a warning fires above a threshold of unpushed commits (`ennyn push-check`); every commit-gate attempt is recorded so the wait and the waste can be measured before the gate is split (`ennyn gate-record`, `ennyn gate-stats`).

## Private text in commits

Source: the replay of the private-text rules over the history kept from before the rewrite (the replay behind commit 2bbc47f, 2026-11-20).

Ennyn's own history was rewritten before the repository went public, to take out what a full read found private. The rules of `security.privateText` (`plugin/checks/private-text.mjs`) were replayed over the history kept from before that rewrite: every added line (a line its parent's file already held, moved, left out), every added file name and every message of the 348 commits of its main line. The words, paths and sentences stay outside the repository; only counts are here.

- **Against the rewrite's tables** (what was replaced, by the first commit each entered in): of 116 text entries, 60 are caught where they stand and 2 in part, 37 are missed, 17 never entered the main line; 69 stand on a line the rules refuse. Of the 35 quoted sentences of the user and their 32 paraphrases, none is caught where it stands (no shape reads a quote), but 31 and 28 stand on a line the rules refuse, beside a dated attribution. Of 23 message entries, 7 are caught, 16 missed.
- **Against the full read's ten categories** (quoted phrases found in the main line, caught where they stand): the user's words in the graph 4 of 7, an analysis of the user's messages 3 of 4 (4 on refused lines), account security state 1 of 1, the work environment 0 of 5, account plan and quota 0 of 6, other projects and incidents 0 of 9, the machines' timings 0 of 3, test data 0 of 2; the third parties named are caught by a listed word only (37 table entries, with 48 candidate words), and the release's own notes never entered the main line. What escapes is retold in the session's own words: no shape catches a paraphrase, so the prose rule against it stays.
- **What fires, per rule** (hits): the conversation shapes 113 (dated 66, act 17, word 24, messages 6), the speaker label none; a home path none (test/hygiene.test.mjs held the tree to that throughout); an address 1 (a test fixture); the listed words 268; 75 of the 348 commits would have been refused. Provenance: 35 of the 107 commits that change the graph, 76 sources.
- **False refusals on the tip** (a5ecc72's tracked files as if added, and its 362 messages): messages 0; home 0; the candidate words and test/hygiene.test.mjs's digests 0; conversation 9 lines, all old graph nodes but one test fixture (each a dated attribution or a step put down to the user, outside the closed form); addresses 13 lines, all test fixtures, 12 of them made-up logins at the real noreply domain (a file's extension and OpenSSH's algorithm names are no mailbox); provenance 9 sources, 5 of them holding a retelling and 4 breaking the form only (the session's own words after the label, or the user named before a colon). Of the 627 sources, the 14 that name the user as a role and outside the closed form pass. In the 9 commits since the rewrite, two would have been refused: one by 12 fixture addresses, one by 2 graph sources that break the form.
- **Defaults**: `provenance` is on, its false refusals the 4 form-only sources above; `addresses` is on and runs only with `commits.addresses` set, which no project but this one sets yet; `home` and `conversation` are off, since a project's own docs talk about its users and its home paths (an address and a home path in a test fixture are written as `*.test` and built from parts).

## The kill reader: allow list or habit model

Source: a replay of this project's own Claude Code transcripts through the kill reader as it stands and through an allow-list prototype (cycle 65). The commands stay outside the repository; only counts and shape names are here.

The kill hook's reader (`plugin/adapters/claude-code/kill-targets.mjs`) took a patch for one shape after another from cycle 27 on. The question was whether to replace it with an allow list: a small grammar read whole (`kill` of literal PIDs, of `$!` or a name bound from it, of a PID file read whole or of `jobs -p`; `taskkill /PID`; `Stop-Process -Id`; a `timeout` signal), a kill word anywhere else refusing the command.

- **The corpus**: 709 transcript files, sessions and their subagents, with 51,974 shell calls and 45,649 distinct texts; 3,294 texts hold a kill word (the reader's kill-word pattern, or `skill` as a word of its own).
- **Kills of another's process**: two searches and two hand reads find 62 texts that stop a process with a kill program the reader knows, by name or by a lookup. The reader refuses the 56 written as commands. The other 6 stand in a script the same call writes to a file (3 run in that call), a stated limit (a script the agent writes and then runs). No kill by name or lookup through a program the reader knows passes when written as a command. Programs it does not know pass whatever they stop: `osascript` quitting an app by name (7 texts, all passed), `docker stop` or `rm -f` fed by a lookup, `tmux kill-server`, `pm2 kill`, `launchctl kill` (graph node kill-bulk-stops); and a PID file is trusted by its shape, whoever wrote it (`kill $(cat … .pid)` in 55 texts, 49 passed, their writers not split).
- **What else the reader refuses**: 81 texts that stop nothing of another's: a kill word in data (a pattern, a fixture, a note) 45, a PID the text or the agent started 28, a literal PID 4, a liveness probe (`kill -0`) 4. 44 are refused beside a construct that can turn a word into a program; 13 of those beside an arithmetic expansion that holds a run (`$(( $(date +%s) - t0 ))`), 11 of them before a kill of a name bound from `$!`.
- **The allow list** refuses 2,901 texts: the 62 kills and 2,839 others. A lenient variant, which reads quoted here-document bodies and quoted words outside a shell's text as data, refuses 1,694: 57 kills and 1,637 others. Either refuses twenty to thirty-five times what the reader does past its kills, to catch at most the 6 written scripts.
- **The open shapes**, counted where the shape stands at a program's place: a here-document opener after a quote or `#` on its line, with a kill word, 219 texts by a rough pattern, and `<<-` 5, none hiding a kill; `set -e` and the like beside a kill word in data 6 refusals; `find . -exec` beside a kill word 28 texts, none refused; a literal-PID loop inside a block none; `pkill -0` once, refused; a PID file bound by `for` or `read` and killed none; `kill-port@<spec>`, and `kill-port` at all, none; `timeout -s KILL` in 14 texts, every one inside a here-document body, a `sed` pattern or a container's `sh -c`, none a command on the host, where the reader refuses it as a kill by name (`timeout -s KILL 900 node x.js`, `gtimeout`, after an assignment; `-sKILL`, `--signal=KILL` and `-k` pass): a time limit, no kill of another's process; a kill word built at run time (`pk\ill`, `base64 -d | sh`, `rev | bash`) none; `docker stop`, `kill` or `rm -f` fed by a pipe twice (one passed), by a substitution never; `tmux kill-server` and `pm2 kill` never, `launchctl kill` once (a lab's probe), `osascript … quit` twice. The push reader's: zsh's `${x:-{}` and `<1-2>#` before a push never (fixtures and notes only), a push through `docker exec`, `kubectl exec` or the like never (the reader refuses the direct form; a push inside the shell text handed to the runner, `docker exec app sh -c 'git push'`, passes, a stated limit), a push word built by a run never (`bash -c "git $(echo push) origin main"` is refused); an `alias` beside a push word in 156 texts, 14 refused, notes, patterns and the push reader's own labs; `git lfs push` in 10 texts, none a command; a push through a Windows launcher (`wt`, `conhost`, `cmd /c`, `start`) never; the corpus holds no PowerShell tool call.

→ The reader stays as it stands, under the habit model of SECURITY.md: a shape no agent writes by habit is a stated limit, not a defect, and a shape gets a node only when a replay of real calls finds agents writing it.

## Baseline

Source: the origin study (origin project, October 2026).

What the next cycles are compared with on the origin project:

| Measure | Baseline | Expected direction |
|---|---|---|
| Tasks with two or more review rounds | 41% | down |
| Fix-introduced share of serious findings in round 2+ | 66% | down |
| Serious defects from first drafts and fixes, per cycle | ~5 (71 / 14) | down |
| Repeats born in new code, caught in an expensive layer | 12 (last 4 cycles) | down |
| Review agents per task | 2.5 | down |
| Active time per task (median) | 78 min | down |
| 7-day rework | 39% (n=28) | down |
| Escapes from the loop to production | 2 in 12 days | not up |
| Serious pre-existing defects found by the audit | 81 | not a target |

Counter-measure: if rounds and time fall while escapes rise, the review cap is loosened again.

## Second project

Source: the trials on the second and third projects (second and third project, 2026-10-29), counted by the orchestrating session.

Three cycles ran on a second project on 2026-10-29: Python, about a hundred commits, a service tested in a simulator, by the same author, with its own agent loop kept beside Ennyn's. The plugin was installed for that project only, at one commit, and the cycles ran from the project's own sessions: the first two in one session, the third in a new one. The orchestrating session counted the findings.

| Cycle | Real escapes | Fix-introduced | Pre-existing | Gate-caught | New classes by review round (1 / 2 / 3) |
|---|---|---|---|---|---|
| 1 | 14 | 10 | 10 | 3 | 13 / 8 / 0 |
| 2 | 16 | 10 | 12 | 2 | 14 / 4 / 0 |
| 3 | 20 | 16 | 17 | 8 | 11 / 4 / 0 |

- No task needed a third round: round 3 found no new class in any cycle, and round 2 found fewer new classes after the first cycle (8, then 4 and 4).
- Fixes kept creating defects at about the same rate (10 to 16 per cycle, against 14 to 20 escapes). One round-two fix that no review read opened a regression; the project's own browser gate caught it before the commit (graph node task-gate-after-round-two).
- The commit gate was never bypassed (0 in three cycles); in the third cycle it stopped four messages, each corrected and committed.
- The mechanization slot was empty in the first two cycles because the project's graph module could not mark a node as one; in the third a task was picked by hand, and the gate it built turned red on 6, 42 and 14 cases when past defects were put back.
- The trial found 17 problems in Ennyn itself; each is a graph node whose source starts with "second-project trial".

**Limits.** The columns are as they were written then ([Reading the convergence columns](#reading-the-convergence-columns)). The table counts findings of every severity, so it does not compare with the baseline's serious-defect rows, and one day says nothing about rework, active time or production escapes. Both projects have the same author and a common loop lineage. A Python project without CI never exercised the dependency check (npm lock files only) or the CI checks.

A third project, by the same author, covered those the same day with init and one cycle: TypeScript, an npm lock file and two CI workflows. The dependency check read 540 lock entries and listed 53 known advisories, all but one in the build chain and that one not reachable in the project; it refused none and left none unmeasured. The CI checks stopped no commit; a commit that only added a permissions block passed, as it should, and the doctor's warning on the default token went away. mutate's parse check, given esbuild, read .ts and .tsx mutants with none invalid. Numbers for the cycle: real escapes 5, fix-introduced 3, pre-existing 9, gate-caught 2; new classes by round 4 and 0.

## Reading the convergence columns

Source: the closing handoffs and the surviving ledgers of cycles 1 to 15 (cycles 1-15, kept outside this repository).

The first 15 cycles on Ennyn itself wrote four numbers. Their sums, read from the 15 closing handoffs, are 438, 407, 321 and 178. The handoffs are working notes kept outside this repository, so these sums cannot be recounted from it. The columns changed after that. By the research's reading of the handoffs, a judgement and not a count of rows, all 438 "real escapes" were caught by a reviewer before the commit, so they had not escaped the loop; and what each column held had moved from cycle to cycle. Each column now has one definition, in `plugin/skills/cycle/report-formats.md`, and each finding lands in one column. The numbers already written, here and in the handoffs, stay as they are. A new cycle compares with them this way:

| Written then | Sum, 15 cycles | Written now | How to compare |
|---|---|---|---|
| real escape | 438 | found in review | Side by side, as hand counts (below): both count new code a reviewer stopped. The old definition also named CI and production. A CI job that stops a defect before it lands is now a gate; a job on the default branch after the push, and production, are the next cycle's row, reading escaped old. |
| fix-introduced | 407 | fix-introduced | Close. A fix's defect that the author's own reading or an ad hoc run caught could sit in gate-caught then and is fix-introduced now: take those rows out to compare. A defect of a fix that had already landed now counts by age: `pre-existing`, gate-caught only if a gate found it in the cycle that wrote it. |
| pre-existing | 321 | pre-existing + escaped past commit new + escaped past commit old | Add the three. On its own, pre-existing now covers only code whose tree held no Ennyn config. |
| gate-caught | 178 | gate-caught | Not directly: see below. |

The two columns differ in both directions.

- Layers that are no gate. Cycles 4 and 9 already name mutation catches, and cycle 9 the author's own tests; cycles 10 and 11 list them with the author's reading, and cycle 15 with ad hoc differential runs. The new column keeps mutation runs and tests that stay in the repository and drops the other two. To compare, add back from the ledger the rows with `caughtBy` `author-reading` or `measurement` that reach line 4 or line 6 of the table in `report-formats.md`.
- Mutation runs. In cycles 12 to 14 the handoffs keep them outside gate-caught: cycle 12 lists them apart, cycles 13 and 14 not at all. The new column holds them, so to compare with those cycles also take out the rows with `caughtBy` `gate:mutation`.
- Some old defects. A new gate or record that found old defects was counted as gate-caught in cycles 11 (3), 12 (11) and 14 (1), as pre-existing in cycles 5, 6 and 14 (5 of 22 in one task), and not at all in cycle 13 (172 places, five nodes). Now they always count by age.

So the rise in the gate's share of findings, gate-caught over gate-caught + real escape + fix-introduced, from 10% in cycles 1-4 to 29% in cycles 12-15, is not a rise of the new column. Counting only the catches a handoff names to a gate in the repository, and leaving out mutation runs and the author's new tests as well, gives about 8% and 13%, a judgement of ±30%, and most of that rise rests on cycle 12's one record. The new column is neither of these numbers.

All 15 cycles are hand counts. Rechecked against the ledgers that survive, cycle 4 matched, cycle 10 was about 1% apart, and cycle 15's real escapes moved 18%, from 39 to 46. The catches named in a handoff do not always add up either: cycle 8's sum to 5 against 4 written, cycle 9's to 8 against 9. Duplicates were removed only from cycle 10 (10, 13 and 29 in cycles 10 to 12), and cycle 12's gate-caught holds 6 timing failures under load.

The fifth column starts empty. The 321 cannot be split by age: the rows of those cycles record no commit for the defective line. The age rule asks whether a tree held the config, not whether a cycle wrote the line. So a config moved in or committed late reads as pre-existing, while the lines of the commit that adds the config, and old work rebased or squashed in after it, read as through the loop. A report with no such column reads as unreported, not as 0, and a report's `real escape` label reads as `found in review` (`plugin/metrics/convergence.mjs`). An old block's gate-caught reads as written, under its old meaning: a block that says `real escape`, or has no fifth column, is an old one.

## Does it work yet?

Source: `node test/evidence-history.mjs 16 57` (the table and the lines under it), `node scripts/ennyn.mjs convergence` (one cycle at a time, given its start), `node scripts/ennyn.mjs classes`, `node scripts/ennyn.mjs rework`.

Partly. Ennyn has run its loop on itself since its findings ledger began (`.ennyn/findings.jsonl`, the first band below), and every finding since then is a row of it. Counted by the rules a cycle's report uses, the rows say that a cycle seldom lands a defect it then finds itself. They also say that defects in code the loop landed keep turning up in later cycles, that fixes still make about a quarter of new code's defects, and that no class of defect has gone away. Whether rework fell is not measured. Every figure is in the block below, printed by a script; the text around it names none.

<!-- evidence-history 16 57 -->
| Cycles | Tasks | Found in review | Fix-introduced | Gate-caught | Escaped past commit, new | Escaped past commit, old | Of them, born since cycle 16 began | Pre-existing | New code's defects | Of them, made by a fix | New code's defects per task | New classes, round 1 / 2 / 3+ |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 16-19 | 22 | 324 | 140 | 211 | 0 | 53 | 3 | 38 | 792 | 170 (21%) | 36.0 | 17 / 6 / 0 |
| 20-29 | 45 | 211 | 126 | 101 | 2 | 83 | 71 | 1 | 492 | 152 (31%) | 10.9 | 91 / 17 / 0 |
| 30-39 | 25 | 84 | 48 | 67 | 1 | 24 | 12 | 0 | 229 | 70 (31%) | 9.2 | 48 / 18 / 0 |
| 40-49 | 14 | 53 | 23 | 23 | 0 | 19 | 13 | 0 | 113 | 25 (22%) | 8.1 | 52 / 10 / 0 |
| 50-57 | 27 | 70 | 22 | 32 | 0 | 55 | 41 | 11 | 136 | 31 (23%) | 5.0 | 40 / 7 / 0 |
| **16-57** | 133 | 742 | 359 | 434 | 3 | 234 | 140 | 50 | 1,762 | 448 (25%) | 13.2 | 248 / 58 / 0 |

- Escaped past commit, new, by cycle: cycle 24, cycle 25, cycle 33.
- Old escapes born since cycle 16 began, by the type of the commit each row names as its fix: 16-19: 3 naming no fixing commit · 20-29: 36 of 38 under `fix:` (fix 36, test 2), 33 naming no fixing commit · 30-39: 1 of 4 under `fix:` (chore 1, feat 1, fix 1, test 1), 8 naming no fixing commit · 40-49: 1 of 7 under `fix:` (test 4, docs 2, fix 1), 6 naming no fixing commit · 50-57: 0 of 24 under `fix:` (feat 17, test 5, docs 1, refactor 1), 17 naming no fixing commit.
- Defects a fix made per finding found in review, by band: 0.43, 0.60, 0.57, 0.43, 0.31 by the fix-introduced column; 0.52, 0.72, 0.83, 0.47, 0.44 by source (made by a fix, whatever caught it).
- Rows of review round 3 or later: 17, in cycles 16, 17, 18, 20, 26.
- Class registry at cycle 57's closing (e9dd7d3): 60 classes, 46 open, 14 partial.
- Classes with a gate beyond a written rule or advice, landed by cycle 57: 18. Found again in new code in a later cycle than their first such gate: 16 of 18 classes, in 979 rows, 107 of them caught by a gate. Not found again: `foreign-text-in-template` (gate in cycle 50), `test-built-on-assumption` (gate in cycle 54).
- Rework, 2026-10-18 to 2026-10-31 in UTC days: 29 of 86 commits had lines a `fix:` commit changed within 7 days (33.7%).
- Rework, 2026-11-01 to 2026-11-10 in UTC days: 9 of 64 commits had lines a `fix:` commit changed within 7 days (14.1%).
- Rework, 2026-11-11 to 2026-11-18 in UTC days: 1 of 46 commits had lines a `fix:` commit changed within 7 days (2.2%).
<!-- /evidence-history -->

The columns up to Pre-existing are those of `plugin/skills/cycle/report-formats.md`. A task here is a graph node or an audit with at least one row. New code's defects are the rows whose source is a first write or a fix, whatever caught them; made by a fix are those a fix brought in. The repository keeps no record of when a cycle started, so the script reads it from the ledger: the commit before the earliest commit of the main line that a row of the cycle names. Set against the blocks the closings wrote at the time, kept outside this repository, the recount matches them but in one cycle, where a row added at a later closing moved one finding to gate-caught and one class out of round one.

**What holds**

- **A cycle seldom lands a defect it finds itself.** Escaped past commit, new, counts code a cycle landed and then found wrong in the same cycle, with no gate catching it. Its line above names a handful of rows, none in the later cycles.
- **Fewer defects per task.** New code's defects per task fell from the first band to the last. Part of that is the loop; part is smaller tasks and fewer reviewers (see the limits).

**What does not, yet**

- **Landed code keeps turning out wrong.** Escaped past commit, old, counts defects found in code that was already in the tree, with Ennyn's config, when their cycle began. Most of them are in code the loop itself landed, and every band has some. They were found later, by an audit, a new gate or a reviewer reading nearby. The column counts what was found, not what is left.
- **Fixes still make defects.** A fix made about a quarter of new code's defects over all cycles. By band the share was lower in the forties and fifties than in the twenties and thirties, and flat between those two.
- **Two rounds do not exhaust a change.** Round two still named new classes in every band. Review has stopped at two rounds since before the ledger began (`review.maxRounds`); the third rounds on the line above ran under a brief's third-round exception, all in early cycles, and named no class the first two had not. Too few ran for the later bands' zero to be a measurement. The round counts are first namings within each cycle, summed over cycles, so one class can count in many cycles, beside a registry far smaller than their sum.
- **Classes come back.** At the last cycle's closing the class registry had closed no class. Most of the classes with a gate beyond a written rule or advice were found again in new code after their first gate landed, and gates caught only a small part of those rows. A gate holds the shapes it can list; a class is worded wider than that, and new shapes of it keep turning up. The classes not found again got their gate only a few cycles before the end of the range.

**Not measured**

- **Rework.** The rework lines fall from range to range, but they count only lines a `fix:` commit changed. The line on old escapes by commit type shows that in the last two bands nearly all repairs of code the loop had landed went out under other types. A falling rate of `fix:` rework there says how repairs were labelled, not whether there were fewer.

**Limits**

- One maintainer, and one model family writing and reviewing. The ledger is written by the loop itself, and with no users yet no defect has come back from outside: that measure is still empty.
- The method changed while it was measured: the columns were redefined when the ledger began, reviewers and models per role changed, and most later cycles ran one task.
- Cycles differ in size, from hundreds of rows to one. The bands are tens of cycles, not equal time or equal work, and a band's sum leans on its largest cycle.
- A `test:` row counts as gate-caught only while its test file is in the tree, so a test removed later moves its rows; `test/evidence-history.test.mjs` then fails until the block above is printed again. The test also fails when the text of this section outside the block, before the second project, holds a digit. The words it uses for sizes (a handful, most, about a quarter, a small part) are read against the block by people, not by the test.

**On the second project**

Source: `docs/evidence.md#second-project`.

Three cycles ran there in one day ([Second project](#second-project)). No task needed a third round. Fixes there made 10 to 16 fix-introduced per cycle, against 14 to 20 escapes in the old sense (findings stopped in review). Relative to what review stopped, that is about as high as Ennyn's worst bands on either of its two columns (the line on defects a fix made per finding, in the block), and it sets single cycles there against band sums here. Both counts were highest in the third cycle. One day says nothing about whether escapes fall with use.

## A smaller cycle

Source: the pilot (Ennyn's own code, 2026-12-22) and a count of the findings ledger (`.ennyn/findings.jsonl`, cycles 58 to 100).

The default cycle was cut to one review and one fix pass (`cycle.depth: core`) after a pilot and a count of what the longer loop's later steps had found.

**The pilot.** Two tasks the full loop had already done in cycle 96 were done again from the same starting commit. The rules for reading the result were written down before the runs.

- **Plain:** one agent, given the outcome and none of Ennyn's method, told to test its work as it saw fit.
- **Core:** the plain agent's commit, then one fresh reviewer and one fix pass by the same author.
- **Full loop:** what cycle 96 had landed, and the tokens it had recorded; it was not run again.

Every defect the ledger held for the two tasks was tried on all three versions. Then a reviewer that did not know which version was which looked for more. A defect counted only when a script reproduced it.

| Medium or worse defects left open | Plain | Core | Full loop |
|---|---|---|---|
| Task A, the `fix-proof` command: high | 2 | 0 | 2 |
| Task A: medium | 8 | 2 | 11 |
| Task B, init's sandbox folders: high | 0 | 0 | 0 |
| Task B: medium | 0 | 0 | 1 |
| Weighted tokens, A | 1.28M | 2.00M | 6.73M |
| Weighted tokens, B | 0.58M | 0.99M | 2.61M |
| Weighted tokens, both | 1.86M | 2.99M | 9.34M |

On the same model and code, one fresh reviewer and one fix pass took task A from 10 open defects to 2 for 0.7M tokens. The full loop used about three times core's tokens and left more open on both tasks.

**What the pilot does not show**

- Two tasks, one run each, both in Ennyn's own code.
- The models differ. Plain and core ran on Opus and Sonnet 5.6, the full loop on 5.5, so part or all of the gap between plain and full may be the model. The full loop was not run on 5.6.
- Plain worked under this repository's own instruction file, tests and conventions, so it is not an agent free of Ennyn's influence.
- The full loop's brief for task A asked for a first step only.
- Core was scored after its own review, and two of the medium defects fixed there came back as cases in the scoring.
- The defects cycle 100 fixed count against the full loop, since it needed cycles 97 and 100 to find them.
- The tokens are the agents' only. The session that directs them is counted on neither side.
- One defect claimed against the full loop was not reproduced, and is not counted.

**What the later steps found.** The ledger's rows of cycles 58 to 100 (129 tasks, duplicates and refuted rows left out), medium or worse:

- Round two found 44 defects, all medium. 40 of them were made by round one's fixes, 3 were missed in the first write and 1 was older than the task.
- The 11 tasks where round one had found a high defect hold 13 of those 44, so core keeps the second round there.
- The mutation pass caught 12 of the 255 defects in new code.
- 78 defects turned up in code that had already landed.

The price of the cut is about one medium defect landing unread in every four tasks (31 over the 118 tasks with no high in round one), nearly always one a fix made. The limit of this count: the loop writes its own ledger, and the ledger holds what was found, not what was left.

→ One review and one fix pass by default; a second round on a high finding or a security surface; the impact table and the mutation pass on the paths a project marks (`plugin/skills/cycle/SKILL.md`). The full loop stays as `cycle.depth: full`.

## What the package does not do

- Add review agents or rounds: no evidence of gain without an outside signal.
- Generic checklists or pre-mortem rituals: checklist reading was no better than reading without one; there is no controlled evidence for pre-mortems in software.
- Add prose rules: a lesson becomes a mechanism or a searchable catalog entry.

## Published evidence

| Topic | Evidence | Strength |
|---|---|---|
| Repeated review rounds | A second inspection meeting did not find more defects and took longer (Porter et al., TSE 1997, 88 inspections). Multi-round LLM review: recall +0.08, false positives +62% (Song 2026, preprint). Five rounds of "improve" raised critical vulnerabilities by 37.6% (Shukla, preprint, arXiv 2506.11022). Re-inspection is mostly net positive but yields less than the first (Biffl 2001). | Experimental + opinion |
| Checklists | Checklist readers were no more effective than ad hoc readers; scenario-based reading was ~35% better (Porter, Votta, Basili 1995). | Experimental |
| Defect prevention | Causal analysis with an action team cut development defects by 54% at 0.4-0.5% of resources (Mays et al., IBM 1990). | Case study |
| Clones | About half of unintentionally inconsistent clone changes are faults (Juergens et al., ICSE 2009, 107/203). 16-46% of supplementary patches fall outside the first patch's structural dependencies (Park et al. 2016). | Case study |
| Agents miss sibling paths | In large patches the dominant failure is incomplete propagation: agents stop at edge call sites (ProMax 2026, preprint). LLM change-impact estimates are weak (Stengg 2025). | Experimental (preprint) |
| Planning | With a strong model, planning did not change accuracy and cut cost ~30% (Fan 2026). A plan fed by tool output: CodePlan 5 of 6 repositories, unplanned baseline 0 (CodePlan, FSE 2024). | Experimental |
| Heuristic rules | 17% of regexes are tested; 51% of regex fixes ship without tests; over-restrictive regexes are 3× as common as over-permissive ones (Wang & Stolee 2018, Wang et al. 2020). Property-based tests find ~50× the mutants of unit tests (Ravi & Coblenz 2025). | Case study + experimental |
| Fakes | Keeping fakes in sync with the real thing is the main difficulty (Spadini 2017/2019). 36% of agent test commits add mocks, 26% of human ones (Hora & Robbes 2026). | Case study |
| Bad fixes | 14.8-24.4% of post-release fixes are incorrect (Yin et al., FSE 2011). 29.6% of test-passing agent patches differ from the human patch, ~11% are clearly wrong (Wang, Pradel, Liu, ICSE 2026). | Case study / experimental |
| Self-correction | Without outside feedback, self-correction does not improve and sometimes degrades (Huang et al., ICLR 2024); with a reliable outside signal it helps (Kamoi et al. 2024). | Experimental |
| Long context | Reliability drops as context grows (Chroma 2025, Du 2025, NoLiMa); successful agent traces mostly stay under 20-30K tokens (Raju 2026). Multi-turn conversations: an average drop of 39% across six generation tasks, and the authors advise a new conversation that repeats the information (Laban et al. 2025). | Experimental |
| Instruction density | At 500 instructions the best model followed 68% (IFScale 2025). Context files add no significant success and raise cost by more than 20% (Gloaguen et al. 2026). | Experimental |
| AI and delivery | AI amplifies: without strong tests and small batches, instability rises (DORA 2025). Review time +441% (Faros 2026). | Survey / case study |

Practitioners point the same way: a short instruction file with rules moved into lints and tests (OpenAI harness engineering), few review rounds focused on correctness (Stripe, Every, Claude Code Review), one writer with independent readers (Cognition), retiring learned rules (Every, Cursor Bugbot, beads), fast checks at commit and heavy gates later with small batches (Google presubmit/postsubmit, DORA). No other team or product was found that measures how often defect classes repeat. The tools themselves, and what Ennyn took from each, are in [related-work.md](related-work.md).

## Open questions

- The review cap, finding schema and impact table were first used on a second project (above): three cycles with no third round needed and one round-two regression caught by a project gate. Whether escapes stay down is not yet measured: that needs weeks, not a day.
- The rework thresholds (≥ 3 owned lines and ≥ 10% of the fix, sweeps over 15 production files and move commits skipped) were tuned on the origin project only (origin study, October 2026).
- Rules that do not fit the side-copy budget are only listed; whether subagents receive the hook in side copies was not measured.
- The `[commit-shape-allow: …]` marker checks only that a reason is given; how often it is used is not counted.
- "Works in any project" has two pieces of evidence so far, both from one author: the origin project and a second project in another language. Independent evidence comes only from other people's projects.

## Sources

- Defects and review: Porter, Siy, Toman, Votta, TSE 1997 · Porter, Votta, Basili, TSE 1995 · Biffl et al. 2001 · Mays et al., IBM Systems Journal 1990 · Fagan 1976 · Juergens et al., ICSE 2009 · Yin et al., FSE 2011 · Park et al., MSR 2012 / EMSE 2016 · Wang, Pradel, Liu, ICSE 2026 (arXiv 2503.15223) · Huang et al., ICLR 2024 · Kamoi et al., TACL 2024 · Song, arXiv 2603.16244 · Shukla, arXiv 2506.11022 · Sadowski et al., CACM 2018.
- Agents and context: Laban et al., arXiv 2505.06120 · Du et al., arXiv 2510.05381 · Gloaguen et al., arXiv 2602.11988 · IFScale, arXiv 2507.11538 · Chroma, "Context Rot" 2025 · Raju, arXiv 2602.16069 · Fan, arXiv 2609.20804 · CodePlan, FSE 2024 · ProMax, arXiv 2608.09802 · Stengg, arXiv 2512.19481 · Hora & Robbes, MSR 2026 (arXiv 2602.00409).
- Testing: Spadini et al., MSR 2017 / EMSE 2019 · Ravi & Coblenz, OOPSLA 2025 · Wang & Stolee, FSE 2018 · Wang et al., MSR 2020 · Petrović et al., ICSE 2021 · Zimmermann et al., ICSE 2004.
- Process: DORA 2025 · METR 2025, Feb 2026 · Faros 2025/2026 · GitClear 2025/2026.
- Kept records, outside this repository: the origin study (October 2026), the second- and third-project trials (2026-10-29), the closing handoffs and ledgers of cycles 1-15, and the private-text replay (2026-11-20). Each section names its source in a `Source:` line or beside the number. `test/cited-numbers.test.mjs` requires every number given as evidence on this page and in the skills to name a source: a place in the repository (a file and line, a section or a file), which it reads for the number as written, or a citation or a command, which it checks only for being there and never runs. Nearly every number on this page rests on a citation of a record kept outside the repository.
- Practitioners: Every, compound engineering · OpenAI, "Harness engineering" (Feb 2026) · Anthropic, "Effective harnesses for long-running agents" (Nov 2025), "Harness design for long-running apps" (Mar 2026), "Effective context engineering" (Sep 2025) · Stripe, Minions part 2 · Cognition, multi-agent writing · Cursor, self-driving codebases and Bugbot learned rules · Ralph (Jul 2025) · beads (Oct 2025) · BMAD v6 · GitHub Spec Kit · Kiro.
