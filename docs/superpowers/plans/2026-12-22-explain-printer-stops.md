# Explain printer stops Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A person presses **Explain** at a stopped printer, a failed print or a chat message, and reads in plain words what happened and what to check.

**Architecture:** Pure matching and texts in `core/src/stops/`. A small service in `packages/api` finds the message of a log entry, a run or a notification, looks for printers that stopped together and builds the explanation; four `GET` routes serve it. The web dialog and the Telegram button only show what the API says.

**Tech Stack:** TypeScript, Kysely/PostgreSQL, Fastify + TypeBox, React + Lingui, grammY, vitest.

**Spec:** `docs/superpowers/specs/2026-12-22-explain-printer-stops-design.md`, part 1. Part 2 has its own plan, `2026-12-22-ask-ai-about-a-printer.md`.

## Global Constraints

- Nothing explains itself: no explanation text in a page, a notification or a chat before a press.
- No AI and no request to a printer anywhere in this plan.
- Causes: `board_lost`, `board_unreachable`, `board_waiting`, `emergency_stop`, `heater_slow`, `sensor_out_of_range`, `driver_silent`, `driver_error`, `host_too_slow`, `no_trigger`, `probe_uneven`, `move_out_of_range`, `cold_extrude`.
- Stopped together: same location, within 10 seconds, causes `board_lost`, `board_unreachable`, `driver_silent`, printer not archived.
- A run without words of its own takes the stop logged on its printer within 60 seconds of its end.
- At most three checks in an explanation. Ukrainian addresses the reader with «ви».
- No migration: everything is read from rows the farm keeps.
- Run only the touched tests under `nice -n 19` with `--maxWorkers=1`, and the touched packages' typecheck. The coordinator runs the full check.

## Review Focus

- A message wrapped in `{"code":"key1","msg":"…"}` with real line breaks inside, which is not valid JSON: still recognised. Test in Task 1.
- A macro's own error that quotes a known phrase in its middle ("Cat wand check: Move out of range is fine"): not explained, since phrases match at the start of the message. Test in Task 1.
- An emergency stop on two printers in the same second: never "stopped together". Test in Task 2.
- A person who may not see the other printer (a kiosk that shows one): its name is not in the answer. Test in Task 2.
- A message or a run removed between the page load and the press: the dialog says it is gone, and the bot answers the press. Tests in Tasks 3 and 4.

---

### Task 1: Causes and texts in core

**Files:**
- Create: `packages/core/src/stops/cause.ts`, `packages/core/src/stops/texts.ts`, `packages/core/src/stops/index.ts`, `cause.test.ts`, `texts.test.ts`
- Modify: `packages/core/src/index.ts` (export)

**Interfaces (produces):**
- `type StopCause` = the thirteen names above; `STOP_CAUSES: readonly StopCause[]`
- `interface RecognisedStop { cause: StopCause; subject: string | null; line: string }`; `line` is the first line of the unwrapped message
- `recogniseStop(message: string | null): RecognisedStop | null`
- `sharedCause(cause: StopCause): boolean`, true for the three causes that count as stopped together
- `interface StopText { what: string; together: string | null; checks: string[] }`
- `stopText(stop: RecognisedStop, together: readonly string[], language: Language): StopText`

- [ ] **Step 1: Write the failing tests** in `cause.test.ts`, a table of message to cause and subject:

| Message starts with | cause | subject |
|---|---|---|
| `Lost communication with MCU 'mcu'` | `board_lost` | `mcu` |
| `mcu 'mcu': Unable to connect` | `board_unreachable` | `mcu` |
| `Failed automated reset of MCU 'mcu'` | `board_unreachable` | `mcu` |
| `Can not update MCU 'mcu' config as it is shutdown` | `board_waiting` | `mcu` |
| `Shutdown due to webhooks request` / `Shutdown due to M112 command` / `MCU 'mcu' shutdown: Command request` | `emergency_stop` | null |
| `Heater extruder not heating at expected rate` | `heater_slow` | `extruder` |
| `MCU 'mcu' shutdown: ADC out of range` | `sensor_out_of_range` | null |
| `Unable to read tmc uart 'stepper_y' register DRV_STATUS` / `Unable to write tmc uart 'stepper_y' register IHOLD_IRUN` | `driver_silent` | `stepper_y` |
| `TMC 'stepper_x' reports error: DRV_STATUS: …` | `driver_error` | `stepper_x` |
| `MCU 'mcu' shutdown: Timer too close` / `MCU 'mcu' shutdown: Missed scheduling of next digital out event` | `host_too_slow` | null |
| `No trigger on z after full movement` | `no_trigger` | `z` |
| `Probe samples exceed samples_tolerance` | `probe_uneven` | null |
| `Move out of range: 512.000 10.000 5.000 [0.000]` | `move_out_of_range` | null |
| `Extrude below minimum temp` | `cold_extrude` | null |

  And: `Previous MCU 'mcu' shutdown: Timer too close` is `host_too_slow`; the wrapped form `{"code":"key1", "msg":"Shutdown due to webhooks request\nOnce the…\n"}` is `emergency_stop` with `line` `Shutdown due to webhooks request`; null, `''`, `Unhandled exception during run` and `Cat wand check: Move out of range is fine` give null.
- [ ] **Step 2:** `nice -n 19 pnpm exec vitest run packages/core/src/stops --maxWorkers=1`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `recogniseStop`.** Unwrap with a regular expression that takes the text after `"msg":"` up to the last `"`; then one ordered list of `{ cause, pattern }`, each pattern anchored at the start of the message.
- [ ] **Step 4: Write the failing tests** in `texts.test.ts`: every cause in both languages has a non-empty `what` and one to three `checks`; `heater_slow` with subject `heater_bed` says "The bed is not warming up" and with `extruder` "The nozzle is not warming up"; `stopText(board_lost, ['Tiger'], 'en').together` is `Tiger stopped at the same moment, so start with the power they share.`; with `['Tiger', 'Luna']` it names both; with `[]` it is null; `emergency_stop` with `['Tiger']` is null; no text holds `FIRMWARE_RESTART`, `MCU` or `webhooks`.
- [ ] **Step 5: Implement `stopText`** from the spec's table "What the farm knows". Run both test files. Expected: PASS.
- [ ] **Step 6: Commit** `feat(core): recognise common Klipper stops and explain them in plain words`.

### Task 2: The API

**Files:**
- Create: `packages/api/src/stop-explanations.ts`, `packages/api/src/routes/stop-explanations.ts`, `packages/api/src/routes/stop-explanations.test.ts`
- Modify: `packages/db/src/printer-log.ts` (+ its test), `packages/db/src/notifications.ts` (`get(id)`), `packages/api/src/schemas.ts`, `packages/api/src/routes/print-runs.ts` (`runOut`), `packages/api/src/routes/notifications.ts`, `packages/api/src/events.ts`, `packages/core/src/farm.ts` (the view's `warnings`), `packages/api/src/app.ts`, `packages/sdk/openapi.json` and `schema.d.ts` (generated)

**Interfaces:**
- Consumes: Task 1.
- Produces, `PrinterLogRepository`: `get(printerId: string, entryId: string): Promise<PrinterLogEntry | null>`; `stopNear(printerId: string, at: Date, withinMs: number): Promise<PrinterLogEntry | null>` (nearest `klipper_shutdown` or `klipper_error` with a message); `stopsNear(at: Date, withinMs: number): Promise<PrinterLogEntry[]>`
- `interface StopExplanation { cause: StopCause; message: string; what: string; together: { sentence: string; printers: { id: string; name: string }[] } | null; checks: string[] }`
- `class StopExplanations { ofLogEntry(printerId, entryId, reader, language); ofRun(runId, reader, language); ofNotification(id, reader, language) }`, each `Promise<StopExplanation | null>`; `reader` is the `Principal`
- `stopCause: StopCause | null` on warnings, log entries, runs and notifications

- [ ] **Step 1: Write the failing repository tests**: `stopNear` takes the nearer of two entries, ignores `host_throttled` and entries outside the window; `stopsNear` returns both printers' entries.
- [ ] **Step 2: Implement** the repository methods; run `packages/db/src/printer-log.test.ts`. Expected: PASS (needs `pnpm db:up`).
- [ ] **Step 3: Write the failing route tests** against the real app with printers Luna and Tiger in one location and Whiskers in another:
  - a `board_lost` entry of Luna at 12:00:00 and of Tiger at 12:00:02 gives `cause: 'board_lost'`, `together.printers` = Tiger, `message` = `Lost communication with MCU 'mcu'`;
  - Tiger at 12:00:11, Whiskers at 12:00:01, or Tiger archived: `together` is null;
  - both `emergency_stop` in one second: `together` is null;
  - a kiosk that shows only Luna: `together` is null, and Tiger's own entry answers 404;
  - `language=uk` gives Ukrainian texts, no `language` gives the reader's language;
  - a run with reason `Klipper shut down during the print` and a stop 5 seconds after its end is explained, 61 seconds after is 404 `not_explained`; a run with reason `Probe samples exceed samples_tolerance` is `probe_uneven`; a completed run is 404;
  - a notification `needs_check` with `detail` of a lost board is explained; one of another person is 404;
  - `stopCause` is set on the printer's warnings, the log, the run, `GET /api/notifications` and the `notification` event, and null for `Unhandled exception during run`;
  - the chat route answers for the person of a private chat, 404 `link_not_found` for a chat nobody linked, and in a group leaves out printers of another location than the group follows.
- [ ] **Step 4: Implement** the service and the routes `GET /api/printers/:id/log/:entryId/explanation`, `GET /api/print-runs/:id/explanation`, `GET /api/notifications/:id/explanation` (`printers.view`, `kiosk: true`; the run route also what `GET /api/print-runs/:id` asks) and `GET /api/channel-links/:channel/:address/notifications/:id/explanation` (`channels.link`, `ActorQuery`, `linkedChatUser` with `printers.view`). A list of runs looks up its stops with one query, not one per run.
- [ ] **Step 5:** `pnpm api:generate`; run the touched tests and `pnpm --filter @plastic-barrel/api typecheck`. Expected: PASS.
- [ ] **Step 6: Commit** `feat(api): explain a printer's stop, a failed print or a notification`.

### Task 3: The web app

**Files:**
- Create: `packages/web/src/features/stops/ExplainStop.tsx`, `ExplainStop.test.tsx`
- Modify: `features/printer/KlipperRestart.tsx`, `features/farm/NeedsYou.tsx`, `features/printing/RunHistory.tsx` and their tests, the message catalogs

**Interfaces:**
- Consumes: the three routes and `stopCause`.
- Produces: `type StopSubject = { type: 'log'; printerId: string; entryId: string } | { type: 'run'; id: string }`; `<ExplainStop subject={StopSubject} printerName={string} size?: 'md' | 'lg' />`, the button with its dialog. The plan for part 2 adds children to the dialog.

- [ ] **Step 1: Read** `docs/design/style-guide.md`.
- [ ] **Step 2: Write the failing tests**: no request before the press; the press shows `what`, the `together` sentence, a numbered list of checks and "Klipper's message" with the original line; a 404 shows "This stop is no longer in the log."; a failed request shows the reason with **Try again**; the button is absent when `stopCause` is null; `KlipperRestart` shows it to a person without `printers.operate`; a failed run's row shows it; the needs-you row shows it and pressing it does not open the printer's page.
- [ ] **Step 3: Implement.** Title "Why Luna stopped" for a printer, "Why this print failed" for a run. Load the dialog with `LazyDialog`.
- [ ] **Step 4:** `pnpm i18n:extract`, translate, `pnpm i18n:check`, `pnpm colours:check`, the touched tests and the web typecheck. Expected: PASS.
- [ ] **Step 5: Look at it** in Chrome against the simulator (own database, an emergency stop on one printer) at desktop width, and at 375 px in a same-origin iframe, light and dark. Run the style guide's Review section.
- [ ] **Step 6: Commit** `feat(web): explain a stop in plain words on request`.

### Task 4: The Telegram button

**Files:**
- Modify: `packages/channel-kit/src/controls.ts`, `notifier.ts`, `messages.ts`, `events-client.ts`, `presses.ts`, `packages/ext-telegram/src/clear-buttons.ts` and their tests

**Interfaces:**
- `EXPLAIN_DATA = /^pb:ex:(<uuid>)$/`, `explainButtonData(notificationId: string): string`; `Control['kind']` gains `'explain'`; `FarmEvent.stopCause?: string | null`
- `explanationText(language: Language, printer: string, explanation: StopExplanation): string`

- [ ] **Step 1: Write the failing tests**:
  - a `needs_check` event with `stopCause: 'board_lost'` gets a button **Explain** / «Пояснити»; with null or a missing `stopCause` it gets none, and the message text is the same as before;
  - in a grouped message the button names the printer;
  - a chat whose person lacks `printers.operate` still gets it (`#controlsFor` returns early for such a chat today);
  - a press sends a reply to the message, plain text: `what`, the `together` sentence, the checks as `1.`, `2.`, `3.`;
  - after the press the button is still there, and a second press by another person answers again;
  - a 404 answers the press with "This stop is no longer in the log.";
  - in Google Chat nothing changes: no button is drawn for `explain`.
- [ ] **Step 2: Implement**, run `packages/channel-kit` and `packages/ext-telegram` tests one file at a time. Expected: PASS.
- [ ] **Step 3: Commit** `feat(telegram): an Explain button under a message about a stop`.

### Task 5: Documentation and hand-over

- [ ] **Step 1:** `docs/user/en/daily-work/checks.md`, section "Restart a stopped Klipper": the button, what the dialog says, that Klipper's words stay below. `docs/user/en/daily-work/chat-bot.md`: the button and that a group sees the answer. The same in `uk/`, then `pnpm docs:user --stamp` for both.
- [ ] **Step 2:** Add the shot `explain-stop` to `tools/doc-screenshots/shots.ts` and retake the shots that show a stopped printer with `pnpm docs:screenshots --only <shot>`. `pnpm docs:user --check`. Expected: PASS.
- [ ] **Step 3:** Add `stops/` to the table "Where things live" in `docs/architecture.md`.
- [ ] **Step 4:** Rebase on `origin/main`, run `pnpm check:changed`, check the PR text for private terms by hand, commit `docs: explain a printer's stop`, push and open the pull request. Do not merge.
