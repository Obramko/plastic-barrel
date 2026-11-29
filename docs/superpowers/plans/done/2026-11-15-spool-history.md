# Spool History: the Past, Filament by Hand and a Screen. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan
> task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The spool history reaches back before the farm recorded it, holds a filament entered by
hand, and shows on the printer's History tab.

**Spec:** `docs/superpowers/specs/2026-11-15-spool-history-design.md`; main design 4.5.13; backlog
F161.

**Where `main` stands (15 November 2026, `40fdee82`):**

- `printer_spool_history` (migration 0086) with `SpoolHistoryRepository.record/isLoaded/list`
  (`packages/db/src/spool-history.ts`), causes `printer | picked | replaced | taken | archived`.
- `FarmRuntime.#recordSpools` queues each record on `entry.spoolHistory`; `changeFilament` saves a
  filament entered by hand and records nothing.
- `GET /api/spool-history` (`packages/api/src/routes/spool-history.ts`).
- The mileage import (separate branch `claude/mileage-import-8cca81`, not on `main` yet) adds
  `printer_job_history`, read once per printer from `server.history.list`. Building the past waits for
  it and for a `spool_ids` column there.

## Tasks

### Task 1: db — filament by hand and the `history` cause

- [ ] Failing tests in `packages/db/src/spool-history.test.ts`: a manual stretch records material and
  colour without a spool; the same material and colour again changes nothing; another colour ends it
  and starts one; a Spoolman spool after it ends it; closing it returns no spool id; `history`
  stretches are written by `addFromHistory` and listed.
- [ ] Migration (next free number): `spool_id` nullable; `manual_material`, `manual_colour` text with a
  check that a row has a spool or a material; `history` added to both cause checks; descriptions
  updated; `pnpm docs:schema`.
- [ ] `LoadedSpool` gains `manual: { material; colour } | null` beside `spool`; `SpoolStretch` gains
  `manual`, `spoolId` becomes nullable; `SpoolChangeCause` gains `history`.

### Task 2: core — record the filament entered by hand

- [ ] Failing tests in core: `changeFilament` records a manual stretch with `picked`; a weight change
  records nothing new; forgetting it records the reported Spoolman spool or none; a spool the printer
  reports while it stands is not recorded; a printer with tool macros records no manual stretch.
- [ ] `changeFilament` queues the record on `entry.spoolHistory`; `#recordSpools` leaves the active
  spool alone while a filament entered by hand stands.

### Task 3: api — the past from the job history (after the mileage import lands)

- [ ] Failing tests for a pure `stretchesFromJobs(jobs, before)`: runs of one spool, a job with none or
  several breaking the run, an unseen end from start plus print time, clamping to the next job and to
  the first live stretch.
- [ ] A backfill that, for each printer whose job history is imported, has no `history` stretch yet
  and no Spoolman mismatch, builds and writes the stretches with filaments from the farm's Spoolman
  (archived spools included).
- [ ] The route's schema gains `manual`, the nullable spool and `history`; `pnpm api:generate`.

### Task 4: web — the Spools section of the History tab

- [ ] Failing tests: rows newest first, 20 then "Show more", "entered by hand", the tool column only
  for a printer with tools, the job-history note, "now" for an open stretch.
- [ ] `SpoolHistory` under `RunHistory`; filament names from `/api/spoolman/filaments`;
  `pnpm i18n:extract` with `uk`.
- [ ] Render at 1728, 1440, 390 and 375; style guide Review section.

### Task 5: docs

- [ ] Main design 4.5.13 updated; `docs/user/` page of the printer's History tab in English and
  Ukrainian, if it exists, with the shot retaken.
