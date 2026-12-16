# A plate's current version and deleting a version: design

Status: designed with the owner on 16 December 2026. It changes two rules of earlier specs: "new work
uses the newest version" (M2a 2.5, `2026-10-31-m2a-catalog-design.md`) and "Deleting a version's file"
(M2b 2.5, `2026-10-31-m2b-files-printing-design.md`). Decisions the owner made are marked **[owner]**,
calls this session made on its own **[my call]**. The mockup is in `docs/design/plate-current-version/`.

## 1. Why

The owner asked for a way to delete a plate version and to mark any version as the current one.

An example. "Wand handles x4" has versions 1 to 4. Version 4 came from a re-slice and prints badly, so the
farm should go back to version 3. Today it cannot: whatever is newest and printable prints. The only way
back is to re-slice version 3's project and send it again as version 5. Old versions that nobody wants
also stay in the list for good; a person can delete their file, and the row stays with "file deleted".

## 2. Goals and non-goals

Goals:

- A person marks any printable version as the plate's current version. New work prints it.
- A person deletes a version. It leaves the plate page and never prints again, while print history and
  statistics keep naming it.

Non-goals:

- Undoing a deletion. The files are gone once deleted, as they are today.
- Sending files to printers when the current version changes. A start uploads what is missing, as now.
- Any change to how spools are shown (another piece of work).

## 3. Approaches

**A pointer on the plate [owner, Q1].** The plate remembers which version is current. "Make current" on
version 3 moves the pointer; version 4 stays in the list. Every place that now takes "the newest version"
to print or to compare takes the current one instead.

**A copy as a new version.** "Make current" would copy version 3 as version 5, marked "copy of version 3",
so "newest = current" stays true. The list fills with duplicates and printers get the same file again
under a new number. Not taken.

## 4. The current version

### 4.1 Which version is current

A plate stores an optional pointer to one of its versions **[owner, Q1]**. The current version is:

1. the version the pointer names, while it is one of the plate's versions and printable;
2. otherwise the newest printable version, which is today's rule;
3. otherwise none: the plate cannot print, as a plate without a printable version cannot today.

Printable keeps its meaning: the version has its file, a print time and a bed temperature.

The pointer is empty for every plate after the migration, so nothing changes for a farm until someone
marks a version. **[my call]**

### 4.2 A new version becomes current

When a plate gets a new version, from a confirmed upload, an automatic version or the slicer plugin, the
pointer empties, so the new version is current **[owner, Q1]**. In the example, a re-slice that arrives
while version 3 is marked current becomes version 5 and prints from then on.

The pointer empties only when the new version is printable. A version made without a print time or a
bed temperature leaves the pointer alone, so the farm does not fall back to the bad version 4 behind a
person's back. **[my call]**

### 4.3 Marking a version current

A person with `files.confirm` marks a printable version current **[owner, Q6]**. The server refuses a
version that cannot print (`version_not_printable`) or that was deleted (`version_not_found`). Marking
the version that is already current changes nothing and is not an error. **[my call]**

What follows from the change:

- New starts, the queue player, the queue outlook, the put-into-queue dialog and the print dialog take
  the new current version at once. Starts already running keep their version (M2a 2.5).
- A start that waits on a printer for a confirmation needs nothing new. The player decides afresh on
  every pass and on a confirmation, and a wait is tied to the row and the plate, not to a version
  (`api/src/player-runtime.ts`), so a confirmed start prints the version that is current when it goes.
- Files already on printers stay there. A start uploads the current version's file when the printer
  lacks it. A send to printers that is under way finishes. **[my call]**

A queue row requires its plates to make the same parts (`checkRow` in `db/queues.ts`), checked when the
row is saved. A version that yields other parts than the current one, such as a version 1 that also
made feather clips, would break that rule for rows that already hold the plate. "Make current" refuses
such a version while any queue row holds the plate (`parts_differ`). The web app shows a fixed
text per code, so the refusal says that queue rows print the plate and does not name them. Deleting a
version is refused the same way when the version that would become current yields other parts.
**[my call]**

### 4.4 What compares with the current version

Every place that picks the version to print, to send or to compare with uses the current version. The
plan lists each one; the main ones are:

- the start of a print from the manager, the queue player and the scheduler's input;
- sending a plate's version to printers ahead of a start, and its overview on the plate page;
- the check that a queue row's plates make the same parts;
- matching a re-slice against its plate **[owner, Q5]**: the file is compared with the current version's
  object names, slots, filament profiles and feeds, and a new version copies the current version's
  object, role and product maps. In the example, a file sliced from version 3's project matches version 3
  and becomes version 5 with version 3's maps. A plate with no current version (every version left has
  lost its file) is compared with its newest version that is not deleted, as today. **[my call]**

"This is version 2 already" for an upload that is byte for byte a version's original stays as it is: it
names whichever version has that file, current or not, and makes nothing current. A deleted version has
no file left, so its bytes uploaded again make a new version. **[my call]**

Places that only label or list versions keep "newest": the "newest" chip, the slicer plugin's list of
plates with their newest number, and sample paths in settings. **[my call]**

## 5. Deleting a version

### 5.1 What it does

A person with `files.confirm` deletes a version **[owner, Q6]**. The version **[owner, Q2]**:

- leaves the plate page, the print dialog, the put-into-queue dialog and every list that offers versions;
- loses its files, as "delete the file" does today: the storage drops the bytes once nothing else uses
  them;
- never prints again and never reaches the scheduler;
- stays in the database, so print history, statistics and notifications keep "Wand handles x4,
  version 2";
- keeps its number: the next version after 4 is 5 even when 4 was deleted.

### 5.2 When it is refused

- The plate's only remaining version cannot be deleted (`last_version`) **[owner, Q3]**. Such a plate
  can be archived instead.
- A version that a print still uses cannot be deleted (`version_in_use`), as today with its file. The
  dialog says to wait until the print ends. **[my call]**
- A version that is already deleted gives `version_not_found`.
- Only a print that runs holds a version. A start that waits for a confirmation does not: the player
  decides afresh and takes the current version. A send of the deleted version to printers that has not
  finished is cancelled, since its file is gone. **[my call]**
- `parts_differ`, as in 4.3.

### 5.3 Deleting the current version

Allowed **[owner, Q3]**. The pointer empties when it named the deleted version, and rule 4.1 picks the
newest printable version that is left. The confirmation dialog names it before the person confirms:
"Version 3 becomes current." When no printable version is left it says "The plate will have no version
to print." **[owner, Q3]**

### 5.4 Deleting only the file goes

"Delete the file of version N" and its route leave: deleting the version does what it did and more.
Versions whose file was deleted before this change stay as they are, with "file deleted", and can now
be deleted too. **[my call]**

## 6. The plate page

One `⋯` menu at the end of each version row holds "Make current" and "Delete version" **[owner, Q4]**.
"Make current" is missing for the current version and for a version that cannot print. "Delete version"
is missing when the plate has one version left.

The current version carries a brass "current" chip, next to the "newest" chip when they differ. When
they are the same version it shows only "current". **[my call]** The paragraph above the table says that
new work uses the current version.

Both actions go through a confirmation dialog. "Delete version" uses `ConfirmDialog` with the `danger`
button. "Make current" asks too, since it changes what the whole farm prints next: "Make version 3
current? New prints of this plate use version 3." **[my call]**

## 7. Data

- `plates.current_version_id`: nullable, references `plate_versions.id`. Described with `describeTable`.
- `plate_versions.deleted_at`: nullable timestamp; set when a person deletes the version. Described with
  `describeTable`.
- The plate repository leaves deleted versions out of a plate's `versions`. A version looked up by id,
  as history does, is still found, with its `deletedAt`.
- A new version's number counts deleted versions, so numbers never repeat.

## 8. API

- `PUT /api/plates/{id}/current-version` with `{ versionId }`: marks a version current. 409
  `version_not_printable`, `parts_differ`; 404 `version_not_found`.
- `DELETE /api/plate-versions/{id}`: deletes a version. 409 `last_version`, `version_in_use`,
  `parts_differ`; 404 `version_not_found`.
- A plate in responses gains `currentVersionId`: the id of the current version by rule 4.1, null when
  none can print.
- `DELETE /api/plate-versions/{id}/files` leaves (5.4).

The exact paths and bodies are the plan's to settle against the API's conventions.

## 9. User documentation

The plate page's versions are described in `docs/user/en/getting-started/first-print.md` and its
Ukrainian twin. They gain a part on going back to an older version and deleting one, and a shot of the
versions table with the menu open.

## 10. Left to the builder

- Where the new core function lives and its name, next to `printableVersion` in
  `core/src/production/plates.ts`.
- The order in which call sites move to the current version, test first, each with a test that shows
  the old version printing once it is marked current.
