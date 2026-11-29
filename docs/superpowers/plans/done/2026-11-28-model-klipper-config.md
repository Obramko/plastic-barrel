# Printer quirks and own Klipper text for a printer model (F184)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `plastic-barrel.cfg` also carries Klipper fixes the farm knows (first: keep the mainboard fan
of a K1-series printer with Helper Script running) and an own Klipper text, set on a printer model, a
profile or a printer. The printer page shows what the file carries and whether Klipper runs it.

**Architecture:** A fix registry in core lists each fix: its on/off setting, the sections it needs, the
options it writes. `farmConfigFile` takes the fixes that apply and the own text and puts them after the
runout part; a pure checker compares their single-line options with Klipper's merged config. The
Moonraker adapter adds `configfile.config` to its facts. `FarmConfigSync` resyncs when any input the
file holds changes (length, fixes, text), not only the length, and notes a richer view: the file state
plus one item per part. The settings routes refuse `klipperConfigText` without the new permission
`printers.klipper_config`. The web app gets a "Klipper config" block in the settings of a model, a
profile and a printer, and a "Klipper config from the farm" panel on the printer page.

**Tech Stack:** TypeScript on Node 24, Fastify with TypeBox, vitest, React with TanStack Query and
Lingui.

**Revised during the build (28.11):** the owner turned the "fixes" into printer quirks (spec 7.2,
7.10, 7.11): one opt-in checkbox per quirk, in groups with free names, on a "Quirks" tab; the setting
is `quirkBoardFan`, the registry `packages/core/src/printer-config/quirks.ts`, and a quirk may check
stock options before it overrides them. The second quirk, "The screen prepares a print by itself"
(spec 7.10), was added in the same pull request on the coordinator's word: `quirkScreenPrepares`
gates PR #416's exception in `repeat.ts`, its sections override `PRINT_PREPARED` with a delayed
`PRINT_PREPARE_CLEAR`, and the simulator models the stock macros (taken from PR #419). Where the tasks say "fix", read "quirk".

**Spec:** `docs/superpowers/specs/2026-11-27-farm-printer-config-design.md`, section 7 (sections 3 and 4
are the file and the runout part it extends).

## Global constraints

- The build branch is stacked on this plan's docs branch; base `origin/main` at 35910446 or later.
- Domain code takes time from a `Clock`; no `Date.now()` or `new Date()` in package sources.
- Failing test first; cats and cat toys in every example (Mittens and Tiger, two K1C; Whiskers, a
  printer with a long filament tube).
- No migration: settings live in `setting_values`, permissions are a code constant.
- `pnpm api:generate` after route or schema changes; `pnpm i18n:extract` and `pnpm i18n:check` after
  messages; every message has Ukrainian with «ви».
- Tests: `source ~/.nvm/nvm.sh && nvm use`, `nice -n 19 pnpm exec vitest run <files> --maxWorkers=1`,
  typecheck only the touched package, `pnpm typecheck` at the root once before hand-over. The
  coordinator runs the full `pnpm check`.
- Writes go only to the simulator: a server this work runs sets `PB_PRINT_WRITE_HOSTS=127.0.0.1` with
  its own database and port. Never write to a live printer.

## Task 1: the settings

**Files:** `packages/core/src/settings.ts`, `packages/api/src/routes/settings.ts`,
`packages/web/src/app/ownSettings.ts`, their tests.

- [ ] Tests: `klipperFixBoardFan` is on/off, default off, scopes model, profile and printer; it resolves
  printer over profile over model. `klipperConfigText` is text up to 20,000 characters, default '',
  same scopes; a valid text passes; each refusal of spec 7.3 fails (text before the first section, a
  line that is no option, `[include other.cfg]`, a `#*#` line, `[gcode_macro _PB_X]`, 20,001
  characters).
- [ ] Add `klipperConfigProblem(text): string | null` in `packages/core/src/printer-config/text.ts`
  (it also returns the parsed sections for task 3) and use it as the text setting's `check`. Add both
  settings to the setting types, the route fields and descriptions, and `OwnSettingKey` lists.
- [ ] Commit `feat(core): Klipper fix and own Klipper text settings`.

## Task 2: the fix registry

**Files:** new `packages/core/src/printer-config/fixes.ts` and its test, exported from the core index.

- [ ] Tests: `KLIPPER_FIXES` holds `boardFan` with setting `klipperFixBoardFan`, needs
  `multi_pin heater_fans`, `temperature_fan soc_fan` and `fan_feedback`, and its text is exactly the
  three sections of spec 7.1. `fixesFor(settings, configSections)` returns `applied` for an on fix whose
  sections all exist (case does not matter), `heldBack` with the missing sections otherwise, and
  nothing for an off fix.
- [ ] Implement: `interface KlipperFix { id; setting; needs: string[]; sections: { name; options:
  [string, string][] }[] }`, the text rendered from `sections`.
- [ ] Commit `feat(core): a registry of Klipper fixes the farm knows`.

## Task 3: the file and the override check

**Files:** `packages/core/src/printer-config/file.ts`, new `packages/core/src/printer-config/held.ts`,
their tests.

- [ ] Tests for `farmConfigFile`: with no fixes and no text the text and version are what they are on
  main today (snapshot of the current output, so live files do not change); an applied fix adds its
  sections after the sensor sections under `# Fix: <id>`; the own text comes last under
  `# Own Klipper config from the <level>`; the version changes with a fix or the text and still
  ignores the runout length.
- [ ] Tests for `overriddenOptions(parts, mergedConfig)`: an option with the same text or number
  (`30` and `30.0`) holds; another value is listed with its section and option; section names match
  case-insensitively, option names lowercase; multi-line values are skipped; a section Klipper lacks
  counts as overridden.
- [ ] Implement. `farmConfigFile` takes `fixes: KlipperFix[]` and `ownText: { text; from } | null`.
- [ ] Commit `feat(core): fixes and own Klipper text in plastic-barrel.cfg`.

## Task 4: facts from Klipper

**Files:** `packages/core/src/printer-config/state.ts`, `packages/adapter-moonraker/src/adapter.ts`,
`packages/moonraker-sim/src/sim.ts`, their tests.

- [ ] Test (adapter against the simulator): `farmConfigFacts()` returns `config`, Klipper's merged raw
  config by section (`configfile.config`).
- [ ] The simulator reports `configfile.config` from its sections, and takes a test hook to add
  sections (a K1C-like printer with `multi_pin heater_fans`, `temperature_fan soc_fan`, `fan_feedback`).
  When the simulator gets `plastic-barrel.cfg` and a `FIRMWARE_RESTART`, it merges the file's
  sections into its config, so an end-to-end test sees the fix applied.
- [ ] Commit `feat(moonraker): read Klipper's merged config for the farm's file`.

## Task 5: the sync and the view

**Files:** `packages/core/src/printer-config/sync.ts`, `packages/core/src/hooks.ts` (`FarmConfigView`),
`packages/api/src/app.ts`, `packages/api/src/schemas.ts`, their tests, `packages/api/src/farm-config.e2e.test.ts`.

- [ ] Tests: the sync resyncs when a fix or the text changes, as it does for the length; a printer
  with only a fix on gets the file; a held-back fix alone writes no file; the view has
  `items: { kind: 'runout' | 'fix' | 'text'; id?; from; state: 'applied' | 'restart_needed' |
  'overridden' | 'held_back'; overridden: { section; option }[]; missing: string[] }[]` and `needed`
  true when any part is present.
- [ ] Replace `runoutExtraMm(id)` in `FarmConfigSyncDeps` with `inputs(id)` (length, the fix settings,
  the text and where each comes from); compare inputs by a stable key.
- [ ] e2e against the simulator: turn `klipperFixBoardFan` on for the model of a K1C-like simulated
  printer, see the file written, the state `restart_needed`, restart, then `applied`; set a later
  section with another `target_temp` in the simulator and see `overridden`.
- [ ] `pnpm api:generate`. Commit `feat: the farm keeps Klipper fixes and own text on printers`.

## Task 6: the permission

**Files:** `packages/api/src/permissions.ts`, `packages/api/src/routes/setting-overrides.ts`,
`docs/api/permissions.md`, the web permission labels, their tests.

- [ ] Tests: `printers.klipper_config` exists, no built-in role but the admin has it, a kiosk never
  does; `PUT` of a model's, a profile's or a printer's settings with `klipperConfigText` and without the
  permission answers 403 `missing_permission` and changes nothing; with it, it is stored; a refused
  text answers 400 `invalid_setting` with the reason from `klipperConfigProblem`.
- [ ] Implement; label "Change own Klipper config" in the roles editor.
- [ ] Commit `feat(api): own Klipper text needs printers.klipper_config`.

## Task 7: the settings block

**Files:** new `packages/web/src/features/settings/KlipperConfigSettings.tsx` and its test,
`ModelDialog.tsx`, `ProfileDialog.tsx`, `PrinterOwnSettings.tsx`.

- [ ] Tests: the block shows each fix as an on/off with its inherited value, and the own text as a
  multi-line field; without `printers.klipper_config` the text is read-only with a note why; a refused
  text shows the server's reason.
- [ ] Implement after `docs/design/style-guide.md`; a section "Klipper config" in the left list where
  the page has one.
- [ ] Commit `feat(web): Klipper fixes and own text in model, profile and printer settings`.

## Task 8: the printer page panel

**Files:** new `packages/web/src/features/printer/FarmConfigPanel.tsx` and its test,
`FilamentSensors.tsx`, `PrinterDetail.tsx`.

- [ ] Tests: the panel shows the file state once (the include line, the restart line, nothing more
  when up to date) and one row per part with its source and state (spec 7.7); it is hidden when the
  file carries nothing and waits for no restart; the filament panel keeps only the left-alone notes.
- [ ] Implement; run the style guide's Review on the rendered page at 1728, 1440, 390 and 375.
- [ ] `pnpm i18n:extract`, `pnpm i18n:check`. Commit `feat(web): the farm's Klipper config on the printer page`.

## Task 9: user documentation

**Files:** `docs/user/en/getting-started/printers.md`, `docs/user/uk/getting-started/printers.md`,
`docs/user/en/daily-work/spools.md` and its Ukrainian twin (the panel's new name).

- [ ] A section "Klipper fixes and your own Klipper config": what a fix is, the board fan fix, the
  include line, the restart, the states, moving off a hand-made file (spec 7.8).
- [ ] Ukrainian with «ви» and the catalog's names; `pnpm docs:user --stamp` for each; retake the shot
  that shows the printer page panel if one exists (`pnpm docs:screenshots --only <shot>`); `pnpm
  docs:user --check`.
- [ ] Commit `docs(user): Klipper fixes and own Klipper config`.
