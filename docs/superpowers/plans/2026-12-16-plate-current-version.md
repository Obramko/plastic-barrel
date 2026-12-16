# A plate's current version and deleting a version: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A person marks any printable version of a plate as current, so new work prints it, and deletes
a version so it leaves the plate for good while history keeps it.

**Architecture:** The plate stores an optional pointer to the version a person chose
(`plates.chosen_version_id`); a core function resolves the current version from it, falling back to
the newest printable one. Deleted versions keep their row with `plate_versions.deleted_at` and the
repository leaves them out of a plate's `versions`. Every place that picks a version to print, send or
compare with moves from "newest" to the current version.

**Tech Stack:** TypeScript on Node 24, Kysely and PostgreSQL, Fastify with TypeBox, React with React Aria
and Lingui, vitest.

**Spec:** `docs/superpowers/specs/2026-12-16-plate-current-version-design.md`

## Global Constraints

- Node 24: run commands with `export PATH=$HOME/.nvm/versions/node/v24.22.1/bin:$PATH` first.
- Heavy commands under `nice -n 19`, tests with one worker: `nice -n 19 pnpm exec vitest run <files> --maxWorkers=1`.
- Run only the tests of the files you touch; the coordinator runs the full `pnpm check`.
- The migration takes the next free number at PR time (today `0154`); check `origin/main` before the PR.
- Every new column gets a description through `describeTable`; run `pnpm docs:schema` and commit `docs/schema.md`.
- Domain code never reads the system time; it takes a `Clock`.
- Examples use cats and cat toys only. The uk catalog addresses the reader with «ви».
- Commits end with `Co-Authored-By: Claude <noreply@anthropic.com>`.
- Error codes: `version_not_printable`, `parts_differ`, `last_version`, `version_in_use`, `version_not_found`.

## Review Focus

1. A plate whose only versions left have lost their files: delete and make-current must not crash, and
   the plate page shows no "current" chip (Task 1, Task 4 tests).
2. Two people act at once: one deletes version 3 while the other marks it current. The second answers
   404 `version_not_found`, never a pointer to a deleted version (Task 1: the repository checks
   `deleted_at` in the same transaction that sets the pointer).
3. Numbers after a deletion: delete version 4 of 4, add a file, it becomes version 5 (Task 1 test).
4. A version made without a print time while version 3 is chosen leaves version 3 current (Task 1 test).
5. Print history and notifications name a deleted version: `plates.version(id)` still finds it
   (Task 1 test).

---

### Task 1: Store the pointer and the deletion

**Files:**
- Create: `packages/db/src/migrations/0154-plate-current-version.ts`
- Modify: `packages/db/src/database.ts` (the `plates` and `plate_versions` table types)
- Modify: `packages/db/src/plates.ts`
- Modify: `packages/core/src/production/plates.ts` (`Plate` gains `chosenVersionId`)
- Test: `packages/db/src/plates.test.ts`
- Regenerate: `docs/schema.md`

**Interfaces:**
- Produces: `Plate.chosenVersionId: string | null` (the version a person chose; null means the newest
  printable one is current).
- Produces: `StoredPlateVersion.deletedAt: Date | null` (null for every version in `plate.versions`;
  set on a version read by `plates.version(id)` after deletion).
- Produces: `PlateRepository.choose(plateId: string, versionId: string): Promise<PlateWithVersions>`;
  throws `CatalogRuleError('not_found')` for a version of another plate or a deleted one.
- Produces: `PlateRepository.markDeleted(versionId: string, at: Date): Promise<void>`: sets
  `deleted_at` and empties `chosen_version_id` when it names this version, in one transaction.

- [ ] **Step 1: Write the failing tests** in `plates.test.ts`, `describe('current and deleted versions')`:
  - `choose` stores the pointer: after `choose(plate, v1)`, `get(plate).chosenVersionId === v1`.
  - `choose` refuses a deleted version and a version of another plate with `not_found`.
  - `markDeleted(v2)` leaves v2 out of `get(plate).versions` and `list()`; `version(v2)` still returns
    it with `deletedAt` set and its `number` 2.
  - `markDeleted` of the chosen version empties `chosenVersionId`.
  - Numbers do not repeat: versions 1 and 2, delete 2, `addVersion` gives number 3.
  - `addVersion` with `durationS` and `bedTempC` empties `chosenVersionId`; without `durationS` it keeps it.
- [ ] **Step 2: Run them**: `nice -n 19 pnpm exec vitest run packages/db/src/plates.test.ts --maxWorkers=1`. Expected: FAIL.
- [ ] **Step 3: Write the migration.** `plates.chosen_version_id uuid null references plate_versions(id) on delete set null`;
  `plate_versions.deleted_at timestamptz null`. Descriptions:
  - `chosen_version_id`: "The version a person marked as current; null while the newest printable version is current."
  - `deleted_at`: "When a person deleted this version. It keeps its row and number for history but leaves the plate."
  `down` drops both.
- [ ] **Step 4: Implement the repository.** `#withVersions` filters `deleted_at is null` unless a
  caller asks for deleted ones (only `version(id)` does). `addVersion` numbers from
  `max(number)` over all the plate's rows and, when the new version has a duration and a bed
  temperature, sets `chosen_version_id = null` in the same transaction; its fallback role map copies
  from the current version (`currentVersion` of Task 2, else the newest). `toPlate` maps
  `chosen_version_id`. `choose` and `markDeleted` lock the plate row (`#lock`).
- [ ] **Step 5: Run the tests.** Expected: PASS. Then `nice -n 19 pnpm docs:schema` and `pnpm --filter @plastic-barrel/db typecheck`.
- [ ] **Step 6: Commit** `feat(db): store a plate's chosen version and deleted versions`.

### Task 2: Resolve the current version in core

**Files:**
- Modify: `packages/core/src/production/plates.ts`
- Modify: `packages/core/src/production/scheduler-input.ts:39`
- Modify: `packages/core/src/queue-walk.ts:9` (comment only: "the current version")
- Test: `packages/core/src/production/plates.test.ts`, `packages/core/src/production/scheduler-input.test.ts`

**Interfaces:**
- Produces: `currentVersion<V extends PlateVersion>(plate: Pick<Plate, 'chosenVersionId'>, versions: V[]): V | null`
  (spec 4.1: the chosen one while it is among `versions` and printable, else `printableVersion`).
- Produces: `sameParts(a: Pick<PlateVersion, 'yields'>, b: Pick<PlateVersion, 'yields'>): boolean`
  (the sets of part ids with a count above 0 are equal).

- [ ] **Step 1: Write the failing tests**: `currentVersion` returns the chosen version 3 of 1..4; returns
  version 4 when nothing is chosen; returns version 4 when the chosen id is not in `versions`; returns
  version 2 when chosen 3 has no file (`hasFile: false`). `sameParts` is true for `{handle: 4}` and
  `{handle: 2}`, false for `{handle: 4}` and `{handle: 4, clip: 2}`, and ignores a count of 0.
  In `scheduler-input.test.ts`: a plate with `chosenVersionId` of version 1 gives the scheduler
  version 1's id and print time.
- [ ] **Step 2: Run** `nice -n 19 pnpm exec vitest run packages/core/src/production --maxWorkers=1`. Expected: FAIL.
- [ ] **Step 3: Implement** both functions next to `printableVersion`, and use `currentVersion(plate, versions)`
  in `plateFor`. Export them from the package index the way `printableVersion` is exported.
- [ ] **Step 4: Run the tests.** Expected: PASS. `pnpm --filter @plastic-barrel/core typecheck`.
- [ ] **Step 5: Commit** `feat(core): resolve a plate's current version`.

### Task 3: Queue rows check the current version's parts

**Files:**
- Modify: `packages/db/src/queues.ts:316-322` (`checkRow`)
- Test: `packages/db/src/queues.test.ts`

- [ ] **Step 1: Failing test**: a plate whose newest version yields handles and clips but whose chosen
  version yields handles alone goes into a row with target `{handle}`; a row with a deleted newest
  version is checked against the version before it.
- [ ] **Step 2: Run**, expect FAIL.
- [ ] **Step 3: Implement**: the subquery takes `coalesce(plates.chosen_version_id, newest not deleted)`.
- [ ] **Step 4: Run**, expect PASS.
- [ ] **Step 5: Commit** `fix(db): check queue rows against a plate's current version`.

### Task 4: Routes to make a version current and to delete one

**Files:**
- Create: `packages/api/src/routes/plate-versions.ts`
- Create test: `packages/api/src/routes/plate-versions.test.ts` (built like
  `routes/version-file-delete.test.ts`, which this task deletes along with the route in
  `routes/plate-files.ts:220-246`)
- Modify: `packages/api/src/routes/plates.ts` (`PlateSchema` and `plateOut` gain `currentVersionId`;
  `VersionSchema` drops nothing)
- Modify: `packages/api/src/errors.ts` (add `version_not_printable`, `parts_differ`, `last_version`;
  remove `newest_version`)
- Modify: `packages/api/src/app.ts` (register the routes with `plates`, `plateFiles`, `runs`, `queues`,
  `distributions`, `clock`)

**Interfaces:**
- Consumes: `choose`, `markDeleted` (Task 1); `currentVersion`, `sameParts` (Task 2);
  `PrinterDistributions.versionDropped(versionId)` (Task 5).
- Produces: `PUT /api/plates/:id/current-version` body `{ versionId }` → 200 `PlateSchema`.
- Produces: `DELETE /api/plate-versions/:id` → 200 `PlateSchema` of the plate after the deletion.
- Produces: `PlateSchema.currentVersionId: string | null`, "The version new work prints: the one a
  person marked, else the newest printable one; null when none can print."

Both routes need `files.confirm`.

- [ ] **Step 1: Write the failing tests** (versions 1 and 2 of "Wand handles x4" from `printFarm`):
  - 403 for a viewer on both routes.
  - `PUT` with version 1 answers 200 and `currentVersionId === v1`; `GET /api/plates/:id` agrees.
  - `PUT` with a version without a print time answers 409 `version_not_printable`.
  - `PUT` with a version of another plate or a deleted one answers 404 `version_not_found`.
  - `PUT` with a version that yields other parts while a queue row holds the plate answers 409
    `parts_differ`, and the message names the row's queue.
  - `DELETE` of a version an open run uses answers 409 `version_in_use`.
  - `DELETE` of the only version left answers 409 `last_version`.
  - `DELETE` of version 2 answers 200; version 2 is gone from `versions`, its marked file's bytes are
    gone (`plateFiles.files(v2).marked === null`), `currentVersionId` is version 1.
  - `DELETE` of the current version when it would leave a version with other parts current while a row
    holds the plate answers 409 `parts_differ`.
  - A new upload after deleting version 2 becomes version 3.
- [ ] **Step 2: Run** `nice -n 19 pnpm exec vitest run packages/api/src/routes/plate-versions.test.ts --maxWorkers=1`. Expected: FAIL.
- [ ] **Step 3: Implement the routes.** Delete in this order: checks, `plateFiles.deleteFiles(id, now)`,
  `plates.markDeleted(id, now)`, `distributions.versionDropped(id)`. Files first, so a crash between
  leaves a visible version marked "file deleted" that can be deleted again. Route descriptions follow
  the style of `routes/plates.ts`.
- [ ] **Step 4: Run the tests**, expect PASS; also run `packages/api/src/routes/plates.test.ts`.
- [ ] **Step 5: Commit** `feat(api): make a plate version current and delete a version`.

### Task 5: Sends to printers follow the current version

**Files:**
- Modify: `packages/api/src/printer-distributions.ts` (`#newest` → `#current`, `overview`, `retry`)
- Modify: `packages/db/src/distributions.ts` (add `dropVersion`)
- Test: `packages/api/src/printer-distributions.e2e.test.ts`

**Interfaces:**
- Produces: `PrintersWithFiles.current` (renamed from `newest`, same shape): the current version while
  it has a file for printers.
- Produces: `PrinterDistributions.versionDropped(versionId: string): Promise<void>`: drops the
  unfinished targets of that version's sends and aborts what is on its way.
- Produces: `DistributionRepository.dropVersion(versionId: string, at: Date): Promise<Array<{ distributionId: string; printerId: string }>>`.

- [ ] **Step 1: Failing tests**: with version 1 chosen, `distribute` sends version 1's file;
  `overview().current.number === 1`; `retry` of a failed send of version 1 puts it back in line;
  `versionDropped` on a version with a waiting target leaves it `dropped`.
- [ ] **Step 2: Run**, expect FAIL.
- [ ] **Step 3: Implement.** `versionAdded` keeps its behaviour.
- [ ] **Step 4: Run**, expect PASS.
- [ ] **Step 5: Commit** `feat(api): send a plate's current version to printers`.

### Task 6: Starts and the queue outlook print the current version

**Files:**
- Modify: `packages/api/src/routes/print-start.ts:744` and `:835`
- Modify: `packages/api/src/queue-outlook.ts:80`
- Test: `packages/api/src/print-start.e2e.test.ts`

- [ ] **Step 1: Failing test**: with version 1 of 2 chosen, `POST` a start of the plate prints
  version 1 (the run's `versionId`); the list of plates a printer can print does not list version 2 as
  refused (`print-start.ts:747` only lists newer versions that cannot print).
- [ ] **Step 2: Run**, expect FAIL.
- [ ] **Step 3: Implement** with `currentVersion(plate, plate.versions)`.
- [ ] **Step 4: Run**, expect PASS.
- [ ] **Step 5: Commit** `feat(api): start prints of a plate's current version`.

### Task 7: Uploads and the slicer plugin compare with the current version

**Files:**
- Modify: `packages/api/src/uploads.ts:338` (the version compared with and whose maps are copied)
- Modify: `packages/api/src/routes/uploads.ts:890` (candidates: `newest` → `current`, add `nextNumber`)
- Modify: `packages/api/src/routes/slicer-farm.ts:569` (plate proposal by object names)
- Test: `packages/api/src/uploads.test.ts`, `packages/api/src/uploads-slicer-plates.test.ts`

**Interfaces:**
- Produces: in the upload candidates, `plates[].current` (same shape as the old `newest`) and
  `plates[].nextNumber: number` (the number the next version gets, deleted versions counted).

- [ ] **Step 1: Failing tests**: versions 1 and 2 with other object names, version 1 chosen,
  `plateAutoVersion` on: a re-slice with version 1's objects becomes version 3 with version 1's maps,
  and version 3 is current. With every version left without a file, the upload compares with the newest
  one that is not deleted. Candidates give `current.number === 1` and `nextNumber === 3`.
- [ ] **Step 2: Run**, expect FAIL.
- [ ] **Step 3: Implement**: the compared version is `currentVersion(plate, plate.versions) ?? plate.versions.at(-1)`.
- [ ] **Step 4: Run**, expect PASS.
- [ ] **Step 5: Commit** `feat(api): compare re-slices with a plate's current version`.

### Task 8: Typed client

- [ ] Run `nice -n 19 pnpm api:generate`, then `pnpm --filter @plastic-barrel/sdk typecheck`.
- [ ] Commit `chore(sdk): regenerate for the current version routes`.

### Task 9: The web app uses the current version

**Files:**
- Create: `packages/web/src/features/production/currentVersion.ts`:
  `currentVersion(plate: Plate): Plate['versions'][number] | null` reads `plate.currentVersionId`.
- Modify, each to the current version: `printing/PrinterChooser.tsx` (`versionToPrint`),
  `queues/catalog.ts` (`printableVersion`), `queues/NextRowPanel.tsx:72`, `production/PartDetail.tsx:263`,
  `production/plateList.ts` (`printSeconds`, `materialsOf`: current, else newest),
  `files/PrintersWithFiles.tsx` and `files/DistributeDialog.tsx` (`overview.current`),
  `files/VersionFiles.tsx` (the card's chip says "current"), `files/LinkFileDialog.tsx`
  (`nextNumber`, the current version's map).
- Keep "newest": `production/VersionSettings.tsx`, `printer/PrinterPathLine.tsx`,
  `settings/PlateNamePreview.tsx`, `production/RenamePlateDialog.tsx`, `printing/BindRun.tsx`.
- Modify: `packages/web/src/app/api.ts` (messages for the new codes; drop `newest_version`)
- Test: `packages/web/src/features/production/PlateDetail.test.tsx` (create if missing, following
  a neighbouring component test)

- [ ] **Step 1: Failing tests** for `currentVersion` and for the plate page: the current version has the
  "current" chip; the `⋯` menu of a version that can print offers "Make current" and "Delete version";
  the current version's menu has no "Make current"; a plate with one version has no "Delete version".
- [ ] **Step 2: Run**, expect FAIL.
- [ ] **Step 3: Implement the plate page** (spec 6):
  - `⋯` button (`Button` size `icon`, `aria-label` "Actions for version N") with a React Aria `Menu`
    like `queues/PlateActions.tsx`, at the end of the file cell; `DeleteVersionFile` goes.
  - "Make current" opens a `ConfirmDialog`: title "Make version {number} current?", text "New prints
    of this plate use version {number}.", button "Make current".
  - "Delete version" opens a `ConfirmDialog` with `danger`: title "Delete version {number}?", text
    "It leaves the list and cannot print again. Print history keeps it. Copies on printers stay. This
    cannot be undone." plus "Version {other} becomes current." or "The plate will have no version to
    print." when the deleted one is current.
  - Chips: "current" in brass on the current version; "newest" stays on the newest when it is another.
  - The paragraph: "A new version comes from a new file linked to this plate. A version never changes:
    new work uses the current one, queued and running work keeps its own."
  - Refusals show in an `Alert` inside the dialog with the server's message.
- [ ] **Step 4: Run** the web tests touched, `pnpm --filter @plastic-barrel/web typecheck`,
  `pnpm i18n:extract`, write the Ukrainian («ви», «плита», «поточна»), `pnpm i18n:check`,
  `pnpm colours:check`.
- [ ] **Step 5: Render** on an own stand (own database, `pnpm dev:sim`, `pnpm build:web`) at 1440 and
  390 in both languages; run the style guide's Review; fix what fails.
- [ ] **Step 6: Commit** `feat(web): mark a version current and delete one from the plate page`.

### Task 10: User documentation and shots

**Files:**
- Modify: `docs/user/en/getting-started/first-print.md` and `docs/user/uk/getting-started/first-print.md`
- Modify: `tools/doc-screenshots/shots.ts` (shot `plate-versions-menu`: "Wand handles x4" with two
  versions, the menu of the older one open)

- [ ] Write the English part after the paragraph on re-slices: going back to an older version with
  **Make current**, what a new version does to it, deleting a version and what stays.
- [ ] Translate it, `pnpm docs:user --stamp docs/user/uk/getting-started/first-print.md`.
- [ ] `nice -n 19 pnpm docs:screenshots --only plate-versions-menu`; look at both shots.
- [ ] `pnpm docs:user --check`.
- [ ] Commit `docs(user): going back to an older plate version and deleting one`.

### Task 11: Pull request

- [ ] Check the migration number against `origin/main` and rename if taken.
- [ ] `pnpm check:changed` under `nice -n 19`.
- [ ] Push, open the PR; the body ends with the AI line; check it with
  `node tools/private-terms/check.ts --message <file>`.
