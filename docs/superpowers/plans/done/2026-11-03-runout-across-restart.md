# A runout pause that survives a restart: design and plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A printer paused because its filament ran out still shows "No filament" and stays in the "Load
filament" group after the manager restarts, as long as the same pause lasts. Today the cause lives only
in the Moonraker adapter's memory and a restart loses it when the printer's PAUSE macro has turned the
sensor off.

**Architecture:** The core keeps the pause it saw with the printer's runtime state: the cause, the job's
file and its print time. It is stored in a new `jsonb` column `printers.remembered_pause`, written with
the rest of the runtime state. When a snapshot shows the same job still paused (same file, same print
time within a second) but the adapter reports no cause, the farm fills in the remembered one before it
publishes the printer. Any other job state forgets it. The adapter does not change. Design and plan
share this file because the task is small (contributor agent workflow design, "What can become an
issue"). Backlog item F68.

**Tech Stack:** TypeScript, Vitest, Kysely migrations.

**Spec:** this file and {4.5.10} and {4.10.7} of
`docs/superpowers/specs/2026-10-25-farm-manager-design.md` (amended with this plan). Background:
`docs/superpowers/plans/done/2026-11-01-paused-runout.md` ("Known limit" and "Rulings": the owner accepted the
loss on restart then and left storing it to a separate task, this one).

**Checked against main at:** `6ca171f`

**Blocked by:** nothing.

## Global Constraints

- Write the failing test first.
- Tests use the fake adapter, the memory store and the fake clock in core, and the development database
  in `packages/db` (`pnpm db:up`). They never talk to a real printer.
- `Date.now()` and `new Date()` are rejected in package sources (Biome plugin
  `tools/biome/no-direct-time.grit`).
- `tsconfig.base.json` sets `exactOptionalPropertyTypes`: the new runtime field is required and
  nullable, not optional.
- Do not change the Moonraker adapter, `ranOutSensors`, the API schema or the web. `job.pauseCause` keeps
  its meaning and its type; only the core's view of it gets filled in after a restart.
- The new migration takes the next free number on `main` when you open the pull request (`0046` at
  `6ca171f`). It adds the column with its description through `describeTable`. Run `pnpm docs:schema`
  and commit `docs/schema.md` with it. Never edit `docs/schema.md` by hand.
- Examples use cats and cat toys. No Russian. Commits end with the `Co-Authored-By` trailer
  (`AGENTS.md`). Every decision the owner gives is written into "Rulings" with a link to the comment.

## Scope

- `packages/core/src/printer.ts`, `packages/core/src/printer.test.ts`
- `packages/core/src/farm.ts`, `packages/core/src/farm.test.ts`
- `packages/db/src/database.ts`, `packages/db/src/printers.ts`, `packages/db/src/printers.test.ts`
- `packages/db/src/migrations.ts`, `packages/db/src/migrations/00NN-remembered-pause.ts` (new, next free
  number)
- Tests that build a stored runtime literal, only to add `rememberedPause: null`:
  `packages/ext-telegram/src/locations.test.ts`, `packages/ext-telegram/src/on-my-way.test.ts`,
  `packages/ext-telegram/src/reminders.test.ts`, `packages/api/src/routes/on-my-way.test.ts`,
  `packages/api/src/routes/visit-reminders-shift.test.ts`
- Regenerated: `docs/schema.md`

## What happens at `6ca171f`

- The Moonraker adapter keeps the filament sensors that ran out during the current job in a set
  (`#ranOut`, `packages/adapter-moonraker/src/adapter.ts`, line 537, filled by `ranOutSensors` in
  `normalize.ts`, line 92). `toSnapshot` sets `job.pauseCause: 'runout'` while the job is paused and the
  set is not empty (`normalize.ts`, line 324).
- A sensor counts as run out when it reads empty while it was switched on in this status update or the
  one before. Many PAUSE macros switch the sensor off. After a restart of the manager the new adapter has
  no update before, so it sees `enabled: false` and reports `pauseCause: null`: a plain pause.
- The core folds snapshots into `PrinterRuntime` (`packages/core/src/printer.ts`, line 163, folded in
  `foldSnapshot`, line 325), which the farm saves when it changes (`farm.ts`, `#onSnapshot`, line 1461,
  `sameStored`, line 474) through `store.saveRuntime` into the `printers` table
  (`PrinterRepository.updateRuntime`, `packages/db/src/printers.ts`, line 527). At start the farm reads
  it back into each entry (`farm.ts`, line 1397).
- The farm publishes `entry.snapshot` as the printer view's `snapshot` (`farm.ts`, line 1809). The web
  reads `snapshot.job.pauseCause` for the tile and the "Load filament" group
  (`packages/web/src/features/farm/attention.ts`, line 96).
- Klipper's `print_stats.print_duration` (`job.printDurationS`) stands still while a job is paused and
  starts from 0 for each print.

## Design

### The remembered pause

In `packages/core/src/printer.ts`:

```ts
/** A pause whose cause the farm saw, kept so a restart does not forget it (spec 4.5.10). */
export interface RememberedPause {
  cause: PauseCause;
  /** The paused job's file and its print time when the cause was last seen. */
  filename: string;
  printDurationS: number;
}

// in PrinterRuntime
/** The current pause and why, while the same pause lasts; null otherwise. */
rememberedPause: RememberedPause | null;
```

`initialRuntime.rememberedPause` is null.

**Same pause.** A job snapshot is the same pause as a remembered one when its state is `paused`, its
`filename` equals the remembered file, and its `printDurationS` is within **1 second** of the remembered
one **[default]** (question 2). A job with a null file or a null print time is never the same pause.

**Folding** (in `foldSnapshot`, after the early return for a Klipper that is not ready, so the pause is
kept while Klipper is down, offline or starting):

1. The job is `paused`, `pauseCause` is not null, and it has a file and a print time: remember
   `{ cause, filename, printDurationS }` from this snapshot (it replaces any earlier one).
2. Otherwise, the job is the same pause as the remembered one: keep it unchanged.
3. Otherwise: null.

So the remembered pause goes when the print resumes, when the job ends, is cancelled or disappears, when
another file is paused, and when the same file is paused with a print time that moved, which means the
print ran on (or a new print of the file started) while the manager was not watching.

**Filling the view.** One pure function in `printer.ts`:

```ts
/** The snapshot with the remembered cause filled in while the same pause lasts (spec 4.5.10). */
export function withRememberedPause(snapshot: PrinterSnapshot, runtime: PrinterRuntime): PrinterSnapshot
```

It returns `snapshot` itself when `snapshot.job.pauseCause` is not null, when
`runtime.rememberedPause` is null, or when the job is not the same pause; otherwise a copy whose
`job.pauseCause` is the remembered cause. The adapter's own cause always wins.

In `farm.ts` `#onSnapshot`, `entry.snapshot = withRememberedPause(snapshot, next)` replaces
`entry.snapshot = snapshot`. Everything that reads `entry.snapshot` (the view, later folds, the sight
loss record) sees the filled-in cause. `observeSnapshot` keeps getting the adapter's own snapshot.

**Saving.** `sameStored` compares `rememberedPause` by value (cause, file and print time), so a fold
that builds an equal object writes nothing. While a job is paused its print time stands still, so a
long pause costs one write when it starts and one when it ends.

### Storage

Migration `00NN-remembered-pause`:

- `up`: `alter table printers add column remembered_pause jsonb`, then `describeTable` for `printers`
  with only the new column:
  `The current pause of the printer's job and its cause, as the manager saw it: {"cause","filename",
  "printDurationS"}. Kept so a restart does not forget why the job paused while the same pause lasts
  (spec 4.5.10); null when the job is not paused or the cause is unknown.`
- `down`: drop the column.

`packages/db/src/database.ts`: `remembered_pause: unknown` in `PrintersTable` (like `manual_filament`).
In `packages/db/src/printers.ts` the printer record gets `rememberedPause: RememberedPause | null`, read
with a small guard (an object with `cause: 'runout'`, a string `filename` and a finite number
`printDurationS`; anything else reads as null), and `updateRuntime` writes it as JSON or null.

Example. Mittens prints `cat-wand-handle.gcode`. At a print time of 5 400 s her sensor sees the
filament end, her PAUSE macro switches the sensor off, and the farm shows "No filament". The runtime
remembers `{ cause: 'runout', filename: 'cat-wand-handle.gcode', printDurationS: 5400 }`. The server is
updated and restarts. Mittens is still paused at 5 400 s, the adapter reports no cause, and the farm
fills in `runout`: the tile still reads "No filament". An operator loads a spool and resumes; the job is
`printing`, and the remembered pause goes. Had the operator resumed and paused the print by hand while the server
was down, the print time would read 5 460 s after the restart, and the pause would show as a plain one.

## Questions for the owner

Where a task depends on an answer below, the agent first looks in the issue for the owner's answer. If
there is none, it builds the **[default]**. A new question that comes up while building goes to the
issue, and the agent waits.

1. Where to keep it? Default: a `jsonb` column on `printers`, with the other runtime state that survives
   restarts (`last_job_state`, `finished_at`). The other option is to hand the remembered sensors back to
   the adapter at start, so `ranOutSensors` restores its own set. Recommended: the core, because it works
   for any adapter and keeps the Moonraker adapter free of storage.
2. How exact must the print time match? Default: within 1 second. Klipper's print time stands still while
   paused, so the match is exact in practice; the second only absorbs rounding. A looser match, "not
   grown", would also keep the cause for a new print of the same file paused earlier in its run, which is
   a different pause. Recommended: 1 second.

## Tasks

### Task 1: Remember the pause in core

**Delegate:** sonnet. A field on the runtime state, three rules in a fold and one pure function, with a
farm test for the restart; the rules are spelled out above.

**Files:**
- Modify: `packages/core/src/printer.ts`, `packages/core/src/farm.ts` (`index.ts` already re-exports
  both with `export *`)
- Test: `packages/core/src/printer.test.ts`, `packages/core/src/farm.test.ts`

- [ ] **Step 1: Failing tests** in `printer.test.ts`, a new `describe('remembered pause')`. Use the file's
  `snapshot` and `job` helpers (`job('paused')` is `cat-wand-handle.gcode` at 600 s) and
  `{ ...job('paused'), pauseCause: 'runout' }` for a runout pause:
  - `remembers a runout pause with its file and print time` (`rememberedPause` is
    `{ cause: 'runout', filename: 'cat-wand-handle.gcode', printDurationS: 600 }`)
  - `keeps it while the same job stays paused without a cause` (then `job('paused')`: kept, and
    `withRememberedPause` gives `pauseCause: 'runout'`)
  - `keeps it when the print time moved by less than a second` (600.4 s)
  - `forgets it when the print time moved by more` (601.5 s, and 300 s: null both times)
  - `forgets it when another file is paused`
  - `forgets it when the print resumes, ends or is cancelled` (`printing`, `complete`, `cancelled`,
    `standby`: null each time)
  - `keeps it while Klipper is not ready or the printer is offline` (a snapshot with `klippy: 'startup'`,
    then one with `connection: 'offline'`: kept)
  - `the adapter's own cause wins` (`withRememberedPause` returns the same object when the snapshot
    has a cause)
  - `a job without a file or print time is never the same pause`
  Add `rememberedPause: null` where the file builds a `PrinterRuntime` literal.
- [ ] **Step 2: Failing tests** in `farm.test.ts`, near `does not replay an old finished job after a
  restart` (line 1006). A local helper builds a paused snapshot from `online('paused')` with
  `filename: 'cat-wand-handle.gcode'`, a given `printDurationS` and a given `pauseCause`.
  - `keeps a runout pause across a restart while the same pause lasts`: `setup` with
    `printer('a', { everConnected: true, lastJobState: 'paused', lastKlippy: 'ready', rememberedPause: { cause: 'runout', filename: 'cat-wand-handle.gcode', printDurationS: 600 } })`;
    push the paused snapshot at 600 s without a cause; `farm.view('a')?.snapshot.job.pauseCause` is
    `runout`.
  - `shows a plain pause after a restart when the print ran on meanwhile`: the same, pushed at 660 s;
    the cause is null, and the store's saved runtime for `a` has `rememberedPause: null`.
  - `saves a runout pause once and forgets it when the print resumes`: push the paused snapshot with
    `runout` twice; the saved runtime has the remembered pause, and `saveRuntime` was called once for
    it (wrap it as the test at line 986 does). Push `online('printing')`: the saved runtime has
    `rememberedPause: null`.
  Add `rememberedPause: null` to the `printer()` factory (line 286).
- [ ] **Step 3: Run** `pnpm exec vitest run packages/core/src/printer.test.ts packages/core/src/farm.test.ts`.
  Expected: the new tests fail to compile or fail.
- [ ] **Step 4: Implement** "The remembered pause": the type and field, `initialRuntime`, the fold,
  `withRememberedPause`, `#onSnapshot`, `sameStored`, and the start-up copy of the stored runtime
  (`farm.ts`, line 1397). `StoredPrinter` gets `rememberedPause` through `PrinterRuntime` or explicitly,
  as `finishedAt` does.
- [ ] **Step 5: Run** the same command, `pnpm exec vitest run packages/core` and
  `pnpm --filter @plastic-barrel/core typecheck`. Expected: PASS. Other packages may fail to typecheck
  until Task 2.
- [ ] **Step 6: Commit** `feat(core): remember why a job paused across a restart`.

### Task 2: Store it

**Delegate:** haiku. One nullable `jsonb` column, its description, a read guard and a round-trip test;
then a mechanical field in five test literals.

**Files:**
- Modify: `packages/db/src/database.ts`, `packages/db/src/printers.ts`, `packages/db/src/migrations.ts`
- Create: `packages/db/src/migrations/00NN-remembered-pause.ts`
- Test: `packages/db/src/printers.test.ts`
- Modify (only `rememberedPause: null` in the `updateRuntime` literal): the five test files listed in
  "Scope"

- [ ] **Step 1: Failing tests** in `printers.test.ts`, next to the `finishedAt` round trip (line 104):
  - `keeps the remembered pause across a read` (`updateRuntime` with
    `rememberedPause: { cause: 'runout', filename: 'cat-wand-handle.gcode', printDurationS: 5400 }`;
    `get` returns it; `updateRuntime` with null; `get` returns null)
  - `reads a malformed remembered pause as none` (write `{"cause":"tangle"}` into the column with plain
    SQL; `get` returns `rememberedPause: null`)
  Add `rememberedPause: null` to the other `updateRuntime` literals of the file.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/db/src/printers.test.ts` (needs `pnpm db:up`).
  Expected: FAIL.
- [ ] **Step 3: Implement** "Storage". Register the migration in `MIGRATIONS`.
- [ ] **Step 4:** Add `rememberedPause: null` to the five test literals in "Scope".
- [ ] **Step 5: Run** `pnpm docs:schema`, the command of Step 2,
  `pnpm exec vitest run packages/db packages/api/src/routes/on-my-way.test.ts packages/api/src/routes/visit-reminders-shift.test.ts packages/ext-telegram`
  and `pnpm typecheck`. Expected: PASS; `docs/schema.md` lists `printers.remembered_pause` with its
  description.
- [ ] **Step 6: Commit** `feat(db): store the remembered pause of a printer`, with `docs/schema.md`.

### Task 3: The full check

**Delegate:** haiku. Commands only.

- [ ] **Step 1:** Run `pnpm check`. Expected: it passes.
- [ ] **Step 2 (optional, say in the pull request whether you did it):** with `pnpm db:up`,
  `pnpm dev:sim`, `pnpm dev:server` and `pnpm dev:web`, add the fourth simulated printer
  (`http://localhost:17104`, API key `dev-key`). Its script (`tools/dev-sim/sim.ts`, line 85) runs out of
  filament on its own, and its PAUSE macro turns the sensor off; a new spool goes in 90 s later. Once its
  tile reads "No filament", restart `pnpm dev:server` within those 90 s and check that the tile still
  reads "No filament" when the printer is back. Never point the stack at a real printer.

## Review Focus

- The adapter's own cause always wins; the remembered one only fills a null.
- Every way a pause ends forgets the remembered one: resume, end, cancel, a vanished job, another file,
  a moved print time. Klipper not ready and offline keep it.
- `sameStored` compares by value, so a long pause does not write on every snapshot.
- `observeSnapshot` still gets the adapter's snapshot; only `entry.snapshot` is filled in.
- No change in `packages/adapter-moonraker`, the API schema or the web.
- The migration's column description, and `docs/schema.md` regenerated, not edited.

## Rulings

The owner confirmed every **[default]** in this file on 2026-11-03.

The pull request adds its own rulings here, each with a link to the owner's comment when it records a
decision.

### Built on 14 November 2026 (issue #96)

Built against `main` at `a922985` (rebased later), where the pause notification work had already added `CurrentPause`
with `paused_at` and `pause_cause` on `printers` and kept a known cause for the rest of the pause. A
farm test confirmed the bug still happened there: after a restart `view.pauseCause` was `runout`, but
`view.snapshot.job.pauseCause`, which the web tile and the "Load filament" group read, was null. The
build departs from the tasks above because that storage already existed; the owner was asleep, so these
are the building session's decisions, listed in the pull request:

- No `rememberedPause` and no `remembered_pause` column. `CurrentPause` gets `filename` and
  `printDurationS`, stored in `printers.pause_filename` and `printers.pause_print_duration_s`
  (migration `0092-pause-file-and-print-time`), so one place keeps the cause.
- `withPauseCause(snapshot, pause)` in `pause.ts` fills the cause from the current pause; `#onSnapshot`
  keeps the filled-in snapshot as `entry.snapshot`, and `observeSnapshot` still hears the adapter's.
- A paused job on another file or at a print time more than a second away stays one pause, as {4.8.7}
  counts it (its start, notification and log entry stay), but takes the snapshot's cause, null when the
  readings show none.
- A pause stored before the file and print time were kept, or a snapshot without them, cannot be told
  apart and counts as the same pause, as before; such a pause learns the file and print time from its
  next paused snapshot.
- The tests live in `pause.test.ts` and `farm.test.ts` rather than `printer.test.ts`, next to the
  existing pause tests; the five test literals of other packages needed no change.

