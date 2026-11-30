# Asking Until When Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a weekly stretch have a flexible end, and ask the person on site until when they stay
when the answer changes what the scheduler would start, offering the ends of the visits that would clear
more printers. Printers whose decision depends on the answer wait for it for a short while.

**Architecture:** Pure rules go to `packages/core/src/scheduler/shift-end.ts`: which people have an open
end, whether the decisions depend on it, and the choices. `SchedulerLoop` takes an optional gate that says
whose end the farm waits for, and reports the open ends of every run. `packages/api` keeps one question
per person, location and day (`ShiftEndQuestions`, table `shift_end_questions`), decides when the chat
asks, holds the wait, writes the answers as presence changes, and serves the question to the web app and,
as a feed, to channel extensions. `packages/ext-telegram` shows the feed in private chats. The web app
gets the latest end in the weekly editor and the question card above the quick changes.

**Tech Stack:** TypeScript on Node 24, Kysely on PostgreSQL, Fastify with TypeBox, React with React Aria
Components and Lingui, grammY, vitest.

**Spec:** `docs/superpowers/specs/2026-11-14-shift-end-question-design.md` ("the spec"; bare section
numbers below are its own). "The scheduler design" is `2026-10-28-scheduler-design.md`.

**Where `main` stands (14 November 2026, `b123d725`):**

- `WeeklyStretch` (`packages/core/src/scheduler/model.ts`) is `{ day, from, to }`, stored as JSON in
  `person_schedules.weekly`; `Presence` is `{ locationId, userId, from, to, free? }`.
  `presenceWithBreaks` (`scheduler/presence.ts`) expands schedules, exceptions and changes;
  `applyPresenceChange` applies `stay_until` and the rest.
- `SchedulerLoop.#decideOnce` (`scheduler/loop.ts`) reads a snapshot, calls `decide`, maps person
  overrides (`cancelled_by_person`, `start_failed`) onto the decisions and keeps reservations.
  `visitForecast` (`scheduler/forecast.ts`) gives the visits with each printer's `doneAt`.
- The API builds the input in `packages/api/src/scheduler-input.ts` from `presenceAndFreeAt`
  (`packages/api/src/presence.ts`). Presence changes go through `POST /api/presence/changes` and
  `POST /api/channel-links/:channel/:address/presence` (`routes/presence.ts`).
- The bot polls feeds such as `GET /api/channel-links/visit-reminders` (`ext-telegram/src/reminders.ts`)
  and sends and edits with `botOutbox`. The web's quick changes are
  `packages/web/src/features/schedule/QuickChange.tsx`, the weekly editor `WeeklyEditor.tsx`.
- The highest migration on `main` is `0094-scheduler-person-picks`.

## Global Constraints

- Node 24. One logical change per commit in the format of `CONTRIBUTING.md`, last line
  `Co-Authored-By: Claude <noreply@anthropic.com>`. Copy `.private-terms` into the worktree first.
- Write the failing test first. Domain code reads no system time. Run only the touched tests and
  typecheck; the coordinator runs the full `pnpm check`.
- Name work by capability: "the feed of shift-end questions for a channel", not "for the bot".
- New tables and columns get `describeTable`; `pnpm docs:schema` after the migration. `pnpm api:generate`
  after route changes. The migration number is provisional: take the next free one.
- A new setting goes into `SETTINGS`, `UserSettingKey` where it belongs, and the lists of
  `packages/api/src/routes/settings.ts` where `leftOnWarnMin` appears.
- Exact values: settings `shiftEndAskLeadMin` 180 (farm, user) and `shiftEndWaitMin` 15 with 0 no wait
  (farm); 60 minutes between asks, 3 asks a day, choices rounded up to 5 minutes, at most 5 times; wait
  reason `awaits_shift_end`; answers `time`, `unknown`, `stop_today`; channels `web`, `bot`.
- English and Ukrainian strings together, Ukrainian on «ви»; bot texts in `ext-telegram/src/messages.ts`.
  `pnpm i18n:extract`. UI follows `docs/design/style-guide.md` and its Review at 1440 and 375.
- Examples: printers Mittens, Socks, Tiger, Luna, Ginger; people Ann and Bob; the cat wand handle and the
  laser mouse shell.

## Task 1: The flexible end in presence

**Files:** `packages/core/src/scheduler/model.ts`, `presence.ts`, `presence.test.ts`

- `WeeklyStretch` gains `latest?: string` ("HH:MM", 2.1, 2.2). `Presence` gains `latestEnd?: Date`.
- `presenceWithBreaks` carries `latestEnd` onto the person's stretch built from that weekly stretch,
  also through breaks (2.5). Staffed hours and `present` exceptions never get one (2.3).
- `applyPresenceChange` drops `latestEnd` when `stay_until`, `leave_at` or a `not_coming` that cuts the
  end moves the end of that stretch (2.4).

- [ ] Tests: `Ann's 09:00 to 18:00 with latest 23:00 gives a stretch ending 18:00 with latestEnd 23:00`,
  `a latest end at or before the start's clock time falls on the next day`, `lunch keeps the latest end on
  the afternoon`, `stay_until 19:20 removes it`, `leave_at 17:00 removes it`, `a not_coming over the end
  removes it`, `staffed hours never get one`. Run, FAIL; implement; PASS.
- [ ] Commit `feat(core): a flexible end on a weekly stretch`

## Task 2: Open ends, dependence and choices as rules

**Files:** create `packages/core/src/scheduler/shift-end.ts`, `shift-end.test.ts`; export from
`scheduler/index.ts`

- `openEnds(input, now, closed)`: per person on site now in a stretch with `latestEnd`, `E` (3.2) and the
  latest end, when `E` is earlier than it (3.1). `closed` is the people whose question is closed today.
- `withEnd(input, open, end)`: the input with that person's current stretch ending at `end`; every other
  open end at its own `E` (3.3).
- `endDependence(input, open, decideFn)`: the ready or reserved-but-not-heating printers of the location
  whose decision kind or plate differs between `withEnd(E)` and `withEnd(latest)` (4.1).
- `endChoices(input, open, decideFn)`: the forecast of the late plan, the `doneAt` of each visit's last
  printer after `E` and by the latest end, rounded up to 5 minutes; `E` first; at most 5 by 6.3; empty
  when no visit qualifies (6.5).

- [ ] Tests from the spec's examples: `Bob until 20:00 makes Ann's E 20:00`, `two open ends each see the
  other leave at E`, `Mittens cleared at 14:10 depends on Ann's end`, `nothing ready depends on nothing`,
  `Ann sees 18:00, 18:40, 19:20, 19:50, 22:40`, `no visit after E gives no choices`. Run, FAIL;
  implement; PASS.
- [ ] Commit `feat(core): open ends of shifts and the choices of their end`

## Task 3: The loop waits for an answer

**Files:** `packages/core/src/scheduler/loop.ts`, `loop.test.ts`, `model.ts` (`WaitReason`),
`explain.ts`, `explain.test.ts`

- `SchedulerLoopDeps.shiftEnd?: { closed(now): Set<string>; waitsFor(userId, locationId, now): Date | null }`.
- Each run computes `openEnds`, and for each the dependent printers and the choices; keeps them for
  `shiftEnds()` (`{ userId, locationId, earliestEnd, latestEnd, dependent, choices }[]`). A dependent
  printer of an end the gate waits for gets `wait` with `awaits_shift_end` (text: who and until when);
  its reservation goes back as for any `wait`. After the wait the run decides as usual, with `E` (5.4).
- The timer arms a run at the earliest `waitsFor` end, as it does for `heat_at`.
- The explanation reads "Waits until 15:15 for Ann to say until when she stays".

- [ ] Tests: `a dependent printer waits while the gate waits`, `it decides with E once the wait ends`,
  `a printer that does not depend never waits`, `the loop runs again when the wait ends`, `shiftEnds lists
  Ann with her choices`, `without a gate nothing changes`. Run, FAIL; implement; PASS.
- [ ] Commit `feat(core): the scheduler waits for an answer about the end of a shift`

## Task 4: The record and the settings

**Files:** create `packages/db/src/migrations/0100-shift-end-questions.ts`,
`packages/db/src/shift-end-questions.ts` with its test; modify `migrations.ts`, `database.ts`,
`packages/core/src/settings.ts`, `packages/api/src/routes/settings.ts`, `docs/schema.md`

- `shift_end_questions`: `id uuid` key, `user_id` and `location_id` (cascade), `day date`, unique
  `(user_id, location_id, day)`, `shown_at`, `asked_at`, `asks int default 0`, `waits_until`, `answer text
  null` with a check (`time`, `unknown`, `stop_today`), `answered_at`, `answered_via text null` (`web`,
  `bot`), `answered_until timestamptz null`, `outcome jsonb null` (what was planned after the wait), all
  with `describeTable` (11.2). Update the description of `person_schedules.weekly` for `latest`.
- Repository: `forDay`, `upsertShown`, `markAsked`, `answer`, `recordOutcome`.
- Settings `shiftEndAskLeadMin` and `shiftEndWaitMin` (section 10).

- [ ] Tests: repository round trip, the unique day, the answer check; settings defaults. Run, FAIL;
  implement; PASS. `pnpm docs:schema`.
- [ ] Commit `feat(db): the record of questions about the end of a shift`

## Task 5: Questions on the server

**Files:** create `packages/api/src/shift-end-questions.ts`, `shift-end-questions.test.ts`; modify
`packages/api/src/scheduler-loop.ts` (gate and listener), `scheduler-input.ts` and `presence.ts` (carry
`latest`), `routes/schedules.ts` (accept `latest`, validate 2.2)

- On every decision run, for each open end: show in the app (`upsertShown`); when there are dependent
  printers, `now ≥ E − shiftEndAskLeadMin`, the person has not answered and the limits of 4.3 allow, ask:
  `markAsked`, `waits_until = now + shiftEndWaitMin` (also for a person without a chat, 5.2).
- The gate: `closed` are rows answered with `time` or `stop_today` today; `waitsFor` is `waits_until`
  while unanswered and not `unknown` since the ask.
- When a wait runs out unanswered, record the outcome from the loop's decisions for the dependent
  printers (5.4).
- Answers: a time writes `stay_until` with its `via` and closes; `unknown` ends the wait; `stop_today`
  closes. Each pokes the loop.
- Scheduler `off`: nothing is asked (4.5).

- [ ] Tests with a fake clock: `Ann is shown the question at 09:00 and not asked`, `asked at 15:00 when
  Mittens depends`, `not asked before 15:00 with E 18:00`, `Mittens waits until 15:15`, `Until 19:20
  writes stay_until and closes`, `Don't know yet ends the wait and asks again no earlier than 16:00`,
  `no fourth ask`, `Don't ask today closes`, `no answer records what was planned`, `a person without a chat
  waits all the same`, `a schedule with latest before to is refused`. Run, FAIL; implement; PASS.
- [ ] Commit `feat: ask the person on site until when they stay`

## Task 6: Routes

**Files:** create `packages/api/src/routes/shift-end-questions.ts` with its test; modify `app.ts`,
`docs/api/permissions.md` if a permission is new

- `GET /api/presence/shift-end` (signed in): the caller's open questions with choices and state.
- `POST /api/presence/shift-end/answer` `{ locationId, answer: 'time' | 'unknown' | 'stop_today', until? }`.
- `GET /api/channel-links/shift-end-questions?channel=` (`channels.link`): per linked private chat, the
  questions that rang, with `askedAt`, choices, `answer`, `outcome`, language and time zone.
- `POST /api/channel-links/:channel/:address/shift-end` with the same body, acting for the chat's person.

- [ ] Tests: the caller sees only their own, the feed lists only rung questions, an answer from a channel
  records `bot`, a time outside `E`..latest is still accepted (7.1), an unknown location is 404. Run,
  FAIL; implement; PASS. `pnpm api:generate`.
- [ ] Commit `feat(api): routes of the question about the end of a shift`

## Task 7: The question in Telegram

**Files:** create `packages/ext-telegram/src/shift-end-question.ts` and its test; modify `main.ts`,
`messages.ts`

- Polls the feed; sends a question once per ask with a button per time, "Other time", "Don't know yet"
  and "Don't ask today" (callback data within 64 bytes); edits it to the answer (8.3) or the outcome
  (5.4) without buttons; a new ask sends a new message.
- "Other time" replies "Send the time, such as 20:15" with a forced reply and takes the person's next
  "HH:MM" in that chat as the answer (7.4).

- [ ] Tests with the fake Telegram: `the question goes out with five times and three answers`, `pressing
  19:20 answers and the message says noted`, `an answer in the app edits the message`, `the outcome edit
  names Mittens and its plate`, `Other time then 20:15 answers 20:15`, `Ukrainian texts`. Run, FAIL;
  implement; PASS.
- [ ] Commit `feat(telegram): ask until when in the private chat`

## Task 8: The app

**Files:** `packages/web/src/features/schedule/WeeklyEditor.tsx`, `QuickChange.tsx`, their tests, the
catalogs

- The weekly editor offers "may stay until" per stretch, empty by default.
- The question card above the quick changes: "Until when are you staying today?", the times as buttons,
  "Other time" with the time field the quick changes use, "Don't know yet", "Don't ask today"; while the
  farm waits, a line "Mittens and Socks wait for your answer until 15:15".

- [ ] Tests: `the editor saves latest`, `the card shows Ann's choices`, `pressing 19:20 answers`, `the
  card goes after Don't ask today`. Run, FAIL; implement; PASS. `pnpm i18n:extract`; render at 1440 and
  375; style guide Review.
- [ ] Commit `feat(web): the flexible end and the question until when`

## Task 9: Pointers in the other documents

**Files:** `docs/superpowers/specs/2026-10-28-scheduler-design.md` (4.1, 4.2),
`docs/superpowers/specs/2026-11-13-notifications-design.md` (section 6),
`docs/superpowers/plans/2026-11-14-notifications.md` (R12, Task 3.6)

- [ ] Add the pointers of spec section 13 and the reuse of spec 9.4 to R12 and Task 3.6.
- [ ] Commit `docs: point the presence and notification designs at the question until when`

## Estimates

Tasks 1 to 3 core, 4 db, 5 and 6 server, 7 bot, 8 web, 9 docs. Tasks 2, 3 and 5 carry the risk: two
decision runs per open end per run, and the wait must never hold a printer past `shiftEndWaitMin`.
