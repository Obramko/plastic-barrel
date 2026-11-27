# IDEX Modes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended)
> or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`)
> syntax for tracking.

**Goal:** One IDEX printer is one printer model with a profile per mode (single, copy, mirror). A printer
prints the plates of its profile and of its mode profiles. Copy and mirror plates yield a set of parts
per head, start by hand with a spool per head, and are planned by the scheduler. The farm refuses to
start anything on a printer left in copy or mirror mode until a person switches it back and confirms.

**Architecture:** A `mode` column on `printer_profiles` and a mirror twin on `parts`. One core function
decides which profiles a printer prints; the scheduler, the start checks, one-off printing and file
distribution call it instead of comparing profile ids. The Orca import folds "… COPY MODE" and
"… MIRROR MODE" models into their single-mode model, and a migration folds what is stored. Runs record
spools, allocations and lots per head. The Moonraker adapter reports the printer's `dual_carriage` mode,
and the farm turns a left-behind mode into a needs-check reason.

**Tech Stack:** TypeScript on Node 24, Fastify with TypeBox, Kysely on PostgreSQL, React with React Aria
Components and Lingui, vitest.

**Spec:** `docs/superpowers/specs/2026-11-16-idex-modes-design.md` ("the spec"; bare section numbers
below are its own).

**Where `main` stands (16 November 2026, `6cc53af1`):**

- Models and profiles: tables `printer_models` and `printer_profiles` (`docs/schema.md`),
  `PrinterModelRepository` in `packages/db/src/printer-models.ts`. `importModel` upserts a model and its
  profiles by source key and already moves a profile found under another model.
- Orca import: `OrcaCatalogSource` in `packages/catalog-orca/src/source.ts` (`models`, `resolve`),
  presets parsed in `parse.ts` (`printer_model`, `printer_variant`, bed from `printable_area`), the
  catalog service in `packages/api/src/catalog.ts` (`preview`, `import`), the picker in
  `packages/web/src/features/models/OrcaPicker.tsx`. Types `CatalogModel`, `CatalogProfile`,
  `CatalogResolution` in `packages/core/src/catalog.ts`.
- Profile matching of uploads: `matchProfile` in `packages/core/src/printing/upload-match.ts`, fed by
  the profile candidates built in `packages/api/src/uploads.ts` (`modelKeys` from the model's name,
  vendor and source key).
- "Plate's profile is the printer's": `fits` in `packages/core/src/scheduler/candidates.ts`,
  `readingRefusals` in `packages/core/src/printing/start-options.ts` (`other_profile`), and checks of
  `profileId` in `packages/core/src/printing/one-off.ts`, `packages/api/src/printer-distributions.ts`,
  `packages/api/src/start-checks.ts` and `packages/api/src/routes/slicer-farm.ts`.
- Copy and mirror today: `idexMode` read in `packages/core/src/printing/gcode-read.ts` from
  `SET_DUAL_CARRIAGE` only; `start-options.ts` refuses it as `copy_mode` (words in
  `packages/api/src/start-refusal-words.ts`, code in `packages/api/src/errors.ts`).
- Several tools: `startsByHandOnly` in `candidates.ts`; spools per tool from the adapter's
  `toolSpools()` (`packages/adapter-moonraker/src/adapter.ts`) through `toolSpools` in
  `start-checks.ts`. `SchedulerPrinter.spool` is one spool (`packages/core/src/scheduler/model.ts`).
- Runs: `print_runs.yields`, `print_run_slots`, `print_run_allocations`, `stock_lots`
  (`packages/db/src/print-runs.ts`); landing and rejects in `packages/core/src/printing/outcome.ts` and
  `packages/core/src/production/order-book.ts`.
- Needs-check reasons: `NeedsCheckReason` in `packages/core/src/printer.ts`, the check constraint on
  `printers.needs_check_reason`, the farm's runtime in `packages/core/src/farm.ts`.
- Klipper readings: the printer snapshot in `packages/core/src/printer.ts` (`axisLimits` and the rest),
  filled by the Moonraker adapter's subscription.
- Parts: `parts` table, `packages/web/src/features/production/PartDetail.tsx`. Plates:
  `PlateDetail.tsx`, `PlatesView.tsx`. Profiles: `packages/web/src/features/models/ProfileDialog.tsx`,
  `PrinterModelsView.tsx`. Manual start: `packages/web/src/features/printing/PrintFlow.tsx`.
- The highest migration is `0116`.
- User pages: `docs/user/{en,uk}/getting-started/printers.md` ("Give it a profile"). Parts, plates and
  the catalog have no user page yet (a later batch).

## After the scheduler rethink (27 November 2026)

The rethink (stages 1 to 7, merged by `7f0f3fe3`) replaced much of what the sections above and Phases 2
and 3 rely on. What changed for this plan:

- The scheduler engine is gone: `scheduler/candidates.ts`, `fits`, `startsByHandOnly`, the replay
  fixtures and the decision log test no longer exist. A printer walks its queues; the simple
  scheduler, the player (`packages/core/src/player`), picks a row's plate in `fitsPrinter`
  (`player/walk.ts`) by `plate.profileId === printer.profileId`. Outside schedulers get the same
  facts through `api/src/scheduler-request-input.ts`; the player's through `api/src/player-input.ts`.
- Stock, lots and batches are gone (migration 0125). A run counts its parts to its queue row
  (`print_runs.row_id`, the row's `progress`); `print_run_allocations` keeps order lines without
  batches. There is no free stock for a head's parts to go to.
- A row carries colour rules per part (`QueueRow.rules`); the player never swaps a spool and asks the
  printer whether its spools take a row (`DecidePrinter.takes`).
- The player has no value score. It picks by queue, row order and the end that best fits a visit; a
  row may hold several plates (variants) and the player picks among them by visit fit, then by order.

Phase 1 was built in one pull request with these departures:

- One migration (`0133-printer-modes`) adds the column and folds the stored mode models (Tasks 1.1
  and 1.5 together). Its number follows the open pull requests of 27 November.
- The core type is `ProfileMode`: `PrinterMode` already names auto, manual and out of service.
- Binding a printer to a copy or mirror profile is refused with a new `ModelRuleCode`, `mode_profile`;
  changing a profile to copy or mirror while a printer has it is refused the same way.
- The shared rule (`printsProfiles`) is used by the start checks (`StartProfile.prints`), the printer
  list of a plate and the plate picker of a printer (`routes/print-start.ts`), file distribution and
  **Print once**. The player and `queue-outlook.ts` keep comparing profile ids until Phase 3, so the
  player never picks a plate it cannot start yet; binding an external run to a plate
  (`run-outcomes.ts`) keeps it until Phase 2 lands parts per head.
- A copy or mirror file on a single profile is now `mode_mismatch`, not `copy_mode`; `copy_mode` is
  left only for a file of the mode of its profile, until Task 2.4.
- 4.5's "needs a profile" note on the printer page is not built: a printer left on a folded copy
  profile keeps it and the settings still offer it; the live farm has no such printer.
- The printer settings line comes in three forms (copy and mirror, copy only, mirror only), and
  copy and mirror profiles are left out of the printer's profile choices.

Phases 2 and 3 below are rewritten for the rethink; the original tasks they replace are kept under
"Before the rethink" for reference.

### Two colours from one print (owner, 27 November 2026)

A run counted its parts to one queue row. Spec 6.2 sends each head's set to the orders of its colour,
and the owner keeps that with rows: each head's set counts to a row whose colour rules its spool
passes. Tiger with orange on the left head and white on the right gives four orange mice to the row
for orange mice and four white mice to the row for white ones, so one copy run may count to a row per
head.

The player takes a copy or mirror plate only when each head's set has such a row in the queues it
walks (the owner chose this over printing a set no row wants, as there is no free stock any more).
With only a row for orange mice, Tiger with orange and white spools takes a single plate instead. A
manual start prints what the person chose; each head's set counts to a row of its colour when there is
one.

## Global Constraints

- Node 24. One logical change per commit in the format of `CONTRIBUTING.md`, last line
  `Co-Authored-By: Claude <noreply@anthropic.com>`. Copy `.private-terms` into the worktree first; no
  real vendor or printer names in code, tests, fixtures or docs: use "Whiskers Works Cat Tower 500" and
  printers named after cats.
- Write the failing test first. Domain code reads no system time. Run only the touched tests and
  typecheck, then `pnpm typecheck` at the root once; the coordinator runs the full `pnpm check`.
- Each migration takes the next free number on `origin/main` when its pull request opens. `describeTable`
  for every new column, then `pnpm docs:schema`.
- `pnpm api:generate` after route or schema changes; `pnpm i18n:extract` after string changes, every
  message with its Ukrainian (catalog terms: «плита», formal «ви»).
- A server you run sets `PB_PRINT_WRITE_HOSTS=127.0.0.1` and talks only to `pnpm dev:sim`.
- UI follows `docs/design/style-guide.md` and its Review section on rendered screens at 1728, 1440, 390
  and 375. Before building the plate page and the start dialog of Phase 2, draw them with a copy plate
  outside the repository and get the owner's yes (spec 10.7).

## Phases

Three pull requests: the catalog (Phase 1), printing by hand (Phase 2), the scheduler (Phase 3). Each
leaves the farm working. Until Phase 2 lands, a copy or mirror plate is still refused at the start with
M2b's `copy_mode`.

### Phase 1: one model, a profile per mode

Built on 27 November 2026 with the departures listed under "After the scheduler rethink".

#### Task 1.1: the profile's mode

- [x] Failing repository tests in `packages/db/src/printer-models.test.ts`: a profile stores and reads
  its mode, `single` by default; creating a copy profile without its own bed is allowed (it then uses the
  model's); changing the mode of a profile with plates is refused with a new `ModelRuleCode`
  `profile_has_plates` (3.6); binding a printer to a copy profile is refused (3.3).
- [x] Migration: `printer_profiles.mode text not null default 'single'`, checked against `single`,
  `copy`, `mirror`, described. Register it, update `database.ts`, `pnpm docs:schema`.
- [x] `PrinterProfileRecord`, `NewPrinterProfile` and the profile routes in
  `packages/api/src/routes/printer-models.ts` carry `mode`; `pnpm api:generate`.

#### Task 1.2: which profiles a printer prints

- [x] Failing tests in a new `packages/core/src/printing/printer-profiles.test.ts`:
  `printsProfiles(printerProfile, profiles)` returns the printer's profile and the copy and mirror
  profiles of the same model with the same variant and nozzle diameters (3.4); a printer without a
  profile prints none; a profile of another nozzle or another model is left out.
- [x] Implement it in `packages/core/src/printing/printer-profiles.ts` and export it.
- [x] Failing tests at each caller, then switch them to the shared rule (3.5): `fits` in
  `scheduler/candidates.ts` (the `SchedulerPrinter` gets `profileIds: string[]` beside `profileId`,
  filled in `production/scheduler-input.ts`), `readingRefusals` in `printing/start-options.ts`,
  `printing/one-off.ts`, `api/src/printer-distributions.ts`, `api/src/start-checks.ts` and
  `api/src/routes/slicer-farm.ts`. Each caller's test: Tiger bound to the 0.4 single profile is offered
  a plate of the 0.4 copy profile and not one of the 0.6 copy profile.

#### Task 1.3: the file's mode and the mismatch

- [x] Failing tests in `packages/core/src/printing/gcode-read.test.ts`: a file with `IDEX_COPY` (and
  with `IDEX_MIRROR`) before `START_PRINT` reads `idexMode` `copy` (`mirror`); `SET_DUAL_CARRIAGE`
  still works (5.1).
- [x] Failing tests in `start-options.test.ts` and `upload-match.test.ts`: a file whose `idexMode` is
  not its profile's mode gives the refusal `mode_mismatch` and an upload mismatch; a copy file on a copy
  profile gives neither (5.3). Until Phase 2, a matching copy or mirror plate is still refused at the
  start with `copy_mode`.
- [x] Rename nothing that is stored; add `mode_mismatch` to the refusal words (English and Ukrainian:
  "The file is for another printer mode") and to `errors.ts`.
- [x] The profile candidates in `api/src/uploads.ts` add the profile's Orca model name from its source
  reference to `modelKeys` (4.7), with a test: a file naming "Whiskers Works Cat Tower 500 COPY MODE"
  fits the copy profile of the folded model.

#### Task 1.4: folding on import

- [x] Failing tests in `packages/catalog-orca/src/source.test.ts` on the folder transport with a
  fixture vendor holding "Cat Tower 500", "Cat Tower 500 COPY MODE" and "Cat Tower 500 MIRROR MODE":
  `models()` lists only "Cat Tower 500" (4.2); `resolve(key, ['0.4'])` returns three profiles with modes
  `single`, `copy`, `mirror`, the copy and mirror ones with their strip as bed and their Orca model name
  in the ref (4.1); a mode model without its single model stays listed and its profiles carry the mode
  (4.3).
- [x] `CatalogProfile` gets `mode`; the mode comes from the preset's `printer_model` ending in
  " COPY MODE" or " MIRROR MODE" (any case) when the vendor has the model before that suffix.
- [x] Failing tests in `printer-models.test.ts` for `importModel`: importing the single model while a
  stored mode model of the same source and vendor exists moves its profiles (ids kept), sets their mode
  and bed, moves its light descriptors and settings overrides when the target has none of that kind,
  deletes the empty model and releases its picture (4.4); a printer on a moved copy profile goes to the
  single profile of the same nozzle, or keeps its profile when there is none (4.5).
- [x] The catalog service's preview counts the mode profiles (`catalog.ts`, `#compare`), with a test in
  `routes/catalog.test.ts`.

#### Task 1.5: folding what is stored

- [x] Failing migration test: a database with the two Orca models of the fixture (single and
  "… COPY MODE", one 0.4 profile each, a plate on the copy profile) ends with one model, two profiles,
  modes set, the plate on the same profile id, and no "… COPY MODE" model (4.6).
- [x] Migration in SQL with the rule of 4.1 and 4.4, in the same pull request as Task 1.1's column or
  right after it. It touches only rows with `source = 'orca'`.

#### Task 1.6: screens of the catalog

- [x] `ProfileDialog.tsx`: the field "Mode" (Single, Copy, Mirror) beside the nozzle fields; the
  server's `profile_has_plates` refusal shows in an `Alert`. Test beside the dialog's.
- [x] `PrinterModelsView.tsx`: profiles grouped by nozzle with their modes (10.1).
- [x] The printer's settings show "Also prints copy and mirror plates of this model." under the profile
  when it has mode profiles (10.2).
- [x] `pnpm i18n:extract` with Ukrainian; style-guide review at the four widths.
- [x] `docs/user/{en,uk}/getting-started/printers.md`, "Give it a profile": a printer with copy and mirror
  modes is one model whose profiles are its modes; bind the printer to the single profile. Stamp the
  Ukrainian page, retake the printer settings shot if it shows the profile field.

### Phase 2: copy and mirror plates by hand (after the rethink)

The owner chose the drawings of the plate page and the start dialog on 27 November (spec 10.7):

- The plate page keeps the total in the yields, "Laser mouse ×8", with a line under it per head:
  "Left head: 4 · Right head: 4". A mirror plate shows its parts' chips the same way.
- The start dialog lists a spool per head ("Left head (T0) · gives 4 laser mice") with the existing
  tool spool lines, and under each head its own tick "Count it for the row «…»" with the row of that
  head's colour, its queue and how many are left.

#### Task 2.1: mirror twins

As before (see "Before the rethink"): `parts.mirror_twin_id`, the route, `PartDetail.tsx`.

#### Task 2.2: yields per head

- [ ] Failing tests in core for `headSets(plate, mode, twins)` as before (6.1, 6.3, 6.5, 6.6).
- [ ] Use it wherever a plate's count per print is shown or planned: the plate list and page, the
  queue rows and their time bars (`queue-outlook.ts`, the player's forecast), the farm page, bot texts
  and the start dialog.

#### Task 2.3: runs per head

- [ ] Migration: `print_run_slots.head integer not null default 0` and
  `print_run_allocations.head integer not null default 0`, the primary key of `print_run_slots`
  widened to `(run_id, slot, head)`; described.
- [ ] A run counts to a row per head: `print_runs.row_id` stays the first head's row and a
  `print_run_rows (run_id, head, row_id)` table, or a head on the run's row link, holds the rest;
  pick the smaller change when building, described.
- [ ] Failing tests in `outcome.test.ts`: a copy run with orange on head 0 and white on head 1 counts
  four orange mice to the orange row's `made` and four white ones to the white row's (`madeLines`,
  `partCounts`), each line with its head's filament; with both heads orange both sets count to one
  row; a skipped object rejects one part on each head, the twin on the second head of a mirror run
  (6.7), each returned to its head's row.
- [ ] `run-outcomes.ts`: binding an external run uses `printsProfiles` (`#checkProfile`,
  `bindOptions`).

#### Task 2.4: starting a copy plate

- [ ] Failing tests in `start-options.test.ts`: a copy plate on a printer that prints its profile is no
  longer refused as `copy_mode`; a copy plate whose objects leave the strip is `bed_too_small` (7.3):
  the bed check reads the plate profile's own bed, not the printer's.
- [ ] `start-checks.ts`: a copy or mirror version asks for a spool per head, filled from `toolSpools()`
  (7.1). `PrintFlow.tsx` shows a spool picker per head (10.5), after the owner's yes on the drawing.
- [ ] Drop `copy_mode` from the refusals and their words once nothing gives it.

#### Task 2.5: a mode left behind

As before: the adapter's `idexMode`, the needs-check reason `idex_mode_left`, its words, and
`docs/user/{en,uk}/daily-work/checks.md`.

### Phase 3: the player and outside schedulers (after the rethink)

#### Task 3.1: which plates a printer takes

- [ ] Failing tests in `player/walk.test.ts`: Tiger on the 0.4 single profile is offered a row's copy
  plate of the 0.4 copy profile and not one of the 0.6 copy profile; a printer with `idex_mode_left`
  has no candidates (9.5).
- [ ] `DecidePrinter` gets `profileIds` (from `printsProfiles`), filled in `api/src/player-input.ts`;
  `fitsPrinter` and `queue-outlook.ts` use it. Outside schedulers get it in
  `scheduler-request-input.ts` and the OpenAPI schema; `pnpm api:generate`.

#### Task 3.2: head spools and row counts

- [ ] Failing tests: a copy or mirror plate is a candidate only when each head's spool passes the
  colour rules of a row in the queues the printer walks (9.2, owner 27 November); Tiger with orange and
  white and only an orange row gets no copy candidate; with an orange and a white row it does, and the
  start reserves the parts of each row. Each head's spool must hold the slot's grams and last while
  nobody is there (9.3, `spoolLasts`); single plates use the first head (9.6).
- [ ] The player counts a copy plate's parts per print as both heads' sets (`RowLeft`, the alignment
  of a variant), so a row with a single plate and a copy plate of laser mice as variants reaches its
  target in half the prints (9.4 without a value score).

#### Task 3.3: the worked example

- [ ] A player test beside `player/fixtures.ts`: a row of 16 laser mice with a single plate of four and
  a copy plate of four per head; Tiger takes the copy plate and the row is done after two prints.
- [ ] `tools/player-day` on a farm with Tiger: the copy plate appears as Tiger's next plate with
  "Laser mouse ×8".

### Before the rethink

The original Phases 2 and 3, kept for reference.

#### Phase 2 (original)

##### Task 2.1: mirror twins

- [ ] Failing repository tests: setting a twin pairs both parts, clearing clears both, a part cannot be
  its own twin, an archived part cannot become one, parts whose role names differ are refused with
  `twin_roles_differ` (6.3, 6.4).
- [ ] Migration: `parts.mirror_twin_id uuid null references parts(id) on delete set null`, described.
- [ ] Route on the part (`PUT /api/parts/:id/mirror-twin` with `{ partId | null }`), permission of
  editing the catalog; `pnpm api:generate`.
- [ ] `PartDetail.tsx`: "Mirror twin" with a part picker and a clear button (10.3).

##### Task 2.2: yields per head

- [ ] Failing tests in core for a new `headSets(plate, mode, twins)`: a copy plate's yields repeat for
  the second head; a mirror plate's second set takes each part's twin, or the part itself without one;
  a single plate has one set (6.1, 6.3, 6.5). Totals for display sum the sets (6.6).
- [ ] Use it wherever a plate's count per print is shown or planned: plate list and page, farm page,
  bot texts, the start dialog, `scheduler-input.ts`.
- [ ] `PlateDetail.tsx` shows the mode next to the profile and the sets per head; the plate list marks
  the mode (10.4).

##### Task 2.3: runs per head

- [ ] Migration: `print_run_slots.head integer not null default 0` and
  `print_run_allocations.head integer not null default 0`, primary key of `print_run_slots` widened to
  `(run_id, slot, head)`; described.
- [ ] Failing tests in `outcome.test.ts` and `order-book.test.ts`: a copy run with orange on head 0 and
  white on head 1 lands four orange and four white mice in lots of their filaments (6.2); a skipped
  object rejects one part on each head, and the twin on the second head of a mirror run (6.7).
- [ ] The allocation proposal works per head (7.2), with a test.

##### Task 2.4: starting a copy plate

- [ ] Failing tests in `start-options.test.ts`: a copy plate on a printer that prints its profile is no
  longer refused as `copy_mode`; a copy plate whose objects leave the strip is `bed_too_small` (7.3).
- [ ] `start-checks.ts`: a copy or mirror version asks for a spool per head, filled from `toolSpools()`
  (7.1). `PrintFlow.tsx` shows a spool picker per head for it (10.5), after the owner's yes on the
  drawing.

##### Task 2.5: a mode left behind

- [ ] Failing adapter test in `packages/adapter-moonraker`: the snapshot reports `idexMode` `single`,
  `copy` or `mirror` from `dual_carriage.carriage_1` (`PRIMARY`/`INACTIVE` are single), and from
  `dual_carriage.carriages` on `generic_cartesian`; null without `dual_carriage` (8.1). The simulator in
  `packages/moonraker-sim` can report `dual_carriage` for one printer.
- [ ] Failing tests in `farm.test.ts`: a printer not printing that reports copy mode gets the needs-check
  reason `idex_mode_left` at the end of a print, at connection and before a start (8.3, 8.5); a print
  running in copy mode does not; confirming the check is refused while the printer still reports copy
  mode, with the spec's message (8.4).
- [ ] Migration: add `idex_mode_left` to the check constraint of `printers.needs_check_reason`, with the
  column description updated.
- [ ] The reason's words in the web (tile, printer page, walk-through) and the bot's check notification
  (10.6), English and Ukrainian ("Left in copy mode" / "Left in mirror mode").
- [ ] `docs/user/{en,uk}/daily-work/checks.md` gets the new reason; stamp, retake no shot unless one shows
  it.

#### Phase 3 (original)

##### Task 3.1: two head spools

- [ ] Failing tests in `packages/core/src/scheduler`: `SchedulerPrinter` gets `headSpools` for an IDEX
  printer (head 0 and head 1, from the per-tool spools); a copy candidate on Tiger with orange on head 0
  and white on head 1 fills the orange order with the first set and the white order with the second
  (9.2); a head whose spool fits no order sends its set to free stock; each head's spool must hold the
  slot's grams (9.3); a printer with `idex_mode_left` has no candidates (9.5); single plates use head 0
  (9.6).
- [ ] `startsByHandOnly` stays true for single plates fed by two tools and becomes false for copy and
  mirror plates with one slot.
- [ ] `production/scheduler-input.ts` fills `headSpools` from the farm's per-tool spools.

##### Task 3.2: the worked example

- [ ] A replay fixture beside `scheduler/fixtures/laser-mouse.ts`: Tiger with a single and a copy plate
  of laser mice and two open orders; the engine picks the copy plate and both orders get their mice
  (9.4). Record the decision in the scheduler's decision log test.
- [ ] Shadow-mode check on the simulator: a copy plate appears as Tiger's next plate with "Laser mouse
  ×8".
