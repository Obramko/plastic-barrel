# M2b Files and Printing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Take gcode files from the browser, the API and slicers, read them, turn them into plate
versions after a person confirms them, put them on printers at a path the farm chooses, and let a
person start a print by hand from the manager through the start sequence the M3 scheduler will reuse,
recording every print as a run that knows its version, its batches and its filaments.

**Architecture:** Pure rules live in `packages/core/src/printing/`: the gcode reader and marker, plate
and profile matching, the printer path with its prefix and transliteration, the placement rules of a
file on a printer, run states and start options. `packages/db` stores uploads, version files, slicer
endpoints, printer files and runs. `packages/api` holds the services with side effects: the upload
service, the printer file service with its upload queue, the `Dispatcher` of the M3 plan and the start
sequence with its per-printer lock, the run tracker that follows printer snapshots, and the routes.
The Moonraker adapter gains its first print writes (directory read, upload, bed heat, print start),
all through the write guard, and the simulator learns uploads, a heater curve and print jobs.

**Tech Stack:** TypeScript on Node 24, Kysely on PostgreSQL, Fastify with TypeBox, tapable hooks,
React with React Aria Components and Lingui, vitest, the Moonraker simulator.

**Spec:** `docs/superpowers/specs/2026-10-31-m2b-files-printing-design.md` (called "the spec"; bare
section numbers below are its sections). Braced numbers such as {4.6.4} are the main design,
`docs/superpowers/specs/2026-10-25-farm-manager-design.md`. "F21" is the file storage design
`docs/superpowers/specs/2026-10-30-file-storage-design.md`. "The M3 plan" is
`docs/superpowers/plans/2026-10-30-m3-scheduler.md`; "the M2a plan" is
`docs/superpowers/plans/2026-10-31-m2a-catalog.md`. "The frames" are `docs/design/m2b/`, the screens the
owner reviewed on 5 November 2026; its README ("the screens README") holds the decisions, numbered 1 to 12.

**Where `main` stands (5 November 2026, `b7531601`):** M2a is merged (#115): parts, products,
customers, named colours, filament profiles per printer profile (`ColourRepository.createProfile`),
plates and versions (`PlateRepository.create`, `addVersion`, `attachFile`; `PLATE_FILE_KIND` accepts
any bytes), orders, batches, stock (`StockRepository.recordGoodParts`, `takeBack`; `stock_movements.
run_id` has no foreign key yet), `allocateRun` in `packages/core/src/production/order-book.ts`, the
`RunningWork` port with `NO_RUNNING_WORK` passed in `packages/api/src/app.ts`, and the spool picker
(`packages/web/src/features/spools/SpoolPicker.tsx`). The M3 screens for phases 0 to 6 are merged
(#118): power sources on location, place and printer (`PrinterView.power` with `startCost` as a
setting), print blocks with `printBlocksFeature` and `PrintBlocks.schedule` (`BlockSchedule`).
`PowerBudget` exists in `packages/core/src/power-budget.ts` but nothing creates one: no route, job or
runtime holds an instance, and `FarmDeps.observeSnapshot` is not wired. The write guard
(`packages/adapter-moonraker/src/write-guard.ts`) still has `UPLOAD_PREFIX = 'plastic-barrel/'` and
`upload(path, root)`, and nothing calls it. The adapter sends no heater command and no print command;
the `set_heater` and `heaters_off` steps exist in the guard and are unused. The scheduler's
`Dispatcher`, `RunningPrint` and `PlateSlot` in `packages/core/src/scheduler/model.ts` are the first
versions, without `openRun`, `endRun`, `feed` or the run fields. The highest migration is
`0055-start-cost-setting`.

## The two parts

The owner wants to print from the manager as soon as possible, so the build has two parts, each ending
in a branch that can be merged on its own.

**Part 1, printing by hand (Phases 1 to 5).** Files come in from the browser, the API, a slicer
endpoint and the printers themselves (a sliced file already on a printer is imported and adopted); the manager reads them, matches the profile and the plate, and a person confirms them into
versions (automatic versions included). Files go onto printers under the path template with its
prefix and transliteration, recorded in `printer_files`. A person starts a print from a printer's page
on a printer whose plate has one tool, or prints a file already on the printer once, without a plate
(screens README 1a): the start sequence of 5.7, the check window of 5.4, the spool
warnings of 5.5, the overrides of 5.6. Every start is a run with its allocation and its filament;
running work counts for batches, and a complete run lands its parts when the plate is cleared.

**Part 2, the rest (Phases 6 to 8).** Pause filament changes with "Load filament" and a spool for the
next slot; plates for several tools with a spool per tool; starting from an order's page; "Distribute
to printers" and `filesAutoDistribute`; deleting an old version's file; prints started elsewhere
(4.4); the scheduler side of the contract (section 11: `PlateSlot.feed`, the run fields of
`RunningPrint`, the scheduler's `openRun`, the end estimate, candidates by feed).

Choices in this cut, and why:

- **Pause-change files start in Part 1.** Decision 5 says they "print like any other". Part 1 starts
  them with the first slot's spool; the printer pauses at the change as it does today and shows in
  "Paused"; the run records the later slots as unknown. Part 2 adds what to load, the spool picker
  for the next slot and the recorded change. Refusing them until Part 2 would block plates the farm
  prints today. **[owner, 5 November 2026]**
- **Plates for several tools are refused in Part 1** with the reason "several tools: from the next
  update". The start dialog of Part 1 has one spool, and recording one spool for a two-tool print would
  write wrong filaments into the run and into the parts' lots.
- **"Distribute to printers" moves to Part 2.** A start uploads the file when the printer lacks it
  (3.3, first bullet), so printing by hand does not need the button.
- **Prints started elsewhere (4.4) move to Part 2.** Part 1 creates runs only for its own starts. A
  print started from the printer's screen keeps working as it does on `main` today; it just has no
  run yet.
- **The `plateCleared` hook and settling runs stay in Part 1.** Without them a manual print would
  count as running work forever and never land its parts.

## Global Constraints

- Node 24; `pnpm check:changed` after each task, `pnpm check` once per part before handing the branch
  over (`AGENTS.md`). One logical change per commit in the format of `CONTRIBUTING.md`, header at most
  72 characters, last line `Co-Authored-By: Claude <noreply@anthropic.com>`. Copy `.private-terms`
  from the main checkout into the worktree before the first commit.
- Write the failing test first. Domain code reads no system time: it takes a `Clock` or a `now: Date`.
- **Writes to printers are built and tested only against `packages/moonraker-sim`.** No test, fixture
  or seed points at a real printer. A server an agent runs itself (to check its work in a browser)
  sets `PB_PRINT_WRITE_HOSTS=127.0.0.1`, so it can write only to the simulator (R1). The owner's
  preview has no limit: the owner runs the farm's printers from it.
- Name work by capability, never by consumer ("start a print by hand", "read the plates a printer can
  print now").
- Every new table and column gets `describeTable` in the migration that creates it; `pnpm docs:schema`
  after every migration and `docs/schema.md` committed with it. Migration numbers below (`0056` to
  `0060`) are provisional: each task takes the next free number when it runs.
- `pnpm api:generate` after every route change; `docs/api/permissions.md` and `docs/api/events.md`
  follow every new permission and event message.
- Exact values from the spec:
  - upload states `waiting`, `confirmed`, `discarded`; upload sources `browser`, `api`, `slicer`, `printer`;
    reasons `new_plate`, `profile_mismatch`, `changed_objects`, `changed_slots`, `unknown_slicer`;
  - file roles on a version `original`, `marked`, `thumbnail`; the upload's use is consumer
    `plate_upload`, role `original`; a version's uses are consumer `plate_version`;
  - slot feeds `tool`, `pause`, `unit`;
  - run states `waiting_for_power`, `uploading`, `preheating`, `starting`, `printing`, `paused`,
    `ended`, `unclear`; outcomes `complete`, `cancelled`, `error`; sources `manager`, `printer`,
    `external`;
  - settings: `plateAutoVersion` farm, `on`; `filesAutoDistribute` farm, `off` (Part 2);
    `printerPathTemplate` farm, `{customer}/{plate} v{version}`; `printerFileNamesUtf8` model,
    profile, printer, `on`; `printerPathPrefix` farm, model, profile, printer, empty;
    `sharedFolderName` farm, `Shared`; `printerUploadConcurrency` farm, 2; `gcodeMaxMiB` farm, 512;
    `fileBackendGcode` farm, `disk`;
  - path tokens `{plate}`, `{version}`, `{profile}`, `{customer}`, `{product}`, `{material}` (joined
    with `+`), `{date}` (`YYYY-MM-DD`); the `.gcode` extension is added by the manager;
  - pre-heat timeout three times the printer's `preheatMin`; uploads to printers send the SHA-256 as
    `checksum` and retry once after a 422;
  - permissions `files.upload` (admin, operator), `files.confirm` (admin, operator),
    `files.distribute` (admin, operator; Part 2), `prints.start` (admin, operator), `prints.override`
    (admin), `slicer.keys` (admin); "Checked" and "Cleared" need `printers.operate`; reading needs a
    sign-in;
  - notifications `upload_waiting`, `plate_version_added`, `print_start_failed` (Part 1),
    `filament_change_needed` (Part 2); events `upload_changed`, `run_changed`.
- Permissions reach the built-in roles through `PERMISSIONS`, the labels in
  `packages/web/src/features/access/permissions.ts` and `BUILTIN_ROLES`, not through a migration.
- English and Ukrainian strings together; `pnpm i18n:extract` and `pnpm i18n:check` after UI changes.
  The Ukrainian UI keeps «ви»; a plate is «плита» and a folder is «тека» (owner, 5 November 2026); the UI
  says "colour of the part", never "role".
  UI goes through the better-design skill and its review rules (ADR 0010); its kits and token files
  are never committed. Every UI task builds to the frames it names in `docs/design/m2b/` and follows
  the decisions of the screens README.
- Examples are cats and cat toys: the cat wand toy (handle, feather clip A, feather clip B), the laser
  mouse (colours "body" and "ears"), the scratching post base; printers Luna, Mittens, Tiger, Socks
  and the IDEX printer Twins; printer profiles "Cat Tower 0.4" and "Kitten Mini 0.6"; the customer
  "Cat Café"; plates "Wand handles x4", "Laser mouse shells x8". No Russian anywhere.

## Rulings

The spec is binding. Where it is silent and the code does not decide, these rulings fill the gap.
**[owner, date]** marks one the owner decided; "Questions for the owner" has the question behind
each.

- **R1. Print writes only where the server allows them.** `PB_PRINT_WRITE_HOSTS` (in
  `packages/api/src/config.ts`) is a comma-separated list of printer hosts that may receive an upload,
  a heater command or a print start; unset means every printer. `pnpm dev:server` does not set it,
  because the owner runs the farm's printers from that preview. An agent that starts a server of its
  own sets `PB_PRINT_WRITE_HOSTS=127.0.0.1` (written into `AGENTS.md` and
  `docs/contributing/agent-contributors.md` by Task 5.6). A printer outside the list refuses a start
  with `print_writes_off` and the start dialog says "Printing from the manager is off for Luna on this
  server". Lights keep their own rules. **[owner, 5 November 2026]**
- **R2. The reader is a line consumer in core.** `createGcodeReader()` takes lines and returns a
  `GcodeAnalysis`; the API streams the stored file through `node:readline` into it. Core stays free
  of I/O. The fixtures are small hand-trimmed files in the shape each slicer writes (settings block,
  thumbnails, `EXCLUDE_OBJECT_DEFINE`, `M73`), not files sliced on a machine. Cost: a slicer quirk the
  fixtures miss shows up on the owner's first real files.
- **R3. The share of time before a pause change** comes from the last `M73 P<percent>` before the
  change; null when the file has no `M73`. Cost: a slicer without `M73` gives no timing for Part 2's
  messages.
- **R4. The marker** is one line placed right after the last thumbnail block, or after the first
  comment block when the file has no thumbnail: `RESPOND TYPE=command MSG="action:plastic_barrel_version
  <versionId>"`. Klipper answers an unknown command with an info line and goes on printing, so it is
  harmless without `[respond]`. The adapter reads it from the console in Part 2 (4.4). Cost: a
  printer without `[respond]` never announces; its runs are found by path.
- **R5. `CheckedUploadPath` lives in core.** The brand type and the only function that makes it,
  `placeFile`, are in `packages/core/src/printing/placement.ts`; the guard imports the type. The M3
  plan put the type in `write-guard.ts`; core is where both sides can see it. Cost: none.
- **R6. A token value is cleaned** by replacing `/` and `\` with `-`, dropping control characters and
  leading dots and spaces, and trimming; an empty value becomes `_`. Transliteration follows the 2010
  table: `є`, `ї`, `й`, `ю`, `я` at the start of a word give `Ye`, `Yi`, `Y`, `Yu`, `Ya`, elsewhere
  `ie`, `i`, `i`, `iu`, `ia`; `зг` gives `zgh`; the soft sign and the apostrophe are dropped; letters
  with diacritics lose them (NFD, combining marks removed); any other non-ASCII character becomes `_`.
  Cost: none; the spec fixes the table.
- **R7. Placement looks at the version first.** Before the template's path, the manager checks its own
  records of this version on the printer, at any path: one with the same size and time means the file
  is there (rule 2). Only then does it place the file under the template. So a changed template never
  uploads a file the printer already has. Rule 3 (overwrite its own older file) applies only to a
  version of the same plate; the file of another plate at the same path falls under rule 5, as the
  spec says for transliteration collisions. The short hash is the first 8 hex digits of the marked
  file's SHA-256, added as `-1a2b3c4d`.
- **R8. Bed tolerance.** "Within tolerance" is within 2 °C of the target, the margin `printer.ts` uses
  for "warming up". Every heater whose kind is `bed` is heated. Cost: no setting for it.
- **R9. One lock per printer.** `PrinterStarts.withLock(printerId, work)` in
  `packages/api/src/print-start.ts` serialises every start on a printer; a second start while one is
  open is refused with `start_in_progress`. M3's `DispatchJob` takes the same lock (M3 Task 7.4).
- **R10. A restart ends unfinished starts.** Recovery after a restart is M2c's. Until then, at boot a
  run in `waiting_for_power`, `uploading`, `preheating` or `starting` ends `error` with the reason
  "the manager restarted"; the printer is already latched by the restart rule. A run in `printing` or
  `paused` is followed again by its path. Cost: a start under way during a restart has to be started
  again. **[owner, 5 November 2026]** An agent on the printer's side (backlog {12.4bh}) would report
  what happened instead.
- **R11. An `unclear` start resolves itself or waits for a person.** When the printer reports the
  run's path printing, the run moves to `printing`. Otherwise the printer page shows "We do not know
  whether Luna started" with "It is printing" and "It did not start" (`prints.start`); the second ends
  the run `error` with no parts. M2c's reconciliation replaces the buttons. **[owner, 5 November 2026]**
- **R12. Moonraker's job id** is read once the run prints, from `server.history.list` with `limit` 1
  (added to `READ_ONLY_METHODS`), when its filename is the run's path; null without the history
  component.
- **R13. A run settles once.** A run that ended `complete` lands its parts through
  `StockRepository.recordGoodParts` the first time its printer's plate is cleared after it ended, and
  stores `settled_at`. A clear without an ended run changes nothing. With several tools or a pause
  change, each role's filament is the slot's filament at the start (Part 1) or the list of filaments
  the slot had (Part 2).
- **R14. Runs are their own resource.** `PrinterView` is unchanged. The web reads open runs from
  `GET /api/print-runs?open=true` and follows `run_changed`. Cost: one more query on the overview.
- **R16. Importing and adopting a printer's file.** **[owner, 5 November 2026]** A person picks
  sliced files already on a printer; each is downloaded (a read: `GET /server/files/gcodes/…`) and
  becomes an upload from source `printer`, with the printer's profile in the endpoint's place (2.3),
  so a file sliced for another profile waits with "sliced for Kitten Mini 0.6, taken from Luna (Cat
  Tower 0.4)". Confirming it makes the version as any upload does and adopts the file on that printer:
  `printer_files` records it with `origin` `adopted`, the original's hash and the size and time the
  printer listed, so a start on that printer uses it without an upload. The adopted file has no marker
  (R4); its runs are found by path. When its path is not the one the template and prefix give, the
  manager marks it "not where the manager would put it" and offers "Move" (the file is renamed on the
  printer to the template's path, checked by `placeFile`) and "Copy there" (the marked file is uploaded
  to the template's path; the adopted file stays). With both on a printer, a start uses the uploaded
  copy. An adopted file counts as the manager's own from then on (rules 3 and 4 of 3.2).
- **R15. Readiness during the farm's own pre-heat.** `readyForCommand(view, ourTargets)` in
  `packages/core/src/printer.ts`: `canDispatch`, or a printer heating whose every bed target equals the
  one the farm set. M2b builds it for step 5; M3 Task 7.4 reuses it (the M3 plan named it there).

## Review Focus

1. **Odd characters in a path.** A plate named `Laser mouse #2 "ears" 50%` on a printer with UTF-8 on
   must upload and start with exactly the path recorded: multipart fields and the `printer.print.start`
   filename carry it unescaped, and a name with `%` or `#` is not URL-decoded twice. Pinned in Tasks
   4.3 and 5.6.
2. **The printer goes away mid-start.** Luna disconnects or Klipper restarts while the file uploads or
   the bed heats: the run ends `error` (or `unclear` after `printer.print.start` was sent), the power
   claim is released, and no heater command is sent after the printer comes back unless the farm's
   targets are still set. Pinned in Task 5.7.
3. **Two starts at once.** Two people press "Print" on Mittens within a second: one run is created, the
   other request gets `start_in_progress`; a start on a printer with an open run in any state but
   `ended` is refused. Pinned in Tasks 5.2 and 5.7.
4. **A large file and a client that gives up.** A 400 MiB file uploaded from the slicer and then sent
   to a printer keeps the server's memory flat; a browser that drops the connection halfway leaves no
   upload row and no file use. Pinned in Tasks 3.3 and 4.4.
5. **The same file twice.** A slicer sends "Wand handles x4" twice in a minute, byte for byte: the
   second answers like the first and creates no version and no waiting upload ("this is version 3
   already"); a re-slice with only a renamed object waits with `changed_objects`. Pinned in Tasks 3.2 and 3.3.

## File structure

```
packages/core/src/printing/
  gcode-read.ts        createGcodeReader, GcodeAnalysis
  gcode-mark.ts        markerLine, createMarker (Transform)
  fixtures/            hand-trimmed gcode files, one per case of spec 14
  upload-match.ts      matchProfile, matchPlate, plateBaseName, uploadReasons, autoVersionFits, proposeObjectMap
  printer-path.ts      printerPath, pathTokens, checkPathTemplate, checkPathPrefix, cleanToken
  transliterate.ts     transliterate
  placement.ts         placeFile, CheckedUploadPath, PrinterFileRecord, GcodeEntry
  run.ts               PrintRun, RunState, followJob, runCountsAsRunning
  start-options.ts     platesForPrinter, startRefusals, spoolWarnings, bedFits, proposeAllocation
  errors.ts            StartRefused, StartUnclear, PrinterUploadError
  index.ts
packages/db/src/
  files/gcode-kind.ts  GCODE_KIND (replaces PLATE_FILE_KIND)
  plate-uploads.ts     PlateUploadRepository
  plate-files.ts       PlateFileRepository (version files, objects, feeds)
  slicer-endpoints.ts  SlicerEndpointRepository
  printer-files.ts     PrinterFileRepository
  print-runs.ts        PrintRunRepository (implements RunningWork)
  migrations/0056-plate-uploads.ts  0057-slicer-endpoints.ts  0058-printer-files.ts  0059-print-runs.ts
packages/api/src/
  uploads.ts           UploadService
  printer-files.ts     PrinterFileService (placement, upload queue)
  dispatcher.ts        MoonrakerDispatcher implements Dispatcher
  print-start.ts       PrinterStarts (lock, start sequence)
  run-tracker.ts       RunTracker (snapshots to run states, settling on clear)
  power.ts             the farm's PowerBudget, wired to sources and snapshots
  routes/uploads.ts  routes/slicer.ts  routes/slicer-endpoints.ts  routes/plate-files.ts
  routes/printer-path.ts  routes/print-runs.ts  routes/print-start.ts
packages/adapter-moonraker/src/  adapter.ts (gcodeDirectory, uploadGcode, setBedTargets, heatersOff, startPrint), write-guard.ts
packages/moonraker-sim/src/      files.ts (SimFiles), heaters.ts (SimHeaters), sim.ts (wiring, print jobs)
packages/web/src/features/files/     UploadButton, FilesNeedingAttention, LinkFileDialog, SlicerEndpoint, VersionFiles, PrinterFileBrowser, ThumbnailZoom, ImportFromPrinter
packages/web/src/features/printing/  PlatePicker, StartDialog, CheckWindow, RunStatus, RunHistory, uploadRate
packages/web/src/features/settings/  FilesSettings
```

## Phases

| Phase | Part | Ships | Needs |
|---|---|---|---|
| 1 Foundations | 1 | settings, permissions, notification kinds, `preheat_timeout`, `plateCleared` hook | nothing |
| 2 Reading files | 1 | the `gcode` kind, the reader with fixtures, the marker | 1 |
| 3 Uploads and versions | 1 | uploads, matching, confirmation, automatic versions, slicer endpoints, their screens | 2 |
| 4 Files on printers | 1 | path template, prefix, transliteration, the simulator's files, the adapter's directory and upload, placement, `printer_files`, importing and adopting a printer's own files, moving or copying them | 1, 3.1, 3.3 |
| 5 Runs and the start by hand | 1 | runs, running work, settling, the dispatcher, the start sequence, the start screens | 3, 4 |
| 6 Pause changes and several tools | 2 | "Load filament", the next slot's spool, spools per tool | 5 |
| 7 Orders, distribution, history | 2 | start from an order, runs by order and batch, distribute, delete a version's file, prints started elsewhere | 5 |
| 8 The M3 contract | 2 | `PlateSlot.feed`, `RunningPrint` fields, the scheduler's `openRun`, the end estimate, candidates by feed | 5, 6 |

Order of work in Part 1: 1.1 → (2.1 → 2.2 → 2.3) and (4.1, 4.2) in parallel → 3.1 → 3.2 → 3.3 → 3.4
→ 3.5 → 4.3 → 4.4 → 4.5 → 4.6 → 5.1 → 5.2 → 5.3 → 5.4 → 5.5 → 5.6 → 5.7 → 5.8 → 5.9, then the screens 3.6, 3.7, 4.7,
5.10, 5.11, 5.12 (their frames are reviewed), and 5.13 last. Part 2: 6 and 7 in parallel, 8 last.

---

# Part 1: printing by hand

## Phase 1: Foundations

### Task 1.1: Settings, permissions, notification kinds and hooks

**Files:**
- Modify: `packages/core/src/settings.ts`, `packages/core/src/settings.test.ts`
- Modify: `packages/api/src/permissions.ts`, `packages/core/src/builtin-roles.ts`, `packages/web/src/features/access/permissions.ts`, `docs/api/permissions.md`
- Modify: `packages/core/src/hooks.ts` (`NotificationKind`, `plateCleared`, `runChanged`, `uploadChanged`), `packages/core/src/printer.ts` (`NeedsCheckReason`)
- Modify: `packages/core/src/farm.ts` (`clearPlates` raises `plateCleared`)
- Modify: `packages/api/src/file-policy.ts`
- Test: `packages/core/src/settings.test.ts`, `packages/core/src/builtin-roles.test.ts`, `packages/core/src/farm.test.ts`, `packages/api/src/file-policy.test.ts` (create)

**Interfaces:**
- Produces: setting keys `plateAutoVersion`, `printerPathTemplate`, `printerPathPrefix`, `printerFileNamesUtf8`, `sharedFolderName`, `printerUploadConcurrency`, `gcodeMaxMiB`, `fileBackendGcode`; `printerPathPrefix` and `printerFileNamesUtf8` join `PrinterSettingKey`.
- Produces: permissions `files.upload`, `files.confirm`, `prints.start`, `prints.override`, `slicer.keys`.
- Produces: `NotificationKind` gains `'upload_waiting' | 'plate_version_added' | 'print_start_failed'`; `NeedsCheckReason` gains `'preheat_timeout'`.
- Produces: hooks `plateCleared: AsyncParallelHook<[{ printerIds: string[]; by: string | null }]>`, `runChanged: AsyncParallelHook<[{ runId: string; printerId: string | null }]>`, `uploadChanged: AsyncParallelHook<[{ waiting: number }]>`.

- [ ] **Step 1: Write the failing tests**

```ts
test('the M2b settings have the spec defaults and levels', () => {
  expect(DEFAULT_SETTINGS.printerPathTemplate).toBe('{customer}/{plate} v{version}');
  expect(DEFAULT_SETTINGS.printerPathPrefix).toBe('');
  expect(DEFAULT_SETTINGS.sharedFolderName).toBe('Shared');
  expect(DEFAULT_SETTINGS.printerUploadConcurrency).toBe(2);
  expect(DEFAULT_SETTINGS.gcodeMaxMiB).toBe(512);
  expect(SETTINGS.printerFileNamesUtf8.scopes).toEqual(['model', 'profile', 'printer']);
  expect(SETTINGS.printerPathPrefix.scopes).toEqual(['farm', 'model', 'profile', 'printer']);
});
test('a template that gives an empty path is refused', () => {
  expect(isValidSetting('printerPathTemplate', '/')).toBe(false);
  expect(isValidSetting('printerPathTemplate', '{plate}')).toBe(true);
});
test('a prefix with a leading slash, .., an empty folder or a backslash is refused', () => {
  for (const bad of ['/farm', 'farm/../x', 'farm//shelf', 'farm\\shelf', 'farm\u0007']) {
    expect(isValidSetting('printerPathPrefix', bad)).toBe(false);
  }
  for (const good of ['', 'farm', 'farm/', 'cat-tower/shelf-2']) {
    expect(isValidSetting('printerPathPrefix', good)).toBe(true);
  }
});
test('operators get files.upload, files.confirm and prints.start, not prints.override or slicer.keys', ...);
test('clearing plates raises plateCleared with the printers whose plates were not cleared yet', ...);
test('gcode files go to the backend fileBackendGcode names', ...);  // file-policy.test.ts
```

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm exec vitest run packages/core/src/settings.test.ts packages/core/src/builtin-roles.test.ts packages/core/src/farm.test.ts packages/api/src/file-policy.test.ts`
Expected: FAIL (unknown setting keys, permissions, hook).

- [ ] **Step 3: Implement**

The template and prefix checks call `checkPathTemplate` and `checkPathPrefix` of Task 4.1; write them
here as stubs in `packages/core/src/printing/printer-path.ts` that implement exactly the checks the
tests name, and Task 4.1 fills in the rest of the file. `printerUploadConcurrency` is an integer from 1
to 8; `gcodeMaxMiB` from 1 to 4096; `sharedFolderName` text up to 60 characters, not empty after
`cleanToken`. Every setting gets its description from section 7. `filePolicy.backendFor` returns
`fileBackendGcode` for kind `gcode`.

- [ ] **Step 4: Run the tests to see them pass**, then `pnpm --filter @plastic-barrel/core typecheck`.
- [ ] **Step 5: Commit** `feat(core): settings, permissions and hooks for files and printing`

## Phase 2: Reading files

### Task 2.1: The `gcode` file kind

**Files:**
- Create: `packages/db/src/files/gcode-kind.ts`, `packages/db/src/files/gcode-kind.test.ts`
- Modify: `packages/db/src/plates.ts` (drop `PLATE_FILE_KIND`; fixtures and the seed use `GCODE_KIND`), `packages/db/src/files/index.ts`, `packages/db/src/test-fixtures/*`, `tools/dev-seed/seed.ts`

**Interfaces:**
- Produces: `export const GCODE_KIND: FileKind` with `name: 'gcode'`, `headBytes: 4096`, `defaultBackend: 'disk'`, `maxBytes: 512 MiB` (callers pass `gcodeMaxMiB` through `put(…, { maxBytes })`).
- Produces: `export function gcodeRefusal(head: Uint8Array): 'binary_gcode' | 'three_mf' | 'not_gcode' | null`, so the upload route can say why.

- [ ] **Step 1: Write the failing tests:** `text that starts with a comment or a G/M command is gcode`,
  `a UTF-8 BOM before the first comment is gcode`, `.bgcode (GCDE magic) is refused as binary_gcode`,
  `a zip (PK\x03\x04) is refused as three_mf`, `a PNG is refused as not_gcode`, `detect returns
  text/x-gcode`.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/db/src/files/gcode-kind.test.ts`; expected FAIL.
- [ ] **Step 3: Implement** `detect`: skip a BOM and blank lines; the first non-blank line must start
  with `;`, `G`, `M`, `T` or a Klipper command word (`[A-Z_]+ `) and the head must have no NUL byte.
- [ ] **Step 4: Run** the test and `pnpm exec vitest run packages/db/src/plates.test.ts packages/db/src/test-fixtures`; expected PASS.
- [ ] **Step 5: Commit** `feat(db): a gcode file kind`

### Task 2.2: The gcode reader

**Files:**
- Create: `packages/core/src/printing/gcode-read.ts`, `packages/core/src/printing/gcode-read.test.ts`, `packages/core/src/printing/fixtures/*.gcode`, `packages/core/src/printing/index.ts`
- Modify: `packages/core/src/index.ts`

**Interfaces:**
- Produces:
  ```ts
  export type SlotFeed = 'tool' | 'pause' | 'unit';
  export interface GcodeAnalysis {
    /** 'prusa' for the PrusaSlicer family (OrcaSlicer, PrusaSlicer, SuperSlicer, Bambu Studio). */
    slicer: { family: 'prusa' | 'unknown'; name: string | null; version: string | null };
    printTimeS: number | null;
    printer: { settingsId: string | null; model: string | null; variant: string | null; nozzleDiametersMm: number[] };
    slots: Array<{ slot: number; profileName: string | null; material: string | null; grams: number | null; firstLayerBedC: number | null; feed: SlotFeed }>;
    /** One entry per change at a pause, in file order; `share` from the last M73 before it (R3). */
    pauseChanges: Array<{ toSlot: number | null; share: number | null }>;
    objects: Array<{ name: string; outline: Array<[number, number]> | null }>;
    idexMode: 'copy' | 'mirror' | null;
    /** The largest PNG or JPG thumbnail. */
    thumbnail: { width: number; height: number; mediaType: 'image/png' | 'image/jpeg'; bytes: Uint8Array } | null;
  }
  export function createGcodeReader(): { line(text: string): void; finish(): GcodeAnalysis };
  ```

The fixtures, each under 40 KiB, named with cats: `orca-wand-handles-one-slot.gcode`,
`prusa-laser-mouse-pause-change.gcode` (`single_extruder_multi_material = 1`, `manual_filament_change
= 1`, two `M600`), `superslicer-twins-two-tools.gcode` (two extruders, `T0`/`T1`),
`bambu-mouse-unit.gcode` (`single_extruder_multi_material = 1` without manual change),
`orca-twins-copy-mode.gcode` (`SET_DUAL_CARRIAGE MODE=COPY`), `orca-objects-no-outline.gcode`
(`EXCLUDE_OBJECT_DEFINE NAME=handle_1` without `POLYGON`), `unknown-slicer-post-base.gcode` (no
settings block, objects and a thumbnail).

- [ ] **Step 1: Write the failing tests**, one per fixture, asserting the fields the fixture is about:

```ts
test('an OrcaSlicer file with one slot', () => {
  const a = read('orca-wand-handles-one-slot.gcode');
  expect(a.slicer).toEqual({ family: 'prusa', name: 'OrcaSlicer', version: '2.2.0' });
  expect(a.printTimeS).toBe(2 * 3600 + 14 * 60 + 5);   // "; estimated printing time (normal mode) = 2h 14m 5s"
  expect(a.printer).toEqual({ settingsId: 'Cat Tower 0.4', model: 'Cat Tower', variant: '0.4', nozzleDiametersMm: [0.4] });
  expect(a.slots).toEqual([{ slot: 0, profileName: 'Cat PLA Black', material: 'PLA', grams: 41.3, firstLayerBedC: 60, feed: 'tool' }]);
  expect(a.objects.map((o) => o.name)).toEqual(['handle_1', 'handle_2', 'handle_3', 'handle_4']);
  expect(a.thumbnail?.width).toBe(300);
});
test('a pause change: two slots fed by pause, two changes with their shares', ...);   // feed 'pause', shares 0.42 and 0.77
test('two tools: feed tool per slot, two nozzles', ...);
test('a multi-material unit: feed unit', ...);
test('copy mode is found', ...);                       // idexMode 'copy'
test('objects without outlines have outline null', ...);
test('an unknown slicer gives objects and the thumbnail and nothing else', ...);
test('grams per slot read "filament used [g] = 12.1, 3.4"', ...);
test('a settings value with " = " inside it is read whole', ...);
```

- [ ] **Step 2: Run** `pnpm exec vitest run packages/core/src/printing/gcode-read.test.ts`; expected FAIL.
- [ ] **Step 3: Implement.** Keys of the settings block (`; key = value`) anywhere in the file, last one
  wins; list values split on `,` or `;`. Feed: several entries in `nozzle_diameter` or `extruders_count
  > 1` without `single_extruder_multi_material` → `tool`; `single_extruder_multi_material = 1` with
  `manual_filament_change = 1` → `pause`, without → `unit`; one slot → `tool`. Pause changes are `M600`
  lines or the slicer's `change_filament_gcode` when it is a single command. Thumbnails between `;
  thumbnail begin WxH N` (also `thumbnail_JPG`) and `; thumbnail end`, base64 decoded; `thumbnail_QOI`
  is skipped. Memory: the reader keeps only the current thumbnail being read and the largest one.
- [ ] **Step 4: Run** the test; expected PASS.
- [ ] **Step 5: Commit** `feat(core): read gcode from the PrusaSlicer family`

### Task 2.3: The marker

**Files:**
- Create: `packages/core/src/printing/gcode-mark.ts`, `packages/core/src/printing/gcode-mark.test.ts`

**Interfaces:**
- Produces: `export function markerLine(versionId: string): string` (R4) and `export function createMarker(versionId: string): Transform`, a byte stream that inserts the marker once, after the last thumbnail block of the head or after the first comment block when there is none.

- [ ] **Step 1: Write the failing tests:** `the marker goes after the last thumbnail block`, `a file
  without thumbnails gets the marker after its first comment block`, `the settings block at the end is
  untouched`, `a thumbnail split across chunks still places the marker after it`, `the output is the
  input plus one line`.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/core/src/printing/gcode-mark.test.ts`; expected FAIL.
- [ ] **Step 3: Implement** with a line splitter that passes chunks through once the marker is out
  (the head is at most the first 2 MiB; a file whose thumbnails go past that gets the marker at 2 MiB,
  at a line end).
- [ ] **Step 4: Run** the test; expected PASS.
- [ ] **Step 5: Commit** `feat(core): mark a gcode file with its plate version`

## Phase 3: Uploads and versions

### Task 3.1: Tables for uploads and version files

**Files:**
- Create: `packages/db/src/migrations/0056-plate-uploads.ts`, `packages/db/src/plate-uploads.ts`, `packages/db/src/plate-uploads.test.ts`, `packages/db/src/plate-files.ts`, `packages/db/src/plate-files.test.ts`
- Modify: `packages/db/src/database.ts`, `packages/db/src/migrations.ts`, `packages/db/src/index.ts`, `packages/db/src/plates.ts` (`hasFile` from `plate_version_files`; `addVersion` takes `feed` and `pauseShares` per slot), `packages/core/src/production/plates.ts` (`VersionSlot` gains `feed: SlotFeed`), `docs/schema.md`

Tables (each with `describeTable`):
- `plate_uploads(id uuid pk, original_name text, source text check in ('browser','api','slicer','printer'), sent_by uuid null references accounts on delete set null, slicer_endpoint_id uuid null, source_printer_id uuid null references printers on delete set null, source_path text null, sha256 text not null, thumbnail_sha256 text null, print_requested boolean not null default false, analysis jsonb not null, proposal jsonb not null, reasons text[] not null, state text check in ('waiting','confirmed','discarded'), version_id uuid null references plate_versions, created_at, decided_at null, decided_by uuid null)`; index on `state` where `state = 'waiting'`.
- `plate_version_files(version_id uuid references plate_versions on delete cascade, role text check in ('original','marked','thumbnail'), sha256 text not null, primary key (version_id, role))`.
- `plate_version_objects(version_id uuid references plate_versions on delete cascade, position int, name text, outline jsonb null, part_id uuid null references parts on delete restrict, primary key (version_id, position))`.
- `plate_version_slots` gains `feed text not null default 'tool' check in ('tool','pause','unit')`.
- `plate_versions` gains `pause_changes jsonb not null default '[]'` (the `pauseChanges` of 2.2).

**Interfaces:**
- Produces: `PlateUploadRepository` with `create(input: NewUpload): Promise<PlateUpload>`, `get(id)`, `list({ state? })`, `waitingCount(): Promise<number>`, `findWaitingBySha(sha256: string): Promise<PlateUpload | null>`, `markConfirmed(trx, id, versionId, by)`, `markDiscarded(id, by)`. `PlateUpload` mirrors the row with `analysis: GcodeAnalysis`, `proposal: UploadProposal` (Task 3.2), `reasons: UploadReason[]`.
- Produces: `PlateFileRepository` with `attach(trx, versionId, role, sha256)` (also attaches the file use with consumer `plate_version`), `files(versionId): Promise<Record<'original'|'marked'|'thumbnail', string | null>>`, `setObjects(trx, versionId, objects: Array<{ name; outline; partId: string | null }>)`, `objects(versionId)`, `newestOriginal(plateId): Promise<{ versionNumber: number; sha256: string } | null>`.

- [ ] **Step 1: Write the failing tests:** `an upload is stored with its analysis and reasons`, `an upload
  keeps its thumbnail hash and whether print was asked`, `waiting
  uploads are counted`, `a version's three files are attached and released with the version`, `a
  version has a file only when it has a marked file`, `objects keep their order and their part`, `a
  slot keeps its feed`, `a part used by an object cannot be deleted`.
- [ ] **Step 2: Run** `pnpm db:up` then `pnpm exec vitest run packages/db/src/plate-uploads.test.ts packages/db/src/plate-files.test.ts packages/db/src/plates.test.ts`; expected FAIL.
- [ ] **Step 3: Implement** the migration and repositories. `hasFile` becomes "has a `marked` row in
  `plate_version_files`"; `attachFile` of M2a is replaced by `PlateFileRepository.attach` and the
  fixtures and seed attach `original` and `marked`.
- [ ] **Step 4: Run** the tests, `pnpm docs:schema`; expected PASS and a changed `docs/schema.md`.
- [ ] **Step 5: Commit** `feat(db): uploads, version files and objects`

### Task 3.2: Matching a file to a profile and a plate

**Files:**
- Create: `packages/core/src/printing/upload-match.ts`, `packages/core/src/printing/upload-match.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type UploadReason = 'new_plate' | 'profile_mismatch' | 'changed_objects' | 'changed_slots' | 'unknown_slicer';
  export interface ProfileCandidate { id: string; name: string; modelName: string; modelKeys: string[]; variant: string | null; nozzleDiametersMm: number[] }
  export interface UploadProposal {
    profileId: string | null;
    /** The plate the file belongs to, or null for a new plate named `newPlateName`. */
    plateId: string | null;
    newPlateName: string;
    /** Object position → part id, 'new' or null for "not a part". */
    objectMap: Array<{ object: string; partId: string | null; newPartName: string | null }>;
    mismatch: { slicedFor: string; sentThrough: string } | null;
  }
  export function plateBaseName(fileName: string): string;            // drops ".gcode" and a trailing " v12" / "_v12" / "-v12"
  export function matchProfile(analysis: GcodeAnalysis, profiles: ProfileCandidate[], endpointProfileId: string | null): { profileId: string | null; mismatch: UploadProposal['mismatch'] };
  export function matchPlate(baseName: string, plates: Array<{ id: string; name: string; printerProfileId: string; archived: boolean }>, profileId: string | null): string | null;
  export function proposeObjectMap(objects: string[], parts: Array<{ id: string; name: string }>, previous: Array<{ name: string; partId: string | null }> | null): UploadProposal['objectMap'];
  export function autoVersionFits(analysis: GcodeAnalysis, newest: { objects: string[]; slots: Array<{ profileName: string; feed: SlotFeed }> } | null): boolean;
  export function uploadReasons(input: { analysis: GcodeAnalysis; proposal: UploadProposal; newest: Parameters<typeof autoVersionFits>[1] }): UploadReason[];
  ```

`modelKeys` are the model's name and its `source_key`, compared without regard to case. `matchPlate`
compares names trimmed and case-insensitively, within the profile, skipping archived plates.
`proposeObjectMap` takes the previous version's part for the same object name first, then a part
whose name matches the object name with a trailing `_N`, `-N` or ` N` removed ("handle_1" … "handle_4"
→ Wand handle), else `null` with `newPartName` from the stripped name.

- [ ] **Step 1: Write the failing tests** (spec 14):

```ts
test('an endpoint and a file that disagree', () => {
  expect(matchProfile(kittenMiniFile, profiles, catTower.id)).toEqual({
    profileId: catTower.id,
    mismatch: { slicedFor: 'Kitten Mini 0.6', sentThrough: 'Cat Tower 0.4' },
  });
});
test('two profiles that fit one file leave the choice to the person', ...);   // profileId null
test('"Wand handles x4 v3" matches the plate "Wand handles x4"', ...);
test('a re-slice with a renamed object waits with changed_objects', ...);
test('a re-slice with another filament profile in slot 0 waits with changed_slots', ...);
test('an unknown slicer waits with unknown_slicer', ...);
test('handle_1 to handle_4 map to the handle; a purge tower maps to nothing', ...);
test('the previous version map wins over the name', ...);
```

- [ ] **Step 2: Run** `pnpm exec vitest run packages/core/src/printing/upload-match.test.ts`; expected FAIL.
- [ ] **Step 3: Implement** the functions.
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat(core): match an uploaded file to a profile and a plate`

### Task 3.3: The upload service

**Files:**
- Create: `packages/api/src/uploads.ts`, `packages/api/src/uploads.test.ts`
- Modify: `packages/api/src/app.ts` (construct and pass), `packages/api/src/notification-changes.ts` or the module that raises farm notifications (raise `upload_waiting`, `plate_version_added`), `packages/api/src/events.ts` (`upload_changed`)

**Interfaces:**
- Consumes: `GCODE_KIND`, `createGcodeReader`, `createMarker`, `matchProfile`, `matchPlate`, `proposeObjectMap`, `autoVersionFits`, `uploadReasons`, `PlateUploadRepository`, `PlateFileRepository`, `PlateRepository`, `ColourRepository.createProfile`, `IMAGE_KIND`, `FileStore`.
- Produces:
  ```ts
  export interface ConfirmInput {
    profileId: string;
    plate: { id: string } | { name: string; requiredTags: string[] };
    objects: Array<{ object: string; partId: string | null } | { object: string; newPart: { name: string } }>;
    roles?: RoleSlot[];
    slots: Array<{ slot: number; filamentProfileId: string; grams: number; feed: SlotFeed }>;
    durationS: number | null;
    bedTempC: number | null;
  }
  export class UploadService {
    receive(file: StoredFile, meta: { name: string; source: 'browser' | 'api' | 'slicer'; by: string | null; endpointId: string | null; printRequested?: boolean }): Promise<ReceiveResult>;
    confirm(uploadId: string, input: ConfirmInput, by: string): Promise<StoredPlateVersion>;
    discard(uploadId: string, by: string): Promise<void>;
  }
  export type ReceiveResult =
    | { kind: 'waiting'; upload: PlateUpload }
    | { kind: 'version_added'; version: StoredPlateVersion; plateName: string }
    | { kind: 'already'; plateName: string; versionNumber: number };
  ```

`receive` reads the stored file through `FileStore.open` line by line, creates missing filament
profiles for the matched profile (2.2), stores the thumbnail as an `image` and keeps its hash on the
upload (`thumbnail_sha256`), then: a file byte for
byte the newest version's original → `already`; a slicer upload with `plateAutoVersion` on whose
`autoVersionFits` → a version made by `confirm` with the copied maps and tags and the notification
"Wand handles x4: version 3 from OrcaSlicer, maps copied"; anything else → a waiting upload with its
reasons, `upload_waiting` to people with `files.confirm` and the sender, and `uploadChanged`.
`confirm` runs in one transaction: plate (new or existing), new parts, `addVersion` with slots, feeds
and roles, parts without a picture take the thumbnail (2.2), the marked file written by piping `open(original)` through `createMarker(versionId)` into
`FileStore.put(…, GCODE_KIND)`, the three file uses, the objects, the upload `confirmed` with its use
released. A browser upload never versions itself.

- [ ] **Step 1: Write the failing tests:** `a browser upload waits with its proposal`, `a slicer upload
  that matches the newest version becomes the next version with copied maps and a notification`,
  `plateAutoVersion off makes it wait`, `a byte-identical upload creates nothing and answers already`,
  `confirming creates the plate, the parts, the version, its original, marked and thumbnail files and
  its objects`, `the marked file differs from the original by one line`, `confirming twice is
  refused`, `discarding releases the file`, `a filament profile the farm has not seen is created for
  the profile`, `a 400 MiB upload keeps the heap growth under 64 MiB` (generated lines, measured with
  `process.memoryUsage().heapUsed` after `gc()` where available, else skipped), `a waiting upload
  cannot be confirmed with a slot profile of another printer profile` (400 `foreign_profile`).
- [ ] **Step 2: Run** `pnpm exec vitest run packages/api/src/uploads.test.ts`; expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat(api): receive, confirm and discard uploaded gcode`

### Task 3.4: Upload and version file routes

**Files:**
- Create: `packages/api/src/routes/uploads.ts`, `packages/api/src/routes/uploads.test.ts`, `packages/api/src/routes/plate-files.ts`, `packages/api/src/routes/plate-files.test.ts`
- Modify: `packages/api/src/app.ts`, `packages/api/src/errors.ts` (codes), `packages/sdk/openapi.json` (generated), `docs/api/events.md`

**Interfaces:**
- `POST /api/uploads` (`files.upload`; raw body or multipart through `registerUploadParsers`; `?source=api` is the default, the web sends `source=browser`) → 201 `{ result: ReceiveResult }`; refusals 415 `binary_gcode` / `three_mf` / `not_gcode`, 413 `file_too_large`.
- `GET /api/uploads?state=waiting` and `GET /api/uploads/:id` (sign-in) → the upload with its analysis, proposal, reasons, `thumbnailUrl: string | null`, `printRequested: boolean` and, for the dialog, the candidate profiles, plates and parts.
- `GET /api/uploads/:id/thumbnail` (sign-in) streams the stored thumbnail with `sendStored`; 404 when the file has none.
- `POST /api/uploads/:id/confirm` (`files.confirm`) body `ConfirmInput` → 201 the version; `POST /api/uploads/:id/discard` (`files.confirm`) → 204.
- `GET /api/plate-versions/:id/files` (sign-in) → `{ original, marked, thumbnail }` with sizes, and `printerPath`: the path `printerPath` (Task 4.1) gives with the farm's template and prefix, UTF-8 on; `GET /api/plate-versions/:id/files/:role` streams it with `sendStored` and a download name `"<plate> v<n>.gcode"`.
- Event `upload_changed { waiting }` to people with `files.confirm`.

- [ ] **Step 1: Write the failing tests:** `an operator uploads, a viewer gets 403`, `a .bgcode answers 415
  binary_gcode`, `a file over gcodeMaxMiB answers 413 before the body is read`, `a client that aborts
  mid-body leaves no upload`, `confirm answers the version and the waiting count drops`, `a waiting upload's thumbnail is served and one
  without a thumbnail answers 404`, `the marked
  file downloads with the plate's name`, `upload_changed reaches a confirmer and not a viewer`.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/api/src/routes/uploads.test.ts packages/api/src/routes/plate-files.test.ts`; expected FAIL.
- [ ] **Step 3: Implement**; `pnpm api:generate`.
- [ ] **Step 4: Run**; expected PASS; `pnpm api:generate --check` clean.
- [ ] **Step 5: Commit** `feat(api): routes for uploads and version files`

### Task 3.5: Slicer endpoints

**Files:**
- Create: `packages/db/src/migrations/0057-slicer-endpoints.ts`, `packages/db/src/slicer-endpoints.ts`, `packages/db/src/slicer-endpoints.test.ts`, `packages/api/src/routes/slicer-endpoints.ts`, `packages/api/src/routes/slicer.ts`, tests for both
- Modify: `packages/api/src/app.ts` (the `/slicer/` prefix skips the session check and CSRF), `packages/api/src/security-headers.ts` if it blocks the prefix, `docs/schema.md`, `docs/api/permissions.md`, a page in `docs/` on setting a slicer up (`docs/guide/slicer-upload.md`)

Table `slicer_endpoints(id uuid pk, printer_profile_id uuid unique references printer_profiles on delete cascade, segment text unique, key_hash text, created_at, replaced_at null, last_file_at timestamptz null)`; the key is 32 random bytes in base64url, stored as SHA-256, shown once.

**Interfaces:**
- `SlicerEndpointRepository`: `create(profileId): Promise<{ endpoint; key: string }>`, `replaceKey(id)`, `list()`, `bySegment(segment)`, `delete(id)`.
- `GET/POST /api/slicer-endpoints`, `POST /api/slicer-endpoints/:id/key`, `DELETE /api/slicer-endpoints/:id` (`slicer.keys`). The list never returns a key.
- `GET /slicer/:segment/api/version` → `{ api: '0.1', server: '1.10.0', text: 'OctoPrint 1.10.0' }` with a right key; 403 otherwise.
- `POST /slicer/:segment/api/files/local` multipart `file`, optional `print`, `select`, `path` (ignored) → 201 `{ done: true, files: { local: { name, origin: 'local' } } }`; the file goes through `UploadService.receive` with `source: 'slicer'` and sets the endpoint's `last_file_at`; with `print=true` the upload keeps `print_requested` and the notification carries a "Print" link to `/printers?start=<plateId>` or to the upload when it waits (2.6).

- [ ] **Step 1: Write the failing tests:** `a wrong key gets 403 and stores nothing`, `the key is shown once
  and only its hash is stored`, `replacing the key makes the old one fail`, `an upload through the
  endpoint takes the endpoint's profile`, `print=true starts nothing, marks the upload print_requested and the notification links to the
  start`, `a received file sets last_file_at`, `the endpoint answers nothing but its two routes` (404 for `/slicer/:segment/api/job`).
- [ ] **Step 2: Run** the tests; expected FAIL.
- [ ] **Step 3: Implement**; `pnpm docs:schema`, `pnpm api:generate`.
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat(api): slicer endpoints that speak the upload part of OctoPrint`

### Task 3.6: Files that need attention and linking a file

**Frames:** `files-attention`, `files-discard`, `link-next`, `link-new`, `link-mismatch`, `link-unknown`,
`link-already`; screens README decisions 1 and 2.

**Files:**
- Create: `packages/web/src/features/files/UploadButton.tsx`, `FilesNeedingAttention.tsx`, `LinkFileDialog.tsx`, `ObjectMap.tsx`, `queries.ts`, `Files.test.tsx`
- Modify: `packages/web/src/features/production/PlatesView.tsx` (the list, "Upload a file", "Import from a printer" from Task 4.7, a drop target on the whole page), the menu (badge on Plates with the waiting count from `upload_changed`), `packages/web/src/i18n/locales/*` (every «пластина» of the scheduler's strings becomes «плита»)

**Interfaces:**
- Produces: `LinkFileDialog({ uploadId, onDone }: { uploadId: string; onDone: (result: { versionId: string } | null) => void })`, which Task 4.7 opens for each imported file and Task 5.10 opens before its start dialog.

What the screens do (spec 2.4): a dropped or chosen file opens the dialog "Link the file" filled in from
the file, with the file's thumbnail beside what was read; the dialog sets the profile, the plate or a new
plate with its name and tags, the object map grouped by name ("handle_1 … handle_5" is one row, "Wand
handle ×5", with a hint when the count differs from the previous version), "Not a part" and "New part…",
the colours of the part per slot, each slot's filament profile, grams and feed, and print time and bed
temperature when the file did not say. "This is version 3 already" when the upload answers `already`.
The plates screen lists waiting uploads with where each came from and its reasons; a `printRequested`
upload is marked and its button is "Link and print…", which opens the start dialog of Task 5.10 after the
version is made; "Discard" asks once.

- [ ] **Step 1: Write the failing tests:** `dropping a file opens the dialog with the proposed plate`,
  `a correct guess confirms in one click`, `four handle objects show as four handles`, `five handles
  where version 3 had four shows the hint`, `the dialog shows the file's thumbnail`, `a mismatch shows
  "sliced for Kitten Mini 0.6, sent through Cat Tower 0.4"`, `the badge counts waiting uploads for a
  confirmer only`, `a byte-identical file says this is version 3 already`, `an upload sent with Upload
  and print offers Link and print`, `no Ukrainian string says «пластина»`.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/web/src/features/files`; expected FAIL.
- [ ] **Step 3: Implement** with the better-design principles loaded first.
- [ ] **Step 4: Run** the tests, `pnpm i18n:extract`, `pnpm i18n:check`; review with the better-design
  rules, render at 1440 and 375 and fix what the review finds.
- [ ] **Step 5: Commit** `feat(web): link uploaded files to plates`

### Task 3.7: Slicer endpoints and a version's files on screen

**Frames:** `slicer-models`, `slicer-created`, `slicer-replace`, `plate-files`; screens README decisions 3
and 4 (D2 decided: on each printer profile, variant A).

**Files:**
- Create: `packages/web/src/features/files/SlicerEndpoint.tsx` (the block on one profile row), `VersionFiles.tsx`, tests
- Modify: `packages/web/src/features/models/PrinterModelsView.tsx` (the block under each profile, shown to `slicer.keys`), `packages/api/src/routes/printer-models.ts` and its test (each profile carries `slicerEndpoint: { id: string; lastFileAt: string | null } | null` for a principal with `slicer.keys`, `undefined` otherwise), `packages/web/src/features/production/PlateDetail.tsx` (the newest version's card: thumbnail, where it came from, who linked it, its path on printers (`printerPath` of the files route, Task 3.4), downloads "Original" and "For printers" with sizes; the same downloads in the versions table)

- [ ] **Step 1: Write the failing tests:** `a profile row says when the last file came`, `the printer
  models route hides the endpoint from a principal without slicer.keys`, `creating an endpoint shows the
  address and the key once with a copy button`, `replacing asks first and shows the new key`, `a viewer sees no endpoint section`,
  `the plate page shows the version's thumbnail and both downloads`.
- [ ] Steps 2 to 4 as in Task 3.6.
- [ ] **Step 5: Commit** `feat(web): slicer endpoints and version files`

## Phase 4: Files on printers

### Task 4.1: The path on a printer

**Files:**
- Create: `packages/core/src/printing/transliterate.ts`, `packages/core/src/printing/transliterate.test.ts`, `packages/core/src/printing/printer-path.test.ts`
- Modify: `packages/core/src/printing/printer-path.ts` (stubs of Task 1.1)

**Interfaces:**
- Produces:
  ```ts
  export interface PathTokens { plate: string; version: number; profile: string; customer: string; product: string; material: string; date: string }
  export function pathTokens(input: {
    plateName: string; versionNumber: number; versionCreatedAt: Date; timeZone: string; profileName: string;
    slotMaterials: string[];
    /** Products whose BOM has a part the plate yields, with their customer's name. */
    products: Array<{ name: string; customerName: string | null; partIds: string[] }>;
    yieldedPartIds: string[]; sharedFolderName: string;
  }): PathTokens;
  export function cleanToken(value: string): string;                                   // R6
  export function transliterate(text: string): string;                                  // R6
  export function printerPath(template: string, prefix: string, tokens: PathTokens, utf8: boolean): string;  // without ".gcode"
  export function templateHasVersion(template: string): boolean;
  export function checkPathTemplate(template: string): boolean;
  export function checkPathPrefix(prefix: string): boolean;
  ```

- [ ] **Step 1: Write the failing tests** (spec 14):

```ts
test('the default template', () => {
  expect(printerPath('{customer}/{plate} v{version}', '', wand, true)).toBe('Cat Café/Wand handles x4 v3');
});
test('every token', ...);                              // profile, product, material "PLA+TPU", date in the farm's zone
test('a plate shared by two customers goes to the shared folder', ...);
test('a value with / and leading dots never makes a folder', ...);    // "../Cat/Café" → "Cat-Café"
test('the prefix with and without a trailing slash', ...);            // "farm" and "farm/" give "farm/Cat Café/…"
test('Ukrainian names are transliterated by the 2010 table', () => {
  expect(transliterate('Котяча вудка')).toBe('Kotiacha vudka');
  expect(transliterate('Їжак Юрко зграя')).toBe('Yizhak Yurko zghraia');
});
test('diacritics are dropped and other scripts become _', ...);       // "Café" → "Cafe", "猫" → "_"
test('UTF-8 off transliterates the template text and the prefix too', ...);
test('one version gets two paths on two printers', ...);              // utf8 on and off
```

- [ ] **Step 2: Run** `pnpm exec vitest run packages/core/src/printing/printer-path.test.ts packages/core/src/printing/transliterate.test.ts`; expected FAIL.
- [ ] **Step 3: Implement.** Tokens are cleaned first, then substituted, then (UTF-8 off) the whole
  path is transliterated; the prefix gets a `/` when it lacks one at the end.
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat(core): the path of a version's file on a printer`

### Task 4.2: Files in the simulator

**Files:**
- Create: `packages/moonraker-sim/src/files.ts`, `packages/moonraker-sim/src/files.test.ts`
- Modify: `packages/moonraker-sim/src/sim.ts` (`POST /server/files/upload`, `server.files.get_directory` from `SimFiles`, `server.files.list`)

**Interfaces:**
- Produces: `class SimFiles` behind `MoonrakerSim.files`: `put(path, bytes, modifiedS?)` (a file a person put there), `get(path): Uint8Array | null`, `list(dir)`, `inUse: string | null` (the printing file), `failChecksumOnce()`, `uploads: Array<{ path; sizeBytes; checksum: string | null }>`.
- The upload handler streams the multipart body, honours `root=gcodes`, `path` and the filename, answers 403 `File is loaded, upload not permitted` for the file in use, 422 when `checksum` does not match the SHA-256 of the bytes (or when `failChecksumOnce` is armed), 201 `{ item: { path, root: 'gcodes' }, action: 'create_file' }` otherwise. `get_directory` with `extended: true` answers `files: [{ filename, size, modified }]` and `dirs`.

- [ ] **Step 1: Write the failing tests:** `an upload lands with its size and time`, `a wrong checksum
  answers 422 and stores nothing`, `the printing file answers 403`, `a directory lists files and
  folders`, `a name with spaces, # and % keeps its bytes as sent`.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/moonraker-sim`; expected FAIL.
- [ ] **Step 3: Implement** with `busboy` or the multipart parser the api package already uses (check
  `packages/api/src/files.ts`), streaming to memory per file (the simulator holds test files only).
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat(moonraker-sim): uploads and directory listings`

### Task 4.3: The adapter reads directories and uploads, through the guard

**Files:**
- Create: `packages/core/src/printing/placement.ts` (types only in this task: `CheckedUploadPath`, `GcodeEntry`), `packages/core/src/printing/errors.ts`
- Modify: `packages/core/src/adapter.ts` (`PrinterAdapter.gcodeDirectory?`, `uploadGcode?`), `packages/adapter-moonraker/src/adapter.ts`, `packages/adapter-moonraker/src/write-guard.ts`, `packages/adapter-moonraker/src/write-guard.test.ts`, `packages/adapter-moonraker/src/adapter.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type CheckedUploadPath = string & { readonly checked: unique symbol };
  export interface GcodeEntry { path: string; sizeBytes: number; modifiedAt: Date }
  export class PrinterUploadError extends Error { constructor(readonly code: 'in_use' | 'checksum' | 'unavailable', message: string) }
  // PrinterAdapter
  gcodeDirectory?(dir: string): Promise<GcodeEntry[]>;   // files directly in gcodes/<dir>; [] when the folder is missing
  uploadGcode?(input: { path: CheckedUploadPath; open: () => Readable; sizeBytes: number; sha256: string }): Promise<GcodeEntry>;
  // WriteGuard
  upload(path: string, root: string, checked: CheckedUploadPath): void;   // UPLOAD_PREFIX is gone
  ```
- The guard's `upload` refuses a root other than `gcodes`, `..` and `.` segments, empty segments, a
  backslash, and a `path` that is not the same string as `checked` (11.1, item 5).

- [ ] **Step 1: Write the failing tests** (the two of M3 Task 6.3 that name M2b 3.2 come in Task 5.5 with
  the print start): `an upload outside gcodes is refused`, `an upload to a path nobody checked is
  refused`, `an upload with .. or an empty segment is refused`, `a directory read lists files with size
  and time`, `an upload streams to the simulator and returns the entry it then lists`, `a 403 from the
  printer is in_use`, `a 422 is checksum`, `the upload body is never buffered whole` (a 64 MiB file
  with the heap checked as in Task 3.3), `a path with # and % uploads to that exact name`.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/adapter-moonraker`; expected FAIL.
- [ ] **Step 3: Implement.** The multipart body is built by hand around the file stream (fields
  `root`, `path`, `checksum`, then `file` with the base name), with `Content-Length` computed from the
  parts, sent with `fetch` and `duplex: 'half'` and the API key header. After 201 the adapter lists
  the folder and returns the uploaded entry. `READ_ONLY_HTTP_PATHS` keeps its meaning for GET; the
  upload is the one POST, guarded.
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat(adapter-moonraker): read gcode folders and upload checked paths`

### Task 4.4: Recorded printer files and placement

**Files:**
- Create: `packages/db/src/migrations/0058-printer-files.ts`, `packages/db/src/printer-files.ts`, `packages/db/src/printer-files.test.ts`, `packages/core/src/printing/placement.test.ts`, `packages/api/src/printer-files.ts`, `packages/api/src/printer-files.test.ts`, `packages/api/src/routes/printer-path.ts`, test
- Modify: `packages/core/src/printing/placement.ts`, `docs/schema.md`

Table `printer_files(printer_id uuid references printers on delete cascade, path text, version_id uuid null references plate_versions on delete set null, sha256 text, size_bytes bigint, modified_at timestamptz, uploaded_at timestamptz, origin text not null default 'uploaded' check in ('uploaded','adopted'), primary key (printer_id, path))`. `origin` is `adopted` for a file the manager took over from the printer (Task 4.6).

**Interfaces:**
- Produces in db: `PrinterFileRepository` with `forPrinter(printerId): Promise<PrinterFileRecord[]>`, `record(printerId, record: PrinterFileRecord, uploadedAt: Date)` (replaces the row at that path) and `paths(printerId): Promise<Set<string>>` (the `recordedPaths` of the guard).
- Produces in core:
  ```ts
  export interface PrinterFileRecord { path: string; versionId: string | null; plateId: string | null; sha256: string; sizeBytes: number; modifiedAt: Date }
  export type Placement = { kind: 'present'; path: string } | { kind: 'upload'; path: CheckedUploadPath; replaces: string | null };
  export function placeFile(input: {
    wanted: string;                 // printerPath(...) + '.gcode'
    version: { id: string; plateId: string; number: number; sha256: string };
    templateHasVersion: boolean;
    listing: GcodeEntry[];          // the target folder
    records: PrinterFileRecord[];   // every record on this printer
    busyPath: string | null;        // the file printing or paused
  }): Placement;
  export function sameEntry(record: PrinterFileRecord, entry: GcodeEntry | undefined): boolean;  // size equal, time equal to the second
  ```
- Produces in api:
  ```ts
  export class PrinterFileService {
    constructor(deps: { farm: FarmRuntime; adapters: (printerId: string) => PrinterAdapter | null; records: PrinterFileRepository; plates: PlateRepository; files: FileStore; plateFiles: PlateFileRepository; settings: SettingsService; clock: Clock; writesAllowed: (printerId: string) => boolean });
    /** Puts the version's marked file on the printer (3.2) and returns the recorded path. */
    ensure(printerId: string, versionId: string, signal: AbortSignal): Promise<{ path: string; uploaded: boolean }>;
    previewPath(printerId: string, versionId: string): Promise<string>;
  }
  ```
- `GET /api/printers/:id/printer-path?versionId=` (sign-in) and `POST /api/printer-path/preview` with a template and prefix (for the settings screen; `settings.manage`) → `{ path }`.

`ensure` keeps a farm-wide semaphore of `printerUploadConcurrency`, retries once on `checksum`, writes
the record (replacing the row at that path), and never runs for a printer `writesAllowed` refuses.
Rule 2 checks the version's records first (R7); it lists the record's folder to confirm size and time.

- [ ] **Step 1: Write the failing tests:**
  - core: `nothing at the path uploads there`, `this version recorded with the same size and time is
    present`, `this version at an old path after a template change is present there`, `an own older
    version of the same plate not printing is overwritten`, `an own file that is printing gets " v3"
    beside it`, `a person's file at the path gets " v3", then "-1a2b3c4d"`, `an own file whose time
    changed counts as a person's`, `another plate's file at the transliterated path is not
    overwritten`.
  - api, on the simulator (spec 14): `a person's file at the path`, `the manager's own older file`,
    `the printing file`, `two uploads at once with concurrency 1 run one after the other`, `a checksum
    failure is tried again once`, `a printer outside PB_PRINT_WRITE_HOSTS gets nothing`, `memory stays
    flat while a 400 MiB file goes to a printer`.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/core/src/printing/placement.test.ts packages/db/src/printer-files.test.ts packages/api/src/printer-files.test.ts`; expected FAIL.
- [ ] **Step 3: Implement**; `pnpm docs:schema`, `pnpm api:generate`.
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat(api): put a version's file on a printer without overwriting others`

### Task 4.5: Import a sliced file from a printer

**Files:**
- Modify: `packages/core/src/adapter.ts` (`PrinterAdapter.gcodeFolder?`, `downloadGcode?`), `packages/adapter-moonraker/src/adapter.ts` (`READ_ONLY_HTTP_PATHS` gains `/server/files/gcodes/`), `packages/moonraker-sim/src/files.ts` and `sim.ts` (serve `GET /server/files/gcodes/<path>` and `server.files.get_directory` with extended metadata and thumbnails), `packages/api/src/uploads.ts` (source `printer`), `packages/db/src/plate-uploads.ts` (reads `source_printer_id` and `source_path`, created by Task 3.1)
- Create: `packages/api/src/routes/printer-gcode-files.ts`, `packages/api/src/routes/printer-gcode-files.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // PrinterAdapter
  gcodeFolder?(dir: string): Promise<{ folders: string[]; files: Array<GcodeEntry & { estimatedTimeS: number | null; slicer: string | null; nozzleMm: number | null; bedTempC: number | null; thumbnailPath: string | null }> }>;   // server.files.get_directory of gcodes/<dir> with extended metadata; one folder, never the whole tree; '' is the root
  downloadGcode?(path: string): Promise<Readable>;    // GET, streamed; rejects with PrinterFileError('unavailable') on 404; also serves a thumbnail's path under gcodes
  ```
- `GET /api/printers/:id/gcode-files?dir=` (sign-in) → `{ dir: string; folders: Array<{ name: string; managed: boolean }>; files: Array<…metadata, recorded: { versionId; plateName; versionNumber } | null, thumbnailUrl: string | null> }` for one folder (`dir` empty is the `gcodes` root). A folder is `managed` when it is the printer's resolved `printerPathPrefix` or lies inside it (screens README 5b).
- `GET /api/printers/:id/gcode-files/thumbnail?path=` (sign-in) streams the file's thumbnail through `downloadGcode`; 404 when there is none.
- `POST /api/printers/:id/gcode-files/import` (`files.upload`) body `{ paths: string[] }` → `{ results: Array<{ path; result: ReceiveResult } | { path; error: string }> }`, one upload per file, received with `source: 'printer'`, the printer's profile in place of an endpoint's (R16) and `{ printerId, path }` kept on the upload.

- [ ] **Step 1: Write the failing tests:** `the files on Luna are listed with time and slicer`, `a
  folder is read on its own and lists its subfolders`, `the prefix folder farm is managed and Cat Café is
  not`, `a file's thumbnail is served and one without answers 404`,
  `importing two files makes two waiting uploads`, `a file sliced for Kitten Mini 0.6 on Luna waits
  with "taken from Luna"`, `a viewer cannot import`, `a download streams without holding the file`,
  `nothing but GET reaches the printer during an import` (the simulator's `received` and
  `httpRequests` show no write), `a file the printer no longer has answers not_found for that path
  only`.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/api/src/routes/printer-gcode-files.test.ts packages/adapter-moonraker packages/moonraker-sim`; expected FAIL.
- [ ] **Step 3: Implement**; `pnpm api:generate`.
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat(api): import sliced files from a printer`

### Task 4.6: Adopted files, moving and copying them

**Files:**
- Modify: `packages/api/src/uploads.ts` (confirming an upload from a printer adopts the file, R16), `packages/db/src/printer-files.ts` (`origin`), `packages/core/src/printing/placement.ts` (an adopted record of the version counts as present; an uploaded one wins over an adopted one), `packages/core/src/adapter.ts` (`moveGcode?`), `packages/adapter-moonraker/src/adapter.ts`, `packages/adapter-moonraker/src/write-guard.ts` (`server.files.move` only from a recorded path to a `CheckedUploadPath` under `gcodes`), `packages/moonraker-sim/src/files.ts` (move; refused for the file in use), `packages/api/src/printer-files.ts`, `packages/api/src/routes/printer-gcode-files.ts`, tests

**Interfaces:**
- Produces:
  ```ts
  moveGcode?(from: string, to: CheckedUploadPath, recordedPaths: ReadonlySet<string>): Promise<GcodeEntry>;   // server.files.move
  // PrinterFileService
  misplaced(printerId: string): Promise<Array<{ path: string; versionId: string; wanted: string }>>;   // adopted files whose path differs from the template's
  move(printerId: string, path: string): Promise<{ path: string }>;
  copy(printerId: string, path: string, signal: AbortSignal): Promise<{ path: string }>;
  ```
- `GET /api/printers/:id/gcode-files` gains `adopted` and `wanted` (the template's path) per file;
  `POST /api/printers/:id/gcode-files/move` and `…/copy` body `{ path }` (`files.confirm`); 409
  `file_printing` for the file the printer prints now.

- [ ] **Step 1: Write the failing tests:** `confirming a file imported from Luna records it as adopted
  on Luna`, `a start on Luna uses the adopted file without an upload`, `a start on Mittens uploads the
  marked file at the template's path`, `an adopted file at another path is listed as misplaced with
  the path the manager would use`, `Move renames it on the printer and the record follows`, `Move to a
  path a person's file holds gets " v1"`, `Copy there uploads the marked file and keeps the adopted
  one`, `with both, a start uses the copy`, `moving the printing file answers file_printing`, `the guard
  refuses a move of a path the manager never recorded`.
- [ ] **Step 2: Run** the tests; expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat(api): adopt a printer's files, move them or copy them`

### Task 4.7: A printer's files on screen

**Frames:** `printer-files`, `printer-files-folder`, `printer-files-cards`, `file-preview`,
`printer-files-move`, `plates-import`; screens README decisions 5b and 11.

**Files:**
- Create: `packages/web/src/features/files/PrinterFileBrowser.tsx` (the one file browser of a printer), `ThumbnailZoom.tsx`, `ImportFromPrinter.tsx`, `PrinterFileBrowser.test.tsx`
- Modify: `packages/web/src/features/printer/printerTabs.ts` (`PrinterTab` gains `'files'`, `?tab=files`), `packages/web/src/features/printer/PrinterDetail.tsx` (a tab "Files" between Overview and System), `packages/web/src/features/production/PlatesView.tsx` ("Import from a printer"), i18n catalogs

**Interfaces:**
- Produces:
  ```ts
  export interface PrinterFileBrowserProps {
    printerId: string;
    mode: 'manage' | 'import' | 'pick';   // the Files tab | the import dialog | the plate picker (Task 5.10)
    onChoosePlate?: (plateId: string) => void;                 // pick: a recorded file chooses its plate
    onPrintOnce?: (file: { path: string; sizeBytes: number; modifiedAt: string }) => void;   // manage and pick (Task 5.10)
    onLinked?: (versionId: string) => void;                    // after "Link to a plate…" made a version
  }
  export function PrinterFileBrowser(props: PrinterFileBrowserProps): JSX.Element;
  ```
- The view, "list" or "cards", is kept in `localStorage` under `pb.printerFiles.view` (one choice for every
  browser on that device).

What it does: one folder at a time from `GET /api/printers/:id/gcode-files?dir=`, a breadcrumb from
`gcodes` whose every level is a link, an "Up a folder" row inside a folder, the manager's folder (a
`managed` folder) with its own icon and the mark "the manager's folder", a switch List | Cards, and on
every thumbnail a zoom button (Carbon `ZoomIn`, 44 px hit area) that opens `ThumbnailZoom`, a modal with
the large picture that Escape closes. A recorded file shows its plate and version; an unlinked file offers
"Link to a plate…" (imports that one file, then opens `LinkFileDialog` of Task 3.6) and "Print once"
(Task 5.10). In `manage` mode files can be ticked for "Import N files", which opens "Link the file" for
each in turn; an adopted file away from the template's path shows "not where the manager would put it:
farm/Cat Café/Wand handles x4 v1.gcode" with "Move" (asks first: the old name stops working for prints
started from the printer's screen) and "Copy there". `import` mode is the dialog on the Plates screen:
a printer select, ticks and "Import N files", no row buttons.

- [ ] **Step 1: Write the failing tests:** `the breadcrumb leads back to gcodes`, `Up a folder leaves the
  folder`, `the manager's folder has its own icon and mark`, `Cards is remembered after a reload`, `the
  zoom opens the large picture and Escape closes it`, `ticking two files and Import opens the dialog for
  the first`, `an unlinked file offers Link to a plate and Print once`, `a recorded file in pick mode
  chooses its plate`, `a misplaced file shows the wanted path with Move and Copy there`, `Move asks
  first`, `a viewer sees no Import, Move, Link to a plate or Print once`.
- [ ] Steps 2 to 4 as in Task 3.6.
- [ ] **Step 5: Commit** `feat(web): import, move and copy a printer's files`

## Phase 5: Runs and the start by hand

### Task 5.1: Heaters and print jobs in the simulator

**Files:**
- Create: `packages/moonraker-sim/src/heaters.ts`, `packages/moonraker-sim/src/heaters.test.ts`
- Modify: `packages/moonraker-sim/src/sim.ts` (`SET_HEATER_TEMPERATURE`, `TURN_OFF_HEATERS` in `#runLine`; `printer.print.start`, `printer.print.cancel`; `server.history.list`), `tools/dev-sim/sim.ts` (Socks heats slowly, so a timeout can be seen)

**Interfaces:**
- Produces on `MoonrakerSim`: `tick(seconds: number)` moves each heater towards its target at `heatRateCPerS` (default 1.5 °C/s; bed max 110) and advances a running job; `setHeatRate(heater, cPerS)`; `finishPrint(state: 'complete' | 'cancelled' | 'error')`; `failNextPrintStart(kind: 'refuse' | 'silent')`; `printStarts: string[]`.
- `printer.print.start { filename }`: 400 "File not found" for a missing file, 400 "Printer is busy" when a job is printing or paused, otherwise `print_stats.state = 'printing'` with the filename, `virtual_sdcard.progress = 0`, the file in use, and a history entry with a job id. `silent` swallows the reply so the client times out (an unclear start).

- [ ] **Step 1: Write the failing tests:** `a bed heats towards its target as time ticks`, `a target above
  max_temp is refused as Klipper does`, `a print starts for a file that exists`, `a busy printer
  refuses a second start`, `finishPrint ends the job and frees the file`, `history lists the job with
  its filename`.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/moonraker-sim`; expected FAIL.
- [ ] **Step 3: Implement.** `tick` is driven by tests; `pnpm dev:sim` calls it every second.
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat(moonraker-sim): heater curve and print jobs`

### Task 5.2: Run tables

**Files:**
- Create: `packages/db/src/migrations/0059-print-runs.ts`, `packages/db/src/print-runs.ts`, `packages/db/src/print-runs.test.ts`
- Modify: `packages/db/src/database.ts`, `packages/db/src/index.ts`, `docs/schema.md`

Tables:
- `print_runs(id uuid pk, printer_id uuid null references printers on delete set null, printer_name text, version_id uuid null references plate_versions on delete restrict, source text check in ('manager','printer','external'), started_by uuid null references accounts on delete set null, path text null, job_id text null, state text, outcome text null, reason text null, yields jsonb, overrides jsonb not null default '{}' ({ block: { id, note } | null, overBudget: boolean }), reached_at jsonb not null default '{}' (state → time), settled_at timestamptz null, created_at)`; a partial unique index on `printer_id` where `state not in ('ended')` (one open run per printer; `unclear` counts as open).
- `print_run_allocations(run_id uuid references print_runs on delete cascade, position int, order_id uuid null, batch_id uuid null references batches on delete set null, part_id uuid references parts, count int, primary key (run_id, position))`.
- `print_run_slots(run_id, slot int, spool_id text null, filament_id text null, manual jsonb null, primary key (run_id, slot))`.
- `print_run_spool_changes(run_id, position int, slot int, at timestamptz, spool_id text null, filament_id text null, manual jsonb null)`.
- `stock_movements.run_id` gets its foreign key to `print_runs` (M2a plan R15), `on delete restrict`.

**Interfaces:**
- Produces: `PrintRunRepository` with `create(trx?, input: NewRun): Promise<PrintRun>`, `setState(id, state: RunState, at: Date, extra?: { outcome?; reason?; path?; jobId? })`, `open(printerId): Promise<PrintRun | null>`, `openRuns(): Promise<PrintRun[]>`, `get(id)`, `list(filter: { printerId?; versionId?; orderId?; batchId?; limit })`, `recordSpoolChange(id, change)`, `markSettled(id, at)`, `forBatches(batchIds)` (implements `RunningWork`, counting lines of runs `runCountsAsRunning`), and `toRunningWork(): RunningWork`.

A one-off print (spec 5.1, screens README 1a) is a run with `version_id` null, `source` `manager`, its
`path`, `yields` `{}` and no allocation lines.

- [ ] **Step 1: Write the failing tests:** `a run is stored with its allocation, slots and yields`, `a
  one-off run is stored with its path and no version, yields or allocation`,
  `a second open run on one printer is refused`, `deleting an archived printer keeps its runs with the
  name`, `a run waiting for power counts for its batch`, `a cancelled run stops counting`, `a settled
  run stops counting`, `a "handle + post base" run counts for two orders' batches`.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/db/src/print-runs.test.ts`; expected FAIL.
- [ ] **Step 3: Implement**; `pnpm docs:schema`.
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat(db): print runs with allocations and filaments`

### Task 5.3: Run states and running work

**Files:**
- Create: `packages/core/src/printing/run.ts`, `packages/core/src/printing/run.test.ts`
- Modify: `packages/api/src/app.ts` (pass `runs.toRunningWork()` where `NO_RUNNING_WORK` was; `NO_RUNNING_WORK` stays for tests)

**Interfaces:**
- Produces:
  ```ts
  export type RunState = 'waiting_for_power' | 'uploading' | 'preheating' | 'starting' | 'printing' | 'paused' | 'ended' | 'unclear';
  export type RunOutcome = 'complete' | 'cancelled' | 'error';
  export interface PrintRun { id; printerId: string | null; printerName; versionId: string | null; source: 'manager' | 'printer' | 'external'; startedBy: string | null; path: string | null; jobId: string | null; state: RunState; outcome: RunOutcome | null; reason: string | null; yields: Record<string, number>; allocation: AllocationLine[]; slots: RunSlot[]; overrides: RunOverrides; reachedAt: Partial<Record<RunState, Date>>; settledAt: Date | null; createdAt: Date }
  export interface RunSlot { slot: number; spoolId: string | null; filamentId: string | null; manual: ManualFilament | null }
  export interface RunOverrides { block: { id: string; note: string } | null; overBudget: boolean }
  /** What a printer's job says about its open run; null when it says nothing new. */
  export function followJob(run: PrintRun, job: JobSnapshot, connection: ConnectionState): { state: RunState; outcome?: RunOutcome; reason?: string } | null;
  export function runCountsAsRunning(run: Pick<PrintRun, 'state' | 'outcome' | 'settledAt'>): boolean;
  ```
- `followJob`: from `starting` or `unclear`, the run's path `printing` → `printing`; from `printing`,
  `paused` → `paused` and back; `complete`, `cancelled`, `error` with the run's path → `ended` with that
  outcome; another file printing while the run is `printing` → `ended` `error` "another print replaced
  it". `runCountsAsRunning`: not `ended`, or `ended` `complete` and not settled.

A one-off run follows its path like any other run; it has no allocation, so `forBatches` never counts
it.

- [ ] **Step 1: Write the failing tests** for each transition above, `a complete run counts until it
  is settled` and `a one-off run follows its path to complete and counts for no batch`.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/core/src/printing/run.test.ts`; expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the test and `pnpm exec vitest run packages/api/src/routes/orders.test.ts`; expected PASS.
- [ ] **Step 5: Commit** `feat(core): print run states and running work`

### Task 5.4: The run tracker and settling on clear

**Files:**
- Create: `packages/api/src/run-tracker.ts`, `packages/api/src/run-tracker.test.ts`
- Modify: `packages/api/src/app.ts`, `packages/api/src/events.ts` (`run_changed { runId, printerId }` to every signed-in principal), `docs/api/events.md`, `packages/adapter-moonraker/src/adapter.ts` (`READ_ONLY_METHODS` gains `server.history.list`; `PrinterAdapter.lastJob?(): Promise<{ jobId: string; filename: string } | null>`)

**Interfaces:**
- Produces: `class RunTracker { constructor(deps: { farm; hooks; runs: PrintRunRepository; stock: StockRepository; plates: PlateRepository; clock; adapters }); start(): void; stop(): Promise<void> }`.
- It taps `printerUpdated` (calls `followJob` for the printer's open run, writes the state, reads the
  job id once printing, R12), `plateCleared` (R13: `recordGoodParts` with the run's lines and the
  filaments of its slots per role, then `markSettled`), and the adapter's `spool` event during
  `printing` (records a change of slot 0, 4.2). At start it ends unfinished starts (R10). Every write
  raises `runChanged`.

- [ ] **Step 1: Write the failing tests** on the simulator: `a run follows its print to complete`, `a
  cancel on the printer ends the run cancelled`, `clearing the plate lands every part as good in its
  batch` (spec 4.3), `a second clear lands nothing more`, `a cancelled run lands nothing`, `clearing after a
  complete one-off run lands nothing and settles it`, `a spool
  change during the print is recorded with its time`, `a restart ends a run that was pre-heating with
  "the manager restarted"`, `the job id is read once the run prints`.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/api/src/run-tracker.test.ts`; expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat(api): follow runs on their printers and land parts on clear`

### Task 5.5: Bed heat and print start through the guard

**Files:**
- Modify: `packages/core/src/adapter.ts` (`setBedTargets?`, `heatersOff?`, `startPrint?`), `packages/core/src/printing/errors.ts` (`StartRefused`, `StartUnclear`), `packages/adapter-moonraker/src/adapter.ts`, `packages/adapter-moonraker/src/write-guard.ts` (`GuardedPrinter.recordedPaths`), tests of both, `packages/core/src/printer.ts` (`readyForCommand`, R15), `packages/core/src/printer.test.ts`

**Interfaces:**
- Produces:
  ```ts
  setBedTargets?(targets: Array<{ heater: string; targetC: number }>): Promise<void>;   // one SET_HEATER_TEMPERATURE per bed, through gcode()
  heatersOff?(): Promise<void>;                                                          // TURN_OFF_HEATERS
  startPrint?(path: string, recordedPaths: ReadonlySet<string>): Promise<void>;          // printer.print.start; StartRefused on an RPC error, StartUnclear on a timeout or a lost socket
  export function readyForCommand(view: PrinterView, ourBedTargets: ReadonlyMap<string, number> | null): boolean;
  ```
- The guard's `rpc('printer.print.start', { filename }, printer)` passes only a `filename` in
  `printer.recordedPaths` and nothing else.

- [ ] **Step 1: Write the failing tests:** `a start for a path the manager did not record on the printer
  is refused` (M3 Task 6.3), `printer.print.start with extra parameters is refused`, `a bed target is
  clamped by the caller and refused above max_temp by the guard`, `a refused start rejects with
  StartRefused`, `no answer rejects with StartUnclear`, `readyForCommand accepts a printer heating to
  the farm's own targets and refuses one heating to another target`.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/adapter-moonraker packages/core/src/printer.test.ts`; expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat(adapter-moonraker): heat beds and start prints from recorded paths`

### Task 5.6: The dispatcher and the farm's power budget

**Files:**
- Create: `packages/api/src/dispatcher.ts`, `packages/api/src/dispatcher.test.ts`, `packages/api/src/power.ts`, `packages/api/src/power.test.ts`
- Modify: `packages/core/src/scheduler/model.ts` (`Dispatcher` gains `openRun`, `endRun`), `packages/core/src/adapter.ts` and `packages/adapter-moonraker/src/adapter.ts` (`uploadGcode` input gains `onProgress?: (sentBytes: number) => void`, called as the body streams), `packages/api/src/printer-files.ts` (`ensure` gains `onProgress?: (sentBytes: number, totalBytes: number) => void`), `packages/api/src/events.ts` and `docs/api/events.md` (`run_changed` gains `upload?: { sentBytes: number; totalBytes: number }`), `packages/api/src/config.ts` (`printWriteHosts: string[] | null`, R1), `CONTRIBUTING.md` (what `PB_PRINT_WRITE_HOSTS` does), `AGENTS.md` and `docs/contributing/agent-contributors.md` (an agent's own server sets it to `127.0.0.1`), `packages/api/src/main.ts`, `packages/api/src/app.ts`

**Interfaces:**
- Produces in `model.ts`:
  ```ts
  export type RunAllocation =
    | { kind: 'batches'; lines: AllocationLine[] }                                   // a start by hand: the lines the person confirmed
    | { kind: 'orders'; allocation: Allocation; leadOrderId: string };               // the scheduler (built in Task 8.2)
  export interface RunOpening { allocation: RunAllocation; slots: RunSlot[]; startedBy: string | null; overrides: RunOverrides }
  // Dispatcher gains
  openRun(printerId: string, plate: SchedulerPlate, opening: RunOpening): Promise<{ runId: string; allocation: AllocationLine[] } | null>;
  endRun(printerId: string, outcome: 'cancelled' | 'error', reason: string): Promise<void>;
  ```
  The other methods keep the M3 signatures and act on the printer's open run; `uploadPlate` calls
  `PrinterFileService.ensure` and moves the run to `uploading` while it transfers, raising `run_changed`
  with `upload` at most once a second and once at the end (D6, screens README 8); the last report is kept
  in memory for `GET /api/print-runs/:id` (Task 5.9); `preheat` clamps
  to each bed's `max_temp` and moves the run to `preheating`; `startPrint` moves it to `starting` and
  then `printing`, or `unclear`.
- Produces in `power.ts`: `createFarmPower(deps: { farm; sources: PowerSourceRepository; hooks; clock; settings }): PowerBudget` with sources reloaded on `powerChanged`, printers from `farm.views()` (`power` and `preheatMin` × 60), `observeSnapshot` wired into `FarmDeps`, and `onFreed` raising `powerFreed`.

- [ ] **Step 1: Write the failing tests:** `uploadPlate puts the marked file on the printer and records
  it`, `an upload reports the bytes sent at most once a second, then the total`, `preheat sets every bed to the version's temperature, clamped`, `waitForBed resolves within 2 °C
  and rejects on abort`, `startPrint resolves once the simulator prints the recorded path`,
  `heatersOff does nothing while a job prints`, `a version
  named Laser mouse #2 "ears" 50% starts exactly the recorded path`, `openRun is refused while another run is open`, `a
  printer outside PB_PRINT_WRITE_HOSTS refuses every write with print_writes_off`, `a bed heating by
  hand holds the source's units` (power), `a claim is released and powerFreed raised`.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/api/src/dispatcher.test.ts packages/api/src/power.test.ts`; expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat(api): the dispatcher and the farm's power budget`

### Task 5.7: The start sequence

**Files:**
- Create: `packages/api/src/print-start.ts`, `packages/api/src/print-start.e2e.test.ts`

**Interfaces:**
- Consumes: `Dispatcher` (Task 5.6), `PowerBudget`, `PrintBlocks.schedule`, `FarmHooks.beforeStart`, `readyForCommand`.
- Produces:
  ```ts
  export type StartTarget =
    | { kind: 'version'; versionId: string; lines: AllocationLine[] }
    | { kind: 'file'; path: string; sizeBytes: number; modifiedAt: Date; bedTempC: number | null };   // a one-off print (spec 5.1)
  export interface StartRequest {
    printerId: string; target: StartTarget; slots: RunSlot[];
    by: string; overrideBlock: boolean; power: 'wait' | 'over_budget';
  }
  export class PrinterStarts {
    withLock<T>(printerId: string, work: () => Promise<T>): Promise<T>;           // R9
    /** Creates the run and runs 5.7 in the background; resolves with the run id once it exists. */
    start(request: StartRequest): Promise<string>;
    cancel(runId: string, by: string): Promise<void>;                              // before `starting` only
    resolveUnclear(runId: string, printing: boolean, by: string): Promise<void>;   // R11
  }
  ```
- A `file` target creates its run through `PrintRunRepository.create` (no version, no allocation, `yields`
  `{}`), skips `uploadPlate`, and before `startPrint` lists the file's folder with `gcodeDirectory`: the
  file must still have the size and time the person saw, else the run ends `error` with `file_changed`.
  `startPrint` then gets the recorded paths plus that one path. A `bedTempC` of null skips the farm's
  pre-heat and `waitForBed`; the file heats the bed itself.
- The sequence: `openRun`; `uploadPlate`; claim power (`tryClaim`, or wait in `waiting_for_power` on
  `powerFreed` when `power` is `wait`; over budget records `overrides.overBudget` and a printer log
  line); `preheat`; `waitForBed` with a timeout of 3 × `preheatMin` (on timeout `heatersOff`, release,
  `endRun('error', 'the bed did not reach 60 °C in 30 min')`, latch `preheat_timeout`,
  `print_start_failed`); `beforeStart`, `readyForCommand`, block check, the file still recorded;
  `startPrint`; release the claim once printing. `StartRefused` → `heatersOff`, release, `endRun`
  error, `print_start_failed`, no latch. `StartUnclear` → run `unclear`, the printer held,
  `print_start_failed`. `print_start_failed` goes to the person who started the run, else to whoever
  gets "print failed" (section 9). A cancel before `starting` aborts the signal, `cancelPreheat` when the bed's
  targets are the farm's, and `endRun('cancelled')`.

- [ ] **Step 1: Write the failing tests** on the simulator with a `FakeClock` (spec 14): `a start uploads,
  heats, waits and prints`, `a full power source makes the run wait and it starts on the next
  power_freed`, `start now over the budget heats at once and is recorded on the run and in the printer
  log`, `a bed that never reaches its temperature times out after 3 × preheatMin, switches off,
  releases and latches the printer`, `a refused start switches off and does not latch`, `an unclear
  start holds the printer and resolves itself when the printer reports the path`, `a cancel during
  pre-heat never sends the print and switches off the farm's targets`, `a cancel while waiting for
  power releases nothing it did not hold`, `two starts on one printer at once: one run, the other
  start_in_progress`, `the printer going offline during pre-heat ends the run error and releases the
  claim`, `a block starting during the wait stops the start unless it was overridden`, `a one-off file on
  Luna starts without an upload and its run has no version`, `a one-off file that changed since it was
  listed ends file_changed and sends no start`, `a one-off file without a bed temperature skips the
  farm's pre-heat`.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/api/src/print-start.e2e.test.ts`; expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat(api): the start sequence for a print`

### Task 5.8: Start options

**Files:**
- Create: `packages/core/src/printing/start-options.ts`, `packages/core/src/printing/start-options.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type StartRefusal =
    | 'other_profile' | 'bed_too_small' | 'too_many_tools' | 'several_tools'      // several_tools: Part 1 only, gone in Task 6.4
    | 'no_file' | 'waiting_upload' | 'copy_mode'
    | 'offline' | 'printing' | 'paused' | 'heating' | 'out_of_service' | 'start_in_progress' | 'print_writes_off';
  export type StartHurdle = 'needs_check' | 'not_cleared';                         // the check window of 5.4
  export function startRefusals(input: { view: PrinterView; profile: { id: string; extruders: number; bed: BedGeometry } | null; version: { plateProfileId: string; hasFile: boolean; slots: Array<{ feed: SlotFeed }>; objects: Array<{ outline: BedPoint[] | null }>; idexMode: 'copy' | 'mirror' | null }; openRun: boolean; writesAllowed: boolean }): StartRefusal[];
  export function startHurdles(view: PrinterView): StartHurdle[];
  export function bedFits(outlines: BedPoint[][], bed: BedGeometry): boolean;   // inside the polygon, outside `exclude`
  export function proposeAllocation(book: OrderBook, running: Map<string, Record<string, number>>, plate: { yields; filaments }, firstOrderId: string | null): AllocationLine[];   // allocateRun with the order put first when given
  export type SpoolWarning =
    | { kind: 'not_linked'; slot: number; filamentId: string; profileId: string }
    | { kind: 'colour_refused'; slot: number; orderId: string; batchId: string; partId: string; roleId: string }
    | { kind: 'may_run_short'; slot: number; remainingG: number; neededG: number };
  export function spoolWarnings(input: { slots: VersionSlot[]; spool: { filamentId: string | null; remainingG: number | null } | null; profiles: FilamentProfile[]; lines: AllocationLine[]; book: OrderBook; roles: RoleSlot[] }): SpoolWarning[];
  /** A one-off print of a file on the printer (spec 5.1): only the printer's refusals apply. */
  export function fileStartRefusals(input: { view: PrinterView; openRun: boolean; writesAllowed: boolean }): StartRefusal[];
  /** What the dialog says about a file the manager did not read: the nozzle the printer reports against the profile's. */
  export function fileProfileNote(fileNozzleMm: number | null, profileNozzleMm: number | null): { fileNozzleMm: number | null; profileNozzleMm: number | null; matches: boolean | null };
  ```
- `BedGeometry` (`packages/core/src/bed.ts`) is the profile's bed, or its model's when the profile has
  none; objects without an outline do not count against the bed.

- [ ] **Step 1: Write the failing tests:** one per refusal of 5.3 (`a file sliced for Kitten Mini 0.6 is
  refused on Luna`, `objects past the bed edge are refused`, `a two-tool file is refused on a one-tool
  profile`, `a two-tool file is refused on Twins in Part 1 with several_tools`, `a waiting upload is
  refused`, `copy mode is refused`, `a printing printer is refused`), `a printer that needs a check
  shows the check window, not a refusal`, `the allocation of a handle and a scratching post base gives
  two lines in two orders`, `started from an order, that order comes first`, `a spool whose filament is
  not linked warns`, `pink ears refused by batch 2 of Cat Café warn`, `30 g left for 45 g warns`, `a
  one-off file on a printing printer is refused`, `a 0.4 mm file on a 0.4 mm profile matches and an
  unknown nozzle gives matches null`.
- [ ] **Step 2: Run** `pnpm exec vitest run packages/core/src/printing/start-options.test.ts`; expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat(core): what a start by hand may print and what it warns about`

### Task 5.9: Start and run routes

**Files:**
- Create: `packages/api/src/routes/print-start.ts`, `packages/api/src/routes/print-start.test.ts`, `packages/api/src/routes/print-runs.ts`, `packages/api/src/routes/print-runs.test.ts`
- Modify: `packages/api/src/app.ts`, `packages/api/src/errors.ts`, `docs/api/permissions.md`, the generated SDK, `packages/api/src/routes/archive.ts` (a printer with a run that has not reached `ended` or `unclear` cannot be archived: 409 `printer_has_run`, printer archive design)

**Interfaces:**
- `GET /api/printers/:id/plates` (sign-in) → `{ printable: PlateChoice[]; hurdles: StartHurdle[] }`; a `PlateChoice` has the plate, its newest version, thumbnail URL, print time, grams and whether the printer holds its file. Plates the printer cannot print are not listed (screens README 5).
- `GET /api/printers/:id/start-preview?versionId=&orderId=` or `?path=` (sign-in) → `{ allocation: AllocationLine[]; spool; warnings: SpoolWarning[]; block: { id; note; endsAt } | null; power: { free: boolean; source: string } | null; hurdles; refusals }`; with `path` the allocation is empty, the refusals are `fileStartRefusals` and the answer adds `file: { sizeBytes; modifiedAt; bedTempC; note: ReturnType<typeof fileProfileNote> }`.
- `POST /api/printers/:id/print` (`prints.start`; `prints.override` when `overrideBlock` or `power: 'over_budget'`) body `{ versionId, allocation, spool: { save: boolean } | null, overrideBlock, power }` or, for a one-off print, `{ path, sizeBytes, modifiedAt, spool, overrideBlock, power }` → 202 `{ runId }`; 409 with the refusal code; 403 `override_needed`; 404 `not_found` for a path the printer does not list. `spool.save` saves the compatibility and needs `filaments.map`.
- `POST /api/print-runs/:id/cancel` (`prints.start`), `POST /api/print-runs/:id/resolve` body `{ printing: boolean }` (`prints.start`).
- `GET /api/print-runs?printerId=&open=&limit=` and `GET /api/print-runs/:id` (sign-in); a run in `uploading` carries the last `upload` report of Task 5.6.

- [ ] **Step 1: Write the failing tests:** `the plates of Luna list only the printable ones`, `a one-off
  start answers 202 with a run that has no version`, `a one-off start of a path Luna does not list
  answers 404`, `a start answers 202 with the run`, `an operator cannot override a block`,
  `start now over the budget needs prints.override`, `"save this compatibility" needs filaments.map`,
  `a start on a printer that needs a check answers 409 needs_check`, `cancel after starting answers
  409 too_late`, `open runs list the run waiting for power`, `a printer with a run waiting for power cannot be
  archived`.
- [ ] **Step 2: Run** the two test files; expected FAIL.
- [ ] **Step 3: Implement**; `pnpm api:generate`.
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat(api): routes to start a print by hand and read runs`

### Task 5.10: Print from a printer's page

**Frames:** `print-picker`, `print-picker-files`, `print-picker-cards`, `print-off`, `start-dialog`,
`start-alloc`, `start-warnings`, `start-block`, `start-block-operator`, `start-power`, `check-window`,
`check-window-half`, `print-once`; screens README decisions 1a, 5, 6 and 7 (D1 holds).

**Files:**
- Create: `packages/web/src/features/printing/PlatePicker.tsx`, `StartDialog.tsx`, `AllocationLines.tsx`, `SpoolWarnings.tsx`, `StartOverrides.tsx`, `CheckWindow.tsx`, `queries.ts`, `Printing.test.tsx`
- Modify: `packages/web/src/features/printer/PrinterDetail.tsx` ("Print" for people with `prints.start`, beside the mode switch), `packages/web/src/features/spools/SpoolPicker.tsx` (opened from the dialog for the slot), i18n catalogs

**Interfaces:**
- Consumes: `PrinterFileBrowser` in `pick` mode (Task 4.7), `LinkFileDialog` (Task 3.6).

What it does: "Print" opens the plate picker: a search over plates and files, the plates the printer can
print (no section for the others), and a button "Files on Luna" that opens `PrinterFileBrowser` in
`pick` mode. A recorded file chooses its plate; "Link to a plate…" links the file and goes on to the
start dialog; "Print once" opens the start dialog for the file, without "Where the parts go", with the
note "A one-off print: no plate and no parts" and the nozzle the printer reports against the profile's.
The same dialog opens from "Print once" in the Files tab. Picking a plate opens the start dialog with the camera, the allocation lines (another open batch or
"no order" per part), the spool with its warnings (5.5, with "save this compatibility" and "this time
only"), a block warning with "start anyway" for `prints.override`, and for a full power source "start
when power is free" or "start now". A printer that needs a check or whose plate is not cleared opens
the check window first: camera, what the manager knows ("print finished at 14:20", "needs check:
Klipper error"), "Checked" and "Cleared" (`printers.operate`); the dialog goes on once both are done.

- [ ] **Step 1: Write the failing tests:** `Print lists only printable plates`, `Files on Luna opens the
  printer's files`, `Print once opens the dialog without Where the parts go and sends the path`, `Link
  to a plate goes on to the start dialog for the new version`, `the dialog proposes
  "1 handle: batch 2 of Cat wands" and "1 base: batch 1 of Scratching posts"`, `choosing "no order"
  sends a free line`, `a short spool shows "about 30 g left, the plate needs 45 g"`, `a needs-check
  printer opens the check window and goes on after Checked and Cleared`, `an operator sees no "start
  anyway" for a block`, `start when power is free sends power wait`.
- [ ] Steps 2 to 4 as in Task 3.6.
- [ ] **Step 5: Commit** `feat(web): start a print from a printer's page`

### Task 5.11: A run on the printer's page, tile and table

**Frames:** `run-upload`, `run-power`, `run-heat`, `run-starting`, `run-unclear`, `run-failed`,
`run-history`, `farm-tiles`, `farm-table`; screens README decisions 8, 9 and 10 (D4 holds, D6 changed).

**Files:**
- Create: `packages/web/src/features/printing/RunStatus.tsx`, `RunHistory.tsx`, `useOpenRuns.ts`, `uploadRate.ts` (`uploadRate(reports: Array<{ sentBytes: number; at: number }>, totalBytes: number): { bytesPerS: number; leftS: number } | null`, from the reports of the last 5 s; null with fewer than two), tests
- Modify: `packages/web/src/features/printer/PrinterDetail.tsx`, `packages/web/src/features/farm/PrinterTile.tsx`, `packages/web/src/features/farm/PrinterTables.tsx` (the State and Progress columns show the step as the tile does), `packages/web/src/features/farm/status.ts`

What it does: an open run shows a card at the top of the Overview with the plate, where the parts go,
who started it, and four steps ("Send the file", "Power", "Heat the bed", "Start") with a short line
under each: uploading with a progress bar, the bytes sent of the total, the speed and the time left
("5.0 / 12.4 MB", "1.1 MB/s, about 7 s left"), waiting for power, pre-heating with the bed temperature
against the target, starting, unclear, and "Cancel the start" before `starting`; an unclear run shows "We do not know whether Luna started" with "It is
printing" and "It did not start"; a failed start shows its reason. The printer page lists its last
runs (plate, version, when, who, outcome with its reason, allocation); a one-off print shows its file
name and "no plate". The tile and the table show the step in a few words ("Heating the bed 48/60 °C",
"Waiting for power", "Sending the file 40%", "Start unclear"); the kiosk does not change.

- [ ] **Step 1: Write the failing tests:** `uploadRate gives 1.1 MB/s and about 7 s from two reports`,
  `uploading shows 5.0 of 12.4 MB, the speed and the time left`, `waiting for power shows Cancel`,
  `pre-heating shows 48 of 60 °C`, `the table shows Heating the bed 48/60 °C as the tile does`, `a
  one-off print in the history says no plate`, `an unclear run offers the two answers`, `a run that timed out shows the reason`, `the history
  lists the last runs`.
- [ ] Steps 2 to 4 as in Task 3.6.
- [ ] **Step 5: Commit** `feat(web): show a print's start on the printer page and tile`

### Task 5.12: File and path settings

**Frames:** `settings-files`, `settings-files-err`, `settings-files-new`, `settings-files-send`,
`settings-printer-files`; screens README decision 12 (D5 holds).

**Files:**
- Create: `packages/web/src/features/settings/FilesSettings.tsx` (the tab with its section list), `FilesSettings.test.tsx`
- Modify: `packages/web/src/features/settings/settingsTabs.ts` and `FarmSettingsView.tsx` (a ninth tab "Files" after External services), `packages/web/src/features/printer/PrinterOwnSettings.tsx`, `packages/web/src/features/settings/OwnSettingsFields.tsx`, `packages/web/src/features/models/ModelDialog.tsx` and `ProfileDialog.tsx` (the two fields on model, profile and printer), tests

What it does: the tab "Files" has a section list on the left (Paths on printers, New files, Sending to
printers), never tabs inside the tab. Paths on printers: the template with buttons that insert the tokens
and a live preview from `POST /api/printer-path/preview` on a real plate
("Wand handles x4 v3 lands at farm/Cat Café/Wand handles x4 v3.gcode"), the prefix, the shared folder,
`plateAutoVersion`, the upload concurrency, `gcodeMaxMiB`, `fileBackendGcode`; on model, profile and
printer: "File names" (inherited, any letters, Latin letters only, which is `printerFileNamesUtf8` unset,
on or off) and the prefix, with the path that printer gets from `GET /api/printers/:id/printer-path`
for the newest version of a plate of its profile.

- [ ] **Step 1: Write the failing tests:** `the Files tab lists its three sections on the left`, `the
  preview follows the template as it is typed`, `a template
  that gives an empty path cannot be saved`, `UTF-8 off on Socks shows the transliterated path`.
- [ ] Steps 2 to 4 as in Task 3.6.
- [ ] **Step 5: Commit** `feat(web): settings for files on printers`

### Task 5.13: Part 1 end to end

**Files:**
- Create: `packages/api/src/print-by-hand.e2e.test.ts`
- Modify: `docs/guide/` (a page "Printing from the manager": slicer endpoint, linking a file, starting, what the warnings mean), `README.md` feature list if it has one

- [ ] **Step 1: Write the test:** a slicer endpoint receives `orca-wand-handles-one-slot.gcode`, the
  upload waits as a new plate, a person confirms it with four handles, starts it on the simulated
  Luna for batch 1 of "Cat wands" with the loaded spool, the file lands at `Cat Café/Wand handles x4
  v1.gcode`, the bed heats, the print runs and completes, the plate is cleared and four handles land in
  batch 1; then the slicer sends a re-slice and it becomes version 2 by itself; then
  `calibration-cube.gcode`, put on the simulated Luna by the test, is printed once from its path, its run
  has no version, and clearing the plate lands nothing.
- [ ] **Step 2: Run** it; fix what fails in the task that owns the code.
- [ ] **Step 3: Run** `pnpm check`; expected PASS.
- [ ] **Step 4: Commit** `test(api): print by hand from slicer to landed parts`

---

# Part 2: the rest

## Phase 6: Pause changes and several tools

### Task 6.1: A pause change in the simulator and on the run

**Files:**
- Modify: `packages/moonraker-sim/src/sim.ts` (a job of a file with `M600` pauses at its share), `packages/api/src/run-tracker.ts`, `packages/core/src/printing/run.ts` (`pauseChangeAt(run, version, job): { index: number; toSlot: number } | null`), `packages/core/src/hooks.ts` (`filament_change_needed`), `packages/core/src/farm.ts` or `packages/web/src/features/farm/attention.ts` (a paused run at a change belongs in `load_filament`), `packages/ext-telegram/src/*` (the message), tests

**Interfaces:**
- Produces: `POST /api/print-runs/:id/next-spool` (`prints.start`) body `{ spoolId } | { manual }` records the change for the next slot (4.2) and puts the spool on the printer with `setSpool`; `filament_change_needed` "Luna: load pink for the ears" to whoever gets "print paused".

- [ ] **Step 1: Write the failing tests:** `a run pauses at its first change and the printer shows in
  Load filament`, `the message names the next slot's colour of the part`, `a spool picked for the next
  slot is recorded as a change of slot 1`, `the parts of a two-slot pause run land with both
  filaments` (M2a decision 6), `a runout pause stays a runout`.
- [ ] Steps 2 to 4; commit `feat(api): filament changes at a pause`.

### Task 6.2: Load filament at a pause change [mockups]

**Depends on the M2b mockups** (screen M11). Modify the attention group and the printer page: what to
load and the spool picker for the next slot. Tests: `the tile says what to load`, `picking a spool
records the change`. Commit `feat(web): load filament at a pause change`.

### Task 6.3: Spools per tool

**Files:**
- Modify: `packages/core/src/adapter.ts` (`toolSpools?(): Promise<Record<number, string | null>>`), `packages/adapter-moonraker/src/adapter.ts` (reads `gcode_macro T<n>` `spool_id` and `save_variables`), `packages/moonraker-sim/src/sim.ts`, `packages/core/src/printing/start-options.ts` (drop `several_tools`), `packages/api/src/routes/print-start.ts` (`spools` per tool), `packages/api/src/run-tracker.ts` (a spool change counts for the tool `toolhead.extruder` names), the spool list (a spool chosen for any tool is held by that printer, 4.5.5)

- [ ] **Step 1: Write the failing tests** (spec 14): `a start on Twins asks a spool per tool, filled from
  the macros`, `a missing variable falls back to the active spool for the active tool`, `the run records
  both tools`, `a spool change while T1 prints counts for slot 1`, `a spool on Twins' T1 is not offered
  to Luna`, `a print found running in copy mode records the second tool as unknown`.
- [ ] Steps 2 to 4; commit `feat: start prints for several tools by hand`.

### Task 6.4: Spools per tool in the start dialog [mockups]

**Depends on the M2b mockups** (screen M12). One spool picker per tool with its warnings. Tests: `Twins
shows two spools filled from the printer`, `a warning names its tool`. Commit `feat(web): a spool per
tool when starting`.

## Phase 7: Orders, distribution, history

### Task 7.1: Printers that can print a plate, and starting from an order

**Files:** `packages/api/src/routes/print-start.ts` (`GET /api/plates/:id/printers` → printers that can
print it first, then the rest with their reasons, 5.1), tests; then the screen (Task 7.2).

- [ ] Tests: `printers of the plate's profile come first`, `a printer that needs a check is listed with
  the check`, `the start preview from an order puts that order first`. Commit `feat(api): printers
  that can print a plate`.

### Task 7.2: Print for a batch from an order's page [mockups]

**Depends on the M2b mockups** (screen M13). `packages/web/src/features/production/OrderDetail.tsx`:
"Print for this batch", the printer picker (list and the selected printer's camera, if the mockups keep
the suggestion of 5.1), then the start dialog of Task 5.10 with the order first. Tests: `the order's
batch is proposed first`, `a printer that cannot print shows why`. Commit `feat(web): print for a
batch from an order`.

### Task 7.3: Runs by order, batch and version [mockups]

`GET /api/print-runs?orderId=` and `?batchId=` and `?versionId=` (the filters exist from Task 5.2), and
the order and plate pages list their runs (screen M14). Tests: `a batch lists the runs that print for
it`, `a version lists where it printed`. Commit `feat: runs on orders and plates`.

### Task 7.4: Distribute to printers [mockups]

Screen M15, reviewed with the owner on 7 November 2026: frames `dist-*` and the decisions in
`docs/design/m2b/README.md`, section "M15". Three commits, one per step.

A person puts a plate's newest version on printers ahead of time, so a start needs no upload. Files above
a reverse proxy's upload limit take the same road: the slicer sends the file to one printer, the farm
imports it and sends it on from its own store. Only the newest version goes out (spec 5.2).

**Step 1, the distribution.**

**Files:** spec 3.3, 7 and 9 first (the rules below); `packages/core/src/settings.ts`
(`filesAutoDistribute`), the permission `files.distribute`, a migration with `distributions` and
`distribution_targets`, `packages/api/src/printer-distributions.ts`, `packages/api/src/printer-files.ts`
(`Turns`), routes, `packages/core/src/hooks.ts` (a notification kind), `packages/api/src/events.ts`, tests.

- A distribution is a stored row: version, who started it (null for `auto`), when. Each folder is a target
  with a state (`waiting`, `sending`, `retry`, `done`, `failed`, `cancelled`, `dropped`), its problem and the
  time of its next try. What a `waiting` target waits for (a turn, the end of a print, the way back online)
  is read from the printers, not stored. Bytes sent stay in memory. Waits outlast a restart, and a target
  found `sending` after a restart goes back to `waiting`.
- `POST /api/plates/:id/distribute` takes `printerIds` and refuses a version with no marked file, a printer
  of another profile, a printer short of space (`no_space`, from host info `disk.freeBytes`) and a printer
  the server may not write to (`print_writes_off`, `PB_PRINT_WRITE_HOSTS`).
- Each target goes through `PrinterFileService.ensure(printerId, versionId, signal, onProgress)`.
- The end of a print or a return wakes what waits. A printer out of service is sent to only when ticked
  by hand.
- A new version of the plate moves every unfinished target of the older version to `dropped` and stops
  a file on its way. A target whose printers left the farm is cancelled.
- `POST /api/distributions/:id/cancel` takes an optional `printerId`: without it every unfinished target
  stops, files on their way included, through the `AbortSignal`. Before relying on this, check against the
  simulator and a Moonraker that a stopped upload leaves no part of the file on the printer; if it does,
  delete it.
- A broken upload is tried once more a minute later, target state `retry`. A printer that fell offline
  goes back to `waiting` instead. A second failure on a printer still online is `failed`, and so is
  `checksum`, which `#put` has already tried twice. `POST /api/distributions/:id/retry` takes a `printerId`.
- A failure never blocks a print: a start sends the file itself, as it does today.
- `Turns` is first come first served, so the distribution hands over at most
  `printerUploadConcurrency` files and the next one only when one is done. A start's upload then has no
  line of them in front of it, and `Turns` stays as it is.
- A start of the same version on a printer that is receiving it waits for that upload and sends nothing
  of its own; the queue per path of a folder in `PrinterFileService` already does this.
- A folder shared by printers (`filesFromPrinterId`) is one target, under the printer that owns it: the
  file goes there once, through a printer of the folder that is online and not printing, and counts for
  all of them. The dialog shows such printers as one row.
- With `filesAutoDistribute` on, a new version starts a distribution as if someone pressed the button:
  every working printer of the profile, `auto` as the starter.
- `distribution_failed` is a new notification kind, to the person who sent last, else to people with
  `files.distribute`. It waits until nothing of the distribution is under way or in line and names every
  printer that failed, so printers failing together are one message. A printer that fails later, after its print, is
  a message of its own: notifications have no way to change once sent.
- `distribution_changed` on the event stream, throttled as `run_changed` is.
- `GET /api/plates/:id/printers-with-files`: every printer of the profile with its state, the versions it
  holds and when each arrived, and the distribution's target for it. The list reads `printer_files`; for an
  online printer a folder check (`sameEntry`) decides, and a changed file does not count as the version.

- [ ] Tests: `distributing puts the newest version on idle printers of the profile`, `a printing
  printer gets it after its print`, `an offline printer gets it when it is back`, `the waits survive a
  restart`, `a newer version drops the waits for the older one`, `auto distribute sends a new version`,
  `a printer outside PB_PRINT_WRITE_HOSTS is skipped`, `a printer short of space is refused`, `stopping
  a printer stops its upload and leaves no file there`, `cancel stops the files on their way`, `a broken
  upload is tried once more`, `a printer that fell offline waits for its return`, `a second failure
  is failed and can be retried`, `a start goes ahead of a waiting distribution`, `a start waits for the
  upload of the same version`, `a shared folder gets the file once`, `one notification for a
  distribution`. Commit `feat: distribute a plate's newest version to printers`.

**Step 2, the import in the background.** `POST /api/printers/:id/gcode-files/import` is one HTTP request
for as long as the download takes: a 412 MB file outlasts a proxy's read timeout. Frames `dist-import`,
`dist-link`, `dist-link-auto`.

**Files:** `packages/api/src/routes/printer-gcode-files.ts`, `packages/api/src/printer-imports.ts`,
`packages/web/src/features/files/queries.ts`, `FilesNeedingAttention.tsx`, tests.

- With `background: true` the route answers `202` at once with a job per path; without it the route waits
  as before. A job is kept in memory, for ten minutes after it ends: printer, path, who started it, bytes
  read and the total, state, the upload it became, its error. An import a restart cuts off is gone, and a
  person starts it again. `GET /api/imports` lists them, `POST /api/imports/:id/cancel` stops one.
- The Plates screen shows a running job in "Files that need attention" with the bar, the speed, the time
  left and "Cancel"; `import_changed` says when to read again. The file browser follows its jobs the same
  way, so "Link…" still opens when the file has arrived.
- "Link the file" on a file from a printer offers "Link only" and "Link and distribute…". The second links
  the file and opens the choice of printers. With `filesAutoDistribute` on there is one button, "Link", and
  a line saying the version goes out by itself.
- The source printer keeps its file: `adopt` records it there, so it counts as holding the version.

- [ ] Tests: `an import answers at once and runs behind the request`, `an import reports its progress`,
  `a cancelled import leaves no upload`, `"Link and distribute" links and opens the choice`, `with auto distribute on the dialog has one button`. Commit
  `feat: import a printer's file in the background`.

**Step 3, the screens.** Frames `dist-plate`, `dist-empty`, `dist-dialog`, `dist-sending`, `dist-later`,
`dist-retry`, `dist-failed`, `dist-done`, `dist-big-dialog`, `dist-big-sending`, `dist-farm`,
`dist-farm-table`, `dist-notice`, `dist-settings`.

**Files:** `packages/web/src/features/files/VersionFiles.tsx` (`NewestVersionCard`, `VersionFilesCell`),
`PlateDetail.tsx`, a new `PrintersWithFiles.tsx` and `DistributeDialog.tsx`,
`packages/web/src/features/farm/PrinterTile.tsx` and `PrinterTables.tsx`, the Files tab of Farm settings,
the catalogs, tests.

- The card has "Distribute to printers…" and "Is on: 1 of 7 printers", which links to the list. No button
  for a version with no marked file, for a person without `files.distribute` (the list stays) or when
  every printer of the profile has the version; then the card says "On all 7 printers".
- The list "On printers" sits under the card: printer, now, this version, older versions, a cross on
  each unfinished row. It folds after eight rows; a row with something going on stays out of the
  fold. A profile with no printers says so, with "Add a printer".
- The versions table gains the column "On printers", a count.
- The dialog lists the printers without this version and says when the file goes to each. Working printers
  are ticked; out of service is not; short of space cannot be ticked and says what the file needs; a
  printer the server may not write to cannot be ticked and uses the wording of `print-off`. The button
  counts the ticks and the line beside it says "3 now, 2 later".
- The strip above the list follows the distribution: sending, waiting, a failure with "Try Socks again".
  It goes away when nothing is left to do. With several failures the button is "Try again" for all of them.
- The farm keeps a printer's state: a distribution leaves it "Idle", because it can still take a print.
  The tile adds "Getting a file 62%" beside the name, muted and without a bar; the table puts it in the
  Progress column. A printer in line, waiting or failed shows nothing on the farm.
- Farm settings, Files, "Sending to printers": the toggle over "How many files go at once".
- The picker's "on Luna already" needs no change.

- [ ] Tests: `the list shows who holds which version`, `no button without files.distribute`, `no button
  when every printer has it`, `the dialog ticks every working printer`, `a printer short of space cannot be
  ticked`, `the strip follows the distribution`, `the tile stays idle and shows the percent`. Commit
  `feat(web): distribute to printers from the plate page`.

### Task 7.5: Delete an old version's file

`DELETE /api/plate-versions/:id/files` (`files.confirm`): refused for the newest version and for a
version a run that has not ended uses; the uses are released and the version shows "file deleted"
(2.5). Screen M16. Tests: `the newest version's file cannot be deleted`, `a version of an open run
cannot`, `the bytes go once nothing uses them`. Commit `feat: delete an old version's file`.

### Task 7.6: Prints started elsewhere

`packages/api/src/run-tracker.ts`: a print the manager did not start becomes a run when it starts
(4.4): source `printer` with its version when the path is a recorded one with the same size and time
or the console announces the marker (R4); `external` otherwise. No allocation; its parts go to free
stock on clear. Tests: `a recorded file started on the printer's screen is a printer run`, `a
person's own file is external`, `the marker identifies a renamed copy`. Commit `feat(api): runs for
prints started elsewhere`.

## Phase 8: The M3 contract

### Task 8.1: Feeds and run fields for the scheduler

**Files:** `packages/core/src/scheduler/model.ts` (`PlateSlot.feed`; `RunningPrint` gains `runId`,
`versionId`, `allocation`, `yields`, `slot` exactly as spec section 11 lists; `ConfirmationReason`
`'pause_change'` replaces `'several_slots'`), `packages/core/src/scheduler/candidates.ts` (11.1 item 6:
a `pause` slot needs a confirmed start; more than one `tool` slot or any `unit` slot is not a
candidate), `packages/core/src/scheduler/explain.ts` ("starts by hand only", "the plate has a filament
change at a pause; a person confirms the start"), `packages/core/src/production/scheduler-input.ts`
(feed from `plate_version_slots`), fixtures (a pause-change plate and a two-tool plate), tests.

- [ ] Tests: `a pause plate awaits a confirmation with pause_change`, `a two-tool plate is never a
  candidate and explain says starts by hand only`, `a one-slot plate needs no confirmation`. Commit
  `feat(core): the scheduler reads how each slot is fed`.

### Task 8.2: The scheduler's run opening and end estimate

**Files:** `packages/api/src/dispatcher.ts` (`openRun` with `{ kind: 'orders' }`, 11.1 item 1: within
each order its oldest open batches that need the part and accept the loaded spool's filament, through
`allocateRun` with the orders as preference; null when the lead order gets nothing),
`packages/core/src/printing/run.ts` (`estimateEndsAt(run, version, settings: { preheatS; startMeshS }, now): Date`, 11.1 item 2),
`docs/superpowers/plans/2026-10-30-m3-scheduler.md` (mark what M2b built in Tasks 6.3, 7.1 and 7.4),
tests.

- [ ] Tests: `a reservation for two orders opens a run with a batch of each`, `a lead order that needs
  nothing opens no run`, `the end estimate counts the whole preheatMin while waiting for power and
  none once starting`, `a version without a print time gives an invalid Date`. Commit `feat: the
  scheduler's side of the start sequence`.

---

## Mockups

The owner reviewed Part 1's screens (M1 to M10 and M17) on 5 November 2026. The frames and the
decisions are in `docs/design/m2b/`, and each Part 1 screen task names its frames. The owner reviewed M15 on 7
November 2026, in the same folder. The rest of Part 2's screens (M11 to M14 and M16) are not drawn yet; every
other Part 2 task marked **[mockups]** waits for their review. The screens, in the
order of the build:

| # | Screen | Part | Task |
|---|---|---|---|
| M1 | Plates screen with "Files that need attention" (reasons, confirm, discard), "Upload a file", the menu badge | 1 | 3.6 |
| M2 | "Link the file": profile, plate or new plate, object map with "not a part" and new parts, colours of the part per slot, slots with filament profile, grams and feed, print time and bed temperature when unknown; the mismatch reason; "this is version 3 already" | 1 | 3.6 |
| M3 | Slicer endpoints: list, create, the address and key shown once, replace | 1 | 3.7 |
| M4 | A version's files on the plate page: thumbnail, download original and marked | 1 | 3.7 |
| M5 | "Print" on a printer page: the plate picker with printable plates first and reasons for the rest | 1 | 5.10 |
| M6 | The start dialog: camera, allocation lines, spool with its three warnings, block override, power choice | 1 | 5.10 |
| M7 | The check window: camera, what the manager knows, "Checked", "Cleared" | 1 | 5.10 |
| M8 | A run on the printer page: each step, cancel, unclear with its two answers, a failed start, the run history | 1 | 5.11 |
| M9 | A starting printer on the overview tile and in the table | 1 | 5.11 |
| M17 | A printer's files: list with time, slicer and thumbnail, "Import", the recorded version, "not where the manager would put it" with "Move" and "Copy there" | 1 | 4.7 |
| M10 | Settings for files on printers: template with preview, prefix, shared folder, automatic versions, concurrency, size, backend; UTF-8 and prefix on model, profile and printer | 1 | 5.12 |
| M11 | "Load filament" at a pause change, with what to load and the spool picker | 2 | 6.2 |
| M12 | The start dialog for several tools | 2 | 6.4 |
| M13 | "Print for this batch" on an order and the printer picker | 2 | 7.2 |
| M14 | Runs on an order, a batch and a plate | 2 | 7.3 |
| M15 | "Distribute to printers" and which printers have which version | 2 | 7.4 |
| M16 | Deleting an old version's file, and "file deleted" | 2 | 7.5 |

M1 and M2 were drawn as previews in the M2a review (`plate-inbox`, `upload-confirm` in
`docs/design/m2a/`); M2b draws them in full.

Plan decisions the mockups could overturn, as the review settled them on 5 November 2026:

- **D1. The start is one dialog. Holds.** Plate picker, then one dialog with allocation, spool, overrides
  and camera; the check window opens inside it. The picker lists only the plates the printer can print and
  opens the printer's files behind a button (screens README 5); Task 5.9's plates route drops `others`.
- **D2. Where slicer endpoints live. Decided: on each printer profile in Printer models** (variant A).
  The profile route carries the endpoint and the time of its last file (Tasks 3.5 and 3.7).
- **D3. "Files that need attention" sits on the plates screen. Holds**, with the badge on Plates.
- **D4. A run's progress shows from `GET /api/print-runs?open=true` (R14). Holds.** The tile and the
  overview table both show the step; `PrinterView` does not change; the kiosk does not change (Task 5.11).
- **D5. File settings go in Farm settings. Holds**, as a ninth tab "Files" with a section list, and the
  per-printer fields with the printer's own path from `GET /api/printers/:id/printer-path` (Task 5.12).
- **D6. Upload progress to a printer. Changed:** a progress bar with the bytes sent, the speed and the
  time left. The dispatcher reports bytes sent on `run_changed` (Task 5.6); the card computes speed and
  time left (Task 5.11). If speed and time left do not fit Part 1, they move to the backlog and the bar
  stays.
- **D7. The object map groups objects by name. Holds.** Picking objects on a picture of the bed goes to
  the backlog ({12.4bj}); the dialog shows the file's thumbnail instead (Tasks 3.4 and 3.6).

## Questions for the owner

The owner answered all five on 5 November 2026, and added the sixth.

1. **Files with a filament change at a pause in Part 1.** Decided by the owner on 5 November 2026: they start in Part 1 like any
   other plate; the printer pauses at the change and shows in "Paused" as it does today, and the run
   does not record the second spool until Part 2. Example: "Laser mouse shells x8" prints the body in
   grey and pauses for pink ears; in Part 1 you load pink by hand on Luna and press Resume, and the
   run knows the grey spool only.
2. **Which servers may print.** Decided by the owner on 5 November 2026: the variable
   `PB_PRINT_WRITE_HOSTS` exists; unset, every printer may print. The owner's preview leaves it unset,
   because the owner runs the farm's printers from it. A server an agent runs itself sets it to
   `127.0.0.1`, so "Print" on a real printer there says "Printing from the manager is off for Mittens
   on this server" while the simulated Luna on port 17101 prints.
3. **"Distribute to printers" and prints started on the printer's screen in Part 2.** Decided by the
   owner on 5 November 2026: yes; a start uploads the file anyway, and a print started from the printer's screen keeps working
   as today without a run. Example: you start "Wand handles x4" on Tiger from Tiger's touchscreen;
   in Part 1 the parts do not land in batch 2 by themselves, you add them by hand as now.
4. **An unclear start before M2c.** Decided by the owner on 5 November 2026: the run resolves itself when the printer reports the
   file printing; otherwise the printer page asks "It is printing" or "It did not start". Example:
   Socks drops off the network right after the start command; when it comes back printing "Wand
   handles x4 v3", the run continues; if it comes back idle, you press "It did not start".
5. **Restarting the manager during a start.** Decided by the owner on 5 November 2026: starts that had not reached the printer end
   with "the manager restarted" and you start them again (R10). Example: the server restarts while
   Luna pre-heats for "Laser mouse shells x8"; after the restart Luna needs a check, the run shows the
   reason, and you press "Print" again.
6. **Importing files already on printers.** Raised by the owner on 5 November 2026: a sliced file
   already on a printer can be imported instead of slicing it again, in Part 1 (Tasks 4.5 to 4.7, spec
   decision 19). The file is adopted on that printer, marked when it is not where the template would
   put it, with "Move" and "Copy there" (R16). Example: Luna has `Cat Café/wand-handles.gcode`; you
   import it as version 1 of "Wand handles x4", and a start on Luna uses that file as it is.

## Estimates

Calibration: a task without UI ≈ 0.22 % of the weekly limit, a group of screens ≈ 0.75 %.
Times assume subagent-driven execution at the pace of the M2a build.

| Part | Tasks without UI | Screen groups | Weekly limit | Time |
|---|---|---|---|---|
| 1 | 25 (1.1, 2.1 to 2.3, 3.1 to 3.5, 4.1 to 4.6, 5.1 to 5.9, 5.13) | 6 (3.6, 3.7, 4.7, 5.10, 5.11, 5.12) | ≈ 5.5 % + 4.5 % + 0.5 % for the larger 4.5, 4.7, 5.7 and 5.10 + review ≈ 12 % | ≈ 10 to 11 hours |
| 2 | 8 (6.1, 6.3, 7.1, 7.4, 7.5, 7.6, 8.1, 8.2) | 4 (6.2, 6.4, 7.2, 7.3 with the plate-page bits of 7.4 and 7.5) | ≈ 1.8 % + 3 % + review ≈ 5.5 % | ≈ 4 hours |

Part 1's mockups are done, and so is M15. Part 2's other five screens (M11 to M14 and M16) come before
their screen tasks and are not in these numbers. Nor is the growth of Task 7.4 after the review of M15: it
is now three commits, with a stored distribution, a background import and its screens, so count it as three
tasks. The screen review of 5 November added no task to Part 1: the one-off print and the shared
file browser grew Tasks 4.5, 4.7, 5.2, 5.3, 5.7 to 5.11 instead.
