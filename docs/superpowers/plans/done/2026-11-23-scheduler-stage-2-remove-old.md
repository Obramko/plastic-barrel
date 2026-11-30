# Scheduler rethink, stage 2: remove the old scheduler

Plan for stage 2 of `docs/superpowers/specs/2026-11-23-scheduler-rethink-design.md` (section 17, with
the inventory {15.1}, {15.2}, {16.1} and {16.4}), written on 23 November 2026. ADR 0021 records the
decision. It builds on stage 1 (`2026-11-23-scheduler-stage-1-carve-out.md`), which moved what stays out
of `packages/core/src/scheduler/`.

**Goal:** delete the old scheduler and everything only it used: decide, dispatch, the loop, shadow mode,
reservations, person picks, hassle, free hours, `/free` and `/busy`, the swap settings, deadline warnings,
the old decision log and the avoid-runouts tick. The switch keeps only "Off". Starts by hand, the start
dialog and the visit forecast work as today. Stock and batches stay for stage 3.

**Execution:** native, one session, one commit per task. The laptop is shared: tests run one file at a
time with `nice -n 19` and `--maxWorkers=1`, typecheck only the touched packages, one root
`pnpm typecheck` before the hand-over. The coordinator runs the full `pnpm check`.

## What the farm sees

The live farm has run with `schedulerMode = off` since 19 November. In `off` the loop decides nothing,
starts nothing, places no bed measurement and hands the shift-end question no open ends. So removing the
engine changes nothing that happens on the farm today, with two exceptions the owner chose:

- the shift-end question comes back (task 3);
- the settings, fields and commands listed below disappear from the screens and the bots.

## The two questions of the brief

1. **Shift-end question without a scheduler.** Owner, 23.11: ask in the bot and show in the app, as
   before, whenever a print ends between the person's own end `E` and their latest end. The choices are
   `E`, then the ends of the visits in which the forecast clears those printers if the person stays,
   then "Other time", "Don't know yet" and "Don't ask today". Nobody waits for the answer: no
   `awaits_shift_end` wait and no "No answer by 15:15. Planned for ..." edit, since no decision depends
   on it. The answer moves the person's presence as `/staying` does, so the visit forecast and the visit
   calls follow it.
2. **Automatic bed measurement until stage 5.** Measurements run by hand only. Automatic and forced
   measurements are placed only by the old engine, and only in the mode `on`; the farm has been `off`
   since 19.11, so neither has run since. Keeping the placement code alive would mean keeping `decide`
   and the loop running in a mode this stage removes. The settings `bedAutoMeasure` and the forced
   interval stay, untouched, for the player of stage 5 (spec {10.6}). The overdue note on the printer
   page shows only while automatic measurement is on, as today. Nothing changes on the farm, so the
   owner is told, not asked.

## Decisions taken here

- `GET /api/scheduler/decisions` stays with its present answer shape and always answers an empty list.
  The spec ({11.5}) keeps the path and gives it the player's shape in stage 5. Keeping the shape keeps
  the bots' `/status`, the day thread, start confirmation and the farm tiles untouched: they already
  show the farm as it is with the switch off.
- Start confirmation stays as code with nothing to confirm: `POST /api/printers/:id/start-confirmation`,
  its channel variant and `PB_START_CONFIRM` answer that no start waits on the printer, and the bots'
  and the app's confirm rows stay. Stage 5 gives them the player's waiting starts.
- `GET /api/printers/:id/candidates` goes now: no screen or bot reads it, and stage 4 brings the next
  row for the start dialog under the same path.
- `shiftEndWaitMin` stays in the settings ({15.2}), unread until a scheduler waits again.
- The visit forecast takes no decisions: with no scheduler, the printers it clears are those that print,
  pause or wait for a check now. Stage 5 adds what the player will start.
- One migration, `0124-remove-old-scheduler.ts` (the next free number on `origin/main`), grows with each
  task, so the coordinator renumbers one file at the rebase. It deletes rows and drops what {15.1} lists
  for this stage; `down` recreates the tables and columns empty, with their defaults, since the data
  lives in the farm's backup ({16.1}).

## Tasks

Each task removes its tests with its code, keeps the remaining tests unchanged where it can, and ends
with the touched packages' typecheck and the tests of the touched files.

### Task 1: the engine and the loop

- Core: delete `scheduler/decide.ts`, `dispatch.ts`, `loop.ts`, `farm-plan.ts`, `shadow.ts`,
  `explain.ts`, `likely.ts`, `measurement.ts`, `candidates.ts`, `deadline-forecast.ts` with their tests
  and the fixtures only they use. Trim `scheduler/model.ts` to the input snapshot that the visit
  forecast, the shift-end question, the spool runout and the start path still read (`SchedulerInput`,
  `SchedulerPrinter`, `SchedulerPlate`, orders, queues, `RunningPrint`, `RunOpening`, `RunAllocation`,
  `Dispatcher`); the decision, option, rule, reservation and farm-plan types go. The hooks
  `filterCandidates`, `rankCandidates` and `schedulerDecided` go from `hooks.ts`;
  `startConfirmedAtPrinter` stays.
- `visits/forecast.ts`: `visitForecast(input, options)` without decisions; the `reserved` printer state
  goes.
- API: delete `scheduler-loop.ts`, `dispatch-jobs.ts`, the reservations and person-picks stores,
  `routes/scheduler-decision-log.ts` (decision log and shadow comparison), the routes next-plate,
  next-plate/cancel, `orders/:id/why`, candidates and `scheduler/catalog`. `routes/scheduler.ts` keeps
  the decisions route (empty list) and start confirmation (nothing waits). `print-start.ts` loses the
  scheduled start; printer storage protects only queued versions. Health stops reporting the loop.
- DB: drop `scheduler_reservations`, `scheduler_person_picks`, `scheduler_decision_log` and their
  repositories.
- Web: delete `ShadowComparison`, `LikelyNext`, the next-plate pick and the decision-log query; keep
  `DecisionPanel` for the start by hand.
- `pnpm api:generate`, `pnpm docs:schema`.

### Task 2: the switch keeps only "Off"

`SchedulerMode` becomes `'off'`; the migration sets a stored `on` or `shadow` to `off` on every level
({16.4}). `PUT /api/scheduler/mode` accepts only `off`. The farm page's switch and mode mark show "Off"
alone; the history of switches and its notification stay ({11.4}).

### Task 3: the shift-end question from presence and the visit forecast

- Core `presence/shift-end.ts`: `endChoices(input, end)` plays `visitForecast` on the input with the
  person staying until their latest end; `shiftEndViews(input, gate)` gives each open end its choices
  and `dependent` = the printers of those choices. `DecideFn`, `endDependence`, `withEnd`'s decision use
  and `ShiftEndGate.waitsFor` go.
  Tests: Ann 09:00 to 18:00, maybe until 22:00, alone; Mittens prints until 18:30 and Socks until
  20:00 → choices 18:00, the end of the visit that clears Mittens, the end of the one that clears Socks,
  and `dependent` holds both; with no print ending between 18:00 and 22:00 → no choices.
- API `shift-end-questions.ts`: no wait and no outcome; a question is asked with `waitsUntil` null.
  `app.ts` builds the views from `schedulerInputs.snapshot()` on its own: on a presence change, a run
  change, a plate clear, a print block change and every five minutes (the old loop's tick), and feeds
  `ShiftEndQuestions.update(views, input)`.
- Tests: the existing `shift-end-questions` tests lose their wait and outcome cases and keep the rest;
  a new one asks with no scheduler at all.

### Task 4: hassle

Drop `plates.hassle` and the plate field in core, DB, API and the plate page.

### Task 5: free hours, `/free` and `/busy`

Drop `free_hours` from `person_schedules` and `location_hours`, delete presence changes of kind `free`
and `busy` and narrow their check, remove `freeMarks` and `markFree` from `presence/presence.ts`, the
free-hours editor, the API fields and the two bot commands.

### Task 6: swap settings and the other engine settings

Remove `swapThresholdMin`, `swapStrategy`, `reservationMinSavingMin`, `runoutPolicy` and `visitCostMin`
from core settings, the settings routes and the web (the swap fields and timeline in the location,
place and printer dialogs and the Scheduler tab). The migration deletes their stored values. Where the
Scheduler tab is left with only visit and shift-end keys, it is renamed to Visits ({15.3}).

### Task 7: deadline warnings

Remove the notification kind `deadline_at_risk` and the settings `deadlineWarningLeadH` and
`deadlineMarginPct`; the migration deletes their stored values and any stored rule for the kind. Order
deadlines stay as information ({9.5}).

### Task 8: the avoid-runouts tick

Drop `schedule_exceptions.avoid_runouts`, the tick on day exceptions and `avoidRunoutsOn` in the input;
the runout advice keeps its usual rule: change now when the printer would stand idle longer than
`runoutIdleMaxMin` ({15.1}).

### Task 9: user documentation and translations

Update the `docs/user/` pages that describe what went (confirm starts, your day, the farm overview,
the chat bot, presence, printer control, holds and blocks, the kiosk) in English and Ukrainian, restamp
the Ukrainian pages, retake the shots that changed with `pnpm docs:screenshots --only <shot>`. Then
`pnpm i18n:extract`, `pnpm i18n:check`, `pnpm docs:user --check`, `pnpm docs:schema --check`,
`pnpm api:generate --check` and the root `pnpm typecheck`.

## Review focus

- A farm whose stored `schedulerMode` is `shadow` on a printer profile or a person: the migration sets
  every level, not only the farm row.
- A restart with a question asked before the upgrade that still has `waits_until` in the future: the
  printers do not wait, and the question can still be answered.
- A Telegram user who types `/free` or `/busy` after the upgrade gets the bot's usual answer to an
  unknown command.
- An old web tab that sends `PUT /api/scheduler/mode` with `shadow` gets a 400 and the switch stays off.
- A backup taken before the migration restores into the new schema (the restore reads only known
  tables and columns).
