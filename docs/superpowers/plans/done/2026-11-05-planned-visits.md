# Planned Visits Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the scheduler's rounds with one model of planned visits that serves the engine's idle cost, the farm page and the bots, as ADR 0017 decides.

**Architecture:** One pure planner in `@plastic-barrel/core`, `planVisits`, groups ready times into visits the way the next visit does today (tolerance, the shortest clearing time, the minimum interval, the idle allowance) and, when given presence windows, moves a ready time outside every window to the next window's start and cuts a group at its window's end. `nextVisits` becomes a wrapper over it, so the personal next visit keeps its behaviour and gains near-miss warnings; the scheduler calls it with windows and the values of the people on shift and reads each printer's clear time from the visit that takes it. The API, the web app and the bot rename their round forecast to a visit forecast and the farm page keeps one "Next visit" card.

**Tech Stack:** TypeScript, vitest, Fastify with TypeBox, React with Lingui, grammY.

**Spec:** `docs/superpowers/specs/2026-11-05-rounds-review.md` (section 5, the rules; section 6, the tests; section 8, the owner's answers) and `docs/adr/0017-planned-visits-replace-rounds.md`. The scheduler design `docs/superpowers/specs/2026-10-28-scheduler-design.md` stays the design of everything else.

## Global Constraints

- Node.js 24, pnpm from `packageManager`; `pnpm check:changed` after a task, one full `pnpm check` before the branch is handed over.
- Domain code never reads the system time: `Clock` from `@plastic-barrel/core`; the Biome plugin rejects `Date.now()` and `new Date()` in package sources.
- Failing test first, every task.
- No real products, people, handles or infrastructure anywhere; examples use cats, cat toys and printers named after cats.
- Every commit carries `Co-Authored-By: Claude <noreply@anthropic.com>`; commit format from `CONTRIBUTING.md`, header at most 72 characters.
- UI work goes through the `better-design` skill and its MCP (ADR 0010): principles before, review rules after, rendered before hand-over; never commit its kits or tokens.
- The Ukrainian UI stays on formal «ви»; the word for a planned visit is «обхід», and «раунд» leaves every catalog, message and document. `pnpm i18n:extract` and `pnpm i18n:check` after any text change.
- `pnpm api:generate` after any route or schema change; `docs/api/events.md` with any stream change.
- Nothing here changes the database.

## Rulings

Calls this plan makes where the review leaves a choice:

1. The forecast route is `GET /api/visits/forecast`, next to the per-person `GET /api/visit`; the stream message is `visits`. The old `GET /api/rounds` and the `rounds` message are removed, not kept as aliases: nothing outside this repository uses them.
2. The personal next visit keeps today's grouping, blind to windows (owner's Q4: it never drops a printer or moves the time). Windows reach it only through `nearMisses`. The scheduler's planner is the one that cuts at a window.
3. A visit also takes every printer ready by its call time (the `following` rule of `nextVisits` today), inside its window.
4. The minimum interval never pushes a visit out of its window: the call time is clamped to the window's end, so a person clears on the way out. A ready time at a window's end, to the second, is inside it (`from <= t <= to`, as `covers` in `rounds.ts` today).
5. The scheduler plans with an idle allowance of 0 (owner's Q3). `planVisits` takes the allowance as an option, so the backlog trial needs no new interface.
6. The values in force for the farm page's card are those of the people on shift at `now` through `valuesInForce`; outside anyone's presence the farm's values. The viewer's own values give the note, never the plan.
7. A near miss is a ready time after a window's end by at most the tolerance in force, where no window covers it. It names when the farm empties and when the printer would be cleared instead (the next window's start, or null past the horizon).
8. After the last known window a ready time has no visit: the engine idles it to the 48-hour horizon as today (SQ6); the forecast lists no visit for it; the personal plan still plans it, as today.
9. A location with no presence data (`windows` null) plans as today everywhere: the personal plan unchanged, the engine with every candidate at the same cost (scheduler spec 4.1a), the forecast with no visits. An empty list of windows, nobody ever, is different from null and gives the engine no visit at all.
10. The 4.8 three-people example keeps its clear times and loses its anchors: visits at 10:00, 13:30 and 22:00.

## Review Focus

Inputs the spec implies and no task's tests cover, until each line's test is added to its task:

1. A print that becomes ready at the second a window ends is cleared on the way out, not pushed to the next day (Task 2.1, `a ready time at the window's end is inside it`).
2. At night, with printers already waiting and nobody there, the personal plan still says "go now" and the engine's visit opens at the next window's start (Task 2.1, `now outside every window: the engine waits, the personal plan does not`).
3. The minimum interval after a late last visit would call someone after the window's end; the call is clamped to the end instead of vanishing into tomorrow (Task 2.1, `the interval never pushes a visit past its window`).
4. Two viewers with different tolerances look at one farm: both see the shift's plan and each their own note; the stream still caches plans per settings key and resends when only the note changed (Task 3.2, `two viewers get the same plan and their own notes`).
5. The forecast of a location whose windows have all passed within the horizon, such as a Friday evening before a weekend off, is an empty list and the card says when someone is next scheduled (Task 4.2, `shows the next scheduled presence when no visit is planned`).

---

## File structure

| File | Responsibility after this plan |
|---|---|
| `packages/core/src/visit.ts` | `planVisits`, `nearMisses`, the types they share, and `nextVisits` as a wrapper; `dueReminder` unchanged |
| `packages/core/src/scheduler/visits.ts` (new) | `windowsOf`, `visitsFor`, `clearedAt`, `valuesInForce`, `walk` for the engine; replaces `rounds.ts`, which is deleted |
| `packages/core/src/scheduler/model.ts` | `SchedulerVisit`, `VisitValues`, `visitAt` and `sameVisit` fields in place of the round ones |
| `packages/core/src/scheduler/decide.ts` | reads clear times from `visitsFor`; no walk arithmetic of its own |
| `packages/core/src/scheduler/forecast.ts` | `visitForecast` and the deadline replay over visits |
| `packages/core/src/scheduler/spools.ts` | `runoutAdvice` from a swap time, not from rounds |
| `packages/api/src/routes/visits-forecast.ts` (renamed from `rounds.ts`) | `GET /api/visits/forecast`, `forecastKey`, `currentForecast` |
| `packages/api/src/routes/visit.ts` | the personal plan with `nearMisses`, the shift's values and `yours` |
| `packages/api/src/scheduler-input.ts` | `VisitValues` from settings; `presenceFor(locationId)` for the visit route |
| `packages/web/src/app/visits.ts` (renamed from `rounds.ts`) | the forecast query, used by the spool card and later by "then likely" |
| `packages/web/src/features/farm/NextVisit.tsx` | the one card: walk list, people on shift, the visit after, near misses, the note on the viewer's values |
| `packages/web/src/features/rounds/` | deleted |
| `packages/ext-telegram/src/visits.ts` (renamed from `rounds.ts`) | `VisitAnnouncer` over the `visits` message |
| `docs/superpowers/specs/*`, `docs/superpowers/plans/done/2026-10-30-m3-scheduler.md`, `docs/design/m3/README.md`, `CONTRIBUTING.md`, `docs/api/events.md` | the words and the rules |

**Files the M2b plan (`2026-11-05-m2b-files-printing.md`) also touches:** `packages/api/src/events.ts`, `packages/api/src/app.ts`, `docs/api/events.md`, `packages/sdk/openapi.json` (regenerated by both), `packages/core/src/index.ts` (exports), and the i18n catalogs under `packages/web/src/i18n/locales` (both run `pnpm i18n:extract`). Phase 2 touches none of them and may be built beside M2b Part 1; Phases 3 to 5 merge after whichever of the two lands second rebases, and the loser re-runs `pnpm api:generate` and `pnpm i18n:extract`. M2b's `printer.ts`, the dispatcher, the run tracker and `hooks.ts` are not touched here.

## Phases and estimates

Calibration: a task without UI is about 0.22 % of the weekly limit (about 10 minutes of an agent), a group of screens about 0.75 % (about 25 minutes). The review's "a week of agent sessions" was an overestimate by an order of magnitude against these numbers.

| Phase | Tasks | Estimate | Beside M2b? |
|---|---|---|---|
| 1. Words and rules | 2 | 0.45 %, 20 min | yes |
| 2. The planner and the engine | 5 (2.1 counts double) | 1.3 %, 60 min | yes |
| 3. The API and the stream | 3 | 0.65 %, 30 min | after a rebase |
| 4. The web app | 3, one mockup | 1.2 %, 45 min plus the owner's review of the mockup | after a rebase |
| 5. The bot | 1 | 0.22 %, 10 min | yes |
| 6. Hand-over | 1 | 0.22 %, 10 min | last |
| Total | 15 | about 4 %, about 3 hours | |

Order: 1 → 2.1 → 2.2 → 2.3 → 2.4 → 2.5 → 3.1 → 3.2 → 3.3 → 4.1 (mockup, owner review) → 4.2 → 4.3 → 5.1 → 6.1. Phase 5 can run beside Phase 4 once 3.1 is in.

---

## Phase 1: Words and rules

### Task 1.1: The specs say "visit"

**Files:**
- Modify: `docs/superpowers/specs/2026-10-28-scheduler-design.md` (2.3, section 4, 6.1, 6.4, 8.4, 9.1, 12.2, 16.1, the word throughout; section 10 keeps its numbers), `docs/superpowers/specs/2026-10-25-farm-manager-design.md` (2.1.8, 3.12, 4.3.4, 4.3.12, 4.8.6)
- Test: none (`pnpm lint` for the markdown, `node tools/private-terms/check.ts --staged`)

**Delegate:** sonnet. The review's section 5 and section 7.1 list every statement; this task writes them in.

- [ ] **Step 1: Scheduler spec section 4.** Replace 4.3 to 4.5 with the rules of review 5.2, numbered 4.3 to 4.7 again, in the spec's voice: a visit exists only when something is ready; it opens at the first ready time not yet taken or the window's start; it takes ready times within the tolerance inside the window and those ready by its call time; its time is the call time of spec 2.1.8, never before the last visit or the visit before plus the interval, never after the window's end; the k-th printer is cleared its place in the walk after it; a ready time after the last visit a window can hold waits for the next window; the window's end is a boundary and the near-miss warning looks there; values and people as before (SQ4, SQ4a, SQ15); the scheduler plans with an allowance of 0 and the trial of planning with it is backlog. Delete 4.12. Rewrite 4.13's first lines for "the walk of a visit". Keep 4.7 (the horizon), 4.8 (the three-people example, with the visits of ruling 10 instead of the rounds), 4.9 to 4.11.
- [ ] **Step 2: The rest of the scheduler spec.** 2.3: "A second output is the visit forecast: the planned visits of every location with the printers each one clears, in walk order". 6.1, 6.4, 9.1: "the visit that clears it", "taken by the same visit". 8.4: runout advice from the swap's visit. 12.2: the idle allowance is a visit value the planner takes, which the scheduler sets to 0. 16.1: the grouping is `planVisits`. Section 15: a line under D9, "D10. On 5 November 2026 the owner replaced rounds with planned visits (ADR 0017, the rounds review)". Every other "round" becomes "visit".
- [ ] **Step 3: Main spec.** 2.1.8: add "The visit knows when people are at the location (scheduler design section 4) and warns when a printer becomes ready shortly after the farm empties, with what staying would save; it never drops the printer or moves the time for that. The overview's card shows the plan of the people on shift and notes when the viewer's own values would call them at another time." 3.12: "**Planned visit.** A trip to the printers that the planner expects: when a person is called and which printers they find. The scheduler plans with the same visits (4.3.4)." 4.3.4: the first paragraph says the scheduler plans with the next visit's grouping, inside the stretches of presence, with the values of the people on shift; drop "The start and end of each stretch of presence anchor the first and last round" and "There are no fixed round times" becomes "There are no fixed visit times". 4.3.12: "Bots announce planned visits". 4.8.6: "The announcement of planned visits and the reminder at the should-go time describe one plan".
- [ ] **Step 4:** `pnpm lint`; commit `docs(spec): planned visits in the scheduler and main specs`.

### Task 1.2: The plan and the design notes

**Files:**
- Modify: `docs/superpowers/plans/done/2026-10-30-m3-scheduler.md` (Phase 3 heading note, Tasks 3.5, 7.3, 7.7, H13, H24, H33), `docs/design/m3/README.md` (items 3 and 5)

**Delegate:** haiku. Four amendments, each a sentence or two.

- [ ] **Step 1:** Under "## Phase 3: Rounds and the round forecast" add "*Amended on 5 November 2026.* Built as written, then replaced by `docs/superpowers/plans/done/2026-11-05-planned-visits.md`: rounds became planned visits (ADR 0017)." Task 3.5: "*Amended:* the announcer follows the `visits` message and announces planned visits." Task 7.3: `forecast(): VisitForecast`. Task 7.7: replace the 5 November amendment with "*Amended again on 5 November 2026.* The round card does not come back. The "then likely" lines go on the `NextVisit` card of the planned-visits plan, Task 4.2, which leaves a slot for them." H24: "*Superseded by ADR 0017*: the interval moves the first visit, no round is made for it." H33: "visit" for "round".
- [ ] **Step 2:** `docs/design/m3/README.md` item 3: "the scheduler's *planned visit* and a person's *visit* are both «обхід»; «раунд» is gone (ADR 0017)". Item 5: "*Superseded*: the round card was removed in #122 and replaced by the one next-visit card of the planned-visits plan."
- [ ] **Step 3:** commit `docs(plan): the M3 plan and design notes after ADR 0017`.

---

## Phase 2: The planner and the engine

### Task 2.1: `planVisits` and `nearMisses`

**Files:**
- Modify: `packages/core/src/visit.ts`, `packages/core/src/index.ts` (export the new names)
- Test: `packages/core/src/visit.test.ts` (new `describe('planVisits')` and `describe('nearMisses')`; the 60 `nextVisits` tests stay and must pass unchanged)

**Interfaces:**
- Produces:
  ```ts
  export interface Span { from: Date; to: Date }
  export type ReadyAction = 'clear' | 'spool_change' | 'check';
  export interface ReadyEntry { id: string; readyAt: Date; action: ReadyAction }
  export interface VisitValues {
    toleranceS: number; intervalS: number; idleAllowance: number; clearMinS: number; clearMaxS: number;
  }
  export interface PlanOptions extends VisitValues {
    lastVisitAt: Date | null;
    now: Date;
    onHold?: boolean;
    /** Presence windows: null when unknown (plan as if someone were always there); [] when nobody comes. */
    windows?: Span[] | null;
    /** The values in force at a time; the scalar fields are the default. */
    valuesAt?: (at: Date) => VisitValues;
  }
  export interface PlannedPrinter extends ReadyEntry {
    /** Inside a window: `readyAt`; outside: the start of the next window. */
    effectiveReadyAt: Date;
    /** Cleared, swapped or checked: `max(call time, effectiveReadyAt)` plus its place in the walk. */
    doneAt: Date;
  }
  export interface PlannedVisit {
    opensAt: Date;
    canGoAt: Date;
    shouldGoAt: Date | null;
    windowEndsAt: Date | null;
    printers: PlannedPrinter[];
  }
  export interface VisitsPlan {
    visits: PlannedVisit[];
    idleWithinAllowance: ReadyEntry[];
    /** Ready times no window ever reaches (windows given and none after them). */
    unreached: ReadyEntry[];
  }
  export function planVisits(ready: ReadyEntry[], options: PlanOptions): VisitsPlan;
  /** The ready entries of printer views, as `nextVisits` counts them: checks, plates, pauses, cooling, blocks. */
  export function readyEntriesOf(views: PrinterView[], now: Date, options: Pick<VisitOptions, 'blocks' | 'blockedPrintsCall'>): { ready: ReadyEntry[]; blocked: ReadyEntry[] };
  export interface NearMiss { id: string; readyAt: Date; leavesAt: Date; clearedAt: Date | null }
  export function nearMisses(ready: ReadyEntry[], windows: Span[], toleranceS: number): NearMiss[];
  ```
  `nextVisits(views, now, options)` keeps its signature and return type (`VisitPlan` with `next`, `after`, `idleWithinAllowance`, `blocked`) and is built on `readyEntriesOf` and `planVisits` with `windows: null`, `clearMaxS: 0`; `next` and `after` are `visits[0]` and `visits[1]` mapped back to `VisitPrinter`.

**Delegate:** strong. The grouping has to reproduce `nextVisits` to the second and add the window rules.

- [ ] **Step 1: Write the failing tests.** In `visit.test.ts`, `describe('planVisits')` with the helpers of the file (`at`, printers by ready time; tolerance 20 min, clearMinS 0 unless said):
  - `plans two visits from four ready times with the tolerance and the interval, as nextVisits does`: ready 20:00, 20:10, 21:30, 21:35, interval 90, last visit 19:00 → visits at (canGoAt) 20:10 and 21:35, shouldGoAt 20:30 and 22:00.
  - `a ready time outside every window waits for the next window's start`: windows [08:00 to 17:00 tomorrow], ready 06:20 → one visit, `opensAt` 08:00, `canGoAt` 08:00, printer `effectiveReadyAt` 08:00, `doneAt` 08:00.
  - `the window's end cuts the group (scheduler spec 4.4)`: windows [20:00 to 23:00, 08:00 to 17:00 +1], ready 22:50 and 23:15, tolerance 20 → two visits: 22:50 (one printer) and 08:00 (the other).
  - `the owner's afternoon: 16:19 and 17:01 make one visit called at 17:00:45`: windows [08:00 to 20:00], ready 16:19 and 17:01, tolerance 45, interval 30, clearMinS 15, lastVisitAt 14:15, now 16:00 → one visit, `opensAt` 16:19, `canGoAt` 17:00:45, `shouldGoAt` 17:00:45, printers in order 16:19 then 17:01.
  - `with the window ending at 17:00 the 17:01 printer goes to the next window`: same with windows [08:00 to 17:00, 08:00 to 17:00 +1] → visits at 16:19 and 08:00 +1.
  - `a ready time at the window's end is inside it` (Review Focus 1): windows [08:00 to 17:00], ready 17:00:00 → a visit at 17:00, `windowEndsAt` 17:00.
  - `now outside every window: the engine waits, the personal plan does not` (Review Focus 2): ready 02:00 (waiting), now 03:00, windows [08:00 to 17:00] → `canGoAt` 08:00; the same without windows → `canGoAt` 03:00.
  - `the interval never pushes a visit past its window` (Review Focus 3): windows [08:00 to 17:00], last visit 16:50, interval 30, ready 16:55 → `shouldGoAt` 17:00, not 17:20.
  - `a visit also takes a printer ready by its call time`: ready 10:00 and 10:35, tolerance 20, last visit 10:00, interval 60 → one visit, `shouldGoAt` 11:00, two printers.
  - `the first printer of a group is done at the call time plus the walk`: clearMaxS 90, ready 16:19 and 17:01 as above → `doneAt` 17:02:15 and 17:03:45.
  - `valuesAt gives each visit the values in force at its time`: `valuesAt` returns tolerance 20 before 14:00 and 60 after; ready 13:00, 13:30, 15:00, 15:50 → visits 13:00 (one printer) and 15:00 (two).
  - `windows null plans as without windows; an empty list reaches nothing`: ready 10:00; `windows: null` → one visit; `windows: []` → no visit, `unreached` has the printer.
  - `a clearing hold calls nobody and clears nothing in the engine's eyes`: `onHold` → every `shouldGoAt` null; `doneAt` from `canGoAt`.
  `describe('nearMisses')`: `names a printer ready within the tolerance after a window's end`: windows [08:00 to 17:00, 08:00 to 17:00 +1], ready 17:01, tolerance 45 → `[{ id, readyAt 17:01, leavesAt 17:00, clearedAt 08:00 +1 }]`; `ignores a printer ready inside a window or long after one`: 16:30 and 19:00 → `[]`; `clearedAt is null past the last window`: windows [08:00 to 17:00] only → `clearedAt` null.
- [ ] **Step 2: Run them.** `pnpm exec vitest run packages/core/src/visit.test.ts` → the new tests fail on `planVisits is not a function`; the old ones pass.
- [ ] **Step 3: Implement.** Move the body of `nextVisits` into `planVisits` over `ReadyEntry` (the `windowEnd`, `arrival`, `visitFrom` closures as they are), then add: `effectiveReadyAt` per entry (the next window's `from` when no window covers `readyAt`; entries with none go to `unreached` and are left out of the loop); the group's window (the window covering `opensAt`; `windowEndsAt` its `to`, null when `windows` is null) and the cut `effectiveReadyAt <= windowEndsAt` in `windowEnd` and in the `following` loop; the clamp `shouldGoAt = min(shouldGoAt, windowEndsAt)` and the same for `canGoAt`; `doneAt` from `walk`-style arithmetic with `clearMaxS` over the group in ready order from `max(shouldGoAt ?? canGoAt, effectiveReadyAt)`; `valuesAt(opensAt)` resolved once per group. `nextVisits` builds `ReadyEntry` from the views as it does today (`waitsForPerson`, cooling, blocks), calls `planVisits`, and maps ids back.
- [ ] **Step 4: Run the file.** All pass, the 60 old ones unchanged.
- [ ] **Step 5: Commit** `feat(core): planVisits over ready times and presence windows`.

### Task 2.2: The engine's visits

**Files:**
- Create: `packages/core/src/scheduler/visits.ts`, `visits.test.ts`
- Delete: `packages/core/src/scheduler/rounds.ts`, `rounds.test.ts`
- Modify: `packages/core/src/scheduler/model.ts`, `packages/core/src/scheduler/index.ts`, `packages/core/src/scheduler/fixtures/worked-example.ts` (`farmValues` gains `idleAllowance: 0`, `clearMinS: 0`)

**Interfaces:**
- Consumes: `planVisits`, `Span`, `ReadyEntry`, `VisitValues` from Task 2.1.
- Produces, in `model.ts`:
  ```ts
  export type { VisitValues } from '../visit.ts';   // replaces RoundValues; gains idleAllowance and clearMinS
  export interface SchedulerVisit {
    locationId: string;
    opensAt: Date;
    /** When the person is called: the visit's time; every clear time of the visit follows it. */
    at: Date;
    windowEndsAt: Date | null;
    /** The people present at `at`; empty for the staffed hours (H33). */
    userIds: string[];
    printers: Array<{ printerId: string; action: 'clear' | 'spool_change'; readyAt: Date; doneAt: Date }>;
  }
  ```
  `Round` and `RoundValues` are deleted. `spoolChangeMaxS` stays an engine value: `SchedulerInput.farmValues` and `people` are `VisitValues & { spoolChangeMaxS: number }`, named `EngineValues` in `model.ts`. `FollowUp.roundAt` and `Option.roundAt` become `visitAt`; `StartDecision.sameRound` becomes `sameVisit`; `Option.samePartInRound` becomes `samePartInVisit`.
  In `visits.ts`:
  ```ts
  export function windowsOf(presence: Presence[]): Span[];   // presenceUnion of rounds.ts, exported
  export interface VisitsInput {
    presence: Presence[]; farmValues: EngineValues; people: Record<string, Partial<EngineValues>>;
    ready: ReadyEntry[]; lastVisitAt: Date | null; now: Date; onHold?: boolean;
  }
  /** null when the location has no presence data (scheduler spec 4.1a). */
  export function visitsFor(input: VisitsInput): SchedulerVisit[] | null;
  export function clearedAt(printerId: string, visits: SchedulerVisit[] | null): { doneAt: Date; visitAt: Date } | null;
  export function valuesInForce(input: Pick<VisitsInput, 'presence' | 'farmValues' | 'people'>, at: Date): EngineValues;   // as today
  export function walk(...)   // as today, over SchedulerVisit
  ```
  `visitsFor` calls `planVisits` with `windows: windowsOf(presence)` (null when `presence` is empty), `idleAllowance: 0`, `valuesAt: (at) => valuesInForce(input, at)`, a spool change's `doneAt` from `spoolChangeMaxS` instead of `clearMaxS` in the walk; `userIds` as `present(at)` in `rounds.ts` today.

**Delegate:** strong. The rename reaches `decide.ts`, `forecast.ts`, `explain.ts`, their tests and the fixtures; the tests of `rounds.test.ts` come along renamed.

- [ ] **Step 1: Write the failing tests** in `visits.test.ts`, with the helpers of `rounds.test.ts` (`stretch`, `at`, `show`) over `visitsFor`:
  - `the three-people example of 4.8 gives visits at 10:00, 13:30 and 22:00 and none at 08:00 or 21:30` (ruling 10; `userIds` ['morning'], ['morning', 'day'], ['evening']; the 21:50 print's `doneAt` 22:00).
  - `a print ready after the last visit plus the interval is cleared at its end; one ready before waits for the interval` (H24's effect): stretch 08:00 to 18:00, last visit 09:45, interval 90, now 10:00, ready 10:30 → `doneAt` 11:15; ready 12:00 → 12:00.
  - `a separate drop-in needs no interval after a shift` (SQ15): the `a separate drop-in after a shift has its round at its start` case, with a ready time 21:50 → `at` 22:00.
  - `the staffed hours list nobody` (H33).
  - `follows the interval of the person on shift`, `takes the tolerance of the person whose interval is in force`, `takes the larger tolerance when the intervals are equal`, `uses the farm values for a person who sets none`: the four `valuesInForce` cases of `rounds.test.ts`, kept.
  - `the walk puts a spool change after a clear with its own time`: two clears and two spool changes at 08:00, 90 s and 300 s → `doneAt` 08:01:30, 08:06:30, 08:08:00, 08:13:00.
  - `pushes a print that ends after closing to the next morning` and `knows nothing after the last visit` (`clearedAt` null).
  - `a location without presence has no visits`: `presence: []` → `visitsFor` returns null; `clearedAt` null.
- [ ] **Step 2:** `pnpm exec vitest run packages/core/src/scheduler/visits.test.ts` → fails on the missing module.
- [ ] **Step 3: Implement** `visits.ts`; delete `rounds.ts` and `rounds.test.ts`; apply the renames in `model.ts` and everywhere `pnpm --filter @plastic-barrel/core typecheck` points (it will point at `decide.ts`, `forecast.ts`, `explain.ts`, `spools.ts`, `tools/scheduler-sim`; Tasks 2.3 and 2.4 fix their logic, this task only makes the names compile with `visitsFor` in place of `roundsFor` and `clearedAt` in place of `clearAt`).
- [ ] **Step 4:** `pnpm --filter @plastic-barrel/core typecheck` passes; `pnpm exec vitest run packages/core/src/scheduler` may still fail in `decide.test.ts` and `forecast.test.ts` on numbers (the next two tasks).
- [ ] **Step 5: Commit** `refactor(core): scheduler visits replace rounds`.

### Task 2.3: `decide` reads clear times from visits

**Files:**
- Modify: `packages/core/src/scheduler/decide.ts` (`roundsWith` → `visitsWith`, `run`, `walkDelayMs` deleted, `option`, `free`, `busyEnd`, the measurement's `sameVisit`, `ROUND_HORIZON_MS` → `VISIT_HORIZON_MS`), `packages/core/src/scheduler/explain.ts` ("after the last planned visit")
- Test: `packages/core/src/scheduler/decide.test.ts`, `explain.test.ts`

**Interfaces:**
- Consumes: `visitsFor`, `clearedAt` from Task 2.2.
- `visitsWith(context, locationId, extra: ReadyEntry[]): SchedulerVisit[] | null` builds `ready` from `context.finishes` (each as a `clear` at its time) plus `extra`, where the candidate's own entries use the printer's id (`clear` at `readyAt`, `spool_change` at `runoutAt`). `run` reads `clearedAt(printer.id, visits)` for both; `idleS` is `doneAt − readyAt − blocked`, so the walk delay is in it and `walkDelayMs` goes. `free` compares `visitAt`. `busyEnd` reads the `spool_change` entry's `doneAt`.

**Delegate:** strong. The cost model changes; the fixture numbers of section 10 must survive.

- [ ] **Step 1: Write the failing tests** in `decide.test.ts`:
  - `a plate that ends with the group costs less than one that opens it` (owner's Q2): the worked example with the operator present 20:00 to 23:00, Ginger ready now, Nala busy until 21:40 (+ cooling 0), two mouse plates of equal priority ending at 21:00 and 21:38 (a second fixture plate `MICE_SHORT`, 60 min) → Ginger picks the plate that ends at 21:38; the explanation's idle times are 38 min and 0.
  - The existing `Ginger's free swap (10.4)`, `Luna's idle swap saves 8 h 15 min (10.5)`, `blocked time is not idle (10.8)`, `cooling moves the clearing round` (renamed `cooling moves the clearing visit`), `two locations keep their own rounds` (renamed), the presence-change cases and `a 35-minute measurement before mouse shells keeps the 22:00 round` (renamed) keep their numbers.
- [ ] **Step 2:** run the file → the new test fails; renamed ones may fail on names only.
- [ ] **Step 3: Implement** as the interface says.
- [ ] **Step 4:** `pnpm exec vitest run packages/core/src/scheduler/decide.test.ts packages/core/src/scheduler/explain.test.ts` → pass.
- [ ] **Step 5: Commit** `feat(core): the scheduler's idle cost from planned visits`.

### Task 2.4: The forecast, the replay and runout advice

**Files:**
- Modify: `packages/core/src/scheduler/forecast.ts`, `spools.ts`, `tools/scheduler-sim/simulate.ts`
- Test: `forecast.test.ts`, `spools.test.ts`, `tools/scheduler-sim/simulate.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface ForecastPrinter { printerId: string; readyAt: Date; action: 'clear' | 'spool_change'; doneAt: Date; likelyNext: { plateId: string; orderId: string; endsAt: Date } | null }
  export interface ForecastVisit extends Omit<SchedulerVisit, 'printers'> { printers: ForecastPrinter[] }
  export interface VisitForecast { locations: Array<{ locationId: string; visits: ForecastVisit[] }>; advice: Record<string, RunoutAdvice>; computedAt: Date }
  export function visitForecast(input: SchedulerInput, decisions: Decision[], options?: { running?: RunningPrint[]; runoutIdleMaxS?: number }): VisitForecast;
  export function runoutAdvice(args: { runoutAt: Date | null; swapAt: Date | null; now: Date; maxIdleS: number; avoidRunouts: boolean }): RunoutAdvice;   // swapAt: the doneAt of the spool change's visit, null past the horizon
  ```
  `roundForecast`, `RoundForecast`, `ForecastRound` are gone. A location without presence gives `visits: []`. The replay (`forecastDeadlines`) uses `visitsFor` and `clearedAt`.

**Delegate:** sonnet. Renames plus one rule change in the advice.

- [ ] **Step 1: Write the failing tests.** `forecast.test.ts`: `groups the worked example's finishes into 22:00 and 08:00, with no visit at 20:00` (the 20:00 anchor is gone; the 22:00 visit lists the six mouse printers with `doneAt` 22:00, the 08:00 visit Pumpkin and Smokey); the four other cases renamed; `the forecast says change it now for a runout at 23:30 with the person leaving at 23:00` kept with `swapAt` 08:00. `spools.test.ts`: `runoutAdvice` cases rewritten over `swapAt` (`leave_it` when `swapAt − runoutAt <= maxIdleS`, `change_now` otherwise or on an avoid-runouts day, idle to the horizon when `swapAt` is null). `simulate.test.ts`: the simulation's "rounds" column becomes "visits"; `idles less and prints more with the idle rule and lookahead than with priority alone` and `idles less when the plan follows announced changes` must still hold, and `gives the same numbers on every run` is re-pinned to the new numbers.
- [ ] **Step 2:** run → fail on names and numbers.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** `pnpm exec vitest run packages/core/src/scheduler tools/scheduler-sim` → pass; `pnpm --filter @plastic-barrel/core typecheck`.
- [ ] **Step 5: Commit** `feat(core): the visit forecast and runout advice over planned visits`.

### Task 2.5: The review's examples as engine tests

**Files:**
- Test: `packages/core/src/scheduler/visits.test.ts`, `decide.test.ts`

**Delegate:** sonnet. The numbers are in review section 6.

- [ ] **Step 1: Write the tests** (they should pass already; a failure is a finding for Tasks 2.1 to 2.4):
  - `a night at the cattery (review 6.4)`: Tiger ready 06:20, Socks 07:50, morning shift from 08:00, tolerance 20, clearMaxS 90 → one visit at 08:00; `doneAt` 08:01:30 and 08:03:00; walk order Tiger, Socks.
  - `the presence changes of 10.7` on `decide`: "I'll stay until 23:45" → Tiger prints wand handles, cleared 23:35, idle 0; "I'm leaving at 21:00" → the post base.
  - `the owner's afternoon on the engine (review 6.3)`: a location with presence 08:00 to 20:00, Mittens busy until 16:19, Luna until 17:01, tolerance 45, interval 30, clearMinS 15, clearMaxS 90, last visit 14:15 → `visitForecast` lists one visit at 17:00:45 with Mittens done 17:02:15 and Luna 17:03:45; the same with presence to 17:00 → two visits, 16:19 and 08:00 +1.
- [ ] **Step 2:** `pnpm exec vitest run packages/core/src/scheduler` → pass; `pnpm check:changed`.
- [ ] **Step 3: Commit** `test(core): the rounds review's examples on planned visits`.

---

## Phase 3: The API and the stream

### Task 3.1: `GET /api/visits/forecast` and the `visits` message

**Files:**
- Rename: `packages/api/src/routes/rounds.ts` → `visits-forecast.ts`, `rounds.test.ts` → `visits-forecast.test.ts`
- Modify: `packages/api/src/events.ts` (message `visits`, `forecastKey`), `packages/api/src/app.ts` (`visitForecastRoutes`), `packages/api/src/scheduler-input.ts` (`valuesOf(settings): EngineValues` with `idleAllowance: settings.visitIdleAllowance`, `clearMinS: settings.clearMinS`), `docs/api/events.md`, `packages/sdk/openapi.json` and its types (`pnpm api:generate`)

**Interfaces:**
- Produces: `GET /api/visits/forecast` (`printers.view`) with `VisitForecastSchema` (`locations[].visits[]` of `{ locationId, opensAt, at, windowEndsAt, userIds, printers[] }`, `advice`, `onHold`, `computedAt`); stream message `{ type: 'visits'; forecast: ForecastOut }`; `currentForecast(inputs, farm)`, `forecastKey(forecast)` as today over the new shape.

**Delegate:** sonnet. A rename with a new schema; the three route tests come along.

- [ ] **Step 1: Write the failing tests:** `returns the visits of two locations, each from its own presence` (the two-location case of `rounds.test.ts`, asserting no visit at a stretch's start when nothing is ready), `says when a clearing hold calls nobody to the visits`, `is for people who see printers`; in `events.test.ts`: `the visits message follows a presence change`.
- [ ] **Step 2:** run → fail on the route.
- [ ] **Step 3: Implement**; `pnpm api:generate`; in `docs/api/events.md` replace the `rounds` row and paragraph with `visits` ("a `visits` message carries the whole forecast of `GET /api/visits/forecast`: for every location the planned visits, each with the people present and the printers a person finds in walk order; a location without presence data has an empty list").
- [ ] **Step 4:** `pnpm exec vitest run packages/api/src/routes/visits-forecast.test.ts packages/api/src/events.test.ts`; `pnpm api:generate --check`.
- [ ] **Step 5: Commit** `feat(api): the visit forecast replaces the rounds`.

### Task 3.2: The personal plan knows presence

**Files:**
- Modify: `packages/api/src/routes/visit.ts` (`VisitBody`, `VisitPlanSchema`, `visitPlan`, `visitPlans`, `visitPlanKey`), `packages/api/src/scheduler-input.ts` (`presenceFor`), `packages/api/src/events.ts` (`offerVisits` passes presence)
- Test: `packages/api/src/routes/visit.test.ts`, `packages/api/src/events.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // scheduler-input.ts
  presenceFor(locationId: string, now: Date): Promise<{ windows: Span[] | null; inForce: VisitValues }>;   // windows null without presence data; inForce from valuesInForce at now, the farm's otherwise
  // routes/visit.ts
  export interface VisitBody {
    ...as today,
    /** Whose values the plan uses: the people on shift, or the farm's when nobody is. */
    inForce: { toleranceMin: number; intervalMin: number; idleAllowance: number; clearMinS: number };
    /** The viewer's own can-go and should-go times when their values give other ones; null when the same. */
    yours: { canGoAt: Date; shouldGoAt: Date | null } | null;
    nearMisses: Array<{ id: string; name: string; readyAt: Date; leavesAt: Date; clearedAt: Date | null }>;
  }
  export function visitPlan(farm, clock, settings: VisitSettings, locationId, blocks, presence: { windows: Span[] | null; inForce: VisitValues }): VisitBody;
  ```
  `next` and `after` are planned with `inForce` (ruling 6); `yours` with the viewer's `settings` when `visitSettingsKey` differs and either time differs; `nearMisses` from `nearMisses(ready, windows, inForce.toleranceS)` with the ready entries `nextVisits` builds (export a `readyEntriesOf(views, now, options)` from `visit.ts` for it). `visitPlanKey` includes `yours` and `nearMisses`.

**Delegate:** strong. The plan the whole farm page shows changes meaning.

- [ ] **Step 1: Write the failing tests** in `visit.test.ts`: `plans with the values of the people on shift, and notes the caller's own times` (a person on shift with tolerance 45, a caller with 15; two printers 16:19 and 17:01 → `next.canGoAt` 17:00:45, `yours.canGoAt` 16:19), `yours is null when the caller's values give the same times`, `names a near miss with when the farm empties and when the printer would be cleared` (presence to 17:00, a printer ending 17:01 → `nearMisses[0]` with `leavesAt` 17:00, `clearedAt` next day 08:00), `a location without presence data has no near misses and the farm's values in force`; in `events.test.ts`: `two viewers get the same plan and their own notes` (Review Focus 4).
- [ ] **Step 2:** run → fail on `inForce`.
- [ ] **Step 3: Implement**; `pnpm api:generate`.
- [ ] **Step 4:** `pnpm exec vitest run packages/api/src/routes/visit.test.ts packages/api/src/events.test.ts`; `pnpm api:generate --check`.
- [ ] **Step 5: Commit** `feat(api): the next visit plans with the shift's values and warns of near misses`.

### Task 3.3: Words in the contributor docs

**Files:**
- Modify: `CONTRIBUTING.md` (the reminders and announcements paragraphs: "planned visit", `GET /api/visits/forecast`, the `visits` message), `docs/api/events.md` (the ordering paragraph: "one `visit` message per location and one `visits` message")

**Delegate:** haiku.

- [ ] **Step 1:** edit; `pnpm lint`; commit `docs: planned visits in CONTRIBUTING and the events reference`.

---

## Phase 4: The web app

### Task 4.1: The next-visit card mockup [mockup]

**Files:** `.local-data/mockups-visits/` (gitignored), decisions in `docs/design/m3/README.md` item 5 after the review.

**Delegate:** sonnet, through `better-design` (ADR 0010).

- [ ] **Step 1:** Draw the card at 1440 and 375 for four states: a visit called with two printers (16:19 and 17:01, Mittens and Luna, one person on shift), the same with the near-miss line and the note "with your settings: 16:34", a night with the visit after ("Friday 08:00: Tiger"), and no visit planned with the next scheduled presence. The walk list shows each printer's name, its action (clear, change the spool, check), its ready time, and leaves a muted slot "then likely …" for Phase 7. The "I'm going" row and the quick changes stay where they are.
- [ ] **Step 2:** The owner reviews, one question per message; write the decisions into `docs/design/m3/README.md` item 5 and commit `docs(design): the next-visit card after ADR 0017`.

### Task 4.2: The one card

**Files:**
- Modify: `packages/web/src/features/farm/NextVisit.tsx`, `packages/web/src/app/api.ts` (the `VisitPlan` type picks up `inForce`, `yours`, `nearMisses`), i18n catalogs
- Test: `packages/web/src/features/farm/FarmOverview.test.tsx` (the next-visit cases)

**Interfaces:**
- Consumes: `VisitBody` of Task 3.2; `GET /api/presence` for the names of the people on shift (as `usePeople` in the deleted `NextRound.tsx` did).

**Delegate:** sonnet, after the mockup. A screen group.

- [ ] **Step 1: Write the failing tests:** `lists the printers of the visit in the order they become ready, with what each needs`, `names the people on shift at the visit`, `shows the visit after`, `warns of a near miss with what staying saves` ("Luna is ready at 17:01, a minute after the farm empties; staying until 17:05 saves 15 h": the saving is `clearedAt − readyAt`, the stay time `readyAt + clearMinS` rounded up to the minute), `notes the viewer's own times when they differ`, `shows the next scheduled presence when no visit is planned` (Review Focus 5; from `GET /api/presence`), `keeps a slot for the likely next plate` (an empty, hidden element with a test id, so Phase 7 fills it).
- [ ] **Step 2:** run → fail.
- [ ] **Step 3: Implement**, with the mockup's decisions; "The round after" becomes "The visit after"; `pnpm i18n:extract`, translate the new strings to Ukrainian («обхід»), never «раунд».
- [ ] **Step 4:** `pnpm exec vitest run packages/web/src/features/farm`; `pnpm i18n:check`; the design review of ADR 0010 on the rendered card at both widths.
- [ ] **Step 5: Commit** `feat(web): the next-visit card shows the walk, the near misses and the shift's plan`.

### Task 4.3: The round card goes

**Files:**
- Delete: `packages/web/src/features/rounds/NextRound.tsx`, `NextRound.test.tsx`
- Rename: `packages/web/src/app/rounds.ts` → `visits.ts` (`VISIT_FORECAST_KEY`, `visitForecastQuery`, `VisitForecast`, `RunoutAdvice`)
- Modify: `packages/web/src/app/events.ts` (message `visits`), `events.test.tsx`, `packages/web/src/features/printer/SpoolCard.tsx` (the advice from `visitForecastQuery`), `FarmOverview.tsx` and its test (drop `shows the next visit and no next round, even when the forecast has one`), `packages/web/src/features/schedule/QuickChange.tsx` and `PeopleSchedulesPage.tsx` (the strings that say "rounds"), i18n catalogs (every «раунд» line, including "У цій локації немає раундів" → «обходів», and the time-zone hints)

**Delegate:** sonnet.

- [ ] **Step 1: Write the failing tests:** in `events.test.tsx` `a visits message replaces the forecast`; in `SpoolCard.test.tsx` (or the printer page test that covers it) `shows the runout advice of the visit forecast`.
- [ ] **Step 2:** run → fail on the message type.
- [ ] **Step 3: Implement**; `grep -rn "раунд" packages/web/src` returns nothing; `pnpm i18n:extract`; `pnpm i18n:check`.
- [ ] **Step 4:** `pnpm exec vitest run packages/web`; `pnpm --filter @plastic-barrel/web typecheck`.
- [ ] **Step 5: Commit** `refactor(web): the visit forecast replaces the rounds`.

---

## Phase 5: The bot

### Task 5.1: Announcements of planned visits

**Files:**
- Rename: `packages/ext-telegram/src/rounds.ts` → `visits.ts` (`VisitAnnouncer`), `rounds.test.ts` → `visits.test.ts`
- Modify: `packages/ext-telegram/src/messages.ts` (`VisitParts`, `visitText`: "Visit at 14:30 at Farm: Luna, Mittens (5 printers), change the spool on Tiger" / «Обхід о 14:30 …»; `visitOffText`), `events-client.ts` (`VisitForecast`, `onVisits`), `main.ts`

**Interfaces:**
- Consumes: the `visits` message of Task 3.1. The announcer picks, per location, the first visit whose `at` is not before `computedAt`, with printers (the forecast lists none without); recipients as today (`userIds` for private chats, every group chat).

**Delegate:** sonnet. A rename with the ten existing cases.

- [ ] **Step 1: Write the failing tests:** the ten cases of `rounds.test.ts` renamed (`a visit is announced once`, `a drifted visit edits the message`, `a clearing hold calls the visit off…`, `a visit of nobody goes to the group chats only`, `a visit that has passed is forgotten…`, `lists a few printers and counts the rest`, `writes Ukrainian in a chat whose user reads it` asserting «Обхід о», `sends a new message when the old one cannot be edited`, `collects forecasts…`, `names the location only when the farm has several`).
- [ ] **Step 2:** run → fail on the module.
- [ ] **Step 3: Implement**; `grep -rn "раунд\|Round\|round" packages/ext-telegram/src` returns only the reminders' unrelated words, if any.
- [ ] **Step 4:** `pnpm exec vitest run packages/ext-telegram`; typecheck.
- [ ] **Step 5: Commit** `feat(ext-telegram): announce planned visits`.

---

## Phase 6: Hand-over

### Task 6.1: The full check and the ADR

**Files:** `docs/adr/0017-planned-visits-replace-rounds.md` (status), `docs/adr/README.md`

- [ ] **Step 1:** `grep -rn -i "round" packages docs/superpowers/specs/2026-10-28-scheduler-design.md docs/superpowers/specs/2026-10-25-farm-manager-design.md CONTRIBUTING.md --include=*.ts --include=*.tsx --include=*.md -l` lists only the review, the ADR, the M3 plan's history and the draft spec.
- [ ] **Step 2:** `pnpm check` passes.
- [ ] **Step 3:** Only when the owner says so: set ADR 0017 to `Status: Accepted` and commit `docs(adr): 0017 accepted`.
- [ ] **Step 4:** Hand the branch over as `CONTRIBUTING.md` says; the pull request description ends with the AI line.
