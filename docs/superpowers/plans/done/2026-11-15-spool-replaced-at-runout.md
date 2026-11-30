# A Spool Replaced at a Runout Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan
> task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When a print that paused for a runout resumes, the farm records "spool replaced" by itself if
the spool that ran out had nothing left within its measurement error, and otherwise asks "Spool
replaced?" in the web app and the bot.

**Architecture:** The core notices the resume in the snapshot fold (a `runout` pause that `stepPause`
ends with the job printing) and raises the hook `runoutResumed` with the printer and when the pause
began. `packages/api/src/runout-replacement.ts` decides: a spool change during the pause (farm actions,
spool history) ends it; else it reads the weight left from the farm's Spoolman and the error from
`runoutWidth`, then calls `farm.replaceSpool` or asks through `farm.askSpoolReplaced`. The question is a
notification of kind `spool_replaced_question`; the printer view carries it as `spoolQuestion`. Any
spool change closes it (`spool_replaced`), "No" closes it (`spool_kept`). The bot shows "Yes" (the
existing spool button) and "No"; the web app shows the question in Needs you and in the Filament panel.

**Spec:** `docs/superpowers/specs/2026-10-25-farm-manager-design.md` 4.5.16, backlog F69.

**Where `main` stands (15 November 2026, `3f1da0ab`):**

- `stepPause` (`packages/core/src/pause.ts`) returns `ended`, the pause that ended, with its cause and
  `since`; the fold in `FarmRuntime` writes it to the printer log. The kept cause survives a restart.
- `FarmRuntime.replaceSpool(printerId, fullG, actor)` binds the oldest unused spool and records
  `spool_replaced`; it and `setSpool` fire `hooks.spoolReplaced`.
- `runoutWidth(checks, spool)` and `RUNOUT_MIN_WIDTH_G` (core `printing/spool-runout.ts`) give the
  runout period's half-width as a share of the whole spool; `curves.runoutChecks()` lists the checks.
- `FarmRuntime.announceOnce` / `closeAbout` raise and close a printer's notification; `CLOSING_KINDS`
  and `settlePrinter` decide which close by printer state.
- The bot already puts "Spool replaced" (`pb:sp:<printer>`) under a runout pause and calls
  `/api/channel-links/{channel}/{address}/printers/{printerId}/spool-replaced`.
- `moonraker-sim` has `setFilament`, `resumePrint` and `setSpoolRemaining`; `print-test-support.ts`
  runs a farm against it with a simulated Spoolman.

No migration: the kind and the close reasons are text columns without a check.

## Tasks

### Task 1: core — the resume, the question and its closing

- [ ] Failing tests in `packages/core/src/farm.test.ts` (or a new `farm-runout-resume.test.ts`):
  `runoutResumed` fires once when a runout pause ends with the job printing, not for a jam pause, not
  when the job is cancelled; `askSpoolReplaced` raises one `spool_replaced_question` with the spool id as
  reason and the view shows `spoolQuestion`; `settleSpoolQuestion` closes it and the view drops it; a
  second ask while open raises nothing; the notification does not close when the print ends.
- [ ] `NotificationKind` gains `spool_replaced_question`; `CLOSE_REASONS` gains `spool_replaced` and
  `spool_kept`; `CLOSING_KINDS` lists the kind; `ended()` keeps it open.
- [ ] `FarmHooks.runoutResumed: AsyncParallelHook<[{ printerId: string; pausedSince: Date }]>`.
- [ ] `PrinterView.spoolQuestion: { since: Date; spoolId: string | null } | null`, from the open
  notification; the view is published when it opens or closes.

### Task 2: api — deciding, and "No"

- [ ] Failing tests in `packages/api/src/runout-replacement.test.ts` with fakes: 0 g → replaced,
  `via: printer`; within the error → replaced; well above → asked; unknown weight → asked; a
  `spool_replaced` action or a spool stretch since the pause → nothing; a refused replacement → asked;
  `spoolReplaced` closes the question; a spool other than the asked one closes it.
- [ ] `RunoutReplacements` service, started in `main.ts` and `test-app.ts`.
- [ ] `POST /api/printers/:id/spool-kept` (`printers.operate`, kiosk) and the channel route
  `/api/channel-links/:channel/:address/printers/:printerId/spool-kept`; 409 `no_spool_question`
  when nothing is asked. `PrinterView` schema gains `spoolQuestion`. `pnpm api:generate`.

### Task 3: bot

- [ ] Failing tests in `notifier.test.ts` / `clear-buttons.test.ts`: the question's text, "Yes"
  (`pb:sp:<id>`) and "No" (`pb:sk:<id>`) under it; "No" calls the route and the buttons go.
- [ ] Texts in `messages.ts` (en, uk).

### Task 4: web

- [ ] Failing tests: `attention.test.ts` lists a printer with an open question under `load_filament`
  (reason `spool_question`) even while it prints; `SpoolCard` and the Needs you row show the question
  with "Yes" (opens the picker in `replaced` mode, or replaces a filament entered by hand) and "No".
- [ ] Notification kind look in `kinds.tsx`; `pnpm i18n:extract` with `uk`.
- [ ] Render at 1728, 1440, 390 and 375 and run the style guide's Review section.

### Task 5: end to end on the simulator

- [ ] `packages/api/src/runout-replacement.e2e.test.ts`: print, `setFilament(false)` pauses it,
  `setSpoolRemaining`, `setFilament(true)`, `resumePrint`; spool at 0 g → active spool changes and a
  `spool_replaced` action with `via: printer`; within the error → the same; well above → a
  `spool_replaced_question` and `spoolQuestion` on the view, and "No" closes it.

### Task 6: hand-over

- [ ] `pnpm typecheck`, `pnpm size:web`, `pnpm i18n:check`, the touched tests.
