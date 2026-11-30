# A notification when a print pauses, and the time it paused: design and plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When a print pauses, the app tells everyone and the group chats get a message, with the
reason when it is known ("out of filament"). The notification closes by itself when the print resumes or the job ends. The farm
keeps when the pause began: after a restart of the manager, "Needs you" still counts the wait from the
real pause, and each pause that ended stays in the printer's log as one line, "Paused: out of filament,
from 14:20 to 14:35".

**Architecture:** The printer's runtime state gets the current pause, `{ since, cause }`, stored in two
new columns of `printers`. A pure function in core steps it on every snapshot and says when a pause
began and which pause ended. The farm notifies with a new kind `print_paused` when one begins, and
writes one `info` entry to the printer log, `paused`, from its start to its end, when one ends.
`settlePrinter` closes an open `print_paused` with a new reason `resumed` or `print_ended` once the
stored job state is no longer paused. Design and plan share this file because the task is small
(contributor agent workflow design, "What can become an issue"). Backlog item F70.

**Tech Stack:** TypeScript, Vitest, Kysely migrations, React with Lingui.

**Spec:** this file and {4.8.7} of `docs/superpowers/specs/2026-10-25-farm-manager-design.md` and
section 1.3 of `docs/superpowers/specs/2026-10-30-notification-cleanup-design.md` (both amended with
this plan). Background: spec 4.5.10 and `docs/superpowers/plans/done/2026-11-01-paused-runout.md` (where
`job.pauseCause` comes from), spec 4.13.4 (the printer log), H10 in
`docs/superpowers/plans/done/2026-10-30-m3-scheduler.md` (recipients).

**Checked against main at:** `58456d4`

**Blocked by:** the issue of `docs/superpowers/plans/done/2026-11-03-group-chat-only-notifications.md`,
which lets a notification stay out of private chats.

## Global Constraints

- Write the failing test first.
- Tests use the fake adapter, the memory store and the fake clock in core, the development database in
  `packages/db` (`pnpm db:up`), and the web test helpers. They never talk to a real printer.
- `Date.now()` and `new Date()` are rejected in package sources (Biome plugin
  `tools/biome/no-direct-time.grit`). The time comes from the farm's `Clock`.
- `tsconfig.base.json` sets `exactOptionalPropertyTypes`: the new runtime field is required and
  nullable, not optional.
- Do not change the Moonraker adapter, `ranOutSensors` or the meaning of `job.pauseCause`.
- The new migration takes the next free number on `main` when you open the pull request: `0048` when
  this was written, after #95 and #96, which both take `0046`, and the group-chat-only issue, which
  takes `0047`; renumber while rebasing if another
  pull request takes it first. Every new column gets its description through `describeTable`. Run
  `pnpm docs:schema` and commit `docs/schema.md` with it. Never edit `docs/schema.md` by hand.
- Never edit `packages/sdk/openapi.json`, `packages/sdk/src/schema.d.ts` or the message catalogs by
  hand. Run `pnpm api:generate` and `pnpm i18n:extract`, then fill in the Ukrainian `msgstr` of each new
  message with the exact text from "Texts".
- The Ukrainian UI and notifications address people with «ви».
- Examples use cats and cat toys. No Russian. Commits end with the `Co-Authored-By` trailer
  (`AGENTS.md`). Every decision the owner gives is written into "Rulings" with a link to the comment.

## Scope

- `packages/core/src/printer.ts`, `packages/core/src/pause.ts` (new), `packages/core/src/pause.test.ts`
  (new), `packages/core/src/health.ts`, `packages/core/src/hooks.ts`,
  `packages/core/src/notification-closing.ts`, `packages/core/src/notification-closing.test.ts`,
  `packages/core/src/farm.ts`, `packages/core/src/farm.test.ts`, `packages/core/src/printer.test.ts`,
  `packages/core/src/index.ts`
- `packages/db/src/database.ts`, `packages/db/src/printers.ts`, `packages/db/src/printers.test.ts`,
  `packages/db/src/printer-log.ts`, `packages/db/src/printer-log.test.ts`,
  `packages/db/src/migrations.ts`, `packages/db/src/migrations/00NN-pause.ts` (new, next free number)
- `packages/api/src/store.ts`, `packages/api/src/schemas.ts`
- Tests that build a stored runtime literal, only to add `pause: null`:
  `packages/ext-telegram/src/locations.test.ts`, `packages/ext-telegram/src/on-my-way.test.ts`,
  `packages/ext-telegram/src/reminders.test.ts`, `packages/api/src/routes/on-my-way.test.ts`,
  `packages/api/src/routes/visit-reminders-shift.test.ts`
- `packages/ext-telegram/src/messages.ts`, `packages/ext-telegram/src/messages.test.ts`
- `packages/web/src/features/notifications/kinds.tsx`,
  `packages/web/src/features/notifications/Notifications.test.tsx`,
  `packages/web/src/features/printer/HealthPanel.tsx`,
  `packages/web/src/features/printer/PrinterPage.test.tsx`
- Regenerated: `docs/schema.md`, `packages/sdk/openapi.json`, `packages/sdk/src/schema.d.ts`,
  `packages/web/src/i18n/locales/en/messages.po`, `packages/web/src/i18n/locales/uk/messages.po`

## What happens at `58456d4`

- The core folds each snapshot into `PrinterRuntime` (`packages/core/src/printer.ts`, line 163;
  `foldSnapshot`, line 325). `lastJobState` changes only on a snapshot with Klipper ready, and is
  stored with the rest of the runtime state (`farm.ts`, `#onSnapshot`, line 1461; `sameStored`, line
  474; `PrinterRepository.updateRuntime`, `packages/db/src/printers.ts`, line 527). The farm sets
  `finishedAt` from its clock in `#onSnapshot` when a plate stops being clear: the pattern for a time
  kept with the runtime.
- The farm notifies when a print ends (`FINISH_NOTIFICATIONS`, `farm.ts`, line 445, used at line
  1521), but not when one pauses. `NotificationKind` (`packages/core/src/hooks.ts`, line 158) has no
  pause kind.
- Every printer notification goes to everyone and to the group chats: `#notify` (`farm.ts`, line 1917)
  sets `recipientIds: null` and `toGroupChats: true` (H10).
- `job.pauseCause` is `'runout'` while the job is paused and a switched-on filament sensor saw the
  filament end during it (spec 4.5.10); otherwise null. #96 keeps it across a restart; this plan reads
  it only when a pause begins.
- `waitingSince` (`farm.ts`, `#trackWaiting`, line 1779) is when the printer began to wait for a
  person, a pause included. It lives in memory, so after a restart a paused printer counts as waiting
  since the manager started. "Needs you" shows and sorts by it
  (`packages/web/src/features/farm/attention.ts`, line 132).
- Notifications that close: `settlePrinter` (`packages/core/src/notification-closing.ts`) gets a
  `PrinterState` built by `printerState` (`farm.ts`, line 452) and closes each open notification whose
  state has ended, with a `CloseReason`. `CLOSING_KINDS` lists the kinds it looks at.
- The printer log (`printer_log`, `packages/db/src/printer-log.ts`) has a row per warning, from
  `raised_at` to `cleared_at`, and `info` rows for events (`PrinterLogEvent` in
  `packages/core/src/health.ts`, line 44), written by `addEvent` (line 89) with both times equal. The
  farm writes no events today; the API writes `config_changed`, `archived` and `restored`. The printer
  page lists entries with "From {raised} to {cleared}" when they have both
  (`packages/web/src/features/printer/HealthPanel.tsx`, line 229).

## Design

### The current pause

In `packages/core/src/printer.ts`:

```ts
/** A pause of the printer's job as the farm saw it (spec 4.8.7). */
export interface CurrentPause {
  /** When the farm saw the job go into pause. */
  since: Date;
  /** Why, when the readings showed it while the pause lasted; null when unknown. */
  cause: PauseCause | null;
}

// in PrinterRuntime
/** The pause of the job while the stored job state is `paused`; null otherwise. */
pause: CurrentPause | null;
```

`initialRuntime.pause` is null.

New file `packages/core/src/pause.ts`:

```ts
export interface PauseStep {
  /** `next` with its pause brought up to date. */
  runtime: PrinterRuntime;
  /** The job went into pause with this snapshot: notify. */
  began: boolean;
  /** The pause that ended with this snapshot, to write to the printer log; null when none did. */
  ended: CurrentPause | null;
}

/**
 * Steps the current pause after `applySnapshot` turned `previous` into `next` (spec 4.8.7). Only a
 * snapshot online with Klipper ready changes it, as only such a snapshot changes the job state.
 */
export function stepPause(
  previous: PrinterRuntime,
  next: PrinterRuntime,
  snapshot: PrinterSnapshot,
  now: Date,
): PauseStep
```

Rules, in order. "Ready" means `decidesSight(snapshot)`: online and Klipper ready.

1. Not ready: `next` unchanged, nothing began or ended.
2. `next.lastJobState` is `paused` and `previous.lastJobState` is not: `began`;
   `pause = { since: now, cause: snapshot.job.pauseCause }`.
3. `next.lastJobState` is `paused` and `next.pause` is null (a pause that began before this was built):
   `pause = { since: now, cause: snapshot.job.pauseCause }`, nothing began. It notifies nothing, so an
   update of the server does not announce old pauses.
4. `next.lastJobState` is `paused`, `next.pause.cause` is null and the snapshot has a cause: the cause
   is filled in; `since` stays.
5. `next.lastJobState` is not `paused` and `next.pause` is not null: `ended` is that pause; `pause`
   is null.
6. Otherwise: unchanged.

A pause whose cause is already known keeps it, even when a later snapshot reports none (a PAUSE macro
that switched its sensor off, spec 4.10.7).

### The farm

In `farm.ts` `#onSnapshot`, after `finishedAt` is set and before `entry.runtime = next`:

```ts
const pause = stepPause(previous, next, snapshot, now);
next = pause.runtime;
```

Then, after `#publish` and next to the finish notification:

- `pause.ended` is not null: `store.addLogEvent(entry.printer.id, { condition: 'paused', subject:
  ended.cause }, ended.since, now)`. A storage error goes to `#hookError(error, 'printer-log')` and
  does not stop the snapshot; the entry is then lost, which the log can bear.
- `pause.began`: `#notify(entry, 'print_paused')`. `#notify` sets `reason` to
  `entry.runtime.pause?.cause ?? null` for this kind, next to the `needs_check` case.

The notification is stored before the settle that follows it inside `#notify`, and `settlePrinter`
leaves it open while the job is paused.

`sameStored` compares `pause` by value (`since` by time, and `cause`). The start-up copy of the stored
runtime (`farm.ts`, line 1404) copies `pause` as it copies `finishedAt`.

`#trackWaiting` starts the wait of a paused printer at its pause when one is known:
`entry.waitingSince ??= state === 'paused' ? (entry.runtime.pause?.since ?? now) : now`, where `now`
is the clock's time. In a running farm both are the same moment; after a restart the stored `since`
wins. The doc comment of `PrinterView.waitingSince` (`hooks.ts`, line 133) changes "Kept in memory
only: after a restart it counts from when the manager started" to "Kept in memory, except for a
pause, which counts from when it began (spec 4.8.7); any other wait counts from when the manager
started after a restart."

`FarmStore` gets:

```ts
/**
 * Writes an event that lasted from `raisedAt` to `clearedAt` to the printer's log, such as a pause
 * (spec 4.8.7). An event that is a moment passes the same time twice.
 */
addLogEvent(
  printerId: string,
  event: { condition: PrinterLogEvent; subject: string | null },
  raisedAt: Date,
  clearedAt: Date,
): Promise<void>;
```

The API's store (`packages/api/src/store.ts`) wires it to `printerLog.addEvent(printerId, event,
raisedAt, clearedAt)`. In `packages/db/src/printer-log.ts`, `addEvent` takes an optional fourth
argument `clearedAt` that defaults to `at`, so its other callers do not change. The core's
`MemoryStore` in `farm.test.ts` keeps the events in a new `events` array.

### The notification and its closing

- `NotificationKind` gets `'print_paused'`, with the comment "A print paused (spec 4.8.7); `reason` is
  its cause, such as `runout`, when known." The `FarmNotification.reason` comment names it too.
- `CLOSE_REASONS` gets `'resumed'` and `'print_ended'`; `CLOSING_KINDS` gets `'print_paused'`.
- `PrinterState` gets `paused: boolean`, the stored job state is `paused`. `printerState` sets it
  from `runtime.lastJobState`, like `printing`, so a printer that went offline while paused keeps its
  notification open.
- In `ended`: `print_paused` closes with `resumed` when the printer is printing and not paused, with
  `print_ended` when it is neither, and stays open while it is paused. A printer out of service or gone
  closes it with `printer_removed`, as every other notification.

Recipients: everyone in the app, and in the chats only the group chats (ruling 2). The farm calls
`#notify(entry, 'print_paused', null, null, { toPrivateChats: false })`, so the notification has
`recipientIds: null`, `toGroupChats: true` and `toPrivateChats: false`. Anyone who wants every event
on their phone follows the group chat. Once a permission to control printers exists, it goes to the
people who hold it (backlog {12.4bg}). Every pause notifies, also one a person made at the printer
**[default]** (question 1).

### The printer log entry

`PrinterLogEvent` gets `'paused'`. The entry has severity `info`, `subject` the cause (`runout`) or
null, `raised_at` the start of the pause and `cleared_at` its end. It is written once, when the pause
ends, so an ongoing pause is not in the log: the printer page shows it already.

`packages/api/src/schemas.ts`: the printer log's `condition` enum gets `'paused'`; its description adds
"`paused` is no trouble either: a pause of the job, from when the manager saw it begin to when the
print resumed or ended"; the `subject` description adds "for `paused` its cause, `runout`, when known".
The `Notification.reason` description adds "for `print_paused` the cause of the pause, `runout`, when
known".

### Storage

Migration `00NN-pause`:

- `up`: `alter table printers add column paused_at timestamptz, add column pause_cause text`, a check
  `pause_cause in ('runout')` and a check `printers_pause_cause_needs_time`:
  `pause_cause is null or paused_at is not null`. Then `describeTable` three times, each with the
  table's description as `docs/schema.md` has it now and only the columns named here:
  - `printers` (table description "A printer the farm manages, reached through one adapter."):
    `paused_at`: "When the manager saw the printer's current pause begin, so the wait counts from it
    after a restart (spec 4.8.7); null while the job is not paused, and for a pause that began before
    it was recorded." `pause_cause`: "Why the current pause happened, as the readings showed it while
    it lasted: `runout`; null when unknown or not paused."
  - `printer_log`, with the table description extended by "and one per pause of its job, written when
    the pause ends": `condition`: "What kind of trouble, such as `host_under_voltage`,
    `driver_overheated` or `klipper_shutdown`; `config_changed` for a change of configuration files;
    `paused` for a pause of the job." `subject`: "What it is about when a printer can have several,
    such as the stepper or the sensor; for `config_changed` the paths, comma-separated; for `paused`
    the cause, `runout`, when known. Null otherwise." `cleared_at`: "When it had stayed away long
    enough to count as cleared; null while it is still open. An `info` entry is cleared when it is
    written; for `paused` that is when the pause ended, and `raised_at` is when it began."
  - `notifications`: `reason`: the current text with ", for `print_paused` the cause of the pause
    (`runout`) when known" added before "; null for other kinds". `closed_reason`: "Why it closed:
    plate_cleared, print_started, checked, online, warning_cleared, hold_ended, resumed, print_ended,
    printer_removed or printer_archived; null while open."
- `down`: drop the two columns (the checks go with them) and put back the three earlier descriptions.

`packages/db/src/database.ts`: `paused_at: Date | null` and `pause_cause: string | null` in
`PrintersTable`. `packages/db/src/printers.ts`: the stored printer gets `pause`, read as null when
`paused_at` is null and as `{ since: paused_at, cause: pause_cause === 'runout' ? 'runout' : null }`
otherwise; `updateRuntime` writes both columns.

### Texts

| Where | English | Ukrainian |
|---|---|---|
| Notification, cause unknown (`kinds.tsx`, `looks`; icon `PauseOutline`, tone `text-check`) | Print paused | Друк на паузі |
| Notification, `runout` (`kinds.tsx`, `useNotificationText`) | Print paused: out of filament | Друк на паузі: закінчився філамент |
| Closed (`kinds.tsx`, `useClosedText`), `resumed` | the print resumed | друк продовжено |
| Closed, `print_ended` | the print ended | друк закінчився |
| Printer log (`HealthPanel.tsx`, `useWarningText`), `paused` | Paused | На паузі |
| Printer log, `paused` with `runout` | Paused: out of filament | На паузі: закінчився філамент |
| Telegram (`messages.ts`, `NOTIFICATIONS`), cause unknown | Mittens: print paused | Mittens: друк на паузі |
| Telegram, `runout` | Mittens: print paused, out of filament | Mittens: друк на паузі, закінчився філамент |
| Telegram closed mark (`CLOSED`), `resumed` | print resumed | друк продовжено |
| Telegram closed mark, `print_ended` | print ended | друк закінчився |

The owner shortened the runout text (ruling 3); the others stand. The web already has the message
"Paused" with «На паузі»; the log line reuses it.

Example. Mittens prints `cat-wand-handle.gcode`. At 14:20 her filament ends and she pauses. The app
shows everyone "Mittens: Print paused: out of filament", and the group chat gets "Mittens: print
paused, out of filament"; nobody's private chat does. Her tile is in "Load filament". The
server restarts at 14:30; "Needs you" still says she has waited since 14:20. Whiskers loads a spool
and resumes at 14:35. The notification closes, "Closed: the print resumed", and Mittens' log on the
System tab reads "Paused: out of filament", "From 14:20 to 14:35".

### Known limits

- A pause that ends while the manager is down is logged and closed with the time the manager next saw
  the printer, not the time it really ended.
- A print that resumed and paused again while the manager was down counts as the same pause: the
  stored job state was `paused` before and after.
- A pause that began before this change is timed from the first snapshot after the update and
  notifies nothing.

## Order and other issues

- Blocked by the group-chat-only issue (`2026-11-03-group-chat-only-notifications.md`): it adds
  `toPrivateChats` and the optional audience of `#notify`, and takes the migration number before this
  one.
- #96 (a runout pause across a restart) also adds a runtime field, a `printers` column, a migration
  and the same five test literals, and edits `foldSnapshot`'s neighbourhood and `sameStored`. There is
  no logic dependency: this plan reads `job.pauseCause` as the farm sees it, and with #96 merged that
  includes a cause filled in after a restart. Whichever merges second rebases and renumbers its
  migration.
- The left-on plan (`2026-11-03-left-on-warning.md`) edits `farm.ts` and `health.ts` in other places.
- #83 (print block notifications that close) adds close reasons too; the second to merge keeps both
  sets in `CLOSE_REASONS`, the texts and the `closed_reason` description.

## Questions for the owner

Where a task depends on an answer below, the agent first looks in the issue for the owner's answer. If
there is none, it builds the **[default]**. A new question that comes up while building goes to the
issue, and the agent waits.

1. Does a pause a person made at the printer notify? Default: yes. The farm cannot tell who paused,
   and a pause waits for someone to resume it either way. Recommended: yes.

## Tasks

### Task 1: The pause in core

**Delegate:** sonnet. A runtime field, a pure step with six rules, a new notification kind and two
close reasons, and farm wiring next to the finish notification; every rule is spelled out above.

**Files:**
- Create: `packages/core/src/pause.ts`, `packages/core/src/pause.test.ts`
- Modify: `packages/core/src/printer.ts`, `packages/core/src/health.ts`, `packages/core/src/hooks.ts`,
  `packages/core/src/notification-closing.ts`, `packages/core/src/farm.ts`,
  `packages/core/src/index.ts`
- Test: `packages/core/src/notification-closing.test.ts`, `packages/core/src/farm.test.ts`,
  `packages/core/src/printer.test.ts` (only `pause: null` in runtime literals)

- [ ] **Step 1: Failing tests** in `pause.test.ts`. A local helper builds a ready snapshot from
  `emptySnapshot('online')` with `klippy: 'ready'` and a job state; runtimes are `initialRuntime` with
  `lastJobState` set; `now` is `new Date('2026-11-03T14:20:00Z')` in the test file:
  - `begins a pause with its cause` (previous `printing`, next `paused`, snapshot `pauseCause:
    'runout'`: `began`, `pause` is `{ since: now, cause: 'runout' }`)
  - `begins a pause without a known cause` (cause null)
  - `fills in a cause that shows later and keeps the start` (next and previous `paused`, pause with
    cause null since 14:20, snapshot with `runout` at 14:21: cause `runout`, since 14:20, not `began`)
  - `keeps a known cause when the snapshot no longer shows one`
  - `times a pause that began before it was recorded without notifying` (previous and next `paused`,
    `pause` null: pause since now, not `began`)
  - `ends the pause when the print resumes or the job ends` (`printing`, `complete`, `cancelled`,
    `standby`: `ended` is the pause, `pause` null)
  - `changes nothing while the printer is offline or Klipper is not ready`
- [ ] **Step 2: Failing tests** in `notification-closing.test.ts`, next to `closes an offline
  notification once the printer is online` (line 77):
  - `keeps a pause notification open while the printer is paused`
  - `closes a pause notification as resumed when the print runs again`
  - `closes a pause notification as ended when the job is over` (not printing, not paused)
  Add `paused: false` to the file's `PrinterState` helper.
- [ ] **Step 3: Failing tests** in `farm.test.ts`, a new `describe('pauses')` after `notifies once
  when a print finishes` (line 684), with `setup([printer('a', awaitingCheck)])`:
  - `notifies once when a print pauses, with the runout cause`: push `online('printing')`, then a
    paused snapshot with `pauseCause: 'runout'` twice; one `print_paused` with reason `runout`,
    `recipientIds` null, `toGroupChats` true and `toPrivateChats` false.
  - `notifies a pause without a cause with no reason`.
  - `closes the pause notification when the print resumes and logs the pause`: pause at 14:20 (set the
    clock), advance 15 minutes, push `online('printing')`; the notification's `closedReason` is
    `resumed`, and `store.events` holds `{ printerId: 'a', condition: 'paused', subject: 'runout' }`
    from 14:20 to 14:35.
  - `closes it as ended when the print is cancelled while paused` (`closedReason` `print_ended`, and a
    `print_cancelled` notification follows).
  - `keeps the pause across a restart and waits since it began`: `setup` with
    `printer('a', { everConnected: true, lastJobState: 'paused', lastKlippy: 'ready', pause: { since: new Date('2026-10-26T00:40:00Z'), cause: 'runout' } })`;
    push the paused snapshot; no new notification, and `farm.view('a')?.waitingSince` is 00:40.
  - `saves the pause once`: wrap `saveRuntime` as the test at line 986 does; two paused snapshots save
    the runtime once for the pause.
  - `logs nothing when the log cannot be written, and still closes the notification`: `store.addLogEvent`
    throws; the hook error handler gets it with tap `printer-log`.
  Add `pause: null` to the `printer()` factory (line 286) and `addLogEvent` with an `events` array to
  `MemoryStore`.
- [ ] **Step 4: Run** `pnpm exec vitest run packages/core/src/pause.test.ts packages/core/src/notification-closing.test.ts packages/core/src/farm.test.ts`.
  Expected: FAIL.
- [ ] **Step 5: Implement** "The current pause", "The farm" and "The notification and its closing" in
  core, and `PrinterLogEvent` `'paused'`.
- [ ] **Step 6: Run** the same command, `pnpm exec vitest run packages/core` and
  `pnpm --filter @plastic-barrel/core typecheck`. Expected: PASS. Other packages may fail to typecheck
  until Task 2.
- [ ] **Step 7: Commit** `feat(core): notify when a print pauses and keep when it paused`.

### Task 2: Store it

**Delegate:** haiku. Two nullable columns with checks and descriptions, a read and a write, an optional
argument on one method, the store wiring, and a mechanical field in five test literals.

**Files:**
- Modify: `packages/db/src/database.ts`, `packages/db/src/printers.ts`, `packages/db/src/printer-log.ts`,
  `packages/db/src/migrations.ts`, `packages/api/src/store.ts`, `packages/api/src/schemas.ts`
- Create: `packages/db/src/migrations/00NN-pause.ts`
- Test: `packages/db/src/printers.test.ts`, `packages/db/src/printer-log.test.ts`
- Modify (only `pause: null` in the runtime literal): the five test files listed in "Scope"
- Regenerated: `docs/schema.md`, `packages/sdk/openapi.json`, `packages/sdk/src/schema.d.ts`

- [ ] **Step 1: Failing tests:**
  - `printers.test.ts`, next to the `finishedAt` round trip (line 104): `keeps the current pause
    across a read` (`updateRuntime` with `pause: { since, cause: 'runout' }`, then with
    `cause: null`, then `pause: null`; `get` returns each).
  - `printers.test.ts`: `refuses a pause cause without a time` (an `update printers set pause_cause =
    'runout'` with `paused_at` null in plain SQL fails).
  - `printer-log.test.ts`: `writes an event that lasted from one time to another` (`addEvent` with
    `raisedAt` 14:20 and `clearedAt` 14:35: the listed entry has both times and severity `info`; the
    `open` warnings do not include it).
  Add `pause: null` to the other `updateRuntime` literals of the file.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/db/src/printers.test.ts packages/db/src/printer-log.test.ts`
  (needs `pnpm db:up`). Expected: FAIL.
- [ ] **Step 3: Implement** "Storage", the `addEvent` argument, `addLogEvent` in the API's store and the
  descriptions in `schemas.ts` ("The printer log entry"). Register the migration in `MIGRATIONS`.
- [ ] **Step 4:** Add `pause: null` to the five test literals in "Scope".
- [ ] **Step 5: Run** `pnpm docs:schema`, `pnpm api:generate`, the command of Step 2,
  `pnpm exec vitest run packages/db packages/api packages/ext-telegram` and `pnpm typecheck`.
  Expected: PASS; `docs/schema.md` lists `printers.paused_at` and `printers.pause_cause` with their
  descriptions and the new texts of the three other columns.
- [ ] **Step 6: Commit** `feat(db): store the current pause and log pauses`, with `docs/schema.md` and
  the regenerated client.

### Task 3: Texts in the web and Telegram

**Delegate:** haiku. Entries in existing text maps and a reason branch, with catalogs and tests; no new
component.

**Files:**
- Modify: `packages/web/src/features/notifications/kinds.tsx`,
  `packages/web/src/features/printer/HealthPanel.tsx`, `packages/ext-telegram/src/messages.ts`
- Test: `packages/web/src/features/notifications/Notifications.test.tsx`,
  `packages/web/src/features/printer/PrinterPage.test.tsx`, `packages/ext-telegram/src/messages.test.ts`
- Regenerated: both message catalogs

- [ ] **Step 1: Failing tests:**
  - `Notifications.test.tsx`: `says why a print paused` (a `print_paused` with reason `runout` reads
    "Print paused: out of filament"; one with reason null reads "Print paused"), and
    `says the print resumed on a closed pause` (closed with `resumed` reads "Closed: the print
    resumed").
  - `PrinterPage.test.tsx`, near `keeps the log, the host and the configuration files on a System
    tab a link opens` (line 374): a `paused` entry with subject `runout` from 14:20
    to 14:35 reads "Paused: out of filament" and "From 14:20 to 14:35".
  - `messages.test.ts`: `names a paused print and its cause, in both languages` (the four Telegram lines
    of "Texts"), and in `says why a notification closed, in both languages` the two new reasons.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/web/src/features/notifications packages/web/src/features/printer/PrinterPage.test.tsx packages/ext-telegram/src/messages.test.ts`.
  Expected: FAIL.
- [ ] **Step 3: Implement** "Texts". In `kinds.tsx`, `useNotificationText` gets a `pauses` map
  (`runout`) used when `kind === 'print_paused'`. In `messages.ts`, `notificationLine` returns the
  runout line for `print_paused` with reason `runout` before it looks in `NOTIFICATIONS`.
- [ ] **Step 4: Run** `pnpm i18n:extract`, then fill in the Ukrainian `msgstr` of the new messages
  with the texts above, then `pnpm i18n:check`.
- [ ] **Step 5: Run** the command of Step 2 and `pnpm typecheck`. Expected: PASS.
- [ ] **Step 6: Commit** `feat(web): show print pause notifications and logged pauses`.

### Task 4: The full check

**Delegate:** haiku. Commands only.

- [ ] **Step 1:** Run `pnpm check`. Expected: it passes.
- [ ] **Step 2 (optional, say in the pull request whether you did it):** with `pnpm db:up`,
  `pnpm dev:sim`, `pnpm dev:server` and `pnpm dev:web`, add the fourth simulated printer
  (`http://localhost:17104`, API key `dev-key`). At minute 7 of every 10 it runs out of filament and
  pauses: a "Print paused: out of filament" notification arrives. Two minutes later it resumes: the
  notification closes, and the printer's System tab lists the pause with its start and end. Never
  point the stack at a real printer.

## Review Focus

- Only a ready snapshot changes the pause, so a dropped connection neither ends it nor logs it.
- One notification per pause: a repeat snapshot, a later cause and a restart do not notify again.
- The notification has `toPrivateChats: false`; the app and the group chats get it.
- The notification closes with `resumed` or `print_ended` from the stored job state, and stays open
  while the printer is offline and paused.
- The log entry is written once, with the pause's start and the time its end was seen.
- After a restart, `waitingSince` of a paused printer is the stored start.
- The migration's descriptions, and `docs/schema.md` regenerated, not edited.
- Ukrainian texts use «ви» and match "Texts".

## Rulings

1. Where the time of a pause is kept: in the printer's runtime state, so the wait counts from the pause
   after a restart, and as one printer log entry per pause, written when it ends. The owner chose this
   on 2026-11-03, before the issue was posted.
2. Who gets it: everyone in the app; in the chats only the group chats, not the private chats. People
   who only clear plates and start prints should not be bothered; whoever wants the full stream of
   events turns on the group chat's notifications. Once a permission to control printers online exists,
   it goes to the people who hold it (backlog {12.4bg}). The owner ruled this on 2026-11-03.
3. The runout text is short: "Print paused: out of filament", without asking to load a spool. The owner
   ruled this on 2026-11-03 and left the other texts and defaults as they are.

Decisions made while building, against `main` at `543c0eb`, for the owner to confirm:

4. `PauseCause` gained `jam` after this plan was written. The pause keeps it like `runout`: the check on
   `pause_cause` allows both, and the texts follow the printer tile's "Filament stuck": "Print paused:
   filament stuck", "Paused: filament stuck", Telegram "Mittens: print paused, filament stuck", in
   Ukrainian «Друк на паузі: філамент застряг», «На паузі: філамент застряг», «Mittens: друк на паузі,
   філамент застряг». The texts and descriptions above name only `runout`.
5. The test of the log line lives in `HealthPanel.test.tsx`, where the panel's other log entries are
   tested, not in `PrinterPage.test.tsx`.
6. `#trackWaiting` takes `entry.runtime.pause?.since` whatever the state, not only while the state is
   `paused` as "The farm" says. A printer with a check starts its wait when it opens, while its state is
   still `offline`, so the plan's rule counted the wait from the restart on such a printer.

The pull request adds its own rulings here, each with a link to the owner's comment when it records a
decision.
