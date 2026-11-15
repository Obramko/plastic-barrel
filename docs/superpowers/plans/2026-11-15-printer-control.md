# Printer Control and Maintenance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended)
> or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`)
> syntax for tracking.

**Goal:** People pause, resume and cancel prints, set heater targets, home, move, babystep, load and
unload filament, level, calibrate the bed mesh, do a cold pull, save to the config and run allowed macros
from the app and the kiosk, under five new permissions, with the printer taken from the scheduler while
they work on it.

**Architecture:** The core gets the rules: which action a printer takes now (`controlRefusal`), the
bindings and the macro allow-list as catalogue settings, and the switch to manual with its reminder.
The Moonraker adapter gets new typed steps behind the write guard. `packages/api` gets one service,
`PrinterControl`, beside `PrintStarts`, that takes the printer lock, switches the mode, sends the
command and writes the printer log, and the routes. The web app gets icon buttons on the overview, a
"Control" tab and a settings section; the kiosk opens the same panel; the bot gets two buttons.

**Tech Stack:** TypeScript on Node 24, Kysely on PostgreSQL, Fastify with TypeBox, React with React Aria
Components and Lingui, grammY, vitest.

**Spec:** `docs/superpowers/specs/2026-11-15-printer-control-design.md` ("the spec"; bare section
numbers below are its own).

**Where `main` stands (15 November 2026, `80fa418f`):**

- The write guard (`packages/adapter-moonraker/src/write-guard.ts`) knows the steps `set_heater`,
  `heaters_off`, `motors_off`, `home`, `set_pin`, `set_led`, `run_macro`, and the RPCs
  `printer.print.start`, `printer.print.resume`, `printer.emergency_stop`, `printer.restart`,
  `printer.firmware_restart`. The adapter (`adapter.ts`) has `setBedTargets`, `heatersOff`, `home`,
  `resumePrint`, `emergencyStop`, `restart`; the port is `PrinterAdapter` in `packages/core/src/adapter.ts`.
- `PrintStarts` (`packages/api/src/print-start.ts`) holds the per-printer lock (`withLock`), the
  emergency stop, the restart and `heatersOff`, and writes the printer log with
  `printerLog.addEvent(printerId, { condition, subject: by }, at)`. The routes are in
  `packages/api/src/routes/print-start.ts`; refusals such as `heatersOffRefusal`, `resumeRefusal`,
  `emergencyStopRefusal` are in `packages/core/src/printer.ts`.
- `heater_actions` (migration `0097`) records a person's heat with purpose `person`.
- `PrinterMode` is `auto | manual | out_of_service`; `farm.setMode(id, mode)` changes it and a dispatch
  job stops at once when the printer leaves auto (`takenFromScheduler`, `scheduler/dispatch.ts`).
- Permissions and their kiosk flags are in `packages/api/src/permissions.ts` (`PERMISSION_KIOSK`); the
  kiosk route list is pinned by `routes.test.ts`; the built-in roles are seeded by migrations.
- Settings live in `SETTINGS` (`packages/core/src/settings.ts`) with kinds `choice`, `decimal`,
  `integer`, `order`, `text`, `time`; catalogue settings use the scopes `CATALOG`.
- `left_on` is raised by `packages/core/src/left-on.ts`; the bot's texts are in
  `packages/ext-telegram/src/messages.ts`.
- Printer tabs: `packages/web/src/features/printer/printerTabs.ts`; the overview is `PrinterDetail.tsx`,
  the kiosk's printer `features/kiosk/KioskPrinter.tsx`.
- `moonraker-sim` takes `printer.print.cancel` and `printer.gcode.script` but not `printer.print.pause`.
- The highest migration on `main` is `0105-presence-set-by`.

## Global Constraints

- Node 24. One logical change per commit in the format of `CONTRIBUTING.md`, last line
  `Co-Authored-By: Claude <noreply@anthropic.com>`. Copy `.private-terms` into the worktree first.
- Write the failing test first. Domain code reads no system time. Run only the touched tests and
  typecheck; the coordinator runs the full `pnpm check`.
- Name work by capability: "the actions a printer takes now", never by a screen that uses it.
- New tables and columns get `describeTable`; `pnpm docs:schema` after a migration. `pnpm api:generate`
  after route changes. Migration numbers are provisional: take the next free one.
- Every new permission declares its kiosk flag and gets a row in `docs/api/permissions.md`.
- A server you run sets `PB_PRINT_WRITE_HOSTS=127.0.0.1` and talks only to `pnpm dev:sim`.
- UI follows `docs/design/style-guide.md`; the screens were agreed with the owner on 2026-11-15 and
  spec section 12 describes them. Phase 5 builds them as written there.

## Phases

Each phase lands as its own pull request. Phases 1 to 3 have no UI; Phase 4 can follow Phase 3 at once.

### Phase 1: the commands

#### Task 1.1: write guard steps

- [ ] Failing tests in `write-guard.test.ts`: `printer.print.pause` and `printer.print.cancel` pass with
  no parameters and fail with any; `move` passes only for X, Y, Z with a distance from the step list
  (spec 2.6) and a feed rate within limits, wrapped as `SAVE_GCODE_STATE NAME=pb_move`, `G91`,
  `G1 X10 F6000`, `RESTORE_GCODE_STATE NAME=pb_move`; `babystep` passes only for the steps of 2.6;
  `apply_z_offset` passes as `Z_OFFSET_APPLY_PROBE` or `Z_OFFSET_APPLY_ENDSTOP`; `save_config` passes
  only while the guarded printer's job is idle; `level` and `bed_mesh` pass with their fixed names;
  `bound_macro` passes with a listed macro, a temperature within the tool's `max_temp` and a tool
  within the printer's tools, and fails with any other parameter or a non-number; `set_fan` passes for
  the part cooling fan as `M106 S<0-255>` and for a `fan_generic` as `SET_FAN_SPEED FAN=<name>
  SPEED=<0-1>`, and fails for a fan Klipper runs by itself (spec 4.7).
- [ ] `GcodeStep` gains the steps, `stepLine` their lines, `GuardedPrinter` the job state and the tool
  count. `M112` and `SAVE_CONFIG` in a free line stay refused.

#### Task 1.2: adapter and port

- [ ] Failing tests in `adapter.test.ts` against the fake RPC: `pausePrint`, `cancelPrint`,
  `setHeaterTarget`, `setFanSpeed`, `move`, `babystep`, `motorsOff`, `level`, `bedMeshCalibrate`,
  `applyZOffset`, `saveConfig`, `runBoundMacro` send the lines of 1.1; a refused line never reaches the
  RPC.
- [ ] `PrinterAdapter` gains them as optional methods; `macros()` returns the printer's `gcode_macro`
  names with their `description` (from `configfile.settings`), `fans()` the settable fans with their
  speeds, and `savePending()` reads `configfile.save_config_pending` and
  `configfile.save_config_pending_items`.
- [ ] `moonraker-sim` learns `printer.print.pause`, the new lines (`G91`/`G1` moves the toolhead,
  `SET_GCODE_OFFSET` keeps the offset, `SAVE_CONFIG` restarts Klipper) and macros with descriptions.

### Phase 2: the rules

#### Task 2.1: what a printer takes now

- [ ] Failing tests in `packages/core/src/control.test.ts`: `controlRefusal(view, action)` gives the
  table of 2.1 for printing, paused and idle; `offline`, `not_ready`, `start_in_progress` for 2.3;
  `needs_check` only for macros, levelling, the bed mesh and saving (2.4); out of service takes all
  (2.5); `print_writes_off` stays with the API.
- [ ] `ControlAction` lists every action of section 1; `controlState(view)` maps each to `null` or its
  refusal, for `GET …/control`.

#### Task 2.2: bindings and the allow-list

- [ ] Failing tests in `settings.test.ts`: a new kind `macro_binding` (`{ command, tempParam?,
  toolParam? }` or null) and a kind `names` (a list of macro names) resolve over the catalogue scale,
  the lower level replacing the whole value.
- [ ] Settings `loadFilamentMacro`, `unloadFilamentMacro`, `levelMacro`, `bedMeshMacro`,
  `coldPullMacro` (`macro_binding`, default null), `allowedMacros` (`names`, default empty),
  `coldPullHotC` (250), `coldPullColdC` (90), `manualReminderMin` (30), all `CATALOG`; add them to the
  lists in `packages/api/src/routes/settings.ts` where `leftOnWarnMin` appears.
- [ ] `resolveBinding(setting, macros)` (core): the setting when set, else the default of 6.2 from the
  printer's macro and object names, else null. `offeredMacros(allowed, macros)`: the allow-list minus
  the hidden names of 7.2, each marked present or missing (7.4).

#### Task 2.3: the switch to manual

- [ ] Failing tests in `farm.test.ts`: `farm.takeForControl(printerId, actor, action, at)` switches an
  auto printer with no job to manual, records `manualBy` (user, via, at, action) and `lastControlAt`;
  a printing or paused printer keeps its mode; out of service and manual keep theirs but a manual
  printer switched by control updates `lastControlAt`; a person's mode change clears `manualBy`.
- [ ] Migration: `printers.manual_by_user_id`, `manual_via`, `manual_action`, `manual_since`,
  `last_control_at`, so a restart keeps the reminder; `printer_log.user_id` and `printer_log.via` for
  the records of section 9. `describeTable`, `pnpm docs:schema`.
- [ ] `stepManualReminder` (core, like `stepLeftOn`): opens `manual_left` after `manualReminderMin`
  since `lastControlAt` while the printer is manual by control with no job; closes on a mode change or a
  print start; never twice for one switch. `NotificationKind` gains `manual_left`.

### Phase 3: the API

#### Task 3.1: `PrinterControl` and the print actions

- [ ] Failing tests in `packages/api/src/printer-control.test.ts` with fakes: every action takes the
  printer lock, refuses by `controlRefusal`, calls `takeForControl` before the command when the action
  is not a print action, sends the command and writes a printer log entry with the person and the
  channel (9.2); a failure is logged with the printer's answer (9.4); moves and babysteps by the same
  person within a minute extend one entry (9.3).
- [ ] Routes in `packages/api/src/routes/printer-control.ts`: `POST /api/printers/:id/pause`
  (`prints.pause`), `POST …/resume` widened to any pause (`prints.pause`, or `prints.start` at a
  filament change), `POST …/cancel-print` (`prints.cancel`; the run ends `cancelled` with the reason
  `person`, 9.6). Resume heats a nozzle a person switched off during the pause back first (4.6).
- [ ] Migration: the permissions of 10.1 for `operator`, `admin` and `kiosk`, `printers.macros` for
  `admin` only, nothing for API tokens. `PERMISSION_KIOSK` and the kiosk ceiling allow the four.
  `docs/api/permissions.md`.

#### Task 3.2: control and maintenance routes

- [ ] Failing route tests: `PUT /api/printers/:id/heaters/:heater` (`printers.control`; a row of
  `heater_actions` with purpose `person`), `PUT …/fans/:fan` (`printers.control`, any job state, 409
  `unknown_fan`, a `fan_set` log entry merged within a minute), `POST …/home`, `…/move`, `…/motors-off` (`printers.control`,
  or `printers.operate` with no job, 10.3), `…/babystep`; `POST …/maintenance/:action` for
  `load`, `unload`, `level`, `bed_mesh`, `cold_pull_macro` (`printers.maintain`), heating first when the
  binding takes no temperature (6.3) and homing first for levelling and the bed mesh (6.4); a bed mesh
  records a bed measurement with the trigger `manual`; `POST …/save-config` (`printers.maintain`,
  409 `nothing_to_save`).
- [ ] `GET /api/printers/:id/control` (`printers.view`): `controlState`, the resolved bindings, the
  spool's temperature per tool (4.2), the unsaved offset (5.2), the fans with their speeds (4.7) and the
  sections a save would write (6.6). `GET …/macros` and
  `POST …/macros/:name` (`printers.macros`); `GET …/macro-candidates` (`printers.manage`).
- [ ] Kiosk: the routes of the four kiosk permissions get `kiosk: true`; `routes.test.ts` updated.
- [ ] `pnpm api:generate`.

#### Task 3.3: end to end on the simulator

- [ ] `packages/api/src/printer-control.e2e.test.ts`: an idle auto printer homed from the API turns
  manual and the scheduler leaves it; pause, resume and cancel a print; a move during printing answers
  409 `printing`; load filament with a binding that takes a temperature; a babystep during a print, then
  save to the config after it, and Klipper restarts without a check.

### Phase 4: notifications and the bot

- [ ] Failing tests: `manual_left` reaches the person who switched the printer, or the people on site and
  the dispatcher for a kiosk (3.4), and its button returns the printer to auto.
- [ ] The bot puts "Switch off" under `left_on` (heaters and motors, whichever are on;
  `printers.operate`) and "Switch the nozzle off" under the long hot pause (`printers.control`), through
  new channel routes under `/api/channel-links/:channel/:address/printers/:printerId/`. A person
  without the permission gets "You may not do that". Texts in `messages.ts` (en, uk).

### Phase 5: the web app and the kiosk

The screens were agreed with the owner on 2026-11-15; spec section 12 describes each one. Every UI string
goes through the catalog, and every `uk` message uses the formal address. "Cold pull" stays untranslated.

- [ ] Page header (spec 12.1, 12.2): two columns under the name on a computer, the action icons on the
  left and the mode switch with "Printer settings" on the right; stacked on a phone, the stop at the right
  edge. Icons: `Printer` (start, brass), `Pause`, `Play` (resume, brass), `Stop` (cancel), the spool
  button with its menu (load, unload; greyed while printing), a hairline on a computer, `StopSignFilled`
  (emergency stop, `alarm`). Each icon has an `aria-label` and a tooltip. The drawn spool goes into
  `ui/heaterIcons.tsx` beside the nozzle and the bed, and the style guide's Icons list names it. Cancel asks
  with "Keep printing" as the dismiss button; `ConfirmDialog` gains a label for that button.
- [ ] Tab "Control" between "Print" and "History" (`printerTabs.ts`): two columns on a computer (heat and
  fans over maintenance, movement over macros), stacked on a phone in the spec's order with a row of jump
  links at the top (12.3, 12.9). Refused actions stay greyed with their reason from `GET …/control`
  (12.4). The auto-to-manual line at the top while the printer is in auto with no job, and "Manual since
  …" under the mode switch after the switch (12.8).
- [ ] Heat and fans block (12.5): heater rows with the visible target field, "Set", the spool's
  temperature and "Off"; fan rows drawn like heaters, a percent field in steps of 10, "Set", "Full",
  "Off", the note on the part cooling fan during a print and a line naming the fans Klipper runs itself.
- [ ] Movement block (12.6): square pad buttons (`aspect-square` on a phone, 4rem from the desk
  breakpoint) with a 32 px arrow and the axis name in `text-meta` under it, Z in its own column, the step
  control, then babystep under a hairline.
- [ ] Maintenance block (12.7): action rows; the load and unload dialog (temperature, heating progress,
  the printer's answer, the hot-nozzle reminder); the cold pull dialog with the numbered strip, built as
  the "Steps in a dialog" element in `packages/web/src/ui`; "Save to config" with the list of what is
  saved (6.6).
- [ ] Macros block: the allow-list with descriptions, missing macros greyed with "Not on the printer".
- [ ] Kiosk (12.10): "Control" (`Button` size `lg`, `SettingsAdjust`) beside the mode switch opens the
  panel in place of the printer screen, without macros, with "To the printer" and the print icons on top;
  the kiosk's printer header gets the same icons as the web.
- [ ] Printer settings, "Maintenance" section, under the bed level (12.11): "Macros for actions" with a
  `ComboBox` per action, the inherited value as its placeholder, the temperature and tool parameters for
  loading, unloading and the cold pull folded behind "Macro parameters" while empty; "Allowed macros" as
  checkboxes from `GET …/macro-candidates`, a missing macro faint until unticked, "Use the model's list
  again". The same on models and profiles.
- [ ] `pnpm i18n:extract` with every `uk` message on the formal address; render at 1728, 1440, 390 and
  375 in both languages and run the style guide's Review section.

### Hand-over, per phase

- [ ] `pnpm typecheck` at the root, the touched tests, `pnpm i18n:check` for Phases 4 and 5,
  `pnpm docs:schema --check` and `pnpm api:generate --check` where they apply.
