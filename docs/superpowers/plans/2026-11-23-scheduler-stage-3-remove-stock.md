# Scheduler rethink, stage 3: remove stock and batches

Plan for stage 3 of `docs/superpowers/specs/2026-11-23-scheduler-rethink-design.md` (section 17, with
the inventory {15.1}, {15.3}, orders {9.1}, {9.2} and the transition {16.2}), written on 23 November
2026. ADR 0021 records the decision. It builds on stages 1 and 2 (`2026-11-23-scheduler-stage-1-carve-out.md`,
`2026-11-23-scheduler-stage-2-remove-old.md`).

**Goal:** delete stock lots and movements, batches and batch parts, the allocation of runs to batches,
`print_runs.rejects_untaken`, the order book of `production/order-book.ts`, the stock pages, the batch
views, the permissions `stock.view`, `stock.adjust` and `batches.close`, the setting `stockFeature` and
the order columns `queue_id`, `priority`, `batch_size` and `last_batch_number`. Each order keeps the parts
it made so far as a frozen count per part, which a person can correct by hand.

**Execution:** native, one session, one commit per task. The laptop is shared: tests run one file at a
time with `nice -n 19` and `--maxWorkers=1`, typecheck only the touched packages, one root
`pnpm typecheck` before the hand-over. The coordinator runs the full `pnpm check`.

## What the farm sees

- The Stock page, its history, the batch cards on an order, "Close batch", "Print for this batch" and
  the allocation of a start to batches disappear.
- An order shows, per part, what it needs (with its margin) and what it has made. That number is the
  frozen count of the migration; nothing raises it until stage 4 credits runs to rows. A person with
  `orders.manage` corrects it on the order's page.
- An order form loses its queue, its priority and its batch size.
- A run's outcome and its rejects stop moving parts anywhere. Rejects are still recorded on the run.
- Parts and colours can be deleted without a stock check ({15.3}).

## The frozen count ({16.2})

The migration computes, for each order and each of its parts, before it drops anything:

```
held  = Σ stock_lots.count over the lots held by one of the order's batches
boxed = Σ −delta of the `boxed` movements on those lots
count = clamp(held + boxed, 0, need)
need  = quantity × BOM quantity (1 for a part order) + the order's margin for that part
```

- The batches hold what the farm shows as the order's progress today. Much of it came from free
  stock: prints beyond the open batch landed free, and the next batch reserved them when it opened.
  So the count reads the lots, not the `printed` movements, which would leave those parts out.
- Parts released back to free stock left the order and do not count. Rejects taken back and counts
  by hand already moved the lot counts, so they count as they stand. Boxed parts left the lot but
  were made for the order, so they are added back.
- The margin is the order part's own margin, else the product's BOM line margin; a percentage rounds up
  over the whole order, a count is added once. Without batches a count margin no longer repeats per
  batch; the cap follows the rule the order uses from now on.
- Counts of 0 are not stored. Cancelled orders get their counts too, as history.
- An active order whose counts reach its need for every part becomes `done` ({9.2}). A paused one stays
  paused.

## Decisions taken here

- The count lives in a new table `order_made_parts (order_id, part_id, count)`, not on `order_parts`,
  which an order edit rewrites. Stage 4 adds the parts its rows make on top of it.
- An order's need per part is `required + margin` as above, computed in core (`orderNeeds`). Its
  `demand` is `need − made`, floored at 0, while it is active. The scheduler input and the printer
  storage protection keep reading demand, so files of active orders stay on the printers.
- An order is done when every part's count reaches its need. The rule runs whenever an order's quantity,
  parts or counts change: active becomes done, done becomes active again when the need grows.
- `print_run_allocations` stays without `batch_id`: old runs keep the orders their lines named, and the
  run history can still filter by order. New runs write one line per part of their yields with no
  order: nothing allocates a run to an order until stage 4.
- Queues stay as they are for stage 4. Removing a queue no longer moves orders: `moveTo` goes from
  `DELETE /api/queues/:id` and from the queue dialog.
- Events `stock_changed` and the hook `stockChanged` go; `order_changed` stays.
- The permissions go from the code and from every stored role and API token.
- `docs/user/` and its screenshots are not touched in this stage; one docs pass comes after the last
  stage. Only broken links, if any, are fixed so `pnpm docs:user --check` stays green.

## Tasks

Each task removes its tests with its code and ends with the touched packages' typecheck and the tests of
the touched files.

### Task 1: the migration, test first

- `packages/db/src/migrations/remove-stock.test.ts` (failing first), against `0124-remove-old-scheduler`:
  one product order of 10 cat wand kits (2 feather clips per kit, clip margin 10 %, handle margin 1
  count) in two batches, and one part order of 5 laser mice without margin. Lots and movements:
  - 12 clips printed into batch 1, 2 of them rejected and taken back (batch 1 holds 10);
  - 5 clips printed free, 3 of them reserved by batch 2 (count);
  - 3 handles counted by hand and reserved into batch 1, 2 released back to free stock (1 counts);
  - 6 handles printed into batch 2 and boxed (count);
  - 9 laser mice in the part order's batch (capped at 5).
  Expected counts: clips 13, handles 7, mice 5; the mouse order becomes `done`, the wand order stays
  `active`. Also: the tables, columns, setting values and permissions are gone; `down` brings the tables
  and columns back empty, with every order in the first queue, priority 1, batch size its quantity.
- `packages/db/src/migrations/0125-remove-stock.ts` with `up` and `down`, `describeTable` for
  `order_made_parts`. `database.ts` gets `OrderMadePartsTable` and loses the dropped tables and columns.
- `pnpm docs:schema`, commit `docs/schema.md`.

### Task 2: core

- Delete `production/order-book.ts`, `production/stock-count.ts` with their tests.
- `production/model.ts`: `Order` loses `queueId`, `priority`, `batchSize`; gains
  `made: Record<string, number>`. `Batch`, `BatchState` go.
- New `production/order-needs.ts`: `orderNeeds(order, bom) → Array<{ partId, required, margin }>`,
  `orderDemand(order, bom) → Record<string, number>`, `orderComplete(order, bom) → boolean`, tested.
- `AllocationLine` moves to `printing/run.ts` as `{ orderId: string | null; partId; count }`.
- `production/scheduler-input.ts`, `printing/start-options.ts`, `scheduler/model.ts`: demand from
  `orderDemand`; the allocation over batches and the order colour warnings of a start go.
- `settings.ts`: `stockFeature` goes. `builtin-roles.ts`, `included-views.ts`, `hooks.ts`: the stock
  permissions and `stockChanged` go.

### Task 3: db

- Delete `stock.ts`, `order-book-store.ts` and their tests. `OrderRepository` reads and writes orders
  directly: create, update (with `made`), pause, resume, cancel, settings; done by `orderComplete`.
- `print-runs.ts`: no `batch_id`, no `rejectsUntaken`, no `forBatches`/`toRunningWork`; the label of a
  line loses its batch number.
- `catalog-input.ts`, `parts.ts`, `colours.ts`, `queues.ts`: read orders without the book; deletes stop
  checking lots; `remove(id)` without moving orders.

### Task 4: api and SDK

- Delete `routes/stock.ts`, `order-events.ts` stock parts, `routes/book-rules.ts` if unused.
- `routes/orders.ts`: the order answers `needs` per part (`required`, `margin`, `made`, `demand`) instead
  of `batches`; `PATCH` takes `made: Record<partId, count>`; `POST /api/batches/:id/close` goes.
- `run-outcomes.ts`, `run-tracker.ts`: rejects are recorded, nothing lands or is taken back.
- `print-start.ts`, `routes/print-start.ts`, `dispatcher.ts`, `repeat.ts`, `clearing.ts`,
  `one-off-start.ts`, `catalog-input.ts`: no allocation proposal; lines from yields.
- `routes/runs-outcome.ts`: binding an external run proposes no batches.
- `permissions.ts`, `errors.ts`, `events.ts`, `routes/settings.ts`, `app.ts`, `main.ts`, `test-app.ts`.
- `pnpm api:generate`.

### Task 5: web and bots

- Delete the stock pages, `StockView`, `StockHistory`, `SetCountDialog`, `CloseBatchDialog`,
  `PrintForBatch`, `AllocationLines` and their tests; routes, nav item, permission texts.
- Order page: a "Parts" table (part, needed, made) with "Correct counts" for `orders.manage`, which
  opens a dialog of numbers per part. Orders list: "made of total". Order form: no queue, priority or
  batch size.
- Start dialog, bind run, change rejects: no batches.
- Queue dialog: removal without "move orders to".
- Bots: any order text that names batches or stock.
- `pnpm i18n:extract`, `pnpm i18n:check`.

### Task 6: hand-over

- Root `pnpm typecheck`; every test file that touches orders, runs, the run tracker, parts, colours,
  plates, the catalog and the bots' order texts; `pnpm docs:user --check`; `pnpm lint` of changed files.
- Style-guide review of the order page and dialog at 1728, 1440, 390 and 375 against `pnpm dev:sim`.
