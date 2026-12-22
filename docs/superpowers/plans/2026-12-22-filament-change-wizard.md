# Guided filament change: plan

Spec: `docs/superpowers/specs/2026-12-22-filament-change-wizard-design.md`. Each task starts with its
failing test. Built in one session, one branch, one pull request.

1. **Core: the steps.** `packages/core/src/filament-change.ts`: `FilamentChange`, `pressChange`,
   `changeWorked`, `changeFailed`, `changeSensor`, `changeIdle`, `changeInterrupted`; pure, times passed in.
   Tests walk every row of the spec's step list, presses on a step already left, and the sensor rule.
2. **Extrude.** `EXTRUDE_MM = 50`, `EXTRUDE_FEED_MM_MIN = 300` in `control.ts`; `extrude?()` on the
   adapter; the `extrude` step in the write guard, which passes that one block and nothing else; the
   simulator takes it and refuses a cold nozzle. `PrinterControl.extrude` with the rule of
   `load_filament`, heating first; the printer log keeps it as a `load_filament` entry with the length.
3. **Database.** Migration `filament_changes`, one row per printer; `FilamentChangeRepository`.
4. **The view and the starts.** `PrinterView.filamentChange`; `FarmRuntime.noteFilamentChange`; every start
   refused with `filament_change_open`, with its words in both languages.
5. **The service.** `packages/api/src/filament-change.ts`: start, press, choose the spool, finish, stop;
   runs the printer's work in the background; follows printer updates for the sensor, the 15 minutes and a
   print that resumes; picks up open changes at a start of the server.
6. **The suggestion.** `packages/api/src/filament-suggestion.ts` on the player's snapshot and the paused
   run; which spool, why, and the temperature.
7. **Routes and SDK.** `packages/api/src/routes/filament-change.ts`; `pnpm api:generate`,
   `pnpm docs:schema`.
8. **Web.** `FilamentChangeDialog` and its steps, `FilamentChangeBanner` on the printer page and the
   kiosk, the menu item, the colours of the row, a `go` button variant, the style guide's line on it.
9. **On the simulator.** Own database and server: idle and paused, one head and two, with a sensor and
   without, a failed load; 1728, 1440, 390 and 375 px and a kiosk; both languages.
10. **Documentation.** `docs/user/{en,uk}/daily-work/spools.md` and the pages that name the buttons,
    screenshots, `docs/architecture.md`, the note in the printer control design.
