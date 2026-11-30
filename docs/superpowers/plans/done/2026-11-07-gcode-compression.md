# Gcode Compression Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Store gcode files compressed with zstd, transparently to everything that reads them, with farm settings for new files and a Repack job with progress for files already stored.

**Architecture:** `FileStore.put` pipes the metered plain bytes through a zstd compressor before the backend; `FileStore.open` looks at the first four bytes and unpacks when they are a zstd frame. `stored_files` keeps the hash and size of the plain file and gains `stored_bytes` and `zstd_level`. `FileStore.repack` replaces one file atomically after checking the result against its hash, and a `RepackService` in the API runs it over the list, reports progress on the event stream and can be cancelled.

**Tech Stack:** TypeScript, `node:zlib` zstd, Kysely, vitest, Fastify with TypeBox, React with Lingui.

**Spec:** `docs/superpowers/specs/2026-11-07-gcode-compression-design.md`, on top of `docs/superpowers/specs/2026-10-30-file-storage-design.md`.

## Estimate

Calibration: a task without UI is about 0.22 % of the weekly limit and about 10 minutes of agent time; a group of screens is about 0.75 %.

| Task | Share of the weekly limit | Agent time |
|---|---|---|
| 1. Settings and columns | 0.22 % | 10 min |
| 2. Writing compressed files | 0.22 % | 10 min |
| 3. Reading compressed files, damage, delivery | 0.22 % | 10 min |
| 4. Repacking one file | 0.22 % | 10 min |
| 5. The Repack job, its routes and its event | 0.22 % | 10 min |
| 6. The Storage block: mockup, owner's review, build | 0.75 % | 30 min, plus the owner's review |
| 7. Documentation and the Raspberry Pi page | 0.22 % | 10 min |
| Full `pnpm check` and the branch review | 0.2 % | 10 min |
| **Total** | **about 2.3 %** | **about 1.5 hours** |

The first rough guess was 0.5 % and 30 minutes, which covered compression alone. The button, its progress and the job behind it account for most of the difference.

## Global Constraints

- Node.js 24, pnpm from `packageManager`; `pnpm check:changed` after a task, one full `pnpm check` before the branch is handed over.
- No new dependency: `createZstdCompress` and `createZstdDecompress` come from `node:zlib`.
- Domain code never reads the system time: `Clock` from `@plastic-barrel/core`.
- Failing test first, every task.
- No file is ever held in memory; every path stays a stream.
- The storage layer names no feature: nothing in `packages/db/src/files` except `gcode-kind.ts` knows gcode.
- No real products, people, handles or infrastructure anywhere; examples use cats and cat toys.
- Copy `.private-terms` from the main checkout into the worktree before the first commit; the hook skips silently without it.
- Every commit carries `Co-Authored-By: Claude <noreply@anthropic.com>`; commit format from `CONTRIBUTING.md`, header at most 72 characters.
- Every new column gets a description through `describeTable` in its migration; `pnpm docs:schema` after it, `docs/schema.md` in the same commit.
- `pnpm api:generate` after any route or schema change; `docs/api/events.md` with any stream change.
- UI work goes through the `better-design` skill and its MCP (ADR 0010); never commit its kits or tokens. `pnpm i18n:extract` and `pnpm i18n:check` after any text change. The Ukrainian catalog stays on formal «ви».

## Rulings

Calls this plan makes where the spec leaves a choice:

1. The migration takes the next free number, `0066-file-compression` at the time of writing.
2. A compressed file stored again replaces the old bytes only when its row is in the backend that takes new files. Otherwise it behaves as F21 says, and the row is touched.
3. `FileStore.open` checks the first bytes only for media types in `FilePolicy.compressibleMediaTypes`, so pictures and configuration files pay nothing.
4. Unpacking checks the frame's checksum and nothing more. Repack also compares the hash, because it destroys the old bytes.
5. The event goes to every principal, since anyone signed in reads the settings page. Progress is throttled like `distribution_changed`; a change of state is sent at once.
6. Starting a run with nothing to do answers 409 `repack_nothing`; starting during a run answers 409 `repack_running`; cancelling with no run answers 204.

## Review Focus

Inputs the spec implies and no plain happy path covers, each pinned by a named test:

1. A printer upload is under way when Repack replaces that very file: the upload finishes with the right bytes, because the open descriptor keeps the old file (Task 4, `a stream opened before a repack keeps reading the old bytes`).
2. A backup restores a dump older than the volume, so a row says plain over compressed bytes, with nginx in front: the server must send the plain file itself (Task 3, `a row that says plain over a compressed file is not handed to the proxy`).
3. The switch goes off on a nearly full disk: the run stops at the reserve, the current file stays whole and `tmp/` is left empty (Task 4, `repack refuses to unpack past the reserve`).
4. A plate version is deleted during a run, so its file goes before its turn: it is skipped, and the run does not count it as failed (Task 5, `a file deleted during the run is skipped`).
5. Someone saves a new level during a run: the run keeps its target, and the count afterwards shows the files that still differ (Task 5, `a settings change during a run keeps the run's target`).

---

## File structure

| File | Responsibility after this plan |
|---|---|
| `packages/core/src/settings.ts` | `gcodeCompress`, `gcodeCompressLevel` |
| `packages/db/src/migrations/0066-file-compression.ts` (new) | `stored_bytes`, `zstd_level`, and the refusing `down` |
| `packages/db/src/files/compression.ts` (new) | streams: pack, unpack, peek, slice, count |
| `packages/db/src/files/store.ts` | `put`, `open`, `delivery`, `stats` aware of compression; `repack`, `pendingRepack` |
| `packages/db/src/files/errors.ts` | `file_damaged` |
| `packages/api/src/file-policy.ts` | `compressionLevel`, `compressibleMediaTypes` |
| `packages/api/src/files.ts` | 410 for `file_damaged` |
| `packages/api/src/printer-files.ts` | `VersionFileDamagedError` |
| `packages/api/src/file-repack.ts` (new) | `RepackService`: the run, its status and its time left |
| `packages/api/src/routes/file-repack.ts` (new) | `GET`, `POST`, `DELETE /api/files/repack` |
| `packages/api/src/events.ts` | `file_repack_changed` |
| `packages/web/src/features/settings/RepackPanel.tsx` (new) | count, button, progress, cancel |
| `packages/web/src/features/settings/FarmSettingsView.tsx` | the switch, the level, the panel in the Storage block |
| `docs/deployment/raspberry-pi.md` (new) | advice for a Raspberry Pi |

---

### Task 1: Settings and columns

**Files:**
- Modify: `packages/core/src/settings.ts`, `packages/api/src/routes/settings.ts`, `packages/db/src/database.ts`, `packages/db/src/files/store.ts`
- Create: `packages/db/src/migrations/0066-file-compression.ts`, register it where migrations are listed
- Test: `packages/core/src/settings.test.ts`, `packages/db/src/migrations/file-compression.test.ts`

**Interfaces:**
- Produces: settings `gcodeCompress: 'on' | 'off'` (default `on`) and `gcodeCompressLevel: number` (integer 1 to 19, default 3), both `scopes: ['farm']`.
- Produces: `StoredFile.storedBytes: number` and `StoredFile.zstdLevel: number | null`.

- [ ] **Step 1: Write the failing tests**

`gcodeCompress defaults to on and gcodeCompressLevel to 3`; `gcodeCompressLevel refuses 0 and 20`.

`the migration fills stored_bytes from size_bytes`: on a database before `0066` with one `stored_files` row of `size_bytes = 1234`, after migrating `stored_bytes = 1234` and `zstd_level` is null.

`down refuses while a compressed file exists`: with one row of `zstd_level = 3`, `down` rejects with a message that contains `Repack`, and both columns are still there.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm exec vitest run packages/core/src/settings.test.ts packages/db/src/migrations/file-compression.test.ts`
Expected: FAIL, the settings and the migration do not exist.

- [ ] **Step 3: Add the settings, the migration and the row fields**

Settings follow `fileBackendGcode` in all its places (`core/src/settings.ts`, the three lists in `routes/settings.ts`). The migration adds `stored_bytes bigint` filled from `size_bytes`, then `not null`, and `zstd_level smallint` null, with descriptions from the spec's section 2. `down` counts rows with a `zstd_level` and throws "Turn gcode compression off and run Repack before going back" when there are any. `StoredFilesTable` and `toFile` get both fields, and `#settle` writes `stored_bytes = file.size`, `zstd_level = null` for now.

- [ ] **Step 4: Run the tests to verify they pass, regenerate**

Run: `pnpm exec vitest run packages/core/src/settings.test.ts packages/db/src/migrations/file-compression.test.ts && pnpm docs:schema && pnpm api:generate`
Expected: PASS; `docs/schema.md` and the SDK changed.

- [ ] **Step 5: Commit**

```bash
git add packages docs/schema.md
git commit -m "feat: add gcode compression settings and stored size columns"
```

### Task 2: Writing compressed files

**Files:**
- Create: `packages/db/src/files/compression.ts`
- Modify: `packages/db/src/files/store.ts`, `packages/db/src/files/gcode-kind.ts`, `packages/db/src/files/index.ts`, `packages/db/src/test-db.ts`, `packages/api/src/file-policy.ts`
- Test: `packages/db/src/files/compression.test.ts`, `packages/db/src/files/store.test.ts`, `packages/api/src/file-policy.test.ts`

**Interfaces:**
- Consumes: `StoredFile.storedBytes`, `zstdLevel` from Task 1.
- Produces, in `compression.ts`: `packStream(level: number): Transform` (level and `ZSTD_c_checksumFlag` 1 set through `params`); `class ByteCounter extends Transform { get bytes(): number }`.
- Produces, on `FilePolicy`: `compressionLevel(kind: FileKind): Promise<number | null>` (null stores the kind plain) and `compressibleMediaTypes: readonly string[]`.
- Produces: `GCODE_MEDIA_TYPE = 'text/x-gcode'` from `gcode-kind.ts`.

- [ ] **Step 1: Write the failing tests**

In `store.test.ts`, with a policy that compresses `catToy` at level 3:

`a compressed file keeps the hash and size of its plain bytes`: `put` a 100 KB repetitive toy; `sizeBytes` is its length, `sha256` its plain hash, `storedBytes` below `sizeBytes`, `zstdLevel` 3, and the blob on disk starts with `28 b5 2f fd`.

`a file is stored plain when the policy gives no level`: `storedBytes` equals `sizeBytes`, `zstdLevel` is null.

`a file that fits only once compressed is stored`: free space of 50 KB with a 100 KB repetitive toy and `expectedBytes: 100 * 1024`; `put` resolves.

`a compressed file over the reserve is refused after staging`: the compressed size above the free space; `storage_full`, and `tmp/` is empty.

`a size limit crossed under compression leaves nothing behind`: `maxBytes` crossed mid-stream; `file_too_large`, `tmp/` is empty.

`bytes stored again replace a compressed file`: `put` twice, overwriting the blob with junk in between; the blob starts with the zstd magic again.

`stats counts the stored bytes`: `backends` and `consumers` sum `stored_bytes`.

In `packages/api/src/file-policy.test.ts`: `only gcode gets a level`; `the switch off gives no level`; `the level follows the farm setting`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm exec vitest run packages/db/src/files packages/api/src/file-policy.test.ts`
Expected: FAIL on the new tests.

- [ ] **Step 3: Implement**

`put` reads the level from the policy once, joins meter, `packStream` and `ByteCounter` with `pipeline` semantics so that a failure of any of them fails the staging, and skips the `expectedBytes` check when the level is not null. `#settle` receives the stored size and level, checks free space against the stored size, and writes both columns. `stats` sums `stored_bytes`. A compressed `existing` in the target backend falls through to the write path (ruling 2). `filePolicy` returns `gcodeCompressLevel` for kind `gcode` while `gcodeCompress` is `on`, and null for other kinds; `compressibleMediaTypes` is `[GCODE_MEDIA_TYPE]`. `createTestFiles` defaults to `compressionLevel: async () => null`, `compressibleMediaTypes: []`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm exec vitest run packages/db/src/files packages/api/src/file-policy.test.ts && pnpm --filter @plastic-barrel/db typecheck`
Expected: PASS. API tests that read gcode through `open` fail until Task 3, so they run there.

- [ ] **Step 5: Commit**

```bash
git add packages
git commit -m "feat(db): compress files of compressible kinds when stored"
```

### Task 3: Reading compressed files, damage and delivery

**Files:**
- Modify: `packages/db/src/files/compression.ts`, `packages/db/src/files/store.ts`, `packages/db/src/files/errors.ts`, `packages/api/src/files.ts`, `packages/api/src/printer-files.ts`, `packages/api/src/printer-distributions.ts`
- Test: `packages/db/src/files/store.test.ts`, `packages/api/src/files.test.ts`, `packages/api/src/printer-files.test.ts`

**Interfaces:**
- Consumes: `compressibleMediaTypes` from Task 2.
- Produces, in `compression.ts`: `isZstdFrame(head: Uint8Array): boolean`; `unpackStream(sha256: string): Transform`, which fails with `FileStorageError('file_damaged', …)`; `plainStream(stored: Readable, sha256: string): Promise<Readable>`, which peeks the first bytes and returns them plain; `sliceStream(range: ByteRange): Transform`.
- Produces: error code `file_damaged`; `class VersionFileDamagedError extends Error` in `printer-files.ts`.

- [ ] **Step 1: Write the failing tests**

In `store.test.ts`: `open gives the plain bytes of a compressed file`; `a range of a compressed file equals the range of the plain file` (ranges `0-9`, `1000-2000`, and one ending at the last byte); `a row that says compressed over plain bytes reads correctly`; `a row that says plain over compressed bytes reads correctly`; `a flipped byte in a compressed file fails with file_damaged`; `storing the bytes again repairs a damaged file`; `a picture that starts with the frame magic is not unpacked` (media type outside `compressibleMediaTypes`).

In the delivery tests of `store.test.ts`, with an accel prefix: `a compressed file is sent by the server`; `a row that says plain over a compressed file is not handed to the proxy`; `a plain file still goes to the proxy`.

In `files.test.ts`: `sendStored answers a compressed file with the plain length and ETag`; `a Range request on a compressed file answers 206 with the plain bytes`.

In `printer-files.test.ts`: `a damaged file stops the upload with file_damaged and is not retried`.

A flat-memory test next to the existing one for uploads: `memory stays flat for a large compressed upload and download`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm exec vitest run packages/db/src/files packages/api/src/files.test.ts packages/api/src/printer-files.test.ts`
Expected: FAIL on the new tests.

- [ ] **Step 3: Implement**

`FileStore.open(file, range?)`: for a media type outside `compressibleMediaTypes` nothing changes. Otherwise open the whole file, pass it through `plainStream`, and apply `sliceStream` for a range. The row's `zstdLevel` plays no part.

`FileStore.delivery`: for an `accel` answer on a compressible media type, read the first four bytes with `backend.open(sha256, { start: 0, end: 3 })`, and answer `{ kind: 'stream' }` when they are a frame.

`STATUS` in `api/src/files.ts` maps `file_damaged` to 410. `#read` in `printer-files.ts` remembers a `FileStorageError` with that code, since the adapter wraps stream failures; `send` then throws `VersionFileDamagedError` in place of the adapter's error, without the second try. `problemOf` gives `file_damaged`. Every place that handles `VersionFileMissingError` handles it too, and the web app's text for upload problems gets one for this code.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm check:changed`
Expected: PASS, including the API tests that upload, mark and send gcode.

- [ ] **Step 5: Commit**

```bash
git add packages
git commit -m "feat: read compressed files and report damaged ones"
```

### Task 4: Repacking one file

**Files:**
- Modify: `packages/db/src/files/store.ts`
- Test: `packages/db/src/files/repack.test.ts`

**Interfaces:**
- Consumes: `packStream`, `plainStream`, `ByteCounter`.
- Produces, on `FileStore`:
  - `pendingRepack(target: RepackTarget): Promise<{ files: number; bytes: number; neededBytes: number }>`
  - `repackList(target: RepackTarget): Promise<Array<{ sha256: string; sizeBytes: number }>>`
  - `repack(sha256: string, target: RepackTarget): Promise<'done' | 'gone'>`, which throws `file_damaged`, `file_missing` or `storage_full`
- Produces: `interface RepackTarget { mediaTypes: readonly string[]; level: number | null }`.

- [ ] **Step 1: Write the failing tests**

`pendingRepack counts files whose level differs`: three files of the media type at levels null, 3 and 9, one picture; target level 9 gives `files: 2` and their plain bytes, `neededBytes: 0`.

`pendingRepack says what unpacking needs`: target level null gives `neededBytes` equal to the sum of `sizeBytes - storedBytes`.

`repack compresses a plain file`, `repack recompresses at another level`, `repack unpacks a file`: after each, `open` gives the same bytes and `storedBytes` and `zstdLevel` are right.

`repack keeps the file in its backend`: a file in `database` stays there while the policy points at `disk`.

`repack leaves a file that does not match its hash`: junk in place of the plain bytes; `file_damaged`, and the blob is unchanged.

`repack answers gone for a deleted file`.

`a stream opened before a repack keeps reading the old bytes`: `open`, read one chunk, `repack`, read on; the whole stream equals the plain file.

`a row read before a repack still opens the file`: `stat`, `repack`, `open` with the old row.

`repack refuses to unpack past the reserve`: free space below `sizeBytes + reserve`; `storage_full`, the blob is unchanged and `tmp/` is empty.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm exec vitest run packages/db/src/files/repack.test.ts`
Expected: FAIL, `repack` is not defined.

- [ ] **Step 3: Implement**

`repack` runs under the hash's lock, reads a fresh row, and answers `done` when its level already matches. It streams `open(row)` through a hash of the plain bytes. For a target level it then goes through `packStream` and a tee into a `plainStream` with its own hash, so the staged bytes are proved to unpack to the same `sha256`. It stages in the row's own backend. When the hashes differ it discards the staged bytes and throws `file_damaged`. Before staging, unpacking checks space for `sizeBytes`; afterwards every run checks the stored size. The replace reuses `#settle`'s order: a transaction that updates `stored_bytes` and `zstd_level` and calls `staged.commit`. `touched_at` does not change.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm exec vitest run packages/db/src/files && pnpm --filter @plastic-barrel/db typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/db
git commit -m "feat(db): repack a stored file atomically after checking it"
```

### Task 5: The Repack job, its routes and its event

**Files:**
- Create: `packages/api/src/file-repack.ts`, `packages/api/src/routes/file-repack.ts`
- Modify: `packages/api/src/app.ts`, `packages/api/src/events.ts`, `packages/api/src/main.ts`, `packages/web/src/app/events.ts`
- Test: `packages/api/src/file-repack.test.ts`, `packages/api/src/routes/file-repack.test.ts`

**Interfaces:**
- Consumes: `pendingRepack`, `repackList`, `repack`, `RepackTarget`.
- Produces:

```ts
export interface RepackStatus {
  state: 'idle' | 'running' | 'cancelling';
  pending: { files: number; bytes: number; neededBytes: number };
  run: {
    doneFiles: number;
    totalFiles: number;
    doneBytes: number;
    totalBytes: number;
    failedFiles: number;
    /** Null until the first file is done. */
    etaSeconds: number | null;
    /** Null while the run lasts. */
    stopped: 'finished' | 'cancelled' | 'storage_full' | null;
  } | null;
}
```

- `class RepackService` with `status(): Promise<RepackStatus>`, `start(): Promise<RepackStatus>`, `cancel(): void`; deps `files`, `target: () => Promise<RepackTarget>`, `clock`, `changed: (status: RepackStatus) => void`, `onError`.
- Routes: `GET /api/files/repack` (`authenticated`), `POST /api/files/repack` (`settings.manage`, 202), `DELETE /api/files/repack` (`settings.manage`, 204).
- Event: `{ type: 'file_repack_changed'; status: RepackStatus }`.

- [ ] **Step 1: Write the failing tests**

In `file-repack.test.ts`, with a fake clock and three files:

`a run repacks every file and finishes`: `stopped` is `finished`, `pending.files` is 0.

`the time left comes from the bytes done`: 100 of 400 bytes after 10 seconds gives `etaSeconds: 30`.

`cancel stops after the current file`: `cancel` during the second file; `stopped` is `cancelled`, `doneFiles` is 2 and the third file is untouched.

`a failed file counts and the run goes on`: one damaged file; `failedFiles: 1`, the other two are done.

`a file deleted during the run is skipped`: `repack` answers `gone`; `failedFiles: 0`, `doneFiles` counts it.

`a full disk stops the run`: `stopped` is `storage_full`.

`a settings change during a run keeps the run's target`: the target changes after the first file; the rest go to the first target, and `pending.files` afterwards counts all three against the new one.

`a second start is refused`, `a start with nothing to do is refused`.

In `routes/file-repack.test.ts`: `GET answers anyone signed in`; `POST and DELETE need settings.manage`; `POST answers 409 repack_running and repack_nothing`; `DELETE with no run answers 204`; `the stream reports progress and the end of a run`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm exec vitest run packages/api/src/file-repack.test.ts packages/api/src/routes/file-repack.test.ts`
Expected: FAIL, the modules do not exist.

- [ ] **Step 3: Implement**

The run lives in memory and works one file at a time. `target` builds from the settings: `level` is `gcodeCompressLevel` while `gcodeCompress` is `on`, else null; `mediaTypes` comes from the policy. `main.ts` cancels the run on shutdown, next to `stopFileCleanup`. The event follows `distribution_changed`: `sendThrottled` for progress, `dropThrottled` and `send` when `state` or `stopped` changes.

- [ ] **Step 4: Run the tests to verify they pass, regenerate**

Run: `pnpm api:generate && pnpm check:changed`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages
git commit -m "feat(api): run repack over stored gcode with progress and cancel"
```

### Task 6: The Storage block

**Files:**
- Create: `packages/web/src/features/settings/RepackPanel.tsx`
- Modify: `packages/web/src/features/settings/FarmSettingsView.tsx`, `packages/web/src/features/settings/texts.ts`, `packages/web/src/app/events.ts`, the catalogs in `packages/web/src/i18n/locales`
- Test: `packages/web/src/features/settings/RepackPanel.test.tsx`

**Interfaces:**
- Consumes: the routes and the event of Task 5.

- [ ] **Step 1: Draw the block and show it to the owner**

One mockup through `better-design`, in the chosen direction, with the states below on live numbers. Build nothing until the owner has answered.

| State | The block shows |
|---|---|
| Nothing to do | the switch, the level, "All stored files match", the button disabled |
| Files to repack, switch on | "34 files, 958 MiB to repack", the button active |
| Files to repack, switch off | the same, and how much more disk unpacking takes |
| Running | files and bytes done, a progress bar, the time left, "Cancel" |
| Cancelling | "Stopping after this file", "Cancel" disabled |
| Ended | "Repacked 34 files", with failed files or the full disk when there were any |
| No `settings.manage` | any of the above with the buttons disabled |

- [ ] **Step 2: Write the failing tests**

`the button is disabled with nothing to repack`; `the button starts a run and shows progress from the stream`; `cancel asks the server and shows that it stops after this file`; `the block names failed files and a full disk`; `the buttons are disabled without settings.manage`; `the count follows saved settings, not the draft` (the panel refetches after a save).

- [ ] **Step 3: Run the tests to verify they fail**

Run: `pnpm exec vitest run packages/web/src/features/settings/RepackPanel.test.tsx`
Expected: FAIL.

- [ ] **Step 4: Implement**

The switch and the level join the Storage `FieldGroup`, the level disabled while the switch is off. `RepackPanel` sits under them outside the form's save, because it acts on saved settings.

- [ ] **Step 5: Run the tests, check the texts and look at it**

Run: `pnpm i18n:extract && pnpm i18n:check && pnpm check:changed`
Expected: PASS. Render the block against a server of your own (`PB_PRINT_WRITE_HOSTS=127.0.0.1`), run the review rules of `better-design` on it, and look at it at phone width.

- [ ] **Step 6: Commit**

```bash
git add packages
git commit -m "feat(web): add compression and repack to the Storage settings"
```

### Task 7: Documentation

**Files:**
- Create: `docs/deployment/raspberry-pi.md`
- Modify: `docs/deployment/file-storage.md`, `docs/deployment/docker-compose.md`, `docs/api/events.md`

- [ ] **Step 1: Write the pages**

`file-storage.md`: the two settings in its table; a section on Repack and on going back to an older version, in the order the spec's section 7 gives; a note under nginx that compressed files go through the server. `events.md`: a row for `file_repack_changed`.

`raspberry-pi.md`: the arm64 images, the volume and the database on an SSD (moved from "Hardware" in `file-storage.md`, which links to the new page) and `gcodeCompressLevel` at 9, with the sizes from the spec's table. It states no speed on a Raspberry Pi: nobody has measured one. `docker-compose.md` links to it.

Use the `humanizer` and `avoid-ai-writing` skills on the prose.

- [ ] **Step 2: Check and commit**

Run: `pnpm lint`
Expected: PASS.

```bash
git add docs
git commit -m "docs: describe gcode compression and add a Raspberry Pi page"
```

### Final check

- [ ] Run `pnpm check` once, with every commit in. Expected: PASS.
- [ ] Run `pnpm docker:check`, because nginx now leaves compressed files to the server. Expected: PASS.
- [ ] On a copy of the farm's files, run Repack on a server of your own and confirm that the stored size drops and a version downloads byte for byte. Stop that server with SIGTERM.
