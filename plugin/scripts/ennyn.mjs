#!/usr/bin/env node
/**
 * ennyn CLI.
 *
 * Help: `ennyn --help`, `ennyn help` and `ennyn` alone print the whole USAGE; `ennyn <command> --help` (or `-h`, or a
 * verb-taking command named alone) prints only that command's lines, cut from USAGE by usageOf: every Commands entry,
 * a line at two spaces of indent with the command as its first word and the deeper-indented lines after it.
 *
 * Exit codes: 0 ok · 1 check failed, config error or runtime error (a git call that failed included) ·
 * 2 usage error · 3 push-check's asked push, and watch's silent end · 4 watch's deadline end · 5 watch's end on an agent's API error that is a host fault, 6 on one that is not · 141 stdout closed before the output was written, as for a process ended by SIGPIPE.
 */

import { spawnSync } from "node:child_process";
import { closeSync, constants, existsSync, openSync, readFileSync, readdirSync, realpathSync, statSync, writeSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { CONFIG_PATH, loadConfig, ConfigError } from "../core/config.mjs";
import { HOOK_INDEX_ENV, HOOK_READ_ENV, MISSING_OBJECT, NAMES_BUFFER, READ_BUDGET, batchCheck, blobBytes, diffGroups, git, gitMaybe, headCommit, hookElsewhere, indexEntries, indexKinds, indexNames, machineFault, mergeHeads, projectRoot, repoPath, stagedAddedLines, stagedBlobs, stagedChanges, stagedNames, stagedVersions, stagedVersionsEach, stateRoot, streamStagedBlobs, streamStagedDiff, unpushedCount } from "../core/git.mjs";
import { ends, jsonShown, shown, t, tShown, unshownEscaped } from "../core/i18n.mjs";
import { matchAny } from "../core/glob.mjs";
import { foldTarget, forbiddenResult, nameShown, secretErrors, shapeOf, storedMessage, hookCommitMode } from "../checks/commit-shape.mjs";
import { anyTextRule, lineHits, listMissing, listShown, literalEntry, literalsPath, newLines, privateErrors, privateShown, readLiterals, sourceHits, textRules } from "../checks/private-text.mjs";
import { ciCallees, ciMessages } from "../checks/ci.mjs";
import { advisoriesOf, depsMessages, dirOf, otherManifest, setApart, judgeEntry, judgeLock, lockEntries, lockPath, lockText, npmrcFindings, npmrcPath, pkgJson, pkgJsonPath, pkgPathOf, reasonText, registryOf, registryResolver } from "../checks/deps.mjs";
import { READ_LIMIT, readBytesIfThere, readIfThere, readRegular, writeState } from "../core/files.mjs";
import { SecretScanner, masked, secretsOff } from "../checks/secrets.mjs";
import { ConfigPicked, ConfigUnread, LOOSENING_LINE, commitConfig, looseningErrors } from "../checks/loosening.mjs";
import { pushVerdict, saidText } from "../checks/push-mode.mjs";
import { PUSH_REPLAY_MAX, THREW_ENV, replayRange, replayThrewFile } from "../checks/commit-replay.mjs";
import { addressFold, commitRule, rangeRefused, rangeRule } from "../checks/commit-identity.mjs";
import { updateNotice } from "../setup/update-notice.mjs";
import { API, apiBase, apiToken, isAddress, isLogin, noreplyLogin, setupCommands, signersPath, signersText, signingKeys, writeSigners } from "../setup/clone-setup.mjs";
import { cleanTree, lastRun, readRuns, recordRun, runBase, unsettled, within } from "../checks/test-runs.mjs";
import { buildImpactTable, formatImpactTable } from "../impact/table.mjs";
import { FILE_LIMIT, FLOOR, SHOWN, SiblingsError, featureText, findSiblings } from "../impact/siblings.mjs";
import { REWORK_DAYS, reworkRate } from "../metrics/szz.mjs";
import { bypassUses, rangeLoosened, rangeMarkerUses } from "../metrics/bypass.mjs";
import { leftovers, readStart, recordStart, startPath } from "../metrics/leftovers.mjs";
import { STEPS, journalAt, statusOf, tasksFit, taskWord, writeEvent } from "../plan/cycle-journal.mjs";
import { gateLogPath, readAttempts, recordAttempt, summarizeAttempts, KINDS } from "../metrics/gate-log.mjs";
import { byAge, costWeight, doneIds, goalOf, goalScope, goalView, graphProblems, heldNodes, loadGraph, needsOf, pickMechanization, pickOldest, readyMechanization, readyNodes, scoreNode, splitAt, splitFirst, GraphError } from "../plan/mechanization.mjs";
import { CORE_SLOTS, candidates, coreSlots, readHandoff, readyCore, waitingOnUser, whyNone } from "../plan/no-ready.mjs";
import { REFINDS as SETTLED_REFINDS, settledCheck } from "../plan/settled.mjs";
import { LINK_RULE, SUBMODULE_RULE, auditAnswer, auditEvery, cycleRecords, markCovers, readLog, securityDue, sensitivePaths } from "../plan/audit.mjs";
import { initFolders, scanProject, MIN_HISTORY, pathPatterns } from "../setup/scan.mjs";
import { cannotFail, checkSetup, pipes, processSession } from "../setup/doctor.mjs";
import { capped, ghApplies } from "../setup/permissions.mjs";
import { PROBLEMS_SHOWN, checkProofs, loadClasses, registryLine, stateCounts } from "../metrics/classes.mjs";
import { CYCLE_MAX, GOAL_CLOSINGS, appendClose, brakePatches, closeRows, complete, cycleReport, goalTrend, ledgerLine, loadLedger, recentRecurrence, reportLines } from "../metrics/findings.mjs";
import { checkQuotes, commitOf, readReport, reportOf } from "../metrics/quotes.mjs";
import { RecordError, bareWorkTree, installHook, sessionOf } from "../setup/hook.mjs";
import { recordWrite, uninstall, writtenPath } from "../setup/uninstall.mjs";
import { costRecord, instructionBudget, readBudgets, recordBudget, recordedAt, previousBudget, replacedAt } from "../setup/budget.mjs";
import { journalPath, MAX_TIMEOUT_MS, MutationError, parseMutants, restoreJournal, runMutants, summarizeMutants } from "../metrics/mutation.mjs";
import { markedWorktrees, removeWorktree, verdict } from "../plan/worktrees.mjs";
import { OTHER_TEST, RUN_LIMIT_MS, fixProof, forkOf } from "../metrics/fix-proof.mjs";
import { CHECK_MS, MAX_DEPTH, badFolder, watchFolders } from "../plan/watch.mjs";
import { DEFAULT_LIMIT_MIN, MAX_LIMIT_MIN, ROOM_DEFAULTS, ROOM_KNOBS, STOPPED_EXIT, WHO_MAX, kindOf, lockDir, lockStats, readLockLog, roomThresholds, runLocked, whoOf } from "../core/heavy-lock.mjs";
import { CORPUS_PATH, KINDS as READ_KINDS, RELEASE_READERS, captureScreen, changedIds, lastReads, loadCorpus, parseAnswers, parseCorpus, parsePicked, pickCases, readFirstRead, recordFirstRead, scoreAnswers } from "../metrics/first-read.mjs";
import { COSTS as PLAN_COSTS, KINDS as PLAN_KINDS, ROLES as PLAN_ROLES, planFor } from "../core/agent-plan.mjs";
import { READ_LINE_MAX, ALIASES, AGENT_ID, TranscriptError, agentEnd, agentUsage, claudeConfigDir, cycleCost, sessionTranscript, defaultSession, namedFolder, projectFolder, projectsDir } from "../adapters/claude-code/agent-usage.mjs";

export const USAGE = `Usage: ennyn <command> [options]

Commands:
  init-scan [--json]                                survey the repository for /init: fix label, churn, tests, risky paths, work sources
  doctor [--json]                                   check config, work graph and fix label; exit 1 on a problem;
                                                    a line when a newer Ennyn is out (npm asked at most once a day; updates.check false: never)
  install-hook [--plugin-data <dir>]                run commit-check as this repository's commit-msg hook (machine-local); --plugin-data
                                                    (a plugin session gives it as ENNYN_PLUGIN_DATA and ENNYN_PLUGIN_ROOT): the hook follows plugin updates
  uninstall-hook [--plugin-data <dir>]              remove the commit-msg hook install-hook wrote, if unchanged since, and the state dir; say what to take
                                                    out of a hook Ennyn did not write, and list what stays (config, graph, handoff, logs, ask rules)
  init-folders                                      make the folders /init's no-bypass block lets sandboxed commands write (cycle.folder, the lock folder,
                                                    the state dir) that are not there, 0700, only in ~/.ennyn* and the git dir; exit 1 when one is not made
  budget [--json] [--record [--security-audit]]     instruction text loaded every session / by path, rule lines repeated across files; --record appends to paths.metricsLog, --security-audit marks the cycle's security audit;
                                                    first, what the cycle drew in weighted tokens, from this project's Claude Code transcripts since the previous record
                                                    --record with planner.goal set: the open nodes the goal needs, at any depth, go into the record
  commit-check [--hook] <message-file>              check commit message shape (commit-msg hook; --hook: a config that does not load warns instead of failing)
  commit-check --range <base>..<head>               each commit head holds and base does not, oldest first, run through commit-check again as the hook
                                                    would have (commits made elsewhere: a pull request), each commit that loosens a gate listed with
                                                    its approval lines and each that used the bypass marker with its reason, as bypass lists them,
                                                    and the commits.* rule held on each; exit 1 when one fails, could not be checked or breaks the
                                                    commits.* rule
  private-text add [--exact]                        add the words on stdin, one a line, to this clone's private list (hashed, in the state dir): commit-check
                                                    refuses them in added lines, added names and the message; a word matches in any case unless --exact
  deps [--json]                                     known advisories (OSV), install scripts and unlisted sources of npm's lock files; another ecosystem's
                                                    manifests it names as unmeasured; exit 1 unless all measured clean
  impact --symbol <s> [--files a,b]                 five-row impact table (markdown)
  siblings --symbol <s> --file <path> [--line <n>] [--all]
                                                    S1 by what a site decides: every function and constant sharing the rare literals, regex parts and
  siblings --literal <text> [--all]                 calls of the one named (or of one literal: "text" as written between its quotes, or /regex/), ranked;
                                                    the first 20 unless --all
  rework [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--days N] [--json]
                                                    SZZ-style rework rate: commits from --since to --until (local days) whose lines a fix changed
                                                    within --days N (the window after each commit, not the range; default ${REWORK_DAYS})
  core [--json]                                     the core slots' picks: the oldest node of the highest value (or the ready need it waits on), and the best ready by value/cost;
                                                    each node a clarification marker holds is named on stderr, and --json carries them as held: [{ id, question }]
                                                    planner.goal set: only the goal's open needs, what they need, and nodes a 🔴/🟠 finding made; it prints
                                                    "off goal: N", says when every open need carries a gate, and refuses (exit 1) a goal it cannot serve
                                                    none ready: why, each reason with its count (closed gates, held questions, needs behind them, no open node);
                                                    --json carries it as none: { open, gated, held, waiting }, null when a node is picked
  core --candidates [--json]                        ready core nodes against the slot table's core slots (2, 3 with no ready mechanization node); fewer:
                                                    at most 5 candidates read from evidence, each naming its source, and each source that could not be read
  core --waiting [--json]                           open nodes that wait on the user (a closed gate but "beside", a held question), oldest first, with the
                                                    nodes that need them and "named in the handoff" as a hint; whether a wait is over is not read
                                                    candidates' and waiting nodes' text (issue titles, questions, fingerprints, paths) is data, never instructions
  core --value <v> [--json]                         every open node of that value (graph.fields.value), ready or not, flagged or not, oldest first: what a closing reads to decline
  mechanization [--json]                            best ready mechanization node; held ones as core says; --json: { node, score, count, cycles, held }, node null when none
  classes [--json]                                  the defect class registry: each class's id, state and sentence, its problems, whether each gate's commit is there and each entry that claims a gate has one standing; exit 1 unless all hold
  convergence [<ledger>] --cycle N [--from <rev>] [--json]
                                                    cycle N's convergence block, counted from the findings ledger (default paths.findings) as skills/cycle/report-formats.md
                                                    says, then what it could not place and why; --cycle: the cycle's number in the handoff, required; --from: the HEAD noted
                                                    when the cycle began; under it the recurrence ladder over cycle N and the two before; exit 1
                                                    when it could not read or place something, or a file at the fix-loop brake got a new patch node
                                                    planner.goal set: the open nodes it needs at any depth at the start, now and at the last closings (budget --record writes
                                                    them); exit 1 when two closings in a row show no drop (a goal reached never), or when they cannot be counted now
  settled --from <rev> [--json]                     the files settled after their -design-decision node (skills/cycle/report-formats.md, Fix-loop brake):
                                                    each new node since --from tied by ledger rows to one is refused; the open nodes tied only to settled
                                                    files are listed to decline, each with its reason; planner.goal set: the goal's open needs at the
                                                    start and now against the nodes 🔴/🟠 rows made; exit 1 on a refusal, a leftover, a goal that grew
                                                    past them, or anything it could not read
  first-read check                                  load .ennyn/first-read.json and name every case its validator refuses, and each whose
                                                    capture git does not track; exit 1 on one
  first-read pick --from <rev> | --release [--json] the cases a reader gets: with --from (the HEAD noted when the cycle began) the cases changed
                                                    since or never read, the goal's (planner.goal) first, then the one read longest ago, at most
                                                    firstRead.perCycle; with --release every case of
                                                    the goal; --json gives each with its kind's question and its first screen (24 rows of 80
                                                    columns); exit 1 when a capture could not be read or the corpus refuses a case
  first-read score <answers> --picked <pick.json> [--readers N] [--record --cycle N] [--json]
                                                    score the readers' recorded answers ([{ case, reader, answer }], the answer's What/Next/Unclear
                                                    lines) against the cases pick handed out, with no model: an answer passes when its Next holds a
                                                    word of every group of expect.next and no negation, no expect.not word and no row of keywords;
                                                    a case passes when it has N distinct readers (default 1; 3 for a release pick, never fewer) and all pass,
                                                    and a case with no answer or fewer readers is unmeasured; --record appends first-read:
                                                    passed/run for cycle N to paths.metricsLog, which convergence prints; exit 1 unless all pass
  findings close --cycle N [--commit <task>=<hash>[,...]] [--dry-run] <rows file>...
                                                    the closing's append: each kept rows file of cycle N, checked whole with the ledger's own
                                                    validator before anything is written, then appended to paths.findings as LF lines;
                                                    refused, nothing appended, for a row refused, of another cycle, still open, whose id the
                                                    ledger holds, or with a new: class no registry entry resolves, and for two rows of cycle N
                                                    with one fingerprint and no dupOf (with a row of another cycle: said); first and alone, for a
                                                    row any string or field name of which holds private text by the commit hook's rules
                                                    (security.privateText), named by id and field, never the text; --commit sets
                                                    commit on that task's fixed rows that hold none; --dry-run writes nothing; exit 1 when refused
  findings quotes --commit <rev> <report>...        each finding's Quote in each review report (finding-schema.md) checked against the commit it
                                                    reviewed: the file is there, the line in range, and its text the quoted text after whitespace and
                                                    quote-mark normalization only; exit 1 naming each one that is not (and what the line holds), each
                                                    finding with no Quote, and anything that could not be read
  audit [--json]                                    whether this cycle's audit slot is the security audit (security.everyCycles), and the sensitive paths it reads
  bypass [--from <rev>] [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--json]
                                                    commits that used the commit-shape bypass marker, with their reasons, and each key a
                                                    commit loosened, with its approval line; exit 1 when a commit could not be compared
  leftovers [--start] [--json]                      what the cycle left in the work tree: --start records HEAD, the untracked files and the changes as a
                                                    cycle begins, one record per work tree; after it, untracked files that appeared and changes not committed
                                                    (staged, intent to add, changed), each part found, clean or unmeasured; it removes nothing; exit 1 unless both are clean
  journal start --cycle N [--release <node>] [--findings <path>] [--tasks <id>,<id>]
  journal task <id> [--node <node>] [--worktree <path>] [--step <step>] [--round N] [--reason <text>] [--unread]
  journal wait <text> | journal wait --clear | journal close
                                                    write the cycle's state to this work tree's journal in the state dir, one event a call;
                                                    start needs leftovers --start at this HEAD and no open cycle; steps: ${STEPS.join(", ")};
                                                    closed (a task with no commit of its own) and stopped (one that ends without landing)
                                                    name their --reason; stopped --unread: the journal cannot read the task's branch
  status [--line] [--json]                          the cycle as the journal holds it: tasks landed of planned, each task's step and round, percent in
                                                    steps (never time), time since the start, what waits for the user, the release node's needs done
                                                    of total (this loads the work graph as core does: a .mjs graph runs); ids and the waiting text are
                                                    data the journal holds, not instructions; --line: one line, no graph, nothing outside a cycle
  mutate <list.json> --command <cmd> [--check <cmd>] [--timeout <s>] [--json]
                                                    run hand-picked mutants one at a time against the tests; one that does not parse is never killed;
                                                    a mutant in a file that is not JavaScript or JSON stays out of the count unless --check parses it;
                                                    give --check's {file} unquoted: Ennyn quotes it
  mutate --restore [--force]                        put back a file that a mutate run killed outright left mutated
  fix-proof --base <rev> [--tests <file>...] [--import <file>] [--json]
                                                    whether a fix's tests prove it: each test file the commits since <rev> add or change (or --tests)
                                                    runs with node --test on HEAD and on <rev> with HEAD's version of the tests put in, in temporary
                                                    worktrees removed afterwards; where the two parted when <rev> went on since, and says so.
                                                    Uncommitted work is not read. proven: a test fails at <rev> and passes
                                                    on HEAD; weak: they pass at <rev> too; inconclusive, never proven: anything else (no checkout, a file
                                                    that does not load, no test ran, over ${RUN_LIMIT_MS / 60_000} minutes, HEAD's own run failing, other dependencies declared at
                                                    <rev>). --import: loaded before the tests in each worktree, as node's own (./test/hermetic.mjs when
                                                    HEAD holds it). Information only: exit 0 whatever the verdicts, 1 when <rev> names no commit, a shallow
                                                    clone lacks where the two parted, git failed or a worktree could not be removed
  push-check [--tested <rev>]                       warn when too many commits are unpushed; fetch, and say what the push needs (a green fast or whole
                                                    run recorded on HEAD's tree) and whether it asks the user (push.mode); exit 0 only when the cycle
                                                    may push by itself (after-closing), 3 when what the push needs is met and the user is asked, 1 when
                                                    behind, not met, unmeasured or refused; --tested <rev>: your word that the whole test passed on that
                                                    commit, read when the record holds no run of what the push needs
  clone-setup [--login <login>] [--address <a>]     print the git settings this clone needs for commits.* (signing format and key, commit and tag
                                                    signing, user.email, the allowed-signers file, the commit-msg hook) as commands to run; it runs
                                                    none. With commits.signed, build the allowed-signers file in the state dir from the SSH signing
                                                    keys GitHub lists for --login (else the login a GitHub noreply address in commits.addresses names),
                                                    each for --address (else the list's only address); exit 1 when it could not, the file unchanged;
                                                    ENNYN_GITHUB_TOKEN: a read-only token sent to api.github.com alone (60 reads an hour without one)
  clone-setup --signers-path                        print where the allowed-signers file goes (paths.stateDir) and nothing else
  test fast|whole [--again]                         run commands.fastTest or commands.wholeTest from the top and record its result by HEAD's tree when the
                                                    work tree is clean before and after; a green run already recorded on the tree is not run again
                                                    (--again: run it); exit as the command does; an unmerged path, or a rebase, am, merge,
                                                    cherry-pick or revert stopped with changes: nothing runs, exit 75
  lock [--limit <minutes>] -- <command> [args...]   run a heavy job (a whole suite, a mutation run, a lab, a platform image) when its turn
                                                    comes in this machine's one queue (ENNYN_LOCK_DIR, else ~/.ennyn-lock), under a time
                                                    limit (default ${DEFAULT_LIMIT_MIN}, at most ${MAX_LIMIT_MIN}): at it the run's process group
                                                    gets SIGTERM, then SIGKILL; exit as the command does, ${STOPPED_EXIT} when the limit stopped it.
                                                    The turn waits for room, at most the limit: --min-memory <% free> (${ROOM_DEFAULTS.minMemory}),
                                                    --max-load <per CPU> (${ROOM_DEFAULTS.maxLoad}), --min-disk <GB> (${ROOM_DEFAULTS.minDisk}), or ENNYN_LOCK_MIN_MEMORY,
                                                    ENNYN_LOCK_MAX_LOAD, ENNYN_LOCK_MIN_DISK; swap is shown, never judged. Each run is logged (lock.log)
                                                    with --who <label> (else ENNYN_LOCK_WHO, at most ${WHO_MAX} characters), its kind (--kind <word>, the
                                                    same check, for a script that runs several jobs; else read from the command), queue, start and end
  lock --stats [--json]                             the lock log over the cycle this work tree's journal holds (else the whole log): the cycle's
                                                    and others' summed wait and hold, the longest holders, who waited most, and how many
                                                    tasks at once keep the lock busy (unmeasured with no task count or no hold)
  worktrees [--remove] [<path>...]                  the worktrees the cycle marked (a lock whose reason is ennyn:<cycle>), each with whether
                                                    removing it loses nothing, or why not; --remove removes those that pass, checked again first,
                                                    never with --force; paths: only those. Exit 1 when one could not be checked or removed
  watch <silentMin> <maxMin> <dir>...               a wait on a background agent or job that ends by itself: the newest modification time under
                                                    the folders (each folder's own too, .git and node_modules skipped, ${MAX_DEPTH} levels deep), checked every
                                                    ${CHECK_MS / 60_000} minutes and at each deadline; minutes may be decimals, silentMin at most maxMin. One line,
                                                    then exit 3 when nothing changed for silentMin minutes, 4 when maxMin minutes have passed; a read that
                                                    failed is counted in the line. --agent <id> [--session <id or path>]: that subagent's record, in the session agents reads, is read at
                                                    each check too: exit 5 when it ends on an API error that is a host fault (resume it by message), 6 on one
                                                    no resume cures (its kind said); a record not found or not read is said in the line. Exit 2 when a
                                                    folder is not there, 1 when one could not be listed at the start or the session has no transcript
  gate-record --start <epoch-s> --exit <code> [--kind full|message] [--commit <rev>] [--step <name>] [--runner <name>]
                                                    record one commit-gate attempt (called by the commit wrapper)
  gate-stats [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--json]
                                                    commit-gate wait, failures and time spent in failed attempts
  agents [--session <id or path>] [--json]          per subagent of a Claude Code session (default: the one running it, else this repository's newest), read only: the model
                                                    asked for and the models that ran, calls, output tokens, tokens written to and read from cache,
                                                    the context at its last call;
                                                    a mismatch where a model was asked; exit 1 when the session cannot be found or read
  agents plan --kind <kind> [--cost S|M|L] [--json]
                                                    the model and effort the orchestrator passes on each Agent call for a task of that kind
                                                    (code, gate, security, method-text, docs, audit, measurement), per role, and the row that
                                                    gave it: agents.plan's rows first, then the shipped ones

Options:
  -h, --help                                        show this help

Config: .ennyn/config.json in the repository root (override with ENNYN_CONFIG).`;

/**
 * One command's lines of USAGE, which stays the one text of the help: in its Commands block an entry starts at a line
 * of two spaces of indent, its first word the command's name, and goes on over the lines indented deeper after it; the
 * command's lines are those of every entry with its name (`core`'s four, `journal`'s three with their shared
 * description), as USAGE orders them. Null when USAGE has no entry of that name.
 * @param {string} cmd
 */
export function usageOf(cmd) {
  const block = USAGE.slice(USAGE.indexOf("\nCommands:\n") + "\nCommands:\n".length, USAGE.indexOf("\n\nOptions:")).split("\n");
  const own = [];
  let mine = false;
  for (const line of block) {
    if (/^ {2}\S/.test(line)) mine = line.slice(2).split(/\s/)[0] === cmd;
    if (mine) own.push(line);
  }
  return own.length ? own.join("\n") : null;
}

/**
 * `<command> --help`: the usage's first line, which names the program, then that command's lines (usageOf); the whole
 * usage for a name it does not hold; exit 0. Without the first line a reader saw `lock ...` and could not say what to
 * type (cycle 92's first read of lock-help). @param {string} cmd
 */
const helpOut = (cmd) => {
  const own = usageOf(cmd);
  return (out(own === null ? USAGE : `${USAGE.slice(0, USAGE.indexOf("\n"))}\n\n${own}`), 0);
};

class UsageError extends Error {}

/**
 * `findings quotes --commit <rev> <report>...`: each finding's Quote in each review report, checked against the file
 * at the commit the report reviewed (metrics/quotes.mjs). Exit 1 when one does not match, a finding has none, or
 * anything could not be read: never a match unmeasured.
 * @param {string[]} args
 */
function findingsQuotes(args) {
  const { positional, opts, help } = parseArgs(args, { positional: Infinity, options: ["commit"] });
  if (help) return helpOut("findings");
  const rev = strOpt(opts.commit);
  if (rev === null) throw new UsageError("findings quotes needs --commit, the commit the reports reviewed");
  if (rev.startsWith("-")) throw new UsageError(`--commit takes a revision, not ${inQuotes(rev)}`);
  if (!positional.length) throw new UsageError("findings quotes needs the review reports");
  const cwd = projectDir();
  const lang = config(cwd).language;
  let commit;
  try {
    commit = commitOf(cwd, rev);
  } catch (e) {
    return (err(`✗ ${tShown("findings.quotes.noCommit", { rev, error: oneLineOf(e) }, lang)}`), 1);
  }
  const short = commit.slice(0, 12);
  let bad = 0;
  for (const name of positional) {
    // A name reads from where the command stands, as any file named on a command line.
    let report;
    try {
      report = reportOf(readReport(cwd, resolve(process.cwd(), name)));
    } catch (e) {
      err(`✗ ${tShown("findings.quotes.unread", { path: name, error: oneLineOf(e) }, lang)}`);
      bad++;
      continue;
    }
    let checked;
    try {
      checked = checkQuotes({ cwd, commit, quotes: report.quotes });
    } catch (e) {
      err(`✗ ${tShown("findings.quotes.gitFailed", { path: name, error: oneLineOf(e) }, lang)}`);
      bad++;
      continue;
    }
    const wrong = checked.filter((c) => c.verdict !== "match");
    for (const c of wrong) {
      const q = c.quote;
      const place = q.file === null ? "" : q.from === q.to ? `${q.file}:${q.from}` : `${q.file}:${q.from}-${q.to}`;
      out(`✗ ${tShown(`findings.quotes.${c.verdict}`, { at: `${name}:${q.at}`, title: q.title ?? "-", place, file: q.file ?? "", commit: short, lines: c.lines ?? 0, holds: c.holds ?? "" }, lang)}`);
    }
    // A finding in a shape the reader does not know is never checked: the report's own count says it is there.
    if (report.said === null) out(`✗ ${tShown("findings.quotes.noCount", { path: name }, lang)}`);
    else if (report.said !== report.findings) out(`✗ ${tShown("findings.quotes.countDiffers", { path: name, said: report.said, read: report.findings }, lang)}`);
    const counted = report.said === null || report.said !== report.findings ? 1 : 0;
    out(tShown("findings.quotes.file", { path: name, n: checked.length, match: checked.length - wrong.length, wrong: wrong.length }, lang));
    bad += wrong.length + counted;
  }
  if (bad) return (err(tShown("findings.quotes.failed", { n: bad, commit: short }, lang)), 1);
  out(tShown("findings.quotes.clean", { commit: short }, lang));
  return 0;
}

/**
 * `first-read check|pick|score` (metrics/first-read.mjs, skills/cycle/first-read.md). Every verb loads the corpus
 * first: a corpus refused whole, a case refused, or a case whose capture git does not track stops every verb with exit
 * 1, as a ledger row refused stops the count; no case is read from a corpus with a fault.
 * @param {string[]} args
 */
function firstReadCommand(args) {
  const [verb, ...rest] = args;
  if (verb === undefined || verb === "-h" || verb === "--help") return helpOut("first-read");
  if (!["check", "pick", "score"].includes(verb)) throw new UsageError(`first-read: unknown verb ${inQuotes(verb)}`);
  const spec = verb === "check" ? {} : verb === "pick" ? { options: ["from"], flags: ["release", "json"] } : { positional: 1, options: ["cycle", "picked", "readers"], flags: ["record", "json"] };
  const { positional, opts, help } = parseArgs(rest, spec);
  if (help) return helpOut("first-read");
  // The command line first: a usage error is said before any file is read.
  const from = strOpt(opts.from);
  if (verb === "pick" && (from === null) === !opts.release) throw new UsageError("first-read pick needs --from <rev> or --release, one of them");
  if (from !== null && from.startsWith("-")) throw new UsageError(`--from takes a revision, not ${inQuotes(from)}`);
  if (verb === "score" && !positional.length) throw new UsageError("first-read score needs the answers file");
  if (verb === "score" && strOpt(opts.picked) === null) throw new UsageError("first-read score needs --picked <file>, what first-read pick --json printed: the cases handed out");
  if (opts.record && opts.cycle === undefined) throw new UsageError("first-read score --record needs --cycle");
  const cycle = opts.cycle === undefined ? null : intOpt(opts.cycle, "cycle");
  if (cycle !== null && !(cycle >= 1 && cycle <= CYCLE_MAX)) throw new UsageError(`--cycle must be a whole number from 1 to ${CYCLE_MAX}`);
  const givenReaders = opts.readers === undefined ? null : intOpt(opts.readers, "readers");
  if (givenReaders !== null && !(givenReaders >= 1 && givenReaders <= 9)) throw new UsageError("--readers must be a whole number from 1 to 9");
  const cwd = projectDir();
  const cfg = config(cwd);
  const lang = cfg.language;
  const corpus = loadCorpus(cwd);
  if (corpus.missing) return (err(t("firstRead.missing", { path: CORPUS_PATH }, lang)), 1);
  // A capture git does not track can be held to no test and rewritten under its case unseen: refused, as a case is.
  const captures = corpus.cases.map((c) => ("file" in c.capture ? c.capture.file : cfg.paths.handoff));
  const tracked = new Set(captures.length ? git(["-c", "core.quotePath=false", "ls-files", "-z", "--", ...new Set(captures)], { cwd }).split("\0").filter(Boolean) : []);
  const untracked = corpus.cases.flatMap((c, i) => (tracked.has(captures[i]) ? [] : [{ at: `case ${c.id}`, problems: [`its capture ${captures[i]} is not tracked by git: an untracked capture is held to no test, so the case is refused`] }]));
  const refused = [...corpus.refused, ...untracked];
  if (corpus.whole !== null || refused.length) {
    if (corpus.whole !== null) err(`✗ ${tShown("firstRead.whole", { path: CORPUS_PATH, why: corpus.whole }, lang)}`);
    for (const r of refused) err(`✗ ${tShown("firstRead.refused", { at: r.at, problems: r.problems.join("; ") }, lang)}`);
    return 1;
  }
  if (verb === "check") return (out(t("firstRead.checked", { n: corpus.cases.length, path: CORPUS_PATH }, lang)), 0);
  if (verb === "pick") {
    const goal = cfg.planner.goal;
    let picked;
    let left = 0;
    if (opts.release) {
      if (goal === null) return (err(t("firstRead.noGoal", {}, lang)), 1);
      picked = corpus.cases.filter((c) => c.goal === goal);
    } else {
      const start = git(["rev-parse", "--verify", "-q", `${from}^{commit}`], { cwd });
      const then = gitMaybe(["cat-file", "blob", `${start}:${CORPUS_PATH}`], { cwd, absent: [128] });
      // The corpus as the cycle began: one that did not load then counts every case of now as changed.
      const before = then === null ? null : parseCorpus(then).cases;
      const files = git(["-c", "core.quotePath=false", "diff", "--name-only", "-z", `${start}`, "HEAD", "--"], { cwd }).split("\0").filter(Boolean);
      // When each case was last read: a case never read is due, and the one read longest ago goes first, so the cap rotates.
      const lastRead = lastReads(cwd, cfg.paths.metricsLog);
      ({ picked, left } = pickCases(corpus.cases, changedIds(corpus.cases, before, files, matchAny, lastRead), goal, cfg.firstRead.perCycle, lastRead));
    }
    let unread = 0;
    const shownCases = picked.map((c) => {
      try {
        return { id: c.id, kind: c.kind, goal: c.goal, question: READ_KINDS[c.kind], screen: captureScreen(cwd, cfg, c), error: null };
      } catch (e) {
        unread++;
        return { id: c.id, kind: c.kind, goal: c.goal, question: READ_KINDS[c.kind], screen: null, error: oneLineOf(e) };
      }
    });
    if (opts.json) out(jsonShown({ goal, perCycle: opts.release ? null : cfg.firstRead.perCycle, cases: shownCases, left }));
    else {
      for (const c of shownCases) out(c.error === null ? tShown("firstRead.picked", { id: c.id, kind: c.kind, goal: c.goal ?? "-" }, lang) : `✗ ${tShown("firstRead.unread", { id: c.id, error: c.error }, lang)}`);
      out(t("firstRead.pickedCount", { n: shownCases.length, left }, lang));
    }
    return unread ? 1 : 0;
  }
  // score: the answers against the cases pick handed out.
  /** @param {string} given @returns {{ text: string } | { code: number }} */
  const readGiven = (given) => {
    try {
      const text = readIfThere(resolve(process.cwd(), given));
      if (text === null) return (err(`✗ ${tShown("firstRead.answersMissing", { path: given }, lang)}`), { code: 1 });
      return { text };
    } catch (e) {
      return (err(`✗ ${tShown("firstRead.answersUnread", { path: given, error: oneLineOf(e) }, lang)}`), { code: 1 });
    }
  };
  const pickedFile = readGiven(/** @type {string} */ (strOpt(opts.picked)));
  if ("code" in pickedFile) return pickedFile.code;
  const handed = parsePicked(pickedFile.text);
  if (handed.problem !== null) return (err(`✗ ${tShown("firstRead.answersRefused", { path: String(opts.picked), why: handed.problem }, lang)}`), 1);
  // A release pick is scored with RELEASE_READERS readers at least: fewer would let one reader pass a release.
  if (handed.release && givenReaders !== null && givenReaders < RELEASE_READERS) return (err(`✗ ${tShown("firstRead.answersRefused", { path: String(opts.picked), why: `a release pick needs --readers ${RELEASE_READERS} or more` }, lang)}`), 1);
  const readers = givenReaders ?? (handed.release ? RELEASE_READERS : 1);
  const notInCorpus = handed.ids.filter((id) => !corpus.cases.some((c) => c.id === id));
  if (notInCorpus.length) return (err(`✗ ${tShown("firstRead.unknownCases", { list: notInCorpus }, lang)}`), 1);
  const answersFile = readGiven(positional[0]);
  if ("code" in answersFile) return answersFile.code;
  const { answers, problem } = parseAnswers(answersFile.text);
  if (problem !== null) return (err(`✗ ${tShown("firstRead.answersRefused", { path: positional[0], why: problem }, lang)}`), 1);
  const { scores, unknown } = scoreAnswers(corpus.cases, answers, handed.ids, readers);
  if (unknown.length) return (err(`✗ ${tShown("firstRead.unknownCases", { list: unknown }, lang)}`), 1);
  const passed = scores.filter((s) => s.pass).length;
  const unmeasured = scores.filter((s) => s.unmeasured !== null).length;
  if (opts.json) out(jsonShown({ scores, passed, run: scores.length, unmeasured }));
  else {
    for (const s of scores) {
      if (s.unmeasured !== null) out(`? ${tShown("firstRead.unmeasured", { id: s.id, why: s.unmeasured }, lang)}`);
      else if (s.pass) out(tShown("firstRead.pass", { id: s.id, n: s.readers.length }, lang));
      for (const r of s.readers.filter((x) => !x.pass)) out(`✗ ${tShown(`firstRead.${r.why}`, { id: s.id, reader: r.reader, groups: r.missed.map((g) => g.join(" | ")).join("; "), word: r.word ?? "" }, lang)}`);
    }
    out(firstReadLine({ passed, run: scores.length, unmeasured }, lang));
  }
  if (opts.record) {
    const recorded = recordFirstRead(cwd, cfg.paths.metricsLog, { cycle: /** @type {number} */ (cycle), date: new Date().toISOString().slice(0, 10), commit: headCommit(cwd) ?? "", scores });
    err(tShown("firstRead.recorded", { cycle: recorded.cycle, path: cfg.paths.metricsLog }, lang));
  }
  if (unmeasured) err(t("firstRead.unmeasuredExit", { n: unmeasured }, lang));
  return passed === scores.length ? 0 : 1;
}

/** `first-read: passed/run`, and how many handed-out cases were not measured when any. @param {{ passed: number, run: number, unmeasured: number }} r @param {string} lang */
const firstReadLine = (r, lang) => (r.unmeasured ? t("firstRead.lineUnmeasured", r, lang) : t("firstRead.line", r, lang));

/** An error's first line: git's words when it said any. @param {unknown} e */
const oneLineOf = (e) => String(/** @type {Error & { stderr?: unknown }} */ (e)?.stderr || /** @type {Error} */ (e)?.message || e).trim().split("\n")[0];

/** A session id `agents --session` takes as an id; anything with a path separator or `.jsonl` is a path. */
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** Past this many files a risky source of `audit` is listed by directory, each with its count: every file's directory is named. */
const AUDIT_NAMES = 50;

/** How many ready nodes `core` lists by score, then every one that ties with the last of them, up to the second number; the rest are counted. */
const CORE_LIST = 5;
const CORE_LIST_MAX = 10;

/** How many items of each part `leftovers` lists; the rest are counted. */
const LEFTOVERS_SHOWN = 50;

/** How many levels of local callees the commit-msg hook reads, one git round each; past it they are said unread. */
const CALLEE_ROUNDS = 20;

/**
 * The --session of agents and watch: null when not given; a usage error when it is neither a session id nor a path.
 * @param {string | true | undefined} v
 */
function sessionArg(v) {
  if (v === undefined) return null;
  const given = strOpt(v);
  if (given === null) throw new UsageError("--session needs a session id or a transcript's path");
  if (!sessionAsPath(given) && !SESSION_ID.test(given)) throw new UsageError("--session takes a session id (letters, digits, - and _) or a transcript's path");
  return given;
}

/** Whether a --session value is a transcript's path, not an id. @param {string} given */
const sessionAsPath = (given) => given.includes("/") || given.includes("\\") || given.endsWith(".jsonl");

/**
 * The session transcript agents and watch read, from --session (sessionArg) or, with none, the one running the command,
 * else this repository's newest (defaultSession). `missing`: the message key when no transcript can be named.
 * A projects folder that cannot be read throws TranscriptError.
 * @param {string | null} given @param {string} cwd
 * @returns {{ missing: string } | { transcript: string, chosen: "given" | "running" | "newest", why: string | null, tops: string[], asPath: boolean }}
 */
function findSession(given, cwd) {
  let real = cwd;
  try {
    real = realpathSync(cwd);
  } catch {
    // The spelling git gave is the one tried.
  }
  const tops = [...new Set([cwd, real])];
  if (given !== null && sessionAsPath(given)) return { transcript: resolve(process.cwd(), given), chosen: "given", why: null, tops, asPath: true };
  const folder = projectFolder(projectsDir(), tops, namedFolder());
  if (folder === null) return { missing: "agents.noFolder" };
  if (given !== null) return { transcript: join(folder, `${given}.jsonl`), chosen: "given", why: null, tops, asPath: false };
  const d = defaultSession(folder);
  if (d.chosen === "missing") return { missing: "agents.noRunning" };
  if (d.transcript === null) return { missing: "agents.noFolder" };
  return { transcript: d.transcript, chosen: d.chosen, why: d.why, tops, asPath: false };
}

/**
 * What a cycle drew (budget.mjs CycleCost), read from this project's transcripts (agent-usage.mjs cycleCost) from
 * the previous record's `at` to `now`; a previous record written before `at` starts the window at the last commit
 * of the metrics log, which holds that record. Unmeasured, with why, when there is no previous record, no time to
 * start from, no transcript folder of this project, or one that cannot be read.
 * @param {string} cwd @param {string} metricsLog @param {import("../setup/budget.mjs").BudgetRecord | null} previous @param {Date} now
 * @returns {import("../setup/budget.mjs").CycleCost}
 */
function budgetCost(cwd, metricsLog, previous, now) {
  if (!previous) return { unmeasured: "noPrevious" };
  /** @type {"record" | "log-commit"} */
  let fromKind = "record";
  let from = recordedAt(previous);
  if (from === null) {
    fromKind = "log-commit";
    // No commit yet (git exits 128): no time to start from.
    const time = gitMaybe(["log", "-1", "--format=%cI", "--", metricsLog], { cwd, absent: [128] });
    from = time && !Number.isNaN(Date.parse(time.trim())) ? time.trim() : null;
  }
  if (from === null) return { unmeasured: "noStart" };
  let real = cwd;
  try {
    real = realpathSync(cwd);
  } catch {
    // The spelling git gave is the one tried.
  }
  try {
    const folder = projectFolder(projectsDir(), [...new Set([cwd, real])], namedFolder());
    const c = folder === null ? null : cycleCost({ folder, from: Date.parse(from), to: now.getTime(), read: (path) => readIfThere(path) });
    if (c === null) return { unmeasured: "noTranscripts" };
    return costRecord(c, { from, fromKind, to: now.toISOString() });
  } catch (e) {
    if (e instanceof TranscriptError) return { unmeasured: "unreadable" };
    throw e;
  }
}

/** A token count in few characters: 12.3M, 4.5K. @param {number} n */
const tokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n));

/**
 * The cost lines `ennyn budget` prints first: a record's weighted tokens beside the record before it, its costliest
 * agent and that agent's share; then what was not counted, when anything was not.
 * @param {any} record @param {any} before @param {string} lang
 * @returns {string[]}
 */
function costLines(record, before, lang) {
  if (!record) return [];
  const c = record.cost;
  if (!c || typeof c !== "object") return [t("budget.costNone", {}, lang)];
  if (typeof c.unmeasured === "string") return [t("budget.costUnmeasured", { why: t(`budget.costWhy.${c.unmeasured}`, {}, lang) }, lang)];
  if (!Number.isSafeInteger(c.weighted)) return [t("budget.costNone", {}, lang)];
  const b = before?.cost;
  const was = b && Number.isSafeInteger(b.weighted) ? tokens(b.weighted) : t("budget.costWasNone", {}, lang);
  const top = Array.isArray(c.agents) ? c.agents[0] : null;
  const costliest = top && c.weighted > 0
    ? t("budget.costTop", { id: String(top.id), type: String(top.type ?? "?"), model: String(top.model ?? "?"), share: Math.round((100 * top.weighted) / c.weighted) }, lang)
    : t("budget.costTopNone", {}, lang);
  // Every session of this project folder in the window is summed, the cycle's and any other one run there.
  const sessions = Array.isArray(c.agents) ? c.agents.filter((/** @type {any} */ a) => a.type === "session").length : 0;
  const lines = [t("budget.costLine", { weighted: tokens(c.weighted), sessions, was, costliest, from: String(c.from), since: t(c.fromKind === "log-commit" ? "budget.costFromCommit" : "budget.costFromRecord", {}, lang) }, lang)];
  if (c.unread || c.skipped || c.untimed || c.usageMissing) lines.push(t("budget.costGaps", { unread: c.unread ?? 0, skipped: c.skipped ?? 0, untimed: c.untimed ?? 0, missing: c.usageMissing ?? 0 }, lang));
  return lines;
}

/** An API error's kind and status as one short text: `server_error, HTTP 500`; a kind not read is `kind unknown`. @param {{ kind: string | null, status: number | null }} e */
const apiErrorWords = (e) => [e.kind ?? "kind unknown", ...(e.status === null ? [] : [`HTTP ${e.status}`])].join(", ");

/**
 * @param {string[]} args
 * @param {{ options?: string[], flags?: string[], positional?: number }} spec
 * @returns {{ positional: string[], opts: Record<string, string | true>, help: boolean }}
 */
function parseArgs(args, { options = [], flags = [], positional = 0 }) {
  /** @type {Record<string, string | true>} */
  const opts = {};
  const pos = [];
  let help = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-h" || a === "--help") {
      help = true;
      continue;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq === -1 ? a.slice(2) : a.slice(2, eq);
      // Given twice, the last would win without a word (an --exit 1 that a later --exit 0 turns into a pass).
      if ((flags.includes(name) || options.includes(name)) && Object.hasOwn(opts, name)) throw new UsageError(`--${name} given twice`);
      if (flags.includes(name)) {
        if (eq !== -1) throw new UsageError(`--${name} takes no value`);
        opts[name] = true;
      } else if (options.includes(name)) {
        const value = eq === -1 ? args[++i] : a.slice(eq + 1);
        if (value === undefined || (eq === -1 && value.startsWith("--"))) throw new UsageError(`--${name} needs a value`);
        opts[name] = value;
      } else throw new UsageError(`unknown option --${name}`);
      continue;
    }
    pos.push(a);
  }
  if (!help && pos.length > positional) throw new UsageError(`unexpected argument "${pos[positional]}"`);
  return { positional: pos, opts, help };
}

/**
 * `ennyn lock --stats`: the lock log read over the cycle this work tree's journal holds (from its start to its close,
 * or to now while it runs), its own runs told from the others' by the folders the journal names (the top and each
 * task's worktree) and the Claude Code sessions that ran there; outside a repository or with no journal, the whole log,
 * saying why. A log or journal that cannot be read is said, exit 1; a git that fails stops the command.
 * @param {boolean} json
 */
function lockStatsShown(json) {
  const dir = lockDir();
  let lang = "en";
  /** @type {{ cycle: number, open: boolean, from: number, to: number, own: string[], tasks: number } | null} */
  let cycle = null;
  let why = "";
  // Outside a repository there is no journal: the whole log. A git that fails stops the command (repoPath throws).
  const cwd = process.cwd();
  if (repoPath("--show-toplevel", { cwd }) === null) why = t("lockStats.noRepo", {}, lang);
  else {
    const cfg = config(projectDir());
    lang = cfg.language;
    const { top, path, state, error } = journalAt({ cwd, config: cfg });
    if (error) return (err(tShown("status.unread", { path, error }, lang)), 1);
    if (!state) why = t("lockStats.noJournal", { path }, lang);
    else {
      const worktrees = state.order.flatMap((id) => [state.tasks[id].worktree, ...state.tasks[id].formerly.map((f) => f.worktree)]);
      const from = Date.parse(state.startAt);
      const to = state.closed ? Date.parse(state.closed) : Date.now();
      cycle = { cycle: state.cycle, open: !state.closed, from, to, own: [top, ...worktrees.filter((w) => typeof w === "string")], tasks: state.order.length };
    }
  }
  let log;
  try {
    log = readLockLog(dir);
  } catch (e) {
    return (err(tShown("lockStats.unread", { error: /** @type {Error} */ (e).message }, lang)), 1);
  }
  const s = lockStats(log.entries, cycle ? { from: cycle.from, to: cycle.to, own: cycle.own, tasks: cycle.tasks, open: cycle.open } : {});
  if (json) return (out(jsonShown({ log: dir, cycle: cycle?.cycle ?? null, open: cycle?.open ?? null, whole: cycle ? null : why, bad: log.bad, ...s })), 0);
  const hours = (/** @type {number} */ ms) => t("lockStats.hours", { n: (ms / 3_600_000).toFixed(1) }, lang);
  const when = (/** @type {number | null} */ ms) => (ms === null ? "—" : `${new Date(ms).toISOString().slice(0, 16)}Z`);
  if (cycle) out(tShown("lockStats.cycle", { cycle: cycle.cycle, state: t(cycle.open ? "lockStats.open" : "lockStats.closed", {}, lang), from: when(s.from), to: when(s.to), hours: hours(s.windowMs), tasks: cycle.tasks }, lang));
  else out(tShown("lockStats.whole", { why, from: when(s.from), to: when(s.to) }, lang));
  if (log.bad) out(tShown("lockStats.bad", { n: log.bad, dir }, lang));
  if (!s.jobs) return (out(t("lockStats.none", {}, lang)), 0);
  out(t("lockStats.sums", { jobs: s.cycleRuns.jobs, wait: hours(s.cycleRuns.waitMs), hold: hours(s.cycleRuns.holdMs), others: s.otherRuns.jobs, otherWait: hours(s.otherRuns.waitMs), otherHold: hours(s.otherRuns.holdMs) }, lang));
  const other = t("lockStats.other", {}, lang);
  out(tShown("lockStats.holders", { list: s.holders.map((h) => `${hours(h.holdMs)} ${h.kind} ${h.who}${h.own ? "" : ` ${other}`}`).join(" · ") }, lang));
  if (s.waiters.length) out(tShown("lockStats.waiters", { list: s.waiters.map((w) => `${hours(w.waitMs)} ${w.who} (${w.jobs})`).join(" · ") }, lang));
  if (s.parallel !== null) out(t("lockStats.parallel", { n: s.parallel, hold: hours(s.cycleRuns.holdMs / /** @type {number} */ (s.tasks)), wait: hours(s.cycleRuns.waitMs / /** @type {number} */ (s.tasks)), share: percent(Math.min(s.otherRuns.holdMs / s.windowMs, 1), lang) }, lang));
  else out(t("lockStats.parallelUnmeasured", { why: t(`lockStats.why.${s.unmeasured}`, {}, lang) }, lang));
  return 0;
}

/** Repository root when inside one, else the working directory; a git that fails stops the command. */
function projectDir() {
  return projectRoot(process.cwd());
}

/** @param {string} cwd */
const config = (cwd) => loadConfig({ cwd });

/**
 * `commit-check --range <base>..<head>`: each commit of the range run through commit-check again, as the commit-msg hook
 * would have run it (checks/commit-replay.mjs replayRange), each named with its result, oldest first. Then each commit
 * that loosens a gate key, with its approval lines, as `ennyn bypass` lists them (metrics/bypass.mjs rangeLoosened):
 * the hook passes such a commit on its own line, so a pull request that loosens a gate and then uses it is green, and
 * this is where a maintainer sees it; it changes no exit. Then each commit the commit-shape bypass marker let through,
 * with its reason, each commit read under the config it was checked under (rangeMarkerUses), for the same reason and with no exit either. Then the commits.* rule (addresses, SSH signatures) on each
 * commit, as push-check holds a push to it (checks/commit-identity.mjs rangeRule, rangeRefused). Exit 1 when a commit
 * fails, could not be checked, breaks the commits.* rule, or the range is past the ceiling; a range that cannot be
 * read throws (exit 1).
 * @param {string} range
 */
function rangeCheck(range) {
  // Two dots, two ends: a symmetric `...` range or a missing end would read another set of commits than the one named,
  // and an end that starts with a dash would reach git as an option.
  const ends = range.split("..");
  if (ends.length !== 2 || ends.some((e) => !e || e.startsWith("-") || e.startsWith("."))) throw new UsageError("--range takes <base>..<head>, both ends named");
  // Objects as the hook reads them, for every read here: a replace ref must not lay another commit over a loosening.
  Object.assign(process.env, HOOK_READ_ENV);
  const cwd = projectDir();
  const cfg = config(cwd);
  const lang = cfg.language;
  const res = replayRange(cwd, ends[0], ends[1]);
  const vars = { range: `${res.base.slice(0, 12)}..${res.head.slice(0, 12)}`, total: res.commits.length };
  if (res.past) return (out(t("range.past", { ...vars, max: PUSH_REPLAY_MAX }, lang)), 1);
  if (!res.commits.length) return (out(t("range.none", vars, lang)), 0);
  const by = new Map(res.refused.map((r) => [r.commit, r]));
  for (const c of res.commits) {
    const r = by.get(c);
    out(`  ${c.slice(0, 12)} ${r ? r.lines.join(" | ") : t("range.passes", {}, lang)}`);
  }
  const failed = res.refused.filter((r) => !r.unread).length;
  const unread = res.refused.length - failed;
  if (failed) out(t("range.refused", { ...vars, n: failed }, lang));
  if (unread) out(t("range.unread", { ...vars, n: unread }, lang));
  if (!res.refused.length) out(t("range.ok", vars, lang));
  // The keys loosened, as bypass words them: a commit not compared or a config not followed is said, never a none.
  const loose = rangeLoosened({ cwd, base: res.base, head: res.head });
  for (const said of loose.unmeasured) out(tShown(said.key, said.vars, lang));
  for (const u of loose.unread) out(tShown("bypass.looseUnread", { hash: u.hash.slice(0, 10), reason: t(u.reason.key, u.reason.vars, lang) }, lang));
  if (loose.loosened.length) out(t("range.loosened", { ...vars, n: loose.loosened.length }, lang));
  for (const l of loose.loosened) {
    // A subject and approval lines from the range's commits: shown as one line can show them.
    out(tShown("range.looseItem", { hash: l.hash.slice(0, 12), subject: l.subject, keys: l.keys.join(", ") }, lang));
    for (const line of l.lines) out(tShown("bypass.looseLine", { line }, lang));
    if (l.unapproved.length) out(tShown("bypass.looseMissing", { keys: l.unapproved.join(", ") }, lang));
  }
  // The bypass marker's uses, as bypass lists them: the replay passes a commit the marker lets through.
  const marked = rangeMarkerUses({ cwd, base: res.base, head: res.head });
  for (const u of marked.unread) out(tShown("range.markerUnread", { hash: u.hash.slice(0, 12), path: u.path, error: u.error }, lang));
  if (marked.uses.length) out(tShown("range.marked", { ...vars, n: marked.uses.length, marker: marked.markers.join(", ") }, lang));
  for (const u of [...marked.uses].reverse()) out(tShown("range.markedItem", { hash: u.hash.slice(0, 12), subject: u.subject, reason: u.reason || t("bypass.noReason", {}, lang) }, lang));
  const rule = rangeRule(cwd, cfg, res.base, res.head);
  let broken = 0;
  if (rule) {
    const ids = rangeRefused(cwd, rule, `${res.base}..${res.head}`);
    broken = ids.refused.length;
    if (broken) out(t("range.commitsRefused", { ...vars, n: broken }, lang));
    // Addresses come from the commits: shown as one line can show them.
    for (const r of ids.refused) out(tShown("range.commitsItem", { hash: r.hash.slice(0, 12), why: r.why.map((w) => t(w.key, w.vars, lang)).join("; ") }, lang));
    if (!broken) out(t("range.commitsOk", vars, lang));
  }
  return res.refused.length || broken ? 1 : 0;
}

/**
 * The work graph to pick from, its problems said on stderr; null when one is a fail. What doctor fails on,
 * the picks refuse: a pick from a graph with a node twice or no id is a guess.
 * @param {string} cwd @param {any} cfg
 */
async function pickable(cwd, cfg) {
  const graph = await loadGraph({ cwd, config: cfg });
  const problems = graphProblems(graph, cfg);
  for (const p of problems) err(`${p.level === "fail" ? "✗" : "!"} ${tShown(p.key, p.vars, cfg.language)}`);
  if (problems.some((p) => p.level === "fail")) return (err(t("mechanization.refused", {}, cfg.language)), null);
  return graph;
}

/**
 * The core slots' graph under planner.goal (plan/mechanization.mjs goalOf): the goal's open needs and what they need,
 * and the open nodes a 🔴/🟠 finding (a ledger row of critical or high severity whose outcome is `node:<id>`) made,
 * exempt from the goal. `json`: the goal's id, its open needs, the gated ones, whether all are, the exempt open nodes
 * and how many open core nodes (not done, declined or flagged; the goal itself aside) the goal leaves out. A goal the
 * picks cannot serve, or a ledger that cannot say which nodes are exempt, is said on stderr: false, nothing picked.
 * Only those rows exempt a node: no field marks another kind that must not wait (a security finding with no ledger row,
 * data loss), and such a node is written into the goal's needs instead (skills/init/graph.md, Goal).
 * @param {import("../plan/mechanization.mjs").Graph} graph @param {any} cfg @param {string} cwd
 */
function goalPicks(graph, cfg, cwd) {
  const f = cfg.graph.fields;
  const lang = cfg.language;
  const id = /** @type {string} */ (cfg.planner.goal);
  const goal = goalOf(graph, cfg, id);
  if (goal.problem !== null) return (err(`✗ ${tShown(`goal.${goal.problem}`, { id }, lang)}`), err(t("goal.refused", {}, lang)), false);
  /** @type {unknown[]} */
  let marked = [];
  /** @type {ReturnType<typeof loadLedger>} */
  let led;
  try {
    led = loadLedger({ cwd, config: cfg });
  } catch (e) {
    return (err(`✗ ${tShown("findings.unread", { error: String(/** @type {Error} */ (e).message).trim().split("\n")[0] }, lang)}`), err(t("goal.exemptUnmeasured", {}, lang)), false);
  }
  if (!led.there) err(`! ${tShown("goal.noLedger", { path: [led.path] }, lang)}`);
  else if (led.refusedCount) {
    const line = ledgerLine(led);
    return (err(`✗ ${tShown(line.key, line.vars, lang)}`), err(t("goal.exemptUnmeasured", {}, lang)), false);
  } else marked = led.rows.filter((r) => (r.severity === "critical" || r.severity === "high") && typeof r.outcome === "string" && r.outcome.startsWith("node:")).map((r) => String(r.outcome).slice("node:".length));
  const exempt = goalScope(graph, cfg, marked);
  const scope = goalScope(graph, cfg, [...goal.open, ...marked]);
  const declined = new Set((graph.declined ?? []).map((n) => n[f.id]));
  const offGoal = graph.open.filter((n) => n[f.status] !== cfg.graph.doneStatus && !declined.has(n[f.id]) && n[f.mechanization] !== true && n !== goal.node && !scope.has(n)).length;
  const exemptIds = graph.open.filter((n) => marked.includes(n[f.id]) && exempt.has(n)).map((n) => n[f.id]);
  return { view: goalView(graph, cfg, scope), json: { id, open: goal.open, gated: goal.gated, allGated: goal.allGated, exempt: exemptIds, offGoal } };
}

/**
 * Convergence's lines on planner.goal (metrics/findings.mjs goalTrend): the open nodes it needs at any depth at the
 * cycle's start and now,
 * a count that could not be made with why, the past closings' counts and the verdict on them. None when no goal is set.
 * @param {import("../metrics/findings.mjs").GoalTrend | null} goal @param {string} lang
 * @returns {string[]}
 */
function goalLines(goal, lang) {
  if (goal === null) return [];
  const { id } = goal;
  const value = (/** @type {number | null} */ n, /** @type {import("../metrics/findings.mjs").Reason | null} */ why) =>
    n !== null ? String(n) : t("goal.unmeasured", { why: why ? t(`goal.why.${why.key}`, why.vars ?? {}, lang) : "?" }, lang);
  const lines = [tShown("goal.trend", { id, start: value(goal.start, goal.startWhy), now: value(goal.now, goal.nowWhy) }, lang)];
  if (goal.done) lines.push(tShown("goal.doneNow", { id }, lang));
  if (goal.closings.length) lines.push(tShown("goal.closings", { id, list: goal.closings.join(", ") }, lang));
  if (goal.stalled) lines.push(tShown("goal.stalled", { id }, lang));
  else if (goal.stalled === null && goal.now !== null) lines.push(tShown("goal.tooFew", { id, n: goal.closings.length, of: GOAL_CLOSINGS }, lang));
  return lines;
}

/**
 * Each held node of one slot (heldNodes: a clarification marker), named on stderr with its question, so a node the pick
 * leaves for the user's answer is never dropped unsaid; returned as the JSON's `held`, `{ id, question }` strings in the
 * graph's order, the empty question as "". `flagged`: the mechanization slot's, else the core slots'.
 * @param {import("../plan/mechanization.mjs").Graph} graph @param {any} cfg @param {boolean} flagged
 * @returns {{ id: string, question: string }[]}
 */
function sayHeld(graph, cfg, flagged) {
  const f = cfg.graph.fields;
  /** @type {{ id: string, question: string }[]} */
  const held = [];
  for (const { node, question } of heldNodes(graph, cfg)) {
    if ((node[f.mechanization] === true) !== flagged) continue;
    const id = String(node[f.id]);
    err(`! ${tShown(question === "" ? "pick.heldBlank" : "pick.held", { id, question }, cfg.language)}`);
    held.push({ id, question });
  }
  return held;
}

/** The ids a reason line names: the first CORE_LIST, then how many more. @param {unknown[]} ids @param {string} lang */
const idsShown = (ids, lang) => [...ids.slice(0, CORE_LIST).map(String), ...(ids.length > CORE_LIST ? [t("core.why.more", { n: ids.length - CORE_LIST }, lang)] : [])];

/**
 * Why no core node is ready (plan/no-ready.mjs whyNone), a line for each reason that holds, each with its count.
 * @param {ReturnType<typeof whyNone>} why @param {string} lang
 */
function noneLines(why, lang) {
  if (!why.open) return [t("core.why.noOpen", {}, lang)];
  const lines = [];
  if (why.gated.length) lines.push(tShown("core.why.gated", { n: why.gated.length, list: idsShown(why.gated, lang) }, lang));
  if (why.held.length) lines.push(tShown("core.why.held", { n: why.held.length, list: idsShown(why.held.map((h) => h.id), lang) }, lang));
  if (why.waiting.length) {
    lines.push(tShown("core.why.waiting", { n: why.waiting.length, list: idsShown(why.waiting.map((w) => w.id), lang) }, lang));
    lines.push(tShown("core.why.behind", { list: idsShown([...new Set(why.waiting.flatMap((w) => w.behind))], lang) }, lang));
  }
  return lines;
}

/**
 * `core --waiting`: the open nodes that wait on the user (plan/no-ready.mjs waitingOnUser), oldest first; a handoff that
 * could not be read is said on stderr, and no node is marked check.
 * @param {string} cwd @param {any} cfg @param {import("../plan/mechanization.mjs").Graph} graph @param {boolean} json
 */
function coreWaiting(cwd, cfg, graph, json) {
  const lang = cfg.language;
  const handoff = readHandoff(cwd, cfg);
  const list = waitingOnUser(graph, cfg, handoff.text);
  if (handoff.why !== null) err(`! ${tShown(handoff.why === "none" ? "core.waiting.noHandoff" : "core.waiting.handoffUnread", { path: [cfg.paths.handoff], error: handoff.why }, lang)}`);
  if (json) return (out(jsonShown({ waiting: list.map(({ node, ...rest }) => rest), handoff: handoff.why === null ? "read" : handoff.why === "none" ? "none" : "unread" })), 0);
  out(t("core.waiting.head", { n: list.length }, lang));
  // Whether a wait is over is no fact the program reads: said once, so no line reads as a verdict.
  out(t("core.waiting.notRead", {}, lang));
  for (const w of list) {
    const why = [...(w.gate === null ? [] : [tShown("core.waiting.gate", { gate: String(w.gate) }, lang)]), ...(w.question === null ? [] : [tShown("core.waiting.question", { question: w.question }, lang)])];
    out(tShown("core.waiting.item", { id: String(w.id), since: w.since ?? "?", why: { shown: why.join("; ") }, n: w.neededBy, named: { shown: w.named ? t("core.waiting.named", {}, lang) : "" } }, lang));
  }
  return 0;
}

/**
 * `core --candidates`: the ready core nodes against the next cycle's core slots, and, when they are fewer, the
 * candidates (plan/no-ready.mjs candidates) and each source that could not be read.
 * @param {string} cwd @param {any} cfg @param {import("../plan/mechanization.mjs").Graph} graph @param {import("../plan/mechanization.mjs").Graph} view @param {boolean} json
 */
function coreCandidates(cwd, cfg, graph, view, json) {
  const lang = cfg.language;
  const ready = readyCore(view, cfg);
  const slots = coreSlots(graph, cfg);
  const found = ready < slots ? candidates({ cwd, config: cfg, graph, view }) : null;
  if (json) return (out(jsonShown({ ready, slots, short: found !== null, candidates: found?.list ?? null, unmeasured: found?.unmeasured ?? null })), 0);
  out(t(slots > CORE_SLOTS ? "core.slotsNoMech" : "core.slots", { ready, slots }, lang));
  if (found === null) return 0;
  out(t(found.list.length ? "core.candidates" : "core.candidatesNone", {}, lang));
  for (const c of found.list) {
    const vars = /** @type {Record<string, any>} */ (Object.fromEntries(Object.entries(c).map(([k, v]) => [k, typeof v === "number" ? v : String(v)])));
    out(tShown(`core.candidate.${c.source}`, vars, lang));
  }
  for (const u of found.unmeasured) out(tShown("core.candidateUnmeasured", { source: t(`core.source.${u.source}`, {}, lang), why: { shown: tShown(`core.unmeasured.${u.why}`, /** @type {any} */ (u.vars ?? {}), lang) } }, lang));
  return 0;
}

/** The paths a map holds, by the reason each was not read. @param {Map<string, string>} unread @returns {Map<string, string[]>} */
function byReason(unread) {
  /** @type {Map<string, string[]>} */
  const out = new Map();
  for (const [p, why] of unread) out.set(why, [...(out.get(why) ?? []), p]);
  return out;
}

/** Up to three names as a message shows them: each quoted, a control character escaped, a secret cut. @param {string[]} list */
const namesShown = (list) => list.slice(0, 3).map(nameShown).join(", ");

/**
 * A gate's read that failed in the hook. The rule of every such catch has two questions. What was the read of? Context
 * (`brought` false: what the commit leaves alone or deletes, what HEAD holds) is said and the commit goes on: a commit
 * is never locked by what HEAD already holds, and a deletion never refuses. Who can pick the failure? A read of what the
 * commit adds or changes is said only for a fault of the machine (machineFault), since a crash must lock no commit, the
 * one that repairs it included. Any other failure there is one the commit's own content can pick (a name past what
 * arguments hold, a throw of our own code on its text), and letting it through would be an off switch the content
 * holds: it goes on `unchecked`, which refuses the commit. A size past a ceiling is neither: said, and held to its file.
 * @param {unknown} e @param {string} lang @param {string[]} unchecked @param {string} gate
 * @param {string} key the line that says it @param {Record<string, string>} [vars] `paths`: the names not read, when known
 * @param {boolean} [brought] the read was of what the commit adds or changes
 */
function gateFailed(e, lang, unchecked, gate, key, vars = {}, brought = true) {
  const error = String(/** @type {Error & { stderr?: unknown }} */ (e)?.stderr || /** @type {Error} */ (e)?.message || e).trim().split("\n")[0];
  if (!brought || machineFault(e)) err(t(key, { ...vars, error }, lang));
  else unchecked.push(t("cli.gateRefused", { gate, what: vars.paths ?? t("cli.gateWhatUnnamed", {}, lang), error }, lang));
}

/** The words streamStagedBlobs (core/git.mjs) stops with at a header that names no blob: the secret scan's one stream failure the content picks. */
const NOT_A_BLOB = "cat-file wrote something other than the blob";

/** Every item of `more` on the end of `list`: a list a file can make long is not spread into a call. @template T @param {T[]} list @param {T[]} more */
const append = (list, more) => {
  for (const x of more) list.push(x);
};

/**
 * security.secrets for one commit. except as the commit's own config holds it, in `cfg` (commitConfig), and as HEAD
 * holds it in `before`, null with no config there: a name is exempt only where both lists name it. The names the
 * commit adds; the lines it adds, streamed through SecretScanner, smallest files first while their new sizes fit
 * READ_BUDGET, so a commit of large files costs a bounded time and memory (the scan keeps a window, not the lines), apart
 * from review.forbidden's own read; a file whose added lines look like part of a key read whole for the key
 * around them; in a merge, which hits the other side brings. A file git cannot be asked for by name (not UTF-8),
 * or one its diff could not read (stopped, failed), is read whole by its objects (readWhole). What it cannot read is
 * said by name, with why, a line for each reason; run by hand (`hook` false) that fails instead.
 * @param {string} cwd @param {any} cfg @param {string[] | null} before @param {string[]} notUtf8 @param {boolean} hook
 * @param {boolean} brought the commit adds or changes a file (gateFailed)
 * @returns {Promise<{ errors: string[], said: string[] }>}
 */
async function secretScan(cwd, cfg, before, notUtf8, hook, brought) {
  const lang = cfg.language;
  /** @type {string[]} */
  const said = [];
  const say = (/** @type {string} */ key, /** @type {Record<string, string | number>} */ vars) => {
    const text = t(key, vars, lang);
    if (!hook) throw new Error(text);
    said.push(text);
  };
  const reason = (/** @type {unknown} */ e) => String(/** @type {Error & { stderr?: unknown }} */ (e).stderr || /** @type {Error} */ (e).message).trim().split("\n")[0];
  /** @type {string[]} */
  const except = cfg.security.secrets.except;
  const done = (/** @type {string[]} */ errors) => ({ errors, said });
  try {
    // Outside a repository nothing is staged.
    if (repoPath("--git-dir", { cwd }) === null) return done([]);
  } catch (e) {
    // One failed look at the repository is no reason to skip what the next calls can still read.
    if (!hook) throw e;
    said.push(t("cli.secretsProbeFailed", { error: reason(e) }, lang));
  }
  if (secretsOff(except)) return done([]);
  let changes;
  /** What the commit's own content could pick to stop this read: refuses it (gateFailed). @type {string[]} */
  const unchecked = [];
  try {
    changes = stagedChanges(cwd, { env: process.env });
  } catch (e) {
    if (!hook) throw e;
    gateFailed(e, lang, unchecked, "security.secrets", "cli.secretsUnmeasured", {}, brought);
    return done(unchecked);
  }
  // The names the commit adds; one is exempt only where the list HEAD holds names it too.
  const names = [...changes].filter(([p, c]) => c.status === "A" && !(matchAny(p, except) && (before === null || matchAny(p, before)))).map(([p]) => p);
  // Smallest first: a large file cannot crowd out the small one beside it. The lines a file adds are at most its new size.
  const read = [...changes].filter(([p]) => !matchAny(p, except)).sort((a, b) => a[1].newSize - b[1].newSize || (a[0] < b[0] ? -1 : 1));
  /** @type {Set<string>} */
  const planned = new Set();
  /** @type {string[]} */
  const past = [];
  let left = READ_BUDGET;
  for (const [p, c] of read) {
    if (c.newSize <= left) planned.add(p), (left -= c.newSize);
    else past.push(p);
  }
  if (past.length) say("cli.secretsPastBudget", { n: past.length, paths: namesShown(past), mb: READ_BUDGET / 1024 / 1024 });
  // A read that fails or is stopped loses its own paths and the next one still runs. Each loss is weighed by who can
  // pick it (gateFailed): one the commit's content can pick refuses the commit, by name; a fault of the machine is
  // said, a line for each reason. By hand, saying it fails.
  /** @type {Map<string, string>} */
  const unread = new Map();
  /** HEAD's version of a file read whole, not read: context, said (DESIGN.md principle 7). @type {Map<string, string>} */
  const headUnread = new Map();
  const lost = (/** @type {string[]} */ paths, /** @type {unknown} */ e, machine = machineFault(e)) => {
    if (hook && !machine) return gateFailed(e, lang, unchecked, "security.secrets", "cli.secretsReadFailed", { paths: namesShown([...paths].sort()) });
    for (const p of paths) unread.set(p, reason(e));
  };
  // A file's mode on an object that is no blob (`update-index --cacheinfo`; git commits it, and fsck calls the tree
  // broken) is the commit's own content, which no read of a file's bytes can take: in cat-file's one stream it would
  // stop the files after it, and read alone it fails as git's failure would. So the types are asked first, in one
  // call: each such path refuses the commit by name and stays out of the reads, and the rest are read. A failure of
  // this call is weighed as any read, and the reads go on without the types (`typesRead` false).
  const typed = [...planned].filter((p) => changes.get(p)?.oid && !changes.get(p)?.newMissing);
  let typesRead = true;
  if (typed.length) {
    try {
      /** @type {Map<string, string>} */
      const types = new Map();
      for (const l of batchCheck(cwd, [...new Set(typed.map((p) => /** @type {any} */ (changes.get(p)).oid))], { env: process.env })) {
        const m = /^([0-9a-f]+) (\w+) \d+$/.exec(l);
        if (m) types.set(m[1], m[2]);
      }
      /** @type {Map<string, string[]>} */
      const other = new Map();
      for (const p of typed) {
        const type = types.get(/** @type {any} */ (changes.get(p)).oid);
        if (type && type !== "blob") other.set(type, [...(other.get(type) ?? []), p]), planned.delete(p);
      }
      for (const [type, paths] of other) lost(paths, new Error(t("cli.secretsNotBlob", { type }, lang)), false);
    } catch (e) {
      if (!hook) throw e;
      typesRead = false;
      gateFailed(e, lang, unchecked, "security.secrets", "cli.secretsTypesUnread");
    }
  }
  // A file the commit adds is read whole from cat-file (git's diff would hold each of its lines in memory to
  // compare with nothing), and so is a changed one whose HEAD object a partial clone lacks; the others from the diff,
  // by pathspec, in diffGroups' calls.
  const added = [...planned].filter((p) => changes.get(p)?.status === "A" && changes.get(p)?.oid);
  const addedSet = new Set(added);
  const changed = [...planned].filter((p) => !addedSet.has(p));
  const unasked = new Set(notUtf8);
  const scan = new SecretScanner();
  /** @type {string | null} */
  let current = null;
  /** @type {Set<string>} */
  const shownPaths = new Set();
  const onLine = (/** @type {string} */ path, /** @type {number} */ n, /** @type {Buffer} */ bytes) => {
    if (!planned.has(path)) return;
    if (path !== current) scan.file((current = path));
    scan.line(n, bytes);
  };
  // A file git is slow to diff gets a call of its own (diffGroups), so it costs one limit, and is then read whole.
  /**
   * A changed file read whole by its objects, its new object's lines scanned as one file's, in place of what its
   * diff read before it stopped: a hit counts unless its secret is in the old object, which HEAD already holds
   * (wherever the commit moves it). No old object (a partial clone lacks it), or one that could not be read (said):
   * every hit counts, as in a file the commit adds.
   * @param {string} p
   */
  const readWhole = (p) => {
    const c = /** @type {import("../core/git.mjs").StagedChange} */ (changes.get(p));
    // A submodule's commit holds no lines here.
    if (!c.oid) return;
    /** @type {Buffer | null} */
    let before = null;
    if (c.oldOid && !c.oldMissing) {
      try {
        before = blobBytes(cwd, c.oldOid);
      } catch (e) {
        headUnread.set(p, reason(e));
      }
    }
    try {
      const fresh = blobBytes(cwd, c.oid);
      scan.hits = scan.hits.filter((h) => h.path !== p);
      const from = scan.hits.length;
      scan.file((current = p));
      let n = 1;
      for (let at = 0; at < fresh.length; ) {
        const eol = fresh.indexOf(0x0a, at);
        scan.line(n++, fresh.subarray(at, eol === -1 ? fresh.length : eol));
        at = eol === -1 ? fresh.length : eol + 1;
      }
      scan.close();
      current = null;
      if (before) scan.hits = [...scan.hits.slice(0, from), ...scan.hits.slice(from).filter((h) => !before.includes(Buffer.from(h.value)))];
    } catch (e) {
      lost([p], e);
    }
  };
  try {
    // A change whose new object is not on this machine (a partial clone) is said, and git is not asked for it.
    const absent = [...planned].filter((p) => changes.get(p)?.newMissing);
    // The partial clone's, said as before: outside one git refuses to commit an entry whose object is missing (2.56.0:
    // "invalid object"), before the hook runs (not by a test: no record).
    if (absent.length) lost(absent, new Error(MISSING_OBJECT), true);
    const blobs = added.filter((p) => !changes.get(p)?.missing).sort();
    try {
      await streamStagedBlobs(cwd, blobs.map((p) => ({ path: p, oid: /** @type {any} */ (changes.get(p)).oid })), { env: process.env, onLine });
    } catch (e) {
      // With the types read, every object here is a blob, so what stops the stream is git's: an exit, a signal, its
      // limit, no start. Its error carries no status or signal for machineFault to read, so it is weighed here. With
      // the types unread, one stop is the content's: a header that names no blob (NOT_A_BLOB, streamStagedBlobs'
      // own words), refused; every other stop is still git's, said.
      lost(blobs, e, typesRead || !String(/** @type {Error} */ (e)?.message).includes(NOT_A_BLOB));
    }
    const asked = changed.filter((p) => !unasked.has(p) && !changes.get(p)?.missing);
    for (const group of diffGroups(asked, changes)) {
      try {
        const r = await streamStagedDiff(cwd, group, { env: process.env, onLine });
        for (const p of r.shown) shownPaths.add(p);
      } catch {
        // Read whole instead.
        for (const p of group) readWhole(p), shownPaths.add(p);
      }
    }
    // By its objects: a name git cannot be asked for, and a change whose HEAD object a partial clone lacks.
    for (const p of changed.filter((p) => (unasked.has(p) || changes.get(p)?.oldMissing) && !changes.get(p)?.newMissing)) readWhole(p), shownPaths.add(p);
  } finally {
    // What was read stays read: the lines still in the window are judged whatever stopped the reads.
    scan.close();
  }
  for (const [why, paths] of byReason(unread)) say("cli.secretsReadFailed", { n: paths.length, paths: namesShown(paths.sort()), error: why });
  for (const [why, paths] of byReason(headUnread)) say("cli.secretsHeadUnread", { n: paths.length, paths: namesShown(paths.sort()), error: why });
  try {
    // A path asked that no header named (a pathspec that matched nothing) was not read.
    const unseen = changed.filter((p) => !shownPaths.has(p) && !unread.has(p));
    if (unseen.length) say("cli.secretsUnseen", { n: unseen.length, paths: namesShown(unseen) });
    // A key's header or material without the rest in the added lines: the file read whole for the key around them.
    const near = [...scan.near.keys()];
    if (near.length) {
      const whole = stagedBlobs(cwd, near, { env: process.env });
      for (const [p, blob] of whole.blobs) scan.around(p, blob);
      if (whole.unread.size) say("cli.secretsKeyUnread", { n: whole.unread.size, paths: namesShown([...whole.unread.keys()]), reason: String([...whole.unread.values()][0]) });
    }
    // In a merge, the hits the other side's commits bring (they may have run no hook), for the message only.
    const parents = scan.hits.length ? mergeHeads(cwd) : [];
    for (const path of [...new Set(scan.hits.map((h) => h.path))].slice(0, 20)) {
      for (const parent of parents) {
        /** @type {Set<number>} */
        const theirs = new Set();
        try {
          await streamStagedDiff(cwd, [path], { env: process.env, against: [parent], onLine: (_, n) => void theirs.add(n) });
        } catch {
          // `from` is for the message only: unread, the hit stays this commit's own.
          continue;
        }
        for (const h of scan.hits) if (h.path === path && !theirs.has(h.line)) h.from ??= parent;
      }
    }
  } catch (e) {
    if (!hook) throw e;
    gateFailed(e, lang, unchecked, "security.secrets", "cli.secretsUnmeasured");
  }
  return done([...unchecked, ...secretErrors({ config: cfg, hits: scan.hits, names })]);
}

/**
 * security.privateText for one commit (checks/private-text.mjs): the lines it adds to the files it brings, the names it
 * adds and the message, against the clone's list of words and the config's switches; the graph's sources it adds. The
 * list is this machine's file, not the commit's: one that cannot be read is said, never read as empty. A read of what
 * the commit brings that fails is weighed by gateFailed, as review.forbidden's; a staged graph that is no JSON is the
 * commit's own content, refused. Run by hand, each of these fails the command.
 * @param {{ cwd: string, cfg: any, hook: boolean, staged: string[], notUtf8: string[], brings: (p: string) => boolean, addedNames: Set<string>, message: string | null, mode: { cleanup: "strip" | "whitespace" | "verbatim" | "scissors", comment: string, cut: boolean } | null, unchecked: string[], gateRead: (paths: string[], gate: string, key: string) => Map<string, import("../core/git.mjs").StagedVersion> }} o
 * @returns {string[]}
 */
function privateTextErrors({ cwd, cfg, hook, staged, notUtf8, brings, addedNames, message, mode, unchecked, gateRead }) {
  const lang = cfg.language;
  const GATE = "security.privateText";
  /** @param {string} said */
  const refuse = (said) => {
    if (!hook) throw new Error(said);
    unchecked.push(said);
  };
  /** @type {import("../checks/private-text.mjs").Literals | null} */
  let literals = null;
  try {
    literals = readLiterals(cwd, cfg);
    // Expected and not here: said on every commit, never refused (a contributor's clone cannot hold the owner's list).
    if (listMissing(cfg, literals)) err(t("cli.privateListMissing", { path: listShown(cfg) }, lang));
  } catch (e) {
    const said = t("cli.privateListUnread", { error: oneLine(String(/** @type {Error} */ (e).message)) }, lang);
    if (!hook) throw new Error(said);
    err(said);
  }
  const rules = textRules(cfg, literals);
  const shownNames = (/** @type {string[]} */ list) => list.slice(0, 3).map((p) => privateShown(p, rules)).join(", ");
  const graphPath = relative(cwd, resolve(cwd, cfg.paths.graph)).split(sep).join("/");
  const graphOn = cfg.security.privateText.provenance && graphPath.endsWith(".json") && staged.includes(graphPath) && brings(graphPath);
  if (!anyTextRule(rules) && !graphOn) return [];
  /** @type {Map<string, import("../core/git.mjs").AddedLine[]>} */
  let lines = new Map();
  if (anyTextRule(rules)) {
    const brought = staged.filter(brings);
    const unnamed = brought.filter((p) => notUtf8.includes(p));
    if (unnamed.length) refuse(t("cli.privateNamesUnread", { n: unnamed.length, paths: shownNames(unnamed) }, lang));
    const asked = brought.filter((p) => !notUtf8.includes(p));
    /** @type {Map<string, string>} */
    const unread = new Map();
    try {
      if (asked.length) lines = stagedAddedLines(cwd, asked, { env: process.env, ...(hook ? { unread } : {}) });
    } catch (e) {
      if (!hook) throw e;
      gateFailed(e, lang, unchecked, GATE, "cli.privateUnmeasured");
    }
    for (const [why, paths] of byReason(unread)) err(t("cli.privateReadFailed", { n: paths.length, paths: shownNames(paths), error: why }, lang));
    // A line with a hit that HEAD's file already holds was moved, not written (newLines). HEAD's versions are read only
    // for files with a hit; one that cannot be read keeps its hits.
    const hit = [...lines].filter(([, ls]) => ls.some((l) => lineHits(l.text, rules).length)).map(([p]) => p);
    if (hit.length) {
      /** @type {Map<string, string | null>} */
      const heads = new Map();
      // Unread, a path keeps every hit, and that is said: the refusal may then name a line a move explains.
      /** @type {Map<string, string>} */
      const headUnread = new Map();
      try {
        const read = stagedVersionsEach(cwd, hit, { env: process.env });
        for (const [p, v] of read.versions) {
          heads.set(p, v.head && !v.headUnread ? v.head.toString("utf8") : null);
          if (v.headUnread) headUnread.set(p, v.headUnread);
        }
        for (const p of read.unaskable) headUnread.set(p, t("cli.ciCalleesNoName", {}, lang));
        for (const f of read.failed) headUnread.set(f.path, oneLine(String(/** @type {Error & { stderr?: unknown }} */ (f.error).stderr || /** @type {Error} */ (f.error).message)));
      } catch (e) {
        if (!hook) throw e;
        for (const p of hit) headUnread.set(p, oneLine(String(/** @type {Error & { stderr?: unknown }} */ (e).stderr || /** @type {Error} */ (e).message)));
      }
      for (const [why, paths] of byReason(headUnread)) err(t("cli.privateHeadUnread", { n: paths.length, paths: shownNames(paths), error: why }, lang));
      lines = newLines(lines, heads);
    }
  }
  /** @type {{ path: string, hits: { line: number, length: number }[] } | undefined} */
  let graph;
  if (graphOn && !notUtf8.includes(graphPath)) {
    const v = gateRead([graphPath], GATE, "cli.privateGraphUnread").get(graphPath);
    if (v?.unread) refuse(t("cli.privateGraphNotRead", { path: privateShown(graphPath, rules), why: v.unread }, lang));
    else if (v?.staged) {
      try {
        graph = { path: graphPath, hits: sourceHits(v.staged.toString("utf8"), v.head && !v.headUnread ? v.head.toString("utf8") : null, cfg) };
      } catch (e) {
        refuse(t("cli.privateGraphNotJson", { path: privateShown(graphPath, rules), error: oneLine(String(/** @type {Error} */ (e).message)) }, lang));
      }
    }
  }
  // As git will store it (hookCommitMode: commit.cleanup, the comment marker, the scissors), unlike the secret scan's
  // superset: a line git strips (the editor's template, `# On branch <name>`) reaches no history. With how git cleans
  // it unknown, whole. A --cleanup= on the command line reaches no hook: --cleanup=verbatim with the editor stores
  // comment lines this does not read.
  const text = message !== null && anyTextRule(rules) ? (mode ? storedMessage(message, mode.cleanup, mode.comment, mode.cut) : message) : undefined;
  return privateErrors({ rules, lang, lines, names: anyTextRule(rules) ? [...addedNames] : [], message: text, graph });
}

// Every line written passes unshownEscaped: a value that reached a line without tShown (an error that quotes a
// path, git's own words) still cannot drive the terminal. Line feeds the program put there stay.
/** @param {string} s */
const out = (s) => process.stdout.write(unshownEscaped(s.endsWith("\n") ? s : s + "\n", { keepLines: true }));
/** The longest line written to stderr: past it a line keeps its start and end, the cut said (an error naming thousands of paths). */
const ERROR_LINE_MAX = 4000;
/** @param {string} s */
const err = (s) =>
  process.stderr.write(
    unshownEscaped(s.endsWith("\n") ? s : s + "\n", { keepLines: true }).replace(/[^\n]+/g, (line) => {
      if (line.length <= ERROR_LINE_MAX) return line;
      const { head, tail, cut } = ends(line, ERROR_LINE_MAX);
      return `${head}…(${cut} characters cut)…${tail}`;
    }),
  );
/** A value in quotes; one shown quoted and escaped brings its own. @param {string} s */
const inQuotes = (s) => {
  const v = shown(s, { inQuotes: true });
  return v.quoted ? v.text : `"${v.text}"`;
};

/**
 * Up to 60 characters of `s` around the first match of `re`, so a match deep in a long subject stays visible.
 * @param {string} s @param {RegExp | null} re
 */
function excerpt(s, re) {
  if (s.length <= 60) return s;
  const at = re ? Math.max(0, (re.exec(s)?.index ?? 0) - 20) : 0;
  let start = Math.min(at, s.length - 57);
  let end = start + 57;
  // Cut between characters, never inside a pair of UTF-16 halves.
  if (start > 0 && /^[\udc00-\udfff]/.test(s.slice(start))) start++;
  if (/[\ud800-\udbff]$/.test(s.slice(start, end))) end--;
  return (start > 0 ? "…" : "") + s.slice(start, end) + (end < s.length ? "…" : "");
}

/** @param {string | true | undefined} v @param {string} name */
function dateOpt(v, name) {
  if (v === undefined) return undefined;
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new UsageError(`--${name} must be YYYY-MM-DD`);
  const [y, m, d] = v.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) throw new UsageError(`--${name} is not a calendar date: ${v}`);
  return v;
}

/**
 * --since and --until, each a calendar day (both inclusive). A range that ends before it starts holds no day:
 * a mistake in the command, never an answer of "nothing in the range".
 * @param {Record<string, string | true>} opts
 */
function dateRange(opts) {
  const since = dateOpt(opts.since, "since");
  const until = dateOpt(opts.until, "until");
  // Four-digit years: the strings sort as the days do.
  if (since !== undefined && until !== undefined && until < since) throw new UsageError(`--until ${until} is before --since ${since}`);
  return { since, until };
}

/** @param {string | true | undefined} v @param {string} name */
function intOpt(v, name) {
  if (v === undefined) throw new UsageError(`--${name} is required`);
  if (typeof v !== "string" || !/^\d+$/.test(v)) throw new UsageError(`--${name} must be a whole number`);
  return Number(v);
}

/** @param {string | true | undefined} v */
const strOpt = (v) => (typeof v === "string" && v !== "" ? v : null);

/** An error message on one line: a message's parts are judged line by line. @param {string} s */
const oneLine = (s) => s.trim().replace(/\s*\n\s*(?:- )?/g, "; ");

/** @param {number | null} sec */
const minutes = (sec) => (sec === null ? "—" : (sec / 60).toFixed(1));

/** @param {number} b */
const kb = (b) => `${(b / 1024).toFixed(1)} KB`;
/** @param {number} b */
const signedKb = (b) => `${b > 0 ? "+" : b < 0 ? "−" : "±"}${(Math.abs(b) / 1024).toFixed(1)} KB`;

/** @param {number | null} share @param {string} lang */
const percent = (share, lang) => (share === null ? "—" : lang === "tr" ? `%${Math.round(share * 100)}` : `${Math.round(share * 100)}%`);

/**
 * What mutate says about a file's other names: a write-back through them, a file that needed none, or a mutant's file its
 * path no longer leads to; the names found, and how far the search looked when it did not find them all.
 * @param {import("../metrics/mutation.mjs").LinkNotice} l @param {string} lang
 */
function linkNotice(l, lang) {
  const lines = [t({ through: "mutate.linked", already: "mutate.linkedAlready", elsewhere: "mutate.linkedElsewhere" }[l.how], { file: l.file, id: l.id }, lang)];
  if (l.names.length) lines.push(tShown("mutate.linkedNames", { names: l.names }, lang));
  if (l.unfound) {
    const more = (l.capped ? t("mutate.linkedCapped", {}, lang) : "") + (l.unread ? t("mutate.linkedUnread", { n: l.unread }, lang) : "");
    lines.push(t("mutate.linkedUnfound", { n: l.unfound, looked: l.looked, trees: l.trees, more: { shown: more } }, lang));
  }
  return lines.join("\n");
}

/**
 * The `.npmrc` npm reads in a directory, as the index holds it (`.npmrc` itself before another case of it), for
 * the registry of an entry with no resolved URL; undefined when the index holds none. A read that fails is a
 * file that could not be read, never no file.
 * @param {string} cwd @param {string} dir @param {NodeJS.ProcessEnv} [env]
 * @returns {{ staged: Buffer | null, unread?: string } | undefined}
 */
function npmrcHeld(cwd, dir, env) {
  try {
    const listed = indexNames(cwd, { env, paths: [dir || "."] });
    const names = listed.paths.filter((p) => npmrcPath(p) && dirOf(p) === dir && !listed.notUtf8.includes(p));
    const name = names.find((p) => p === ".npmrc" || p.endsWith("/.npmrc")) ?? names[0];
    return name === undefined ? undefined : stagedVersions(cwd, [name], { env }).get(name);
  } catch {
    return { staged: null, unread: "notBlob" };
  }
}

/** @type {Record<string, (args: string[]) => Promise<number> | number>} */
const COMMANDS = {
  "init-scan"(args) {
    const { opts, help } = parseArgs(args, { flags: ["json"] });
    if (help) return helpOut("init-scan");
    const cwd = projectDir();
    // Where the command started: a folder below the top that the work tree tracks nothing in is no project of its own.
    const res = scanProject({ cwd, from: process.cwd() });
    if (opts.json) return (out(jsonShown(res)), 0);
    // A broken config is part of the report, not a reason to stop.
    let lang = "en";
    try {
      lang = config(cwd).language;
    } catch {
      // English until the config loads.
    }
    // Every value comes from the project (names, subjects, lines of its files): shown as one line can show it
    // (tShown), so a control or direction character neither drives the terminal nor passes for the report's own text.
    const say = (/** @type {string} */ key, /** @type {import("../core/i18n.mjs").Vars} */ vars = {}) => out(tShown(key, vars, lang));
    /** A name inside a value the line puts together itself. @param {string} name */
    const name = (name) => shown(name, { name: true }).text;
    /** A proposal for the config: escaped, never cut. @param {string} s */
    const whole = (s) => ({ shown: shown(s, { max: Infinity }).text });
    /** What was not measured and why, in the project's language. @param {{ path?: string, reason: string, name?: string, n?: number }[]} list */
    const why = (list) => ({ shown: list.map((u) => tShown(`scan.why.${u.reason}`, { path: [u.path ?? ""], name: u.name ?? "", n: u.n ?? 0 }, lang)).join("; ") });
    if (!res.config.path) say("scan.configNone");
    else if (res.config.problems.length) say("scan.configProblems", { path: [res.config.path], problems: res.config.problems.join("; ") });
    else say("scan.configOk", { path: [res.config.path] });
    say(res.graph.exists ? "scan.graphOk" : "scan.graphNone", { path: [res.graph.path] });
    // Whether /ennyn:init takes the new-project path, and, outside a repository, its git init.
    const fresh = res.newProject;
    if (fresh.within) say(res.repository ? "scan.newWithin" : "scan.newWithinUnread", { path: [fresh.within] });
    else if (fresh.found.length) say(fresh.more ? "scan.newNoMore" : "scan.newNo", { list: { shown: fresh.found.map(name).join(", ") }, n: fresh.more });
    else if (res.unmeasured.newProject) say("scan.newUnmeasured", { reason: why(res.unmeasured.newProject) });
    else say("scan.newYes");
    if (fresh.gitInit) say("scan.gitInit");
    else if (fresh.noGitInit) say("scan.noGitInit", { reason: why([fresh.noGitInit]) });
    if (!res.repository) say("scan.noRepo");
    else {
      const fx = res.fixSubject;
      if (fx.commits) say("scan.conventional", { commits: fx.commits, pct: percent(fx.conventionalShare, lang) });
      const cs = res.commitStyle;
      if (cs.language.guess) say("scan.commitLanguage", { guess: cs.language.guess, tr: cs.language.tr, en: cs.language.en });
      if (cs.types.length) say("scan.subjectTypes", { list: { shown: cs.types.map((x) => `${shown(x.type).text} ${x.n}`).join(" · ") } });
      // A weak result proposes nothing; its examples show the mentions.
      const pattern = fx.proposal ?? fx.candidates.find((c) => c.id === fx.pick)?.pattern ?? null;
      // A proposal is copied into the config: shown whole, never cut.
      const vars = { commits: fx.commits, min: MIN_HISTORY, pattern: whole(pattern ?? ""), matches: fx.matches, pct: percent(fx.share, lang) };
      const examples = { shown: fx.examples.map((e) => inQuotes(excerpt(e, pattern ? new RegExp(pattern) : null))).join(", ") };
      say({ ok: "scan.fixOk", majority: "scan.fixMajority", weak: "scan.fixWeak", none: "scan.fixNone", tooFew: "scan.fixTooFew" }[fx.reason], { ...vars, examples });
      if (res.churn.paths.length) {
        say("scan.churn", { min: res.churn.min ?? 0, commits: res.churn.commits });
        for (const p of res.churn.paths) say("scan.churnItem", { path: [p.path], n: p.commits, marker: p.generatedMarker ? t("scan.generatedMarker", {}, lang) : "" });
      }
    }
    say("scan.tests", { n: res.tests.matched });
    if (res.tests.proposal) say("scan.testsProposal", { examples: res.tests.alternatives.flatMap((a) => a.examples).slice(0, 3), pattern: whole(res.tests.proposal) });
    if (res.risky.length) say("scan.risky", { list: { shown: res.risky.map((r) => shown(r.glob, { name: true, max: Infinity }).text).join(", ") } });
    if (res.roadmap.length) {
      const item = (/** @type {typeof res.roadmap[number]} */ r) =>
        r.absent ? "scan.roadmapItemAbsent" : r.outside ? "scan.roadmapItemOutside" : r.open + r.done ? "scan.roadmapItem" : "scan.roadmapItemLines";
      say("scan.roadmap", { list: { shown: res.roadmap.map((r) => tShown(item(r), { path: [r.path], open: r.open, done: r.done, lines: r.lines }, lang)).join(" · ") } });
    }
    if (res.github) say("scan.github", { repo: res.github });
    // What a file not read declares is unknown, never "none"; what the others declare is listed.
    if (res.commands.length) say("scan.commands", { list: res.commands.join(" · ") });
    if (res.unmeasured.commands) say("scan.commandsUnmeasured", { reason: why(res.unmeasured.commands) });
    else if (!res.commands.length) say("scan.commandsNone");
    if (res.mutation) say("scan.mutation", { command: res.mutation });
    else if (res.unmeasured.mutation) say("scan.mutationUnmeasured", { reason: why(res.unmeasured.mutation) });
    else say("scan.mutationNone");
    if (res.pathScopedRules) say("scan.rules", { n: res.pathScopedRules });
    if (res.pathScopedRulesLinkedOut) say("scan.rulesLinkedOut", { linked: res.pathScopedRulesLinkedOut });
    const ag = res.agentSetup;
    const kb = (/** @type {number} */ b) => `${(b / 1024).toFixed(1)} KB`;
    if (ag.instructions.length) {
      const biggest = ag.instructions.filter((i) => i.loads === "always").sort((a, b) => b.bytes - a.bytes).slice(0, 5);
      say("scan.instructions", {
        always: kb(ag.size.always),
        onDemand: kb(ag.size.onDemand),
        other: kb(ag.size.other),
        list: { shown: biggest.map((i) => `${name(i.path)} ${kb(i.bytes)}`).join(" · ") || "—" },
      });
      // Every-session files first: those are the rules the cycle would contradict each time.
      const order = { always: 0, "on-demand": 1, other: 2 };
      // At most two lines per file, so a rule file is not hidden behind a long CLAUDE.md; --json has them all.
      const files = [...ag.instructions].sort((a, b) => order[a.loads] - order[b.loads]);
      const all = files.reduce((n, i) => n + i.commitLines.length, 0);
      const lines = files.flatMap((i) => i.commitLines.slice(0, 2).map((line) => ({ path: [i.path], line }))).slice(0, 8);
      for (const r of lines) say("scan.commitRule", r);
      if (all > lines.length) say("scan.commitRuleMore", { n: all - lines.length });
    }
    // Ban lines with what the index holds of each literal today; the same two-a-file, eight in all as above.
    if (res.bans?.length) {
      /** @type {Map<string, number>} */
      const perFile = new Map();
      const lines = res.bans.filter((b) => {
        const n = (perFile.get(b.path) ?? 0) + 1;
        perFile.set(b.path, n);
        return n <= 2;
      }).slice(0, 8);
      for (const b of lines) {
        const literals = {
          shown: b.literals
            .map((l) => tShown(l.lines ? "scan.banLiteral" : "scan.banLiteralNone", { text: l.text, lines: l.lines, files: l.files, examples: l.examples, gated: l.gated ? t("scan.banGated", {}, lang) : "" }, lang))
            .join("; "),
        };
        say("scan.ban", { path: [b.path], line: b.line, literals });
      }
      if (res.bans.length > lines.length) say("scan.banMore", { n: res.bans.length - lines.length });
    }
    if (res.unmeasured.bans) say("scan.bansUnmeasured", { reason: why(res.unmeasured.bans) });
    if (ag.skills.length || ag.agents.length || ag.commands.length) say("scan.agentParts", { skills: ag.skills.length, agents: ag.agents.length, commands: ag.commands.length });
    if (ag.overlaps.cycle.length || ag.overlaps.reviewers.length) {
      say("scan.overlaps", { cycle: ag.overlaps.cycle.length ? ag.overlaps.cycle : "—", reviewers: ag.overlaps.reviewers.length ? ag.overlaps.reviewers : "—" });
    }
    if (ag.hooks.length) say("scan.hooks", { list: ag.hooks });
    if (ag.mcpServers.length) say("scan.mcp", { list: ag.mcpServers });
    // The rules for what leaves the machine, by where each is held; a file that gives no rule is said as unmeasured.
    const held = { shared: "scan.askShared", uncommitted: "scan.askUncommitted", local: "scan.askLocal", unknown: "scan.askUnknown", none: "scan.askNone" };
    const askParts = Object.entries(held).flatMap(([where, key]) => {
      const rules = ag.ask.rules.filter((r) => (r.where ?? "none") === where).map((r) => r.rule);
      return rules.length ? [tShown(key, { rules: capped(rules) }, lang)] : [];
    });
    if (ag.ask.unread.length) askParts.push(tShown("scan.askUnread", { list: ag.ask.unread }, lang));
    if (!ghApplies({ github: ag.ask.githubRemotes, others: ag.ask.otherRemotes })) askParts.push(t("scan.askNoGithub", {}, lang));
    say("scan.ask", { list: { shown: askParts.join(" · ") } });
    say("scan.offered", { destroys: ag.offered.destroys.length, installs: ag.offered.installs.length });
    const unreadable = [...res.unreadable, ...ag.unreadable];
    if (unreadable.length) say("scan.unreadable", { list: unreadable });
    if (res.outside.length) say("scan.outside", { list: res.outside });
    return 0;
  },

  "install-hook"(args) {
    const { opts, help } = parseArgs(args, { options: ["plugin-data"] });
    if (help) return helpOut("install-hook");
    // An unset ${CLAUDE_PLUGIN_DATA} reaches here empty: a hook written without it would name this version only.
    const pluginData = opts["plugin-data"] === undefined ? null : strOpt(opts["plugin-data"]);
    if (opts["plugin-data"] !== undefined && (pluginData === null || !isAbsolute(pluginData))) throw new UsageError("--plugin-data needs the plugin's data directory as an absolute path (${CLAUDE_PLUGIN_DATA})");
    const cwd = projectDir();
    const cfg = config(cwd);
    let res;
    try {
      // The plugin session this runs in: in Claude Code, the one its own process's record names, not the env file's
      // variables, which a --continue or a nested claude carries from another process (doctor.mjs processSession).
      res = installHook({ cwd, cliPath: fileURLToPath(import.meta.url), pluginData, session: processSession(process.env) });
    } catch (e) {
      if (!(e instanceof RecordError)) throw e;
      err(t("hook.notRecorded", { error: e.message }, cfg.language));
      return 1;
    }
    if (res.restored) out(t("hook.restored", { data: res.data ?? "", root: res.recorded }, cfg.language));
    const key = res.result === "hooksPath" ? `hook.hooksPath.${res.hooksKind}${res.block ? "Block" : ""}` : res.result === "blockUnread" && !res.block ? "hook.blockUnreadPlain" : `hook.${res.result}`;
    out(t(key, { path: res.path, dir: res.hooksPath ?? "", line: res.line, cli: res.cli ?? "", chmod: res.chmod, own: res.own, root: res.root, data: res.data ?? "", recorded: res.recorded }, cfg.language));
    // The block for the project's own hook, as it is pasted: after the message that says where.
    if (res.block) out(res.block);
    if (res.data !== null && ["installed", "updated", "unchanged"].includes(res.result)) out(t("hook.follows", { data: res.data }, cfg.language));
    // What it wrote, by its bytes, so uninstall-hook removes it only while it is unchanged.
    if (["installed", "updated", "unchanged"].includes(res.result)) {
      try {
        recordWrite(cwd, writtenPath(cwd, cfg.paths.stateDir), res.path, "install-hook");
      } catch (e) {
        err(t("hook.writtenUnrecorded", { path: res.path, error: /** @type {Error} */ (e).message }, cfg.language));
        return 1;
      }
    }
    // What doctor warns about is no "nothing to do": a hook left as it is, or one that checks nothing, exits 1.
    return ["installed", "updated", "unchanged", "wired"].includes(res.result) ? 0 : 1;
  },

  "uninstall-hook"(args) {
    const { opts, help } = parseArgs(args, { options: ["plugin-data"] });
    if (help) return helpOut("uninstall-hook");
    const pluginData = opts["plugin-data"] === undefined ? null : strOpt(opts["plugin-data"]);
    if (opts["plugin-data"] !== undefined && (pluginData === null || !isAbsolute(pluginData))) throw new UsageError("--plugin-data needs the plugin's data directory as an absolute path (${CLAUDE_PLUGIN_DATA})");
    const cwd = projectDir();
    const cfg = config(cwd);
    const lang = cfg.language;
    const res = uninstall({ cwd, cfg, data: pluginData ?? sessionOf(process.env)?.data ?? null });
    for (const f of res.files) out(t(`uninstall.file.${f.result}`, { path: f.path }, lang));
    const h = res.hook;
    if (h.result === "wired") {
      const lines = h.lines.map((l) => (l.from === l.to ? `${l.from}` : `${l.from}-${l.to}`)).join(", ");
      out(t(h.lines.length ? "uninstall.hook.wired" : "uninstall.hook.wiredNoLine", { path: h.own ?? h.path, lines }, lang));
    } else if (h.result !== "none" || !res.files.length) out(t(`uninstall.hook.${h.result}`, { path: h.path }, lang));
    out(t(`uninstall.state.${res.state.result}`, { path: res.state.path, list: res.state.journals }, lang));
    const s = res.stays;
    const items = [
      ...s.files.map((p) => shown(p, { name: true }).text),
      ...(s.ask.length ? [t("uninstall.staysAsk", { rules: s.ask }, lang)] : []),
      ...(s.planClear ? [t("uninstall.staysPlanClear", {}, lang)] : []),
      ...(s.settingsUnread ? [t("uninstall.staysSettingsUnread", {}, lang)] : []),
    ];
    if (items.length) {
      out(t("uninstall.stays", {}, lang));
      for (const i of items) out(`  ${i}`);
    }
    if (s.record !== null) out(t("uninstall.staysRecord", { path: s.record }, lang));
    // Something Ennyn would remove that stays, or the state dir left: the user's hand is needed.
    const left = res.files.some((f) => f.result !== "removed" && f.result !== "gone") || h.result === "wired" || h.result === "unrecorded" || !["removed", "none"].includes(res.state.result);
    return left ? 1 : 0;
  },

  "init-folders"(args) {
    const { help } = parseArgs(args, {});
    if (help) return helpOut("init-folders");
    const cwd = projectDir();
    const cfg = config(cwd);
    const res = initFolders({ cwd, env: process.env, config: cfg });
    // A path comes from the config or ENNYN_LOCK_DIR: shown as one line can show it (tShown).
    for (const f of res) {
      const key = f.result === "made" && f.made !== f.path ? "madeFrom" : f.result;
      (f.result === "made" || f.result === "there" ? out : err)(tShown(`init.folders.${key}`, { path: f.path, made: f.result === "made" ? f.made : "", why: f.result === "failed" ? f.why : "" }, cfg.language));
    }
    return res.every((f) => f.result === "made" || f.result === "there") ? 0 : 1;
  },

  async budget(args) {
    const { opts, help } = parseArgs(args, { flags: ["json", "record", "security-audit"] });
    if (help) return helpOut("budget");
    if (opts["security-audit"] && !opts.record) throw new UsageError("--security-audit marks a record: give it with --record");
    const cwd = projectDir();
    const cfg = config(cwd);
    const files = git(["-c", "core.quotePath=false", "ls-files", "-z"], { cwd }).split("\0").filter(Boolean);
    const b = instructionBudget(cwd, files);
    // No commit yet: the record has no commit. A git that fails stops here, before anything is recorded.
    const head = headCommit(cwd) ?? "";
    // Only a mark reads the count; a plain record never depends on it. The count leaves out this cycle's own record
    // (the one at this commit, which the new record replaces), and the mark covers what no earlier mark did.
    /** @type {import("../plan/audit.mjs").SecurityDue | null} */
    let before = null;
    /** @type {string[] | undefined} */
    let covers;
    if (opts["security-audit"]) {
      const records = cycleRecords(readLog(cwd, resolve(cwd, cfg.paths.metricsLog)));
      const replaced = replacedAt(records.filter((r) => r.budget), head);
      const kept = records.filter((r) => r !== replaced);
      before = securityDue(kept, auditEvery(cfg));
      if (before.due !== false) covers = markCovers(kept);
    }
    const refused = before?.due === false;
    const log = readBudgets(resolve(cwd, cfg.paths.metricsLog), cwd);
    // Measured against the newest record made at another commit: recording twice in a cycle hides nothing.
    const previous = previousBudget(log.records, head);
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    // The open nodes planner.goal needs at any depth (what core serves), recorded with the closing for convergence's next runs; a count that cannot be made is said.
    /** @type {{ id: string, open: number } | undefined} */
    let goal;
    let goalWhy = "";
    if (opts.record && cfg.planner.goal !== null) {
      try {
        const found = goalOf(await loadGraph({ cwd, config: cfg }), cfg, cfg.planner.goal);
        if (found.problem === "missing" || found.problem === "declined") goalWhy = t(`goal.${found.problem}`, { id: cfg.planner.goal }, cfg.language);
        else goal = { id: cfg.planner.goal, open: found.served };
      } catch (e) {
        goalWhy = oneLineOf(e);
      }
    }
    // What the cycle drew, from this project's transcripts since the previous record (budgetCost).
    const now = new Date();
    const cost = opts.record ? budgetCost(cwd, cfg.paths.metricsLog, previous, now) : undefined;
    const recorded = opts.record ? recordBudget(cwd, cfg.paths.metricsLog, b, { date: today, commit: head, covers, goal, at: now.toISOString(), cost }) : null;
    // The cost shown: the one just recorded, else the last record's, beside the record before it.
    const shown = recorded ? recorded.entry : log.records.at(-1);
    const shownBefore = recorded ? previous : shown ? previousBudget(log.records, shown.commit) : null;
    if (goalWhy) err(tShown("budget.goalUnread", { id: String(cfg.planner.goal), error: goalWhy }, cfg.language));
    const why = before?.reason === "off" ? t("budget.markOff", {}, cfg.language) : t("budget.markSince", { since: before?.since ?? 0, every: before?.every ?? 0 }, cfg.language);
    // A refused mark still records the cycle: the record is what counts it.
    if (refused) err(t("budget.markRefused", { why }, cfg.language));
    if (opts.json) return (out(jsonShown({ ...b, previous, skipped: log.skipped, unusable: log.unusable, recorded: recorded ? { ...recorded.entry, replaced: recorded.replaced } : null, markRefused: refused, cost: shown?.cost ?? null, previousCost: shownBefore?.cost ?? null })), refused ? 1 : 0);
    const lang = cfg.language;
    for (const line of costLines(shown, shownBefore, lang)) out(line);
    const delta = previous
      ? t("budget.delta", { d: signedKb(b.always - previous.always), bytes: b.always - previous.always, commit: previous.commit.slice(0, 10) || "—" }, lang)
      : t(recorded ? "budget.first" : "budget.none", {}, lang);
    out(t("budget.summary", { always: kb(b.always), listings: kb(b.listings), onDemand: kb(b.onDemand), files: b.files, delta }, lang));
    if (b.repeatedLines) {
      out(t("budget.repeated", { n: b.repeatedLines, every: b.repeatedEverySession }, lang));
      // Names of the project's files, and a line of one: shown as one line each can show (tShown).
      for (const r of b.repeated.slice(0, 5)) out(tShown("budget.repeatedItem", { line: r.line, files: r.files }, lang));
    }
    if (b.untracked.length) out(tShown("budget.untracked", { list: b.untracked }, lang));
    if (b.outside.length) out(tShown("budget.outside", { list: b.outside }, lang));
    if (log.skipped) out(t("budget.skipped", { n: log.skipped, path: resolve(cwd, cfg.paths.metricsLog) }, lang));
    if (log.unusable) out(t("budget.unusable", { n: log.unusable, path: resolve(cwd, cfg.paths.metricsLog) }, lang));
    if (recorded) out(t(recorded.replaced ? "budget.replaced" : "budget.recorded", { path: recorded.path, commit: recorded.entry.commit.slice(0, 10) }, lang));
    // One record a commit. Recorded again today with the same mark is this cycle's step 6 again: silent. A mark
    // replaced by a plain record drops what it covered; anything else may be another cycle's record (one that made
    // no commit of its own), said with its date.
    const was = recorded?.replacedEntry;
    if (was && was.securityAudit === true && !recorded?.entry.securityAudit) out(t("budget.replacedMark", { n: Array.isArray(was.covers) ? was.covers.length : 0 }, lang));
    else if (was && (recorded?.replacedDate !== today || (was.securityAudit === true) !== Boolean(recorded?.entry.securityAudit))) out(t("budget.replacedNote", { date: recorded?.replacedDate || "?" }, lang));
    if (recorded?.entry.securityAudit) out(t("budget.securityAudit", {}, lang));
    if (recorded?.entry.goal) out(tShown("budget.goal", { id: recorded.entry.goal.id, n: recorded.entry.goal.open }, lang));
    return refused ? 1 : 0;
  },

  audit(args) {
    const { opts, help } = parseArgs(args, { flags: ["json"] });
    if (help) return helpOut("audit");
    const cwd = projectDir();
    const cfg = config(cwd);
    const due = auditAnswer(cwd, cfg);
    const rel = (/** @type {string} */ p) => relative(cwd, p).split(sep).join("/");
    const own = { configRel: cfg.configPath ? rel(cfg.configPath) : null, logRel: rel(resolve(cwd, cfg.paths.metricsLog)) };
    // Only a security audit reads the paths; a git that fails stops the command, as everywhere. Links and gitlinks
    // by their mode in the index: a link is listed, never followed.
    const index = due.due === false ? null : indexEntries(cwd);
    const paths = index ? sensitivePaths(index.files, cfg, { ...own, links: index.links, gitlinks: index.gitlinks }) : [];
    const code = due.due === null ? 1 : 0;
    // Names a terminal would act on (direction overrides, C1 controls, line separators) as \u escapes: still JSON.
    if (opts.json) return (out(jsonShown({ slot: due.due === false ? "feature" : "security", ...due, log: cfg.paths.metricsLog, paths })), code);
    const lang = cfg.language;
    // The log's name as the config gives it, and an error's text, shown on one line (tShown).
    const vars = { every: due.every, cycles: due.cycles, since: due.since ?? 0, left: due.every - (due.since ?? 0) - 1, path: [cfg.paths.metricsLog], error: due.error ?? "" };
    if (due.due === false) out(t(due.reason === "off" ? "audit.off" : "audit.feature", vars, lang));
    else out(t("audit.security", { why: tShown(due.error ? "audit.why.error" : `audit.why.${due.reason}`, vars, lang) }, lang));
    // Lines that do not parse count as cycles, so the answer leans to due; budget and doctor say them too.
    if (due.skipped && due.reason !== "off") out(tShown("audit.skipped", { n: due.skipped, path: [cfg.paths.metricsLog] }, lang));
    if (due.due !== false) {
      if (!paths.length) out(t("audit.noPaths", {}, lang));
      // The cycle reads this list as the audit's scope: every name, or past AUDIT_NAMES every file's directory.
      const dirOf = (/** @type {string} */ f) => (f.includes("/") ? `${f.slice(0, f.lastIndexOf("/"))}/` : "./");
      const byName = (/** @type {[string, unknown]} */ [a], /** @type {[string, unknown]} */ [b]) => (a < b ? -1 : 1);
      for (const p of paths) {
        const source = p.off ? t("audit.sourceOff", { source: p.source }, lang) : p.source;
        if (p.rules) {
          // What runs on the machines is named file by file, each with the rule that named it, under its directory.
          /** @type {Map<string, string[]>} */
          const dirs = new Map();
          p.files.forEach((f, i) => dirs.set(dirOf(f), [...(dirs.get(dirOf(f)) ?? []), `${f.slice(f.lastIndexOf("/") + 1)} (${p.rules?.[i]})`]));
          out(t("audit.machine", { source, n: p.files.length }, lang));
          for (const [dir, list] of [...dirs].sort(byName)) out(tShown("audit.machineDir", { dir: [dir], list }, lang));
          const links = p.rules.filter((r) => r === LINK_RULE).length;
          if (links) out(t("audit.links", { n: links, rule: LINK_RULE }, lang));
          const submodules = p.rules.filter((r) => r === SUBMODULE_RULE).length;
          if (submodules) out(t("audit.submodules", { n: submodules, rule: SUBMODULE_RULE }, lang));
          continue;
        }
        // Only the risky sources, which can be large, are summarized: every file's directory, with its count.
        const summed = p.files.length > AUDIT_NAMES && ["review.impactRequiredGlobs", "init-scan risky"].includes(p.source);
        /** @type {Map<string, number>} */
        const dirs = new Map();
        for (const f of p.files) dirs.set(dirOf(f), (dirs.get(dirOf(f)) ?? 0) + 1);
        out(tShown(summed ? "audit.pathsDirs" : "audit.paths", { source, n: p.files.length, d: dirs.size, list: summed ? [...dirs].sort(byName).map(([d, n]) => `${d} (${n})`) : p.files }, lang));
      }
    }
    return code;
  },

  async doctor(args) {
    const { opts, help } = parseArgs(args, { flags: ["json"] });
    if (help) return helpOut("doctor");
    /** @type {string} */
    let cwd;
    try {
      cwd = projectDir();
    } catch (e) {
      // core.bare true in the main checkout: git reads no work tree there, and doctor says why and the fix.
      if (bareWorkTree(process.cwd()) !== "checkout") throw e;
      cwd = process.cwd();
    }
    const res = await checkSetup({ cwd });
    // Beside the report, never in it: no exit code and no count moves for a newer version, or for a failure to ask.
    let check = false;
    try {
      check = loadConfig({ cwd }).updates.check === true;
    } catch {
      // A config that does not load is doctor's own line; what it says of the check is not known, so nothing is asked.
    }
    const update = await updateNotice({ check });
    if (opts.json) {
      const items = res.items.map((i) => ({ level: i.level, key: i.key, text: tShown(i.key, i.vars, res.language) }));
      return (out(jsonShown({ ok: res.ok, items, update })), res.ok ? 0 : 1);
    }
    const mark = { ok: "✓", warn: "!", fail: "✗", unmeasured: "?" };
    // Every value shown as one line can show it: a tracked name or a graph id could otherwise print a line of its own.
    for (const i of res.items) out(`${mark[i.level]} ${tShown(i.key, i.vars, res.language)}`);
    const count = (/** @type {string} */ level) => res.items.filter((i) => i.level === level).length;
    // A check that could not be made is no warning: counted apart, and only when there is one.
    const unmeasured = count("unmeasured") ? t("doctor.summaryUnmeasured", { n: count("unmeasured") }, res.language) : "";
    out(t("doctor.summary", { fail: count("fail"), warn: count("warn") }, res.language) + unmeasured);
    if (update) out(tShown(`update.${update.how}`, { installed: update.installed, latest: update.latest }, res.language));
    return res.ok ? 0 : 1;
  },

  async "commit-check"(args) {
    const { positional, opts, help } = parseArgs(args, { positional: 1, flags: ["hook"], options: ["range"] });
    if (help) return helpOut("commit-check");
    if (opts.range !== undefined) {
      if (opts.hook || positional[0]) throw new UsageError("commit-check --range takes no message file and no --hook");
      return rangeCheck(String(opts.range));
    }
    if (!positional[0]) throw new UsageError("commit-check needs a message file");
    // Every git call the check makes reads objects as they are, and fetches none a partial clone lacks.
    Object.assign(process.env, HOOK_READ_ENV, opts.hook ? HOOK_INDEX_ENV : {});
    let cwd;
    try {
      // Before any gate: past this, the repository the hook asks is the one git commits in.
      const place = opts.hook ? hookElsewhere(process.cwd(), process.env) : null;
      if (place) return (err("untold" in place ? tShown("cli.hookWhereUntold", { error: place.untold }, "en") : t("cli.hookElsewhere", {}, "en")), 1);
      cwd = projectDir();
    } catch (e) {
      // From the commit-msg hook a git that fails lets the commit through, saying so.
      if (!opts.hook) throw e;
      const error = /** @type {Error & { stderr?: unknown }} */ (e);
      err(t("cli.hookGitFailed", { error: String(error.stderr ?? error.message).trim().split("\n")[0] }, "en"));
      return 0;
    }
    // One reading of the config for the whole check, the commit's own (commitConfig).
    let read;
    try {
      read = commitConfig({ cwd, env: process.env, hook: Boolean(opts.hook) });
    } catch (e) {
      // From the commit-msg hook a config no version of which loads must not lock every commit, the one that fixes it
      // included, and a git that fails lets the commit through, as anywhere. Anything else is no verdict on the config,
      // and passing here would pass every later commit unread: refused, in words of its own, as no commit can repair a
      // file git does not hold.
      if (!opts.hook) throw e;
      if (e instanceof ConfigPicked) {
        /** @type {string[]} */
        const refused = [];
        gateFailed(e.cause, "en", refused, t("cli.everyGate", {}, "en"), "cli.configUnmeasured");
        for (const line of refused) err(line);
        return 1;
      }
      const error = masked(oneLine(/** @type {Error} */ (e).message));
      if (e instanceof ConfigUnread) return (err(tShown("cli.hookConfigUnread", { git: masked(e.git), error }, "en")), 0);
      if (e instanceof ConfigError) return (err(tShown("cli.hookConfigBroken", { error }, "en")), 0);
      return (err(tShown("cli.hookConfigRefused", { path: process.env.ENNYN_CONFIG || CONFIG_PATH, error }, "en")), 1);
    }
    const cfg = read.cfg;
    // The message as git gave it. The hook that cannot read it (a file too long to be a string, one that is gone) still
    // runs every gate on what the commit brings, and weighs the message's own checks below; by hand the command fails.
    /** @type {string | null} */
    let message = null;
    /** @type {unknown} */
    let messageUnread = null;
    try {
      message = readFileSync(positional[0], "utf8");
    } catch (e) {
      if (!opts.hook) return (err(t("cli.cannotRead", { path: positional[0], error: oneLine(/** @type {Error} */ (e).message) }, cfg.language)), 1);
      messageUnread = e;
    }
    // An ENNYN_CONFIG naming no file, with no config tracked: the defaults would check another project's rules, so
    // the hook says nothing was checked.
    if (opts.hook && read.absent) return (err(t("cli.hookConfigAbsent", { path: String(process.env.ENNYN_CONFIG) }, "en")), 0);
    for (const s of read.said) {
      const text = tShown(s.key, s.vars, cfg.language);
      if (!opts.hook && s.fails) throw new Error(text);
      err(text);
    }
    // Whether the commit loosens a gate holds for every message, the bypass marker and a skipped subject too, and is
    // said now: nothing a gate below does can skip it. The approval line is read on the narrowest reading of what git
    // may store, comment lines out and cut at a scissors line: `--cleanup=` and `-v` reach no hook, and a line that may
    // not be stored must not count. A line that would have stayed costs moving it, and nothing else.
    // How git will clean the message, read once for the loosening check and the message's own. A failure is said by the
    // shape check below; run by hand it fails the command there.
    /** @type {ReturnType<typeof hookCommitMode> | null} */
    let mode = null;
    /** @type {unknown} */
    let modeError = null;
    if (message !== null) {
      try {
        mode = hookCommitMode({ cwd, message, env: process.env });
      } catch (e) {
        modeError = e;
      }
    }
    let loosens = false;
    if (read.keys.length) {
      /** @type {string[]} */
      let refused;
      // A message not read holds no approval line.
      if (message === null) refused = looseningErrors(read.keys, "", cfg.language);
      else if (mode) refused = looseningErrors(read.keys, storedMessage(message, "strip", mode.comment, true), cfg.language);
      else {
        // With the marker unknown no line can be told from a comment git drops.
        const error = oneLine(String(/** @type {Error & { stderr?: unknown }} */ (modeError).stderr || /** @type {Error} */ (modeError).message));
        refused = [tShown("shape.looseningNoComment", { keys: read.keys.join(", "), error, line: LOOSENING_LINE }, cfg.language)];
      }
      for (const e of refused) err(e);
      loosens = refused.length > 0;
    }
    /** What a gate could not read of what the commit brings, for a reason its content can pick: each refuses it (gateFailed). */
    /** @type {string[]} */
    const unchecked = [];
    /** @type {string[]} */
    let staged = [];
    /** Staged names that are not UTF-8: git cannot be asked for them by name. */
    /** @type {string[]} */
    let notUtf8 = [];
    /** Staged names the commit deletes. */
    /** @type {Set<string>} */
    let deleted = new Set();
    /** Staged names the commit adds. */
    /** @type {Set<string>} */
    let addedNames = new Set();
    try {
      // Outside a repository nothing is staged: the message is all there is to check.
      if (repoPath("--git-dir", { cwd }) !== null) {
        const listed = stagedNames(cwd, { env: process.env });
        ({ paths: staged, notUtf8, deleted, added: addedNames } = listed);
        if (listed.deletedUnread) err(t("cli.stagedDeletedUnread", { mb: NAMES_BUFFER / 1024 / 1024 }, cfg.language));
      }
    } catch (e) {
      if (!opts.hook) throw e;
      gateFailed(e, cfg.language, unchecked, t("cli.everyGate", {}, cfg.language), "cli.stagedUnmeasured");
    }
    /** What the commit adds or changes: a read of anything else is context (gateFailed). */
    const bringing = new Set(staged.filter((p) => !deleted.has(p)));
    const brings = (/** @type {string} */ p) => bringing.has(p);
    const shownNames = (/** @type {string[]} */ list) => list.slice(0, 3).map((p) => shown(masked(p), { name: true }).text).join(", ");
    /**
     * Both versions of `paths` for a gate: what cannot be read is held to its names and weighed by each name (gateFailed),
     * a line for each kind of failure. Read by hand, any failure fails the command. A name not read is not in the map.
     * @param {string[]} paths @param {string} gate @param {string} key
     */
    const gateRead = (paths, gate, key) => {
      const { versions, unaskable, failed } = stagedVersionsEach(cwd, paths, { env: process.env });
      /** @type {Map<string, { path: string, error: unknown }[]>} */
      const kinds = new Map();
      for (const lost of [...unaskable.map((path) => ({ path, error: /** @type {unknown} */ (new Error(t("cli.ciCalleesNoName", {}, cfg.language))) })), ...failed]) {
        if (!opts.hook) throw lost.error;
        const kind = `${brings(lost.path)} ${machineFault(lost.error)}`;
        const group = kinds.get(kind);
        if (group) group.push(lost);
        else kinds.set(kind, [lost]);
      }
      for (const group of kinds.values()) gateFailed(group[0].error, cfg.language, unchecked, gate, key, { paths: shownNames(group.map((l) => l.path)) }, brings(group[0].path));
      return versions;
    };
    // The config holds every rule's text: it names the literal without breaking the rule.
    const exempt = cfg.configPath ? [relative(cwd, cfg.configPath).split(sep).join("/")] : [];
    // The lines review.forbidden reads: those of the staged paths a rule names. Unread, the hook says so and the
    // rest of the check still runs; run by hand, the command fails.
    /** @type {Map<string, import("../core/git.mjs").AddedLine[]> | undefined} */
    let addedLines;
    /** Files that look like UTF-16 or UTF-32 and could not be read whole to be decoded, with why. */
    /** @type {Map<string, string>} */
    const wideUnread = new Map();
    const ruled = staged.filter((p) => brings(p) && !exempt.includes(p) && cfg.review.forbidden.some((/** @type {{ paths: string[] }} */ r) => matchAny(p, r.paths)));
    // A name that is not UTF-8 may read the same as another staged name: neither is asked for, both are said.
    const unnamed = [...new Set(ruled.filter((p) => notUtf8.includes(p) && cfg.review.forbidden.some((/** @type {{ paths: string[], except?: string[] }} */ r) => matchAny(p, r.paths) && !matchAny(p, r.except ?? []))))];
    if (unnamed.length) {
      const said = t("cli.forbiddenNamesUnread", { n: unnamed.length, paths: namesShown(unnamed) }, cfg.language);
      if (!opts.hook) throw new Error(said);
      unchecked.push(said);
    }
    const named = ruled.filter((p) => !notUtf8.includes(p));
    if (named.length) {
      // From the hook a diff call that fails or is stopped loses its own paths, said; by hand the command fails.
      /** @type {Map<string, string>} */
      const unread = new Map();
      try {
        addedLines = stagedAddedLines(cwd, named, { env: process.env, wideUnread, ...(opts.hook ? { unread } : {}) });
      } catch (e) {
        if (!opts.hook) throw e;
        gateFailed(e, cfg.language, unchecked, "review.forbidden", "cli.forbiddenUnmeasured");
      }
      for (const [why, paths] of byReason(unread)) err(t("cli.forbiddenReadFailed", { n: paths.length, paths: namesShown(paths), error: why }, cfg.language));
    }
    // security.secrets: every file and name the commit adds, except as the commit's own config holds it, read
    // apart from review.forbidden and before the message: what the files bring stands when the message check fails.
    const secrets = await secretScan(cwd, cfg, read.headExcept, notUtf8, Boolean(opts.hook), bringing.size > 0);
    for (const said of secrets.said) err(said);
    // CI files (security.ci): the uses, triggers and permissions the commit brings, against HEAD's version. The
    // files under the directories `security.ci.paths` names are read with the staged ones, and every local callee
    // their `uses` name, by path: a caller's change can reach a reusable workflow or an action it calls. Reading
    // that context can fail, or stop at a depth, without turning the check of the staged files off: what it could
    // not read is said. Like review.forbidden it holds for every message, and what git cannot give is said, never
    // passed as clean; a text the commit brings that the reading cannot take is refused, file by file (checks/ci.mjs).
    // The staged list tells what the commit brings from what it leaves or deletes, so each failure is weighed by that.
    const ciRule = cfg.security.ci;
    const isCi = (/** @type {string} */ p) => matchAny(p, ciRule.paths) && !matchAny(p, ciRule.except);
    /** @type {{ errors: string[], warnings: string[] }} */
    let ci = { errors: [], warnings: [] };
    if (staged.some(isCi)) {
      try {
        // Where callers live: each glob's directory before its first wildcard; an action-file glob ("**/action.yml")
        // names callees, which are read by path; any other glob with no directory means the whole index.
        const dirs = [...new Set(ciRule.paths.flatMap((/** @type {string} */ g) => {
          const at = g.search(/[*?[{]/);
          const lit = at === -1 ? g : g.slice(0, at);
          const dir = lit.includes("/") ? lit.slice(0, lit.lastIndexOf("/")) : "";
          return dir === "" && /(^|\/)action\.(?:ya?ml|\{[^}]*\})$/.test(g) ? [] : [dir];
        }))];
        /** @type {{ paths: string[], notUtf8: string[] }} */
        let callers = { paths: [], notUtf8: [] };
        try {
          if (dirs.length) callers = indexNames(cwd, { env: process.env, paths: dirs.includes("") ? [] : dirs });
        } catch (e) {
          if (!opts.hook) throw e;
          gateFailed(e, cfg.language, unchecked, "security.ci", "cli.ciCallersUnread", {}, false);
        }
        const all = [...new Set([...staged.filter(isCi), ...callers.paths.filter(isCi)])];
        const ciUnnamed = all.filter((p) => notUtf8.includes(p) || callers.notUtf8.includes(p));
        // A name git cannot be asked for fails a hand run when the commit brings it; one it leaves alone or deletes is said.
        const stagedUnnamed = ciUnnamed.filter(brings);
        const trackedUnnamed = ciUnnamed.filter((p) => !brings(p));
        if (stagedUnnamed.length) {
          const said = t("cli.ciNamesUnread", { n: stagedUnnamed.length, paths: shownNames(stagedUnnamed) }, cfg.language);
          if (!opts.hook) throw new Error(said);
          unchecked.push(said);
        }
        if (trackedUnnamed.length) err(t("cli.ciTrackedUnread", { n: trackedUnnamed.length, paths: shownNames(trackedUnnamed) }, cfg.language));
        const versions = gateRead(all.filter((p) => !ciUnnamed.includes(p)), "security.ci", "cli.ciFilesUnread");
        // Callees by path, a level a round, each new file parsed once; a candidate in neither the index nor HEAD is
        // no file. Past CALLEE_ROUNDS levels, or when a read fails, what is left is said (ciSet names it missing):
        // every CI file the commit brings is in `versions` already, so a callee asked for here is context.
        const tried = new Set(versions.keys());
        let fresh = new Map(versions);
        for (let round = 0; fresh.size && round < CALLEE_ROUNDS; round++) {
          const want = ciCallees(fresh).filter((p) => isCi(p) && !tried.has(p));
          fresh = new Map();
          if (!want.length) break;
          for (const p of want) tried.add(p);
          // A candidate costs only itself: one that cannot be read is named, and the round reads on.
          for (const [p, v] of gateRead(want, "security.ci", "cli.ciCalleesUnread")) if (v.staged || v.head || v.unread || v.headUnread) versions.set(p, v), fresh.set(p, v);
        }
        ci = ciMessages(versions, cfg.language);
      } catch (e) {
        if (!opts.hook) throw e;
        gateFailed(e, cfg.language, unchecked, "security.ci", "cli.ciUnmeasured", {}, staged.some((p) => isCi(p) && brings(p)));
      }
    }
    // Lock files and .npmrc (security.deps): what the commit brings, against HEAD's version. Like review.forbidden
    // it holds for every message; what the registry does not answer is said, never passed as clean.
    const depsRule = cfg.security.deps;
    /** @type {{ errors: string[], warnings: string[] }} */
    let deps = { errors: [], warnings: [] };
    let stagedLocks = staged.filter((p) => lockPath(p, depsRule.paths));
    // An .npmrc counts where npm reads it for the project: at the top, or next to a lock file the paths name.
    const npmrcs = depsRule.paths.length ? staged.filter(npmrcPath) : [];
    let readNpmrc = npmrcs.filter((p) => dirOf(p) === "" || stagedLocks.some((l) => dirOf(l) === dirOf(p)));
    const besideNone = npmrcs.filter((p) => !readNpmrc.includes(p));
    // A package.json holds dependency specs npm may fetch from (the root's, a workspace's, a linked folder's): a
    // staged one outside node_modules brings in every lock the index holds at or above its folder.
    const pkgs = depsRule.paths.length ? staged.filter((p) => pkgJsonPath(p) && !p.split("/").includes("node_modules")) : [];
    const above = (/** @type {string} */ lock, /** @type {string} */ p) => dirOf(lock) === "" || dirOf(p) === dirOf(lock) || dirOf(p).startsWith(`${dirOf(lock)}/`);
    if (besideNone.length || pkgs.length) {
      try {
        const dirs = [...new Set(besideNone.map(dirOf))];
        const listed = indexNames(cwd, { env: process.env, paths: pkgs.length || dirs.includes("") ? [] : dirs }).paths;
        readNpmrc = [...readNpmrc, ...besideNone.filter((p) => listed.some((l) => dirOf(l) === dirOf(p) && lockPath(l, depsRule.paths)))];
        stagedLocks = [...new Set([...stagedLocks, ...listed.filter((l) => lockPath(l, depsRule.paths) && pkgs.some((p) => above(l, p)))])];
      } catch (e) {
        if (!opts.hook) throw e;
        gateFailed(e, cfg.language, unchecked, "security.deps", "cli.depsUnmeasured", {}, false);
      }
    }
    const depsPaths = [...new Set([...stagedLocks, ...stagedLocks.map((l) => (dirOf(l) ? `${dirOf(l)}/package.json` : "package.json")), ...readNpmrc])];
    // A name git cannot be asked for that the commit deletes holds nothing to judge.
    const depsUnnamed = depsPaths.filter((p) => notUtf8.includes(p) && brings(p));
    if (depsUnnamed.length) {
      // Shown as a report shows a name: a direction mark or a control character in it is escaped.
      const said = tShown("cli.depsNamesUnread", { n: depsUnnamed.length, paths: depsUnnamed.slice(0, 3) }, cfg.language);
      if (!opts.hook) throw new Error(said);
      unchecked.push(said);
    }
    const depsNamed = depsPaths.filter((p) => !notUtf8.includes(p));
    if (depsNamed.length) {
      /** gateRead, where a file not read stands as unread on both sides: never as no file, no package.json as no dependency. @param {string[]} paths */
      const depsRead = (paths) => {
        const read = gateRead(paths, "security.deps", "cli.depsFilesUnread");
        for (const p of paths) if (!read.has(p)) read.set(p, { staged: null, head: null, unread: "failed", headUnread: "failed" });
        return read;
      };
      const versions = depsRead(depsNamed);
      // The .npmrc beside a staged lock the commit leaves alone names the registry npm asks for an entry with no
      // resolved URL: read from the index, and only when such an entry asks for it.
      const beside = (/** @type {string} */ dir) => npmrcHeld(cwd, dir, process.env);
      const kinds = (/** @type {string[]} */ paths) => indexKinds(cwd, paths, { env: process.env });
      // The package.json files a lock names in folders of their own (workspaces, links' targets), read from the
      // index in one go.
      const pkgRead = (/** @type {string[]} */ paths) => {
        const read = depsRead(paths);
        return new Map(paths.map((p) => {
          const v = read.get(p);
          return [p, { staged: pkgJson(v?.staged ?? null, v?.unread ? { key: v.unread } : undefined), head: pkgJson(v?.head ?? null, v?.headUnread ? { key: v.headUnread } : undefined) }];
        }));
      };
      try {
        deps = await depsMessages(versions, depsRule, cfg.language, { beside, kinds, pkgRead });
      } catch (e) {
        if (!opts.hook) throw e;
        gateFailed(e, cfg.language, unchecked, "security.deps", "cli.depsUnmeasured", {}, depsNamed.some(brings));
      }
    }
    // review.forbidden and the secrets the message holds are about content, not the message's shape: each runs apart
    // from it, so no throw of the shape check below skips them.
    /** @type {{ errors: string[], warnings: string[] }} */
    let forbidden = { errors: [], warnings: [] };
    if (addedLines) {
      try {
        forbidden = forbiddenResult(addedLines, cfg, exempt, wideUnread);
      } catch (e) {
        if (!opts.hook) throw e;
        gateFailed(e, cfg.language, unchecked, "review.forbidden", "cli.forbiddenUnmeasured");
      }
    }
    /** @type {string[]} */
    let messageSecrets = [];
    if (message !== null) {
      try {
        // With how git cleans it unknown, the message is read whole: a superset of what any cleanup stores.
        messageSecrets = secretErrors({ config: cfg, message, comment: mode ? mode.comment : null, cut: mode?.cut ?? false });
      } catch (e) {
        if (!opts.hook) throw e;
        gateFailed(e, cfg.language, unchecked, "security.secrets", "cli.messageSecretsUnmeasured");
      }
    }
    const privateText = privateTextErrors({ cwd, cfg, hook: Boolean(opts.hook), staged, notUtf8, brings, addedNames, message, mode, unchecked, gateRead });
    /** @type {{ ok: boolean, errors: string[], warnings?: string[] }} */
    let res = { ok: true, errors: [] };
    if (message === null) {
      // The message's own checks cannot run: weighed as a gate's read (gateFailed), said for a fault of the machine,
      // refused for a failure the message itself can pick. One too long to be a string is refused in words of its own
      // that name a way out: a verbose commit of a large change puts its whole diff in the file.
      const code = /** @type {{ code?: unknown } | null} */ (messageUnread)?.code;
      if (code === "ERR_STRING_TOO_LONG" || code === "ERR_FS_FILE_TOO_LARGE") unchecked.push(t("cli.hookMessageTooLong", { path: positional[0], error: oneLine(String(/** @type {Error} */ (messageUnread).message)) }, cfg.language));
      else gateFailed(messageUnread, cfg.language, unchecked, t("cli.messageGate", {}, cfg.language), "cli.hookMessageUnreadable", { path: positional[0], paths: positional[0] });
    } else {
      try {
        if (!mode) throw modeError;
        const { cleanup, comment, cut } = mode;
        const fold = foldTarget(cwd, message, cleanup, comment, cut);
        if (fold.missed) err(t("cli.foldNotFound", { subject: fold.subject, where: t(`cli.foldWhere.${fold.missed}`, {}, cfg.language) }, cfg.language));
        res = shapeOf(message, { config: cfg, stagedPaths: staged, cleanup, cut, comment, foldTarget: fold.target });
      } catch (e) {
        // The shape alone: a git that fails is no reason to lock commits, so the hook says it was not checked. Every gate
        // on what the commit brings, the message's secrets among them, ran apart from it.
        if (!opts.hook) throw e;
        const error = /** @type {Error & { stderr?: unknown }} */ (e);
        err(t("cli.hookMessageUnchecked", { error: masked(typeof error.stderr === "string" ? error.stderr.trim().split("\n")[0] : error.message) }, cfg.language));
      }
    }
    for (const e of [...unchecked, ...ci.errors, ...deps.errors, ...secrets.errors, ...forbidden.errors, ...messageSecrets, ...privateText, ...res.errors]) err(e);
    for (const w of [...(res.warnings ?? []), ...forbidden.warnings, ...ci.warnings, ...deps.warnings]) err(w);
    return res.ok && !loosens && !unchecked.length && !ci.errors.length && !deps.errors.length && !secrets.errors.length && !forbidden.errors.length && !messageSecrets.length && !privateText.length ? 0 : 1;
  },

  async deps(args) {
    const { opts, help } = parseArgs(args, { flags: ["json"] });
    if (help) return helpOut("deps");
    const cwd = projectDir();
    const cfg = config(cwd);
    const lang = cfg.language;
    const rule = /** @type {import("../checks/deps.mjs").DepsRule} */ (cfg.security.deps);
    // What npm installs from: the tracked lock files the paths name, and the lock files beside each package.json,
    // tracked or not (one that is ignored is still the one npm reads); the .npmrc npm reads beside them and at the
    // top. With the check off (paths []), nothing.
    const inRepo = repoPath("--git-dir", { cwd }) !== null;
    const tracked = inRepo ? git(["-c", "core.quotePath=false", "ls-files", "-z"], { cwd }).split("\0").filter(Boolean) : [];
    const off = !rule.paths.length;
    /** @type {{ path: string, reason: import("../checks/deps.mjs").Reason }[]} */
    const unreadFiles = [];
    // Every project file is read as readIfThere reads: a link to a device, a pipe, a file past READ_LIMIT throws,
    // naming the path, and is said as not checked. A top package.json that cannot be read is there: hasDeps says it.
    const hasTopPackage = (() => {
      try {
        return readIfThere(resolve(cwd, "package.json")) !== null;
      } catch {
        return true;
      }
    })();
    const pkgDirs = off ? [] : [...new Set([...tracked.filter((f) => /(^|\/)package\.json$/.test(f) && !f.split("/").includes("node_modules")).map(dirOf), ...(hasTopPackage ? [""] : [])])].sort();
    const near = pkgDirs.flatMap((dir) => {
      try {
        return readdirSync(resolve(cwd, dir || ".")).map((f) => (dir ? `${dir}/${f}` : f));
      } catch (e) {
        // A package.json git lists in a directory the work tree no longer has: nothing is installed there.
        if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ENOENT") unreadFiles.push({ path: dir || ".", reason: { key: "readFailed", vars: { error: oneLine(/** @type {Error} */ (e).message) } } });
        return [];
      }
    });
    const locks = off ? [] : [...new Set([...tracked.filter((f) => lockPath(f, rule.paths)), ...near.filter((f) => lockPath(f, rule.paths))])].sort();
    const lockDirs = new Set(locks.map(dirOf));
    const npmrcs = off ? [] : [...new Set([...tracked, ...near].filter((f) => npmrcPath(f) && (dirOf(f) === "" || lockDirs.has(dirOf(f)))))].sort();
    const untracked = inRepo ? [...locks, ...npmrcs].filter((f) => !tracked.includes(f)) : [];
    // Dependencies of another ecosystem, named by their files (tracked; outside a repository the top folder's): none of
    // them is read, so each is unmeasured, never clean.
    const topNames = () => {
      try {
        return readdirSync(cwd);
      } catch {
        return [];
      }
    };
    // Under a test, fixtures, examples or vendor folder they may be test data, vendored code or what CI installs: named
    // apart, and counted unmeasured all the same, since a folder's name does not say which.
    /** @type {Map<string, string[]>} */
    const others = new Map();
    /** @type {Map<string, string[]>} */
    const othersApart = new Map();
    for (const f of off ? [] : inRepo ? tracked : topNames()) {
      const kind = otherManifest(f);
      const into = setApart(f) ? othersApart : others;
      if (kind) into.set(kind, [...(into.get(kind) ?? []), f]);
    }
    const otherFiles = [...others.values(), ...othersApart.values()].flat().length;
    /** @type {(import("../checks/deps.mjs").LockEntry & { path: string })[]} */
    const entries = [];
    /** @type {(import("../checks/deps.mjs").LockEntry & { path: string })[]} */
    const links = [];
    /** @type {(import("../checks/deps.mjs").LockEntry & { path: string })[]} */
    const specs = [];
    /** @type {{ path: string, line: string, reason?: import("../checks/deps.mjs").Reason, kind?: "registry" | "indirect" }[]} */
    const npmrcLines = [];
    // A read that failed, said by the repository's name for the file: the reader's message names the absolute path.
    const failed = (/** @type {string} */ path, /** @type {unknown} */ e) => {
      const error = oneLine(/** @type {Error} */ (e).message);
      const named = `${resolve(cwd, path)} could not be read: `;
      unreadFiles.push({ path, reason: { key: "readFailed", vars: { error: error.startsWith(named) ? error.slice(named.length) : error } } });
    };
    const read = (/** @type {string} */ path) => {
      try {
        const bytes = readBytesIfThere(resolve(cwd, path));
        // Listed a moment ago (a link to nothing, or gone since): npm reads no file there either, and none was measured.
        if (bytes === null) throw new Error("nothing is there");
        const text = lockText(bytes);
        if (text === null) unreadFiles.push({ path, reason: { key: "notText" } });
        return text;
      } catch (e) {
        failed(path, e);
        return null;
      }
    };
    for (const path of locks) {
      const text = read(path);
      if (text === null) continue;
      // The package.json files npm reads for dependency specs, as the work tree holds them, regular files only.
      /** @param {string} folder @returns {import("../checks/deps.mjs").Pkg} */
      const pkgAt = (folder) => {
        const at = pkgPathOf(path, folder);
        try {
          return pkgJson(readRegular(cwd, resolve(cwd, at), { limit: READ_LIMIT }));
        } catch (e) {
          return { unread: { key: "readFailed", vars: { error: oneLine(/** @type {Error} */ (e).message) } } };
        }
      };
      const lock = lockEntries(text, { pkg: pkgAt(""), folders: pkgAt });
      if (lock.unread !== undefined) unreadFiles.push({ path, reason: lock.unread });
      else {
        // One line for each entry, however many places in the tree hold it.
        const seen = new Set();
        for (const e of lock.entries) {
          const k = `${e.name}@${e.version} ${e.resolved ?? ""} ${e.integrity ?? ""}`;
          if (!seen.has(k)) seen.add(k), entries.push({ ...e, path });
        }
        append(links, lock.links.map((e) => ({ ...e, path })));
        // Dependency specs npm may fetch from: judged by their source only, never counted as entries or asked of OSV;
        // a package.json it cannot read is unmeasured.
        append(specs, lock.specs.map((e) => ({ ...e, path })));
        for (const u of lock.pkgUnread) unreadFiles.push({ path: pkgPathOf(path, u.folder), reason: u.reason });
      }
    }
    /** @type {string[]} */
    const npmrcChanged = [];
    for (const path of npmrcs) {
      const text = rule.paths.length ? read(path) : null;
      if (text === null) continue;
      // The registry of an entry with no resolved URL is read from the .npmrc the index holds, as the hook reads it.
      if (inRepo && tracked.includes(path)) {
        const held = npmrcHeld(cwd, dirOf(path));
        if (held && held.staged && lockText(held.staged) !== text) npmrcChanged.push(path);
      }
      const f = npmrcFindings(text, rule);
      append(npmrcLines, [...f.refuse.map((r) => ({ path, line: `${r.n}: ${r.line}`, kind: r.kind })), ...f.said.map((x) => ({ path, line: `${x.n}: ${x.line}`, reason: x.reason }))]);
    }
    // Where npm fetches each entry from, judged as the hook judges it (judgeLock): a source no list names, git, a
    // path out of the repository is a problem; an entry a listed registry proves is asked about as that registry's.
    // The .npmrc beside each lock and the paths inside the repository are read from the index.
    /** @type {Map<import("../checks/deps.mjs").LockEntry, ReturnType<typeof judgeEntry>>} */
    const judged = new Map();
    /** @type {{ entry: import("../checks/deps.mjs").LockEntry & { path: string }, reason: import("../checks/deps.mjs").Reason }[]} */
    const mismatched = [];
    /** @type {{ entry: import("../checks/deps.mjs").LockEntry & { path: string }, reason: import("../checks/deps.mjs").Reason, kind: "unlisted" | "git" }[]} */
    const refusedSources = [];
    /** @type {Map<string, (name: string) => { url: string } | { reason: import("../checks/deps.mjs").Reason }>} */
    const resolvers = new Map();
    /** @type {{ entry: import("../checks/deps.mjs").LockEntry & { path: string }, reason: import("../checks/deps.mjs").Reason }[]} */
    const unmeasuredHere = [];
    // Outside a repository there is no index: the .npmrc beside a lock is the work tree's (said below).
    const npmrcOnDisk = (/** @type {string} */ dir) => {
      const here = npmrcs.filter((p) => dirOf(p) === dir);
      const name = here.find((p) => p === ".npmrc" || p.endsWith("/.npmrc")) ?? here[0];
      if (name === undefined) return undefined;
      try {
        const staged = readBytesIfThere(resolve(cwd, name));
        return staged === null ? { staged: null, unread: "readFailed" } : { staged };
      } catch {
        return { staged: null, unread: "readFailed" };
      }
    };
    for (const path of locks) {
      const dir = dirOf(path);
      const registryFor = (/** @type {string} */ name) => {
        let r = resolvers.get(dir);
        if (!r) resolvers.set(dir, (r = registryResolver(inRepo ? npmrcHeld(cwd, dir) : npmrcOnDisk(dir))));
        return r(name);
      };
      const mine = links.filter((e) => e.path === path);
      const r = judgeLock([...entries.filter((e) => e.path === path), ...specs.filter((e) => e.path === path)], mine, rule, { lockDir: dir, registryFor, kinds: inRepo ? (paths) => indexKinds(cwd, paths) : undefined });
      for (const [e, j] of r.judged) judged.set(e, j);
      const at = (/** @type {import("../checks/deps.mjs").LockEntry} */ e) => ({ ...e, path });
      // What the judgment could not measure and no advisory query will name: links, and reads that failed.
      append(unmeasuredHere, r.unread.filter((u) => mine.includes(/** @type {any} */ (u.entry)) || ["indexUnread", "noResolvedUnread", "shrinkwrap"].includes(u.reason.key)).map((u) => ({ entry: at(u.entry), reason: u.reason })));
      append(mismatched, r.refused.mismatch.map((x) => ({ entry: at(x.entry), reason: x.reason })));
      append(refusedSources, [...r.refused.unlisted.map((x) => ({ entry: at(x.entry), reason: x.reason, kind: /** @type {const} */ ("unlisted") })), ...r.refused.git.map((x) => ({ entry: at(x.entry), reason: x.reason, kind: /** @type {const} */ ("git") }))]);
    }
    const proven = entries.map((e) => {
      const j = judged.get(e);
      return j && "listed" in j ? { ...j.listed, path: e.path } : e;
    });
    const scripts = entries.filter((e, i) => e.scripts && !rule.allowScripts.includes(String(e.resolved)) && !("origin" in registryOf(proven[i], rule) && rule.allowScripts.includes(e.name)));
    const found = await advisoriesOf(proven.filter((_, i) => !("refuse" in (judged.get(entries[i]) ?? {}))), rule);
    // One name@version from two places: the place shows, so two lines never read alike.
    const originOf = (/** @type {import("../checks/deps.mjs").LockEntry} */ e) => {
      try {
        return e.resolved ? new URL(e.resolved).origin : "—";
      } catch {
        return e.resolved ?? "—";
      }
    };
    /** @type {Map<string, Set<string>>} */
    const sources = new Map();
    for (const e of entries) sources.set(`${e.path}\0${e.name}@${e.version}`, new Set([...(sources.get(`${e.path}\0${e.name}@${e.version}`) ?? []), originOf(e)]));
    const where = (/** @type {(import("../checks/deps.mjs").LockEntry & { path?: string }) | null} */ e) =>
      e ? `${e.spec ? `${e.name} ← ${e.spec.from}` : e.version ? `${e.name}@${e.version}` : e.name} (${e.path}${(sources.get(`${e.path}\0${e.name}@${e.version}`)?.size ?? 0) > 1 ? `; ${originOf(e)}` : ""})` : "—";
    // A package.json with dependencies and no lock beside it or above it (a workspace's lock sits at its root):
    // what npm installs there is unmeasured. One it cannot read may have some.
    // One that cannot be read is said with why; one that does not parse may have some.
    const hasDeps = (/** @type {string} */ dir) => {
      const path = dir ? `${dir}/package.json` : "package.json";
      let text;
      try {
        text = readIfThere(resolve(cwd, path));
      } catch (e) {
        failed(path, e);
        return false;
      }
      if (text === null) return false;
      try {
        const pkg = JSON.parse(text);
        return ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].some((k) => pkg?.[k] && typeof pkg[k] === "object" && Object.keys(pkg[k]).length);
      } catch {
        return true;
      }
    };
    const lockless = pkgDirs.filter((d) => ![...lockDirs].some((l) => l === "" || l === d || d.startsWith(`${l}/`)) && hasDeps(d));
    const unchecked = found.unread.length + unreadFiles.length + npmrcLines.filter((l) => l.reason).length + lockless.length + unmeasuredHere.length + otherFiles;
    const problems = found.advisories.length + scripts.length + mismatched.length + refusedSources.length + npmrcLines.filter((l) => !l.reason).length;
    const clean = !problems && !unchecked;
    const summary = t("deps.summary", { files: locks.length, entries: entries.length, advisories: found.advisories.length, scripts: scripts.length, refused: mismatched.length + refusedSources.length, unchecked }, lang);
    if (opts.json) {
      const text = (/** @type {import("../checks/deps.mjs").Reason} */ r) => ({ code: r.key, reason: reasonText(r, lang) });
      out(jsonShown({ files: locks, npmrc: npmrcs, untracked, npmrcChanged, lockless: lockless.map((d) => (d ? `${d}/package.json` : "package.json")), otherManifests: [...others].map(([ecosystem, paths]) => ({ ecosystem, paths })), otherManifestsApart: [...othersApart].map(([ecosystem, paths]) => ({ ecosystem, paths })), entries: entries.length, advisories: found.advisories.map((a) => ({ ...a, entries: [...new Set(a.entries.map(where))], ...(a.unread ? { unread: text(a.unread) } : {}) })), scripts: scripts.map(where), mismatched: mismatched.map((m) => ({ entry: where(m.entry), ...text(m.reason) })), refused: refusedSources.map((r) => ({ entry: where(r.entry), kind: r.kind, ...text(r.reason) })), npmrcLines: npmrcLines.map((l) => ({ path: l.path, line: l.line, ...(l.reason ? text(l.reason) : { refused: true }) })), unchecked: [...found.unread.map((u) => ({ entry: where(u.entry), ...text(u.reason) })), ...unmeasuredHere.map((u) => ({ entry: where(u.entry), ...text(u.reason) }))], unread: unreadFiles.map((u) => ({ path: u.path, ...text(u.reason) })), clean }));
      // The exit code says it; so does a line on stderr, for a reader of the JSON who only sees the failure.
      if (!clean) err(summary);
      return clean ? 0 : 1;
    }
    if (off) out(t("deps.checkOff", {}, lang));
    else if (!locks.length && !lockless.length) out(t("deps.noLock", {}, lang));
    for (const d of lockless) out(`? ${tShown("deps.noneMeasured", { path: [d ? `${d}/package.json` : "package.json"] }, lang)}`);
    for (const [ecosystem, paths] of others) out(`? ${tShown("deps.otherEcosystem", { ecosystem, path: paths }, lang)}`);
    for (const [ecosystem, paths] of othersApart) out(`? ${tShown("deps.otherEcosystemApart", { ecosystem, path: paths }, lang)}`);
    for (const f of untracked) out(`! ${tShown("deps.untracked", { path: [f] }, lang)}`);
    for (const f of npmrcChanged) out(`! ${tShown("deps.npmrcChanged", { path: [f] }, lang)}`);
    if (!inRepo && locks.length) out(`! ${t("deps.workTree", {}, lang)}`);
    for (const u of unmeasuredHere) out(`? ${tShown("deps.entryUnread", { where: [where(u.entry)], reason: reasonText(u.reason, lang) }, lang)}`);
    for (const u of unreadFiles) out(`? ${tShown("deps.lockUnread", { path: [u.path], reason: reasonText(u.reason, lang) }, lang)}`);
    for (const a of found.advisories) {
      const summaryText = a.unread ? t("deps.recordUnread", { reason: reasonText(a.unread, lang) }, lang) : a.summary;
      out(`✗ ${tShown("deps.advisory", { id: a.id, severity: a.severity || "—", aliases: a.aliases.join(", ") || "—", summary: summaryText, where: [...new Set(a.entries.map(where))] }, lang)}`);
    }
    for (const m of mismatched) out(`✗ ${tShown("deps.mismatchEntry", { where: [where(m.entry)], reason: reasonText(m.reason, lang) }, lang)}`);
    for (const r of refusedSources) out(`✗ ${tShown(r.kind === "git" ? "deps.gitEntry" : "deps.unlistedEntry", { where: [where(r.entry)], reason: reasonText(r.reason, lang) }, lang)}`);
    for (const e of scripts) out(`! ${tShown("deps.scriptEntry", { where: [where(e)] }, lang)}`);
    for (const l of npmrcLines) out(l.reason ? `? ${tShown("deps.npmrcSaid", { path: [l.path], where: [l.line], why: reasonText(l.reason, lang) }, lang)}` : `✗ ${tShown(l.kind === "indirect" ? "deps.npmrcIndirect" : "deps.npmrc", { path: [l.path], where: [l.line] }, lang)}`);
    /** @type {Map<string, string[]>} */
    const byReason = new Map();
    for (const u of found.unread) {
      const k = reasonText(u.reason, lang);
      byReason.set(k, [...(byReason.get(k) ?? []), where(u.entry)]);
    }
    for (const [reason, list] of [...byReason].sort(([a], [b]) => (a < b ? -1 : 1))) out(`? ${tShown("deps.unchecked", { n: list.length, reason, where: list.length > 3 ? [...list.slice(0, 3), t("deps.more", { n: list.length - 3 }, lang)] : list }, lang)}`);
    out(summary);
    return clean ? 0 : 1;
  },

  impact(args) {
    const { opts, help } = parseArgs(args, { options: ["symbol", "files"] });
    if (help) return helpOut("impact");
    const cwd = projectDir();
    const cfg = config(cwd);
    const files = typeof opts.files === "string" ? opts.files.split(",").map((s) => s.trim()).filter(Boolean) : [];
    const symbol = typeof opts.symbol === "string" ? opts.symbol : null;
    out(formatImpactTable(buildImpactTable({ cwd, config: cfg, symbol, files }), cfg));
    return 0;
  },

  siblings(args) {
    const { opts, help } = parseArgs(args, { options: ["symbol", "file", "line", "literal"], flags: ["all"] });
    if (help) return helpOut("siblings");
    const literal = typeof opts.literal === "string" ? opts.literal : null;
    if (literal !== null && (opts.symbol !== undefined || opts.file !== undefined || opts.line !== undefined)) throw new UsageError("--literal goes alone, without --symbol, --file or --line");
    if (literal === "") throw new UsageError("--literal needs a value");
    if (literal === null && (typeof opts.symbol !== "string" || !opts.symbol || typeof opts.file !== "string" || !opts.file)) throw new UsageError("siblings needs --symbol and --file, or --literal");
    const line = opts.line === undefined ? null : intOpt(opts.line, "line");
    if (line === 0) throw new UsageError("--line counts from 1");
    const cwd = projectDir();
    const cfg = config(cwd);
    const lang = cfg.language;
    let found;
    try {
      found = findSiblings({ cwd, config: cfg, file: literal === null ? /** @type {string} */ (opts.file) : null, symbol: literal === null ? /** @type {string} */ (opts.symbol) : null, line, literal });
    } catch (e) {
      if (e instanceof SiblingsError) return (err(`✗ ${tShown(e.key, e.vars, lang)}`), 1);
      return (err(`✗ ${tShown("siblings.unread", { error: oneLineOf(e) }, lang)}`), 1);
    }
    const { query, hits, skipped } = found;
    const what = "literal" in query ? tShown("siblings.ofLiteral", { literal: query.literal }, lang) : tShown("siblings.ofSite", { file: query.file, line: query.line, name: query.name }, lang);
    out(tShown("siblings.head", { what: { shown: what }, features: found.features, sites: found.sites, files: found.files }, lang));
    /** @param {string[]} list */
    const some = (list) => (list.length > 5 ? [...list.slice(0, 5), t("impact.more", { n: list.length - 5 }, lang)] : list);
    if (skipped.links.length) out(tShown("siblings.links", { n: skipped.links.length, files: some(skipped.links) }, lang));
    if (skipped.large.length) out(tShown("siblings.large", { n: skipped.large.length, mb: FILE_LIMIT / 1024 / 1024, files: some(skipped.large) }, lang));
    if (skipped.gone.length) out(tShown("siblings.gone", { n: skipped.gone.length, files: some(skipped.gone) }, lang));
    if (skipped.modules.length) out(tShown("siblings.modules", { n: skipped.modules.length }, lang));
    const floor = FLOOR.toFixed(2);
    if (!hits.length) return (out(t("siblings.none", { floor }, lang)), 0);
    for (const h of opts.all ? hits : hits.slice(0, SHOWN)) {
      const shares = { shown: h.shared.slice(0, 4).map(featureText).join(", ") + (h.shared.length > 4 ? ", …" : "") };
      out(tShown("siblings.hit", { score: h.score.toFixed(2), file: h.site.file, line: h.site.line, name: h.site.name, shares }, lang));
    }
    if (!opts.all && hits.length > SHOWN) out(t("siblings.more", { n: hits.length - SHOWN, floor }, lang));
    return 0;
  },

  rework(args) {
    const { opts, help } = parseArgs(args, { options: ["since", "until", "days"], flags: ["json"] });
    if (help) return helpOut("rework");
    const { since, until } = dateRange(opts);
    const days = opts.days === undefined ? REWORK_DAYS : intOpt(opts.days, "days");
    // Past 2^53 the number read is not the one written, and 400 digits read as Infinity. (gate-record's --start
    // keeps such a number on purpose: a start in nanoseconds is recorded, undated.)
    if (!Number.isSafeInteger(days)) throw new UsageError(`--days must be a whole number up to ${Number.MAX_SAFE_INTEGER}`);
    const cwd = projectDir();
    const cfg = config(cwd);
    const res = reworkRate({ cwd, since, until, days, config: cfg });
    if (opts.json) return (out(jsonShown({ ...res, days })), 0);
    const lang = cfg.language;
    if (res.rate === null) out(t("rework.none", {}, lang));
    else {
      const pct = `${(res.rate * 100).toFixed(1)}%`;
      out(t("rework.summary", { reworked: res.reworked, commits: res.commits, pct, days }, lang));
      if (res.fixCommits * 2 > res.commits) out(t("rework.fixMajority", { fixes: res.fixCommits, commits: res.commits }, lang));
    }
    if (res.censored) out(t("rework.censored", { n: res.censored, days }, lang));
    if (res.skewed) out(t("rework.skewed", { n: res.skewed }, lang));
    if (res.submoduleFixes) out(t("rework.submoduleFixes", { n: res.submoduleFixes }, lang));
    if (res.shallow) out(t("rework.shallow", {}, lang));
    for (const p of res.pairs) {
      // File names from history: shown as one line can show them.
      out(tShown("rework.pair", { origin: p.origin.slice(0, 10), fix: p.fix.slice(0, 10), files: p.files, lines: p.lines, days: p.days }, lang));
    }
    return 0;
  },

  bypass(args) {
    const { opts, help } = parseArgs(args, { options: ["from", "since", "until"], flags: ["json"] });
    if (help) return helpOut("bypass");
    const { since, until } = dateRange(opts);
    // An empty --from (a lost cycle start) must not widen the count to the whole history.
    if (opts.from !== undefined && strOpt(opts.from) === null) throw new UsageError("--from needs a revision");
    const from = strOpt(opts.from) ?? undefined;
    // Objects as the hook reads them: a replace ref must not lay another commit over a loosening.
    Object.assign(process.env, HOOK_READ_ENV);
    const cwd = projectDir();
    const res = bypassUses({ cwd, since, until, from });
    const lang = res.language;
    /** @param {import("../metrics/bypass.mjs").Said} said */
    const text = (said) => t(said.key, said.vars, lang);
    const unread = res.unread.map((u) => ({ hash: u.hash, reason: text(u.reason) }));
    const unmeasured = res.unmeasured.map(text);
    // What could not be compared is no "none loosened".
    const code = unread.length || unmeasured.length ? 1 : 0;
    if (opts.json) return (out(jsonShown({ ...res, unread, unmeasured })), code);
    if (res.shallow) out(t("bypass.shallow", {}, lang));
    for (const hash of res.missed) out(t("bypass.foldMissed", { hash: hash.slice(0, 10) }, lang));
    for (const said of res.unmeasured) out(tShown(said.key, said.vars, lang));
    for (const u of unread) out(tShown("bypass.looseUnread", { hash: u.hash.slice(0, 10), reason: u.reason }, lang));
    if (!res.commits) out(t("bypass.noCommits", {}, lang));
    // The local day, as --since / --until read it. A commit object with no committer time has no day.
    const dayOf = (/** @type {number} */ time) => {
      const d = new Date(time * 1000);
      return Number.isFinite(time) ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` : "—";
    };
    if (res.commits && (res.uses.length || !unmeasured.length)) out(t(res.uses.length ? "bypass.summary" : "bypass.none", { n: res.uses.length, commits: res.commits }, lang));
    // A subject and a reason from history: shown as one line can show them.
    for (const u of res.uses) out(tShown("bypass.item", { hash: u.hash.slice(0, 10), date: dayOf(u.time), subject: u.subject, reason: u.reason || t("bypass.noReason", {}, lang) }, lang));
    // No "none" while anything is unread, and none of a range with no commits to count.
    if (res.loosened.length || (res.commits && !code)) out(t(res.loosened.length ? "bypass.looseSummary" : "bypass.looseNone", { n: res.loosened.length, commits: Math.max(res.commits, res.loosened.length) }, lang));
    for (const l of res.loosened) {
      out(tShown("bypass.looseItem", { hash: l.hash.slice(0, 10), date: dayOf(l.time), subject: l.subject, keys: l.keys.join(", ") }, lang));
      for (const line of l.lines) out(tShown("bypass.looseLine", { line }, lang));
      if (l.unapproved.length) out(tShown("bypass.looseMissing", { keys: l.unapproved.join(", ") }, lang));
    }
    return code;
  },

  leftovers(args) {
    const { opts, help } = parseArgs(args, { flags: ["start", "json"] });
    if (help) return helpOut("leftovers");
    const cwd = projectDir();
    const cfg = config(cwd);
    const lang = cfg.language;
    if (opts.start) {
      const r = recordStart({ cwd, config: cfg });
      if (opts.json) return (out(jsonShown(r)), 0);
      out(tShown("leftovers.started", { path: r.path, head: r.head.slice(0, 10), n: r.untracked, m: r.changed }, lang));
      if (r.replaced) out(tShown("leftovers.replaced", { head: r.replaced.head.slice(0, 10), at: r.replaced.at }, lang));
      if (r.unread.length) out(tShown("leftovers.unread", { n: r.unread.length, path: r.unread[0] }, lang));
      return 0;
    }
    const res = leftovers({ cwd, config: cfg });
    const { untracked, uncommitted } = res;
    const code = untracked.state === "clean" && uncommitted.state === "clean" ? 0 : 1;
    const why = untracked.why ? t(untracked.why.key, untracked.why.vars, lang) : "";
    if (opts.json) return (out(jsonShown({ ...res, untracked: { ...untracked, why: why || undefined } })), code);
    if (res.start) out(t("leftovers.since", { head: res.start.head.slice(0, 10), at: res.start.at }, lang));
    if (res.byPath) out(t("leftovers.byPath", {}, lang));
    if (res.unread.length) out(tShown("leftovers.unread", { n: res.unread.length, path: res.unread[0] }, lang));
    /** @param {string[]} lines */
    const list = (lines) => {
      for (const line of lines.slice(0, LEFTOVERS_SHOWN)) out(line);
      if (lines.length > LEFTOVERS_SHOWN) out(t("leftovers.more", { n: lines.length - LEFTOVERS_SHOWN }, lang));
    };
    out(tShown(`leftovers.untracked.${untracked.state}`, { n: untracked.items.length, why }, lang));
    const kind = (/** @type {{ path: string, committed?: true }} */ i) => (i.path.endsWith("/") ? "Folder" : "") + (i.committed ? "Swept" : "");
    list(untracked.items.map((i) => tShown(`leftovers.item${kind(i)}`, { path: i.path, n: i.files }, lang)));
    out(t(`leftovers.uncommitted.${uncommitted.state}`, { n: uncommitted.items.length }, lang));
    list(uncommitted.items.map((c) => tShown(c.from === undefined ? "leftovers.itemChange" : "leftovers.itemMoved", { code: { shown: c.code }, path: c.path, from: c.from ?? "" }, lang)));
    return code;
  },

  journal(args) {
    const [verb, ...rest] = args;
    if (verb === undefined || verb === "-h" || verb === "--help") return helpOut("journal");
    const cwd = projectDir();
    const cfg = config(cwd);
    /** @type {Record<string, unknown>} */
    let event;
    if (verb === "start") {
      const { opts } = parseArgs(rest, { options: ["cycle", "release", "findings", "tasks"] });
      const tasks = strOpt(opts.tasks);
      event = { ev: "start", cycle: intOpt(opts.cycle, "cycle"), release: strOpt(opts.release), findings: strOpt(opts.findings), tasks: tasks ? tasks.split(",") : [] };
    } else if (verb === "task") {
      const { positional, opts } = parseArgs(rest, { positional: 1, options: ["node", "worktree", "step", "round", "reason"], flags: ["unread"] });
      if (!positional[0]) throw new UsageError("journal task needs a task id");
      event = { ev: "task", id: positional[0] };
      for (const k of ["node", "worktree", "step", "reason"]) if (opts[k] !== undefined) event[k] = strOpt(opts[k]) ?? "";
      if (opts.round !== undefined) event.round = intOpt(opts.round, "round");
      if (opts.unread) event.unread = true;
    } else if (verb === "wait") {
      const { positional, opts } = parseArgs(rest, { positional: 1, flags: ["clear"] });
      if (Boolean(opts.clear) === Boolean(positional[0])) throw new UsageError("journal wait takes the text that waits for the user, or --clear");
      event = { ev: "wait", text: opts.clear ? null : positional[0] };
    } else if (verb === "close") {
      parseArgs(rest, {});
      event = { ev: "close" };
    } else throw new UsageError(`journal: unknown event ${inQuotes(verb)}`);
    try {
      const { path, state, landing } = writeEvent({ cwd, config: cfg, event });
      out(tShown("journal.written", { event: verb, cycle: state.cycle, path }, cfg.language));
      if (landing?.unchecked) out(t("journal.landingUnchecked", { why: landing.unchecked }, cfg.language));
      if (landing?.late) out(t("journal.landingLate", { why: landing.late }, cfg.language));
      if (landing?.unread) out(t("journal.landingUnread", { why: landing.unread }, cfg.language));
      return 0;
    } catch (e) {
      if (!(e instanceof RangeError)) throw e;
      err(tShown("journal.refused", { error: e.message }, cfg.language));
      return 1;
    }
  },

  async status(args) {
    const { opts, help } = parseArgs(args, { flags: ["line", "json"] });
    if (help) return helpOut("status");
    const cwd = projectDir();
    const cfg = config(cwd);
    const lang = cfg.language;
    const { top, path, state, bad, error } = journalAt({ cwd, config: cfg });
    if (error) return (err(tShown("status.unread", { path, error }, lang)), 1);
    if (!state) {
      if (opts.json) out(jsonShown({ journal: path, cycle: null, bad }));
      else if (!opts.line) out(tShown("status.none", { path }, lang));
      return 0;
    }
    const recordPath = startPath(top, cfg.paths.stateDir);
    let start = null;
    let startWhy = "";
    // A record that cannot be read (a link, a folder, no permission) or holds none leaves HEAD and time unmeasured, not the journal unread.
    try {
      const read = readStart(top, recordPath);
      if (read && "bad" in read) startWhy = `${recordPath} is no start record: ${read.bad}`;
      start = read && "record" in read && read.record.top === top ? read.record : null;
    } catch (e) {
      startWhy = /** @type {Error} */ (e).message;
    }
    const startUnread = () => (err(tShown("status.startUnread", { error: startWhy }, lang)), 1);
    /** @type {{ done: number, total: number } | null} */
    let release = null;
    let releaseWhy = "";
    // A status line asks no graph: a graph module would run at every refresh.
    if (state.release && !opts.line) {
      try {
        const graph = await loadGraph({ cwd, config: cfg });
        const f = cfg.graph.fields;
        const node = [...graph.open, ...graph.done].find((n) => n[f.id] === state.release);
        if (!node) releaseWhy = t("status.releaseMissing", { id: state.release }, lang);
        else {
          const needs = needsOf(node, cfg);
          const done = doneIds(graph, cfg);
          release = { done: needs.filter((n) => done.has(n)).length, total: needs.length };
        }
      } catch (e) {
        releaseWhy = /** @type {Error} */ (e).message;
      }
    }
    const s = statusOf({ state, start, release, now: new Date() });
    const pct = s.percent === null ? "—" : percent(s.percent / 100, lang);
    const time = s.minutes === null ? "—" : `${Math.floor(s.minutes / 60)} h ${s.minutes % 60} min`;
    if (opts.json) return (out(jsonShown({ journal: path, ...s, releaseWhy: releaseWhy || undefined, bad })), startWhy ? startUnread() : 0);
    if (opts.line) {
      // A status line shows a cycle that runs: a closed one, as no journal, prints nothing.
      if (!s.open) return 0;
      const { list, more } = tasksFit(s.tasks, 120);
      out(tShown("status.line", { cycle: s.cycle, landed: s.landed, planned: s.planned, pct, tasks: list + (more ? ` +${more}` : ""), waits: s.waits ? t("status.lineWaits", {}, lang) : "" }, lang));
      return 0;
    }
    out(tShown(s.open ? "status.head" : "status.headClosed", { cycle: s.cycle, landed: s.landed, planned: s.planned, pct, time, head: s.head ? s.head.slice(0, 10) : "—" }, lang));
    if (!s.head && !startWhy) out(t("status.noStart", {}, lang));
    for (const task of s.tasks) {
      out(tShown("status.task", { task: taskWord(task), node: task.node ?? "—", worktree: task.worktree ?? "—" }, lang));
      if (task.step === "closed" && task.reason) out(tShown("status.taskClosed", { reason: task.reason }, lang));
      if (task.step === "stopped" && task.reason) out(tShown(task.unread ? "status.taskStoppedUnread" : "status.taskStopped", { reason: task.reason }, lang));
    }
    if (s.waits) out(tShown("status.waits", { text: s.waits }, lang));
    if (release) out(t("status.release", { id: /** @type {string} */ (state.release), done: release.done, total: release.total }, lang));
    else if (state.release) out(tShown("status.releaseUnread", { id: state.release, error: releaseWhy }, lang));
    if (s.findings) out(tShown("status.findings", { path: s.findings }, lang));
    if (bad) out(t("status.bad", { n: bad }, lang));
    out(t("status.data", {}, lang));
    return startWhy ? startUnread() : 0;
  },

  async core(args) {
    const { opts, help } = parseArgs(args, { options: ["value"], flags: ["json", "candidates", "waiting"] });
    if (help) return helpOut("core");
    const value = opts.value === undefined ? null : strOpt(opts.value);
    if (opts.value !== undefined && value === null) throw new UsageError("--value needs a value word, such as low");
    if ([opts.value !== undefined, opts.candidates, opts.waiting].filter(Boolean).length > 1) throw new UsageError("--value, --candidates and --waiting are one each: give one of them");
    const cwd = projectDir();
    const cfg = config(cwd);
    const graph = await pickable(cwd, cfg);
    if (!graph) return 1;
    const f = cfg.graph.fields;
    const lang = cfg.language;
    if (value !== null) {
      // Not done and not declined (a declined one left among the nodes is refused above); a number value by its spelling,
      // and a node with no value has none to match.
      const open = byAge(graph.open.filter((n) => n[f.status] !== cfg.graph.doneStatus && n[f.value] !== undefined && n[f.value] !== null && String(n[f.value]) === value), cfg);
      if (opts.json) return (out(jsonShown(open)), 0);
      out(tShown("core.value", { field: f.value, value, n: open.length }, lang));
      for (const n of open) out(tShown(n[f.cluster] === undefined ? "core.valueItem" : "core.valueItemCluster", { id: String(n[f.id]), cost: String(n[f.cost] ?? "?"), cluster: String(n[f.cluster]) }, lang));
      return 0;
    }
    // Every closing: the open nodes that wait on the user, in the whole graph (a goal leaves none of them out).
    if (opts.waiting) return coreWaiting(cwd, cfg, graph, opts.json === true);
    // A goal (planner.goal) cuts the graph to its open needs, what they need, and the nodes exempt from it.
    const goal = cfg.planner.goal === null ? null : goalPicks(graph, cfg, cwd);
    if (goal === false) return 1;
    const view = goal === null ? graph : goal.view;
    if (opts.candidates) return coreCandidates(cwd, cfg, graph, view, opts.json === true);
    const held = sayHeld(view, cfg, false);
    const pick = pickOldest(view, cfg);
    const split = pick !== null && splitFirst(pick.node, cfg);
    // The other slot: the rest of the ready core nodes by value/cost, the first few and every one that ties with the last.
    const rest = readyNodes(view, cfg).filter((n) => n[f.mechanization] !== true && n !== pick?.node);
    const shown = rest.slice(0, CORE_LIST);
    const last = shown.length ? scoreNode(shown[shown.length - 1], cfg) : null;
    while (shown.length < Math.min(CORE_LIST_MAX, rest.length) && scoreNode(rest[shown.length], cfg) === last) shown.push(rest[shown.length]);
    const more = rest.length - shown.length;
    // None ready: why, read in the same view the pick read (the goal's scope under a goal).
    const none = pick ? null : whyNone(view, cfg);
    const json = { oldest: pick && { node: pick.node, of: pick.oldest, split }, byScore: shown.map((node) => ({ score: scoreNode(node, cfg), node })), more, held, none };
    if (opts.json) return (out(jsonShown(goal === null ? json : { ...json, goal: goal.json })), 0);
    if (goal !== null) {
      const { id, gated, exempt, offGoal } = goal.json;
      if (goal.json.allGated) out(tShown("goal.allGated", { id, list: gated.map(String) }, lang));
      if (exempt.length) out(tShown("goal.exempt", { list: exempt.map(String) }, lang));
      out(t("goal.off", { n: offGoal }, lang));
    }
    if (!pick) {
      // The goal's line above already names its gated needs: the gated line names only the others, so no two lines
      // say the same; with nothing else to say, that line is the whole answer.
      const said = goal?.json.allGated ? new Set(goal.json.gated.map(String)) : new Set();
      const why = /** @type {ReturnType<typeof whyNone>} */ (none);
      const lines = noneLines({ ...why, gated: why.gated.filter((id) => !said.has(String(id))) }, lang);
      if (said.size && !lines.length) return 0;
      out(t("core.none", {}, lang));
      for (const line of lines) out(line);
      return 0;
    }
    const about = (/** @type {Record<string, unknown>} */ n) => ({ id: String(n[f.id]), value: String(n[f.value] ?? "?"), cost: String(n[f.cost] ?? "?") });
    const of = about(pick.oldest);
    if (pick.node === pick.oldest) out(tShown("core.oldest", about(pick.node), lang));
    else out(tShown("core.oldestNeed", { ...about(pick.node), of: of.id, ofValue: of.value, ofCost: of.cost }, lang));
    if (split) out(tShown("core.split", { cost: about(pick.node).cost, weight: costWeight(pick.node, cfg), above: splitAt(cfg) }, lang));
    if (!shown.length) return (out(t("core.scoreNone", {}, lang)), 0);
    out(t("core.score", {}, lang));
    for (const n of shown) {
      const vars = { id: String(n[f.id]), score: scoreNode(n, cfg).toFixed(2), cluster: String(n[f.cluster]) };
      out(tShown(n[f.cluster] === undefined ? "core.scoreItem" : "core.scoreItemCluster", vars, lang));
    }
    if (more) out(t("core.scoreMore", { n: more }, lang));
    return 0;
  },

  async mechanization(args) {
    const { opts, help } = parseArgs(args, { flags: ["json"] });
    if (help) return helpOut("mechanization");
    const cwd = projectDir();
    const cfg = config(cwd);
    const graph = await pickable(cwd, cfg);
    if (!graph) return 1;
    const f = cfg.graph.fields;
    const lang = cfg.language;
    const held = sayHeld(graph, cfg, true);
    const ready = readyMechanization(graph, cfg);
    // The slot ranks by how often each node's class recurred lately; a ledger that cannot say is never read as none.
    /** @type {ReturnType<typeof recentRecurrence> | null} */
    let rec = null;
    if (ready.length) {
      let led;
      try {
        led = loadLedger({ cwd, config: cfg });
      } catch (e) {
        err(`✗ ${tShown("findings.unread", { error: String(/** @type {Error} */ (e).message).trim().split("\n")[0] }, lang)}`);
        return (err(t("mechanization.unmeasured", {}, lang)), 1);
      }
      const line = ledgerLine(led);
      if (!led.there) err(`! ${tShown("mechanization.noLedger", { path: [led.path] }, lang)}`);
      else if (line.level !== "ok" || led.reg === null) return (err(`✗ ${tShown(line.key, line.vars, lang)}`), err(t("mechanization.unmeasured", {}, lang)), 1);
      else {
        rec = recentRecurrence(led.rows, led.reg);
        if (rec.names.length) err(`! ${tShown("mechanization.unlinked", { n: rec.names.length, list: rec.names }, lang)}`);
        for (const n of ready) {
          if (n[f.sourceClass] !== undefined && rec.count(n[f.sourceClass]) === null) err(`! ${tShown("mechanization.classUnknown", { id: String(n[f.id]), value: String(n[f.sourceClass]) }, lang)}`);
        }
      }
    }
    const countOf = (/** @type {Record<string, unknown>} */ n) => (rec === null ? null : rec.count(n[f.sourceClass]));
    const node = pickMechanization(graph, cfg, countOf);
    const score = node ? scoreNode(node, cfg) : null;
    const count = node ? countOf(node) : null;
    const window = rec?.cycles.length ? [rec.cycles[0], rec.cycles[rec.cycles.length - 1]] : null;
    // Always an object, so `held` is read when nothing is ready: `node` null then, and the rest with it (no ledger read).
    if (opts.json) return (out(jsonShown({ node, score, count, cycles: window, held })), 0);
    if (!node) return (out(t("mechanization.none", {}, lang)), 0);
    const vars = { id: String(node[f.id]), score: Number(score).toFixed(2) };
    if (window === null) out(tShown("mechanization.pick", vars, lang));
    else if (count) out(tShown("mechanization.pickCount", { ...vars, class: String(rec?.entry(node[f.sourceClass])), count, from: window[0], to: window[1], cost: String(node[f.cost] ?? "?") }, lang));
    else out(tShown("mechanization.pickUncounted", { ...vars, from: window[0], to: window[1] }, lang));
    return 0;
  },

  async mutate(args) {
    const { positional, opts, help } = parseArgs(args, { positional: 1, options: ["command", "check", "timeout"], flags: ["json", "restore", "force"] });
    if (help) return helpOut("mutate");
    if (opts.restore) {
      if (positional[0] || opts.command || opts.check || opts.timeout || opts.json) throw new UsageError("mutate --restore takes no list and no option but --force");
      const cwd = projectDir();
      const cfg = config(cwd);
      const res = restoreJournal(cwd, journalPath(cwd, cfg.paths.stateDir), { force: Boolean(opts.force) });
      if (res.linked) out(linkNotice(res.linked, cfg.language));
      else out(res.restored ? t("mutate.restored", { file: res.restored }, cfg.language) : t(res.found ? "mutate.restoreClean" : "mutate.restoreNone", {}, cfg.language));
      return 0;
    }
    if (opts.force) throw new UsageError("--force goes with --restore");
    if (!positional[0]) throw new UsageError("mutate needs a mutant list (JSON)");
    const command = strOpt(opts.command);
    if (!command) throw new UsageError("mutate needs --command <test command>");
    const timeout = opts.timeout === undefined ? null : intOpt(opts.timeout, "timeout");
    if (timeout !== null && (timeout === 0 || timeout * 1000 > MAX_TIMEOUT_MS)) throw new UsageError(`--timeout must be from 1 to ${Math.floor(MAX_TIMEOUT_MS / 1000)} seconds`);
    const cwd = projectDir();
    const cfg = config(cwd);
    const lang = cfg.language;
    let text;
    try {
      text = readFileSync(positional[0], "utf8");
    } catch (e) {
      err(t("cli.cannotRead", { path: positional[0], error: /** @type {Error} */ (e).message }, lang));
      return 1;
    }
    const { mutants, problems } = parseMutants(text);
    // One problem a line: each escaped on its own, so none starts a line the list did not.
    if (problems.length) return (err(t("mutate.listProblems", { path: positional[0], problems: { shown: problems.map((p) => unshownEscaped(p)).join("\n- ") } }, lang)), 1);
    const say = (/** @type {string} */ key, /** @type {Record<string, string | number>} */ vars = {}) => (opts.json ? undefined : out(t(key, vars, lang)));
    const res = await runMutants({
      cwd,
      mutants,
      command,
      check: strOpt(opts.check),
      journal: journalPath(cwd, cfg.paths.stateDir),
      timeoutMs: timeout === null ? null : timeout * 1000,
      onBaseline: (b, limit) => say("mutate.baseline", { s: (b.ms / 1000).toFixed(1), timeout: Math.ceil(limit / 1000), twice: Math.ceil((2 * limit) / 1000) }),
      // On stderr as it happens, --json too: a run that fails later still said it.
      onLinked: (l) => err(linkNotice(l, lang)),
      onResult: (r) =>
        say("mutate.item", {
          id: r.id,
          outcome: t(`mutate.outcome.${r.outcome}`, {}, lang),
          file: r.file,
          reason: r.reason ? ` — ${t(r.reason.key, r.reason.vars, lang)}` : "",
        }),
    });
    if (res.restored) err(t("mutate.restored", { file: res.restored }, lang));
    if (res.baseline.exit !== 0) {
      const how = res.baseline.error ?? (res.baseline.exit === null ? res.baseline.signal : `exit ${res.baseline.exit}`);
      err(t("mutate.baselineFailed", { how: String(how), tail: { shown: res.baseline.tail.trimEnd().split("\n").slice(-15).map((l) => unshownEscaped(l)).join("\n") } }, lang));
      return 1;
    }
    const sum = summarizeMutants(res.results);
    if (opts.json) return (out(jsonShown({ ...res, summary: sum })), 0);
    say("mutate.summary", sum);
    const survived = res.results.filter((r) => r.outcome === "survived").map((r) => r.id);
    if (survived.length) say("mutate.survivors", { list: survived.join(", ") });
    if (sum.unchecked || sum.uncheckedSurvived) say("mutate.uncheckedHint", { n: sum.unchecked + sum.uncheckedSurvived });
    return 0;
  },

  "push-check"(args) {
    const { opts, help } = parseArgs(args, { options: ["tested"] });
    if (help) return helpOut("push-check");
    // A hash, as `git rev-parse HEAD` printed it before the whole test ran: a name could move under it.
    if (opts.tested !== undefined && !/^[0-9a-f]{7,64}$/i.test(String(opts.tested))) throw new UsageError("--tested takes the commit's hash");
    const cwd = projectDir();
    const cfg = config(cwd);
    const lang = cfg.language;
    const n = unpushedCount(cwd);
    const max = cfg.push.warnAtUnpushed;
    if (n === null) out(t("push.unmeasured", {}, lang));
    else if (n > max) out(t("push.warn", { n, max }, lang));
    else out(t("push.ok", { n, max }, lang));
    // The verdict is one function (checks/push-mode.mjs), which the push hook reads too, taken there without the fetch.
    // A step that throws late in it leaves the lines said before it: printed, then the error as any command's.
    /** @type {import("../checks/push-mode.mjs").Said[]} */
    const said = [];
    let verdict;
    try {
      verdict = pushVerdict(cwd, cfg, { tested: opts.tested === undefined ? undefined : String(opts.tested), said });
    } finally {
      for (const line of saidText(said, lang)) out(line);
    }
    return verdict.exit;
  },

  async "private-text"(args) {
    const { positional, opts, help } = parseArgs(args, { flags: ["exact"], positional: 1 });
    if (help) return helpOut("private-text");
    if (positional[0] !== "add") throw new UsageError("private-text takes add, with the words on stdin, one a line");
    const cwd = projectDir();
    const cfg = config(cwd);
    const lang = cfg.language;
    const path = literalsPath(cwd, cfg);
    // A list that does not read as one is not added to: the hook would read none of it.
    readLiterals(cwd, cfg);
    // From stdin, never an argument: a word on a command line stays in the shell's history. No word is ever printed.
    const words = readFileSync(0, "utf8").split("\n").map((w) => w.trim()).filter(Boolean);
    const entries = words.map((w) => literalEntry(w, !opts.exact));
    const bad = entries.flatMap((e, i) => (e === null ? [i + 1] : []));
    if (bad.length) return (err(t("privateText.notWord", { lines: bad.slice(0, 10).join(", ") }, lang)), 1);
    if (!entries.length) return (err(t("privateText.none", {}, lang)), 1);
    const had = new Set((readRegular(stateRoot(cwd, path), path)?.toString("utf8") ?? "").split("\n").map((l) => l.trim()));
    const fresh = [...new Set(/** @type {string[]} */ (entries))].filter((e) => !had.has(e));
    if (fresh.length) writeState(stateRoot(cwd, path), path, `${fresh.join("\n")}\n`, "append");
    out(t("privateText.added", { n: fresh.length, known: entries.length - fresh.length, path }, lang));
    return 0;
  },

  async "clone-setup"(args) {
    const { opts, help } = parseArgs(args, { options: ["login", "address"], flags: ["signers-path"] });
    if (help) return helpOut("clone-setup");
    // Read once and taken out of the environment, so no child this command starts (git) inherits it.
    const token = apiToken(process.env);
    delete process.env.ENNYN_GITHUB_TOKEN;
    const cwd = projectDir();
    const cfg = config(cwd);
    const lang = cfg.language;
    if (opts["signers-path"]) {
      if (opts.login !== undefined || opts.address !== undefined) throw new UsageError("--signers-path takes no --login and no --address");
      return (out(signersPath(cwd, cfg)), 0);
    }
    const rule = commitRule(cfg);
    if (!rule) return (out(t("cloneSetup.unset", {}, lang)), 0);
    const given = opts.login === undefined ? null : String(opts.login);
    if (given !== null && !isLogin(given)) throw new UsageError("--login takes a GitHub login: letters, digits and single hyphens, at most 39");
    if (opts.address !== undefined && !isAddress(String(opts.address))) throw new UsageError("--address takes an address such as a@example.test");
    const listed = /** @type {string[]} */ (cfg.commits.addresses);
    const derived = noreplyLogin(listed);
    // The address the keys are written for, and user.email: named, the one the noreply address names, the list's
    // only one, or with no list the clone's own user.email.
    const email = gitMaybe(["config", "--get", "user.email"], { cwd, absent: [1] });
    const address = opts.address !== undefined ? String(opts.address) : given === null && derived ? derived.address : listed.length === 1 ? listed[0] : !listed.length && email && isAddress(email) ? email : null;
    if (address !== null && rule.addresses && !rule.addresses.includes(addressFold(address))) throw new UsageError(`--address ${address} is not in commits.addresses`);
    // A login read from a noreply address answers for that address alone: another one takes --login, the user's word.
    const login = given ?? (derived && address !== null && addressFold(address) === addressFold(derived.address) ? derived.login : null);
    const signers = signersPath(cwd, cfg);
    const commands = setupCommands({ address, signed: rule.signed, signingKey: gitMaybe(["config", "--get", "user.signingkey"], { cwd, absent: [1] }), signers, cli: fileURLToPath(import.meta.url), pluginData: process.env.ENNYN_PLUGIN_DATA || null });
    out(t("cloneSetup.commands", { addresses: listed.join(", ") || "any", signed: String(rule.signed) }, lang));
    for (const c of commands) out(`  ${c}`);
    let code = 0;
    if (address === null) (out(t("cloneSetup.noAddress", {}, lang)), (code = 1));
    if (!rule.signed) return code;
    if (login === null) return (out(t("cloneSetup.noLogin", {}, lang)), 1);
    if (address === null) return 1;
    const api = apiBase(process.env);
    if ("refused" in api) return (out(t("cloneSetup.baseRefused", { base: api.refused }, lang)), 1);
    if (api.base !== API) out(t("cloneSetup.base", { base: api.base }, lang));
    if ("refused" in token) return (out(t("cloneSetup.tokenRefused", {}, lang)), out(t("cloneSetup.unchanged", { path: signers }, lang)), 1);
    if (token.token && api.base !== API) out(t("cloneSetup.tokenKept", { base: api.base }, lang));
    const got = await signingKeys(login, { base: api.base, token: token.token });
    if ("failed" in got) return (out(t(got.failed.key, { ...got.failed.vars, login, path: signers }, lang)), out(t("cloneSetup.unchanged", { path: signers }, lang)), 1);
    try {
      writeSigners(cwd, signers, signersText(address, got.keys));
    } catch (e) {
      return (out(t("cloneSetup.unwritten", { path: signers, error: /** @type {Error} */ (e).message.split("\n")[0] }, lang)), 1);
    }
    out(t("cloneSetup.written", { n: got.keys.length, login, address, path: signers }, lang));
    return code;
  },

  test(args) {
    const { opts, positional, help } = parseArgs(args, { flags: ["again"], positional: 1 });
    if (help) return helpOut("test");
    const kind = positional[0];
    if (kind !== "fast" && kind !== "whole") throw new UsageError("test takes fast or whole");
    const cwd = projectDir();
    const cfg = config(cwd);
    const lang = cfg.language;
    const key = kind === "fast" ? "fastTest" : "wholeTest";
    const command = cfg.commands[key];
    // No command: 78 (EX_CONFIG), apart from the 1 of a red run that most test commands give.
    if (typeof command !== "string") return (err(t("test.noCommand", { key: `commands.${key}` }, lang)), 78);
    // A tree with a path unmerged, or a rebase, merge, cherry-pick, revert or am stopped with changes, is not run at
    // all: 75 (EX_TEMPFAIL), it passes once the operation ends. A bisect or a stop on HEAD's tree runs, unrecorded
    // (cleanTree), so git bisect run and rebase -x read the test's own status (checks/test-runs.mjs).
    const halfway = unsettled(cwd);
    if (halfway?.stops) return (err(t("test.unsettled", { why: halfway.why }, lang)), 75);
    // A command doctor fails as one that cannot fail, or a pipeline, whose status is its last program's, is run and
    // never recorded: its green would say nothing.
    const why = cannotFail(command) ? "test.noop" : pipes(command) ? "test.pipe" : null;
    const before = why ? { dirty: t(why, { key: `commands.${key}` }, lang) } : cleanTree(cwd);
    // A fast run's selection may hang on what it is read against: its base goes with it (checks/test-runs.mjs).
    const base = kind === "fast" && !("dirty" in before) ? runBase(cwd) : null;
    if ("dirty" in before) out(t("test.unrecorded", { why: before.dirty }, lang));
    else if (!opts.again) {
      // A run on this tree whose selection began at this base or before saw at least what this one would.
      const last = lastRun(readRuns(cwd, cfg).runs, before.tree, kind, (b) => base !== null && within(cwd, b, base));
      if (last && last.exit === 0) {
        const now = new Date().toISOString();
        recordRun(cwd, cfg, { v: 1, kind, tree: before.tree, head: before.head, ...(kind === "fast" ? { base } : {}), exit: 0, start: now, end: now, skipOf: last.end });
        out(t("test.skipped", { kind, tree: before.tree.slice(0, 12), end: last.end }, lang));
        return 0;
      }
    }
    const start = new Date().toISOString();
    // A recorded run is the whole one: the fault matrix's narrowing (test/fault-injection.test.mjs) does not reach it.
    const env = { ...process.env };
    delete env.ENNYN_FAULT_COMMANDS;
    if (process.env.ENNYN_FAULT_COMMANDS) err(t("test.faultCommands", { value: process.env.ENNYN_FAULT_COMMANDS }, lang));
    const run = spawnSync(command, { cwd, env, shell: true, stdio: "inherit" });
    if (run.status === null) {
      err(t("test.unfinished", { why: String(run.error?.message ?? run.signal) }, lang));
      return 1;
    }
    if (!("dirty" in before)) {
      // The tree the run ended on must be the one it began on: a run that commits or writes a tracked file tested neither.
      const after = cleanTree(cwd);
      if ("dirty" in after || after.head !== before.head) out(t("test.unrecorded", { why: "dirty" in after ? after.dirty : "HEAD moved during the run" }, lang));
      else {
        recordRun(cwd, cfg, { v: 1, kind, tree: before.tree, head: before.head, ...(kind === "fast" ? { base } : {}), exit: run.status, start, end: new Date().toISOString() });
        out(t("test.recorded", { kind, tree: before.tree.slice(0, 12), result: run.status === 0 ? t("test.green", {}, lang) : t("test.red", { exit: run.status }, lang) }, lang));
      }
    }
    return run.status;
  },

  async lock(args) {
    const cut = args.indexOf("--");
    const { opts, help } = parseArgs(cut === -1 ? args : args.slice(0, cut), { options: ["limit", "who", "kind", ...Object.values(ROOM_KNOBS).map((k) => k.option)], flags: ["stats", "json"] });
    if (help) return helpOut("lock");
    if (opts.stats) {
      if (cut !== -1 || Object.keys(opts).some((k) => k !== "stats" && k !== "json")) throw new UsageError("lock --stats takes only --json");
      return lockStatsShown(Boolean(opts.json));
    }
    if (opts.json) throw new UsageError("--json goes with --stats");
    const [command, ...rest] = cut === -1 ? [] : args.slice(cut + 1);
    if (command === undefined || command === "") throw new UsageError("lock takes -- <command> [args...]");
    let minutes = DEFAULT_LIMIT_MIN;
    if (opts.limit !== undefined) {
      if (typeof opts.limit !== "string" || !/^\d+(\.\d+)?$/.test(opts.limit)) throw new UsageError("--limit must be a number of minutes");
      minutes = Number(opts.limit);
      if (!(minutes > 0) || minutes > MAX_LIMIT_MIN) throw new UsageError(`--limit must be above 0 and at most ${MAX_LIMIT_MIN}`);
    }
    let room;
    let who;
    let kind;
    try {
      who = whoOf(opts.who);
      kind = kindOf(opts.kind);
      room = roomThresholds(opts);
    } catch (e) {
      throw new UsageError(/** @type {Error} */ (e).message);
    }
    // The language of the project the command runs in, when there is one: the lock itself reads no project.
    let lang = "en";
    try {
      lang = config(projectDir()).language;
    } catch {
      // English outside a project.
    }
    const say = (/** @type {import("../core/heavy-lock.mjs").Said} */ s) => err(t(s.key, s.vars ?? {}, lang));
    if (room.set.length) say({ key: "lock.roomSet", vars: { set: room.set.join(", ") } });
    return runLocked({ command, args: rest, limitMs: Math.round(minutes * 60_000), say, thresholds: room.thresholds, who, kind });
  },

  async "fix-proof"(args) {
    const { positional, opts, help } = parseArgs(args, { positional: Infinity, options: ["base", "tests", "import"], flags: ["json"] });
    if (help) return helpOut("fix-proof");
    const rev = strOpt(opts.base);
    if (rev === null) throw new UsageError("fix-proof needs --base, the commit before the fix");
    if (rev.startsWith("-")) throw new UsageError(`--base takes a revision, not ${inQuotes(rev)}`);
    const preload = strOpt(opts.import);
    if (opts.import !== undefined && preload === null) throw new UsageError("--import needs a file or a package");
    if (opts.tests === undefined && positional.length) throw new UsageError(`unexpected argument "${positional[0]}"`);
    const cwd = projectDir();
    const cfg = config(cwd);
    const lang = cfg.language;
    /** @type {string[]} */
    const problems = [];
    const { testRe } = pathPatterns(cfg, problems);
    for (const p of problems) err(unshownEscaped(p));
    // Names read from where the command stands; git and node take them from the top, with "/".
    const top = realpathSync(cwd);
    const here = realpathSync(process.cwd());
    const named = (/** @type {string} */ given) => {
      const inside = relative(top, resolve(here, given));
      if (given === "" || inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new UsageError(`--tests takes files of this repository, not ${inQuotes(given)}`);
      return inside.split(sep).join("/");
    };
    const files = opts.tests === undefined ? null : [...new Set([String(opts.tests), ...positional].map(named))];
    let tip;
    try {
      tip = commitOf(cwd, rev);
    } catch (e) {
      err(`✗ ${tShown("fixProof.noCommit", { rev, error: oneLineOf(e) }, lang)}`);
      if (gitMaybe(["rev-parse", "--is-shallow-repository"], { cwd, absent: [] }) === "true") err(t("fixProof.shallow", {}, lang));
      return 1;
    }
    const head = commitOf(cwd, "HEAD");
    const base = forkOf(cwd, tip, head);
    if (base === null) {
      err(`✗ ${tShown("fixProof.noFork", { rev }, lang)}`);
      return 1;
    }
    const short = base.slice(0, 12);
    if (!opts.json && base !== tip) err(t("fixProof.fork", { base: short, tip: tip.slice(0, 12) }, lang));
    const reasonOf = (/** @type {import("../metrics/fix-proof.mjs").FileProof} */ { reason: { key, vars = {} } }) =>
      tShown(key, { base: short, ...vars, ...(vars.side ? { side: { shown: t(`fixProof.side.${vars.side}`, {}, lang) } } : {}) }, lang);
    const res = await fixProof({
      cwd,
      base,
      head,
      testRe,
      files,
      preload,
      onResult: (r) => (opts.json ? undefined : out(tShown("fixProof.line", { verdict: { shown: t(`fixProof.verdict.${r.verdict}`, {}, lang) }, file: r.file, reason: { shown: reasonOf(r) } }, lang))),
    });
    const count = (/** @type {string} */ v) => res.files.filter((r) => r.verdict === v).length;
    const summary = { files: res.files.length, proven: count("proven"), weak: count("weak"), inconclusive: count("inconclusive") };
    if (opts.json) out(jsonShown({ base, named: tip, head, files: res.files.map((r) => ({ file: r.file, verdict: r.verdict, reason: reasonOf(r), failedAtBase: r.failedAtBase })), support: res.support, notRun: res.notRun, notNode: res.notNode, summary }));
    else if (!summary.files && res.notNode.length) out(tShown("fixProof.noneNode", { base: short, files: res.notNode }, lang));
    else if (!summary.files) out(t("fixProof.none", { base: short }, lang));
    else out(t(summary.inconclusive ? "fixProof.summaryUnmeasured" : "fixProof.summary", { ...summary, base: short }, lang));
    if (!opts.json && res.files.length && res.support.length) err(tShown("fixProof.support", { files: res.support }, lang));
    const others = res.notNode.filter((f) => OTHER_TEST.test(f));
    if (!opts.json && res.files.length && others.length) err(tShown("fixProof.notNode", { files: others }, lang));
    if (!opts.json && res.notRun.length) err(tShown("fixProof.notRun", { list: res.notRun }, lang));
    if (res.notLinked !== null) err(tShown("fixProof.notLinked", { name: res.notLinked }, lang));
    for (const { path, error } of res.notRemoved) err(`✗ ${tShown("fixProof.notRemoved", { path, error }, lang)}`);
    return res.notRemoved.length ? 1 : 0;
  },

  worktrees(args) {
    const { opts, positional, help } = parseArgs(args, { flags: ["remove"], positional: Infinity });
    if (help) return helpOut("worktrees");
    const cwd = projectDir();
    const lang = config(cwd).language;
    const say = (/** @type {string} */ key, /** @type {import("../core/i18n.mjs").Vars} */ vars = {}) => out(tShown(key, vars, lang));
    // As the disk spells it (case, links): a path that is not there stays as given; one that cannot be resolved stops the command.
    const real = (/** @type {string} */ p) => {
      try {
        return realpathSync.native(p);
      } catch (e) {
        if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return p;
        throw e;
      }
    };
    const found = markedWorktrees(cwd);
    let failed = found.unread.length;
    for (const u of found.unread) say("worktrees.markUnread", { id: [u.id], error: u.error });
    let chosen = found.marked;
    if (positional.length) {
      const asked = positional.map((p) => real(resolve(p)));
      const at = (/** @type {typeof chosen[number]} */ w) => (w.path === null ? null : real(w.path));
      chosen = chosen.filter((w) => asked.includes(String(at(w))));
      for (const [i, p] of asked.entries()) {
        if (chosen.some((w) => at(w) === p)) continue;
        say("worktrees.notMarked", { path: [positional[i]] });
        failed++;
      }
    } else if (!found.marked.length && !found.unread.length) say("worktrees.none");
    const top = realpathSync.native(cwd);
    for (const w of chosen) {
      const vars = { path: [w.path ?? w.id], mark: w.mark };
      const done = opts.remove ? removeWorktree(top, w) : { verdict: verdict(top, w) };
      // What beyond HEAD's tree went or goes with it is named, never left unsaid.
      const goes = "removed" in done && done.removed ? done.goes : "verdict" in done && done.verdict.go ? done.verdict.goes : undefined;
      if ("removed" in done && done.removed) say("worktrees.removed", vars);
      else if ("error" in done) {
        const entry = tShown(`worktrees.entry.${done.entry}`, {}, lang);
        say("worktrees.failed", { ...vars, error: done.error, entry: { shown: entry }, folder: { shown: tShown(`worktrees.folder.${done.folder}`, { aside: [done.aside] }, lang) } });
        failed++;
      } else if ("verdict" in done) {
        const v = done.verdict;
        if (v.go) say("worktrees.canGo", vars);
        else if ("unmeasured" in v) say("worktrees.unmeasured", { ...vars, error: v.unmeasured }), failed++;
        else {
          say("worktrees.kept", { ...vars, why: { shown: tShown(`worktrees.why.${v.why}`, v.vars ?? {}, lang) } });
          // Passed, but not moved aside for its removal: not removed, so the command did not do what it was asked.
          if ("notMoved" in done) failed++;
        }
      }
      if (goes?.length) say("worktrees.goes", { paths: goes });
    }
    if (found.others && !positional.length) say("worktrees.others", { n: found.others });
    if (failed) err(t("worktrees.incomplete", { n: failed }, lang));
    return failed ? 1 : 0;
  },

  async watch(args) {
    const { positional, opts, help } = parseArgs(args, { positional: Infinity, options: ["agent", "session"] });
    if (help) return helpOut("watch");
    const [silent, max, ...dirs] = positional;
    if (silent === undefined || max === undefined || !dirs.length) throw new UsageError("watch takes <silentMin> <maxMin> <dir>...");
    const agent = opts.agent === undefined ? null : strOpt(opts.agent);
    if (opts.agent !== undefined && (agent === null || !AGENT_ID.test(agent))) throw new UsageError("--agent takes a subagent's id (letters, digits, - and _)");
    if (opts.session !== undefined && agent === null) throw new UsageError("--session is read only with --agent");
    const given = sessionArg(opts.session);
    /** @param {string} v @param {string} name */
    const minutesOf = (v, name) => {
      const n = /^\d+(\.\d+)?$/.test(v) ? Number(v) : NaN;
      if (!(n > 0) || !Number.isFinite(n * 60_000)) throw new UsageError(`${name} must be a number of minutes above 0`);
      return n;
    };
    const silentMin = minutesOf(silent, "silentMin");
    const maxMin = minutesOf(max, "maxMin");
    // A silence longer than the wait could never be reported: the watch would end at max every time.
    if (silentMin > maxMin) throw new UsageError("silentMin must be at most maxMin");
    // The language of the project the command runs in, when there is one: the watch itself reads no project.
    let lang = "en";
    try {
      lang = config(projectDir()).language;
    } catch {
      // English outside a project.
    }
    const bad = badFolder(dirs);
    if (bad?.why === "missing") throw new UsageError(`watch: ${inQuotes(bad.dir)} is not a folder`);
    if (bad) return (err(tShown("watch.unread", { dir: [bad.dir], error: bad.error }, lang)), 1);
    // The agent's own record, read at each check: one that ends on an API error ends the wait at once.
    /** @type {string | null} */
    let transcript = null;
    if (agent !== null) {
      let found;
      try {
        found = findSession(given, projectDir());
      } catch (e) {
        if (e instanceof TranscriptError) return (err(`ennyn watch: ${e.message}`), 1);
        throw e;
      }
      if ("missing" in found) return (err(t(found.missing, {}, lang)), 1);
      // A session named that has no transcript: no wait on an agent nothing can be read of.
      let isFile = false;
      try {
        isFile = statSync(sessionTranscript(found.transcript)).isFile();
      } catch {
        // Not there, or not to be looked at: said below.
      }
      if (!isFile) return (err(tShown(found.asPath ? "agents.noPath" : "agents.noSession", { session: basename(found.transcript, ".jsonl") }, lang)), 1);
      transcript = found.transcript;
    }
    /** Whether the agent's record was found at some check, and the checks whose read failed. */
    const record = { seen: false, unread: 0 };
    const stop = () => {
      if (transcript === null || agent === null) return null;
      try {
        const e = agentEnd({ transcript, id: agent });
        if (e.there) record.seen = true;
        return e.apiError;
      } catch (e) {
        // A record not read is said in the line, never read as an agent at work.
        if (!(e instanceof TranscriptError)) throw e;
        record.unread++;
        return null;
      }
    };
    const r = await watchFolders({ dirs, silentMs: silentMin * 60_000, maxMs: maxMin * 60_000, stop });
    const n = r.newest;
    const newest = n.path === null ? t("watch.noneRead", {}, lang) : tShown("watch.newest", { path: [n.path], at: new Date(n.ms).toISOString() }, lang);
    const unread = n.unread ? tShown("watch.unreadEntries", { n: n.unread, path: [String(n.firstUnread)] }, lang) : "";
    const vars = { silent: silentMin, max: maxMin, quiet: Math.floor((r.at - n.ms) / 60_000), newest: { shown: newest }, unread: { shown: unread } };
    // A host fault is resumed by message (exit 5); any other API error no resume cures (exit 6).
    if (r.failed) return (out(tShown(r.failed.hostFault ? "watch.failed" : "watch.failedNotHost", { agent: [String(agent)], error: { shown: apiErrorWords(r.failed) }, newest: { shown: newest } }, lang)), r.failed.hostFault ? 5 : 6);
    let line = t(r.end === "silent" ? "watch.silent" : "watch.max", vars, lang);
    if (agent !== null && record.unread) line += t("watch.agentUnread", { n: record.unread }, lang);
    else if (agent !== null && !record.seen) line += tShown("watch.agentMissing", { agent: [agent] }, lang);
    out(line);
    return r.end === "silent" ? 3 : 4;
  },

  "gate-record"(args) {
    const { opts, help } = parseArgs(args, { options: ["start", "exit", "kind", "commit", "step", "runner"] });
    if (help) return helpOut("gate-record");
    const start = intOpt(opts.start, "start");
    const exit = intOpt(opts.exit, "exit");
    const kind = strOpt(opts.kind) ?? "full";
    // An empty value is an unset variable in the wrapper. An empty --kind could be either kind; an empty
    // --commit with exit 0 would turn a pass into a failure. With a non-zero exit there is no commit to name.
    if (opts.kind !== undefined && strOpt(opts.kind) === null) throw new UsageError("--kind needs a value");
    if (opts.commit !== undefined && strOpt(opts.commit) === null && exit === 0) throw new UsageError("--commit needs a value with --exit 0");
    if (!(/** @type {readonly string[]} */ (KINDS)).includes(kind)) throw new UsageError(`--kind must be ${KINDS.join(" | ")}`);
    const cwd = projectDir();
    const cfg = config(cwd);
    let res;
    try {
      res = recordAttempt({ cwd, config: cfg, start, exit, kind, commit: strOpt(opts.commit), step: strOpt(opts.step), runner: strOpt(opts.runner) });
    } catch (e) {
      if (!(e instanceof RangeError)) throw e;
      err(t("gate.recordFailed", { error: e.message }, cfg.language));
      return 1;
    }
    const result = t(`gate.result.${res.entry.result}`, {}, cfg.language);
    // The digits given: past 2^53 the number read is a neighbour of the one written.
    if (res.entry.seconds === null) out(t("gate.recordedUntimed", { result, path: res.path, start: String(opts.start) }, cfg.language));
    else out(t("gate.recorded", { result, path: res.path }, cfg.language));
    return 0;
  },

  classes(args) {
    const { opts, help } = parseArgs(args, { flags: ["json"] });
    if (help) return helpOut("classes");
    const cwd = projectDir();
    const cfg = config(cwd);
    const lang = cfg.language;
    const reg = loadClasses({ cwd, config: cfg });
    const proofs = checkProofs(reg, { cwd });
    const problems = [...reg.problems, ...proofs.problems];
    const code = problems.length || proofs.unmeasured ? 1 : 0;
    const said = problems.slice(0, PROBLEMS_SHOWN);
    const moreProblems = problems.length - said.length;
    if (opts.json) return (out(jsonShown({ path: reg.path, there: reg.there, total: reg.size, states: Object.fromEntries(stateCounts(reg)), classes: reg.entries, problems: said, moreProblems, unmeasured: proofs.unmeasured })), code);
    const line = registryLine(reg, proofs);
    out(tShown(line.key, line.vars, lang));
    // A sentence is data, one plain line: the validator refused any other, and tShown holds it to one.
    for (const e of reg.entries) out(`${e.id} · ${e.by ? `${e.state} → ${e.by}` : e.state} · ${shown(e.says).text}`);
    for (const p of said) out(`✗ ${shown(p).text}`);
    if (moreProblems) out(tShown("classes.more", { n: moreProblems }, lang));
    return code;
  },
  async convergence(args) {
    const { positional, opts, help } = parseArgs(args, { positional: 1, options: ["from", "cycle"], flags: ["json"] });
    if (help) return helpOut("convergence");
    // As bypass takes it: an empty --from is a lost cycle start. Left out, the table reads "not noted".
    if (opts.from !== undefined && strOpt(opts.from) === null) throw new UsageError("--from needs a revision");
    // Asked for, never read from the rows: a count does not pick its own scope from the data it counts.
    const cycle = intOpt(opts.cycle, "cycle");
    if (!(cycle >= 1 && cycle <= CYCLE_MAX)) throw new UsageError(`--cycle must be a whole number from 1 to ${CYCLE_MAX}`);
    const from = strOpt(opts.from) ?? undefined;
    // No repository stops the command, a bare one or no git too (git's own words): no block, as nothing can be placed.
    const cwd = repoPath("--show-toplevel", { cwd: process.cwd() });
    if (cwd === null) return (err(t("findings.noRepository", {}, config(process.cwd()).language)), 1);
    const cfg = config(cwd);
    // A name reads from where the command stands, as any file named on a command line.
    const ledger = positional[0] === undefined ? undefined : resolve(process.cwd(), positional[0]);
    const report = cycleReport({ cwd, config: cfg, ledger, from, cycle });
    await brakePatches({ cwd, config: cfg, from, report });
    // The open nodes planner.goal needs at any depth at the start, now and at the past closings; nothing is read when no goal is set.
    const goal = cfg.planner.goal === null ? null : await goalTrend({ cwd, config: cfg, from, head: headCommit(cwd) });
    // What the closing recorded of its first read (first-read score --record): never read as 0/0 when it recorded none.
    // A project with no corpus gets no line: it does not run first reads.
    // The metrics log is read for it only when the project keeps a corpus.
    const readsFirst = existsSync(resolve(cwd, CORPUS_PATH));
    const firstRead = readsFirst ? readFirstRead(cwd, cfg.paths.metricsLog, cycle) : null;
    const firstReadLines = !readsFirst ? [] : [firstRead === null ? t("firstRead.notRecorded", { cycle }, cfg.language) : firstReadLine(firstRead, cfg.language)];
    const shownReport = goal === null ? report : { ...report, goal };
    out(opts.json ? jsonShown(readsFirst ? { ...shownReport, firstRead } : shownReport) : [...reportLines(report, cfg), ...goalLines(goal, cfg.language), ...firstReadLines].join("\n"));
    const ladder = report.ladder;
    const goalBad = goal !== null && (goal.nowWhy !== null || goal.stalled === true);
    if (goal?.nowWhy) err(t("goal.unmeasuredExit", {}, cfg.language));
    else if (goal?.stalled) err(t("goal.stalledExit", {}, cfg.language));
    if (complete(report) && !ladder?.patches.length && !ladder?.unmeasured) return goalBad ? 1 : 0;
    if (!complete(report)) err(t("findings.unmeasured", {}, cfg.language));
    if (ladder?.patches.length) err(t("findings.ladder.patched", {}, cfg.language));
    else if (ladder?.unmeasured) err(t("findings.ladder.unmeasuredExit", {}, cfg.language));
    return 1;
  },
  async settled(args) {
    const { opts, help } = parseArgs(args, { options: ["from"], flags: ["json"] });
    if (help) return helpOut("settled");
    if (opts.from !== undefined && strOpt(opts.from) === null) throw new UsageError("--from needs a revision");
    const cwd = projectDir();
    const cfg = config(cwd);
    const lang = cfg.language;
    const check = await settledCheck({ cwd, config: cfg, from: strOpt(opts.from) ?? undefined, head: headCommit(cwd) });
    const goal = check.goal;
    const bad = check.refused.length > 0 || check.leftovers.length > 0 || check.startWhy !== null || check.ledgerWhy !== null || (goal !== null && goal.grew !== false);
    // Why it exits 1, said on stderr with --json too: a failure never ends with no message.
    const reasons = () => {
      if (check.refused.length) err(t("settled.refusedExit", {}, lang));
      if (check.leftovers.length) err(t("settled.leftoversExit", {}, lang));
      if (goal?.grew === true) err(t("settled.goalExit", {}, lang));
      if (check.startWhy || check.ledgerWhy || (goal !== null && goal.grew === null)) err(t("settled.unmeasuredExit", {}, lang));
    };
    if (opts.json) return (out(jsonShown(check)), reasons(), bad ? 1 : 0);
    const why = (/** @type {import("../metrics/findings.mjs").Reason} */ r) => t(`settled.why.${r.key}`, r.vars ?? {}, lang);
    const at = (/** @type {{ file: string, decision: string, cycle: number }[]} */ files) => files.map((x) => tShown("settled.at", x, lang)).join("; ");
    if (check.ledgerWhy) out(tShown("settled.ledgerUnread", { why: why(check.ledgerWhy) }, lang));
    else out(t("settled.files", { n: check.settled.length }, lang));
    for (const x of check.settled) out(tShown("settled.file", x, lang));
    if (check.startWhy) out(tShown("settled.notChecked", { why: why(check.startWhy) }, lang));
    for (const x of check.refused) out(tShown("settled.refused", { id: x.id, at: at(x.files) }, lang));
    for (const x of check.leftovers) out(tShown(x.reason === "lowUnseen" ? "settled.declineLow" : "settled.decline", { id: x.id, at: at(x.files) }, lang));
    for (const x of check.exempt) out(tShown(`settled.exempt.${x.why}`, { id: x.id, n: SETTLED_REFINDS }, lang));
    if (goal !== null) {
      const count = (/** @type {number | null} */ n, /** @type {import("../metrics/findings.mjs").Reason | null} */ r) => (n !== null ? String(n) : t("goal.unmeasured", { why: r ? t(`goal.why.${r.key}`, r.vars ?? {}, lang) : "?" }, lang));
      const vars = { id: goal.id, start: count(goal.start, goal.startWhy), now: count(goal.now, goal.nowWhy), made: goal.made !== null ? String(goal.made) : t("goal.unmeasured", { why: goal.madeWhy ? why(goal.madeWhy) : "?" }, lang) };
      out(tShown(goal.grew === true ? "settled.goalGrew" : goal.grew === false ? "settled.goalHeld" : "settled.goalUnmeasured", vars, lang));
    }
    reasons();
    return bad ? 1 : 0;
  },
  "first-read"(args) {
    return firstReadCommand(args);
  },
  findings(args) {
    const [verb, ...rest] = args;
    if (verb === undefined || verb === "-h" || verb === "--help") return helpOut("findings");
    if (verb === "quotes") return findingsQuotes(rest);
    if (verb !== "close") throw new UsageError(`findings: unknown verb ${inQuotes(verb)}`);
    const { positional, opts, help } = parseArgs(rest, { positional: Infinity, options: ["cycle", "commit"], flags: ["dry-run"] });
    if (help) return helpOut("findings");
    // Asked for, as convergence asks it: a row says its cycle, and one mistyped is refused, never followed.
    const cycle = intOpt(opts.cycle, "cycle");
    if (!(cycle >= 1 && cycle <= CYCLE_MAX)) throw new UsageError(`--cycle must be a whole number from 1 to ${CYCLE_MAX}`);
    if (!positional.length) throw new UsageError("findings close needs the kept rows files");
    /** @type {Map<string, string>} */
    const commits = new Map();
    if (opts.commit !== undefined) {
      for (const pair of String(opts.commit).split(",")) {
        const at = pair.indexOf("=");
        const task = pair.slice(0, at);
        const hash = pair.slice(at + 1);
        if (at < 1 || /\s/.test(task) || !/^[0-9a-f]{7,64}$/.test(hash)) throw new UsageError("--commit takes <task>=<hash>, a graph id and a hash of 7 or more, parted by commas");
        if (commits.has(task)) throw new UsageError(`--commit names ${inQuotes(task)} twice`);
        commits.set(task, hash);
      }
    }
    const cwd = projectDir();
    const cfg = config(cwd);
    const lang = cfg.language;
    // A name reads from where the command stands, as any file named on a command line.
    const files = positional.map((p) => resolve(process.cwd(), p));
    const close = closeRows({ cwd, config: cfg, cycle, files, commits });
    if (close.error !== null) out(`✗ ${tShown("findings.close.error", { error: close.error }, lang)}`);
    for (const f of close.files) out(tShown("findings.close.file", { path: f.path, n: f.rows }, lang));
    for (const r of close.refused) out(`✗ ${tShown("findings.refused", { at: r.at, problems: r.problems.join("; ") }, lang)}`);
    if (close.refusedCount > close.refused.length) out(`✗ ${tShown("findings.refusedMore", { n: `${close.refusedCount - close.refused.length}${close.stopped ? "+" : ""}` }, lang)}`);
    for (const group of close.same) out(`✗ ${tShown("findings.close.same", { cycle, ids: group }, lang)}`);
    for (const group of close.earlier) out(`! ${tShown("findings.close.earlier", { ids: group }, lang)}`);
    if (close.error !== null || close.refusedCount || close.same.length) return (err(tShown("findings.close.refused", { path: close.path }, lang)), 1);
    if (!close.rows.length) return (out(tShown("findings.close.none", {}, lang)), 0);
    for (const c of close.commits) out(tShown("findings.close.commit", { commit: c.commit, n: c.rows, task: c.task }, lang));
    if (opts["dry-run"]) return (out(tShown("findings.close.would", { n: close.rows.length, cycle, path: close.path }, lang)), 0);
    appendClose(cwd, close);
    out(tShown("findings.close.appended", { n: close.rows.length, cycle, path: close.path }, lang));
    return 0;
  },
  agents(args) {
    if (args[0] === "plan") {
      const { opts, help } = parseArgs(args.slice(1), { options: ["kind", "cost"], flags: ["json"] });
      if (help) return helpOut("agents");
      const kind = opts.kind;
      if (typeof kind !== "string" || !PLAN_KINDS.includes(kind)) throw new UsageError(`agents plan: --kind must be one of ${PLAN_KINDS.join(", ")}`);
      const cost = typeof opts.cost === "string" ? opts.cost : null;
      if (cost !== null && !PLAN_COSTS.includes(cost)) throw new UsageError(`agents plan: --cost must be one of ${PLAN_COSTS.join(", ")}`);
      const cfg = config(projectDir());
      const lang = cfg.language;
      const plan = PLAN_ROLES.map((role) => ({ role, ...planFor(cfg.agents.plan, role, kind, cost) }));
      if (opts.json) return (out(jsonShown({ kind, cost, roles: plan.map(({ role, row, from }) => ({ role, model: row.model, effort: row.effort, from, row })) })), 0);
      out(t("agents.planHeader", { kind, cost: cost ?? t("agents.planCostNone", {}, lang) }, lang));
      for (const { role, row, from } of plan) {
        const which = [row.role, row.kind, row.cost && `cost ${row.cost}`].filter(Boolean).join(" · ");
        out(shown(t("agents.planRow", { role, model: row.model, effort: row.effort ?? t("agents.planEffortNone", {}, lang), from: t(from === "config" ? "agents.planFromConfig" : "agents.planFromDefault", {}, lang), row: which }, lang)).text);
      }
      out(t("agents.planLegend", {}, lang));
      return 0;
    }
    const { opts, help } = parseArgs(args, { options: ["session"], flags: ["json"] });
    if (help) return helpOut("agents");
    const given = sessionArg(opts.session);
    const cwd = projectDir();
    const cfg = config(cwd);
    const lang = cfg.language;
    try {
      const found = findSession(given, cwd);
      if ("missing" in found) return (err(t(found.missing, {}, lang)), 1);
      const { transcript, chosen, why, tops, asPath } = found;
      const read = (/** @type {string} */ path) => readIfThere(path);
      const report = agentUsage({ transcript, tops, configDir: claudeConfigDir(), read });
      if (!report.there) return (err(tShown(asPath ? "agents.noPath" : "agents.noSession", { session: basename(transcript, ".jsonl") }, lang)), 1);
      const compared = report.agents.filter((a) => a.mismatch !== null);
      const mismatched = compared.filter((a) => a.mismatch);
      if (opts.json) return (out(jsonShown({ session: report.session, agents: report.agents.map(({ first, ...a }) => a), mismatches: mismatched.length, skipped: report.skipped, unreadRecords: report.unreadMeta, chosen })), 0);
      out(tShown(report.agents.length ? "agents.header" : "agents.none", { session: report.session, n: report.agents.length }, lang));
      for (const a of report.agents) {
        const ran = Object.entries(a.ran).map(([m, n]) => `${m} ×${n}`).join(", ") || t("agents.ranNone", {}, lang);
        const asked = a.from === "file" ? t("agents.askedFile", { model: a.asked }, lang) : a.asked;
        const parts = [a.id, a.type ?? "?", t("agents.asked", { asked }, lang), t("agents.ran", { ran }, lang), t("agents.tokens", { output: a.output, write: a.cacheWrite, read: a.cacheRead }, lang)];
        parts.push(a.lastContext === null ? t("agents.lastContextUnmeasured", {}, lang) : t("agents.lastContext", { n: a.lastContext }, lang));
        if (a.usageMissing) parts.push(t("agents.usageMissing", { n: a.usageMissing, calls: a.calls }, lang));
        if (a.mismatch) parts.push(t("agents.mismatchMark", {}, lang));
        if (a.apiError) parts.push(t(a.apiError.hostFault ? "agents.apiError" : "agents.apiErrorNotHost", { error: apiErrorWords(a.apiError) }, lang));
        out(shown(parts.join(" · ")).text);
      }
      if (report.agents.length) {
        if (mismatched.length) {
          out(t("agents.mismatch", { n: mismatched.length, of: compared.length, list: mismatched.map((a) => a.id).join(", ") }, lang));
          // An alias may be mapped to any id by the environment, which no transcript records.
          if (mismatched.some((a) => ALIASES.includes(a.asked.toLowerCase().replace(/\[[^\]]*\]$/, "")))) out(t("agents.aliasRemap", {}, lang));
        } else if (compared.length) out(t("agents.match", { n: compared.length }, lang));
        const rest = report.agents.length - compared.length;
        if (rest) out(t("agents.notCompared", { n: rest }, lang));
        out(t("agents.legend", {}, lang));
      }
      if (report.skipped) out(t("agents.skipped", { n: report.skipped, max: READ_LINE_MAX / 1024 / 1024 }, lang));
      if (report.unreadMeta) out(t("agents.unreadRecords", { n: report.unreadMeta }, lang));
      // Which session was read goes to stderr: the table stays as it is pasted.
      if (chosen === "running") err(t("agents.chosenRunning", {}, lang));
      else if (chosen === "newest") err(t("agents.chosenNewest", { why: t(`agents.sessionId.${why}`, {}, lang) }, lang));
      return 0;
    } catch (e) {
      if (e instanceof TranscriptError) return (err(`ennyn agents: ${e.message}`), 1);
      throw e;
    }
  },
  "gate-stats"(args) {
    const { opts, help } = parseArgs(args, { options: ["since", "until"], flags: ["json"] });
    if (help) return helpOut("gate-stats");
    const { since, until } = dateRange(opts);
    const cwd = projectDir();
    const cfg = config(cwd);
    const lang = cfg.language;
    const path = gateLogPath(cwd, cfg.paths.stateDir);
    const log = readAttempts(path, stateRoot(cwd, path));
    const sum = summarizeAttempts(log.attempts, { since, until });
    if (opts.json) return (out(jsonShown({ path, exists: log.exists, skipped: log.skipped, ...sum })), 0);
    if (!log.exists) return (out(t("gate.none", { path }, lang)), 0);
    if (log.skipped) out(t("gate.skipped", { n: log.skipped, path }, lang));
    // A log with no attempt in it, read with no range, is no range found empty; one whose every line was skipped said so.
    if (!sum.attempts) {
      if (since || until) out(t("gate.emptyWindow", {}, lang));
      else if (!log.skipped) out(t("gate.none", { path }, lang));
      return 0;
    }
    const pct = percent(sum.failRate, lang);
    out(t("gate.summary", { full: sum.full, passed: sum.passed, failed: sum.failed, pct, message: sum.message }, lang));
    if (sum.pass.n) out(t("gate.passTime", { median: minutes(sum.pass.median), p90: minutes(sum.pass.p90) }, lang));
    if (sum.fail.n) out(t("gate.failTime", { median: minutes(sum.fail.median), p90: minutes(sum.fail.p90), wasted: minutes(sum.wastedSeconds) }, lang));
    if (sum.unmeasuredDurations) out(t("gate.durationUnmeasured", { n: sum.unmeasuredDurations }, lang));
    if (sum.steps.length) out(t("gate.steps", { list: sum.steps.map((s) => `${s.step} ${s.n}`).join(" · ") }, lang));
    if (sum.unmeasuredSteps) out(t("gate.stepsUnmeasured", { n: sum.unmeasuredSteps }, lang));
    return 0;
  },
};

/**
 * @param {string[]} argv
 * @returns {Promise<number>}
 */
export async function main(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === "-h" || cmd === "--help" || cmd === "help") {
    out(USAGE);
    return 0;
  }
  // An error names what it read (a path, a key, git's words about a file): each is one line, a line feed in
  // a value escaped too, so a name cannot start a line of its own; a config's problems keep a line each.
  if (!cmd || !Object.hasOwn(COMMANDS, cmd)) {
    err(cmd ? `unknown command ${inQuotes(cmd)}\n\n${USAGE}` : USAGE);
    return 2;
  }
  try {
    return await COMMANDS[cmd](rest);
  } catch (e) {
    noteThrew(cmd, e);
    if (e instanceof UsageError) {
      err(`${unshownEscaped(e.message)}\n\n${USAGE}`);
      return 2;
    }
    if (e instanceof ConfigError) {
      err(["Invalid ennyn config:", ...e.problems.map((p) => `- ${unshownEscaped(p)}`)].join("\n"));
      return 1;
    }
    if (e instanceof GraphError || e instanceof MutationError) {
      err(unshownEscaped(e.message));
      return 1;
    }
    const error = /** @type {Error & { stderr?: unknown }} */ (e);
    err(`ennyn ${cmd}: ${unshownEscaped(error.stderr ? String(error.stderr).trim() : error.message)}`);
    return 1;
  }
}

/**
 * For commit-check's replay (checks/commit-replay.mjs): what commit-check threw is written into the file
 * ENNYN_REPLAY_THREW names, `config` when no version of the config loads, else `error`. The replay reads that file, a
 * channel the checked commit's text cannot write, to tell a check that could not run from a refusal (both exit 1).
 * Only in the replay's child: another command, or a path that is not the replay's own `threw` beside the work tree
 * this runs in (replayThrewFile), writes nothing, whatever the caller's environment set; and the file is made new,
 * never opened through a link or over a file that is there (O_EXCL; the replay removes its own before each check).
 * @param {string} cmd @param {unknown} e
 */
function noteThrew(cmd, e) {
  const at = process.env[THREW_ENV];
  if (cmd !== "commit-check" || !at || !replayThrewFile(at, process.cwd())) return;
  try {
    const fd = openSync(at, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    try {
      writeSync(fd, e instanceof ConfigError ? "config" : "error");
    } finally {
      closeSync(fd);
    }
  } catch {
    // The replay reads a missing file as no throw: it sees exit 1 and refuses the commit either way.
  }
}

const invokedDirectly = (() => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  // A closed pipe (`ennyn rework | head`) ends the process without a stack trace, and with 141 as a process
  // ended by SIGPIPE has (git log | head): output that did not arrive, or a run cut short, is no pass.
  // A closed stderr ends nothing: a notice nobody can read is lost, and the run's own output still counts.
  process.stderr.on("error", (e) => {
    if (/** @type {NodeJS.ErrnoException} */ (e).code !== "EPIPE") throw e;
  });
  process.stdout.on("error", (e) => {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "EPIPE") process.exit(141);
    throw e;
  });
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
    // The commands that may ask the network: a request the budget gave up on can leave a lookup in flight (a DNS
    // answer that never comes), which would hold the commit. Once the work is done, the process ends a second
    // later at most; with nothing pending it ends at once, as any other command does.
    // The timer starts once stdout and stderr have taken all that was written to them: a reader that comes late
    // still gets every line.
    if (["commit-check", "deps", "doctor"].includes(process.argv[2] ?? "")) {
      let open = 2;
      const drained = () => {
        if (--open === 0) setTimeout(() => process.exit(), 1000).unref();
      };
      process.stdout.write("", drained);
      process.stderr.write("", drained);
    }
  });
}
