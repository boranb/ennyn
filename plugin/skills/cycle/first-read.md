# First read — is the next step grasped from the first screen?

A surface Ennyn shows a person or a next agent (an error, a report, a handoff, a page, a help text) works when someone who has never seen it knows, from its first screen, what it says and what to do next. Its author cannot judge that: they know the answer. A fresh reader with no tools does ([first-reader](../../agents/first-reader.md), haiku, `tools: ""`), and a score with no model checks its answer. Claude Code's documentation (errors.md, the entry on a subagent whose tools match none) says a `tools` list left empty launches the subagent without tools, from v2.1.208 on (not by a test: no record).

## The corpus

`.ennyn/first-read.json` holds `{ "cases": [ ... ] }`; `ennyn.mjs first-read check` loads it and names every case its validator refuses (as the ledger's validator refuses a row: every problem named, nothing taken from a refused case), and every case whose capture git does not track: such a capture is held to no test and can be rewritten under its case unseen, so `check`, `pick` and `score` refuse the corpus until it is tracked or the case goes. A case:

| Field | Value |
|---|---|
| `id` | lower-case words and digits parted by dashes, unique |
| `kind` | one of the kinds below |
| `capture` | `{ "file": "<path>" }`: the exact text the reader sees, from the repository's top (`test/first-read/` for Ennyn's own), or `{ "section": "<heading>" }`: the lines under `## <heading>` of the handoff (`paths.handoff`), up to the next heading of that level |
| `paths` | the files or globs the surface is made from: a change to one marks the case changed |
| `expect` | `{ "next": [[word, ...], ...], "not": [word, ...] }`: the words the reader's Next line must hold, and, optional, words of wrong acts that fail it; below |
| `goal` | the graph node the case serves (`planner.goal` when it is the goal's), or null |

**The first screen** is `SCREEN` in `plugin/metrics/first-read.mjs`, `{ rows: 24, columns: 80 }`: a terminal's default window (xterm, macOS Terminal), what a person sees before scrolling. A longer line wraps onto the next rows, as a terminal wraps it; the rest is cut. A file capture holds that screen exactly; a test runs the command again and fails when the screen it prints is no longer the file. Columns are counted in code points: a wide character takes two on a terminal, so a screen of CJK text holds a little more than a terminal shows.

## Kinds and their questions

The reader gets the kind's question and the screen, nothing else.

| Kind | Question |
|---|---|
| `cli-error` | What went wrong, and what do you do next to get past it? |
| `cli-report` | What does this report tell you, and what do you do next? |
| `handoff` | What state is the work in, and what is the next step? |
| `docs` | What is this for, and what do you do first to use it? |
| `ui-screen` | What is this screen for, and what do you do next on it? |
| `api-help` | What does this command or endpoint do, and how do you call it for a first use? |

A report a cycle writes for a person (the closing's report) is a `handoff` case. Ennyn's own corpus holds none: its handoff is not tracked (`.gitignore`), and its next step changes every closing, so a case's `expect` would belong to one cycle. A project whose handoff is tracked keeps such a case, and its writer rewrites the `expect` in the commit that writes the entry.

## The score, with no model

The reader answers three labelled lines, `What:`, `Next:`, `Unclear:`. The score reads them tolerantly: one fence around the whole reply is dropped, a line before or after the three (a greeting, a closing sentence) is not read, and a label's text runs on over the lines right below it up to a blank line. A reply whose labels are missing, twice or out of order is malformed, and fails.

An answer passes when its Next line passes all of these, in this order (`judgeNext` in `plugin/metrics/first-read.mjs`; the first that fails names the why):

1. **missed**: it holds a word of **every** group of `expect.next`. Words are read in any case, as runs of letters and digits (`login-form` is the two words in a row); a word that ends in `*` matches a word's start (`fix*`: fix, fixes, fixing; not prefix).
2. **negated**: it holds no word of `NEGATIONS`: not, no, never, nothing, none, nobody, neither, nor, cannot and the n't forms (can't, don't, doesn't, didn't, won't, shouldn't, isn't, aren't, mustn't), ignore, skip, avoid (with their endings), harmless, anyway. Each turns the act around or says the screen can be passed over. A right answer that holds one fails too ("there is no other step"): such a false fail costs one finding a person reads, where a false pass hides a screen nobody understood, so the list fails closed.
3. **excluded**: it holds no word of the case's `expect.not`, the wrong acts its writer names ("start coding" where the screen says the work waits).
4. **salad**: it is a step said as a sentence: at least five words, and the words the case's expected words cover are at most two thirds of them. "login gate design unblock" is four words, all the case's own, and fails; "Run pip-audit on requirements.txt" is six words, three of them the case's, and passes.

Write each group of `expect.next` as the words a right answer must use for one part of the step: the object (a key, a node, a file), then the act, in words specific to it (rename, correct, audit, unblock). Generic verbs (open, check, change, delete) match wrong steps as easily as right ones and do not belong in a group; nor do nouns (gate, design): they go in the object's group. A case passes when it has answers from the readers asked for (`--readers`, a name given twice counts once) and every answer passes; a case pick handed out that has no answer, or fewer readers, is **unmeasured**: it never passes, and `score` exits 1.

What the score still cannot read: a wrong step written in the case's own words with no negation ("rename types to tpyes"); a negation the list does not hold ("refrain from", "leave it as it is"); a right step in words no group lists ("ask the person who wrote the config"), which fails; and anything in What or Unclear, which it does not score. A fail is read by a person, who may find the screen right and the case's words too narrow.

## Writing a case first

The author of a new surface (an error, a report line, a page, a command) writes its case before the surface: the capture as they mean it to read, the `paths` that make it, the expected Next as words. The test that makes the capture fails until the surface prints that screen. A surface rewritten each cycle (a tracked handoff's newest entry) has its `expect` rewritten by its writer in the same commit.

## At the closing

1. `ennyn.mjs first-read pick --from <HEAD noted at the start> --json > <kept folder>/first-read-picked.json` gives the cases due: changed since (a case new or rewritten in the corpus, a changed capture or path, every `section` case, as the handoff is written anew) or never read by a recorded closing; the goal's first, then the one read longest ago, then the corpus's order; at most `firstRead.perCycle` (default 3; 0 reads none), each with its question and its screen; the rest it counts as left. A case left by the cap is read at a later closing: it was read less recently than those just read. A case left and then read once is not due again until it changes.
2. Each picked case goes to one fresh `first-reader`, alone: its question and its screen, nothing else. The answers go to a file in the cycle's kept folder, as given.
3. `ennyn.mjs first-read score <that file> --picked <kept folder>/first-read-picked.json --record --cycle <N>` prints each fail, each unmeasured case and `first-read: passed/run`, and records it with the cases read in `paths.metricsLog` (an unmeasured case is not read: it stays due for the next pick); `ennyn.mjs convergence --cycle <N>` prints that line, in a project that keeps a corpus.
4. A fail is a ledger finding (`caughtBy` `measurement`, `file` the case's capture or its first path): orange (`high`) on a goal case, else `medium`.

## Before a release

The goal's cases, every one, each read by **3** fresh readers: `ennyn.mjs first-read pick --release --json` into a file, then `score <answers> --picked <that file>` (a release pick takes 3 readers unless `--readers` asks more, and refuses fewer); a case passes only when three distinct readers answered and all pass, and a fail or an unmeasured case (exit 1) stops the release until the surface or the case is fixed.
