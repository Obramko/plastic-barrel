# Notification cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Notifications about a state close by themselves when the state ends, and one grouping window
`notificationGroupS`, with a personal level, replaces the Telegram-only `telegramGroupS`.

**Architecture:** The farm runtime keeps the open notifications that can close in memory, keyed by
printer, and settles them every time it publishes a printer or a hold: a pure function in core says
which of them no longer hold and why. Closing writes `closed_at` and `closed_reason`, then runs a new
`notificationClosed` hook; the event stream turns it into `notification_closed` for the clients the
notification reaches. The bot drops lines still waiting in a grouping window and, when `closedMessages`
is `mark`, edits what it already sent. The channel-links list hands each chat its effective window.

**Tech Stack:** TypeScript, Fastify, Kysely and PostgreSQL, tapable hooks, grammY, React with React
Aria Components, TanStack Query, Lingui, vitest.

**Spec:** `docs/superpowers/specs/2026-10-30-notification-cleanup-design.md` (called "the spec"; section
numbers below are its sections). Main design 4.8 and backlog {12.4ad}.

## Global Constraints

- Node 24; `pnpm check` green before every commit. One logical change per commit, conventional format
  (`CONTRIBUTING.md`); every commit ends with a blank line and
  `Co-Authored-By: Claude <noreply@anthropic.com>`. Never `--no-verify`.
- Write the failing test first. Domain code never reads the system time: it takes the `Clock`; the
  Biome plugin rejects `Date.now()` and `new Date()` in package sources.
- Closing reasons, exact: `plate_cleared`, `print_started`, `checked`, `online`, `warning_cleared`,
  `hold_ended`, `printer_removed`.
- `notificationGroupS`: integer 0 to 600, default 30, 0 means no grouping, scopes farm and user.
  `closedMessages`: choice `leave` | `mark`, default `leave`, scopes farm and user.
- A closed notification stays in the history, stops counting as unread for everyone, leaves the
  unread list, and is never reopened (spec 1.2). Deleting is unchanged.
- Migrations take the next free number on main when the branch lands (`0044` and `0045` after the printer archive took `0042` and `0043`); every
  new column gets a description through `describeTable`; run `pnpm docs:schema` and commit
  `docs/schema.md` with it. Run `pnpm api:generate` after any API change and commit the client.
- Both catalogs: every new web message gets a Ukrainian text (`pnpm i18n:extract`, `pnpm i18n:check`);
  the Ukrainian UI keeps the formal «ви». Bot texts live in `packages/ext-telegram/src/messages.ts`,
  English and Ukrainian.
- No real products, people or private details; examples use cats (Whiskers, Socks, Mittens, Tiger,
  Snowball). No Russian anywhere. UI goes through the `better-design` skill and its review rules
  (ADR 0010); never commit its kits or token files.
- Never connect to a real printer; use the simulator and injected fakes. Do not touch the preview on
  port 18080 or `.local-data/server.env`.

## Rulings against main (2026-10-31)

The spec was written before M3 phases 0 to 6 landed. These rulings fit it to main and fill what the
spec leaves open; where a task disagrees with a ruling, the ruling wins. Each says what it costs.

- **R1. Print block notifications do not close.** `print_block_set` and `print_block_changed` came
  with M3 after the spec. Several blocks can be in force and a notification does not store which block
  it is about, so closing them needs a subject column and the block id passed through `tell` in
  `routes/print-blocks.ts`. They already get a `print_block_lifted` of their own. Cost: a lifted
  block's "set" line stays open until read; a follow-up adds a subject id.
- **R2. `deadline_at_risk` never closes.** Nothing raises it yet; whoever raises it decides.
- **R3. Out of service closes everything.** While a printer is `out_of_service`, every open
  notification about it closes with `printer_removed`, including one raised while it is out of
  service. Cost: such a notification is born closed and shows dimmed at once.
- **R4. A warning closes by its condition.** A notification stores the condition (`reason`), not the
  warning's subject, so a `printer_warning` closes when the printer has no open warning with that
  condition left. One stored before the condition was recorded (`reason` null) closes when the
  printer has no open warning at all. Cost: two drivers overheating close together.
- **R5. A newer print notification supersedes.** When a printer has a newer `print_*` notification,
  older open `print_*` ones of that printer close with `print_started`. In normal running the old one
  has already closed when the next print started; this covers prints that ran while the manager was
  off.
- **R6. A deleted printer is closed from memory.** Deleting a printer nulls `printer_id` through the
  foreign key before the runtime hears of it, so `reload` closes the ids the runtime holds for that
  printer. On start, an open notification of a printer kind whose printer is unknown (or whose
  `printerId` is null) closes with `printer_removed`.
- **R7. Rounds keep the farm window.** Round-ready grouping (4.8.5) collects one forecast for the farm,
  not per chat, so it reads the farm value of `notificationGroupS`; only notification lines use each
  chat's window.
- **R8. Stray personal values of the old key are dropped.** `telegramGroupS` was farm-only, so any
  `user_settings` row for it was never applied; the migration deletes those rather than switching
  them on under the new key.
- **R9. The bot remembers sent messages in memory for 48 hours.** That is Telegram's edit limit for
  ordinary bot messages. After a bot restart `mark` cannot edit earlier messages; they are left as
  they are, which `leave` does anyway. Closings missed while the event stream was down are caught up
  by the backfill for notifications the bot already saw.
- **R10. A failed close retries.** If storing a closing fails, the error goes to the hook error
  handler and the notification stays in memory, so the next settle tries again.
- **R11. Event payload.** `{ type: 'notification_closed', id, closedAt, closedReason }`, sent to the
  clients the notification reaches (H10, the same `reaches` as `notification`).

## Review Focus

- **A print starting on a waiting plate** closes the finished notification with `print_started`, not
  `plate_cleared` (spec 1.3, 4.2.12). Pinned in Task 3.
- **Restart after the state ended while the manager was off** (plate cleared by hand, printer back
  online, hold run out) closes the old notification on start, and one whose state still holds stays
  open. Pinned in Task 3.
- **A notification for some people only (H10)** sends its `notification_closed` only to them and to
  extension tokens. Pinned in Task 4.
- **A grouped Telegram message whose every line closed before the window ends** is not sent at all.
  Pinned in Task 5.
- **The unread badge** drops a closed notification for a person who never opened it, and the unread
  list (`unread=true`) leaves it out. Pinned in Task 2.

---

### Task 1: One grouping window setting for every channel

**Delegate:** sonnet. A mechanical rename across packages with a small data migration; the shape of
every change is set below.

**Files:**
- Modify: `packages/core/src/settings.ts` (the `Settings` field, `SETTINGS`, `UserSettingKey`)
- Create: `packages/db/src/migrations/0044-notification-group.ts`; register it in `packages/db/src/migrations.ts`
- Modify: `packages/api/src/routes/settings.ts` (the four places that list `telegramGroupS`)
- Modify: `packages/ext-telegram/src/config.ts`, `links.ts`, `notifier.ts`, `rounds.ts` (key name only here)
- Modify: `packages/web/src/features/settings/FarmSettingsView.tsx` and its message
- Modify: `CONTRIBUTING.md`, `docs/api/errors.md:36` (pick another farm-only example, such as `onMyWayTimeoutMin`)
- Test: every test listed by `grep -rn telegramGroupS packages`, plus the cases below

**Interfaces:**
- Produces: setting `notificationGroupS` (integer 0-600, default 30, scopes `['farm', 'user']`, in
  `UserSettingKey`); setting `closedMessages` (choice from `CLOSED_MESSAGES = ['leave', 'mark'] as const`,
  exported type `ClosedMessages`, default `'leave'`, scopes `['farm', 'user']`, in `UserSettingKey`).
  `telegramGroupS` no longer exists anywhere outside migrations.

- [ ] **Step 1: Write the failing tests**
  - `packages/core/src/settings.test.ts`: `SETTINGS.notificationGroupS.scopes` equals `['farm', 'user']`;
    `isValidSetting('notificationGroupS', 600)` true and `601` false; `SETTINGS.closedMessages.default`
    is `'leave'` and `isValidSetting('closedMessages', 'edit')` false; `effectiveSettings({}, { notificationGroupS: 120 }).notificationGroupS` is `120`.
  - `packages/db/src/settings.test.ts` (or a new `notification-group-migration.test.ts` next to the other
    migration tests): with a farm row `telegramGroupS = 45` and a user row `telegramGroupS = 5` before
    `0042`, after it the farm has `notificationGroupS = 45`, no `telegramGroupS` row is left in either
    table, and the user has no `notificationGroupS`.
  - `packages/api/src/routes/settings.test.ts`: `PUT /api/settings/mine { notificationGroupS: 120 }`
    by a viewer succeeds and `GET /api/settings` shows it in `mine` and `effective`;
    `PUT /api/settings/farm { telegramGroupS: 30 }` is refused (unknown key).
  - `packages/ext-telegram/src/config.test.ts`: the warning for `PB_TELEGRAM_GROUP_S` now names
    `notificationGroupS`: `'PB_TELEGRAM_GROUP_S is no longer read: set the grouping window (notificationGroupS) ...'`
    (keep the rest of today's sentence).

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm db:up && pnpm vitest run packages/core/src/settings.test.ts packages/db packages/api/src/routes/settings.test.ts packages/ext-telegram/src/config.test.ts`
Expected: FAIL on the unknown keys.

- [ ] **Step 3: Rename and add the settings**

Rename every `telegramGroupS` to `notificationGroupS` (field doc: "How long notifications for one chat
or app are collected into one message, in seconds; 0 sends each at once"). The migration `up`
renames the farm row (`update farm_settings set key = 'notificationGroupS' where key = 'telegramGroupS'`)
and deletes `user_settings` rows with the old key (R8); `down` renames the farm row back and deletes
user rows of the new key. No `describeTable` is needed (no new table or column); say why in a comment.
`closedMessages` gets its API schema entries next to `notificationGroupS` in the same four places.
The farm settings field label loses "Telegram" ("Grouping window, seconds" with today's help text
minus the channel name).

- [ ] **Step 4: Run the tests, regenerate, check**

Run: `pnpm api:generate && pnpm docs:schema && pnpm i18n:extract && pnpm check`
Expected: PASS; the Ukrainian label filled in `packages/web/src/i18n/locales/uk/messages.po`.

- [ ] **Step 5: Commit**

`git commit -m "feat(settings): one grouping window for every channel"`

---

### Task 2: Store closed notifications

**Delegate:** sonnet. A migration and repository methods with the exact SQL semantics given here.

**Files:**
- Create: `packages/db/src/migrations/0045-notification-closing.ts`; register it
- Modify: `packages/db/src/database.ts` (the `notifications` table type), `packages/db/src/notifications.ts`
- Test: `packages/db/src/notifications.test.ts`
- Modify: `docs/schema.md` (generated)

**Interfaces:**
- Produces in `@plastic-barrel/db`:
  - `NotificationRecord` gains `closedAt: Date | null` and `closedReason: string | null`.
  - `NotificationRepository.open(kinds: readonly string[]): Promise<NotificationRecord[]>`: every
    notification of these kinds with `closed_at is null`, oldest first, for everyone (read state
    empty: `readAt` null).
  - `NotificationRepository.close(ids: string[], reason: string, at: Date): Promise<string[]>`: sets
    `closed_at` and `closed_reason` on those still open; returns the ids it changed. Empty input
    returns `[]` without a query.
  - `list({ unreadOnly: true })` and `countUnread` leave closed notifications out; `list` without
    `unreadOnly` returns them with their closing.

- [ ] **Step 1: Write the failing tests** in `notifications.test.ts`:
  - `close` of an open and an unknown id returns only the open id; a second `close` of it returns `[]`
    and keeps the first `closedAt` and reason.
  - Socks never read Whiskers' `print_finished`; after `close([id], 'plate_cleared', t)` Socks'
    `countUnread` drops by one and `list({ unreadOnly: true })` leaves it out, while `list({})` returns
    it with `closedAt = t` and `closedReason = 'plate_cleared'`.
  - `open(['print_finished'])` returns Whiskers' open `print_finished`, not the closed one and not a
    `printer_online`.

- [ ] **Step 2: Run to fail**

Run: `pnpm vitest run packages/db/src/notifications.test.ts`
Expected: FAIL (`close` is not a function).

- [ ] **Step 3: Migration and repository**

Columns `closed_at timestamptz null` and `closed_reason text null`, plus a check that both are null or
both set. Descriptions: `closed_at` "When the state the notification describes ended and it closed by
itself (notification cleanup spec 1.2); null while it is open and for kinds that never close. A closed
notification stays in the history and is unread for nobody."; `closed_reason` "Why it closed:
plate_cleared, print_started, checked, online, warning_cleared, hold_ended or printer_removed; null
while open." A partial index on `(kind) where closed_at is null` keeps `open` cheap.

- [ ] **Step 4: Pass and regenerate**

Run: `pnpm docs:schema && pnpm vitest run packages/db && pnpm check`
Expected: PASS.

- [ ] **Step 5: Commit** `feat(db): store when a notification closed and why`

---

### Task 3: Notifications close when their state ends (core)

**Delegate:** strong. It threads through the farm runtime's queues and restart path, where ordering
mistakes lose or double closings.

**Files:**
- Create: `packages/core/src/notification-closing.ts`, `packages/core/src/notification-closing.test.ts`
- Modify: `packages/core/src/hooks.ts` (`FarmNotification`, new hook), `packages/core/src/farm.ts`,
  the `FarmStore` interface, `packages/core/src/index.ts`
- Modify: `packages/api/src/store.ts` (wire the two store methods)
- Test: `packages/core/src/farm.test.ts` (or the farm runtime test file that covers notifications)

**Interfaces:**
- Consumes: `NotificationRepository.open` and `close` (Task 2).
- Produces in `@plastic-barrel/core`:
  - `CLOSE_REASONS` and `type CloseReason`, the seven reasons.
  - `FarmNotification` gains `closedAt: Date | null; closedReason: CloseReason | null` (null on create).
  - `CLOSING_KINDS: readonly NotificationKind[]`: the `print_*` kinds, `needs_check`,
    `printer_offline`, `printer_warning`, `clearing_hold_set`, `clearing_hold_changed`.
  - `interface PrinterState { printerId: string; online: boolean; printing: boolean; plateCleared: boolean; needsCheck: boolean; outOfService: boolean; warningConditions: readonly string[] }`
  - `type Closing = { id: string; reason: CloseReason }`.
  - `settlePrinter(open: readonly FarmNotification[], printer: PrinterState | null): Closing[]`: one
    printer's open notifications against its state; null is a printer that is gone, and everything
    closes `printer_removed`.
  - `settleFarm(open: readonly FarmNotification[], holdInForce: boolean): Closing[]`: the farm's
    open notifications (the hold kinds).
  - Order of checks in `settlePrinter`: out of service → `printer_removed` (R3); print kinds → `print_started`
    when `printing` or when a newer `print_*` is in `open` (R5), else `plate_cleared` when
    `plateCleared`; `needs_check` → `checked` when `!needsCheck`; `printer_offline` → `online` when
    `online`; `printer_warning` → `warning_cleared` by R4. In `settleFarm`: hold kinds → `hold_ended` when
    `!holdInForce`.
  - `FarmStore.openNotifications(): Promise<FarmNotification[]>` and
    `FarmStore.closeNotifications(ids: string[], reason: CloseReason, at: Date): Promise<string[]>`.
  - `FarmHooks.notificationClosed: AsyncParallelHook<[FarmNotification]>`, called once per closed
    notification with `closedAt` and `closedReason` set.

- [ ] **Step 1: Pure tests** in `notification-closing.test.ts`, one per row of spec 1.3 plus:
  Whiskers' `print_finished` with `printing: true, plateCleared: true` closes `print_started`; with
  `printing: false, plateCleared: true` closes `plate_cleared`; Socks' stays open while
  `plateCleared: false`; two open `print_finished` of Whiskers and a not-cleared plate close the older
  one `print_started` and keep the newer; `printer_warning` with reason `driver_overheating` stays
  while `warningConditions` holds it and closes `warning_cleared` when only `host_throttled` is left;
  `printer_online`, `clearing_hold_ended`, `catalog_rate_limited`, `print_block_set` and
  `deadline_at_risk` never come back; `printer` null closes everything `printer_removed`.

- [ ] **Step 2: Run to fail**

Run: `pnpm vitest run packages/core/src/notification-closing.test.ts`
Expected: FAIL (module missing).

- [ ] **Step 3: Implement `settlePrinter` and `settleFarm`**

- [ ] **Step 4: Runtime tests** with the fake store and a fixed clock:
  - Whiskers finishes at 10:00, Socks at 10:05; `clearPlates([whiskers])` at 10:20 closes only
    Whiskers' notification with `plate_cleared` and runs `notificationClosed` once for it.
  - A snapshot that starts a print on Whiskers' waiting plate closes it with `print_started`.
  - `clearNeedsCheck` closes `needs_check` with `checked`; a snapshot back online closes
    `printer_offline` with `online` (and the `printer_online` notification raised then stays open).
  - `endHold` and an expired hold close `clearing_hold_set` and `clearing_hold_changed` with
    `hold_ended`.
  - `setMode(whiskers, 'out_of_service')` closes all of Whiskers' open ones `printer_removed`;
    `reload` of a printer gone from storage closes its open ones `printer_removed` even though the
    store returns them with `printerId` null.
  - Restart: a store holding an open `print_finished` for a printer whose stored runtime has
    `plateCleared: true` closes it during `start()`; one whose plate still waits stays open; an open
    `printer_warning` whose stored warning is still open stays open; an open notification for a
    printer not in `listPrinters` closes `printer_removed`; a hold notification with no open hold
    closes `hold_ended`.
  - A store whose `closeNotifications` throws once reports the error and closes on the next publish (R10).

- [ ] **Step 5: Run to fail**, then **Step 6: implement in `farm.ts`**

Keep `#open: Map<string | null, FarmNotification[]>` (printer id, null for the farm), filled in
`start()` from `store.openNotifications()` after the printers are opened and the hold expired, and
appended to in `#notify`, `announce` and `#notifyHold` when the kind is in `CLOSING_KINDS`. Settle a
printer at the end of `#publish(entry)`, the farm after `#publishHold()`, and everything once at the
end of `start()`. `PrinterState` comes from the entry: `online` is `snapshot.connection === 'online'`,
`printing` is `plateInUse(snapshot)`, `warningConditions` from `entry.warnings.list()`. Closing
calls `store.closeNotifications` per reason group, drops the ids it returned from `#open`, and runs
`notificationClosed` through `callSafely` for each. In `reload`'s removed branch settle the printer
with `null`. `api/src/store.ts` maps `openNotifications` over `notifications.open(CLOSING_KINDS)`
and `closeNotifications` to `notifications.close`, and `addNotification` returns `closedAt: null,
closedReason: null`.

- [ ] **Step 7: Pass**

Run: `pnpm vitest run packages/core packages/api && pnpm check`
Expected: PASS.

- [ ] **Step 8: Commit** `feat(core): close notifications when their state ends`

---

### Task 4: Closings in the API and the event stream

**Delegate:** sonnet. Schema fields and one event mirror existing patterns in `schemas.ts` and
`events.ts`.

**Files:**
- Modify: `packages/api/src/schemas.ts` (`Notification`), `packages/api/src/routes/notifications.ts`
  (map the new fields), `packages/api/src/events.ts`, `packages/api/src/routes/channels.ts`
  (`GET /api/channel-links`), `docs/api/events.md`
- Test: `packages/api/src/routes/notifications.test.ts`, `packages/api/src/events.test.ts`,
  `packages/api/src/routes/channels.test.ts`
- Modify: `packages/sdk/openapi.json`, `packages/sdk/src/schema.d.ts` (generated)

**Interfaces:**
- Consumes: `FarmHooks.notificationClosed`, `CloseReason`, `CLOSE_REASONS` (Task 3); settings (Task 1).
- Produces:
  - `Notification.closedAt: string (date-time) | null`, `Notification.closedReason: CloseReason | null`
    (a `Type.Union` of literals from `CLOSE_REASONS`), described as in Task 2.
  - Event `{ type: 'notification_closed', id: string, closedAt: string, closedReason: CloseReason }` (R11).
  - Each `GET /api/channel-links` item gains `groupS: integer` and `closedMessages: 'leave' | 'mark'`:
    the linked user's effective values for a private chat, the farm's for a group chat (spec 2.2).

- [ ] **Step 1: Failing tests**
  - `GET /api/notifications` returns `closedAt` and `closedReason` for a closed one; `?unread=true`
    leaves it out; `unread-count` does not count it.
  - Events: a closing of a notification for Snowball only reaches Snowball's stream and an extension
    token's, not Tiger's; a viewer without `notifications.view` gets nothing.
  - Channel links: farm `notificationGroupS = 30`, Snowball's own `120`; her private link has
    `groupS: 120`, a group link `30`; `closedMessages` follows the same rule.

- [ ] **Step 2: Run to fail**, **Step 3: implement**, document `notification_closed` in
  `docs/api/events.md` next to `notification`.

- [ ] **Step 4: Pass and regenerate**

Run: `pnpm api:generate && pnpm vitest run packages/api && pnpm check`
Expected: PASS.

- [ ] **Step 5: Commit** `feat(api): report closed notifications and each chat's grouping window`

---

### Task 5: Telegram follows closings and each chat's window

**Delegate:** strong. Timers, per-chat batching and edits of sent messages interact; a mistake sends
stale lines or edits the wrong message.

**Files:**
- Modify: `packages/ext-telegram/src/events-client.ts`, `links.ts`, `notifier.ts`, `rounds.ts`,
  `messages.ts`, `main.ts`
- Test: `events-client.test.ts`, `notifier.test.ts`, `rounds.test.ts`, `messages.test.ts`,
  `main.test.ts`

**Interfaces:**
- Consumes: the `notification_closed` event, `Notification.closedAt/closedReason`, channel-link
  `groupS` and `closedMessages` (Task 4).
- Produces:
  - `EventsClientOptions.onClosed?: (closed: { id: string; closedReason: string }) => void`, called
    for a stream `notification_closed` and, in the backfill, for a notification it already delivered
    that now has `closedAt` (R9), once per id.
  - `TelegramLink.groupS: number`, `TelegramLink.closedMessages: 'leave' | 'mark'`;
    `LinkCache.farmGroupS(): Promise<number>` (farm `notificationGroupS` from `/api/settings`, R7)
    replaces `groupS()`; `rounds.ts` uses it.
  - `NotifierOptions.send: (address: string, text: string) => Promise<{ message_id: number }>` and
    `NotifierOptions.edit: (address: string, messageId: number, text: string) => Promise<unknown>`.
  - `Notifier.close(id: string, reason: string): Promise<void>`.
  - `closedSuffix(language: Language, reason: string): string` in `messages.ts`: en `✓ plate cleared`,
    `✓ a new print started`, `✓ checked`, `✓ back online`, `✓ warning cleared`, `✓ hold ended`,
    `✓ printer removed`; uk `✓ друк знято`, `✓ почався новий друк`, `✓ перевірено`,
    `✓ знову на зв'язку`, `✓ попередження зникло`, `✓ заборона зняття закінчилася`,
    `✓ принтер вилучено`; an unknown reason gives `✓`.

- [ ] **Step 1: Failing tests** with fake timers and the fake Telegram:
  - Spec 1.4 example: window 30 s, Whiskers and Socks finish, Whiskers closes after 20 s; one
    message about Socks only is sent at 30 s.
  - Every line of a pending message closes: nothing is sent and the timer is gone.
  - Spec 2.2 example: farm 30 s, Snowball 120 s; Mittens and Tiger finish 90 s apart. Snowball's
    private chat gets one message with both at 120 s; the group chat gets two, each 30 s after its
    notification.
  - `closedMessages: 'leave'`: a closing after sending edits nothing. `'mark'`: the sent group message
    is edited once, the closed line ends with ` ✓ plate cleared` (uk ` ✓ друк знято`) and the other
    lines are unchanged; a hold announcement closed by `hold_ended` is edited the same way.
  - Events client: a `notification_closed` message calls `onClosed`; a reconnect backfill that finds
    a delivered notification now closed calls `onClosed` once, and an unseen closed one is neither
    delivered nor closed.
  - Rounds collect for the farm window even when a link has another `groupS`.

- [ ] **Step 2: Run to fail**

Run: `pnpm vitest run packages/ext-telegram`
Expected: FAIL.

- [ ] **Step 3: Implement**

Pending batches become per address with the link's own `groupS`. `close` removes the event from
every pending batch (empty batch: clear the timer, drop it) and, for sent messages whose chat has
`mark`, re-renders the message with the closed lines suffixed and calls `edit` (no reply markup, so
buttons go). Sent messages are kept per notification id as `{ address, messageId, events, closed:
Map<id, reason>, sentAt }` and forgotten after 48 hours (R9). An edit that fails goes to `onError`.
`main.ts` passes `edit: (address, id, text) => bot.api.editMessageText(address, id, text)` and wires
`onClosed` to `notifier.close`.

- [ ] **Step 4: Pass**

Run: `pnpm vitest run packages/ext-telegram && pnpm check`
Expected: PASS.

- [ ] **Step 5: Commit** `feat(telegram): drop and mark closed notifications, per-chat grouping window`

---

### Task 6: The centre shows closed notifications

**Delegate:** sonnet. A list change and an event handler in existing components; the reviewer runs
the better-design review on the result.

**Files:**
- Modify: `packages/web/src/app/events.ts`, `packages/web/src/features/notifications/NotificationsView.tsx`,
  `groups.ts`, `kinds.tsx` (or a new `closing.ts` beside it for the reason texts)
- Test: `packages/web/src/features/notifications/Notifications.test.tsx`, `groups.test.ts`,
  `packages/web/src/app/events.test.tsx`
- Modify: `packages/web/src/test/fixtures.ts` (`closedAt: null, closedReason: null` on the fixture)
- Modify: both catalogs

**Interfaces:**
- Consumes: `Notification.closedAt/closedReason` and the `notification_closed` event (Task 4).

- [ ] **Step 1: Failing tests**
  - A `notification_closed` message makes `['notifications']` stale, as `notifications_changed` does.
  - A closed notification is not in the "new" block even with `readAt` null; in the history it shows
    "Closed: plate cleared" (uk «Закрито: друк знято»), is dimmed (text in `text-muted`), and has no
    "new" dot or screen-reader "new".
  - Repeats: a closed and an open one of the same printer, kind and reason do not collapse into one
    line (the closed state is part of the repeat key).
  - Reason texts, en and uk: `plate_cleared` "plate cleared" / «друк знято», `print_started` "a new
    print started" / «почався новий друк», `checked` "checked" / «перевірено», `online` "back
    online" / «знову на зв'язку», `warning_cleared` "the warning cleared" / «попередження зникло»,
    `hold_ended` "the clearing hold ended" / «заборона зняття закінчилася», `printer_removed` "the
    printer was removed" / «принтер вилучено».

- [ ] **Step 2: Run to fail**, **Step 3: implement**, keeping the state readable without colour
  (the "Closed: …" words carry it, ADR 0010 icon-plus-text rule).

- [ ] **Step 4: Pass, catalogs, review**

Run: `pnpm i18n:extract && pnpm i18n:check && pnpm vitest run packages/web && pnpm check`
Expected: PASS. Then the better-design review rules on the rendered list (by hand if the MCP is out).

- [ ] **Step 5: Commit** `feat(web): show closed notifications in the history`

---

### Task 7: Personal notification settings on the account page

**Delegate:** sonnet. Two fields with the existing `SettingLevels` pattern on a tab that exists.

**Files:**
- Create: `packages/web/src/features/account/MyNotificationSettings.tsx`
- Modify: `packages/web/src/features/account/AccountView.tsx` (Notifications tab), `FarmSettingsView.tsx`
  (farm `closedMessages` field next to the grouping window)
- Test: `packages/web/src/features/account/Account.test.tsx`, `packages/web/src/features/settings/Settings.test.tsx`
- Modify: both catalogs

**Interfaces:**
- Consumes: settings `notificationGroupS`, `closedMessages` with scope `user` (Task 1).

- [ ] **Step 1: Failing tests**
  - The Notifications tab shows "Grouping window, seconds" and "Messages already sent" with the farm
    value as the inherited one; saving 120 sends `PUT /api/settings/mine { notificationGroupS: 120 }`;
    resetting removes the personal value. Both sit above the linked chats (spec 2.3).
  - Farm settings show "Messages already sent" with choices "Leave as sent" / «Залишати як є» and
    "Mark as closed" / «Позначати закритими», and a help text that says it applies to channels that can
    edit what they sent, Telegram today.

- [ ] **Step 2: Run to fail**, **Step 3: implement** with the same field components and levels hint
  as `MyVisitSettings`.

- [ ] **Step 4: Pass, catalogs, review**

Run: `pnpm i18n:extract && pnpm i18n:check && pnpm vitest run packages/web && pnpm check`
Expected: PASS. Then the better-design review rules on both screens.

- [ ] **Step 5: Commit** `feat(web): personal grouping window and closed message choice`

---

### Task 8: Documents follow

**Delegate:** haiku. Text edits at known places, no design choice.

**Files:**
- Modify: `docs/superpowers/specs/2026-10-30-notification-cleanup-design.md` (status line: built, with
  the rulings R1-R11 linked to this plan), `docs/superpowers/specs/2026-10-25-farm-manager-design.md`
  ({12.4ad} entry marked built; 4.8.5's mention of the grouping window names `notificationGroupS`),
  `docs/adr/0011-settings-and-places.md` only if it names the key (it names "the Telegram grouping
  window" in prose; leave history as written and add nothing).

- [ ] **Step 1:** Edit the three places; run `grep -rn telegramGroupS docs packages CONTRIBUTING.md`
  and expect hits only in migrations, this plan and the spec's history text.
- [ ] **Step 2:** `pnpm check`, then commit `docs: mark notification cleanup as built`.
