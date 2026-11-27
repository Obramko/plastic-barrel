# A Klipper config file the farm manages, and printing on after a runout

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The farm writes and keeps `plastic-barrel.cfg` on each Klipper printer; its first section makes
a printer print on for `runoutExtraMm` millimetres after the filament sensor sees the end, then pause.

**Architecture:** A pure generator in core turns a printer's facts (its switch sensors and how Klipper
configured them) and its settings into the file's text, its version hash and the live values. The
Moonraker adapter reads the facts (the loaded `_PB_CONFIG` version, the `_PB_RUNOUT` variables, the
sensors' settings, whether `printer.cfg` includes the file), writes the file under the config root and
sets macro variables through a new typed write-guard step. A server service syncs the file on Klipper
ready and on settings changes and puts the file's state into the printer view. The runout countdown and
the `no_filament` start hurdle reach the web app through the view; restarting stays F208's.

**Tech Stack:** TypeScript on Node 24, Fastify with TypeBox, Kysely on PostgreSQL, vitest, React with
TanStack Query and Lingui.

**Spec:** `docs/superpowers/specs/2026-11-27-farm-printer-config-design.md`. Builds on F208 (PR #406):
`restartAfterPrint`, `restart_waiting`, the restart menu in the printer page header.

## Global constraints

- The build branch starts from `origin/claude/f208-restart-after-print-5dc02d` until #406 is on main.
- Domain code takes time from a `Clock`; no `Date.now()` or `new Date()` in package sources.
- Failing test first; cats and cat toys in every example (Whiskers with 600 mm of tube, Mittens with
  the sensor at the head, a cat wand handle plate).
- Migration 0134 (0132 is #406, 0133 is #407); `describeTable`; `pnpm docs:schema`.
- `pnpm api:generate` after route or schema changes; `pnpm i18n:extract` and `pnpm i18n:check` after
  messages; every message has Ukrainian with «ви».
- Tests: `source ~/.nvm/nvm.sh && nvm use`, `nice -n 19 pnpm exec vitest run <files> --maxWorkers=1`,
  typecheck only the touched package, `pnpm typecheck` at the root once before hand-over. The
  coordinator runs the full `pnpm check`.
- Writes go only to the simulator: a server this work runs sets `PB_PRINT_WRITE_HOSTS=127.0.0.1` with
  its own database and port.

## Task 1: the setting `runoutExtraMm`

**Files:** `packages/core/src/settings.ts`, `packages/api/src/routes/settings.ts`,
`packages/web/src/features/settings/farmSettingsKeys.ts`, `packages/web/src/features/settings/texts.ts`,
their tests.

- [ ] Test: the setting resolves printer over profile over model, default 0, refuses 5001 and -1, and
  has no `farm` scope.
- [ ] Add it: integer 0 to 5000, default 0, scopes `['model', 'profile', 'printer']`, beside
  `homeWhileHeating`. Route field and description; web label "Print on after the filament runs out, mm"
  with a hint ("the length from the filament sensor to the nozzle, less a margin; 0 pauses at once").
- [ ] Commit `feat(core): runoutExtraMm setting`.

## Task 2: the file generator

**Files:** new `packages/core/src/printer-config/file.ts` and its test, export from the core index.

- [ ] Tests (one per rule): no length gives the stamp and the runout macro with `extra_mm: 0` and no
  sensor section; a length of 550 adds a section per switch sensor that pauses and has no own G-code;
  a sensor with its own `runout_gcode` is left out and listed as left alone; a sensor whose loaded
  `runout_gcode` is `_PB_RUNOUT` counts as the farm's; motion sensors never appear; the hash ignores
  `extra_mm` (550 and 500 give one version) but changes when sensors appear; the text starts with the
  "managed by plastic-barrel" comment.
- [ ] Implement `farmConfigFile(input: { switchSensors: SensorConfig[]; runoutExtraMm: number }):
  { text; version; live: { macro: '_PB_RUNOUT'; variable: 'extra_mm'; value: number }[]; leftAlone:
  string[] }`, sections joined in a fixed order so the text is stable; the hash is a short SHA-256 of
  the text with live values blanked.
- [ ] The macro bodies as the spec's 4.2 says: `_PB_RUNOUT` pauses at once at `extra_mm <= 0`, else sets
  `start_mm` to `filament_used × extrude_factor` and starts `_PB_RUNOUT_WATCH` at 1 s; the watcher pauses
  at the length, waits while paused, stops and clears `start_mm` once the print is no longer printing or
  paused.
- [ ] Commit `feat(core): generate plastic-barrel.cfg`.

## Task 3: the adapter reads and writes the file

**Files:** `packages/core/src/adapter.ts`, `packages/adapter-moonraker/src/adapter.ts`,
`normalize.ts`, `write-guard.ts`, their tests; `packages/moonraker-sim/src/sim.ts`.

- [ ] Write-guard test and step `set_farm_variable` (`SET_GCODE_VARIABLE MACRO=_PB_… VARIABLE=<name>
  VALUE=<number>`): refuses a macro outside `_PB_`, a non-number and anything appended.
- [ ] Adapter tests against the simulator, then `farmConfigFacts()` returning the switch sensors with
  `pause_on_runout` and `runout_gcode` from `configfile.settings`, the loaded `_PB_CONFIG` version or
  null, whether `printer.cfg` has an `[include plastic-barrel.cfg]` line (read with the existing
  `readConfigFile`), and the text of `plastic-barrel.cfg` or null.
- [ ] `writeFarmConfig(text)`: uploads to `root=config` as `plastic-barrel.cfg`, nothing else, under the
  print write hosts check.
- [ ] Subscribe to `gcode_macro _PB_RUNOUT` (`start_mm`, `extra_mm`) when Klipper lists it, plus
  `print_stats.filament_used` and `gcode_move.extrude_factor`; the snapshot gets `runoutCountdown:
  { leftMm } | null`, null when `start_mm` is below 0.
- [ ] Simulator: accepts the upload into its config files, reports `gcode_macro` variables and applies
  `SET_GCODE_VARIABLE`, and on `include` plus a restart runs the file's sensor override (a runout calls
  `_PB_RUNOUT` and pauses after the length) closely enough for the e2e test and the screenshots.
- [ ] Commits: `feat(adapter-moonraker): set the farm's macro variables`, `feat(adapter-moonraker): read
  and write plastic-barrel.cfg`, `feat(adapter-moonraker): runout countdown`.

## Task 4: the sync service and the file's state

**Files:** new `packages/api/src/farm-config.ts` and its test, `packages/api/src/app.ts`,
`packages/core/src/hooks.ts` (view field), `packages/api/src/schemas.ts`.

- [ ] Tests with a fake adapter: a printer with length 0 and no file gets no upload at all; 0 to 600
  uploads; 600 to 0 rewrites the file with 0 and never deletes it; on Klipper ready the service writes the file only when it differs; a
  settings change of `runoutExtraMm` rewrites the file and sends the live value when the loaded value
  differs; a refused write logs and leaves the state; the state comes out `not_included`,
  `restart_needed` or `up_to_date`, with `leftAlone` sensors.
- [ ] View field `farmConfig: { state; leftAlone: string[]; needed: boolean } | null` (`needed` when the
  printer's length is above 0), null for printers that are not Klipper.
- [ ] `pnpm api:generate`. Commit `feat(api): keep plastic-barrel.cfg on each printer`.

## Task 5: the `no_filament` hurdle

**Files:** `packages/core/src/printer.ts` (runtime), `packages/core/src/printing/start-options.ts`,
`packages/core/src/farm.ts`, `packages/db/src/migrations/0134-filament-out.ts`,
`packages/db/src/printers.ts`, `packages/api/src/start-refusal-words.ts`, the web refusal texts; tests.

- [ ] Tests: a job that ends while `runoutCountdown` is set marks `filamentOut`; a switched-on sensor
  reading filament clears it; a spool change clears it; a switched-on sensor reading no filament on an
  idle printer is a hurdle without the mark; the player skips the printer; the mark survives a restart
  of the manager (repository round trip); the printer shows in the Load filament group.
- [ ] Migration 0134: `printers.filament_out_since` (timestamp, null), described. `pnpm docs:schema`.
- [ ] Commit `feat: no start without filament`.

## Task 6: the web app

**Files:** `packages/web/src/features/printer/` (a "Farm config" row in the health or settings panel,
`ActiveWarnings.tsx`, `warningText.ts`), `packages/web/src/features/farm/PrinterCards.tsx`,
`attention.ts`; tests.

- [ ] The printer page shows the file's state: the include line to copy for `not_included`; "Restart
  Klipper to apply it" with F208's restart after print for `restart_needed`; "Up to date". A warning
  only when `needed` and not up to date; a sensor left alone is named.
- [ ] The tile and the printer page show the countdown: "Spool ran out, pause in about 12 min" when the
  spool runout forecast gives the time, else "… in about 550 mm".
- [ ] `pnpm i18n:extract`, `pnpm i18n:check`. Render at 1728, 1440, 390 and 375 against the simulator
  and run the style guide's Review section.
- [ ] Commit `feat(web): plastic-barrel.cfg state and the runout countdown`.

## Task 7: an end-to-end test and the docs

- [ ] e2e against the simulator: set 550 mm on Whiskers, the file appears, include it and restart,
  run out, the countdown shows, the pause comes after 550 mm as a runout pause.
- [ ] `docs/user/en/getting-started/printers.md` (or the page that sets printers up): including the
  file once; `docs/user/en/daily-work/spools.md`: the length setting, the countdown, no start without
  filament. Ukrainian twins, `pnpm docs:user --stamp`, shots that change with
  `pnpm docs:screenshots --only <shot>`.
- [ ] Commit `docs: plastic-barrel.cfg and printing on after a runout`.
