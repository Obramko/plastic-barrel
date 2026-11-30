# Print block notifications that close: design and plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A notification that a print block was set or changed closes by itself when that block is
lifted or runs out, the way the clearing hold notifications already close.

**Architecture:** A notification stores the block it is about in a new `block_id` column. The api's
`PrintBlocks` tells the farm runtime which blocks are open each time it reads them. A pure function in
core decides which block notifications no longer hold, and the farm runtime closes them through the
closing path that PR #78 built. Design and plan share this file because the task is small (contributor
agent workflow design, "What can become an issue").

**Tech Stack:** TypeScript, Kysely and PostgreSQL, Fastify with TypeBox, tapable hooks, vitest, Lingui.

**Spec:** this file. Background: backlog item {12.4bc} in
`docs/superpowers/specs/2026-10-25-farm-manager-design.md`, the notification cleanup design
`docs/superpowers/specs/2026-10-30-notification-cleanup-design.md` (section 1.3) and its plan
`docs/superpowers/plans/done/2026-10-31-notification-cleanup.md` (ruling R1, which this file replaces).
Print blocks: `docs/superpowers/specs/2026-10-28-scheduler-design.md`, section 5.

**Checked against main at:** `48759fc`

## Global Constraints

- Write the failing test first, then the code.
- Domain code never reads the system time. It takes the `Clock`; the Biome plugin
  `tools/biome/no-direct-time.grit` rejects `Date.now()` and `new Date()` in package sources.
- The new migration takes the next free number on `main` when you open the pull request (`0046` at
  `48759fc`). Every new column gets a description through `describeTable`. Run `pnpm docs:schema` after
  the migration and commit `docs/schema.md` with it.
- Run `pnpm api:generate` after every change to the API schema or to `CLOSE_REASONS`, and commit
  `packages/sdk/openapi.json` and the generated types. Never edit them by hand.
- Web messages go through Lingui: run `pnpm i18n:extract`, then give the new entry its Ukrainian text in
  `packages/web/src/i18n/locales/uk/messages.po`. The Ukrainian UI uses the formal «ви». A print block is
  «блокування друку»; never call it «заборона», which is the clearing hold.
- Examples use cats and cat toys. No Russian. Every commit ends with the `Co-Authored-By` trailer
  (`AGENTS.md`).
- Never connect to a real printer. The simulator and the fakes in the tests are enough.

## What happens today

- The routes in `packages/api/src/routes/print-blocks.ts` announce a block through `tell`, which calls
  `farm.announce(kind, block.note, { recipientIds, toGroupChats })` in `packages/core/src/farm.ts`. The
  notification keeps the note in `reason` and nothing else about the block. The kinds are
  `print_block_set`, `print_block_changed` and `print_block_lifted`.
- `announce` stores the notification but does not remember it as open, and the `print_block_*` kinds
  are not in `CLOSING_KINDS` (`packages/core/src/notification-closing.ts`). So they never close.
- Several blocks can be in force at once, for example "neighbours sleep" every night on the farm and
  "planned power cut" on one location. Without the block id the farm cannot tell which notification
  belongs to the block that was lifted.
- A hold closes its notifications in `settleFarm(open, holdInForce)`: there is at most one hold, so "no
  hold in force" is enough.
- Blocks live in the api, not in the farm runtime. `PrintBlocks` (`packages/api/src/print-blocks.ts`)
  keeps the open blocks in memory. `load()` reads them with `listOpen(now)`: not lifted, and for a
  one-off block not over. Every write calls `changed(blockId)`, which calls `load()`. Deleting a
  location (`routes/locations.ts`) and archiving a printer (`routes/archive.ts`) lift blocks and call
  `changed` too.
- A block runs out only when it is one-off with an end: `timing.kind === 'once'` and `timing.until` is
  set. Weekly blocks and one-off blocks without an end stay until someone lifts them. Nothing in the
  running server notices that a one-off block ran out: `BlockSchedule.start()` is not called in
  production, and `PrintBlocks` reads again only on a write, a settings change or a `GET`.
- The farm runtime runs a timer every `holdCheckMs` (15 s by default) that calls `settleRemoved`,
  `expireHold`, `expireOnMyWay` and `notifyOffline` (`FarmRuntime.start`).
- `main.ts` builds the app, which loads the blocks, before `farm.start()`. `test-app.ts` starts the farm
  first and builds the app after. Both orders must work.

## Design

### Storing the block

A new nullable column `notifications.block_id` (`uuid`, foreign key to `print_blocks.id`, on delete set
null) **[default]**. All three `print_block_*` kinds store it, `print_block_lifted` included, so a client
can tell which block a line is about. Every other kind stores null.

`FarmNotification` (`packages/core/src/hooks.ts`) and `NotificationRecord`
(`packages/db/src/notifications.ts`) get `blockId: string | null`. The API's `Notification` schema
(`packages/api/src/schemas.ts`) and the event stream carry it.

### When they close

| Kind | Closes when | Reason |
|---|---|---|
| `print_block_set`, `print_block_changed` with a block id | that block is no longer open: it was lifted, or it is one-off and its end has passed | `block_ended` **[default]** |
| `print_block_set`, `print_block_changed` without a block id (stored before this change) | no open block has the notification's note (`reason`) | `block_ended` |
| `print_block_lifted` | never | |

A "changed" notification does not close the "set" one of the same block; both stay open until the
block ends, as the hold's "set" and "changed" do **[default]**.

Example. At 18:00 Whiskers sets "neighbours sleep", every night from 22:00 to 07:00, and then a one-off
"planned power cut" on the Cat cafe location until 14:00 tomorrow. Both "set" notifications are open.
Whiskers lifts "neighbours sleep" at 20:00: its "set" notification closes with `block_ended`, the power
cut's stays open, and a new `print_block_lifted` notification arrives as before. At 14:00 the next day
the power cut block runs out and its "set" notification closes within 15 seconds.

While the farm runtime does not know the open blocks yet (between `farm.start()` and the first
`setOpenBlocks` in the test app), it leaves block notifications alone. Otherwise a restart would close
every block notification before the blocks are read.

### Interfaces

In `packages/core/src/notification-closing.ts`:

```ts
/** A print block not lifted and not over, as the closing of its notifications needs it. */
export interface OpenBlock {
  id: string;
  note: string;
  /** When a one-off block runs out by itself; null for a weekly block or one only a person lifts. */
  until: Date | null;
}

/**
 * The open `print_block_set` and `print_block_changed` notifications whose block has ended: lifted,
 * or past its `until`. One stored without a block id closes when no open block has its note. With
 * `blocks` null (not known yet) nothing closes.
 */
export function settleBlocks(
  open: readonly FarmNotification[],
  blocks: readonly OpenBlock[] | null,
  now: Date,
): Closing[];
```

`CLOSE_REASONS` gains `block_ended` (after `hold_ended`). `CLOSING_KINDS` gains `print_block_set` and
`print_block_changed`; update the comment above it, which says block notifications never close.

In `packages/core/src/farm.ts` (`FarmRuntime`):

- `announce(kind, reason, options)`: the third parameter becomes
  `{ recipientIds: string[] | null; toGroupChats: boolean; blockId?: string | null }` **[default]**,
  with the same default as now. It stores `blockId ?? null` and calls `#rememberOpen` on the stored
  notification, as `#notifyHold` does.
- `setOpenBlocks(blocks: readonly OpenBlock[]): Promise<void>`: keeps the list and settles the farm's
  notifications.
- `settleBlocks(): Promise<void>`: settles the farm's notifications against the kept list and the
  clock, so a one-off block that ran out closes its notifications. The `holdCheckMs` timer in `start()`
  calls it next to `settleRemoved`. Tests call it after moving the fake clock.
- `#settleFarmNotifications` closes `settleFarm(...)` and `settleBlocks(open, this.#openBlocks, now)`
  together.

In `packages/api/src/print-blocks.ts`: `PrintBlocks.load()` calls
`this.#farm.setOpenBlocks(...)` after it reads the blocks, with `until` set to `timing.until` for a
one-off block and null for a weekly one. The `farm` dependency's `Pick<FarmRuntime, ...>` grows by
`setOpenBlocks`.

In `packages/api/src/routes/print-blocks.ts`: `tell` passes `blockId: block.id` to `announce`.

## Tasks

### Task 1: Store the block on a notification

**Delegate:** haiku. One nullable column and one repository field, shaped like the hold columns next to
it.

**Files:**
- Create: `packages/db/src/migrations/0046-notification-block.ts`
- Modify: `packages/db/src/migrations.ts` (import and register `'0046-notification-block'`)
- Modify: `packages/db/src/database.ts` (`NotificationsTable.block_id: string | null`)
- Modify: `packages/db/src/notifications.ts` (`NotificationRecord.blockId`, `add` takes an optional
  `blockId`, `toRecord` reads it)
- Modify: `docs/schema.md` (generated)
- Test: `packages/db/src/notifications.test.ts`

- [ ] **Step 1:** In `packages/db/src/notifications.test.ts`, inside `describe('NotificationRepository')`,
  add `it('keeps the print block a notification is about')`. Create a block with
  `PrintBlockRepository.create` (copy the shape of `farmBlock()` in `packages/db/src/print-blocks.test.ts`),
  add a `print_block_set` notification with `blockId` set to it and a `print_finished` one without.
  Expect `list(...)` and `open(['print_block_set', 'print_finished'])` to return `blockId` equal to the
  block's id for the first and `null` for the second.
- [ ] **Step 2:** Run `pnpm db:up`, then `pnpm exec vitest run packages/db/src/notifications.test.ts`.
  Expected: the new test fails (a type error on `blockId` or `blockId` undefined).
- [ ] **Step 3:** Write the migration. `up` adds `block_id uuid references print_blocks(id) on delete
  set null` to `notifications`, then calls `describeTable(db, 'notifications', 'Events shown in the
  notification centre and sent to channels.', { ... })` with two columns:
  - `block_id`: "For the print_block_* kinds: the block the notification is about, so the set and
    changed ones close when that block is lifted or runs out; null for other kinds and for block
    notifications stored before it was recorded."
  - `closed_reason`: the text from `0045-notification-closing.ts` with `block_ended` added after
    `hold_ended`.

  `down` drops the column. Register the migration, then update `database.ts` and `notifications.ts`.
- [ ] **Step 4:** Run `pnpm exec vitest run packages/db/src/notifications.test.ts`. Expected: all tests
  pass. Run `pnpm --filter @plastic-barrel/db typecheck`. Expected: no errors.
- [ ] **Step 5:** Run `pnpm docs:schema`. Expected: `git diff --stat docs/schema.md` shows only the
  `notifications` section changed (the new row, the new foreign key line, the `closed_reason` text, and
  `notifications` under "Referenced by" of `print_blocks`).
- [ ] **Step 6:** Commit: `feat(db): store the print block a notification is about`.

### Task 2: Close block notifications in the farm runtime

**Delegate:** strong. The farm runtime is large and keeps open notifications in memory; the start order
(blocks known before or after `start()`) is easy to get wrong.

**Files:**
- Modify: `packages/core/src/notification-closing.ts` (`OpenBlock`, `settleBlocks`, `CLOSE_REASONS`,
  `CLOSING_KINDS`)
- Modify: `packages/core/src/hooks.ts` (`FarmNotification.blockId`)
- Modify: `packages/core/src/farm.ts` (`announce`, `setOpenBlocks`, `settleBlocks`, the timer in
  `start`, `#settleFarmNotifications`, `blockId: null` in `#notify` and `#notifyHold`)
- Modify: `packages/api/src/store.ts` (`addNotification` passes `blockId`; both mappings return it)
- Modify, only to add `blockId: null` to notification literals so the packages typecheck:
  `packages/api/src/events.test.ts`, `packages/api/src/routes/notifications.test.ts`
- Modify: `packages/sdk/openapi.json` and the generated types (`pnpm api:generate`, for the new reason)
- Test: `packages/core/src/notification-closing.test.ts`, `packages/core/src/farm.test.ts`

- [ ] **Step 1:** In `packages/core/src/notification-closing.test.ts`, add `blockId: null` to the
  `notification()` helper and a `describe('settleBlocks')` with these tests. Use blocks
  `{ id: 'b-night', note: 'neighbours sleep', until: null }` and
  `{ id: 'b-cut', note: 'planned power cut', until: <11:00 on the helper's day> }`:
  - `it('keeps the set and changed notifications open while their block is open')`
  - `it('closes the set and changed notifications of a block once it is lifted, and keeps another block's open')`
  - `it('closes them once a one-off block is past its end')` (`now` at or after `until`)
  - `it('closes one stored without a block once no open block has its note')`
  - `it('closes nothing while the blocks are not known')` (`blocks` null)
  - `it('never closes print_block_lifted')`

  All closings carry reason `block_ended`.
- [ ] **Step 2:** In `packages/core/src/farm.test.ts`, inside `describe('closing notifications')`, add
  `blockId: null` to the `stored()` helper and two tests:
  - `it('closes the notifications of a print block when it is lifted or runs out')`. Announce
    `print_block_set` for `b-night` and `b-cut` and `print_block_changed` for `b-night`, each with
    `recipientIds: null`, `toGroupChats: true` and its `blockId`. Call
    `setOpenBlocks([{ id: 'b-night', ... }, { id: 'b-cut', ..., until: 02:00 on the test day }])`:
    nothing closes. Call `setOpenBlocks([b-cut])`: both `b-night` notifications close with
    `block_ended`. Announce `print_block_lifted` for `b-night`: it stays open. Move the clock 2 hours
    and call `farm.settleBlocks()`: the `b-cut` notification closes with `block_ended`.
  - `it('leaves print block notifications open on start until the blocks are known')`. Store a
    `print_block_set` with `blockId: 'b-night'`, one with `blockId: 'b-gone'`, and one with
    `blockId: null` and `reason: 'planned power cut'`, all with `printerId: null` and
    `printerName: ''`. After `setup`, nothing is closed. After
    `setOpenBlocks([{ id: 'b-night', note: 'neighbours sleep', until: null }])`, the `b-gone` one and
    the one without a block close with `block_ended`, and the `b-night` one stays open.
- [ ] **Step 3:** Run
  `pnpm exec vitest run packages/core/src/notification-closing.test.ts packages/core/src/farm.test.ts -t "block"`.
  Expected: the new tests fail.
- [ ] **Step 4:** Build what "Interfaces" describes in core, then the `store.ts` mapping and the test
  literals in `packages/api`.
- [ ] **Step 5:** Run
  `pnpm exec vitest run packages/core/src/notification-closing.test.ts packages/core/src/farm.test.ts`.
  Expected: all tests pass, including the existing hold and `settleFarm` ones unchanged. Run
  `pnpm --filter @plastic-barrel/core typecheck` and `pnpm --filter @plastic-barrel/api typecheck`.
  Expected: no errors.
- [ ] **Step 6:** Run `pnpm api:generate`. Expected: the `closedReason` enum in
  `packages/sdk/openapi.json` gains `block_ended`, and nothing else changes.
- [ ] **Step 7:** Commit: `feat(core): close print block notifications when the block ends`.

### Task 3: Tell the farm which blocks are open

**Delegate:** sonnet. Wiring between two existing services plus an API field; the shape is set above.

**Files:**
- Modify: `packages/api/src/print-blocks.ts` (`load` calls `setOpenBlocks`; the `farm` type)
- Modify: `packages/api/src/routes/print-blocks.ts` (`tell` passes `blockId`)
- Modify: `packages/api/src/schemas.ts` (`Notification.blockId`)
- Modify: `docs/api/events.md` (the notification payload gets `blockId`; the `notificationClosed` enum
  gets `block_ended`; one sentence in the prose that the three `print_block_*` kinds carry `blockId`)
- Modify: `packages/sdk/openapi.json` and the generated types (`pnpm api:generate`)
- Modify: `packages/web/src/test/fixtures.ts` (`blockId: null` in `notification()`)
- Test: `packages/api/src/routes/print-blocks.test.ts`

- [ ] **Step 1:** In `packages/api/src/routes/print-blocks.test.ts`, inside
  `describe('print block routes')`, add:
  - `it('closes the set and changed notifications of a lifted block, and keeps another block's open')`.
    Create "neighbours sleep" (`nightly`) and "planned power cut" (farm scope,
    `timing: { kind: 'once', until: null }`), both with `announce: { recipients: 'admins', groupChats: false }`. Change the
    first with the same announce. Lift the first. Read `GET /api/notifications` as `admin` and expect:
    the first block's `print_block_set` and `print_block_changed` have `blockId` equal to its id and
    `closedReason: 'block_ended'`; its `print_block_lifted` has `closedReason: null`; the second
    block's `print_block_set` has `closedReason: null`. End with `liftAll()`.
  - `it('closes the notifications of a one-off block once it runs out')`. Note `before = t.clock.now()`.
    Create a one-off farm block until one hour from now, announced to admins. Advance `t.clock` by two
    hours and call `await t.farm.settleBlocks()`. Expect its `print_block_set` closed with
    `block_ended`. Put the clock back with `t.clock.set(before)` and end with `liftAll()`.
- [ ] **Step 2:** Run `pnpm exec vitest run packages/api/src/routes/print-blocks.test.ts`. Expected: the
  two new tests fail (`blockId` missing from the response, `closedReason` null).
- [ ] **Step 3:** Make the changes listed under "Files". The `Notification` schema field:
  `blockId: Nullable(Type.String({ format: 'uuid', description: 'The print block, for the print_block_* kinds; null for other kinds and for block notifications stored before it was recorded.' }))`.
- [ ] **Step 4:** Run `pnpm exec vitest run packages/api/src/routes/print-blocks.test.ts packages/api/src/routes/notifications.test.ts packages/api/src/events.test.ts`.
  Expected: all tests pass.
- [ ] **Step 5:** Run `pnpm api:generate`, then `pnpm --filter @plastic-barrel/web typecheck` and
  `pnpm --filter @plastic-barrel/ext-telegram typecheck`. Expected: `openapi.json` gains `blockId` on
  the notification; no type errors after the fixture change.
- [ ] **Step 6:** Commit: `feat(api): close a block's notifications when it is lifted or runs out`.

### Task 4: Say why it closed, and update the specs

**Delegate:** haiku. Two short texts in two languages and two spec edits; every word is given here.

**Files:**
- Modify: `packages/ext-telegram/src/messages.ts` (`CLOSED`: en `block_ended: 'print block ended'`, uk
  `block_ended: 'блокування друку закінчилося'`)
- Modify: `packages/web/src/features/notifications/kinds.tsx` (`useClosedText`:
  `block_ended: t\`the print block ended\``)
- Modify: `packages/web/src/i18n/locales/en/messages.po`, `packages/web/src/i18n/locales/uk/messages.po`
  (`pnpm i18n:extract`, then the Ukrainian text «блокування друку закінчилося»)
- Modify: `docs/superpowers/specs/2026-10-30-notification-cleanup-design.md` (section 1.3 and 4)
- Modify: `docs/superpowers/specs/2026-10-25-farm-manager-design.md` ({12.4bc})
- Test: `packages/ext-telegram/src/messages.test.ts`, `packages/web/src/features/notifications/Notifications.test.tsx`

- [ ] **Step 1:** In `packages/ext-telegram/src/messages.test.ts`, test
  `'says why a notification closed, in both languages'`: add `'block_ended'` after `'hold_ended'` and
  `['✓ print block ended', '✓ блокування друку закінчилося']` after the hold pair. In
  `packages/web/src/features/notifications/Notifications.test.tsx`, add
  `['block_ended', 'Pumpkin', 'the print block ended', 'блокування друку закінчилося']` to
  `CLOSED_REASONS` after the `hold_ended` row.
- [ ] **Step 2:** Run
  `pnpm exec vitest run packages/ext-telegram/src/messages.test.ts packages/web/src/features/notifications/Notifications.test.tsx`.
  Expected: the changed tests fail (a bare "✓" and a bare "Closed").
- [ ] **Step 3:** Add the texts. Run `pnpm i18n:extract` and fill the new `msgstr` in the Ukrainian
  catalog. Run the tests from Step 2 again. Expected: all pass. Run `pnpm i18n:check`. Expected: it
  passes.
- [ ] **Step 4:** Commit: `feat: say in the app and the bot that a print block ended`.
- [ ] **Step 5:** In the notification cleanup design, section 1.3: add the row
  "`print_block_set`, `print_block_changed` | the block is lifted or runs out | `block_ended`" after
  the hold row, and add `print_block_lifted` to the "never" row. In section 4, add `block_ended` to the
  closing reasons. In the main design, end {12.4bc} with "Designed in
  `docs/superpowers/plans/done/2026-11-01-print-block-notifications-close.md`; built."
- [ ] **Step 6:** Commit: `docs: record that print block notifications close`.
- [ ] **Step 7:** Run `pnpm check`. Expected: it passes.

## Review Focus

- The start order. In `main.ts` the blocks are known before `farm.start()`, in `test-app.ts` after it.
  In both, no block notification closes before `setOpenBlocks` has run, and the first call closes what
  ended while the manager was off.
- A one-off block that runs out closes its notifications from the farm timer, without a write or a
  `GET /api/print-blocks` to reload the blocks.
- Blocks lifted by deleting a location or archiving a printer close their notifications through
  `changed`, with no change in those routes.
- `print_block_lifted` and `catalog_rate_limited`, which also go through `announce`, never close.
- An announcement to nobody still stores nothing.

## Rulings

The owner confirmed every **[default]** in this file on 2026-11-01.

The pull request adds its own rulings here, each with a link to the owner's comment when it records a
decision.
