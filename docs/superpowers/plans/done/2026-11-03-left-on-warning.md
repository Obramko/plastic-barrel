# A printer left on: design and plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A printer with no print running or paused that keeps a heater on or its stepper motors
powered for longer than a threshold shows a warning on the farm page and the printer page, and sends
one notification. Someone forgot to switch it off after manual work. The warning goes away by itself
once everything is off or a print starts. The manager never switches anything off.

**Architecture:** The Moonraker adapter subscribes to Klipper's `stepper_enable` object and reports
one new snapshot field, `steppersEnabled`. A pure function in core says whether a snapshot shows a
printer left on. The farm keeps, in memory, since when each printer has been left on, and opens or
closes a new warning condition `left_on` through the existing `WarningTracker` and printer log, the
way the light service opens `light_stuck_on`. The threshold is a new catalog setting
`leftOnWarnMin` (farm, model, profile, printer). The farm checks it on every snapshot and on its
existing 15-second timer, because a printer that only holds its motors sends no updates. Design and
plan share this file because the task is small (contributor agent workflow design, "What can become
an issue"). Backlog item F55.

**Tech Stack:** TypeScript, Vitest, React with Lingui, the Moonraker simulator.

**Spec:** this file and {4.13.3}, {4.13.6} and {9.4b} of
`docs/superpowers/specs/2026-10-25-farm-manager-design.md` (amended with this plan). Background:
spec 4.13.4 (how a warning opens, notifies once and closes), the notification cleanup design
(`2026-10-30-notification-cleanup-design.md`, section 1.3: a `printer_warning` closes with
`warning_cleared`), Klipper's status reference for `stepper_enable` (`steppers["<stepper>"]` is true
while that stepper is enabled).

**Checked against main at:** `58456d4`

**Blocked by:** the issue of `docs/superpowers/plans/done/2026-11-03-group-chat-only-notifications.md`,
which lets a notification stay out of private chats.

## Global Constraints

- Write the failing test first.
- Tests use the fake adapter, the memory store and the fake clock in core, the Moonraker simulator in
  the adapter tests, and the web test helpers. They never talk to a real printer.
- The manager stays read-only here: no command goes to a printer. Do not add a write, a G-code or a
  call to the write guard.
- `Date.now()` and `new Date()` are rejected in package sources (Biome plugin
  `tools/biome/no-direct-time.grit`). The time comes from the farm's `Clock`.
- `tsconfig.base.json` sets `exactOptionalPropertyTypes`: the new snapshot field is required and
  nullable, not optional.
- No migration: settings live in key-value tables, and `printer_log.condition` is free text.
- Never edit `packages/sdk/openapi.json`, `packages/sdk/src/schema.d.ts` or the message catalogs by
  hand. Run `pnpm api:generate` and `pnpm i18n:extract`, then fill in the Ukrainian `msgstr` of each new
  message with the exact text from "Texts".
- The Ukrainian UI addresses people with «ви».
- Examples use cats and cat toys. No Russian. Commits end with the `Co-Authored-By` trailer
  (`AGENTS.md`). Every decision the owner gives is written into "Rulings" with a link to the comment.

## Scope

- `packages/core/src/printer.ts`, `packages/core/src/adapter.ts` (`emptySnapshot`),
  `packages/core/src/health.ts`, `packages/core/src/left-on.ts` (new),
  `packages/core/src/left-on.test.ts` (new), `packages/core/src/farm.ts`,
  `packages/core/src/farm.test.ts`, `packages/core/src/settings.ts`,
  `packages/core/src/settings.test.ts`, `packages/core/src/printer.test.ts`,
  `packages/core/src/adapter.test.ts`
- `packages/adapter-moonraker/src/adapter.ts`, `packages/adapter-moonraker/src/normalize.ts`,
  `packages/adapter-moonraker/src/adapter.test.ts`, `packages/adapter-moonraker/src/normalize.test.ts`
- `packages/moonraker-sim/src/sim.ts`, `packages/moonraker-sim/src/sim.test.ts`, `tools/dev-sim/sim.ts`
- `packages/api/src/schemas.ts`, `packages/api/src/routes/settings.ts`,
  `packages/api/src/routes/settings.test.ts`
- `packages/ext-telegram/src/messages.ts`, `packages/ext-telegram/src/messages.test.ts`
- `packages/web/src/app/ownSettings.ts`, `packages/web/src/features/settings/texts.ts`,
  `packages/web/src/features/settings/FarmSettingsView.tsx`,
  `packages/web/src/features/settings/OwnSettingsFields.tsx`,
  `packages/web/src/features/notifications/kinds.tsx`,
  `packages/web/src/features/printer/HealthPanel.tsx`
- Web tests: `packages/web/src/features/settings/Settings.test.tsx`,
  `packages/web/src/features/printer/PrinterSettings.test.tsx`,
  `packages/web/src/features/models/PrinterModels.test.tsx`,
  `packages/web/src/features/printer/PrinterPage.test.tsx`,
  `packages/web/src/features/notifications/Notifications.test.tsx`
- Web snapshot literals, only to add `steppersEnabled: null`: `packages/web/src/test/fixtures.ts`,
  `packages/web/src/features/farm/attention.test.ts`,
  `packages/web/src/features/farm/FarmDisplay.test.tsx`,
  `packages/web/src/features/farm/FarmOverview.test.tsx`,
  `packages/web/src/features/farm/PrinterTile.test.tsx`,
  `packages/web/src/features/farm/WarningMark.test.tsx`,
  `packages/web/src/features/printer/PrinterPage.test.tsx`
- Regenerated: `packages/sdk/openapi.json`, `packages/sdk/src/schema.d.ts`,
  `packages/web/src/i18n/locales/en/messages.po`, `packages/web/src/i18n/locales/uk/messages.po`

## What happens at `58456d4`

- The snapshot (`PrinterSnapshot`, `packages/core/src/printer.ts`, line 89) has every heater with its
  `target` (bed, extruders and `heater_generic` heaters such as a chamber, `heaterKind` in
  `packages/adapter-moonraker/src/normalize.ts`, line 123), but nothing about the stepper motors.
- An idle printer with a heater target above zero is in the technical state `heating`
  (`technicalState`, `printer.ts`, line 194), which looks the same as a printer warming up for a print.
  Nobody is told when it stays that way.
- The adapter subscribes to a fixed list of Klipper objects after Klipper is ready
  (`#onReady`, `adapter.ts`, line 756). `stepper_enable` is not among them. Klipper loads that object
  whenever a stepper is defined; `steppers` maps each stepper name (`stepper_x`, `extruder` and so on)
  to whether it is enabled.
- Warnings: `WARNING_CONDITIONS` (`packages/core/src/health.ts`, line 97) lists every condition with
  its source. Snapshot-detected ones go through `detectWarnings` and `WarningTracker.update`. Two are
  opened and closed by their owner instead: `bed_out_of_level` and `light_stuck_on`. The farm's
  `setLightStuck` (`farm.ts`, line 661) is the pattern to follow: `store.addWarning`,
  `entry.warnings.open`, `#publish`, then `#notify(entry, 'printer_warning', condition)`; closing is
  `entry.warnings.close`, `store.clearWarning` and `#publish`.
- `#publish` (`farm.ts`, line 1835) settles the printer's notifications: a `printer_warning` whose
  condition has no open warning left closes with `warning_cleared` (`settlePrinter`,
  `packages/core/src/notification-closing.ts`). Open warnings survive a restart (`farm.start`, line
  544, reads `store.openWarnings()` into each `WarningTracker`).
- A timer runs every `holdCheckMs` (15 seconds by default, `farm.ts`, line 569) and calls, among
  others, `notifyOffline` (line 1361), which reports printers that stayed unreachable for
  `offlineNotifyMin`. That is the pattern for a time-based check.
- `offlineNotifyMin` (`packages/core/src/settings.ts`, line 415) is a catalog setting: farm, model,
  profile, printer (`CATALOG`, line 323). The API lists it in `packages/api/src/routes/settings.ts`
  (lines 248, 522, 580, 647). The web shows it on the farm settings page (`FarmSettingsView.tsx`, line
  166) and in every "Own settings" form (`OwnSettingsFields.tsx`; `OWN_SETTING_KEYS` in
  `packages/web/src/app/ownSettings.ts`).
- The simulator (`packages/moonraker-sim/src/sim.ts`, `defaultObjects`, line 303) has no
  `stepper_enable` object.

## Design

### When a printer is left on

A snapshot shows a printer **left on** when all of these hold:

1. it is online and Klipper is ready (otherwise its readings are stale, and the answer is "cannot
   tell");
2. its job is neither `printing` nor `paused` (`standby`, `complete`, `cancelled` and `error` all
   count: a plate that waits to be cleared with a hot bed is left on too);
3. any heater has a `target` above 0, whatever its kind: bed, extruder, chamber or any other
   `heater_generic` **[default]** (question 1), or `steppersEnabled` is true.

A printer in any mode counts, out of service included. A pre-heat the farm started itself counts like
any other heater target **[default]** (question 2): a pre-heat is followed by its print within
`preheatMin`, so one that lasts the whole threshold is a problem of its own.

The manager never switches a heater or a motor off (ruling 1). Above all it must never cut the motors
of a paused print: a printer paused because its filament ran out holds its motors on so the head keeps
its position, and switching them off ruins the print. A paused job is therefore never left on, however
long the pause, and nothing here sends a command. Klipper's own `idle_timeout` usually switches an idle
printer off after 10 minutes; this warning matters where that timeout is longer or runs other G-code.

### Snapshot and adapter

In `packages/core/src/printer.ts`, on `PrinterSnapshot`:

```ts
/**
 * Whether any stepper motor is powered (Klipper's `stepper_enable`); null when the printer does not
 * say. A powered motor holds its position, so it is on even when nothing moves.
 */
steppersEnabled: boolean | null;
```

`emptySnapshot` (`packages/core/src/adapter.ts`) sets it to null.

Moonraker adapter:

- `#onReady` subscribes `stepper_enable: ['steppers']` when `printer.objects.list` names
  `stepper_enable`.
- `toSnapshot` sets `steppersEnabled` to true when `status.stepper_enable.steppers` is an object with
  any value `true`, false when it is an object with none, and null when the object or the field is
  missing or not an object.

The API's snapshot schema (`packages/api/src/schemas.ts`, next to `filamentSensors`, line 459) gets
`steppersEnabled: Nullable(Type.Boolean({ description }))` with the description: "Whether any stepper
motor is powered, which holds it in place; null when the printer does not report it."

Simulator: `defaultObjects` gets
`stepper_enable: { steppers: { stepper_x: false, stepper_y: false, stepper_z: false, extruder: false } }`
and a method `setSteppersEnabled(enabled: boolean)` that sets every stepper to `enabled` through
`setStatus`. In `tools/dev-sim/sim.ts` the idle printer (port 17103) calls `setSteppersEnabled(true)`,
as if someone homed it and walked away; the header comment says so.

### The check in core

New file `packages/core/src/left-on.ts`:

```ts
/** Whether the snapshot shows a printer left on (spec 4.13.6); null when it cannot tell. */
export function isLeftOn(snapshot: PrinterSnapshot): boolean | null

export interface LeftOnStep {
  /** Since when the printer has been left on, as it should be kept; null when it is not. */
  since: Date | null;
  /** What to do with the `left_on` warning. */
  action: 'open' | 'close' | null;
}

/**
 * One step of the left-on check. `leftOn` is `isLeftOn` of the latest snapshot, `open` whether the
 * warning is open now, `thresholdMin` the printer's `leftOnWarnMin` (0 turns the check off).
 */
export function stepLeftOn(input: {
  since: Date | null;
  open: boolean;
  leftOn: boolean | null;
  now: Date;
  thresholdMin: number;
}): LeftOnStep
```

Rules of `stepLeftOn`, in order:

1. `thresholdMin` is 0: `since` null; `close` if open.
2. `leftOn` is null: nothing changes (`since` and the warning stay as they are).
3. `leftOn` is false: `since` null; `close` if open.
4. `leftOn` is true: `since` is the old `since`, or `now` when it was null. When the warning is not
   open and `now - since >= thresholdMin` minutes: `open`.

The time is kept in memory only **[default]** (question 3): after a restart it counts again from the
first snapshot that shows the printer left on. A warning already open stays open across the restart
and does not notify again.

### The warning

`packages/core/src/health.ts`:

- `WarningCondition` gets `'left_on'`, with a comment: a printer with no print that keeps a heater or
  its motors on for `leftOnWarnMin` (spec 4.13.6); the farm opens and closes it.
- `WarningSource` gets `'idle'`; no snapshot detection lists it, so `WarningTracker.update` never
  clears it, as with `bed` and `light`.
- `WARNING_CONDITIONS.left_on = { severity: 'warning', source: 'idle', notifies: true, quiet: false, shown: true }`.
  `subject`, `message` and `value` are null.

`packages/core/src/farm.ts`:

- `Entry` gets `leftOnSince: Date | null`, null when the entry opens and when it is reloaded.
- A private `#stepLeftOn(entry)` reads `isLeftOn(entry.snapshot)`, whether `entry.warnings.list()`
  has a `left_on`, the clock and `this.#settings(entry).leftOnWarnMin.value`, applies `stepLeftOn`,
  stores `since`, and opens or closes the warning exactly as `setLightStuck` does (open: `addWarning`,
  `warnings.open`, `#publish`, `#notify(entry, 'printer_warning', 'left_on')`; close:
  `warnings.close`, `clearWarning`, `#publish`). A storage error goes to `#hookError(error,
  'printer-log')`, and the warning stays unopened so the next step tries again.
- `#onSnapshot` calls it after `#trackWarnings`, skipped for a retired entry.
- A public `checkLeftOn()`, like `notifyOffline`, runs `#stepLeftOn` for every entry through
  `#enqueue`; the `holdCheckMs` timer in `start` calls it with the others. Its doc comment says why: a
  printer that only holds its motors sends no snapshots.
- A changed threshold (farm settings or an override) applies at the next step, at most one timer tick
  later. No extra code.

### The setting

`packages/core/src/settings.ts`: `leftOnWarnMin: number` on `Settings`, in `PrinterSettingKey`, and

```ts
leftOnWarnMin: {
  type: { kind: 'integer', minimum: 0, maximum: 1440 },
  default: 30,
  scopes: CATALOG,
},
```

with the doc comment: "How long a printer with no print may keep a heater or its motors on before it
is reported left on, in minutes; 0 turns the check off (spec 4.13.6)."

Default 30 minutes (ruling 6; 60 when first built); range 0 to 1440 (a day) **[default]** (question 4).

The API route lists it next to `offlineNotifyMin` in all four places, with the description: "How long
a printer with no print running or paused may keep a heater or its stepper motors on before it is
reported left on, in minutes; 0 turns the check off. The manager only reports it; it switches nothing
off."

### Texts

| Where | English | Ukrainian |
|---|---|---|
| Notification and the warning in the centre (`kinds.tsx`, `warnings`) | No print, but a heater or the motors are on | Немає друку, але ввімкнено нагрівач або мотори |
| Printer page and log (`HealthPanel.tsx`, `useWarningText`) | No print, but a heater or the motors are on | Немає друку, але ввімкнено нагрівач або мотори |
| Telegram (`messages.ts`, `WARNINGS`, after "Mittens: ") | no print, but a heater or the motors are on | немає друку, але ввімкнено нагрівач або мотори |
| Setting label (`texts.ts`, `leftOnLabel`) | Report a printer left on after (minutes) | Сповіщати про ввімкнений без друку принтер через (хвилини) |
| Setting help on the farm page (`texts.ts`, `leftOnHelp`) | A printer with no print running or paused that keeps a heater or its motors on this long is reported, in case someone forgot to switch it off. The manager switches nothing off itself. 0 turns the check off. | Якщо на принтері немає друку чи паузи, а нагрівач або мотори лишаються ввімкненими стільки часу, ви отримаєте сповіщення: можливо, принтер забули вимкнути. Сам менеджер нічого не вимикає. 0 вимикає перевірку. |

All texts are **[default]** (question 5). The "Own settings" forms reuse the label and the existing
"Empty uses the … value" line; they need no new text.

Example. Whiskers homes Socks at 14:00 to swap a nozzle, heats the extruder to 220 °C, and leaves for
lunch. Socks' Klipper idle timeout is set to two hours. At 15:00 Socks reads "No print, but a heater or
the motors are on" on its tile and its page, and the farm's group chat gets "Socks: no print, but a
heater or the motors are on"; nobody's private chat does. Whiskers comes back at 15:20 and sends `M84` and `TURN_OFF_HEATERS`. The next snapshot
shows nothing on: the warning closes, the notification closes with "the warning cleared", and the log
reads "From 15:00 to 15:20".

### Recipients

Everyone sees the notification in the app, and in the chats only the group chats get it (ruling 2):
the farm calls `#notify(entry, 'printer_warning', 'left_on', null, { toPrivateChats: false })`, so the
notification has `recipientIds: null`, `toGroupChats: true` and `toPrivateChats: false`. Operators who
only clear plates are not woken by it; anyone who wants every event follows the group chat. Once a
permission to control printers exists, it goes to the people who hold it (backlog {12.4bg}).

## Order and other issues

- Blocked by the group-chat-only issue (`2026-11-03-group-chat-only-notifications.md`): it adds
  `toPrivateChats` and the optional audience of `#notify`.
- No open issue touches the same lines. #96 (a runout pause across a restart) and the pause
  notification plan (`2026-11-03-pause-notification.md`) also edit `printer.ts` and `farm.ts`, in other
  places; whichever merges second rebases.
- #84 (resolve several settings in one walk) touches settings resolution; `leftOnWarnMin` is an
  ordinary catalog setting and needs nothing from it.

## Questions for the owner

Where a task depends on an answer below, the agent first looks in the issue for the owner's answer. If
there is none, it builds the **[default]**. A new question that comes up while building goes to the
issue, and the agent waits.

1. Which heaters count? Default: every heater with a target, the chamber included. A chamber left at
   60 °C overnight wastes power like a bed does. Recommended: all.
2. Does the farm's own pre-heat count? Default: yes, with no exception. It lasts `preheatMin`
   (10 minutes by default) before the print starts; one that runs for the whole threshold is a fault.
   Recommended: yes.
3. Is the time since the printer was left on kept across a restart? Default: no, in memory. After a
   restart the count starts again, so the warning may come up to one threshold later than it would
   have. Recommended: in memory.
4. The range of `leftOnWarnMin`. Default: 0 to 1440 minutes, 30 by default, 0 turns the check off for
   a printer that is a test bench. Recommended as given.
5. The texts in "Texts". Recommended as given.

## Tasks

### Task 1: The motors in the snapshot

**Delegate:** sonnet. A new subscribed object in the adapter, a field read in `toSnapshot`, a
simulator helper, and the field added to every snapshot literal; the reading rules are spelled out.

**Files:**
- Modify: `packages/core/src/printer.ts`, `packages/core/src/adapter.ts`,
  `packages/adapter-moonraker/src/adapter.ts`, `packages/adapter-moonraker/src/normalize.ts`,
  `packages/moonraker-sim/src/sim.ts`, `tools/dev-sim/sim.ts`, `packages/api/src/schemas.ts`
- Test: `packages/adapter-moonraker/src/normalize.test.ts`, `packages/adapter-moonraker/src/adapter.test.ts`,
  `packages/moonraker-sim/src/sim.test.ts`
- Modify (only `steppersEnabled: null` in snapshot literals): the core tests that build a full
  `PrinterSnapshot` (`printer.test.ts`, `adapter.test.ts`) and the web files listed in "Scope"
- Regenerated: `packages/sdk/openapi.json`, `packages/sdk/src/schema.d.ts`

- [ ] **Step 1: Failing tests** in `normalize.test.ts`, inside `describe('toSnapshot')`:
  - `reports powered steppers when any stepper is enabled` (`stepper_enable: { steppers: { stepper_x: false, extruder: true } }`: `steppersEnabled` is true)
  - `reports no powered steppers when none is enabled` (all false: false)
  - `says nothing about the steppers when the printer does not report them` (no `stepper_enable`, and
    `stepper_enable: { steppers: null }`: null both times)
- [ ] **Step 2: Failing tests** in `adapter.test.ts`, next to `subscribes to the probed matrix only`
  (line 213), against the simulator:
  - `subscribes to the stepper enable state and follows it` (after ready, the snapshot has
    `steppersEnabled: false`; `sim.setSteppersEnabled(true)`; the next snapshot has true)
  - `reports no stepper state when Klipper lists no stepper_enable` (the simulator's object list
    without `stepper_enable`, as the existing tests remove objects: `steppersEnabled` is null)
- [ ] **Step 3: Failing test** in `sim.test.ts`: `switches every stepper on and off together`
  (`setSteppersEnabled(true)`, then a query of `stepper_enable` gives every stepper true).
- [ ] **Step 4: Run** `pnpm exec vitest run packages/adapter-moonraker packages/moonraker-sim`.
  Expected: FAIL.
- [ ] **Step 5: Implement** "Snapshot and adapter": the field, `emptySnapshot`, the subscription,
  `toSnapshot`, the simulator object and helper, the dev-sim line and its comment, and the API schema
  field. Add `steppersEnabled: null` to the snapshot literals until `pnpm typecheck` passes.
- [ ] **Step 6: Run** `pnpm api:generate`, the command of Step 4, `pnpm exec vitest run packages/core`
  and `pnpm typecheck`. Expected: PASS.
- [ ] **Step 7: Commit** `feat(adapter-moonraker): report whether the stepper motors are powered`.

### Task 2: The left-on check

**Delegate:** sonnet. A pure function with four rules, a new warning condition, a setting, and farm
wiring that copies `setLightStuck` and `notifyOffline`.

**Files:**
- Create: `packages/core/src/left-on.ts`, `packages/core/src/left-on.test.ts`
- Modify: `packages/core/src/health.ts`, `packages/core/src/settings.ts`, `packages/core/src/farm.ts`,
  `packages/core/src/index.ts` (re-export `left-on.ts` with the others)
- Test: `packages/core/src/settings.test.ts`, `packages/core/src/farm.test.ts`

- [ ] **Step 1: Failing tests** in `left-on.test.ts`, `describe('isLeftOn')`, with a snapshot built
  from `emptySnapshot('online')`, `klippy: 'ready'`:
  - `is left on with a heater target and no print` (bed target 60, job `standby`: true; the same with
    job `complete`: true)
  - `counts a chamber like any other heater` (a heater of kind `other`, target 45: true)
  - `is left on with powered motors and every heater off` (`steppersEnabled: true`: true)
  - `is not left on while a print runs or pauses` (target 60 with job `printing`, then `paused`: false)
  - `is not left on with every heater at 0 and the motors off or unknown` (`steppersEnabled` false,
    then null: false)
  - `cannot tell while offline or Klipper is not ready` (`connection: 'unreachable'`, then
    `klippy: 'startup'`: null)
- [ ] **Step 2: Failing tests** in `left-on.test.ts`, `describe('stepLeftOn')`, with the threshold at
  60 and `now` from `new Date('2026-11-03T14:00:00Z')` in the test file:
  - `starts counting when the printer is first left on` (`since` becomes `now`, no action)
  - `opens the warning once the threshold has passed` (since 14:00, now 14:59:59: no action; 15:00:
    `open`)
  - `does not open it twice` (open already, 16:00: no action, `since` kept)
  - `closes it and stops counting when nothing is on any more` (`leftOn` false: `close`, `since` null)
  - `keeps everything while it cannot tell` (`leftOn` null with open and `since` set: unchanged)
  - `turns the check off with a threshold of 0` (open: `close`, `since` null; left on: no action)
- [ ] **Step 3: Failing tests** in `settings.test.ts`, next to the `offlineNotifyMin` ones: the default
  is 60, 1441 and -1 are refused, and a printer override wins over its model's (follow the existing
  `offlineNotifyMin` override test).
- [ ] **Step 4: Failing tests** in `farm.test.ts`, a new `describe('a printer left on')` after
  `describe('printer warnings')` (line 1506). A local helper builds `online('standby')` with a bed
  heater at target 60. Use `setup`, `farm.setFarmSettings({ leftOnWarnMin: 60 })`, `clock.advance` and
  `farm.checkLeftOn()`:
  - `warns once when a printer stays left on for the threshold`: push the hot snapshot; advance 59
    minutes, `checkLeftOn`: no `printer_warning`; advance 1 minute, `checkLeftOn` twice: one
    `printer_warning` with reason `left_on`, `recipientIds` null, `toGroupChats` true and
    `toPrivateChats` false, and `farm.view('a')?.warnings` has one `left_on`.
  - `warns about powered motors without any new snapshot`: push a snapshot with every heater at 0 and
    `steppersEnabled: true`, advance 60 minutes, `checkLeftOn`: the warning opens.
  - `closes the warning and its notification once everything is off`: after it opened, push a
    snapshot with nothing on; the store's warning is cleared and the notification's `closedReason` is
    `warning_cleared`.
  - `starts again from zero after the printer was switched off`: left on for 50 minutes, off, on again
    for 50 minutes: no warning.
  - `does not warn while a print runs`: `online('printing')` with target 60 for two hours: none.
  - `keeps counting while the printer is offline for a moment`: left on, an `unreachable` snapshot
    after 30 minutes, online and left on again, `checkLeftOn` at 60 minutes: the warning opens.
  - `does not warn with a threshold of 0`: two hours left on: none.
  - `keeps an open warning across a restart without a second notification`: `setup` with
    `store.log` holding an open `left_on` for `a` (as `does not raise a warning again after a restart`,
    line 1615, does); push the hot snapshot and advance two hours: no new
    notification, the warning still open.
- [ ] **Step 5: Run** `pnpm exec vitest run packages/core/src/left-on.test.ts packages/core/src/settings.test.ts packages/core/src/farm.test.ts`.
  Expected: FAIL.
- [ ] **Step 6: Implement** "The check in core", "The warning" and "The setting" (core only). Add
  `checkLeftOn` to the timer in `start`.
- [ ] **Step 7: Run** the same command, `pnpm exec vitest run packages/core` and
  `pnpm --filter @plastic-barrel/core typecheck`. Expected: PASS. `pnpm typecheck` may fail in api and
  web until Task 3 and Task 4.
- [ ] **Step 8: Commit** `feat(core): warn about a printer left on with no print`.

### Task 3: The setting in the API

**Delegate:** haiku. One setting entry in four lists of one file, a test line, and regenerated files.

**Files:**
- Modify: `packages/api/src/routes/settings.ts`, `packages/api/src/schemas.ts`
- Test: `packages/api/src/routes/settings.test.ts`
- Regenerated: `packages/sdk/openapi.json`, `packages/sdk/src/schema.d.ts`

- [ ] **Step 1: Failing test** in `settings.test.ts`: where the test reads the farm settings and their
  defaults, `leftOnWarnMin` is 30; a `PATCH` with 1441 is refused with 400.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/api/src/routes/settings.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the four entries of "The setting" in `settings.ts`. In `schemas.ts`, the
  printer log's `condition` description names `left_on`: "`left_on` is a printer with no print that
  kept a heater or its motors on for `leftOnWarnMin` minutes."
- [ ] **Step 4: Run** `pnpm api:generate`, the command of Step 2 and `pnpm exec vitest run packages/api`.
  Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): add the left-on threshold to the settings`.

### Task 4: Texts in the web and Telegram

**Delegate:** sonnet. A field in two existing forms, two text maps, catalogs and tests; no new
component or layout.

The field is one more `NumberField` in an existing group, in the same pattern as `offlineNotifyMin`.
It needs no new design; if the `better-design` MCP is available, check the farm settings page and the
printer's "Own settings" against its review rules once the field is in.

**Files:**
- Modify: `packages/web/src/app/ownSettings.ts`, `packages/web/src/features/settings/texts.ts`,
  `packages/web/src/features/settings/FarmSettingsView.tsx`,
  `packages/web/src/features/settings/OwnSettingsFields.tsx`,
  `packages/web/src/features/notifications/kinds.tsx`,
  `packages/web/src/features/printer/HealthPanel.tsx`, `packages/ext-telegram/src/messages.ts`
- Test: the web tests and `packages/ext-telegram/src/messages.test.ts` listed in "Scope"
- Regenerated: both message catalogs

- [ ] **Step 1: Failing tests:**
  - `Settings.test.tsx`: `shows the left-on threshold on the farm settings page` (the field "Report a
    printer left on after (minutes)" reads 60 and saves 90).
  - `PrinterSettings.test.tsx`, next to the offline field (line 228): the printer's own field has the
    placeholder `60` and the description "Empty uses the farm value: 60 minutes."
  - `PrinterModels.test.tsx`: the model form shows the field; add `leftOnWarnMin: null` to the `own`
    and `ownProfile` literals (lines 54 and 62) and to the one in `PrinterSettings.test.tsx` (line 71).
  - `PrinterPage.test.tsx`: an open `left_on` warning reads "No print, but a heater or the motors are
    on".
  - `Notifications.test.tsx`: a `printer_warning` with reason `left_on` reads the same.
  - `messages.test.ts`, in `says what a printer warning is about, in both languages`: `left_on` in
    English and Ukrainian, as in "Texts".
- [ ] **Step 2: Run** `pnpm exec vitest run packages/web packages/ext-telegram/src/messages.test.ts`.
  Expected: FAIL.
- [ ] **Step 3: Implement** "Texts": `leftOnWarnMin` in `OwnSettingKey` and `OWN_SETTING_KEYS`, in
  `TimingKey` and as a third field of `OwnSettingsFields`, the farm field after the offline one in
  `FarmSettingsView`, `leftOnLabel` and `leftOnHelp` in `texts.ts`, the `left_on` entries in
  `kinds.tsx`, `HealthPanel.tsx` and `messages.ts`.
- [ ] **Step 4: Run** `pnpm i18n:extract`, then fill in the Ukrainian `msgstr` of the new messages
  with the texts above, then `pnpm i18n:check`.
- [ ] **Step 5: Run** the command of Step 2 and `pnpm typecheck`. Expected: PASS.
- [ ] **Step 6: Commit** `feat(web): show and set the left-on warning`.

### Task 5: The full check

**Delegate:** haiku. Commands only.

- [ ] **Step 1:** Run `pnpm check`. Expected: it passes.
- [ ] **Step 2 (optional, say in the pull request whether you did it):** with `pnpm db:up`,
  `pnpm dev:sim`, `pnpm dev:server` and `pnpm dev:web`, add the third simulated printer
  (`http://localhost:17103`, API key `dev-key`) and set its own "Report a printer left on after" to 1.
  Its motors are powered, so within about a minute its tile shows the warning and a notification
  arrives. Never point the stack at a real printer.

## Review Focus

- Nothing is sent to a printer: no write, no G-code, no write guard.
- A paused job is never left on, so a runout pause that holds its motors never warns.
- The notification has `toPrivateChats: false`; the app and the group chats get it.
- `isLeftOn` returns null, not false, for a stale snapshot, so a dropped connection neither closes the
  warning nor resets the count.
- The timer path: a printer that sends no snapshots still gets its warning.
- The warning opens and notifies once, closes on the first snapshot with nothing on, and an open one
  survives a restart without a second notification.
- `leftOnWarnMin` of 0 closes an open warning and opens none.
- Ukrainian texts use «ви» and match "Texts"; the catalogs are regenerated, not edited, apart from the
  new `msgstr` lines.

## Rulings

The owner ruled on these on 2026-11-03, before the issue was posted, and left the other defaults as
they are:

1. The manager never switches anything off, and above all never the motors of a paused print: cutting
   them on a runout pause has already ruined a print. Only a person does that.
2. Everyone sees the warning in the app; in the chats only the group chats get it, not the private
   chats. Operators who now and then clear plates and start prints have nothing to do with it; it is
   for the people who look after the printers. Once a permission to control printers online exists
   (start, stop, pause, temperatures, moves and so on), it goes to the people who hold it (backlog
   {12.4bg}).

Decisions made while building, against `main` at `543c0eb`, for the owner to confirm:

3. The `left_on` log line is tested in `HealthPanel.test.tsx`, where the panel's other log entries are
   tested, not in `PrinterPage.test.tsx`.
4. `POST /api/printers/:id/heaters-off` came after this plan. A printer with stray heat counts as left on
   like any other, and whoever reads the warning can switch the heaters off with that button. The
   manager still switches nothing off by itself.

The pull request adds its own rulings here, each with a link to the owner's comment.

The owner ruled on these on 2026-11-07, after the warning shipped:

5. The warning reaches the group chats for a printer out of service too, even one under repair. Its
   notification stays open until the warning closes, and removing or archiving the printer closes it
   as usual. Every other notification of such a printer still closes with `printer_removed`.
6. `leftOnWarnMin` is 30 minutes by default, not 60.
