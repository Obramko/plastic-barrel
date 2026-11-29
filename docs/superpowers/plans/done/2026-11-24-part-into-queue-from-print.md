# A part into a queue from the print dialog Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan
> task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** The print dialog of a part's page and a plate's page gets a switch "Start now | Into a queue".
"Into a queue" puts the picked plates into a queue as one row, or into the Manual queues of ticked
printers as one row each, with a count in parts, a colour, a priority and a rough forecast.

**Architecture:** Web only, apart from one thin route. `PlatesChooser` in
`packages/web/src/features/printing/PrinterChooser.tsx` keeps its start mode as it is and gains a queue
mode in a component of its own under `features/queues/`. That mode reuses what the queue screens have:
`useQueueCatalog`, `splitByProfile`, `usePriorityOptions`, `ColourRuleEditor` and `POST /api/queues/{id}/rows`.
The forecast needs a route that previews rows without an order: `QueueOutlook.preview` already takes a queue
and rows and nothing about an order, so the new route wraps it.

**Tech Stack:** TypeScript, Node 24, Fastify with TypeBox, React with React Aria Components, TanStack Query,
Lingui, vitest.

**Design:** `docs/design/into-queue/README.md` and its frames (owner, 24 November 2026). Spec
`docs/superpowers/specs/2026-11-23-scheduler-rethink-design.md` sections 4.5, 5, 8.1, 9.3, 14.3; ADR 0021;
`docs/design/queues/README.md` sections 3, 5 and 6.

## Global Constraints

- Start mode does not change: one plate per profile, printer ticks, "Start on N printers".
- The switch shows only to someone who may add rows: the row route's permissions (`queues.rows` or
  `prints.start`, `ROWS` in `packages/api/src/routes/queues.ts`). Without them the dialog is today's.
- A one-off file never goes into a queue (spec 10.1): `OneOffChooser` gets no switch.
- No migration. One new API route; run `pnpm api:generate` and commit the SDK.
- UI texts in English and Ukrainian (formal «ви»); «черга», «рядок», «плита», «варіант»; `pnpm i18n:extract`.
- Examples and tests: printers named after cats (Whiskers, Mittens, Tom, Luna), cat toys.
- No `docs/user/` change: the queues have no user page yet, and the scheduler rethink writes its pages in
  one pass at the end. The PR says so.
- A server an agent runs sets `PB_PRINT_WRITE_HOSTS=127.0.0.1`. Never the live farm.

## Readings (where the design leaves a choice; the PR lists them)

1. **Plates that make different parts.** Variants of a row make the same parts (spec 5.2; the row route
   answers `mixed_parts`). The ticked plates group by the set of parts they make, as the order dialog's
   `proposeRows` does; each set becomes a row of its own in the same group, and the count field repeats per
   part of the set. For a part page this is rare: the plates there give the part, and most give only it.
2. **Which plates are ticked first.** The plate the dialog was opened with (`plateId`), else the first plate
   of each profile, so the switch keeps what start mode showed.
3. **The count's first value.** One print of the first ticked plate's yield of the part, so the default
   puts one plate per profile in (for example 10 wand handles). The owner's frames show 40 as a typed value.
4. **The queue list's locations.** One group per location that has a printer of a ticked plate's profile,
   in the locations' order, each with its queues in walk order; then "Printers' own queues": "Manual queues
   of printers" and every printer's own non-Manual queues ("Mittens: Long prints"). The default is the Day
   queue of the first location in the list, as in the order dialog, else that location's first queue.
5. **Splitting between printers.** `count` over `n` ticked printers: each gets `floor(count / n)`, the first
   `count mod n` printers one more. Each printer's row holds only the ticked plates of its profile. A
   printer whose profile has no ticked plate cannot be ticked.
6. **Groups.** A location queue or a printer's non-Manual queue takes the priority field (default "New
   group, last", as the order dialog). A Manual queue has no field and takes `{ newAt: 1 }`, as the Print
   tab's "Next" does.
7. **Colour.** One rule for all the rows the dialog makes, empty by default (any colour of the plate's
   material), edited with `ColourRuleEditor` for the part, as `RowDialog` does.
8. **After saving.** The dialog closes, as the order dialog does; no message of success. Errors stay in the dialog as `Alert`, with what was typed kept. When some
   printers' rows were added and one failed, the dialog says which printers have their row and which not,
   and "Put into queue" retries only the missing ones.

## Part A: server

### Task 1: A forecast for rows without an order

**Files:**
- Modify: `packages/api/src/routes/queues.ts` (new route next to `POST /api/queues/:id/rows`)
- Modify: `packages/api/src/server.ts` or wherever the queue routes take their deps, to pass `outlook`
- Test: `packages/api/src/routes/queues.test.ts`

- [ ] **Step 1: Failing test.** `POST /api/queues/{id}/rows/preview` with `{ rows: [{ plateIds, targets }] }`
  for the Day queue of a seeded location answers 200 with `plates`, `printS`, `startsAt`, `endsAt`, the same
  numbers `POST /api/orders/{id}/queue/preview` gives for the same rows. An unknown queue answers 404
  `queue_not_found`; a user without `queues.rows` and `prints.start` gets 403.
- [ ] **Step 2: Implement.** Same body and response schemas as the order route (move them to a shared
  constant), `config: { permission: ROWS }`, `deps.outlook.preview(params.id, body.rows)`, `QueueRuleError`
  to 404. Description: "The rough forecast of adding rows to a queue: the plates and printer hours they take,
  and when they would start and end behind what the queue holds. Changes nothing."
- [ ] **Step 3:** `pnpm exec vitest run packages/api/src/routes/queues.test.ts`, then `pnpm api:generate`.
- [ ] **Step 4: Commit** `feat(api): forecast rows for a queue without an order`.

## Part B: web

### Task 2: The switch

**Files:**
- Modify: `packages/web/src/features/printing/PrinterChooser.tsx` (`PlatesChooser`)
- Create: `packages/web/src/features/queues/PlatesIntoQueue.tsx`
- Test: `packages/web/src/features/printing/PrintFromCatalog.test.tsx`

- [ ] **Step 1: Failing test.** With `prints.start`, the part's print dialog shows "Start now" and "Into a
  queue"; "Start now" is chosen and the dialog is today's. Without the permissions there is no switch.
- [ ] **Step 2:** A `SegmentedControl` (label hidden, "What to do") at the top of `PlatesChooser`. In
  "Into a queue" the dialog renders `PlatesIntoQueue` with the plates, `plateId`, title and `onClose`; the
  start state (ticks, outcomes) stays as it was when switching back. The switch is disabled while starts
  run and after them.
- [ ] **Step 3: Commit** `feat(web): a switch between starting now and putting into a queue`.

### Task 3: Plates, count and split

**Files:** `PlatesIntoQueue.tsx`; test `packages/web/src/features/queues/PlatesIntoQueue.test.tsx`

- [ ] **Step 1: Failing tests.** One fieldset per profile with a `Checkbox` per plate (name; "10 per
  print · 4 h 10 min" with the time's source mark, from `useQueueCatalog().plate(id)`), the reading-2 plates
  ticked; the hint "The ticked plates become variants of one row. On equal terms the one that gives more
  goes first."; a `NumberField` "How many {part}" (reading 3); under it one line per profile with ticked
  plates from `splitByProfile`, worded as the row editor's split. Unticking every plate of a profile drops
  its line; unticking all disables "Put into queue" with "Tick at least one plate." beside it.
- [ ] **Step 2:** Implement. The variants of a row are ordered by what one print gives, the most first,
  then by name (the hint's promise).
- [ ] **Step 3: Commit** `feat(web): tick plates and a count when putting into a queue`.

### Task 4: The queue list, priority and colour

**Files:** `PlatesIntoQueue.tsx`; its test

- [ ] **Step 1: Failing tests.** The "Queue" `Select` lists, by section, the locations' queues and then
  "Printers' own queues" (reading 4), each with its line where it has one ("first, the first free printer
  takes it", "ends while someone is here", "first, on the printers you tick"); default Day. A location
  queue or a printer's non-Manual queue shows "Priority" from `usePriorityOptions`; a Manual queue does
  not. "Colour" shows the rule's line from `useRuleLine` with "The printer takes the plate only with a
  matching spool loaded." and "Change" opens `ColourRuleEditor`.
- [ ] **Step 2:** Implement. `Select` gains sections only if it has none: check `packages/web/src/ui/Select.tsx`
  first, and if it cannot show a section heading and a second line per option, add both there for every
  caller rather than building a list by hand.
- [ ] **Step 3: Commit** `feat(web): choose the queue, priority and colour when putting into a queue`.

### Task 5: Manual queues of printers

**Files:** `PlatesIntoQueue.tsx`; its test

- [ ] **Step 1: Failing tests.** Choosing "Manual queues of printers" moves the queue field above the
  profiles and shows, beside each profile's plates, its printers as ticks ("Free, PLA", "Printing until
  16:40, PLA"; printers of the profile from `printersQuery`, their place line as in start mode). The count
  reads "How many {part}, all together" and the split lists each ticked printer ("Whiskers: 20 · 2 × Wand
  handles x10, 8 h 20 min"), reading 5. The button reads "Put on 2 printers"; with no printer ticked it is
  disabled with "Tick at least one printer.".
- [ ] **Step 2:** Implement. A printer's own Manual queue comes from `printerQueuesQuery(api, id).own`.
- [ ] **Step 3: Commit** `feat(web): put a part into the Manual queues of ticked printers`.

### Task 6: Forecast and saving

**Files:** `PlatesIntoQueue.tsx`, `packages/web/src/features/queues/queries.ts`; its test

- [ ] **Step 1: Failing tests.** The "Rough forecast" block, as the order dialog's, from Task 1's route: for
  one queue, plates and printing time, "Starts after what {queue} already holds, ≈ …", "Ends ≈ …"; for
  printers, the plates and time in all and one line per printer from a preview of its Manual queue. "Put
  into queue" posts one row per part set (reading 1) to the chosen queue, or one per ticked printer, with
  the targets, the colour rule and the group (reading 6), invalidates `QUEUES_KEY` and closes. A refusal
  shows the server's reason; a partial failure follows reading 8.
- [ ] **Step 2:** Implement; the forecast query keeps the previous answer while a field changes, as the
  order dialog's does.
- [ ] **Step 3: Commit** `feat(web): forecast and save a part put into a queue`.

### Task 7: The plate page and the review

- [ ] **Step 1:** The plate page's dialog (`plateFixed`) shows its one plate ticked and fixed, no plate
  ticks, the rest as on the part page. Test it.
- [ ] **Step 2:** `pnpm i18n:extract`, write every Ukrainian message (formal «ви»; «Поставити в чергу»,
  «Ручні черги принтерів», «Поставити на 2 принтери», «Скільки ручок вудки на всіх»).
- [ ] **Step 3:** Render on the stand (simulator, own database and port) at 1728, 1440, 390 and 375 in both
  languages: the part's dialog in both modes, the queue list open, Manual queues of printers, a refusal, a
  long Ukrainian plate name. Run the style guide's Review checklist; compare with `docs/design/into-queue`.
- [ ] **Step 4:** `pnpm check:changed`, `pnpm typecheck` at the root.
- [ ] **Step 5: Commit** what the review fixed, then the PR (Decisions: the readings above; no
  `docs/user/` change, see Global Constraints).

## Review Focus

- Start mode behaves exactly as before; switching modes back and forth keeps each mode's picks.
- The rows made here are the rows the queue screen and the player already understand: targets in parts,
  variants of one part set, the colour rule, the group.
- Permissions: the switch, the new route and the row route agree.

## As built: departures from this plan

- The forecast route lives in `packages/api/src/routes/queue-forecast.ts`, not in `routes/queues.ts`, so it
  stays clear of a change to that file in flight; it checks `may(…, 'rows')` per queue like the row route,
  so a person with `prints.start` alone gets 403 for a location's queue. The order's preview route takes
  its body and answer schemas from it.
- The queue field stands at the top of the queue mode in both cases, not beside the count for a location
  queue: a field that moves when its own value changes would jump under the pointer.
- `RowDialog`'s colour field became `RowColour` (`features/queues/RowColour.tsx`), which both dialogs use.
- `Select` gained sections and a second line per option for every caller (Task 4, step 2).
- With several locations the queue's name in the field carries the location ("Day, Cat room").
