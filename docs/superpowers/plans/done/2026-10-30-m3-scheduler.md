# M3 Scheduler Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the M3 scheduler: locations, people's schedules and presence, rounds and the round
forecast, print blocks, the power budget, spools, and the pure decision engine that picks the next
plate for every cleared printer and explains why.

**Architecture:** Every rule lives as pure functions in `packages/core/src/scheduler/`, fed by a
`SchedulerInput` snapshot and a `Clock`, and tested on fixtures taken from the spec's worked example.
A `SchedulerLoop` in core turns events into short decision runs, persists reservations, and hands each
reserved printer to a dispatch job of its own that talks to the printer through a `Dispatcher` port.
The API exposes locations, schedules, blocks, power sources, the round forecast and the decisions; the
web app and the Telegram bot build their text from the structured decisions.

**Tech Stack:** TypeScript on Node 24, Kysely on PostgreSQL, Fastify with TypeBox, tapable hooks,
React with React Aria Components and Lingui, vitest, the Moonraker simulator.

**Spec:** `docs/superpowers/specs/2026-10-28-scheduler-design.md` (the scheduler spec), with the main
design `docs/superpowers/specs/2026-10-25-farm-manager-design.md` (the spec), the draft
`docs/superpowers/specs/2026-10-27-scheduler-draft.md` and the bed level check
`docs/superpowers/specs/2026-10-27-bed-level-check-design.md` (bed level) with its plan
`docs/superpowers/plans/2026-10-30-bed-level-check.md` (the bed plan). The reference prototype is
`packages/scheduler` on the branch `claude/scheduler-prototype-settled`.

**Where `main` stands (30 October 2026):** the bed plan's part A tasks A1 to A15 are built (bed
measurements, `PrinterView.bedLevel`, the twelve `bed*` settings on the catalog scale, migrations 0023
and 0024); A16 onwards (the write path, the runner) is not. Built-in roles are built (`BUILTIN_ROLES`,
migration 0026). The settings cascade has the levels farm, model, profile, printer and user
(migration 0025). The highest migration is 0026.

## This plan needs a second pass after M2

M2 ("queue and clear", spec 11.3) is not built: there are no plates, parts, products, orders, queues,
batches, stock, uploaded files, print runs, spools, power sources or farm-side pre-heat, and the
Moonraker adapter sends read-only calls only. The owner decided on 30 October 2026 to build M3 as
"core plus contract": every phase below that does not need M2 is built now, against fixtures where the
input would come from M2, and the section "What M3 needs from M2" states the contract M2 has to meet.
Phase 7 wires the scheduler to the real entities and waits for M2. **When the M2 specs (M2a catalog,
M2b files and printing, M2c queues) are approved, re-read this plan against them: the types in "What
M3 needs from M2", the dispatcher port and every task of Phase 7 must be checked and corrected before
Phase 7 starts.**

**Checked against M2a (31 October 2026).** The M2a spec
(`docs/superpowers/specs/2026-10-31-m2a-catalog-design.md`, section 7) and its plan
(`docs/superpowers/plans/done/2026-10-31-m2a-catalog.md`) change the catalog side of the contract: colour
replaces `material` and `colour` on plates, per-part demand with colour rules replaces `remaining`,
spools carry their Spoolman filament, and the engine's colour work moves into the M2a plan as Task
7.0. "What M3 needs from M2" and Phase 7 below are corrected; what M2b and M2c still have to decide is
listed under "Open for M2c" and is not guessed here.

**Checked against M2b (31 October 2026).** The M2b spec
(`docs/superpowers/specs/2026-10-31-m2b-files-printing-design.md`, section 11) changes the dispatcher
side of the contract. M2b builds the `Dispatcher` and the simulator's upload, print start, heater curve
and print end, so Task 7.4 builds `DispatchJob` around it. The write guard that Phase 6 built loses
the path prefix and gains the checked-path rule in M2b (H19 and Task 6.3, amended). `RunningPrint` and
`PlateSlot` gain fields, and a plate fed by a pause change, several tools or a multi-material unit is
limited as "What M3 needs from M2" says. Six points this check left open were settled with the owner
on 31 October 2026 and are recorded in the M2b spec, section 11.1: the batch of a scheduled start, the
end time of a run before it prints, confirming from the console and the bot, the pre-heat timeout, the
write guard and the candidates by feed. The tasks below point there.

**Checked against section 17 of the scheduler spec (12 November 2026).** A replay of the farm's own
starts added section 17. Phase 6b builds its engine side before the wiring; its last part, "Left for
the wiring", lists what Task 7.1 and the screens of Phase 7 take over.

**Checked against M2c (7 November 2026).** The M2c spec
(`docs/superpowers/specs/2026-11-07-m2c-queues-design.md`, section 11) gives `SchedulerQueue` its
`partsOrder` and printers and settles outcomes, adoption and I17; "Open for M2c" lists what it settled.

**Checked against plates for several orders (2 November 2026).** One print may now serve several
orders (spec {4.3.18}, scheduler spec 9.5 to 9.8, M2a spec 3.8). The engine change is its own plan,
`docs/superpowers/plans/done/2026-11-02-multi-order-plates.md`: a candidate carries an allocation of the
plate's parts to orders, a reservation keeps it, and ranking follows the owner's two rules. Below,
`RunningPrint`, `Dispatcher.openRun`, the reservations table and Task 7.4's tests take the allocation
where they took one order.

An independent review of the first version of this plan (30 October 2026) found 5 critical, 21
important and 15 minor issues. The section "Review" at the end says what happened to each; the
resolutions are folded into the holes and tasks below.

## Holes found

Each hole names the gap, then the resolution. **[owner]** marks a decision the owner made on 30
October 2026, either for the first version or while going through the defaults one by one;
**[default]** marks a call made inside the spec's intent that the owner has not overturned.

**H1. M2 does not exist, and the scheduler consumes almost nothing else.** **[owner]** Core plus
contract: Phases 0 to 6 build what stands on its own, the engine is tested on fixtures, Phase 7 wires
it to M2 and waits for it. The power budget and Spoolman are in M3 by spec 11.4 and are built here.

**H2. There is no location.** Spec 3.1 and 5.1.7 give a location the schedule, the power sources, the
printers and its own time zone. The code has places and one farm time zone. **[owner]** Phase 0 adds
locations with a migration that creates one default location and attaches every place to it; a
printer belongs to its place's location, else to the default location. "Farm" may later be renamed
"organisation"; this plan renames nothing and says `location` wherever a location is meant. Phase 0
may become a plan of its own if the owner wants it earlier.

**H3. Nobody has a schedule, so there are no rounds.** **[owner]** A location has weekly "staffed
hours" with date exceptions. They count as the presence of "someone" with the farm's round values.
People's schedules add to them by union and never narrow them; only a date exception does ("nobody
tomorrow" writes an `off` exception on the hours as well as a `not_coming` for every person). A
person's empty schedule inherits nothing.

**H4. Rounds, the next visit and "on my way" are per location.** **[owner]** The two sites may be in
different cities. `nextVisits` runs over one location's printers with that location's last visit,
`GET /api/visit` and the `visit` message carry one plan per location, reminders are planned per
location and name it when the farm has more than one, and one person is on the way per location
(Task 0.6).

**H5. Reminders on a location without presence data.** **[owner]** A location with no staffed hours,
no schedule and no announced change has an unknown schedule: its reminders go to the group chats
only. As soon as it has any presence data, the rule of spec 4.9 applies (the people on shift and the
group chats). This changes today's behaviour, where every linked private chat is reminded.

**H6. 5.12 mixes a duration with a count.** **[owner]** Read the spec's own example: with
`blockedPrintsCall` on, a finished print on a blocked printer counts as a waiting printer from the
moment it is ready, under the usual idle allowance and tolerance; with it off (the default) it never
counts until the block ends and the visit lists it as blocked. The first bullet of 5.12 explains why
the setting is useful and adds no rule.

**H7. Hooks are async, the engine is pure and re-lists candidates inside the lookahead.** **[owner]**
The loop runs the `filterCandidates` hook (which plates a printer may consider) once per run and hands
`decide` a mask `allowed(printerId, plateId)`. Ranking (reordering a printer's candidates before the
swap rule) is a `SyncWaterfallHook`, `rankCandidates`, called between steps 3 and 4 of spec 3.4.
Ranking from another process is not in M3 (backlog).

**H8. N set to infinity.** **[owner]** `swapStrategy` gets a third value, `priority_only`: pure
priority, and the screen hides the threshold. `swapThresholdMin` is 0 to 1440.

**H9. Pre-heat time and the start-of-print mesh have no source.** The engine needs how long a bed
heats (power hold, start times) and how long the printer's own mesh at the start of a print takes
(the slicer's estimate leaves it out). **[owner]** Two settings on the levels farm, profile and
printer: `preheatMin` (10) and `startMeshMin` (3), both described as conservative values the printer
is guaranteed to stay within. Learning them from history goes to the spec's backlog in the owner's
words: heat-up measured from the mean temperature of a switched-off, cooled printer (where the
temperature stopped falling, which amounts to the room's mean over about a month); the mesh time per
file or from the nearest file with similar X/Y extents.

**H10. Notifications have no recipients.** **[owner]** `notifications` gets `recipient_ids` (null
means everyone) and `to_group_chats`. The centre, its badge, the event stream and the Telegram
notifier show a notification to a person only when they are among the recipients or the list is
null; extension tokens see everything so they can route. `to_group_chats` means every group chat
whose binding covers the subject; today every group chat is bound to the farm, so it means all of
them. Binding chats to a location or to printers is backlog.

**H11. A restart of the manager, or a printer that was out of reach.** **[owner]** After any restart
of the manager, and after any lost and regained connection to a printer, a printer that is not
printing or paused is latched (`needs check`, reasons `restart` and `reconnected`) and waits for a
person; a printer that is printing or paused is adopted as a known state. Job history is not trusted:
it is not available on every printer, and it cannot tell that a printer was taken apart. A Klipper
restart over a live connection is not a reconnect. This changes spec 4.1.4, which exempted clean
restarts and short drops. Reservations are stored with `preheatSentAt`, written only after the heater
command was acknowledged; after a restart a reservation whose print is not running is `interrupted`,
and its heaters are switched off only when the bed's targets are the ones the farm set and no job
runs (the one command the loop may send under the latch). A reserved printer found printing the
reserved plate becomes that plate's print run (I17). A UI that makes the walk after a latch quick is
backlog. On 2 November 2026 the owner narrowed this rule (spec 4.1.4): the first snapshot with Klipper
ready decides; a printing or paused printer is adopted after a loss of at most 10 minutes or after a
restart, which also lifts a latch left from an earlier lost sight; an idle printer is not latched after
a loss of at most 1 minute when its job state, file and host boot time are unchanged.

**H12. A confirmed start, then a changed reservation.** **[owner]** A start confirmation freezes the
reserved plate. A later run that finds a better plate shows "a better plate is available, confirm
again" on the printer and changes nothing by itself.

**H13. A spool runs out for real.** **[owner]** The sensor pauses the print; the printer is busy, its
expected end is `the visit at its location that swaps the spool + the swap's place in the walk +
remaining`. Spool swaps join the visit's walk next to clears, with their own duration: new settings
`spoolChangeMinS` and `spoolChangeMaxS` (120 and 300, farm and person, one field with two ends like
the clearing duration). The k-th action of a visit ends at the visit's start plus the longest times
of the actions before it; the visit uses the shortest times. A `spool_replaced` event replans.

**H14. Daylight saving and clock jumps.** **[owner]** A wall time that does not exist on a changeover
resolves to the first instant after it; an ambiguous one resolves to its first occurrence. A night
block 22:00 to 07:00 is 8 or 10 hours that night, never split. Intervals, tolerances and horizons are
counted in instants. The loop's timers never reach further than the slow tick (5 minutes) and
everything is recomputed from `clock.now()`, so a jump of the server clock only shifts the next tick.

**H15. Blocks and time zones.** **[owner]** A block on a location follows that location's zone. A
farm-wide block is one window in absolute time, entered in the farm's zone (shown in the viewer's
zone with the farm's named) and in force on every location at the same instants, whatever their
zones.

**H16. The deadline forecast replays the queue (6.8, 16.2).** **[owner]** `forecastDeadlines` runs
`decide` without lookahead over a simulated farm, from print end to clearing round to the next
decision, until every order with a deadline has no remaining demand or the horizon ends (the latest
deadline plus one day, at most 14 days). Each order's verdict is computed with every other at-risk
order boosted and its own boost removed, so the flag does not flap; a flag stays until the order is
done or its deadline has passed, and clears only when the replay without the boost makes it with the
margin. The margin is the new setting `deadlineMarginPct` (20, farm and order): an order is at risk
when its last part lands later than `deadline minus 20% of the work left`, which also absorbs one
printer failing. `deadline_at_risk` notifies once per flag, `deadlineWarningLeadH` ahead.

**H17. The likely next plate of busy printers (SQ17).** **[owner]** After the ready printers have
chosen, the round forecast runs `nextPlate` for each busy and locked printer in the order of their
clear times, consuming demand. Marked `likely`, never stored as a reservation.

**H18. A full spool after a swap.** **[owner]** The spool's initial weight from Spoolman when known,
else the farm setting `fullSpoolG` (1000).

**H19. "Spool replaced" is the first write to Moonraker.** **[owner]** One write guard in the adapter
for every command the manager sends, checking the method and its parameters: `printer.gcode.script`
takes only lines built from typed steps (a heater the printer listed, a target within its `max_temp`,
never `SAVE_CONFIG`, `M112`, `RESTART`), `server.spoolman.proxy` takes only `GET` under `/v1/spool`,
`server.spoolman.post_spool_id` takes a spool id, uploads go only to the `gcodes` root and only to a
path the caller has just checked against the printer's directory, so the manager never overwrites a file
it did not put there (M2b 3.2; the `plastic-barrel/` prefix of the first version is gone), and
`printer.print.start` takes only a path the manager recorded on that printer. The bed plan's A16 creates `createWriteGuard` if it lands first; whichever
lands second extends it. *Amended by M2b:* Phase 6 built the guard with the prefix and without
`printer.print.start`; the checked upload path and the recorded-path start are built by the M2b plan
(M2b 11.1, item 5).

**H20. The measurement's hand-over.** **[owner]** A start decision carries `measurementFirst`; the
loop calls `runMeasurement(printerId, { thenPlate, preheatAt })`. When a plate follows and its pre-heat
is due within a minute of the measurement's end, the bed stays hot and the power slot passes to the
pre-heat (`handOverToPreheat`); otherwise, and always when `thenPlate` is null, heaters and motors go
off. Pre-heat accepts a bed that is already hot.

**H21. Block warnings and manual printers.** **[owner]** Every running print on a covered printer
counts, whatever its mode: the block is about the room.

**H22. "The reply shows what starts next" (spec 4.2.11).** **[owner]** The plate-cleared handler pokes
the loop and waits for the decision run that covers the printer, at most 2 seconds, then answers with
the decision; the event stream carries it to everyone else. Decision runs never wait for hardware
(C3), so 2 seconds is realistic.

**H23. Cooling is not in the prototype.** **[owner]** `run()` adds the printer's `coolingS` to the
print's end before looking for the clearing round (spec 4.1.8).

**H24. The first round of a stretch under way.** **[owner]** When the last visit at the location lies
inside the same merged stretch, the stretch's first round is at `max(now, lastVisitAt + interval in
force)`, clamped to the stretch's end. A separate stretch (the 22:00 drop-in of spec 4.8) always has
its round at its start. *Superseded by ADR 0017*: the interval moves the first visit, no round is made for it.

**H25. Two margins shown as one control.** **[owner]** `blockMarginPct` and `blockMarginMin` are two
settings and one field.

**H26. The settings cascade is a dependency.** `main` has the levels farm, model, profile, printer
and user. **[owner]** The remaining levels of ADR 0013 that M3 needs, location, place and order, and a
resolver that takes a definition and a context, are built before the rest of M3 (Task 0.5). Deleting
a location, place or order deletes its rows in the same transaction. `farm_settings` and
`user_settings` stay (spec 9.4b).

**H27. "Works at the location", "on shift during the window".** **[owner]** Works at: has a schedule,
a date exception or an announced change at the location within the last 8 weeks. On shift during a
window: their presence overlaps it. Old announced changes are pruned.

**H28. A drop-in's length.** **[owner]** The farm setting `dropInMin` (20); a time the person gives
wins. Every "drop by" UI should ask for how long (backlog).

**H29. Where explanations live.** **[owner]** The current decision of every printer is kept in memory
and sent on the event stream; a reservation stores its decision as JSON. A history of decisions is
backlog.

**H30. Existing farm settings and the location level.** **[owner]** No existing setting moves to the
location level; `timeZone` becomes a column of the location (null means the farm's). The host and
MCU temperature limits move to the catalog scale (farm, model, profile, printer), since boards and
cooling differ per printer (Task 1.3). The notification grouping window is really about every
channel, not Telegram; renaming it and giving it a person level is backlog.

**H31. The "avoid runouts" day (spec 3.13).** **[owner]** A flag on a location's date exception, set
on the schedule screen.

**H32. Guards.** **[owner]** The `beforeStart` guard runs before pre-heat and again right before the
print is sent, never inside `decide`. A veto makes the printer `wait` with reason `guard_vetoed` and
the guard's text; the next event tries again. A guard that waits for a person is backlog.

**H33. The group chats and visits.** **[owner]** The group chats get one reminder per visit, whoever
is on shift; a visit that belongs to "someone" (H3) reaches only the group chats.

**H34. Permissions.** **[owner]** Four new permissions, admin only by default: `locations.manage`,
`power.manage`, `blocks.manage`, `presence.manage`. Permissions are cheap: a thing of its own gets
its own, and the list does not bloat with one per button. Place-level setting values need
`printers.manage`. Spool actions and one's own presence need `printers.operate`. New permissions are
delivered through `PERMISSIONS`, their labels and `BUILTIN_ROLES` (the roles plan is on `main`), not
by a grant migration.

## What M3 needs from M2

The contract the engine and the loop consume. M2's specs (M2a catalog, M2b files and printing, M2c
queues and their consequences) must provide these or say why the shape differs; then Phase 7 is
corrected. Types live in `packages/core/src/scheduler/model.ts` from Task 2.0 on, so M2 can import them.

```ts
/** One filament slot of a plate version: a tool, a lane of a multi-material unit or a pause change. From M2a. */
export interface PlateSlot {
  /** The slot index as the file numbers it, from 0. */
  slot: number;
  /** Spoolman filaments linked to the slot's filament profile; null when the profile has no links yet. */
  compatibleFilamentIds: string[] | null;
  /** The material of the slot's filament profile, as the file states it (M2a decision 15). */
  material: string;
  filamentG: number;
  /** How the slot is fed: its own tool, a manual change at a pause, or a multi-material unit. From M2b. */
  feed: 'tool' | 'pause' | 'unit';
}

/** Which slot prints which colour role of a part the plate yields. From M2a. */
export interface PlateRole {
  partId: string;
  roleId: string;
  slot: number;
}

/** A plate as the engine sees it (spec 3.8, 4.6.3), with its newest printable version. From M2a and M2b. */
export interface SchedulerPlate {
  id: string;
  /** The immutable file version queued work refers to (spec 4.6.1). */
  versionId: string;
  name: string;
  /** The printer profile the file was sliced for (spec 3.8). A plate without one never fits a printer. */
  profileId: string;
  requiredTags: string[];
  durationS: number;
  /** The sum of the slots' grams. */
  filamentG: number;
  /** First-layer bed temperature, what pre-heat targets (spec 4.10.1). */
  bedTempC: number;
  /** Parts one print yields, by part id. */
  yields: Record<string, number>;
  slots: PlateSlot[];
  roles: PlateRole[];
}

/** What an order accepts for one colour role of a part. From M2a. */
export interface RoleRule {
  roleId: string;
  /**
   * The materials the slot and the spool may have, compared without regard to case; never empty.
   * Null means "Any material", which a person chose on purpose (or the role has no rule).
   */
  materials: string[] | null;
  /** Groups of acceptable Spoolman filament ids, one per value the order named; null means any filament. */
  accepts: string[][] | null;
  /** True: a print may move to another group when a spool runs out. False: it stays in one group. */
  mixing: boolean;
}

/** Parts still to print for one part of an order. From M2a. */
export interface PartDemand {
  partId: string;
  /**
   * Need minus the parts the order's open batches hold minus every plate running for them (M2a
   * spec 3.1). M3's own reservations are NOT subtracted here; the engine subtracts and gives back its
   * own (I17).
   */
  count: number;
  /** One rule per role of the part; a role without a rule from the order gets `accepts: null`. */
  roles: RoleRule[];
}

/** An active order with the demand of its open batches (spec 3.9, 4.3.13 to 4.3.15). From M2a. */
export interface SchedulerOrder {
  id: string;
  name: string;
  queueId: string;
  priority: number;
  deadline: Date | null;
  demand: PartDemand[];
}

/** A spool on hand that a printer could get after a runout (M2a plan R3, R4). From M2a. */
export interface SpareSpool {
  id: string;
  filamentId: string;
  material: string;
  remainingG: number | null;
}

/** A queue and the printers that serve it (spec 3.4, 4.3.7). From M2c. */
export interface SchedulerQueue {
  id: string;
  name: string;
  priority: number;
  partsOrder: 'balanced_kits' | 'part_by_part';
  printerIds: string[];
}

/** What a busy printer prints, for rounds and same-part rounds (spec 4.2.4). From M2b (M2b spec section 11). */
export interface RunningPrint {
  printerId: string;
  runId: string;
  /** Null for an external print with no known version. */
  plateId: string | null;
  versionId: string | null;
  /** Where the parts go (M2a spec 3.8): one line per batch and part; empty when no batch takes them. */
  allocation: Array<{ orderId: string; batchId: string; partId: string; count: number }>;
  /** Parts the print will deliver, by part id; empty for an external print. */
  yields: Record<string, number>;
  /** Kept for the rounds' same-part rule: the keys of `yields`. */
  parts: string[];
  /** Before `printing` an estimate (M2b 11.1, item 2); an invalid `Date` when the print time is unknown. */
  endsAt: Date;
  /** Grams the running print still needs, from the file and progress; null when unknown. */
  filamentRemainingG: number | null;
  /** The slot printing now, the filament on it and each allocated order's rules for the roles it prints. */
  slot: { slot: number; filamentId: string | null; roles: Array<{ orderId: string; partId: string; rule: RoleRule }> } | null;
}

/** What a dispatch job asks a printer to do (spec 4.2.1 to 4.2.3). Built by M2b in `packages/api/src/dispatcher.ts`, except `runMeasurement`. */
export interface Dispatcher {
  /**
   * Creates the printer's run before the first step, turning the reservation's allocation to orders
   * into batches by M2a spec 3.8: within each order, its oldest open batches that need the part and
   * accept the loaded filament. Null when the order that set the plate's rank (`leadOrderId`) gets
   * nothing (M2b 4.1, 11.1 item 1). The later methods act on this run. The M2b plan names the run methods.
   */
  openRun(printerId: string, plate: SchedulerPlate, allocation: Allocation, leadOrderId: string): Promise<{ runId: string; allocation: RunningPrint['allocation'] } | null>;
  /** Ends the printer's open run before its print starts, `cancelled` or `error` with the reason. */
  endRun(printerId: string, outcome: 'cancelled' | 'error', reason: string): Promise<void>;
  /**
   * Puts the version's `marked` file on the printer, at the path the farm's template gives, unless the
   * manager's own record shows this version there with the same size and time (M2b 3.2). Never
   * overwrites a file the manager did not put there. Resolves when the file is there.
   */
  uploadPlate(printerId: string, plate: SchedulerPlate, signal: AbortSignal): Promise<void>;
  /** Heats every bed zone to `bedTempC` (clamped to each heater's max_temp) with non-blocking commands; resolves on the acknowledgement. */
  preheat(printerId: string, bedTempC: number, signal: AbortSignal): Promise<void>;
  /** Resolves when every bed zone is within tolerance of its target, or rejects on `signal`. */
  waitForBed(printerId: string, bedTempC: number, signal: AbortSignal): Promise<void>;
  cancelPreheat(printerId: string): Promise<void>;
  /** Sends the print; resolves once Moonraker reports it running (spec 4.4.2); rejects with `StartRefused` on a definite refusal, `StartUnclear` otherwise (spec 4.2.3). */
  startPrint(printerId: string, plate: SchedulerPlate): Promise<void>;
  /** Switches off the heaters the farm turned on; a no-op when a job runs or the targets are not ours (I3). */
  heatersOff(printerId: string): Promise<void>;
  /** Bed level 5.3 to 5.5; the bed plan implements it. Resolves once the run is under way. */
  runMeasurement(printerId: string, options: { thenPlate: SchedulerPlate | null; preheatAt: Date | null }): Promise<void>;
}
```

`Spool` (Phase 6) gains `filamentId: string | null`, the Spoolman filament of the spool, null for a
manual filament; `SchedulerInput` gains `spareSpools: SpareSpool[]`. M2a resolves every colour mode
into filament ids before the engine sees it, so the engine never reads colour names or hex values. A
spool suits a slot for a part's role when the slot's material and the spool's (`Spool.material`) are
each one of the role's materials, or the role takes any material (M2a plan R31), and its filament is
in the slot's compatible set and in one of the role's groups; a slot with `compatibleFilamentIds:
null` needs a start a person confirms (M2a spec section 7). The feed of the slots (M2b section 11)
replaces M2a plan R24's rule that a plate with more than one slot needs a person, for these cases: a
plate with a `pause` slot is a candidate only for a start a person confirms, since someone has to be
at the printer for the change (M2b 6.1); a plate with more than one `tool` slot, or with any `unit`
slot, is never a candidate in M2b and starts by hand only (M2b 6.2). A spool that cannot finish the
plate needs a spare whose filament is in the slot's compatible set, of one of the role's materials,
and in the same group without mixing or in any group of the role with mixing (M2a plan R4).

Events the loop listens for (spec 3.1) and who raises them: `plate_cleared`, `print_ended` and
`power_freed` (hooks added in Task 7.3), `external_print_adopted` (M2c), `order_changed` (M2a: an order
created, changed, paused, resumed or cancelled, a batch opening, completing, reopening or closing, and a
batch taking or releasing stock), `spool_replaced` (Phase 6), `power_changed` (Phase 6),
`presence_changed` (Phase 2), `block_changed` and the block boundary timers (Phase 4 and Task 7.3),
`start_confirmed` (Phase 7), `measurement_finished` (bed plan). M2a also raises `stock_changed` with a
part id; the loop does not need it, because every stock change that moves demand raises
`order_changed` too. M2a computes `demand` with running work counted (spec 4.3.13) through its
`RunningWork` port, which M2b implements from its print runs (M2b 4.3): a run with a batch counts the
version's yields for that batch from the moment it is created, waiting for power included, until its
parts land. Until M2c adds outcomes, a run that ended `complete` lands every part as good when its
plate is cleared, and one that ended `cancelled` or `error` lands nothing. The next batch opens when
the current one is covered (M2a spec 3.2). Every plate has its profile, since M2b settles the profile
before the plate (2.3), and each run keeps Moonraker's job id and the path (M2b 4.1), so M2c can bind a
print found running after a restart to its plate (I17). The clear token, the clearing outcome and the
service files are M2c's (M2b section 13). M2c's reconciliation adopts prints; it never clears a latch
(H11).

### Open for M2c

M2b's spec (31 October 2026) settles what this section used to list for it; the pointers are to its
sections. Phase 7 needed the M2c spec before it started on these items; the spec now answers them.

Settled by M2b:

- **Spools per slot.** `SchedulerPrinter.spool` stays one spool: a printer has one filament slot in
  M2b. A plate with a `pause` slot starts only after a person confirms (6.1); a plate for several tools
  or a multi-material unit is never a candidate and starts by hand (6.2). Spools per tool and per
  lane, and the scheduler planning with them, are the owner's backlog item {12.4ay} (M2b section 15).
- **What a running print delivers.** `RunningPrint` carries `runId`, `versionId`, `allocation` and
  `yields` (section 11). `RunningWork` is implemented from runs (4.3). An external print has
  `plateId: null` and empty `yields` (4.4).
- **Runout advice and mixing.** `RunningPrint.slot` carries the filament on the printing slot and the
  rules of the roles it prints (section 11), so the advice of Phase 6 reads `mixing`: without it, a
  replacement must be in the same group as `slot.filamentId`.
- **The plate's file.** `Dispatcher.uploadPlate` reads the version's `marked` file from storage by its
  hash and uploads it to the path the farm's template gives (3.1, 3.2, section 11).

Settled by M2c (`docs/superpowers/specs/2026-11-07-m2c-queues-design.md`, 7 November 2026; section 11 there is
the contract):

- **Queues.** `SchedulerQueue` gets `partsOrder` and `printerIds`; `priority` is the queue's position in an
  ordered list with no ties (M2c 3.3). The migration puts every active printer into "Main", and a new printer
  joins the queue with the highest priority (3.1). A queue has an optional customer, which stays off
  `SchedulerQueue`, and no location: Task 7.8 reads the locations from the queue's printers (3.2). A manual start
  ignores queues (M2b section 13).
- **Outcomes.** Rejects, runs that need details, `exclude_object` and recovered runs change only stock and demand
  through `RunningWork` (M2c 4.2, 4.4, 8.1). The engine reads the result, so nothing in Phases 0 to 6 changes.
- **`external_print_adopted`.** Raised by reconciliation and by the run tracker when it adopts a print (M2c 8.3).
- **I17.** The dispatch job opens its run before the start (M2b Part 2), so reconciliation follows that run.
- **Task 5.5.** `partsOrder` arrives, so the test "balanced kits prefer the part the kit lacks" can go in when
  Phase 7 starts.

Phase 7 no longer waits on M2c's spec. It needs M2c built for queues to serve printers.
- **One Spoolman (decided).** The owner ruled on 31 October 2026 that the farm has one Spoolman,
  set on M2a's "External services" page; a printer that uses another one has its spool treated as
  an unknown filament (M2a plan R2, R2a). Nothing here waits for M2b or M2c.

## Interfaces for other plans

Names other plans may rely on. They are created in the phase named and do not change afterwards
without a note in this file.

| Interface | Where | Phase | Who relies on it |
|---|---|---|---|
| `Location`, `LocationRepository`, `PrinterView.location: { id, name }`, `locations.time_zone`, permission `locations.manage` | `packages/core/src/location.ts`, `packages/db/src/locations.ts` | 0 | M2 (queues per location), kiosk, bed level |
| `GET /api/visit` as `{ locations: [{ location, plan }] }`, `visit` and `on_my_way` messages with `locationId`, `OnMyWay.locationId` | `packages/api/src/routes/visit.ts`, `packages/core/src/on-my-way.ts` | 0 | web, Telegram, kiosk, favicon badge |
| `SettingScope` with `location`, `place`, `order`; `resolveSetting(definition, values, context)` | `packages/core/src/settings.ts` | 0 | bed level, M2a (`order` level) |
| `Presence`, `PresenceChange`, `presenceFor(...)`, permission `presence.manage` | `packages/core/src/scheduler/presence.ts` | 2 | Telegram, kiosk |
| `Round`, `roundsFor(...)`, `RoundForecast`, `GET /api/rounds`, event `rounds` | `packages/core/src/scheduler/rounds.ts`, `packages/api/src/routes/rounds.ts` | 3 | web, Telegram, favicon badge |
| `PrintBlock`, `PrintBlockPolicy.measurementsAllowed`, `blockedStretches(...)`, `blockAllowsMeasurement(stretches, at)`, permission `blocks.manage` | `packages/core/src/scheduler/blocks.ts` | 4 | bed plan 6.7 |
| `BlockSchedule` (the bed plan's `PrintBlocks`): `at(printerId, at)`, `measurementFits(printerId, from, to)`, `onChange(listener)` | `packages/core/src/scheduler/block-schedule.ts` | 4 | bed plan B3, B4, B6 |
| `SchedulerPrinter.measurement: MeasurementNeed | null`, `Decision` kind `measure`, `StartDecision.measurementFirst`, `StartDecision.measurementSkipped`, `Dispatcher.runMeasurement(printerId, { thenPlate, preheatAt })` | `packages/core/src/scheduler/model.ts` | 2, 5, 7 | bed plan part B |
| `readyForDispatch(view)` (the bed plan's B5) is the dispatcher's precondition; `readyForCommand(view, reservation)` extends it during the farm's own pre-heat | `packages/core/src/printer.ts`, `packages/core/src/scheduler/loop.ts` | 7 | bed plan B5 |
| `SchedulerInput`, `decide`, `explain`, `forecastDeadlines`, `roundForecast` | `packages/core/src/scheduler/` | 5 | M2 (input builder), simulation |
| `PowerSource`, `PowerBudget` with `tryClaim`, and the bed plan's `PowerGate` (`acquire(printerId, purpose, signal)` → `PowerHold { release, handOverToPreheat }`) implemented by it; `Spool`; `createWriteGuard` with parameter checks; permission `power.manage` | core, `packages/adapter-moonraker/src/write-guard.ts` | 6 | bed plan A17, B4; M2b pre-heat |
| `SchedulerLoop`, `SchedulerInputSource`, `ReservationStore`, `SchedulerEvent`, `DispatchJob` | `packages/core/src/scheduler/loop.ts`, `dispatch.ts` | 7 | M2, bed level |

For the bed plan, part B: `SchedulerPrinter.measurement` is `{ due: boolean; forced: boolean;
expectedS: number; heatUpS: number }` (null when the feature is off or the printer has no probe). A
start decision carries `measurementFirst: { at: Date; endsAt: Date } | null` and, when a due
measurement was not placed, `measurementSkipped: 'would_add_idle' | 'deadline_at_risk' | 'block' |
'waiting_for_power' | null`; a printer with nothing to print gets `{ kind: 'measure', at, endsAt,
reason: 'nothing_to_print' | 'forced' }`. The loop calls `runMeasurement(printerId, { thenPlate,
preheatAt })` from the printer's dispatch job and, on `measurement_finished`, runs again. A printer
whose `bedLevel.running` is not null is `{ kind: 'measuring', endsAt }` to the engine: busy for the
rounds, never ready. The power slot for the measurement's heat-up is acquired by the bed side
through `PowerGate.acquire(printerId, 'bed_measurement', signal)`, which `PowerBudget` implements.

## Global Constraints

- Domain code reads no system time: every function takes a `Clock` or a `now: Date` (spec 5.1.1; the
  Biome plugin rejects `Date.now()` and `new Date()`).
- Exported scheduler types use `Date` for instants and seconds (`...S`) for durations, as core does;
  the engine may compute in epoch milliseconds internally.
- Every new table and column gets `describeTable` in its migration; `pnpm docs:schema` runs after each
  migration and `docs/schema.md` is committed with it. Migration numbers below are placeholders
  (`00NN-name`); take the next free number when the task runs (0027 is the next on `main` today).
- Every setting has a description shown next to the control (ADR 0013) and a default that works on an
  empty database. New settings and defaults: `swapThresholdMin` 120, `swapStrategy` `step_by_step`,
  `reservationMinSavingMin` 15, `runoutPolicy` `product_first`, `blockMarginPct` 5, `blockMarginMin`
  10, `blockedPrintsCall` off, `deadlineWarningLeadH` 24, `deadlineMarginPct` 20, `preheatMin` 10,
  `startMeshMin` 3, `dropInMin` 20, `spoolChangeMinS` 120, `spoolChangeMaxS` 300, `fullSpoolG` 1000,
  `runoutIdleMaxMin` 120.
- No real products, people, places or hosts anywhere; examples are cats and cat toys (printers Luna,
  Mittens, Socks, Tiger, Ginger, Nala, Pumpkin, Smokey; plates "Wand handles x4", "Laser mouse shells
  x8", "Scratching post base"; time zone `Europe/Paris` in tests).
- Nothing is ever sent to a real printer from tests; anything that heats or moves a printer is tested
  against `packages/moonraker-sim` only, and every command goes through the write guard.
- UI work goes through the better-design skill and its MCP (ADR 0010): principles before, review rules
  after; the owner reviews mockups before a screen is built (spec 7.8). The Ukrainian texts keep
  "блокування друку" (a block) apart from "заборона зняття" (the hold) and avoid literal translations.
- English and Ukrainian strings together; `pnpm i18n:extract` after UI changes; `pnpm check` before
  every commit; commits carry `Co-Authored-By: Claude <noreply@anthropic.com>`.
- Permissions: see H34.

## Review Focus

1. A weekly stretch across a daylight-saving change: a block 22:00 to 07:00 on the night the clocks
   move must be one stretch of 8 or 10 hours, and a round interval must stay 90 minutes of real time.
   Pinned in Tasks 2.1 and 4.2.
2. The same input decided twice gives the same decisions, three runs in a row give the same at-risk
   set, and a reservation whose pre-heat has not begun is replaced only above
   `reservationMinSavingMin`. Pinned in Tasks 5.5, 5.6 and 5.8.
3. A printer that is `offline`, `manual`, `out_of_service`, latched, measuring, heating by hand or
   not cleared never receives a reservation, a pre-heat or a measurement, and nothing is sent to a
   printer inside a block or over the power budget at the moment of the command (anti-goal 2.3.3).
   Pinned in Tasks 5.5, 7.1 and 7.4.
4. Removing a location, a place or a person with presence must not leave rounds, blocks or
   reservations pointing at nothing. Pinned in Tasks 0.2, 2.2 and 4.1.
5. Reminders during a clearing hold, on a location without presence data, and to a person whose
   shift ended an hour ago: the first sends nothing, the second goes to the group chats only, the
   third goes to the people on shift and the group chats and not to that person. Pinned in Task 3.4.

## File structure

```
packages/core/src/
  location.ts                      Location, zoneOf
  scheduler/
    model.ts                       every exported type (Task 2.0 skeleton, grown by later tasks)
    time.ts                        wall time in a zone: localToInstant, expandWeekly (H14)
    presence.ts                    presenceFor, applyPresenceChange, onShift, hasPresenceData
    rounds.ts                      roundsFor, valuesInForce, clearAt, walk, roundForecast
    blocks.ts                      blockedStretches, stretchAt, firstFree, blockAllowsMeasurement
    block-schedule.ts              BlockSchedule: the runtime view with timers and onChange
    power.ts                       earliestSlot, peakLoad
    spools.ts                      runoutAt, spoolAfter, runoutAdvice
    candidates.ts                  candidatesFor, fits, waitReasonFor, consume, surplus
    decide.ts                      decide, nextPlate, the swap rule
    measurement.ts                 placeMeasurement
    forecast.ts                    forecastDeadlines
    explain.ts                     explain (English), describePresenceChange
    loop.ts                        SchedulerLoop (decision runs, timers, reservations)
    dispatch.ts                    DispatchJob (one printer: claim, upload, heat, wait, start)
    index.ts
    fixtures/worked-example.ts     the farm of spec section 10
  power-budget.ts                  PowerBudget: holds from heater readings, tryClaim, PowerGate
  settings.ts                      new scopes, resolveSetting
  hooks.ts                         filterCandidates, rankCandidates, plateCleared, printEnded, powerFreed, schedulerDecided, roundsChanged, blockChanged, presenceChanged
packages/db/src/
  locations.ts  schedules.ts  print-blocks.ts  power-sources.ts  spools.ts  reservations.ts
packages/api/src/routes/
  locations.ts  schedules.ts  presence.ts  rounds.ts  print-blocks.ts  power-sources.ts  spools.ts  scheduler.ts
packages/web/src/features/
  locations/  schedule/  rounds/  blocks/  power/  scheduler/
packages/ext-telegram/src/presence-commands.ts  rounds.ts
packages/moonraker-sim/src/  (heater commands, print start, upload, spoolman proxy)
tools/scheduler-sim/
```

## Phases

| Phase | Ships | Needs |
|---|---|---|
| 0 Locations and levels | locations, places in locations, zone, the next visit and "on my way" per location, settings levels location/place/order with the resolver | nothing |
| 1 Settings | the scheduler settings, temperature limits per printer, the Scheduler tab with the swap timeline | 0 |
| 2 Presence | the model skeleton, wall time, schedules, staffed hours, exceptions, announced changes, API, bot commands, screens | 0 |
| 3 Rounds | rounds per location, the round forecast, reminders to people on shift, round announcements in the bot | 2 (all), 5.1 (the fixture) |
| 4 Print blocks | blocks with policy, the runtime block schedule, announcements with recipients, banner and warnings, the next visit under blocks | 0, 1, 2.0, 2.1, 2.3 |
| 5 Engine | the pure engine on fixtures: candidates, power slots, spools, lookahead, deadline forecast, measurement placement, explanations, the simulation | 2.0, 2.1, 2.3, 3.1, 4.1, 4.2 |
| 6 Power and spools | power sources, holds from heaters, the power gate, the write guard, the Spoolman spool, manual filament, "spool replaced", runout advice | 0, 1, 2.0 |
| 6b Section 17 | print times from history, standing needs, hassle and free time, using up the spool, equal spans, balanced kits; all in the engine | 5, 6.4 |
| 7 Wiring | input builder, reservations, the loop, dispatch jobs, the dispatcher, decisions in the API, UI and bots, real-history simulation | everything above and M2 |

Order of work: 0 → 2.0, 2.1 → (1, 2.2 to 2.6) → 3.1 → 4.1, 4.2 → 5.1 → (3.2 to 3.5, 4.3 to 4.8,
5.2 to 5.4, 6.1 to 6.3) in parallel → 5.5 to 5.10 → 6.4 → 6b → 7. Tasks that edit the same file
(`model.ts`, `hooks.ts`, `settings.ts`, `events.ts`) only add to it, each in its own commit, so the
parallel groups above do not conflict. The bed plan's A4 and A5 have landed; Task 0.5 builds on
their `settings.ts`.

---

## Phase 0: Locations and the settings levels

### Task 0.1: The location entity and its migration

**Files:**
- Create: `packages/core/src/location.ts`, `packages/db/src/locations.ts`,
  `packages/db/src/migrations/00NN-locations.ts`, `packages/db/src/locations.test.ts`
- Modify: `packages/db/src/database.ts`, `packages/db/src/migrations.ts`, `packages/db/src/index.ts`,
  `packages/core/src/index.ts`, `docs/schema.md`

**Interfaces:**
- Produces:
  ```ts
  export interface Location { id: string; name: string; timeZone: string | null; isDefault: boolean; sort: number; lastVisitAt: Date | null }
  export function zoneOf(location: Pick<Location, 'timeZone'>, farmZone: string): string
  export class LocationRepository {
    list(): Promise<Location[]>; get(id): Promise<Location | null>; default(): Promise<Location>;
    create(input: { name: string; timeZone: string | null }): Promise<Location>;
    update(id, changes: Partial<{ name; timeZone; sort }>): Promise<Location>;
    remove(id): Promise<void>;  // LocationRuleError 'has_places' | 'is_default'; deletes its setting_values rows
    saveLastVisitAt(id, at: Date): Promise<void>;
  }
  ```
- Migration: table `locations(id uuid pk, name text, time_zone text null, is_default boolean, sort int, last_visit_at timestamptz null, created_at)`, unique partial index on `is_default where is_default`; inserts one row "Farm" with `is_default = true` and `last_visit_at` copied from `system_state` key `last_visit_at` (a JSON string); adds `places.location_id uuid not null references locations` filled with that row.

**Delegate:** strong. A data-moving migration on a table every screen reads.

- [ ] **Step 1: Write the failing repository tests** with `createTestDatabase()`: `creates the default
  location on migration` (one row, `isDefault` true, name `Farm`, every existing place has its id),
  `copies the farm's last visit` (migrate to the previous migration, set `system_state.last_visit_at`,
  migrate up, read it back), `refuses to delete the default`, `refuses to delete a location with
  places`, `zoneOf falls back to the farm zone`.
- [ ] **Step 2: Run** `pnpm vitest run packages/db/src/locations.test.ts`; expected: missing module.
- [ ] **Step 3: Implement** the migration with `describeTable`, the repository and `location.ts`.
- [ ] **Step 4: Run** the tests, `pnpm docs:schema`, `pnpm check`.
- [ ] **Step 5: Commit** `feat(db): add locations with one default location`.

### Task 0.2: Printers know their location; the last visit is per location

**Files:**
- Modify: `packages/core/src/hooks.ts` (`PrinterView.location`), `packages/core/src/farm.ts`
  (`StoredPrinter.location`, `lastVisitAt(locationId?)`, `#recordVisit(locationIds)`),
  `packages/db/src/printers.ts` (join `places.location_id`, fall back to the default location),
  `packages/db/src/places.ts` (`locationId`, `PlaceRuleError 'unknown_location'`),
  `packages/api/src/store.ts`, `packages/api/src/schemas.ts`, `packages/sdk` (regenerated)
- Test: `farm.test.ts`, `printers.test.ts`, `places.test.ts`

**Interfaces:**
- Produces: `PrinterView.location: { id: string; name: string }`; `FarmRuntime.lastVisitAt(locationId?: string): Date | null` (without an argument the latest over all locations, until Task 0.6 splits the visit); `FarmStore.saveLastVisitAt(locationId: string, at: Date)`.

**Delegate:** sonnet. Plumbing through four packages with existing tests to extend.

- [ ] **Step 1: Write the failing tests:** `a printer without a place is in the default location`,
  `a printer in a place is in the place's location`, `clearing a plate records the visit on the
  printer's location only`, `a bulk clear across two locations records a visit on each` (M14).
- [ ] **Step 2: Run them**; expected failures on missing fields.
- [ ] **Step 3: Implement**, keeping `system_state.last_visit_at` written too until Task 0.6 removes it.
- [ ] **Step 4: Run** `pnpm api:generate` and `pnpm check`.
- [ ] **Step 5: Commit** `feat: printers belong to a location, visits are recorded per location`.

### Task 0.3: Locations in the API

**Files:**
- Create: `packages/api/src/routes/locations.ts`, tests
- Modify: `packages/api/src/app.ts`, `packages/api/src/routes/places.ts` (`locationId` on create and update), `packages/api/src/permissions.ts` (`locations.manage`, with labels), `packages/core/src/builtin-roles.ts` (admin holds it), `docs/api/permissions.md`

**Interfaces:**
- `GET /api/locations` (`printers.view`), `POST`, `PUT /:id`, `DELETE /:id` (`locations.manage`); 409
  `location_has_places`, 409 `location_is_default`; `timeZone` validated like the `timeZone` setting. A
  changed location calls `farm.refreshAll()`.

**Delegate:** sonnet. Routes in the shape of the hold routes, with the tests written below.

- [ ] **Step 1: Write the failing route tests** with `test-app.ts`: list shows the default, create with
  `Europe/Paris`, refuse `+02:00`, delete the default gives 409, `settings.manage` alone is refused,
  moving a place changes its printers' `location` on the event stream.
- [ ] **Step 2: Run**; expected 404s.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** `pnpm api:generate` and `pnpm check`.
- [ ] **Step 5: Commit** `feat(api): manage locations`.

### Task 0.4: Locations in the web app

**Files:**
- Create: `packages/web/src/features/locations/LocationsPanel.tsx`, `LocationDialog.tsx`, tests
- Modify: `settingsTabs.ts` (tab "Locations"), `PlaceDialog.tsx` (location select), `Places.tsx`
  (places fold under their location heading when there is more than one), i18n catalogs

**Delegate:** sonnet. Ordinary UI on existing components, mockup first.

- [ ] **Step 1: Mockup** the Locations tab and the place dialog's location field (better-design
  principles first); the owner reviews before Step 2. The tab shows the zone in use and warns while
  the farm's zone is still the default `UTC` (M10).
- [ ] **Step 2: Write the failing component tests:** `shows the farm's locations with their zones`,
  `the place dialog offers every location and defaults to the default one`, `places fold under a
  location heading only with two or more locations`, `a UTC farm zone shows the warning`.
- [ ] **Step 3: Implement**; `pnpm i18n:extract` and translate.
- [ ] **Step 4: Run** `pnpm check`; design review.
- [ ] **Step 5: Commit** `feat(web): locations tab and the place's location`.

### Task 0.5: Settings levels `location`, `place` and `order`, and the resolver

**Files:**
- Modify: `packages/core/src/settings.ts` (`SettingScope` gains `location`, `place`, `order`;
  `resolveSetting`), `packages/db/src/migrations/00NN-setting-levels.ts` (the `level` check grows),
  `packages/db/src/settings.ts` (`OverrideLevel` grows; `valuesFor(context)`),
  `packages/db/src/places.ts` and `locations.ts` (delete their rows in the same transaction, M4),
  `packages/api/src/routes/setting-overrides.ts` (`/api/settings/location/:id` with
  `locations.manage`, `/api/settings/place/:id` with `printers.manage`),
  `packages/web/src/features/settings/SettingLevels.tsx` (icons for location and place)
- Test: `settings.test.ts` in core and db

**Interfaces:**
- Produces:
  ```ts
  export type SettingScope = 'farm' | 'location' | 'place' | 'printer' | 'model' | 'profile' | 'order' | 'user';
  export interface SettingContext { location?: string; place?: string; printer?: string; model?: string; profile?: string; order?: string; user?: string }
  export type SettingValues = Partial<Record<SettingScope, Record<string, Partial<Settings>>>>;  // by scope, then target id
  export function resolveSetting<T>(definition: { scopes: readonly SettingScope[]; default: T }, values: SettingValues, context: SettingContext): { value: T; from: SettingScope }
  ```
  The chain is the definition's `scopes` from the most specific to `farm`; a scope the context cannot
  reach is skipped. `resolvePrinterSettings` and `effectiveSettings` stay as wrappers over it, so the
  bed level code keeps working.

**Delegate:** strong. The resolver is read by every later task and by two other plans.

- [ ] **Step 1: Write the failing tests** with ad-hoc definitions passed to `resolveSetting`: `the
  equipment chain walks printer, place, location, farm` (a value 60 on the place and 30 on the
  location gives 60, `from: 'place'`), `a scope the context cannot reach is skipped`, `the catalog chain
  ignores place and location`, `readSettings drops a key that may not be stored at the level`,
  `deleting a place deletes its setting rows`.
- [ ] **Step 2: Run**; expected type errors on the new scopes.
- [ ] **Step 3: Implement** core, migration, repository and routes; `SettingLevels` draws `location`
  with the Carbon `Location` icon and `place` with `Table`.
- [ ] **Step 4: Run** `pnpm docs:schema`, `pnpm api:generate`, `pnpm check`.
- [ ] **Step 5: Commit** `feat: settings resolve along a definition's chain, with location, place and order levels`.

### Task 0.6: The next visit and "on my way" per location

**Files:**
- Modify: `packages/core/src/visit.ts` (`nextVisits` takes one location's views and its `lastVisitAt`;
  no logic change inside), `packages/core/src/farm.ts` (`onMyWay(locationId)`, `goOnMyWay` with a
  `locationId`, `lastMissedAt(locationId)`; a visit recorded on a location ends only that location's
  "on my way"), `packages/core/src/on-my-way.ts` (`OnMyWay.locationId`),
  `packages/db/src/migrations/00NN-on-my-way-location.ts` (`on_my_way.location_id`, filled with the
  default location; the "one open" index becomes one per location), `packages/db/src/on-my-way.ts`,
  `packages/api/src/routes/visit.ts` (`GET /api/visit` returns `{ locations: [{ location: { id, name }, plan }] }`;
  `POST /api/visit/on-my-way` takes `locationId`, required when the farm has more than one;
  `/api/channel-links/visit-reminders` plans per location and carries `location`),
  `packages/api/src/events.ts` (`visit` and `on_my_way` messages carry `locationId`), `docs/api/events.md`,
  `packages/ext-telegram/src/reminders.ts` and `messages.ts` (the reminder names the location when
  the farm has more than one; the "I'm going" button carries the location),
  `packages/web/src/features/farm/NextVisit.tsx` (one block per location), `docs/schema.md`
- Test: `visit.test.ts`, `farm.test.ts`, `on-my-way.test.ts`, the API visit tests, `reminders.test.ts`, `NextVisit` tests

**Delegate:** strong. It changes the visit API contract that the web app and the bot both read, and a migration moves the open "on my way".

- [ ] **Step 1: Write the failing tests:** `two locations get two plans, each from its own printers and
  last visit` (Luna at the farm waiting, Smokey at home printing until 23:00: the farm's plan says
  now, home's says 23:00), `a visit at the farm does not end an "on my way" at home`, `one person on
  the way per location, two across locations`, `the reminder for a home printer names the location`,
  `with one location the body has one entry and the bot says no location name`, `the migration puts an
  open "on my way" on the default location`.
- [ ] **Step 2: Run**; expected failures on the missing `locationId`.
- [ ] **Step 3: Implement**, keeping `nextVisits` itself untouched; drop the farm-wide
  `system_state.last_visit_at` write.
- [ ] **Step 4: Run** `pnpm docs:schema`, `pnpm api:generate`, `pnpm i18n:extract`, `pnpm check`.
- [ ] **Step 5: Commit** `feat: the next visit and "on my way" per location`.

---

## Phase 1: Scheduler settings

### Task 1.1: The setting definitions

**Files:**
- Modify: `packages/core/src/settings.ts`, `settings.test.ts`, `packages/api/src/routes/settings.ts`, `packages/web/src/features/settings/texts.ts`

**Interfaces:**
- Produces, in `SETTINGS`: `swapThresholdMin` (0 to 1440, 120, equipment: farm, location, place,
  printer), `swapStrategy` (`step_by_step | cheapest_saving | priority_only`, equipment),
  `reservationMinSavingMin` (0 to 240, 15, equipment), `runoutPolicy` (`product_first |
  spool_timing_first`, farm), `blockMarginPct` (0 to 50, 5, farm), `blockMarginMin` (0 to 120, 10,
  farm), `blockedPrintsCall` (on/off, off, farm), `deadlineWarningLeadH` (1 to 168, 24, farm and
  order), `deadlineMarginPct` (0 to 80, 20, farm and order), `preheatMin` (1 to 60, 10, farm,
  profile, printer), `startMeshMin` (0 to 30, 3, farm, profile, printer), `dropInMin` (5 to 240, 20,
  farm), `spoolChangeMinS` (0 to 1800, 120, farm and user), `spoolChangeMaxS` (0 to 3600, 300, farm
  and user; the pair is checked like `clearMinS`/`clearMaxS`), `fullSpoolG` (100 to 10000, 1000,
  farm), `runoutIdleMaxMin` (0 to 1440, 120, farm). Types `SwapStrategy`, `RunoutPolicy` exported.
  The descriptions of `preheatMin` and `startMeshMin` say: a conservative value the printer is
  guaranteed to stay within, never less.

**Delegate:** haiku. Definitions with the tests below; the texts are given here and in spec 12.1. The Ukrainian texts are checked by a reviewer against the project's terms (M15).

- [ ] **Step 1: Write the failing tests:** `every scheduler setting has a description in both
  languages`, `swapStrategy accepts priority_only`, `deadlineMarginPct may be set on an order and not on
  a printer`, `preheatMin may be set on a profile and not on a model`, `spoolChangeMinS above
  spoolChangeMaxS is refused`.
- [ ] **Step 2: Run**; expected failures on missing keys.
- [ ] **Step 3: Add** the definitions and the texts.
- [ ] **Step 4: Run** `pnpm check`.
- [ ] **Step 5: Commit** `feat(core): the scheduler's settings`.

### Task 1.2: The Scheduler tab with the swap timeline

**Files:**
- Create: `packages/web/src/features/settings/SchedulerSettings.tsx`, `SwapTimeline.tsx`, tests
- Modify: `settingsTabs.ts`, `FarmSettingsView.tsx`, the printer and profile settings pages (equipment and catalog fields in "Own settings"), the account page's Visits tab (`spoolChange*`), i18n

**Delegate:** sonnet. The timeline draws spec 6.5 (handles 8 h, mice 6 h, post base 5 h, a 2-hour threshold) as an SVG that follows the chosen strategy; mockup first.

- [ ] **Step 1: Mockup** the tab and the timeline (three strategies, the margin field as one control, the levels row), owner review.
- [ ] **Step 2: Write the failing tests:** `step by step highlights the mice`, `cheapest saving highlights the post base`, `priority only highlights the handles and hides the threshold`, `the margin field saves both settings`.
- [ ] **Step 3: Implement**; `pnpm i18n:extract`.
- [ ] **Step 4: Run** `pnpm check`; design review.
- [ ] **Step 5: Commit** `feat(web): scheduler settings with the swap timeline`.

### Task 1.3: Temperature limits per model, profile and printer

**Files:**
- Modify: `packages/core/src/settings.ts` (`hostTemperatureLimitC`, `mcuTemperatureLimitC` move to the catalog scopes), `packages/core/src/farm.ts` (`#limits` resolved per printer from `#settings(entry)`), `packages/api/src/app.ts` (`followFarmSettings`), the model, profile and printer settings pages, tests

**Delegate:** sonnet. A scope change on two settings and one resolver call per printer.

- [ ] Steps: failing tests (`a printer's own MCU limit wins over the farm's`, `a warning uses the printer's limit`); implement; `pnpm api:generate`, `pnpm check`; commit `feat: temperature limits per model, profile and printer`.

---

## Phase 2: Presence

### Task 2.0: The scheduler's model skeleton

**Files:**
- Create: `packages/core/src/scheduler/model.ts`, `packages/core/src/scheduler/index.ts`; export from `packages/core/src/index.ts`

**Interfaces:**
- Produces every type of "What M3 needs from M2" and the shared types below, with doc comments that
  cite the spec. Later tasks add fields and never rename.
  ```ts
  export interface WeeklyStretch { day: 1 | 2 | 3 | 4 | 5 | 6 | 7; from: string; to: string }  // ISO weekday, "HH:MM" local; to <= from runs past midnight
  export interface Presence { locationId: string; userId: string | null; from: Date; to: Date }
  export type PresenceChange = /* as in Task 2.3 */;
  export interface RoundValues { intervalS: number; toleranceS: number; clearMaxS: number; spoolChangeMaxS: number }
  export interface Round { locationId: string; at: Date; latestAt: Date; userIds: string[] }
  export interface PrintBlockPolicy { overrunMin: number; preheatBeforeEndMin: number; autoStartAfter: boolean; measurementsAllowed: boolean }
  export type BlockScope = { kind: 'farm' } | { kind: 'location'; id: string } | { kind: 'place'; id: string } | { kind: 'printer'; id: string };
  export type BlockTiming = { kind: 'once'; from: Date | null; until: Date | null } | { kind: 'weekly'; stretches: WeeklyStretch[] };
  export interface PrintBlock { id: string; scope: BlockScope; note: string; timing: BlockTiming; policy: PrintBlockPolicy; announce: Announcement; setById: string | null; setBy: string; createdAt: Date; liftedAt: Date | null; liftedBy: string | null }
  export interface BlockedStretch { from: Date; to: Date | null; blockIds: string[]; notes: string[]; policy: PrintBlockPolicy }
  export interface Announcement { recipients: 'nobody' | 'on_shift' | 'location' | 'admins' | { userIds: string[] }; groupChats: boolean }
  export interface PowerSource { id: string; locationId: string; name: string; capacity: number }
  export interface PowerHold { sourceId: string; cost: number; from: Date; to: Date }
  export interface Spool { id: string | null; material: string; colour: string; remainingG: number | null; initialG: number | null; source: 'spoolman' | 'manual' }
  export interface MeasurementNeed { due: boolean; forced: boolean; expectedS: number; heatUpS: number }
  export type SchedulerPrinterState =
    | { kind: 'ready' }
    | { kind: 'busy'; endsAt: Date; plateId: string | null; parts: string[]; paused: boolean }
    | { kind: 'measuring'; endsAt: Date }
    | { kind: 'reserved'; plateId: string; orderId: string; heatAt: Date; printAt: Date; endsAt: Date; awaitsConfirmation: boolean; confirmedAt: Date | null; preheatSentAt: Date | null }
    | { kind: 'unavailable'; reason: 'offline' | 'manual' | 'out_of_service' | 'needs_check' | 'not_cleared' | 'cooling' | 'heating_by_hand' | 'error' };
  export interface SchedulerPrinter { id; name; locationId; placeId: string | null; tags: string[]; profileId: string | null; queueIds: string[]; power: { sourceId: string; cost: number } | null; preheatS: number; startMeshS: number; coolingS: number; spool: Spool | null; state: SchedulerPrinterState; settings: { swapThresholdS: number; swapStrategy: SwapStrategy; reservationMinSavingS: number }; measurement: MeasurementNeed | null }
  export interface SchedulerInput {
    now: Date;
    printers: SchedulerPrinter[]; plates: SchedulerPlate[]; queues: SchedulerQueue[]; orders: SchedulerOrder[];
    powerSources: PowerSource[]; powerHolds: PowerHold[];
    presence: Presence[];  // expanded to the replay horizon (I11), people without printers.operate left out (I13)
    people: Record<string, Partial<RoundValues> & { name: string }>; farmValues: RoundValues;
    lastVisitAt: Record<string, Date | null>; zones: Record<string, string>; farmZone: string;
    blocks: PrintBlock[];
    runoutPolicy: RunoutPolicy; avoidRunoutsOn: Record<string, string[]>;  // local dates by location
    blockMargin: { share: number; minS: number }; fullSpoolG: number; deadlineMarginShare: number;
  }
  export interface DecideOptions { lookahead?: boolean; presenceChange?: PresenceChange; allowed?: (printerId: string, plateId: string) => boolean; rank?: (printerId: string, options: Option[]) => Option[]; atRisk?: Set<string> }
  export type Decision = StartDecision | WaitDecision | MeasureDecision;
  export interface StartDecision { printerId; kind: 'start'; chosen: Option; rule: Rule; passedOver: PassedOver[]; powerWaitS; thresholdS; minReplaceSavingS; awaitsConfirmation; frozen: boolean; replaces; presenceChange; cancelsPreheat; stretch: BlockedStretch | null; skipped: SkippedPlate[]; measurementFirst: { at: Date; endsAt: Date } | null; measurementSkipped: 'would_add_idle' | 'deadline_at_risk' | 'block' | 'waiting_for_power' | null }
  export type WaitReason = 'no_queue' | 'no_filament' | 'no_matching_plate' | 'no_demand' | 'over_power_capacity' | 'print_block' | 'guard_vetoed' | 'cancelled_by_person' | 'better_plate_available';
  export interface WaitDecision { printerId; kind: 'wait'; reason: WaitReason; stretch?: BlockedStretch; cancelsPreheat?: boolean; skipped?: SkippedPlate[]; text?: string }
  export interface MeasureDecision { printerId; kind: 'measure'; at: Date; endsAt: Date; reason: 'nothing_to_print' | 'forced' }
  ```
  `Option`, `FollowUp`, `PassedOver`, `Rule` and `SkippedPlate` as in the prototype's `model.ts`
  with `Date` instants; `Rule` gains `'measurement_first'` and `'frozen'`.

**Delegate:** strong. The contract the bed plan, M2 and every engine test build on; a wrong field here is copied everywhere.

- [ ] **Step 1: Write a test** that imports every exported type and builds one value of each (a type-level test with `satisfies`).
- [ ] **Step 2: Run**; expected missing module.
- [ ] **Step 3: Write** the file with the doc comments.
- [ ] **Step 4: Run** `pnpm check`.
- [ ] **Step 5: Commit** `feat(core): the scheduler's model`.

### Task 2.1: Wall time in a zone

**Files:** Create `packages/core/src/scheduler/time.ts`, `time.test.ts`.

**Interfaces:**
- `localToInstant(date: string /* YYYY-MM-DD */, hhmm: string, zone: string): Date` (H14 rules),
  `localDate(at: Date, zone: string): string`,
  `expandWeekly(stretches: WeeklyStretch[], zone: string, from: Date, to: Date): Array<{ from: Date; to: Date }>` (sorted, merged).

**Delegate:** strong. DST is where this kind of code goes wrong quietly.

- [ ] **Step 1: Write the failing tests** (zone `Europe/Paris`): `a stretch past midnight ends the next
  day`, `the night the clocks go back is ten hours` (last Sunday of October 2026, 22:00 to 07:00),
  `the night the clocks go forward is eight hours` (last Sunday of March 2027), `a start at 02:30 on
  the spring changeover moves to 03:00` (M1), `02:30 on 25 October 2026 resolves to its first
  occurrence`, `touching stretches merge`, `the week boundary wraps` (Sunday 22:00 to Monday 07:00).
- [ ] **Step 2: Run**; expected missing module.
- [ ] **Step 3: Port** `expandWeekly` and `localToInstant` from the prototype's `blocks.ts` with the H14 rules.
- [ ] **Step 4: Run** the tests and `pnpm check`.
- [ ] **Step 5: Commit** `feat(core): weekly stretches in a location's time zone`.

### Task 2.2: Schedules in the database

**Files:**
- Create: `packages/db/src/schedules.ts`, tests, `migrations/00NN-schedules.ts`
- Modify: `database.ts`, `migrations.ts`, `index.ts`, `docs/schema.md`

**Interfaces:**
- Tables: `person_schedules(user_id, location_id, weekly jsonb, updated_at; pk user_id, location_id)`,
  `location_hours(location_id pk, weekly jsonb, updated_at)`,
  `schedule_exceptions(id, location_id, user_id null, date date, kind 'off' | 'present', from_hhmm null, to_hhmm null, avoid_runouts boolean default false, created_at; unique (location_id, user_id, date) NULLS NOT DISTINCT (M3))`
  (`user_id` null means the location's hours; `avoid_runouts` is read only on location rows),
  `presence_changes(id, user_id null, location_id, kind, at null, from_at null, to_at null, said_at, said_by_id null, said_by_name)` (`user_id` null means the location's hours, for "nobody tomorrow").
  Foreign keys on `users` and `locations` cascade on delete.
- `ScheduleRepository`: `personSchedule`, `setPersonSchedule`, `locationHours`, `setLocationHours`,
  `exceptions(locationId, from, to)`, `setException`, `removeException`, `changes(locationId, since)`,
  `addChange`, `pruneChanges(before: Date)`, `peopleAt(locationId, since: Date): Promise<string[]>` (H27).

**Delegate:** sonnet. Four tables and a repository in the shape of `holds.ts`.

- [ ] **Step 1: Write the failing tests:** round trip of each table, `deleting a user deletes their
  schedule, exceptions and changes`, `two location rows for one date are refused`, `peopleAt lists
  anyone with a schedule, an exception or a change since the date given`.
- [ ] Steps 2 to 5 as usual; `pnpm docs:schema`; commit `feat(db): schedules, staffed hours, exceptions and announced changes`.

### Task 2.3: Presence from schedules

**Files:** Create `packages/core/src/scheduler/presence.ts`, `presence.test.ts`; extend `model.ts`.

**Interfaces:**
- ```ts
  export type PresenceChange =
    | { kind: 'stay_until'; userId: string; locationId: string; until: Date }
    | { kind: 'leave_at'; userId: string; locationId: string; at: Date }
    | { kind: 'not_coming'; userId: string | null; locationId: string; from: Date; to: Date }  // null: the location's hours
    | { kind: 'coming'; userId: string; locationId: string; from: Date; to: Date };
  export interface ScheduleInput {
    locationId: string; zone: string;
    hours: WeeklyStretch[];
    people: Array<{ userId: string; weekly: WeeklyStretch[]; mayOperate: boolean }>;  // I13: only mayOperate people make presence
    exceptions: Array<{ userId: string | null; date: string; kind: 'off' | 'present'; from?: string; to?: string }>;
    changes: PresenceChange[];  // in the order they were said
    dropInS: number;
  }
  export function presenceFor(input: ScheduleInput, from: Date, to: Date, now: Date): Presence[]
  export function applyPresenceChange(presence: Presence[], change: PresenceChange, now: Date, dropInS: number): Presence[]
  export function onShift(presence: Presence[], userId: string, at: Date, toleranceS: number): boolean
  export function hasPresenceData(input: ScheduleInput): boolean  // H5
  ```

**Delegate:** sonnet. The change rules are the prototype's `presence.ts`; the schedule expansion is mechanical over Task 2.1.

- [ ] **Step 1: Write the failing tests:** the five rows of the spec's 4.2 table; `an off exception
  removes the day`, `a present exception adds a stretch to a day off`, `staffed hours make presence of
  nobody`, `a person's empty schedule inherits nothing`, `a person without printers.operate makes no
  presence`, `not_coming for the hours leaves no presence tomorrow` (I12), `stay_until said while away
  opens a stretch now`, `not_coming splits a stretch in two`, `the horizon is filled from the weekly
  schedule`, `onShift is true within the tolerance after a shift ends`, `two drop-ins use dropInS`.
- [ ] Steps 2 to 5; commit `feat(core): presence from schedules, staffed hours and announced changes`.

### Task 2.4: Presence and schedules in the API

**Files:**
- Create: `packages/api/src/routes/schedules.ts`, `routes/presence.ts`, tests
- Modify: `permissions.ts` (`presence.manage` with labels), `builtin-roles.ts`, `docs/api/permissions.md`, `hooks.ts` (`presenceChanged`), `app.ts`, `events.ts` (message `presence`), `docs/api/events.md`

**Interfaces:**
- `GET/PUT /api/schedules/me/:locationId` (`printers.operate`), `GET/PUT /api/schedules/users/:userId/:locationId` (`presence.manage`),
  `GET/PUT /api/locations/:id/hours` (`locations.manage`), `GET/POST/DELETE /api/schedules/exceptions` (own: `printers.operate`; others and location rows: `presence.manage` or `locations.manage`),
  `POST /api/presence/changes` (own: `printers.operate`; another's or `userId: null`: `presence.manage`), `GET /api/presence?locationId=&from=&to=` (`printers.view`; shows who is in when, kiosks included **[default]**).
  "Nobody tomorrow" writes `not_coming` for every person who works there and for the hours.

**Delegate:** sonnet. Routes over the repository of Task 2.2 and the hook pattern of the hold.

- [ ] **Step 1: Write the failing route tests:** own schedule round trip, `another person's schedule
  needs presence.manage`, `"nobody tomorrow" writes one not_coming per person and one for the hours`,
  `the presence message follows a change`.
- [ ] Steps 2 to 5; `pnpm api:generate`; commit `feat(api): schedules, staffed hours and presence changes`.

### Task 2.5: Presence commands in the Telegram bot

**Files:** Create `packages/ext-telegram/src/presence-commands.ts`, tests; modify `bot.ts`, `messages.ts`, `CONTRIBUTING.md`.

**Interfaces:**
- Private chats only: `/leaving`, `/leaving 18:00`, `/staying 23:00`, `/skip tomorrow`, `/skip
  tomorrow morning` (00:00 to 12:00), `/skip tomorrow afternoon` (12:00 to 24:00), `/coming tomorrow
  10:00-20:00`, `/dropby 20:00 22:00`, `/dropby 20:00-20:45`. Times are read in the location's zone
  (M2); the answer echoes them in the person's zone too when the zones differ. With several locations
  the location name is the last word; with one it is implied.

**Delegate:** sonnet. A fixed grammar over one API call; the fake Telegram covers it.

- [ ] Steps: failing tests (one per command, `a group chat is refused`, `an unknown location name is refused with the list`, `a time is read in the location's zone`); implement; commit `feat(ext-telegram): announce presence changes from the bot`.

### Task 2.6: Schedule screens

**Files:**
- Create: `packages/web/src/features/schedule/WeeklyEditor.tsx`, `ExceptionsList.tsx`, `MySchedulePanel.tsx`, `PeopleSchedulesPage.tsx`, `QuickChange.tsx`, tests
- Modify: account page tabs (tab "Schedule"), `LocationsPanel.tsx` (staffed hours), `NextVisit.tsx` (quick change buttons), router, i18n

**Delegate:** sonnet. Mockups first; the weekly editor is the one new component.

- [ ] **Step 1: Mockup** the weekly editor, the exceptions list with the "avoid runouts" flag on
  location rows, the quick-change buttons ("Leaving now", "Staying until…", "Not coming tomorrow",
  "Dropping by for…" that asks how long) and the admin page; the editor shows the location's zone and
  warns while the farm zone is `UTC` (M10); owner review.
- [ ] **Step 2: Write the failing tests:** `adds a stretch past midnight`, `saves my schedule for the chosen location`, `quick change posts stay_until with the typed time`, `the admin page needs presence.manage`.
- [ ] Steps 3 to 5; commit `feat(web): schedules, staffed hours and quick presence changes`.

---

## Phase 3: Rounds and the round forecast

*Amended on 5 November 2026.* Built as written, then replaced by `docs/superpowers/plans/done/2026-11-05-planned-visits.md`: rounds became planned visits (ADR 0017).

### Task 3.1: Rounds from presence

**Files:** Create `packages/core/src/scheduler/rounds.ts`, `rounds.test.ts`.

**Interfaces:**
- ```ts
  export interface RoundsInput { presence: Presence[]; farmValues: RoundValues; people: Record<string, Partial<RoundValues>>; finishes: Date[]; lastVisitAt: Date | null; now: Date; horizonS?: number }
  export function roundsFor(input: RoundsInput): Round[]
  export function valuesInForce(input: Pick<RoundsInput, 'presence' | 'farmValues' | 'people'>, at: Date): RoundValues
  export function roundIndexFor(endsAt: Date, rounds: Round[]): number
  export function clearAt(endsAt: Date, rounds: Round[]): Date | null
  export type WalkAction = { printerId: string; kind: 'clear' | 'spool_change'; readyAt: Date }
  export function walk(round: Round, actions: WalkAction[], values: RoundValues): Array<WalkAction & { doneAt: Date }>  // H13: longest times, in readiness order
  ```

**Delegate:** strong. The grouping rules of spec 4.3 to 4.8 have many edges; the prototype's tests come along.

- [ ] **Step 1: Port the prototype's `rounds.test.ts`** and add: `the three-people example of spec 4.8`,
  `the first round of a stretch under way is not before the last visit plus the interval, when the
  last visit is in the stretch` (H24), `a separate drop-in after a shift has its round at its start`
  (I9), `the first round never passes the stretch's end`, `a stretch of nobody uses the farm values`,
  `a stretch shorter than the interval is one round`, `the walk puts a spool change after a clear
  with its own time` (two clears and two spool changes, 90 s and 300 s: 08:01:30, 08:06:30, 08:08:00, 08:13:00).
- [ ] Steps 2 to 5; commit `feat(core): rounds from presence`.

### Task 3.2: The round forecast

**Files:** Create `packages/core/src/scheduler/forecast.ts` (the `roundForecast` half), tests.

**Interfaces:**
- ```ts
  export interface ForecastPrinter { printerId: string; readyAt: Date; action: 'clear' | 'spool_change'; doneAt: Date; likelyNext: { plateId: string; orderId: string; endsAt: Date } | null }
  export interface ForecastRound extends Round { printers: ForecastPrinter[] }
  export interface RoundForecast { locations: Array<{ locationId: string; rounds: ForecastRound[] }>; advice: Record<string, RunoutAdvice>; computedAt: Date }
  export function roundForecast(input: SchedulerInput, decisions: Decision[]): RoundForecast
  ```
  The tests write their decisions by hand; `likelyNext` is filled by the loop in Task 7.3.

**Delegate:** sonnet.

- [ ] **Step 1: Write the failing tests** on the fixture of Task 5.1: `groups the worked example's
  finishes into 20:00, 22:00 and 08:00` (spec 10.6, decisions written by hand), `a cooling plate is
  ready at the end of cooling`, `a paused printer is a spool change in the walk`, `a busy printer
  without an estimate is left out`, `two locations give two lists`.
- [ ] Steps 2 to 5; commit `feat(core): the round forecast`.

### Task 3.3: Rounds in the API and on the overview

**Files:**
- Create: `packages/api/src/routes/rounds.ts`, tests, `packages/api/src/scheduler-input.ts` (the first
  input builder: printers from `farm.views()`, presence from `ScheduleRepository` with `pruneChanges`
  on the way, values from `SettingsService`; it caches its database inputs and rebuilds on a state, an
  end time moved by more than a minute, or a presence or settings change, M11),
  `packages/web/src/features/rounds/NextRound.tsx`, tests
- Modify: `events.ts` (message `rounds`, coalesced to one per 500 ms), `docs/api/events.md`, `FarmOverview.tsx`, i18n

**Delegate:** sonnet. Mockup of the "Next round" block first (beside "Next visit", the printers in walk order with the people on shift).

- [ ] Steps: mockup, owner review; failing tests (route returns two locations' rounds, `the rounds message follows a presence change`, `telemetry alone does not rebuild the inputs`, the component shows `Round at 22:00: Luna, Mittens, Socks, Tiger` with the people); implement; `pnpm api:generate`, `pnpm i18n:extract`, `pnpm check`; commit `feat: the round forecast on the overview`.

### Task 3.4: Reminders to the people on shift

**Files:** Modify `packages/api/src/routes/visit.ts` (`/api/channel-links/visit-reminders`: per location from Task 0.6; private chats only for people `onShift`; group chats always; H5: no presence data at the location → group chats only), API visit tests, `CONTRIBUTING.md`.

**Delegate:** sonnet. A filter over an existing route, with the five cases below.

- [ ] **Step 1: Write the failing tests:** `a person off shift gets no reminder`, `a person whose shift
  ended within the tolerance still gets it`, `the group chats get one`, `a location without presence
  data reminds the group chats only`, `during a clearing hold nobody`.
- [ ] Steps 2 to 5; commit `feat(api): visit reminders go to the people on shift`.

### Task 3.5: Round announcements in the bot

*Amended:* the announcer follows the `visits` message and announces planned visits.

**Files:** Create `packages/ext-telegram/src/rounds.ts`, tests; modify `main.ts`, `messages.ts`, `events-client.ts` (listens to `rounds`).

**Interfaces:** One message per upcoming round per location, "Round at 14:30 at Farm: Luna, Mittens (5 printers), change the spool on Tiger", to the people on shift and the group chats, edited in place when the round's time or printers change (spec 4.3.12), grouped under the notification window (spec 4.8.5), carrying the runout advice lines of Task 6.4 once they exist.

**Delegate:** sonnet. The reminder code is the pattern; this is a second message kind over the `rounds` event.

- [ ] Steps: failing tests with the fake Telegram (`a round is announced once`, `a drifted round edits the message`, `a round of nobody goes to the group chats only`); implement; commit `feat(ext-telegram): announce upcoming rounds`.

---

## Phase 4: Print blocks

### Task 4.1: Blocks in the database

**Files:**
- Create: `packages/db/src/print-blocks.ts`, tests, `migrations/00NN-print-blocks.ts`
- Modify: `database.ts`, `migrations.ts`, `index.ts`, `permissions.ts` (`blocks.manage` with labels), `builtin-roles.ts`, `docs/api/permissions.md`, `docs/schema.md`

**Interfaces:**
- Table `print_blocks` with the columns of `PrintBlock` (`scope_kind`, `scope_id uuid null`, `weekly
  jsonb null`, `announce jsonb`), `lifted_at` null while in force or scheduled. `listOpen(now)` leaves
  out one-off blocks whose `until` has passed (M6). Deleting a place or a printer that an open block
  names is refused (`has_blocks`). `PrintBlockRepository`: `listOpen`, `get`, `create`, `update`,
  `lift(id, by, at)`, `history(limit)`.

**Delegate:** sonnet. A repository and a migration like the holds, plus one rule on deletion.

- [ ] Steps: failing tests (round trip of a once and a weekly block, `lift keeps the row`, `a one-off block past its end is not open`, `a place with an open block cannot be deleted`); implement; `pnpm docs:schema`; commit `feat(db): print blocks`.

### Task 4.2: Blocked stretches

**Files:** Create `packages/core/src/scheduler/blocks.ts`, `blocks.test.ts`.

**Interfaces:**
- ```ts
  export interface PrinterChain { printerId: string; placeId: string | null; locationId: string }
  export function blocksOn(chain: PrinterChain, blocks: PrintBlock[]): PrintBlock[]
  export function blockedStretches(chain: PrinterChain, blocks: PrintBlock[], zones: { location: string; farm: string }, from: Date, to: Date): BlockedStretch[]  // merged, strictest per field; farm blocks in the farm zone (H15)
  export function stretchAt(stretches, at): BlockedStretch | null
  export function nextStretch(stretches, at): BlockedStretch | null
  export function firstFree(stretches, at): Date | null
  export function blockedMs(stretches, from, to): number
  export function blockAllowsMeasurement(stretches, at): boolean
  export function preheatAllowedAt(stretches, at): boolean
  export function boundaries(stretches, from, to): Date[]  // every start, end and "pre-heat allowed from" instant, for the loop's timers (C2)
  ```

**Delegate:** strong. The merge and the DST cases carry Review Focus 1.

- [ ] **Step 1: Port the prototype's `blocks.test.ts`** and add `the spec's 5.16 overlap`,
  `measurementsAllowed merges as "every window allows"`, `a weekly block on a location expands in that
  location's zone`, `a farm block expands in the farm zone for every location`, `boundaries lists the
  pre-heat opening of a window that starts prints by itself`.
- [ ] Steps 2 to 5; commit `feat(core): print blocks merge into blocked stretches`.

### Task 4.3: Notifications with recipients

**Files:**
- Create: `migrations/00NN-notification-recipients.ts`
- Modify: `hooks.ts` (`FarmNotification.recipientIds: string[] | null`, `toGroupChats: boolean`, kinds `print_block_set | print_block_changed | print_block_lifted | deadline_at_risk`), `packages/db/src/notifications.ts` (`listFor(userId)`, `countUnread(userId)` filter), `packages/api/src/routes/notifications.ts`, `packages/api/src/events.ts` (the `notification` message only to recipients and extension tokens, I14), `packages/ext-telegram/src/notifier.ts` (recipients' private chats; the group chats on the flag), `packages/web/src/features/notifications/kinds.tsx`, `docs/api/events.md`
- Test: `notifications.test.ts` in db and api, `events.test.ts`, `notifier.test.ts`

**Interfaces:**
- `recipientsOf(announcement: Announcement, context: { onShift: string[]; atLocation: string[]; admins: string[] }): string[] | null`; `'nobody'` with `groupChats: false` stores no notification.

**Delegate:** strong. Touches delivery to every channel; a wrong default would spam or silence people.

- [ ] **Step 1: Write the failing tests:** `old notifications have null recipients and reach everyone`,
  `a notification for two people is listed and counted for them only`, `it is not streamed to a third
  browser`, `an extension token is streamed everything`, `the Telegram notifier sends to the
  recipients' private chats and to the group chats when asked`, `'nobody' and no group chats stores nothing`.
- [ ] Steps 2 to 5; `pnpm docs:schema`, `pnpm api:generate`; commit `feat: notifications can name their recipients`.

### Task 4.4: Blocks in the API, with announcements and warnings

**Files:**
- Create: `packages/api/src/routes/print-blocks.ts`, tests, `packages/core/src/scheduler/block-warnings.ts` (`printsPastOverrun(views, stretchesByPrinter, now)`), tests
- Modify: `hooks.ts` (`blockChanged`), `events.ts` (messages `blocks`, `block_warnings`), `app.ts`, `docs/api/events.md`

**Interfaces:**
- `GET /api/print-blocks` (`printers.view`; open blocks and the merged stretches per printer for the
  next 8 days), `POST`, `PUT /:id`, `DELETE /:id` (lift), all `blocks.manage`; each write takes
  `announce`. `POST` answers with `warnings`: the running prints, whatever the mode (H21), that will
  not end before the window's start plus its overrun. The event `block_warnings` carries the same
  list whenever an ETA moves past that point.

**Delegate:** sonnet. Routes over Tasks 4.1 to 4.3; the warning function is a comparison of two dates per printer.

- [ ] **Step 1: Write the failing tests:** create a weekly block and read the stretches for Tiger, `a
  block on a place covers its printers only`, `the creation answer names a running print that ends
  after the overrun` (spec 5.15: a cut 14:00 to 16:00 with 30 min of overrun, a print ending 14:31),
  `a manual printer's print is named too`, `lifting announces to the chosen recipients`, `a weekly
  block needs blocks.manage, not settings.manage`.
- [ ] Steps 2 to 5; `pnpm api:generate`; commit `feat(api): print blocks with announcements and overrun warnings`.

### Task 4.5: The next visit under blocks

**Files:** Modify `packages/core/src/visit.ts` (`VisitOptions.blocks?: Record<printerId, { until: Date | null }>`, `VisitOptions.blockedPrintsCall?: boolean`, `VisitPlan.blocked: VisitPrinter[]`), tests, `routes/visit.ts`, `NextVisit.tsx`, i18n.

**Delegate:** sonnet. The rule is H6 as the spec's example reads.

- [ ] **Step 1: Write the failing tests:** `Luna finished at 22:30 inside a block to 07:00 is listed as
  blocked and not counted with the setting off`, `with the setting on Luna counts from 22:30`
  (spec 5.12), `a printer waiting for a start confirmation counts like any ready printer`, `after
  the block ends Luna is ordinary`.
- [ ] Steps 2 to 5; commit `feat: the next visit knows about print blocks`.

### Task 4.6: Block screens

**Files:**
- Create: `packages/web/src/features/blocks/BlocksPage.tsx`, `BlockDialog.tsx`, `BlockBanner.tsx`, `OverrunWarning.tsx`, tests
- Modify: router (`/blocks`), `Shell.tsx`, `FarmOverview.tsx`, i18n

**Delegate:** sonnet. Mockups first; the dialog shows the four policy fields with the "0 or no means" texts of spec 5.3, and a farm-wide block says it is in the farm's zone and in force everywhere at once (H15).

- [ ] Steps: mockup, owner review; failing tests (`the dialog needs a note`, `a weekly stretch past midnight shows as such`, `a farm block shows the farm zone`, `the banner names the block and who set it`, `the red warning names the printer and the block`, `the announcement choice defaults to nobody`); implement; `pnpm i18n:extract`; `pnpm check`; design review; commit `feat(web): print blocks`.

### Task 4.7: The hold's announcement choice

**Files:** Modify `packages/core/src/hold.ts` (`ClearingHold.announce`), `farm.ts` (`setHold` and `endHold` take `announce` and use `recipientsOf`; an automatic end uses the stored choice, M6), `migrations/00NN-hold-announce.ts`, `routes/hold.ts`, `HoldDialog.tsx`, tests.

**Delegate:** sonnet. One field through the stack, split from Task 4.4 so the hold's behaviour is reviewed on its own.

- [ ] Steps: failing tests (`the hold's announce reaches only the chosen chats`, `a hold that runs out announces with its stored choice`, `the default is nobody`); implement; `pnpm docs:schema`, `pnpm api:generate`; commit `feat: the clearing hold chooses whom to tell`.

### Task 4.8: The runtime block schedule

**Files:** Create `packages/core/src/scheduler/block-schedule.ts`, tests.

**Interfaces:**
- ```ts
  export class BlockSchedule {
    constructor(deps: { clock: Clock; blocks: () => PrintBlock[]; chains: () => PrinterChain[]; zones: () => { byLocation: Record<string, string>; farm: string }; blockMargin: () => { share: number; minS: number } });
    at(printerId: string, at: Date): { measurementsAllowed: boolean; preheatAllowed: boolean; blocking: Array<{ id: string; note: string; endsAt: Date | null }> };
    measurementFits(printerId: string, from: Date, to: Date): boolean;   // bed level 13.6
    stretches(printerId: string, from: Date, to: Date): BlockedStretch[];
    nextBoundary(after: Date): Date | null;                               // for the loop's timer (C2)
    onChange(listener: (printerId: string | null) => void): () => void;   // set, changed, lifted, begins, ends; null = every printer
    refresh(): void;                                                      // after a repository change
  }
  ```
  The bed plan's `PrintBlocks` interface is this class.

**Delegate:** strong. The loop and the bed runner both cancel work on its word.

- [ ] Steps: failing tests with `FakeClock` (`a window beginning fires onChange for the covered printers`, `nextBoundary names the pre-heat opening`, `measurementFits applies the margin`, `a lifted block fires onChange`); implement; commit `feat(core): the runtime view of print blocks`.

---

## Phase 5: The decision engine

Pure code over fixtures, no database. Each task ports a prototype module, keeps its tests and adds
the cases below. Tasks 5.2 to 5.4 run in parallel after 5.1; 5.5 needs them; 5.6 to 5.10 need 5.5.

### Task 5.1: The worked-example fixture

**Files:** Create `packages/core/src/scheduler/fixtures/worked-example.ts`, tests.

**Interfaces:** `workedExample(now: Date): SchedulerInput`: the eight printers (four large, four small), three plates, two queues, three orders, one inverter of capacity 4, orange PLA, ten-minute pre-heats, the operator's presence of spec 10.2 (20:00 to 20:20, 22:00 to 23:00, from 08:00), interval 90 minutes, tolerance 20, threshold 2 hours, `step_by_step`.

**Delegate:** strong. Every engine test treats it as ground truth; the implementer checks it against spec 10.1 to 10.3 line by line and says so in the commit body.

- [ ] Steps: a test `the worked example matches spec 10.1 to 10.3` asserting every number above; build the fixture; commit `test(core): the scheduler's worked example`.

### Task 5.2: Power slots

**Files:** Create `packages/core/src/scheduler/power.ts`, tests. `peakLoad(holds, sourceId, from, to)`, `earliestSlot(holds, source, cost, from, durationS): Date | null`.

**Delegate:** haiku. A direct port with the prototype's tests.

- [ ] Steps: port the tests; run; port the module with `Date`; run; commit `feat(core): power slots`.

### Task 5.3: Spools and runouts

**Files:** Create `packages/core/src/scheduler/spools.ts`, tests.

**Interfaces:** `runoutAt(printAt, plate, spoolG): Date | null`, `spoolAfter(spool, plate, fullSpoolG): number | null` (H18), `runoutAdvice({ runoutAt, rounds, now, maxIdleS, avoidRunouts }): RunoutAdvice` with `RunoutAdvice = { advice: 'change_now' | 'leave_it' | 'none'; idleS: number; runoutAt: Date | null }`.

**Delegate:** sonnet. Small arithmetic with the spec's numbers as tests; the advice has three outcomes.

- [ ] Steps: failing tests (`a spool below the plate's need runs out at the matching share`, `unknown remaining counts as enough`, `after a swap the spool is the initial weight when known`, `runs out at 23:30 with the person leaving at 23:00 and back at 08:00: change it now`, `runs out at 04:00 with someone at 08:00 and a 5-hour maximum: leave it`, `an avoid-runouts day says change it now`); implement; commit `feat(core): spool runouts and runout advice`.

### Task 5.4: Candidates

**Files:** Create `packages/core/src/scheduler/candidates.ts`, tests.

**Interfaces:** `fits(printer, plate)` (the plate's profile equals the printer's, tags, material and colour), `candidatesFor(printer, input, demand, allowed?)`, `waitReasonFor(printer, input): WaitReason`, `consume`, `surplus`, `Demand`. Task 7.0 replaces the material and colour check with `colourFit` and counts `Demand` per `PartDemand`.

**Delegate:** sonnet. A port of the prototype's candidate functions with one new reason per wait.

- [ ] Steps: failing tests (`a small printer sees two candidates and a large one three`, `no spool means no candidates and the reason no_filament`, `a plate for another profile does not fit`, `a printer without a profile has no candidates` (I21), `the mask of allowed pairs removes a plate`, `consume never goes below zero`); implement; commit `feat(core): scheduling candidates`.

### Task 5.5: `decide`, the port

**Files:** Create `packages/core/src/scheduler/decide.ts`, `decide.test.ts`.

**Interfaces:** `decide(input, options?): Decision[]`; `nextPlate(printer, at, spoolG, demand, context): FollowUp | null` exported for the forecast. Rounds per location from Task 3.1 with `lastVisitAt[locationId]`; blocked stretches from Task 4.2; the prototype's crude deadline check is gone, `options.atRisk` replaces it; `priorityOnly` next to the two walks.

**Delegate:** strong. The selection rule the milestone exists for.

- [ ] **Step 1: Port the prototype's `decide.test.ts`** and add: `the worked example at 20:00 gives the
  table of spec 10.6`, `Ginger's free swap` (10.4), `Luna's idle swap saves 8 h 15 min` (10.5),
  `priority_only leaves the handles everywhere`, `the same input twice gives equal decisions`, `the
  ranking callback reorders within a priority`, `the allowed mask removes a candidate from the lookahead
  too`, `an unavailable printer gets no decision` (one case per reason, measuring included), `blocked
  time is not idle: Tiger's 9 h 20 min costs 20 min` (10.8), `a window without an end reserves nothing`
  (5.5), `the wait for a confirmation counts as idle from the window's end` (5.4).
- [ ] Steps 2 to 5; commit `feat(core): the scheduling decision`.

### Task 5.6: `decide`, cooling, pauses, locations and presence

**Files:** Modify `decide.ts`, `decide.test.ts`.

**Delegate:** strong.

- [ ] **Step 1: Write the failing tests:** `cooling moves the clearing round` (a 20-minute cooling time
  moves a 21:50 end past a 22:00 round with a 10-minute tolerance to 08:00), `a paused printer ends
  after its spool change in the walk` (H13), `two locations keep their own rounds` (Smokey at home
  finishing 23:00 with nobody until 08:00 idles 9 h while Tiger at the farm with someone until 23:00
  idles 0), `the presence table of spec 10.7` (both rows), `startMeshS is added to every plate's duration`.
- [ ] Steps 2 to 5; commit `feat(core): the decision knows cooling, pauses and locations`.

### Task 5.7: Reservations and replanning

**Files:** Modify `decide.ts`, `decide.test.ts`.

**Delegate:** strong. The replanning rules decide what a printer prints after an event; a wrong one thrashes.

- [ ] **Step 1: Write the failing tests:** `a reservation gives its parts back before the step`, `a
  reservation stays below the minimum saving` (spec 3.5: 8 minutes with 15 set), `it switches with the
  setting at 0`, `a presence change switches it whatever the saving`, `a deadline at risk switches it`,
  `a locked reservation is busy and holds its power`, `a block that forbids heating now stops a
  pre-heat whose print was not sent` (spec 5.14: 06:45 stops, 06:50 stays), `a reservation awaiting
  confirmation is not locked and does not pre-heat`, `a confirmed reservation is frozen: a better plate
  gives rule frozen and a better_plate_available hint, the plate stays` (H12).
- [ ] Steps 2 to 5; commit `feat(core): reservations replan within the minimum saving and freeze on confirmation`.

### Task 5.8: Measurement placement

**Files:** Create `packages/core/src/scheduler/measurement.ts`, tests; modify `decide.ts`.

**Interfaces:** `placeMeasurement({ option, need, stretches, rounds, powerSlot, margin, atRisk }): { placed: { at: Date; endsAt: Date } } | { skipped: 'would_add_idle' | 'deadline_at_risk' | 'block' | 'waiting_for_power' }`. The second play starts at the measurement's end (the power slot's start plus `heatUpS`, then the rest), not at `now` (bed plan gap 4). `measure` for a printer with nothing to print; `forced` places it whatever the cost.

**Delegate:** strong. It touches the cost model and the bed plan builds on its exact output.

- [ ] Steps: failing tests = the bed plan's acceptance cases 1 to 7 and 10 as named there (`a 35-minute measurement before mouse shells ending 21:40 keeps the 22:00 round when the round waits to 22:20`, `it is skipped would_add_idle when the plate would slip to 08:00`, `nothing to print measures now`, `forced measures even when the plate slips`, `an order at risk skips deadline_at_risk unless forced`, `a block that forbids measurements skips block`, `two overlapping blocks: strictest wins`, `one heater of capacity and Luna pre-heating: waiting_for_power`); implement; commit `feat(core): bed measurements in free time`.

### Task 5.9: The deadline forecast

**Files:** Modify `forecast.ts`, tests.

**Interfaces:** `forecastDeadlines(input, options?: { atRisk?: Set<string>; maxDays?: number }): Map<string, { lastPartAt: Date | null; deadline: Date; misses: boolean }>` (H16: each order's verdict without its own boost, with the margin), `nextAtRisk(previous: Set<string>, forecast): Set<string>` (hysteresis: a flag stays until the order is done or past its deadline, clears only when the unboosted replay makes it with the margin).

**Delegate:** strong. A replay that drives the engine; its cost, its stopping rule and its stability need judgement.

- [ ] **Step 1: Write the failing tests:** `the draft's scenario flags the scratching posts on the first
  morning`, `three runs in a row give the same at-risk set` (I10), `an order without a deadline is never
  flagged`, `an order nothing can print is flagged with lastPartAt null`, `an order due in five days
  with ample capacity is not at risk` (I11, presence expanded to the horizon), `the margin flags an
  order that would make it by an hour with 20% of a day's work left`, `the replay ends at the latest
  deadline plus a day`, `the forecast of the worked example runs under 200 ms` (skipped when `CI` is set).
- [ ] Steps 2 to 5; commit `feat(core): the deadline forecast replays the queue`.

### Task 5.10: Explanations

**Files:** Create `packages/core/src/scheduler/explain.ts`, tests. `explain(decision, input, formatTime): string[]`, `describePresenceChange`, `formatDuration`; the lines of spec 11.2 exactly, plus `measured first, 35 min`, `measurement skipped: would add idle time`, `plate frozen by a confirmation; a better plate is available`.

**Delegate:** haiku. A port with the four examples of spec 11.2 as tests.

- [ ] Steps: the four tests with the exact lines of 11.2 plus the three new lines; port; fix the prototype's leftover (a deadline decision says "deadline", not "would save only X"); commit `feat(core): explanations in English for logs and tests`.

### Task 5.11: The simulation

**Files:** Create `tools/scheduler-sim/` ported to `@plastic-barrel/core`; `tools/package.json` script `sim`.

**Delegate:** sonnet. A port; the thresholds of the draft's 12.5 stay.

- [ ] Steps: port `simulate.test.ts` (the idle rule with lookahead idles less and prints no less than priority alone; hearing presence changes idles less than ignoring them; no print is sent inside a block) and add `the deadline forecast flags the posts before noon of day one`; implement; commit `feat(tools): the scheduler simulation on the core engine`.

---

## Phase 6: Power and spools

### Task 6.1: Power sources

**Files:**
- Create: `packages/db/src/power-sources.ts`, tests, `migrations/00NN-power-sources.ts` (`power_sources(id, location_id, name, capacity int)`; `printers.power_source_id null`, `printers.start_cost int default 1`), `packages/api/src/routes/power-sources.ts`, tests, `packages/web/src/features/power/PowerSourcesPanel.tsx` and the printer settings fields
- Modify: `PrinterView.power: { sourceId; sourceName; cost } | null`, printer routes, `permissions.ts` (`power.manage` with labels), `builtin-roles.ts`, `docs/schema.md`

**Interfaces:** `GET /api/power-sources` (`printers.view`), `POST`, `PUT /:id` (a capacity change raises `powerChanged`), `DELETE` (`power.manage`; refused while printers use it). A printer's source must be in the printer's location (M15).

**Delegate:** sonnet. A table, a repository, routes and a panel in the shape of places.

- [ ] Steps: failing tests (`capacity change raises the hook`, `delete refused while in use`, `a source in another location is refused`, `a printer without a source has no limit`); implement; mockup and build the panel; `pnpm docs:schema`, `pnpm api:generate`, `pnpm check`; commit `feat: power sources and start costs`.

### Task 6.2: The power budget

**Files:** Create `packages/core/src/power-budget.ts`, tests; modify `farm.ts` (feed snapshots), `hooks.ts` (`powerChanged`, `powerFreed`).

**Interfaces:**
- ```ts
  export class PowerBudget implements PowerGate {
    constructor(deps: { clock: Clock; sources: () => PowerSource[]; printers: () => Array<{ id; locationId; power; preheatS }>; onFreed: (sourceId: string) => void });
    observe(printerId: string, snapshot: PrinterSnapshot): void;   // a bed heating outside the scheduler holds its cost: power/max_power time-weighted, or target > 0 && temperature < target - margin when power is null (C1)
    tryClaim(printerId: string, purpose: 'preheat' | 'bed_measurement', now: Date): PowerClaim | null;  // atomic against live holds
    acquire(printerId: string, purpose, signal: AbortSignal): Promise<PowerHold>;  // waits on onFreed; the bed plan's PowerGate
    holds(now: Date): PowerHold[];
  }
  export interface PowerClaim extends PowerHold { release(): void; handOverToPreheat(): void }
  ```
  A hold outside the scheduler ends when the bed's draw has fallen below half for 60 s (the `M140 S0` dip of 4.10.3 does not count), or after `2 * preheatS` as the fallback; an own claim is released by its job after the print is confirmed running (4.4.2).

**Delegate:** strong. The incident spec 4.4.2 cites lives here.

- [ ] **Step 1: Write the failing tests:** `a manual print heating its bed holds its cost`, `a printer
  without power readings counts while below target`, `an M140 S0 dip does not release`, `tryClaim
  refuses when a manual heat-up took the slot` (C1: four reserved, Whiskers starts by hand, the fifth
  claim is refused), `acquire resolves when a hold ends`, `handOverToPreheat keeps the slot`, `the
  fallback ends a hold after twice the pre-heat time`, `a printer without a source holds nothing`.
- [ ] Steps 2 to 5; commit `feat(core): the power budget observes holds and gates claims`.

### Task 6.3: The write guard and the Spoolman spool

*Amended by M2b (31 October 2026).* Phase 6 built this task as first written: uploads under the
`plastic-barrel/` prefix through `upload(path, root)`, and no `printer.print.start`. The checked
upload path, the recorded-path start and their two tests below (the ones that name M2b 3.2) are built
by the M2b plan (M2b 11.1, item 5), not here.

*Done in M2b (November 2026).* `CheckedUploadPath` lives in `packages/core/src/printing/placement.ts`
(M2b plan R5) and the guard takes `printer.print.start` only for a path in `printer_files`.

**Files:**
- Create or extend: `packages/adapter-moonraker/src/write-guard.ts`, tests (the bed plan's A16 creates it if it lands first); `packages/moonraker-sim/src/spoolman.ts`
- Modify: `adapter.ts` (reads the active spool on connect and on `notify_active_spool_set`; `setSpool` through the guard), `normalize.ts`, `packages/core/src/adapter.ts` (`AdapterEvent 'spool'`, `PrinterAdapter.setSpool(spoolId)`), `printer.ts` (`PrinterSnapshot.spool`)

**Interfaces:**
- ```ts
  export interface WriteGuard {
    gcode(lines: string[], printer: { heaters: Array<{ id: string; maxTempC: number }> }): void;  // throws WriteRefusedError unless every line is a typed step's line (I6)
    rpc(method: string, params: unknown, printer?: { recordedPaths: ReadonlySet<string> }): void;  // 'server.spoolman.post_spool_id' with a numeric spool_id; 'server.spoolman.proxy' with request_method GET and a path under /v1/spool; 'printer.print.start' with a filename in the printer's recorded paths (M2b 3.2)
    upload(path: string, root: string, checked: CheckedUploadPath): void;    // root 'gcodes' only, no '..', no empty segments, no backslashes; the path must be one the caller just checked against the printer's directory (M2b 3.2)
  }
  /** Made only by the dispatcher's directory check: the path is free, or holds the manager's own file that is not printing. */
  export type CheckedUploadPath = string & { readonly checked: unique symbol };
  export function createWriteGuard(): WriteGuard
  ```
  Spoolman 0 g with a sensor that sees filament is `remainingG: null` (4.5.4); the last known spool is kept while Spoolman is unreachable (I18).

**Delegate:** strong. The first commands that are not reads.

- [ ] **Step 1: Write the failing tests:** `the guard refuses SAVE_CONFIG inside printer.gcode.script`,
  `a heater the printer never listed is refused`, `a DELETE through the proxy is refused`, `an upload
  outside gcodes is refused`, `an upload to a path nobody checked is refused`, `a start for a path the
  manager did not record on the printer is refused`, `the active spool appears in the snapshot with material, colour,
  remaining and initial weight`, `0 g with filament present is unknown remaining`, `Spoolman down
  keeps the last spool`, `setSpool sends post_spool_id and nothing else`.
- [ ] Steps 2 to 5 on the simulator; commit `feat(adapter-moonraker): the write guard and the Spoolman spool`.

### Task 6.4: Spool replaced, manual filament, runout advice

**Files:**
- Create: `packages/api/src/routes/spools.ts`, tests; `packages/web/src/features/printer/SpoolCard.tsx`, tests
- Modify: `farm.ts` (`replaceSpool(printerId, by)`: binds a full spool of the same filament not handed to another printer, tracking its own reservations, 4.5.5; `changeFilament(printerId, { spoolId } | { material; colour; remainingG | null })`: a Spoolman spool or a manual filament, I18), `hooks.ts` (`spoolReplaced`), `PrinterView.spool`, `routes/rounds.ts` (advice per printer with the running print's remaining filament from metadata and, from Phase 7, its `RunningPrint.slot`: without `mixing` a replacement must be in the same group as `slot.filamentId`, M2b section 11), the Telegram `/status` line and the round message of Task 3.5, i18n

**Interfaces:** `POST /api/printers/:id/spool-replaced`, `PUT /api/printers/:id/filament` (`printers.operate`); `RoundForecast.advice`.

**Delegate:** strong. Spools are bound from an external service under concurrency (4.5.5), and a farm without Spoolman must still print.

**Spool picker (4 November 2026).** On a farm with Spoolman, the spool card's "Change filament" and "Spool replaced" open M2a's spool picker (M2a spec 2.9, M2a plan Tasks 7b and 17b; frames `spool-picker-*` in `docs/design/m2a/`), which replaces the placeholder list drawn as `spool-dialog` in `docs/design/m3/`. The picker adds `takeFromPrinterId` to `PUT /api/printers/:id/filament` and an optional `spoolId` to `POST /api/printers/:id/spool-replaced`. A farm without Spoolman keeps the manual form (I18).

- [ ] Steps: failing tests (`spool replaced binds a spool nobody else holds`, `two printers replaced at once get two spools`, `a manual filament makes the printer a candidate without Spoolman`, `the forecast says change it now for a runout at 23:30 with the person leaving at 23:00`); mockup the spool card; implement; `pnpm check`; commit `feat: spool replaced, manual filament and runout advice`.

---

## Phase 6b: What the farm's own starts showed (engine)

Scheduler spec section 17, added on 12 November 2026 after a replay of the farm's own starts. This
phase is the second pass the plan asked for after M2, limited to the engine: pure code in
`packages/core/src/scheduler/` over fixtures, no database, API, web or bot. Every new input is
optional, and absent means what the engine did before, so the M2 code that builds plates, orders and
presence today keeps compiling; Task 7.1 fills them and makes them required. 17.8 (schedules
proposed from history) is not here.

**Calls made in this pass.** The owner confirms them in review of the pull request.

- *Calm and normal.* 17.5 ranks calm and normal plates together, so the engine treats them alike;
  the level `normal` matters to people, and absent counts as `normal`.
- *Below target.* A candidate already serves demand, and a standing need's demand is what its stock
  targets still lack (17.2), so every hassle candidate counts as "below its stock target". For an
  order with a real quantity the rest of the order is its target, as the "to the end of the order"
  button would set it.
- *When someone is free.* A plate ranks as free-time work when a stretch marked free covers the
  moment its bed starts to heat at its printer's location. The plate likely to follow is judged at
  its own heat time, so the lookahead sees the end of a free stretch.
- *Deadlines.* A plate whose lead order is at risk ignores hassle: it ranks by 6.7 whether or not
  someone is free, and stays a candidate while everyone is busy (D12).
- *Spool use and `runoutPolicy` (17.6).* The limit is the farm setting `runoutIdleMaxMin` that the
  runout advice already reads, which gains the levels location and order in Task 7.1. The engine
  plays each candidate that runs out mid-print one of two ways: when the pause from the runout to
  the visit that swaps the spool fits the limit, the spool is used up and the pause is idle time,
  as before; when it does not, or no visit comes, the spool is changed first, the plate plays with a
  full spool and no runout, and the start waits for a person with the confirmation reason
  `spool_first`. `runoutPolicy` keeps its meaning over what is left: `spool_timing_first` still
  makes a plate that runs out while nobody is there a last resort. The advice for a running print
  reads the same limit, so the advice and the plan never disagree.
- *Equal spans (17.9).* Every candidate's chain is played on, plate by plate under the same rule
  without lookahead, until it reaches the span's end: the latest moment at which a two-plate chain
  of any candidate is cleared. Idle time counts only up to that end. A chain stops early when
  nothing is left to print, and after eight extra plates.
- *Balanced kits (17.10).* The engine reads the key of 9.4 for every order in a queue set to
  `balanced_kits`, between priority and cost as 9.4 places it: a plate that gives the lead order the
  part with the most kits still missing ranks first. For a standing need that is the distance to its
  stock target. The first draft of this pass skipped standing needs, as 17.10 expected; the replay
  of Task 6b.7 showed the farm keeping kits level inside a standing need whose targets were far off,
  so they read it too (spec D13). `part_by_part` stays as it is: cost and the tie-breaks decide.

### Task 6b.1: Print times from history (17.7)

**Files:** Create `packages/core/src/scheduler/print-time.ts`, tests; modify `model.ts`,
`spools.ts`, `decide.ts`, `forecast.ts`.

**Interfaces:**

```ts
// model.ts, on SchedulerPlate
/** The print time from finished runs of this version (scheduler spec 17.7); null or absent: `durationS`. */
historyS?: number | null;

// print-time.ts
/** The print time the engine plans with: the history-based one when there is one, else the slicer's. */
export function printTimeS(plate: Pick<SchedulerPlate, 'durationS' | 'historyS'>): number;
/** The median of the last five finished runs' print times, oldest first in `printedS`; null without runs. */
export function printTimeFromHistory(printedS: number[]): number | null;
```

- [ ] Tests: `a plate without history plans with the slicer's time`, `the median of the last five
  runs replaces the slicer's time`, `an evening print planned from history ends before the last
  visit` (decide: a 2 h 20 min slicer time with a 2 h history ends inside the visit), `a runout
  comes at the share of the history-based time`.
- [ ] Commit `feat(core): the scheduler plans with print times from history`.

### Task 6b.2: Standing need (17.2)

**Files:** Modify `model.ts`, `candidates.ts`, tests.

**Interfaces:**

```ts
// on SchedulerOrder
/** A need without an end (scheduler spec 17.2): `demand` comes from stock targets, not open batches. */
standing?: boolean;
// on PartDemand
/** How many of this part one kit takes: the BOM quantity, 1 for an order of one part; absent: 1. */
perKit?: number;

// candidates.ts
/** Parts a standing need still asks for: the target in kits times the parts per kit, less stock and what runs. */
export function standingCount(part: { targetKits: number; perKit: number; stock: number; running: number }): number;
```

- [ ] Tests: `the spec's wands: 190 clips with a target of 100 kits ask for 10 more`, `stock above
  the target asks for nothing`, `running parts count toward the target`.
- [ ] Commit `feat(core): demand of a standing need from stock targets`.

### Task 6b.3: Hassle and free time (17.3 to 17.5)

**Files:** Modify `model.ts`, `decide.ts`, `explain.ts`, tests.

**Interfaces:**

```ts
/** How much of a person's attention a plate takes per hour of print (scheduler spec 17.3). */
export type Hassle = 'calm' | 'normal' | 'hassle';
// on SchedulerPlate
hassle?: Hassle;
// on Presence
/** Marked free: time for hassle (scheduler spec 17.4). Absent or false is busy. */
free?: boolean;
// on Option
hassle: Hassle;
/** A hassle plate that heats while someone free is on site: it ranks above priority (17.5). */
freeTime: boolean;
// Rule gains 'free_time'; PassedOver reason gains 'hassle_busy'.
```

`compareOptions` puts `freeTime` after the deadline keys and before priority, and `samePriority`
compares it, so a step from free-time work to a cheaper plate costs N like a step down in priority.
While nobody is free, hassle options whose lead order is not at risk leave the list unless nothing
else is left, as `bySpoolTiming` does, and go into `passedOver` as `hassle_busy`.

- [ ] Tests: `the spec's morning: someone free until 12:00 gets feather clips for the posts before
  wand handles`, `after 12:00 the shift is busy and handles come first`, `while everyone is busy a
  hassle plate prints only when nothing else fits`, `an order at risk goes before a hassle plate in
  free time`, `presence without a mark is busy`, `the plate likely to follow is judged at its own
  heat time`, `explain says someone free is on site`.
- [ ] Commit `feat(core): hassle plates go first while someone has time`.

### Task 6b.4: Use up the spool or leave a stub (17.6)

**Files:** Modify `model.ts`, `decide.ts`, `explain.ts`, tests.

**Interfaces:**

```ts
// on SchedulerPrinter.settings
/** The longest pause for a spool swap before the spool is changed first (17.6), for its location; absent: no limit. */
runoutIdleMaxS?: number;
// on SchedulerOrder
/** The order's own limit, which wins over the printer's (17.6). */
runoutIdleMaxS?: number;
// on Option
/** The spool is changed before the print and the rest kept as a stub (17.6). */
spoolFirst: boolean;
// ConfirmationReason gains 'spool_first'.
```

- [ ] Tests: `the spec's Socks: 12 g at 20:37 and nobody until 08:00 changes the spool first`, `a
  pause within the limit uses the spool up`, `the order's limit wins over the printer's`,
  `spool_timing_first still drops a plate that runs out unattended within the limit`, `explain
  says the spool is changed first`.
- [ ] Commit `feat(core): use up the spool or leave a stub`.

### Task 6b.5: Lookahead over equal spans (17.9)

**Files:** Modify `model.ts`, `decide.ts`, tests.

**Interfaces:** `Option.spanEndsAt: Date | null`, the end of the common span; `costS` becomes the
idle time of the chain up to it. `followUp` keeps the first plate of the chain, as the forecast and
the free swap read it.

- [ ] Tests: `the spec's 16:10: a handle and the night plate beat two clip plates once the clips'
  night is counted`, `a chain that runs out of work stops`, `idle after the span's end is not
  counted`, and the worked example of section 10 still gives the table of 10.6.
- [ ] Commit `feat(core): the lookahead compares chains over the same span`.

### Task 6b.6: Balanced kits (17.10)

**Files:** Modify `model.ts`, `decide.ts`, tests.

**Interfaces:** `Option.kitsShort: number`: for a lead order in a `balanced_kits` queue, the most
kits still missing of any part the plate gives it (remaining count over `perKit`, which for a
standing need is the distance to its target); 0 otherwise. `compareOptions` sorts it, highest first, after priority and before cost.

- [ ] Tests: `balanced kits prefer the part the kit lacks`, `part by part leaves it to cost`, `a
  standing need balances toward its stock target too`.
- [ ] Commit `feat(core): balanced kits rank plates for orders with a quantity`.

### Task 6b.7: The replay again

Run the replay of the farm's own starts (`tools/scheduler-replay`, kept on a local branch with its
data outside the repository) with hand-set hassle levels, free marks and stock targets, and compare
the match rate and the groups with the first replay. The report stays private.

### Left for the wiring

Task 7.1 builds these inputs from the farm, and the screens and bots of Phase 7 let people set them:

- the hassle level on a plate, with its storage and the plate page (17.3);
- free or busy on each stretch of a weekly schedule and of the staffed hours, and the quick change
  "I have time until 14:00" or "busy" with an end, which `applyPresenceChange` applies (17.4);
- an order's standing flag, its stock targets per part and the "to the end of the order" button, and
  the stock and running counts that `standingCount` takes (17.2);
- `runoutIdleMaxMin` on the levels location and order, resolved per printer and per order (17.6);
- `historyS` from the finished runs of each plate version (17.7); done: the plate repository reads it
  from `print_runs.printed_s`, and the catalog input passes it on;
- explanations in the web app and the bots for `free_time`, `hassle_busy` and `spool_first`;
- schedules proposed from history (17.8) and the switch for every printer at once (spec 4.1.12).

---

## Phase 7: Wiring (waits for M2)

Re-read "What M3 needs from M2" against the approved M2 specs before starting. Every task here names
the M2 piece it uses. M2a and M2b are checked (31 October 2026), M2c on 7 November 2026; "Open for M2c"
lists what the M2c spec settled.

### Task 7.0: Colour in the engine (built by the M2a plan)

The M2a plan builds this as its Task 14 (`docs/superpowers/plans/done/2026-10-31-m2a-catalog.md`), because
its catalog input is tested through the engine and the change needs nothing from M2b or M2c. It
changes `model.ts` to the types of "What M3 needs from M2", `candidates.ts` (`colourFit`, demand per
`PartDemand`, the material check, the wait reason `no_matching_colour`), `spools.ts` (a spare spool
per the role's `mixing` and materials), `forecast.ts` and `decide.ts` (demand per part), `explain.ts` (the lines "no loaded
filament matches the order's colours", "filament profile has no compatible filaments yet" and "the
plate needs several filaments; a person confirms the start"), and the fixtures.
`StartDecision.confirmationReasons: Array<'block' | 'filament_unmapped' | 'several_slots'>` says why a
start awaits a confirmation; `awaitsConfirmation` is true when the list is not empty. The runout
advice's use of `mixing` reads `RunningPrint.slot` (see "Open for M2c", settled by M2b). M2b adds
`PlateSlot.feed` to this task's candidate work (M2b 11.1, item 6): a plate with a `pause` slot raises
the confirmation reason `pause_change`, which replaces `several_slots`, and a plate with more than one
`tool` slot or any `unit` slot is not a candidate; `explain` says "starts by hand only" and, for the
pause, "the plate has a filament change at a pause; a person confirms the start". The fixtures gain a
pause-change plate and a two-tool plate.

### Task 7.1: The input builder

*Amended by M2b (November 2026).* `RunningPrint` has the run fields of M2b spec 11, `PlateSlot.feed`
comes from `plate_version_slots` through `buildCatalogInput`, and `estimateEndsAt` in
`packages/core/src/printing/run.ts` gives `endsAt` before `printing`. This task still builds
`RunningPrint` from runs.

*Amended by section 17 (12 November 2026).* The task also fills the inputs Phase 6b left optional
(its list "Left for the wiring") and makes them required.

**Files:** Modify `packages/api/src/scheduler-input.ts` to produce the whole `SchedulerInput`: plates and orders from M2a's `CatalogInputSource` (M2a plan Task 15), spare spools from M2a's Spoolman directory (`spareSpoolsOf`), each printer's spool with its `filamentId` (6.3, M2a plan Task 6), queues (M2c), running prints (from M2b's runs: `RunningPrint` with its `runId`, `versionId`, `allocation`, `yields` and `slot`; a `printing` run of an external file has `plateId: null`; a printer with a run before `printing`, or `unclear`, is busy and never ready, with `endsAt` estimated as M2b 11.1 item 2 says: now, plus what is left of `preheatS`, plus `startMeshS`, plus the plate's `durationS`, an invalid `Date` when that is unknown; a printer whose dispatch job has opened its run is busy with that run, not `reserved`, so its parts count once, through `RunningWork` (I17)), spools (6.3), power holds (6.2), blocks (4.1), presence expanded to the replay horizon (2.3), people with `printers.operate` only (I13), values (1.1), measurements from `bedLevel` (`measuring` when `bedLevel.running` is set), `allowed` from the `filterCandidates` hook.

**Delegate:** strong. Every "never heat this printer" rule is decided where this task maps views to states (I2).

- [ ] **Step 1: Write the failing tests**, one per state, each asserting that `decide` gives no `start`
  and no `measure` for the printer: offline, manual, out of service, latched, error, not cleared,
  cooling, heating by hand (a cleared idle printer whose bed target the farm did not set, I1),
  measuring, paused (busy), an external print running (busy with `plateId: null`); plus `remaining
  demand counts a running plate and not a reservation` (I17).
- [ ] Steps 2 to 5; commit `feat(api): the scheduler's input from the farm`.

### Task 7.2: Reservations in the database

**Files:** Create `packages/db/src/reservations.ts`, tests, `migrations/00NN-scheduler-reservations.ts` (`scheduler_reservations(printer_id pk, plate_id, plate_version_id, order_id (the order that set the rank), allocation jsonb (the `Allocation` of the multi-order plan), heat_at, print_at, ends_at, awaits_confirmation, confirmed_at, confirmed_by, frozen, preheat_sent_at, decision jsonb, created_at)`).

A reservation has an order and no batch; the run gets its batch when the job opens it (M2b 11.1, item 1).

**Interfaces:** `ReservationStore`: `list()`, `save(reservation)`, `remove(printerId)`, `markPreheatSent(printerId, at)`, `markConfirmed(printerId, at, by)` (sets `frozen`).

**Delegate:** haiku. A repository in the shape of `holds.ts` with the tests below.

- [ ] Steps: failing round-trip tests, `one reservation per printer`, `deleting the printer deletes it`, `confirming freezes`; implement; `pnpm docs:schema`; commit `feat(db): scheduler reservations`.

### Task 7.3: The loop: decision runs, events and timers

*Built 14 November 2026, with a shadow mode.* `SchedulerLoop` reads `mode()` at every run: `off`
decides nothing and drops the reservations, `shadow` decides, keeps reservations and records each
changed decision in `scheduler_decision_log` (90 days, `GET /api/scheduler/decision-log`) but never
calls the job factory, and `on` hands due reservations to `DispatchJobFactory.start`. The farm setting
`schedulerMode` offers `off` and `shadow`; Task 7.4 adds `on` to it and passes a real factory in
`packages/api/src/scheduler-loop.ts` (`jobs: null` today). Left out here: the hooks
`schedulerDecided`, `roundsChanged`, `filterCandidates`, `rankCandidates` and `printEnded` (the loop
listens to `runChanged` and to printer updates that change the engine's state), `forecast()` and
`likelyNext`. `tools/scheduler-shadow/report.ts` compares the log with real starts (F160).

*Amended on 14 November 2026.* The scheduler hooks came in a later change. `filterCandidates` runs in
`SchedulerInputs.snapshot()`, once per decision run, and its result goes into the input as `allowed`
(plate ids by printer), so the engine and the deadline forecast read it as plain data. `rankCandidates`
reaches `decide` through `DecideOptions.rank` and also ranks the likely decisions of busy printers.
`schedulerDecided` is raised after every run, and once more when the mode turns `off`; the loop does not
wait for its listeners. A tap that throws, hangs or answers something malformed is skipped and reported,
and the run goes on with what the taps before it left. `forecast()` is not on the loop: the visit
forecast is built from `SchedulerInputs.visitInput()` by `currentForecast` in the API. `roundsChanged`
and `printEnded` are still not built.

**Files:** Create `packages/core/src/scheduler/loop.ts`, tests; modify `hooks.ts` (`plateCleared`, `printEnded` fired from `FarmRuntime` (I5), `schedulerDecided`, `roundsChanged`, `filterCandidates: AsyncSeriesWaterfallHook`, `rankCandidates: SyncWaterfallHook`).

**Interfaces:**
- ```ts
  export type SchedulerEvent = { kind: 'plate_cleared' | 'print_ended' | 'external_print_adopted' | 'order_changed' | 'spool_replaced' | 'power_changed' | 'power_freed' | 'presence_changed' | 'block_changed' | 'block_boundary' | 'start_confirmed' | 'measurement_finished' | 'cancelled_by_person' | 'tick'; printerId?: string; presenceChange?: PresenceChange };
  export interface SchedulerInputSource { snapshot(now: Date): Promise<SchedulerInput> }
  export class SchedulerLoop {
    constructor(deps: { clock: Clock; input: SchedulerInputSource; reservations: ReservationStore; blocks: BlockSchedule; power: PowerBudget; jobs: DispatchJobFactory; hooks: FarmHooks; tickMs?: number; onError });
    start(): Promise<void>; stop(): Promise<void>;
    poke(event: SchedulerEvent): Promise<void>;   // coalesces events within 500 ms, runs decision runs serially, resolves when the run that saw the event is done (H22)
    decisions(): ReadonlyMap<string, Decision>;
    forecast(): VisitForecast;
    confirmStart(printerId: string, by: HoldActor): Promise<void>;   // 409 when nothing awaits; freezes the plate
    cancelNext(printerId: string, by: HoldActor): Promise<void>;     // the printer waits with cancelled_by_person until the next plate clear or mode change (M8)
    switchNext(printerId: string, plateId: string, by: HoldActor): Promise<void>;
  }
  ```
  A decision run: snapshot, `forecastDeadlines` with the previous at-risk set, `decide`, save new or
  changed reservations and announce them, hand each reservation whose `heatAt` has come to its
  `DispatchJob` (Task 7.4) and abort the job of a reservation that changed or was dropped, fill
  `likelyNext` with `nextPlate` for busy and locked printers (H17). The run never awaits hardware
  (C3). Timers: one armed for the earliest of the next block boundary of any printer
  (`BlockSchedule.nextBoundary`), the next `heatAt`, and the tick (C2); each fires a `poke`. Restart
  (H11): every printer not printing is latched by `FarmRuntime` (built ahead of this task with the
  reconnect half: reasons `restart` and `reconnected`, migration 0040); a reservation with `preheatSentAt`
  and no running print becomes `interrupted` and its job runs `heatersOff` once the printer is idle;
  a reservation whose plate is found printing is handed to M2c to become its print run (I17).

**Delegate:** strong. Anything that decides what starts.

- [ ] **Step 1: Write the failing tests** with a fake job factory and `FakeClock`: `a cleared plate gets a
  reservation and a job at its heatAt`, `events within 500 ms make one run`, `a decision run finishes
  while another printer's job waits for its bed`, `a window beginning pokes within a second, not at
  the tick`, `a changed reservation aborts the old job`, `a restart with a reservation without
  preheatSentAt decides again`, `a restart with a sent pre-heat and no running job asks the job for
  heatersOff`, `confirmStart on a printer not awaiting one throws`, `cancelNext makes the printer wait
  until its next clear`, `the slow tick runs every five minutes`, `poke resolves after the run that saw
  the event`, `clearing a plate pokes the loop without waiting for the tick`.
- [ ] Steps 2 to 5; commit `feat(core): the scheduler loop`.

### Task 7.4: Dispatch jobs around the dispatcher

*Amended by M2b (November 2026).* `MoonrakerDispatcher` is built, `readyForCommand` too (with the
farm's targets, not a reservation, as its argument), and `openRun` takes `{ kind: 'orders' }`: it turns
the reservation into batches and answers null when the lead order gets nothing. `PrinterStarts.withLock`
is the lock this job takes (M2b plan R9). Left to this task: `DispatchJob` itself.

**Files:** Create `packages/core/src/scheduler/dispatch.ts`, tests; `packages/core/src/printer.ts` (`readyForCommand`). M2b builds `packages/api/src/dispatcher.ts` (`uploadPlate`, `preheat`, `waitForBed`, `cancelPreheat`, `startPrint`, `heatersOff`) and the simulator's upload, print start, heater curve and print end (M2b 5.7, section 11); this task uses them and does not create them. The job's tests run against that dispatcher on `moonraker-sim`.

**Interfaces:**
- ```ts
  export function readyForCommand(view: PrinterView, reservation: Reservation | null): boolean  // readyForDispatch (bed plan B5), or, during the farm's own pre-heat, heating with every bed target equal to the one the farm set (I1)
  export class DispatchJob {
    constructor(printerId, reservation, deps: { dispatcher: Dispatcher; power: PowerBudget; blocks: BlockSchedule; guards; clock; view: () => PrinterView; onDone; onWait: (reason: WaitReason, text?: string) => void });
    start(): void; abort(reason: string): void;   // not abortable once startPrint was sent
  }
  ```
  The job, with the per-printer lock of M2b's start sequence (5.7), which manual starts share: no pre-heat before a confirmation when one is awaited, whatever
  its reason (a block, a slot without linked filaments, a pause change); run the
  `beforeStart` guard; `readyForCommand`; `blocks.at(printerId, now).preheatAllowed` (C2);
  `openRun` with the reservation's order (M2b 11.1, item 1: null when no open batch of the order needs
  the plate any more, and then the job ends, drops the reservation and pokes the loop; from here on
  the loop leaves the reservation and its job alone until the run prints or ends);
  `uploadPlate` (before the claim, as M2b 5.7 orders it, so a slow transfer holds no power slot);
  `power.tryClaim` (C1, refusal → `over_power_capacity` and a poke on `power_freed`); `preheat` (`bedTempC` clamped to each heater's `max_temp`, M15); `markPreheatSent` after the
  acknowledgement; `waitForBed` with a timeout of `3 × preheatS` (I4, M2b 11.1 item 4: on timeout
  `heatersOff`, release, `endRun` with `error` and the reason, and the printer is latched as needing a
  check with the reason `preheat_timeout`, so no decision run heats it again until a person presses
  "Checked"), ending early when a bed target drops to 0 without our
  command; the guard again (M9); `readyForCommand` and the block check again, refusing when the window
  is in force or the plate can no longer end before the window's start plus its overrun less the
  margin (C2); `startPrint`; release the claim once the print is confirmed running. `StartRefused`
  → `heatersOff`, release, wait `start_refused`, `endRun` with `error`, no latch (M2b 5.7); `StartUnclear` → the printer stays held
  (spec 4.2.3). An abort before `startPrint` sends `cancelPreheat` only when the bed's targets are
  ours and no job runs (I3), and ends an opened run with `cancelled`.

**Delegate:** strong. It heats and starts prints; every command is re-checked against the printer's state.

- [ ] **Step 1: Write the failing tests** (M2b's own tests cover the dispatcher's uploads, directory check and start sequence, M2b section 14; these cover the job): `pre-heat sets every bed zone to the plate's bedTempC, clamped`,
  `the print starts only once the bed is within tolerance`, `a bed that reaches temperature after the
  window began does not start` (C2), `a manual heat-up after the plan makes the pre-heat wait` (C1),
  `a cancel during the bed wait never sends the print`, `a cancel after startPrint was sent sends no
  heater command`, `an external print on a reserved printer keeps its heaters` (I3), `a pre-heat that
  never reaches temperature times out, switches off and latches the printer`, `the run gets the oldest
  open batches of each reserved order that need the plate's parts`, `a "handle + post base" reservation
  opens a run with a batch of each order`, `a reservation whose lead order no longer needs
  the plate opens no run and decides again`, `a target dropped by the firmware ends the
  job`, `nothing is sent to a measuring printer` (C4), `no pre-heat before a confirmation`, `a refused
  start switches off and waits without a latch`, `an upload is skipped when the manager's record shows this
  version on the printer with the same size and time` (M2b 3.2), `a guard veto before the start cancels the pre-heat`.
- [ ] Steps 2 to 5; commit `feat(core): dispatch jobs around the dispatcher`.

### Task 7.5: Decisions in the API and the event stream

*Built 14 November 2026.* `GET /api/scheduler/decisions` answers each ready printer's decision of
the loop's last run as structured fields (chosen plate, passed over with reason and saving, wait
reason, confirmation reasons, unlinked filament profiles, loaded spool) plus the engine's English
lines; translated text stays with the clients. The loop gained `mode()`, `input()`, `atRisk()`,
`candidates()` (kept from before a person skipped or switched, until the next clear) and
`onDecided()`. Skip and switch need `printers.operate` and answer 409 `scheduler_off` while off;
confirmation answers 409 `nothing_to_confirm`. `GET /api/orders/{id}/why` lists the printers whose
chosen plate serves the order and those that passed one over. `plate-cleared` answers `decisions`,
and pokes the loop only for plates that waited. No `rounds` message: visits replaced rounds and
`visits` already exists. The stream message `scheduler` goes out when a printer's decision changes
by the decision log's rule or its confirmation changes.

**Files:** Create `packages/api/src/routes/scheduler.ts`, tests; modify `events.ts` (messages `scheduler` per printer, `rounds`), `routes/printers.ts` (`plate-cleared` answers with the decision after `poke`, H22; `POST /api/printers/:id/next-plate/cancel`, `PUT /api/printers/:id/next-plate`, both through the loop, M8), `docs/api/events.md`.

**Interfaces:** `GET /api/scheduler/decisions` (`printers.view`), `GET /api/printers/:id/candidates`, `POST /api/printers/:id/start-confirmation` (`printers.operate`), `GET /api/orders/{id}/why` (spec 11.3; next to M2a's `GET /api/orders/{id}`).

**Delegate:** sonnet. Routes and stream messages over the loop of Task 7.3.

- [ ] Steps: failing route tests (`plate cleared answers with the decision`, `cancel makes the printer wait`, `switch reserves the chosen candidate`); implement; `pnpm api:generate`; commit `feat(api): scheduler decisions, candidates and start confirmation`.

### Task 7.6: Start confirmation from the printer and the bot

*Built 14 November 2026.* The macro `PB_START_CONFIRM` writes `action:plastic_barrel_start_confirm`,
in the form of the service macros (M2c R10), and the farm raises `startConfirmedAtPrinter`; the
confirmation has no person (`confirmedBy` null). There is no round message any more, so the buttons
sit on the answer to `/confirm`, which also works in groups and acts for the person who pressed. A
message that a start began to wait is left for the mode `on`: in `shadow` the scheduler notifies
nobody.

**Files:** Modify `adapter.ts` (console action `action:plastic_barrel:start_confirmed`, spec 4.10.6) → loop; `ext-telegram` command `/confirm <printer>` and a "Confirm start" button on the round message for printers awaiting one; docs: the macro `PB_START_CONFIRM` with `action_respond_info`. Both confirm a start
whatever its reasons (M2b 11.1, item 3). For `filament_unmapped` the bot's message names the loaded
spool and the plate's filament profile, offers "This time only" and "Save this compatibility" (the
second only with `filaments.map`) and links to the printer's page in the web app, which has the full
spool picker; the console line always means "this time only". For `pause_change` the confirmation
says that someone will be there; the spool for the next slot is picked at the pause (M2b 6.1).

**Delegate:** sonnet. A console action in the adapter and one bot command.

- [ ] Steps: failing tests (`the console line confirms the printer's reserved start`, `the bot's button confirms with the chat user's permissions`, `the console line confirms an unmapped
filament for this print only`, `the bot saves the compatibility only for a user with filaments.map`,
`the bot's message links to the printer's page`); implement; commit `feat: start confirmation from the printer and the bot`.

### Task 7.6a: What the decision screens need from the loop and the API

*Added on 14 November 2026, after the owner reviewed the mockups of Task 7.7.* The screens of Task
7.7 need five things that Tasks 7.3 and 7.5 left out.

*Items 3 and 4 built 14 November 2026.* `likelyDecisions` in `packages/core/src/scheduler/likely.ts`
runs `decide` for each printing printer alone at the end of the forecast visit that clears it, with
the run's own starts taken out of the demand (`DecideOptions.taken`); `SchedulerLoop.likely()` keeps
them, and `GET /api/scheduler/decisions` lists them with `likely: true`. Every plate in a decision
and in `/candidates` carries `grams` and `thumbnailUrl`. The event stream does not send likely
decisions; a client reads them again when it reads the decisions.

*Items 1 and 2 built 14 November 2026.* `switchNext` takes a printing printer too: the plate must be
one the printer's likely decision can take, and the loop keeps it through the clear that ends the
print, so the next run reserves it; it ends at the clear after that, or at a change of mode, as for
a ready printer. Only the pinned plate is weighed meanwhile, so no better plate replaces it and no
better-plate hint shows. `DecisionLog.appendPick` records every switch and every confirmation by a
person (`scheduler_person_picks`, pruned with the decision log) with who, when, the plate, the
scheduler's plate at that moment and whether they match. A start by hand from the table is a print
run already, which the shadow comparison pairs with the decision; it is not logged as a pick.

*Item 5 built 14 November 2026.* `shadowComparison` in `packages/core/src/scheduler/shadow.ts` pairs
each start or wait decided in shadow mode with the start that followed it and the picks made
meanwhile, leaving out decisions replaced before anyone started; `GET /api/printers/:id/shadow-comparison`
serves it, and the report tool takes its pairing (`lastDecisionBefore`) from the same module.

1. A next plate that a person sets on a printer that prints. `switchNext` takes only a plate the
   engine can start now, so "Schedule" on a busy printer throws today. It takes a busy printer too:
   the loop keeps the person's plate until that printer's plate is cleared, then reserves it and
   freezes it as a confirmed start does (H12). A better plate found later gives the better-plate
   hint and does not replace it. The pin ends at the next clear after the start, or at a change of
   mode, as `switchNext` does now.
2. The person's pick in the decision log. `switchNext` ignores `by` today. Every pick from the
   decision screens (a switch, a confirmation, a start by hand from the table of compared plates) is
   logged with who, when, the plate and whether it was the scheduler's choice, so the shadow
   comparison and `tools/scheduler-shadow/report.ts` tell agreement from an override (F160).
3. Likely decisions for busy printers. Task 7.3 left `likelyNext` out. `GET /api/scheduler/decisions`
   also answers each printing printer with the decision the loop expects at its next clear: the plate
   it would choose and the plates it compared, with the same fields as a ready printer's decision
   and a flag that marks the decision as likely.
4. What the table shows for each plate: the thumbnail URL and the grams of filament the plate takes,
   next to the loaded spool the answer already carries.
5. The shadow comparison of one printer: `GET /api/printers/:id/shadow-comparison` pairs each logged
   decision with the start that followed it (plate, time, who) and the match (`same`, `other`,
   `would_wait`, `nothing_started`). The matching moves from `tools/scheduler-shadow/report.ts` into
   the API, and the report reads it from there.

**Files:** Modify `packages/core/src/scheduler/loop.ts` (pins on busy printers, picks, likely
decisions), the decision log's store and migration (`pnpm docs:schema`), `packages/api/src/routes/scheduler.ts`,
`routes/printers.ts`, `routes/scheduler-decision-log.ts`, `tools/scheduler-shadow/report.ts`;
`pnpm api:generate`.

**Delegate:** strong for items 1 and 2, which decide what starts; sonnet for items 3 to 5.

- [ ] Steps: failing tests (`a plate scheduled on a printing printer becomes its frozen reservation
  at the clear`, `a better plate does not replace a scheduled one`, `a switch logs who picked and
  whether it was the scheduler's choice`, `a printing printer answers a likely decision with the
  compared plates`, `each compared plate carries its thumbnail and grams`, `the shadow comparison
  pairs a decision with the start that followed it`); implement; commit `feat: what the decision
  screens need from the scheduler`.

### Task 7.7: Decisions in the web app

**Files:** Create `packages/web/src/features/scheduler/DecisionPanel.tsx`, `NextPlate.tsx` (the tile's "then likely …"), `StartConfirmation.tsx` (with the "a better plate is available, confirm again" hint), `DeadlineWarnings.tsx`; modify `NeedsYou.tsx` (a group "Confirm start"), i18n.

**Delegate:** sonnet. Mockups first; the texts are translations of the `explain` structure, built in the web app (spec 11.1).

*Amended again on 5 November 2026.* The round card does not come back. The "then likely" lines go on the `NextVisit` card of the planned-visits plan, Task 4.2, which leaves a slot for them.

*Amended on 14 November 2026, after the owner's review of the mockups.* The mockups and their
prototype code live in `.local-data/mockups-m3-decisions/` (not in the repository); `grill/decisions.md`
there lists the owner's choices. The prototype code is where this task starts. The screens:

- A printer tab "Друк" (Print) between Overview and History. At the top, "Наступна плита" (next
  plate): the plate, its orders, pre-heat, end, clear and idle time, then "далі, ймовірно …", then
  the table of compared plates. Each row has the plate's thumbnail, the plate and its orders, end,
  clear, idle, what follows it, what the chosen plate saves against it, and a button. In the mode
  `on`, a free printer's rows say "Друкувати" (print) and the chosen row says "запуститься сам"; a
  printing printer's panel is "Наступна плита, ймовірно", its rows say "Запланувати" (schedule) and
  the chosen row says "буде наступною". In the mode `shadow` every row says "Друкувати" through the
  start by hand, brass on the chosen row. Each press is the person's pick of Task 7.6a.
- Below the table, "Обрати плиту самому" (choose a plate yourself): today's `PrintFlow` plate picker,
  shown inline instead of in a modal. The header's "Друкувати" button stays and opens this tab.
- The panel's actions: "Інша плита…" scrolls to the picker. "Не друкувати" on a free printer and
  "Нічого не планувати" on a printing one switch the printer to manual mode, as the header's mode
  switch does. The web app does not call `cancelNext`.
- Lines above the table: an order at risk ("Замовлення «…» не встигає до дедлайну", and why the chosen
  plate still goes first) and a replaced reservation ("Плиту замінено: було «…»", and the presence
  change behind it). Plates left out for a print block are grey rows of the table with a lock and
  "блокування 22:00–07:00 (note)". The table is hidden when it would hold one plate and nothing was
  left out.
- A better plate after a confirmation (H12) gets no button of its own. The hint names it, says in
  bold how much less the printer stands idle with it, and says that the confirmed plate stays until
  someone presses "Друкувати" in the better plate's row. That row is highlighted (brass tint, "↑
  Краща", a brass button); the confirmed row says "підтверджено о 20:02, Tabby".
- Overview: on the desktop, the print panel and "Наступний друк" (next print) side by side. Left, the
  current print or the last one; right, the decision (plate, orders, the four times), the likely next
  plate while the printer prints, or the wait reason. "Детальніше →" opens the Print tab.
- The farm tile of a free printer that waits says the short reason, such as "Чекає: колір філаменту".
- The `NextVisit` card: "далі, ймовірно …" as a small line under each printer.
- "Needs you": a group "Підтвердити старт" after "Зняти друк". Each row has the printer, the plate, a
  short reason, how long it has waited and a brass button that opens the confirmation.
- The start confirmation: the plate's thumbnail, its orders, the four times, the loaded spool with
  the grams the plate takes, the reasons a person confirms, and that a better plate found later does
  not replace this one.
- Scheduler settings: the mode is the first section "Режим" of the list, with the cards "Вимкнено",
  "Тіньовий режим" and "Увімкнено".
- The History tab, in the mode `shadow`: the comparison of Task 7.6a as a collapsible section, closed
  by default, with "Та сама плита в 3 з 6" in its heading row.
- Words: "Тіньовий режим", never "Тінь"; "дедлайн" for an order's due date, never "термін", which
  reads like the end of a shift; the free swap is "уникнення простою"; the table's column is "Обрана
  заощаджує".
- Later, not in M3: a manual queue on the Print tab, several prints in a row. The tab then holds
  controls too, which is why the Overview link says "Детальніше" and not "Чому ця плита".

*The Print tab built 14 November 2026* (decision panel with the table, its buttons, the confirmation
dialog and the inline picker). What the API does not give is left out: "then likely" on rows other
than the chosen one, thumbnails of plates left out for a block, the grams left on the spool, the
power source's name and the presence change behind a replacement.

*The Overview, the farm tile, the next visit line and "Needs you" built 14 November 2026.* The tile's
reason and the "then likely" line show in the mode `on` only. The decisions API gives no time from
which a start awaits a confirmation, so the group reads it from the decision log and leaves it out
when the log has no match.

**Files (amended):** Create `packages/web/src/features/scheduler/DecisionPanel.tsx` (with the table),
`NextPrintPanel.tsx`, `StartConfirmation.tsx`, `ConfirmStartGroup.tsx`, `LikelyNext.tsx`,
`SchedulerMode.tsx`, `ShadowComparison.tsx`, `DeadlineWarnings.tsx`; modify
`features/printer/PrinterDetail.tsx` and `printerTabs.ts` (the tab `print`),
`features/printing/PrintFlow.tsx` and `PlatePicker.tsx` (inline), `features/farm/NeedsYou.tsx`,
`NextVisit.tsx`, `PrinterTile.tsx`, `features/settings/SchedulerSettings.tsx`, i18n. Task 7.6a comes
first.

- [ ] Steps: failing tests (`Luna's decision of spec 11.2 renders in Ukrainian with the same
  numbers`, `a wait shows its one reason on the panel and the tile`, `a printing printer's rows say
  Schedule`, `shadow rows start by hand and log the pick`, `plates left out for a block are rows with
  the block`, `a frozen reservation highlights the better plate's row`, `do not print switches the
  printer to manual`, `the confirm button needs printers.operate`, `the confirmation shows the loaded
  spool`); implement; `pnpm i18n:extract`; design review at 1728, 1440, 390 and 375; commit
  `feat(web): why the scheduler chose what it chose`.

### Task 7.8: Deadline warnings

**Files:** Modify the loop (`deadline_at_risk` once per flag, `deadlineWarningLeadH` ahead, to admins and the people at the queue's printers' locations by H10; the queue's printers are M2c's), the web order page (M2a plan Task 19), i18n.

**Delegate:** sonnet. A notification rule over the forecast of Task 5.9.

- [ ] Steps: failing tests (`one notification per flag, none while it flaps`, `the lead time and the margin of the order win over the farm's`); implement; commit `feat: deadline warnings`.

### Task 7.9: The simulation on real history

**Files:** Extend `tools/scheduler-sim/` with a reader of the farm's print history (M2b's print runs) from a gitignored directory (spec 8.6) and a `README`; nothing from the real data enters the repository.

**Delegate:** sonnet. A reader and a runner; nothing from the real data may enter the repository.

- [ ] Steps: a test on a synthetic export in the same format; implement; commit `feat(tools): replay a farm's print history through the scheduler`.

---

## Review

The independent review of the first version (`.local-data/review/m3-plan-review.md`, not in the
repository) and what happened to each finding. "Owner" means the owner decided it while going
through the defaults; the hole or task named carries the resolution.

| Finding | Outcome | Where |
|---|---|---|
| C1 power limit not enforced at heat time | accepted | `PowerBudget.tryClaim`, Tasks 6.2, 7.4 |
| C2 a print can be sent inside a block | accepted | `boundaries`, `BlockSchedule.nextBoundary`, timers in 7.3, re-check in 7.4 |
| C3 hardware waits inside the serial loop | accepted | decision runs (7.3) and `DispatchJob` per printer (7.4) |
| C4 no measuring state | accepted | `{ kind: 'measuring' }`, `readyForDispatch`, Tasks 2.0, 7.1, 7.4 |
| C5 stale "plate cleared" after a reconnect | accepted with the owner's stronger rule | H11: any reconnect latches a printer that is not printing; spec 4.1.4 changes |
| I1 dispatcher precondition vs `heating` | accepted | `readyForCommand`, `heating_by_hand`, Task 7.4 |
| I2 input builder too light | accepted | Task 7.1 strong, one test per state |
| I3 heaters off on someone else's print | accepted | `heatersOff` and `cancelPreheat` guarded, Task 7.4 |
| I4 pre-heat without timeout, refusal of `startPrint` | accepted | Task 7.4 |
| I5 events nobody raises | accepted | hooks `plateCleared`, `printEnded`, `powerFreed`, block boundaries, Task 7.3 |
| I6 the write guard guards the wrong thing | accepted | `WriteGuard` with parameter checks, Task 6.3 |
| I7 farm-wide visit with two locations | superseded by the owner | H4, Task 0.6 |
| I8 H6 contradicts the spec's example | accepted (owner) | H6, Task 4.5 |
| I9 H24 erases a drop-in's round | accepted (owner) | H24, Task 3.1 |
| I10 at-risk set flaps | accepted (owner) | H16, Task 5.9 |
| I11 replay past the presence horizon | accepted | presence expanded to the horizon, Tasks 2.0, 7.1, 5.9 |
| I12 "nobody tomorrow" leaves the staffed hours | accepted (owner) | H3, Tasks 2.3, 2.4 |
| I13 presence of people who may not clear | accepted | `mayOperate`, Tasks 2.3, 7.1 |
| I14 recipients leak through the stream | accepted | Task 4.3 |
| I15 bed plan gaps 3, 5, 7, 8 | accepted | `measuring`, `measurementSkipped`, `preheatAt`, `PowerGate`, `BlockSchedule`; Interfaces table |
| I16 dependencies and parallelism | accepted | Task 2.0 skeleton, the order of work under Phases |
| I17 who subtracts reservations; a restart prints twice | accepted | contract note on `remaining`; H11; Task 7.3 |
| I18 a farm without Spoolman never prints | accepted | manual filament, last known spool, 0 g rule; Tasks 6.3, 6.4 |
| I19 delegation and task sizes | accepted | 2.0, 5.1, 6.4 strong; 4.4 split (4.7); 7.3 split (7.4); 5.5 split (5.6) |
| I20 round announcements in the bot | accepted | Task 3.5 |
| I21 a plate without a profile | accepted | `profileId: string`, Task 5.4 |
| M1 DST test time | accepted | Task 2.1 |
| M2 bot times in the wrong zone | accepted | Task 2.5 |
| M3 exception uniqueness with null | accepted | Task 2.2 |
| M4 setting rows on delete, place permission | accepted | Tasks 0.1, 0.5 |
| M5 grant migrations vs the roles plan | accepted | H34 |
| M6 automatic ends lose the announcement; ended blocks stay open | accepted | Tasks 4.1, 4.7 |
| M7 freeze the plate on confirmation | accepted (owner) | H12 |
| M8 "cancel the next plate" undefined | accepted | `cancelled_by_person`, Tasks 7.3, 7.5 |
| M9 guards before heating only | accepted (owner) | H32, Task 7.4; the pending verdict is backlog |
| M10 default zone UTC | accepted | warnings in Tasks 0.4, 2.6 |
| M11 `rounds` rebuilds on telemetry | accepted | Task 3.3 |
| M12 "works at" grows without end | accepted (owner) | H27, 8 weeks and pruning |
| M13 spec cases without a test | accepted | Task 5.5 |
| M14 bulk clears across locations; the stored key | accepted | Tasks 0.1, 0.2 |
| M15 bed temperature clamp, Ukrainian texts, presence visibility, source location | accepted; presence visible to `printers.view` **[default]** | Tasks 7.4, 1.1, 2.4, 6.1 |
| Declined to judge: file hash on upload | resolved | an upload is skipped when the manager's record for the path shows the same version, size and time (M2b 3.2); the record keeps the hash; Task 7.4 |
| Declined to judge: `idle_timeout` on forks | deferred | the pre-heat timeout and the "target dropped" rule cover it either way |
| Declined to judge: forecast cost at 50 printers | deferred | the budget test of Task 5.9 grows to 50 printers once the simulation has a farm that size |

Backlog items the owner raised while going through the defaults (recorded by the parent session):
chat bindings to a location or printers; every "drop by" UI asks for how long; a UI for the walk
after a restart latch; the notification grouping window renamed and per person; a history of
decisions; multi-toolhead spools; a bed mesh picture like Fluidd's; a warning when an idle printer
keeps heaters or motors on past a threshold.

## Self-review notes

- Spec coverage: sections 2 to 13 of the scheduler spec map to tasks above; 14 (failure modes) is
  covered by H11, H13, H14, H16 and Review Focus; 16.1 to 16.4 are decided in Tasks 3.1, 5.9, 7.6 and
  the mockup steps. Spec 4.3.7 (balanced kits, part by part) is a ranking key in Task 5.5's
  `compareOptions` once M2c gives `partsOrder`; its test `balanced kits prefer the part the kit lacks`
  goes into Task 5.5 when Phase 7 starts.
- Names used in more than one task: `SchedulerInput`, `Decision`, `BlockedStretch`, `BlockSchedule`,
  `Presence`, `Round`, `RoundValues`, `Dispatcher`, `DispatchJob`, `ReservationStore`,
  `resolveSetting`, `blockAllowsMeasurement`, `runMeasurement`, `preheatSentAt`, `tryClaim`,
  `readyForCommand`. Each appears with the same spelling and type throughout.
- The spec changes the owner approved here (4.1.4, the farm block's zone, the new settings, the
  frozen confirmation, the reminders rule, the measure decision) are in the `docs(spec)` commit next
  to this plan.
