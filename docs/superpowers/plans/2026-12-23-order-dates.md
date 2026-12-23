# An order with several dates: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An order takes several dates with a quantity each, shows and forecasts each of them, and the player makes the part the nearest date lacks first.

**Architecture:** `orders.quantity` and `orders.deadline` stay the total and the last date; a new table holds the earlier dates. One pure module in `core` works out what each date needs, has and lacks, and everything else (API, forecast, player, web) reads its answer. The player gets a filter in front of its choice, switched by a setting with a new level, the queue.

**Tech Stack:** TypeScript, Kysely on PostgreSQL, Fastify with TypeBox, React with React Aria and Lingui, vitest.

**Spec:** `docs/superpowers/specs/2026-12-23-order-dates-design.md`

Two pull requests: tasks 1 to 6 (dates, forecast, screens) and tasks 7 to 10 (the player and its setting), the second on top of the first. The first is useful alone.

## Global constraints

- No quantity is ever filled in by the form. An order with one date counts, ends and reads as today.
- Spares are spread over the dates by quantity; a date and the ones before it get their share rounded up, all dates together exactly the whole margin.
- "Missing" can be saved, "too many" cannot.
- Titles and values word for word: **What to take from a group first** / «Що брати з групи першим»; **The missing part first** / «Спершу деталь, якої бракує»; **Less idle time** / «Менший простій»; **Split by dates** / «Розбити за датами»; **In short** / «Коротко»; **By dates** / «За датами».
- Domain code takes a `Clock`. Every new table and column is described with `describeTable`. Examples are cats and cat toys. Ukrainian UI text uses «ви».
- Migrations take the next free number at the rebase before each pull request (0173 is the last one on main now).
- Tests: `PB_TEST_QUEUE=off nice -n 19 pnpm exec vitest run <files> --maxWorkers=1`, called "run" below; database tests need `pnpm db:up`. Typecheck of touched packages after each task. The full check runs on GitHub.
- Each task ends with a commit that carries the `Co-Authored-By` trailer.

## Review focus

1. A client that knows nothing about dates lowers the total below the earlier ones: refused, and nothing of the change is stored (task 2).
2. More parts made than a date needs: the date stops at its quantity, the rest goes to the next one, and no count is negative (task 1).
3. A reject takes a part back from a covered date: the date is uncovered and nearest again (task 1).
4. A date that passed uncovered stays nearest and late, and a later date can still be on time (tasks 1 and 3).
5. A group with rows of two orders and of none, all tied: the choice is the same whatever order the candidates come in (task 7).

---

### Task 1: What each date needs, has and lacks

**Files:** create `packages/core/src/production/order-dates.ts` and `order-dates.test.ts`; modify `packages/core/src/production/model.ts` (`Order.earlier?: readonly EarlierDate[]`, none when left out) and the package's index.

**Produces:**

```ts
interface EarlierDate { deadline: Date; quantity: number }
interface OrderDate { deadline: Date | null; quantity: number }
interface DateProgress extends OrderDate {
  /** Whole kits (or parts) made for this date, its predecessors and their spares served first. */
  made: number;
  covered: boolean;
  /** By part id: `needed` through this date with spares, `left` = needed − made − printing, never below 0. */
  parts: Record<string, { needed: number; left: number }>;
}
type DatedOrder = Pick<Order, 'target' | 'deadline' | 'earlier'>;
function orderDates(order: DatedOrder): OrderDate[];          // time order, the last one = total less the earlier
function dateProgress(order: DatedOrder, needs: readonly OrderNeed[]): DateProgress[];
function nearestDate(dates: readonly DateProgress[]): DateProgress | null;  // first uncovered
type DatesProblem = 'dates_over_total' | 'dates_repeat' | 'dates_after_deadline';
function datesProblem(order: { quantity: number; deadline: Date | null; earlier: readonly EarlierDate[] }): DatesProblem | null;
```

Needed through a date that is not the last: `cumulative kits × required / total + ceil(margin × cumulative kits / total)`; through the last one `required + margin`. Made for a date: over the parts, the least `floor((made − needed through the date before) / per kit)`, between 0 and the quantity.

- [ ] Write the failing tests. Wands: 1000 kits of one handle and one clip, 100 by 28 December, 900 by 31 January.
  - "fills the nearest date first": 200 handles, 40 clips made, 24 clips printing gives made `[40, 0]`, first date left `{handle: 0, clip: 36}`, last date left `{handle: 800, clip: 936}`.
  - "spreads the spares": clips with a margin of 100 (10%) need 110 through the first date and 1100 through the last; with a margin of 3 parts, 1 and 3 on top.
  - "a date without its spares is not covered": 100 handles and 105 clips made gives made 100, `covered` false; 110 clips, true and the second date 0.
  - "what is over goes on": 250 of each made, no margin, gives `[100, 150]`; 1200 of each gives `[100, 900]`.
  - "a reject uncovers the date": 100 of each is covered; 99 clips is not, and it is nearest again.
  - "a part twice in a kit counts twice": 30 screws at 2 per kit are 15 kits.
  - "one date": `dateProgress` returns one entry with today's `left` and the made count of `madeQuantity`.
  - "an open rest comes last": `deadline: null` with one earlier date.
  - "a missed date stays nearest": dates carry no clock, so an uncovered date in the past is returned by `nearestDate`.
  - `datesProblem`: sum equal to the total and above it, `dates_over_total`; two equal instants, `dates_repeat`; an earlier date at or after `deadline`, `dates_after_deadline`; any earlier date with `deadline: null`, null.
- [ ] Run; they fail on the missing module. Implement. Run; they pass.
- [ ] Commit `feat(core): work out what each date of an order lacks`.

### Task 2: Storing and serving the dates

**Files:** create `packages/db/src/migrations/<next>-order-dates.ts`; modify `packages/db/src/{database,orders}.ts`, `packages/api/src/routes/orders.ts`, `packages/api/src/errors.ts`, `packages/web/src/app/api.ts` (the three refusal texts); tests `packages/db/src/orders.test.ts`, `packages/api/src/routes/orders.test.ts`; generated `docs/schema.md`, `packages/sdk`.

**Consumes:** task 1. **Produces:** `NewOrder.earlier?`, `OrderChanges.earlier?` (`EarlierDate[]`, replaces the list), `OrderWithNeeds.dates: DateProgress[]`; `OrderRuleCode` gains the three `DatesProblem` codes, each answered as 400 with the same code. In the API: `earlier: {deadline, quantity}[]` in POST, PATCH and the answer (at most 50), and `dates: {deadline, quantity, made, covered, left: Record<partId, integer>}[]` in the answer.

Table `order_dates`: `order_id` (references `orders`, cascade), `deadline timestamptz not null`, `quantity integer check (> 0)`, primary key on the first two.

- [ ] Failing database tests: an order with an earlier date reads back with both dates in time order, typed in any order; `earlier: []` clears them; a change of the name alone keeps them; `quantity: 100` on an order with 100 due earlier throws `dates_over_total` and leaves quantity, name and dates as they were; `quantity: 50` and `earlier: []` in one change passes.
- [ ] Failing API tests: POST and PATCH with `earlier`; each refusal with its code; an order without dates answers `earlier: []` and one entry in `dates`.
- [ ] Implement: `create` and `update` judge the resulting values with `datesProblem` inside their transaction, after the lock; `readOrders` reads the table with the other lists.
- [ ] Run both files, then `pnpm docs:schema` and `pnpm api:generate`. Commit `feat: let an order carry several dates`.

### Task 3: The forecast of each date

**Files:** modify `packages/api/src/order-forecast.ts`, `packages/api/src/queue-outlook.ts`, `packages/api/src/routes/orders.ts`, `packages/db/src/run-counts.ts`; tests `order-forecast.test.ts`, `routes/orders.test.ts`.

**Consumes:** `DateProgress`. **Produces:**

```ts
/** When the parts still lacking for a date are made, from one location's planned starts. */
interface PlannedPart { locationId: string; rowId: string; partId: string; count: number; endsAt: Date }
interface DateForecast { deadline: Date | null; at: Date | null; late: boolean }
function dateForecast(order, date: DateProgress, places, planned: readonly PlannedPart[],
  printing: ReadonlyMap<string, Date | null>, horizon: Date): DateForecast | null;
```

`GET /api/orders/forecast` adds `dates: {deadline, at, late}[]` to each entry; `late` is true when any date is late. `QueueOutlook.rowEnds` becomes `rowForecast`, which returns `ends` (as today) and `planned`. The running prints of an order, by part, come from a query beside `runPartCounts`; their ends from the snapshot's `waiting`.

Rules: the last date keeps `orderForecast` as it is, so an order with one date cannot change. For an earlier date each lacking part ends when the planned plates of a location that has an uncapped row of it add up to what is lacking, at the earliest such location; with capped rows only, when its last row ends. A covered date has no forecast. A date that only waits for running prints ends with the last of them; when such an end is unknown there is no forecast. The date ends with its last part.

- [ ] Failing tests: 36 clips lacking and plates of 24 ending at 10:00 and 14:00 end the first date at 14:00, not at 10:00 and not at the row's end; a first date late with the last one on time gives `late: true` and the two flags `[true, false]`; two locations, the earlier one wins; all lacking parts printing, the end of the print; an unknown end gives null; a date not reached before the horizon is late when its deadline is before it; an order with an open rest and one earlier date is in the answer; the existing tests stay as they are.
- [ ] Implement, run both files, `pnpm api:generate`, commit `feat(api): forecast each date of an order`.

### Task 4: The order form

**Files:** create `packages/web/src/features/production/orderDates.ts` (pure state) with `orderDates.test.ts`, and `OrderDatesField.tsx`; modify `OrderForm.tsx`; test `Orders.test.tsx`.

**Produces:**

```ts
interface DateRow { key: string; quantity: number | null; day: string }          // day as `yyyy-mm-dd`, '' for none
interface DatesDraft { total: number | null; deadline: string; rows: DateRow[] } // no rows: the plain form
type DatesState =
  | { kind: 'fits' } | { kind: 'missing'; count: number } | { kind: 'over'; count: number }
  | { kind: 'sum'; total: number };                                              // the total was left empty
function datesState(draft: DatesDraft): DatesState;
function rowProblem(draft: DatesDraft, key: string): 'quantity' | 'date' | 'repeat' | null;
function datesBody(draft: DatesDraft): { quantity: number; deadline: string | null; earlier: { day: string; quantity: number }[] } | null;
function draftOf(order: Order): DatesDraft;
```

`datesBody`: rows in time order; when they add up, the last row becomes `deadline`; when something is missing, `deadline` is null and every row is earlier; null while anything refuses to be saved. One row that holds the whole total is an order with one date.

- [ ] Failing tests of the pure functions with 1000/100/900: missing 900, over by 50 with 950, sum 1050 with an empty total, repeat of a day, rows typed late date first, one row of 1000, a round trip through `draftOf`.
- [ ] Failing form tests: a plain order sends the same body as before plus `earlier: []`; **Split by dates** moves the typed deadline into the first row and leaves its quantity empty; **Add a date** adds an empty row; "900 missing" shows and saving sends `deadline: null`; "50 too many" stops saving; removing the last row brings back one empty deadline field; an order with dates opens with its total typed.
- [ ] Implement. The section **How many and when** holds the quantity and the deadline; **Customer and deadline** becomes **Customer**. The states follow `docs/design/order-dates/form-b.uk.1240.png`.
- [ ] Run, `pnpm i18n:extract`, fill the Ukrainian texts, `pnpm i18n:check`, commit `feat(web): split an order by dates in its form`.

### Task 5: The order page, the list and the other places

**Files:** modify `OrderDetail.tsx`, `OrdersView.tsx`, `OrderLate.tsx` and a new `OrderDatesView.tsx` in `packages/web/src/features/production/`; `features/queues/{RowLine,RowDialog,PutIntoQueueDialog}.tsx`; `packages/api/src/routes/print-start.ts` (`Need.deadline`); `packages/core/src/questions/facts/orders.ts`; their tests.

**Consumes:** `Order.dates`, the forecast's `dates`. **Produces:** `nearestDeadline(order: Order): string | null` and `laterDates(order: Order)` in `orderDates.ts`; the view is kept in `localStorage` under `pb.orderView`, as `features/queues/bars/viewMemory.ts` does, `short` by default.

- [ ] Failing tests: an order with one date shows no switch; one with two shows **In short** with "40 of 1000 kits made" and no dates; **By dates** shows "40 of 100" and "0 of 900", each with its forecast, and the column "Missing for 28 Dec" with 0 and 36; the choice survives a remount; a late first date is named in both views; the header chip and the list show 28 December, the list with a plus whose name lists 31 January; once the first date is covered they show 31 January without a plus; a covered order with an open rest shows a dash; the picker's `Need.deadline` and the AI's facts name the nearest date, and the facts list every date with what is made.
- [ ] Implement, run, translate. Commit `feat(web): show how each date of an order is doing`.

### Task 6: Documentation, a look at the screens, the first pull request

- [ ] `docs/user/{en,uk}/daily-work/orders.md`: the form, the two views, the list, spares per date; stamps. New shots `order-form-dates` and `order-dates`, retaken shots of the pages that changed, with `pnpm docs:screenshots --only <shot>`.
- [ ] The main spec: {12.4at} points to the design, {12.4as} says that groups wait.
- [ ] Render the form in its four states, the page in both views and the list at 1728, 1440, 390 and 375 in both languages against the simulator, and run the Review section of the style guide on them. Fix what it finds. Stop the servers and browsers.
- [ ] Rebase on `origin/main`, next free migration number, `pnpm docs:schema`, `pnpm api:generate`, `pnpm check:changed`. Open the pull request; the coordinator runs the full check and merges.

### Task 7: The player takes the missing part first

**Files:** create `packages/core/src/player/dates.ts` and `dates.test.ts`; modify `packages/core/src/queues.ts`, `packages/core/src/player/{candidates,player,together,choose,explain,model,fixtures}.ts`, `packages/db/src/queues.ts`, `packages/api/src/scheduler-decisions.ts`, `packages/web/src/features/scheduler/{decisionText,DecisionLogPage}.tsx`; tests `player.test.ts`, `together.test.ts`, `choose.test.ts`, `alike.test.ts`, `forecast.test.ts`, `explain.test.ts`.

**Produces:**

```ts
// OrderCounter: set only for an order with several dates, in time order, `needed` as in DateProgress.
dates?: ReadonlyArray<{ deadline: Date | null; needed: number }>;
type GroupPick = 'missing_part' | 'least_idle';
// DecideInput: by queue id; a queue left out follows 'missing_part'.
groupPick?: ReadonlyMap<string, GroupPick>;
/** Drops the candidates of an order that make nothing its nearest date lacks, when another one does. */
function missingFirst(candidates: Candidate[], input: DecideInput, left: RowLeft):
  { kept: Candidate[]; dropped: Candidate[]; lackingBy: Map<string, Date> };       // by order id
/** `candidatesOf` with `missingFirst` applied, for the player and its wait; the list order does not use it. */
function playerCandidates(printer: DecidePrinter, input: DecideInput, left: RowLeft): CandidateSet;
// LostCandidate.why gains 'not_for_date' and 'more_kits_made'; StartDecision gains `lackingBy: Date | null`.
```

A candidate's rank is the first date for which a part its plate makes is lacking: `needed of the date − (needed − left of the order now) > 0`. Per order, the candidates of the lowest rank stay. In `commonEnd` the filter runs for each printer with the `left` of that window, before the window's own filter, so a plate given out in the window counts.

The tie: `nearest` takes the first of the tied by row and variant order; when that one is from an order, it takes among the tied of the same order the one with the smallest `(needed − left) / needed` of its least made part. The others keep `later_in_order`, those of the same order with more made get `more_kits_made`. This holds for both values of the setting.

- [ ] Failing tests with the cat farm's fixtures, order "wands" with 100 needed by 28 December of 1000, 200 handles made:
  - clips are started although handles land in a planned visit and clips do not; with `least_idle` handles are;
  - a printer that takes handles only starts handles;
  - 24 clips missing and two printers ready together: one plate of clips, one of handles, by rule 1, by the common end and one by one;
  - 24 clips missing and printing already: today's choice;
  - a row of another order and one outside orders win or lose against the kept candidates as without dates, and a lower group is not reached;
  - a missing part nobody makes in the group: the order's candidates are ranked by the next dates they lack;
  - an order with one date drops nothing;
  - tie: clips at 40 of 1000 beat handles at 200 of 1000 although their row stands second; with rows of two orders and of none, every permutation of the candidates gives the same choice;
  - the wait for the visit counts one plate as no choice when the filter leaves one;
  - `alike.test.ts` compares the shortcut with the plain run on an order with dates;
  - the forecast plays clips first and then handles;
  - the sentence: "Mittens takes Feather clips x24 from Day: the order lacks its parts for 28 December; it ends at 11:45, …", and none of it when nothing dropped out.
- [ ] Implement; `readRows` fills `dates` from `dateProgress` when there are two or more. The queue row and the outside scheduler's request in the API do not change.
- [ ] Run the player's files, the db queue tests and the web's scheduler tests; `pnpm api:generate`; translate. Commit `feat: print the part an order lacks for its nearest date first`.

### Task 8: Settings for a queue

**Files:** create `docs/adr/<next>-settings-on-a-queue.md` with its line in the README, `packages/db/src/migrations/<next>-queue-settings.ts`; modify `packages/core/src/settings.ts`, `packages/db/src/{settings,database,queues,locations,printers}.ts`, `packages/api/src/routes/{settings,setting-overrides}.ts`, `packages/api/src/{settings,player-input}.ts`; tests beside them.

**Produces:** the scope `queue`, more specific than `location`, in `SPECIFICITY`, `SettingContext` and `OverrideLevel`; the setting `groupPick` (`choice` of the two values, default `missing_part`, scopes farm, location, queue), in the farm-only list for people; `SettingsRepository.queueOverrides(queueIds): Promise<Map<string, Partial<PrinterSettings>>>`; `GET` and `PUT /api/settings/queue/:id`, read with `queues.view` and written with `queues.manage`; `player-input.ts` resolves `groupPick` for every queue a printer walks, a printer's own queue through the printer's location.

- [ ] Failing tests: the queue's value beats the location's, which beats the farm's, and `from` says which; `null` clears it; an unknown queue answers 404; any other setting on a queue answers `not_overridable_setting`; without the permission 403; removing a queue, a location or a printer removes the values of its queues; a new location's Night has `least_idle` and its other queues nothing; the migration gives it to every queue with the preset `night`, not to one a person named Night, and widens the level constraint and its description; `player-input` hands the player each queue's value.
- [ ] Implement, run, `pnpm docs:schema`, `pnpm api:generate`. Commit `feat: let a queue hold settings of its own`.

### Task 9: The setting on the screens

**Files:** create `packages/web/src/features/settings/GroupPickField.tsx`; modify `SchedulerSettings.tsx`, `SettingLevels.tsx` (the queue's icon and words), `texts.ts`, `farmSettingsKeys.ts`, `features/locations/LocationDialog.tsx`, `features/queues/QueueDialog.tsx`; tests beside them.

`GroupPickField` takes `value: GroupPick | null`, `inherited?: { value: GroupPick; from: 'farm' | 'location' }` and `onChange`; without `inherited` (the farm) it has two choices, with it a third, "As in the location" or "As on the farm", which names the value there. The description and the lines under the choices are those of the spec and `docs/design/order-dates/queue-dialog.uk.390.png`. A new queue shows the field and stores it after the queue is made; when that second request fails the dialog says so and the queue stays.

- [ ] Failing tests: the queue dialog shows Night with **Less idle time** chosen and Day with "As in the location"; saving sends the setting only when it changed; choosing "As in the location" sends null; the same for a location and for the farm.
- [ ] Implement, run, translate, commit `feat(web): choose what a queue takes from a group first`.

### Task 10: Documentation, a look at the screens, the second pull request

- [ ] `docs/user/{en,uk}/daily-work/queues.md` (the setting) and `scheduler.md` (the rule, with the example of handles and clips), stamps, the shots of the queue dialog.
- [ ] A farm in the simulator with one order of two dates, played with both values: look at the decision log's sentence, the queue, location and farm forms at the four widths in both languages, and run the style guide's Review.
- [ ] Rebase, next free migration number, generated files, `pnpm check:changed`. A fresh reviewer reads the branch. Open the pull request.
