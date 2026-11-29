# Bed Screws Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended)
> or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`)
> syntax for tracking.

**Goal:** A person measures a printer's bed screws from the Maintenance block of the Control tab and the
kiosk: the farm heats the bed, homes, runs `SCREWS_TILT_CALCULATE`, and shows each screw's turn on a
picture of the bed until every screw is within tolerance.

**Architecture:** One more maintenance action, `screws_tilt`, on the frame printer control built
(`PrinterControl.maintain`, bindings, `controlRefusal`, the printer log). The Moonraker adapter gets a
capability, a typed step, the screws from the config and the result from Klipper's status object. The
API heats the bed, homes, runs the binding, follows the run through the probe's console lines and reports
it in `GET …/control`. The web app gets a row, a dialog with a bed picture and two settings.

**Tech Stack:** TypeScript on Node 24, Fastify with TypeBox, React with React Aria Components and Lingui,
vitest.

**Spec:** `docs/superpowers/specs/2026-11-16-bed-screws-design.md` ("the spec"; bare section numbers below
are its own). It extends `docs/superpowers/specs/2026-11-15-printer-control-design.md` ("the control
design").

**Where `main` stands (16 November 2026, `58c87918`):**

- Maintenance actions are `MaintenanceAction` in `packages/core/src/control.ts`
  (`load_filament`, `unload_filament`, `level`, `bed_mesh`, `cold_pull`), with `resolveBinding`,
  `defaultCommand`, `BUILT_IN` and `MaintenanceObjects`. `controlRefusal` reads the table `TAKES` and the
  set `NOT_WHILE_CHECKED`.
- `PrinterControl.maintain` (`packages/api/src/printer-control.ts`) resolves the binding, heats and waits
  (`#setTarget`, `#waitForHeat`), homes first for `level` and `bed_mesh`, runs the binding
  (`#runBinding`) and logs through `LOGGED`. `GET …/control` is `ControlOverview` in the same file, with
  `spoolBedC` (the last print's bed temperature, `runs.lastBedTemp`).
- The route list of maintenance actions is `MAINTENANCE` in `packages/api/src/routes/printer-control.ts`.
- The write guard (`packages/adapter-moonraker/src/write-guard.ts`) has the steps `level`, `bed_mesh` and
  `bound_macro`. Capabilities come from `capabilitiesFrom` in `packages/adapter-moonraker/src/normalize.ts`;
  `Capability` is in `packages/core/src/adapter.ts`. The adapter emits every console line as a `console`
  event, which `farm.ts` reads.
- Printer log events are `PrinterLogEvent` in `packages/core/src/health.ts`, with their words in
  `packages/web/src/features/printer/warningText.ts`. The table stores the event as text; a new event needs
  no migration.
- Settings `levelMacro`, `bedMeshMacro` (`macro_binding`) live in `packages/core/src/settings.ts` and are
  listed in `packages/api/src/routes/settings.ts`; the web edits them in
  `packages/web/src/features/settings/MaintenanceSettings.tsx`, the bed level limits in
  `BedLevelSettings.tsx`.
- The Maintenance block is `MaintenanceBlock` in `packages/web/src/features/control/ControlTab.tsx`;
  `FilamentDialog.tsx` is the pattern for a dialog with a start step, heating and a result. The kiosk opens
  the same tab (`features/kiosk/KioskPrinter.tsx`).
- The user page is `docs/user/{en,uk}/daily-work/printer-control.md`.

## Global Constraints

- Node 24. One logical change per commit in the format of `CONTRIBUTING.md`, last line
  `Co-Authored-By: Claude <noreply@anthropic.com>`. Copy `.private-terms` into the worktree first.
- Write the failing test first. Domain code reads no system time. Run only the touched tests and
  typecheck; the coordinator runs the full `pnpm check`.
- No migration is expected: the settings are rows of the settings table, the log event is text. If one
  turns out to be needed, take the next free number on `origin/main`.
- `pnpm api:generate` after route changes. No new permission.
- A server you run sets `PB_PRINT_WRITE_HOSTS=127.0.0.1` and talks only to `pnpm dev:sim`.
- UI follows `docs/design/style-guide.md`; spec section 7 describes the agreed screens.

## Phases

Two pull requests: the backend (Phases 1 and 2), then the screens (Phase 3).

### Phase 1: the printer

#### Task 1.1: capability, step and simulator

- [ ] Failing tests in `normalize.test.ts`: `capabilitiesFrom` adds `screws_tilt` when the config sections
  include `screws_tilt_adjust`, and not otherwise. `Capability` gains `screws_tilt`.
- [ ] Failing tests in `write-guard.test.ts`: the step `{ kind: 'screws_tilt' }` passes as the single line
  `SCREWS_TILT_CALCULATE`; a free line `SCREWS_TILT_CALCULATE DIRECTION=CW` stays refused (spec 3.3).
- [ ] `moonraker-sim` learns a `[screws_tilt_adjust]` section (four screws on a 235 × 235 bed, `CW-M3`),
  the `screws_tilt_adjust` status object, and the command: it refuses when not homed ("Must home axis
  first"), prints one `probe at X,Y is z=Z` line per screw with a short pause between them, and fills
  `results` from heights the test can set (`sim.setScrewHeights([...])`).

#### Task 1.2: adapter

- [ ] Failing tests in `adapter.test.ts` against the fake RPC: `screwsTilt()` sends the step of 1.1;
  `screwsTiltConfig()` reads `configfile.settings.screws_tilt_adjust` into screws `{ id: 'screw1', x, y }`
  in order, the thread (default `CW-M3`) and the bed limits from `toolhead.axis_minimum` and
  `axis_maximum` (X and Y), and is null without the section; `screwsTiltResults()` reads the status
  object into `{ id, z, sign, adjust, base }`, empty when Klipper holds none.
- [ ] `PrinterAdapter` gains the three as optional methods; `controlObjects()` reports `screwsTilt`
  (whether the printer has the section).

### Phase 2: rules, API and records

#### Task 2.1: the rules and the binding

- [ ] Failing tests in `packages/core/src/control.test.ts`: `screws_tilt` is taken only on an idle
  printer, is taken while the printer waits for a check (spec 4.2) and out of service, and is refused
  offline, not ready and during a start (spec 4.1, 4.3).
- [ ] `ControlAction` and `MaintenanceAction` gain `screws_tilt`. `MaintenanceObjects` gains
  `screwsTilt: boolean`; `BUILT_IN` gains `SCREWS_TILT_CALCULATE`; `defaultCommand('screws_tilt')` is
  `SCREWS_TILT_CALCULATE` when the printer has the section (spec 2.4).
- [ ] Failing tests for `screwsVerdict(results, toleranceMm)` (core, pure): each screw `base`, `level` or
  `turn`, by the height difference to the base (spec 5.1), not by Klipper's `adjust`; the count out of
  tolerance; the largest difference; the log message of spec 6.1 ("front right CW 01:15, back right CCW
  00:20; 2 of 3 out of 0.05 mm", "all level within 0.05 mm"), naming screws by `screwPlace` (next step)
  in English.
- [ ] Failing tests for `screwPlace(screw, bed)` (core, pure): the bed in thirds each way; `front left`,
  `back right`, `centre`, `middle left` and so on (spec 7.4); and `cornerLayout(screws, bed)`: true for
  exactly four screws, two on each half, each half with one front and one back screw (spec 7.3).

#### Task 2.2: settings

- [ ] Failing tests in `settings.test.ts`: `screwsTiltMacro` (`macro_binding`, default null, `CATALOG`)
  and `screwsToleranceMm` (`decimal`, default 0.05, from 0.01 to 1, `CATALOG`) resolve over the catalogue
  scale.
- [ ] Add both to the lists in `packages/api/src/routes/settings.ts` beside `levelMacro`; wire
  `screwsTiltMacro` into `ControlSettings.bindings` in `packages/api/src/app.ts`.

#### Task 2.3: the measurement

- [ ] Failing tests in `printer-control.test.ts` with fakes: `maintain(id, 'screws_tilt', { bedC })` takes
  the lock and switches an auto printer to manual as other actions do; sets the bed target to `bedC` and
  waits within 3 °C (none when `bedC` is 0); homes all axes even when homed (spec 3.2); runs the binding;
  reads the results; answers `no_result` when the results equal those before the run (spec 2.4); answers
  `temperature_needed` when `bedC` is missing and `spoolBedC` is null.
- [ ] The run state per printer, in memory: stage `heating`, `homing` or `measuring`, and the screw being
  measured, counted from the distinct positions of `probe at X,Y is z=Z` console lines while the run is
  on (spec 1.4, 3.4). Feed it from the farm's `console` events through a hook or the adapter's event
  stream; clear it when the run ends or fails.
- [ ] The printer log: `PrinterLogEvent` gains `screws_measured`; `LOGGED.screws_tilt` is it; the message
  and the value come from `screwsVerdict` (spec 6.1); a failure keeps the printer's answer.
- [ ] `MaintenanceInput` gains `bedC`; the route's `MAINTENANCE` gains `screws_tilt`, its body `bedC`
  (number, 0 to the bed's `max_temp`), its description the 409 codes of spec 8.2.

#### Task 2.4: `GET …/control`

- [ ] Failing route tests: `screwsTilt` is null without the section and without a binding; otherwise it
  carries the screws, the thread, the bed limits, `toleranceMm`, `run` (null when idle) and `last`: the
  adapter's results with the time and the bed temperature of the last `screws_measured` entry, or null
  when Klipper holds no result (spec 6.2, 8.3). Read the last entry through `PrinterLogRepository.list`
  with a condition filter; add the filter if it lacks one.
- [ ] `pnpm api:generate`.

#### Task 2.5: end to end on the simulator

- [ ] `packages/api/src/printer-control.e2e.test.ts`: measure the screws of an idle simulated printer at a
  bed temperature: the bed heats, the printer homes, `GET …/control` shows `measuring` with the screw
  count during the run, the result shows two screws to turn, the log has `screws_measured` with its
  message; set level heights and measure again: all level.

### Phase 3: the screens

Spec section 7 describes each screen. Every UI string goes through the catalog, and every `uk` message
uses the formal address.

- [ ] Maintenance row "Bed screws" between levelling and the bed mesh, its line from the binding and the
  bed temperature, "Measure…" (spec 7.1). Its refusal reasons come from `GET …/control` as for the other
  rows.
- [ ] `ScrewsDialog.tsx` in `features/control`: the start step with the bed temperature `NumberField`
  (0 to the bed's `max_temp`, step 5, the description from the last print) and the line on what happens;
  the heating, homing and measuring stages from `GET …/control`'s `run` and the bed heater in the printer
  snapshot, polling `GET …/control` while a run is on; the result (spec 7.2, 7.3). The dialog opens on
  `last` when there is one (spec 6.2).
- [ ] The bed picture as its own component in `features/printer` (beside `BedMesh2D.tsx`): the outline from
  the bed limits, the back at the top, rings at the screw positions with the state icon and colour
  (`text-check` with `RotateClockwise`/`RotateCounterclockwise`, `text-done` with `CheckmarkOutline`,
  `text-muted` with `Locked`). With `cornerLayout` the labels stand beside the rings on a computer and above
  and below the bed in two columns on a phone; otherwise numbered rings and a list. Screw names from
  `screwPlace`, in the catalog.
- [ ] Turns in words: whole turns and a fraction for 15, 20, 30, 40 and 45 minutes ("1¼ turns", "⅓ turn"),
  else "20 min of a turn"; plurals through ICU. Klipper's `HH:MM` and the difference in mm under it in
  `mono`.
- [ ] The loop: "Measure again" (brass) and "Done" while any screw is out; "Measure the bed mesh" (brass,
  the existing `bed_mesh` maintenance call), "Done" and a quiet "Measure again" when all are level, the
  mesh button greyed with its reason while the printer waits for a check (spec 4.2, 5.3, 5.4). "Done" sets
  the bed target to 0 through `PUT …/heaters/heater_bed` when the dialog's measurement heated it (spec
  3.5).
- [ ] Kiosk: the same dialog; at the kiosk's text size the bed is smaller so the dialog fits 1440 × 900
  without scrolling, buttons `lg` (spec 7.5).
- [ ] Settings (spec 7.6): "Bed screws" in "Macros for actions" with the inherited placeholder and no
  macro parameters; "Screw tolerance, mm" under the bed level settings with its description. The same on
  models and profiles.
- [ ] `warningText.ts`: the words for `screws_measured` in the printer log.
- [ ] User documentation: a "Bed screws" part under Maintenance in
  `docs/user/en/daily-work/printer-control.md` and its Ukrainian twin (`pnpm docs:user --stamp`), the
  tolerance under its settings, and a shot of the result (`tools/doc-screenshots`, `pnpm docs:screenshots
  --only <shot>`), which needs the simulator of Task 1.1.
- [ ] `pnpm i18n:extract`; render at 1728, 1440, 390 and 375 in both languages, the kiosk at 1440 and
  1728, the corner and the numbered layouts, and run the style guide's Review section.

### Hand-over, per phase

- [ ] `pnpm typecheck` at the root, the touched tests, `pnpm api:generate --check` for Phase 2,
  `pnpm i18n:check` and `pnpm docs:user --check` for Phase 3.
