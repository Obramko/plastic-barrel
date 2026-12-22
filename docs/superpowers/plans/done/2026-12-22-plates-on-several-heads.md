# Plates on several heads Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A plate that several heads print starts, repeats, warns and explains itself as a plate on a printer with one head does.

**Architecture:** Core gets one function that says which head prints which slots and what that head holds. The player, "Repeat", one-off starts, the start confirmation and the running-out warning all ask it and then run the one-head rule once per head. Decisions and repeats gain optional fields that name the head; no table changes.

**Tech Stack:** TypeScript, Fastify and TypeBox (api), React and Lingui (web), vitest, the Moonraker simulator.

**Spec:** `docs/superpowers/specs/2026-12-22-untracked-filament-per-head-design.md`, sections 10 and 11 and the changed 5.2, 6.2 to 6.4, 7 and 9.

## Global Constraints

- Build only after the coordinator's "go", from the newest `origin/main`. One migration (Task 6), with the next free number when the pull request opens.
- Everything heavy under `nice -n 19` with one vitest worker: only touched tests and the package's typecheck. No full `pnpm check`.
- Plates one head prints, plates with a change at a pause or through a unit, and printers without `T<n>` macros keep today's answers. Their existing tests stay as they are, except the wording of 10.4 and what 10.7 says of a change at a pause.
- `copy_mode` still refuses copy and mirror plates.
- This plan does not add a comparison of the spool with the profile's linked filaments (one-tool design 8.3). Another session may be adding it to the player; when it lands first, its rule moves into `headTakes` of Task 2.
- API changes only add fields.
- English in the repository, cats and cat toys in examples, Ukrainian UI texts with «ви».

## How one head maps to several

| One head today | Several heads |
|---|---|
| `takes`: the spool against every colour rule of the row | each head's spool against the rules of the roles its slots print |
| `takes` without tracking: one filament of the list passes every rule | the same, with that head's list and roles |
| no known filament takes any row | the same for that head alone |
| an empty printer is not ready, `no_filament`, "Load filament" in auto | the plate is not taken, `no_filament`; "Load filament" when the printer starts nothing and the empty head was among the reasons |
| `runoutPeriod` from the spool and the plate's grams | per head from its spool and its slots' grams; the queue condition asks about each, the warning shows the first |
| the warning during a print follows the printer's spool | every tracked head the plate uses is estimated all through the print; the earliest shows |
| "Repeat": `spool_unknown`, `not_linked`, `may_run_short` with the advice, `not_on_list` | the same reasons per head; any one stops it |
| a one-off start: the same without the advice | the same per head |
| the confirmation shows the spool; "Save this compatibility" links its filament | a line per head; each slot's profile is linked to its head's filament |
| "Nothing fits its white PLA" | "Nothing fits its T1 orange PLA", or "T1 is empty" |

## What one head does and several cannot, found while reading

Fixed in this plan:

1. A file sliced for two heads that prints with T1 alone has two slots, so `severalTools` counts it as a plate for several tools and "Repeat" and one-off starts refuse it. (Task 3)
2. `start-confirmation` links every unlinked profile to `view.spool`, the active spool. That is wrong for two heads and also for a plate only T1 prints while T0 is active. The dialog's `startLinks` has the same fault: it takes slot 0 for the loaded one. (Tasks 4 and 8)
3. `SpoolRunouts` estimates the active head alone, so a short spool on T1 is warned about only once T1 prints. With T0 active and not tracked there is no warning at all. (Task 5)
4. `spoolFits` of the print dialog's plate list looks at the first slot and the active spool. (Task 3)
5. A slot with 0 g and a profile without links makes a plate wait for a confirmation. (Task 4)

6. A print started at the printer records the active spool for slot 0 and nothing for the others (`run-tracker.ts`). The owner wants it here. (Task 3)
7. An enabled filament sensor that reads no filament refuses every plate, also one for the other head. The owner wants a setting that says which head a sensor watches. (Task 6)
8. On one head too: "Save this compatibility" for a plate with a change at a pause links the later slots to the spool loaded for the first. The web dialog no longer sends it; the chat bot does. The owner wants it fixed here. (Task 4)

Left out:

9. An outside scheduler is told the active spool only (`SnapshotFacts`, `scheduler-request-input.ts`). The farm still checks its answer head by head.
10. The slicer window shows the filament and the low-filament warning of the active spool only (`slicer-farm.ts`).
11. On one head too: the one-tool design 10.3 says the bot's confirmation names the list of a printer without tracking; it says "no known spool".

## Settled with the owner on 22 December

1. "Spool lasts until people come" asks about every head; the warning shows the earliest (10.5).
2. One empty head puts the printer in "Load filament" only while the printer stands because of it (10.3).
3. A print started at the printer records the spool of each head (10.9).
4. The printer's settings say which head each filament sensor watches (section 11).
5. "Save this compatibility" links only the profile a plate with a pause change begins with (10.7).

## Review Focus

- Both heads fit, but swapped: white on T1 and orange on T0 for a plate that wants the reverse. It must not start. Task 2.
- A two-slot file that prints with T1 alone, T0 empty: starts, repeats and names T1 only. Tasks 2, 3 and 7.
- T0 without a known filament (no spool, no mark) beside a tracked T1: the player takes the plate, "Repeat" says `spool_unknown` for T0. Tasks 2 and 3.
- A head emptied between the decision and the start: the server's check answers `no_filament` and nothing starts. Task 7.
- A sensor that nobody gave a head reads none: every plate is refused, as today. Task 6.
- A decision log entry or a waiting start stored before this change still loads. Task 4.

---

### Task 1: Heads of a plate, and decisions that name them (core)

**Files:** Modify `packages/core/src/tool-spools.ts`, `player/model.ts`, `player/walk.ts`, `player/explain.ts`, `player/player.ts`, `player/farm-decide.ts`, `player/candidates.ts`, `index.ts`. Tests: `tool-spools.test.ts`, `player/walk.test.ts`, `player/explain.test.ts`.

**Interfaces:** Produces

```ts
/** One head of a printer and the slots of a file it prints; `tool` null for a printer without tool macros. */
export interface HeadUse<H, S> { tool: number | null; holds: H; slots: S[] }
export function headsForSlots<T extends { tool: number }, P extends { tools?: readonly T[] }, S extends { slot: number; grams: number; feed?: SlotFeed }>(
  printer: P, slots: readonly S[]): Array<HeadUse<P | T, S>>;

// player/model.ts
export interface DecideHead { tool: number; empty: boolean; spool: { material: string; colour: string | null } | null }
interface DecidePrinter { heads?: DecideHead[]; misfits?(row: Pick<QueueRow, 'rules' | 'orderId'>, plateId: string): number[] }
interface PassedQueue { misfits?: number[] }
interface NothingDecision { misfits?: number[] }

// player/explain.ts
export function misfitSpool(printer: Pick<DecidePrinter, 'spool' | 'heads'>, misfits: readonly number[]):
  { spool: DecidePrinter['spool']; emptyTools: number[] };
```

`headsForSlots` groups `toolsOfSlots` by tool, in tool order. Without `tools`, or without slots, it answers one entry with the printer itself. A tool the printer does not list holds the printer's own filament, as `loadedOn` answers.

- [x] Tests, `headsForSlots`: slots 0 and 1 give T0 and T1 with their own slot; `[0 g, 12 g]` gives T1 alone; two pause slots give T0 with both; a printer without tools gives one entry with `tool: null` and all slots.
- [x] Tests, walk: `judge` collects `misfits` of every refused plate that fits the printer's profile, over all queues passed over, sorted and without repeats; a printer whose fixture has no `misfits` keeps today's decision object.
- [x] Tests, sentences: misfits `[1]` with orange PLA on T1 gives "Nothing in Tiger's queues fits its T1 orange PLA."; T1 empty gives "Nothing in Tiger's queues can print: T1 is empty."; T0 not fitting and T1 empty gives "Nothing in Tiger's queues fits its T0 white PLA, and T1 is empty."; without misfits the sentence stays "fits its white PLA".
- [x] Run them, see them fail, implement, run `nice -n 19 pnpm exec vitest run packages/core/src/tool-spools.test.ts packages/core/src/player --maxWorkers=1` and the core typecheck.
- [x] Commit `feat: decisions name the heads that do not fit`.

`spoolsOnTools` moves from `player-input.ts` into `misfitSpool`, which keeps its form: `material` "T0 Tabby PLA (white); T1 orange PLA", `colour` null.

### Task 2: The player asks every head (api)

**Files:** Create `packages/api/src/head-fit.ts` and `head-fit.test.ts`. Modify `packages/api/src/player-input.ts`, `player-input.test.ts`, `free-printers.ts`.

**Interfaces:** Consumes `headsForSlots`. Produces the only place that judges what a head holds for a plate:

```ts
export type Loaded = Pick<SchedulerPrinter, 'spool' | 'untracked'> & { empty?: boolean };
/** The rules one head answers for: all of them when it prints the whole plate, else those of its slots' roles. */
export function rulesOfHead(rules: Record<string, ColourRule[]>, roles: readonly PlateRole[], slots: readonly number[], whole: boolean): Record<string, ColourRule[]>;
export function headTakes(holds: Loaded, rules: Record<string, ColourRule[]>, context: HeadContext): boolean;
/** The tools whose filament does not suit the row; a printer without tool macros answers [0]. */
export function misfitTools(printer: SchedulerPrinter, plate: { slots: PlateUse; roles: readonly PlateRole[] }, row: Pick<QueueRow, 'rules' | 'orderId'>, context: HeadContext): number[];
/** The runout periods of the tracked heads a plate uses that do not last, the earliest first. */
export function headRunouts(printer: SchedulerPrinter, slots: PlateUse, fullSpoolG: number, printAt: Date, endsAt: Date): Span[];
```

`HeadContext` holds the profiles, `namedOf` and the colour world that `takes` uses today. `untrackedLots` and `takesRules` move here unchanged. `takes` becomes "no misfits"; `misfits` and `heads` are set only on a printer with tools. `DecidePrinter.runout` answers `Span[]` in place of one span or null, and `spoolLasts` in `queue-conditions.ts` holds when every span lies in a presence window; other readers of `runout` take the first. `filamentFor` goes away. A plate for several tools on a printer without tools keeps today's answer, because its one entry judges every rule.

- [x] Tests, `misfitTools`, for a plate with role `body` on slot 0 (white) and `ears` on slot 1 (orange): both spools right gives `[]`; swapped gives `[0, 1]`; T1 white gives `[1]`; T0 with the list "Tabby PLA, white" and T1 orange gives `[]`; T0 with the list "Tabby PLA, red" gives `[0]`; T0 empty gives `[0]`; T0 with nothing known gives `[]`; a rule for a role the plate does not print changes nothing.
- [x] Tests, one head: a one-slot plate and a two-slot pause plate give the same answers as `takesRules` with every rule.
- [x] Tests, `headRunouts`: 30 g on T0 with 20 g left and 12 g on T1 with 2 g left gives both, T1's first when it begins first; T1 not tracked gives T0's alone; both lasting gives `[]`; a one-slot plate gives exactly `runoutPeriod` with the plate's grams.
- [x] Tests, `spoolLasts`: T0 out at 19:00 with people and T1 at 02:00 with nobody does not hold; both within presence holds; `[]` holds.
- [x] Replace the test "a plate for both tools waits until both are tracked" of `player-input.test.ts`, and check that `free-printers.ts` passes the narrowed spool and `emptyTools` through `misfitSpool`.
- [x] Run, implement, run, api typecheck. Commit `feat: the player judges a plate head by head`.

### Task 3: "Repeat", one-off starts and the history, head by head (api)

**Files:** Modify `packages/api/src/start-checks.ts`, `repeat.ts`, `one-off-start.ts`, `player-check.ts`, `routes/print-start.ts` (`pickerFacts`), `run-tracker.ts`, `schemas.ts`. Tests: create `start-checks.test.ts`; `repeat.test.ts`, `one-off-start.test.ts`, `run-tracker.test.ts`.

**Interfaces:** Produces, in `start-checks.ts`:

```ts
export interface HeadReasons { tool: number | null; reasons: string[] }
/** What the filament on the heads a version uses says against a start nobody watches (spec 10.6). */
export function filamentReasons(printer: PrinterView, version: Pick<PlateVersion, 'slots'>, profiles: FilamentProfile[]):
  { heads: HeadReasons[]; spools: Map<number, NonNullable<PrinterView['spool']>>; shortSlots: number[] };
```

`RepeatResult`, `OneOffStartResult` and `RepeatOutlook` get `tools?: Array<{ tool: number; reasons: string[] }>`; `reasons` keeps the plain codes without repeats. `filamentReasons` holds the rules both callers copy today and answers `several_tools` only for several used tools on a printer without tool macros. An empty head adds nothing: `startHurdles` says `no_filament`, and the caller puts it in `tools` under that head. A short spool stops a repeat unless each short slot has a runout whose advice is `leave_it`. Every start without a dialog records its slots with `toolSlots` when `startsPerTool` or `severalTools` holds, as the start by hand does.

- [x] Tests, `filamentReasons`: both heads right gives no reasons; T1's filament not linked gives `[{ tool: 1, reasons: ['not_linked'] }]`; T0 not tracked with the profile on its list and T1 tracked gives none; off the list gives `not_on_list` for 0; T0 unknown gives `spool_unknown` for 0; T1 short gives `shortSlots: [1]`; `[0 g, 12 g]` with T0 empty judges T1 alone; two tools without tool macros give `several_tools`.
- [x] Tests, `repeat.test.ts`: "a plate for several tools never repeats in one tap" stays for its printer without tool macros and says so in its name. Add: one short head advised `leave_it` and the other `change_now` stops with `may_run_short`; the notification's reason is `not_on_list@1`.
- [x] Tests, `run-tracker.test.ts`: a known two-head file started at the printer with T1 active records spool 1 for slot 0 and spool 2 for slot 1; a head without tracking records none; an unknown file records the active spool; a job that has already ended records none.
- [x] Tests, picker: `spoolFits` is false when any head's spool does not suit its slot, null when none is known.
- [x] Run, implement, run, typecheck. Commit `feat: repeat a plate that several heads print`.

### Task 4: Confirming a start slot by slot (api)

**Files:** Modify `packages/api/src/player-input.ts` (`decidePlate`), `player-check.ts` (`confirmDetails`), `player-runtime.ts`, `scheduler-decisions.ts`, `routes/scheduler.ts`. Tests: `routes/scheduler.test.ts`, `player-input.test.ts`, `start-links.e2e.test.ts`.

**Interfaces:** `ConfirmDetails` gets `loadedTools: Array<{ tool: number; spool: ConfirmDetails['loadedSpool']; untracked: string | null }>` (empty unless several heads print the plate) and `unmappedSlots[].tool: number | null`. In the API both are optional, for stored decisions. `DecisionSchema.nothing` gets optional `emptyTools: number[]`.

- [x] Tests: `saveCompatibility` on a two-head plate links slot 0's profile to T0's filament and slot 1's to T1's; on a plate only T1 prints with T0 active it links T1's; a head without tracking links nothing; one profile on both slots gets both filaments.
- [x] Tests: on a one-head printer a plate with white first and orange at a pause, both unlinked, links only the white slot's profile; an explicit entry in `links` for the orange profile still links it.
- [x] Tests: `loadedTools` names both heads, with the list's words for one without tracking; a slot with 0 g neither waits for a confirmation nor is listed; a stored decision without the new fields passes the schema.
- [x] Run, implement, run, typecheck. Commit `fix: link a profile to the filament on its own head`.

### Task 5: The running-out warning looks at every head (api)

**Files:** Modify `packages/api/src/spool-runout.ts`. Test: `spool-runout.test.ts`.

`#estimate` runs for each used head of `headsForSlots` that is tracked and returns the note with the smallest `fromS`; its `tool` is that head. The record that later measures the miss (`followed.check`) stays with the active head. `seen` includes the spools of all heads. A printer without tools keeps today's estimate.

- [x] Tests: with T0 printing and T1's spool short, the note names tool 1; both short gives the earlier; T0 not tracked and active still warns about T1; changing T1's spool during T0's part ends the note; the check is still written for the active head.
- [x] Run, implement, run. Commit `feat: warn about the head whose spool runs out first`.

### Task 6: A filament sensor belongs to a head

**Files:** Create a migration in `packages/db/src/migrations/`. Modify `packages/db/src/{database,printers}.ts`, `packages/core/src/{printer,farm,tool-spools}.ts`, `packages/api/src/{schemas,routes/printers,player-input}.ts`, `packages/web/src/features/printer/{PrinterSettings,FilamentSensors}.tsx`, `packages/web/src/features/farm/attention.ts`, `docs/schema.md` (generated). Tests: `printer.test.ts`, `tool-spools.test.ts`, `farm.test.ts`, `printers.test.ts` (db), `routes/printers.test.ts`, `attention.test.ts`, `PrinterSettings.test.tsx`.

**Interfaces:** Columns `printers.sensor_tools jsonb not null default '{}'`, `printers.filament_out_tool integer`, `printer_tools.empty_sensor_seen boolean not null default false`, each described. `PrinterView.sensorTools: Record<string, number>`, `PATCH /api/printers/{id}` takes `sensorTools`. In core:

```ts
/** The filament sensors that speak for these tools: theirs, and those of the whole printer. */
export function sensorsOf(printer: Pick<PrinterView, 'snapshot' | 'sensorTools'>, tools: readonly number[]): FilamentSensorReading[];
```

`viewOnTool` and `viewForSlots` narrow `snapshot.filamentSensors` with it, so `startHurdles` stays as it is and every caller that passes slots gets the answer per head. For a view without slots a head's sensor counts only when no head has filament. `SchedulerPrinter.tools[].empty` is also set while the head's sensor reads none, so `misfitTools` and `emptyTools` follow. "Load filament" for such a head has no mark to count from and shows no time. `foldFilamentOut` reads each head's own sensors for its mark; `filament_out_tool` is the active tool when that tool has a sensor of its own, else null, and null means the whole printer. `pausedWithoutFilament` reads `sensorsOf` the active tool.

- [x] Tests, core: T1's sensor reads none and is given to T1: a plate for T0 has no hurdle, one for T1 or for both has `no_filament`; the same sensor without a head refuses all three; both heads' sensors reading none refuses a view without slots.
- [x] Tests, core: an "Empty" mark on T1 ends when its sensor reads none and then filament, and T0's sensor does not end it; a runout on T0 that printed on is cleared by T0's sensor while T1's still reads none, and plates for T1 are not refused meanwhile.
- [x] Tests, api: `PATCH` stores the map and the view shows it after a restart; tool 5 answers 409 `no_such_tool`; without the right to edit printers 403.
- [x] Tests, web: the choice shows for a printer with two heads and two sensors, not for one head; T0 paused by a person while T1's sensor reads none is "Paused", not "Paused, no filament".
- [x] Read `docs/design/style-guide.md`; a row per sensor with the buttons "Whole printer", "T0", "T1" (a list on a phone), in the general section of the printer's settings. The panel on the printer page shows the head beside the sensor's name.
- [x] Run, implement, run, `pnpm docs:schema`, typecheck. Commit `feat: say which head a filament sensor watches`.

### Task 7: End to end, API and message texts

**Files:** Modify `packages/api/src/untracked-tools.e2e.test.ts`, `routes/visit-messages.ts`, `routes/dispatcher-messages.ts`, `packages/channel-kit/src/{start-confirmation,visit-messages,dispatcher-messages,messages}.ts`, `packages/notification-texts/src/index.ts` with their tests, `packages/sdk/openapi.json` and `schema.d.ts` (generated), route descriptions that mention `several_tools`.

- [x] End-to-end tests on Twins, two simulated heads, with a two-colour plate in the queue:
  1. both heads tracked and right: the player starts it and the run records spools 1 and 2;
  2. T0 not tracked with a list that suits: the player starts it, and the run records no spool for slot 0 and spool 2 for slot 1;
  3. T1 empty: nothing starts, `emptyTools` is `[1]`, the server's check of a decision made before answers `no_filament`;
  4. the wrong colour on T1: nothing starts and the sentence names T1 alone;
  5. "Repeat" starts it; with T1 off the list it answers `not_on_list` with `tools: [{ tool: 1, … }]`;
  6. "Repeat" of the plate only T1 prints starts while T0 is empty;
  7. a one-off file for both heads repeats;
  8. T1's sensor, given to T1, reads none: the plate T0 prints starts, the two-colour plate does not.

  The simulator has one filament sensor today; Twins gets a second.
- [x] Texts, English and Ukrainian: `not_on_list@1` reads "T1: the plate’s filament profile is not on the printer’s list"; codes without a head read as before; `/confirm` lists what is on each head; the visit message reads "Luna (T1: no spool known)"; a free printer's reason names an empty head.
- [x] `pnpm api:generate`, typecheck of api, channel-kit, notification-texts and both bots. Commit `feat: messages name the head`.

### Task 8: Web

**Files:** Modify `features/scheduler/{StartConfirmation.tsx,startLinks.ts,decisionText.tsx}`, `features/farm/attention.ts`, `features/farm/{FarmOverview,NextVisit}.tsx`, `features/kiosk/KioskOverview.tsx`, `features/notifications/{repeatReasons.ts,kinds.tsx}`, `features/printing/clearing.tsx`, all under `packages/web/src`, with their tests, and the message catalogs.

**Interfaces:** `attentionList(printers, now, atChange?, lacking?: ReadonlyMap<string, readonly number[]>)`, where `lacking` holds the `emptyTools` of each printer's decision from `useSchedulerNext`. Such a printer, idle in auto, has the reason `empty`, since the earliest mark of those heads. `useRepeatReasons` reads `code@tool`.

- [x] Tests: the confirmation shows "T0" and "T1" lines, and a mismatch is found against the slot's own head; `attentionList` lists a printer with one empty head only when `lacking` names it, and never in manual; "Nothing in its queues fits its T1 orange PLA." and "T1 is empty: choose a spool or say what is loaded."; the notice after "Cleared, repeat" names the head.
- [x] Read `docs/design/style-guide.md`, implement, `pnpm i18n:extract`, Ukrainian messages, `pnpm i18n:check`.
- [x] Render the confirmation and "Needs you" at 1440 and 390 px in both languages and go through the guide's Review section. Commit `feat: the web names the head that stops a plate`.

### Task 9: Documentation and pull request

- [x] `docs/user/en/daily-work/spools.md`, "A printer with several tools": the bullet that such a plate does not start by itself becomes what 10.2, 10.3 and 10.6 say. The sentence that a sensor does not end **Empty** on a tool becomes the setting of section 11, and `docs/user/en/getting-started/printers.md` describes it. Add a sentence to `scheduler.md` (a plate for several tools is checked tool by tool), `confirm-starts.md` (the loaded spool per tool) and `clear-plates.md` (the reason names the tool). Then the Ukrainian pages, `pnpm docs:user --stamp` for each, `pnpm docs:user --check`. Retake only a shot that shows a changed line.
- [x] In the M2b spec 6.2, one line that points to section 10. Tick this plan and move it to `plans/done/`.
- [x] Run the touched tests once more, rebase on `origin/main`, one pull request with the disclosure and the closing line. Do not merge.
- [x] Report what was decided without the owner and what no real printer has checked: whether the `T<n>` macros of a real IDEX printer switch the active spool during such a plate, and the grams per head that follow from it; and how two real filament sensors behave when one head is empty.
