# Print history on the time bars: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan
> task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the strip of the **Print schedule** page goes back to the location's first print and shows how each print
ended, what happened during it and what kept the printer idle after it.

**Architecture:** two new kinds of printer log entry record what nothing keeps today: the time a printer waited for
a check and the time it was off the network. A read-only endpoint gives the past of a location by range. The web
loads it in pieces of one week and draws it on the same strip as the forecast, which keeps its endpoint.

**Tech stack:** Kysely and PostgreSQL, Fastify with TypeBox, React Query, React Aria, Tailwind, Lingui.

**Spec:** `docs/superpowers/specs/2026-12-05-print-history-on-time-bars-design.md`

## Global constraints

- The past is read only: no drag, no **Raise priority**, no **Lower priority**.
- `GET /api/locations/{id}/time-bars` does not change.
- Both new log conditions start with the release. No backfill.
- The bars show printers at the location now; archived printers are left out.
- Colours: complete `rule`, cancelled `muted`, error `err`, waiting for a check `check`, offline `off`.
- The legend lists only what is on the visible stretch.
- Domain code takes its time from a `Clock`. No raw colours in the web app. Every string in English and Ukrainian.

## What the builder decided

| Left open by the spec | Decision | Why |
|---|---|---|
| Size of a piece | 7 days, counted from the epoch in UTC | a piece keeps its borders whatever today is, so it can be cached; a month needs five or six |
| Loading ahead | the pieces under the screen and one screen on each side | one press of ← lands on loaded bars |
| Caching | a settled piece is kept until the page closes; any other refreshes every minute with the forecast | nothing in a settled piece changes |
| Things that cross a border | a piece returns everything that overlaps it; the web keeps one copy by id | a print over a border is whole in both pieces |
| Threshold of `offline` | `linkLossIdleS` (a minute unless changed) | it is already the longest loss the farm lets pass without a check; `offlineNotifyMin` may be 0, which would record every blink |
| Restarts nobody sent from the manager | logged as `klipper_restarted` when Klipper comes back to `ready` on a printer the farm did not lose sight of | the farm already sees that change in every snapshot |
| Long lists in the popover | the first three of each kind, then "and 2 more" | a print with 20 pauses still fits a phone |
| Zooming out | stops at a month, as now | a year on one screen would load every piece |

## Review focus

1. A printer that waits for a check while the manager restarts: one stretch, with its first start.
2. A plate left on the bed since Friday: its dotted line reaches now on Monday, although its print is in another
   piece.
3. A print that ends while the page is open: it takes its colour within a minute and is not drawn twice.
4. A location that never printed: the strip starts today and ← is disabled.
5. A strip that grows to the left when the history arrives: now stays where it was on the screen.

---

## PR A: what the printer log records

Branch `feat/printer-log-stretches`, based on `main`.

### Task 1: stretches in the printer log

**Files:** `packages/db/src/printer-log.ts`, `packages/db/src/migrations/0160-printer-log-stretches.ts` (the next
free number when the pull request opens), `packages/core/src/health.ts`; test `packages/db/src/printer-log.test.ts`.

**Produces:**

```ts
// core/health.ts
/** What lasts on a printer without being a warning; written when it begins, closed when it ends. */
export type PrinterLogStretch = 'needs_check' | 'offline';
// PrinterLogEvent also gets PrinterLogStretch and 'klipper_restarted'.

// db/printer-log.ts
setStretch(printerId: string, condition: PrinterLogStretch, open: { subject: string | null } | null, at: Date): Promise<void>
```

`setStretch` closes the open row of the condition unless it already has that subject, and opens one when `open` is
given. The migration describes the new conditions and adds a partial index on `(printer_id, cleared_at)` for
`paused`, `needs_check` and `offline`.

- [x] Failing tests: opens once however often it is asked; another reason closes the row and opens a new one at the
  same moment; `null` closes; `open()` (the warnings) does not return a stretch.
- [x] Implement, run the file, `pnpm docs:schema`, commit.

### Task 2: the farm writes them

**Files:** `packages/core/src/farm.ts` (`FarmStore.setLogStretch`), `packages/api/src/store.ts`; test
`packages/core/src/farm-log-stretches.test.ts`.

- [x] Failing tests: a failed print opens `needs_check` with `print_failed` and confirming closes it; a check latched
  before a restart of the manager is asked for again with the same reason (the store keeps the first row); a loss of
  30 s writes nothing; one of 5 min writes `offline` from the moment of the loss to the return; Klipper going from
  `ready` through `startup` to `ready` writes `klipper_restarted`; the same after a lost connection writes nothing.
- [x] Implement as one step after each publish that compares with what was written last, and in the periodic
  `notifyOffline`.

### Task 3: the log in words

**Files:** `packages/api/src/schemas.ts`, `packages/sdk` (generated), `packages/web/src/features/printer/warningText.ts`,
`HealthPanel.tsx`, `docs/user/{en,uk}` if a page lists the log's entries.

- [x] Failing web test: the log says "Waited for a check: a print failed", "Off the network" and "Klipper restarted".
- [x] Implement, `pnpm api:generate`, messages, commit, open the pull request.

## PR B: the endpoint

Branch `feat/location-history-api`, based on PR A.

### Task 4: `GET /api/locations/{id}/history?from&to`

**Files:** `packages/api/src/location-history.ts`, `packages/api/src/routes/queues.ts`, `packages/db/src/print-runs.ts`,
`packages/db/src/printer-log.ts`, `packages/db/src/farm-actions.ts`; tests beside them.

**Produces:**

```ts
interface LocationHistory {
  from: Date; to: Date;
  /** When the first print of the printers here began; null when none printed. */
  oldestAt: Date | null;
  /** Nothing in the range will change any more. */
  settled: boolean;
  runs: Array<{
    printerId: string; runId: string; plateName: string; rowId: string | null;
    startedAt: Date; endedAt: Date;
    outcome: 'complete' | 'cancelled' | 'error'; reason: string | null; cancelledBy: string | null;
    slicedS: number | null;
    pauses: RunPause[];
    spoolChanges: Array<{ at: Date; slot: number; from: SpoolRef | null; to: SpoolRef }>;
    /** Null while the plate waits, and for a plate nobody was seen to clear (then `waiting` is false). */
    clearedAt: Date | null; clearedBy: string | null; waiting: boolean;
    parts: { good: number; total: number } | null;
  }>;
  checks: Array<{ printerId: string; from: Date; to: Date | null; reason: string | null; by: string | null }>;
  offline: Array<{ printerId: string; from: Date; to: Date | null }>;
  restarts: Array<{ printerId: string; at: Date; by: string | null }>;
  presence: Array<{ from: Date; to: Date }>;
}
interface SpoolRef { spoolId: string | null; filamentId: string | null; manual: ManualFilament | null }
```

Permission `queues.view`, as the time bars. 404 `location_not_found`; 400 when `to` is not after `from` or the
range is longer than 31 days. Only ended runs: the print going on stays with the time bars.

- [x] Failing tests (pure, with fakes): each field above; a run over the border is in both ranges; a plate that still
  waits is in every range up to now; a `klipper_restarted` within two minutes of a person's restart is one restart
  with that person's name; `settled` is false while a plate waits, a stretch is open or the range reaches today; the
  parts of a run with no yields are null.
- [x] Failing database tests for the queries.
- [x] Implement, `pnpm api:generate`, commit, open the pull request.

## PR C: the strip goes back

Branch `feat/time-bars-history`, based on PR B. It holds the commit of
[#117](https://github.com/Obramko/plastic-barrel/pull/117), which changes the same lines of the bars; a rebase
drops it once that is merged.

### Task 5: pieces and the merged past

**Files:** `packages/web/src/features/queues/bars/history.ts` and `history.test.ts`.

**Produces:** `PIECE_MS`, `piecesFor(from: number, to: number, first: number, now: number): number[]`,
`historyQuery(api, locationId, piece)`, `mergePieces(pieces: LocationHistory[]): Past`,
`useHistory(locationId, from, to): { past: Past; oldestAt: Date | null; ready: boolean }`.

- [x] Failing tests for the pieces under a range, the bounds and one copy of a run in two pieces.

### Task 6: the strip and its marks

**Files:** `TimeBars.tsx`, new `PastBand.tsx` (plates, waits, stretches, restarts of one printer) and `Legend.tsx`
(moved out of `TimeBars.tsx`); tests in `TimeBars.test.tsx`.

- [x] Failing tests: ← is enabled when the location printed before today and disabled when it did not; a failed, a
  cancelled and a finished plate have names that say so and their colours; the marks for a spool change, rejects, a
  check, an offline stretch and a restart have their one line; the legend names only what is on screen; a run that is
  in the bars and in the history is drawn once.
- [x] Implement: the strip starts at midnight of the first print's day; ticks, days, presence and past are drawn for
  the screen and one screen each side.
- [x] Render at 1728, 1440, 390 and 375, the Review section of the style guide, user docs, commit, pull request.

## PR D: the popover of a past plate

Branch `feat/past-plate-popover`, based on PR C.

### Task 7: popover and **Open the print**

**Files:** `packages/web/src/features/queues/bars/PastSheet.tsx`, `TimeBars.tsx`, `RunHistory.tsx`, the search of
`/printers/$printerId` (`run`), `docs/user`, the `print-schedule` shot.

- [x] Failing tests: each line of the spec's example, in its order; no line for what did not happen; more than three
  pauses end with "and 2 more"; **Open the print** leads to the History tab with `run`; that tab marks the run and
  shows it when it is older than the ten newest.
- [x] Implement, render at the four widths, docs and the shot, commit, pull request.
