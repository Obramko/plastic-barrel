# Unlinking a spool Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A person unlinks the Spoolman spool from a one-tool printer and says either that the printer is
empty (nothing starts on it) or what is loaded without tracking (a list of filament profiles with
colours that the player and "Repeat" match).

**Architecture:** The empty mark lives in the printer runtime beside `filamentOut` and blocks starts the
same way (`no_filament`). The list lives on the stored printer (`untracked`, `untrackedLast`) and in the
spool history as a stretch of its own. `Farm.unlinkSpool` clears Spoolman's active spool and sets one of
the two; choosing a spool anywhere clears both. The API validates entries against the catalog; the player
input turns entries into filament ids for the colour rules.

**Tech Stack:** TypeScript, Kysely/PostgreSQL migrations, Fastify + TypeBox, React Aria + Tailwind, Lingui,
vitest.

**Spec:** `docs/superpowers/specs/2026-12-10-untracked-filament-design.md`

## Global Constraints

- One-tool printers on farms with Spoolman only; refuse `several_tools` and `spoolman_unconfigured`.
- Domain code takes time from `Clock`, never `Date.now()` / `new Date()`.
- Every new column gets a description through `describeTable`; `pnpm docs:schema` after the migration.
- Migration number: the next free one at PR time (0152 today; check `main` before the PR).
- UI words: "Unlink the spool" / «Відв'язати котушку», "Printer is empty" / «Принтер порожній»,
  "Spool not tracked" / «Котушка без обліку», "Empty or not tracked…" / «Порожній або без обліку…».
  The Ukrainian catalog addresses people with «ви».
- Only touched packages' tests and typecheck run, under `nice -n 19`; no full `pnpm check`.

## Review Focus

1. The person marks a printer empty while filament still sits in its sensor: the mark must stay until the
   sensor has read no filament and then reads filament again (Task 2 test).
2. The farm's own `clearSpool` echo (the printer reporting no spool) arrives after the list is set: the
   list and its history stretch must stay (Task 4 test).
3. A list whose profile has no linked filaments, or whose ticked colours match none: rows with colour
   rules refuse, rows without pass (Task 6 test).
4. Saving the list again while untracked must not open a second history line (Task 1 test).
5. A runout pause resumed after the list changed must not ask "Same filament loaded?" (Task 8 test).

---

### Task 1: Spool history holds an untracked stretch

**Files:**
- Modify: `packages/core/src/spool-history.ts`, `packages/core/src/index.ts` (exports)
- Create: `packages/db/src/migrations/0152-unlinked-spools.ts`
- Modify: `packages/db/src/spool-history.ts`, `packages/db/src/database.ts`, `docs/schema.md`
- Test: `packages/db/src/spool-history.test.ts`

**Interfaces:**
- Produces in core: `interface UntrackedEntry { filamentProfileId: string; namedColourIds: string[] }`;
  `interface UntrackedOnTool { untracked: UntrackedEntry[] }`; `LoadedSpool.spool` gains
  `UntrackedOnTool`; `SpoolStretch.untracked: UntrackedEntry[] | null`; `SpoolChangeCause` gains
  `'unlinked'`.
- Migration 0152 (also used by Tasks 2 and 3): `printer_spool_history.untracked jsonb`, check "exactly
  one of spool_id, manual_material, untracked", `unlinked` in both cause checks; `printers` columns
  `untracked_filament jsonb`, `untracked_filament_last jsonb`, `empty_since timestamptz`, `empty_by
  text check in ('by_hand','taken')`, `empty_sensor_seen boolean not null default false`, with a check
  that `empty_since` and `untracked_filament` are not both set.

- [ ] **Step 1: Failing tests** in `spool-history.test.ts`:
  `records an untracked stretch after the unlinked spool` (record spool 11 `picked`, then
  `{ untracked: [{ filamentProfileId: P, namedColourIds: [WHITE] }] }` with `unlinked`: the spool's
  stretch ends `unlinked`, a new one has `spoolId null`, `manual null`, `untracked` as given, `loadedBy
  'unlinked'`); `updates the open untracked stretch in place` (a second record with another list leaves
  one open stretch holding the new list, same `loadedAt`); `closes the untracked stretch when a spool is
  picked` (`unloadedBy 'picked'`).
- [ ] **Step 2:** `nice -n 19 pnpm exec vitest run packages/db/src/spool-history.test.ts` fails.
- [ ] **Step 3:** Migration with `describeTable` text for each column; `record()` treats a held
  `UntrackedOnTool` as the same as an open untracked row (any list) and updates its `untracked` value;
  `list()` maps the column.
- [ ] **Step 4:** Tests pass; `pnpm docs:schema` regenerates `docs/schema.md`.
- [ ] **Step 5:** Commit `feat(db): keep stretches of untracked filament in the spool history`.

### Task 2: The empty mark in the printer runtime

**Files:**
- Modify: `packages/core/src/printer.ts` (runtime, `foldFilamentOut`), `packages/core/src/printing/start-options.ts`
  (`startHurdles`), `packages/core/src/hooks.ts` (`PrinterView.empty`), `packages/db/src/printers.ts`
  (runtime columns)
- Test: `packages/core/src/printer.test.ts`, `packages/core/src/printing/start-options.test.ts`,
  `packages/db/src/printers.test.ts`

**Interfaces:**
- Produces: `PrinterRuntime.emptied: { since: Date; by: 'by_hand' | 'taken'; sensorSeenEmpty: boolean } | null`
  (initial null); `markEmpty(runtime, since, by): PrinterRuntime` (sensorSeenEmpty false);
  `filamentLoaded(runtime)` also clears `emptied`; `PrinterView.empty?: { since: Date; by: 'by_hand' |
  'taken' } | null`.

- [ ] **Step 1: Failing tests:** `an empty mark stays while the sensor still reads filament`, `an empty
  mark clears once the sensor read none and then reads filament`, `a printer without a switched-on
  sensor keeps the mark`; `startHurdles` gives `no_filament` for a view with `empty` set; the printers
  repository round-trips `emptied`.
- [ ] **Step 2:** Run the three files; they fail.
- [ ] **Step 3:** Fold: with `emptied` set, every switched-on sensor reading none sets
  `sensorSeenEmpty`; with it set and all switched-on sensors reading filament, `emptied` becomes null.
- [ ] **Step 4:** Tests pass; `pnpm --filter @plastic-barrel/core typecheck` and db typecheck pass.
- [ ] **Step 5:** Commit `feat(core): mark a printer empty until its sensor sees filament again`.

### Task 3: `Farm.unlinkSpool` and the cases around it

**Files:**
- Modify: `packages/core/src/farm.ts`, `packages/core/src/hooks.ts`, `packages/db/src/printers.ts`,
  `packages/api/src/store.ts`
- Test: `packages/core/src/farm.test.ts` (or a new `farm-unlink.test.ts` beside it, with the same harness)

**Interfaces:**
- Consumes: Task 1 types, Task 2 `markEmpty`.
- Produces:
  - `StoredPrinter.untracked: UntrackedFilament | null`, `StoredPrinter.untrackedLast: UntrackedEntry[] | null`,
    `interface UntrackedFilament { since: Date; changedAt: Date; entries: UntrackedEntry[] }`.
  - `FarmStore.saveUntracked(printerId: string, untracked: UntrackedFilament | null): Promise<void>`
    (a non-null value also becomes `untracked_filament_last`).
  - `type LoadedChoice = { kind: 'empty' } | { kind: 'untracked'; entries: UntrackedEntry[] }`.
  - `type SpoolUnlinked = { ok: true; view: PrinterView } | { ok: false; reason: 'spoolman_unreachable' | 'several_tools' }`.
  - `Farm.unlinkSpool(printerId: string, choice: LoadedChoice): Promise<SpoolUnlinked | null>`.
  - `PrinterView.untracked?: { since: Date; entries: UntrackedEntry[] } | null`,
    `PrinterView.untrackedLast?: UntrackedEntry[] | null`.
  - `SpoolQuestion.untracked: boolean` (the question's reason is `UNTRACKED_QUESTION = 'untracked'`).

- [ ] **Step 1: Failing tests:**
  - `unlinking clears the Spoolman spool and marks the printer empty` (adapter `clearSpool` called;
    view `spool null`, `empty.by 'by_hand'`; history stretch of the spool ends `unlinked`).
  - `unlinking with a list keeps it and its last copy` (view `untracked.entries`, `untrackedLast`).
  - `saving the list again keeps since and moves changedAt`.
  - `a printer without an active spool takes a list without clearing`.
  - `a failed clearing changes nothing` (`clearSpool` rejects → `spoolman_unreachable`, view unchanged).
  - `a printer whose tool macros hold spools refuses` (`several_tools`).
  - `the printer's report of no spool keeps the list` (Review Focus 2).
  - `a spool the printer reports ends the list and the empty mark`.
  - `setSpool ends the list` and `a spool taken to another printer leaves this one empty (by: taken)`.
  - `setting a list answers an open runout question` (`settleSpoolQuestion` closes it).
- [ ] **Step 2:** They fail.
- [ ] **Step 3:** Implement under `#runExclusive` + `#enqueue` as `setSpool` does: clear through
  `clearSpool` when `entry.spoolman` or `spoolmanSpoolId` is set; then for `empty`
  `markEmpty(runtime, now, 'by_hand')`, `saveUntracked(null)`, `recordSpools(null, 'unlinked')`; for
  `untracked` clear `emptied` and `filamentOut` (`filamentLoaded`), `saveUntracked`, `recordSpools({
  untracked: entries }, 'unlinked')`, settle the spool question. In the `spool` event a null spool while
  `emptied` or `untracked` is set records nothing; a non-null spool clears both. `setSpool` clears both
  on success and marks the holder `taken`. `askSpoolReplaced` takes `reason` `'untracked'`.
- [ ] **Step 4:** Tests pass; core, db and api typecheck.
- [ ] **Step 5:** Commit `feat(core): unlink a spool, leaving the printer empty or untracked`.

### Task 4: `PUT /api/printers/{id}/loaded`

**Files:**
- Modify: `packages/api/src/routes/spools.ts`, `packages/api/src/schemas.ts`, `packages/api/src/errors.ts`,
  `packages/sdk/openapi.json` (generated)
- Test: `packages/api/src/routes/spools.test.ts`

**Interfaces:**
- Consumes: `Farm.unlinkSpool`.
- Produces: body `{ kind: 'empty' } | { kind: 'untracked', entries: UntrackedEntry[] }`; 200 printer
  view; 404 unknown printer; 409 `spoolman_unconfigured`, `several_tools`, `spoolman_unreachable`;
  400 `invalid_entries` (empty list, unknown profile or named colour, repeated profile). Permission
  `printers.operate`. View schema gains `empty`, `untracked`, `untrackedLast`, `spoolQuestion.untracked`.

- [ ] **Step 1: Failing tests** for each answer above.
- [ ] **Step 2:** Fail.
- [ ] **Step 3:** Route; profiles from `colours.getProfile`, colours from `colours.listNamed`;
  `spoolman_unconfigured` from the external services status as `SpoolCard` reads it.
- [ ] **Step 4:** Pass; `pnpm api:generate`.
- [ ] **Step 5:** Commit `feat(api): unlink a printer's spool`.

### Task 5: Starts by hand: Repeat and one-off files

**Files:**
- Modify: `packages/api/src/repeat.ts`, `packages/api/src/one-off-start.ts`, `packages/api/src/start-refusal-words.ts`
- Test: `packages/api/src/repeat.test.ts`, `packages/api/src/one-off-start.test.ts`

**Interfaces:**
- Produces: refusal `not_on_list` ("The plate's filament profile is not on the printer's list" /
  «Профілю філаменту плити немає в списку принтера»).

- [ ] **Step 1: Failing tests:** Repeat on an untracked printer with the plate's profile listed starts
  and gives no `spool_unknown`; with another profile refuses `not_on_list`; on an empty printer
  refuses `no_filament`. The same for a one-off start with spool checks.
- [ ] **Step 2–4:** Fail, implement (`view.untracked` replaces the `spool_unknown` and spool warning
  branch), pass.
- [ ] **Step 5:** Commit `feat(api): repeat on a printer without tracking checks its list`.

### Task 6: The player

**Files:**
- Modify: `packages/core/src/scheduler/model.ts` (`SchedulerPrinter.untracked`, unavailable reason
  `'empty'`), `packages/api/src/scheduler-input.ts` (`stateOf`, `printerOf`), `packages/api/src/player-input.ts`
  (`takes`, `kind`, `decideSpool`)
- Test: `packages/api/src/player-input.test.ts`, `packages/api/src/scheduler-input.test.ts`

**Interfaces:**
- Produces: `SchedulerPrinter.untracked: UntrackedEntry[] | null`; `stateOf` gives
  `{ kind: 'unavailable', reason: 'empty' }` for an auto printer with `empty` set, after the check latch.
  `untrackedFilaments(entry, profiles, namedOf): string[]` (exported for the tests).

- [ ] **Step 1: Failing tests:** an empty printer in auto is unavailable `empty`; an untracked printer
  with "PLA · white" takes a row whose rule names white and refuses one that names red; with no colour
  ticked takes both; an entry whose colours match no filament refuses a coloured row and takes a row
  without rules (Review Focus 3); two printers with different lists get different `kind`; the
  explanation spool reads the list's profile names.
- [ ] **Step 2–4:** Fail, implement (`colours` dep gains `listProfiles`), pass.
- [ ] **Step 5:** Commit `feat(player): match rows against a printer's untracked list`.

### Task 7: "Same filament loaded?" after a runout without tracking

**Files:**
- Modify: `packages/api/src/runout-replacement.ts`, `packages/channel-kit/src/messages.ts`,
  `packages/channel-kit/src/notifier.ts`
- Test: `packages/api/src/runout-replacement.test.ts`, `packages/channel-kit/src/notifier.test.ts`

- [ ] **Step 1: Failing tests:** a resumed runout on an untracked printer asks with reason `untracked`;
  it does not ask when `untracked.changedAt` is after the pause (Review Focus 5) or a spool came since;
  the bot says "{printer}: the filament ran out. Same filament loaded?" /
  «{printer}: філамент закінчився. Заправлено той самий?» with one button, "Yes" → `spool-kept`.
- [ ] **Step 2–4:** Fail, implement, pass. The view needs `untracked.changedAt`; carry it in the view.
- [ ] **Step 5:** Commit `feat: ask whether the same filament is loaded after a runout without tracking`.

### Task 8: The web app

**Files:**
- Create: `packages/web/src/features/printer/UnlinkDialog.tsx` (cards, material → profile tree, colour
  checkboxes), `packages/web/src/features/printer/UnlinkedPanel.tsx` (empty and untracked panel bodies)
- Modify: `SpoolCard.tsx`, `SpoolQuestion.tsx`, `SpoolHistory.tsx`, `features/farm/attention.ts`
  (reason `empty` in auto → `load_filament`), `features/farm/ModeMark.tsx` (starter for an empty
  printer), `features/printing/StartDialog.tsx`, `features/farm/PrinterTables.tsx`, i18n catalogs
- Test: `SpoolCard.test.tsx`, `UnlinkDialog.test.tsx`, `attention.test.ts`, `ModeMark.test.tsx`

- [ ] **Step 1: Failing tests:** the row shows "Unlink the spool"; the dialog sends `{ kind: 'empty' }`;
  with one material the profile list shows at once, with two a material comes first; no ticks sends
  `namedColourIds: []`; the dialog opens with `untrackedLast`; the untracked panel shows "Tracking off
  since …", the list and "Change the list"; the empty panel shows "Empty since …"; an empty printer in
  auto is under "Load filament" and in manual is not; the mode mark of an empty auto printer is a
  person's with "is empty: choose a spool or say what is loaded".
- [ ] **Step 2–4:** Fail, implement, pass; `pnpm i18n:extract`, Ukrainian written, `pnpm i18n:check`.
- [ ] **Step 5:** Commit `feat(web): unlink a spool from the Filament panel`.

### Task 9: Render, review and user docs

- [ ] Own stand (`pnpm build:web`, own database and port, `pnpm dev:sim`); shots of the panel (tracked,
  empty, untracked), the dialog, both languages, 1728/1440/390/375; run the style guide's checklist.
- [ ] `docs/user/en/daily-work/spools.md` and `docs/user/uk/daily-work/spools.md`: a section "Unlinking a
  spool"; `pnpm docs:user --stamp docs/user/uk/daily-work/spools.md`; new shots `spool-unlink` and
  `spool-untracked` in `tools/doc-screenshots/shots.ts`; `pnpm docs:screenshots --only spool-question
  spool-unlink spool-untracked`; `pnpm docs:user --check`.
- [ ] Commit `docs: unlinking a spool`.
