# Scheduler rethink stage 6: time bars, implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Queues page of a location shows the player's forecast as time bars, one band per printer, over
the whole forecast, and dragging a plate moves its row in front of another row of the same queue.

**Architecture:** The server plays the player forward for one location (the same `playForward` the queue ends
use) and returns the planned starts with what a screen needs around them: the printers, today's runs, the
presence windows, the print blocks and the queues with their rows. The web draws one strip from today 00:00
to the end of the forecast, scales it by a zoom the Day, Week and Month buttons preset, and moves rows through
the existing `PUT /api/queue-rows/{id}/place`.

**Tech Stack:** TypeScript, Fastify with TypeBox, Kysely, React with React Aria Components, Tailwind v4,
TanStack Query, Lingui, Vitest.

**Spec:** `docs/superpowers/specs/2026-11-23-scheduler-rethink-design.md` (sections 7, 11.2, 14.2, 17), ADR
0021, the owner's screen decisions in `docs/design/time-bars/README.md`.

## Global Constraints

- The list is the truth; the bars only show the forecast. A drag changes nothing but the order of rows.
- A drop puts the dragged row in front of the target's row as a group of its own (`{ newAt: target.group }`),
  never into the target's group. A drop on a plate of another queue is refused.
- Domain code reads no system time: a `Clock` (`@plastic-barrel/core`).
- Every message has `uk`, formal «ви»; `pnpm i18n:extract`, `pnpm i18n:check`.
- No `docs/user/` changes and no screenshots in this stage.
- Tokens only (`pnpm colours:check`); targets 44 px at 390 and 375; no sideways page scroll.
- Examples and fixtures: cats and cat toys.

## Decisions the owner made (24 November)

1. One switch on the Queues page: List · Day · Week · Month.
2. One strip over the whole forecast. ←, Today, → and the visible range above the bars in one row (the range
   wraps); the arrows step by the switch's unit, by the visible width when the zoom sits between presets; ←
   and Today are disabled at the strip's start but keep their place. Zoom − + on the right under the bars,
   the hint left of them in the same row: "Zoom: Ctrl + mouse wheel" on a computer, "Zoom: pinch" on a phone.
3. Forecast dashed, printing a solid `busy` border that fills as the print goes, printed grey.
4. A drop puts the row in front of the target's row.
5. Only within the dragged plate's queue; other queues' plates dim while dragging.
6. On a phone a tap opens a sheet with the plate, Earlier and Later (one place in the queue) and Open the
   row; on a computer a click opens the same as a popover, and dragging stays.

## Calls made without the owner

- Printers in manual keep a band with their forecast, as the queue ends count them (stage 5); out-of-service
  printers get an empty band with a word.
- The forecast honours print blocks through `printer.fits`; the bars draw blocks hatched on the band. The
  forecast's other gaps (blocks after its first step hold no printer; no bed measurement) do not show on the
  bars: no measurement runner exists, and a plate never overlaps a block.
- After a move a status line says what moved, with Undo (not a toast: the app has no toast yet).
- The view is remembered per device, as the calendar remembers its own.

## Review Focus

1. A location with no printers, or no presence known: the bars say so, the forecast plays as if someone
   were always there (as the queue ends do).
2. A plate dropped on itself or on a plate of its own row: nothing moves, no request.
3. A row that shares its group with others is dragged: it leaves the group and goes in front as its own.
4. Undo after the queue changed underneath (another person moved rows): Undo uses the rows as they stand now.
5. A 40-character printer name and long Ukrainian plate names at 375 px: the names column wraps, nothing
   scrolls the page sideways.

---

### Task 1: The forecast's clear time and its speed (done)

**Files:** `packages/core/src/player/forecast.ts`, `player.ts`, `choose.ts`, `explain.ts`,
`tools/player-bench/bench.ts`.

**Produces:** `PlannedStart.clearedAt: Date | null`.

- [x] Test `each start says when a visit clears its plate: a night plate at the next morning`.
- [x] The common end tries each window once and keeps each candidate's clear time; one formatter per zone.
  The old and new code decided the same on 3000 generated farms and forecast the same on 300.
- [x] The bench times a day, a week and a month on queues that last a month.

### Task 2: Runs of a day from the database

**Files:** Modify `packages/db/src/print-runs.ts`; test `packages/db/src/print-runs.test.ts`.

**Produces:** `PrintRunRepository.since(printerIds: readonly string[], from: Date): Promise<PrintRun[]>`:
runs of these printers that ended at or after `from` or have not ended, oldest first.

- [ ] Test `since: runs of the printers that ended after the moment or still print, oldest first`: Whiskers
  has a run ended yesterday, one ended this morning and one printing; Mittens one this morning; asked for
  Whiskers since 00:00 today, the result is the morning run and the printing one.
- [ ] Implement with one query; "ended" is the latest of `reachedAt` for `complete`, `failed`, `cancelled`.
- [ ] Commit `feat(db): read the runs of printers since a moment`.

### Task 3: The time bars of a location from the server

**Files:** Modify `packages/api/src/player-forecast.ts`, `queue-outlook.ts`, `routes/queues.ts`, `app.ts`;
create `packages/api/src/time-bars.ts`; tests `packages/api/src/time-bars.test.ts`,
`packages/api/src/routes/queues.test.ts`; regenerate `packages/sdk`.

**Consumes:** `playForward`, `PlannedStart.clearedAt`, `PrintRunRepository.since`.

**Produces:** `GET /api/locations/{id}/time-bars` (permission `queues.view`), response:

```ts
{
  now: string; from: string; until: string; zone: string;
  printers: Array<{ id: string; name: string; mode: 'auto' | 'manual' | 'out_of_service' }>;
  starts: Array<{ printerId: string; queueId: string; rowId: string; plateId: string; plateName: string;
                  printAt: string; endsAt: string; readyAt: string; clearedAt: string | null }>;
  runs: Array<{ printerId: string; runId: string; plateName: string; rowId: string | null;
                startedAt: string; endsAt: string | null; endedAt: string | null; settledAt: string | null }>;
  presence: Array<{ from: string; to: string }>;
  blocks: Array<{ printerId: string; from: string; to: string | null }>;
  queues: Queue[];   // the location's and its printers' own, QueueSchema
}
```

`from` is today 00:00 in the location's zone, `until` is `from` + 31 days.

- [ ] Test (pure, `time-bars.test.ts`) `locationPlay plays only the location's printers until the given end and
  keeps each start's clear time`, on the core fixtures' cat farm.
- [ ] Extract `locationPlay(snapshot, locationId, { queues?, until }): { starts, queueEnds }` from
  `queueEnds`; `queueEnds` calls it with 28 days. Existing queue-end tests pass unchanged.
- [ ] Route test `GET /api/locations/{id}/time-bars answers the forecast with printers, runs, presence and
  queues`; `404 location_not_found`; `403` without `queues.view`.
- [ ] Implement `QueueOutlook.timeBars(locationId)`; run end for a printing run is the farm view's `endsAt`.
- [ ] `pnpm api:generate`; commit `feat(api): the time bars of a location`.

### Task 4: Moves and scale as pure functions in the web

**Files:** Create `packages/web/src/features/queues/bars/moves.ts`, `scale.ts`, tests beside them.

**Produces:**

```ts
// moves.ts
type Move = { rowId: string; place: { group: GroupChoice; index?: number } };
function dropMove(queues: Queue[], draggedRowId: string, targetRowId: string): Move | { refused: 'other_queue' } | null;
function earlierMove(queues: Queue[], rowId: string): Move | null;
function laterMove(queues: Queue[], rowId: string): Move | null;
function undoMove(before: Queue[], rowId: string): (after: Queue[]) => Move | null;
// scale.ts
type Preset = 'day' | 'week' | 'month';
const PRESET_HOURS: Record<Preset, number> = { day: 24, week: 168, month: 720 };
const MIN_REM_PER_HOUR: Record<Preset, number> = { day: 2.5, week: 0.5, month: 0.125 };
function hourWidthPx(visibleHours: number, chartPx: number, remPx: number, preset: Preset | null): number;
function zoomed(visibleHours: number, factor: number): number;   // clamped to [3, 744]
function presetOf(visibleHours: number): Preset | null;
function step(preset: Preset | null, visibleHours: number): number;   // hours an arrow moves
```

- [ ] Tests for `dropMove`, Night queue of Scratching post base (group 1) and Wand handle (group 2):
  `drops Wand handle on Scratching post base: Wand handle goes in front, newAt 1`; `a row in a group of
  three leaves it and goes in front of the target`; `a drop on a plate of Day is refused`; `a drop on its own
  row moves nothing`.
- [ ] Tests for `earlierMove`/`laterMove`: `the first row has no earlier`, `the last has no later`,
  `later puts it behind the next group (newAt next + 1)`.
- [ ] Test `undo after another row moved puts it back in front of the row that followed it`.
- [ ] Tests for scale: `on a phone a day keeps an hour at 2.5 rem`, `zoom stops at 3 h and at the whole
  strip`, `between presets the arrows step by the visible width`.
- [ ] Implement; commit `feat(web): moves and scale of the time bars`.

### Task 5: The bars on the Queues page

**Files:** Create `packages/web/src/features/queues/bars/TimeBars.tsx`, `Band.tsx`, `PlateSheet.tsx`,
`viewMemory.ts`, `queries.ts`; modify `QueuesView.tsx`; test `packages/web/src/features/queues/bars/TimeBars.test.tsx`;
catalogs in `packages/web/src/i18n/locales`.

**Consumes:** the route of Task 3, the functions of Task 4.

- [ ] Tests with the cat farm (printers Whiskers, Mittens, Tom, Luna): `the switch shows the bars for Week and
  the list for List, and remembers the choice`; `a plate shows its name, queue and times in its sheet`;
  `Earlier in the sheet moves Wand handle in front of Scratching post base`; `dragging Wand handles x24 onto
  Mittens's Scratching post base moves the row in front of it`; `a drag onto a Day plate is refused and moves
  nothing`; `Undo puts it back`; `← and Today are disabled at the strip's start`.
- [ ] Implement: one scroll box (`overflow-x-auto`, names sticky), the strip's width from `scale.ts`;
  Ctrl + wheel and pinch zoom around the pointer; dragging the background scrolls; pointer drag of a plate
  on a computer, a tap or click opens `PlateSheet` (`Modal` on a phone, a popover on a computer).
- [ ] `pnpm i18n:extract`, Ukrainian for every message, `pnpm i18n:check`; `pnpm size:web`.
- [ ] Render at 1728, 1440, 390, 375 in both languages; run the style guide's Review; fix what fails.
- [ ] Commit `feat(web): time bars on the Queues page`.

### Task 6: Hand-over

- [ ] Run every test file that touches queues, rows, the player, the forecast, the queue screen and the kiosk
  routes, with Node 24; `pnpm typecheck` at the root; `pnpm docs:user --check`.
- [ ] Bench numbers into the PR; the note for the docs pass in the shared notes folder.
- [ ] PR from the owner's personal account, "This pull request was generated by an AI agent and I have not
  reviewed it." as the last line.

## As built

- Task 3 has no separate unit test for `locationPlay`: the route tests play it end to end, and the queue
  end tests of stage 5 cover the shared code.
- The player's snapshot reads presence only 48 hours ahead, so a forecast played further stopped: no visit
  cleared a plate after the second day. The time bars and the queue ends of stage 5 (28 days, which showed
  only the plates of two days) now read the location's presence over the whole span they play
  (`presenceWindows` in `api/src/presence.ts`, `locationPlay(..., { presence })`). Fixed in
  `fix(api): play the forecast on a month of presence, not two days`.
- While dragging, the sentence stands as a status line under the bars rather than a card at the pointer,
  and the held plate follows the pointer. A plate held near an edge of the strip scrolls it, so a row can
  reach a plate off screen.
- A switch from one preset to another keeps now where it is on the screen while it is on it, else the
  middle of the screen.
- After a move, Undo stands in a status line above the bars (the app has no toast yet).
- The time bars draw at most 31 days of plates. Every plate is an element; at 100 printers and a full month
  that is some thousands of elements in a strip that scrolls. Virtualising the strip is left for when a farm
  that large appears.
- Questions settled with the owner after the build (`docs/design/time-bars/README.md`, sections 6 and 7):
  the sheet's Earlier and Later became Raise priority and Lower priority, and each queue got a colour of its
  own. The colour is a column `queues.colour` (migration 0128): a palette name `series-1` to `series-8`, or
  `#rrggbb`. The palette gained yellow and slate; the queue dialog shows the swatches and "Other colour",
  which shares the shade area, hue slider and colour code with `ColourChooser` (`AnyColour`). The Manual
  queue keeps its colour, since it has no dialog.
