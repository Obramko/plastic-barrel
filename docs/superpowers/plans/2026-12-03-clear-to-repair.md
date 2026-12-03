# Plan: "Repair, all rejected"

Spec: `docs/superpowers/specs/2026-12-01-clear-to-repair-design.md`. Each task is one commit, its failing
test first. Core first (the outcome, the repair record, the API), then the web, the bots, the service file,
the notification and the docs.

## Shape

- `ClearOutcome` gains `'repair_all_rejected'`. It settles a run as `all_rejected` does.
- `REPAIR_REASONS` in `packages/core/src/printing/repair.ts` is the fixed list of reason keys, in the
  spec's order. `repairDetails(reasons, note)` keeps known keys in list order without repeats and keeps a
  trimmed note only when `other` is ticked; a note is at most 200 characters.
- A repair is a record of one stay out of service: who (`userId`, `via`), when, its reasons and note, and
  when it ended. It lives in a new table `printer_repairs`, one row per stay, kept after the printer comes
  back. The printer's runtime holds the open one as `repair`, loaded at start, and the printer view shows it.
- `FarmRuntime.clearPlatesCounted` takes `repair: { reasons, note }` in `said` for a printer. Such a plate is
  cleared and switched to `out_of_service` in one runtime update, so no scheduler pass sees the printer in
  service and cleared. A refused clear (stale, in use, unknown) has thrown before any update.
- `FarmRuntime.setMode(id, mode, actor?)` opens a repair (no reasons) when the mode becomes
  `out_of_service` and closes it when the mode leaves it. A switch to the mode that is already on changes
  nothing.
- API: `POST /api/printers/plate-cleared` and the channel clear route accept the outcome
  `repair_all_rejected` with optional `reasons` (keys) and `note`. It needs `prints.reject`, as
  `all_rejected` does. `PrinterView.repair` is `{ since, userId, via, reasons, note } | null`.

## Tasks

1. **The outcome settles as all rejected.** `packages/core/src/printing/outcome.ts`, `outcome.test.ts`.
   Failing test: "repair, all rejected rejects all six laser mice of Whiskers' plate".
2. **The reason list.** `packages/core/src/printing/repair.ts`, `repair.test.ts`, export from the core
   index. Failing test: "Murka ticks other and clogged nozzle: the keys come back in list order, the note
   trimmed"; a note without `other` is dropped; an unknown key is refused.
3. **The repair record in the runtime.** `packages/core/src/printer.ts` (`repair` on `PrinterRuntime`,
   `sendToRepair`, `setMode` closing it), `printer.test.ts`. Failing test: "leaving out of service drops the
   repair and latches the check".
4. **Clear and repair in one step.** `packages/core/src/farm.ts`, `farm.test.ts` (or the clearing test file
   next to it). Failing test: "clearing Whiskers with repair leaves it out of service, cleared, with the
   reasons, in one published view"; a stale clear leaves the mode alone.
5. **The mode button records who.** `packages/core/src/farm.ts`, the mode routes in
   `packages/api/src/routes/printers.ts` and `channel-control.ts`, the service file "Repair". Failing test:
   "Murka switches Whiskers out of service: the repair names Murka and no reasons".
6. **Storage.** Migration `01NN-printer-repairs.ts` (next free number at PR time), `describeTable`,
   `packages/db/src/printer-repairs.ts` and test, `FarmStore.openRepair` / `endRepair`, the runtime loads
   the open repair. Failing test: "a repair stays in the history after Whiskers comes back".
   `pnpm docs:schema`.
7. **The API outcome.** `packages/api/src/clearing.ts`, `routes/printers.ts`, `routes/channel-clear.ts`,
   `PrinterView.repair` in the API schema; `pnpm api:generate`. Failing tests in the routes' test files:
   "repair_all_rejected without prints.reject is 403 and clears nothing", "with reasons answers Whiskers out
   of service with them".
8. **The web menu and dialog.** `packages/web/src/features/printing/ClearButton.tsx`, a new
   `RepairDialog.tsx`, `queries.ts` (`ClearWay`). Failing test: "the menu's last item opens the dialog and
   To repair sends the ticked reasons". Messages extracted, Ukrainian from the spec. Rendered at 390 and
   1440, light and dark; the style guide's Review.
9. **The repair line on the tile, the printer page and the check line.** Web tile and printer page; the
   "needs a check" line says "After repair: …" from the last closed repair. Failing test per component.
10. **The bots.** `packages/channel-kit/src/controls.ts`, `record.ts`, `messages.ts`, the Telegram and
    Google Chat adapters: the repair row under "Rejects…", the reasons keyboard keyed by index, "Other" asks
    for the note, emoji and Material icons on every clearing button. Failing tests in channel-kit first.
11. **The service file.** `packages/core/src/printing/service-files.ts` (`repair_all_rejected`, macro
    `PB_REPAIR_ALL_REJECTED`), `packages/api/src/service-files.ts`, `service-thumbnails.ts` (a `wrench_cross`
    glyph in `err`), a migration for the setting if service files are stored per farm, the settings list.
    Failing test: "the file with a plate waiting clears it all rejected and sends Whiskers to repair; with
    nothing waiting it only sends it to repair".
12. **The notification "sent to repair".** Notification kind, routing to `printers.manage`, quiet, closed
    when the printer leaves out of service; listed in the notification settings. Failing test: "Barsik with
    printers.manage hears that Whiskers is in repair: clogged nozzle · Murka".
13. **Hide "Cleared, repeat" when the farm starts the next plate.** Web, kiosk and bots read the same
    condition as `ModeMark`'s `Automatic`. Failing test per surface.
14. **User docs.** Clearing, bots, service files and notifications pages in `docs/user/en` and `uk`, stamp,
    `pnpm docs:screenshots --only` for the shots that change.

## Order under the weekly limit

1-7 make the feature usable through the API. 8-9 make it usable in the app. 10-14 follow in this order.
Whatever is left when the limit runs out is listed in the pull request.
