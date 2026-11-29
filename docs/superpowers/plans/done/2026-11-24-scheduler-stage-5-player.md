# Scheduler rethink, stage 5: the scheduler interface and the player Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan
> task-by-task (native: the session that wrote it builds it). Steps use checkbox (`- [ ]`) syntax.

**Goal:** A `Scheduler` interface, the player behind it, the switch position "Simple player", automatic
starts on printers in auto under the server's check, one-sentence explanations, a 30-day decision log, the
bed measurement rule in front of a plate, and the start dialog and the queue ends asking the same `decide`.

**Architecture:** The player is a pure core function: a snapshot of the farm in, one decision per ready
printer out, with the reasons as data. The server builds the snapshot, runs the player on its triggers
while `schedulerMode` is `player`, checks every decision against the start checks, starts through the
existing start sequence with the row, and writes every decision to a new log. The same `decide` answers
the start dialog ("Next from the queues") with the switch off, and a play-forward of it gives each queue
its end.

**Tech Stack:** TypeScript, Node 24, Kysely on PostgreSQL, Fastify with TypeBox, React with React Aria
Components, TanStack Query, Lingui, vitest, the Moonraker simulator.

**Spec:** `docs/superpowers/specs/2026-11-23-scheduler-rethink-design.md` (sections 4 to 7, 10, 11, 12, 17;
skim the rest). ADR 0021. Stage 4's screens and decisions: `docs/design/queues/README.md`. Bed level
design 6.1 to 6.7 for the measurement rule.

## Global Constraints

- Domain code never reads the system time; it takes a `Clock` or a `now` (AGENTS.md).
- The player plans nothing ahead and reserves nothing; it decides only for printers ready now, and for a
  printer under a block from the block's pre-heat lead on (spec 7.6, 7.7).
- No threshold, weight or rule that the spec does not have. Where the spec leaves a reading open, this plan
  writes it down under "Readings" and the PR lists it under "Decisions".
- The player never starts a printer in manual or out of service, never swaps a spool, never prints a
  one-off file (10.1, 6.5).
- Every decision has one English sentence for the log and the API, and reasons as data from which the web
  and the bots build their own text in English and Ukrainian.
- Migration `0127-player.ts` (renumbered at PR time to the next free number on `origin/main`); it leaves
  `schedulerMode` as it is, so the live farm stays "Off" until the owner switches.
- A server an agent runs sets `PB_PRINT_WRITE_HOSTS=127.0.0.1`. Never the live farm.
- No `docs/user/` changes and no screenshots; `pnpm docs:user --check` stays green.
- UI texts in English and Ukrainian (formal «ви»); «програвач», «черга», «рядок», «плита», «обхід».
- Examples and tests: printers named after cats (Whiskers, Mittens, Tom, Luna), cat toys.

## Readings (where the spec leaves a choice; the PR lists them)

- **Ready time** of a candidate: its print end plus the printer's cooling time, the moment a visit can take
  the plate.
- **Lands in a planned visit** (7.3 rule 1): a visit of the printer's location, planned from the other
  printers' ready times, takes the candidate's ready time: from the tolerance before the visit's opening to
  its last ready time (`opensAt - toleranceS <= readyAt <= latestAt`). A plate that ends while nobody is
  there lands only by its own ready time; being cleared at the next window's first visit is rule 3's case,
  not rule 1's.
- **Nearest to a planned visit** (rule 3): the time from the ready time to the planned visit that would
  clear it, the first one at or after it (a visit before the plate ends cannot clear it); for a plate that
  ends without people, the first visit of the next presence window (that window's start when no visit is
  planned there yet). With no planned visit after any candidate the candidates tie, and rule 4 decides.
- **Common end** (rule 2): each candidate's clear time opens a window of the location's visit tolerance;
  a printer joins it with its candidate inside the window that rules 3 and 4 prefer. The clear time is the
  ready time, or for a plate ready while nobody is there the first visit of the next presence window, since
  that one visit clears every plate of the night ("ends without people: the end nearest the first visit
  after the absence"). The window with the most printers wins, then the smallest spread of clear times,
  then rule 3 summed, then rule 4.
- **Forecast in manual** (11.2, 14.1a): the queue ends play every printer that can print, in auto or by
  hand, since people at a manual printer take "Next from the queues" too; only the player's starts are for
  printers in auto. A location with no presence known clears a plate when it is ready.
- **Hard fits** (6.5) include the block rule the start dialog applies today: the print must not start in a
  block, and a block that begins during it leaves it its overrun less the block margin
  (`BlockSchedule.printFits`).
- **Pre-heat before a block's end** (7.7): from `blockEnd - preheatBeforeEndMin` the player decides; the
  start heats at once and sends the print at the block's end. A block with "start by itself after" off makes
  the start wait for a confirmation, as `awaitsConfirmation`.
- **Confirmation** (10.4): a decision whose start needs a person (a block without auto start, a pause
  change, a slot whose filament profile links to no filament) waits in memory on the printer until someone
  confirms; the next decision run that still picks the same row and variant starts it. A different pick
  drops the wait. A restart drops every wait; the player decides again.
- **Measurement first** (10.6): the old rule moves unchanged: a due measurement goes first when the plate
  after it still lands in the same visit; a forced one goes first anyway; a block that forbids
  measurements stops both; a due one never waits for power. The farm has no controlled measurement runner
  yet (bed level design part A16 to A22 is not built, `MoonrakerDispatcher.runMeasurement` rejects), so
  the snapshot carries no measurement need until it exists and the runtime never asks for one; the rule and
  its tests are in the player.
- **Forecast clear time** (11.2): the play-forward clears a plate when it is ready while someone is there,
  else at the start of the next presence window; printers that got nothing look again every ten minutes of
  forecast time.

## Review Focus

1. Two printers ready at once with one plate left on a row (spec 7.4): only one takes it; the other walks
   on to the next group or queue. Test in Task 4.
2. A ready printer whose spool fits no row's colour rule: the decision is "nothing", names the spool, and
   the log keeps it; nothing starts. Test in Task 2 and Task 9.
3. The switch turned off while a start waits for pre-heat before a block's end: the waiting start is
   dropped, a start that has already sent its pre-heat keeps going only if it already started its run
   (the sequence ends as a person's start would). Test in Task 9.
4. A row edited or removed between the decision and the start: the server's check refuses `row_closed`
   or `row_mismatch`, logs it and starts nothing. Test in Task 8.
5. A server restart with printers ready: no double starts; the start lock and the open run refuse a second
   start, and the first run after the restart decides once. Test in Task 9.

---

## Part A: core

### Task 1: The `Scheduler` interface and the decision shape

**Files:**
- Create: `packages/core/src/player/model.ts`, `packages/core/src/player/index.ts`
- Modify: `packages/core/src/index.ts` (export), `packages/core/src/settings.ts`
  (`SCHEDULER_MODES = ['off', 'player']`), `packages/core/src/scheduler/model.ts` (comment on
  `SchedulerMode`)

**Interfaces:**
- Produces (all in `player/model.ts`):
  - `interface Scheduler { id: string; decide(input: DecideInput): Decision[] }` (spec 11.1). The name
    `Scheduler` is taken in `light/runner.ts` (a timer); export this one as `FarmScheduler` from the core
    index and keep `Scheduler` inside `player/`.
  - `interface DecideInput { now: Date; printers: DecidePrinter[]; queues: Queue[]; plates: Map<string,
    WalkPlate & { name: string; grams: number; bedTempC: number; confirm: ConfirmReason[] }>; orders:
    Map<string, OrderState>; locations: Map<string, DecideLocation> }`.
  - `interface DecideLocation { id: string; presence: Span[]; presenceEnd: Date | null; visits:
    PlannedVisitTime[]; toleranceS: number; nextWindowAt: Date | null }`, with `PlannedVisitTime { at: Date;
    opensAt: Date; latestAt: Date }`.
  - `interface DecidePrinter { id: string; name: string; locationId: string; profileId: string | null;
    tags: string[]; coolingS: number; startS: number; queueIds: string[] (walk order, spec 4.5);
    takes(row): boolean; spoolLasts(plateId, endsAt): boolean; fits(plateId, from: Date, to: Date): boolean
    (blocks); block: { endsAt: Date; preheatS: number; autoStart: boolean } | null; measurement:
    MeasurementNeed | null; spool: { material: string; colourName: string | null } | null }`.
  - `type ConfirmReason = 'block' | 'pause_change' | 'filament_unmapped'`.
  - `type Decision = StartDecision | NothingDecision`; both carry `printerId`, `sentence: string`,
    `passedOver: PassedOver[]` (stage 4's type, with `queueName`).
  - `StartDecision`: `kind: 'start'`, `queueId`, `rowId`, `orderId`, `plateId`, `versionId`, `group`,
    `heatAt`, `printAt`, `endsAt`, `readyAt`, `rule: 'planned_visit' | 'common_end' | 'nearest_visit' |
    'order'`, `visitAt: Date | null`, `others: Array<{ plateId: string; readyAt: Date; why: 'later_row' |
    'later_variant' | 'farther_from_visit' | 'not_in_common_end' }>`, `measurementFirst: { endsAt: Date }
    | null`, `awaitsConfirmation: ConfirmReason[]`.
  - `NothingDecision`: `kind: 'nothing'`, `why: 'no_queues' | 'empty' | 'no_fit' | 'conditions' |
    'colour' | 'target_taken'`, `spool` copied from the printer for the sentence.

- [ ] **Step 1:** Test in `packages/core/src/settings.test.ts`: `schedulerMode` accepts `'player'` and rejects
  `'on'`.
- [ ] **Step 2:** Run `pnpm exec vitest run packages/core/src/settings.test.ts`; expect FAIL.
- [ ] **Step 3:** Add the types and the mode; run the test and `pnpm --filter @plastic-barrel/core typecheck`.
- [ ] **Step 4:** Commit `feat(core): the scheduler interface and the player's decision shape`.

### Task 2: Candidates (spec 7.2, 6.5, 7.5)

**Files:**
- Create: `packages/core/src/player/candidates.ts`, test `candidates.test.ts`
- Modify: `packages/core/src/queue-walk.ts` (share `rowOpen` and `passes`; `nextRow` keeps its behaviour)

**Interfaces:**
- Produces `candidatesOf(printer: DecidePrinter, input: DecideInput, at: Date, left: RowLeft): CandidateSet`
  where `RowLeft = Map<rowId, Record<partId, number>>` (what the rows still need after earlier assignments
  in this run) and `CandidateSet = { queue: Queue | null; group: number | null; candidates: Candidate[];
  passedOver: PassedOver[]; why: NothingDecision['why'] | null }`, `Candidate = { row: QueueRow; plateId;
  versionId; endsAt; readyAt; rowIndex; variantIndex }`.
- A candidate starts at `at + startS` (heating, the start mesh) and ends after the plate's print time.

Tests, printers after cats, one each:
- `Whiskers takes from its own Manual before the location's Manual, then its own queues, then the location's`.
- `only own queues skips the location`.
- `a group with no fitting variant passes to the next group; a later queue only when every group failed`.
- `Day passes a 2 h plate at 10:00 and no plate at 17:30 when presence ends at 18:00; Night then takes the
  14 h plate` (spec 4.6 example).
- `a row whose left is used up by an earlier assignment is not a candidate` (`RowLeft`).
- `a paused order's rows are skipped`.
- `the spool rule: Mittens with white PLA gets 'colour' when every row asks for black`.
- `a plate that would start inside a block, or overrun the block's overrun, is not a candidate`.
- `the candidates are every fitting passing variant of the first group, in row then variant order`.

- [ ] Steps: failing tests, run (FAIL), implement, run (PASS), commit
  `feat(core): the player's candidates for a ready printer`.

### Task 3: Choosing among a printer's candidates (spec 7.3 rules 1, 3, 4)

**Files:**
- Create: `packages/core/src/player/choose.ts`, test `choose.test.ts`

**Interfaces:**
- Produces `lands(readyAt: Date, location: DecideLocation): PlannedVisitTime | null` and
  `visitDistanceS(readyAt: Date, location: DecideLocation): number | null` (Readings) and
  `chooseOne(candidates: Candidate[], location: DecideLocation): { chosen: Candidate; rule; visitAt;
  others }`.

Tests:
- `a variant whose ready time lands in the visit at 16:45 wins over the bigger variant that misses it`.
- `with no planned visit, the first variant of the first row wins` (rule 4; bigger plates first, spec 5.3).
- `a night plate: the variant that ends nearest the 08:00 visit wins` (the 7 h plate beats the 4 h one at 22:00).
- `a night plate does not "land" in the morning visit by being cleared there`.
- `equal distances fall to row order, then variant order`.

- [ ] Steps: failing tests, FAIL, implement, PASS, commit `feat(core): the player picks the variant that fits the visits`.

### Task 4: The decision run, targets across printers and printers ready together (7.3 rule 2, 7.3a, 7.4, 7.6a, 7.7)

**Files:**
- Create: `packages/core/src/player/player.ts` (`decide`, `player: Scheduler` with id `'player'`), test
  `player.test.ts`; `packages/core/src/player/alike.ts` (7.6a), test `alike.test.ts`

**Interfaces:**
- Produces `decide(input: DecideInput): Decision[]` and `const player: Scheduler`.
- Order of work: printers that are ready now, and printers whose block ends within its pre-heat lead,
  sorted by name. First pass: each printer with a candidate that lands in a planned visit takes it (rule 1),
  in that order, lowering `RowLeft`. The rest are assigned together by common end (rule 2) when there are
  two or more, else by rule 3 and 4. A printer whose candidates lost their row to an assignment walks again
  from the queues (7.4).
- 7.6a: printers with equal profile, tags, loaded filament, spool remaining band, queue ids, location,
  cooling, start time and block are grouped; `candidatesOf` runs once per group per `RowLeft` state. The
  test `alike printers decide as the plain computation does` runs `decide` with and without the shortcut
  over 200 generated farms (seeded) and compares the decisions field by field.

Tests:
- `Mittens and Tom ready together, one plate left on the row: Mittens (name order) takes it, Tom walks on to
  the next group`.
- `Tom is cleared at 16:20, Whiskers' print ends at 16:40: Tom takes the variant that ends with Whiskers`
  (7.3a, from the owner's words "the others adapt").
- `three printers ready at once after a block: the common end puts all three into one visit`.
- `on a tie of count, the smaller spread wins`.
- `a printer under a block that ends at 07:00 with a 20 min pre-heat lead: no decision at 06:30, a start at
  06:40 heating then and printing at 07:00`.
- `a block without auto start: the decision awaits confirmation with reason 'block'`.
- `a due measurement goes first when the plate still lands in the same visit; not when it would miss it;
  a forced one always; never inside a block that forbids measurements` (bed level 6.2 to 6.7).
- `nothing fits: one sentence names the printer and its spool` (7.5).

- [ ] Steps: failing tests, FAIL, implement, PASS, commit `feat(core): the player decides for every ready printer`.

### Task 5: Sentences (spec 12.1)

**Files:**
- Create: `packages/core/src/player/explain.ts`, test `explain.test.ts`

**Interfaces:**
- Produces `sentenceOf(decision, names: { printer; queue(id); plate(id); row(id) }, zone: string): string`
  and `passedOverText(p: PassedOver, ...)`.

Tests, exact strings:
- `"Whiskers takes Wand handles x10 from Day: it ends at 16:40 with Mittens, in the visit at 16:45."`
- `"Night: no plate ends without people before 17:30."` (a queue passed over for its conditions)
- `"Nothing in Whiskers's queues fits its white PLA."`
- `"Luna takes Laser mouse x4 from Night: it ends nearest the visit at 08:00."`
- `"Tom takes Feather clips x12 from The rest: first in its group."`

- [ ] Steps: failing tests, FAIL, implement, PASS, commit `feat(core): one sentence for every player decision`.

### Task 6: Playing the player forward (spec 11.2, 14.1a)

**Files:**
- Create: `packages/core/src/player/forecast.ts`, test `forecast.test.ts`
- Modify: `packages/core/src/queue-end.ts` (keep only what the forecast does not replace; delete the rest
  with its tests)

**Interfaces:**
- Produces `playForward(input: DecideInput & { busy: BusyPrinter[]; until: Date; plan: (locationId,
  ready: ReadyEntry[]) => PlannedVisitTime[] }): { starts: PlannedStart[]; queueEnds: Map<queueId, { at:
  Date | null; plates: number; printS: number }> }`, `BusyPrinter = { printerId; readyAt: Date }`.
- Steps forward from event to event (a printer cleared, a block's pre-heat lead, the next window's start),
  calls `decide` for the printers ready then, counts the started plates as printing in the rows, and stops
  at `until` or when nothing is left.

Tests:
- `two printers and a Day queue of six 2 h plates: the queue ends at 14:00 the same day`.
- `a Night queue gets one plate per printer per night`.
- `the forecast uses the same decide: its first start equals decide's start for a ready printer`.

- [ ] Steps: failing tests, FAIL, implement, PASS, commit `feat(core): play the player forward for queue ends`.

## Part B: data

### Task 7: Migration 0127 and the decision log

**Files:**
- Create: `packages/db/src/migrations/0127-player.ts`, test `player.test.ts`;
  `packages/db/src/player-decisions.ts` (`PlayerDecisionRepository`), test
- Modify: `packages/db/src/migrations.ts`, `packages/db/src/database.ts`, `packages/db/src/index.ts`,
  `docs/schema.md`

**Interfaces:**
- Table `player_decisions` with `describeTable`: `id` uuid, `at` timestamptz, `scheduler` text (`player`),
  `mode` text (`player` when the farm acted on it, `off` when only asked: the start dialog), `printer_id`
  uuid null fk printers set null, `printer_name` text, `kind` text check in ('start','nothing'),
  `queue_id`, `row_id`, `plate_id`, `version_id` (uuids, null, no fk: the log outlives them), `sentence`
  text, `reasons` jsonb (the decision without its sentence), `input` jsonb (the printer, its candidates
  and the visits that mattered), `outcome` text check in ('started','waiting','dropped','none'),
  `outcome_reason` text null. Index on (`at`), on (`printer_id`, `at`).
- `PlayerDecisionRepository(db)`: `add(entry)`, `list({ printerId?, before?, limit })` newest first,
  `prune(olderThan: Date): Promise<number>`.
- The migration changes no setting: the switch stays where it is ("Off" on every farm today).

- [ ] Steps: failing repository and migration tests (round trip, prune keeps 30 days), FAIL, implement,
  PASS, `pnpm docs:schema`, commit `feat(db): the player's decision log`.

## Part C: server

### Task 8: The snapshot and the server's check (spec 11.1, 11.3)

**Files:**
- Create: `packages/api/src/player-input.ts` (`PlayerInputs.snapshot(printerIds?: string[]):
  Promise<DecideInput>`), `packages/api/src/player-check.ts` (`checkDecision(d: StartDecision):
  Promise<{ ok: true; slots: RunSlot[] } | { ok: false; reason: string }>`), tests
- Modify: `packages/api/src/queue-outlook.ts` (`nextRow` asks `decide` for one printer;
  `ends` uses `playForward`), `packages/api/src/app.ts` (wiring)

**Interfaces:**
- `snapshot` builds ready printers from `stateOf` (`scheduler-input.ts`) with `mode === 'auto'`, the walk
  order of stage 4, `takes`/`spoolLasts` as `QueueOutlook.nextRow` builds them today, `fits` from
  `BlockSchedule.printFits`, the planned visits from the visit forecast's ready times, `presenceEnd` from
  `presenceEndOf`, the confirm reasons of each version from the start checks.
- `checkDecision` re-reads the printer (auto, ready, no open run, no latch), the row (exists, open, still
  needs a plate, the variant is still one of its plates), the version (printable), and runs
  `startChecks.versionRefusals` and the block fit; any refusal fails with its code.

Tests: `a decision for a row removed meanwhile fails 'row_closed'`; `a printer switched to manual meanwhile
fails 'not_auto'`; `a refusal of the start checks fails with its code`; `the snapshot leaves out printers in
manual, printing, cooling or out of service`.

- [ ] Steps: failing tests, FAIL, implement, PASS, commit `feat(api): the player's snapshot and the server's check`.

### Task 9: The player at work: triggers, starts, waits and the log (spec 7.1, 7.7, 10.1, 10.4, 12.2)

**Files:**
- Create: `packages/api/src/player-runtime.ts` (`PlayerRuntime`), test `player-runtime.test.ts`,
  e2e `player.e2e.test.ts` (with `MoonrakerSim` and a `FakeClock`)
- Modify: `packages/api/src/print-start.ts` (`StartRequest.printAt?: Date`: after the bed is hot the
  sequence waits until `printAt`, then runs the last checks; a halt or a cancel ends the wait),
  `packages/api/src/app.ts`, `packages/api/src/main.ts`, `packages/api/src/scheduler-mode.ts` (a change
  runs the player at once; off drops waits)

**Interfaces:**
- `PlayerRuntime({ mode, inputs, check, starts, log, clock, timers, announce })` with `run(reason)`,
  `waiting(printerId)`, `confirm(printerId, by)`, `stop()`. One run at a time; a trigger during a run
  queues one more. Triggers: a printer turns ready, queue and row changes, presence and visit changes,
  block changes, the switch, a timer once a minute and at the next block boundary.
- A start: `starts.start({ printerId, target: { kind: 'version', versionId }, slots, by: null, power:
  'wait', overrideBlock: false, row: { rowId, orderId }, printAt })`.
- Every decision of a run with mode `player` goes to the log with its outcome; "nothing" decisions are
  logged when they differ from the printer's previous one (one row per change, not one a minute).
- A daily prune keeps 30 days.

Tests: `switch off: decides nothing, starts nothing`; `Whiskers turns ready: one start with the row`;
`two triggers at once run decide twice at most and start once`; `a confirmation wait starts on confirm and
is dropped when the next run picks another row`; `the e2e: a sim printer in auto starts a row's plate, the
run carries the row`.

- [ ] Steps: failing tests, FAIL, implement, PASS, commit `feat(api): the player starts printers in auto`.

### Task 10: The API (spec 11.4, 11.5)

**Files:**
- Modify: `packages/api/src/scheduler-decisions.ts` (new `DecisionSchema`: printer, kind, sentence,
  queue and row and plate with names, times, rule, passed over with reasons, others, awaitsConfirmation,
  confirmation, outcome), `packages/api/src/routes/scheduler.ts` (`GET /api/scheduler/decisions` from the
  runtime's last run; `PUT /api/scheduler/mode` takes `player`; `GET /api/scheduler/decision-log` with
  `printerId`, `before`, `limit`; start confirmation through `PlayerRuntime.confirm`),
  `packages/api/src/routes/queues.ts` (`GET /api/printers/:id/next-row` answers the player's decision with
  its sentence), `packages/channel-kit/src/*`, the telegram and google-chat readers of decisions,
  `packages/api/src/events.ts` (`scheduler` message after each run), `packages/sdk` (`pnpm api:generate`)

Tests: route tests for each path; channel-kit `status` and `start-confirmation` tests follow the shape.

- [ ] Steps: failing route tests, FAIL, implement, PASS, `pnpm api:generate`, commit
  `feat(api): decisions, the decision log and the switch position player`.

## Part D: web (each screen drawn and approved first, one per message)

### Task 11: The switch with "Simple player"
`packages/web/src/features/farm/SchedulerSwitch.tsx`, the settings Scheduler section, `ModeMark`.

### Task 12: The printer tile in auto: what it takes next and from which queue
`PrinterTile.tsx`, `PrinterCards.tsx`, kiosk tile.

### Task 13: The decision panel on the printer page
`features/scheduler/DecisionPanel.tsx` rebuilt on the new shape: the sentence, the queues passed over,
the variants that lost and why, the confirmation when one waits.

### Task 14: The decision log
A page under Production or Settings (as approved), filter by printer, 30 days, newest first.

### Task 15: The explanation in the start dialog
`features/queues/NextRowPanel.tsx` and the start window show the player's sentence and passed-over queues.

Each web task: tests with Testing Library first, then the component, `pnpm i18n:extract`, `pnpm i18n:check`,
render at 1440 and 390 in en and uk and run the style guide's Review, commit.

## Part E: proof

### Task 16: A simulated day and night, faster than real time

**Files:** `tools/player-day/day.ts` (not part of `pnpm check`)

The real server app in one process with a `FakeClock`, a test database, four to eight `MoonrakerSim`
printers ticked with the clock, a location with presence 08:00 to 18:00 with a lunch break, the cat toy
catalog of `dev:seed` laid into Manual, Day, Night and The rest, and a person who clears every plate when
the visit forecast calls. It plays 24 h in 30 s steps and prints: starts per printer, idle time per printer
(ready to next start), ends per visit, decisions with no candidate and why, and how long the run took.
Then a short real-time check on `pnpm dev:sim` with `pnpm dev:server` and the switch on.

### Task 17: Timing on 10, 50 and 100 printers

**Files:** `tools/player-bench/bench.ts`

Generated farms (cat printers, two profiles, four queues, 40 rows): `decide` with every printer ready at
once and with one ready, and `playForward` over 7 days, each the median of 20 runs. The numbers go into the
PR.

### Task 18: Hand-over

Every test file that touches the scheduler, queues, rows, runs, starts, the start dialog, start
confirmation, blocks, presence, visits and the bots' texts; root `pnpm typecheck`; `pnpm docs:schema
--check`; `pnpm api:generate --check`; `pnpm i18n:check`; `pnpm docs:user --check`. PR against the stage 4
branch, notes for stage 6.

## As built: departures from this plan

- The tiles' "Next" (owner, screen 2) needed one more read: `PlayerRuntime.suggestEach` and
  `GET /api/scheduler/next` decide each printer in auto as if it alone were ready, on one snapshot.
- The decision log keeps each decision in the API's shape, names included (`decision` in
  `GET /api/scheduler/decision-log`), so the printer page and the log page say it in the reader's language.
- A start decision names `blockEndsAt`; only a block's end holds the print back. Passing the decision's
  print time held every start for its heating time with a hot bed, found on the stand.
- The common end of printers ready together measures the visit that clears each plate, so plates of one
  night share the morning visit and the ones nearest it go first; rule 3 looks only at visits after a plate
  is ready. Both found in the simulated day.
- The queue ends play printers in manual too; a location without presence clears plates when ready.
- Clearing plates answers the decisions for the cleared printers after a run of the player.
- `core/src/queue-end.ts` and the stage 4 `nextRow` walk are gone; the player replaces both.
- The bots' "waiting to start" reads open runs only: the player has no reserved starts.
- Screens are in `docs/design/player/` with the owner's answers.
