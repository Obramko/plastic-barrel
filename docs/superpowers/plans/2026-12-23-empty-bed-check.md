# Empty bed check plan

Spec: `docs/superpowers/specs/2026-12-23-empty-bed-check-design.md`. Each step starts with its failing test.
One branch, one pull request.

Built on 2026-12-23. What came out differently from the steps below:

- The setting is `cameraBedCheck`; `bedCheck` was already the bed level check.
- The farm looks before the homing as well as after it (spec, "Why look before the homing too").
- The look is in `api/src/bed-look.ts`, the held starts with their pictures in `bed-holds.ts`, turning a
  picture in `upright.ts` and the routes in `routes/bed-check.ts`.
- The check in the printer view has no `takenAt`: the picture's `Last-Modified` carries it.
- The chat message does not name the plate.

1. **Core.**
   - `printer.ts`: `NeedsCheckReason` gets `bed_not_empty`. It is not cleared by a print start
     (`clearedByPrintStart`), and it does not replace a stronger reason already set.
   - `settings.ts`: `bedCheck`, `on` by default, scopes `model`, `profile`, `printer`.
   - `ai/uses.ts`: `bed_check`, needs `text` and `images`.
   - `hooks.ts`: `lookAtBed: AsyncSeriesBailHook<[BedLookContext], BedLook | undefined>` and
     `runBedLook(hook, context, { timeoutMs })`: the first answer wins; a throw or a timeout is
     `cannot_tell`.
   - `ai/bed-check.ts`: the prompt and `readBedCheck(answer)`: one of three words, anything else
     `cannot_tell`.
   - `picture-settle.ts`: `greyThumb`, `agree`, `tooDark`, pure functions over grey pixels.
2. **Database.** The next free migration, as `0173-restored-reason.ts` does it: allow `bed_not_empty`,
   describe it, a `down` that turns it into `print_failed`. `pnpm docs:schema`.
3. **The look** (`api/src/bed-check.ts`). `BedChecker` taps `lookAtBed`: the first shown camera, the light
   through `withCameraLight`, up to eight pictures one second apart, the dark test, the picture turned
   upright, one request to the connection of `bed_check`. `turned` and `shotFrom` move from
   `questions/cameras.ts` to a file both use. Tests with a fake camera, light, clock and model: settles on
   the second equal pair; black is not sent; no camera, no connection, an error and a timeout each answer
   `cannot_tell` and write `failed` or `cannot_tell`.
4. **The start** (`api/src/print-start.ts`). `#lookWhileHeating` next to `#homeWhileHeating`, only for a
   start the scheduler made and only with the setting on and a connection picked.
   - `not_empty` aborts the wait for the bed with `BedNotEmpty`; `#stopped` ends the run as cancelled, takes
     the heat and the power slot back, latches the check and sends no `print_start_failed`.
   - `cannot_tell`: once more after 5 s, then on. At most 60 s after the first picture the start goes on.
   - A cancel, an emergency stop and a restart end the look and release the light.
   - A person's confirmed check of this reason skips the next look, until a run on the printer prints.
   - Tests: each answer; the look outlasting the bed; the person's word; a start by hand never looks; a
     start under a print block looks once.
5. **API.** `GET /api/printers/{id}/bed-check/picture` (JPEG, the camera's permission, 404 without one) and
   `takenAt` on the check in the printer view. `POST
   /api/channel-links/{channel}/{address}/printers/{printerId}/bed-empty`: confirms this reason alone,
   409 `check_not_waiting` otherwise. `pnpm api:generate`.
6. **Words.** `notification-texts` and the web's reason maps (`kinds.tsx`, `states.tsx`), the log entry
   `bed_check` in the health texts, the use and the setting. English and Ukrainian.
7. **Chat.** `channel-kit`: the control `bed_empty` under a `needs_check` with this reason, for who may
   operate printers; the press; the note of who pressed. `ext-telegram`: the picture as a silent reply after
   the message, once per chat; a failure is logged and nothing else. `ext-google-chat`: the button.
8. **App.** The picture above **Checked, ready to run** on the printer's page, in the walk-through and on
   the kiosk; the use in the AI settings; the setting in the printer's own settings. Style guide review on
   the rendered result, on a phone, a computer and the kiosk.
9. **Docs.** `daily-work/checks.md` (the reason, and that the bot has a button for this one),
   `daily-work/chat-bot.md`, `getting-started/ai-connections.md` and the page of printer settings, in
   English and Ukrainian with stamps; the shots that show them. `docs/architecture.md`. Paragraph {4.2.14}
   of the main spec points to the new spec.
10. **Check end to end** with the simulator, a camera that serves prepared frames and a fake model: a held
    start, a press in the fake Telegram, the next start without a look; the light given back. Then one run
    of the real prompt over the frames of the research, if they are still there.

## Review focus

- No path from "empty", or from any failure, to a start that would not have happened today.
- A light lease or a power slot left behind by an aborted look.
- The printer's lock: the look runs inside the start and must never outlive it.
- No picture and no key in a log.

## After it runs on a farm

Count `bed_check` entries per printer after two weeks: how many `cannot_tell`, how many `not_empty` and what
the people found. Then decide whether to keep the hold.
