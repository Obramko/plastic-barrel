# Restoring over a farm that holds data, and without its key

Status: designed with the owner on 2026-12-23. It extends the farm backup and restore design
(`2026-11-08-backup-restore-design.md`) with the two cases that design left out: section 5 there, and
backlog {12.4bq} of the main design.

Two examples:

- On Wednesday someone breaks the catalog and the queues. The owner wants the farm of last Sunday back, on
  the same server.
- A server burns down. The archive is safe on a laptop, but `.env` with `PB_SECRET_KEY` was only on the
  server.

## 1. What the owner decided

| Question | Answer |
|---|---|
| Where a farm with data can be replaced from | the command only; the web page explains it and links to the documentation |
| Prints running at that moment | the command refuses and names them; a separate flag goes on anyway |
| Confirmation | one flag, no code to copy; without it the command lists what would be lost and changes nothing |
| Automatic starts afterwards | off after a farm with data was replaced |
| Printers afterwards | every printer needs a check after any restore |
| Where an archive without its key can be restored | the web page and the command |

## 2. The command

```sh
node packages/api/src/backup.ts restore [options] <archive>
```

| Option | Meaning |
|---|---|
| `--replace` | replace a farm that holds data |
| `--copy-to <path>` | where the archive of the current farm goes first; required with `--replace` |
| `--while-printing` | replace it even though prints run |
| `--without-secrets` | restore an archive whose key is lost, and clear the secrets it cannot read |

An empty farm needs neither `--replace` nor `--copy-to`. With `--replace` on an empty farm the command
restores and makes no copy, since there is nothing to keep.

Without `--replace` a farm with data is refused as today, and the refusal now says what is at stake:

```text
This farm holds data, and nothing has changed. Restoring the archive of 2026-12-20 03:00 UTC deletes:
  orders           214, of them 14 newer than the archive
  prints          3120, of them 63 newer than the archive
  plate versions   402, of them 9 newer than the archive
  people             6, of them 1 newer than the archive (mittens)
Changes made since to older orders, plates and settings are lost too.
To replace this farm, add: --replace --copy-to <path of a new archive>
```

Both numbers are there because the archive may come from another farm, and then everything goes. The
counts cover orders, prints, printers, parts, products, plates, plate versions, customers, queue rows and
people. A table that is empty, or that an older database does not have, is left out. People are named, up
to ten.

## 3. Refusals of `--replace`

All of them come before anything changes, together with those of the older design (format, newer build,
key, open connections):

| Refusal | What the message says |
|---|---|
| no `--copy-to`, a path that exists, one inside `PB_FILES_DIR`, or one in a container's own layer, which goes away with it | name a new file for the copy, in a place that stays |
| a print runs: a run is `printing`, `paused` or `unclear` | the printers and plates; wait for them, or add `--while-printing` |
| a start is under way: `waiting_for_power`, `uploading`, `preheating` or `starting` | the printers; start the server, let the starts finish or cancel them, stop it again |

Only the command can ask for a replacement, so these refusals are its own (`ReplaceRefused`) and the API has
no new error codes.

The run states come from the current database, because the server is stopped and the command does not talk
to printers. A server that was killed may leave a run marked as printing that ended long ago, so the
message says that this is what the farm last saw.

`--while-printing` covers both kinds. A farm whose server no longer starts could not get past the second
one otherwise. With a start under way the command warns that a bed may stay hot: the restored farm does not
know that this one heated it.

A running print is not touched. It goes on at the printer, and the restored farm finds it there and records
it as a print it did not start, without a link to an order.

## 4. Replacing, step by step

The rule: until one database transaction commits, the farm is the old one, and after it the farm is the
restored one. Whatever stops the command, the next run of the command or start of the server finishes the
job in one of these two directions.

1. Take the server lock and hold it to the end, so no server starts halfway through. A lock that is held,
   or another open connection, is the refusal `farm_in_use`.
2. Read the manifest and check every refusal.
3. Unpack the archive: the dump into a temporary folder, the files into `PB_FILES_DIR/tmp/restore-<id>/`.
   A damaged or short archive stops here.
4. Write the copy of the current farm to `--copy-to`, as `backup` does: under `.partial`, then renamed.
   Then read it back whole and let `pg_restore --list` read its dump. A copy that cannot be read stops the
   restore. It is made without the key: the farm it belongs to is this one, with this `.env`.
5. In one transaction rename the schema `public` to `pb_before_restore` and create an empty `public`.
6. `pg_restore` into `public`, as today.
7. Move the secrets to this server's key, or clear them (section 6).
8. In one transaction write what the next start has to do (section 5) into the restored `system_state`, with
   the folder of the staged files, and drop `pb_before_restore`. This is the commit.
9. Put the files in place: the old `blobs/` moves to `PB_FILES_DIR/tmp/`, the staged one takes its name, and
   the volume marker follows. Then delete the old files.

Finishing an interrupted restore:

| What is found | What it means | What happens |
|---|---|---|
| the schema `pb_before_restore` | steps 5 to 7 did not finish | drop `public`, rename `pb_before_restore` back; the farm is the old one |
| staged files named in `system_state` | step 9 did not finish | do step 9 again; each part of it can be repeated |

The server does this at start, before it migrates, and the command does it before its own checks. Both need
the server lock, so a server that is started during a restore stops at the lock and leaves the restore
alone. An error in steps 5 to 7 is undone by the command itself, which then says that the farm is as it was.

An empty farm goes through the same steps without the copy. A failed restore then leaves a first start as it
was, where today it leaves a database without tables.

A backup is refused while a restore is unfinished, since the farm is then neither the old one nor the restored
one. Files in `PB_FILES_DIR` that the server did not put there stay.

Files are replaced as a folder and not one by one: a stored file may be compressed in one of the farms and
plain in the other under the same name.

The disk needs room for the unpacked archive next to the current files, and for the copy where `--copy-to`
points. When it runs out, that happens in steps 3, 4 or 6, and the farm stays the old one.

## 5. After any restore

A restored farm remembers a moment that has passed. At the next start, after the migrations and before the
farm runs, the server applies what the restore left in `system_state` under `restored`, in one transaction:

- Every printer that is not archived gets the check `restored`, including one that prints, one out of
  service, and one whose archive was made with the server stopped cleanly. A more specific check it already
  has, such as `print_failed`, stays. `restored` is a new reason; a print start does not clear it, and a
  person confirms it as any other check. It goes to the log and the farm page and not to the chats: a restore
  latches the whole farm at once, and the person who ran it knows.
- The record of the last clean stop is dropped, since it belongs to the past.
- After a farm with data was replaced, `schedulerMode` becomes `off`. Queues of the restored farm hold
  plates that were printed since the archive was made, and the farm would print them again. The change is
  recorded in `scheduler_mode_changes`.

The command says this at the end, and the web page says it with the outcome of a restore.

After a restore into an empty farm `schedulerMode` stays as the archive has it: that is a move to another
server, and the check on every printer holds the starts back.

## 6. An archive whose key is lost

A restore that needs a key and has none stays refused (`secret_key_needed`), until the person says that the
key is lost: `--without-secrets`, or the choice on the page. When the key is there after all, because it
matches this server's or the archive carries it, nothing is cleared.

The encrypted columns are the list `ENCRYPTED_COLUMNS` in `packages/db/src/secrets.ts`. The existing test
that compares it with the schema keeps it complete. What each one becomes:

| Column | Cleared how | What it takes to go on |
|---|---|---|
| `printers.api_key_encrypted` | null | enter the printer's API key, if it asks for one |
| `ai_connections.key_encrypted` | null, and its expiry date with it | enter the key |
| `farm_secrets.value_encrypted` | the row is deleted | enter it in the settings of GitHub, Spoolman or Google |

`push_vapid_keys` is a farm secret too. The farm makes a new pair by itself, and each device subscribes
again the next time its owner opens the app, so it is not listed.

Bot tokens are in `.env` and not in the archive. The API tokens the bots sign in with are stored as hashes
that do not depend on the key. A person who signs in only with Google cannot until the Google secret is
entered; `reset-password.ts` lets an admin in.

### The list of what is missing

The restore keeps the list of what it cleared in `system_state` under `missing_secrets`. The command prints
it, and Farm settings > System > Backup shows it, each entry with a link to where the secret is entered.

An entry goes when its secret is entered, when the printer or connection is deleted or archived, and when a
printer connects without a key. "Hide this list" drops the rest, for a GitHub token nobody needs any more.

### On the page

The field for the old server's key gets the choice "I no longer have this key". It replaces the field with
a sentence that says what will have to be entered again, and the restore goes on without the key.

The session request takes `withoutSecrets: true`, and the pending restore carries it to the next start.
`GET /api/backup/restore` answers `missingSecrets`, and `DELETE /api/backup/restore/missing-secrets` hides
the list. Both need `farm.restore`.

## 7. The page on a farm that holds data

The section says that an archive can replace this farm from the command line, that everything newer than the
archive is lost, and that the server has to be stopped. It links to "Replacing a farm that holds data" in
the documentation. There is no button.

## 8. Tests

- Real databases and folders (`farm-backup.test.ts`): replacing a farm with data gives every row and file
  of the archive, and the copy restores the farm that was replaced; each refusal changes nothing; a failure
  injected after each step from 5 to 9 ends as the old farm or the restored one after recovery; an archive
  of another farm; a database at an older and at a newer migration.
- Secrets: a farm with a secret in every encrypted column, restored without its key.
- End to end, with processes: the server runs a farm against simulated printers, is stopped, the command
  replaces the farm, and the server starts on it. Every printer needs a check, automatic starts are off and
  a print that ran goes on. A second one restores without the key and enters a printer key again.
- `tools/upgrade-check` replaces the upgraded farm with the archive taken before the upgrade, with the
  candidate's command and in its containers, so the image and the compose file are covered too. Its rollback
  stays as it is: that one runs the older release, whose command has no `--replace`.

## 9. Decided without the owner

- `--copy-to` is required; there is no flag to skip the copy.
- The copy carries no key.
- `--while-printing` also covers starts under way (section 3).
- An empty farm takes the same steps, so there is one way to restore.
- "Hide this list" for secrets that are no longer needed.

## 10. Not in this design

- Replacing a farm from the web page.
- Restoring a part of an archive, such as the catalog alone.
- Counting changes made to things older than the archive.
