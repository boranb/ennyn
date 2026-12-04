/**
 * package.json says which Node the CLI and its hooks run on, and core/git.mjs which git; only a run on them
 * shows it. For a cycle the suite failed on Node 20 and nothing said so, and a hand run on Node 20.11 missed
 * that Node before 20.11 loads two --import modules at the same time (the hostile machine then won over the
 * setup that clears it); on git 2.30 four tests failed (not by a test: no record). `npm run test:linux` (test/linux-run.mjs) runs the
 * suite on both floors first and fails when a container reports another version; this keeps the floors in
 * package.json, the lock file, the script, the workflow and both READMEs the same.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, dirname, posix, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { GIT_FLOOR, git } from "../plugin/core/git.mjs";
import { DEFAULTS } from "../plugin/core/config.mjs";
import { matchAny } from "../plugin/core/glob.mjs";
import { ciFindings, ciKind, yamlRead } from "../plugin/checks/ci.mjs";
import { nodeFloor, versionIs, runs, pinned, NEWER, FLOOR_BASE } from "./linux-run.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (/** @type {string} */ p) => readFileSync(join(ROOT, p), "utf8");

/**
 * The workflow, whole. Any other line could keep the floors from being tested (a condition, a second
 * setup-node, continue-on-error, a trigger filtered to no branch, a step that runs something else, a comment a
 * reader takes for the end of the job), so the test owns the text: a change to the workflow is made here too,
 * on purpose. Its one condition is on purpose: both jobs are skipped in a private repository unless started
 * by hand, so CI spends no metered minutes on what the Linux run before a release already ran.
 */
const WORKFLOW = `# The suite on Linux at the floors (git, and the Node of package.json's engines) and on newer Node majors:
# \`npm run test:linux\`, the script that also runs before a release. test/engines.test.mjs holds this text whole.
# In a private repository a push or pull request starts no job: a private repository's runs draw on
# metered Actions minutes, and the same script runs before a release (.claude/CLAUDE.md). Started by hand it
# runs anyway. Once the repository is public, every push and pull request runs it, at no cost.
# Each action is named by its full commit SHA (a tag can be moved to other code), the token only reads,
# checkout leaves no credential in .git/config, and npm ci runs no install script. On a pull request a third job runs
# commit-check again on each commit it brings, with the base's own CLI.
name: test

on:
  push:
  pull_request:
  workflow_dispatch:

permissions:
  contents: read

jobs:
  test:
    if: github.event_name == 'workflow_dispatch' || !github.event.repository.private
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          # The hygiene test reads every commit message.
          fetch-depth: 0
          persist-credentials: false
      - run: npm run test:linux

  typecheck:
    if: github.event_name == 'workflow_dispatch' || !github.event.repository.private
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020 # v7.0.0
        with:
          node-version: "22"
      - run: npm ci --ignore-scripts
      - run: npm run typecheck

  commits:
    # Each commit a pull request brings ran no commit-msg hook here: commit-check runs again on each of them, as the
    # hook would have; each commit that loosens a gate is listed with its approval line (the hook takes the commit's
    # own line, so it passes: read the list before the merge); and each is held to the commits.* rule as push-check
    # holds a push. The checkout is GitHub's test merge of the pull request (its first parent the base, its second
    # the pull request's head), with the whole history; the check is the base's own CLI, so a pull request's code does
    # not judge its own commits, and a pull request that adds an option this job uses fails until the option is on the
    # base. GitHub runs the workflow text of the test merge: a pull request that changes this file runs its own version
    # of this job, so its result says nothing until a person has read the workflow's diff. With commits.signed, the
    # allowed-signers file is built from the SSH signing keys GitHub lists for the login of the noreply address in
    # commits.addresses (ennyn clone-setup), in the state dir the CLI names (clone-setup --signers-path). clone-setup alone,
    # in a step of its own, gets the job's token, which only reads (on a fork's pull request too), to send to
    # api.github.com: with none, GitHub allows 60 reads an hour from a runner's shared address. A commit from a fork is signed, if at all, by its author's
    # own key, from an address the list does not hold, so this job refuses it: a maintainer makes it again, signed,
    # before the merge.
    if: github.event_name == 'pull_request' && !github.event.repository.private
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020 # v7.0.0
        with:
          node-version: "22"
      - run: |
          git update-ref refs/ennyn-ci/merge HEAD
          git checkout -q --detach HEAD^1
      - env:
          ENNYN_GITHUB_TOKEN: \${{ github.token }}
        run: node scripts/ennyn.mjs clone-setup
      - run: |
          merge=\$(git rev-parse refs/ennyn-ci/merge)
          signers=\$(node scripts/ennyn.mjs clone-setup --signers-path)
          git config gpg.ssh.allowedSignersFile "\$signers"
          node scripts/ennyn.mjs commit-check --range "\$merge^1..\$merge^2"
`;

/**
 * The release workflow, whole, for the same reason: a second job, a trigger on branches, a write permission or
 * a step before the version check could publish what the owner did not approve. Only this file asks for an OIDC
 * token, only in its one job, and only behind the npm environment.
 */
const RELEASE = `# Publishes the npm package when a version tag (vX.Y.Z) is pushed. npm trusted publishing: the registry trusts
# this file by name over OIDC, so no npm token is stored anywhere, and npm attaches a provenance attestation on
# its own. Only this job may ask for an OIDC token; the test workflow stays read-only. The npm environment holds
# the job until the owner approves it. The tag must name package.json's version and a commit on main, or nothing
# is published; no cache is restored into the job that holds the token.
# test/engines.test.mjs holds this text whole. Each action is named by its full commit SHA, checkout leaves no
# credential in .git/config, and nothing is installed: the package has no runtime dependencies.
name: release

on:
  push:
    tags:
      - "v*"

permissions:
  contents: read

jobs:
  publish:
    runs-on: ubuntu-latest
    environment: npm
    permissions:
      contents: read
      id-token: write
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020 # v7.0.0
        with:
          node-version: "24.22.3"
          registry-url: "https://registry.npmjs.org"
          package-manager-cache: false
      - name: The tag names package.json's version
        env:
          TAG: \${{ github.ref_name }}
        run: test "$TAG" = "v$(node -p "require('./package.json').version")"
      - name: The tagged commit is on main
        run: git fetch --no-tags origin refs/heads/main && git merge-base --is-ancestor "$GITHUB_SHA" FETCH_HEAD
      - run: npm publish
`;

test("engines: the release workflow publishes only a version tag, behind the npm environment, and is the only file that asks for an OIDC token", () => {
  assert.equal(read(".github/workflows/release.yml"), RELEASE);
  // The job that can mint the publish token runs one exact Node release, not what the runner caches for a major;
  // its bundled npm must be 11.5.1 or later for trusted publishing (24.22.3 ships 11.19.1: nodejs.org/dist/index.json).
  const specs = yamlRead(RELEASE).entries.filter((e) => e.key === "node-version").map((e) => e.value);
  assert.deepEqual(specs.filter((v) => !/^\d+\.\d+\.\d+$/.test(v)), [], "the release job's Node is an exact x.y.z");
  assert.equal(specs.length, 1);
  const files = git(["ls-files", "-z"], { cwd: ROOT }).split("\0").filter((f) => matchAny(f, DEFAULTS.security.ci.paths));
  // Keys as YAML decodes them, so an escaped spelling of the key is found too; a file this reading cannot take is listed.
  const oidc = files.filter((f) => { const r = yamlRead(read(f)); return r.unread.length > 0 || r.entries.some((e) => e.key === "id-token"); });
  assert.deepEqual(oidc, [".github/workflows/release.yml"]);
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.private, undefined, "package.json is publishable");
  assert.equal(pkg.name, "ennyn");
  // npm trusted publishing refuses a package whose repository URL names another repository.
  assert.equal(pkg.repository.url, "git+https://github.com/boranb/ennyn.git");
  // A script would run in the job that can mint an OIDC token; publishConfig could change the registry or drop provenance.
  const lifecycle = ["prepublishOnly", "prepublish", "prepack", "prepare", "postpack", "publish", "postpublish"];
  assert.deepEqual(lifecycle.filter((s) => s in pkg.scripts), [], "publishing runs no script");
  assert.equal(pkg.publishConfig, undefined);
  assert.equal(read(".npmrc"), "ignore-scripts=true\n");
});

/** @param {string} text @returns {string[]} the relative specifiers `reached` follows in a module's text */
const specsOf = (text) =>
  [
    ...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'`])(\.{1,2}\/[^"'`$]+)\1/g),
    ...text.matchAll(/new URL\(\s*(["'`])(\.{1,2}\/[^"'`$]+)\1\s*,\s*import\.meta\.url\s*\)/g),
  ].map((m) => m[2]);

/** @param {string} p a clean path @returns {boolean} whether npm reads it as an ignore file of its folder */
const ignoreFile = (p) => /(^|\/)\.(git|npm)ignore$/.test(p);

/**
 * The modules a file reaches: relative static imports, dynamic imports of a literal, and files named by
 * `new URL("<literal>", import.meta.url)`, followed from each. A literal is in single, double or back quotes; a
 * template with a `${}` in it, or any other specifier built at run time, is not followed.
 * @param {string[]} entries clean paths from the top @returns {string[]}
 */
const reached = (entries) => {
  const seen = new Set();
  const walk = (/** @type {string} */ rel) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    if (!rel.endsWith(".mjs")) return;
    for (const s of specsOf(read(rel))) walk(posix.normalize(posix.join(posix.dirname(rel), s)));
  };
  entries.forEach(walk);
  return [...seen];
};

test("engines: the package npm ships holds its bin and every module the CLI and the hooks reach, and the lock names its version", () => {
  const pkg = JSON.parse(read("package.json"));
  // npm reads a `files` entry as a glob, and a .gitignore or .npmignore inside a shipped folder leaves out what it
  // names (npm 10.9.9, measured (not by a test: no record); a package.json there does not). Plain names and no such file keep this reading
  // exact: npm 10.9.9's own list (npm pack --dry-run) agreed with it when it was written, the same 55 modules (not by a test: no record).
  assert.ok(pkg.files.every((/** @type {string} */ f) => /^[\w.-]+$/.test(f)), `files holds only plain names: ${pkg.files}`);
  const ignoring = pkg.files
    .filter((/** @type {string} */ f) => existsSync(join(ROOT, f)) && statSync(join(ROOT, f)).isDirectory())
    .flatMap((/** @type {string} */ f) => readdirSync(join(ROOT, f), { recursive: true }).map((p) => posix.join(f, String(p).split(sep).join("/"))))
    .filter(ignoreFile);
  assert.deepEqual(["core/.npmignore", "core/sub/.gitignore", ".gitignore", "core/a.gitignore", "core/.gitignore.mjs"].map(ignoreFile), [true, true, true, false, false]);
  assert.deepEqual(ignoring, [], "no ignore file inside a shipped folder");
  const ships = (/** @type {string} */ p) => pkg.files.some((/** @type {string} */ f) => p === f || p.startsWith(`${f}/`));
  assert.deepEqual(Object.keys(pkg.bin), ["ennyn"]);
  assert.ok(read(pkg.bin.ennyn).startsWith("#!/usr/bin/env node\n"), "the bin runs under node from any shell");
  const hooks = [...read("plugin/hooks/hooks.json").matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([^"\\\s]+)/g)].map((m) => `plugin/${m[1]}`);
  assert.ok(hooks.length >= 5, `hook commands read: ${hooks}`);
  const all = reached([pkg.bin.ennyn, ...hooks]);
  // Each kind of reference is followed: an import (config), a dynamic import (i18n, from the kill hook alone too),
  // a file by URL (the lock's runner).
  for (const p of ["plugin/core/config.mjs", "plugin/core/i18n.mjs", "plugin/impact/reference-run.mjs"]) assert.ok(all.includes(p), p);
  assert.ok(reached(["plugin/adapters/claude-code/hooks/kill-targets.mjs"]).includes("plugin/core/i18n.mjs"), "a dynamic import is followed");
  const quoted = ['import("../a/x.mjs")', "import('../a/x.mjs')", "import(`../a/x.mjs`)", 'export { x } from "../a/x.mjs"', "new URL(`../a/x.mjs`, import.meta.url)", "new URL('../a/x.mjs', import.meta.url)"];
  for (const text of quoted) assert.deepEqual(specsOf(text), ["../a/x.mjs"], text);
  for (const text of ["import(`../a/${name}.mjs`)", "new URL(`../a/${name}.mjs`, import.meta.url)", 'import("../a/x.mjs`)']) assert.deepEqual(specsOf(text), [], text);
  assert.deepEqual(all.filter((p) => !existsSync(join(ROOT, p))), [], "every reached file is in the tree");
  // An install holds the plugin's folder alone: a reference out of it loads here and fails there.
  assert.deepEqual(all.filter((p) => !p.startsWith("plugin/")), [], "every reached file is in the plugin's folder");
  // Folders read by a path built at run time (core/i18n.mjs, core/style.mjs), which no reference names whole.
  assert.deepEqual([...all, "plugin/i18n/en.json", "plugin/styles/terse.en.md"].filter((p) => !ships(p)), [], "every reached file is in the package");
  // The CLI's place before the plugin moved: a commit-msg hook an earlier version wrote names it, and lets every
  // commit through unchecked once it is gone. It ships, and it reaches the CLI.
  assert.ok(ships("scripts/ennyn.mjs") && read("scripts/ennyn.mjs").startsWith("#!/usr/bin/env node\n"), "the old place of the CLI ships");
  assert.ok(reached(["scripts/ennyn.mjs"]).includes(pkg.bin.ennyn), "the old place reaches the CLI");
  const lock = JSON.parse(read("package-lock.json"));
  assert.deepEqual([lock.version, lock.packages[""].version], [pkg.version, pkg.version], "package-lock.json names package.json's version in both places");
});

test("engines: the Node floor parses from the range forms package.json uses, and nothing else", () => {
  assert.equal(nodeFloor(">=20"), "20.0.0");
  assert.equal(nodeFloor(">=20.6"), "20.6.0");
  assert.equal(nodeFloor(">= 20.11.1"), "20.11.1");
  for (const other of ["^20", "20.x", ">=20 <25", "*", "", ">20"]) assert.equal(nodeFloor(other), null, other);
});

test("engines: a container's version is the one named in every part the name gives", () => {
  assert.ok(versionIs("v20.0.0", "20.0.0"));
  assert.ok(versionIs("v22.21.0", "22"));
  assert.ok(versionIs("2.34.1", "2.34"));
  for (const [reported, named] of [["v20.19.5", "20.0.0"], ["v24.1.0", "22"], ["2.39.5", "2.34"], ["2.3.4", "2.34"], ["", "22"], ["vnext", "22"]]) {
    assert.ok(!versionIs(reported, named), `${reported} is not ${named}`);
  }
});

test("engines: the Linux run starts at both floors, then newer Node majors, and CI runs that run", () => {
  const pkg = JSON.parse(read("package.json"));
  const floor = nodeFloor(pkg.engines?.node ?? "");
  assert.ok(floor, `engines.node "${pkg.engines?.node}" is not ">=X[.Y[.Z]]"`);
  const lock = JSON.parse(read("package-lock.json"));
  assert.equal(lock.packages[""].engines?.node, pkg.engines.node, "package-lock.json carries the same range");

  const list = runs(floor);
  assert.deepEqual([list[0].node, list[0].git], [floor, GIT_FLOOR], "the first run is at both floors");
  assert.match(String(list[0].build), new RegExp(`^FROM node:${floor.replace(/\./g, "\\.")}@sha256:[0-9a-f]{64} AS node\nFROM ${FLOOR_BASE}@sha256:[0-9a-f]{64}\n`));
  // git itself; tzdata, or git reads the hostile machine's far time zone as UTC; ssh-keygen for the signing test.
  assert.match(String(list[0].build), /install .* git tzdata openssh-client /);
  assert.deepEqual(list.slice(1).map((r) => r.node), NEWER);
  // Pulled by digest, the one each tag named when it was pinned.
  for (const r of list.slice(1)) assert.match(r.image, new RegExp(`^node:${r.node}@sha256:[0-9a-f]{64}$`));
  assert.throws(() => pinned("node:99"), /node:99 has no digest/, "an image with no digest stops the run");
  const major = Number(floor.split(".")[0]);
  NEWER.forEach((v, i) => assert.ok(/^\d+$/.test(v) && Number(v) > (i ? Number(NEWER[i - 1]) : major), `${v} is a newer major than the one before it`));

  assert.equal(pkg.scripts["test:linux"], "node test/linux-run.mjs");
  assert.equal(read(".github/workflows/test.yml"), WORKFLOW);
});

test("engines: both READMEs name the Node floor's major version and the git floor", () => {
  const major = nodeFloor(JSON.parse(read("package.json")).engines.node)?.split(".")[0];
  const git = GIT_FLOOR.replace(/\./g, "\\.");
  assert.match(read("README.md"), new RegExp(`needs Node ${major} or later and git ${git} or later`));
  assert.match(read("README.tr.md"), new RegExp(`Node ${major} ya da üstünü ve git ${git} ya da üstünü ister`));
});

test("engines: the repository's own CI files name every action by a commit, check out no pull request code and set permissions", () => {
  const files = git(["ls-files", "-z"], { cwd: ROOT }).split("\0").filter((f) => matchAny(f, DEFAULTS.security.ci.paths));
  assert.ok(files.includes(".github/workflows/test.yml"), "the workflow is read");
  for (const f of files) {
    const found = ciFindings(read(f), ciKind(f));
    assert.ok(found.uses.length || ciKind(f) === "action", `${f}: no uses read`);
    assert.deepEqual(
      { unpinned: found.uses.filter((u) => !u.pinned), pwn: found.pwn, unpermitted: found.unpermitted, writeAll: found.writeAll, unread: found.unread },
      { unpinned: [], pwn: [], unpermitted: [], writeAll: [], unread: [] },
      f,
    );
  }
});

/**
 * Builtin exports the Node floor lacks, from a run of every tracked file's named imports on the floor image
 * (Node 22.0.0 (not by a test: no record)). An import of one by name fails the whole file's load there, before any check of the version
 * runs: test:short could not start on the floor for a cycle. Such a name is read through a namespace import.
 */
const LATE = { module: ["registerHooks"] };

/** @param {string} text @returns {string[]} each late name the text imports or re-exports by name */
const lateImports = (text) =>
  [...text.matchAll(/\b(?:import|export)\s*(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*["'](?:node:)?([\w/]+)["']/g)].flatMap((m) => {
    // Comments in the braces are dropped and a quoted name read as the name it quotes, as the parser reads them.
    const names = m[1]
      .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " ")
      .split(",")
      .map((n) => n.trim().split(/\s+as\s+/)[0].replace(/^(["'])(.*)\1$/, "$2"));
    return (LATE[/** @type {keyof typeof LATE} */ (m[2])] ?? []).filter((name) => names.includes(name)).map((name) => `${name} from node:${m[2]}`);
  });

test("engines: no tracked file imports by name a builtin export the Node floor lacks", () => {
  const named = [
    'import { registerHooks } from "node:module";',
    "import { a, registerHooks as hooks } from 'module';",
    'import m, {\n  registerHooks,\n} from "node:module";',
    'export { registerHooks } from "node:module";',
    'import {\n  // the hooks\n  registerHooks,\n} from "node:module";',
    'import { /* 22.15 */ registerHooks } from "node:module";',
    'import {\n  syncBuiltinESMExports, // x\n  registerHooks,\n} from "node:module";',
    'import { "registerHooks" as rh } from "node:module";',
    "import { 'registerHooks' as rh } from 'node:module';",
    'import { /* a */ registerHooks /* b */ } from "node:module";',
    'import { registerHooks/* x */as hooks } from "node:module";',
  ];
  for (const text of named) assert.deepEqual(lateImports(text), ["registerHooks from node:module"], text);
  const not = [
    'import * as nodeModule from "node:module";',
    'import { registerHooksLater, syncBuiltinESMExports } from "node:module";',
    'import { registerHooks } from "./module.mjs";',
    'import { registerHooks } from "node:modules";',
    'const { registerHooks } = nodeModule;',
  ];
  for (const text of not) assert.deepEqual(lateImports(text), [], text);
  // This file is left out: its lines above are text, not imports.
  const files = git(["ls-files", "-z"], { cwd: ROOT }).split("\0").filter((f) => /\.[cm]?js$/.test(f) && f !== "test/engines.test.mjs");
  assert.ok(files.includes("test/short.mjs"), "the test files are read");
  assert.deepEqual(files.flatMap((f) => lateImports(read(f)).map((late) => `${f}: ${late}`)), []);
});

test("linux run: docker and git are looked up on safePath, never in a node_modules/.bin first on PATH", () => {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "en-linux-path-")));
  try {
    const bin = join(top, "node_modules", ".bin");
    const sys = join(top, "sys");
    const tmp = join(top, "tmp");
    for (const d of [bin, sys, tmp]) mkdirSync(d, { recursive: true });
    const mark = (/** @type {string} */ name) => `touch '${join(top, name)}'`;
    // What npm run puts first on PATH: each leaves a mark and fails.
    for (const name of ["docker", "git"]) writeFileSync(join(bin, name), `#!/bin/sh\n${mark(`nm-${name}`)}\nexit 1\n`, { mode: 0o755 });
    // Stand-ins in a folder safePath keeps: docker is up, git status finds nothing, git bundle fails, which ends the run.
    writeFileSync(join(sys, "docker"), `#!/bin/sh\n${mark("sys-docker")}\necho 1.0\n`, { mode: 0o755 });
    writeFileSync(join(sys, "git"), `#!/bin/sh\n${mark("sys-git")}\n[ "$1" = bundle ] && { echo stand-in >&2; exit 1; }\nexit 0\n`, { mode: 0o755 });
    const r = spawnSync(process.execPath, [join(ROOT, "test", "linux-run.mjs")], { cwd: top, env: { ...process.env, TMPDIR: tmp, PATH: `${bin}${delimiter}${sys}${delimiter}${process.env.PATH ?? ""}` }, encoding: "utf8", timeout: 60_000, killSignal: "SIGKILL" });
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /git bundle failed: stand-in/);
    assert.deepEqual(["docker", "git"].filter((n) => existsSync(join(top, `nm-${n}`))), [], "a program from node_modules/.bin ran");
    assert.deepEqual(readdirSync(tmp), [], "a temporary folder left");
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});
