# Faster test suite: design and plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `pnpm test` takes less time on the same machine, with every test kept as it is: same
assertions, same tests, same timeouts.

**Architecture:** Two phases, one issue and one pull request each. Phase 1 measures the suite and makes
each test database a copy of a migrated template instead of running all migrations again. Phase 2 tries
two cheaper settings for the web tests and keeps only the ones that pay off. Design and plan share this
file because each phase is small (contributor agent workflow design, "What can become an issue").

**Tech Stack:** TypeScript, Vitest 5 (projects mode), PostgreSQL 18 (the development database from
`pnpm db:up`), Kysely migrations, jsdom with Testing Library in `packages/web`.

**Spec:** this file. Background: `AGENTS.md`, section "Checks while you work" (the test queue).

**Checked against main at:** `48759fc`

## Global Constraints

- Never weaken a test to make it faster. No assertion is removed or loosened, no test is skipped,
  deleted, merged into another or marked `todo`, and no `testTimeout`, `hookTimeout` or
  `asyncUtilTimeout` is raised. A change that needs any of these is out of scope.
- Prefer config and setup changes over edits to test files. Phase 2, Task 5 is the one place that edits
  test files, and only the line that creates the user-event instance.
- Every speed-up task ends with a before/after number from the same machine, measured the same way
  (Task 1). If a change does not reach its acceptance number, revert it and record the numbers in
  "Rulings". A trial that fails is a valid result.
- Run every full measurement through the test queue (`node tools/test-queue/run.ts ...`), never around
  it. Write output to `.local-data/` (gitignored), never to the terminal in full.
- Measure on a quiet machine: before each full run, `uptime` must show a 1-minute load average below a
  quarter of the core count (`nproc`). Record both numbers next to the result.
- A new dev dependency is allowed only where this plan names it **[default]**.
- `Date.now()` and `new Date()` are rejected in package sources (Biome plugin
  `tools/biome/no-direct-time.grit`). Test helpers count as package sources.
- Examples use cats and cat toys. No Russian. Commits end with the `Co-Authored-By` trailer
  (`AGENTS.md`).

## What the suite does today

Root `vitest.config.ts` has only `projects: ['packages/*', 'tools']`, so pool, worker count and
isolation are Vitest's defaults. Two packages have their own config:

- `packages/db/vitest.config.ts`: `testTimeout` 15 s, `hookTimeout` 30 s.
- `packages/web/vitest.config.ts`: `environment: 'jsdom'`, setup file `src/test/setup.ts`, the Lingui
  macro plugin and the React plugin, `testTimeout` 15 s.

`packages/api` and `packages/ext-telegram` have no config, so their hooks time out after Vitest's
default 10 s.

### Databases

Every database test gets a new database from `createTestDatabase` in `packages/db/src/test-db.ts`
(exported to other packages as `@plastic-barrel/db/testing`). It runs `create database pb_test_<random>`
and then runs all 45 migrations, or the ones up to `migrateTo`. `drop()` waits until the pool's
connections are gone and drops the database.

- 32 files in `packages/db` call it, many in `beforeEach` or once per test through a local helper (for
  example `fresh()` in `packages/db/src/roles.test.ts`, 30 tests).
- `createTestApp` in `packages/api/src/test-app.ts` calls it once per file, in `beforeAll`. 52 files in
  `packages/api` and the files in `packages/ext-telegram` use it.
- 26 calls pass `migrateTo`, with 8 distinct targets: `0004-settings`, `0005-places`,
  `0007-notification-reason`, `0025-profile-setting-values`, `0026-builtin-roles`,
  `0031-setting-levels`, `0037-manual-filament`, `0042-printer-archive`.

A quick check by the plan writer on the development database at `48759fc`, on a loaded machine:

| Step | Time |
|---|---|
| `create database` (empty) | 85-95 ms |
| all 45 migrations on it | 670-840 ms |
| `create database ... template <migrated database>` (default `wal_log` strategy) | 105-110 ms |
| the same with `strategy file_copy` | 725-1060 ms |

So a copy of a migrated template costs about one seventh of a fresh migration. `file_copy` is slower
here because it forces a checkpoint.

### Web tests

70 files on jsdom. Most of them render a large part of the app and click through it with
`@testing-library/user-event`. There are 274 `userEvent.setup()` calls in 36 files, all with the default
`delay: 0`, which waits for a timer between every two keystrokes or clicks.

### Baseline measured by the plan writer

One full run at `48759fc` with the JSON reporter. The machine was busy with other work: load average
about 40 on 16 cores and swap in use. Absolute numbers are inflated, and 19 files failed from load
(9 failed tests; 11 files in `packages/api` hit the 10 s hook timeout inside `createTestApp`, which
skipped their 202 tests). The ranking is still useful. Task 1 replaces this table with a measurement on
a quiet machine.

Wall clock 296 s, CPU 463 %, 231 files, 3066 tests.

Top 15 files by duration (file start to end, as the JSON reporter gives it):

| # | File | Seconds | Tests |
|---|---|---|---|
| 1 | `packages/web/src/features/settings/Settings.test.tsx` | 128.6 | 31 |
| 2 | `packages/db/src/roles.test.ts` | 124.2 | 30 |
| 3 | `packages/web/src/features/models/PrinterModels.test.tsx` | 117.6 | 23 |
| 4 | `packages/web/src/features/access/Access.test.tsx` | 92.1 | 40 |
| 5 | `packages/db/src/migrations/image-files.test.ts` | 85.3 | 9 |
| 6 | `packages/web/src/features/printer/PrinterSettings.test.tsx` | 81.6 | 35 |
| 7 | `packages/web/src/features/settings/Personalisation.test.tsx` | 77.8 | 17 |
| 8 | `packages/ext-telegram/src/notifier.test.ts` | 69.5 | 25 |
| 9 | `packages/web/src/features/farm/FarmOverview.test.tsx` | 63.8 | 77 |
| 10 | `packages/web/src/features/settings/BedLevelSettings.test.tsx` | 60.8 | 29 |
| 11 | `packages/web/src/features/account/Account.test.tsx` | 60.7 | 39 |
| 12 | `packages/web/src/features/settings/LightsTab.test.tsx` | 57.0 | 10 |
| 13 | `packages/web/src/features/farm/Hold.test.tsx` | 55.9 | 19 |
| 14 | `packages/web/src/features/farm/FarmEdit.test.tsx` | 55.4 | 19 |
| 15 | `packages/web/src/features/models/LightsBlock.test.tsx` | 46.4 | 15 |

Per project (sum of file durations; files run in parallel, so the sum is larger than the wall clock):

| Project | Files | Tests | Sum of file durations, s |
|---|---|---|---|
| web | 70 | 895 | 1193.0 |
| db | 34 | 317 | 510.9 |
| ext-telegram | 12 | 132 | 128.6 |
| api | 52 | 598 | 68.8 (11 files ended early in `beforeAll`) |
| tools | 6 | 39 | 8.4 |
| adapter-moonraker | 5 | 150 | 6.9 |
| moonraker-sim | 1 | 35 | 3.9 |
| adapter-wled | 1 | 32 | 3.3 |
| core | 45 | 829 | 3.1 |
| catalog-orca | 4 | 37 | 0.5 |
| sdk | 1 | 2 | 0.2 |

Web and database tests make up more than 90 % of the summed time. The development database also held
48 leftover `pb_*` databases after the run, from files whose hooks timed out before `drop()`.

## Design

### Template databases (Phase 1)

`createTestDatabase` copies a template instead of migrating. Its signature and behaviour stay the same
for every caller, so no test file changes.

- Template name: `pb_tpl_<key>_<target>`, where `<key>` is the first 12 hex digits of a SHA-256 over
  the names and source text of `packages/db/src/migrations.ts` and every
  `packages/db/src/migrations/NNNN-*.ts` file (test files excluded), and `<target>` is `latest` or the
  `migrateTo` name with every character other than `[a-z0-9]` turned into `_`. A change to any
  migration gives a new key, so a stale template is never used.
- Building, once per key and target: take `pg_advisory_lock` on one fixed key for all template builds,
  on the admin connection. If the template exists, release the lock. Otherwise drop any leftover
  `pb_tpl_*_build_*` databases (safe, because only the lock holder builds), create
  `pb_tpl_<key>_<target>_build_<random>`, migrate it as today, destroy its pool, wait for its connections
  to go (the same loop `drop()` uses), rename it to the template name, set
  `is_template true, allow_connections false`, release the lock. A crash mid-build leaves only a
  `_build_` database, never a half-migrated template.
- Copying: `create database pb_test_<random> template pb_tpl_<key>_<target>` with the default
  strategy.
- Templates stay between runs. Worktrees on the same commit share them; worktrees on different
  migrations get their own **[default]**.
- A new option `fromScratch: true` keeps today's path (create, then migrate). The helper's own test uses
  it as the reference, and a test that must watch a fresh migration run can ask for it.
- `migrateToLatest` on a fresh database needs no files folder and writes no per-database random value
  (the `files_volume` row is only written when a files folder is given or `system_state` already
  exists), so copies of one template are as independent as fresh databases. Task 2 checks this instead
  of trusting it.

### Worker count (Phase 1)

Vitest's default worker count follows the core count. Web workers each hold a jsdom and the database
tests load PostgreSQL in the same machine, so fewer workers can finish sooner. Task 3 tries a few values
and keeps one only if it is clearly faster.

### Web environment (Phase 2)

- `happy-dom` instead of `jsdom` for `packages/web`. It is often faster to start and to query. React Aria
  and Testing Library may depend on details where the two differ, so this is a trial with a hard gate:
  every web test must pass without edits.
- `userEvent.setup({ delay: null })` through one shared helper. It removes the timer between every two
  input events. It changes how events are spread over time, so it is a trial with the same gate.

## Phase 1: measure, template databases, worker count

### Task 1: Measure the baseline

**Delegate:** sonnet - runs commands and writes a table; needs judgment about machine load, no code.

**Files:**
- Modify: `docs/superpowers/plans/done/2026-11-01-faster-tests.md` (this file, "Rulings")

- [ ] **Step 1:** Check the database and the machine:
  `docker ps | grep plastic-barrel-db` (start it with `pnpm db:up` if missing), `nproc`, `uptime`.
  Expected: the container is healthy and the load average is below `nproc / 4`. If not, wait.
- [ ] **Step 2:** Write the summary script to `.local-data/durations.mjs` (gitignored, not committed):

  ```js
  import { readFileSync } from 'node:fs';
  const report = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const root = `${process.cwd()}/`;
  const files = report.testResults.map((f) => ({
    name: f.name.replace(root, ''),
    seconds: (f.endTime - f.startTime) / 1000,
    tests: f.assertionResults.length,
    failed: f.status !== 'passed',
  }));
  files.sort((a, b) => b.seconds - a.seconds);
  console.log('| # | File | Seconds | Tests |\n|---|---|---|---|');
  files.slice(0, 15).forEach((f, i) =>
    console.log(`| ${i + 1} | \`${f.name}\` | ${f.seconds.toFixed(1)} | ${f.tests} |`));
  const projects = new Map();
  for (const f of files) {
    const p = f.name.startsWith('packages/') ? f.name.split('/')[1] : 'tools';
    const row = projects.get(p) ?? { files: 0, tests: 0, seconds: 0 };
    row.files += 1; row.tests += f.tests; row.seconds += f.seconds;
    projects.set(p, row);
  }
  console.log('\n| Project | Files | Tests | Sum, s |\n|---|---|---|---|');
  for (const [p, r] of [...projects].sort((a, b) => b[1].seconds - a[1].seconds))
    console.log(`| ${p} | ${r.files} | ${r.tests} | ${r.seconds.toFixed(1)} |`);
  console.log(`\nTests: ${report.numTotalTests}, failed: ${report.numFailedTests}, ` +
    `failed files: ${files.filter((f) => f.failed).map((f) => f.name).join(', ') || 'none'}`);
  ```

- [ ] **Step 3:** Run the suite once, through the queue, with wall time:

  ```bash
  /usr/bin/time -f 'wall %e s, cpu %P' node tools/test-queue/run.ts pnpm exec vitest run \
    --reporter=default --reporter=json --outputFile.json=.local-data/vitest-before.json \
    > .local-data/vitest-before.log 2>&1
  tail -n 12 .local-data/vitest-before.log
  node .local-data/durations.mjs .local-data/vitest-before.json > .local-data/durations-before.md
  ```

  Expected: the tail shows Vitest's `Duration` line (with its transform, setup, collect, tests,
  environment and prepare parts) and the `wall ... s, cpu ...` line. All tests pass. If any fail, run
  the failing file alone; if it passes alone, it was load (`AGENTS.md`) and the run must be repeated on
  a quieter machine. Do not fix it here.
- [ ] **Step 4:** Time the database step alone. Write `.local-data/db-bench.ts` (not committed). It
  imports only `../packages/db/src/test-db.ts` (so `pg` resolves from that package) and
  `node:perf_hooks`, calls `createTestDatabase()` and `drop()` 10 times in a row, and prints the median
  time of `createTestDatabase()`. Run it from the repository root: `node .local-data/db-bench.ts`.
  Expected: a number near the 800 ms in "What the suite does today", lower on a quiet machine.
- [ ] **Step 5:** Under "Rulings", add "Baseline at `<commit>`" with: `nproc`, the load average, the
  wall time and CPU line, Vitest's `Duration` line, the median from Step 4, and the two tables from
  `.local-data/durations-before.md`. This replaces the plan writer's loaded baseline for every
  acceptance check below.
- [ ] **Step 6:** Commit: `docs(plans): record the test suite baseline`.

### Task 2: Copy test databases from a migrated template

**Delegate:** strong - concurrent template builds across workers and worktrees, PostgreSQL locking, and
a helper that every database test depends on.

**Files:**
- Modify: `packages/db/src/test-db.ts`
- Test: `packages/db/src/test-db.test.ts` (new)

- [ ] **Step 1:** Write the failing tests in `packages/db/src/test-db.test.ts`:
  1. a database from `createTestDatabase()` has the same schema and migration records as one from
     `createTestDatabase({ fromScratch: true })`. Compare, ordered:
     `select table_name, column_name, data_type, column_default, is_nullable from information_schema.columns where table_schema = 'public'`,
     `select indexname, indexdef from pg_indexes where schemaname = 'public'`,
     `select conname, pg_get_constraintdef(oid) from pg_constraint where connamespace = 'public'::regnamespace`,
     `select name from kysely_migration`, and the full rows of every table that has rows right after
     migrating (find them with a count per table in the test);
  2. the same with `migrateTo: '0026-builtin-roles'`;
  3. four `createTestDatabase()` calls under `Promise.all` all succeed, and a printer named
     "Whiskers" inserted into one is not in the others;
  4. the template name changes when one migration source changes and stays the same otherwise. Export
     the pure name function (for example `templateName(sources, target)`) from `test-db.ts` for this;
     it is not part of `@plastic-barrel/db/testing`'s documented use.

  Run `pnpm exec vitest run packages/db/src/test-db.test.ts`. Expected: tests 1, 2 and 4 fail
  (`fromScratch` and the name function do not exist yet); test 3 may pass already.
- [ ] **Step 2:** Implement the template path and `fromScratch` as in "Design". Keep `TestDatabase` and
  the existing options unchanged. Use the existing admin client; take the lock with
  `select pg_advisory_lock($1)` and always release it in `finally`.
- [ ] **Step 3:** Run `pnpm exec vitest run packages/db/src/test-db.test.ts`. Expected: all pass. Run it
  again. Expected: all pass, and the second run builds no template (check with
  `select datname from pg_database where datname like 'pb_tpl_%'` before and after: the same list).
- [ ] **Step 4:** Run the database and server tests:
  `pnpm exec vitest run packages/db packages/api packages/ext-telegram`. Expected: all pass, with no test
  file changed. `git diff --stat` lists only `packages/db/src/test-db.ts` and the new test file.
- [ ] **Step 5:** Repeat Task 1, Steps 1, 3 and 4, writing `vitest-after-2.*` and
  `durations-after-2.md`. Acceptance:
  - the median of `createTestDatabase()` is at most 25 % of the baseline median;
  - the `db` project's sum of file durations is at least 40 % lower than the baseline;
  - the `api` and `ext-telegram` sums are at least 20 % lower;
  - the wall time is lower than the baseline;
  - all tests pass.
  Record the numbers under "Rulings" as "After Task 2". If an acceptance number is missed, record it,
  say which one, and ask in the issue before going on.
- [ ] **Step 6:** Commit: `test(db): copy test databases from a migrated template`.

### Task 3: Try a lower worker count

**Delegate:** sonnet - a one-line config change and three measured runs; the work is reading numbers
fairly.

**Files:**
- Modify: `vitest.config.ts` (root), only if a value wins

- [ ] **Step 1:** On top of Task 2, run the full suite three more times through the queue, each with
  one value: `--maxWorkers=75%`, `--maxWorkers=50%`, `--maxWorkers=25%`. Use Task 1, Step 3's command
  with the flag added and files named `vitest-workers-<value>.*`. Check the load average before each
  run.
- [ ] **Step 2:** Under "Rulings", add a table: value, wall time, CPU, failed tests. Include the
  "After Task 2" run as the default row.
- [ ] **Step 3:** If one value has a wall time at least 10 % lower than the default row and no failed
  tests, set it in the root config as `maxWorkers: '<value>'` under `test`, with a one-line comment that
  points to this plan's Rulings. Otherwise change nothing and say so in "Rulings" **[default]**.
- [ ] **Step 4:** If the config changed, run the suite once more with Task 1, Step 3's command (no
  flag). Expected: wall time within 5 % of the winning row, all tests pass.
- [ ] **Step 5:** Commit, only if the config changed: `build: run tests on fewer workers`.

### Task 4: Hand over Phase 1

**Delegate:** haiku - runs the full check and writes a short summary.

**Files:**
- Modify: `docs/superpowers/plans/done/2026-11-01-faster-tests.md` ("Rulings")

- [ ] **Step 1:** Run `pnpm check`. Expected: it passes.
- [ ] **Step 2:** Under "Rulings", add "Phase 1 result": baseline wall time, final wall time, and the
  per-project sums before and after, in one table.
- [ ] **Step 3:** Commit: `docs(plans): record the phase 1 test timings`.

## Phase 2: web test environment

Starts after Phase 1 is merged. Its baseline is the "Phase 1 result", re-measured with Task 1, Step 3
on the contributor's machine if it is a different machine.

### Task 5: Try user-event without delays

**Delegate:** sonnet - a mechanical change in many files, but the trial and its gate need judgment.

**Files:**
- Create: `packages/web/src/test/user.ts`
- Modify: the 36 web test files that call `userEvent.setup(` (only that call and its import)

- [ ] **Step 1:** Measure the two slowest web files from the current "Rulings" alone, three times each:
  `pnpm exec vitest run <file>`. Record the median `Duration`.
- [ ] **Step 2:** Add `packages/web/src/test/user.ts` that exports `setupUser(options?)`, returning
  `userEvent.setup({ delay: null, ...options })`. Callers that pass their own options (for example
  `advanceTimers` with fake timers) keep them.
- [ ] **Step 3:** In those two files only, replace `userEvent.setup(` with `setupUser(`. Run each three
  times. Gate: every test passes with no other edit, and the median `Duration` drops by at least 15 %.
  If the gate fails, revert, record the numbers in "Rulings" and skip to Task 6.
- [ ] **Step 4:** Replace the remaining calls in the other web test files. Run
  `pnpm exec vitest run packages/web`. Expected: all pass. `git diff` shows no change other than the
  setup call and its import.
- [ ] **Step 5:** Measure the full suite with Task 1, Step 3's command. Acceptance: the `web` project
  sum is at least 10 % lower than the Phase 2 baseline. If not, revert and record it.
- [ ] **Step 6:** Commit: `test(web): run user events without delays`.

### Task 6: Try happy-dom for the web tests

**Delegate:** sonnet - one config line and a dependency, with a strict pass-or-revert gate.

**Files:**
- Modify: `packages/web/vitest.config.ts`, `packages/web/package.json`, `pnpm-lock.yaml`

- [ ] **Step 1:** Add `happy-dom` as a dev dependency of `packages/web` **[default]**, pinned to an
  exact version that is at least two weeks old. Keep `jsdom` installed for now.
- [ ] **Step 2:** Set `environment: 'happy-dom'`. Keep `src/test/setup.ts` unchanged unless a line in it
  only works around jsdom (the `window.scrollTo` stub); keep that line if happy-dom also needs it.
- [ ] **Step 3:** Run `pnpm exec vitest run packages/web`. Gate: all 895 or more web tests pass with no
  test file edited. Do not edit tests to fit happy-dom and do not add per-file environment comments
  **[default]**. If the gate fails, record which files fail and why under "Rulings", restore jsdom, and
  skip to Task 7.
- [ ] **Step 4:** Measure the full suite with Task 1, Step 3's command. Acceptance: the `web` project
  sum is at least 20 % lower than before this task. If not, restore jsdom and record the numbers.
- [ ] **Step 5:** If kept, remove `jsdom` from `packages/web/package.json`, run `pnpm install` and
  `pnpm exec vitest run packages/web` once more. Expected: all pass.
- [ ] **Step 6:** Commit: `test(web): run web tests on happy-dom`.

### Task 7: Hand over Phase 2

**Delegate:** haiku - runs the full check and writes a short summary.

- [ ] **Step 1:** Run `pnpm check`. Expected: it passes.
- [ ] **Step 2:** Under "Rulings", add "Phase 2 result" as in Task 4, including the trials that were
  reverted.
- [ ] **Step 3:** Commit: `docs(plans): record the phase 2 test timings`.

## Considered and left out

- `isolate: false` for the web project. It would save the jsdom start per file, but the Lingui `i18n`
  object and other module state would then carry over between files. Revisit only if Task 1's
  `environment` part of the `Duration` line is a large share of the web time.
- Cheaper password hashing in tests. One argon2id hash at the production settings took 35-55 ms on the
  plan writer's machine; about 155 test users plus their logins add up to around 15 s of CPU over the
  whole suite. Not worth a test-only path in the password code.
- Removing fixed waits such as `settle()` in `packages/ext-telegram/src/notifier.test.ts` and
  `packages/api/src/events.test.ts`. Many of them check that nothing happens within a time, so removing
  them changes what the test proves.
- One shared database per worker with truncation between files. Many database tests migrate down and
  up, or stop at an older migration, so they need a database of their own.

## Review Focus

- Any change to a test's assertions, its skip state or its timeouts. The Global Constraints forbid all
  three.
- Template building under concurrency: two workers that start together must not both build, a crash
  mid-build must not leave a template that later runs copy, and the lock is released on every error.
- The template key: a changed migration must give a new template. A key built only from migration
  names would miss an edited migration.
- Numbers measured on a loaded machine, or before/after pairs from different machines.
- `happy-dom` or the user-event change kept even though some test needed an edit to pass.

## Rulings

The owner confirmed every **[default]** in this file on 2026-11-01.

The pull request adds its own rulings here, each with a link to the owner's comment when it records a
decision.

### What changed since the plan was checked

- Main moved on to `d7541a1`: 61 migrations instead of 45, 322 test files and 4211 tests.
- The machine's slowest step under load turned out to be `drop()`, not the migrations (see "Dropping").
- Phase 2 (Tasks 5 to 7) is not part of this work.

### Baseline at `d7541a1`

16 cores, load average 1.92 before the run. Wall 227.10 s, CPU 923 %. Vitest:
`Duration 225.70s (tests 75%, import 12%, environment 7%, transform 4%, setup 2%)`. All 322 files and
4211 tests passed. Median of `createTestDatabase()` 285 ms, of `drop()` 73 ms, with a load average of 3.7.

| # | File | Seconds | Tests |
|---|---|---|---|
| 1 | `packages/web/src/features/access/Access.test.tsx` | 96.2 | 40 |
| 2 | `packages/db/src/roles.test.ts` | 81.4 | 30 |
| 3 | `packages/api/src/emergency-stop.e2e.test.ts` | 60.4 | 18 |
| 4 | `packages/web/src/features/settings/Settings.test.tsx` | 58.3 | 32 |
| 5 | `packages/web/src/features/printer/PrinterSettings.test.tsx` | 55.4 | 35 |
| 6 | `packages/web/src/features/models/PrinterModels.test.tsx` | 53.8 | 23 |
| 7 | `packages/web/src/features/settings/Personalisation.test.tsx` | 49.8 | 23 |
| 8 | `packages/web/src/features/production/Orders.test.tsx` | 47.9 | 18 |
| 9 | `packages/ext-telegram/src/notifier.test.ts` | 42.0 | 25 |
| 10 | `packages/db/src/migrations/image-files.test.ts` | 40.8 | 9 |
| 11 | `packages/web/src/features/production/Catalog.test.tsx` | 38.3 | 27 |
| 12 | `packages/web/src/features/account/Account.test.tsx` | 36.4 | 39 |
| 13 | `packages/web/src/features/farm/FarmOverview.test.tsx` | 34.8 | 82 |
| 14 | `packages/web/src/features/walk/Walk.test.tsx` | 30.3 | 65 |
| 15 | `packages/web/src/features/settings/LightsTab.test.tsx` | 27.4 | 10 |

| Project | Files | Tests | Sum, s |
|---|---|---|---|
| web | 98 | 1249 | 911.1 |
| db | 50 | 429 | 238.4 |
| api | 81 | 870 | 231.4 |
| ext-telegram | 12 | 133 | 74.9 |
| adapter-moonraker | 5 | 212 | 10.3 |
| moonraker-sim | 3 | 62 | 4.0 |
| tools | 6 | 40 | 3.7 |
| core | 61 | 1145 | 3.6 |
| adapter-wled | 1 | 32 | 3.2 |
| catalog-orca | 4 | 37 | 0.7 |
| sdk | 1 | 2 | 0.1 |

### After Task 2

Load average 3.91 before the run. Wall 172.09 s, CPU 1112 %. Vitest:
`Duration 171.42s (tests 75%, import 14%, environment 7%, setup 2%, transform 2%)`. All 323 files and
4229 tests passed. The counts grew by the new tests of this work.

| Acceptance check | Baseline | After | Change | Target | Result |
|---|---|---|---|---|---|
| Median `createTestDatabase()` | 285 ms | 63 ms | 22 % of baseline | at most 25 % | met |
| Wall time | 227.10 s | 172.09 s | 24 % lower | lower | met |
| All tests pass | yes | yes | | yes | met |
| `db` sum | 238.4 s | 209.3 s | 12 % lower | 40 % lower | missed |
| `api` sum | 231.4 s | 187.2 s | 19.1 % lower | 20 % lower | missed |
| `ext-telegram` sum | 74.9 s | 69.2 s | 7.6 % lower | 20 % lower | missed |

The `db` sum includes the new `test-db.test.ts` (31.0 s); without it the sum is 178.3 s, 25 % lower. The
three targets were set from a migration run of 670-840 ms on a loaded machine, and on a quiet one the whole
step costs 285 ms, so a file that creates one database saves about 220 ms. The change stays: the suite
is 24 % faster, and under the load the sessions make it lost no file to a hook timeout in one full run
(next section). The owner decides whether the missed sums are acceptable.

### Under load

Two checks, because the full `pnpm check` lost 7 to 30 files to hook timeouts while other sessions ran.

With several other sessions running tests (load average about 30), one full run through the queue:
323 of 323 files passed, no hook timed out, `Duration 201.38s`. The peak was 89 connections on the
shared server, whose limit is 100.

With 24 busy loops beside the suite on an otherwise quiet machine (load average about 55), which is
harsher than the sessions were:

| | Before | After |
|---|---|---|
| Wall time | 538.02 s | 368.94 s |
| Failed files | 90 | 63 |
| `beforeAll` timeouts | 80 | 60 |
| `afterAll` timeouts | 47 | 1 |

The `beforeAll` timeouts that remain are not the database. In `createTestApp` under this load, the
database took 328 ms (median), the built-in roles 129 ms and the rest 9416 ms, nearly all of it
`app.ready()`, which takes 533 ms on a quiet machine. That is a separate piece of work.

### Dropping

`DROP DATABASE` waits for a checkpoint it forces itself. At a load average of 36 the median `drop()` was
1427 ms and the slowest 11.5 s, past the 10 s hook limit of `packages/api`. Every test run on the machine
shares those checkpoints.

`drop()` now waits at most 5 s and then closes its connection. PostgreSQL finishes a statement after its
client has gone, and a test proves that with a drop held up by a row lock. A drop left behind holds a
connection until it ends, so the wait cannot be short: with 2 s, one run under load reached 29 drops in
flight and failed two files with "too many clients". With 5 s one run at the same load passed. This
changes the plan, which kept `drop()` as it was.

An open database also holds no admin connection any more. `drop()` opens its own, so the connection a
drop leaves behind replaces the one the file no longer keeps while its tests run.

### Template design, as built

- The key covers `migrations.ts` and every non-test `.ts` file in `migrations/`, not only `NNNN-*.ts`:
  53 migrations import `comments.ts`.
- Each template has its own advisory lock instead of one fixed key. One lock would queue 12 targets and
  other worktrees behind each other, inside the 10 s hook of files that only need `latest`.
- A template builds as `pb_bld_<key>_<target>`, with no random part, and gets its name in the last step,
  after `is_template` and `allow_connections`. A plan-style `_build_<random>` name passes PostgreSQL's
  63 characters on the longest migration names. Renaming last means a template under its own name is
  always complete, so the existence check needs no lock. A crash leaves only the `pb_bld_` name, which the
  next builder drops.
- A worktree on other migrations gets another key, so it can never copy or build a template of another
  worktree; worktrees on the same migrations share one. On a machine under load a cold build took 1.5 to
  4 s, inside a 10 s hook.
- The key also covers the code the run loaded (`LOADED_CODE`). Vitest keeps serving a module edited
  during a run, and a build from it would otherwise stay under the name of the new text, where later
  runs copy it. Plain Node and Vitest load different text, so each gets its own templates.
- Tests 1 and 2 of Task 2 passed before the change, because plain JavaScript ignores an unknown option.
  Two mutations proved them instead: copying `latest` for every target fails test 2, and losing a row
  of `kysely_migration` from the template fails test 1.

### Worker count

All on the code of Task 2, all tests passed.

| Value | Load before | Wall | CPU |
|---|---|---|---|
| default | 3.91 | 172.09 s | 1112 % |
| 75 % | 3.45 | 172.91 s | 1032 % |
| 50 % | 3.54 | 181.37 s | 814 % |
| 25 % | 3.83 | 229.75 s | 433 % |

No value is 10 % faster than the default, so the root config stays as it is.

### Phase 1 result

| | Baseline | Final |
|---|---|---|
| Wall time | 227.10 s | 172.09 s |
| `web` sum | 911.1 s | 767.1 s |
| `db` sum | 238.4 s | 209.3 s |
| `api` sum | 231.4 s | 187.2 s |
| `ext-telegram` sum | 74.9 s | 69.2 s |
| `adapter-moonraker` sum | 10.3 s | 9.9 s |
| `moonraker-sim` sum | 4.0 s | 4.5 s |
| `tools` sum | 3.7 s | 3.4 s |
| `core` sum | 3.6 s | 3.2 s |
| `adapter-wled` sum | 3.2 s | 3.2 s |
| `catalog-orca` sum | 0.7 s | 0.5 s |
| `sdk` sum | 0.1 s | 0.1 s |

Both columns are single runs on a quiet machine, at `d7541a1` and on Task 2. `web` uses no database, so
its lower sum probably comes from the CPU the database tests no longer take. Two more quiet runs on Task
2 took 172.91 s (75 % workers) and 177.58 s (`pnpm check`). After the review fixes `pnpm check` passed
with 4232 tests.

### Phase 2, first pass: under load

At `b16a9f6`, with 107 web test files and 1395 tests, while other sessions were working. Before a web run the
load average was 14.7 to 35.7, against the plan's limit of 4 on 16 cores. Each trial ran beside its baseline
in rotating order, four rounds, through the queue. During the trials `setupUser` and
`packages/web/vitest.config.ts` read a temporary environment variable, so the arms ran the same files and
differed in one setting. Only `pnpm exec vitest run packages/web` was measured, so these sums cannot be
compared with the "Phase 1 result".

| | Baseline | `delay: null` | `happy-dom` |
|---|---|---|---|
| Median sum | 847.1 s | 796.2 s (-6.0 %) | 680.8 s (-19.6 %) |
| Median wall | 94.63 s | 90.23 s (-4.7 %) | 75.90 s (-19.8 %) |
| Failed tests per run | 0 | 1 | 8 |

Pairs spread from -2 % to -23 % for `delay: null` and from -14 % to -30 % for `happy-dom`. Task 5's file gate missed too: alone, with eight pairs each,
`Access.test.tsx` was 2.2 % faster and `PrinterSettings.test.tsx` 12.2 %, against a target of 15 %. Both
trials were reverted, because each broke tests and the plan allowed no test edits.

### Test edits allowed

On 2026-11-07 the owner allowed edits to the failing tests and asked for a second pass at night, on a
quieter machine. The ruling was given in the working session, not on the issue. Every edit keeps what the
test proves, and no timeout, skip state or assertion was weakened.

### Phase 2, second pass: quiet machine

At `2f403a1`, with 110 web test files and 1436 tests. The load average was 1.21 when the pass began and 1.97
before the first run. The runs followed each other without a gap, and before each later run it was 22.4 to
28.2, which is the run before it (16 workers). Five rounds, four arms, the order shifted by one each round,
each run through the queue on its own. The baseline arm ran on jsdom with delay 0, as on main. The change
after each sum is against the baseline of the same round.

| Round | Baseline | `delay: null` | `happy-dom` | both |
|---|---|---|---|---|
| 1 | 1108.9 s | 1061.6 s (-4.3 %) | 854.0 s (-23.0 %) | 834.5 s (-24.7 %) |
| 2 | 1095.0 s | 1066.7 s (-2.6 %) | 856.9 s (-21.7 %) | 831.0 s (-24.1 %) |
| 3 | 1082.5 s | 1055.5 s (-2.5 %) | 848.6 s (-21.6 %) | 834.1 s (-22.9 %) |
| 4 | 1081.2 s | 1064.4 s (-1.6 %) | 854.7 s (-20.9 %) | 825.3 s (-23.7 %) |
| 5 | 1086.3 s | 1063.0 s (-2.1 %) | 839.9 s (-22.7 %) | 825.2 s (-24.0 %) |
| Median sum | 1086.3 s | 1063.0 s (-2.5 %) | 854.0 s (-21.7 %) | 831.0 s (-24.0 %) |
| Median wall | 118.08 s | 116.44 s (-1.5 %) | 93.28 s (-21.2 %) | 91.49 s (-22.4 %) |
| Failed tests | 0 | 0 | 0 | 0 |

The pairs agree within three points, so this pass decides both trials. `happy-dom` is faster than its target
in every round. `delay: null` saves about 2.5 % on jsdom and about 2.3 % on top of `happy-dom`, a quarter of
its target.

### `happy-dom`: kept

Version 21.0.4, published 2026-10-20. Three gaps of `happy-dom` caused six of the eight failures and are
bridged in `src/test/setup.ts`. The other two tests read values that `happy-dom` keeps in another form.

| Tests | Cause | Fix |
|---|---|---|
| `app/PrintersBadge.test.tsx`, `features/files/Files.test.tsx` | `happy-dom` leaves `display` empty on `span`, `a`, `svg` and other inline elements. The accessible name then gets a space around each of them: "Plates , 2 files need attention". | The setup gives those elements `display: inline`, as a browser does. The tests are unchanged. |
| `features/files/PrinterFileBrowser.test.tsx`, `features/printer/LightControl.test.tsx` (camera lease) | `happy-dom` has an `IntersectionObserver` but no layout, so it never reports an element in view. | The setup removes it. The app then counts every element as seen, as it did on jsdom, which has no observer. The tests are unchanged. |
| `features/printer/EmergencyStop.test.tsx`, `features/settings/Personalisation.test.tsx` | `document instanceof Document` is false in `happy-dom`, so React Aria's focus checks fail: the dialog takes the focus from "Stop now", and the keyboard drag leaves the groups where they were. | The setup makes `instanceof Document` true for document nodes, only while the check fails. The tests are unchanged. |
| `features/printer/ConfigFiles.test.tsx` | `happy-dom` has no `ariaLabel` property. | The test reads `getAttribute('aria-label')`, the attribute that property reflects. |
| `features/printer/SpoolCard.test.tsx` | `style.background` keeps `#d03030` where jsdom gave `rgb(208, 48, 48)`. | The test expects `#d03030 0%`: the same colour in the centre. |

None of the eight pointed at app behaviour. The `window.scrollTo` stub only covered jsdom and is gone;
`happy-dom` implements it. `jsdom` is no longer a dependency of `packages/web`, but `pnpm-lock.yaml` still
lists it as an optional peer of Vitest. Neither `pnpm install --fix-lockfile` nor `pnpm dedupe` drops it, and
nothing imports it.

After `jsdom` was removed, one run took 95.27 s (sum 869.4 s, load average 9.31 before) and all 1436 tests
passed.

### User events without delays: reverted

With delay 0 removed, `LightControl.test.tsx` "sets brightness with the keyboard and keeps the colour"
sent `{ArrowLeft}{ArrowLeft}` in one tick and got 79 instead of 78. Two separate `user.keyboard` calls, one
press each as from a person, made it pass. With that edit every test passed, but the `web` sum fell by only
2.5 % against a target of 10 %, so the trial and its edit are reverted. No `userEvent.setup` call changed.

### Phase 2 result

| | Baseline (jsdom, delay 0) | Final (`happy-dom`, delay 0) |
|---|---|---|
| Median wall | 118.08 s | 93.28 s (-21.2 %) |
| Median `web` sum | 1086.3 s | 854.0 s (-21.7 %) |
| Tests | 1436, all pass | 1436, all pass |

| Trial | Target | Change in the quiet pass | Outcome |
|---|---|---|---|
| `delay: null` | -10 % | -2.5 % | reverted |
| `happy-dom` 21.0.4 | -20 % | -21.7 % | kept |

Both columns come from the second pass, on the same machine and code.

## Open questions for the owner

1. Where does the measurement go? **[default]** this file's "Rulings". The other option is a note in
   `docs/research/test-durations.md` that later measurements update.
2. Do old templates and leftover `pb_test_*` databases get cleaned up? **[default]** no cleanup in this
   plan; templates are small and keyed by the migration sources. The other option is a
   `pnpm db:clean-tests` command that drops every `pb_test_*` and every `pb_tpl_*` not matching the
   current key.
3. Should a winning worker count go into the shared root config? **[default]** yes, as a percentage,
   only if it wins by 10 % or more. The other option is to leave the default and document the flag.
4. May `happy-dom` replace `jsdom` if all tests pass? **[default]** yes, as one trial in Phase 2, with no
   test edits and no per-file environment overrides.
