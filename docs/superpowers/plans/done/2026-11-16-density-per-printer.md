# Plan: Filament Density per Printer

Spec: `docs/superpowers/specs/2026-11-16-density-per-printer-design.md`. Failing test first in each
task.

1. Core (`packages/core/src/production/filament-density.ts`): pull one spool's density out of
   `filamentDensityHistory`; add `printerDensities(current, spools, corrections, printersOf)` that
   keeps the spools of one printer, takes the median from 2 spools on and rounds to three decimals.
   Add `spoolLengthOnPrinter` next to `spoolLengthMm` in `printing/spool-runout.ts`.
2. DB (`packages/db/src/spool-history.ts`): `printersBySpool()`, the distinct printers each Spoolman
   spool stood on. No migration.
3. API: `printers` on every row of `GET /api/spoolman/filament-density` (with printer ids only); a
   small `PrinterDensities` service that answers the density of a filament on a printer for a spool;
   `SpoolRunouts.#spoolLength` takes the printer and uses it.
4. Web: the line of printer densities under a filament in `FilamentDensity.tsx`, en and uk strings.
5. Docs: main design 4.5.12, 4.5.14 and 12.3; the user page on filament density in English and
   Ukrainian; `pnpm api:generate`, `pnpm i18n:extract`.
