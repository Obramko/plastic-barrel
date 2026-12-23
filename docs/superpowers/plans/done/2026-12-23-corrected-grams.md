# Spool Grams Corrected for the Printer: Implementation Plan

> **For agentic workers:** the owner builds plans natively: use superpowers:executing-plans, task by task, test
> first. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every number of grams left on a spool, shown or decided with, allows for what the printer really takes, and
Spoolman gets the right weight when a spool leaves a printer.

**Architecture:** Pure arithmetic in `core` works on one record per spool (`spool_weights`). A server service,
`SpoolWeights`, keeps the records from the spool hooks and Spoolman's lists. The Spoolman directory that the rest of
the server uses is wrapped, so its spools already carry the corrected grams; only the service, the learning of
densities and the writes see the raw one. What a plate needs is a second pure function, fed by the slicer's density
of each slot.

**Tech Stack:** TypeScript, Kysely and PostgreSQL, Fastify with TypeBox, React with React Aria and Lingui, vitest.

**Spec:** `docs/superpowers/specs/2026-12-23-corrected-grams-design.md`

## Global Constraints

- Rebase on `origin/main` before task 1 and before the pull request. Pull request 174 (repeated prints) touches
  `spool-runout.ts`, `head-fit.ts`, `player-input.ts`, `filament-suggestion.ts` and `routes/print-start.ts`: start
  after it is merged, or merge its `passes` by hand. The migration takes the next free number, without a gap.
- One pull request, one commit per task, subject at most 72 characters, trailer
  `Co-Authored-By: Claude <noreply@anthropic.com>`.
- Tests: `PB_TEST_QUEUE=off nice -n 19 pnpm exec vitest run <files> --maxWorkers=1`, plus
  `pnpm --filter @plastic-barrel/<name> typecheck` of what a task touched. The full check runs on GitHub.
- `spoolAutoArchive` and `spoolWeightWrite` are farm settings, off by default. Nothing is written to Spoolman while
  `spoolWeightWrite` is off, except the archive mark.
- A difference under 1 g is not written. A spool is settled 60 s after it left. A rise of 10 g or more without a
  print is a person's.
- Examples use cats: Whiskers (1.256), Tom (1.219), green catnip PETG (1.213 in Spoolman, 1.27 in the slicer).
- The simulator and an own database only; never the live farm.

## Review Focus

1. Loading or purging filament on an idle printer adds a few grams: it is use, and the correction stays (task 1).
2. The manager restarts in the middle of a print: what Spoolman counted meanwhile is use, not a weight set by hand
   (task 3).
3. A new spool goes on while the print is still paused for the runout: the runout belongs to the old one (task 5).
4. A list of spools read before the farm's own write arrives after it: the write is not taken for a person's change
   (task 3).
5. A due spool was deleted in Spoolman: it is given up after a day and does not hold up the others (task 5).

## File map

| File | Responsibility |
|---|---|
| `packages/core/src/production/spool-weight.ts` (new) | the record of a spool and its arithmetic |
| `packages/core/src/production/filament-need.ts` (new) | what a slot takes on a printer |
| `packages/db/src/spool-weights.ts` (new), migration `NNNN-spool-weights.ts` | the records; the slicer's density of a slot |
| `packages/api/src/spool-weights.ts` (new) | keeps the records: loading, leaving, changes by hand, runouts |
| `packages/api/src/weighed-directory.ts` (new) | the Spoolman directory with corrected spools |
| `packages/api/src/spool-settling.ts` (new, replaces `empty-spool-archive.ts`) | archive or write a spool that left |
| `packages/web/src/features/spools/SpoolGrams.tsx` (new) | the number, its icon and its switch |

---

### Task 1: The arithmetic

**Files:** create `packages/core/src/production/spool-weight.ts` and `.test.ts`, `filament-need.ts` and `.test.ts`;
export both from the package.

**Produces:**

```ts
/** Use still to be worked out: grams Spoolman counted on one printer at one density. */
export interface SpoolLeg { usedG: number; printerId: string | null; density: number | null }

export interface SpoolWeightRecord {
  spoolId: string;
  registeredAt: Date | null;
  /** Spoolman's used weight as last seen. */
  seenUsedG: number;
  /** Spoolman's density that the use since the point is counted at. */
  density: number | null;
  /** The printer the use since the point counts for. */
  printerId: string | null;
  pointUsedG: number;
  /** Really used by the point, without `legs`. */
  realG: number;
  legs: SpoolLeg[];
  /** The printers whose use made `realG` differ from Spoolman's. */
  realFrom: string[];
  pointAt: Date;
  /** Every change of the used weight that was not printing, summed. */
  notPrintedG: number;
  runoutAt: Date | null;
  dueAt: Date | null;
  write: { fromG: number; toG: number } | null;
}

/** The density a filament has on a printer; null when it has none there. */
export type PrinterDensityOf = (printerId: string, filamentId: string) => number | null;

export interface SpoolCorrection { printerId: string | null; share: number | null }

export const HAND_SET_MIN_G = 10;
export function closeLeg(record: SpoolWeightRecord, usedG: number, at: Date): SpoolWeightRecord;
export function workOutLegs(record: SpoolWeightRecord, filamentId: string, densityOf: PrinterDensityOf): SpoolWeightRecord;
export function setByHand(record: SpoolWeightRecord, usedG: number, at: Date): SpoolWeightRecord;
/** Takes in the used weight Spoolman shows now: use, or a person's change. */
export function sawUsed(
  record: SpoolWeightRecord,
  usedG: number,
  now: { mayUse: 'any' | 'little' | 'none'; at: Date },
): SpoolWeightRecord;
/** `densityOf` null: the densities were not read. `realG` null: not known yet, the number is Spoolman's. */
export function spoolLeft(
  record: SpoolWeightRecord,
  spool: { filamentId: string; wholeG: number | null; remainingG: number | null },
  densityOf: PrinterDensityOf | null,
): { leftG: number | null; realG: number | null; correction: SpoolCorrection | null };

export function neededG(slicerG: number, slicerDensity: number | null | undefined, density: number | null): number;
```

Rules the signatures do not settle:

- `closeLeg` moves the point to `usedG` and appends `{ usedG: usedG − pointUsedG, printerId, density }`; no use, no leg.
- A leg's k is its printer's density ÷ `leg.density`, 1 when either is missing. A leg that changes the result by
  0.5 g or more puts its printer into `realFrom`, once.
- `setByHand` sets the point and `realG` to `usedG`, empties `legs` and `realFrom`, adds `usedG − seenUsedG` to
  `notPrintedG`.
- `sawUsed` with a write under way: `toG` (within 0.05 g) finishes it, so the point and `realG` become `toG` and
  `notPrintedG` takes the change; `fromG` keeps it; anything else drops it. The rules below follow.
- `sawUsed`: less than seen is `setByHand`. More is use with `any`, use below `HAND_SET_MIN_G` with `little`, and
  `setByHand` with `none`. Differences under 0.05 g are nothing.
- `spoolLeft` counts from `seenUsedG`, clamps `leftG` at 0 and gives `correction` null when really used equals
  Spoolman's used. The printers behind a correction are `realFrom` and `printerId` when its own k moved the number by
  0.5 g: one names it with its present share (k − 1), several or a share that is not known give nulls. With legs
  waiting and `densityOf` null, or no `wholeG`, it answers Spoolman's `remainingG`.

- [ ] **Write the failing tests.** `spool-weight.test.ts`, with `whiskers = 1.256`, `tom = 1.219`, Spoolman 1.213:
  - "corrects a spool that stood on one printer": 3000 g whole, 2882 used → `leftG` ≈ 15.8, `correction`
    `{ printerId: 'whiskers', share: ≈ 0.0354 }`.
  - "corrects only the use since the point": point at 1500 used and 1500 real, now 1900 → real ≈ 1914.2.
  - "goes on from Whiskers to Tom": 1000 g on each → real ≈ 1035.4 + 1004.9; correction with both nulls.
  - "names the earlier printer when the present one adds nothing"; "waits for densities that were not read": legs kept,
    Spoolman's number, `correction` null, the right number once they are given.
  - "keeps a change of density apart": 1000 g at 1.27, then 500 g at 1.213 → real = 1000 × 1.256 ÷ 1.27 + 500 × 1.256 ÷ 1.213.
  - "takes a weight set by hand as it is", up on the shelf and down during a print; `notPrintedG` holds the change.
  - "counts loading filament on an idle printer as use": `little`, +3 g keeps `realG`; +10 g is by hand (focus 1).
  - "gives 0 g with a correction for a spool past its end"; "finishes, keeps or drops a write under way", with the
    finished one counted in `notPrintedG` once.
  - `filament-need.test.ts`: 236 g at 1.27 → 233.4 at 1.256 and 226.5 at 1.219; without either density 236.
- [ ] Run them: they fail on the missing modules. Implement. Run them: they pass.
- [ ] Commit `feat: work out what is really left on a spool`.

### Task 2: What is stored

**Files:** create the migration and `packages/db/src/spool-weights.ts` with its test; modify
`packages/db/src/{database,migrations,plates}.ts`, `packages/core/src/production/plates.ts` (`VersionSlot`),
`packages/core/src/printing/{gcode-read,one-off}.ts`, `packages/api/src/uploads.ts`; regenerate `docs/schema.md`.

**Produces:**

- Table `spool_weights`, key `spool_id text`, a column per field of the record (`legs` and `real_from` as jsonb,
  `write_from_g` and `write_to_g`, `printer_id` a reference that a deleted printer sets to null), described with
  `describeTable`.
- `SpoolWeightRepository`: `all(): Promise<Map<string, SpoolWeightRecord>>`, `put(records: SpoolWeightRecord[]): Promise<void>`
  (insert or replace).
- `plate_version_slots.slicer_density double precision` null, and `VersionSlot.slicerDensity?: number | null`.
- `density: number | null` on the slots of a read file; `oneOffVersion` passes it on as `slicerDensity`, a missing one
  in an analysis stored earlier reads as null.

- [ ] **Failing tests.** Repository: a record with legs and a write comes back equal; `put` twice replaces. Migration:
  a version whose settings have `filament_density` `1.27,1.24` gets 1.27 on slot 0 and 1.24 on slot 1; a missing,
  empty, zero or non-numeric value leaves null. `gcode-read.test.ts`: `; filament_density: 1.27,1.24` fills both
  slots. `plates.test.ts`: `addVersion` keeps `slicerDensity`. `uploads.test.ts`: confirming a file takes the density
  from its reading, as it does `nozzleC`.
- [ ] Implement; `pnpm docs:schema`; tests pass.
- [ ] Commit `feat: keep the slicer's filament density with a plate`.

### Task 3: Keeping the records

**Files:** create `packages/api/src/spool-weights.ts`, `weighed-directory.ts` and their tests; modify
`packages/core/src/{hooks,farm}.ts`, `packages/core/src/production/{spoolman,filament-density}.ts`,
`packages/db/src/spool-history.ts`, `packages/api/src/{store,spoolman-client,spoolman-directory,printer-densities,app}.ts`.

**Consumes:** tasks 1 and 2.

**Produces:**

- `SpoolHistoryRepository.record` and the store's `recordSpools` answer `{ unloaded: string[]; loaded: string[] }`.
  New hook `spoolsLoaded: { printerId, spoolIds, cause, at }`, raised after `spoolsUnloaded`.
- `SpoolmanStockSpool` gets optional `wholeG`, `firstUsedAt`, `lastUsedAt`, `spoolmanG` and
  `correction: (SpoolCorrection & { printerName: string | null }) | null`; `ArchivedSpool` gets `registeredAt`.
- `densityAtUse` is exported. `PrinterDensities.byFilament()` answers null when Spoolman's filaments or archived
  spools were never read; `densityOf(): Promise<PrinterDensityOf | null>`; `on(): Promise<(printerId: string,
  filamentId: string | null) => number | null>`, the density there, else Spoolman's.
- `class SpoolWeights { start(); stop(); whenIdle(); weighed(spools); counted(archived); record(spoolId); update(spoolId, change) }`.
  `weighed` and `counted` take and return the lists of the raw directory.
- `weighedDirectory(raw: ServerSpoolmanDirectory, weights): ServerSpoolmanDirectory`: `spools()` weighed (`remainingG`
  corrected, `spoolmanG` as Spoolman has it), `archivedSpools()` with `usedG` less `notPrintedG`; the rest passes through.
- Raw directory: `setSpoolUsed(spoolId, usedG): Promise<SpoolmanStockSpool>`, and `spool(id)` waits for a read of the
  list that is under way.

Decisions:

- All work on records runs in one chain. `weighed` first takes in a list it has not seen (same array: the answer it
  gave, unless a record changed since), then works out waiting legs, then answers. If it fails it logs and answers
  the raw list.
- A spool without a record, or whose `registeredAt` differs from the record's, gets a new one: the printer is the only
  one the history names, else null. Its use so far becomes a leg at `densityAtUse` when that is not today's density.
- A filament whose density in the list differs from the record's `density`: `closeLeg` at the old one first. This
  covers the farm's own correction and one a person makes in Spoolman.
- `mayUse`: `any` when the record is due, its printer prints or is paused, printed within a minute of the last look,
  or the farm has not looked since it started; `little` on any other printer; `none` without a printer. A spool that
  left and is settled has no printer for this, but keeps `printerId`: ask the farm's views.
- On `spoolsLoaded`: read the spool with the raw `spool(id)`, else take `seenUsedG`; `sawUsed`, `closeLeg`, set
  `printerId`, clear `dueAt` and `runoutAt`. Causes `taken` and `archived` of `spoolsUnloaded` do nothing here.
- `setSpoolUsed` waits for a read under way, holds new ones back while it writes, and puts Spoolman's answer into the
  cached list as a new array.
- `app.ts`: `PrinterDensities` and `SpoolWeights` use the raw directory, with `counted` for archived spools; every
  other consumer and `farm.setSpoolman` get the wrapped one.

- [ ] **Failing tests.** `spool-weights.test.ts` on the database with a fake Spoolman and clock:
  - "counts 400 g only for a spool loaded with 1500 g left"; "Whiskers, the shelf, Tom" gives the same grams left as
    task 1's arithmetic; "takes the weight last seen when Spoolman is silent at loading"; "works out the use when the
    archived spools are read later".
  - "after a restart in the middle of a print the rise is use" (focus 2).
  - "a density the farm writes does not change what is left".
  - "another Spoolman's spool with the same id starts from nothing"; "a new address of the same Spoolman keeps the records".
  - `printer-densities.test.ts`: the density of Whiskers is the same with and without `notPrintedG` written on its spools.
  - `spoolman-directory.test.ts`: a list asked for before `setSpoolUsed` and answered after it does not bring the old
    weight back (focus 4).
  - `spool-history.test.ts` and `farm.test.ts`: which spools were loaded, and the order of the two hooks.
- [ ] Implement; the tests pass, and so do the existing tests of the touched files.
- [ ] Commit `feat: follow what each printer really takes from a spool`.

### Task 4: One number everywhere

**Files:** modify `packages/core/src/{adapter,spools,farm}.ts`, `packages/core/src/printing/start-options.ts`,
`packages/api/src/{spool-runout,start-checks,repeat,head-fit,player-input,filament-suggestion,spool-rows,runout-replacement,schemas}.ts`,
`packages/api/src/routes/{colours,spool-list,print-runs,print-start,filament-change,slicer-farm}.ts`; remove
`spoolLengthOnPrinter` with its tests.

**Consumes:** the wrapped directory, `PrinterDensities.on()`, `neededG`.

**Produces:** in the API, wherever a Spoolman spool has `remainingG`: `spoolmanG: number | null` and
`correction: { printerId, printerName, share } | null`, one shared schema in `schemas.ts`. `SpoolReading` and `Spool`
get both as optional fields, `SpoolView` always has them. `spoolWarnings` and `headRunouts` take
`densityOf?: (filamentId: string | null) => number | null` for their printer.

- [ ] **Failing tests**, then the change, place by place:
  - `farm.ts`: `#farmReading` and `refreshSpoolWeights` take weight, whole weight and correction from the list; a
    printer's own report of a spool whose listing has a correction takes them too. Test: a corrected 0 g with filament
    at the sensor stays 0; an uncorrected one is null.
  - `spool-runout.ts`: length left = corrected grams ÷ (density there × cross-section), the whole spool likewise; the
    slicer's grams turn into length at `slicerDensity`, else Spoolman's. Tests: a spool of one printer gives the same
    millimetres as before, to 1 mm; one that stood on two is right; a slot at 1.27 is 4.5 % shorter than at 1.213.
  - `start-options.ts`: `may_run_short` compares and reports `neededG`. Test: 230 g left, 236 g by the slicer: warns
    on Whiskers, not on Tom. A corrected 0 g warns, an unknown weight does not.
  - `head-fit.ts` and `player-input.ts`: the same comparison for "the spool lasts"; a head's need is the sum over its slots.
  - `filament-suggestion.ts`: each spool is measured against the need with its own filament's density on that printer;
    `needsG` of the answer is the need with the suggested spool, else the slicer's grams.
  - `runout-replacement.ts`: corrected left and `wholeG`. `visit.ts` needs no change: assert that a paused print on a
    corrected 0 g waits for a spool.
  - Routes and `spool-rows.ts` pass the fields on; `initialG` is the whole weight. `slicer-farm.ts`: left corrected,
    need untouched, asserted in its test.
- [ ] `pnpm api:generate`; run the touched tests; commit `feat: count with what is really left on a spool`.

### Task 5: When a spool leaves

**Files:** create `packages/api/src/spool-settling.ts` with a test and `spool-settling.e2e.test.ts`; remove
`empty-spool-archive.ts` and move its e2e cases over; modify `spoolman-client.ts` (`PATCH` `used_weight`),
`packages/moonraker-sim/src/spoolman.ts` (accept it), `settings.ts`, `routes/settings.ts`, `health.ts`, `schemas.ts`,
`questions/facts/subject.ts`, `app.ts`.

**Produces:** `class SpoolSettling { start(); stop(); settleDue(): Promise<void> }`, looking every 20 s; setting
`spoolWeightWrite: 'on' | 'off'`; log condition `spool_corrected` with `subject` the spool, `message` the grams left
before and `value` the grams after, both whole.

Order for one due spool:

1. On a printer again: no longer due.
2. Read it raw. A failure leaves it due; a day after `dueAt` it is given up. Archived in Spoolman: done.
3. `sawUsed`, which settles a write under way: finished → log it and done; kept → write again; dropped → go on.
4. `spoolLeft`. Legs that cannot be worked out leave it due.
5. `spoolAutoArchive` on, and whole − really used ≤ 0, or `runoutAt` set and the rest ≤ `runoutErrorG`: archive,
   log `spool_archived`, done.
6. `spoolWeightWrite` on and |really used − Spoolman's used| ≥ 1: store the write, `setSpoolUsed` with two decimals,
   then point and real = that weight, `notPrintedG` += the change, log `spool_corrected`.

A write still under way when the spool is loaded again is settled by the same `sawUsed` at loading and not repeated.

The runout: on `printerUpdated`, when a print the farm saw running goes into a pause for a runout, the spool on the
active tool gets `runoutAt`. The rest of that pause marks nothing. `notificationClosed` with `spool_kept` clears it.

- [ ] **Failing tests.** Unit, with a fake Spoolman that can fail before and after taking a write:
  - writing off: no request but reads, the number stays right; writing on: 1501 g becomes 1496 g, one log entry, and
    the grams left are the same as with writing off, also after Tom.
  - loaded again with a write under way: nothing more is written and the grams are right;
  - Spoolman down at leaving; a restart within the minute; the spool loaded again within the minute; a write that was
    taken but not heard of is not applied twice; a weight set by hand between the two tries wins.
  - 14 g left with a runout archives, without one it does not, 200 g with a runout does not; 0 g archives; an archived
    spool is not written; "No" to "Spool replaced?" clears the runout.
  - a new spool put on during the runout pause gets no mark (focus 3).
  - a spool deleted in Spoolman does not stop the next one and is given up after a day (focus 5).
  - `spool-settling.e2e.test.ts` with the simulator: load, print, replace, settle, read Spoolman.
- [ ] Implement; `pnpm api:generate`; `pnpm docs:schema`; commit `feat: correct a spool's weight in Spoolman`.

### Task 6: The number on screen

**Files:** create `packages/web/src/features/spools/SpoolGrams.tsx` and `.test.tsx`; modify `SpoolCard.tsx`,
`SpoolLabel.tsx`, `SpoolPicker.tsx`, `PrinterTables.tsx`, `condition/columns.tsx`, `StartDialog.tsx`, `ToolSpools.tsx`,
`SpoolWarnings.tsx`, `FilamentChangeDialog.tsx`, `StartConfirmation.tsx`, `RulePreview.tsx`, `SpoolDisplay.tsx` (its example), `SpoolArchiveForm.tsx`,
`HealthPanel.tsx`, `warningText.ts`; the message catalogs; the icon rule in `docs/design/style-guide.md`.

**Consumes:** `remainingG`, `spoolmanG`, `correction` of task 4.

**Produces:**

```ts
/** Whether a person looks at Spoolman's number; one per number shown. */
export function useShownGrams(spool: GramsLeft): { grams: number | null; spoolman: boolean; toggle: () => void };
export function SpoolGramsSource(props: { spool: GramsLeft; printerId?: string; shown?: ReturnType<typeof useShownGrams> }): ReactNode;
```

Without `shown` the icon is the plain mark (`title` and `sr-only`). It is built as `PrintTimeSource` is; the button
toggles and the popover opens together. Nothing shows when both numbers round to the same gram. A sum in the rule
preview takes the mark when any spool in it has a correction. The switch "Correct the weight in Spoolman when a spool
leaves a printer" sits under the archive one and is saved with it.

- [ ] **Failing tests**: `Scales` right after the number; the three texts of the spec (this printer, another by name,
  several); a click shows Spoolman's number and `DataBase` and opens the explanation, a second one goes back; the bar
  in `SpoolCard` follows; two numbers on a page switch apart; no icon for 118.2 against 118.4; a plain mark inside the
  picker and table links; "tends to count high" only without a correction; the setting is sent as `spoolWeightWrite`.
- [ ] Implement; `pnpm i18n:extract`, Ukrainian by hand with «ви»; `pnpm colours:check`.
- [ ] Render the filament panel, start dialog, picker, printer table and settings at desktop and phone width, light
  and dark, and go through the style guide's Review section. Phone widths by the test browser, never the owner's window.
- [ ] Commit `feat: show which spool weights are corrected`.

### Task 7: Outside readers and documentation

**Files:** `packages/core/src/questions/facts/{spools,printers}.ts`, `packages/api/src/scheduler-request-input.ts`,
`packages/orca-plugin/plastic_barrel_orca.py` (texts only, if any name Spoolman as the source), the main design
4.5.4, 4.5.12, 4.5.12a, 4.5.14, 4.5.15, the density per printer design's last paragraph of "What uses it",
`docs/user/{en,uk}/daily-work/spools.md`, `getting-started/spoolman.md` and the pages that show a changed screen.

- [ ] **Failing tests**: the facts say `16 g left (Spoolman counts 118 g)` for a corrected spool and stay as they are
  for others; the outside scheduler's input has `remainingG`, `spoolmanG`, `correction` and the slicer's grams.
- [ ] Implement; `pnpm test:orca-plugin` if the plugin changed; `pnpm api:generate --check`.
- [ ] User pages, English first: what the icon means and the switch; the setting; enter a weighed spool while the
  printer is not printing; archiving after a runout. Ukrainian in the same commit, `pnpm docs:user --stamp`.
- [ ] Give the documentation farm one corrected spool, then `pnpm docs:screenshots --only` for the filament panel,
  start dialog, spool list, filament change and External services shots; look at each picture.
- [ ] Commit `docs: explain corrected spool grams`. Move this plan to `plans/done/`.

### Before the pull request

- [ ] Rebase, take the free migration number, `pnpm docs:schema`, `pnpm api:generate`, `pnpm i18n:check`,
  `pnpm docs:user --check`, `pnpm lint`, `pnpm typecheck`, the tests of the touched files.
- [ ] A fresh reviewer reads the branch against the spec's "Checks that must exist"; fix what holds.
- [ ] Open the pull request with the disclosure line, without `ready to merge`; report the head commit.
