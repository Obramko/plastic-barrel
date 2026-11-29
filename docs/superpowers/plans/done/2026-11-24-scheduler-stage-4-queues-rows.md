# Scheduler rethink, stage 4: queues and rows Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan
> task-by-task (native: the session that wrote it builds it). Steps use checkbox (`- [ ]`) syntax.

**Goal:** Queues on locations and printers with conditions, rows of plate variants with targets in parts and
colour rules, the screens that lay them out, runs credited to rows, and order progress counted from the
frozen count plus the runs of the order's rows.

**Architecture:** New tables replace the M2c `queues` and `queue_printers`. Row counts (made, printing, left)
are read from runs that carry a `row_id`, never kept as a counter. Order progress adds the parts made by
runs whose allocation lines carry the order to `order_made_parts`. A pure core module walks a printer's
queues for the start window's "Next from the queues" (the first fitting row, spec 17, stage 4) and
counts each queue's rough end; the player of stage 5 replaces both. The web gets the queue pages, a
printer's Queues tab, the row editor, the conditions dialog, "Put into queue", the Print tab's plate
actions with their confirmation, the order page's columns and the next row with its credit tick.

**Tech Stack:** TypeScript, Node 24, Kysely on PostgreSQL, Fastify with TypeBox, React with React Aria
Components, TanStack Query, Lingui, vitest.

**Spec:** `docs/superpowers/specs/2026-11-23-scheduler-rethink-design.md` (sections 3 to 6, 8, 9, 10, 14, 16,
17; the owner's decisions of 24 November are marked there). ADR 0021. Approved screens:
`docs/design/queues/README.md` and its frames.

## Global Constraints

- Domain code never reads the system time; it takes a `Clock` or a `now` (AGENTS.md).
- Every new table and column gets a description (`describeTable`, `comment on column`); run `pnpm docs:schema`.
- One migration, `0126-queues-and-rows.ts`, renumbered to the next free number on `origin/main` at PR time.
- A new location gets Manual, Day ("ends while someone is here"), Night ("ends without people" and "spool
  lasts until people come") and The rest (no conditions), in that order. A new printer gets only Manual.
- Manual is always first, has no conditions, and cannot be deleted, renamed or moved.
- A printer walks: its own Manual, its location's Manual, its other queues, its location's other queues;
  with "only its own queues" ticked, the location's are skipped.
- Counts come from runs: made = yield less rejects of complete runs of the row; printing = yield of runs of
  the row that started and have not ended; left = target less made less printing, never below 0.
- A run records its row and, through its allocation lines, the row's order at the moment it starts.
- A paused order's rows are skipped; cancelling an order removes its rows.
- `queues.manage`: location queues (create, rename, conditions, reorder, delete). `queues.rows` (new):
  rows, "Put into queue", the plate actions, for admins and operators. A printer's own queues and its
  "only its own queues" tick: `prints.start` on that printer. `queues.view` reads.
- UI texts in English and Ukrainian; Ukrainian uses «ви», «плита», «черга», «рядок». No Russian.
- Examples, fixtures and tests use cats and cat toys.
- No `docs/user/` changes and no screenshots in this stage; `pnpm docs:user --check` stays green.

## Review Focus

1. A row whose variants span two profiles: a Kitten 180 printer must take only its own profile's variant,
   and the counts of both variants add into one row. Test in Task 3 and Task 6.
2. A run of a row that later gets rejects changed in its history: the row's made and the order's progress
   move with it, and an order completed by a run's settle turns done. Tests in Task 5.
3. A row removed while a run of it still prints: the run keeps its order credit, the row is gone, nothing
   breaks when the run settles. Test in Task 5.
4. Deleting a location or a printer with queues and rows: its queues and rows go with it; runs keep their
   order lines. Test in Task 2.
5. Two people reordering or regrouping the same queue at once: the groups stay numbered 1 to n without gaps.
   Test in Task 2 (`regroup` under a row lock).

---

## Part A: data, core and API

### Task 1: Migration 0126, queues and rows

**Files:**
- Create: `packages/db/src/migrations/0126-queues-and-rows.ts`, test
  `packages/db/src/migrations/queues-and-rows.test.ts`
- Modify: `packages/db/src/migrations.ts` (register), `packages/db/src/database.ts` (table types),
  `docs/schema.md` (regenerated)

**Interfaces:**
- Produces tables:
  - `queues` (rebuilt): `id`, `location_id` null fk locations cascade, `printer_id` null fk printers cascade,
    check exactly one of the two, `preset` text null check in ('manual','day','night','rest'), `name`
    text null (null shows the preset's name in the reader's language; renaming stores a name; a queue
    without a preset needs a name), `position` int (0 for Manual, 1..n for the rest, per owner), `ends`
    text check in ('any','here','away'), `spool_lasts` boolean, `created_at`. Unique partial index: one
    `manual` preset per location and per printer.
  - `queue_rows`: `id`, `queue_id` fk cascade, `order_id` null fk orders cascade, `group_no` int ≥ 1,
    `position` int (within the group), `created_at`.
  - `queue_row_variants`: `row_id` fk cascade, `position` int, `plate_id` fk plates restrict; pk
    (row_id, position); unique (row_id, plate_id).
  - `queue_row_targets`: `row_id` fk cascade, `part_id` fk parts restrict, `count` int > 0; pk (row_id,
    part_id).
  - `queue_row_colour_rules`: the columns of `order_colour_rules` with `row_id` for `order_id`.
  - `print_runs.row_id` null fk queue_rows on delete set null.
  - `printers.own_queues_only` boolean not null default false.
- Data: drops `queue_printers` and the old `queues` (their rows are the M2c "Main" queue and its
  printers, spec 16.3); creates for every location Manual, Day, Night and The rest, and for every printer
  (archived ones too) Manual, all with their preset and no name. Grants `queues.rows` to roles and tokens that
  hold `orders.manage` or `queues.manage`.
- `down`: drops the new tables and columns and rebuilds the M2c `queues` with "Main" and every printer.

- [ ] **Step 1:** Write `queues-and-rows.test.ts` (pattern of `remove-stock.test.ts`): a database with two
  locations ("Cat room", "Garage"), three printers (Whiskers, Mittens, an archived Tom) and the old "Main"
  queue; after `up`, each location has exactly the queues `Manual (manual, ends any)`, `Day (here)`,
  `Night (away, spool_lasts)`, `The rest (any)` at positions 0..3, each printer one Manual; every one of them has a preset and a null name; `queue_printers`
  is gone; an operator role that held `orders.manage` now holds `queues.rows`; `down` then `up` again works.
- [ ] **Step 2:** Run `pnpm exec vitest run packages/db/src/migrations/queues-and-rows.test.ts`; it fails
  (no migration).
- [ ] **Step 3:** Write the migration with `describeTable` for every new table and `comment on column` for
  `print_runs.row_id` and `printers.own_queues_only`; register it; add the table types.
- [ ] **Step 4:** Run the test and `pnpm docs:schema`; both pass.
- [ ] **Step 5:** Commit `feat(db): queues on locations and printers, rows with variants and targets`.

### Task 2: Queue repository

**Files:**
- Rewrite: `packages/db/src/queues.ts`, `packages/db/src/queues.test.ts`
- Rewrite: `packages/core/src/queues.ts` (types only)
- Modify: `packages/db/src/locations.ts` (create adds the four queues), `packages/db/src/printers.ts`
  (`#insert` adds Manual instead of `queue_printers`; drop `queueIds` from the input)

**Interfaces (core `queues.ts`):**

```ts
export type QueueEnds = 'any' | 'here' | 'away';
export interface QueueOwner { kind: 'location' | 'printer'; id: string }
export interface QueueRowVariant { plateId: string }
export interface QueueRow {
  id: string; queueId: string; orderId: string | null; group: number; position: number;
  variants: QueueRowVariant[]; targets: Record<string, number>; rules: ColourRule[byPart] }
export type QueuePreset = 'manual' | 'day' | 'night' | 'rest';
export interface Queue {
  id: string; owner: QueueOwner; preset: QueuePreset | null; name: string | null; position: number;
  ends: QueueEnds; spoolLasts: boolean; rows: QueueRow[] }
export type GroupChoice = { join: number } | { newAt: number };   // newAt 1 = first, n+1 = last
export class QueueRuleError extends Error { code: 'not_found' | 'manual_fixed' | 'order_mismatch' | 'no_variant' | 'mixed_parts' }
```

`rules` is `Record<partId, ColourRule[]>` (the order's shape, spec 9.3).

**Interfaces (db `QueueRepository`):** `list(owner)`, `forPrinter(printerId)` (its own and its location's,
in walk order, with `ownOnly`), `create(owner, {name, ends, spoolLasts})`, `update(id, changes)`,
`reorder(owner, ids)` (Manual must stay first), `remove(id)`, `addRow(queueId, input: RowInput)`,
`updateRow(rowId, input: Partial<RowInput> & {queueId?})`, `removeRow(rowId)`,
`regroup(rowId, choice: GroupChoice)`, `moveRow(rowId, {group, position})`,
`removeOrderRows(orderId)`, `setOwnOnly(printerId, on)`.
`RowInput = { orderId?: string | null; variants: string[] /* plate ids, in order */;
targets: Record<string, number>; rules: Record<string, ColourRule[]>; group: GroupChoice }`.

- [ ] **Step 1:** Tests in `queues.test.ts` with cats: a location gets its four queues; renaming,
  re-conditioning, moving or deleting Manual is `manual_fixed`; `reorder` keeps Manual at 0; `addRow` with
  `{newAt: 2}` between groups 1 and 2 renumbers the old group 2 to 3; `regroup` to `{join: 1}` and removing
  the last row of a group leave groups 1..n without gaps (two concurrent `regroup` calls in `Promise.all`
  still end gapless); variants that make different parts are `mixed_parts`; deleting a location or a
  printer removes its queues and rows.
- [ ] **Step 2:** Run the file; it fails.
- [ ] **Step 3:** Implement; every row change locks the queue's rows (`select ... for update` on the
  queue row) and renumbers groups in the same transaction. Locations' `create` and printers' `#insert`
  add the default queues in their transactions.
- [ ] **Step 4:** Run `queues.test.ts`, `locations.test.ts`, `printers.test.ts`; they pass.
- [ ] **Step 5:** Commit `feat(db): queues and rows repository`.

### Task 3: Row counts and order progress from runs

**Files:**
- Create: `packages/core/src/production/row-counts.ts` and test
- Modify: `packages/db/src/queues.ts` (counts on read), `packages/db/src/orders.ts` (`readOrders`,
  `settleState`), `packages/db/src/orders.test.ts`, `packages/core/src/production/model.ts` (doc of `made`)

**Interfaces:**
- `rowCounts(targets: Record<string, number>, runs: RowRun[]): Record<string, PartProgress>` where
  `RowRun = { state: RunState; outcome: RunOutcome | null; lines: AllocationLine[]; rejects: Record<string, number> }`
  and `PartProgress = { target: number; made: number; printing: number; left: number }`.
- `rowNeedsPlate(progress): boolean` (any part with `left > 0`).
- `QueueRow` gains `progress: Record<string, PartProgress>` and `done: boolean` (target met and nothing
  printing, spec 5.6).
- `OrderWithNeeds.made` = `order_made_parts` + made by complete runs whose allocation lines carry the order;
  `OrderNeed` gains `printing`.

- [ ] **Step 1:** Core tests: a row "Wand handle" with target 66; runs of 10 complete (rejects 2), 10
  printing, 10 cancelled, 6 complete on Kitten 180 → made 14, printing 10, left 42; a failed run adds
  nothing; rejects above the yield count as the yield.
- [ ] **Step 2:** db test in `orders.test.ts`: order "Cat wands for the pet shop" (40 wands: handle 1, clips
  2, margins 4 and 8) with a frozen 5 handles; a complete run of its row "Wand handle" with 10 (1 reject)
  → made 14; a printing run → `printing` 10; when made reaches the need the order turns done on the next
  `settleState`.
- [ ] **Step 3:** Run both; they fail.
- [ ] **Step 4:** Implement; db reads runs with `row_id` for rows and allocation lines with the order for
  orders, in one query each, not per row.
- [ ] **Step 5:** Run; pass. Commit `feat: row counts and order progress from runs`.

### Task 4: Starts credit rows

**Files:**
- Modify: `packages/api/src/print-start.ts` (`StartRequest.rowId`), `packages/api/src/dispatcher.ts`
  (`openRun` lines), `packages/core/src/scheduler/model.ts` (`RunOpening.row`), `packages/db/src/print-runs.ts`
  (`NewRun.rowId`, `PrintRun.rowId`), `packages/api/src/routes/print-start.ts` (body `rowId`), tests
  `print-start.test.ts`, `dispatcher.test.ts`

**Interfaces:**
- `RunOpening.row?: { rowId: string; orderId: string | null }`; with it, `openRun` writes `row_id` and
  allocation lines `{ orderId: row.orderId, partId, count }` from the plate's yields; without it, as today.
- `POST /api/printers/:id/print` takes `rowId?: string`; the server refuses a row whose variants do not
  include the started plate (`row_mismatch`) or whose order is paused or cancelled (`row_closed`).

- [ ] **Step 1:** Test: Mittens starts "Wand handles x10" with the row "Wand handle" of the order "Cat wands
  for the shelter" → the run has `rowId`, its lines carry the order; starting "Feather clips x24" with that
  row is `row_mismatch`; a start without a row has `orderId: null` lines as before.
- [ ] **Step 2:** Run; fail. **Step 3:** Implement. **Step 4:** Run; pass.
- [ ] **Step 5:** Commit `feat(api): a start from a row credits the row and its order`.

### Task 5: Settles and reject changes move orders

**Files:**
- Modify: `packages/api/src/run-tracker.ts` (after settle), `packages/api/src/run-outcomes.ts` (after
  `changeRejects`, `recount`, `allGood`), `packages/db/src/orders.ts` (`settleFor(orderIds)`), tests
  `run-tracker.test.ts`, `runs-outcome.test.ts`

**Interfaces:** `OrderRepository.settleFor(orderIds: string[]): Promise<string[]>` returns the ids whose state
changed; callers fire `hooks.orderChanged` for those and `hooks.queueChanged` for the runs' rows.

- [ ] **Step 1:** Tests: the last 10 handles an order needs settle complete → the order is done and
  `order_changed` fires; changing that run's rejects to 2 afterwards turns it active again; a run whose row
  was removed while it printed settles without error and still counts for the order.
- [ ] **Step 2–4:** Fail, implement, pass.
- [ ] **Step 5:** Commit `feat(api): settled runs and reject changes update orders and rows`.

### Task 6: Next row and the rough end

**Files:**
- Create: `packages/core/src/queues/walk.ts` (+ test), `packages/core/src/queues/rough-end.ts` (+ test)
- Modify: `packages/core/src/index.ts`

**Interfaces:**
- `nextRow(input: WalkInput): NextRow | null`. `WalkInput = { now: Date; printer: WalkPrinter; queues:
  Queue[] /* walk order */; plates: Map<plateId, WalkPlate>; orders: Map<orderId, 'active'|'paused'|...>;
  presenceEnd: Date | null; nextPresence: Date | null }`. `WalkPrinter = { id; name; profileId; tags;
  loadedFits(rules: ColourRule[] per part): boolean; spoolLastsUntil(plate): boolean }`. `NextRow = {
  queueId; rowId; plateId; endsAt: Date; reason: WalkReason; passedOver: { queueId; why: 'empty' |
  'no_fit' | 'conditions' }[] }`. It follows spec 7.2 steps 1 to 3 and, among candidates, the order of
  rows then variants (7.3 rule 4); visits are the player's (stage 5). Paused orders' rows are skipped.
- `roughEnds(input: RoughEndInput): Map<queueId, RoughEnd>` with `RoughEnd = { at: Date | null; printS:
  number; plates: number; nights?: number }`, per spec 14.1a: presence hours for `here`, one plate per
  fitting printer per night for `away`, any hour for `any`; earlier queues and groups take the hours
  first; hours scaled by `busyShare` (printing seconds over the last 14 days of the location's printers ÷
  their elapsed seconds, 1 when there is no history).
- `whySentence(next, words)` lives in the web; core returns data only.

- [ ] **Step 1:** Walk tests: Mittens (Tabby 250, red PLA) with an empty own Manual takes the location's
  Manual row first; with "only its own queues" it skips it; at 17:30 with people until 18:30 Day passes
  nothing longer than an hour and Night's 14-hour base passes; a row for both profiles gives Kitten 180 its
  own variant; a row of a paused order is skipped; a row whose colour rule wants blue is `no_fit` on red.
- [ ] **Step 2:** Rough-end tests: Day with 61 h of printing on 3 fitting printers, presence 09:00 to 18:30,
  busy share 0.62 → ends on the third day; Night with 5 plates and 2 fitting printers → 3 nights.
- [ ] **Step 3–4:** Fail, implement, pass.
- [ ] **Step 5:** Commit `feat(core): the next row of a printer and a queue's rough end`.

### Task 7: Queue and row API

**Files:**
- Rewrite: `packages/api/src/routes/queues.ts` (+ test)
- Modify: `packages/api/src/permissions.ts`, `packages/core/src/builtin-roles.ts` (`queues.rows`),
  `packages/api/src/routes/printers.ts` (no `queueIds`), `packages/api/src/routes/archive.ts`,
  `packages/api/src/routes/orders.ts` (`needs[].printing`, `needs[].queues`, cancel removes rows,
  `POST /api/orders/:id/queue` and its preview), `packages/api/src/app.ts`, `packages/api/src/scheduler-input.ts`
  and `packages/core/src/scheduler/model.ts` (drop `SchedulerQueue` and `queueIds`),
  `packages/api/src/printer-storage.ts` wiring and `core/src/scheduler/queued-versions.ts` (rows' plates
  protect their current versions on the printers whose walk includes the queue),
  `packages/sdk` (`pnpm api:generate`), `docs/api/permissions.md`

**Interfaces:**
- `GET /api/queues?locationId=` and `GET /api/printers/:id/queues` answer queues with rows, progress, done,
  order (id, name, deadline, state), variants (plate id, name, profile, print seconds, yields), rough end.
- `POST /api/queues`, `PATCH /api/queues/:id`, `DELETE /api/queues/:id`, `PUT /api/queues/order`;
  `PUT /api/printers/:id/own-queues-only`.
- `POST /api/queues/:id/rows`, `PATCH /api/queue-rows/:id`, `DELETE /api/queue-rows/:id`,
  `PUT /api/queue-rows/:id/place` `{ group: GroupChoice, position }`.
- `GET /api/printers/:id/next-row` → `NextRow` with names, or 204 with the passed-over reasons.
- `POST /api/orders/:id/queue` `{ queueId, group: GroupChoice, rows: [{ partIds, plateIds, target }] }` and
  `POST /api/orders/:id/queue/preview` (same body, answers plates, print seconds and rough start and end).
- Permission rules as in Global Constraints; a printer's own queues accept `prints.start`.

- [ ] **Step 1:** Route tests with cats for each permission line (an operator adds rows but cannot rename
  Day; a person with `prints.start` creates a queue on Mittens and ticks "only its own queues"; a viewer
  reads), the Manual rules, put-into-queue making one group of two rows, cancel removing rows, next-row
  answers.
- [ ] **Step 2–4:** Fail, implement, pass; `pnpm api:generate`.
- [ ] **Step 5:** Commit `feat(api): queues, rows, put into queue and the next row`.

## Part B: web

Every screen follows `docs/design/queues/README.md` and `docs/design/style-guide.md`; frames are the
reference. Old `features/queues` files, the "Queues" section of printer settings and the queue choice in
the Add printer dialog go.

### Task 8: Location queues page

`features/queues/LocationQueues.tsx` (+ `QueueSection.tsx`, `RowLine.tsx`, `TwoBar` as `ui/SplitBar.tsx`),
page tabs per location, group blocks, the end line, Done fold, printers' own queues. Row drag and drop with
React Aria `useDragAndDrop` on a `GridList`, moves through the row menu (Move up, Move down) for keyboard
and phone. Tests: renders the four queues of a fixture location, the Manual queue has no menu, an operator
sees no queue menu. Commit `feat(web): the queues of a location`.

### Task 9: Row editor and queue conditions

`features/queues/RowDialog.tsx` (variants with up, down, remove; target in parts with the split by profile;
colour line opening the order's `ColourRuleEditor` without its surface; queue select; priority list with new
groups between), `features/queues/QueueDialog.tsx` (name, the three end cards, the spool tick, delete).
Tests: the priority list offers "New group between 1 and 2"; the split of 26 handles on Tabby 250 is
2 × x10 + 1 × x6. Commit `feat(web): the row editor and queue conditions`.

### Task 10: A printer's Queues tab

`features/printer/QueuesTab.tsx` with the walk order labels, the location's queues as lines, the "Only its
own queues" switch. Test: the switch dims the location's lines. Commit `feat(web): a printer's queues tab`.

### Task 11: Print tab: next row, plate actions, credit

`features/printing/NextRowPanel.tsx`, plate row actions in `PlatePicker.tsx` (Next / Print and "Into a
queue"), `features/printing/PlateToQueueDialog.tsx` (destination, count in plates with parts and time, a
priority for a queue with groups), the credit tick in `StartDialog.tsx` (`rowId` in the body). The old
`DecisionPanel` leaves the Print tab. Tests: a busy printer's row shows "Next"; the confirmation of 2
plates stores 20 handles; the start window of "Wand handles x10" has the row ticked and posts `rowId`.
Commit `feat(web): next row, plate actions and row credit on the Print tab`.

### Task 12: Put into queue and the order page

`features/production/PutIntoQueueDialog.tsx` and the order page's Parts table ("Printing", "Queue" links).
Test: two rows go to one group; the forecast lines show. Commit `feat(web): put an order into a queue`.

### Task 13: Translations, checks, PR

- [ ] `pnpm i18n:extract`, write the Ukrainian, `pnpm i18n:check`.
- [ ] Render every changed screen on an own stand at 1728, 1440, 390 and 375 in both languages and run the
  style guide's Review.
- [ ] Run with Node 24 every test file that touches orders, runs, the run tracker, queues, plates, catalog,
  the start dialog and the bots' order texts; root `pnpm typecheck`; `pnpm docs:user --check`.
- [ ] Renumber the migration if main moved; PR from Obramko against `main`; note for stage 5 in the shared
  notes folder.
