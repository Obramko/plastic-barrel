# Ask AI about a printer or a print Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A person asks the AI a free question about a printer or a print, with a photo if they like, and an unknown stop is explained the same way.

**Architecture:** ask-the-farm's `POST /api/questions` takes a `subject`; this plan fills it. A collector in `packages/api/src/subject-facts.ts` builds the facts, the adapter reads the end of `klippy.log`, pure code in core cleans it. `TextPrompt` gains images, which only the answering request uses.

**Tech Stack:** TypeScript, Fastify + TypeBox, the Anthropic SDK and OpenAI-compatible HTTP, React + Lingui, grammY, vitest.

**Spec:** `docs/superpowers/specs/2026-12-22-explain-printer-stops-design.md`, part 2, and `2026-12-21-ask-the-farm-design.md`.

**Starts after** the pull requests of ask-the-farm and of `2026-12-22-explain-printer-stops.md` are on `main`. Before Task 1, compare the names below with the merged code and correct this plan where they differ.

## Global Constraints

- Nothing goes to an AI before a person presses **Ask**, or **Explain** at a stop the farm does not know.
- Subject blocks: at most 12 000 characters together; the log block at most 7 000 characters and 80 lines, read from the last 2 MB within 5 seconds.
- Settings `questionsSendLog` and `questionsAllowPhotos`: farm level, boolean, off by default, `settings.manage`.
- One photo per question, JPEG up to 3 MB at the API; the app sends at most 1568 px on the long side.
- A picture from the printer's camera is sent only after the person saw it and pressed **Attach this picture**, each time.
- Photos are never stored, logged or put in the conversation. Logs, prompts and answers are never logged.
- No kiosk, no action on a printer.

## Review Focus

- A stop followed by a restart: the configuration dump sits between the stop and the end of the file, and the block still holds the lines before the stop and none of the configuration. Test in Task 1.
- A printer whose Moonraker ignores `Range` and answers 200 with 80 MB: reading stops at 2 MB and the block says the log could not be read. Test in Task 2.
- A setting switched off while a question dialog is open: the server refuses the photo (409 `photos_not_allowed`) and leaves the log out. Test in Tasks 3 and 4.
- A phone photo with a location in its metadata sent straight to the API: the provider gets it without the metadata. Test in Task 4.
- A text-only model picked while photos are allowed: no photo buttons, and a photo sent anyway is 409 `photos_not_supported`. Tests in Tasks 4 and 5.

---

### Task 1: Clean the end of a log

**Files:** create `packages/core/src/stops/log-end.ts`, `log-end.test.ts`.

**Interfaces (produces):** `cleanLogEnd(text: string, hide: readonly string[]): string | null`; `hide` holds the printer's host and the names of its recent files. Null when nothing is left.

- [ ] **Step 1: Failing tests** on a made-up log in Klipper's format: keeps the lines before the last `Transition to shutdown state:` and Klipper's message, or the last lines when there was no stop; drops everything between `===== Config file =====` and the closing `=======================`; drops lines that start with `Sent `, `Receive: `, `Received `, `Dumping `, `webhooks`, `clocksync state`; keeps the last three `Stats` lines before the stop; at most 80 lines and 7 000 characters, cut from the oldest; `http://192.168.1.7/x`, `fe80::1`, `aa:bb:cc:dd:ee:ff`, `whiskers@example.com`, `/dev/serial/by-id/usb-cat`, `/home/cat/klipper/klippy.py`, `wand handle.gcode` and a 32-character key become `[address]`, `[address]`, `[address]`, `[email]`, `[path]`, `[path]`, `[file]`, `[key]`; `file "gcode.py", line 485` keeps its line number; each string of `hide` becomes `[hidden]`.
- [ ] **Step 2: Implement, run, commit** `feat(core): clean the end of a Klipper log`.

### Task 2: Read the end of the log

**Files:** modify `packages/core/src/adapter.ts`, `packages/adapter-moonraker/src/adapter.ts`, `packages/moonraker-sim/src/sim.ts` and tests.

**Interfaces (produces):** `PrinterAdapter.logEnd?(maxBytes: number, signal: AbortSignal): Promise<string>`, rejects with `PrinterFileError`. `FarmRuntime.logEnd(printerId, maxBytes, signal)` passes it on.

- [ ] **Step 1: Failing tests** against the simulator, which serves `/server/files/logs/klippy.log` and honours `Range`: sends `Range: bytes=-2097152`; takes 206, and 200 when the body fits; a longer 200 body, 404 and an aborted signal reject; an incomplete first line is dropped.
- [ ] **Step 2: Implement** next to `readConfigFile`, run, commit `feat(adapter-moonraker): read the end of Klipper's log`.

### Task 3: Facts about a printer or a print

**Files:** create `packages/api/src/subject-facts.ts`, `subject-facts.test.ts`; modify `packages/core/src/settings.ts`, `packages/api/src/app.ts`.

**Interfaces:**
- Consumes: ask-the-farm's `type SubjectFacts = (input: { person: Principal; subject: QuestionSubject; ctx: FactContext; signal: AbortSignal }) => Promise<{ summary: string; blocks: { title: string; text: string }[] } | null>`, `StopExplanations`, Tasks 1 and 2.
- Produces: `subjectFacts(deps): SubjectFacts`.

- [ ] **Step 1: Failing tests**: a stopped printer gives the summary `Luna, stopped: Unhandled exception during run`, its message, printers stopped together and its log entries of 24 hours without the message of a `light_command`; a run gives plate, material, profile, printed time, outcome, seconds at each nozzle temperature and rejects, and no customer or email; the log block is there only with `questionsSendLog` on and a stop; an offline printer gives "The printer's log could not be read." and the other blocks; a printer the person may not see and a missing run give null; 24 hours of a printer that logs all the time stay within 12 000 characters.
- [ ] **Step 2: Implement.** For the slicer's settings, read what the plate version keeps (`plate-version-settings.ts`) and send layer height, speeds, temperatures and fan where present. Run, commit `feat(api): what the farm knows about a printer or a print, for a question`.

### Task 4: Photos in a question

**Files:** modify `packages/core/src/ai/text-model.ts`, `packages/adapter-ai/src/anthropic.ts`, `openai-compatible.ts`, `providers.test.ts`, the questions route and its service, `settings.ts`; create `packages/core/src/ai/jpeg.ts` and its test.

**Interfaces (produces):** `interface PromptImage { type: 'image/jpeg'; data: Uint8Array }`; `TextPrompt.images?: readonly PromptImage[]`; `withoutJpegMetadata(bytes: Uint8Array): Uint8Array | null` (null when it is no JPEG); body field `photo?: string` (base64); `GET /api/questions` gains `photos: boolean`.

- [ ] **Step 1: Look up** how each API takes an image: Anthropic's current docs, and OpenAI's chat completions through context7.
- [ ] **Step 2: Failing tests**: `withoutJpegMetadata` drops APP1 to APP15 and comment segments and keeps the picture's data byte for byte; both adapters send the image and leave a prompt without images as it was; the sorting request holds "A photo is attached." and no image; the answering one holds the image; 400 for a PNG or a broken file, 413 over 3 MB, 409 `photos_not_allowed` and `photos_not_supported`; the next question of the conversation carries no photo; neither the log nor an error holds the photo.
- [ ] **Step 3: Implement, run, `pnpm api:generate`, commit** `feat: a photo with a question to the AI`.

### Task 5: The web app

**Files:** create `packages/web/src/features/questions/AskAi.tsx`, `QuestionPhoto.tsx` and tests; modify `ExplainStop.tsx`, `PrinterDetail.tsx`, `RunHistory.tsx`, `AiConnections.tsx`, the catalogs.

- [ ] **Step 1: Failing tests**: **Ask AI** is absent when farm questions are off, without `questions.ask` and on a kiosk; an unknown stop gets **Explain**, which sends "Why did this printer stop, and what should I check?" with the subject; a known stop shows the built-in text and no question goes out; `advice` stands under "General advice from the AI. It may be wrong."; **Picture from the camera** shows the frame and sends nothing until **Attach this picture** and then **Ask**; **Discard** drops it; a photo is redrawn to at most 1568 px; the two checkboxes are off by default, show the spec's texts and need `settings.manage`.
- [ ] **Step 2: Implement** with ask-the-farm's question component. Check it in Chrome as in part 1, light, dark and 375 px.
- [ ] **Step 3: Commit** `feat(web): ask the AI about a printer or a print`.

### Task 6: Telegram

**Files:** modify `packages/ext-telegram/src/bot.ts`, the question flow in `channel-kit`, tests.

- [ ] **Step 1: Failing tests**: a photo with a caption in a private chat is a question; as a reply to the bot's message about Luna its subject is Luna; a photo without a caption gets a line that asks for a question; in a group only a caption that starts with `/ask` counts; an unknown stop's **Explain** asks the AI and the answer says it is the AI's; with photos off the person reads that photos are switched off on this farm.
- [ ] **Step 2: Implement, run, commit** `feat(telegram): questions with a photo, and about the printer of a message`.

### Task 7: Documentation and hand-over

- [ ] `daily-work/printer-condition`, `daily-work/chat-bot` and `getting-started/ai-connections` in English and Ukrainian, stamps, shots `ask-ai-printer`, `ai-connections` and `ai-turn-on`.
- [ ] Try the prompt on ten made-up stops and prints with one small model and Haiku, cat names only. No real log goes to a provider before the owner says yes in this session.
- [ ] Rebase on `origin/main`, `pnpm check:changed`, push, open the pull request. Do not merge.
