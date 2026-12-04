# File storage: design

Status: designed with the owner on 2026-10-30. Not built. It is backlog item {12.4aj} of the main design
(`2026-10-25-farm-manager-design.md`, backlog F21) and replaces the one-line plan in 4.6.1 there. It is
the foundation that M2b (gcode files, analysis, distribution, print start) builds on.

Today the manager keeps printer pictures and photos as bytes in PostgreSQL (`images`, 3.2c and ADR 0012)
and the copies of printer configuration files as text in PostgreSQL (`config_blobs`, 4.15). Spec 4.6.1
promises a content-addressed volume for everything else and ADR 0012 says the pictures can move there.
This design builds that layer once, so that gcode files, thumbnails, the printer history and the health
page's disk usage all use the same thing, and moves the two existing users onto it.

Values the owner did not rule on are marked **[default]** and listed in section 14.

## The choice

1. A file is its bytes, addressed by their SHA-256. The same bytes are stored once, whoever uses them.
2. The database knows every stored file (`stored_files`) and who uses it (`file_usage`). This is the model
   Drupal calls `file_managed` and `file_usage`, with deduplication added.
3. Bytes live in a storage backend. There are two: `disk` (a volume) and `database` (a table). The
   interface lets more come, such as S3, without changing callers.
4. Each kind of file (`image`, `gcode`, `config`) has a farm setting that says which backend takes new
   files. Files already stored stay where they are.
5. A file nobody uses is deleted. There is no retention period.
6. The storage layer receives and sends files. It decides nothing about who may see them: every consumer
   owns its routes and permissions.
7. An optional front proxy sends the bytes. The default `docker-compose.yml` will ship with nginx doing
   that once it exists (backlog 12.4an).

## 1. The model

Two tables, both described through `describeTable` in the migration that creates them.

`stored_files`: one row per unique content.

| Column | Meaning |
|---|---|
| `sha256` | Primary key. SHA-256 of the bytes, 64 lowercase hex characters. |
| `backend` | Name of the backend that holds the bytes: `disk` or `database`. |
| `size_bytes` | Size in bytes (`bigint`). |
| `media_type` | Detected from the bytes, never taken from the client. |
| `created_at` | When the content was first stored. |
| `touched_at` | When the content was last stored or stored again. |

`file_usage`: who uses a file. One row is one use.

| Column | Meaning |
|---|---|
| `sha256` | The file. References `stored_files`, `on delete restrict`. |
| `consumer` | Which feature, for example `printer`, `printer_model`, `config_version`, `plate_version`. |
| `ref_id` | The row of that feature, as text. |
| `role` | What the file is to that row, for example `photo`, `content`, `original`, `thumbnail`. |
| `created_at` | When the use was registered. |

The primary key is `(sha256, consumer, ref_id, role)`, so registering the same use twice does nothing.
An index on `(consumer, ref_id)` finds all files of one thing.

A consumer table that points at a file keeps the hash in its own column with a foreign key to
`stored_files` (`on delete restrict`). The usage table is the index of who uses what and the thing the
cleanup reads; the foreign key is the safety net. If a consumer forgets to register a use, deleting the
file fails instead of destroying data.

Name, upload time and uploader are not file properties. The same bytes can be called
`cat-wand-handle.gcode` in one plate and `handle-v2.gcode` in another. The consumer keeps its own name.

Example: Mittens and Whiskers (two printers) get the same `scratching-post.png` as their photo. One
`stored_files` row, one file on the volume, two `file_usage` rows (`printer`, one per printer, role
`photo`). Whiskers' photo is replaced: its usage row goes, Mittens' stays, the file stays. Mittens' photo
is replaced too: no usage is left and the file is deleted.

## 2. Backends

A backend is an object with these capabilities. Nothing in it mentions gcode, pictures or printers.

- `put(stream)`: store the bytes, return `{ sha256, size }`. It hashes while it receives.
- `open(sha256, range?)`: a readable stream, or a typed `file_missing` error.
- `delivery(sha256)`: how the bytes can be sent (section 6).
- `delete(sha256)`: remove the bytes.
- `stats()`: total, free and used bytes where the backend can tell.

`disk`: files under `PB_FILES_DIR` (section 9).

`database`: the bytes go in a table `stored_file_bytes` (`sha256` primary key, references `stored_files`
`on delete cascade`, and `bytes bytea`). It writes the row and the bytes in one transaction. It refuses
objects above 16 MiB **[default]** with `file_too_large`, because a whole value is read into memory. It is
meant for small things. Reading very large objects without holding them in memory (PostgreSQL large
objects) is in the backlog.

`built` (added for {12.4bm}, December 2026): no bytes at all. A row of `built_files` names the source
file, a recipe and its argument, and `open` runs the source's plain bytes through the recipe, checking the
result against the file's hash at the end (`file_damaged` when they differ). The source cannot be deleted
while a built file needs it and goes with the last one when nothing else uses it. A recipe must give the
same bytes for good, so a recipe that changes takes a new name. The only recipe is `version-marker-1`, which
makes a plate version's marked copy from its original. `FileStore.build` records a built file,
`FileStore.share` turns a stored copy into one after checking the bytes, and repack, the health page's
backend totals and proxy delivery leave built files out.

One content lives in one backend. Which backend takes a new file is decided when the file is stored, by
the setting of its kind (section 3). If the same bytes are already stored, they stay where they are, even
when the setting of the kind now points elsewhere. This keeps one row per content, which keeps
deduplication and accounting simple. The cost: "thumbnails on the fast disk" is best-effort for content
that another kind stored first. That overlap is rare. Moving stored files between backends is in the
backlog.

## 3. Kinds and their policy

A kind is declared in the code of the feature that owns it, and passed to every `put`:

- its name (`image`, `gcode`, `config`);
- the largest size it accepts;
- a check of the first bytes that returns the media type or rejects the file;
- the backend it uses by default.

The kind is not stored with the file: the same bytes can be used by two kinds. Statistics are grouped by
backend and by consumer instead.

| Kind | Owner | Accepts | Largest **[default]** | Default backend |
|---|---|---|---|---|
| `image` | printers and models (3.2c), later thumbnails | PNG, JPEG, WebP, by signature; SVG is rejected | 5 MB, as today | `disk` |
| `config` | configuration backups (4.15) | text without NUL bytes, valid UTF-8 | 3 MiB: 1 MiB read, with each invalid byte decoded to a 3-byte U+FFFD | `database` |
| `gcode` | M2b | defined by M2b | 512 MiB | `disk` |

A farm setting per kind (in Farm settings, a new "Storage" block) picks the backend for new files:
`fileBackendImage` and `fileBackendConfig`, flat names like every other setting. The block says in
words that it applies to new files only. Whoever can change farm settings can change it. A farm can raise a kind's size limit by a setting that the owner of the kind adds
(M2b adds `gcodeMaxMiB` for gcode). The storage layer only supplies the mechanism: it counts bytes while
receiving and stops the upload when the limit is crossed, before anything reaches `blobs/`.

## 4. Storing a file

`receiveUpload(request, kind)` reads the request body as a stream. It accepts a raw body and multipart.
A file too large for one request behind a proxy arrives in parts through an upload session instead
(`2026-11-14-upload-sessions-design.md`); its finished bytes then go through `put` the same way.
It never holds the file in memory: on a Raspberry Pi with 50 printers that is a requirement, and a test
checks that memory stays flat for a large upload.

1. Stream the body into `tmp/<random name>` on the volume while hashing it and counting bytes. The first
   bytes go to the kind's check. Stop with `file_too_large` or `file_type_not_allowed` as soon as either
   fails.
2. Check free space against the reserve (section 7).
3. Take the lock for that hash. The lock is in the process, which is enough because the core runs as one
   instance (ADR 0007).
4. If a row for the hash exists and the bytes are there (a `stat` for `disk`), delete the temporary file
   and set `touched_at` to now. Otherwise `fsync` the temporary file, `rename` it into place, then insert
   the row or update it with `touched_at = now()`.
5. Release the lock and return `{ sha256, size, mediaType }`.

Bytes first, row second. A crash between the two leaves bytes without a row, which is harmless; a row
without bytes cannot happen. `rename` is atomic because `tmp/` is on the same volume as `blobs/`.

`put` and the consumer's own change are two steps, not one transaction. The hour of grace (section 5)
covers the gap, as the five minutes of `ImageRepository.prune` do today.

## 5. Using and releasing a file

The consumer registers a use in the same transaction that changes its own row:

```ts
await files.attach(trx, { sha256, consumer: 'printer', refId: printerId, role: 'photo' });
const released = await files.detach(trx, { consumer: 'printer', refId: printerId, role: 'photo' });
// after the transaction commits:
await files.purge(released);
```

`detach` removes the use rows and returns the hashes it touched. `purge` deletes each of them that now
has no use. The rule is one sentence: a file is removable when it has no use and its `touched_at` is
older than one hour. The hour is a constant in code, not a setting.

- Releasing a file normally removes it at once: the transaction commits, `purge` runs, the row and then
  the bytes are deleted under the hash lock. The row goes first, so a crash leaves harmless bytes.
- A file stored again within the last hour is spared by `purge`. That protects a file that someone just
  uploaded and has not saved yet from a delete that happened to hit the same bytes. Such a file goes in
  the hourly cleanup below.
- Every hour a single query in the database finds rows with no use and `touched_at` older than the hour,
  and deletes them the same way. This also catches anything `purge` missed because the process stopped.
  It does not look at the disk.
- On start the server empties `tmp/`, which only holds half-finished uploads.
- A consumer that deletes rows by cascade must detach first. Deleting a printer calls `detach` for the
  printer and for each of its configuration versions before the printer row goes. A test covers it: delete
  a printer, then no file of that printer remains.
- There is no "delete this file" action. A file goes when its last use goes. If an admin deletes a gcode
  file in the UI, the plate version drops its use and the file goes with it.

The same trade-off applies to restoring a database dump: it may name a file that was deleted after the
dump was taken. That shows up as a missing file (section 7), and uploading the bytes again fixes it.

## 6. Reading and sending a file

`stat(sha256)` returns the row. `open(sha256, range?)` returns a stream. Neither checks permissions.

There is no generic route that serves a file by its hash. A hash can have several consumers with different
permissions, and anyone who knew a hash would skip the consumer's check. Each consumer has its own route
and permission, as `GET /api/images/:id` has `printers.view` today, and that route stays. The storage layer
gives the route one helper:

`sendStored(reply, file, { downloadName })` picks a strategy from `backend.delivery`:

1. `stream` is the default and works everywhere. Node reads the file and sends it with `ETag` set to the
   hash, `Cache-Control: private, immutable` (the bytes never change), a single `Range` and
   `Content-Disposition` made from the name the consumer supplies.
2. `accel` is for the `disk` backend behind nginx. When `PB_FILES_ACCEL_PREFIX` is set, Node checks the
   permission, sets the content type and disposition, and answers with
   `X-Accel-Redirect: <prefix><ab>/<cd>/<sha256>`. nginx then sends the file itself, with `sendfile`,
   ranges and its own `ETag`. The prefix maps to the `blobs/` folder.
3. `redirect` is for backends that can sign a URL, such as a future S3 backend. Node checks the
   permission and answers 302 to a signed address that lives for 60 seconds and carries the download
   name. The backend does not exist yet; the interface leaves room for it.

The `database` backend always streams.

Uploads always pass through Node: the manager must check the right, the size and the signature and compute
the hash, and it cannot know the hash before the last byte. Pushing a file to a printer (4.6.4) also goes
through Node, because the manager is the one that starts the transfer and the printer does not fetch it.
Letting printers fetch files themselves is in the backlog.

## 7. When things go wrong

| Case | What happens |
|---|---|
| The file is too large | `file_too_large` (413), raised while receiving, nothing is stored. |
| The bytes are not an accepted type | `file_type_not_allowed` (415), nothing is stored. |
| The disk is nearly full | `storage_full` (507) with the free and the needed size in the message. |
| A row exists but the bytes are gone | `open` throws `file_missing` (410). The consumer tells the user to upload the file again. |
| Nothing is stored under that hash | The consumer's route answers 404. |

Missing files are not looked for. There is no sweep of the disk, no hash check on read and no marker
column. Uploading the same bytes again fixes a missing file: step 4 of section 4 finds the row, sees that
the bytes are gone and writes them. Every use is still registered, so nothing else has to change.

Disk full:

- The reserve is a farm setting `fileReserveMiB`, 1024 **[default]**. The storage layer refuses a new file
  when the free space after it would drop below the reserve. The reserve keeps PostgreSQL, logs and
  temporary files from running into a full disk, which hurts far more than a refused upload.
- If the disk fills during a write (`ENOSPC`), the temporary file is removed and the answer is the same.
- A refused upload never deletes an existing file to make room.
- Config backups that cannot be stored fail the backup with a visible message, as an unreachable printer
  does today.

## 8. Statistics for the health page

`stats()` returns free and total bytes of the disk backend, the stored bytes and file count for each
backend, the bytes and file count for each consumer (a file used by two consumers counts for both), and
the number of rows with no use. The manager health page (F31) shows them and raises the "disk almost
full" warning. This design only provides the numbers.

## 9. Deployment

Environment variables, which stay infrastructure only (main design 9.4):

- `PB_FILES_DIR`: the absolute path of the folder of the `disk` backend. Required. Without it, or with
  a relative path, the server stops at start with a clear message. The Docker image sets `/data/files`,
  and the farm mounts a volume there.
- `PB_FILES_ACCEL_PREFIX`: optional, for example `/_files/`. Switches `disk` delivery to `accel`.

Layout under `PB_FILES_DIR`: `blobs/ab/cd/<sha256>` (the first two and the next two hex characters as
folders, no file extension), `tmp/` and the volume marker `.plastic-barrel-volume`.

The marker holds the volume id that `system_state` keeps under `files_volume`. The first write to a
folder without a marker creates it: the picture migration, or a start while the farm has no file on
the disk. A start stops with a clear message when the marker names another id, or when it is missing
while `stored_files` has `disk` rows. That is the case of a volume that is not mounted after a
restart: without the check the server would start on an empty folder and every picture would answer
`file_missing`.

`tmp/` belongs to one running container. If the core is ever scaled to several containers (not planned,
ADR 0007), every container needs its own `tmp/` on the shared volume's filesystem, while `blobs/` is
shared. Emptying `tmp/` at start is safe only because of this.

The default `docker-compose.yml`, once the repository has one (backlog 12.4an), runs nginx in front of
the server with the accelerated delivery switched on. The documentation shows the exact configuration, because a wrong one
either exposes `blobs/` or silently sends every byte through Node:

```nginx
server {
  listen 80;

  # The server enforces the size limit of each kind, so nginx does not.
  client_max_body_size 0;

  # Files are sent by nginx after the server has checked the permission.
  location /_files/ {
    internal;
    alias /data/files/blobs/;
    sendfile on;
  }

  location / {
    proxy_pass http://app:8080;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    # Do not collect a 500 MB upload on the disk before passing it on.
    proxy_request_buffering off;
  }
}
```

```yaml
services:
  app:
    environment:
      PB_FILES_DIR: /data/files
      PB_FILES_ACCEL_PREFIX: /_files/
    volumes:
      - files:/data/files
  nginx:
    volumes:
      - files:/data/files:ro
volumes:
  files:
```

Notes for the documentation:

- `internal` is what stops a browser from asking nginx for `/_files/...` directly.
- nginx mounts the volume read-only.
- The test for a correct setup: download a large file and check that the `app` container's CPU stays low.
- The reference farm is 50 printers on a Raspberry Pi. Nothing here holds a file in memory. Put the volume
  on an SSD, not an SD card: uploads and the database both write a lot.
- Behind a tunnel or another proxy the same two ideas apply: let that proxy send files, and never buffer
  uploads on disk.
- Backups: take the `pg_dump` first, then copy the volume. The `config` kind is in the database by
  default, so those files are in the dump. A volume copy taken after the dump has every file the dump
  names, except files that were released in between. The backup command does both into one archive
  (`2026-11-08-backup-restore-design.md`).

## 10. Migration of what exists

Both migrations ship in the release that adds the storage layer.

Pictures and photos (`images`):

- `images.id` is already the SHA-256 of the bytes, so it becomes `stored_files.sha256` unchanged. The
  columns `printer_models.image_id` and `printers.image_id` keep their values and now point at
  `stored_files`. `/api/images/:id` keeps working with the same addresses.
- The migration writes every image to `blobs/` (safe to run again, because the address is the content),
  inserts the `stored_files` row with `backend = 'disk'` and the usage rows (`printer_model` and
  `printer`, role `photo`), reads each file back and checks its hash. `images` stays as a read-only copy
  that nothing writes; a later release drops it once a start has found every file on the volume. Until
  then every start puts a picture that the volume lacks back from it.
- If `PB_FILES_DIR` is not set it stops before changing anything and says so. The reverse migration is
  reads the files stored since the move back into `images`, and stops with nothing changed when one
  cannot be read.
- `ImageRepository` and its `prune` go away. Routes call `attach` and `detach`, and the catalog import
  does the same.

Configuration backups (`config_blobs`):

- Every blob becomes a `stored_files` row with `backend = 'database'` and a `stored_file_bytes` row. The
  hash does not change, because it was already the SHA-256 of the UTF-8 content.
- `config_versions.sha256` now points at `stored_files`, and each version gets a usage row
  (`config_version`, role `content`). `config_blobs` stays as a read-only copy and goes in the same
  later release as `images`.
- Deduplication becomes farm-wide: two printers with the same `printer.cfg` share one row. Reading a
  version, the diff, the keep-versions rule and the 1 MiB limit work as in 4.15.
- Pruning old versions and deleting a printer call `detach`, replacing "delete content nothing uses any
  more".
- The files may hold secrets (4.14.2). With the `database` backend they stay under the same protection as
  the rest of the database.

Main design 4.6.1, 4.15.3, 3.2c, 9.4 and 9.6 are updated to say this.

## 11. How other features plug in

| Feature | Uses |
|---|---|
| Plates and gcode (M2b) | Declares the `gcode` kind and adds `gcodeMaxMiB`. Plate versions attach the original and the marked file with roles `original` and `marked`. A re-sliced file that is byte-identical costs nothing. |
| Thumbnails of a plate (F38) and of the current print (F44) | Store the picture with kind `image`, attach it to the plate version or the run with role `thumbnail`. |
| Printer history (F32) | Attaches thumbnails and, if needed, gcode to a history entry. It decides how long entries live and detaches when it removes them. |
| Manager health tab (F31) | Reads `stats()`. |
| Configuration backups (4.15) | Kind `config`, described in section 10. |
| Gcode compression ({12.4bl}) | Compresses gcode above the backends and adds `file_damaged`; see `2026-11-07-gcode-compression-design.md`. |
| A future S3 backend | Implements the backend capabilities, adds its own settings, gets `redirect` delivery. No caller changes. |

No hooks are added now. A consumer knows when it stored a file. Events can be added when something needs
them, named by what happened ("file stored"), not by who listens.

## 12. Public surface

- The storage layer is a package in the core with the capabilities above: `put` and `receiveUpload`,
  `attach`, `detach`, `purge`, `stat`, `open`, `sendStored`, `stats`.
- It adds no routes of its own to the public HTTP API. The routes of its consumers change in
  `openapi.json` and the SDK: the answers 410, 413, 415 and 507 with their error codes, multipart
  upload bodies, and the three storage settings.
- The storage layer imports nothing about printers, plates or pictures. Names such as `printer` appear
  only as strings that consumers pass in.

## 13. Tests

- Storing the same bytes twice leaves one row and one file; the second `touched_at` is newer.
- A size limit crossed in the middle of a stream stops the upload and leaves nothing in `blobs/` or `tmp/`.
- SVG and bytes with a spoofed content type are rejected (the checks of `images.test.ts` move here).
- `detach` of the last use followed by `purge` removes the row and the bytes. A file stored again less than
  an hour ago survives `purge` and goes in the hourly cleanup.
- Deleting a printer removes its photo and its configuration versions' files, and nothing else.
- A forgotten `attach` makes the foreign key refuse the delete.
- A row whose bytes are gone gives `file_missing`; storing the same bytes again repairs it.
- The reserve refuses a file that would cross it, and `ENOSPC` leaves no temporary file.
- Memory stays flat for a large upload and a large download.
- `sendStored` returns `X-Accel-Redirect` when the prefix is set and a stream when it is not, with
  correct `Range` answers in both cases.
- Both migrations on a database with existing pictures and configuration backups, and again after a
  simulated crash in the middle.

## 14. Values the owner did not rule on

The owner accepted these as proposed without changing them. They are **[default]** and can be changed.

| Value | Default |
|---|---|
| Layout on the volume | `blobs/ab/cd/<sha256>` and `tmp/` in the same volume |
| Largest `image` | 5 MB |
| Largest `config` | 1 MiB |
| Largest `gcode` | 512 MiB, raised by a farm setting that M2b adds |
| Largest object in the `database` backend | 16 MiB |
| Grace for stored but unattached files | 1 hour, constant in code |
| Hourly cleanup of rows with no use | every hour |
| Free-space reserve `fileReserveMiB` | 1024 MiB |
| Signed address lifetime for `redirect` | 60 seconds |
| `Cache-Control` of stored files | `private, immutable` |
| Machine kinds | `image`, `gcode`, `config` |
| Error codes and statuses | `file_too_large` 413, `file_type_not_allowed` 415, `storage_full` 507, `file_missing` 410 |
| Where the backend setting lives | farm settings, block "Storage", `fileBackendImage` and `fileBackendConfig`, whoever may change farm settings |
| `client_max_body_size` in the shipped nginx | `0` (the server enforces limits per kind) |
| Hooks and public routes | none added |
| Backup order in the documentation | `pg_dump` first, then the volume |

## 15. Left out, and backlog

Out of scope for this design: S3 and any other remote backend, quotas per customer or per kind,
encryption of stored files, 3MF, reading very large `database` objects without memory (PostgreSQL large
objects), and everything about the content of gcode files (analysis, thumbnails, markers), which belongs
to M2b and the items in section 11.

Backlog items added to the main design:

- {12.4ak} A screen and an operation that move stored files from one backend to another. The same tool
  covers moving a farm to S3 and back.
- {12.4al} Printers fetching a file themselves. The manager would give a printer an address to download
  from (an S3 address, for example), so the bytes do not pass through a small machine such as a
  Raspberry Pi. Two ways to research: a command over SSH, or a Moonraker plugin (the agent inside
  Moonraker already in 12.1).
- {12.1} gets a Creality Print adapter.
