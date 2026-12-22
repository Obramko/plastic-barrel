# A console for the printer: plan

Spec: `docs/superpowers/specs/2026-12-22-printer-console-design.md`. ADR: 0024.

Each task is test first.

1. **The domain.** `packages/core/src/console.ts`: `consoleCommand` reads the name as Klipper does,
   `consoleRefusal` holds the rules, `isConsoleQuestion` the group that keeps an auto printer in auto. The
   action `console` in `control.ts`, the log event `console` in `health.ts`, `consoleLines`,
   `consoleCommands`, `sendConsole` and `heaterTargets` in `adapter.ts`.
2. **The simulator.** `server.gcode_store`, `printer.gcode.help`, `!!` lines for a failed command and a
   console line for an unknown one, as Klipper answers it.
3. **The adapter.** The two read methods, `WriteGuard.console`, `sendConsole`.
4. **The API.** The permission; `PrinterControl.console…`; `GET` and `POST /api/printers/{id}/console`,
   `GET …/console/commands`; error codes, the log schema, `openapi.json`. An end-to-end test against the
   simulator; the kiosk route list stays as it is.
5. **The web app.** `features/console/ConsoleTab.tsx` as a chunk of its own, the tab, the log and mode texts,
   the permission's texts, both catalogs.
6. **Documentation.** A page `daily-work/printer-console.md` in both languages with a shot,
   `docs/api/permissions.md`, `docs/api/errors.md`, notes in the printer control design.

Checks: the tests of the files touched and the typecheck, `nice -n 19`, one worker; `pnpm i18n:check`,
`pnpm docs:user --check`, `pnpm api:generate --check`, `pnpm size:web`.

## Rework: as Fluidd does it

The owner decided on 2026-12-22 that the console refuses nothing (ADR 0025). Test first again:

1. `consoleRefusal`, `worksDuringPrint` and `WriteGuard.console` go, with the codes `not_a_command`,
   `print_from_farm` and `not_during_print`. `controlRefusal` answers only `offline` for `console`.
2. `PrinterControl.sendConsole` sends outside the printer's lock. `running` of `GET …/console` and
   `duringPrint` of the command list go; the body of `POST …/console` is `{ script }`.
3. The Console tab: a field of several lines, Enter to send, no wait for the command before, no notice about a
   print.
4. The spec, both pages of the documentation, the shot `printer-console`.
