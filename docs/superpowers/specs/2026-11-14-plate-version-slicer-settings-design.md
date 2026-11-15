# Slicer settings of a plate version

Status: draft, 2026-11-14. Extends M2b spec 2.2 ("Reading a file") and 2.5 ("The files of a plate
version"). The project 3MF of a version is a separate design
(`2026-11-14-plate-version-project-design.md`).

## Why

When a re-sliced plate starts printing worse, the first question is what changed in the slicer. Today the
farm cannot answer it, although it already holds the answer: every version keeps its original gcode, and
the PrusaSlicer family writes all of its settings into that file as `; key = value` comments.

OrcaSlicer writes about 630 keys between `; CONFIG_BLOCK_START` and `; CONFIG_BLOCK_END` (Bambu Studio
does the same; PrusaSlicer uses `; prusaslicer_config = begin` and `= end`). Besides every print, filament
and printer value, two keys say where the values came from:

- `inherits_group`: the slicer's own base profiles the person's profiles inherit from, one for the print,
  one per filament and one for the printer;
- `different_settings_to_system`: the keys the person changed against those base profiles, in the same
  groups.

The M2b reader already parses this block line by line (`packages/core/src/printing/gcode-read.ts`), keeps
about a dozen keys and drops the rest. This design keeps the block and shows it.

## What changes for people

The running example: the plate "Wand handles x4" for the profile "Cat Tower 0.4" has versions 2 and 3.
Whiskers re-sliced it with sparse infill at 20 % instead of 15 % and turned the brim off.

1. Each row of the **Versions** table on the plate page gets a "Settings" button. It opens a wide dialog
   for that version.
2. The dialog starts with what the file was sliced from: the print, filament and printer profiles the
   person used (`print_settings_id`, `filament_settings_id`, `printer_settings_id`), each with the base
   profile it inherits from.
3. **Changed since version 2** lists every key whose value differs from the previous version of the plate,
   with both values: `sparse_infill_density` 15% → 20%, `brim_type` auto_brim → no_brim. A select picks
   another version of the same plate to compare with. Version 1 compares with nothing and says so.
4. **Changed from the base profiles** lists the keys of `different_settings_to_system` with their values,
   grouped as print, each filament slot, and printer. When the file does not say which profile a key
   belongs to (see "Reading"), the keys stand in one list with a note that the slicer did not write it.
5. **All settings** is a searchable list of every key and value, folded by default.
6. A version whose file carries no settings block (another slicer, or OrcaSlicer's "Skip G-code config
   block") says "The slicer did not write its settings into this file." A version whose files were
   deleted before the settings were read says the settings are not known.
7. The dialog notes that settings changed on single objects in the slicer (a brim, supports or walls for
   one part only) are not in the gcode, and that the project 3MF of the version holds them.

Keys are shown as the slicer names them (`sparse_infill_density`), in a monospace font. Long values, such
as start gcode, fold to their first line.

## Reading

- The reader keeps the keys between the block markers of the PrusaSlicer family, and only those. The
  statistics the slicer writes elsewhere (`; filament used [g] = …`, `; estimated printing time …`) stay
  out, so they never show up as a change.
- `inherits_group` and `different_settings_to_system` are split into their groups: the first group is the
  print, the last is the printer and the ones between are the filament slots in order. The values are
  `;`-separated lists, quoted when they hold spaces, as `filament_settings_id` is today.
- The filament slots are the profiles of `filament_settings_id`; a file that names none takes them from
  the middle groups of `inherits_group`.
- `different_settings_to_system` is split into groups only when it has one group per profile (the slots
  plus two). OrcaSlicer before 2.5 writes this key into the gcode without quoting a group of several keys,
  for example `brim_type;sparse_infill_density;nozzle_temperature;print_host`, so the boundaries between
  the groups are lost and every key would look like a group of its own. Such a value gives its keys as
  one list without groups (`ungrouped`). When every group holds at most one key, both ways of writing
  give the same text and the groups are right.
- The limits of the reader stay: at most 5000 keys. A value longer than 64 KiB is cut to that length and
  marked as cut.
- A file from a slicer outside the family, or without the markers, gives no settings. Its upload is
  otherwise read as today.

## Data

- `plate_uploads.analysis` gains `settings`: the kept keys and values, or null. A waiting upload carries
  them until it is decided.
- A new table `plate_version_settings` (`version_id` primary key, references `plate_versions` on delete
  cascade; `settings` jsonb; `read_at`). Confirming an upload copies its settings there. The row outlives
  the version's files: deleting the files of an old version (M2b 2.5) keeps its settings.
- Versions made before this change get their row from a one-off background pass after the upgrade: it
  reads the stored original of each version that has one and no row yet. The pass runs one file at a
  time, at low priority, and is safe to stop and start again. Versions whose files are gone get no row.
- `describeTable` for the table and its columns; `pnpm docs:schema` after the migration.

## API

- `GET /api/plate-versions/{id}/settings` returns the version's settings: `slicer` (name and version),
  `profiles` (print, filaments, printer, each with its base profile), `changedFromBase` (keys per group,
  or `ungrouped` when the file does not group them) and `settings` (every key and value). 404 when the version does not exist; 200 with `settings: null`
  when they are not known. It needs `catalog.view`, the permission that shows the plate page.
- The comparison is made in the browser from two such answers. Comparing many versions at once is not
  needed.

## Decisions

- **Keep the settings, not only the file.** Reading the original again on every view would mean
  decompressing up to 512 MiB to find a block at its end. A few tens of kilobytes per version in the
  database are cheaper, and they survive the deletion of the file.
- **Raw key names.** OrcaSlicer's human labels live in its C++ option definitions, not in its profile
  files, so the catalog import cannot read them. Showing keys as the slicer writes them is honest and
  searchable; labels are backlog item {12.4bt} of the main design.
- **The previous version is the default comparison.** It answers "what did this re-slice change", which
  is the common question; any other version of the plate is one select away.
- **No comparison across plates.** Two plates are different jobs; comparing them is not asked for.
- **Keys without groups rather than guessed groups.** When the groups of `different_settings_to_system`
  are lost, the keys could be sorted into print, filament and printer by OrcaSlicer's lists of options,
  but those lists change between releases, and the keys of several filament slots cannot be told apart
  at all. One honest list is better than a wrong grouping. A file from a later OrcaSlicer, which quotes
  the groups, shows them grouped.

## Out of scope

- Settings changed on single objects, modifiers and layer ranges: only the project 3MF holds them
  (`2026-11-14-plate-version-project-design.md`).
- Human labels and categories for keys ({12.4bt}).
- Warnings when a re-slice changes something risky, such as the nozzle or the filament type: the upload
  checks of M2b 2.3 already catch a profile mismatch.

## Testing

- Reader: the fixtures in `packages/core/src/printing/fixtures/` (OrcaSlicer, Bambu Studio, PrusaSlicer)
  give their block and nothing from outside it; `inherits_group` and `different_settings_to_system` split
  into print, slots and printer; an unquoted `different_settings_to_system` keeps the slots of
  `filament_settings_id` and gives its keys without groups; a file without markers gives null; a long value is cut and marked.
- Database: confirming an upload writes the row; deleting a version's files keeps it; the background pass
  fills versions with files and skips those without.
- Web: the dialog for a version with a previous one, for version 1, and for a version without settings.

## Left to the builder

The layout of the dialog within the style guide; the wording of its strings and their Ukrainian
translation; how the background pass is scheduled.
