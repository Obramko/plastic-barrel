# Migrations under our own lock: design and plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When two copies of the server start against one database at the same time, one migrates and
the other waits for it, says in its log that it waits, and gives up after a bounded time with an error
that names the process holding the lock. Spec 9.3 says migrations run under an advisory lock; after this
task our own code takes that lock instead of relying on a detail of the migration library.

**Architecture:** `migrateToLatest` and `migrateTo` in `packages/db/src/migrations.ts` run on one
connection that holds a PostgreSQL session advisory lock on a fixed key for the whole run, including
the files volume marker written before the migrations. The wait is bounded by PostgreSQL's
`lock_timeout`, 10 minutes unless the optional `PB_MIGRATION_LOCK_WAIT_MIN` says otherwise. The server
passes a callback that prints one line while it waits. No migration, no schema change, no API change. Design and plan share this file because the task is small (contributor
agent workflow design, "What can become an issue"). Backlog item F65.

**Tech Stack:** TypeScript, Vitest, Kysely 0.29 (`kysely/migration`), `pg`, PostgreSQL 18 (`docker-compose.dev.yml`).

**Spec:** this file and {9.3} of `docs/superpowers/specs/2026-10-25-farm-manager-design.md` (amended
with this plan). Background: ADR 0003 (PostgreSQL, advisory locks) and ADR 0007 (one core instance).

**Checked against main at:** `6ca171f`

**Blocked by:** nothing. See "Order and other issues".

## Global Constraints

- Write the failing test first.
- The tests run against the development database (`pnpm db:up`). They never connect to a printer.
- `Date.now()` and `new Date()` are rejected in package sources (Biome plugin
  `tools/biome/no-direct-time.grit`). The wait is measured by PostgreSQL (`lock_timeout`), so the code
  needs no clock.
- No fixed delays in tests (`setTimeout` to "give it time"). A test that waits for the other side waits
  for a promise the other side resolves, as in "Tests" below.
- `tsconfig.base.json` sets `erasableSyntaxOnly` and `exactOptionalPropertyTypes`. Constructor parameter
  properties do not compile; declare a field and assign it.
- Every migration's behaviour stays as it is. No file in `packages/db/src/migrations/` changes.
- Add no dependency.
- `PB_MIGRATION_LOCK_WAIT_MIN` is an override only. Do not add it to any compose file, `.env` example or
  deployment document (ruled by the owner, see "Rulings"); the spec (9.4) and the server's waiting line
  name it.
- Examples use cats and cat toys. No Russian. Commits end with the `Co-Authored-By` trailer
  (`AGENTS.md`). Every decision the owner gives is written into "Rulings" with a link to the comment.

## Scope

- `packages/db/src/migrations.ts`
- `packages/db/src/migration-lock.test.ts` (new)
- `packages/db/src/index.ts`
- `packages/api/src/main.ts`
- `packages/api/src/config.ts`, `packages/api/src/config.test.ts`

## What happens at `6ca171f`

`packages/api/src/main.ts` (line 50) calls `migrateToLatest(db, { warn, filesDir })` before anything
else. `migrateToLatest` (`packages/db/src/migrations.ts`, line 151) does two things:

1. `keepFilesVolumeId(db)` writes a random `files_volume` row into `system_state` with
   `on conflict do nothing`, outside any lock. Two copies racing here both succeed and agree on the row
   that won, so this is harmless today, but it is not under the lock the spec asks for.
2. Kysely's `Migrator.migrateToLatest()` runs the pending migrations in one transaction.

Kysely 0.29's `PostgresAdapter` already takes a session advisory lock around the run
(`node_modules/kysely/dist/dialect/postgres/postgres-adapter.js`, `acquireMigrationLock`): a fixed
bigint key of its own and a `lock_timeout` of **one hour**. The migrator reads the list of applied
migrations only after it holds that lock. So two copies that start together do not apply a migration
twice today. What is missing:

- The lock is a detail of the library, not ours. A Kysely upgrade that changes it changes what spec 9.3
  promises without any test noticing.
- A copy that waits says nothing for up to an hour. When the hour passes it fails with PostgreSQL's
  "canceling statement due to lock timeout", which does not say that another copy of the server holds
  the lock or which one.
- `keepFilesVolumeId` and Kysely's creation of its own bookkeeping tables run before the lock.

Nothing in the repository tests two migrators at once.

## Design

### The lock

```ts
/** The advisory lock key for migrations: "barr" in ASCII. No other lock in the code uses it. */
export const MIGRATION_LOCK_KEY = 1_650_553_458;

/** How long a second copy waits for the migration lock by default (spec 9.3). */
export const MIGRATION_LOCK_WAIT_MS = 10 * 60_000;
```

`MigrateOptions` gains two fields:

```ts
/**
 * Called once when another session holds the migration lock and this run starts to wait for it,
 * with that session's PostgreSQL process id (null when it cannot be read).
 */
waiting?: (holder: { pid: number | null }) => void;
/**
 * How long to wait for the migration lock; `MIGRATION_LOCK_WAIT_MS` by default. The server sets it from
 * `PB_MIGRATION_LOCK_WAIT_MIN`; tests shorten it.
 */
lockWaitMs?: number;
```

A new error, exported from `@plastic-barrel/db`:

```ts
/** Another session held the migration lock for longer than the run would wait. */
export class MigrationLockTimeoutError extends Error {
  /** The PostgreSQL process id of the session that held the lock, when it could be read. */
  readonly holderPid: number | null;
  // constructor(waitedMs: number, holderPid: number | null): declare the field and assign it
}
```

Its message, for a wait of 10 minutes and holder 4242:

`Waited 10 minutes for the migration lock. Another copy of the server holds it (PostgreSQL process
4242). Stop that copy, or let it finish migrating, and start this one again.`

With an unknown holder the parenthesis reads `(process unknown)`. Minutes are rounded down, with a
minimum of 1, except that a wait under one minute is given in seconds (`Waited 0.2 seconds ...`), which
only tests see.

### One run

Both `migrateToLatest` and `migrateTo` go through one private helper:

```ts
async function underMigrationLock<T>(
  db: Kysely<Database>,
  options: MigrateOptions,
  run: (conn: Kysely<Database>) => Promise<T>,
): Promise<T>
```

1. `db.connection().execute(async (conn) => ...)` takes one connection from the pool for the whole run.
   Everything below runs on `conn`.
2. `select pg_try_advisory_lock(MIGRATION_LOCK_KEY)`. If it returns true, go to step 4.
3. Otherwise read the holder's pid:
   `select pid from pg_locks where locktype = 'advisory' and granted and classid = 0 and objid = $key
   and objsubid = 1 limit 1` (a bigint key below 2³¹ shows as `classid` 0 and `objid` the key). Call
   `options.waiting?.({ pid })` once. Then wait in one statement whose `lock_timeout` applies to that
   statement only, as Kysely does:
   `with t as (select set_config('lock_timeout', $ms, true)) select pg_advisory_lock($key) from t`.
   When PostgreSQL cancels it with SQLSTATE `55P03` (`lock_not_available`), read the holder's pid again
   and throw `MigrationLockTimeoutError`. Any other error is thrown as it is.
4. `try { return await run(conn) } finally { select pg_advisory_unlock(MIGRATION_LOCK_KEY) }`.

`run` is today's body: `keepFilesVolumeId(conn)`, then `migrator(conn, options).migrateToLatest()` (or
`migrateTo(name)`) and `raise`. Kysely's migrator accepts a connection-bound instance: its own
`db.connection()` reuses that connection, and its own session advisory lock is taken on the same session
on top of ours, so it never waits.

`migrateTo` checks the name before it takes the lock, as today.

### The server

`ServerConfig` (`packages/api/src/config.ts`) gets one field:

```ts
/**
 * How long a start waits for another copy's migrations, in minutes (`PB_MIGRATION_LOCK_WAIT_MIN`,
 * 10 when unset; spec 9.3).
 */
migrationLockWaitMin: number;
```

`loadConfig` reads `PB_MIGRATION_LOCK_WAIT_MIN`. Unset or empty gives 10. Anything else must be a whole
number from 1 to 1440; otherwise it adds the problem
`PB_MIGRATION_LOCK_WAIT_MIN must be a whole number of minutes from 1 to 1440, got <value>` to the list,
like the other variables.

`main.ts` passes `lockWaitMs: config.migrationLockWaitMin * 60_000` and:

```ts
waiting: ({ pid }) =>
  console.warn(
    `Another copy of the server is migrating the database (PostgreSQL process ${pid ?? 'unknown'}); waiting up to ${config.migrationLockWaitMin} minutes (PB_MIGRATION_LOCK_WAIT_MIN).`,
  ),
```

A `MigrationLockTimeoutError` is not caught: the start fails with its message and the process exits
non-zero, as a failed migration does today.

### Tests

New file `packages/db/src/migration-lock.test.ts`. Each test makes its own database with
`createTestDatabase` from `./test-db.ts` and drops it in `afterEach`. A second session is a second
connection from the same pool (`createDatabase` uses a `pg.Pool` with up to 10 connections), so no URL
is needed. To hold the lock "as another copy", a test opens a connection with
`db.connection().execute(...)`, takes `pg_advisory_lock(MIGRATION_LOCK_KEY)` in it, and keeps the
callback open on a promise the test resolves later.

1. `two copies migrating at once both finish and apply every migration once`: a database at
   `0001-printers` (`createTestDatabase({ migrateTo: '0001-printers' })`). Run
   `Promise.all([migrateToLatest(db), migrateToLatest(db)])`. Both resolve. The names in
   `kysely_migration`, in order, equal those of a database made with `createTestDatabase()` (the
   latest); do not hard-code a count or a last name. This test may
   pass before the change, because of Kysely's own lock; it stays as the guard for spec 9.3 across
   Kysely upgrades. Say so in the pull request.
2. `a copy waits while another holds the lock, says so once, and migrates after it is released`: a
   database at `0044-notification-group`. Hold the lock. Start
   `migrateToLatest(db, { waiting })` without awaiting it, where `waiting` resolves a promise with its
   argument and counts its calls. Await that promise: its `pid` equals the holding session's
   `pg_backend_pid()`. The migration promise has not settled (a flag set in its `then`). Release the
   lock, await the migration: `0045-notification-closing` is applied, `waiting` was called once.
3. `a copy gives up after the wait with an error that names the holder`: a database at
   `0044-notification-group`. Hold the lock. `migrateToLatest(db, { lockWaitMs: 200 })` rejects with a
   `MigrationLockTimeoutError` whose `holderPid` is the holder's pid and whose message contains
   `Another copy of the server holds it` and that pid. `0045-notification-closing` is not applied.
4. `the lock is free after a run, after a failed run and after a timeout`: after a successful
   `migrateToLatest`, after one that fails, and after test 3's timeout, a fresh connection gets
   `pg_try_advisory_lock(MIGRATION_LOCK_KEY)` = true (release it again). For the failed run: a database
   at `0044-notification-group`, then `alter table notifications add column closed_at timestamptz`, so
   that `0045-notification-closing` fails on its first statement; `migrateToLatest` rejects. Then drop
   the column and run `migrateToLatest` again: it succeeds.
5. `the files volume marker is written under the lock`: a database at the latest migration with no
   `files_volume` row (`delete from system_state where key = 'files_volume'`). Hold the lock. Start
   `migrateToLatest(db, { waiting })`, await `waiting`. The row is still missing. Release, await: the row
   is there.

`waiting` and `lockWaitMs` work the same for `migrateTo`; tests 2 and 3 through `migrateToLatest` are
enough.

## Order and other issues

- #85 (template databases for tests) rewrites `createTestDatabase` in `packages/db/src/test-db.ts` and
  takes its own `pg_advisory_lock` on the admin connection while it builds a template. This plan does not
  touch `test-db.ts`, and the two locks are in different databases with different keys, so neither
  blocks the other. The tests above use only the `migrateTo` option, which #85 keeps. No dependency
  either way; whichever lands second rebases.
- #86 (deployment image) lists this lock as out of scope; nothing to wait for.

## Out of scope

- The single-instance lock of spec 5.1.2 and ADR 0007, which keeps a second copy of the core from
  running at all. It does not exist yet at `6ca171f`. It is a separate task: this plan only makes the
  migration step safe and clear.
- `disk.claim`, `refillFromOldPictures` and the other start steps after the migrations.
- Any change to a migration.

## Questions for the owner

Where a task depends on an answer below, the agent first looks in the issue for the owner's answer. If
there is none, it builds the **[default]**. A new question that comes up while building goes to the
issue, and the agent waits.

1. Wait or fail at once? Default: wait, up to 10 minutes, with one log line when the wait starts.
   Example: Luna's farm restarts its compose stack and an old `app` container is still finishing
   migration 0029, which moves stored files. The new one prints "Another copy of the server is migrating
   the database (PostgreSQL process 4242); waiting up to 10 minutes." and starts once the old one is
   done. Failing at once would make it exit, and compose would restart it in a loop until the old one
   finished. Recommended: wait.
2. Make the wait configurable? Answered: yes, see "Rulings". Was: no environment variable; spec 9.4
   keeps environment variables to infrastructure and the first start. Recommended: no; 10 minutes covers every migration so far, and
   a farm that needs more can restart the server.

## Tasks

### Task 1: The lock in `packages/db`

**Delegate:** sonnet. A small piece of PostgreSQL locking with a timeout and an error mapping; the tests
need care with two sessions, but the design above spells out each statement.

**Files:**
- Modify: `packages/db/src/migrations.ts`, `packages/db/src/index.ts`
- Test: `packages/db/src/migration-lock.test.ts` (new)

- [ ] **Step 1: Failing tests.** Write the five tests of "Tests". Export `MIGRATION_LOCK_KEY`,
  `MIGRATION_LOCK_WAIT_MS` and `MigrationLockTimeoutError` from `migrations.ts` first, as stubs that
  compile (the key and the wait as above, the class with its field), so the file typechecks.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/db/src/migration-lock.test.ts` (needs
  `pnpm db:up`). Expected: test 1 may pass; tests 2 to 5 fail.
- [ ] **Step 3: Implement** "One run": the helper, the two options, the error and its message. Export
  `MigrationLockTimeoutError` from `packages/db/src/index.ts` next to `migrateToLatest`.
- [ ] **Step 4: Run** the same command, then `pnpm exec vitest run packages/db` and
  `pnpm --filter @plastic-barrel/db typecheck`. Expected: PASS, and no other database test changed
  behaviour.
- [ ] **Step 5: Commit** `feat(db): run migrations under our own advisory lock`.

### Task 2: The server says that it waits, and how long

**Delegate:** haiku. One configuration variable read like the others, and two options in one call.

**Files:**
- Modify: `packages/api/src/config.ts`, `packages/api/src/main.ts`
- Test: `packages/api/src/config.test.ts`

- [ ] **Step 1: Failing tests** in `config.test.ts`:
  - extend `applies defaults`: `migrationLockWaitMin` is 10.
  - `reads how long to wait for another copy's migrations` (`PB_MIGRATION_LOCK_WAIT_MIN=3` gives 3; an
    empty value gives 10)
  - `refuses a migration wait that is not a whole number of minutes from 1 to 1440` (`0`, `-1`, `1.5`,
    `ten` and `1441` each throw, and the message contains `PB_MIGRATION_LOCK_WAIT_MIN`)
- [ ] **Step 2: Run** `pnpm exec vitest run packages/api/src/config.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** "The server": the field, its reading in `loadConfig`, and `lockWaitMs` and
  `waiting` in `main.ts`. `main.ts` has no test of its own; Task 1 covers the behaviour. Run the command
  of Step 2. Expected: PASS.
- [ ] **Step 4: Check by hand.** `pnpm db:up`. In one shell hold the lock:
  `docker compose -f docker-compose.dev.yml exec db psql -U postgres -d plastic_barrel -c "select pg_advisory_lock(1650553458); select pg_sleep(30);"`
  (`plastic_barrel` is the database `CONTRIBUTING.md` creates; use yours if it differs). In a second
  shell, within those 30 seconds, `pnpm dev:server`. Expected: the "waiting up to 10
  minutes (PB_MIGRATION_LOCK_WAIT_MIN)" line, then the server starts when `psql` exits. Say in the pull
  request whether you ran it.
- [ ] **Step 5: Run** `pnpm --filter @plastic-barrel/api typecheck` and `pnpm lint`.
- [ ] **Step 6: Commit** `feat(api): say when the server waits for another copy's migrations`.

### Task 3: The full check

**Delegate:** haiku. Commands only.

- [ ] **Step 1:** Run `pnpm check`. Expected: it passes.
- [ ] **Step 2:** In the pull request, say whether test 1 of Task 1 passed before the change.

## Review Focus

- The lock is released on every path: success, a failed migration, a timeout, an error while reading
  the holder. A session lock left on a pooled connection would block every later run in that process.
- `keepFilesVolumeId`, the migrator and the unlock run on the one connection that holds the lock, never
  on another connection from the pool.
- `lock_timeout` is set for the waiting statement only (`set_config(..., true)` in the same statement),
  so it does not stay on the pooled connection.
- Only SQLSTATE `55P03` becomes `MigrationLockTimeoutError`; other errors pass through unchanged.
- No fixed delay in the tests; the 200 ms wait in test 3 is PostgreSQL's, not the test's.
- No change to any migration, to `test-db.ts` or to the order of the start steps in `main.ts`.
- `PB_MIGRATION_LOCK_WAIT_MIN` appears in no compose file, `.env` example or deployment document.

## Rulings

The owner ruled on 2026-11-03:

- Question 1: a second copy waits, 10 minutes by default, as the **[default]** says.
- Question 2: the wait can be changed with the environment variable `PB_MIGRATION_LOCK_WAIT_MIN`
  (minutes, 10 when unset). It is only a way to override the default: it goes into no compose file,
  `.env` example or deployment document.

The pull request adds its own rulings here, each with a link to the owner's comment when it records a
decision.
