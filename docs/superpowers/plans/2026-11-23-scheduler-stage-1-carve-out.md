# Scheduler rethink, stage 1: carve out what stays

Plan for stage 1 of `docs/superpowers/specs/2026-11-23-scheduler-rethink-design.md` (section 17, with
{13.1}, {13.2} and {15.3}), written on 23 November 2026. ADR 0021 records the decision.

**Goal:** move everything the queue player keeps out of `packages/core/src/scheduler/`, split the
presence part out of the API's scheduler input, and let the shift-end question keep its own time.
Nothing a person sees changes.

**Execution:** native, one session, one commit per move. The owner's laptop is shared, so tests run
one file at a time with `nice -n 19 --maxWorkers=1`.

## Rules

- Moves only. A moved test changes its import paths and nothing else; a test that needs more says
  the move changed behaviour, and the pull request explains it.
- Nothing stage 2 removes goes now. `decide`, dispatch, the loop, the shadow comparison, hassle,
  free hours, reservations and the deadline forecast stay in `scheduler/` and use the moved modules.
- Core exports everything through `src/index.ts`, and no package imports a core file by path, so a
  move inside core changes no import outside it.
- `git mv` keeps the history of every moved file.

## Module map

| Old file in `core/src/scheduler/` | New home in `core/src/` | What goes with it from `scheduler/model.ts` |
|---|---|---|
| `time.ts` | `local-time.ts` | `WeeklyStretch` |
| `presence.ts` | `presence/presence.ts` | `Presence`, `PresenceChange`, `WeeklyBreak`, `WeeklyFreeHours` into `presence/model.ts` |
| `shift-end.ts` | `presence/shift-end.ts` | `ShiftEndGate`, `ShiftEndView` and the view builder, out of `loop.ts` |
| `blocks.ts`, `block-schedule.ts`, `block-warnings.ts` | `blocks/` | `PrintBlockPolicy`, `BlockScope`, `BlockTiming`, `Announcement`, `PrintBlock`, `BlockedStretch` into `blocks/model.ts` |
| `visits.ts` | `visits/visits.ts` | `EngineValues`, `WalkKind`, `SchedulerVisit` into `visits/model.ts` |
| `forecast.ts`, the visit part (`visitForecast`, `runoutAdviceAt`) | `visits/forecast.ts` | |
| `forecast.ts`, the deadline part (`forecastDeadlines`, `nextAtRisk`) | stays: `scheduler/deadline-forecast.ts` | |
| `spools.ts` (runout time, spool after a plate, runout advice) | `spools.ts` | `Spool`, `RunoutAdvice` |
| `power.ts` | `power.ts`, next to `power-budget.ts` | `PowerSource`, `PowerHold` |
| `print-time.ts` | `production/print-time.ts` | |

Stays in `scheduler/` for stage 2 or 3 to remove: the plate, order, queue, reservation, printer and
decision types, `RunningPrint`, the run allocation, `RunOpening` and `Dispatcher`. `RunOpening`
carries the run allocation that stage 3 removes; it moves when that field goes, so `printing/` never
imports from `scheduler/`. Free hours (`freeMarks`, `markFree`) move with presence because they share
its span helpers; stage 2 deletes them there.

Where a moved function takes a scheduler type it only reads a few fields of, its parameter becomes
the structural type of those fields (`runoutAt` reads `durationS` and `filamentG` of a plate, not a
`SchedulerPlate`). The visit forecast and the shift-end functions still take the scheduler's input
and decisions: that is where they ask the active scheduler, and stage 2 gives them their own input.

## `PresenceInputs` ({15.3})

`api/src/presence-inputs.ts` gets a class `PresenceInputs` with the part of today's stored read that
is not the scheduler's: presence, recent presence, breaks, free marks, people, the farm settings and
the days that avoid runouts. It offers `read`, `presenceFor`, `recentPresence`, `recentBreaks` and
`onChange`, and drops what it keeps on the same events as today: a presence change, a setting on any
level, a new location, or a quarter of an hour.

`SchedulerInputs` keeps its constructor and builds its `PresenceInputs` from the same dependencies,
so its tests stay as they are; app code reaches it as `schedulerInputs.presence`. It keeps the
queues and the printer values in a store of its own, read again whenever the presence is read
again, on a queue change, when a printer appears, moves or gets another profile, or after a quarter
of an hour: never later than today.

The visit input stays on `SchedulerInputs`: it builds the scheduler's printers (`printerOf`,
`stateOf`), which stage 2 replaces, and moving it now would make the presence inputs import the
scheduler input. The visit forecast route and the events stream read it from there.

The shift resolver, the visit routes, visit messages, farewells and the events stream take
`presenceInputs` for presence. A queue change no longer resends the visits on the stream; what it
resent was the same as before, since visits do not read queues.

## The shift-end question on a timer

Today `ShiftEndQuestions` acts only when the scheduler loop ends a decision run, so the chat asks at
the first run at or after the ask time (`E` minus `shiftEndAskLeadMin`, or an hour after the last
ask), up to one loop tick (five minutes) late.

`ShiftEndQuestions` takes a `Scheduler` of timers (`light/runner.ts`). After every update it works
out the next moment the chat may ask one of the open questions and arms a timer for it; the timer
runs the update again with the last open ends it was given. The loop still hands over its open ends
after each run, since in stage 1 the old scheduler is what says which printers depend on the answer
and its decisions feed the visit forecast of the choices. A run of the timer only shows and asks;
it leaves recording a run-out wait to the loop's run, which comes at the end of the wait as today,
so the outcome still names what the scheduler planned once the wait was over. With the switch off
the loop hands over no open ends, as today, and nothing is asked.

Tests in `api/src/shift-end-questions.test.ts`, written first:

- with one update at 14:50 and no other, the chat asks Ann at 15:00 (`E` 18:00, lead 180 minutes),
  the same moment as the existing test where updates come at 14:59 and 15:00;
- the timer asks again an hour after "Don't know yet" with no update in between;
- a timer that fires after a wait ran out records no outcome; the next update does.

## Order

1. This plan.
2. `local-time.ts`, then `spools.ts`, `power.ts`, `production/print-time.ts`.
3. `blocks/`, `presence/`, `visits/` with the deadline forecast left behind.
4. `presence/shift-end.ts` with the view builder out of the loop.
5. `PresenceInputs`.
6. The shift-end timer, test first.

After each move: the moved tests, `pnpm --filter @plastic-barrel/core typecheck` and, from step 5,
the API's typecheck and the tests of the files that changed. `pnpm typecheck` at the root once at the
end. The user documentation does not change.
