# Ennyn
<img src="plugin/.claude-plugin/icon.svg" align="right" width="128" alt="">

**English** · [Türkçe](README.tr.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE) [![Node 22+](https://img.shields.io/badge/node-22%2B-brightgreen)](package.json) [![Runtime dependencies: 0](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen)](package.json)

Ennyn is a Claude Code plugin and Node CLI. It gives the agent a working routine: a short brief for each task, one independent review of every change, and checks on every commit.

[Install](#install-claude-code) · [Try it without installing](#try-it-without-installing)

![Output of ennyn init-scan, ennyn core and ennyn convergence on a made-up sample project](docs/assets/demo.svg)

A made-up shop project, before and after one cycle: `ennyn init-scan` reads the repository before `/ennyn:init` asks anything, `ennyn core` picks the next task from the work graph, and `ennyn convergence`, which the full cycle runs, counts what its checks and reviews found. This is what the CLI prints, not a recording of a Claude session.

> Early days (0.1.x). Ennyn is built with Claude Code using its own cycle; its work graph, findings and metrics are in `.ennyn/`; the handoff notes between cycles are working notes and stay outside the repository. The config format may still change before 1.0.

## Why Ennyn

In a project where an agent writes the code, these problems show up over time:

- A review finds a bug, the agent fixes it, and the fix causes a regression nearby. The next review catches the regression, and the loop continues.
- The questions that would prevent these bugs can be asked before the code is written (what else reads this value? can this state be reached another way?), but they usually come up only in review.
- A bug leads to a new prose rule in CLAUDE.md, and a few weeks later a bug of the same class is back.
- CLAUDE.md keeps growing and takes up context in every session, with no way to measure which rules have any effect.

## What it does

- Each task goes to a fresh agent with a short written brief: what to deliver, the command that proves it works, and when to stop and report. A new test has to fail first, before the change makes it pass.
- Another agent, one that didn't write the change, reviews it once. The author fixes what it found in one pass, each fix with a test that failed first, and then the proof runs again. If it fails, the task stops and doesn't land. A serious finding, or code that touches security, gets a second look at the fixes.
- You mark the risky paths in the config. Before a change to one of them, the agent answers five questions about what the change affects, where possible by running git grep, git log, or the tests, and then plants small bugs to see whether the tests catch them. The commit hook refuses a commit on those paths whose message has no impact line.
- Each cycle ends with a short report: what landed and what stopped, how many problems were found, fixed and left, and how many tokens it used.
- Tasks live in a work graph, a JSON file. Ennyn picks two per cycle, or four if you prefer, and the oldest high-value task always gets its turn.
- A longer cycle is there if you want it: set `cycle.depth` to `full`. It adds a second review round for every task, a task that turns a recurring kind of bug into a gate, a re-check of finished work, and five metrics about where bugs came from. In a comparison on two tasks it used about three times the tokens and left no fewer bugs ([details and limits](docs/evidence.md#a-smaller-cycle)).

Ennyn has no runtime dependencies and no install scripts. Adding the marketplace clones this repository, and installing the plugin copies its `plugin/` folder; nothing comes from npm and no dependencies are fetched. It goes on the network only in these cases:

- When a commit adds packages to a lock file, the commit hook looks each new one up on the npm registry (`registry.npmjs.org`, `api.npmjs.org`). Turn that off with `security.deps.online: false`.
- `ennyn deps` sends the name and version of each package from the public registry to the OSV vulnerability database (`api.osv.dev`), when you run it and at the end of each cycle. Turn that off with `security.deps.advisories: ""`.
- `ennyn doctor`, which each cycle runs first, asks the npm registry (`registry.npmjs.org`) whether a newer Ennyn is out, at most once a day, and sends nothing about you or the project. Turn that off with `updates.check: false`; it never asks in CI.
- `ennyn push-check` runs `git fetch` on your branch's remote, and at the end of a cycle the agent pushes there. It asks you first unless you set `push.mode` to `after-closing`.
- `ennyn clone-setup`, when `commits.signed` is on, reads a GitHub account's public SSH signing keys from `api.github.com`. It sends no token unless `ENNYN_GITHUB_TOKEN` holds one, and then only to `api.github.com`. The account is the one you give with `--login`, or the one named by a GitHub noreply address in `commits.addresses`.
- During `/ennyn:init`, the agent lists your open GitHub issues with `gh`, if the repository has a GitHub remote and `gh` is set up.
- When the work graph has fewer ready tasks than a cycle needs, `ennyn core --candidates` also lists your open GitHub issues with `gh`, under the same conditions, as ideas for what to do next.
- In a new project, once you agree on the stack, the agent scaffolds it and installs its packages with the package manager you chose, which downloads them from that manager's registry. Before that first install, `/ennyn:init` checks where npm will install and with which settings (`npm prefix`, `npm config get`). npm itself may ask its registry whether a newer npm is out; `update-notifier=false` in your npm config turns that off.
- In a partial clone, git itself fetches the objects it is missing from your remote, as it would for any git command.

Besides git, Node and a few system tools (`ps`, `sysctl`, `taskkill`, for its own processes and the free memory), Ennyn runs only what you name: the test commands in your config, the command you give `ennyn mutate`, the test files `ennyn fix-proof` checks, and `impact.referenceCommand`. Outside your repository it writes to the plugin's own data folder (the version each session runs), to the session's environment file (two `ENNYN_` variables), to `~/.ennyn-lock` when you use `ennyn lock`, and to temporary folders. In the repository it keeps its state in `.git/ennyn`. `ennyn worktrees --remove` deletes the folders of the worktrees a cycle marked as its own, and only those that would lose no work: past what a commit holds, all that may go with one is a folder your ignore rules keep out of git and that a tool marked as a cache it rebuilds (a `CACHEDIR.TAG`, as pytest writes one, a `__pycache__` of `.pyc` files, or a virtual environment's `pyvenv.cfg`), and links to the main copy's installed dependencies, which it unlinks without touching what they point to. `ennyn worktrees` names each of these before anything goes. The commit hook is installed only when you ask for it. `/ennyn:init` changes Claude Code's settings only on your yes: ask rules and the plan-approval option go to `.claude/settings.json`, and the settings for running without bypass mode to `.claude/settings.local.json`. Details in [SECURITY.md](SECURITY.md#what-ennyn-runs-on-a-machine).

The reasoning behind Ennyn's design is in [docs/evidence.md](docs/evidence.md). Whether it works so far, including what has not improved, is in [Does it work yet?](docs/evidence.md#does-it-work-yet).

## Try it without installing

Two commands work in any git repository without a config. Run these from your project's root; npx fetches the `ennyn` package from npm the first time:

```sh
npx ennyn@latest rework
npx ennyn@latest budget
```

`rework` reports the share of commits whose lines a fix commit changed within 7 days. `budget` measures the size of the instruction text (CLAUDE.md, rules, and skill and agent descriptions) your agent loads in every session. Elsewhere in this README, `ennyn` is short for `npx ennyn@latest`, or for `node <ennyn clone>/scripts/ennyn.mjs` with a clone, run from your project.

## Install (Claude Code)

```sh
claude plugin marketplace add boranb/ennyn
claude plugin install ennyn@ennyn
```

Then run `/ennyn:init` in your project. It scans the repository, asks a few questions, and sets up `.ennyn/`. When it ends, run `/ennyn:cycle`: the cycle picks two tasks from the work graph. To run one task, give its id: `/ennyn:cycle <task id>`. In your other projects, the plugin's hooks do nothing except note the plugin's version in the plugin's own folder and name it to the session.

Install Ennyn only from `github.com/boranb/ennyn` or the `ennyn` package on npm, with the commands above or from a clone. The real thing has no binaries, no runtime dependencies and no install scripts.

### Update

```sh
claude plugin marketplace update ennyn
claude plugin update ennyn@ennyn
```

Restart Claude Code afterwards. A commit-msg hook installed from the plugin follows the new version by itself; there is nothing to run again in your projects. With a clone, `git pull` is enough.

### Remove

First, in each project where you ran `/ennyn:init`, remove the commit-msg hook and Ennyn's state folder. In a Claude Code session, ask the agent to run `node "$ENNYN_PLUGIN_ROOT/scripts/ennyn.mjs" uninstall-hook`; with a clone, run `ennyn uninstall-hook`. It removes the hook only if `install-hook` wrote it and nobody has changed it since. A hook you edited stays: the command says which file and which lines to take out. It then removes `.git/ennyn` and lists what stays for you to decide: `.ennyn/config.json`, the work graph, the handoff, the metrics and findings logs, and the ask rules init added to `.claude/settings.json`. Delete those or keep them; they are ordinary files in your repository.

Then remove the plugin, and the marketplace it came from:

```sh
claude plugin uninstall ennyn@ennyn
claude plugin marketplace remove ennyn
```

Uninstalling the plugin also deletes its data folder. A hook left behind in some project then lets every commit through with a note; `uninstall-hook` from a clone still removes it. With `--keep-data`, a hook left behind keeps checking with the old plugin version until Claude Code deletes it, 14 days later; after that it lets every commit through with a note that says how to remove it. Removing the hooks first is still the clean way.

The cycle skill in `plugin/skills/cycle/` follows the [Agent Skills](https://agentskills.io) format, but it calls the CLI through `${CLAUDE_PLUGIN_ROOT}`, which only Claude Code sets. To use it with another agent, set `CLAUDE_PLUGIN_ROOT` to the `plugin` folder of an Ennyn clone. The CLI needs Node 22 or later and git 2.34 or later, and has no dependencies. From the Ennyn clone, `node scripts/ennyn.mjs --help` lists its commands, and `--help` after a command shows only that command.

Ennyn runs on Linux and macOS, and on Windows through WSL, where the whole test suite last passed on 2026-11-09, at commit `c5d7b70` (Ubuntu 22.04, git 2.34.1). On macOS 27.2 (Node 22.23.4, git 2.56.0) the whole suite last passed on 2026-11-28, at `v0.1.2`, and on Linux the same day in containers at the floor (Node 22.0.0, git 2.34.1) and on Node 24.22.1 (git 2.39.5). On native Windows (Git for Windows 2.47.1, Git Bash, PowerShell 7) the push hook, the commit-msg hook and the plugin's version record were last measured on 2026-11-05, at commit `41cfa37`, and hold, as [SECURITY.md](SECURITY.md) says; the test suite does not pass there, the compaction hook was only tried on a test project, and the other hooks were not measured.

## How a cycle runs

Before the first edit, the agent runs `ennyn impact`. This is its output for a change to Ennyn:

![Output of ennyn impact for a change to Ennyn](docs/assets/impact.png)

The steps of a cycle, and the settings that apply to them:

| Step | What happens | Commands |
|---|---|---|
| Setup | `/ennyn:init` looks at the repository before asking anything: how fixes are labeled, which files most commits rewrite (usually generated output), where the tests are, which paths are risky, and whether the project has a roadmap or issues. Then it asks up to six questions and writes the config, a starting work graph, and a handoff note for the next session. In a new project, one holding only a README, a licence, `.gitignore` and agent instruction files, it asks only what the config and a first graph need; outside a repository it proposes `git init`. It also reports how the agent handles secrets (bypass, the sandbox, Read rules for `.env` and SSH keys, tokens in `.mcp.json`) and offers to run without bypass. Only if you say yes does it write the ask rules and the plan-approval option to `.claude/settings.json`, and the no-bypass settings to `.claude/settings.local.json`. | `/ennyn:init`, `ennyn init-scan`, `ennyn doctor` |
| Picking work | Each cycle takes two tasks, or four if you set `cycle.tasks` to 4. The first is the oldest high-value task, so large tasks aren't starved (if it's too big, its first step goes in instead). The others are the ones with the best value for their cost. When a security audit is due, it takes the last place. Asked for one task by name, or for one fix (written as a task first), the cycle runs it alone with the same steps. | `ennyn core`, `ennyn audit` |
| Before writing | A fresh agent gets the brief and writes the new test first. On the paths you marked as risky it also fills in the impact table: five questions, each answered by a command where possible (git grep, git log, or the tests), and a row no command can answer says so. | `ennyn impact` |
| Mutation testing | On the paths you marked as risky, the agent picks a few mutants (small, deliberate bugs) for the changed lines, and the project's tests run once per mutant. A surviving mutant, one the tests miss, needs a new test or a written reason. Files are restored afterward, even if the run is interrupted. If someone edits a file while a mutant is in it, Ennyn leaves that file as it is and stops the run. | `ennyn mutate` |
| Heavy jobs | A whole test suite, a mutation run or a platform image waits its turn in one queue on your machine, shared by every session and project, and runs under a time limit. Its turn starts only when the machine has room: enough free memory and disk, and a load the CPUs can carry; until then it keeps its place, says what is short, and after its time limit starts anyway. A run that hangs is stopped along with everything it started, and a run that died gives the queue back. | `ennyn lock` |
| Review | One round by a fresh agent, then one fix pass. A second round reads only the fixes, and only after a serious finding or on security-related code. A security reviewer or a data reviewer joins when the change calls for one. Every finding quotes the code, names its source (new code, an earlier fix, or older code), and says how it was checked. | `plugin/agents/`, `plugin/skills/cycle/core-brief.md` |
| Commit | A commit-msg hook checks every commit. It blocks patterns you've banned (`review.forbidden`) and secrets in known token formats, and warns when code changes but the docs tied to it don't (`review.cochange`). | `ennyn commit-check`, `ennyn install-hook` |
| Pushes | A hook refuses a `git push` that your push ask rule might not catch, and tells the agent how to write it. This catches habit, not a determined program. | Claude Code hook |
| Gate timing | How long the commit checks take and how often they fail, recorded on your machine. | `ennyn gate-record`, `ennyn gate-stats` |
| Tone | You choose how the agent talks to you (`focused` or `terse`) and how long commit messages are. Numbers, paths, and warnings are never cut. | `conversation.style`, `commitMsg.style` |
| Worktrees | When the agent works in a git worktree or a copy of the project, it still gets the project's path-specific rules. | Claude Code hook |
| Compaction | Every summary is asked to name the task, its files and what comes next. After a compaction the agent is asked to re-read the files its task changed and its impact table before the next edit. `compaction.defer: false` turns all of this off. | Claude Code hook, `compaction.defer` |
| End of cycle | You get the report, and an open task for each problem that was left unfixed, except minor ones. The agent updates the work graph and the handoff note. It also checks dependencies and CI files. For dependencies it reads only npm lock files: in a Python, Go, Rust or other project it says those dependencies were not checked. It lists what the cycle left in the work tree (new untracked files, changes not committed), asking you about each and deleting nothing. It removes the worktrees the cycle made when nothing in them would be lost. The agent asks before pushing, unless you set `push.mode` to `after-closing`. | `ennyn push-check`, `ennyn bypass`, `ennyn budget`, `ennyn deps`, `ennyn leftovers`, `ennyn worktrees` |

`ennyn rework` depends on how your project labels fixes. If most commit subjects start with "fix", it ends up measuring churn more than rework, and says so. Set `metrics.fixSubject` to match your real repair commits; that pattern also has to match `commitMsg.fixType` ([details](docs/evidence.md#speed-and-rework)).

## Configure

All settings live in one file, `.ennyn/config.json`, which `/ennyn:init` writes for you. You only set what differs from the defaults. Unknown keys and wrong types are reported all at once, so a typo can't quietly switch a check off. Paths in the config have to stay inside the project.

```json
{
  "language": "en",
  "paths": { "graph": ".ennyn/graph.json" },
  "commitMsg": { "types": ["feat", "fix", "docs", "test", "refactor", "chore"], "fixType": "fix" },
  "review": { "impactRequiredGlobs": ["src/auth/**", "migrations/**"] },
  "conversation": { "style": "terse" }
}
```

`language` (`en` or `tr`) sets the language of reports and of the agent's replies. Commit messages follow `commitMsg.language`, so you can talk in Turkish and commit in English. The hook accepts the commit types in `commitMsg.types`, and `commitMsg.fixType` is the type reserved for repairs of earlier commits, the ones `ennyn rework` counts. `/ennyn:init` sets the types and the fix type, and they override any commit rules in your own instructions. The full list of keys is in [DESIGN.md](DESIGN.md).

The work graph is a JSON file (or an ES module; the commands that read it import and run that module, so a cloned project's graph module is code to review) with two arrays, one for open tasks and one for done tasks. Field names can be configured, so you can point Ennyn at a graph you already have.

## When Ennyn does not fit

- It suits a long-lived codebase where an agent writes most of the commits. A small or short-lived project gets little back for the setup.
- A cycle takes longer and uses more tokens than letting the agent write and commit on its own: the tasks run in fresh agents and are reviewed. The commit hook is a local script and calls no model. Measurements are in [docs/evidence.md](docs/evidence.md#a-smaller-cycle).
- So far it has run only on its author's projects.
- The commit hook and the tests refuse what breaks their rules. The review, the impact table and the mutation run are steps the cycle asks of the agent; apart from the impact line on the paths you mark, no hook checks that they were done.
- It runs in Claude Code only for now.
- Rework is only as good as the fix label: `ennyn rework` counts commits whose subject carries the fix type, so a project that does not mark repairs gets a number that means little.
- It needs Node 22 and git 2.34 or newer for now.
- The config may change before 1.0.

## Glossary

- **Work graph**: the file of open and done tasks the cycle picks from.
- **Cycle**: one run of two tasks (or four) from the graph, ending in a report and a handoff. `cycle.depth` picks the short one (`core`, the default) or the longer one (`full`).
- **Gate**: a check that refuses (the commit hook, a permission rule, a test the commit must pass), as opposed to advice the agent is told to follow.
- **Mechanization**: in the full cycle, the task that turns a kind of bug that keeps coming back into a gate, a test, a type or a lint rule.
- **Legacy audit**: in the full cycle, the task that re-checks a feature already finished. The audit of the project's security runs in both cycles.
- **Convergence**: the report at the end of a full cycle that counts findings by where they came from.
- **Impact table**: the short table written before a change to a path you marked as risky, listing what else reads or depends on the thing being changed.

## Settings you may change

| Setting | What it changes |
|---|---|
| `language` | Language of reports, CLI output and the agent's replies (`en` or `tr`). |
| `conversation.style` | How the agent talks to you: `focused` or `terse` (`normal` is the default). Numbers, paths and warnings are never cut. |
| `commitMsg.language`, `commitMsg.style` | Language of commit text, and `terse` to keep the body to structured lines. |
| `push.mode` | Who says yes to the closing's push: `ask` (you, the default) or `after-closing`. |
| `compaction.defer` | Whether compaction waits while a task is half done (default on): idle compaction, and also threshold compaction when you set an `autoCompactWindow`, until the next commit. |
| `cycle.depth` | Which cycle runs: `core` (the default, one review and one fix pass) or `full` (the longer one). |
| `cycle.tasks` | How many tasks a cycle takes: 2 (the default) or 4. |
| `review.agents` | The reviewer agents a cycle uses; empty means Ennyn's own: the code reviewer, with the security and data reviewers when the change calls for them. |

No setting turns a gate off. The full list of keys is in [DESIGN.md](DESIGN.md).

## Status and roadmap

- **0.1** (2026-11-18): the first public release, with the plugin, `/ennyn:init`, and the CLI.
- **Now**: Ennyn is in maintenance. What changes from here is fixes: reported defects, security problems, and whatever breaks when Claude Code or the models change.
- **1.0**: a stable config format.

## License

MIT. See [LICENSE](LICENSE).

## Name

*Ennyn* (pronounced *EN-nin*) means "gates" in Sindarin. It's the first word of the inscription on the Doors of Durin in *The Lord of the Rings*, which open only for the right word. In Ennyn, the checks your code has to pass are called gates.

The name has its own short policy in [TRADEMARK.md](TRADEMARK.md). Ennyn is not affiliated with, sponsored by, or endorsed by the Tolkien Estate, Middle-earth Enterprises, or any of their licensees.
