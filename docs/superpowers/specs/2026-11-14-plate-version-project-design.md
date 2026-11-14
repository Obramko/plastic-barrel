# The project file of a plate version

Status: draft, 2026-11-14. Extends M2b spec 2.4 ("Confirming an upload") and 2.5 ("The files of a plate
version"), and the file storage design (F21) with a new kind. Builds on
`2026-11-14-plate-version-slicer-settings-design.md`.

## Why

A plate version keeps the gcode it prints. The gcode holds the slicer's global settings, but not the
source models, the other plates of the slicer project, or the settings a person changed on single objects:
a brim on one part only, supports off for another, more walls on the handle. All of that lives only in the
project file the slicer saves (`.3mf`). Without it, nobody can re-slice a plate months later the way it was
made, and slicing on the server is impossible.

No slicer sends the project by itself. OrcaSlicer, PrusaSlicer and Bambu Studio upload gcode or a sliced
`.gcode.3mf`, and OrcaSlicer builds that file without the models (`SaveStrategy::SkipModel`). So the person
adds the project, and the farm checks that it belongs to the version.

## What a project 3MF holds

A 3MF is a zip. The parts the farm reads, as OrcaSlicer and Bambu Studio write them:

| Entry | What it holds |
|---|---|
| `3D/3dmodel.model`, `3D/Objects/*.model` | The meshes of every object, and the build: which object sits where |
| `Metadata/project_settings.config` | JSON: the global print, filament and printer settings, the same keys as the gcode's settings block |
| `Metadata/model_settings.config` | XML: each object and part with its name and the settings changed on it; each plate with the objects on it |
| `Metadata/layer_config_ranges.xml` | Settings changed for a range of layers |
| `Metadata/plate_N.png` | A picture of each plate |
| `Metadata/slice_info.config` | Present when the project was saved after slicing: per plate, the objects, the filaments and the print time |

A sliced `.gcode.3mf` has the same layout with empty meshes and with `Metadata/plate_N.gcode`. It is not a
project, and the farm says so when someone adds one.

PrusaSlicer's project 3MF keeps its settings in `Metadata/Slic3r_PE.config` and
`Metadata/Slic3r_PE_model.config`. The first version reads the OrcaSlicer and Bambu Studio layout and keeps
a PrusaSlicer project without checking it (see "Checking that it belongs").

## What changes for people

The running example: the plate "Wand handles x4" for the profile "Cat Tower 0.4". Whiskers slices it in
OrcaSlicer from the project "Cat wand", which has two plates: plate 1 with four handles, plate 2 with the
feather clips.

1. Whiskers saves the project in OrcaSlicer, then drags `Cat wand.3mf` onto the row of version 3 in the
   **Versions** table of the plate page, or presses "Add project" there.
2. The farm reads the project and finds the plate in it that matches version 3: "Plate 1 of the project
   matches: the same four objects, the same profiles." The project is attached; the row shows a
   "Project" chip with a download link.
3. When it does not match, the farm says what differs before anything is kept: "Plate 1 has the same
   objects, but 2 settings differ from the file of version 3: `sparse_infill_density` 20% in the project,
   15% in the file." Whiskers can attach it anyway or cancel. A project with no matching plate at all
   ("none of its plates has the objects of version 3") can also be attached anyway.
4. The **Link the file** dialog (M2b 2.4) gets an optional "Project" drop zone, so the project can come
   with the gcode. It moves to the version when the upload is confirmed.
5. Dropping a project 3MF where a gcode is expected (the plates screen, "Upload a file") no longer ends in
   "3MF is not supported yet". The farm says it is a project and asks which waiting upload or plate
   version it belongs to.
6. The settings dialog of the version (settings design) gains **Settings of single objects**: each object
   and part of the matched plate with the keys changed on it, and the layer ranges.
7. A person with `files.confirm` can replace or remove the project of a version. Removing it does not
   touch the version or its gcode.

A version has at most one project. A project may be attached to several versions: the same file in the
store, as F21 deduplicates it.

## Checking that it belongs

The farm reads only `Metadata/project_settings.config`, `Metadata/model_settings.config`,
`Metadata/layer_config_ranges.xml` and the build of `3D/3dmodel.model`, never the meshes.

1. **Which plate.** For each plate of the project, the object names on it (from `model_settings.config`)
   are compared with the object names of the version (its `EXCLUDE_OBJECT_DEFINE` names, as M2b 2.2 reads
   them). OrcaSlicer names an object in gcode by its name in the project followed by `_id_N_copy_M`
   ("Handle" becomes `Handle_id_0_copy_0`); the comparison drops that suffix and counts copies. The
   builder checks how the slicer rewrites spaces and other characters in a name. The plate whose names and counts
   match is the plate of the version. With no names in the gcode (labelling objects off in the slicer), a
   single-plate project counts as matching and a multi-plate one asks the person to pick a plate.
2. **Which settings.** The project's global settings are compared with the version's stored settings,
   key by key. Differences are listed. A project saved after a later change in the slicer shows those
   changes here, which is why the person can still attach it.
3. A `.gcode.3mf` without meshes, or a zip that is not a 3MF, is refused with a reason. A PrusaSlicer
   project is kept with "not checked: this slicer's project layout is not read yet".

## Storage and data

- A new storage kind `project`: a 3MF recognised by its zip signature and a `3D/3dmodel.model` entry,
  up to 256 MiB **[default]**, with a farm setting `projectMaxMiB`, default backend `disk`. 3MF is already
  compressed, so the gcode compression of {12.4bl} does not apply.
- Reading the zip is bounded: at most 10 000 entries, and each entry read is limited to 64 MiB
  uncompressed. The meshes are never unpacked.
- `plate_version_files.role` gains `project`. The row points at the stored file; the use is registered
  with consumer `plate_version` and role `project`.
- `plate_uploads` gains `project_sha256` (nullable, with its use under consumer `plate_upload`, role
  `project`). Confirming the upload moves it to the version; discarding releases it.
- A new table `plate_version_projects` (`version_id` primary key, references `plate_versions` on delete
  cascade): `plate_index` (the matched plate, or null), `slicer` (name and version from the 3MF),
  `object_settings` (jsonb: per object and part, the changed keys and values; per layer range, the same),
  `differences` (jsonb: the settings that differ from the gcode at the time it was attached),
  `attached_by`, `attached_at`. Deleting the project removes the row.
- `describeTable` for the new table and columns; `pnpm docs:schema` after the migration.

## API

The routes are named by what they do, for any client: the web app today, a slicer plugin later.

- `POST /api/plate-versions/{id}/project/check` takes a 3MF and answers what attaching it would give:
  the matched plate or none, the differences, and a refusal reason when it is not a project. Nothing is
  kept. It needs `files.upload`.
- `PUT /api/plate-versions/{id}/project` takes a 3MF and attaches it, replacing one that is there. Adding
  needs `files.upload`; replacing needs `files.confirm`. 409 `project_mismatch` unless the request says
  `accept=mismatch` when the check found differences or no plate.
- `GET /api/plate-versions/{id}/project` downloads the file; `DELETE` removes it (`files.confirm`).
- `PUT /api/uploads/{id}/project` and `DELETE` do the same for a waiting upload.
- The settings route of the settings design gains `objectSettings` when the version has a project.

The farm's ordinary upload route stays gcode only; a project never becomes an upload on its own.

## Decisions

- **The person adds the project.** No slicer sends one, and guessing a project from a folder on the
  person's computer would need a program the farm does not ship.
- **Attach despite differences.** A project saved after slicing often differs by a setting or two; refusing
  it would lose the models. The differences are kept with it and shown.
- **The meshes are kept, not read.** Reading meshes is the job of server-side slicing, which comes later.
- **One project per version, shared bytes.** Several versions sliced from the same project file store it
  once.
- **Projects stay off the slicer address.** The address takes what slicers send. An OrcaSlicer plugin
  that sends the project too is backlog item {12.4bu} and would use the routes above with a personal API
  token.

## Out of scope

- Slicing on the server from the stored project ({12.4bv}).
- Reading PrusaSlicer's project layout.
- Showing the models in 3D.
- Copying a project from one version to the next by itself.

## Testing

- Reader: an OrcaSlicer project with two plates matches the right plate; copies with the `_copy_` suffix
  count; a gcode without object names matches a one-plate project; a `.gcode.3mf` and a plain zip are
  refused; an entry over the limit stops the read; settings differences are listed.
- API: check, attach, attach with `accept=mismatch`, 409 without it, replace and remove with and without
  `files.confirm`, a project on a waiting upload moving to its version on confirmation and released on
  discard.
- Web: the Versions row with and without a project; the mismatch question; the drop zone in the Link the
  file dialog; a project dropped on the plates screen.

Fixtures are 3MF files built in the test from cat toys (a handle and two feather clips), not files from
any farm.

## Left to the builder

The layout of the mismatch question and the project chip within the style guide; the wording and Ukrainian
translation of the strings; the zip library, as long as it reads entries without unpacking the archive.
