---
title: Deploying file storage
description: Where the manager keeps pictures, photos and configuration copies, how nginx sends them, and how to back them up.
---

# Deploying file storage

Plastic Barrel stores pictures, printer photos and copies of printer configuration files as files, each
addressed by the SHA-256 of its bytes. This page covers what to configure, how to let nginx send the
files, and how to back them up. The design is in
[ADR 0014](../../../adr/0014-file-storage-layer.md) and the
[file storage spec](../../../superpowers/specs/2026-10-30-file-storage-design.md).

## Environment variables

| Variable | Required | Meaning |
|---|---|---|
| `PB_FILES_DIR` | yes | The absolute path of the folder of the disk backend, usually a mounted volume. |
| `PB_FILES_ACCEL_PREFIX` | no | The internal nginx location that sends files, such as `/_files/`. It must start and end with `/`. |

The server refuses to start without `PB_FILES_DIR` or with a relative path in it. It lists the problem
together with any other configuration problems. The volume marker below catches a volume that is not
mounted.

Without `PB_FILES_ACCEL_PREFIX`, the server streams every file itself. That works everywhere. With it set,
the server checks the permission and answers with an `X-Accel-Redirect` header and an empty body, and
nginx sends the bytes. If nginx has no matching internal location, clients get empty files. Set the
variable only when the proxy is configured as shown below.

## Volume layout

At start the server creates two folders inside `PB_FILES_DIR`:

```
$PB_FILES_DIR/
  .plastic-barrel-volume  the volume marker
  blobs/ab/cd/<sha256>    stored files; the first two and the next two hex characters are folders
  tmp/                    uploads in progress
```

Stored files have no extension. The same bytes are stored once, however many printers use them. A
compressed gcode file is a standard zstd frame under the same path, so `zstd -d` reads it.

`tmp/` only holds half-finished uploads. The server empties it at every start, so do not keep anything
else there. It belongs to one running server, and a second server on the same database refuses to start
([one server per database](docker-compose.md#one-server-per-database)), so this needs no extra care.

## Volume marker

The first start writes `.plastic-barrel-volume` into `PB_FILES_DIR`. It holds the id of this farm's
volume, and the database keeps the same id. Every start compares the two and stops with an error when:

- the marker names another id: `PB_FILES_DIR` points at another farm's folder;
- there is no marker, but the database lists files on the disk: usually the volume is not mounted, and
  the server is looking at an empty folder in its place.

Mount the right volume and start again. Do not delete or copy the marker by hand to get past the error;
it is what keeps a server from starting on an empty folder and showing every picture as missing.

If the files are really lost and you have no copy of the volume, you can take the empty folder as the
farm's volume by writing the marker yourself:

```sh
psql "$DATABASE_URL" -Atc "select value #>> '{}' from system_state where key = 'files_volume'" \
  > "$PB_FILES_DIR/.plastic-barrel-volume"
```

While the database still has the old `images` table (see Upgrading), every start puts the pictures it
holds back on the volume and logs how many it put back and how many are still missing. A file that is
still missing answers `file_missing` (410) until someone uploads it again.

## nginx

The repository ships the configuration for nginx in front of the server:
[`deploy/nginx/plastic-barrel.conf`](../../../../deploy/nginx/plastic-barrel.conf). The nginx image of
`docker-compose.yml` has it built in, and the compose file sets `PB_FILES_ACCEL_PREFIX=/_files/`. The prefix is the `location` path, and the `alias` points that
path at `blobs/`. The server answers a request with a header such as
`X-Accel-Redirect: /_files/ab/cd/<sha256>`, which nginx maps to `/data/files/blobs/ab/cd/<sha256>`.

If you write your own configuration, these details matter:

- `internal` is what stops a browser from asking nginx for `/_files/...` directly. Without it, anyone who
  knew a hash could download that file without a permission check. Never leave it out.
- `proxy_request_buffering off` and `client_max_body_size 0` let uploads pass through nginx without being
  written to its own temporary files or refused early. The server still enforces the limit of each kind.
- `proxy_read_timeout` must outlast the reading of an upload. The server answers only after it has read the
  whole gcode file.
- `proxy_set_header Host $http_host` keeps the port. The event stream compares the browser's `Origin` with
  `Host`, and `$host` drops the port, so the server would refuse the connection on any port but 80 or 443.
- nginx cannot unpack zstd, so the server itself sends a compressed gcode file. Pictures and plain files still
  go through nginx.
- The `/_files/` location sets the security headers again. On `X-Accel-Redirect`, nginx keeps only a few of
  the server's headers, such as `Content-Type`, and drops `X-Content-Type-Options` and the
  `Content-Security-Policy`.

## Compose

`docker-compose.yml` mounts the files volume into `app` at `/data/files` and into nginx read-only (`:ro`).
nginx only reads files, so a mistake in its configuration cannot change or delete them. Only the server
writes to the volume. [Running a farm with Docker Compose](docker-compose.md) covers the rest.

## Checking that it works

Download a large file, such as a gcode file or a big picture, and watch the CPU of the `app` container
(`docker stats`). With nginx sending the file, the CPU of `app` stays low. If it jumps for the whole
download, the server is streaming the bytes itself. Check that `PB_FILES_ACCEL_PREFIX` is set, and that
the prefix matches the `location` in nginx.

A browser asking nginx for `/_files/ab/cd/<sha256>` directly should get 404. If it gets the file, `internal`
is missing.

## Other proxies

The same two ideas apply to a tunnel or another proxy. Let that proxy send the files, using its version of
`X-Accel-Redirect`, and never buffer uploads on its disk. If the proxy cannot do the first, leave
`PB_FILES_ACCEL_PREFIX` unset and the server will stream files itself. Uploads always go through the
server, which checks the right, the size and the file type and computes the hash.

## Hardware

The reference farm is 50 printers on a Raspberry Pi. Nothing in the file layer holds a file in memory.
[Running a farm on a Raspberry Pi](raspberry-pi.md) has the advice for one.

## Settings

In the web app, open Farm settings, then Files. Storage holds the first three, Compression the next two
and Old versions the last three:

| Setting in the app | API name | Default |
|---|---|---|
| Where new pictures are stored (on the disk, or in the database) | `fileBackendImage` | disk |
| Where new configuration backups are stored | `fileBackendConfig` | database |
| Free space to keep (MiB) | `fileReserveMiB` | 1024 |
| Compress sliced files | `gcodeCompress` | on |
| Compression level, 1 to 19 | `gcodeCompressLevel` | 3 |
| Delete the files of old plate versions | `versionFilesCleanup` | off |
| Newest versions of a plate to keep | `versionFilesKeep` | 3 |
| Days since the last print | `versionFilesKeepDays` | 90 |

A change to storage or compression applies to new files only. Stored files stay where they are. The `database` backend holds objects up to
16 MiB and always streams them through the server.

When an upload would leave less free space than the reserve, the server answers `507 storage_full` with
the free and the needed size. The reserve keeps PostgreSQL and the logs from running into a full disk. A
refused upload never deletes an existing file to make room.

A file that nothing uses any more is deleted. Releasing the last use removes it at once, unless the same
bytes were stored within the last hour. An hourly cleanup removes any that were missed.

## Compressing gcode

Sliced files take most of a farm's storage and compress to about a fifth of their size. The server compresses
them as they arrive, and unpacks them whenever something reads them, so printers still get plain gcode.
Pictures and configuration files are not compressed.

The two settings apply to new files. An upgrade leaves files already stored as they are. Below the settings
the app shows how many stored files differ from them, and Repack brings those in line: compressed at the set
level when the switch is on, plain when it is off. It runs in the background, one file at a time, with its
progress and the time left on the same page. Starting and cancelling it needs `settings.manage`.

- Cancel stops after the current file, and the files done stay as they are. A server restart ends a run
  without waiting for the current file, which stays as it was. Press Repack again to go on.
- Each file is replaced in one step, after the server has checked the new bytes against the file's hash. A
  run that stops leaves every file whole.
- A file that fails the check stays as it is and counts as failed. The run goes on.
- The run stops when free space would drop below the reserve. Unpacking is what usually gets there, and the
  page says how much room it needs before you press the button.

A flipped byte spoils the rest of a compressed file, and zstd's checksum notices when the file is read. The
read fails with `file_damaged` (410), or a download breaks off when the damage lies further in, and an upload
to a printer stops. Uploading the same file again repairs it, and with it the marked copy that printers
receive, which is made from it.

### Going back to an older version

An older version of the server cannot read compressed files. Before you downgrade, turn Compress sliced
files off, press Repack and wait for it to finish. The migration refuses to go back while any file is
compressed.

## Deleting the files of old versions

Every re-slice adds a version to its plate, and the farm keeps the sliced file of each one, and its slicer
project if it has one. To let the old ones go, open Farm settings, Files, Old versions, and turn on
**Delete the files of old plate versions**. It is off until you do.

![Old versions in the file settings: the switch, the two limits and what the cleanup would free now](../../screenshots/en/old-versions.png)

The farm then checks every hour. It deletes a version's files only when the plate has enough newer versions
**and** nobody printed the version for the set number of days. Say Wand handles x4 has six versions and the
limits are 3 and 90. Versions 4, 5 and 6 keep their files. Version 2, printed last week, keeps its file too.
Versions 1 and 3 lose theirs.

These versions always keep their files:

- the current version of a plate, which is also the one queues print;
- a version that is printing, waits to be cleared or is being sent to a printer.

**What it would free now** counts the files with the numbers on the page, before you save them or turn the
switch on. A file that another version also uses frees nothing, so a version can count with no megabytes.

The version itself stays on the plate's page with "File deleted on" and the date. Its counts, picture
and print history stay too, but it cannot print again. Its slicer project goes with the sliced file, so the
farm has nothing left to make that version from. To print it, slice it again from your own copy of the
project and send the new file. If you need an old project, download it from the version's row before you turn
the switch on. Copies already on printers are not touched. A deleted file cannot be brought back, except from
a [backup](#backups).

A version whose sliced file was deleted earlier can still have its project. The cleanup takes that project by
the same two limits. If you add a project to such a version yourself, it stays for the set number of days.

## One copy of a version's file

Printers get a marked copy of each plate version's file: the file with one extra line that tells the manager
which version is printing. The manager keeps only the file as it was uploaded and adds that line whenever it
sends the copy to a printer or someone downloads it. The copy keeps its own hash, so a printer that already
has it does not get it again.

A farm upgraded from an earlier release has both copies of every version stored. After the first start the
server merges them in the background, one version at a time, and deletes each copy once it has checked that
adding the line to the original gives exactly the same bytes. A copy that fails this check stays as it is.
The log says how many copies were merged, kept or could not be read. A copy that could not be read is
tried again at the next start; once a run has gone through without such a copy, the merge does not run
again.

An older version of the server cannot add the line itself. To go back to one, restore a backup taken before
the upgrade. The migration refuses to go back while any copy is made this way.

## Upgrading

The first start of the release that adds file storage migrates what exists:

- Pictures and photos move out of PostgreSQL onto the volume. Each file is written, read back and checked.
  Picture addresses (`/api/images/<id>`) do not change.
- Copies of printer configuration files move into the new file tables in the database.

`PB_FILES_DIR` must be set for that start. Without it the migration stops before changing anything. The
old tables (`images`, `config_blobs`) stay in the database as a read-only copy; a later release drops them.

Before you upgrade, take a dump of the database and keep it until you have checked that every picture
shows:

```sh
pg_dump --format=custom --file=plastic-barrel-before-files.dump "$DATABASE_URL"
```

## Backups

The backup command takes both into one archive, in the right order:
`node packages/api/src/backup.ts backup <archive>`. [Backups](docker-compose.md#backups) shows how to run it.
Restoring such an archive puts both back together, also
[over a farm that holds data](docker-compose.md#replacing-a-farm-that-holds-data).
By hand, take the `pg_dump` first, then copy the volume.

```sh
pg_dump --format=custom --file=plastic-barrel.dump "$DATABASE_URL"
# then copy the contents of the files volume, for example with rsync
rsync -a /path/to/files/ /path/to/backup/files/
```

A volume copy taken after the dump has every file the dump names, except files released in between. The
reverse order does not give that guarantee. Copying `tmp/` is not needed.

Configuration backups use the `database` backend by default, so they are in the dump. Pictures are on the
volume and need the copy.

If you restore a dump, it may name a file that was deleted after the dump was taken. The page that uses it
shows a missing file (`file_missing`, 410). Uploading the same bytes again fixes it.
