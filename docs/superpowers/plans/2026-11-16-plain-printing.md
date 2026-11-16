# Plain Printing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended)
> or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`)
> syntax for tracking.

**Goal:** A person prints a file without a plate, from the OrcaSlicer plugin's window or from the farm. The
file stays on the farm as a one-off file: it keeps history, mileage and spool use, delivers no parts and can
become a plate later. Plates that yield no parts (service plates) can be made and printed.

**Architecture:** A one-off file is an upload in a new state, `one_off`. The start service gets a third
target, an upload, which puts the upload's file on the printer and runs the usual start without an
allocation. Runs and printer files point at the upload, so linking it later moves the runs to the version.
The plugin's lookup and session learn about printers and one-off choices; the window grows one choice. The
Plates page gets a section. A plate gets a `service` flag that lets its versions yield nothing.

**Tech Stack:** TypeScript on Node 24, Fastify with TypeBox, Kysely on PostgreSQL, React with React Aria
Components and Lingui, vitest; Python 3.12 for the plugin (`unittest`).

**Spec:** `docs/superpowers/specs/2026-11-16-plain-printing-design.md` ("the spec"; bare section numbers
below are its own). It builds on `2026-10-31-m2b-files-printing-design.md` ("M2b") and
`2026-11-15-orca-plugin-design.md` ("the plugin design").

**Where `main` stands (16 November 2026, `1d0edb1f`):**

- `print_runs` (`packages/db/src/migrations/0061-print-runs.ts`) has a nullable `version_id`, `source`
  (`manager | printer | external`), `path`, `yields` (`{}` for a run with no version) and `started_via`
  (`web | bot | printer`, migration 0098). `packages/db/src/print-runs.ts` and
  `packages/core/src/printing/run.ts` already allow a run with no version.
- The start service (`packages/api/src/print-start.ts`) has two targets: a version and `{ kind: 'file' }`, a
  path on the printer (around lines 454-533). The route `POST /api/printers/:id/print`
  (`packages/api/src/routes/print-start.ts`) takes `{ versionId, allocation, spools? }` or
  `{ path, sizeBytes, modifiedAt }`; the start preview takes `path`. File starts check only
  `printerRefusals` (`fileStartRefusals` in `packages/core/src/printing/start-options.ts`).
- Putting a file on a printer works only for a version: `PrinterFileService.ensure(printerId, versionId)`
  in `packages/api/src/printer-files.ts` uploads the version's marked file; `dispatcher.uploadPlate` needs a
  `SchedulerPlate`. `printer_files` has `version_id` (nullable) and `origin`.
- Uploads: `UploadService.receive` in `packages/api/src/uploads.ts`, the table helpers in
  `packages/db/src/plate-uploads.ts` (uses of the stored file: consumer `plate_upload`, roles `original`,
  `thumbnail`, `project`; confirming detaches them, discarding purges them). States `waiting`,
  `confirmed`, `discarded`.
- The plugin's routes are in `packages/api/src/routes/slicer-farm.ts`: `farm/info` (`canConfirm`),
  `farm/plate-links/lookup`, `farm/sessions` (with `slicerPlate`, `target`, `autoVersion`, `remember`) and
  the finish. Links are `slicer_plate_links` (migration 0112) with a non-null `plate_id`. The plugin is
  `packages/orca-plugin/plastic_barrel_orca.py`: `WINDOW_HTML`, `window_html`, `STRINGS` (en, uk), tests in
  `packages/orca-plugin/tests`.
- The run tracker (`packages/api/src/run-tracker.ts`) recognises a printer's file by its `printer_files`
  record (`#recordedVersion`) and adopts the rest as `external`. `SpoolRunout.#load`
  (`packages/api/src/spool-runout.ts`) follows nothing when `versionId` is null, so such runs record no
  filament curve. `packages/db/src/printer-stats.ts` reads run filament only from `filament_curve` and skips
  history jobs that a run claimed.
- `POST /api/print-runs/:id/repeat` refuses a run with no version (`repeat_no_version`,
  `packages/api/src/repeat.ts`). Binding (`runs-outcome.ts`, `BindRun.tsx`) is for `external` runs only.
- `validateVersion` (`packages/core/src/production/plates.ts`) refuses a version with no yields.
- Web: `FilesNeedingAttention.tsx`, `LinkFileDialog.tsx`, `PlateNameChoice.tsx` in
  `packages/web/src/features/files`; `PlatesView.tsx` in `features/production`; `StartDialog.tsx`,
  `PlatePicker.tsx`, `PrinterChooser.tsx`, `RunHistory.tsx`, `runPlate.ts` in `features/printing`;
  `PrinterFileBrowser.tsx` holds **Print once** for a printer's file.
- Farm settings live in `packages/core/src/settings.ts` (`gcodeMaxMiB` and `plateAutoVersion` are
  examples) and are listed in `packages/api/src/routes/settings.ts`; the **Files** tab is in
  `packages/web/src/features/settings`.
- The newest migration is `0113-spool-history-by-hand.ts`.

## Global Constraints

- Node 24. One logical change per commit in the format of `CONTRIBUTING.md`, last line
  `Co-Authored-By: Claude <noreply@anthropic.com>`. Copy `.private-terms` into the worktree first.
- Write the failing test first. Domain code reads no system time. Run only the touched tests and
  typecheck; the coordinator runs the full `pnpm check`.
- One migration, with the next free number on `origin/main` at the time of the pull request (check again
  before it is merged). `describeTable` for every new column; `pnpm docs:schema`.
- `pnpm api:generate` after route changes. No new permission.
- A server you run sets `PB_PRINT_WRITE_HOSTS=127.0.0.1` and talks only to `pnpm dev:sim`.
- UI follows `docs/design/style-guide.md` and its Review at 1728, 1440, 390 and 375. Ukrainian strings use
  «ви»; `pnpm i18n:extract`; every message has `uk`.
- User docs in English and Ukrainian in the same pull request, `pnpm docs:user --stamp` after the Ukrainian
  page, shots retaken with `pnpm docs:screenshots --only <shot>`.
- Examples use cats and cat toys only.

## Phases

Each phase is one pull request. Phases 3 and 4 both need phase 2 and can go in parallel.

### Phase 1: data and rules

#### Task 1.1: the migration

**Files:** `packages/db/src/migrations/<next>-one-off-files.ts`, `docs/schema.md`.

- [ ] `plate_uploads.state` accepts `one_off` (check constraint).
- [ ] `print_runs.upload_id` and `printer_files.upload_id`: uuid, nullable, references `plate_uploads`, on
  delete set null. An index on each.
- [ ] `print_runs.started_via` accepts `slicer`.
- [ ] `plates.service`: boolean, not null, default false.
- [ ] `slicer_plate_links.plate_id` nullable; `one_off_printer_id` (references `printers`, on delete set
  null); a check that `plate_id` is set or the row is a one-off link. Add a column `kind` (`plate` |
  `one_off`, default `plate`) if the check reads more clearly with it.
- [ ] `describeTable` text for each new column and changed meaning; run `pnpm docs:schema`.
- [ ] Test: the migration runs on a database with links, uploads and runs, and the old rows keep their
  meaning.

#### Task 1.2: service plates in the core

**Files:** `packages/core/src/production/plates.ts` and its tests; `packages/db/src/plates.ts` (or where
plates are read and written).

- [ ] `Plate` gains `service: boolean`. `validateVersion` takes the plate's `service` and accepts no yields
  only then; a service plate's version with yields is refused too (`service_yields`).
- [ ] The scheduler input skips service plates (`packages/core/src/production/scheduler-input.ts`), with a
  test that a service plate is never a candidate.
- [ ] Order, part and product queries that list plates by what they yield leave service plates out; a test
  for the part's plate list.

#### Task 1.3: one-off start rules

**Files:** `packages/core/src/printing/start-options.ts` and tests.

- [ ] A third start target, an upload's reading: the refusals of a version's file (profile, bed, tools, copy
  mode) plus the printer's, without the ones that need a plate. A file whose reading has filament changes at
  a pause is refused with `one_off_pause_change` (spec 2.4).
- [ ] The words of each refusal for the plugin's printer list come from the same function, so the window
  and the start dialog say the same thing (spec 3.2).

#### Task 1.4: mileage for runs without a curve

**Files:** `packages/db/src/printer-stats.ts` and its test.

- [ ] In `activity`, a run's filament is its curve's last point, or else the `filament_mm` of the history job
  with the run's `job_id`. Test with a one-off run, a `Print once` run and an external run, each with a
  history job, and a version's run whose job must not count twice.

### Phase 2: one-off files in the API

#### Task 2.1: the upload becomes one-off

**Files:** `packages/db/src/plate-uploads.ts`, `packages/api/src/uploads.ts`, a route file for uploads,
tests.

- [ ] `makeOneOff(uploadId, by)`: from `waiting` to `one_off`, keeping the uses of the stored file;
  `decided_by` and `decided_at` set. Refused for any other state.
- [ ] `POST /api/uploads/{id}/one-off` (`files.confirm`).
- [ ] `GET /api/one-off-files`: each with sender, source, profile, created time, its open run (printer and
  progress), the number of runs, the last run's end and printer, why it cannot start (spec 2.3, 2.4) and,
  with `oneOffKeepDays`, when it goes. Newest first.
- [ ] Discarding a one-off upload works as for a waiting one; its runs keep `upload_id` null afterwards and
  their path and name.

#### Task 2.2: putting a one-off file on a printer

**Files:** `packages/api/src/printer-files.ts`, settings, tests on the simulator.

- [ ] Settings `oneOffFolderName` (text, "One-off") and `oneOffKeepDays` (integer, 0 or empty = keep) in
  `packages/core/src/settings.ts`, listed in the settings route.
- [ ] `ensureUpload(printerId, uploadId)`: the path is `{printerPathPrefix}/{oneOffFolderName}/{name}`, with
  the same replacements and transliteration as a version's path and the same rule for a name already taken
  (M2b 3.1, 3.2). No marker. A `printer_files` row with `upload_id`, origin `uploaded`.
- [ ] Keeping space free (`packages/core/src/printing/storage-cleanup.ts`, `printer-storage.ts`) treats the
  row as the farm's file and protects it while a run of it is open.
- [ ] The run tracker recognises a start of the file from the printer's screen through the row: a `printer`
  run with the `upload_id`, no version.

#### Task 2.3: starting a one-off file

**Files:** `packages/api/src/print-start.ts`, `packages/api/src/routes/print-start.ts`, tests.

- [ ] The route takes `{ uploadId, spools?, overrideBlock?, power?, overrideHeat? }` (`prints.start`); the
  start preview takes `uploadId` and answers like a version's preview without allocation.
- [ ] The service's upload target: step 1 of M2b 5.7 uploads with `ensureUpload`; pre-heat from the reading's
  first-layer bed temperature; the run is `manager`, no version, `upload_id` set, yields `{}`, no
  allocation, `started_via` as given.
- [ ] `SpoolRunout` follows a run with an `upload_id` from the upload's reading (spec 5.2); the end note uses
  the slicer's time.
- [ ] `POST /api/print-runs/{id}/repeat` accepts a run whose upload is `one_off`; refused with
  `repeat_file_gone` once it is discarded.

#### Task 2.4: linking a one-off file, and service plates

**Files:** `packages/api/src/uploads.ts` (confirm), `packages/db/src/print-runs.ts`, tests.

- [ ] Confirming a `one_off` upload into a version (next version or new plate) sets `version_id` on every
  run with that `upload_id` and lands nothing (spec 8.2). Test with three runs: history names the version,
  the version's real print time counts the complete ones, stock is unchanged.
- [ ] Confirming takes `service: true` with a new plate, making a service plate whose version has no
  objects mapped and no yields.
- [ ] `printer_files` rows of the upload get the version.
- [ ] A one-off slicer plate link becomes a plate link when the confirm asks to remember (spec 8.3).

#### Task 2.5: keeping and notifications

**Files:** the file storage cleanup job, `packages/core/src/notifications` (or where kinds live),
`packages/api/src/uploads.ts`, tests.

- [ ] Once an hour, with `oneOffKeepDays` N > 0: discard `one_off` uploads whose last run ended more than N
  days ago, or that arrived more than N days ago and never printed, and that have no open run. The clock
  comes from `Clock`.
- [ ] Notification `one_off_waiting` (spec 4.5): to people with `prints.start` who get farm notifications,
  and the sender, with a link to **Print once**. Words in English and Ukrainian, in the web app and the bot.
- [ ] `pnpm api:generate`.

### Phase 3: the plugin

#### Task 3.1: lookup and session

**Files:** `packages/api/src/routes/slicer-farm.ts`, tests.

- [ ] `farm/info` adds `canStart` (`prints.start`) and `canUpload`.
- [ ] `farm/plate-links/lookup` returns, for people with `prints.start`, the printers of the profile in the
  farm's order, each with whether it can start this file and the reason in the farm's language (task 1.3),
  its loaded spools with remaining weight, and a warning when the file needs more; and the remembered
  one-off choice for the slicer plate.
- [ ] `farm/sessions` takes `oneOff: { printerId | null }` and `servicePlate`. At the finish: the upload
  becomes one-off; with a printer and `prints.start`, the start of task 2.3 with `started_via` `slicer`, the
  loaded spools and no override (a block refuses, a full budget waits, stray heat refuses); the answer
  carries the run or the refusal. Without `prints.start` a printer is ignored and the file waits. A one-off
  that waits sends `one_off_waiting`.
- [ ] Remember: a one-off choice writes a one-off link for the slicer plate with the printer, unless the
  slicer plate has a plate link, which stays.
- [ ] `servicePlate` with a new plate's name makes a service plate at once when the file was sliced for the
  address's profile, otherwise the file waits with the name and the box filled in.
- [ ] Tests on the simulator: a free printer starts; an uncleared plate leaves a one-off with the reason; a
  person without `prints.start` gets no printers; the remembered choice.

#### Task 3.2: the window

**Files:** `packages/orca-plugin/plastic_barrel_orca.py`, `packages/orca-plugin/tests`.

- [ ] The window shows for a person with `files.confirm` or `files.upload` (spec 3.3); plate choices only
  with `files.confirm`, printers only with `canStart`.
- [ ] The choice **Print once** under a rule, the printers as radio buttons (greyed ones disabled with
  their reason), **Pick on the farm** last. The button reads **Print on Tiger** or **Send**. The two boxes
  hide while **Print once** is chosen. **Service plate, no parts** under **New plate**.
- [ ] The window opens on the remembered choice (spec 3.4).
- [ ] The notification after the finish: "Keychain cat.gcode: starting on Tiger", or the printer's refusal
  and that the file waits among one-off files.
- [ ] Strings in English and Ukrainian. Bump the plugin's version; the farm serves the new file.
- [ ] `pnpm test:orca-plugin`.

### Phase 4: the screens

#### Task 4.1: the one-off files section

**Files:** `packages/web/src/features/files/OneOffFiles.tsx` (new), `PlatesView.tsx`, queries, tests.

- [ ] The section **One-off files** between **Files that need attention** and the printer profiles, absent
  when empty; ten rows and **Show N more**; each row as in spec 4.1; the line above the list follows
  `oneOffKeepDays`.
- [ ] **Print once** opens `PrinterChooser` for the file's profile and then `StartDialog` with an upload
  target (spools, warnings, overrides, camera; no allocation; "no plate, no parts").
- [ ] **Link to a plate…** opens `LinkFileDialog` on the upload. **Delete** asks once (`ConfirmDialog`).
- [ ] Live updates through the existing upload and run events.

#### Task 4.2: **Link the file** and service plates

**Files:** `LinkFileDialog.tsx`, `PlateNameChoice.tsx`, `PlatesView.tsx`, `PlatePicker.tsx`, tests.

- [ ] A third choice **Print once** in **Link the file**: makes the upload one-off and, with
  `prints.start`, opens the printer chooser.
- [ ] **New plate** gets the box **Service plate, no parts**; with it the object map and the products are
  hidden.
- [ ] The plates list and the plate page show the mark **Service**; the plate picker of a printer page puts
  service plates in a group **Service** after the plates needed now.

#### Task 4.3: runs, history and settings

**Files:** `RunHistory.tsx`, `runPlate.ts`, the repeat button, `features/settings` (Files tab), tests.

- [ ] A one-off run shows the file name and "no plate"; **Repeat** is offered while its file is kept.
- [ ] `oneOffKeepDays` and `oneOffFolderName` on the **Files** tab with descriptions and examples.
- [ ] `pnpm i18n:extract`, the Ukrainian strings, the style guide's Review on every changed screen.

### Phase 5: user documentation

Can ride with phase 4.

- [ ] `getting-started/orcaslicer-plugin.md`: **Print once** in "Where a plate goes", who sees what, what
  happens when the printer refuses.
- [ ] `getting-started/slicer-address.md`: "What happens to a file" names one-off files.
- [ ] `getting-started/first-print.md`: one-off files beside **Print once** of a printer's file; service
  plates; neither delivers parts; linking a one-off file later.
- [ ] Shots: the Plates page with one-off files, and **Link the file** with **Print once** and the service
  box. The docs have no shot of the plugin's window today; add one only if `pnpm docs:screenshots` can
  render the window's HTML with fixture data, otherwise describe it in words as the page does now.
- [ ] Both languages; `pnpm docs:user --stamp` and `--check`.

### Hand-over, per phase

The pull request lists what was not verified on real hardware (a start from OrcaSlicer on a real printer is
the owner's to try), the departures from this plan and the decisions taken while building.
