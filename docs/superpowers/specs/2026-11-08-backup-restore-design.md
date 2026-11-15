# Farm backup and restore: design

Status: designed with the owner on 2026-11-08. It carries a farm's data from one machine to another and is
the base of later backup work: buttons in the web app and a nightly backup in the compose stack use the same
archive. It builds on the backup order of the file storage design (`2026-10-30-file-storage-design.md`,
section 9).

## 1. The command

```sh
node packages/api/src/backup.ts backup <archive>
node packages/api/src/backup.ts restore <archive>
```

`<archive>` is a path, or `-` for standard output (`backup`) and standard input (`restore`). It is required:
inside a container a default name would land in a folder that goes away with the container. `backup`
refuses a path that exists. Both read the server's own environment: `DATABASE_URL`, `PB_SECRET_KEY` and
`PB_FILES_DIR`, so the command runs wherever the server runs, from source with `--env-file` or in the
image with `docker compose run`.

`pg_dump` and `pg_restore` come from `PATH`. Their major version must be at least the database server's.
The image has `pg_dump` and `pg_restore` of PostgreSQL 18, taken from `postgresql-client-18` without the perl
it pulls in. A machine that runs the server from source installs that package, or runs the command through the
image.

## 2. The archive, format 1

A POSIX tar (ustar) file, not compressed. A custom-format dump is compressed already, and so are gcode
(on by default, see the gcode compression design) and pictures. Any `tar -tf` lists it. A size over
8 GiB uses the GNU base-256 size field. The archive holds regular files only, in this order:

| Entry | Contents |
|---|---|
| `manifest.json` | what the archive is, below |
| `database.pgdump` | `pg_dump --format=custom` of the farm's database |
| `files/<path>` | every file under `PB_FILES_DIR` except `tmp/`, with its path relative to that folder: `files/.plastic-barrel-volume`, `files/blobs/ab/cd/<sha256>` |

`manifest.json`:

```json
{
  "format": "plastic-barrel-backup",
  "formatVersion": 1,
  "appVersion": "0.0.0",
  "createdAt": "2026-11-08T14:30:00.000Z",
  "lastMigration": "0077-service-file-repair",
  "secretKeyFingerprint": "hmac-sha256:3f0c…"
}
```

- `createdAt` comes from the `Clock`.
- `lastMigration` is the newest migration applied to the database when it was dumped.
- `secretKeyFingerprint` is HMAC-SHA256 of the text `plastic-barrel backup key fingerprint` with
  `PB_SECRET_KEY` as the key, in hex. It tells whether two keys are the same and says nothing about the key.
  Printer API keys and other secrets in the dump stay encrypted with it.
- `secretKey`, only when the person chose to put the key in the archive (section 6.3): `PB_SECRET_KEY`
  itself, base64. Without it, keep `.env` with the archive.

A reader refuses an archive whose first entry is not `manifest.json`, whose `format` differs, or whose
`formatVersion` it does not know. A change that an older reader could not restore gets a new
`formatVersion`. New manifest fields that a reader may ignore do not.

## 3. Backup

The server may keep running.

1. Read the last applied migration. A database without migrations has nothing to back up and is refused.
2. Dump the database to a temporary file. The tar header needs the size before the bytes.
3. Write `manifest.json`, then the dump, then walk `PB_FILES_DIR` in name order. A file deleted during the
   walk (a released file purged) is skipped. Stored files never change in place, so a file whose size
   changes while it is read stops the backup.

The dump comes first and the files second. A volume copy taken after the dump has every file the dump
names, except files released in between (file storage design, section 9).

A path is written as `<archive>.partial` and renamed when the archive is complete, so a broken run never
leaves something that looks like a backup.

## 4. Restore

Restore loads an archive into an empty farm. The server must be stopped.

Refusals, all checked before anything changes:

| Refusal | Why |
|---|---|
| The archive is not format 1 | section 2 |
| `lastMigration` is not one of this build's migrations | the archive comes from a newer build; install one at least as new |
| `secretKeyFingerprint` does not match `PB_SECRET_KEY`, and the archive has no `secretKey` | the secrets in the dump would not decrypt; copy `PB_SECRET_KEY` from the machine the archive came from (section 6.3 for an archive with the key) |
| Another connection to the database is open | the server is still running; stop it first |
| The farm is not empty | below |

A farm is empty when one of these holds:

- the database has no tables, because the server never started on it;
- the farm has only been through a first start: no printers, no stored files, no parts, products,
  customers or orders, and at most one user (the bootstrap admin).

Either way the files folder holds no file except the volume marker and what is in `tmp/`, which the server
empties at start. Restore never replaces a farm that holds
data. There is no `--replace`: to go back to an archive, delete the farm's database and files first.

Steps:

1. Read `manifest.json` and check the refusals.
2. Write `database.pgdump` to a temporary file, and unpack `files/` into a staging folder under
   `PB_FILES_DIR/tmp/`, on the same volume. A path that is absolute, has `..` or is not a regular file
   stops the restore. So does an archive that ends before the end of tar.
3. On a farm that went through a first start, drop the `public` schema and create it again.
4. `pg_restore --no-owner --no-privileges --single-transaction --exit-on-error`. The roles on the two
   machines may differ, and a failed restore leaves no half-loaded database.
5. Remove the old volume marker and move the staged files into place. These are renames on one volume.

The archive's volume marker and the `files_volume` id in its dump belong together, so the server accepts
the files on its next start. Migrations newer than the archive run on that start, as after an upgrade.

If the restore stops after step 3, the database is empty again and the restore can be run once more.

## 5. Not in this design

- Restoring over a farm that holds data (`--replace`). The web app restores into an empty farm only too
  (section 6.4); a later step can take a fresh archive of the current farm first and then replace it.
- Restoring with a lost `PB_SECRET_KEY`: backlog {12.4bq}.
- Compression. A later format can add `.tar.zst`; plain `.tar` archives stay readable.
- The nightly backup, its file names and how many it keeps.

## 6. In the web app (F123)

Designed on 2026-11-15. The System tab of the farm settings gets a Backup section: download the farm, and
restore an archive into an empty farm. Both use the archive and the steps above.

### 6.1 Permissions

`farm.backup` downloads the farm and `farm.restore` restores an archive. They are separate: a download takes
every row and file away, a restore replaces the whole farm. The admin role holds both, no other built-in role
does, and a kiosk never holds either.

### 6.2 Download

`GET /api/backup?withKey=true|false` answers the archive as `plastic-barrel-<yyyymmdd>-<hhmm>.tar`, the time
in UTC from the `Clock`.

- The answer streams. The headers and the manifest leave before `pg_dump` runs, so neither Cloudflare's
  100-second wait for an answer nor nginx sees a silent server. `X-Accel-Buffering: no` keeps nginx from
  holding the archive in its own files, and `Cache-Control: no-store` keeps it out of caches.
- There is no `Content-Length`: the size is known only after the dump.
- A backup that fails after the headers breaks the connection, so the browser marks the download failed. The
  archive it got has no end of tar, which a restore refuses.
- One download at a time: another one meanwhile answers 409 `backup_running`.

The web app starts it as a plain link, so the browser writes the archive to disk and the page holds nothing.

### 6.3 The encryption key

Before a download the person chooses whether the archive carries `PB_SECRET_KEY` (section 2, `secretKey`).
The page says what each choice means:

- With the key, the archive alone restores the farm. Whoever has the archive can also read the printer keys
  and the passwords of outside services, so it must be kept like a password.
- Without the key, a copy of the archive that gets out shows no secrets. The key must be kept apart
  (`PB_SECRET_KEY` in the server's `.env`), and the restore asks for it.

Without a choice made the page uses "without the key". The command gets the same choice:
`backup --with-key <archive>`.

A field a reader may ignore does not change the format (section 2). An older reader that ignores `secretKey`
refuses such an archive on another machine as it did before, because the fingerprint does not match.

At a restore the key is settled before any byte is uploaded:

| The archive | What happens |
|---|---|
| `secretKeyFingerprint` matches this server's `PB_SECRET_KEY` | nothing more |
| has `secretKey` with that fingerprint | the restore uses it |
| neither | the page asks for the old server's `PB_SECRET_KEY`; a key with another fingerprint is refused |

With a key other than this server's, the restore re-encrypts after `pg_restore` (section 4, step 4): every
encrypted column (`printers.api_key_encrypted`, `farm_secrets.value_encrypted`, the list in
`packages/db/src/secrets.ts`) is decrypted with the archive's key and encrypted with this server's key, in one
transaction. The server keeps its own `PB_SECRET_KEY`; nobody edits `.env`. If the re-encryption fails, the
database is emptied as after a restore that stopped after step 3. The command restores an archive with
`secretKey` the same way.

### 6.4 Restore

Restore goes into an empty farm only (section 4). On a farm that holds data the section says so and why, and
offers nothing. Restoring over data stays out (section 5).

1. The person picks the archive. The page reads `manifest.json` from the first bytes of the file in the
   browser and shows when the archive was made, by which version, and whether it carries the key. A file
   without a manifest is refused there.
2. `POST /api/backup/restore/sessions` with the file's name and size, the manifest and, when asked for, the
   key. The server checks the format, the migration, that the farm is empty and the key (6.3), and opens an
   upload session (upload sessions design, section 7) under `farm.restore`. One restore at a time.
3. The parts go up as in any upload session; the page shows how many bytes are in.
4. At the finish the server reads the whole file once without writing anything: the manifest must be the one
   the session was opened with, every path must be safe (section 4, step 2) and the tar must not end early.
   Then it checks again that the farm is empty, moves the file to `PB_FILES_DIR/tmp/restore-pending/` with the
   archive's key next to it when one is needed (mode 0600), and answers.
5. Five seconds later, so the page reads the answer, the server stops as it does on `SIGTERM` and exits. The
   compose file's restart policy (`unless-stopped`) starts it again.
6. At start, before anything else opens the database, the server finds the pending restore and runs section 4
   on it, every refusal included. It deletes the pending folder whatever the outcome, then migrates and starts
   as usual. It keeps the outcome in memory until it stops.
7. The page waits for the server at `GET /api/backup/restore/outcome`, which answers without sign-in: `restored`,
   `failed` or nothing, with the time it finished. Without sign-in, because the sign-in is gone after a restore:
   the restored farm has its own users and sessions. The page takes only an outcome that finished after the
   time the server accepted the archive (step 4), both by the server's clock, so the answer of the server
   before its restart, or of an earlier attempt, does not count. `GET /api/backup/restore` (`farm.restore`)
   adds the reason of a failure and whether the farm is empty.

The page shows the upload in percent, then "checking the archive", then "restarting the server", then the
outcome: restored, with a link to sign in with an account of the restored farm; or failed, with the reason,
and the farm stays empty. When the server has not answered for three minutes, the page says that a server
without automatic restart, one run from source, must be started by hand, and that the restore runs at that
start.

The restore runs at a start rather than inside the running server. A running server holds the farm in memory
(printers, settings, sign-ins), the migrations newer than the archive must run on it, and section 4 wants no
other connection to the database. At a start all three hold, and the steps are the command's own.

The disk needs room for the archive twice: the uploaded file and its unpacked files in `tmp/`. The session's
room check counts both.

