# Printer configuration backups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** The farm keeps copies of each printer's configuration files. It checks them when the printer
connects, on a schedule and on demand, stores a new version of a file only when its content changed,
keeps a bounded history and shows what changed between any two versions.

**Architecture:** A `ConfigBackups` service in the core watches printer views through the
`printerUpdated` hook. When a printer comes online, when its interval has passed (checked every minute
by the clock) or when someone asks, it lists the printer's config files through the existing read-only
calls of `FarmRuntime`, skips binary files and files over 1 MiB, reads the rest and compares their
SHA-256 with the newest stored version. Changed, new and gone files become new versions in one write;
older versions past the retention limit are pruned. A run that changed anything writes one entry to the
printer log. The API lists versions, returns one version and a unified diff computed on the server with
`diff` (jsdiff). The web adds a history view with a diff to the config files panel.

**Spec:** `docs/superpowers/specs/2026-10-25-farm-manager-design.md` (backlog 12.4j, 4.13, 4.14).

## Global Constraints

- All earlier constraints apply (Node 24, exact versions, Biome, tests first, cats in examples, AI
  disclosure trailer, `describeTable` for every new table and column, `pnpm docs:schema`,
  `pnpm api:generate`, Lingui en + uk, every route declares `config.permission`).
- Domain code reads time only from the `Clock`.
- The printer stays read-only: the backup uses `configFiles` and `readConfigFile` only, which send
  `server.files.list` and `GET /server/files/config/...` (`READ_ONLY_METHODS`, `READ_ONLY_HTTP_PATHS`).
- The migration is `0018-config-backups.ts`; 0017 belongs to a parallel branch.

## Rulings

Calls made without the owner; each can be revisited.

1. **When a run happens.** When a printer's connection becomes `online`, when it is online and
   `configBackupIntervalH` hours (farm setting, 1 to 168, default 24) have passed since its last run,
   and on `POST /api/printers/{id}/config-backups` (`printers.manage`). The schedule is checked once a
   minute. The time of the last run is kept in memory; after a restart every printer runs again when
   it connects, which stores nothing when nothing changed. One printer runs one backup at a time; a
   request during a run waits for that run and gets its result.
2. **What is copied.** Every file the printer lists, except binary ones (archives, pictures, compiled
   files: the rule the web already used, moved to the core as `isBinaryConfigFile`) and files over
   `CONFIG_FILE_MAX_BYTES` (1 MiB). A file that cannot be read during the run (gone between the list
   and the read, or grown past the limit) is skipped for this run. A file that had a version and is no
   longer listed gets a "removed" version. A skipped file is never marked removed.
3. **Storage.** Content is stored once per printer and SHA-256 (`config_blobs`). Each version
   (`config_versions`) names its printer, path, hash (null for a removed file), size, the printer's
   modification time and when it was taken. Blobs are kept per printer, so deleting a printer deletes
   its copies with it, and one printer's pruning never races another printer's run. Two printers with
   the same file keep it twice, which is cheap at farm scale.
4. **Retention.** `configBackupKeepVersions` (farm setting, 1 to 1000, default 50) versions per file,
   removed markers included. Every run prunes older versions of all the printer's files, so lowering the
   setting takes effect on the next run, and deletes blobs no version uses.
5. **The log.** A run that stored at least one changed, new or removed file writes one entry to the
   printer log: condition `config_changed`, severity `info`, subject the paths (`printer.cfg, macros.cfg`),
   raised and cleared at the time of the run. The first run of a printer, which only takes its first
   copies, writes nothing. The log gains the severity `info` for entries that are no trouble.
6. **No notification.** Config changes are almost always made by the person who manages the printer,
   in Mainsail or Fluidd, and they know. Notifying every chat would be noise for the rest. The log entry
   and the history are enough for someone who wonders later what changed. A notification can come with
   a later opt-in if owners ask for it.
7. **Permissions.** Listing versions (paths, times, sizes) needs `printers.view`, like the file list.
   Anything that returns content, a version or a diff, needs `printers.manage`, since config files may
   hold secrets. Running a backup now needs `printers.manage`.
8. **The diff.** `diff` (jsdiff) 9.0.0, pinned, no dependencies, computes it on the server with three
   lines of context. The API returns both the unified text and the hunks as lines tagged
   `context`, `added` or `removed`, so the web needs no parser. A removed version diffs as an empty file.
   Two versions of different paths may be compared.

## Tasks

### Task 1: core rules and settings

- [x] Tests: `isBinaryConfigFile` for archives, pictures and compiled files; `configBackupIntervalH`
  and `configBackupKeepVersions` bounds, defaults and farm-only scope.
- [x] `CONFIG_FILE_MAX_BYTES` and `isBinaryConfigFile` in `packages/core/src/host.ts`; the API and web
  use them instead of their own copies.
- [x] Two farm settings in `packages/core/src/settings.ts`.

### Task 2: the backup service

- [x] Tests with a fake store and file source and a `FakeClock`: the first run stores every text file
  and logs nothing; an unchanged run stores nothing; a changed, a new and a removed file are stored and
  logged once; binary and large files are skipped; a run on connect, on schedule and on demand; one run
  at a time per printer; an unreachable printer fails the run without storing anything.
- [x] `packages/core/src/config-backups.ts`: `ConfigBackups`, `ConfigBackupStore`, `ConfigFileSource`.
  SHA-256 through Web Crypto, so the core stays free of Node modules.

### Task 3: storage

- [x] Tests against a throwaway database: versions are saved with content once per hash, listed per
  path newest first, read back, pruned past the limit with their unused blobs; a printer's deletion
  removes its copies; the log takes a `config_changed` entry that never counts as open.
- [x] Migration `0018-config-backups.ts` with `describeTable`; `ConfigBackupRepository`;
  `PrinterLogRepository.addEvent`; `pnpm docs:schema`.

### Task 4: API

- [x] Tests over the simulator: a backup on connect, `GET` list, version, diff, `POST` run, permissions
  (403 for content without `printers.manage`), 404 for a version of another printer, 503 for a printer
  that cannot be asked, the log entry after a change, the two settings.
- [x] Routes in `packages/api/src/routes/config-backups.ts`, the service wired in `buildApp` and
  following the farm settings; `pnpm api:generate`.

### Task 5: web

- [x] Tests: the history lists versions newest first, shows the diff of the last two by default,
  marks added and removed lines in text as well as colour, lets the person pick two other versions;
  "Back up now" runs a backup and refreshes the history; the log shows a config change; the two
  settings on the farm settings page.
- [x] `ConfigHistory` in `packages/web/src/features/printer/`, the log text, the settings fields;
  `pnpm i18n:extract` with Ukrainian messages.

### Task 6: spec

- [x] Section 4.15 "Configuration backups" with the rulings above; backlog 12.4j points to it.
