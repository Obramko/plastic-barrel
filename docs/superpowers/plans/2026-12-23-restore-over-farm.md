# Restoring over a farm and without its key: plan

Spec: `docs/superpowers/specs/2026-12-23-restore-over-farm-design.md`. Each step starts with its failing
test. Two pull requests: steps 1 to 5 are the first, steps 6 to 8 the second, on top of it.

1. **The check `restored`.** Migration with the next free number: the reason joins the constraint on
   `printers.needs_check_reason`. `NeedsCheckReason` in `core/src/printer.ts`; `notification-route.ts`;
   texts in `web/src/features/farm/states.tsx`, `attention.ts` and
   `notifications/kinds.tsx`, English and Ukrainian. Tests: a print start does not clear it, an unclean
   start does not replace it. `pnpm docs:schema`.
2. **After a restore.** `db/src/after-restore.ts`: `noteRestore` writes `restored` into `system_state`,
   `applyRestore` reads it, latches the printers, drops the last stop, turns automatic starts off after a
   replacement and removes the note, in one transaction. `main.ts` calls it after `migrateToLatest`.
3. **Steps that can be undone.** `db/src/farm-backup.ts`: `setAside`, `putBack`, `commitRestore`, and
   `otherConnections` that leaves out the holder of the server lock. `api/src/backup/restore-files.ts`: put
   staged files in place, repeatable. `recoverRestore` for the server and the command. `restoreFarm` goes
   through them for an empty farm; its existing tests stay green. A failure is injected after each step.
4. **Replacing.** `db/src/farm-contents.ts`: what would be lost and which runs are open, by table names an
   older or newer database may not have. `restoreFarm` takes `replace: { copyTo, whilePrinting }`; the copy
   is written and read back. The command's own refusals `copy_needed`, `farm_printing`, `farm_starting`.
   `backup.ts` parses the options with `parseArgs` and prints the list, the refusals and the closing notes.
5. **End to end and documentation, first part.** `api/src/backup/replace-farm.e2e.test.ts` with the server
   and the command as processes against `moonraker-sim`. `tools/upgrade-check` gets a step that replaces
   the upgraded farm before the rollback. The text on the page for a farm that holds data, with its link. `docs/user/en` and `uk`: "Replacing a
   farm that holds data" in `running-the-server/docker-compose.md`, the check after a restore, the backup
   passage of `file-storage.md`; stamps. The older design points here.
6. **Clearing secrets.** `clearSecrets` in `db/src/farm-backup.ts` over `ENCRYPTED_COLUMNS`, answering what
   it cleared; `missing_secrets` in `system_state` with a repository that drops settled entries.
   `restoreFarm` takes `withoutSecrets`; the command gets `--without-secrets`.
7. **API and page.** `withoutSecrets` in the session request and in `request.json` of the pending restore;
   `missingSecrets` and its `DELETE`; `pnpm api:generate`. `BackupSection.tsx`: the choice under the key
   field, the list with links, the outcome text. `docs/design/style-guide.md` review on the rendered page,
   at desktop and phone width, light and dark.
8. **End to end and documentation, second part.** The route test runs a pending restore without the key
   through to the list and back to empty. "When the key is lost" in both languages, the note in
   `getting-started/install.md`, stamps, shots if the page has any. {12.4bq} in the main spec says that it is built.

Before each pull request: rebase on `origin/main`, take the next free migration number, `pnpm
check:changed`. The full check runs on GitHub.
