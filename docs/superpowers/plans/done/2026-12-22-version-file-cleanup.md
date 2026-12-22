# Version File Cleanup Implementation Plan

**Goal:** The farm deletes the sliced files of old plate versions by itself when switched on, and shows
beforehand what that frees.

**Architecture:** One SQL rule in `packages/db/src/version-cleanup.ts` serves the preview and the cleanup.
A small service in the API reads the settings; the hourly file cleanup calls it. The web app adds a section
to the file settings.

**Spec:** `docs/superpowers/specs/2026-12-22-version-file-cleanup-design.md`

## Review focus

- A version made current between the choice and the deletion keeps its file.
- Two versions with the same original: the bytes stay while one of them is kept, and the preview says 0.
- A version whose file is gone is deleted by a person: its picture and project go too.
- An old version printed again last week stays, whatever its number.
- The switch is off: the hourly check deletes nothing.

### Task 1: core and db

Settings `versionFilesCleanup`, `versionFilesKeep`, `versionFilesKeepDays`; `VersionCleanupRepository` with
`preview(rule)` and `clean(rule, at)`. Tests on a real database with files on disk.

### Task 2: api

`VersionFileCleanup` (`preview`, `run`), `GET /api/files/version-cleanup`, the hourly call in `main.ts`, the
settings schema. `DELETE /api/plate-versions/{id}` releases what a cleaned version still holds.

### Task 3: web and docs

The section Old versions with the preview, "File deleted on" with its date on the plate page, EN and UK pages
`file-storage.md` and the shot of the section.
