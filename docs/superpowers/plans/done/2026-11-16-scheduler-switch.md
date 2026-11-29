# Scheduler Switch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended)
> or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`)
> syntax for tracking.

**Goal:** A person with the permission `scheduler.mode` switches the scheduler between Auto and Shadow on
the farm page. Every change is recorded and announced, the farm page and the bot's `/status` show the
mode, and every printer carries a mark that says who starts its next print.

**Architecture:** The switch writes the existing farm setting `schedulerMode` through a small service
that both the new route and the settings route call. The service records the change in a new table,
announces it as a farm notification, sends a stream event and wakes the scheduler loop, which already
withdraws its jobs when it leaves `on`. The web app reads the mode state from a new route, draws a
segmented control in the farm page header and one shared mode mark in every printer tile.

**Tech Stack:** TypeScript on Node 24, Fastify with TypeBox, Kysely on PostgreSQL, React with React Aria
Components and Lingui, grammY, vitest.

**Spec:** `docs/superpowers/specs/2026-11-16-scheduler-switch-design.md` ("the spec"; bare section
numbers below are its own).

**Where `main` stands (16 November 2026, `e2cc2d42`):**

- `schedulerMode` is a farm setting: `SCHEDULER_MODES` and its definition in
  `packages/core/src/settings.ts`, written by `PUT /api/settings/farm` (`settings.manage`) in
  `packages/api/src/routes/settings.ts` through `SettingsService.setFarm` (`packages/api/src/settings.ts`).
- `createSchedulerLoop` (`packages/api/src/scheduler-loop.ts`) rereads the mode on every settings change
  and pokes the loop with `settings_changed`. `SchedulerLoop.poke` (`packages/core/src/scheduler/loop.ts`)
  resolves when the run that saw the event is over. On a change of mode `#decideOnce` aborts the jobs
  when the mode is not `on`; `#startDueJobs` says which reservations are due.
- `GET /api/scheduler/decisions` (`packages/api/src/routes/scheduler.ts`, `printers.view`, kiosk) answers
  `{ mode, decisions }`. The web reads it with `useSchedulerDecisions`
  (`packages/web/src/features/scheduler/queries.ts`).
- Permissions are the lists `PERMISSIONS` and `PERMISSION_KIOSK` in `packages/api/src/permissions.ts`.
  Built-in role defaults are `BUILTIN_ROLES` in `packages/core/src/builtin-roles.ts`; delivery at start
  (`planDelivery`, `deliverBuiltinRoles`) adds a new default to an existing farm, and `admin` holds every
  permission. The web's permission texts are in `packages/web/src/features/access/permissions.ts`.
- Farm notifications: the `NotificationKind` union in `packages/core/src/hooks.ts`, `farm.announce` in
  `packages/core/src/farm.ts` (used from the API by `routes/print-blocks.ts`), closing kinds in
  `packages/core/src/notification-closing.ts`, the bot's texts `FARM_NOTIFICATIONS` and
  `BLOCK_NOTIFICATIONS` in `packages/ext-telegram/src/messages.ts`, the web's in
  `packages/web/src/features/notifications/kinds.tsx`.
- The clearing hold is the pattern for "who set it": migration `0012-clearing-holds.ts`, `HoldRepository`
  (`packages/db/src/holds.ts`), `routes/hold.ts`. Migrations are registered in
  `packages/db/src/migrations.ts`; the highest is `0115`.
- The farm page header is `PageHeader` (`packages/web/src/app/PageHeader.tsx`: `title`, `summary`,
  `actions`) in `packages/web/src/features/farm/FarmOverview.tsx`. `can(me, permission)` is in
  `packages/web/src/app/session.ts`. Stream events are handled in `packages/web/src/app/events.ts`.
- The printer's mode shows in three places: `TileBody` in `features/farm/PrinterTile.tsx`, `ModeMark` in
  `PrinterCards.tsx` and `ModeIcon` in `PrinterTables.tsx`, all through `useModeLabel` in `states.tsx`,
  which names only manual. The kiosk, the board and the walk-through reuse these.
- `/status` is in `packages/ext-telegram/src/bot.ts` with `statusText` in `messages.ts`.
- The mode choice of the settings is `ChoiceCards` in
  `packages/web/src/features/settings/SchedulerSettings.tsx`.
- User pages: `docs/user/{en,uk}/getting-started/overview.md` (the words "Mode" and "Scheduler"),
  `daily-work/your-day.md` ("The Farm page"), `daily-work/chat-bot.md`. Shots: `farm-overview`,
  `farm-phone`, `kiosk-overview`, `walk-through`, `clearing-hold` in `tools/doc-screenshots/shots.ts`.

## Global Constraints

- Node 24. One logical change per commit in the format of `CONTRIBUTING.md`, last line
  `Co-Authored-By: Claude <noreply@anthropic.com>`. Copy `.private-terms` into the worktree first.
- Write the failing test first. Domain code reads no system time. Run only the touched tests and
  typecheck, then `pnpm typecheck` at the root once; the coordinator runs the full `pnpm check`.
- The migration takes the next free number on `origin/main` when the pull request opens (`0116` today).
  `describeTable` for the table and every column, then `pnpm docs:schema`.
- `pnpm api:generate` after route changes; `pnpm i18n:extract` after string changes, every message with
  its Ukrainian from spec section 11.
- A server you run sets `PB_PRINT_WRITE_HOSTS=127.0.0.1` and talks only to `pnpm dev:sim`.
- UI follows `docs/design/style-guide.md` and its Review section on rendered screens at 1728, 1440, 390
  and 375. The owner approved static drawings of the header and the mark; they are not in the
  repository, and spec sections 5 and 6 describe them.

## Phases

Two pull requests: the server and the bot (Phases 1 and 2), then the screens and the user pages
(Phases 3 and 4).

### Phase 1: the server

#### Task 1.1: the permission

- [ ] Failing tests: `packages/api/src/permissions.test.ts` (the permission exists and is closed to
  kiosks), `packages/core/src/builtin-roles.test.ts` (the operator holds it) and
  `packages/core/src/builtin-delivery.test.ts` (an existing farm's operator gets it at start).
- [ ] Add `scheduler.mode` to `PERMISSIONS` and `PERMISSION_KIOSK` (`false`), and to the operator's
  defaults in `BUILTIN_ROLES`. No migration: delivery at start covers it.
- [ ] `docs/api/permissions.md` gets its row.

#### Task 1.2: the history table

- [ ] Failing repository tests in `packages/db/src/scheduler-mode-changes.test.ts`: a change round-trips
  with its person and name; `latest()` gives the newest or null; `list(limit)` is newest first; deleting
  the user keeps the row and the name.
- [ ] Migration `scheduler_mode_changes`: `id`, `from_mode`, `to_mode` (checked against the three
  modes), `changed_by_id` (users, `on delete set null`), `changed_by_name`, `at`. Register it, describe
  it, add the table type to `packages/db/src/database.ts`, run `pnpm docs:schema`.
- [ ] `SchedulerModeChangeRepository` with `record`, `latest` and `list`.

#### Task 1.3: the switch service and its routes

- [ ] Failing tests in `packages/api/src/routes/scheduler-mode.test.ts`, on `printFarm` as
  `routes/scheduler.test.ts` uses it:
  - `PUT /api/scheduler/mode` to `shadow` and back to `on` changes the setting, records a row each time
    with the person, and `GET /api/scheduler/mode` answers the mode, the time and the name;
  - the same mode again records nothing (3.4);
  - with the scheduler `off` it answers 409 `scheduler_off` (4.3);
  - a viewer gets 403, a kiosk is refused, an operator may switch (4.1, 4.2);
  - a body with `off` fails validation;
  - `PUT /api/settings/farm` with a changed `schedulerMode` records a row and one with other keys only
    records none (9.3);
  - `GET /api/scheduler/mode-changes?limit=2` is newest first.
- [ ] Failing test in `packages/api/src/scheduler-on.e2e.test.ts`: a farm in `on` with a start that is
  heating; after `PUT /api/scheduler/mode` to `shadow` answers, the bed target is off, the run is
  cancelled, the reservation is still there and a running print on another printer goes on (3.1). After a
  switch back to `on` the due reservation starts (3.2).
- [ ] `SchedulerModeSwitch` in `packages/api/src/scheduler-mode.ts`: `state()`, `changes(limit)` and
  `set(mode, by)`. `set` reads the mode in force, returns when it is the same, writes the setting,
  records the change, announces it (Task 1.4), sends the stream event (Task 1.5) and awaits
  `loop.poke({ kind: 'settings_changed' })`. It takes the clock from its dependencies.
- [ ] Routes in `packages/api/src/routes/scheduler-mode.ts`, registered in `app.ts`: the three of spec
  section 10 with their permissions and kiosk flags. The settings route calls the service when
  `schedulerMode` is among the changes and differs from the mode in force.
- [ ] `docs/api/errors.md` gets `scheduler_off`. Run `pnpm api:generate`.

#### Task 1.4: the notification

- [ ] Failing tests in `packages/core/src/farm.test.ts` and `notification-closing.test.ts`: announcing
  `scheduler_mode_changed` stores a farm notification with the person, the mode before and the mode
  after; it goes to the group chats and to the holders of `scheduler.mode` without the one who switched
  (7.4); a later one closes the earlier (7.5).
- [ ] Add the kind to `NotificationKind` with its payload (`by`, `from`, `to`), to the closing kinds,
  and to the API's notification schema. The service of Task 1.3 announces through `farm.announce`.
- [ ] Web: the kind's look and text in `features/notifications/kinds.tsx`, with a test beside the
  existing ones.

#### Task 1.5: the stream event

- [ ] Failing test beside the existing stream tests of the API: a switch sends one `scheduler_mode` event
  with the state of `GET /api/scheduler/mode`.
- [ ] Send it from the service. The web's handler comes in Task 3.1.

### Phase 2: the bot

#### Task 2.1: `/status` and the notification text

- [ ] Failing tests in `packages/ext-telegram/src/messages.test.ts` and `bot.test.ts`: `statusText`
  opens with "Scheduler: Auto" or "Scheduler: Shadow" in both languages and has no such line for `off`
  (8.1); the three texts of spec 7.3 in English and Ukrainian, the Ukrainian worded without a gender;
  the notifier sends the kind at once, outside the grouping window (7.4).
- [ ] `/status` reads `GET /api/scheduler/decisions` for the mode next to its two existing reads.
  Add the texts to `FARM_NOTIFICATIONS` and the kind to the notifier.

### Phase 3: the screens

#### Task 3.1: the mode state in the web app

- [ ] Failing tests for a `useSchedulerMode` query in `features/scheduler/queries.ts` and for the
  `scheduler_mode` event in `app/events.test.tsx`: the event replaces the cached state and marks the
  decisions stale.
- [ ] Implement the query, the mutation (`PUT /api/scheduler/mode`) and the event handler.

#### Task 3.2: the switch in the header

- [ ] Failing tests in `features/farm/SchedulerSwitch.test.tsx` and `FarmOverview.test.tsx`:
  - with the permission, a `SegmentedControl` "Scheduler" with "Auto" and "Shadow" and the caption
    "since 19:30, Bob"; an older change shows the date (5.1, 5.3);
  - pressing "Shadow" saves at once; pressing "Auto" opens the confirmation with the due starts or the
    line for none, and saves on "Switch to Auto" only (3.3, 5.6);
  - without the permission, the line "Scheduler: Shadow" with the caption and no control (5.4);
  - with the mode `off`, or a failed read, nothing (5.5, 5.7);
  - a refused switch shows an `Alert` with the reason and the control returns (5.7).
- [ ] `SchedulerSwitch` in `features/farm/`, with the confirmation as a `ConfirmDialog`. The due starts
  come from a helper `dueStarts(decisions, printers, now)` with its own unit tests: start decisions whose
  pre-heat time has come, on ready printers, without those awaiting a confirmation.
- [ ] Place it in `FarmOverview`: in the header's actions before "Walk-through" on a computer, a row of
  its own under the summary on a phone (5.2). `PageHeader` may need a slot for that row; keep its other
  users unchanged.
- [ ] The read-only line on the kiosk overview by the counts and on the board (5.4).

#### Task 3.3: the mode mark

- [ ] Failing tests in `features/farm/states.test.tsx` (new) for `modeMark(schedulerMode, printerMode)`:
  the five rows of the table in 6.1. Failing tests in `PrinterTile.test.tsx`, and one each for
  `PrinterCards` and `PrinterTables`: the mark's icon, tone and words in Auto, in Shadow and for a manual
  printer; no mark with the scheduler off or for a printer out of service (6.1, 6.6).
- [ ] One `ModeMark` component in `features/farm/` that the tile, the cards and the tables use in place
  of their own; `useModeLabel` keeps serving the callers that need the plain word.
- [ ] `docs/design/style-guide.md`, "Icons": the mode mark, its three looks and the owner's date.

#### Task 3.4: the settings page

- [ ] Failing tests in `features/settings/SchedulerSettings.test.tsx`: the options read Off, Shadow and
  Auto (2.4); saving a change to Auto asks the confirmation (9.2); the last changes are listed under the
  choice, "16 Nov 19:30 · Bob · Auto → Shadow" (7.2).
- [ ] Implement, reusing the confirmation of Task 3.2. Add the permission's label and hint to
  `features/access/permissions.ts`.
- [ ] `pnpm i18n:extract`, the Ukrainian from spec section 11, `pnpm i18n:check`.

#### Task 3.5: render and review

- [ ] Run a stand of your own on the simulator with the scheduler in Auto and in Shadow, one printer in
  manual and one out of service. Shoot the farm page, the confirmation, the read-only line, the kiosk
  overview and the settings in both languages at 1728, 1440, 390 and 375, and run the style guide's
  Review on them. Put the result in the pull request.

### Phase 4: the user pages

#### Task 4.1: text and shots

- [ ] `docs/user/en/getting-started/overview.md`: "Scheduler" reads Off, Shadow, Auto and names the
  switch; "Mode" names the mark. `daily-work/your-day.md`: the switch, its confirmation and the three
  marks under "The Farm page". `daily-work/chat-bot.md`: the line in `/status`. The page that lists
  roles and permissions, if one exists, gets `scheduler.mode`.
- [ ] The same in `docs/user/uk/`, with the names from the Ukrainian catalog, then
  `pnpm docs:user --stamp` for each page and `pnpm docs:user --check`.
- [ ] The documentation farm (`tools/doc-screenshots/farm.ts`) runs with the scheduler in Auto for the
  farm shots. Retake `farm-overview`, `farm-phone`, `kiosk-overview`, `walk-through` and
  `clearing-hold`, and any other shot whose tiles changed.

## Left to the builder

- Whether `PageHeader` gets a new slot or the farm page lays its header out itself (Task 3.2).
- The Ukrainian wording of the notification without a gender (spec section 11).
- Whether the mode state rides on `GET /api/scheduler/decisions` as well; the spec only asks for the
  route of 10.2.
