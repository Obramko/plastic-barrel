# A warning before a spool runs out: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task by
> task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** The chats say in advance that the spool on a running print will not last to its end.

**Architecture:** The runout estimate gains a likely moment beside its period. The visit message and the farewell read
it when they are put together for a chat, so the visit plan that calls people, the app and the scheduler stays as it
is. A small watcher raises one new notification for the people who chose to hear at once.

**Tech stack:** TypeScript, Fastify with TypeBox, vitest, React with Lingui.

**Spec:** `docs/superpowers/specs/2026-12-30-spool-runout-warning-design.md`

## Global constraints

- `spoolRunoutNotice`: `visit` (default) or `line`; `spoolRunoutAway`: `farewell` (default) or `at_once`. Scopes
  `farm`, `location`, `user`; the person's value first, then the location's, then the farm's.
- A runout ahead never rings through the visit message: `ring` stays false and no call starts from it.
- No migration, no change to `planInForce` without its new option, the call engine or the scheduler.
- Times come from the `Clock`. Example names are cats and cat toys.
- Every likely time shown in a chat is rounded to five minutes and said as "around".

## Review focus

- The spool outlives the estimate: the message must not count down each minute or hide the next plate visit. It says
  "any moment" and keeps the plate visit. (Task 3)
- The person's shift ends between the plates and the runout: they still hear of the plates. (Task 3)
- A printer with several heads: the spool to bring is that of the head that runs out. (Tasks 1 and 3)
- Someone is already on site when the farewell is due and the estimate is overdue: the farewell still goes. (Task 4)
- A new spool that is short too, or a server restart, must not ring twice for one print. (Task 5)

## Tasks

### Task 1: the likely moment

**Files:** `packages/core/src/printing/spool-runout.ts` and its test, `packages/core/src/farm.ts`, `hooks.ts`,
`packages/api/src/spool-runout.ts`, `schemas.ts`, `printer-readings.ts`, their tests.

**Produces:**

- `runoutBias(checks: readonly RunoutCheck[], spool): number`: the median of the signed misses as a share of the whole
  spool, over the checks `runoutWidth` picks; 0 with fewer than three.
- `runoutWindow` returns `likelyS: number | null` when given `bias?: number`.
- `SpoolRunoutNote.likely: { atS: number; tool: number | null } | null`, the soonest over the heads.
- `SpoolRunoutView.likely: { at: Date; tool: number | null } | null`; not held back to now, null at or past the print's
  end.

- [x] Tests: the median of `-0.03, -0.01, -0.02` is `-0.02`; two checks give 0; a spool that lasts by its weight but not
  less the bias has a `likelyS`; one that lasts less the bias has null; the view's `at` stays put while the print runs.
- [x] Implement, run the tests, regenerate the API client, commit.

### Task 2: the settings

**Files:** `packages/core/src/settings.ts`, `packages/api/src/routes/settings.ts`, a new
`packages/api/src/runout-settings.ts`, tests.

**Produces:** `runoutSettings(settings, locationIds)` that resolves to
`(locationId: string, userId: string | null) => { notice: SpoolRunoutNotice; away: SpoolRunoutAway }`; null is a group chat.

- [x] Tests: defaults, scopes, refused values; a person's value over the location's, the location's over the farm's, a
  group without a person's.
- [x] Implement, run, commit.

### Task 3: the visit message

**Files:** `packages/core/src/visit.ts`, `packages/api/src/routes/visit.ts`, `visit-messages.ts`, a new
`packages/api/src/planned-visits.ts`, `packages/channel-kit/src/visit-messages.ts`, tests.

**Produces:**

- `VisitOptions.runouts?: boolean`: a printing printer with a likely runout ahead counts as a `spool_change` then, in
  place of its plate.
- `aboutTime(at: Date): Date`: the nearest five minutes.
- In the feed: `about: boolean`, `runouts: { id, name, at, anyMoment }[]`.

What a chat is told is the first of these the person will be there for: with `visit` the plan with runouts, then the
plates alone; with `line` the other way round. Runouts whose moment has passed are never in the plan; each gets the
"any moment" line. With no visit left and such a line, the message is the line alone. A runout sooner than the notice
delay sends the message at once; a delay of 0 or a clearing hold sends nothing.

- [x] Tests of the choice for each case above and of the texts in both languages.
- [x] Implement, run, commit.

### Task 4: the farewell

**Files:** `packages/api/src/farewells.ts`, `routes/farewells.ts`, `packages/channel-kit/src/farewells.ts`, tests.

**Produces:** `FarewellWait.runout: boolean`; `overnightOf(ready, names, nextAt, runouts)`.

A likely runout ahead inside the person's shift holds the farewell. One whose moment has passed does not.

- [x] Tests: the runout takes the place of the printer's end, one after the next arrival does not, the farewell waits,
  the texts.
- [x] Implement, run, commit.

### Task 5: "Change the spool now"

**Files:** `packages/core/src/hooks.ts`, `notification-route.ts`, `notification-closing.ts`,
`packages/core/src/spool-change.ts` (new), `packages/notification-texts/src/index.ts`, `packages/api/src/spool-change-watch.ts`
(new), `app.ts`, `packages/channel-kit/src/messages.ts`, `notifier.ts`, `packages/web/src/features/notifications/kinds.tsx`,
tests.

**Produces:** kind `spool_change_now`, its raiser picks the people; `spoolChangeDetail(at, until)` and
`parseSpoolChangeDetail(detail)`; close reason `print_paused`; `SpoolChangeWatch` with `start`, `stop`, `tick`.

Raised once per run when nobody is on site at the likely moment, the next person comes more than `runoutIdleMaxMin`
after it or not at all, and someone on site now chose `at_once`. The group chats get it when the location's value says so.
It closes on `spool_replaced`, `print_paused` and `print_ended`.

- [x] Tests of each condition, once per run, the closing and the texts.
- [x] Implement, run, commit.

### Task 6: the settings pages

**Files:** `packages/web/src/features/settings/texts.ts`, `MySettings.tsx`, a new `SpoolRunoutFields.tsx`,
`features/notification-settings/FarmSections.tsx`, `sections.ts`, `features/locations/LocationDialog.tsx`, catalogs, tests.

- [x] Tests: each page saves only the changed value; the location and the person can go back to the level above.
- [x] Implement by `docs/design/style-guide.md`, look at it rendered, run its Review section, commit.

### Task 7: documentation

- [x] `docs/user/{en,uk}/daily-work/chat-bot.md`, `notification-settings.md` and `spools.md`, stamps, screenshots of the
  changed settings pages; cross-references in the main and the notifications design; the plan moves to `plans/done/`.
- [x] `pnpm docs:user --check`, `pnpm api:generate --check`, `pnpm i18n:check`, `pnpm lint`, typecheck of the changed
  packages, the private terms check on the commits and the pull request text.
