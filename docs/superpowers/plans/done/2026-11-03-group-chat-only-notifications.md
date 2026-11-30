# Notifications for the app and the group chats only: design and plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A notification can stay out of people's private chats while everyone still sees it in the
app and the group chats get it. Some news matters only to the people who look after the printers: a
printer left on (spec 4.13.6) or a print that paused (4.8.7). An operator who clears plates now and
then should not get it on their phone. Anyone who wants the full stream of events follows the group
chat.

**Architecture:** `FarmNotification` gets a third audience flag next to `recipientIds` and
`toGroupChats`: `toPrivateChats`, true by default. It is stored in a new column of `notifications`,
carried by the API and the event stream, and the Telegram notifier skips a private chat when it is
false. The centre, its badge and the event stream do not change: who sees a notification in the app is
still `recipientIds` alone. The farm's `announce` takes the flag in its audience, and its private
`#notify` takes an optional one, so the left-on warning and the pause notification can pass `false`.
Design and plan share this file because the task is small (contributor agent workflow design, "What
can become an issue"). It has no backlog number of its own: F55 and F70 need it.

**Tech Stack:** TypeScript, Vitest, Kysely migrations, grammY test doubles in `ext-telegram`.

**Spec:** this file and {4.8.8} of `docs/superpowers/specs/2026-10-25-farm-manager-design.md` (amended
with this plan). Background: H10 in `docs/superpowers/plans/done/2026-10-30-m3-scheduler.md` (recipients
and group chats), backlog {12.4bg} (who gets these once a permission to control printers exists).

**Checked against main at:** `58456d4`

**Blocked by:** nothing. The left-on plan (`2026-11-03-left-on-warning.md`) and the pause plan
(`2026-11-03-pause-notification.md`) are blocked by this one.

## Global Constraints

- Write the failing test first.
- Tests use the memory store and the fake clock in core, the development database in `packages/db`
  (`pnpm db:up`), and the Telegram test doubles in `ext-telegram`. They never talk to a real chat.
- `tsconfig.base.json` sets `exactOptionalPropertyTypes`: the field is required on `FarmNotification`
  and on the API's `Notification`; it is optional only on the Telegram event, where an older server
  leaves it out.
- The new migration takes the next free number on `main` when you open the pull request: `0047` when
  this was written, after #95 and #96, which both take `0046`. Renumber while rebasing if another pull
  request takes it first. The column gets its description through `describeTable`. Run
  `pnpm docs:schema` and commit `docs/schema.md` with it.
- Never edit `docs/schema.md`, `packages/sdk/openapi.json` or `packages/sdk/src/schema.d.ts` by hand.
- Change no notification's audience here: every existing call keeps `toPrivateChats: true`. The plans
  that need `false` set it themselves.
- Examples use cats and cat toys. No Russian. Commits end with the `Co-Authored-By` trailer
  (`AGENTS.md`). Every decision the owner gives is written into "Rulings" with a link to the comment.

## Scope

- `packages/core/src/hooks.ts`, `packages/core/src/farm.ts`, `packages/core/src/farm.test.ts`,
  `packages/core/src/notification-closing.test.ts` (literal only)
- `packages/db/src/database.ts`, `packages/db/src/notifications.ts`,
  `packages/db/src/notifications.test.ts`, `packages/db/src/migrations.ts`,
  `packages/db/src/migrations/00NN-private-chats.ts` (new, next free number)
- `packages/api/src/store.ts`, `packages/api/src/schemas.ts`, `packages/api/src/routes/print-blocks.ts`
  (only to pass `toPrivateChats: true`), and the tests that build a notification literal:
  `packages/api/src/events.test.ts`, `packages/api/src/routes/hold.test.ts`,
  `packages/api/src/routes/print-blocks.test.ts`, `packages/api/src/routes/notifications.test.ts`
- `packages/ext-telegram/src/events-client.ts`, `packages/ext-telegram/src/notifier.ts`,
  `packages/ext-telegram/src/notifier.test.ts`
- `packages/web/src/test/fixtures.ts` (literal only)
- Regenerated: `docs/schema.md`, `packages/sdk/openapi.json`, `packages/sdk/src/schema.d.ts`

## What happens at `58456d4`

- A notification has two audience fields (H10, `FarmNotification` in `packages/core/src/hooks.ts`,
  line 196): `recipientIds` (null means everyone) and `toGroupChats`. The centre, its badge and the
  event stream show a notification to a person when they are among the recipients or the list is null
  (`reaches`, `packages/api/src/events.ts`, line 87). Extension tokens see every notification and route
  it themselves.
- The Telegram notifier sends a notification to a group chat when `toGroupChats` is true, and to a
  private chat when its user is among the recipients or the list is null (`addressedTo`,
  `packages/ext-telegram/src/notifier.ts`, line 59). So "everyone in the app" always means "everyone's
  private chat" too.
- Every printer notification goes through the farm's `#notify` (`packages/core/src/farm.ts`, line
  1917) with `recipientIds: null` and `toGroupChats: true`. Notifications about the farm go through
  `announce` (line 1950), whose `audience` the print block and clearing hold routes fill in.
- `notifications.to_group_chats` came with migration `0036-notification-recipients`.

## Design

### The flag

`packages/core/src/hooks.ts`, on `FarmNotification`, after `toGroupChats`:

```ts
/**
 * Whether the bots send it to private chats: each recipient's own linked chat. False keeps it to the
 * app and the group chats, for news only the people who look after printers need (spec 4.8.8).
 */
toPrivateChats: boolean;
```

`packages/core/src/farm.ts`:

- `announce`'s `audience` gets `toPrivateChats?: boolean`, true when left out. The default audience
  stays everyone and the group chats.
- `#notify` gets a last, optional parameter `audience: { toPrivateChats: boolean } = { toPrivateChats:
  true }` and passes it on. Every existing call leaves it out.
- The clearing hold announcement (`addNotification` at line 1280) sets `toPrivateChats: true`.

### Storage and API

Migration `00NN-private-chats`:

- `up`: `alter table notifications add column to_private_chats boolean not null default true`, then
  `describeTable` for `notifications` with the table's current description ("Events shown in the
  notification centre and sent to channels.") and only the new column: "Whether the bots send it to
  private chats too: each recipient's own linked chat. False keeps it to the app and the group chats
  (spec 4.8.8). True for every notification stored before it was recorded."
- `down`: drop the column.

`packages/db`: `to_private_chats: Generated<boolean>` in `NotificationsTable`; `toPrivateChats` on the
record, read from the row, and an optional input on `add` that is true when left out (as
`toGroupChats`).

`packages/api/src/store.ts` maps it both ways, like `toGroupChats`. `packages/api/src/schemas.ts`,
`Notification`, after `toGroupChats`: `toPrivateChats: Type.Boolean({ description: 'Whether the bots
send it to the private chats of the people it is for. False keeps it to the app and the group chats.'
})`. The print block route passes `toPrivateChats: true` in its `announce` audience.

### Telegram

`packages/ext-telegram/src/events-client.ts`, `FarmEvent`: `toPrivateChats?: boolean` with the comment
"Whether private chats get it; missing from older servers means yes." In `notifier.ts`, `addressedTo`
returns false for a private chat when `event.toPrivateChats === false`, before it looks at the
recipients. A group chat is decided by `toGroupChats` alone, as now.

Example. Mittens pauses. Her notification has `recipientIds: null`, `toGroupChats: true` and
`toPrivateChats: false`. Whiskers and Socks see it in the app's centre and badge. The farm's group chat
gets "Mittens: print paused". Whiskers' private chat gets nothing; if Whiskers wants every event on
their phone, they join the group chat.

## Questions for the owner

Where a task depends on an answer below, the agent first looks in the issue for the owner's answer. If
there is none, it builds the **[default]**. A new question that comes up while building goes to the
issue, and the agent waits.

1. A notification kept out of private chats: does it still count in the app's badge for everyone?
   Default: yes, the app is unchanged; only the bots' private chats skip it. Recommended: yes.

## Tasks

### Task 1: The flag through core, storage and the API

**Delegate:** haiku. One boolean field added in every layer the way `toGroupChats` was, with a column,
its description and a mechanical change to notification literals in tests.

**Files:**
- Modify: `packages/core/src/hooks.ts`, `packages/core/src/farm.ts`, `packages/db/src/database.ts`,
  `packages/db/src/notifications.ts`, `packages/db/src/migrations.ts`, `packages/api/src/store.ts`,
  `packages/api/src/schemas.ts`, `packages/api/src/routes/print-blocks.ts`
- Create: `packages/db/src/migrations/00NN-private-chats.ts`
- Test: `packages/core/src/farm.test.ts`, `packages/db/src/notifications.test.ts`
- Modify (only `toPrivateChats: true` in notification literals): the test files and the web fixture
  listed in "Scope"
- Regenerated: `docs/schema.md`, `packages/sdk/openapi.json`, `packages/sdk/src/schema.d.ts`

- [ ] **Step 1: Failing tests:**
  - `notifications.test.ts`, next to `old notifications have null recipients and reach everyone` (line
    47): that test also expects `toPrivateChats: true`; and `keeps a notification out of private chats
    when asked` (`add` with `toPrivateChats: false`; the record and the listed notification have it).
  - `farm.test.ts`, next to `announces to the people named, and to the group chats only when asked`
    (line 389): `announces to the app and the group chats only` (`announce('print_block_set', 'nap
    time', { recipientIds: null, toGroupChats: true, toPrivateChats: false })` stores and publishes it
    with `toPrivateChats: false`), and in `announces a notification about the farm without a printer`
    the default is `toPrivateChats: true`.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/db/src/notifications.test.ts packages/core/src/farm.test.ts`
  (needs `pnpm db:up`). Expected: FAIL.
- [ ] **Step 3: Implement** "The flag" and "Storage and API". Register the migration in `MIGRATIONS`.
  Add `toPrivateChats: true` to every notification literal until `pnpm typecheck` passes.
- [ ] **Step 4: Run** `pnpm docs:schema`, `pnpm api:generate`, the command of Step 2,
  `pnpm exec vitest run packages/core packages/db packages/api` and `pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(core): let a notification stay out of private chats`, with
  `docs/schema.md` and the regenerated client.

### Task 2: Telegram skips private chats

**Delegate:** haiku. One condition in one function and its tests.

**Files:**
- Modify: `packages/ext-telegram/src/events-client.ts`, `packages/ext-telegram/src/notifier.ts`
- Test: `packages/ext-telegram/src/notifier.test.ts`

- [ ] **Step 1: Failing tests** in `notifier.test.ts`, near `writes to a private chat in its user’s
  language and to a group in the farm language` (line 214), with a private and a group chat linked:
  - `sends a notification kept out of private chats to the group only` (`toPrivateChats: false`: the
    group gets the line, the private chat gets nothing)
  - `sends to private chats when an older server leaves the flag out` (no `toPrivateChats`: both get
    it)
- [ ] **Step 2: Run** `pnpm exec vitest run packages/ext-telegram/src/notifier.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** "Telegram".
- [ ] **Step 4: Run** the command of Step 2 and `pnpm --filter @plastic-barrel/ext-telegram typecheck`.
  Expected: PASS.
- [ ] **Step 5: Commit** `feat(ext-telegram): keep some notifications out of private chats`.

### Task 3: The full check

**Delegate:** haiku. Commands only.

- [ ] **Step 1:** Run `pnpm check`. Expected: it passes.

## Review Focus

- No existing notification changes its audience: every call outside the new tests sends
  `toPrivateChats: true`.
- The app's centre, badge and event stream ignore the flag; only the Telegram notifier reads it.
- A missing flag from an older server means yes.
- The migration's default keeps stored notifications as they were; `docs/schema.md` regenerated, not
  edited.

## Rulings

- Who gets the left-on warning and the pause notification until a permission to control printers
  exists: everyone in the app, and in the chats only the group chats. The owner ruled this on
  2026-11-03, before the issue was posted; it is why this plan exists. Later, these notifications go
  to the people who hold that permission (backlog {12.4bg}).

The pull request adds its own rulings here, each with a link to the owner's comment when it records a
decision.
