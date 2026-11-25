# Notifications That Follow the Work Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make channels speak about visits instead of single printers: record what is sent and who acted
from where, send stopped and lost prints at once with their reason, send one message per visit that rings
once and calls people in turn, ask a person who works off their shift whether they are at the farm, tell
the person who starts prints about free printers, greet a person with what happened while nobody was
there and say goodbye when the farm needs nothing more from them, and then get the farm ready for the
person who is coming.

**Architecture:** The server decides; a channel renders. Pure rules go to `packages/core`: the route of
each notification (`notification-route.ts`), the call of a visit and its turn (`visit-call.ts`), the free
printers (`free-printers.ts`) and, in Part 3, preparation (`visit-prep.ts`). `packages/db` gains the record
of messages and presses, a table of actions with the channel they came from, and the columns the routes
need. `packages/api` stores the shelf and the private chats of every notification, keeps the state of
each visit's message (`visit-calls.ts`), and gives channel extensions one feed per kind of message under
`/api/channel-links/…`, as the visit reminders do today. `packages/ext-telegram` replaces
`VisitAnnouncer` and `VisitReminders` with one `VisitMessages`, sends the Now shelf from `Notifier` at
once, and reports every message and press it handles.

**Tech Stack:** TypeScript on Node 24, Kysely on PostgreSQL, Fastify with TypeBox, tapable hooks, React with
React Aria Components and Lingui, grammY in the Telegram extension, vitest, the Moonraker simulator.

**Spec:** `docs/superpowers/specs/2026-11-13-notifications-design.md` ("the spec"; bare section numbers
below are its sections) and ADR 0020. Part 3 builds `docs/superpowers/specs/2026-11-13-visit-preparation-design.md`
("the preparation spec", cited as P1 to P9). Braced numbers such as {4.8.6a} are the main design,
`docs/superpowers/specs/2026-10-25-farm-manager-design.md`. "M2c" is
`docs/superpowers/specs/2026-11-07-m2c-queues-design.md`.

**Where `main` stands (14 November 2026, `e24a3d46`):**

- Notifications are raised in `packages/core/src/farm.ts`: `#notify(entry, kind, condition, bed, audience)`
  for printer state, `announce(kind, reason, audience, about)` and `announceOnce(…)` for the rest, which
  `print-start.ts` (`#tell`, `print_start_failed`), `repeat.ts` (`Repeats.notStarted`,
  `repeat_not_started`), `run-tracker.ts` (`run_needs_details`), `uploads.ts`, `catalog.ts`,
  `printer-distributions.ts` and `routes/print-blocks.ts` call. A `FarmNotification`
  (`packages/core/src/hooks.ts`) carries `recipientIds`, `toGroupChats`, `toPrivateChats` and
  `privateChatIds`; the last is the people on shift at the printer's location when it was raised
  (`#privateChatIds` through the `ShiftResolver` of `packages/api/src/recipients.ts`, {4.8.9}).
  `#notifyPause` and the left-on warning pass `toPrivateChats: false` {4.8.8}. `print_failed` carries no
  reason (`#notificationReason`); Klipper's own words reach `printer_log` as `klipper_shutdown` with
  `notifies: false` (`packages/core/src/health.ts`) and the snapshot as `stateMessage`.
- `packages/ext-telegram` runs as its own process with an API token. `Notifier` (`notifier.ts`) collects
  notifications per chat for `groupS` and sends them as one message, with clear buttons from
  `clear-buttons.ts` (`controlRows`, `notifierOutbox`, `waitingRunsOf`). `VisitAnnouncer` (`visits.ts`)
  polls `GET /api/channel-links/visit-notices` {4.8.10} and edits from the `visits` event;
  `VisitReminders` (`reminders.ts`) polls `GET /api/channel-links/visit-reminders` {4.8.6} and carries
  "I'm going" (`GOING`, `NOT_GOING`, `BUTTON_DATA`). All three keep the ids of the messages they sent in
  memory only.
- The visit plan is `nextVisits` and `dueReminder` in `packages/core/src/visit.ts`, served by
  `packages/api/src/routes/visit.ts` (`visitPlan`, `visitPlans`, the reminders route). "I'm going" is
  `FarmRuntime.goOnMyWay` and `cancelOnMyWay`, stored in `on_my_way` (one open per location) and ended
  with `visit`, `cancelled`, `timed_out` or `replaced`.
- A visit is only `lastVisitAt(locationId)` (`#recordVisit`, kept as `locations.last_visit_at`).
  `clearPlates(ids, by, said)` knows who cleared; `clearNeedsCheck(ids)` does not.
  `PlateClearing.clear(…, by, source: RepeatSource)` knows `web`, `bot` or `printer` and keeps neither.
  No row records a clear or a confirmed check.
- Presence changes are `presence_changes` (`stay_until` among them), written by
  `POST /api/presence/changes` and by `POST /api/channel-links/:channel/:address/presence` for the bot's
  `/staying` (`presence-commands.ts`).
- The repeat refuses on any spool warning, `may_run_short` included (`Repeats`, `spoolWarnings`);
  `startRunouts` in `packages/api/src/spool-runout.ts` already gives the advice `change_now` or
  `leave_it` per slot.
- The highest migration is `0089-print-run-filament-curve`.

## The three parts

**Part 1, the record and the Now shelf (Phases 1 and 2).** It changes what reaches a chat about a stopped
print and starts measuring. Phase 1 merges and runs on the farm for some days before Phase 2 changes what
people get, so there is a "before".

**Part 2, visits and the dispatcher (Phases 3 to 6).** The visit message with its turn and the question,
the dispatcher messages, the first call of a shift, and the three faults section 9 names.

**Part 3, getting the farm ready (Phases 7 and 8).** The nozzle temperature of a print, then lights and
heat for the person who is coming.

## Global Constraints

- Node 24. One logical change per commit in the format of `CONTRIBUTING.md`, header at most 72 characters,
  last line `Co-Authored-By: Claude <noreply@anthropic.com>`. Copy `.private-terms` from the main checkout
  into the worktree before the first commit.
- Tests: run only the tests and the typecheck of what a task touched (`pnpm exec vitest run <files>`,
  `pnpm --filter @plastic-barrel/<name> typecheck`). The main session runs the one full `pnpm check` after
  the rebase, before the merge; a build session does not.
- Write the failing test first. Domain code reads no system time: it takes a `Clock` or a `now: Date`.
  Timers in `packages/api` and `packages/ext-telegram` take the `Clock` they are given.
- Writes to printers (Phase 8) are built and tested only against `packages/moonraker-sim`. A server an agent
  runs for itself sets `PB_PRINT_WRITE_HOSTS=127.0.0.1`.
- Name work by capability, never by consumer: "the feed of visit messages for a channel", not "for the
  bot". Every `/api/channel-links/…` route here is written so a second channel extension could use it.
- Every new table and column gets `describeTable` in its migration; `pnpm docs:schema` after every
  migration and `docs/schema.md` committed with it. Migration numbers below are provisional: take the next
  free one, and register it in `packages/db/src/migrations.ts` (an import and a map entry).
- A new setting goes into `SETTINGS`, into `UserSettingKey` or `PrinterSettingKey` where it belongs, and
  into the lists of `packages/api/src/routes/settings.ts` where `leftOnWarnMin` appears.
- `pnpm api:generate` after every route change; `docs/api/permissions.md` and `docs/api/events.md` follow
  every new permission and event.
- The owner's rule for every task: a chat gets only what someone running or looking after the farm must act
  on now. Everything else is app only. No button asks a person to confirm what the farm can see from facts.
- The app's notification centre and its badge keep showing every notification to everyone it is for,
  as today. Only what channels send changes.
- Exact values from the spec:
  - shelves `now`, `visit`, `dispatcher`, `log`;
  - visit message states `planned`, `time_to_go`, `on_the_way`, `postponed`, `done`, and `nobody_going`
    added by R11;
  - action channels `web`, `bot`, `printer`;
  - settings: `visitCallGatherMin` 5 (farm, user), `visitNextNearMin` 15 (farm, user), `visitCallTurnMin`
    10 (farm), `freePrintersNoticeMin` 5 with 0 off (farm), `deliveryLogDays` 90 (farm), `pausedHotNozzle`
    `warn` or `off`, default `warn` (`CATALOG`), `printFinishedInChat` off (user), `wakeOnFailure` off
    (user); in Part 3 `visitLights` on (farm, user), `visitNozzleHeat` off (`CATALOG`);
  - one message for the same cause on several printers within 60 seconds; a Now message sent once more
    after 15 minutes when someone is on site and nothing changed; a `bed_out_of_level` or `light_stuck_on`
    warning goes to the dispatcher once it has lasted 5 minutes;
  - preparation constants: 10 minutes after the last action, 2 minutes before a light goes off, 15 °C
    between the file and what was seen.
- English and Ukrainian strings together; `pnpm i18n:extract` and `pnpm i18n:check` after UI changes. The
  Ukrainian UI keeps «ви», «плита», «тека». Bot texts live in `packages/ext-telegram/src/messages.ts` with
  both languages.
- UI follows `docs/design/style-guide.md` (ADR 0019): read it before a screen task and run its Review
  section on the rendered result. Settings sections follow the left list of the settings pages.
- Examples are cats and cat toys: printers Mittens, Socks, Tiger, Luna, Ginger, Whiskers, Smokey; people
  Ann and Bob; the filament "Whisker Works PLA Matte Black"; the cat wand toy and the laser mouse. No
  Russian anywhere.

## Rulings

Decisions the spec leaves to the builder, made here so tasks agree. **[default]** unless marked. The ones
the owner should look at first are repeated under "Values the owner ruled on"; on 2026-11-14 the owner
ruled on those marked so there and on every **[default]** value of both specs.

- **R1. The server decides, the channel renders.** Which shelf a notification is on, which private chats
  get it, when a visit calls whom, which state a visit message is in and what it lists are worked out in
  `packages/api` from rules in `packages/core`. A channel extension reads them from feeds and turns them
  into text, buttons, sends, edits and deletions. A second channel would need no rule of its own.
- **R2. The record.** Two tables. `channel_messages`: `id`, `channel`, `address`, `chat_kind`, `user_id`
  (the linked user, null for a group), `shelf` (one of the four, or `reply` for an answer to a command),
  `state` (a visit message state, else null), `location_id` (null), `printer_ids uuid[]`,
  `notification_ids uuid[]`, `rang boolean`, `ref text` (the channel's own message id), `sent_at`,
  `edited_at`, `removed_at`. `channel_presses`: `id`, `channel`, `address`, `user_id`, `message_id`
  (null when the message is not in the record), `action text` (the callback's verb such as
  `on_my_way`, `postpone`, `clear`), `at`. The extension writes them through
  `POST /api/channel-links/:channel/messages`, `PATCH /api/channel-links/:channel/messages/:id` and
  `POST /api/channel-links/:channel/presses`, permission `channels.link`. After a restart it reads its
  still editable messages back (`GET /api/channel-links/:channel/messages?since=`) so it can edit what it
  sent before; the in-memory maps of `Notifier`, `VisitAnnouncer` and `VisitReminders` stop being the
  only memory. Ruled by the owner on 2026-11-14.
- **R3. Actions keep where they came from.** A new table `farm_actions` holds one row per clear of a plate
  that waited, per confirmed check and per "spool replaced": `id uuid` primary key; `kind text` with a
  check (`plate_cleared`, `check_confirmed`, `spool_replaced`); `printer_id uuid null` references
  `printers`, set null on delete; `printer_name text` (the name at the time, as `print_runs` keeps it);
  `location_id uuid` references `locations` (the printer's location at the time); `run_id uuid null`
  references `print_runs`, set null on delete (the run whose plate was cleared, else the run on the
  printer if any); `user_id uuid null` references `users`, set null on delete (null when nobody is
  known); `via text` with a check (`web`, `bot`, `printer`); `at timestamptz`. Indexes `(location_id,
  at)` and `(user_id, location_id, at)`. A plate cleared twice gives one row, the first. Ruled by the
  owner on 2026-11-14, schema included. Starts keep `print_runs.started_via`, "I'm going"
  `on_my_way.via`, presence changes `presence_changes.via`. `farm_actions` is the action's own row: it is
  not pruned by `deliveryLogDays`. It also answers who made the last visit today (5.4), who worked
  outside their presence (6), who cleared the free printers (8) and when a person last acted (P2).
- **R4. Clearing and checking name the person and the channel.** `FarmRuntime.clearPlates(ids, by, said)`
  becomes `clearPlates(ids, actor, said)` and `clearNeedsCheck(ids)` becomes `clearNeedsCheck(ids,
  actor)`, with `actor: { userId: string | null; via: ActionVia }`; `replaceSpool(printerId, fullG)` gains
  the same `actor`. A plate the printer's snapshot clears (a print started on it) records `via:
  'printer'` and no person. `plateCleared` keeps `by` and gains `via`.
- **R5. The route of a notification** is a pure function `routeOf(kind, reason, context)` in
  `packages/core/src/notification-route.ts` returning `{ shelf, ring, toDispatcher, atNight, afterS }`.
  `context` says whether a print was running (for `printer_offline`). The farm stores `shelf` on the
  notification (`notifications.shelf`), and `privateChatIds` becomes the private chats of that shelf at
  that moment: Now goes to the people on site and the dispatchers; Dispatcher to the dispatchers and the
  person who acted; Visit to nobody once Phase 3 lands (the visit message carries it), except the people
  with `printFinishedInChat`; Log to nobody. `recipientIds` (who sees it in the app) does not change.
- **R6. Night.** A location is "at night" when `ShiftResolver(locationId, now)` returns nobody. A Now
  notification raised at night whose route has `atNight: false` is stored with `held = true` and goes to
  no private chat, except the chats of people with `wakeOnFailure` on. The block of 5.8 is the
  notifications of the location with `held = true` that are still open when the call goes out.
- **R7. Dispatchers.** The spec's dispatcher is a person with `prints.start`. In `main` the built-in
  operator role has `prints.start`, so every operator would get the Now shelf at any hour and every
  "free and waiting" message. This plan adds a permission `prints.dispatch` ("hears of free printers and
  of failures at any hour"), and a dispatcher is a person with it. The operator and viewer roles do not
  get it. A new built-in role `dispatcher` ("Dispatcher", «Диспетчер») holds every operator permission
  plus `prints.dispatch`; it is an entry in `BUILTIN_ROLES` and needs no migration. A farm that wants an
  operator to dispatch moves that person to the dispatcher role or gives the permission to a custom
  role. See "Holes found", H1. Ruled by the owner on 2026-11-14.
- **R8. Group chats.** The spec leaves them alone. A group chat keeps getting the Now shelf and the visit
  message (it rings once, at "time to go", like the reminders today); it gets no Dispatcher message and no
  Log. The rule "nothing that matters goes to group chats only" holds because every Now and Visit
  message also has private addressees. Ruled by the owner on 2026-11-14.
- **R9. One call per location.** The call is worked out once per location with the values in force there
  (`inForce` of `GET /api/visit`: the values of the people on site, the farm's when nobody is), not once
  per chat. The user scale of `visitCallGatherMin` and `visitNextNearMin` (section 11) applies through
  `inForce`. See H6. Ruled by the owner on 2026-11-14.
- **R10. A postponed visit is an answer.** `on_my_way` gains `kind` (`going` or `postponed`) and
  `until` stays; a postponed answer runs until the next visit's time plus `onMyWayTimeoutMin`. One open
  answer per location covers both kinds: "I'm going" by another person ends a postponed answer with
  `replaced`, and "Going now" turns `postponed` into `going` for the same person (5.3). It is kept across a
  restart like "I'm going". `remindsAgain` in `packages/core/src/on-my-way.ts` treats both kinds alike: a
  cancel within `CANCEL_GRACE_S` (2 minutes) of answering calls nobody again, a later one calls everyone
  on site (ruled by the owner on 2026-11-14).
- **R11. The turn** is kept by `VisitCalls` (`packages/api/src/visit-calls.ts`) per location and visit,
  in memory, rebuilt after a restart from `channel_messages` (state `time_to_go`, the visit's location,
  `sent_at`). The first wave is the person on site with the latest `farm_actions` row of the location
  today (the location's own day, by its time zone); with none, everyone on site. The second wave is
  everyone else on site after `visitCallTurnMin`. An answer by anyone ends the turn.
  "Time to go" also carries "Not going" (ruled by the owner on 2026-11-14; the spec's table in 5.1 gives
  that state "I'm going" alone). A decline is no answer: it ends nobody's way and leaves the turn
  running, but the person is not called again for this visit, and once everyone of the current wave has
  declined the next wave is called at once instead of after `visitCallTurnMin`. A person who declined
  gets no "no need to go" (5.5). `VisitCalls` keeps the declines per visit with the turn and rebuilds them
  after a restart from `channel_presses` (action `decline` on the visit's `time_to_go` message) and from
  the app's own decline. When every person on site has declined, the message turns silently into
  `nobody_going` ("Nobody is going: Mittens, Socks") in every chat and keeps "I'm going", so anyone may
  change their mind; a notification `visit_declined` (Dispatcher shelf, no sound) names the location, the
  visit's time and its printers; and nobody is called for this visit again. The next call is the next
  visit of the plan. Ruled by the owner on 2026-11-14.
- **R12. The question of section 6** goes out when a `farm_actions` row with a person (`plate_cleared` or
  `check_confirmed`) falls outside that person's presence at the location (the stretches `presenceAt`
  gives, without the visit tolerance). It is asked at most once a day per person and location (the
  location's own day, by its time zone), whether or not the person answered; ruled by the owner on
  2026-11-14. Its answers are presence changes through
  the existing `POST /api/channel-links/:channel/:address/presence`: "1 hour" and "2 hours" are
  `stay_until` now plus that; "Until 22:00" offers the whole hour two hours ahead, rounded up (a clear at
  19:40 offers 22:00); "Leaving now" changes nothing and is only recorded as a press.
  Amended on 2026-11-14 by the question until when (`2026-11-14-shift-end-question-design.md`,
  section 9): the question reuses its feed, message and answers (`ShiftEndQuestions`,
  `GET /api/channel-links/shift-end-questions`, `ShiftEndQuestionMessages`); when the planner has
  visits to offer, they replace "1 hour" and "2 hours"; and "once a day" holds after a time or
  "Don't ask today", while after "Don't know yet" or silence the chat may ask again, an hour apart and
  at most three times a day.
- **R13. Checks that are nobody's news (7.3)** are those with reason `restart` or `unclean_shutdown` (a
  restart of the manager), `left_out_of_service` and `first_connection` (a person caused them). They go to
  the Log shelf. `reconnected`, `klipper_error`, `emergency_stop`, `print_failed`, `print_cancelled`,
  `preheat_timeout` and `homing_failed` stay on Now. Ruled by the owner on 2026-11-14.
- **R14. The reason of a failure** is the snapshot's `stateMessage` when Klipper is in `shutdown` or
  `error` as the job fails, else null. `#notificationReason` takes it for `print_failed` and
  `print_cancelled`; `needs_check` keeps its check reason. The bot prints it after "Klipper stopped:".
- **R15. `printer_online`** is no longer raised. The `printer_offline` message closes with `online`, and
  the extension edits it ("back at 21:07"). The kind stays in the type for old rows.
- **R16. A Now message is always edited when its state ends**, whatever the chat's `closedMessages`;
  `closedMessages` keeps governing the other shelves. Ruled by the owner on 2026-11-14.
- **R17. Delays live in the feed, not in the bot's guess.** `routeOf(…).afterS` (300 for
  `bed_out_of_level` and `light_stuck_on`) becomes `notifications.deliver_at`; a notification that closes
  before it is due never reaches a chat. The Now repeat after 15 minutes is an event
  `notification_repeat { id, privateChatIds }` that `NowRepeats` (`packages/api/src/now-repeats.ts`) raises
  once per notification when it is still open and someone is on site.
- **R18. The free printers** are those whose plate was cleared (a `farm_actions` row `plate_cleared`)
  at least `freePrintersNoticeMin` ago with no run begun since, which are in service, have no latched
  check and no print block in force, and which the scheduler is not about to start (Phase 4 leaves this
  hook empty until M3 starts prints by itself). Printers cleared within one visit (the gap between two
  clears at the location under `visitToleranceMin`) share one message.
- **R19. "What to bring" names a filament by maker, name, material and colour** from the spool the
  printer waits for (`PrinterView.spool`) or, for a filament change, the load the pause names; the count
  is the number of printers of the visit that wait for that filament.
- **R20. Repeat obstacles in the message (5.6)** are the reasons of `Repeats` that a person can act on
  before leaving: `spool_unknown`, `colour_refused`, `no_version`, `several_tools`. `may_run_short`
  becomes the advice line of 4.5.14 instead (5.6, 5.7). Everything else (`print_blocked`, heating, power)
  is left out.

## Review Focus

1. **Two answers at once.** Ann presses "I'm going" in her chat while Bob presses "I'll go on the next one"
   in his: one answer wins, the other gets the message of 5.5, and nobody is called again by mistake.
   Pinned in Tasks 3.2 and 3.5.
2. **The turn after a restart.** The manager restarts four minutes after Ann was called: Bob is not called
   at once, and is called at minute ten. Pinned in Task 3.2.
3. **Night and day on one notification.** A pause raised at 05:50 with nobody on site goes to nobody, and
   the same pause appears in Ann's greeting at 08:00; a pause raised at 08:30 goes at once. Pinned in
   Tasks 2.2 and 5.1.
4. **A message that cannot ring by editing.** "Time to go" is a new message and the planned one is
   removed, so a chat never holds two live messages for one visit. Pinned in Task 3.5.
5. **The farm's heat never fights a person's (Part 3).** The farm takes heat back only while the job is
   paused and the target is exactly the one it set. Pinned in Task 8.3.

## File structure

```
packages/core/src/
  notification-route.ts   routeOf, Shelf, NOW_JOIN_S, NOW_REPEAT_S, LOG_CHECK_REASONS
  visit-call.ts           callAt, nextNear, mayPostpone, firstWave, visitMessageState
  free-printers.ts        freePrinters
  visit-prep.ts           (Part 3) prepPrinters, nozzleTarget, heatBack
packages/db/src/
  channel-messages.ts     ChannelMessageRepository (messages, presses, prune)
  farm-actions.ts         FarmActionRepository
  heater-actions.ts       (Part 3) HeaterActionRepository
  migrations/0090-channel-record.ts  0091-action-via.ts  0092-notification-shelf.ts
             0093-on-my-way-kind.ts  0094-version-nozzle.ts (Part 3)
packages/api/src/
  delivery-log.ts         prune job for deliveryLogDays
  now-repeats.ts          the Now repeat after 15 minutes
  visit-calls.ts          VisitCalls: call, turn, postponed, done
  free-printers.ts        FreePrinters feed
  presence-questions.ts   PresenceQuestions
  visit-prep.ts           (Part 3) VisitPreparation
  heat-watch.ts           (Part 3) HeatWatch: reached, ended
  routes/channel-record.ts  routes/visit-messages.ts  routes/dispatcher-messages.ts
  routes/presence-questions.ts
packages/channel-kit/src/   (since F177; the extensions keep only their outboxes)
  record.ts               recording outbox, press recorder
  notifier.ts             the Now, Dispatcher and Visit shelves of notifications
  visit-messages.ts       VisitMessages (replaces visits.ts and reminders.ts)
  dispatcher-messages.ts  DispatcherMessages
  shift-end-question.ts   the question and its answers (R12 as amended)
packages/web/src/features/settings/  MySettings.tsx, FarmSettingsView.tsx (new sections)
```

## Phases

| Phase | Part | Ships | Needs | Runs in parallel with |
|---|---|---|---|---|
| 1 The record | 1 | actions with their channel, sent messages and presses, the prune job | nothing | 6, 7 |
| 2 The Now shelf and the routes | 1 | shelves, night, dispatchers, the Now messages, the hot nozzle warning, two personal switches | 1 | 6, 7 |
| 3 The visit message | 2 | one message per visit, the earlier call, the turn, "next one", what to bring, the repeat that follows the advice, the question | 2 | 4, 6, 7 |
| 4 Dispatcher messages | 2 | free printers, failed starts and repeats to the dispatcher | 2 | 3, 6, 7 |
| 5 The greeting and the farewell | 2 | the greeting with what happened while nobody was there, the farewell, the apology after it | 3 | 4, 6, 7 |
| 6 Three faults of section 9 | 2 | who set a block, closing kinds, the form's warning | nothing | everything |
| 7 Nozzle temperatures of a print | 3 | the temperature per filament from files, the longest target of a job, every heater write with its heat-up time | nothing | everything |
| 8 Visit preparation | 3 | lights and nozzle heat for the person who is coming | 3, 7 | nothing |

Each phase is one session's pull request. Phases 3 and 4 both edit `packages/ext-telegram/src/main.ts`
and `messages.ts`; the second to merge rebases on the first, which is a small conflict. Phase 1 should run
on the farm for a few days before Phase 2 merges, so the record has a "before".

---

# Part 1: the record and the Now shelf

## Phase 1: The record

### Task 1.1: Actions with the channel they came from

**Files:**
- Create: `packages/db/src/farm-actions.ts`, `packages/db/src/farm-actions.test.ts`,
  `packages/db/src/migrations/0091-action-via.ts`
- Modify: `packages/core/src/farm.ts` (`clearPlates`, `clearPlatesCounted`, `clearNeedsCheck`,
  `replaceSpool`, the snapshot path that clears a plate), `packages/core/src/hooks.ts` (`plateCleared`
  gains `via`; a new hook `actionRecorded`), `packages/api/src/clearing.ts` (`PlateClearing.clear` passes
  its `source` on), `packages/api/src/print-start.ts` and `packages/db/src/print-runs.ts`
  (`started_via`), `packages/core/src/on-my-way.ts` and the `on_my_way` repository (`via`),
  `packages/db/src/schedules.ts` (`presence_changes.via`), every route that clears, confirms, replaces a
  spool, starts, answers "I'm going" or changes presence (`routes/printers.ts`, `routes/channel-clear.ts`,
  `routes/visit.ts`, `routes/presence.ts`, `routes/printer-gcode-files.ts` for service files), the store
  (`packages/api/src/store.ts`), `docs/schema.md`
- Test: `packages/db/src/farm-actions.test.ts`, `packages/core/src/farm.test.ts`,
  `packages/api/src/clearing.test.ts`, `packages/api/src/routes/channel-clear.test.ts`

**Interfaces:**
- Produces: `type ActionVia = 'web' | 'bot' | 'printer'`; `interface Actor { userId: string | null; via:
  ActionVia }`; `interface FarmAction { id; kind: 'plate_cleared' | 'check_confirmed' | 'spool_replaced';
  printerId: string | null; printerName: string; locationId; runId: string | null; userId: string |
  null; via: ActionVia; at: Date }`;
  `class FarmActionRepository { record(action: Omit<FarmAction, 'id'>): Promise<FarmAction>;
  since(locationId: string, from: Date): Promise<FarmAction[]>; lastBy(userId: string, locationId:
  string): Promise<FarmAction | null> }`; hook `actionRecorded: AsyncParallelHook<[FarmAction]>`; the
  `FarmStore` method `recordAction`.
- Columns: `print_runs.started_via text null`, `on_my_way.via text null`, `presence_changes.via text
  null` (null for rows from before), each with a check on the three values.

- [ ] **Step 1: Write the failing tests:** `a clear from the web records plate_cleared with the person and
  web`, `a clear from the bot records bot`, `a service file clear records printer and no person`, `a print
  started on a waiting plate records printer`, `confirming a check records check_confirmed with the
  person`, `spool replaced records the person and the channel`, `a plate cleared twice records once`,
  `since lists the location's actions oldest first`, `a start from the bot stores started_via bot`, `an
  answer from the bot stores via bot on on_my_way`.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/db/src/farm-actions.test.ts packages/core/src/farm.test.ts packages/api/src/clearing.test.ts`; expected FAIL (needs `pnpm db:up`).
- [ ] **Step 3: Implement** R3 and R4. Every caller passes an `Actor`; the web routes pass `via: 'web'`,
  the `/api/channel-links/…` routes `via: 'bot'`, service files and macros `via: 'printer'`. The row is
  written before the printers are published, beside `#recordVisit`.
- [ ] **Step 4: Run**; expected PASS. `pnpm docs:schema`, `pnpm api:generate` if a body changed.
- [ ] **Step 5: Commit** `feat: record who cleared, checked and replaced, and from where`

### Task 1.2: Sent messages and presses

**Files:**
- Create: `packages/db/src/channel-messages.ts`, `packages/db/src/channel-messages.test.ts`,
  `packages/db/src/migrations/0090-channel-record.ts`, `packages/api/src/routes/channel-record.ts`,
  `packages/api/src/routes/channel-record.test.ts`, `packages/api/src/delivery-log.ts`,
  `packages/api/src/delivery-log.test.ts`
- Modify: `packages/core/src/settings.ts` (`deliveryLogDays`, integer 1 to 3650, default 90, scope
  `farm`), `packages/api/src/app.ts`, `packages/web/src/features/settings/FarmSettingsView.tsx` (the
  number beside the notification settings), `docs/schema.md`

**Interfaces:**
- Produces: `ChannelMessageRepository { add(message): Promise<ChannelMessage>; update(id, change: {
  editedAt?; removedAt?; state?; printerIds?; notificationIds?; rang? }): Promise<void>;
  editable(channel, since: Date): Promise<ChannelMessage[]>; addPress(press): Promise<void>;
  pruneBefore(at: Date): Promise<{ messages: number; presses: number }>; between(from, to):
  Promise<{ messages; presses }> }`; routes of R2; `GET /api/channel-record?from=&to=`
  (`notifications.manage`) for measuring, answering the messages and presses of a period as JSON.
- `DeliveryLog` runs `pruneBefore(now - deliveryLogDays)` once at start and then every 24 hours by its
  `Clock`; notifications are never pruned.

- [ ] **Step 1: Write the failing tests:** `a message is recorded with its shelf, printers and ring`, `an
  edit sets edited_at`, `a press keeps the message it was on`, `a press on an unknown message keeps no
  message id`, `editable lists the channel's messages of the last 48 hours not removed`, `pruning removes
  messages and presses older than deliveryLogDays and leaves notifications`, `an extension token without
  channels.link is refused`, `the record of a period needs notifications.manage`.
- [ ] **Step 2: Run** the new tests; expected FAIL.
- [ ] **Step 3: Implement** R2 and the prune job.
- [ ] **Step 4: Run**; expected PASS. `pnpm docs:schema`, `pnpm api:generate`, `pnpm i18n:extract`.
- [ ] **Step 5: Commit** `feat: record what channels send and what people press`

### Task 1.3: The Telegram extension reports what it sends

**Files:**
- Create: `packages/ext-telegram/src/record.ts`, `packages/ext-telegram/src/record.test.ts`
- Modify: `packages/ext-telegram/src/main.ts` (wrap `notifierOutbox`, `botOutbox`, `plainOutbox`),
  `notifier.ts`, `visits.ts`, `reminders.ts` (pass shelf, state, printers and notifications with each send),
  `bot.ts` and `clear-buttons.ts` (record each callback), `presence-commands.ts` (replies as `reply`),
  `fake-telegram.ts`

**Interfaces:**
- Consumes: the routes of 1.2.
- Produces: `recordingOutbox(outbox, recorder, about)`; `PressRecorder.record(ctx, action)`. A failed
  write to the record is logged and never stops a message. On start the extension reads `editable` and
  seeds the maps it edits from, so a restart no longer forgets what it sent.

- [ ] **Step 1: Write the failing tests:** `a notification message is recorded with its notification ids`,
  `a reminder is recorded as visit time_to_go and rang`, `a next-visit message is recorded as visit
  planned without a ring`, `an edit is reported`, `a press of I'm going is recorded`, `the record being
  down does not stop a message`, `after a restart a mark still edits the message sent before it`.
- [ ] **Step 2: Run** with `fake-telegram.ts`; expected FAIL.
- [ ] **Step 3: Implement.** Until Phase 3 the shelves are those of today: notifications `visit` for
  `print_finished`, the rest `now`; reminders and next-visit messages `visit`.
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat(telegram): report sent messages and presses to the record`

## Phase 2: The Now shelf and the routes

**Refreshed on 2026-11-17 against `main` at `9d9b8c94`.** Since the plan was written:

- The channel-neutral bot logic moved from `packages/ext-telegram` into `packages/channel-kit` (F177, #340):
  `Notifier` (`notifier.ts`), the texts (`messages.ts`), the buttons (`controls.ts`, `presses.ts`), the
  record (`record.ts`), the events client (`events-client.ts`), `VisitAnnouncer` (`visits.ts`) and
  `VisitReminders` (`reminders.ts`). A channel extension gives only an outbox: `send`, `edit` and how a
  press arrives. Telegram's outboxes sit in `packages/ext-telegram/src/clear-buttons.ts`, `visits.ts` and
  `reminders.ts`; Google Chat's in `packages/ext-google-chat/src/outbox.ts`.
- Google Chat is a second channel (`packages/ext-google-chat`, #343 and #345). It cannot send a direct
  message without a sound (Google spec 1.6), holds ordinary messages through a person's quiet hours and
  sends what is still open when the stretch ends (`QuietDigest`, 7.7). A space may keep a day thread, in
  which the bot replies only with what the space's settings choose (`DayReplies`, 8.4); `Notifier`'s
  `skips` leaves the rest out.
- Quiet hours (#309) made "danger to the hardware" a notion of its own (`ringsInQuiet`,
  `QUIET_DANGER_CONDITIONS` in `packages/core/src/quiet-hours.ts`).
- New kinds the route table of section 9 does not name: `one_off_waiting` (plain printing 4.5),
  `spool_replaced_question` (main design 4.5.16), `manual_left` (printer control 11.3) and
  `scheduler_mode_changed` (scheduler switch 7.3, 7.4). Their routes are R29.
- The highest migration is `0118-channel-link-switches`; Phase 2 takes the next free one.

Phase 2 builds every rule in `packages/core` and `packages/api` and every change of delivery in
`packages/channel-kit`, so Telegram and Google Chat get it with no rule of their own. A channel extension
changes only where its outbox cannot do what the shelf asks (a silent send).

Rulings added on 2026-11-17 **[default]**:

- **R29. Routes of the kinds added since.** `one_off_waiting` is Dispatcher with a sound, to the
  dispatchers and the sender. `spool_replaced_question` is Now to the people on site only (somebody
  resumed the print at the printer; a dispatcher away from the farm cannot answer it), held at night.
  `manual_left` and `scheduler_mode_changed` keep the audience their raiser chose, at once, like the
  clearing holds and the print blocks.
- **R30. A silent send where a channel cannot be silent.** A Dispatcher message without a sound goes to a
  Google Chat direct message as an ordinary message: it rings, or waits through quiet hours, as any
  message there does. Telegram sends it with `disable_notification`.
- **R31. A day thread hears what its settings choose.** A Google Chat space with a day thread keeps
  replying only with what its settings name (danger, time to go, presence, printer notifications). The
  Now shelf reaches the space as a reply when the space asks for printer notifications; danger stays a
  reply of its own. A space without a day thread is a group chat and gets the Now shelf (R8).
- **R32. `printFinishedInChat` lands with Phase 3.** It has an effect only once "print finished" leaves
  the chats, which is Phase 3. Phase 2 keeps "print finished" as today (to the people on site, in the
  grouping window) and adds only `wakeOnFailure`.

### Task 2.1: The route of every kind

**Files:**
- Create: `packages/core/src/notification-route.ts`, `packages/core/src/notification-route.test.ts`
- Modify: `packages/core/src/index.ts`

**Interfaces:**
- Produces: `type Shelf = 'now' | 'visit' | 'dispatcher' | 'log'`; `interface Route { shelf: Shelf; ring:
  boolean; onSite: boolean; dispatchers: boolean; actor: boolean; atNight: boolean; afterS: number;
  ownAudience: boolean }`; `routeOf(kind, reason, context: { printing: boolean }): Route` following the
  table of section 9, R13 and R29; `NOW_JOIN_S = 60`; `NOW_REPEAT_S = 900`; `LOG_CHECK_REASONS`;
  `HARDWARE_CONDITIONS` (`QUIET_DANGER_CONDITIONS` and `paused_hot_nozzle`); `groupChatsGet(shelf)`
  (R8).

- [ ] **Step 1: Write the failing tests,** one per row of section 9 and R29: `print_paused is now, rings,
  waits at night`, `a hardware warning is now and reaches the dispatcher at night`, `left_on reaches the
  dispatcher at night`, `paused_hot_nozzle reaches the dispatcher at night`, `a check after a restart of
  the manager is log`, `a check after a failure is now`, `printer_offline while printing is now, else
  dispatcher without a ring`, `bed_out_of_level is dispatcher after 300 seconds without a ring`,
  `spoolman_mismatch is log`, `run_needs_details goes to the person who acted without a ring`,
  `print_start_failed is dispatcher with a ring`, `upload_waiting is log`, `catalog_rate_limited is
  log`, `print_finished is visit`, `a hold keeps its own audience`, `one_off_waiting reaches the
  dispatchers and the sender`, `spool_replaced_question reaches the people on site only`.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/core/src/notification-route.test.ts`; expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat(core): route each notification to a shelf`

### Task 2.2: Shelves, night and dispatchers on the server

**Files:**
- Create: `packages/db/src/migrations/<next>-notification-shelf.ts`, `packages/api/src/now-repeats.ts`,
  `packages/api/src/now-repeats.test.ts`
- Modify: `packages/core/src/farm.ts` (`#notify`, `#notifyPause`, `announce`, `announceOnce`,
  `#privateChatIds` becomes `#chatsFor(route, locationId, actorId)`, the left-on call, `printer_online`
  per R15, `#notificationReason` per R14), `packages/core/src/hooks.ts` (`FarmNotification.shelf`,
  `held`, `deliverAt`), `packages/core/src/settings.ts` (`wakeOnFailure`, `on`/`off`, default `off`,
  scope personal), `packages/core/src/builtin-roles.ts`, `packages/api/src/permissions.ts`,
  `packages/web/src/features/access/permissions.ts`, `docs/api/permissions.md` (`prints.dispatch`, R7),
  `packages/api/src/recipients.ts` (who is a dispatcher, who wakes on a failure), `run-tracker.ts`,
  `print-start.ts`, `repeat.ts`, `uploads.ts` (pass the person who acted), `packages/api/src/events.ts`,
  `docs/api/events.md` (`notification_repeat`), `packages/api/src/store.ts`, `packages/db/src/notifications.ts`,
  `packages/api/src/schemas.ts`, `packages/api/src/routes/settings.ts`, `docs/schema.md`
- Test: `packages/core/src/farm.test.ts` (or a new `farm-routes.test.ts`), `packages/api/src/recipients.test.ts`

**Interfaces:**
- Consumes: `routeOf` (2.1), `ShiftResolver`.
- Produces: columns `notifications.shelf text not null default 'now'` (old rows read as today),
  `notifications.held boolean not null default false`, `notifications.deliver_at timestamptz null`;
  `FarmRuntime.setAudiences({ dispatchers, wakeOnFailure })`; `announce(…, about.actorId)`; event
  `notification_repeat { id, privateChatIds }`.

- [ ] **Step 1: Write the failing tests:** `a pause by day reaches the people on site and the dispatcher`,
  `a pause at night reaches nobody and is held`, `a pause at night reaches a person with wakeOnFailure`,
  `left_on at night reaches the dispatcher`, `a print_failed carries Klipper's message`, `a check after a
  restart of the manager reaches no chat`, `printer_online is no longer raised`,
  `print_start_failed reaches the person who started and the dispatcher`, `run_needs_details reaches
  the person who cleared`, `the same notification is in the app for everyone it was for`, `a Now
  notification still open after 15 minutes with someone on site is repeated once`, `one that closed is
  not repeated`, `an operator is no dispatcher`, `an admin is`, `the dispatcher role holds every operator
  permission and prints.dispatch`, `a log notification goes to no group chat`.
- [ ] **Step 2: Run**; expected FAIL.
- [ ] **Step 3: Implement** R5, R6, R7, R14, R15, R17, R29. `toPrivateChats: false` disappears from
  `#notifyPause` and the left-on warning. `privateChatIds` is always a list for a routed notification, so
  `addressedTo` in `channel-kit` needs no change.
- [ ] **Step 4: Run**; expected PASS. `pnpm docs:schema`, `pnpm api:generate`.
- [ ] **Step 5: Commit** `feat: send stopped prints at once to the people on site and the dispatcher`

### Task 2.3: The Now shelf in every channel

**Files:**
- Modify: `packages/channel-kit/src/notifier.ts`, `messages.ts`, `events-client.ts`
  (`notification_repeat`, `shelf`, `held`, `deliverAt`), `packages/ext-telegram/src/clear-buttons.ts`
  (`notifierOutbox`: a silent send), `packages/ext-telegram/src/main.ts`,
  `packages/ext-google-chat/src/outbox.ts`, `packages/ext-google-chat/src/day-replies.ts` (R31),
  `packages/ext-google-chat/src/main.ts`
- Test: `packages/ext-telegram/src/notifier.test.ts`, `packages/channel-kit/src/messages.test.ts`,
  `packages/ext-google-chat/src/day-replies.test.ts`

**Interfaces:**
- Consumes: 2.2.
- Produces: `NotifierOptions.send(address, text, rows, ring, silent)`. `Notifier` sends `now` at once
  outside `groupS`; a notification of the same kind and reason within `NOW_JOIN_S` of a Now message, and
  the check a failure latches on the same printer, join that message by an edit. `dispatcher` goes at once,
  silent unless the route rings; `visit` as today until Phase 3; `log` never, not even in a quiet-hours
  digest. A notification with `deliverAt` waits for it and is dropped when it closes first.
  `notification_repeat` sends the message once more. A closed Now notification always edits its message
  (R16): "Tiger: resumed at 21:07".

- [ ] **Step 1: Write the failing tests:** `a pause goes out at once though the group window is ten
  minutes`, `two runouts within a minute are one message`, `a runout and a jam within a minute are two`,
  `a failed print and its check are one message`, `a dispatcher message is silent`, `a log notification
  is never sent`, `a light stuck on for three minutes is never sent`, `a repeat sends the message again`,
  `a resumed pause edits the message though closedMessages is leave`, `print_failed reads Klipper
  stopped: lost communication with the MCU`, `a quiet-hours digest leaves out the log`.
- [ ] **Step 2: Run**; expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat(channels): send the Now shelf at once and edit it when it ends`

### Task 2.4: A long pause with a hot nozzle

**Files:**
- Modify: `packages/core/src/left-on.ts` (or a sibling `paused-heat.ts`), `packages/core/src/health.ts`
  (condition `paused_hot_nozzle`, `notifies: true`), `packages/core/src/farm.ts` (`#stepLeftOn` or its
  sibling), `packages/core/src/settings.ts` (`pausedHotNozzle`, `CATALOG`, `warn`/`off`, default `warn`),
  `packages/api/src/routes/settings.ts`, `packages/web/src/features/notifications/kinds.tsx`,
  `packages/channel-kit/src/messages.ts`, the printer settings section where `leftOnWarnMin` sits
- Test: `packages/core/src/left-on.test.ts`, `packages/core/src/farm.test.ts`

**Interfaces:**
- Produces: a `printer_warning` with condition `paused_hot_nozzle` when the job has been paused longer than
  `leftOnWarnMin`, the nozzle target is above zero and nobody is on site; it clears when any of those stops
  holding. The warning carries the temperature (`value`) and the start of the pause.

- [ ] **Step 1: Write the failing tests:** `Tiger paused since 20:55 with 220 °C warns after leftOnWarnMin
  with nobody on site`, `someone on site, no warning`, `a target of 0, no warning`, `off on the model, no
  warning`, `resuming clears it`, `it never changes a temperature`.
- [ ] **Step 2: Run**; expected FAIL.
- [ ] **Step 3: Implement.** The route of 2.1 already sends it to the dispatcher at any hour. The
  "Switch the nozzle off" button of printer control 11.1 is not part of this task.
- [ ] **Step 4: Run**; expected PASS. `pnpm i18n:extract`.
- [ ] **Step 5: Commit** `feat: warn of a long pause that keeps the nozzle hot`

### Task 2.5: The personal switch and the dispatch permission on screen

**Files:**
- Modify: `packages/web/src/features/settings/MySettings.tsx` (`wakeOnFailure` in the notification
  section), `packages/web/src/features/access/permissions.ts` (the label of `prints.dispatch`), their tests;
  `docs/user/` pages on notifications, chats and roles, in English and Ukrainian

- [ ] **Step 1: Write the failing tests:** `the notification section shows the switch off`, `turning it on
  saves it for the person`, `the roles page lists Hear of free printers and failures at any hour`.
- [ ] **Step 2: Run**; expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run**; expected PASS. `pnpm i18n:extract`; render at 1440 and 375 and run the style
  guide's Review section; retake the shots the change touches.
- [ ] **Step 5: Commit** `feat(web): wake on a failure at night, and the dispatcher role`

---

# Part 2: visits and the dispatcher

## Phase 3: The visit message

**Refreshed on 2026-11-17 against `main` at `9d9b8c94`.** What changed since the plan was written, and
what it means for this phase:

- The visit message is built once, in `packages/channel-kit/src/visit-messages.ts`, and replaces
  `VisitAnnouncer` (`channel-kit/src/visits.ts`) and `VisitReminders` (`channel-kit/src/reminders.ts`) in
  both extensions. Each extension keeps only its outbox: Telegram in `packages/ext-telegram/src/visits.ts`
  and `reminders.ts` (renamed to `visit-messages.ts`), Google Chat in `packages/ext-google-chat/src/outbox.ts`.
  The outbox gains `remove` (Telegram `deleteMessage`, Chat `spaces.messages.delete`).
- Google Chat cannot ring by editing (Google spec 7.8), as the plan already assumed for some channels:
  "Time to go" is a new message in every channel, and the planned message is removed.
- A Google Chat direct message cannot be silent (Google spec 1.6). The planned message and every edit stay
  silent there, since an edit never rings; the "no need to go" message of 5.5 rings anyway, as it should.
- A Google Chat space with a day thread shows the next visit in its head message
  (`packages/ext-google-chat/src/head.ts`, `day-thread.ts`) and replies "Time to go" in the thread with a
  mention of whoever the reminder is for (`day-replies.ts`, Google spec 8.4). Under this phase the reply
  follows the visit message: it goes out at the call, mentions the people of the wave being called
  (5.4), and is edited as the message changes; the head keeps reading `GET /api/visit`. A space without
  a day thread is a group chat (R8).
- Presses: Telegram's callbacks are handled in `packages/ext-telegram/src/bot.ts` and Google Chat's card
  clicks in `packages/ext-google-chat/src/direct.ts` and `space-presence.ts`, both through the
  channel-neutral `channel-kit/src/presses.ts`. The new answers (`postpone`, `going_now`, `decline`) are
  parsed and posted there once, with data under Telegram's 64 bytes.
- Quiet hours landed (#309): `QuietHoursService.quietAt(userId, at)` in `packages/api/src/quiet-hours.ts`
  says who the turn passes over (5.4). A person in quiet hours is called silently, and the next wave is
  called at once when everyone of the current wave is quiet.
- `printFinishedInChat` lands here with the removal of "print finished" from the chats (R32).
- `repeatStopsOnShortSpool` (catalogue scale, default on) exists since M2c: with it off a repeat ignores
  every spool warning. Task 3.4 keeps that switch and changes only what "on" means.
- The question of Task 3.6 reuses `ShiftEndQuestionMessages` (`channel-kit/src/shift-end-question.ts`)
  and its feed, as R12 as amended says.

Built on 2026-11-17 in one pull request: Tasks 3.1, 3.2, 3.5 and 3.7, and the "what to bring" and
"change the spool" lines of Task 3.3. Left for a follow-up: the repeat obstacles and the runout advice
of Task 3.3, Task 3.4 (the repeat follows the advice) and Task 3.6 (the question of a person who works
off shift). Choices made while building:

- `visitCallGatherMin` and `visitNextNearMin` take the farm's values; a person's own value of them is
  stored but not yet in force (the values in force of R9 carry the tolerance, interval, idle allowance
  and clearing time only).
- The planned state follows the location's plan (`planFor` with the values in force), not the
  scheduler's forecast, so the planned time and the call come from one source.
- A Google Chat chat gets no planned message and sees a call only once it is called (R30). A space
  with a day thread gets the call as a reply in the thread, still mentioning the linked people on
  shift, not only the wave being called.
- "Not going" is recorded as a press (`decline`); a decline from the app does not exist yet.

Built on 2026-11-25, after a check against the scheduler rethink (its spec of 2026-11-23): the rest of
Task 3.3 and Task 3.4 in one pull request. The rethink left `Repeats`, `startRunouts` and the runout
advice as they were, so neither task changed. Choices made while building:

- `Repeats.outlook(printerId)` answers both halves of what a repeat would meet: the obstacles of R20 and
  the runouts of a spool that may run short with their advice. The feed groups the obstacles by printer
  (`repeatObstacles: [{ printer, reasons }]`) and gives one runout line per printer (`runoutAdvice`): its
  earliest runout, to be changed first when any of its runouts says so.
- A runout is placed only on a Spoolman spool. A spool entered by hand that may run short has no advice,
  shows no runout line, and still stops a repeat, as before.
- The rule of Task 3.4 holds for every repeat, the app's included, not only for channels and service
  files: one rule for "Cleared, repeat" wherever it is pressed.
- A one-off file says nothing in the message; its repeat keeps the rules of plain printing 5.4.

### Task 3.1: The call and the turn as rules

**Files:**
- Create: `packages/core/src/visit-call.ts`, `packages/core/src/visit-call.test.ts`
- Modify: `packages/core/src/settings.ts` (`visitCallGatherMin` integer 0 to 60 default 5 `BOTH`,
  `visitNextNearMin` 0 to 120 default 15 `BOTH`, `visitCallTurnMin` 1 to 120 default 10 `farm`),
  `packages/core/src/index.ts`

**Interfaces:**
- Consumes: `VisitPlan` and `ReadyEntry` from `visit.ts`.
- Produces:
  - `callAt(plan: VisitPlan, now: Date, options: { gatherS; intervalS; idleAllowance; lastVisitAt:
    Date | null }): Date | null`: the moment a first group of the next visit's printers is ready and no
    other printer of it becomes ready within `gatherS`, never before `lastVisitAt + intervalS`, null while
    the idle allowance keeps the visit quiet (5.2);
  - `nextNear(plan, calledAt: Date, nearS: number): { at: Date; printerIds: string[] } | null` (5.3);
  - `mayPostpone(oldestReadyAt: Date, now: Date, intervalS: number): boolean` (5.3, the last rule);
  - `firstWave(onSite: string[], actionsToday: FarmAction[]): string[]` (R11);
  - `type VisitMessageState = 'planned' | 'time_to_go' | 'on_the_way' | 'postponed' | 'done' |
    'nobody_going'`;
    `visitMessageState(input: { calledAt: Date | null; answer: OnMyWay | null; doneAt: Date | null }):
    VisitMessageState`.

- [ ] **Step 1: Write the failing tests:** `Mittens, Socks and Tiger ready at 10:40 and nothing else
  before 10:45 call at 10:40 though Luna ends at 10:50`, `a printer ready at 10:43 moves the call to
  10:43`, `the call keeps the minimum interval after the last visit`, `the idle allowance keeps a lone
  printer quiet`, `Luna ready at 10:50 is near a call at 10:40`, `a printer ready 20 minutes later is not
  near`, `postponing is refused once the oldest plate waited longer than the interval`, `Ann, who cleared
  twice this morning, is the first wave`, `with no visit today everyone on site is the first wave`.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/core/src/visit-call.test.ts`; expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat(core): call a visit once its first group is ready`

### Task 3.2: Visit calls on the server

**Files:**
- Create: `packages/api/src/visit-calls.ts`, `packages/api/src/visit-calls.test.ts`,
  `packages/db/src/migrations/0093-on-my-way-kind.ts`, `packages/api/src/routes/visit-messages.ts`,
  `packages/api/src/routes/visit-messages.test.ts`
- Modify: `packages/core/src/on-my-way.ts` (`kind`, R10), `packages/core/src/farm.ts` (`goOnMyWay` takes
  `kind`; `postponeVisit`, `goNow`), `packages/api/src/routes/visit.ts` (`POST /api/visit/postpone`,
  `POST /api/channel-links/:channel/:address/visit/postpone`, `…/visit/going-now`, `…/visit/decline` and
  `POST /api/visit/decline`; the reminders route
  stays until Task 3.5 removes its last reader), `packages/api/src/app.ts`, `packages/core/src/hooks.ts`
  and `packages/core/src/notification-route.ts` (kind `visit_declined`, R11), `docs/schema.md`

**Interfaces:**
- Consumes: 3.1, `FarmActionRepository` (1.1), `ChannelMessageRepository` (1.2), `ShiftResolver`.
- Produces: `class VisitCalls { current(locationId): VisitCall | null; refresh(): Promise<void> }` where
  `VisitCall = { locationId; visitKey; state: VisitMessageState; calledAt: Date | null; waves: Array<{ at:
  Date; userIds: string[] }>; answer: OnMyWay | null; next: { at: Date; printerIds: string[] } | null;
  printers: VisitPrinter[]; doneAt: Date | null }`; `GET /api/channel-links/visit-messages?channel=`
  (`channels.link`) answering, per linked chat and location, the visit message it should show: `state`,
  `ring` (true for the chat's first `time_to_go` of this visit, and for the "no need to go" message of
  5.5), `buttons` (`going`, `postpone`, `decline` on `time_to_go`, `not_going`, `going_now`, and the clearing controls of M2c 7 for
  the person on the way), the printers in walk order with their action, `next`, `onMyWay`, `language`,
  `timeZone`, `severalLocations`.
- A chat is listed when its user is on site or the chat is a group (R8); `planned` follows the rule of
  `visit-notices` today (`visitNoticeDelayMin` after the last work); a person called and not answering
  gets `noNeedToGo` once someone else answers (5.5).

- [ ] **Step 1: Write the failing tests** with a fixed `Clock`: `the call at 10:40 rings Ann's chat only`,
  `Bob's chat shows the visit silently with who is on the way`, `with no answer Bob is called at 10:50`,
  `Ann's answer ends the turn`, `Ann's Not going at 11:02 calls Bob at once`, `Ann, having declined, is
  not called again and gets no need to go`, `with everyone called at once, Bob's decline alone calls
  nobody new`, `declines survive a restart`, `when Ann and Bob both decline the message reads Nobody is going with I'm
  going and the dispatcher gets visit_declined without a sound`, `after everyone declined nobody is called
  until the next visit`, `Bob, called and silent, gets no need to go when Ann answers`, `a printer
  ready after the call joins the message`, `I'll go on the next one postpones and calls nobody`, `at the
  next visit's time Ann gets one new call with every printer`, `Going now from postponed is going`,
  `another person's I'm going ends a postponed answer with replaced`, `a postponed answer cancelled
  within two minutes calls nobody`, `one cancelled after three minutes calls everyone on site`, `a
  postponed answer survives a restart`, `the turn after a restart at minute four calls Bob at minute ten`, `two answers at once: one
  wins`, `the visit is done when every printer of it was cleared or checked`, `a clearing hold lists
  nothing`.
- [ ] **Step 2: Run**; expected FAIL.
- [ ] **Step 3: Implement** R9, R10, R11. `VisitCalls` listens to `printerUpdated`, `onMyWayChanged`,
  `actionRecorded` and `presenceChanged`, and a timer for the second wave and the next visit's time.
- [ ] **Step 4: Run**; expected PASS. `pnpm docs:schema`, `pnpm api:generate`.
- [ ] **Step 5: Commit** `feat: one visit call per location, in turn, with postponing`

### Task 3.3: What the message says

**Files:**
- Modify: `packages/api/src/visit-calls.ts`, `packages/api/src/routes/visit-messages.ts`,
  `packages/api/src/repeat.ts` (a `Repeats.obstacles(printerId)` that answers the reasons of R20 without
  starting anything), `packages/api/src/spool-runout.ts` (the advice of a printer's next repeat)
- Test: `packages/api/src/visit-calls.test.ts`, `packages/api/src/repeat.test.ts`

**Interfaces:**
- Produces: in each visit message `spoolChanges: string[]` (printer names), `look: string[]` (paused for
  another cause), `take: Array<{ maker; name; material; colour; spools: number }>` (R19), `repeatObstacles:
  Array<{ printer; reason: 'spool_unknown' | 'colour_refused' | 'no_version' | 'several_tools' }>`,
  `runoutAdvice: Array<{ printer; advice: 'change_now' | 'leave_it'; stopsAt: Date | null; waitsUntil:
  Date | null; from: Date; to: Date }>`.

- [ ] **Step 1: Write the failing tests:** `Tiger waiting for a spool adds a Take line for Whisker Works PLA
  Matte Black, 1 spool`, `two printers waiting for it say 2 spools`, `Luna that may run short says change
  the spool before the repeat, or it stops at 20:50 and waits until 08:00`, `a spool that lasts says
  nothing`, `a refused colour is named`, `a busy power source is not named`, `heating is not named`.
- [ ] **Step 2: Run**; expected FAIL.
- [ ] **Step 3: Implement** R19, R20.
- [ ] **Step 4: Run**; expected PASS. `pnpm api:generate`.
- [ ] **Step 5: Commit** `feat: say in a visit what to bring and where a repeat will not work`

### Task 3.4: The repeat follows the advice

**Files:**
- Modify: `packages/api/src/repeat.ts` (`may_run_short` stops a repeat only when `startRunouts` advises
  `change_now`), `packages/api/src/routes/printers.ts` (the route description), `docs/superpowers/specs/2026-11-07-m2c-queues-design.md` 6.2 (a one-line pointer to this change)
- Test: `packages/api/src/repeat.test.ts`

- [ ] **Step 1: Write the failing tests:** `Cleared, repeat on a spool that runs out at 20:50 with
  leave_it starts the print`, `with change_now it stops with may_run_short`, `a refused colour still
  stops`, `an unknown spool still stops`, `a service file repeat follows the same rule`.
- [ ] **Step 2: Run**; expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run**; expected PASS. `pnpm api:generate`.
- [ ] **Step 5: Commit** `feat: let a repeat use up a spool when the advice says so`

### Task 3.5: One visit message in every channel

**Files:**
- Create: `packages/channel-kit/src/visit-messages.ts`, `packages/ext-telegram/src/visit-messages.test.ts`
  (with `fake-telegram.ts`), `packages/ext-google-chat/src/visit-messages.test.ts` (with `fake-chat.ts`)
- Delete: `packages/channel-kit/src/visits.ts`, `reminders.ts`, the Telegram outboxes in
  `packages/ext-telegram/src/visits.ts` and `reminders.ts` and their tests, once every case they pin is
  carried over; the routes `visit-reminders` and `visit-notices` go in the same commit
  (`packages/api/src/routes/visit.ts`, `visit-notices.ts` and their tests)
- Modify: `packages/channel-kit/src/presses.ts` and `messages.ts` (answers `pb:v:<action>:<location id>`
  under 64 bytes, texts), `notifier.ts` (`print_finished` lines only for people with
  `printFinishedInChat`), `controls.ts` (controls under the visit message), `packages/ext-telegram/src/main.ts`,
  `bot.ts`, `fake-telegram.ts` (`deleteMessage`), `packages/ext-google-chat/src/main.ts`, `outbox.ts`,
  `direct.ts`, `day-replies.ts`, `space-presence.ts`; `packages/core/src/settings.ts`
  (`printFinishedInChat`, R32) and `packages/api/src/routes/settings.ts`

**Interfaces:**
- Consumes: the feed of 3.2 and 3.3, the routes of answers.
- Produces: `class VisitMessages<Ref> { start(); stop(); refresh() }` with the outbox `send`, `edit`,
  `remove`, `cannotEdit`. One message per chat and visit key. "Time to go" for a chat that holds a planned
  message is a new message with a sound, and the planned one is removed; every other change is an edit
  without a sound. In a Google Chat space with a day thread the message is a reply in the thread with the
  mentions of the wave being called.

- [ ] **Step 1: Write the failing tests:** `seven finishes between 10:34 and 10:40 and Luna at 10:50 ring
  the chat once`, `the planned message reads Visit at 10:50: 8 printers`, `time to go removes the planned
  message`, `I'm going turns it into You are on the way with clearing buttons and Not going`, `Ann is on the
  way (since 10:41) in Bob's chat`, `the postponed message reads You go at 10:50 with Going now`, `Visit
  done at 11:06: 8 printers cleared`, `the next visit line and two buttons when Luna is near`, `the Take
  line and the runout line`, `a group chat rings at time to go`, `a message that cannot be edited is sent
  again`, `a restart edits the message sent before it`, `no print finished lines by default`, and for
  Google Chat `the same visit in a direct message` and `a day thread replies at the call and mentions the
  wave`.
- [ ] **Step 2: Run** with `fake-telegram.ts` and `fake-chat.ts`; expected FAIL.
- [ ] **Step 3: Implement.** Move every still-valid case of `ext-telegram/src/visits.test.ts`,
  `reminders.test.ts` and `on-my-way.test.ts` into the new tests before deleting the old modules.
- [ ] **Step 4: Run**; expected PASS. `pnpm api:generate`.
- [ ] **Step 5: Commit** `feat(channels): one message per visit that rings once`

### Task 3.6: "Are you at the farm?"

**Files:**
- Modify: `packages/api/src/shift-end-questions.ts` (the trigger "a clear outside presence"),
  `packages/api/src/app.ts`, `packages/channel-kit/src/shift-end-question.ts` and `messages.ts` where the
  text differs
- Test: `packages/api/src/shift-end-questions.test.ts`, `packages/ext-telegram/src/shift-end-question.test.ts`

**Interfaces:**
- Consumes: `actionRecorded` (1.1), `presenceAt`, the presence route of the channel.
- Produces: `GET /api/channel-links/presence-questions?channel=` (`channels.link`) answering, per linked
  private chat, `{ address, locationId, askedFor: FarmAction, language, timeZone, suggestions: [{ kind:
  'hours', hours: 1 }, { kind: 'hours', hours: 2 }, { kind: 'until', at }, { kind: 'leaving' }] }`, each
  once (R12); the extension answers through `POST /api/channel-links/:channel/:address/presence` with
  `stay_until`.

- [ ] **Step 1: Write the failing tests:** `Bob, with no schedule, clearing at 20:00 is asked once`, `his
  second clear at 20:05 asks nothing`, `Until 22:00 writes stay_until 22:00 and Bob is called for the 20:45
  visit`, `no answer changes nothing`, `a clear inside the shift asks nothing`, `a clear from the printer's
  screen asks nobody`, `a clear at 22:30 the same day asks nothing`, `a clear the next day asks again`, `Leaving now writes
  nothing and is recorded as a press`.
- [ ] **Step 2: Run**; expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run**; expected PASS. `pnpm api:generate`.
- [ ] **Step 5: Commit** `feat: ask a person who works off shift whether they are at the farm`

Note of 2026-11-14: build this on the question until when (R12 as amended). The trigger "a clear
outside presence" is new; the record, the feed, the message, the answers and the limits exist. A person
without a schedule gets an open end with `E` now and the latest end at midnight or the next presence at
the location, whichever is earlier.

Built on 2026-11-25, after a check against the scheduler rethink: the question until when runs from its
own feed and the visit forecast since rethink stage 2, and nothing this task needs went. As built:

- `offShiftView` in `core/src/presence/shift-end.ts` works the question out; `ShiftEndFeed` asks it on
  `actionRecorded` (a `plate_cleared` or `check_confirmed` with a person), and
  `ShiftEndQuestions.offShift` asks at once within the limits of R12 as amended. No new route: the feed
  `GET /api/channel-links/shift-end-questions` and `GET /api/presence/shift-end` carry it with
  `kind: 'off_shift'`, so `presence-questions` of the interface above does not exist.
- A clear in the hour before the person's own presence starts asks nothing: that is the start of a
  scheduled shift (notifications design 6). Decided while building.
- The fallback times are rounded up to 5 minutes and dropped after the latest end; with none left, as
  late in the evening, nothing is asked.
- "Leaving now" is the chat's label of "Don't ask today" for this question (`stop_today`): it closes the
  question for the day and changes no presence. The app keeps "Don't ask today", since its quick change
  "Leaving now" sits beside the card.
- After silence or "Don't know yet" a later clear asks again, an hour apart and at most three times a
  day; the question does not ask again by itself on a timer, as the person may have left.

### Task 3.7: The visit settings on screen

**Files:**
- Modify: `packages/web/src/features/settings/FarmSettingsView.tsx` and `MySettings.tsx` (the three numbers
  of 3.1 beside the visit settings, and `printFinishedInChat` in the notification section), the app's "I'm going" control where it shows (`farm/`), which also
  offers "Going now" for a postponed answer of the person, their tests

- [ ] **Step 1: Write the failing tests:** `the farm settings show the three numbers with their defaults`,
  `a person may set the two numbers of their own`, `a postponed answer shows Going now in the app`.
- [ ] **Step 2: Run**; expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run**; expected PASS. `pnpm i18n:extract`; render at 1440 and 375; style guide Review.
- [ ] **Step 5: Commit** `feat(web): settings of the visit call and Going now`

## Phase 4: Dispatcher messages

**Checked against the scheduler rethink and ruled by the owner on 2026-11-25.** The old scheduler is
gone; a printer in auto starts its next plate by itself once cleared, so "free" matters only for the
printers the player will not start, and "about to be started by the scheduler" (R18) comes from the
player's last run. The owner's answers:

1. While the scheduler switch is Off, every free printer is named.
2. With it on, a printer in Manual is named, and so is a printer in auto that the player gives nothing,
   with the player's reason ("nothing in its queues takes its white PLA").
3. That includes a printer the player holds back because no plate passes its queues' conditions now
   ("Night: no plate ends after people leave at 18:00"): it idles, and a dispatcher can put a plate in.
4. A printer the player starts, or whose start waits for a person to confirm it, is not named: the
   confirmation has its own message.

Built on 2026-11-25 in one pull request. As built:

- `freePrinters` (core) groups the clears of the last 24 hours by visit and says where each printer
  stands: `free`, `pending` (not `freePrintersNoticeMin` yet), `started`, or `other` (out of service, a
  check, a block, offline, or a start on its way). A later clear of the same printer means it printed.
- `GET /api/channel-links/dispatcher-messages` gives each dispatcher's private chat (notifications on,
  `prints.dispatch` and `printers.view`, any shift) one item per group, with the reason of each free
  printer (`manual`, or the player's `nothing` reason and the loaded spool) and `schedulerOff`. A group
  that no longer waits comes once more as `done`.
- `DispatcherMessages` (channel kit) sends a group once it has a free printer, without a sound, edits it
  as printers start, edits it once more when it is done and then forgets it; after a restart it edits
  what the record kept, matched by chat and printers. Telegram and Google Chat both run it; a Google
  Chat direct message rings, as every dispatcher message there does.
- The player's reasons are words of the message, not its English sentence, so a Ukrainian chat reads
  them in Ukrainian; the queue that held a printer back by its conditions is not named.
- Failed starts and repeats already reached the dispatcher through the routes of Phase 2.

### Task 4.1: Free printers as a rule

**Files:**
- Create: `packages/core/src/free-printers.ts`, `packages/core/src/free-printers.test.ts`
- Modify: `packages/core/src/settings.ts` (`freePrintersNoticeMin`, 0 to 120, default 5, `farm`),
  `packages/core/src/index.ts`

**Interfaces:**
- Produces: `freePrinters(views: PrinterView[], actions: FarmAction[], now: Date, options: { noticeS;
  toleranceS; blocked: ReadonlySet<string>; aboutToStart: ReadonlySet<string> }): Array<{ key: string;
  printers: Array<{ id; name }>; clearedBy: string | null; clearedAt: Date }>` (R18).

- [ ] **Step 1: Write the failing tests:** `Bob clears three plates at 21:38 and they are free at 21:43`,
  `a printer that started at 21:40 is not listed`, `out of service, a latched check and a print block are
  not listed`, `clears 20 minutes apart are two groups`, `0 lists nothing`, `a printer about to be
  started by the scheduler is not listed`.
- [ ] **Step 2: Run**; expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat(core): find printers that were cleared and wait for a print`

### Task 4.2: The dispatcher feed and its messages

**Files:**
- Create: `packages/api/src/free-printers.ts`, `packages/api/src/routes/dispatcher-messages.ts`, their tests,
  `packages/ext-telegram/src/dispatcher-messages.ts`, `packages/ext-telegram/src/dispatcher-messages.test.ts`
- Modify: `packages/api/src/app.ts`, `packages/ext-telegram/src/main.ts`, `messages.ts`, `record.ts`,
  `packages/web/src/features/settings/FarmSettingsView.tsx` (`freePrintersNoticeMin`)

**Interfaces:**
- Consumes: 4.1, `dispatcherIds` (2.2), `farm_actions`.
- Produces: `GET /api/channel-links/dispatcher-messages?channel=` (`channels.link`) answering per
  dispatcher's private chat the open groups of free printers with `key`, names, `clearedBy`, `clearedAt`,
  and the printers of the group that have started since. `DispatcherMessages` sends one message per group,
  without a sound, and edits it as printers start; a group whose printers all started is edited to say so
  and drops out.

- [ ] **Step 1: Write the failing tests:** `Free and waiting for a print: Mittens, Socks, Tiger. Cleared by
  Bob at 20:00`, `an operator without prints.dispatch gets nothing`, `a start edits the message`, `the
  message does not follow shifts`, `a group chat gets nothing`.
- [ ] **Step 2: Run**; expected FAIL.
- [ ] **Step 3: Implement.** Failed starts and repeats already reach the dispatcher through the route of
  Phase 2; this task only checks that they do.
- [ ] **Step 4: Run**; expected PASS. `pnpm api:generate`, `pnpm i18n:extract`; render the settings
  section; style guide Review.
- [ ] **Step 5: Commit** `feat: tell the dispatcher about free printers`

## Phase 5: The greeting and the farewell

Rewritten on 2026-11-18 with the owner (spec 5.8, rewritten the same day). The overnight block of the first
call becomes the block "While nobody was here" of a greeting, and a farewell comes when the farm needs
nothing more from a person that day.

Rulings added on 2026-11-18 **[default]**:

- **R33. The greeting is part of the visit message.** `GET /api/channel-links/visit-messages` gains
  `greeting: { head: 'morning' | 'afternoon' | 'evening'; whileNobody: WhileNobodyLine[]; nothingHappened:
  boolean } | null`, set on a private chat's first visit message of the person's stretch at the location
  (no visit message in `channel_messages` for that chat and location since the stretch began) and kept
  while that message lasts: a planned message removed when the call rang does not count, so the call
  carries the greeting on; a finished call that called the person this stretch ends it at once, before
  the record says it is done. For the greeting the planned state is listed at once, without waiting for
  `visitNoticeDelayMin`, and with no visit planned it is listed with `at` null. A stretch is a
  `presenceAt` stretch; one that begins within a break of the same day (scheduler design 4.1b) carries the
  stretch before it on. `WhileNobodyLine` is `{ printerIds; names; kind; reason; at }`: the held
  notifications of 2.2 of the location still open, raised since the location was last empty, joined by
  kind and reason. `nothingHappened` is true when the location was empty before the stretch and the block
  is empty.
- **R34. The reply to the question greets.** `POST /api/channel-links/:channel/:address/shift-end` and the
  presence answer of section 6 return the same `greeting` when the person was not on site before the
  answer; the channel appends it to "Until 22:00, noted.", and that person's next visit message carries
  none. The question of section 6 is Task 3.6, which is not built (found on 2026-11-18), so R34 lands
  with it. Until then a person without a schedule who says `/staying` is greeted by the visit message,
  as anyone whose stretch begins.
- **R35. The farewell feed.** `GET /api/channel-links/farewells?channel=` (`channels.link`) lists, per
  private chat and location, the farewell due now: `visitNoticeDelayMin` after `lastWorkAt` when that
  work fell in the person's stretch, no call live and nobody on the way, the person on shift now and not
  on shift at the next visit's `shouldGoAt` (the shift resolver of F204), or no visit planned. It carries
  `stretchFrom`, `waits: [{ printerId; name; readyAt; until }]` (`until` is when the next person is
  there, null without one), `printing: [{ printerId; name; endsAt }]` and `next: { name; at } | null`;
  with someone staying on after the person, `waits` and `printing` are empty. Runouts wait: the
  forecast's `runoutAt` is computed only with running prints, which `currentForecast` does not pass
  (found on 2026-11-18). One message per person, location and stretch, sent without a sound, stored in
  `channel_messages` with shelf `visit` and a new state `farewell` (a migration widens the check), edited
  when its content changes and never removed. A group chat gets none.
- **R36. The apology.** A chat told goodbye is owed an apology until its person's shift ends, their
  tolerance counted (the farewell feed's `until`). The first Now message (section 7) or ringing call to
  that chat after the farewell opens with "Sorry, something came up after all. Have a look if you still
  can." and keeps it when edited; the next ones carry none. The channel extension keeps the ledger
  (`Apologies` in `packages/channel-kit/src/farewells.ts`), shared by `Farewells`, `Notifier` and
  `VisitMessages`, because only the extension knows which message reaches the chat first; changed on
  2026-11-18 from flags on the feeds. A restart forgets what it owed.

### Task 5.1: The greeting

**Files:**
- Create: `packages/api/src/greetings.ts` (the rules: the stretch, the break, the first message, the head,
  the block) and its test
- Modify: `packages/api/src/routes/visit-messages.ts` (`greeting`, R33),
  `packages/api/src/scheduler-input.ts` (`recentBreaks`), `NotificationRepository.heldOpen`,
  `ChannelMessageRepository.visitSince`, `packages/channel-kit/src/visit-messages.ts`, `docs/user/` in both languages; R34 waits for Task 3.6
- Test: `packages/api/src/routes/visit-messages.test.ts` or a file of its own,
  `packages/channel-kit/src/visit-messages.test.ts`

**Interfaces:**
- Consumes: `notifications.held` (2.2), `channel_messages` (1.2), presence, the shift resolver.
- Produces: `greeting` on the visit message (R33) and on the answer to the question (R34).

- [ ] **Step 1: Write the failing tests:** `Ann's first message at 08:00 is Time to go: Mittens with
  While nobody was here: Whiskers, Smokey: Klipper stopped at 05:50, lost communication with the MCU`,
  `with nothing ready it is a silent planned visit with the block`, `after a quiet night it says Nothing
  happened`, `with Bob on site before her it names the next visit alone`, `her second message has no
  greeting`, `a pause someone resumed at 07:00 is not listed`, `after lunch she is not greeted again`,
  `the head says Good evening at 19:00`; with Task 3.6, `Bob without a schedule is greeted by the reply
  to Until 22:00`.
- [ ] **Step 2: Run**; expected FAIL.
- [ ] **Step 3: Implement** R33 (R34 with Task 3.6).
- [ ] **Step 4: Run**; expected PASS. `pnpm api:generate`.
- [ ] **Step 5: Commit** `feat: greet a person when their time at the farm begins`

### Task 5.2: The farewell

**Files:**
- Create: `packages/api/src/farewells.ts` (the rules), `packages/api/src/routes/farewells.ts`,
  `packages/channel-kit/src/farewells.ts`, their tests, a migration for the state `farewell` (its
  `describeTable` updates the column's description; run `pnpm docs:schema`)
- Modify: `packages/api/src/app.ts`, `packages/channel-kit/src/messages.ts`, the Telegram and Google Chat
  extensions' main loops, `docs/user/` in both languages

**Interfaces:**
- Consumes: `lastWorkAt`, `planInForce`, the shift resolver, the visits forecast (`runoutAt`), presence.
- Produces: `GET /api/channel-links/farewells` (R35) and its channel loop.

- [ ] **Step 1: Write the failing tests** with a fixed `Clock`: `Ann, on shift until 22:00, who starts the
  last prints at 20:05 with the next visit at 01:30, gets the farewell at 20:20`, `a visit at 21:00
  inside her shift brings no farewell, nor does its call`, `it names Mittens ends at 01:30 and waits
  until 08:00, Luna prints until 09:40, Next: Bob at 08:00`, `a later change edits it`, `a new stretch
  says goodbye again`, `a restart edits the one sent before`, `a group chat gets none`.
- [ ] **Step 2: Run**; expected FAIL.
- [ ] **Step 3: Implement** R35.
- [ ] **Step 4: Run**; expected PASS. `pnpm api:generate`, `pnpm docs:schema`.
- [ ] **Step 5: Commit** `feat: say goodbye when the farm needs nothing more from a person today`

### Task 5.3: The apology after a farewell

**Files:**
- Modify: `packages/channel-kit/src/farewells.ts` (`Apologies`), `notifier.ts`, `visit-messages.ts`,
  `messages.ts`, the extensions' main loops, `GET /api/channel-links/farewells` (`until`)
- Test: their tests

- [ ] **Step 1: Write the failing tests:** `Tiger stopping at 20:40 after Ann's farewell at 20:20 begins
  with Sorry, something came up after all`, `the next message to her has no apology`, `a Time to go after
  the farewell carries it`, `Bob, who got no farewell, gets the same message without it`.
- [ ] **Step 2: Run**; expected FAIL.
- [ ] **Step 3: Implement** R36.
- [ ] **Step 4: Run**; expected PASS. `pnpm api:generate`.
- [ ] **Step 5: Commit** `feat: apologise when the farm needs a person again after the farewell`

## Phase 6: Three faults of section 9

### Task 6.1: Who set a block, closing kinds, the form's warning

**Files:**
- Modify: `packages/api/src/routes/print-blocks.ts` (`#announce`: the notification names who set the block
  beside the note; a new `hold_by`-like field or `reason` as `{ by, note }`), `packages/core/src/notification-closing.ts`
  (`plate_version_added` and `distribution_failed` join `CLOSING_KINDS`; the first closes when its upload's
  version is seen by a person or confirmed, the second when every target got the file or the distribution
  is retried), `packages/api/src/uploads.ts`, `packages/api/src/printer-distributions.ts`,
  the hold and block forms in `packages/web/src/features/` (a line under the recipients when the choice
  reaches only group chats and the farm has none), `packages/web/src/features/notifications/kinds.tsx`
- Test: `packages/core/src/notification-closing.test.ts`, `packages/api/src/print-blocks.test.ts`, the form
  tests

- [ ] **Step 1: Write the failing tests:** `a block's notification says set by Ann: cleaning day`, `a
  distribution that reached every printer on a retry closes its notification`, `a plate version a person
  confirmed closes its notification`, `choosing group chats only on a farm without one shows the warning`.
- [ ] **Step 2: Run**; expected FAIL.
- [ ] **Step 3: Implement.** If the closing rule for `plate_version_added` is not clear from M2b spec 2.4,
  close it when the version's plate page is opened by anyone with `files.confirm`, and write that down in
  the pull request.
- [ ] **Step 4: Run**; expected PASS. `pnpm i18n:extract`; render the forms; style guide Review.
- [ ] **Step 5: Commit** `fix: name who set a block and close version and distribution notices`

---

# Part 3: getting the farm ready for a visit

**Where `main` stands for Part 3:**

- Lights: `LightService` (`packages/core/src/light/service.ts`) opens leases per camera:
  `openLease({ holder, printerId, camera, userId })` and, for the server, `cameraLightDeps().openSystemLease(
  { printerId, camera, purpose })` with holder `{ kind: 'system', purpose }`. The engine
  (`packages/core/src/light/engine.ts`, `openLease`, `renew`, `release`, `wanted`) keeps a light on while
  any lease with `auto: true` is alive; a manual mode `off` wins; the off grace is per light. A lease's
  `auto` comes from `lightAuto` (`resolveLightSettings`). `lightsOf(printerId)` lists a printer's own and
  shared lights. There is no lease on "the lights of a printer" without a camera.
- Heat: `PrinterAdapter.setBedTargets?(targets: Array<{ heater; targetC }>)` sends `set_heater` steps for any
  heater id through the G-code guard (`packages/adapter-moonraker/src/write-guard.ts`), so
  `SET_HEATER_TEMPERATURE HEATER=extruder TARGET=220` already passes it; there is no method by that name
  for a nozzle. `MoonrakerDispatcher` (`packages/api/src/dispatcher.ts`) writes through `#writer(printerId)`,
  which throws `PrintWritesOffError` when `PB_PRINT_WRITE_HOSTS` leaves the printer out, and `#switchOff`
  already shows the pattern of P4.3: read the view again, skip a printer that prints, set 0 only where the
  target is still the farm's own.
- A snapshot carries `heaters: HeaterReading[]` (`{ id, kind: 'bed' | 'extruder' | 'other', temperature,
  target }`) and `activeTool`; tool N is `extruder` for 0 and `extruderN` after it. Targets are kept in
  memory for two hours only (`TemperatureHistory`); nothing records the targets of a job.
- Files: `createGcodeReader` (`packages/core/src/printing/gcode-read.ts`) reads `firstLayerBedC` per slot and
  no nozzle temperature. `plate_versions.bed_temp_c` is kept; `plate_version_slots` has no temperature.
- Pauses: `PrinterView.pauseCause` is `runout`, `jam`, `filament_change` or null; `pausedForSpool`
  (`visit.ts`) leaves `jam` out. `nextChangeSlot` and `printingSlot` (`packages/core/src/printing/run.ts`)
  name the slot of a change and the slot printing.
- `onMyWayChanged` carries `{ locationId, onMyWay }` and no end reason, so a listener cannot tell a takeover
  from a cancel.
- The simulator has one extruder, takes `SET_HEATER_TEMPERATURE` and `TURN_OFF_HEATERS`, rejects `M104`,
  and has no pause macro that switches the nozzle off.

**Rulings for Part 3:**

- **R21. A lease on a printer's lights.** `LightService.openPrinterLease({ printerId, purpose, auto })` leases
  `lightsOf(printerId)` (own and shared) with holder `{ kind: 'system', purpose: 'visit' }` and the `auto`
  the caller passes, which is the `visitLights` of the person on the way (or the farm's, P1). `renew`
  refreshes `auto` and the lights. The engine and `wanted` do not change, so a light someone watches from
  a camera page stays on and a light in manual `off` stays off.
- **R22. The 2 minutes before a light goes off** are a delayed `release` of the visit's lease on that
  printer, not a per-lease grace.
- **R23. A nozzle write** is `MoonrakerDispatcher.setNozzle(printerId, heater, targetC)`, through
  `#writer` and the adapter's `setHeaterTarget`, which printer control added (refreshed on 17 November;
  the rename of `setBedTargets` this ruling first asked for is no longer needed). Never `heatersOff` here.
- **R24. Every heater write is recorded.** A table `heater_actions` holds one row per command to one
  heater, from the farm or from a person, so a restart in the middle of a visit still knows what to set
  back and the farm gathers how long its heaters take: `id uuid` primary key; `printer_id uuid null`
  references `printers`, set null on delete; `printer_name text`; `run_id uuid null` references
  `print_runs`, set null on delete; `heater text` (Klipper's object name: `extruder`, `extruder1`,
  `heater_bed`); `heater_kind text` with a check (`nozzle`, `bed`, `other`); `purpose text` with a check
  (`preheat`, the bed before a print; `start_cancelled`, the farm's heat taken off after a start that
  did not happen; `visit_prep`; `take_back`, the target found before `visit_prep` set again; `person`,
  a person's command from the app or a channel, such as "switch off every heater"); `user_id uuid null`
  references `users`, set null on delete; `via text null` with a check (`web`, `bot`; null for the farm's
  own); `found_c numeric` (the target before the command); `set_c numeric`; `actual_c numeric` (the
  temperature at the command); `set_at timestamptz`; `reached_at timestamptz null` (the first snapshot
  within tolerance of `set_c`: `BED_TOLERANCE_C` for a bed, 3 °C for a nozzle and any other heater);
  `ended_at timestamptz null` (when the farm stopped following the row); `end_reason text null` with a
  check (`reached`, `changed`, `print_started`, `resumed`, `spool_replaced`, `taken_back`, `offline`,
  `gave_up`). Only a rise is followed: a command to a lower target, 0 included, ends at once with no
  `reached_at`. A rise not reached within three times the printer's `preheatMin` ends with `gave_up`.
  Indexes `(printer_id) where ended_at is null` (open rows, read after a restart) and `(printer_id,
  heater_kind, set_at)` (statistics). Rows are not pruned. The heat a print file applies by itself is not
  a write and is not recorded; measuring heat-ups from telemetry is backlog (scheduler design 12.3).
  Ruled by the owner on 2026-11-14, schema included.
- **R25. The tool to heat** is the tool of the paused slot: for a filament change the tool of
  `nextChangeSlot`, for a runout or a jam the `activeTool`. With no known tool, nothing is heated.
- **R26. The longest-held target of a job** is kept per run and tool in `print_runs.nozzle_targets jsonb`
  (`{ "<tool>": { "<targetC>": seconds } }`), counted by `RunTracker` from snapshots while the job prints,
  written when the job pauses or ends. After a restart the count goes on from what was written.
- **R27. A takeover carries preparation on.** `OnMyWayChange` gains `ended: { reason: OnMyWayEnd; userId:
  string | null } | null`, so `VisitPreparation` tells `replaced` from `cancelled`.
- **R28. A pause from a jam is heated** (P4.1 names it), though `pausedForSpool` leaves it out of the spool
  change list. Preparation has its own test of the cause and does not reuse `pausedForSpool`.

## Phase 7: Nozzle temperatures of a print

### Task 7.1: The nozzle temperature of each filament in a file

**Files:**
- Create: `packages/db/src/migrations/0094-version-nozzle.ts`
- Modify: `packages/core/src/printing/gcode-read.ts` (slots gain `nozzleC`, from `nozzle_temperature`
  (Orca, Bambu) or `temperature` (PrusaSlicer), one value per filament), `packages/core/src/production/plates.ts`
  (`VersionSlot.nozzleC: number | null`), `packages/db/src/plates.ts` (`addVersion`, `version`),
  `packages/db/src/database.ts`, `packages/db/src/migrations.ts`, `packages/api/src/uploads.ts`,
  `docs/schema.md`
- Test: `packages/core/src/printing/gcode-read.test.ts`, `packages/db/src/plates.test.ts`,
  `packages/api/src/uploads.test.ts`

**Interfaces:**
- Produces: column `plate_version_slots.nozzle_c integer null` (null for versions from before and files that
  do not say).

- [ ] **Step 1: Write the failing tests:** `an Orca file with nozzle_temperature 220,230 gives 220 for slot 1
  and 230 for slot 2`, `a PrusaSlicer file reads temperature`, `the first layer value is not used`, `a file
  without it gives null`, `the version keeps the value per slot`.
- [ ] **Step 2: Run**; expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run**; expected PASS. `pnpm docs:schema`, `pnpm api:generate` if a body changed.
- [ ] **Step 5: Commit** `feat: keep the nozzle temperature of each filament of a version`

### Task 7.2: The target a job held longest

**Files:**
- Modify: `packages/api/src/run-tracker.ts`, `packages/db/src/print-runs.ts`, the migration of 7.1 (or the next
  one) for `print_runs.nozzle_targets`, `packages/core/src/printing/run.ts` (`longestTarget(run, tool)`),
  `docs/schema.md`
- Test: `packages/api/src/run-tracker.test.ts`, `packages/core/src/printing/run.test.ts`

- [ ] **Step 1: Write the failing tests:** `a job at 215 for ten minutes and 230 for an hour gives 230`, `time
  while paused does not count`, `a pause writes the count`, `a restart goes on from the written count`, `a
  run with no snapshots gives null`.
- [ ] **Step 2: Run**; expected FAIL.
- [ ] **Step 3: Implement** R26.
- [ ] **Step 4: Run**; expected PASS. `pnpm docs:schema`.
- [ ] **Step 5: Commit** `feat: remember the nozzle target a print held longest`

### Task 7.3: Every heater write, and how long it took to heat

**Files:**
- Create: `packages/db/src/heater-actions.ts`, `packages/db/src/heater-actions.test.ts`, the migration of
  `heater_actions`, `packages/api/src/heat-watch.ts`, `packages/api/src/heat-watch.test.ts`
- Modify: `packages/api/src/dispatcher.ts` (`preheat` records `preheat` per bed, `#switchOff` records
  `start_cancelled`, `everyHeaterOff` takes an `Actor` (R4) and records `person` per heater),
  `packages/api/src/print-start.ts` (`heatersOff` passes the actor), the routes that call it,
  `packages/db/src/database.ts`, `packages/db/src/migrations.ts`, `packages/api/src/store.ts`,
  `packages/api/src/app.ts`, `docs/schema.md`
- Test: `packages/db/src/heater-actions.test.ts`, `packages/api/src/heat-watch.test.ts`,
  `packages/api/src/dispatcher.test.ts`

**Interfaces:**
- Produces: `type HeaterPurpose = 'preheat' | 'start_cancelled' | 'visit_prep' | 'take_back' | 'person'`;
  `class HeaterActionRepository { record(row): Promise<HeaterAction>; open(): Promise<HeaterAction[]>;
  reached(id, at): Promise<void>; end(id, at, reason): Promise<void> }`; `HeatWatch`, which follows every
  open row on each snapshot (R24) and is rebuilt from `open()` after a restart.

- [ ] **Step 1: Write the failing tests** with a fixed `Clock`: `a preheat of Mittens' bed from 22 to 60
  records found 0, set 60, actual 22`, `the first snapshot within BED_TOLERANCE_C sets reached_at and ends
  with reached`, `a nozzle within 3 °C counts as reached`, `a target someone else changed ends with
  changed`, `a print that starts ends a preheat with print_started`, `a printer that goes offline ends with
  offline`, `a rise not reached in three times preheatMin ends with gave_up`, `switch off every heater
  from the app records one person row per heater with Ann and web`, `a command to 0 ends at once without
  reached_at`, `an open row survives a restart and is still followed`, `the farm's own rows have no user
  and no via`.
- [ ] **Step 2: Run**; expected FAIL.
- [ ] **Step 3: Implement** R24 for the writes that exist today.
- [ ] **Step 4: Run**; expected PASS. `pnpm docs:schema`.
- [ ] **Step 5: Commit** `feat: record every heater write and how long it took to heat`

## Phase 8: Visit preparation

**Refreshed on 17 November 2026 against `0aa3003e`.** Phases 3 and 7 and F196 are in `main`; what they
changed for this phase:

- The visit's call is `VisitCalls` (`packages/api/src/visit-calls.ts`), wired in `startVisitCalls` of
  `packages/api/src/app.ts`; its `waiting` callback lists a location's printers that wait for a person now
  (`readyEntriesOf` with the print blocks in force). The feed is `packages/api/src/routes/visit-messages.ts`
  (`VisitMessageOut.printers`); the extensions render it through `VisitMessages` in
  `packages/channel-kit/src/visit-messages.ts` with the texts of `packages/channel-kit/src/messages.ts`.
  `packages/ext-telegram` holds no visit texts any more.
- "I'm going" is `FarmRuntime.goOnMyWay`; an answer by another person ends the previous one with `replaced`
  and publishes only the new one, so a takeover already reaches `onMyWayChanged` as one answer giving way to
  another. A cancel, a timeout and a visit all publish `onMyWay: null`, which a listener cannot tell apart:
  R27 still holds. F196 ends the answer as a `visit` through `FarmRuntime.visitDone` once the call has
  nothing left; preparation outlives it (P2).
- R24 is built: `heater_actions`, `HeaterActionRepository` (`packages/db/src/heater-actions.ts`) and
  `HeatWatch` (`packages/api/src/heat-watch.ts`), which ends a followed row as soon as the heater reaches its
  target. A `visit_prep` row is therefore usually closed long before its heat is taken back, so `open()`
  cannot tell a restart what to set back (see 8.3).
- R26 and 7.1 are built: `longestTarget(run, tool)` and `toolOfHeater` in
  `packages/core/src/printing/run.ts`, `VersionSlot.nozzleC`; a version is also the `PauseChangePlan` that
  `nextChangeSlot` and `printingSlot` take.
- Printer control (F171) added `PrinterAdapter.setHeaterTarget(heater, targetC)`, a `set_heater` step
  through the write guard. **R23 now uses it**: no `setHeaterTargets`, no rename of `setBedTargets`.
- `onMyWayTimeoutMin` (farm, 30) is the longest an answer holds. No migration is needed by this phase.

The phase ships as two pull requests: 8.1 to 8.4 (the rules, the light lease, the nozzle and the service,
with the user documentation of what the farm does), then 8.5 (the nozzle in the message, the two switches
on screen, their documentation and shots).

### Task 8.1: Preparation as rules

**Files:**
- Create: `packages/core/src/visit-prep.ts`, `packages/core/src/visit-prep.test.ts`
- Modify: `packages/core/src/settings.ts` (`visitLights` `on`/`off` default `on`, `BOTH`, in
  `UserSettingKey`; `visitNozzleHeat` `on`/`off` default `off`, `CATALOG`, in `PrinterSettingKey`), the
  lists of `packages/api/src/routes/settings.ts`, `packages/core/src/index.ts`

**Interfaces:**
- Produces:
  - `PREP_IDLE_END_S = 600`, `LIGHT_OFF_AFTER_S = 120`, `NOZZLE_SPREAD_C = 15`;
  - `prepPrinters(views, now, options: { blocks, blockedPrintsCall }): string[]` (P3): the printers that
    wait for a person now (a plate, a pause, a check), in service, with the print blocks applied as the
    call applies them. A printer still printing is left dark until it waits; a printer that begins to
    wait during preparation joins it then. The service takes out the printers whose work is done;
  - `nozzleHeat(view, run, version): { heater: string; targetC: number } | null` (P4.1, P4.2, R25,
    R28): only for a pause whose cause is `runout`, `jam` or `filament_change`; the heater is the active
    tool's (the only nozzle when the printer does not say); the file's temperature is the slot's of
    `nextChangeSlot` for a filament change and of `printingSlot` otherwise; null as well when the target
    already reaches the temperature. **Departure:** R25
    names the tool of `nextChangeSlot`; a change at a pause loads the nozzle that prints, so the active
    tool is heated and the next slot only gives the file's temperature;
  - `nozzleTarget(fileC: number | null, heldC: number | null): number | null` (P4.2);
  - `heatBack(input: { samePause: boolean; targetNow: number; setC: number; foundC: number;
    spoolReplaced: boolean }): number | null` (P4.3): `foundC` only while the job is paused in the pause
    the farm heated, the target is exactly `setC` and no spool was replaced since; null for nothing.
    "Which row of P4.3" only decides *when* the service asks, so it is not an input.

- [ ] **Step 1: Write the failing tests,** one per rule: `a runout heats`, `a jam heats`, `a filament change
  heats the active tool with the next slot's temperature`, `a pause without a cause never heats`, `a
  printer that prints is never heated`, `file 220 and held 240 give 220`, `file 230 and held 225 give 230`,
  `only held gives held`, `neither gives null`, `the four rows of P4.3`, `a target someone changed is left
  alone`, `a later pause is not the pause the farm heated`, `printing printers stay dark`, `a blocked plate
  is left out, a blocked pause is not`, `out of service is left out`.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/core/src/visit-prep.test.ts`; expected FAIL.
- [ ] **Step 3: Implement.** "File 230 and held 225" differ by 5 °C, under 15, so the file's value is
  used; the lower one wins only past 15 °C (P4.2).
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat(core): rules for getting printers ready for a visit`

### Task 8.2: A lease on a printer's lights

**Files:**
- Modify: `packages/core/src/light/service.ts` (`openPrinterLease`)
- Test: `packages/core/src/light/service.test.ts`

**Interfaces:**
- Produces: `LightService.openPrinterLease({ printerId, purpose, auto }): PrinterLightLease`, with
  `renew(auto)` (the printer's lights as they are now, own and shared, and the `auto` given) and
  `release()`; holder `{ kind: 'system', purpose }`, no idle limit. The caller renews it within the
  engine's 45 seconds.

- [ ] **Step 1: Write the failing tests:** `a printer lease lights the printer's own light and its shared
  light`, `releasing it leaves a light someone watches from a camera on`, `a light in manual off stays off`,
  `auto false lights nothing`, `renew picks up a light added to the printer`, `a lease not renewed ends`.
- [ ] **Step 2: Run**; expected FAIL.
- [ ] **Step 3: Implement** R21.
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat(core): lease every light of a printer`

### Task 8.3: Setting and taking back a nozzle target

**Files:**
- Modify: `packages/api/src/dispatcher.ts` (`setNozzle`, `takeNozzleBack`, the check after a take back),
  `packages/api/src/heat-watch.ts` (`settle`), `packages/db/src/heater-actions.ts` (`prepHeats`),
  `packages/core/src/health.ts`, `packages/core/src/farm.ts` and the lists of warning conditions (the
  warning `nozzle_reset_while_printing`), `packages/moonraker-sim/src/sim.ts` (`setPauseMacroHeaterOff`)
- Test: `packages/api/src/dispatcher.test.ts` or an e2e test on the simulator,
  `packages/db/src/heater-actions.test.ts`, `packages/moonraker-sim/src/sim.test.ts`

**Interfaces:**
- Produces:
  - `MoonrakerDispatcher.setNozzle(printerId, heater, targetC): Promise<PrepHeat>` through `#writer` and
    `setHeaterTarget`, recorded with purpose `visit_prep` (R23, R24); `PrepHeat` is `{ printerId, heater,
    setC, foundC, setAt }`;
  - `takeNozzleBack(heat: PrepHeat, spoolReplaced: boolean): Promise<'set' | 'left' | 'later'>`
    (`later` for a printer that is away, taken back once it returns): reads the view
    again and sets `foundC` with purpose `take_back` only as `heatBack` allows; never `heatersOff`. For the
    next 2 minutes a snapshot that shows the printer printing with that nozzle at 0 sets `setC` again at
    once and opens the warning `nozzle_reset_while_printing` (P4.3; it closes when the job ends);
  - `HeatWatch.settle(printerId, heater, reason)` ends a followed row with `taken_back` or
    `spool_replaced` rather than `changed`;
  - `HeaterActionRepository.prepHeats(since): Promise<HeaterAction[]>`: the `visit_prep` rows since then
    with no later `take_back` row on the same heater. This is how a restart finds what to set back: the
    farm's own rows end at `reached`, long before the take back. "The pause the farm heated" is checked
    against the printer's `waitingSince`, which a pause keeps across a restart, so a row from an older
    pause is never taken back.

- [ ] **Step 1: Write the failing tests** on the simulator: `Tiger's runout macro sets 0 and pauses, the farm
  sets 220`, `the farm never sends TURN_OFF_HEATERS here`, `a write to a printer outside
  PB_PRINT_WRITE_HOSTS is refused`, `taking back sets 0 while paused and still 220`, `taking back leaves 235
  that a person set`, `taking back leaves a printer that resumed`, `a print at 0 after the command is heated
  again and warned of`, `prepHeats leaves out a row taken back`.
- [ ] **Step 2: Run**; expected FAIL.
- [ ] **Step 3: Implement** R23, R24.
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat: heat a paused nozzle and take the heat back safely`

### Task 8.4: Preparing the farm for the person on the way

**Files:**
- Create: `packages/api/src/visit-prep.ts`, `packages/api/src/visit-prep.test.ts`, an e2e test on the
  simulator
- Modify: `packages/core/src/hooks.ts` and `packages/core/src/farm.ts` (`OnMyWayChange.ended`, R27),
  `packages/api/src/app.ts`

**Interfaces:**
- Consumes: 8.1 to 8.3, `actionRecorded`, `onMyWayChanged`, `printerUpdated`.
- Produces: `class VisitPreparation { restore(); stop(); idle(); heating(printerId): number | null }`, one
  preparation per location at a time. It starts on an answer `going` (not `postponed`) or on the first
  `plate_cleared` or `check_confirmed` without an answer (P1); it leases the lights of each printer of
  `prepPrinters` with the `visitLights` of the person (the farm's for a clear from the printer's screen),
  heats each nozzle `heatSlot` allows when `visitNozzleHeat` is on for that printer, and lets each printer
  go once an action is recorded on it or it stops waiting, its light two minutes later (P2, R22). The rest
  ends 10 minutes after the last action, or at once when the answer is cancelled, runs out or turns into a
  postponed one with no action yet. A takeover carries it on for the new person. After a restart it starts
  again from the open answer and the last action, and takes back at once every heat of `prepHeats` that no
  preparation holds.

- [ ] **Step 1: Write the failing tests** with a fixed `Clock` and the simulator: `Ann's I'm going lights
  Mittens, Socks and Tiger and not Luna that prints`, `Tiger's nozzle heats to 220 from the version`,
  `postponing starts nothing`, `a first clear without an answer starts preparation`, `Bob taking over keeps
  it running`, `Mittens' light goes off two minutes after its plate is cleared`, `the rest ends ten
  minutes after the last action`, `cancelling sets Tiger back to 0 and puts the lights out`, `spool replaced
  leaves the heat to the person`, `a clear from the printer's screen uses the farm's settings`,
  `visitNozzleHeat off heats nothing`, `visitLights off for Ann lights nothing`, `a restart in the middle
  still takes the heat back`.
- [ ] **Step 2: Run**; expected FAIL.
- [ ] **Step 3: Implement** R27.
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat: light and heat the printers for the person on the way`

### Task 8.5: The nozzle in the visit message and the two switches on screen

**Files:**
- Modify: `packages/api/src/routes/visit-messages.ts` (`printers[].nozzleC: number | null`, only for a
  nozzle the farm heats; the owner ruled that a nozzle it cannot heat gets no line, where the preparation
  spec's section 5 says "nozzle is cold"), `packages/channel-kit/src/visit-messages.ts`,
  `packages/channel-kit/src/messages.ts`, the web settings that hold `visitCallGatherMin` (`visitLights`,
  farm and personal) and the printer settings section that holds catalog values such as
  `pausedHotNozzle` (`visitNozzleHeat`), `docs/user/` in both languages
- Test: their tests

- [ ] **Step 1: Write the failing tests:** `Tiger: change the spool, nozzle heating to 220 °C`, `a printer
  that cannot be heated says nothing about the nozzle`, `visitNozzleHeat off says nothing about the nozzle`, `the
  switches show their defaults`.
- [ ] **Step 2: Run**; expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run**; expected PASS. `pnpm api:generate`, `pnpm i18n:extract`; render; style guide Review.
- [ ] **Step 5: Commit** `feat: say in the visit which nozzle heats, and the preparation switches`

## Holes found

Places where the spec meets code that already exists, or leaves a gap the code makes visible.

- **H1. Every operator may start prints.** Section 3 makes a dispatcher "a person who may start prints
  (`prints.start`)". The built-in operator role holds `prints.start` (`packages/core/src/builtin-roles.ts`),
  and the spec's farm has three people who all clear plates. Taken literally, every operator would get
  every hardware warning at 3 a.m. and every "free and waiting" message, the opposite of section 1's "one
  person starts every print". R7 adds `prints.dispatch`.
- **H2. Nothing records a clear or a check.** `lastVisitAt` is one time per location, with no person.
  `clearNeedsCheck(ids)` takes no account at all. Sections 5.4 (who made the last visit today), 6 (who
  worked outside their presence), 8 ("Cleared by Bob at 20:00") and P2 (the person's last action) all need
  it, and no hook tells a listener that a check was confirmed. R3 adds `farm_actions` and the
  `actionRecorded` hook.
- **H3. The bot forgets what it sent.** `Notifier`, `VisitAnnouncer` and `VisitReminders` keep message ids
  in memory, so after a restart old messages are left as they are. A postponed visit "kept across a
  restart" (5.3), the turn (5.4) and "edited when the state ends" (7.2) need it back. The record of
  section 10 holds the ids (R2).
- **H4. A failure has no reason today.** `print_failed` is raised with `reason: null`. Klipper's words reach
  `printer_log` as `klipper_shutdown` with `notifies: false`. R14 takes them from `stateMessage`.
- **H5. `printer_online` is its own notification.** Section 9 wants an edit of the offline message only.
  R15.
- **H6. Reminders are planned per chat today.** `GET /api/channel-links/visit-reminders` plans a private
  chat with its user's own `visitIntervalMin`, idle allowance and clearing times, so two people can have
  two different "visits". One message per visit with a turn needs one plan per location. R9 uses the
  values in force, as `GET /api/visit` does. A person's own values then count only while they are the one
  on site.
- **H7. Group chats are not in the spec's shelves.** R8.
- **H8. A postponed visit needs a home.** The spec calls it "one person's answer, like 'I'm going'". R10
  puts it in `on_my_way` with a `kind`.
- **H9. The question needs an answer that is not a time.** "Leaving now" maps to no presence change for a
  person who has none; R12 records it as a press only.
- **H10. `run_needs_details` today goes to everyone with `rejects.view` and their chats on shift.**
  Section 9 sends it to the person who cleared. `RunTracker` has the clearing person through
  `plateCleared.by`; Task 2.2 passes it.
- **H11. The 4.8.10 announcement is timed by `visitNoticeDelayMin` per chat**, and `VisitAnnouncer`
  sends "no visit planned" messages with the printers that wait. The planned state of 5.1 keeps the
  delay; the "no visit planned" text has no state in 5.1, so Task 3.5 drops it.
- **H12. "Same cause within one minute" (7.2) and the existing group window overlap.** The Now shelf
  ignores `notificationGroupS`; only its own 60 seconds join messages (section 11).
- **H13. The left-on warning and the hot nozzle need "nobody on site"** inside `FarmRuntime`, which has the
  `ShiftResolver` already (`#onShift`).
- **H14. `deadline_at_risk` is declared and never raised**, as the spec says. Nothing to build.

From the preparation spec:

- **H15. Leases are per camera.** A visit needs every light of a printer, own and shared, with no camera
  named. R21.
- **H16. No nozzle setter by name.** `setBedTargets` already writes any heater; R23 gives it a fitting name.
- **H17. Neither nozzle temperature of P4.2 exists.** The file's is not parsed and the job's targets are kept
  for two hours in memory only. Phase 7.
- **H18. `onMyWayChanged` cannot tell a takeover from a cancel.** R27.
- **H19. A jam is not a spool change in the visit plan** (`pausedForSpool`), but P4.1 heats for it. R28.
- **H20. The simulator has one extruder** and no pause macro that switches the nozzle off. Task 8.3 adds the
  macro; tests with two tools set `extruder1` through `setStatus`.
- **H21. `PrinterStarts.resume` writes to the printer without `writesAllowed`.** It is not part of this
  plan; it is a separate fix.

## Values the owner ruled on

From the spec (section 12), each kept as the spec sets it unless the line says otherwise:

1. 5.2: the minimum interval and the idle allowance apply to the earlier call (ruled by the owner).
2. 5.4: with no visit today, everyone on site is called at once (ruled by the owner).
3. 5.5: "no need to go" rings only for those already called and not declined (ruled by the owner; R11
   adds "Not going" to "Time to go").
4. 5.8: a block with nothing ready goes out by itself (ruled by the owner).
5. 6: the question is asked at most once a day per person and location (ruled by the owner, R12).
6. 7.2: one message for the same cause within a minute; one repeat after 15 minutes (ruled by the owner).
7. 7.3: which checks go to the log (ruled by the owner, R13).
8. 8: which free printers are not listed (ruled by the owner: only printers that can print are listed).
9. 9: the routes marked **[default]** there: `bed_out_of_level` and `light_stuck_on` to the dispatcher
   after 5 minutes, `spoolman_mismatch` and `software_warning` app only, `run_needs_details` to the person
   who cleared, `upload_waiting`, `plate_version_added` and `distribution_failed` app only,
   `deadline_at_risk` app only. Ruled by the owner so far: `bed_out_of_level` and `light_stuck_on`,
   `spoolman_mismatch` and `software_warning`, the three file kinds, `deadline_at_risk`, and `run_needs_details`, which stays the fallback for a
   clear whose numbers were not given: the bot already asks for them at the clear through the rejects
   stepper of `packages/ext-telegram/src/clear-buttons.ts`.
10. 10: 90 days; notifications are not pruned (ruled by the owner).
11. 11: the scales of the new settings and `notificationGroupS` staying for the other shelves (ruled by the owner).

From the preparation spec (section 8), each kept as it sets it unless the line says otherwise:

12. P1: a second person's "I'm going" carries preparation on (ruled by the owner).
13. P2: 10 minutes without an action end a visit (ruled by the owner).
14. P3: 2 minutes before a light goes off; the visit's lease follows `visitLights` in place of `lightAuto` (ruled by the owner).
15. P4.2: 15 °C between the file and what was seen (ruled by the owner).
16. P4.3: the warning when a printer prints with a target of 0 after the farm's command (ruled by the owner).
17. P5: the wording beside a printer in the visit message (ruled by the owner: "nozzle heating to 220 °C"
    only; a nozzle the farm cannot heat gets no line).

Added by this plan, each a ruling above (the owner ruled on those marked so on 2026-11-14):

- R2: the bot's sent messages and presses live in `channel_messages` and `channel_presses` on the
  server, so it can edit what it sent before a restart (ruled by the owner).
- R24: a new table `heater_actions` records every heater write, the farm's and a person's, with the
  time it took to heat (ruled by the owner, schema included).
- R3: a new table `farm_actions` records who cleared, checked and replaced, and from where (ruled by
  the owner, schema included).
- R7: a new permission `prints.dispatch` decides who is a dispatcher; a new built-in role `dispatcher`
  holds the operator permissions plus it (ruled by the owner).
- R8: group chats get Now and the visit message, never Dispatcher or Log (ruled by the owner).
- R9: one call per location with the values in force (ruled by the owner).
- R10: a cancel of a postponed answer within 2 minutes calls nobody, as for "I'm going" (ruled by the
  owner).
- R11: "today" is the location's own day; "Time to go" offers "Not going", and a wave that declined
  calls the next one at once (ruled by the owner).
- R12: the question is asked at most once a day (ruled by the owner); "Until 22:00" is offered as the
  next whole hour plus two.
- R13: `reconnected` stays on Now; `first_connection` goes to the log (ruled by the owner).
- R16: Now messages are always edited when their state ends, whatever `closedMessages` says (ruled by
  the owner).
- R18: clears less than `visitToleranceMin` apart are one visit for the free printers message.

## Delegate hints

- Phase 1 and Phase 6 are small and mechanical; a cheaper model can build them from this plan.
- Phase 3 carries most of the work, and Tasks 3.1 and 3.2 need the most care. Give them to one session that reads sections
  5 and 6 of the spec in full and `packages/core/src/visit.ts`, `packages/api/src/routes/visit.ts` and
  `packages/ext-telegram/src/reminders.ts` before writing.
- Task 3.5 deletes two modules; it should start by listing every test case of `visits.test.ts`,
  `reminders.test.ts` and `on-my-way.test.ts` and saying for each where it moves or why it goes.
- Phase 8 writes to printers. Only the simulator, `PB_PRINT_WRITE_HOSTS=127.0.0.1`.

## Self-review notes

- Every section of the spec maps to a task: 5.1 → 3.2, 3.5; 5.2 → 3.1; 5.3 → 3.1, 3.2; 5.4 → 3.1, 3.2;
  5.5 → 3.2; 5.6 → 3.3; 5.7 → 3.4; 5.8 → 5.1 to 5.3; 5.9 → 2.2, 3.5; 6 → 3.6; 7.1 and 7.2 → 2.1 to 2.3; 7.3 → 2.1;
  7.4 → 2.4; 8 → 4.1, 4.2; 9 → 2.1, 2.2, 6.1; 10 → 1.1 to 1.3; 11 → 1.2, 2.2, 2.4, 3.1, 4.1.
- Section 13 lists the designs this changes. Task 3.4 adds a pointer in the M2c design; the main design's
  4.8.x sections are left as they are and the spec stands over them, as the spec says.
- Section 15 stays out: no quiet hours, no switches per kind, no binding of group chats.

- The preparation spec maps the same way: P1 → 8.4; P2 → 8.4; P3 → 8.2, 8.4; P4.1 → 8.1; P4.2 → 7.1, 7.2,
  8.1; P4.3 → 8.1, 8.3; P5 → 8.5; P6 → 8.1, 8.5; P7 needs no code, since 8.1 compares targets and assumes
  nothing about a printer's macros.
- Part 3 heats hardware from afar. `visitNozzleHeat` is off until an owner switches it on, every write
  passes `#writer` and the G-code guard, and the farm never sends "all heaters off" here.

## Estimates

Calibration from the M2c plan: a task without UI ≈ 0.22 % of the weekly limit, a group of screens ≈ 0.75 %.

| Part | Tasks without UI | Screen groups | Weekly limit |
|---|---|---|---|
| 1 | 6 (1.1 to 1.3, 2.1 to 2.4) | 1 (2.5) | ≈ 1.3 % + 0.75 % + review ≈ 2.3 % |
| 2 | 12 (3.1 to 3.6, 4.1, 4.2, 5.1 to 5.3, 6.1) | 1 (3.7) | ≈ 2.6 % + 0.75 % + review ≈ 3.6 % |

| 3 | 6 (7.1, 7.2, 8.1 to 8.4) | 1 (8.5) | ≈ 1.3 % + 0.75 % + review ≈ 2.3 % |

The settings screens need no mockups of their own: they add rows to sections that exist. About 8 % in all.
