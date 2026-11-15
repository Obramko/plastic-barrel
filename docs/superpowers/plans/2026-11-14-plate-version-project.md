# The project file of a plate version: plan

**Goal:** a person attaches the slicer project (a 3MF with models and plates) to a plate version or to a
waiting upload; the farm checks that it belongs, keeps it, shows the settings changed on single objects
and lets people download it.

**Spec:** `docs/superpowers/specs/2026-11-14-plate-version-project-design.md`

**Architecture:** the reading is split in two. `@plastic-barrel/core` gets the pure part: it takes the
text of the few entries the farm reads (`3D/3dmodel.model`, `Metadata/model_settings.config`,
`Metadata/project_settings.config`, `Metadata/layer_config_ranges.xml`) and gives the objects, plates,
global settings and the settings changed on objects; it matches a plate against a version's object
names and lists the settings that differ from the version's stored settings. The API package gets a
small zip reader that reads the central directory and single entries of a stored file through
`FileStore.open` with byte ranges, so the archive is never unpacked and the meshes are never read; the
web package imports core and must not pull in `node:zlib`. No zip or XML dependency is added: the
reader needs the central directory and raw inflate only, and the XML of these entries is flat
`<tag key="…" value="…"/>` markup.

**Tech stack:** TypeScript, Kysely + PostgreSQL, Fastify + TypeBox, React + TanStack Query + Lingui,
vitest.

## Constraints

- At most 10 000 zip entries; an entry read is limited to 64 MiB uncompressed; only the four entries
  above are read. ZIP64 records are understood, encryption is refused.
- A 3MF without `3D/3dmodel.model` is not a project. One whose build has no items (a sliced
  `.gcode.3mf`, packed without models) is refused as `sliced_file`. A PrusaSlicer project
  (`Metadata/Slic3r_PE.config`) is kept unchecked.
- Object names compare after dropping OrcaSlicer's `_id_N_copy_M` suffix, lowercased, with every run of
  characters other than letters and digits made one `_`: whatever the slicer did to spaces, both sides
  read the same. Copies are counted from the plate's `model_instance` entries.
- A key changed on an object, part or layer range is one that `project_settings.config` has too; the
  rest of the metadata (`name`, `matrix`, `source_*`) is bookkeeping. `extruder` sits on every object and
  is left out: the version's slots already say which filament prints what.
- Settings compare key by key over the keys both sides have; a list in the project equals the file's
  value joined by `,` or by `;` (quoted C-style), and `\n` in the file is a newline. Keys the version
  keeps cut are skipped.
- The project kind is stored plain (3MF is compressed already), on disk by default, within the farm's
  `projectMaxMiB` (default 256).
- A check stores the bytes like any upload and registers no use; the hourly cleanup removes them.

## Task 1: Reader in core (test first)

**Files:** `packages/core/src/printing/slicer-project.ts`, `slicer-project.test.ts`, `index.ts`.

- `readSlicerProject(entries)`: `{ kind: 'project', slicer, settings, objects, plates }`,
  `{ kind: 'unchecked', slicer }` for PrusaSlicer, or `{ kind: 'refused', reason }`.
- `matchProjectPlate(project, objectNames)`: `matched` with the plate, `none`, or `pick` (no names in the
  gcode and several plates).
- `projectSettingsDifferences(project, settings)` and `objectSettingsOf(project, plateIndex)`.
- Tests: a two-plate project matches the right plate; copies count; names with spaces and the
  suffix match; a gcode without names matches a one-plate project and asks for a pick otherwise; a
  sliced file and a PrusaSlicer project; differences; object, part and layer range settings.

## Task 2: Zip reader in the API (test first)

**Files:** `packages/api/src/project-zip.ts` and test; fixtures built in the test with a tiny zip writer
(`packages/api/src/test-zip.ts`), stored and deflated entries, cat toy names.

- `readProjectEntries(read, size)`: the four entries' text, whether `Slic3r_PE.config` is there, or a
  refusal (`not_3mf`, `too_many_entries`, `entry_too_large`).

## Task 3: Storage (test first)

**Files:** migration `0104-plate-version-projects.ts`, `packages/db/src/files/project-kind.ts`,
`packages/db/src/plate-version-projects.ts` and test, `plate-files.ts`, `plate-uploads.ts`,
`database.ts`, `core/src/settings.ts` (`projectMaxMiB`), `docs/schema.md`.

- `plate_version_files.role` takes `project`; `plate_uploads.project_sha256`; table
  `plate_version_projects` (`version_id`, `plate_index`, `slicer`, `object_settings`, `differences`,
  `attached_by`, `attached_at`).
- Deleting a version's files deletes its project and its row too.

## Task 4: Service and API (test first)

**Files:** `packages/api/src/projects.ts`, `routes/plate-projects.ts` and test, `uploads.ts` (confirm
moves the project), `routes/plate-version-settings.ts` (`objectSettings`), `app.ts`,
`pnpm api:generate`.

- `POST /api/plate-versions/{id}/project/check`, `PUT`/`GET`/`DELETE /api/plate-versions/{id}/project`,
  `PUT`/`DELETE /api/uploads/{id}/project`, and upload sessions for both targets for files over one
  request. `PUT` answers 409 `project_mismatch` with the check in the body unless `accept=mismatch`.
- `plate` picks the plate of a multi-plate project when the gcode names no objects.

## Task 5: Web (test first)

**Files:** `features/files/VersionFiles.tsx` or a new `VersionProject.tsx`, `LinkFileDialog.tsx`,
`UploadButton.tsx`, `production/VersionSettings.tsx`, `sendInParts.ts`, catalogs.

- The Versions row: a "Project" chip with the download, "Add project", replace and remove; the mismatch
  question before anything is kept.
- The Link the file dialog: an optional project drop zone.
- A project dropped where gcode is expected says it is a project and where to add it.
- The settings dialog: "Settings of single objects".
- Render at 1728, 1440, 390 and 375 and run the style guide's Review section.

## Task 6: Checks and PR

- Touched tests, root `pnpm typecheck`, `pnpm size:web`, `pnpm i18n:check`, `pnpm docs:schema --check`,
  `pnpm api:generate --check`.
