# Moving an axis that is not homed: plan

Spec: `docs/superpowers/specs/2026-12-22-move-unhomed-axis-design.md`.

Each task is test first.

1. **The simulator.** `packages/moonraker-sim/src/sim.ts`: `addMotion({ kinematics, steppers, forceMove })` puts
   the sections into Klipper's settings and the motors into `stepper_enable`; `FORCE_MOVE` as the spec says;
   `forcedMm` tells how far each motor went.
2. **The domain.** `packages/core/src/control.ts`: the action `force_move` (idle only), the distances and
   `isForceMoveStep`. `packages/core/src/adapter.ts`: `forceMove` and the offer in `controlObjects`.
   `packages/core/src/health.ts`: the log event `force_moved`.
3. **The adapter.** `packages/adapter-moonraker/src/force-move.ts`: reads the offer from Klipper's settings and
   plans the turns of the motors. The typed step and its check in `write-guard.ts`; `forceMove` in
   `adapter.ts`.
4. **The API.** `PrinterControl.forceMove`, `GET …/control`, `POST …/force-move`, error codes, log schema,
   `openapi.json`. An end-to-end test against the simulator; the kiosk route list stays as it is.
5. **The web app.** The pad and its question in `ControlTab.tsx`, the log and mode texts, both catalogs.
6. **Documentation.** `docs/user/{en,uk}/daily-work/printer-control.md`, `docs/api/permissions.md`, a shot of
   the question, the note in the printer control design.

Checks: the tests of the files touched and the typecheck of the packages touched, `nice -n 19`, one worker;
`pnpm i18n:check`, `pnpm docs:user --check`, `pnpm api:generate --check`.

## Rework, 2026-12-22

The owner took the limits back; the spec above is rewritten. Test first, in this order:

1. **The domain and the adapter.** The steps and speeds of the forced move go from `control.ts`; it uses those of
   `move` and is taken during a pause. `force-move.ts` names motors for every axis and is null on a round bed.
   `home` homes again after a forced move.
2. **The API.** `axis_homed`, `force_move_unavailable` and `steps.forceMoveMm` go; `forceMove` is `{ enabled }`.
3. **The web app.** The switch with its warning and the red arrows take the place of the question per press.
4. **Documentation.** The user page in both languages, error codes, the shots `force-move-dialog` and
   `force-move-on`.
