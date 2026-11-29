# Scheduler rethink stage 7: outside schedulers and a scheduler per queue

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let every queue name the scheduler that picks its plates, the simple player or a scheduler
that runs outside the server through the API, under the same checks, log and forecast; turn the farm
switch into "Auto: on | off".

**Architecture:** The walk of the queues moves out of the player into a farm-level `farmDecide` in
core, which hands each printer to the scheduler of the first open queue it reaches. The server's
`SchedulerRuntime` (today's `PlayerRuntime`) asks the player in process and opens decision requests for
outside schedulers, which answer over REST; every answer goes through the same check, log and start.
The forecast plays `farmDecide` forward; outside queues are played in list order first and corrected
in rounds of imagined situations their scheduler answers in batches.

**Tech Stack:** TypeScript on Node 24, Fastify with TypeBox, Kysely on PostgreSQL, vitest, React with
TanStack Query and Lingui.

**Spec:** `docs/superpowers/specs/2026-11-23-scheduler-rethink-design.md`, section {11.6} (with {11.2},
{11.3}, {11.4}, {10.2}, {17} stage 7 and calls 24 to 36 of section 19). ADR 0005 for extensions.

## Global Constraints

- Domain code takes time from a `Clock`; no `Date.now()` or `new Date()` in package sources.
- Failing test first; cats and cat toys in every example, fixture and doc (Whiskers, Mittens, Ginger,
  wand handles, scratching posts, laser mice).
- New tables and columns get `describeTable` in their migration; `pnpm docs:schema` after it. The
  migration takes the next free number on `origin/main` at PR time (0129 today).
- Every new endpoint is described in OpenAPI; `pnpm api:generate` after route changes.
- Every new message has a Ukrainian translation (`pnpm i18n:extract`); UI Ukrainian uses «ви».
- UI follows `docs/design/style-guide.md` and its Review section on rendered screens.
- Tests: only the touched files and their neighbours, `source ~/.nvm/nvm.sh && nvm use`, then
  `nice -n 19 pnpm exec vitest run <files> --maxWorkers=1`; typecheck only the touched package; the
  coordinator runs the full `pnpm check`.
- A server this work runs sets `PB_PRINT_WRITE_HOSTS=127.0.0.1` with its own database and port; outside
  schedulers in tests talk only to it. Never the live farm.
- The reserved scheduler id is `player`; outside ids match `^[a-z0-9][a-z0-9-]{1,62}$`.
- Times the spec pins: imagined situations are asked for the first 2 days of the forecast; at most 4
  rounds or 10 s per forecast; a single imagined situation gets 10 s.
- Stage 7 leaves `notif-tail`'s files alone (`visit-*`, `repeat*`, `shift-end-questions*`, the bots'
  message files) except the switch announcement text in `packages/channel-kit/src/messages.ts`.

## Review Focus

1. A printer started by hand while its outside request is open: a late answer is dropped with
   `not_waiting`, never a second start (Task 8).
2. The token of the scheduler a queue uses is revoked: the queue keeps its scheduler, its printers wait,
   the farm page names it; a new token can take the id over (Tasks 7, 8).
3. Two printers of one answer take the last plate a row needs: the second is dropped with `row_done`
   (Task 8).
4. An answer naming a row of another queue, an unknown id or a malformed body: a 400 for the shape, a
   dropped decision with `wrong_queue` or `row_gone` for ids (Task 8).
5. The switch goes off while a request is open: the request closes and a late answer is dropped with
   `off` (Task 8).

## Pull requests

1. This plan and the spec changes, docs only.
2. Stage 7, Tasks 1 to 13, stacked on PR 1.
3. Pausing a queue, a row, a plate or a part in a queue: designed with the owner when it starts (one
   question per message), its own plan appended here, stacked on PR 2.

---

### Task 1: Data: a scheduler per queue, outside registrations, the switch's values

**Files:**
- Create: `packages/db/src/migrations/0129-queue-schedulers.ts`, `packages/db/src/migrations/queue-schedulers.test.ts`
- Create: `packages/db/src/outside-schedulers.ts`, `packages/db/src/outside-schedulers.test.ts`
- Modify: `packages/db/src/queues.ts` (row mapping of `scheduler_id`), `packages/db/src/index.ts`
- Modify: `packages/core/src/queues.ts` (`Queue.schedulerId`), `packages/core/src/settings.ts` (`SCHEDULER_MODES = ['off', 'on']`)
- Modify: `docs/schema.md` (generated)

**Interfaces:**
- Produces: `Queue.schedulerId: string` (default `'player'`); `QueueRepository.setScheduler(queueId: string, schedulerId: string): Promise<Queue>`; `QueueRepository.moveScheduler(from: string, to: string): Promise<string[]>` (queue ids moved).
- Produces: `OutsideSchedulerRepository` with `register(input: { id: string; name: string; tokenId: string; imagines: boolean }, at: Date): Promise<OutsideScheduler>`, `get(id)`, `list()`, `remove(id)`, `seen(id, at)`; `OutsideScheduler = { id; name; tokenId: string | null; imagines: boolean; registeredAt: Date; lastSeenAt: Date | null }`.
- Produces: `SchedulerModeSetting = 'off' | 'on'`.

- [ ] **Step 1: Write the failing migration test** `queue-schedulers.test.ts`: after `up`, a new queue has `scheduler_id = 'player'`; a settings row `schedulerMode = 'player'` reads `'on'`; mode-change history rows `player` read `on`; `outside_schedulers` exists with `token_id` set null when its token is deleted; `down` turns `on` back into `player` and drops the column and table.
- [ ] **Step 2: Run it to see it fail**: `nice -n 19 pnpm exec vitest run packages/db/src/migrations/queue-schedulers.test.ts --maxWorkers=1`, expected FAIL (no migration).
- [ ] **Step 3: Write the migration.** `queues.scheduler_id text not null default 'player'`; table `outside_schedulers (id text primary key, name text not null, token_id uuid references api_tokens(id) on delete set null, imagines boolean not null, registered_at timestamptz not null, last_seen_at timestamptz)`; rewrite `player` to `on` in the settings value and the switch history (and their check constraints, if any); `describeTable` for the table and the new column.
- [ ] **Step 4: Write the failing repository tests** `outside-schedulers.test.ts`: register then `get`; registering an id bound to another live token throws `OutsideSchedulerTaken`; the same id with the old token revoked rebinds; `remove` deletes. In `packages/db/src/queues.test.ts`: `setScheduler` and `moveScheduler('longest-plate-first', 'player')`.
- [ ] **Step 5: Implement** the repository and queue methods; export from `packages/db/src/index.ts`.
- [ ] **Step 6: Run** the three test files and `pnpm --filter @plastic-barrel/db typecheck`; expected PASS. Run `pnpm docs:schema`.
- [ ] **Step 7: Commit** `feat(db): a scheduler per queue and outside scheduler registrations`.

### Task 2: The switch says on and off

**Files:**
- Modify: `packages/api/src/scheduler-mode.ts`, `packages/api/src/routes/scheduler-mode.ts`, their tests
- Modify: `packages/channel-kit/src/messages.ts` (switch announcement: "Auto starts on" / "off")
- Modify: `packages/core/src/settings.test.ts`, `packages/api/src/routes/settings.ts` (allowed values)

**Interfaces:**
- Consumes: `SchedulerModeSetting` of Task 1.
- Produces: `PUT /api/scheduler/mode` with `{ mode: 'on' | 'off' }`; `scheduler_mode` stream message unchanged in shape.

- [ ] **Step 1: Failing tests**: `routes/scheduler-mode.test.ts` switches to `on` and back, refuses `player` with 400; the announcement text for `on` is "Auto starts are on (since 21:00, tabby)" in the channel-kit message test.
- [ ] **Step 2: Run, see them fail.**
- [ ] **Step 3: Implement** the value change through the switch, the route schema and the messages (en and uk).
- [ ] **Step 4: Run** `scheduler-mode.test.ts`, `routes/scheduler-mode.test.ts`, `routes/settings.test.ts`, the channel-kit messages test; PASS.
- [ ] **Step 5: Commit** `feat: the scheduler switch turns auto starts on and off`.

### Task 3: The farm walks the queues

**Files:**
- Create: `packages/core/src/player/walk.ts`, `packages/core/src/player/walk.test.ts`
- Modify: `packages/core/src/player/candidates.ts` (use `walk.ts`; start `passedOver` from `printer.walked`), `packages/core/src/player/model.ts`, `packages/core/src/player/index.ts`

**Interfaces:**
- Produces:
  ```ts
  /** The first open queue of a printer's walk from `from` on, and the queues passed over before it. */
  export function walkFrom(printer: DecidePrinter, input: DecideInput, left: RowLeft, from?: string):
    { queueId: string; passedOver: PassedQueue[] } | { queueId: null; passedOver: PassedQueue[]; why: NothingWhy };
  /** The queue's candidates for the printer in every group, with their group numbers. */
  export function queueCandidates(queue: Queue, printer: DecidePrinter, input: DecideInput, left: RowLeft): Candidate[];
  ```
- Produces: `DecidePrinter.walked?: PassedQueue[]` (the queues the farm passed over before the ones in `queueIds`).
- Produces: `DecideInput.queues` values carry `schedulerId` (from Task 1).

- [ ] **Step 1: Failing tests** in `walk.test.ts` on `fixtures.ts` (cat farm): Whiskers with Manual empty, Day closed by `ends: 'here'` after presence ends, Night open gives `{ queueId: night, passedOver: [manual empty, day conditions] }`; `from: night` skips Manual and Day; a printer whose rows are all taken gets `why: 'taken'`.
- [ ] **Step 2: Run, see them fail.**
- [ ] **Step 3: Move** `judge` and `nothingWhy` from `candidates.ts` into `walk.ts` as `walkFrom` and `queueCandidates`; `candidatesOf` keeps its signature and result, built from them, with `passedOver` starting from `printer.walked ?? []`.
- [ ] **Step 4: Run** `packages/core/src/player/*.test.ts`; every existing test passes unchanged.
- [ ] **Step 5: Commit** `refactor(core): the walk of the queues stands apart from the player`.

### Task 4: `farmDecide` hands each printer to its queue's scheduler

**Files:**
- Create: `packages/core/src/player/farm-decide.ts`, `packages/core/src/player/farm-decide.test.ts`, `packages/core/src/player/list-order.ts`, `packages/core/src/player/list-order.test.ts`
- Modify: `packages/core/src/player/model.ts`, `packages/core/src/player/index.ts`

**Interfaces:**
- Consumes: `walkFrom`, `queueCandidates` (Task 3); `decide`, `player` (existing).
- Produces:
  ```ts
  /** What a scheduler says for the printers handed to it: decisions now, or later (an outside one). */
  export type PickAnswer = { kind: 'now'; decisions: Decision[] } | { kind: 'later' };
  export type Pick = (schedulerId: string, input: DecideInput) => PickAnswer;
  export interface FarmDecision {
    decisions: Decision[];
    /** Printers handed to a scheduler that answers later, with the queue each reached. */
    pending: Array<{ printerId: string; schedulerId: string; queueId: string; passedOver: PassedQueue[] }>;
  }
  export function farmDecide(input: DecideInput, pick: Pick, declined?: ReadonlyMap<string, ReadonlySet<string>>): FarmDecision;
  /** The list-order stand-in: in each printer's queue, the first candidate of the first group. */
  export const listOrder: Scheduler; // id 'list-order', never stored on a queue
  ```
- Algorithm: rounds. Each round walks every undecided eligible printer (the `eligible` rule of `player.ts`, moved and exported) from the queue after the last it was declined at; `declined` maps printer id to queue ids an outside scheduler answered "nothing" for since the last minute tick. Printers are grouped by the `schedulerId` of the queue they reached; each group is one `pick` call with `printers` narrowed to the group, each printer's `queueIds` set to `[reached]` and `walked` to its passed-over list. A `nothing` decision whose `why` is not `no_queues` sends its printer on to the next round from the next queue; starts count against rows (`RowLeft`) before the next round; the loop ends when a round decides nothing new. The final `nothing` of a printer carries the whole walk in `passedOver`.

- [ ] **Step 1: Failing equivalence test** in `farm-decide.test.ts`: on every input of `player.test.ts` and `alike.test.ts` fixtures (all queues on `player`), `farmDecide(input, (id, i) => ({ kind: 'now', decisions: player.decide(i) })).decisions` equals `decide(input)` (same printers, rows, plates, rules, sentences).
- [ ] **Step 2: Failing behaviour tests**: Night on `longest-plate-first` returning `later` leaves Whiskers in `pending` with `queueId: night`; a `nothing` from Night's scheduler walks Whiskers on to The rest on the player; Whiskers and Mittens ready together at Day and Night, both on the player, go to one `pick` call; a start in round 1 that takes a row's last parts makes the next printer walk past it (`taken`).
- [ ] **Step 3: Failing test** in `list-order.test.ts`: picks the first row's first fitting variant of the first group, sentence "Whiskers takes Wand handles x10 from Night in list order."
- [ ] **Step 4: Implement** `farmDecide` and `listOrder`.
- [ ] **Step 5: Run** `packages/core/src/player/*.test.ts`; PASS.
- [ ] **Step 6: Commit** `feat(core): the farm walks the queues and asks each queue's scheduler`.

### Task 5: The forecast asks each queue's scheduler

**Files:**
- Modify: `packages/core/src/player/forecast.ts`, `packages/core/src/player/forecast.test.ts`

**Interfaces:**
- Consumes: `farmDecide`, `listOrder` (Task 4).
- Produces:
  ```ts
  /** An imagined situation: what an outside scheduler would pick for one printer at a moment of the forecast. */
  export interface Situation { key: string; schedulerId: string; at: Date; printerId: string; queueId: string; input: DecideInput }
  export interface ForecastInput { /* existing */ pick: Pick; answers?: ReadonlyMap<string, Decision>; imagineUntil: Date }
  export interface Forecast { /* existing */ situations: Situation[]; listOrdered: Set<string> /* keys of starts in list order */ }
  ```
- Each step calls `farmDecide` with a pick that answers `player` in process and, for an outside scheduler, takes `answers.get(situation.key)` when present, else `listOrder` and records the situation (before `imagineUntil` only). `Situation.key` is `${printerId}@${at.toISOString()}#${queueId}` plus a hash of the queue's `RowLeft`, so a situation changed by an earlier answer gets a new key.

- [ ] **Step 1: Failing tests**: with all queues on the player the forecast equals today's on the existing forecast fixtures; with Night on an outside scheduler and no answers, Night's starts are the list order, each recorded as a situation before `imagineUntil` and none after; given an answer for the first situation that picks another variant, the replay uses it and the situations after it get new keys.
- [ ] **Step 2: Run, see them fail. Step 3: Implement. Step 4: Run** `forecast.test.ts`; PASS.
- [ ] **Step 5: Commit** `feat(core): the forecast asks each queue's scheduler`.

### Task 6: The input as data

**Files:**
- Create: `packages/api/src/scheduler-request-input.ts`, `packages/api/src/scheduler-request-input.test.ts`
- Modify: `packages/api/src/player-input.ts` (keep the printer's blocks, spool grams, takes per row as data beside the functions)

**Interfaces:**
- Produces: `RequestInputSchema` (TypeBox) and `requestInputOut(snapshot: PlayerSnapshot, asked: Array<{ printerId: string; queueId: string }>, checks: CandidateChecks): Promise<RequestInputOut>`, with: `now`; `printers[]` (id, name, locationId, placeId, profileId, tags, coolingS, startS, queueIds, spools with spoolId, filamentId and remainingG, blocks `[{ from, to }]` for 8 days, `takesRowIds`); `asked[]` (printerId, queueId, `walked`, `candidates[]`: rowId, plateId, versionId, group, rowIndex, variantIndex, printAt, endsAt, readyAt, `fits: true | { refusal }`, `conditions: true | { why }`); `queues[]` with rows (ids, orderId, plateIds, group, position, progress) and `schedulerId`; `plates[]` (id, name, versionId, profileId, requiredTags, printS, filamentG, yields by part id); `orders[]` (id, customerId, state); `locations[]` (id, zone, presence, presenceEnd, visits, toleranceS, intervalS, waiting `[{ printerId, readyAt }]`).
- `CandidateChecks.startRefusal(printerId, versionId)` wraps `versionRefusals` of `start-checks.ts`.

- [ ] **Step 1: Failing tests**: the input for Whiskers at Night carries every id the spec lists; no value is a function (`JSON.parse(JSON.stringify(out))` equals `out`); a plate under a block that does not fit reads `fits: { refusal: 'print_blocked' }`; a plate ending after presence in a `here` queue reads `conditions: { why: 'ends_after_presence' }`.
- [ ] **Step 2: Run, see them fail. Step 3: Implement. Step 4: Run** the test and `player-input` neighbours; PASS.
- [ ] **Step 5: Commit** `feat(api): a scheduler's input as data`.

### Task 7: Registration and the permission `scheduler.decide`

**Files:**
- Create: `packages/api/src/routes/schedulers.ts`, `packages/api/src/routes/schedulers.test.ts`
- Modify: `packages/api/src/permissions.ts` (new permission; no built-in role in `packages/core/src/builtin-roles.ts` holds it), `docs/api/permissions.md`, `packages/api/src/app.ts`, `packages/api/src/routes/queues.ts` (scheduler field on queue update)

**Interfaces:**
- Produces: `PUT /api/schedulers/{id}` `{ name: string (1..60), imagines: boolean }` (needs `scheduler.decide`, binds to the calling token, 409 `scheduler_taken`, 400 for a session login or the id `player`); `GET /api/schedulers` (`queues.view`: the player and every registration, `{ id, name, builtIn, imagines, lastSeenAt, waitingSince }`); `DELETE /api/schedulers/{id}` (`scheduler.mode`; moves its queues to the player, sends `queue_changed` for each). Queue update takes `schedulerId` (`queues.manage`, or `prints.start` for a printer's own queue), 400 `unknown_scheduler`.

- [ ] **Step 1: Failing tests**: a token with only `scheduler.decide` registers `longest-plate-first`; a second token gets 409 until the first is revoked; a cookie session gets 400 `token_needed`; `scheduler.decide` reads no printer (`GET /api/printers` 403); removing moves Night back to the player; setting Night's scheduler to an unknown id is 400.
- [ ] **Step 2: Run, see them fail. Step 3: Implement. Step 4: Run** the route tests and `packages/api/src/permissions.test.ts`; PASS.
- [ ] **Step 5: Commit** `feat(api): outside schedulers register with their own permission`.

### Task 8: The runtime asks every scheduler alike

**Files:**
- Rename: `packages/api/src/player-runtime.ts` → `packages/api/src/scheduler-runtime.ts` (and its test), class `SchedulerRuntime`
- Create: `packages/api/src/outside-requests.ts`, `packages/api/src/outside-requests.test.ts`, `packages/api/src/routes/scheduler-requests.ts`, `packages/api/src/routes/scheduler-requests.test.ts`
- Modify: `packages/api/src/player-check.ts` (four new refusals), `packages/api/src/events.ts` (`scheduler_request`), `packages/api/src/app.ts`, `docs/api/events.md`, `docs/api/errors.md`

**Interfaces:**
- Consumes: `farmDecide` (Task 4), `requestInputOut` (Task 6), registrations (Task 7).
- Produces: `OutsideRequests` with `open(schedulerId, printers: Array<{ printerId; queueId; passedOver }>, at): Request`, `current(schedulerId): Request | null`, `waitingSince(schedulerId): Date | null`, `closeAll()`; `Request = { id; schedulerId; at; printers; imagine: false }`.
- Produces: `GET /api/scheduler/request` (`scheduler.decide`; the caller's scheduler's open request with its input, or `{ request: null }`); `POST /api/scheduler/decisions` `{ requestId, decisions: Array<{ printerId, kind: 'start', rowId, plateId, sentence } | { printerId, kind: 'nothing', sentence }> }` answering `{ outcomes: Array<{ printerId, outcome: 'started' | 'waiting' | 'dropped' | 'walked_on', reason: string | null }> }`; stream `{ type: 'scheduler_request', schedulerId, requestId, printerIds }` to principals with `scheduler.decide`.
- Check refusals added for every scheduler: `wrong_queue` (row not in the queue the printer reached), `tags_missing`, `colour`, `conditions`; outside-only: `not_waiting`, `off`.
- Runtime rules ({11.6d}, {11.6f}): a run opens or replaces the request of each outside scheduler whose printer set or input key changed; the minute tick also replaces it when a printer got `nothing` or waits for a person, carrying unanswered printers; `nothing` from outside adds the queue to that printer's `declined` until the next tick and runs again; waits follow the player's rule; switching off closes every request. The log entry's `scheduler` is the deciding scheduler's id.

- [ ] **Step 1: Run** the renamed `scheduler-runtime.test.ts` unchanged except for the class name; PASS before any change.
- [ ] **Step 2: Failing tests** in `outside-requests.test.ts` and `routes/scheduler-requests.test.ts` (fake clock, cat farm): Whiskers ready at Night on `longest-plate-first` opens one request and announces it; a post starting a Night plate starts it and logs `scheduler: 'longest-plate-first'`; a post naming a Day row is dropped `wrong_queue`; a 14-hour scratching post in a `here` queue at 10:00 is dropped `conditions`; `nothing` walks Whiskers on to The rest and the player starts it; no answer for 3 minutes keeps Whiskers waiting and `waitingSince` is 21:00; Mittens ready at 21:02 replaces the request and carries Whiskers; Review Focus 1, 3, 4 and 5 each as a test.
- [ ] **Step 3: Implement** `OutsideRequests`, the routes, the stream message, the runtime's pick (`player` → `now`; an outside id → open the request, `later`) and the check additions.
- [ ] **Step 4: Run** `scheduler-runtime.test.ts`, `outside-requests.test.ts`, `routes/scheduler-requests.test.ts`, `routes/scheduler.test.ts`, `player.e2e.test.ts`; PASS (the e2e line asserting a suggestion while off changes in Task 10).
- [ ] **Step 5: Commit** `feat(api): outside schedulers answer decision requests under the server's checks`.

### Task 9: Imagined situations and the forecast in rounds

**Files:**
- Create: `packages/api/src/imagined.ts`, `packages/api/src/imagined.test.ts`, `packages/api/src/routes/scheduler-imagine.ts`, `packages/api/src/routes/scheduler-imagine.test.ts`
- Modify: `packages/api/src/player-forecast.ts`, `packages/api/src/forecast-runner.ts` (async rounds), `packages/api/src/time-bars.ts`, `packages/api/src/scheduler-next.ts`, `packages/api/src/queue-outlook.ts`

**Interfaces:**
- Consumes: `Forecast.situations`, `answers` (Task 5), `requestInputOut` (Task 6).
- Produces: `Imagined.ask(schedulerId: string, situations: Situation[], timeoutMs: number): Promise<Map<string, Decision>>`; stream `{ type: 'scheduler_imagine', schedulerId, batchId, count }`; `GET /api/scheduler/imagine/{batchId}` (situations, each with its input as data) and `POST /api/scheduler/imagine/{batchId}` (`{ answers: Array<{ key } & decision> }`), both `scheduler.decide`.
- Produces: `playRounds(runner, snapshot, locationId, options): Promise<Forecast>`: play, collect situations before `now + 2 days` per outside scheduler that `imagines`, ask, replay; stop after 4 rounds or 10 s; the forecast cache key includes the answers.
- Single situations (dialog's next row, tiles' Next, previews of "Put into queue" and the tolerance field) ask with a 10 s timeout and fall back to `listOrder`, marked `listOrder: true` in their answer.
- Time bars answer each start with `listOrder: boolean`.

- [ ] **Step 1: Failing tests**: Night on a scheduler that `imagines`: a fake answerer that picks the longest variant changes Night's starts on the bars within the first two days and leaves list order after; a scheduler that never answers gives the list order after 10 s (fake timers) with `listOrder: true`; one that does not `imagine` is never asked; a fifth round is never started.
- [ ] **Step 2: Run, see them fail. Step 3: Implement. Step 4: Run** the new tests, `player-forecast.test.ts`, `forecast-runner.test.ts`, `routes/queue-forecast.test.ts`, `scheduler-next.test.ts`; PASS.
- [ ] **Step 5: Commit** `feat(api): forecasts ask outside schedulers about imagined situations in rounds`.

### Task 10: Off means no suggestions

**Files:**
- Modify: `packages/api/src/queue-outlook.ts`, `packages/api/src/scheduler-next.ts`, `packages/api/src/time-bars.ts`, `packages/api/src/routes/queue-forecast.ts`, `packages/api/src/player.e2e.test.ts`, their tests

**Interfaces:**
- Produces: with the switch off, `GET /api/printers/{id}/next-row` answers `{ decision: null, off: true }`; `GET /api/scheduler/next` answers `{ decisions: [] }`; the time bars answer runs and blocks with `starts: []`, `visits` from the farm's plan only and `off: true`; queue ends are `null`.

- [ ] **Step 1: Failing tests** for each endpoint with the switch off; change the e2e assertion "With the switch off the dialog still asks the player" to expect no suggestion.
- [ ] **Step 2: Run, see them fail. Step 3: Implement. Step 4: Run** the touched tests; PASS.
- [ ] **Step 5: Commit** `feat(api): with auto starts off nothing suggests`.

### Task 11: Screens

**Files:**
- Modify: `packages/web/src/features/farm/SchedulerSwitch.tsx` (Off | On, confirmation names what starts at once from the player's queues and the outside schedulers' queues as "asks Longest plate first"), `packages/web/src/features/queues/QueueDialog.tsx` (a Scheduler field: the player and the registered schedulers by name), `packages/web/src/features/scheduler/DecisionLogPage.tsx` (the scheduler's name per entry; an outside sentence as it came), `packages/web/src/features/queues/bars/*` (list-order plates marked, legend line "In list order: its scheduler gave no forecast here"), `packages/web/src/features/farm/FarmOverview.tsx` (line "Longest plate first has not answered for Whiskers since 21:00"), `NextRowPanel.tsx` and `PrinterTile.tsx` (nothing while off), `packages/web/src/features/scheduler/queries.ts`, the locale catalogs
- Test: the components' existing tests plus new cases

- [ ] **Step 1: Failing component tests**: the switch shows Off and On; the queue dialog saves `schedulerId`; a log entry shows "Longest plate first"; the farm page shows the waiting line from `GET /api/schedulers`; a tile shows no Next while off.
- [ ] **Step 2: Run, see them fail. Step 3: Implement**, `pnpm i18n:extract`, Ukrainian messages with «ви».
- [ ] **Step 4: Run** the touched tests and `pnpm --filter @plastic-barrel/web typecheck`; PASS. Render the farm page, the queue dialog, the bars and the log at 1728, 1440, 390 and 375 against `pnpm dev:sim` and run the style guide's Review section.
- [ ] **Step 5: Commit** `feat(web): queues pick their scheduler; the switch turns auto starts on and off`.

### Task 12: The example "Longest plate first" and its end-to-end test

**Files:**
- Create: `examples/longest-plate-first/package.json` (`@plastic-barrel/example-longest-plate-first`, private, no runtime dependencies), `examples/longest-plate-first/tsconfig.json`, `examples/longest-plate-first/src/scheduler.ts`, `examples/longest-plate-first/src/main.ts`, `examples/longest-plate-first/README.md`
- Create: `packages/api/src/outside-scheduler.e2e.test.ts`
- Modify: `pnpm-workspace.yaml` (`examples/*`), `packages/api/package.json` (devDependency on the example)

**Interfaces:**
- Produces: `pick(input: RequestInputOut, printerId: string): Answer` (the longest-printing candidate that fits and passes the conditions; sentence "Whiskers takes Scratching post base: at 7 h 10 min the longest plate that fits."), `connect(options: { url: string; token: string; onError(e: unknown): void }): { close(): void }` (register, open `/api/events` with the bearer token, on `scheduler_request` and `scheduler_imagine` read, pick and post; poll `GET /api/scheduler/request` every 30 s as well). `main.ts` reads `PB_URL` and `PB_TOKEN`. Node 24 globals only (`fetch`, `WebSocket`).

- [ ] **Step 1: Failing e2e test** on `printFarm()` listening on 127.0.0.1 with a token holding `scheduler.decide`: the example connects and registers; Night moves to it; Whiskers in auto ready at Night starts the longest plate, the log names `longest-plate-first`; a Night row whose only plate breaks the queue's conditions, answered by a test client posting it directly, is dropped with `conditions` in the decision log; Night moves back to the player and the player starts the next plate; the time bars mark no list order for Night while the example answers imagined situations.
- [ ] **Step 2: Run, see it fail. Step 3: Implement** the example. **Step 4: Run** the e2e test; PASS.
- [ ] **Step 5: Commit** `feat: an example outside scheduler, longest plate first`.

### Task 13: Documentation and the API description

**Files:**
- Create: `docs/schedulers/outside-schedulers.md` (developer guide: token and permission, registration, the request cycle with the stream and polling, the input, answers and their outcomes, refusals, imagined situations and the forecast rounds, the example)
- Modify: `docs/user/en/daily-work/scheduler.md`, `docs/user/uk/daily-work/scheduler.md` (the switch On/Off, a queue's scheduler, the waiting line, list order on the bars, nothing while off), the shots `scheduler-switch` and `farm-next` (and a new `queue-scheduler` shot of the queue dialog in `tools/doc-screenshots/shots.ts`)
- Modify: `packages/sdk/openapi.json` and the client types (generated)

- [ ] **Step 1: Write** the pages (humanizer and avoid-ai-writing skills), `pnpm docs:user --stamp docs/user/uk/daily-work/scheduler.md`.
- [ ] **Step 2: Run** `pnpm api:generate`, `pnpm docs:screenshots --only scheduler-switch --only farm-next --only queue-scheduler`, `pnpm docs:user --check`; PASS.
- [ ] **Step 3: Run** `pnpm typecheck` at the root once.
- [ ] **Step 4: Commit** `docs: outside schedulers and a scheduler per queue`.

## Before the stage 7 pull request

- `tools/player-day` with every queue on the player gives the same starts as on `main` (`node tools/player-day/day.ts 27` on both, compare the start lists).
- Rebase onto `origin/main`, take the next free migration number, rerun the touched tests and shots.

## As built (27 November)

Departures from the tasks above, each for the reason given:

- Task 3, 4: `farmDecide` hands a scheduler the queue a printer reached and the queues right after it
  on the same scheduler, not that one queue. With one queue, the player decided printers that walk on
  after a row ran out in another order than before; with the run of its own queues it walks them as it
  always did. Checked on 200 generated cat farms: the same plates, rows, rules and ends as `decide`.
  Printers handed the same scheduler in the first round are asked together; after that a printer that
  walks on is decided alone, by name.
- Task 5: `answerOf` in core turns an outside answer into a decision and refuses it with the reason;
  the runtime, the forecast and the suggestions share it. `wrong_queue`, `conditions`, `no_fit`,
  `colour`, `print_blocked`, `row_done` and `row_closed` come from it, `tags_missing` is part of
  `no_fit`.
- Task 7: a queue's scheduler is set at `PUT /api/queues/{id}/scheduler`, since the queue update refuses
  every change of Manual and Manual takes a scheduler too.
- Task 8: the runtime keeps its name `PlayerRuntime` to keep the diff small. A dropped answer asks the
  scheduler again at once rather than at the next minute.
- Task 9: no fixed number of rounds; they go on until nothing new comes up or ten seconds pass (spec
  11.6i explains why four rounds were too few). `playRounds` is `playLocation` with an `imagine`
  argument.
- Task 10: the time bars answer `off: true` with no starts; the next row answers `off` too.
- Task 11: the scheduler of a queue is a dialog of its own under the queue's menu (**Scheduler**),
  shown once an outside scheduler has registered; the queue's line says who picks its plates.
- Task 12: the example lives in `examples/` as a workspace package without dependencies; the
  end-to-end test also checks that a request reaches it through the stream alone.
- Task 13: the new shot `queue-scheduler` was not taken; the dialog appears only with a registered
  outside scheduler, which the shot set-up does not have.
- `tools/player-day` on main and on this branch: the same plates, printers, rules and visits; three
  starts on three occasions came a minute earlier on the branch (Tom idle 2 minutes instead of 4).

## PR 3: pauses and split rows (27 November)

Designed with the owner on 27 November; spec section 11.7. Built on the stage 7 branch:

- Migration 0130 `pauses` (queue, row, part, product; `until` or none); `PauseRepository`.
- Core: `DecideInput.paused`; the walk passes a paused queue over (`paused`) and skips paused rows, rows
  of a paused part and rows of orders for a paused product; `plateRefusal` answers `paused`, so the
  check refuses it for every scheduler; a pause with an end lifts at that end in the forecast too.
- API: `GET /api/pauses`, `PUT`/`DELETE /api/pauses/{kind}/{id}`, `POST /api/queue-rows/{id}/split`;
  rows carry `productId`.
- Web: the queue's and the row's menus, the pause dialog (until resumed or a day and time), the split
  dialog, the pause lines on rows and queues.
- Docs: `docs/user` queues page, en and uk.

