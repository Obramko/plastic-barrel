# Plan: rows of one order share the order's counter

Spec: `docs/superpowers/specs/2026-12-02-shared-order-counter-design.md`. Mockups:
`docs/design/shared-order-counter/`. Each task is one commit, its failing test first. Core, migration,
player and API come first; the web and the docs follow.

## Shape

- A row is from an order exactly when `orderId` is set. On such a row `targets[part]` is the cap, or
  `null` for none; on a row outside orders it stays the target, above 0.
- `PartProgress.target` becomes `number | null`. A row from an order adds `order`: the order's counter
  for that part (`needed`, `made`, `printing`, `left`), where `left = required + margin − made − printing`
  over every run that carries the order. `made` and `printing` on the part stay the row's own share.
  `left` is the row left of spec 5.4: `min(order left, cap − share)`, never below 0.
- `orderNeeds(...).left` subtracts what prints (spec 5.2); `orderComplete` still judges by what is made,
  so an order whose last parts are printing is not complete yet.
- The player's per-run bookkeeping (`RowLeft`) gains one entry per order, keyed `order:<id>`, with what
  the order still needs by part. `leftOf(row, left)` gives a row from an order the smaller of its own cap
  left and its order's left; `takeLeft(left, row, yields)` lowers both. One helper replaces the three
  copies of "take" in `player.ts`, `farm-decide.ts` and the forecast, so spec 5.5 binds every row of an
  order in one decision run and in the forecast alike.
- A row's runs count when they carry what the row is now (spec 5.8): runs with no order for a row
  outside orders, runs of its order for a row from an order.
- Storage: migration `0146-shared-order-counter.ts` (next free number at PR time) makes
  `queue_row_targets.count` nullable with a check that only a row from an order may hold null, and moves
  the existing order rows as spec 10.2 says.

## Tasks

1. **The order's Left subtracts what prints.** `packages/core/src/production/order-needs.ts`,
   `order-needs.test.ts`. Failing test: "an order of 40 wand handles with 22 made and 4 printing has 14
   left and is not complete".
2. **Progress of a row from an order.** `packages/core/src/queues.ts`, `queues.test.ts`. New
   `orderRowProgress(caps, share, counter)`; `rowNeedsPlate` and `rowDone` read `left` and `printing`
   (done: row left 0 and nothing of the row prints, spec 5.7). Failing tests: "Manual capped at 10 with 6
   made and 0 printing has 4 left while the order needs 14"; "an uncapped Night row has the order's 14";
   "a row whose order needs no more handles is done once its last plate ends".
3. **One counter per order in a decision run.** `packages/core/src/player/candidates.ts` (`leftOf`,
   `takeLeft`), `player.ts`, `farm-decide.ts`, `forecast.ts`, `player/fixtures.ts`. Failing test in
   `player.test.ts`: "Whiskers takes the last 4 handles from Night, so Mittens finds nothing for them in
   Day" (two rows of one order in two queues, two ready printers).
4. **The forecast plays the order's counter forward.** `player/forecast.ts`. Failing test in
   `forecast.test.ts`: a plate started from Night in the forecast lowers what the order's Manual row
   still needs, so Manual's forecast starts one plate fewer.
5. **Storage and the move.** Migration `0146-shared-order-counter.ts` with `describeTable` for the
   changed column; `pnpm docs:schema`. Failing test in `packages/db/src/migrations/` style: an order of
   40 handles in Day and Night at 40 each with 22 made loses both numbers; an order of 100 split into
   Night 80 and Manual 20 keeps both as caps; a row outside orders keeps its target.
6. **Reading rows from an order.** `packages/db/src/queues.ts` (`readRows`: the order's counter per row
   from `runPartCounts({ orderIds })` and `order_made_parts`; the share from the row's runs that carry
   its order). Failing test in `packages/db/src/queues.test.ts`: Night and Manual rows of one order show
   the same order left, each its own share.
7. **Writing rows from an order.** `packages/db/src/queues.ts` and `packages/core/src/queues.ts` rules:
   a cap may be null only on a row from an order; a row outside orders still needs a count above 0
   (`no_target`). Failing test: adding a Manual row of the order with no cap succeeds; a row outside
   orders with no count is refused.
8. **API.** `packages/api` row schemas (`targets` nullable values, `progress[part].order`), the row
   create and change routes take an `orderId`; `pnpm api:generate`. Failing test in the queue routes
   test: a row created with an order and no cap reads back with the order's counter.
9. **Put into queue and Add to another queue.** The order page's put-into-queue route: the count is the
   cap, empty by default; a part that already has a row of the order in that queue is left out
   ("Already in Night"). Add to another queue copies a row from an order into another queue as a new
   last group. Failing tests in the API route tests.
10. **Web: the row.** `packages/web` queue row component: variant A of the mockup (spec 7.1, 7.2).
    Failing component test: the uncapped row leads with "14 left of the order's 40"; the capped row with
    "4 left from this queue · not more than 10". `pnpm i18n:extract`.
11. **Web: Add print and Change.** The row dialog's **For** choice (spec 6.1), the one count field whose
    label follows the choice, oldest order first, the highlighted line. Failing component test: choosing
    the order relabels the field **Not more than from this queue** and lets it stay empty.
12. **Web: the order page.** **Put into queue** leaves the cap empty; the **Queue** column shows caps;
    **Split…** only on rows outside orders, **Add to another queue…** on rows from an order.
13. **Docs.** `docs/user/{en,uk}/daily-work/queues.md` (Rows, Add a row, Put an order into a queue, Split
    a row) and the order page; `pnpm docs:user --stamp`; retake the shots that change. Render the row and
    the dialogs at 1728, 1440, 390 and 375 in both themes and run the style guide's Review.

## Not in this plan

- Playing two locations together in the forecast (spec 9.3 keeps each location on its own; the order's
  end for **Late** is the earliest of them).
