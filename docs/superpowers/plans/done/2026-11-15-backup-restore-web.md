# Backup and restore in the web app: plan

Spec: `docs/superpowers/specs/2026-11-08-backup-restore-design.md`, section 6 (backlog F123).

Each step starts with a failing test.

1. **Re-encryption** (`packages/db/src/secrets.ts`): `ENCRYPTED_COLUMNS` and
   `reencryptSecrets(db, from, to)` in one transaction, skipping a table an older migration has not made.
   Tests: a printer key and a farm secret read back with the new key; the list names every `*_encrypted`
   column of the latest schema.
2. **Archive** (`packages/api/src/backup/farm-backup.ts`):
   - `backupFarm(..., { withKey })` writes `secretKey`; the manifest entry goes out before `pg_dump` runs;
   - `restoreFarm(..., { archiveKey })` takes the key from the option or the manifest, refuses a key whose
     fingerprint differs, re-encrypts after `pg_restore` and empties the database when that fails;
   - `readManifest(input)` and `checkArchive(input, expected)`, which reads an archive to its end without
     writing;
   - the command: `backup --with-key`.
3. **Pending restore** (`packages/api/src/backup/pending-restore.ts`): `stagePendingRestore` moves the
   archive and its key into `tmp/restore-pending/`; `runPendingRestore` restores it at start and always
   removes the folder, answering the outcome. `main.ts` runs it before the database pool exists.
4. **Upload sessions**: `finish(source, path)` so a consumer can move the file away instead of copying it.
5. **API** (`packages/api/src/routes/backup.ts`, service `backup/farm-backups.ts`): permissions
   `farm.backup` and `farm.restore`; `GET /api/backup`, `GET /api/backup/restore`,
   `GET /api/backup/restore/outcome`, `POST /api/backup/restore/sessions`; error codes; a restart callback
   from `main.ts`. Wire into `app.ts`, `test-app.ts` and the OpenAPI export. `docs/api/permissions.md`,
   `docs/api/errors.md`, `pnpm api:generate`.
   Tests: the download is an archive of the farm with and without the key; the refusals at the open; an
   archive sent in several parts goes through the finish, the restart is asked for, and the restore at the
   next start brings the farm back with its printer key under the new server's key.
6. **Web** (`packages/web/src/features/settings/system/BackupSection.tsx`): a Backup section in the System
   tab (list on the left); the key choice and the download link; the restore with the manifest read in the
   browser, the key field, the upload progress, the wait for the restart and the outcome. Permission labels,
   `pnpm i18n:extract`, Ukrainian messages.
7. **Review**: the style guide's Review section on the rendered section at 1728, 1440, 390 and 375 wide,
   with an empty farm and one that holds data.
