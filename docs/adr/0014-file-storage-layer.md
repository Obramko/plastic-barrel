# 0014. Files are stored once by content in pluggable backends

Status: Accepted · Date: 2026-10-31 · Spec: 4.6.1, 3.2c, 4.15

## Context

Printer pictures and photos are bytes in PostgreSQL (`images`, ADR 0012), and copies of printer
configuration files are text in PostgreSQL (`config_blobs`, spec 4.15). Spec 4.6.1 promised a
content-addressed volume for everything else, and ADR 0012 said the pictures can move there. Gcode files
are next. They run to hundreds of megabytes, which a database value cannot hold without reading it whole
into memory. The reference farm is 50 printers on a Raspberry Pi, so nothing may buffer a file in memory.
Thumbnails, the printer history and the health page's disk usage need the same storage.

## Decision

- A file is its bytes, addressed by their SHA-256, and the same bytes are stored once. Two tables carry the
  model: `stored_files` (one row per content) and `file_usage` (one row per use: consumer, row, role).
  A consumer table that points at a file also keeps a foreign key to `stored_files`, `on delete restrict`,
  so a consumer that forgets to register a use fails the delete instead of destroying data.
- Bytes live in a backend with five capabilities: `put`, `open`, `delivery`, `delete` and `stats`. Two
  backends exist: `disk` (a volume under `PB_FILES_DIR`, laid out as `blobs/ab/cd/<sha256>`) and
  `database` (a table, objects up to 16 MiB). An S3 backend can come later without changing callers.
- Each kind of file (`image`, `gcode`, `config`) has a farm setting that picks the backend for new files.
  Stored files stay where they are, so one content is always in one backend.
- An upload is streamed into `tmp/` on the volume while it is hashed, counted and checked against the
  kind's size limit and signature, then renamed into place. Bytes are written first and the row second,
  and a free-space reserve (1024 MiB by default) refuses uploads that would fill the disk.
- A file with no use is deleted: `detach` inside the consumer's transaction, `purge` after it commits, and
  an hourly query for anything missed. A file stored again within the last hour is spared by `purge`.
  There is no "delete file" action and no retention period.
- The storage layer decides nothing about who may see a file, and has no route that serves a file by its
  hash. Each consumer keeps its own route and permission. A helper, `sendStored`, picks how the bytes go
  out: streamed by Node, handed to nginx with `X-Accel-Redirect`, or (later) a signed redirect.
- Pictures and configuration backups move onto the layer in the release that adds it: pictures to
  `disk`, configuration backups to `database`, and `ImageRepository` goes away. `images` and
  `config_blobs` stay in that release as a read-only copy that nothing writes. A later release drops
  them, after a start that found every moved file in its place.

## Consequences

Photos and pictures leave PostgreSQL, so `pg_dump` no longer holds them. A backup takes the dump first and
then copies the volume; a copy taken after the dump has every file the dump names, except files released
in between. A restored dump can name a file that was deleted after the dump was taken. The consumer then
gets `file_missing`, and uploading the same bytes again repairs it. Configuration backups stay in the dump
under the default settings.

`PB_FILES_DIR` becomes required and must be an absolute path. A marker file in the folder names the
farm's volume, and a start stops with a clear message when the marker is foreign, or missing while the
database lists files on the disk, so an empty folder after a restart cannot turn into lost files. nginx sends the files when it
sits in front of the server and `PB_FILES_ACCEL_PREFIX` is set; the documentation shows the
configuration, because a wrong one either exposes `blobs/` or sends every byte through Node. Without
nginx, Node streams the files. No deployment compose file exists yet.

Keeping one backend per content makes deduplication and accounting simple, but the choice of backend per
kind is best effort when another kind stored the same bytes first. The hash lock lives in the process,
which is enough because the core runs as one instance (ADR 0007). Moving stored files between backends,
and letting printers fetch files themselves, are in the backlog.
