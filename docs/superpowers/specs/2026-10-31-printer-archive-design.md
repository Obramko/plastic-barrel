# Archiving printers: design

Status: designed with the owner on 2026-10-31. Backlog item {12.4ag} of the main design
(`2026-10-25-farm-manager-design.md`). The plan is `docs/superpowers/plans/done/2026-10-31-printer-archive.md`.
Built.

Today `DELETE /api/printers/:id` removes a printer for good. The database cascades the deletion to its log,
bed measurements and configuration backups, and the notifications about it lose their link to the printer.
That is the wrong default. A printer that has been sold, scrapped or put in a cupboard still has history
worth keeping: how often it failed, how its bed drifted, what its configuration looked like. This design
adds an archive between "on the farm" and "gone". The interface steers people to the archive, and deleting
becomes a rare second step that only works on an archived printer.

Values the owner did not rule on are marked **[default]** and listed at the end. The owner approved
every one of them on 2026-10-31.

## The choice

1. A printer is either active or archived. An archived printer keeps its row, its history and its settings.
2. An archived printer is not connected, not shown on the farm, not in any place, not in any location, and
   never considered by the scheduler, visits, reminders or bots.
3. The archive is a separate list with a read-only page for each printer.
4. Archiving, restoring and deleting are three actions with their own permissions.
5. Only an archived printer can be deleted.

## What an archived printer keeps and shows

It keeps everything that describes its past:

- its name, tags, model and profile, photo, hidden temperature series and cameras, and its own setting values;
- the address of the printer and the API key (encrypted), so that restoring needs no retyping;
- the printer log, the bed measurements and the configuration backups (all versions);
- the notifications about it, which stay in the list with an "archived" mark.

The archive list (a filter on the printers screen, shown only when something is archived, for example
"Archive (3)") has one row per printer: photo, name, model, the date it was archived and a short text
"Was in Cat tower · B3, Warehouse", or "Had no place". The web app builds the text from a copy of the place
taken at archiving time, in the reader's language. The copy is not a link, so deleting the place later
breaks nothing.

The page of an archived printer is read-only. It has the log, the bed measurement chart, the configuration
backups (list, versions and diff) and the notification history. It has no live state, no camera, no
temperatures and no controls. The same data feeds the statistics of {12.4k} later, which then include
archived printers with a filter.

Example: Mittens was a printer on the left rack. Its owner sold it. It moves to the archive. The farm no
longer shows it, the cell is free, and its 300 log entries and 8 configuration versions are still there.

## Archiving

A printer can be archived while it is in any state except printing or paused (a print that is still heating
counts as printing). The request answers `409 printing` otherwise, and the message names the state. A printer
that waits for its plate to be cleared can be archived; the plate no longer counts. Once print runs exist
(M2b), a printer with an unfinished run cannot be archived either.

When a printer is archived, in one transaction:

1. `archived_at` is set and the place text is copied to `archived_from`.
2. The place, row and column are cleared. The cell is free at once and the printer has no location. Under
   M3 the location always followed from the place, so it goes with it.
3. Its open warnings in the log are closed at the moment of archiving, so a restart does not reopen them.
4. The print blocks set on the printer itself are lifted by the system and announced as lifted, as deleting
   a location lifts its blocks. Blocks on its place stay with the place.
5. Its power source is cleared, so the source and its location can be deleted later.
6. It leaves every shared light it belongs to, and a shared light it switched through its Moonraker loses
   its driver and stops working until someone chooses another printer. The archive dialog names those
   lights beforehand. Its own lights stay with it, as settings.

After the commit the farm reloads the printer. It is no longer in storage's active list, so the adapter is
closed (no polling, no events, no backups, no measurements, no "lost connection" or "needs check"
messages) and the `printerRemoved` hook fires. Anything that kept state per printer drops it there.

Archiving and restoring are written to the printer log as events, as every mode change is (4.1.5). They use
the log conditions `archived` and `restored`, with the username of the person who did it in `subject`. They
create no notification.

## Restoring

Restoring needs `printers.archive` and can happen at any time.

- The printer comes back with no place, no power source and in no shared light. The person puts it on the
  farm again.
- Its `ever_connected` flag is reset, so the first connection sets the "needs check" latch exactly as for a
  new printer (4.1.4). Nothing from the archive period can be trusted: the bed may have been taken apart.
- Names are unique among active printers only. If another active printer has the name, the restore dialog
  asks for a new one and the request answers `409 name_taken` without it.
- Nothing is lost: log, measurements, backups, photo, settings and notifications are all still there. The
  notifications lose their "archived" mark.

Example: Mittens comes back from repair while a new printer is already called Mittens. The dialog asks for
another name, say "Mittens 2". After the restore, Mittens 2 is in manual or its old mode but cannot enter
auto until someone confirms the check.

## Deleting

`DELETE /api/printers/:id` works only for an archived printer. For an active one it answers
`409 not_archived`. It needs `printers.delete`.

It removes the printer row, its setting values, its log, its bed measurements and its configuration
versions. Files go through the file layer of F21: `detach` for the printer's photo and for each of its
configuration versions before the row goes, as the F21 spec requires of every consumer that cascades. The
notifications about the printer stay, with `printer_id` empty and the printer's name kept, as they do today:
they are a record for people, not data of the printer.

Before the request, the dialog lists what will go ("300 log entries, 12 bed measurements, 8 configuration
versions") and asks to type the printer's name.

## Permissions

| Permission | Allows | Default |
|---|---|---|
| `printers.archive` | archive and restore | every role that has `printers.manage` when the migration runs |
| `printers.delete` | delete an archived printer for good | `admin` only |
| `printers.view` | see the archive list and the archived page | as for active printers |

`printers.manage` no longer lets anyone archive or delete. The new permissions are delivered to built-in
roles through the mechanism from 6.2: they are added to roles that exist and never re-added after the owner
removed them.

## The interface

- The printer's menu and settings have "Archive", an ordinary button. Its dialog says: "History,
  measurements and configuration backups are kept. You can restore the printer from the archive."
- The red "Delete printer" button leaves the printer settings. It lives at the bottom of an archived
  printer's page, behind the dialog above.
- "Archive printer…" lives only in the printer settings, in the "Archive" section at the bottom, and no
  longer in the header of the printer page. A person who may archive (`printers.archive`) but not change
  printers (`printers.manage`) gets the "Printer settings" link too, and the settings page shows them
  only the "Archive" section. For a person who may delete (`printers.delete`), the section adds that a
  printer is deleted for good from its page in the archive, once it is archived. An active printer has
  no delete button anywhere: deleting stays the second step after archiving (rule 5). Owner, 3 November
  2026; plan `docs/superpowers/plans/done/2026-11-03-archive-in-printer-settings.md`.
- Screens are designed through the `better-design` skill and its MCP (ADR 0010), checked against its review
  rules and shown on screen before they are handed over.

## API

| Request | Permission | Result |
|---|---|---|
| `POST /api/printers/:id/archive` | `printers.archive` | 200 with the archive entry; 409 `printing`; 404 |
| `POST /api/archive/printers/:id/restore` | `printers.archive` | 200 with the printer; body `{ name? }`; 409 `name_taken`; 404 |
| `GET /api/archive/printers` | `printers.view` | the archive list |
| `GET /api/archive/printers/:id` | `printers.view` | the entry with counts of log, measurements and versions |
| `GET /api/printers/:id/archive-check` | `printers.archive` | the shared lights the printer drives, for the dialog |
| `DELETE /api/printers/:id` | `printers.delete` | 204; 409 `not_archived`; 404 |

The existing read routes for the log, bed measurements and configuration backups also answer for archived
printers. Their write routes (run a backup, change anything) answer 404 for them, as for an unknown
printer. `GET /api/printers` and the events stream list active printers only; archiving looks like removal
to the web app, which then refetches the archive list. Creating or renaming a printer to a name that an
active printer has answers `409 name_taken`. `GET /api/notifications` takes an optional `printerId`, which
the archived page uses for its notification history.

## Data

Two migrations (`00NN`). The first:

- `printers.archived_at timestamptz` (null for active) and `printers.archived_from jsonb`, both described
  with `describeTable`. `archived_from` holds `{placeName, row, column, locationName}`, copied when the
  printer is archived. Row and column are 0-based, as in the place itself; the value is `null` when the
  printer stood nowhere. The web app writes the "was in" text out from it in the reader's language.
- A unique index on `lower(btrim(name))` where `archived_at is null`. Before it is created, the migration
  renames existing duplicates by adding " (2)", " (3)" and so on to the later ones.

The second copies `printers.manage` to `printers.archive` in every role that holds it and delivers the new
permissions to built-in roles as in 6.2.

`docs/schema.md` is regenerated.

## How it fits with M3, F21, F28 and M2b

M3 (locations, rounds, print blocks, power). The scheduler, rounds, visits and reminders read the farm's
active printers, which exclude archived ones, and a block can only be set on a printer the farm runs.
Archiving clears the place and with it the location, clears the power source and lifts the printer's own
blocks. Deleting keeps its refusal under an open block (`409 printer_has_blocks`) as a guard, although
archiving has lifted them and no new block can be set on an archived printer.

F21 (file storage) has landed: deleting already detaches the printer's photo and each configuration version
before the row goes and purges what nothing else uses. Archiving touches no files; archived printers keep
their configuration backups on the file layer.

F28 (camera light). Archiving takes the printer out of shared lights and clears it as a driver; its own
light descriptors and modes stay. The light service reloads on `printerRemoved`, so its leases and lights
end with the adapter.

M2b (files and printing, not built). A print run keeps a copy of the printer's name, as notifications do,
and survives deleting the printer. Archiving refuses a printer with an unfinished run.

Notification cleanup ({12.4ad}, not built). Closing notifications arrives with that work. Until then an
archived printer only stops raising new ones; the default below is wired when closing exists.

B4 (shutdown state of the farm runtime) is independent. Archiving goes through `farm.reload`, which B4 may
touch, so the plan's farm task rebases on it if it has landed.

## Not in this design

- Moving archived data elsewhere (export, cold storage) and automatic archiving of printers that were
  offline for a long time.
- Archiving of other things (models, profiles, places, roles). Parts, products and plates already archive
  (4.11.6).
- Statistics ({12.4k}); it will use the archive but is a separate feature.
- Bulk archive and bulk delete.

## Defaults

Values the owner did not rule on; the owner approved all of them on 2026-10-31:

- **[default]** Name uniqueness ignores case and spaces at both ends; duplicates found by the migration get
  " (2)", " (3)" in order of `created_at`.
- **[default]** Restore keeps the printer's old mode and relies on the "needs check" latch to keep it out of
  auto.
- **[default]** The API key stays encrypted in the archived row.
- **[default]** Archiving is refused only for printing and paused printers.
- **[default]** The archive filter is hidden when the archive is empty.
- **[default]** The archive list is sorted by archive date, newest first.
- **[default]** `printers.archive` is granted by copying `printers.manage`; `printers.delete` only to
  `admin`.
- **[default]** The "was in" text is not stored. The web app builds it from `archived_from` (the copy taken at
  archiving time) in the reader's language, each time the text is shown.
- **[default]** The archived page shows the log, bed measurements, configuration backups and notification
  history; other panels stay out until someone needs them.
- **[default]** Delete confirmation is typing the printer's name.
- **[default]** Print history, when it exists, keeps a printer name copy and survives deleting the printer.
- **[default]** Archiving a printer closes its open state notifications ("print finished, clear the plate",
  "needs a check", "went offline") with the reason "printer archived", as the notification cleanup design
  (`2026-10-30-notification-cleanup-design.md`) closes any notification whose state ended. Added when the two
  designs were merged; the owner has not ruled on it yet.
