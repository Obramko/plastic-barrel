# File storage Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One storage layer for every file the manager keeps: bytes addressed by SHA-256 in a `disk` or
`database` backend, a table of who uses each file, deletion when nothing does, streaming upload and
delivery, and the move of printer pictures and configuration backups onto it.

**Architecture:** The layer lives in `packages/db/src/files/`: `FileStore` over two backends
(`DiskBackend`, `DatabaseBackend`), a metering stream that hashes, counts and checks the first bytes, and
an in-process lock per hash. It imports nothing about printers; kinds (`IMAGE_KIND`, `CONFIG_KIND`) are
declared by the code that owns them. Fastify helpers (`receiveUpload`, `sendStored`) live in
`packages/api/src/files.ts`. Migrations copy the old tables into the new ones and repoint the foreign
keys first; dropping the old tables is the very last task.

**Tech Stack:** TypeScript on Node 24, Kysely on PostgreSQL, Fastify 5, `@fastify/busboy` for multipart,
vitest, React Aria Components and Lingui in the web app.

**Spec:** `docs/superpowers/specs/2026-10-30-file-storage-design.md` (backlog F21, main design 4.6.1).

## Global Constraints

- All earlier constraints apply: Node 24, exact dependency versions, Biome, tests first, cats in examples,
  the AI disclosure trailer, `describeTable` for every new table and column, `pnpm docs:schema` after a
  migration change, `pnpm api:generate` after an API change, Lingui `en` and `uk` (the Ukrainian UI uses
  «ви»), every route declares `config.permission`.
- Package sources never call `Date.now()` or `new Date()`; time comes from a `Clock`.
- A file is its bytes, addressed by SHA-256, 64 lowercase hex characters. The same bytes are stored once.
- Nothing holds a whole file in memory, except the `database` backend (up to 16 MiB) and the `config`
  kind's check (up to 1 MiB).
- Layout under `PB_FILES_DIR`: `blobs/ab/cd/<sha256>` and `tmp/`, on the same volume.
- Grace for unused files: `FILE_GRACE_MS = 3_600_000` (one hour), a constant in code. Cleanup every hour.
- Error codes and statuses: `file_too_large` 413, `file_type_not_allowed` 415, `storage_full` 507,
  `file_missing` 410.
- `Cache-Control` of stored files: `private, max-age=31536000, immutable`. `ETag` is the quoted hash.
- Consumer strings: `printer`, `printer_model` (role `photo`), `config_version` (role `content`).
- Migrations take the next free numbers on `main`: `0027` to `0030`. Other branches running tonight may
  take the same numbers; renumber at merge.
- The old tables `images` and `config_blobs` stay readable until the last task, and are dropped only after
  a check that every row has its copy.

## Rulings

Calls made without the owner; each names what it costs if it is wrong.

1. **Where the layer lives.** In `@plastic-barrel/db` (`src/files/`) and `@plastic-barrel/api`
   (`src/files.ts`), not a new package: the layer needs the database types, and the migrations need its
   layout. Cost if wrong: moving a folder into a package later, mechanical.
2. **Setting names.** `fileBackendImage`, `fileBackendConfig` (choice `disk` | `database`) and
   `fileReserveMiB` (0 to 1 048 576, default 1024), farm only, instead of `fileBackend.<kind>`: every
   setting key is a plain identifier used as a TypeScript key and a JSON field. Cost: a rename before the
   first release.
3. **No `gcode` kind and no `fileBackendGcode` yet.** M2b owns the `gcode` kind and adds its setting with
   it, as the spec says for `gcodeMaxMiB`. Cost: none; M2b adds two lines.
4. **Order.** The copy migrations come before the consumers switch, because the consumer columns must
   point at `stored_files` before any code writes there; the drop of the old tables is the last task. A
   task that copies never deletes. Cost: none.
5. **Migrations do not import the storage layer.** The picture copy writes `blobs/` with its own small
   writer, so a later change of the layer cannot change what an old migration does. Cost: a few lines of
   duplicated path code.
6. **`PB_FILES_DIR` in migrations** comes through `MigrateOptions.filesDir`. The picture migration stops
   without it only when there are pictures to move; an empty database migrates without it (tests,
   `pnpm docs:schema`). The server itself always requires it. Cost: none for a farm, which always sets it.
7. **The `config` kind's check reads the whole file** (`headBytes` equals the 1 MiB limit), so "no NUL
   byte, valid UTF-8" holds for all of it. Cost: up to 1 MiB in memory per config upload.
8. **The picture route checks the use.** `GET /api/images/:id` answers 404 unless the hash is used as a
   `photo` by a `printer` or `printer_model`, so it cannot serve another consumer's file. Cost: one query
   per picture, cached by the browser for a year.
9. **Upload errors follow the spec.** Picture uploads answer 415 `file_type_not_allowed` and 413
   `file_too_large` instead of 400 `invalid_image`. `invalid_image` stays in `ERROR_CODES` and the web
   catalog, since codes are never removed. Cost: a client that matched on 400 sees 415; no client
   outside this repository exists yet.
10. **Multipart** takes the first file part of the form and ignores other fields. Cost: none today; M2b's
    slicer upload may need a named field, an option to add then.
11. **Reserve check.** Before streaming, when the request has a `Content-Length`, and again after
    staging: the free space left must stay at or above the reserve. Cost: none.
12. **nginx and a deployment `docker-compose.yml` are not built.** The repository has no deployment
    compose file or image yet. This plan writes the documentation with the exact nginx configuration and
    the code for `accel` delivery; shipping the compose file comes with the first image. Cost: the spec's
    "ships with nginx from day 1" waits for the image.
13. **ADR.** A new ADR 0014 records the storage layer. ADR 0012 decided two things (catalog sources and
    pictures in PostgreSQL); only the second changes, so 0012 gets
    `Status: Accepted · Pictures superseded by 0014`. Cost: none.

## Review Focus

1. A client that drops the connection in the middle of an upload: no file in `tmp/` or `blobs/`, no row
   (Task 5, test `aborted upload leaves nothing`).
2. Two uploads of the same bytes at the same time: one row, one blob, both succeed (Task 5, test
   `concurrent puts of the same bytes`).
3. A picture used by two printers is replaced on one: the other keeps it (Task 9, test
   `replacing one printer's photo keeps the other's`).
4. A `Range` header that is malformed, has several ranges, or starts past the end: malformed and
   multi-range answer 200 with the whole file, past the end answers 416 (Task 6).
5. A volume that came back empty after a restart: pictures answer 410 `file_missing`, not 500, and the
   upload of the same bytes repairs them (Tasks 5 and 9).

---

### Task 1: ADR 0014 for the storage layer

**Delegate:** sonnet — prose from the spec, no code; reviewed against the ADR format.

**Files:**
- Create: `docs/adr/0014-file-storage-layer.md`
- Modify: `docs/adr/0012-printer-catalog-sources.md` (status line only), `docs/adr/README.md` (table row)

- [ ] **Step 1:** Write ADR 0014 in the format of `docs/adr/README.md`: title "Files are stored once by
  content in pluggable backends", `Status: Accepted · Date: 2026-10-31 · Spec: 4.6.1, 3.2c, 4.15`, then
  Context (pictures and config copies in PostgreSQL, gcode coming, Raspberry Pi with 50 printers),
  Decision (spec sections "The choice", 1, 2, 5, 6, 9 in short) and Consequences (photos move to the
  volume, the volume must be backed up after `pg_dump`, `PB_FILES_DIR` becomes required, nginx sends
  files). One page at most.
- [ ] **Step 2:** Change only the status line of 0012 to `Status: Accepted · Date: 2026-10-27 · Pictures
  superseded by [0014](0014-file-storage-layer.md) · Spec: ...` (keep the spec list) and add the 0014 row
  to the README table.
- [ ] **Step 3:** Run the `humanizer` and `avoid-ai-writing` checks over the new text; `pnpm lint`.
- [ ] **Step 4:** Commit `docs(adr): record the file storage layer`.

### Task 2: Storage primitives

**Delegate:** sonnet — self-contained stream and lock code with exact tests; nothing touches stored data.

**Files:**
- Create: `packages/db/src/files/errors.ts`, `kind.ts`, `meter.ts`, `lock.ts`, and `meter.test.ts`,
  `lock.test.ts` next to them

**Interfaces:**
- Produces:
  - `type FileErrorCode = 'file_too_large' | 'file_type_not_allowed' | 'storage_full' | 'file_missing'`
  - `class FileStorageError extends Error { readonly code: FileErrorCode; readonly details: Record<string, number | string>; constructor(code, message, details = {}) }`
  - `type BackendName = 'disk' | 'database'`
  - `interface FileKind { readonly name: string; readonly maxBytes: number; readonly headBytes: number; detect(head: Uint8Array): string | null; readonly defaultBackend: BackendName }`
    (`detect` gets the first `headBytes` bytes, fewer only when the file is shorter; it returns the media
    type or null to refuse)
  - `interface Metered { sha256: string; size: number; mediaType: string }`
  - `class FileMeter extends Transform { constructor(kind: FileKind, maxBytes?: number); get result(): Metered }`
    (`result` throws before the stream ended)
  - `class KeyedLock { run<T>(key: string, task: () => Promise<T>): Promise<T> }`

- [ ] **Step 1: Failing tests.** `meter.test.ts`, with a test kind `catToy` (`headBytes: 4`, accepts
  bytes starting with `MEOW`, `maxBytes: 10`):
  - passes the bytes through unchanged and `result` is `{ sha256: <sha256 of the bytes>, size, mediaType }`;
  - `MEOW` split over chunks of one byte still detects;
  - a file shorter than `headBytes` (`MEO`) calls `detect` with 3 bytes and is refused;
  - bytes starting `WOOF` fail the stream with `FileStorageError` `file_type_not_allowed` before any byte
    is pushed downstream;
  - 11 bytes fail with `file_too_large` and `details.limitBytes === 10`; the 11th byte is never pushed;
  - `new FileMeter(kind, 20)` lets 15 bytes through (a raised limit).
  `lock.test.ts`: two tasks on the same key run one after the other (record start and end order); tasks on
  different keys overlap; a rejected task releases the key; the map of keys is empty afterwards.
- [ ] **Step 2:** `pnpm vitest run packages/db/src/files` — FAIL (modules missing).
- [ ] **Step 3:** Implement. The meter holds back chunks until it has `headBytes` (or the end), calls
  `detect` once, then pushes the held chunks and passes the rest straight through, hashing with
  `node:crypto` and counting as it goes.
- [ ] **Step 4:** Tests PASS; `pnpm lint`, `pnpm typecheck`.
- [ ] **Step 5:** Commit `feat(db): add file metering stream and per-hash lock`.

### Task 3: Storage tables

**Delegate:** sonnet — a new migration that only creates empty tables, with descriptions from the spec.

**Files:**
- Create: `packages/db/src/migrations/0027-stored-files.ts`
- Modify: `packages/db/src/migrations.ts`, `packages/db/src/database.ts`, `docs/schema.md` (generated)
- Test: `packages/db/src/files/tables.test.ts`

**Interfaces:**
- Produces tables and Kysely types `StoredFilesTable`, `FileUsageTable`, `StoredFileBytesTable` in
  `Database` as `stored_files`, `file_usage`, `stored_file_bytes`:
  - `stored_files`: `sha256 text primary key check (sha256 ~ '^[0-9a-f]{64}$')`, `backend text not null
    check (backend in ('disk','database'))`, `size_bytes bigint not null`, `media_type text not null`,
    `created_at timestamptz not null`, `touched_at timestamptz not null`.
  - `file_usage`: `sha256 text not null references stored_files on delete restrict`, `consumer text not
    null`, `ref_id text not null`, `role text not null`, `created_at timestamptz not null default now()`,
    primary key `(sha256, consumer, ref_id, role)`, index `file_usage_ref_idx (consumer, ref_id)`.
  - `stored_file_bytes`: `sha256 text primary key references stored_files on delete cascade`, `bytes
    bytea not null`.
  - `size_bytes` is read as a string by `pg`; the Kysely type is `string` for reads and the repository
    converts with `Number`.

- [ ] **Step 1: Failing test** `tables.test.ts`: on a test database, inserting a `stored_files` row and two
  `file_usage` rows works; inserting the same use twice with `on conflict do nothing` keeps two rows;
  deleting the `stored_files` row while a use exists throws a foreign key error; deleting it after the
  uses go removes its `stored_file_bytes` row too; a `sha256` of `CAFE` is refused by the check.
- [ ] **Step 2:** Run it — FAIL (no such table).
- [ ] **Step 3:** Write the migration with `describeTable` for both tables and every column, using the
  spec's section 1 wording; `down` drops the three tables. Register it in `migrations.ts`.
- [ ] **Step 4:** Test PASS; `pnpm docs:schema`; `pnpm typecheck`.
- [ ] **Step 5:** Commit `feat(db): add tables for stored files and their uses` with `docs/schema.md`.

### Task 4: Disk and database backends

**Delegate:** sonnet — mechanical file and SQL code against an exact interface; the deciding of what to
delete stays in Task 5, so a bug here deletes nothing on its own.

**Files:**
- Create: `packages/db/src/files/backend.ts`, `disk.ts`, `database-backend.ts`, `disk.test.ts`,
  `database-backend.test.ts`

**Interfaces:**
- Consumes: Task 2 (`FileStorageError`, `BackendName`), Task 3 tables.
- Produces:
  - `interface ByteRange { start: number; end: number }` (inclusive, as HTTP)
  - `type Delivery = { kind: 'stream' } | { kind: 'accel'; path: string }`
  - `interface StagedFile { commit(sha256: string, trx: Kysely<Database>): Promise<void>; discard(): Promise<void> }`
  - `interface StorageBackend { readonly name: BackendName; stage(source: Readable): Promise<StagedFile>; has(sha256: string): Promise<boolean>; open(sha256: string, range?: ByteRange): Promise<Readable>; delivery(sha256: string): Delivery; delete(sha256: string): Promise<void>; space(): Promise<{ totalBytes: number; freeBytes: number } | null> }`
  - `class DiskBackend implements StorageBackend { constructor(options: { dir: string; accelPrefix?: string | null; statfs?: (path: string) => Promise<{ bavail: number; blocks: number; bsize: number }>; tempStream?: (path: string) => Writable }); prepare(): Promise<void>; blobPath(sha256: string): string }`
  - `class DatabaseBackend implements StorageBackend { constructor(db: Kysely<Database>, options?: { maxBytes?: number }) }` with `DATABASE_BACKEND_MAX_BYTES = 16 * 1024 * 1024`
- Behaviour that the tests pin:
  - `stage` errors propagate from the source stream after the temporary data is gone.
  - Disk `commit` `fsync`s the temporary file, creates `blobs/ab/cd/`, and renames into
    `blobs/ab/cd/<sha256>`; `trx` is unused. Database `commit` inserts into `stored_file_bytes` with
    `on conflict (sha256) do update set bytes = excluded.bytes`; the caller has inserted the
    `stored_files` row in the same `trx` first.
  - `open` of absent bytes throws `FileStorageError('file_missing')`. Disk `open` uses
    `createReadStream(path, { start, end })`.
  - Disk `delivery` is `{ kind: 'accel', path: accelPrefix + 'ab/cd/<sha256>' }` when `accelPrefix` is
    set, else `{ kind: 'stream' }`. Database `delivery` is always `stream`.
  - Disk `delete` ignores `ENOENT`. Database `delete` deletes the bytes row.
  - Disk `space` comes from `statfs(dir)`: `freeBytes = bavail * bsize`, `totalBytes = blocks * bsize`.
    Database `space` is null.
  - A write that fails with `ENOSPC` removes the temporary file and throws `storage_full`.
  - `prepare` creates `blobs/` and `tmp/` and removes everything inside `tmp/`.

- [ ] **Step 1: Failing tests** in `disk.test.ts` (a `mkdtemp` folder per test): stage and commit puts the
  bytes at `blobs/ab/cd/<sha>` and leaves `tmp/` empty; discard leaves both empty; a source that errors
  midway leaves `tmp/` empty and rejects with that error; a `tempStream` whose write fails with
  `code: 'ENOSPC'` rejects with `storage_full` and leaves `tmp/` empty; `open` with `{ start: 2, end: 4 }`
  returns bytes 2 to 4; `open` of an unknown hash rejects with `file_missing`; `prepare` empties a
  `tmp/` that holds a stray file and keeps `blobs/`; `delivery` with and without `accelPrefix: '/_files/'`.
  In `database-backend.test.ts` (test database): stage, insert a `stored_files` row and commit in one
  transaction, `open` returns the bytes and a range; 16 MiB + 1 byte rejects with `file_too_large`;
  `delete` removes the bytes and `has` turns false.
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Tests PASS; `pnpm lint`, `pnpm typecheck`.
- [ ] **Step 5:** Commit `feat(db): add disk and database file backends`.

### Task 5: The file store

**Delegate:** strong — it decides when bytes are deleted and guards the races between storing and purging.

**Files:**
- Create: `packages/db/src/files/store.ts`, `packages/db/src/files/index.ts`, `store.test.ts`
- Modify: `packages/db/src/index.ts` (export the layer), `packages/db/src/test-db.ts` (add
  `createTestFiles`)

**Interfaces:**
- Consumes: Tasks 2 to 4.
- Produces:
  - `interface StoredFile { sha256: string; backend: BackendName; sizeBytes: number; mediaType: string; createdAt: Date; touchedAt: Date }`
  - `interface FileUse { sha256: string; consumer: string; refId: string; role: string }`
  - `interface UseFilter { consumer: string; refId: string | readonly string[]; role?: string }`
  - `interface FilePolicy { backendFor(kind: FileKind): Promise<BackendName | null>; reserveBytes(): Promise<number> }`
  - `interface FileStats { disk: { totalBytes: number; freeBytes: number } | null; backends: Array<{ backend: BackendName; files: number; bytes: number }>; consumers: Array<{ consumer: string; files: number; bytes: number }>; unused: number }`
  - `const FILE_GRACE_MS = 3_600_000`
  - `class FileStore { constructor(deps: { db: Kysely<Database>; backends: StorageBackend[]; clock: Clock; policy: FilePolicy }); put(source: Readable, kind: FileKind, options?: { maxBytes?: number; expectedBytes?: number }): Promise<StoredFile>; stat(sha256: string): Promise<StoredFile | null>; isUsed(sha256: string, filter: { consumers: readonly string[]; role?: string }): Promise<boolean>; open(file: StoredFile, range?: ByteRange): Promise<Readable>; delivery(file: StoredFile): Delivery; attach(trx: Kysely<Database>, use: FileUse): Promise<void>; detach(trx: Kysely<Database>, filter: UseFilter): Promise<string[]>; purge(hashes: readonly string[]): Promise<number>; cleanup(): Promise<number>; startCleanup(onError: (error: unknown) => void, everyMs?: number): () => void; stats(): Promise<FileStats> }`
  - `createTestFiles(db: Kysely<Database>, options?: { clock?: Clock; policy?: Partial<FilePolicy> }): Promise<{ files: FileStore; disk: DiskBackend; dir: string; remove(): Promise<void> }>` in `test-db.ts` (disk in a `mkdtemp` folder, policy from the kind's default backend and a reserve of 0, free space reported as plenty)
- `put`, in order (spec section 4): check `expectedBytes` against the reserve when the target is `disk`;
  stage through `FileMeter` into the backend that `policy.backendFor(kind) ?? kind.defaultBackend`
  names; check free space against the reserve for `disk`; under the hash lock, read the row: when it
  exists and its backend `has` the bytes, discard and set `touched_at`; when it exists without bytes,
  commit into the row's backend if the row's backend is the target, otherwise commit into the target and
  set the row's `backend` to it; when no row exists, insert the row and commit, in one transaction
  (`touched_at` and `created_at` from the clock). On any error, discard.
- `purge`: for each hash under its lock, `delete from stored_files where sha256 = $1 and touched_at <
  now - grace and not exists (select 1 from file_usage ...) returning backend`, committed; then the
  backend's `delete`. A foreign key error (`23503`, a consumer column still points at the file) skips
  the hash. Returns how many were deleted.
- `cleanup` selects every hash without a use and older than the grace, and purges them.

- [ ] **Step 1: Failing tests** in `store.test.ts` (test database, `FakeClock`, kind `catToy` from Task 2's
  shape with `defaultBackend: 'disk'`):
  - `same bytes twice`: one row, one blob, the second `touchedAt` is the later clock time;
  - `concurrent puts of the same bytes`: `Promise.all` of two puts gives one row and one blob;
  - `aborted upload leaves nothing`: a source that errors after some bytes leaves `tmp/` and `blobs/`
    empty and no row;
  - `size limit crossed midway`: a 2 MiB stream for a 1 MiB kind rejects `file_too_large`, nothing left;
  - `backend from policy`: a policy answering `database` stores into `stored_file_bytes`;
  - `existing content stays where it is`: bytes stored on `database`, then put again with the policy on
    `disk`, keep `backend = 'database'` and write no blob;
  - `missing bytes are repaired`: delete the blob by hand, `open` rejects `file_missing`, put again,
    `open` gives the bytes;
  - `reserve`: free space reported 10 MiB with a reserve of 10 MiB refuses a 1-byte file with
    `storage_full` (`details.freeBytes`, `details.neededBytes`); `expectedBytes` over the free space
    refuses before staging (the source is never read);
  - `detach then purge`: attach, detach in a transaction returns `[sha]`; purge right away keeps it (grace);
    clock + 61 min, purge deletes row and blob and returns 1;
  - `a file stored again within the hour survives purge` and `cleanup` deletes it after the hour;
  - `purge skips a file a consumer column still points at`: a table in the test with a foreign key to
    `stored_files`, no usage row: purge returns 0 and the row stays;
  - `attach twice is one use`; `isUsed` with matching and non-matching consumers;
  - `stats`: two files on two backends, one used by two consumers, one unused;
  - `memory stays flat`: put 64 MiB from a generator that reuses one 64 KiB buffer, sampling
    `process.memoryUsage()` (`heapUsed + arrayBuffers`) every chunk; the peak grows by less than 32 MiB;
    then read it back through `open` with the same sampling.
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3:** Implement `FileStore` and `createTestFiles`; export the layer from `index.ts`.
- [ ] **Step 4:** Tests PASS; `pnpm lint`, `pnpm typecheck`.
- [ ] **Step 5:** Commit `feat(db): add the file store`.

### Task 6: Upload and delivery over HTTP, server wiring

**Delegate:** sonnet — Fastify plumbing and header handling against exact tests; nothing here deletes.

**Files:**
- Create: `packages/api/src/files.ts`, `packages/api/src/files.test.ts`
- Modify: `packages/api/package.json` (add `"@fastify/busboy": "3.2.4"`), `packages/api/src/errors.ts`
  (four codes in a new "Files" group), `docs/api/errors.md`, `packages/api/src/config.ts` and its test
  (`filesDir`, `filesAccelPrefix`), `packages/api/src/main.ts`, `packages/api/src/app.ts` (`files:
  FileStore` in `AppDeps`), `packages/api/src/test-app.ts` (`files` in `TestApp`, removed on `close`),
  `packages/db/src/migrations.ts` (`MigrateOptions.filesDir?: string`, passed on to migrations that take
  it, and `migrateTo(db, name, options?)`)

**Interfaces:**
- Consumes: Task 5.
- Produces:
  - `registerUploadParsers(app: FastifyInstance, mediaTypes: readonly string[]): void` — for those types
    and `multipart/form-data`, the body is the request stream, unread.
  - `receiveUpload(request: FastifyRequest, files: FileStore, kind: FileKind, options?: { maxBytes?: number }): Promise<StoredFile>`
    — raw body or the first file part of a multipart form; passes `Content-Length` of a raw body as
    `expectedBytes`.
  - `sendStored(request: FastifyRequest, reply: FastifyReply, files: FileStore, file: StoredFile, options?: { downloadName?: string }): Promise<FastifyReply>`
  - `sendFileError(reply: FastifyReply, error: FileStorageError): FastifyReply` — status from the
    Global Constraints, body `fail(code, message)`.
  - `ServerConfig.filesDir: string` (required, problem text `PB_FILES_DIR is not set: point it at the
    folder for stored files, such as a mounted volume`), `ServerConfig.filesAccelPrefix: string | null`
    (must start and end with `/` when set).
- `sendStored` rules: `ETag: "<sha256>"`; `If-None-Match` equal to it answers 304; `Cache-Control` from
  the constraints; `Content-Type` from `file.mediaType`; `Content-Disposition: inline` with
  `filename*=UTF-8''<encoded name>` when `downloadName` is given; `Accept-Ranges: bytes`. With `accel`
  delivery: no body, `X-Accel-Redirect: <path>`, and no own range handling (nginx does it). With
  `stream`: one range `bytes=a-b`, `bytes=a-` or `bytes=-n` answers 206 with `Content-Range`; a range
  past the end answers 416 with `Content-Range: bytes */<size>`; a malformed or multi-range header is
  ignored (200). `file_missing` from `open` answers 410 through `sendFileError`.
- Server start: `const disk = new DiskBackend({ dir: config.filesDir, accelPrefix: config.filesAccelPrefix })`,
  `await disk.prepare()`, `FileStore` with `DatabaseBackend` and a policy that reads the farm settings
  (Task 7 adds the keys; until then the policy returns null and a reserve of 1024 MiB), `migrateToLatest`
  with `filesDir`, `files.startCleanup(...)` stopped in `shutdown`.

- [ ] **Step 1: Failing tests** in `files.test.ts`, on a bare Fastify app with a test route over
  `createTestFiles`: raw upload stores and answers the sha; multipart upload with a text field before the
  file stores the file; an oversize raw upload answers 413 and leaves `tmp/` empty; a refused type answers
  415; `sendStored` answers 200 with ETag and cache header; `If-None-Match` answers 304; `bytes=2-4`
  answers 206 with `Content-Range: bytes 2-4/<size>`; `bytes=-3` and `bytes=5-`; `bytes=999-` answers
  416; `bytes=0-1,4-5` and `bytes=x` answer 200 with the whole file; with an accel prefix the answer has
  `X-Accel-Redirect: /_files/ab/cd/<sha>` and an empty body; a deleted blob answers 410 `file_missing`.
  `config.test.ts`: missing `PB_FILES_DIR` is a problem; `PB_FILES_ACCEL_PREFIX=_files` is a problem.
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3:** Implement; wire `main.ts`, `app.ts`, `test-app.ts`; document the codes in
  `docs/api/errors.md`.
- [ ] **Step 4:** `pnpm vitest run packages/api` PASS; `pnpm api:generate`; `pnpm typecheck`.
- [ ] **Step 5:** Commit `feat(api): stream uploads into the file store and send stored files`.

### Task 7: Storage settings

**Delegate:** sonnet — follows the existing settings registry and farm settings form; UI reviewed by the
lead with `better-design`.

**Files:**
- Modify: `packages/core/src/settings.ts` and test, `packages/api/src/routes/settings.ts` and test,
  `packages/api/src/main.ts` and `test-app.ts` (policy from settings),
  `packages/web/src/features/settings/FarmSettingsView.tsx`, `Settings.test.tsx`, the locale catalogs,
  `packages/sdk` (generated)

**Interfaces:**
- Produces settings `fileBackendImage: 'disk' | 'database'` (default `disk`), `fileBackendConfig`
  (default `database`), `fileReserveMiB` (integer 0 to 1048576, default 1024), all `scopes: ['farm']`,
  and `FILE_BACKENDS = ['disk', 'database'] as const` in core.
- Policy: `backendFor(kind)` maps `image` to `fileBackendImage`, `config` to `fileBackendConfig`, other
  kinds to null; `reserveBytes()` is `fileReserveMiB * 1024 * 1024`. Both read the effective farm
  settings at call time.

- [ ] **Step 1: Failing tests:** core settings test for the three definitions and bounds; api settings
  test that `PUT /api/settings/farm` accepts `{ fileBackendImage: 'database' }` and refuses `'s3'`; a test
  that a picture uploaded after setting `fileBackendImage: 'database'` is stored with
  `backend = 'database'`; web test that the farm settings page shows a "Storage" block with both choices
  and the reserve, says that the backend applies to new files only, and saves a change.
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3:** Implement. Copy, English: block title "Storage"; "Where new pictures are stored", "Where
  new configuration backups are stored", choices "On the disk" / "In the database", help "Applies to new
  files only. Files already stored stay where they are."; "Free space to keep", help "Uploads are refused
  when the disk would have less free space than this, so the database and logs never run out of room.";
  unit MiB. Ukrainian on «ви», in the catalog's existing terms. `pnpm i18n:extract`, fill `uk`.
- [ ] **Step 4:** Tests PASS; `pnpm i18n:check`; `pnpm api:generate`.
- [ ] **Step 5:** Commit `feat: choose where new files are stored`.

### Task 8: Configuration backups on the file store

**Delegate:** strong for the migration (moves existing backups); sonnet for the repository and routes
after the migration is reviewed.

**Files:**
- Create: `packages/db/src/migrations/0028-config-files.ts`, `packages/db/src/migrations/config-files.test.ts`
- Modify: `migrations.ts`, `database.ts`, `packages/db/src/config-backups.ts` and test,
  `packages/db/src/printers.ts` (`delete` detaches), `packages/api/src/routes/config-backups.ts` and
  test, `main.ts`, `test-app.ts`, `docs/schema.md`

**Interfaces:**
- Produces `CONFIG_KIND: FileKind` in `config-backups.ts` (`name: 'config'`, `maxBytes` and `headBytes`
  `CONFIG_FILE_MAX_BYTES`, `detect`: no NUL byte and valid UTF-8 → `text/plain; charset=utf-8`,
  `defaultBackend: 'database'`); `new ConfigBackupRepository(db, files)`; `new PrinterRepository(db,
  secretKey, files)`.
- Migration `0028-config-files` up, in one transaction (Kysely runs pending migrations in one):
  insert into `stored_files` one row per distinct `config_blobs.sha256` (`backend 'database'`,
  `size_bytes = octet_length(convert_to(content, 'UTF8'))`, `media_type 'text/plain; charset=utf-8'`,
  times `now()`), insert `stored_file_bytes` from the same content, then check that
  `encode(sha256(bytes), 'hex') = sha256` for every row and raise with the count otherwise; drop
  `config_versions_blob_fkey`, add `config_versions_sha256_fkey (sha256) references stored_files on
  delete restrict`; insert a `file_usage` row (`config_version`, `id::text`, `content`) for every version
  with a hash; update the `describeTable` text of `config_versions.sha256`. `config_blobs` stays.
  Down: insert into `config_blobs` from versions joined with `stored_file_bytes` the rows it lacks
  (`convert_from(bytes, 'UTF8')`), restore the old foreign key, delete the moved rows from the new tables.
- Repository: `save` puts each distinct content (`Readable.from([Buffer.from(content)])`, `CONFIG_KIND`)
  before its transaction and checks the returned hash equals the version's; in the transaction inserts
  versions returning ids, attaches each, prunes with `returning id`, detaches the pruned ids; after
  commit `purge`. `version` reads the content through `files.open` (a `file_missing` propagates).
  `PrinterRepository.delete` detaches the printer's `config_version` uses and its `photo` in the
  transaction before the delete, and purges after.
- Routes: a `FileStorageError` from `version` or the diff answers through `sendFileError` (410).

- [ ] **Step 1: Failing tests:** migration test (database at `0027`, insert two printers with the same
  `printer.cfg` content and versions, migrate to `0028`): one `stored_files` row for the shared content,
  bytes equal, usage rows per version, `config_blobs` still there; a forged blob whose hash does not
  match makes the migration fail and leaves the database at `0027`; down and up again give the same
  result. Repository tests: two printers sharing content share one row; pruning past `keep` releases the
  content no version uses (after the grace); deleting a printer removes its versions' files and its
  photo's use, and nothing else (`Deleting a printer` test from spec 13); a config backup refused for
  `storage_full` rejects `save`. Route test: a version whose bytes are gone answers 410 `file_missing`.
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3:** Implement the migration (lead), then the repository, `PrinterRepository` and routes.
- [ ] **Step 4:** Tests PASS; `pnpm docs:schema`; `pnpm check`.
- [ ] **Step 5:** Commit `feat: keep configuration backups in the file store`.

### Task 9: Pictures on the file store

**Delegate:** strong — the migration writes every existing picture to the volume and verifies it; the
route and repository changes follow it in the same task.

**Files:**
- Create: `packages/db/src/migrations/0029-image-files.ts`, `packages/db/src/migrations/image-files.test.ts`
- Modify: `migrations.ts`, `database.ts`, `packages/db/src/images.ts` (keeps `detectImageType` and
  `IMAGE_MEDIA_TYPES`, gains `IMAGE_KIND`, loses `ImageRepository`) and test,
  `packages/db/src/printers.ts`, `packages/db/src/printer-models.ts` and tests,
  `packages/api/src/images.ts` (removed), `packages/api/src/catalog.ts`,
  `packages/api/src/routes/images.ts`, `printers.ts`, `printer-models.ts` and tests, `app.ts`,
  `main.ts`, `test-app.ts`, `packages/web/src/app/api.ts` (messages for the four new codes),
  `docs/schema.md`, `packages/sdk` (generated)

**Interfaces:**
- Produces `IMAGE_KIND: FileKind` (`name: 'image'`, `maxBytes: 5 * 1024 * 1024`, `headBytes: 12`,
  `detect: detectImageType`, `defaultBackend: 'disk'`); `new PrinterModelRepository(db, files)`;
  `setPhoto(id, sha256 | null)` and `setModelImage(id, sha256 | null, now)` attach the new and detach
  the old in their transaction and purge after; `deleteModel` detaches; `importModel` attaches and
  detaches when it sets a picture.
- Migration `0029-image-files(db, { filesDir })` up: when `images` has rows and `filesDir` is missing,
  throw `PB_FILES_DIR must be set to move the pictures out of the database` before any change; for each
  image, in batches of 100: write `bytes` to `<filesDir>/tmp/<random>`, `fsync`, rename to
  `blobs/ab/cd/<id>` unless it is there, read it back and compare its SHA-256 with `id` (throw on a
  mismatch); insert `stored_files` (`backend 'disk'`, size, media type, `created_at` and `touched_at` =
  `images.created_at`); add `file_usage` rows for `printers.image_id` (`printer`, `photo`) and
  `printer_models.image_id` (`printer_model`, `photo`); drop the two foreign keys to `images` and add
  them to `stored_files` (`on delete restrict`); update the column descriptions. `images` stays.
  Down: insert into `images` the used hashes it lacks, reading each blob from `filesDir` (skip and
  report through `warn` what cannot be read), restore the foreign keys, delete the moved rows.
- Routes: uploads call `receiveUpload(request, deps.files, IMAGE_KIND)` and answer `sendFileError` on a
  `FileStorageError`; `GET /api/images/:id` answers 404 `image_not_found` unless `files.isUsed(id, {
  consumers: ['printer', 'printer_model'], role: 'photo' })`, otherwise `sendStored`.

- [ ] **Step 1: Failing tests:** migration test (database at `0028`, three pictures, one used by two
  printers, one by a model, one by nothing): after `0029` with a temp `filesDir` every blob exists with
  the right hash, usage rows match, foreign keys refuse deleting a used `stored_files` row; running
  without `filesDir` throws and changes nothing; a crash simulated by a blob already in `blobs/` and a
  stray file in `tmp/` still migrates; an empty database migrates without `filesDir`. Route tests:
  upload a photo and fetch it (ETag, cache header); `replacing one printer's photo keeps the other's`;
  an SVG upload answers 415; a 6 MB upload answers 413; the hash of a config file through
  `/api/images/:id` answers 404; a picture whose blob is gone answers 410; catalog import attaches the
  model's picture and a re-import with a new picture releases the old one.
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3:** Implement the migration (lead), then repositories, catalog and routes; remove
  `ImageRepository` and its tests (their detection checks move to `images.test.ts` for `IMAGE_KIND`).
- [ ] **Step 4:** Tests PASS; `pnpm docs:schema`; `pnpm api:generate`; `pnpm i18n:extract` and fill
  `uk`; `pnpm check`.
- [ ] **Step 5:** Commit `feat: keep printer pictures in the file store`.

### Task 10: Drop the old tables

**Delegate:** strong — it deletes the original copies of every picture and backup.

**Files:**
- Create: `packages/db/src/migrations/0030-drop-old-file-tables.ts`, test in
  `packages/db/src/migrations/drop-old-file-tables.test.ts`
- Modify: `migrations.ts`, `database.ts` (remove `ImagesTable`, `ConfigBlobsTable`), `docs/schema.md`

**Interfaces:**
- Up: check that every `images.id` has a `stored_files` row whose bytes exist (a blob file of the same
  size under `filesDir` for `disk`, a `stored_file_bytes` row for `database`) and every
  `config_blobs.sha256` has a `stored_file_bytes` row with the same content; on any gap, throw with the
  count and change nothing. Then drop `config_blobs` and `images`. Needs `filesDir` only when `images`
  has rows.
- Down: recreate both tables as `0010` and `0018` made them (columns, checks, descriptions) and fill them
  from the new tables as `0028` and `0029` down do; then those migrations' down can run.

- [ ] **Step 1: Failing tests:** with data migrated to `0029`, `0030` drops both tables; with one blob
  removed by hand, `0030` throws and both tables are still there; down to `0027` and up again keeps every
  picture and backup readable.
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Tests PASS; `pnpm docs:schema`; `pnpm check`.
- [ ] **Step 5:** Commit `feat(db): drop the old picture and backup tables`.

### Task 11: Deployment documentation

**Delegate:** sonnet — prose from spec section 9, checked with `humanizer` and `avoid-ai-writing`.

**Files:**
- Create: `docs/deployment/file-storage.md`
- Modify: `CONTRIBUTING.md` (`PB_FILES_DIR=.local-data/files` in the `server.env` example, a line on
  `PB_FILES_ACCEL_PREFIX`), `README.md` if it lists environment variables

- [ ] **Step 1:** Write the page: the two variables, the volume layout, the exact nginx configuration and
  compose snippet of spec section 9, why `internal` and the read-only mount matter, the CPU test of a
  correct setup, SSD advice for a Raspberry Pi with 50 printers, other proxies, and backups (`pg_dump`
  first, then the volume). State that the repository does not ship a deployment compose file yet.
- [ ] **Step 2:** `pnpm lint`; the private terms check.
- [ ] **Step 3:** Commit `docs: describe file storage deployment`.

### Task 12: Final check

**Delegate:** strong — the gate.

- [ ] **Step 1:** `pnpm check` green; record the summary line in the ledger.
- [ ] **Step 2:** `grep -rn "ImageRepository\|config_blobs" packages --include=*.ts` finds only the old
  migrations and the `0028` to `0030` migrations.
