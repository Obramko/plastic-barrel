# Slicer settings of a plate version: plan

**Goal:** a plate version keeps the slicer settings its file was sliced with and shows them in a dialog
on the plate page: the profiles, what changed since another version, what changed from the base
profiles, and every key.

**Spec:** `docs/superpowers/specs/2026-11-14-plate-version-slicer-settings-design.md`

**Architecture:** the gcode reader in `@plastic-barrel/core` keeps the settings block as a plain
key/value map (`SlicerSettings`). A pure function, `describeSlicerSettings`, turns such a map into
profiles and keys changed from the base profiles; it does not care where the map came from, so the
project 3MF design (`2026-11-14-plate-version-project-design.md`) can feed it the values of
`Metadata/project_settings.config` later. Every way a file comes in (the browser, the API, slicer
addresses through both the OctoPrint and the Moonraker routes, uploads in parts) ends in
`UploadService.receive`, which reads the file once; the settings ride on the upload's analysis until
the upload is decided, and confirming copies them to a new table `plate_version_settings`. A background
pass fills versions stored before the change from their compressed originals.

**Tech stack:** TypeScript, Kysely + PostgreSQL, Fastify + TypeBox, React + TanStack Query + Lingui,
vitest.

## Constraints

- Only keys between the block markers of the PrusaSlicer family are kept: `; CONFIG_BLOCK_START` /
  `; CONFIG_BLOCK_END` (OrcaSlicer, Bambu Studio) and `; <name>_config = begin` / `= end` (PrusaSlicer,
  SuperSlicer). The markers themselves are not keys.
- At most 5000 keys; a value longer than 64 KiB is cut to that length and its key listed as cut.
- `inherits_group` and `different_settings_to_system` are `;`-separated lists whose items are quoted
  C-style when they hold `;` or spaces (OrcaSlicer writes `"brim_type;sparse_infill_density";;print_host`).
  The first item is the print, the last the printer, the ones between the filament slots.
- The settings never travel in the uploads API: they stay out of `UploadSchema`.
- Deleting a version's files keeps its settings row; deleting the version drops it.
- The background pass reads one file at a time, yields between files, stops when the server closes and
  skips what is already filled, so it can be stopped and started again.
- `.gcode.3mf` is still refused with 415 on main; reading settings from it is left to the project 3MF
  design, which brings the 3MF reader.

## Task 1: Reader keeps the block (test first)

**Files:** `packages/core/src/printing/slicer-settings.ts`, `slicer-settings.test.ts`, `gcode-read.ts`,
`gcode-read.test.ts`, a new fixture `fixtures/orca-wand-handles-settings.gcode`.

- `GcodeAnalysis.settings: SlicerSettings | null`: `{ slicer: { name, version }, values, cut }`.
- The fixtures of OrcaSlicer, Bambu Studio, PrusaSlicer and SuperSlicer give their block and nothing from
  outside it (`filament used [g]`, `estimated printing time` stay out); the unknown slicer gives null; a
  file without markers gives null; a long value is cut and listed.
- `describeSlicerSettings` splits `inherits_group` and `different_settings_to_system` into print, slots
  and printer and names the profiles from `print_settings_id`, `filament_settings_id` and
  `printer_settings_id`.
- `UploadAnalysis` carries `settings` as optional: an upload stored before the change lacks it.

## Task 2: Storage (test first)

**Files:** migration `0103-plate-version-settings.ts`, `packages/db/src/plate-version-settings.ts` and
test, `plate-uploads.ts`, `database.ts`, `docs/schema.md`.

- Table `plate_version_settings`: `version_id` primary key referencing `plate_versions` on delete cascade,
  `settings` jsonb (null when the file carried no block), `read_at`. `describeTable` for all of it.
- `PlateVersionSettingsRepository`: `put(trx | db, versionId, settings, at)` (insert, nothing on
  conflict), `get(versionId)` (row or null), `missing()` (ids of versions with an original file and no
  row, oldest first).
- Deciding an upload drops `settings` from its stored analysis.

## Task 3: Upload and confirmation (test first)

**Files:** `packages/api/src/uploads.ts`, `uploads.test.ts`, `app.ts`.

- `receive` stores the settings on the waiting upload; the uploads API does not show them.
- `confirm` (by hand and the automatic version) writes the row in its transaction when the upload carries
  `settings`; an upload stored before the change writes nothing and leaves the version to the pass.
- Deleting the version's files keeps the row.

## Task 4: Background pass (test first)

**Files:** `packages/api/src/slicer-settings-backfill.ts` and test, `main.ts`.

- Reads the stored original of each version in `missing()`, one at a time, and writes its row; a version
  whose files are gone is not listed; a file that fails to read is logged and skipped until the next start.
- Started from `main.ts` after the server listens, stopped on shutdown. Tests run it directly.

## Task 5: API (test first)

**Files:** `packages/api/src/routes/plate-version-settings.ts` and test, `app.ts`, `pnpm api:generate`.

- `GET /api/plate-versions/{id}/settings`, permission `catalog.view`: `state` (`read`, `not_written`,
  `unknown`), `slicer`, `profiles`, `changedFromBase`, `settings` (sorted `key`, `value`, `cut`); 404
  `version_not_found`.

## Task 6: Web dialog (test first)

**Files:** `packages/web/src/features/production/VersionSettings.tsx` and test, `PlateDetail.tsx`,
catalogs.

- A "Settings" button on each row of the versions table opens a wide dialog: profiles with their base,
  "Changed since version N" with a select of the plate's other versions, "Changed from the base
  profiles" by group, "All settings" folded with a search, and the note about per-object settings.
- Version 1 says it has nothing to compare with; `not_written` and `unknown` say so.
- Keys in monospace; a long value folds to its first line.
- Tests: a version with a previous one, version 1, a version without settings. Then render at 1728,
  1440, 390 and 375 and run the style guide's Review section.

## Task 7: Checks and PR

- `pnpm check:changed`, root `pnpm typecheck`, `pnpm size:web`, `pnpm i18n:check`,
  `pnpm docs:schema --check`, `pnpm api:generate --check`.
