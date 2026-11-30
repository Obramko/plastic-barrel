# Keeping Space Free on Printers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The manager deletes old files from a printer so that a set amount of space stays free on it,
when someone sets a target. It never deletes a file that is printing, about to print, queued for the
printer or a service file, and it deletes other people's files only when a checkbox allows it. Every
deletion goes to the printer's log with the file and the reason.

**Architecture:** The rules are a pure function in `packages/core/src/printing/storage-cleanup.ts`: given
the free space, every file under `gcodes`, the manager's records, the protected paths and versions and
the target, it picks the files to delete, oldest last use first. The Moonraker adapter gains one read
(all files and the disk) and one delete for a file the manager did not record, behind its own write
guard check. `packages/api/src/printer-storage.ts` gathers the protections (busy paths, reservations,
the scheduler's candidates, service files), deletes, forgets the records and writes the log. The
`PrinterFileService` calls it in each printer's upload turn before an upload, and a timer runs it every
10 minutes. The web app shows three settings on the farm's Files page and on models, profiles and
printers.

**Tech Stack:** TypeScript on Node 24, Kysely on PostgreSQL, Fastify with TypeBox, React with React Aria
Components and Lingui, vitest.

**Spec:** `docs/superpowers/specs/2026-10-31-m2b-files-printing-design.md`, section 3.4 ("the spec"),
backlog F114.

**Where `main` stands (15 November 2026, `1ecf67d2`):**

- `PrinterFileService` (`packages/api/src/printer-files.ts`) uploads in `#put` and `putServiceFile`,
  one upload per adapter at a time (`#uploads`), and knows the busy paths of a folder (`#busyPaths`).
  `removeServiceFile` already deletes a recorded file through `adapter.deleteGcode`.
- The Moonraker adapter has `deleteGcode(path, recordedPaths)` behind `guard.remove`, and reads the disk
  with `server.files.get_directory` (`diskFrom`) at connection and at the end of a job.
- `moonraker-sim` answers `server.files.list` for `gcodes`, `delete_file` (403 for the file in use) and a
  fixed `disk_usage` (`setDisk`).
- Settings with the levels farm, model, profile and printer use `scopes: CATALOG` and appear in
  `PrinterSettingKey`, in `routes/settings.ts` and in `OwnSettingsFields.tsx`.
- Log events such as `spool_archived` are `PrinterLogEvent` values written with `printerLog.addEvent`
  and named in `routes/schemas.ts` and `ActiveWarnings.tsx`. No migration is needed for a new event.

## Global Constraints

- Node 24. One logical change per commit, `Co-Authored-By: Claude <noreply@anthropic.com>`.
  `.private-terms` copied into the worktree.
- Failing test first. Domain code reads no system time. Only touched tests and typechecks, root
  `pnpm typecheck` and `pnpm size:web` before handing over.
- Exact values: settings `printerKeepFreeMiB` (integer 0 to 1 048 576, default 0), `printerKeepFreePct`
  (integer 0 to 90, default 0), `printerDeleteOthersFiles` (on/off, default off), all on farm, model,
  profile and printer. Sweep every 10 minutes. Files used in the last 24 hours stay. Print file
  extensions `.gcode`, `.g`, `.gco`, `.bgcode`. Log condition `file_deleted`, subject the path, message
  `own` or `others`, value the free bytes read before the round.
- English and Ukrainian strings together, Ukrainian on «ви». `pnpm i18n:extract`. UI follows
  `docs/design/style-guide.md`.
- Examples: printers Mittens, Socks, Tiger; files of the cat wand handle and the laser mouse shell.

## Task 1: Settings and the log event

**Files:** `packages/core/src/settings.ts`, `settings.test.ts`, `health.ts`

- [ ] Tests: defaults 0, 0 and off; scopes farm, model, profile, printer; bounds; the keys are printer
  setting keys. Run, FAIL; add the three settings and `file_deleted`; PASS.
- [ ] Commit `feat(core): settings for keeping space free on printers`

## Task 2: The rules

**Files:** create `packages/core/src/printing/storage-cleanup.ts`, `storage-cleanup.test.ts`; export
from `printing/index.ts`

- `keepFreeBytes({ mib, pct }, totalBytes)`: the larger of the two; 0 when both are 0.
- `pickDeletions(input)`: input `{ freeBytes, targetBytes, incomingBytes, files: GcodeEntry[], records,
  busyPaths, protectedVersionIds, lastStarts: Map<path, Date>, deleteOthers, now }`; answers the files
  to delete in order, each `{ path: CheckedDeletePath, sizeBytes, whose: 'own' | 'others' }`.
- [ ] Tests: `a free card deletes nothing`, `a target of 0 deletes nothing`, `the oldest of Mittens'
  wand handle files goes first and the round stops at the target`, `room for the incoming file counts`,
  `a printing file, an open run's file, a reserved or queued version, a service file and a file used
  today stay`, `a person's file stays unless others may go`, `a changed own file counts as others'`,
  `an adopted or bound file counts as others'`, `a file in .thumbs or a .txt never goes`, `a recent
  run on the path makes the file young`, `not enough files: all that may go`. Run, FAIL; implement; PASS.
- [ ] Commit `feat(core): which files go to keep space free on a printer`

## Task 3: The simulator's disk

**Files:** `packages/moonraker-sim/src/files.ts`, `sim.ts`, `sim.test.ts`

- `setDiskSize(totalBytes, otherUsedBytes)`: from then on `disk_usage` counts the files held, and an
  upload larger than the free space answers 507 and keeps nothing.
- [ ] Tests: the free space falls by an upload's size and rises by a deletion's; the full card refuses.
- [ ] Commit `feat(moonraker-sim): a disk that fills with the files it holds`

## Task 4: The adapter

**Files:** `packages/core/src/adapter.ts`, `packages/adapter-moonraker/src/adapter.ts`,
`write-guard.ts`, `normalize.ts` and their tests

- `gcodeStorage()`: every file under `gcodes` (`server.files.list`) and the disk
  (`server.files.get_directory`). `cleanUpGcode(path: CheckedDeletePath)` deletes through
  `guard.cleanUp`, which refuses a path that is not the checked one, a path outside `gcodes`, a hidden
  segment and other extensions.
- [ ] Tests against the simulator; guard tests. Commit `feat(adapter-moonraker): read the gcodes storage and delete a checked file`

## Task 5: The cleanup in the API

**Files:** create `packages/api/src/printer-storage.ts`, `printer-storage.test.ts`;
`printer-files.ts`, `app.ts`; `packages/db/src/print-runs.ts` (`lastStarts`)

- `PrinterStorage.keepFree(printerId, adapter, incomingBytes)`: resolves the folder owner's settings,
  reads the storage, gathers the protections of every printer of the folder, deletes one file at a time,
  forgets each record and logs `file_deleted`. A file in use is skipped; an unavailable printer ends the
  round; nothing here throws into an upload.
- `PrinterFileService` calls it in the upload turn of `#put` and `putServiceFile`, and offers
  `keepFree(printerId)` for the sweep, in the same turn. `app.ts` runs the sweep every 10 minutes over
  folder owners that answer and may be written to.
- [ ] Tests on the simulator with a fixed clock: an upload that would leave less than the target deletes
  the oldest wand handle file first and logs it; a printing file and a queued plate's file stay; the
  sweep frees space a person filled; off deletes nothing; a printer this server may not write to is not
  touched.
- [ ] Commit `feat(api): keep space free on printers`

## Task 6: API schema and web

**Files:** `packages/api/src/routes/settings.ts`, `schemas.ts`; `packages/web/src/features/settings/FilesSettings.tsx`,
`OwnSettingsFields.tsx`, `packages/web/src/app/ownSettings.ts`, `features/printer/ActiveWarnings.tsx`,
`HealthPanel.tsx`; catalogs; `packages/sdk`

- The farm's Files page gets a "Printer storage" group with the three settings; models, profiles and
  printers get them in their own fields with the inherited value. The log shows "Deleted {path} to keep
  space free" with whose file it was and the free space before.
- [ ] Tests for the fields and the log line. `pnpm api:generate`, `pnpm i18n:extract`.
- [ ] Commit `feat(web): settings and log lines for keeping space free on printers`

## Not in this plan

- The distribution's "short of space" refusal (3.3) still reads the remembered free space; a printer
  with a target makes room when its upload runs.
- No notification on a deletion: the log is enough for now.
