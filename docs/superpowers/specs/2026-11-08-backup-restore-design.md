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
  The key itself is never in the archive: printer API keys and other secrets in the dump stay encrypted
  with it, so keep `.env` with the archive.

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
| `secretKeyFingerprint` does not match `PB_SECRET_KEY` | the secrets in the dump would not decrypt; copy `PB_SECRET_KEY` from the machine the archive came from |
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

- Restoring over a farm that holds data (`--replace`). It comes with the buttons in the web app, which can
  take a fresh archive of the current farm first.
- Restoring with a lost `PB_SECRET_KEY`: backlog {12.4bq}.
- Compression. A later format can add `.tar.zst`; plain `.tar` archives stay readable.
- The nightly backup, its file names and how many it keeps.
