# Plan: a way out of repair in the start dialog, and sorting a printer's files

Spec: `docs/superpowers/specs/2026-12-10-start-in-repair-and-file-sort-design.md`. Two commits, one
per fix. Each step writes its failing test first.

## Commit 1: sorting a printer's files

1. `packages/web/src/features/files/fileSort.ts`: `FileSort = 'newest' | 'name' | 'time'`,
   `sortFiles(files, sort, locale)` (newest by `modifiedAt` descending; name with `localeCompare`,
   numeric; print time descending with null last; ties by name), `savedFileSort(value)` (unknown
   means `newest`). Test `fileSort.test.ts`.
2. `PrinterFileBrowser.tsx`: the sort from `localStorage` (`pb.printerFiles.sort`), a
   `SegmentedControl` on a computer and a `Select` on a phone (`useDevice`) beside the view switch,
   files sorted before they render; the print time in a file's line. Test in an existing file test of
   the browser: the default order is newest first, choosing Name reorders and is remembered.
3. `pnpm i18n:extract`, Ukrainian messages.

## Commit 2: a way out of repair

1. `core/printer.ts`: `readyForCommand` takes `inRepair` (a start a person sent past repair); with it
   `out_of_service` does not refuse. Test in `printer.test.ts`.
2. `core/health.ts`, `api/schemas.ts`, web `warningText.ts`, `HealthPanel.tsx`: the printer log
   condition `start_in_repair`. `core/printing/run.ts`: `RunOverrides.inRepair?: boolean`.
3. `api/print-start.ts`: `StartRequest.inRepair?: { by: string | null }`; `#overrides` records
   `inRepair: true`; `#sequence` logs `start_in_repair`; `#lastChecks` and `dispatcher.preheat` pass
   it to `readyForCommand`. Test in `print-start.test.ts`.
4. `api/routes/print-start.ts`: body `printInRepair`; 403 `override_needed` without `printers.operate`;
   the `out_of_service` refusal filtered out with it; `inRepair` set on the request when the printer is
   out of service. Tests in the route's test: start in repair, refused without the flag, 403 without
   the permission.
5. `pnpm api:generate`.
6. Web: `printing/SwitchToManual.tsx` (the mode change with `printers.operate`, merging the printer
   and refreshing the start queries); `printing/RepairRefusal.tsx` (the refusal, the repair line, the
   button and the checkbox); `StartDialog.tsx` puts it first and sends `printInRepair`; the start
   button reads "Start printing in repair"; `PlatePicker.tsx` adds the button to its warning. Tests in
   `Printing.test.tsx`: the dialog with the checkbox starts with `printInRepair`; the button switches
   the mode.
7. `pnpm i18n:extract`, Ukrainian messages.

## Then

- Render both on the preview server against the simulator; run the style guide's Review section.
- `docs/user/` in English and Ukrainian (`first-print.md`, `clear-plates.md`), `pnpm docs:user --stamp`,
  retake the shots that show the start dialog and the file list.
- Only touched packages' tests and typecheck, under `nice -n 19`.
