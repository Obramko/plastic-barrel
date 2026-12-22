# Untracked filament per head: plan

Spec: `docs/superpowers/specs/2026-12-22-untracked-filament-per-head-design.md`. Test first in every task;
only touched tests and typechecks run, under `nice -n 19` with one worker.

## Shapes shared by the tasks

- core `StoredTool { tool, spoolId, untracked, untrackedLast, empty: { since, by } | null }`,
  `StoredPrinter.tools`, `FarmStore.saveTools(printerId, tools)`.
- core `ToolView { tool, spool, untracked, untrackedLast, empty }`, `PrinterView.tools`.
- core `loadedOn(view, tool)`: what a head holds; a printer without heads answers for every tool with its
  own spool, list and mark. The active spool stands in for an unmarked active head that names none.
- core `toolsOf(slots, idexMode)`: the heads a file prints with (spec 4).
- adapter event `{ type: 'tool_spools' }` and `setToolSpool(tool, spoolId | null)`.

## Tasks

- [x] 1. Adapter and simulator: subscribe to the macros and saved variables, raise `tool_spools`, write
      guard steps, `setToolSpool` with the read-back (spec 2.2, 3, 8.4). Simulator keeps macro and saved
      variables. Tests: write guard, adapter against the simulator, a macro without the variable, a value
      that comes back.
- [x] 2. Database: migration 0166 `printer_tools`, `PrinterRepository.saveTools`, docs/schema.md.
- [x] 3. Farm: read heads on the event, end marks, `unlinkSpool(…, tool)`, `setSpool(…, tool)`, history
      per head, view (spec 2, 8). Race tests: a stale report of the old spool after the farm's own
      clearing does not end the mark; a tool change that activates T1's spool does not end T0's mark.
- [x] 4. Starts: `startHurdles` by head, start checks, Repeat, one-off, player check, start route (spec 5).
- [x] 5. Player: `takes(row, plateId)`, runout, explanation, `kind` (spec 6).
- [x] 6. Runouts: the estimate and "Same filament loaded?" by head (spec 6.4), bot words.
- [x] 7. API: `tool` on both routes, view schema, spool list, `pnpm api:generate`.
- [x] 8. Web: panel per head, dialogs with a head, start dialog, farm table, i18n.
- [x] 9. Render at the four widths in both languages, user docs with shots, pull request.
