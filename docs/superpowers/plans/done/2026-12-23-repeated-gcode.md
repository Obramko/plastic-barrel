# G-code that repeats itself: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each pass of a file that repeats its plate with `M808` is one ordinary print for the scheduler, the rows, the history and the print schedule.

**Architecture:** The tracker sees a pass end when the position in the file goes back; it ends the run as complete and settled and opens the next one. Shortly before a pass ends the player decides for the printer as for a free one, and the farm ends the loop unless the decision is the version in it. A finished job leaves the plate clear when the plate's setting says that its code clears it, else it waits for a person as today. The forecast plays passes the same way, and the web draws the runs of one loop as one bar.

**Tech Stack:** TypeScript, Kysely and PostgreSQL (db), Fastify and TypeBox (api), React and Lingui (web), vitest, the Moonraker simulator.

**Spec:** `docs/superpowers/specs/2026-12-23-repeated-gcode-design.md`

## Global constraints

- Build only after the coordinator's "go", on the branch of pull request 174 rebased on the newest `origin/main`. One migration, with the next free number when the branch is handed over (0174 if nothing else lands).
- Test first. Heavy commands under `nice -n 19` with one vitest worker. Only touched tests and the typecheck of touched packages; the full check runs on GitHub.
- A file with no loop, and every run and version stored before, keeps today's answers. Existing tests stay as they are on `main`.
- API changes only add fields.
- The stop is a typed step of the write guard. Nothing else is sent to a printer because of a loop. Never against a real printer.
- `print-start.ts`, `head-fit.ts` and `StartDialog.tsx` change in another session too: end with a smaller diff there than the branch has now.
- Domain code takes a `Clock`. Cats and cat toys in examples. Ukrainian UI texts with «ви».

## Review focus

Each has its test in the task named.

1. The printer drops off the network in the last minute of a pass and returns in the next one: one run ends, one opens, no pass is counted twice (Task 3).
2. The manager restarts in the last two minutes, before or after the stop was sent: a second stop does no harm, and the loop still ends (Task 4).
3. The player's decision comes while the position is already back at the start of the loop: it is read as a decision for the new pass, never as a stop meant for the old one (Task 4).
4. A print is cancelled in the closing lines, after the last loop end: the finished pass stays complete, and the printer waits for a person (Task 3).
5. The plate's setting is off, or its new file has no loop: nothing starts on a bed nobody cleared (Task 2).
6. A month of 15-minute passes on one printer: the forecast and the schedule stay as fast as with as many ordinary plates, and the bar does not draw thousands of borders (Tasks 5 and 6).

## What stays from the first build, and what goes

Stays: the reader (`gcode-read.ts`, `FileRepeat`, `plate_versions.repeat`), `PassWatch.seen` and `gap`, `passShare`, `endsRepeats`, the write guard step and `endRepeats`, the simulator, the notification kind `repeats_go_on`, `PassBars`, the link dialog and the plate page.

Goes: `RunPasses`, `StartPasses`, `passesFor`, `partsOf`, `forPasses`, `beginPasses`, `passesAlone`, `passesOn`, `planned`, `passesDone`, `latePasses`, `delivered`; the columns `passes_planned`, `passes_made` and `pass_facts`; `setPasses`; `passes` on candidates, decisions and condition contexts; the target check of the tracker; the changes to `run-counts.ts`, `run-outcomes.ts`, `queues.ts`, `spool-runout.ts`, `head-fit.ts`, `filament-suggestion.ts`, `printer-stats.ts`, `RejectsDialog`, `ChangeRejectsDialog` and `ClearButton`.

## Names used by several tasks

```ts
// core/printing/run.ts
/** Where a run stands in the loop of its file. */
export interface RunLoop {
  /** The id of the loop's first run. */
  id: string;
  /** Its place in the loop, from 1. */
  pass: number;
  /** The job's filament and print time when the pass began. */
  markMm: number;
  markS: number;
}
// PrintRun.loop?: RunLoop; null or missing for a file with no loop.

// core/player/model.ts, on DecidePrinter
/** The loop it prints, whose pass is about to end; left out for a printer that is free. */
loop?: { versionId: string; passesLeft: number | null };
```

## Tasks

### Task 1: back to a run of one pass

**Files:** the ones under "Goes"; migration `0174-repeated-gcode.ts` in place of 0173; `packages/db/src/{database,print-runs}.ts`.

**Produces:** `plates.clears_itself boolean not null default false`; `print_runs.loop_id uuid`, `loop_pass integer`, `loop_mark_mm double precision`, `loop_mark_s double precision`, all null together, described, with an index on `loop_id`; `NewRun.loop`; `PrintRunRepository.nextPass(run: PrintRun, next: { at: Date; loop: RunLoop; row: { rowId: string; orderId: string | null } | null }): Promise<PrintRun | null>`, which ends `run` as complete and settled and opens the next one in one transaction.

- [x] Rebase, then take out what goes. `git diff origin/main` shows none of the listed files afterwards, and the tests of `main` pass in them.
- [x] Database tests of `nextPass`: the first run is `ended`, `complete` and settled with its lines made; the second has pass 2, the same loop id, version, path, slots and starter, and lines for the row given; with `row: null` it has no line; a run that ended meanwhile answers null and opens nothing.
- [x] `lastPrinted` and the filament curves read a run's own time and leave out nothing but the curves of loops. Test: three passes of 60 minutes give a print time of 60 minutes.
- [x] `pnpm docs:schema`. Commit.

### Task 2: the plate says that its code clears it

**Files:** `packages/core/src/{printer,farm}.ts`, `packages/core/src/production/plates.ts`, `packages/db/src/plates.ts`, `packages/api/src/routes/{plates,uploads}.ts`, `packages/api/src/run-tracker.ts` and tests.

**Produces:** `Plate.clearsItself: boolean`, read and written by the plate API and taken with a link of a file; `clearsPlate(plate: { clearsItself: boolean }, version: { repeat?: FileRepeat | null }): boolean`, true only with both; `DecidePlate.clearsItself` filled by it; `Farm.noteRepeat(id, note)` with `clears: boolean`, before the first pass prints and again when the setting changes; `foldSnapshot` keeps `plateCleared` true on `complete` while the note says `clears`.

- [x] `clearsPlate` is false for a setting that is on and a version with no loop. Database and route tests: false for plates stored before, kept by a new version, refused without the permission to change the plate.

- [x] Farm tests: with `clears`, a job that ends `complete` goes from `printing` to `idle` with no `awaiting_clear`, no cooling, no visit and no "print done, clear it"; `cancelled`, `error` and a job that vanishes wait for a person and latch as today; an unnoted job, and one noted without `clears`, are as today (Review focus 5). Turned on during the print, it holds at the end.
- [x] The note survives a restart of the manager: the tracker sets it from the open run before the first snapshot is folded. Test with a job that completed while the manager was down: the reconciler clears the plate.
- [x] Tracker test: with `clears` the last run ends complete and settles with every part good, less the objects the printer skipped; without it, it stays unsettled and the clear takes rejects. Commit.

### Task 3: a pass ends, the next run begins

**Files:** `packages/api/src/{run-tracker,reconciler,dispatcher}.ts`, `packages/core/src/printing/repeat.ts` and tests.

**Consumes:** `nextPass`. **Produces:** `RunTracker.nextRow(printerId: string, runId: string, row: { rowId: string; orderId: string | null } | null): void`, the row the coming pass prints for.

- [x] Tests: a fall of the position calls `nextPass` with the marks of the reading and the row of `nextRow`; with none given, the row of the run before while it still needs the plate, else none.
- [x] Skipped objects: one skipped in pass 2 is a reject in passes 2 and 3 and not in 1.
- [x] After a gap, 2 missed passes by filament open and end 2 runs with the time divided evenly, marked "check rejects"; a return within the same pass opens none (Review focus 1).
- [x] Reconciler: runs of a loop share a job id. It searches from the loop's first run, ends the open one with the job's time and filament less the marks, and does not claim or adopt the job again. A whole loop found in the history becomes one run per pass by filament, or one run without a reading. Review focus 4.
- [x] `print-time-backfill.ts` leaves runs of a loop alone. Commit.

### Task 4: the scheduler decides about the next pass

**Files:** `packages/api/src/{player-input,player-runtime,run-tracker}.ts`, `packages/core/src/player/{model,candidates,walk}.ts` and tests.

**Consumes:** `nextRow`. **Produces:** `RunTracker.ending(printerId: string): { runId: string; versionId: string; passesLeft: number | null } | null`, set in the last 120 seconds of a pass that has another one after it; `RunTracker.endLoop(printerId: string, runId: string): Promise<void>`, which sends the stop at the first allowed position.

- [x] Snapshot test: a printer in auto whose scheduler-started loop is `ending` is among the printers to decide for, with `loop` and its spool as it will be. A plate that clears itself has no cooling in `readyAt`; another keeps the printer's. `printStart` is now for the plate in the loop.
- [x] Runtime tests, one per line of section 5.4: the same version calls `nextRow` with the row decided; another plate, nothing, a measurement first, auto starts off, a printer that left auto call `endLoop`; a print that was confirmed is not held for a confirmation again. A decision for a run that is no longer the open one does nothing (Review focus 3).
- [x] Outside scheduler: the printer is asked for; the answers do the same; with none, the first row in list order.
- [x] A person's loop: not in the snapshot; from a row it ends when `plateRefusal` of that row is not null; from no row it is never ended.
- [x] `endLoop` twice sends the command once per manager run, and once more after a restart (Review focus 2). A pass that begins after it, or a refusal, notifies `repeats_go_on` once and gives the next runs no row.
- [x] The same farm played twice, ordinary file against loop, gives the same prints for each case listed in section 6 of the spec. Commit.

### Task 5: the forecast

**Files:** `packages/core/src/player/forecast.ts`, `packages/api/src/{player-input,player-forecast,time-bars,scheduler-input}.ts`, `packages/core/src/eta.ts`, `packages/core/src/farm.ts` and tests.

**Produces:** `PlannedStart.loop: { id: string; pass: number } | null`, where the id is the run's loop id for one under way; `TimeBarsRun.loop` the same; `ForecastInput.loops: ReadonlyMap<string, { id: string; plateId: string; versionId: string; pass: number; passesLeft: number | null }>`; `PrinterView.passes.planned` from the forecast.

- [x] Forecast tests: 40 needed, 4 a pass, an hour each gives 10 starts with no gap and one loop; a block after three hours leaves 3; two printers share the row; a file of 5 passes ends its loop after 5 and starts another with heating; a higher queue takes over; a loop under way goes on with the next pass number; no visit is planned for any of them.
- [x] The runner's key holds `loops`. A forecast of a month of 15-minute passes on 4 printers takes no longer than the same number of ordinary plates cleared at once (Review focus 6).
- [x] With `clearsItself` false the plate waits for a visit after the last pass, and the next start comes after its clear.
- [x] The number of passes on the printer view is asked for only at a location with a loop, after a pass ends and after a decision run. For a person's loop it is the file's. Commit.

### Task 6: what people see

**Files:** `packages/web/src/features/queues/bars/{TimeBars,PastBand,PastSheet,PlateSheet,Legend}.tsx`, a new `loops.ts` beside them, `packages/web/src/features/printing/{PassBars,RunHistory,StartDialog}.tsx`, `packages/web/src/features/files/LinkFileDialog.tsx`, `packages/web/src/features/production/PlateDetail.tsx`, `packages/core/src/questions/facts/*`, message catalogs and tests.

**Produces:** `loopBars(items: Array<{ loop: { id: string } | null; from: string; to: string }>): Array<{ items: number[]; from: string; to: string }>`, which joins neighbours of one loop.

- [x] Read `docs/design/style-guide.md` first. The bar is the mockup the owner saw on 2026-12-23: the repeat mark, a border at the end of each pass, "Handles · pass 3 of 7"; dashed with "8 passes" in the forecast; one that prints now goes on into its forecast as one bar.
- [x] Tests: the borders sit at the ends of the passes; under 8 px a pass there are none, and the mark and the words stay; a drag of a forecast loop moves its row; the accessible name says the pass, the count and both times; the sheet of a pass names it; an ordinary bar is as today; past loops look the same.
- [x] The tick «Автоматичне зняття плити є в коді» with its hint, on the plate's page and in the link dialog. Tests: absent for a file with no loop, off by default, saved, read-only without the permission.
- [x] The history shows the repeat mark and the number of the pass. The start dialog has the two sentences of section 5.7.
- [x] Render the schedule by day, week and month at 1728, 1440 and 375 px in both languages, and look at it. Commit.

### Task 7: end to end, documentation, review

**Files:** `packages/api/src/repeated-gcode.e2e.test.ts`, `docs/user/{en,uk}/daily-work/{queues,clear-plates}.md`, `docs/user/{en,uk}` page of the print schedule, `tools/doc-screenshots/shots.ts`, `docs/architecture.md`, `docs/history/`, `docs/superpowers/specs/2026-11-29-public-release-design.md`.

- [x] The end-to-end tests of section 6 on the simulator.
- [x] Documentation in both languages: a pass is a print; the setting and what it promises: the farm starts the next print with nobody there, so tick it only when the code that takes the parts off is inside the loop; when the farm ends a loop; the bar in the schedule. A new shot of a loop in the schedule; retake `printer-passes` and `link-file-repeats`.
- [x] A lesson in `docs/history/lessons/`: a special case of the scheduler that was given rules of its own, and what an ordinary print would have done.
- [x] A fresh reviewer reads the branch; fix what matters. Move this plan to `done/`. Push, rewrite the description of the pull request, hand over the head sha.
