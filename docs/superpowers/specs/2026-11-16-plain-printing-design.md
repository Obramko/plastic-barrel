# Plain printing: one-off files and service plates

Status: designed with the owner on 2026-11-16 (backlog F175, main design {12.4bi}). Built on 2026-11-16,
plan `docs/superpowers/plans/done/2026-11-16-plain-printing.md`.

Everything the farm prints today is a plate version, tied to parts, products and orders. That is right for
production and too much for a print nobody needs to count: a keychain made once for a friend, a test of
new ears, a bed-cleaning pass. Today such a file goes through the slicer address, waits under **Files that
need attention**, and can only be printed after someone links it to a plate whose objects map to parts.

This design adds two things:

- **One-off files.** A file printed without a plate, from the OrcaSlicer plugin or from the farm. It keeps
  its history, mileage and spool use, delivers no parts, and can become a plate later.
- **Service plates.** A plate that yields no parts, for a print that the farm runs again and again but that
  makes nothing to count, such as a single layer over the whole bed that cleans it.

It builds on the M2b files and printing design (`2026-10-31-m2b-files-printing-design.md`, "M2b"), which
already prints a file on a printer once without a plate (M2b 5.1), and on the OrcaSlicer plugin design
(`2026-11-15-orca-plugin-design.md`, "the plugin design"). Decisions the owner made are marked **[owner]**.
Values the owner did not rule on are marked **[default]** and listed in section 12.

The running example: printers Luna, Mittens and Tiger share the printer profile "Cat Tower 0.4". Whiskers
slices in OrcaSlicer with the plugin and may start prints. Ginger may only send files. Tabby runs the farm.

## 1. What the farm does today

{1.1} **Print once** starts a file that is already on a printer and that no plate version holds (M2b 5.1).
The run has a path and no version, delivers nothing, and the farm never read the file.

{1.2} A print started outside the farm is adopted as an `external` run with no version (M2b 4.4). A person
can later bind it to a plate from the run history.

{1.3} A file from the slicer address or the plugin becomes an upload. Anything that is not a version of a
plate already waits under **Files that need attention** until someone links it or discards it. Nothing
expires it. A waiting file cannot be printed.

{1.4} The plugin never starts a print: **Print** and **Send** both send the file, and **Print** only marks
the upload "Upload and print" (the plugin design, Decisions).

{1.5} A plate version must yield at least one part (`validateVersion` refuses `no_yields`).

{1.6} A run without a version adds no filament to the printer's mileage, because the mileage reads the
filament curve that only a version's run records. Its filament is in the printer's job history, but the
statistics skip a history job that a run claimed.

## 2. One-off files

{2.1} A one-off file is an upload in a new state, `one_off`, next to `waiting`, `confirmed` and
`discarded`. It keeps what an upload has: the stored file, its picture, what reading it found, who sent it,
the printer profile it came for and the slicer plate it came from. It is not a plate version and yields no
parts.

{2.2} A file becomes one-off in three ways:

- the plugin's window, choice **Print once** (section 3);
- **Link the file**, a third choice **Print once** beside the next version and a new plate, for a file
  dropped in the browser, sent by a plain slicer or taken from a printer (section 4.3);
- the API: confirming an upload as one-off, and the plugin's session field (section 11).

{2.3} The farm read a one-off file, so every check of a start applies to it (M2b 5.3): the profile the
file was sliced for, the bed, the number of tools and copy mode. A file sliced for "Kitten Mini 0.6" and
sent through the "Cat Tower 0.4" address becomes one-off but starts on no printer of either profile until
someone links it properly; its row says why. **[default]**

{2.4} A one-off file that needs a filament change at a pause (M2b 6.1) does not start: pause changes are
planned from a version's slots and roles. Its row says "Filament changes at a pause need a plate".
**[default]**

## 3. The plugin's window

{3.1} The window **Where does plate 1 of "Keychain cat" go?** gets a last choice, **Print once**, under a
rule, with the line "No plate and no parts. The file stays on the farm among one-off files." **[owner]**

{3.2} Under it, the printers of the address's printer profile, and **Pick on the farm** last: **[owner]**

- a printer that can start now is a choice, with its loaded spool and what is left on it: "Free · PLA
  orange, about 640 g left";
- a printer that cannot is greyed with the reason, in the words of the start dialog: "Plate not cleared",
  "Printing, until 18:40", "Needs a check", "Offline";
- **Pick on the farm**: "The file waits among one-off files. A person starts it from there."

A spool whose remaining weight is below what the file needs adds a warning to the printer's line ("about
30 g left, the file needs 45 g") and never greys it, as in the start dialog (M2b 5.5). The button names the
printer: **Print on Tiger**. With **Pick on the farm** it says **Send**. The boxes **New version right
away** and **Remember for this slicer plate** are hidden while **Print once** is chosen.

{3.3} Who sees what **[default]**:

- the plate choices need `files.confirm`, as today;
- the printers under **Print once** need `prints.start`;
- **Print once** with **Pick on the farm** and **Decide on the farm** need only `files.upload`.

Ginger, who has only `files.upload`, now gets the window too, with **Decide on the farm** and **Print once**
→ **Pick on the farm**. A person whose only choice would be **Decide on the farm** gets no window, as today.

{3.4} The window remembers **Print once** for a slicer plate: the next Send of plate 1 of "Keychain cat"
opens on **Print once** with the same printer when it can start, otherwise on the first printer that can,
otherwise on **Pick on the farm**. A slicer plate linked to a farm plate opens on the linked plate as
today; the link wins. **[owner]**

{3.5} Starting from the plugin. At the finish of the send the file becomes one-off and the farm runs the
start of M2b 5.7 on the chosen printer, with no allocation and the printer's loaded spools. The plugin
cannot show the start dialog, so it takes no override: **[default]**

- a print block in force refuses the start ("Print block until 08:00");
- a full power budget makes the run wait for power, as **Start when power is free** does;
- heaters on with nothing behind them refuse the start.

A printer that cannot start by the time the file arrives refuses it with the reason. The file stays
one-off, and the plugin's notification says so: "Tiger: plate not cleared. The file waits among one-off
files." When the start went, the notification says "Keychain cat.gcode: starting on Tiger" with **Open the
farm**. The run records the person whose address sent the file as the one who started it, with
`started_via` `slicer`.

{3.6} **Print** and **Send** in OrcaSlicer still do the same. The farm starts a print only when the person
chose a printer in the window. A plain slicer without the plugin starts nothing, as today.

## 4. On the farm

{4.1} One-off files are a section **One-off files** on the Plates page, between **Files that need
attention** and the printer profiles. **[owner]** The section is absent when there are none. It lists the
newest first, ten of them and **Show 14 more** under them. **[default]** Each row:

- the picture and the file name;
- who sent it, from where, for which profile and when: "Whiskers · from OrcaSlicer · Cat Tower 0.4 · today
  14:02";
- its state: "Printing on Tiger, 34 %", "Printed 3 times, last on Luna on 15.11 at 08:40", "Not printed
  yet", or the reason it cannot start (2.3, 2.4);
- with `oneOffKeepDays` set (section 7), when it goes: "Removed in 12 days";
- **Print once**, **Link to a plate…** and **Delete**.

Above the list, one line: "Printed without a plate or parts. The farm keeps them until you delete them."
(or "…for 30 days after the last print" with the setting).

{4.2} **Print once** opens the printer picker with the printers of the file's profile, and then the start
dialog of M2b 5.1 for a file, with the farm's reading of it: the camera, the spools of each slot, the
warnings and overrides of M2b 5.5 and 5.6, and the pre-heat to the file's first-layer bed temperature. It
has no allocation and says that the print has no plate and no parts. It needs `prints.start`.

{4.3} **Link the file** gets a third choice, **Print once**, beside the next version of a plate and a new
plate. Choosing it makes the upload one-off and, for a person with `prints.start`, opens the printer
picker of 4.2. It needs `files.confirm`, as confirming does. **[default]**

{4.4} **Delete** asks once and discards the one-off file. Its runs stay in history with the file name and
lose **Repeat**. It needs `files.confirm`.

{4.5} A one-off file that arrives with **Pick on the farm** sends `one_off_waiting` to the people with
`prints.start` who get farm notifications, and to the sender, with a **Print once** link. A one-off that
started from the plugin sends nothing beyond the print's own notifications. **[default]**

## 5. The run of a one-off file

{5.1} The run is a `manager` run with no version (M2b 4.1) and a new reference to its upload. It has no
allocation and delivers nothing when its plate is cleared. Clearing is the plain **Cleared**, as for a
print started on the printer. A cancelled or failed one sets "needs check" like any run.

{5.2} The run follows its upload's reading as a version's run follows its version's: the slicer's time
gives the end until progress takes over, the filament curve is recorded, and the spool runout warning
works (4.5.14 of the main design).

{5.3} Mileage. A run with no filament curve takes its filament from the printer's job history of its own
job. This also mends **Print once** of a printer's file and external prints, which today add nothing
(1.6). **[default]**

{5.4} **Repeat** on a one-off run starts the same file again, on the same printer or another of its
profile, while the file is kept. **[default]**

{5.5} The scheduler never starts a one-off file. **[owner]** It sees the printer as busy until the run
ends, with the end from 5.2, so the visit plan counts it. A start by hand takes a printer the scheduler
reserved, as any start by hand does today; the reservation moves on. The hassle rules and start
confirmations belong to the scheduler's own starts and do not apply.

{5.6} The run shows everywhere a run shows: the printer page, the farm tile, history, the bot and
notifications. Its title is the file name without `.gcode`, and history says "no plate".

## 6. One-off files on printers

{6.1} A one-off file goes to the printer at the start, as a version's file does (M2b 3.3), to
`{printerPathPrefix}/{oneOffFolderName}/{file name}`. `oneOffFolderName` is a farm setting, "One-off" by
default, transliterated like any path when the printer takes no UTF-8 names. **[default]** The farm adds no
marker, since a marker names a version.

{6.2} The farm records the file in `printer_files` with its upload, so a start of it from the printer's
screen is a `printer` run of that one-off file, and keeping space free (M2b 3.4) treats it as a file of the
farm's. A discarded one-off file's copies become files nobody uses and go the same way.

## 7. How long the farm keeps them

{7.1} `oneOffKeepDays`, a farm setting on the **Files** tab. Empty or 0 keeps one-off files until a person
deletes them, which is the default. **[owner]** A number N removes a one-off file N days after its last
run ended, or after it arrived when it never printed, and never while a run of it is open.

{7.2} The removal runs once an hour with the file storage cleanup and discards the upload, which releases
its stored file (one hour of grace, as for any file). The runs keep their history.

## 8. From a one-off file to a plate

{8.1} **Link to a plate…** on a one-off row opens **Link the file**, with every choice it has today plus the
service plate (section 9). Confirming makes the version as today.

{8.2} Every run of the one-off file then belongs to that version: history names the plate and version, and
the version's real print time counts the complete ones. No parts land for them: nobody counted those prints
when they were made. Someone who knows the keychains are on a shelf adds them to stock by hand. **[owner]**

{8.3} A slicer plate remembered as **Print once** (3.4) becomes a link to the new plate when **Remember for
this slicer plate** is ticked in **Link the file**.

## 9. Service plates

{9.1} A service plate yields no parts. **[owner]** It has versions, files, pictures, a real print time,
history, mileage and spool use like any plate. Its versions map slots to filament profiles; there are no
objects to map to parts and no products.

{9.2} It is made in **Link the file** with **New plate** and the box **Service plate, no parts**, and in
the plugin's window with the same box under **New plate**, which makes it at once when the file was sliced
for the address's profile. Whether a plate is a service plate is fixed when it is made. **[default]**

{9.3} It shows in the plates list with the mark **Service**, and in the plate picker of a printer page in a
group **Service** after the plates that are needed now. Order, part and product pages never offer it.

{9.4} Only a person starts it. The scheduler never picks it, since no order needs it. **[owner]** Starting
it on a rule ("after every 20 prints", "before the first print of the day") is backlog {12.4bx}.

{9.5} Its run delivers nothing, and clearing it is the plain **Cleared**: the film of a cleaning pass
still has to come off.

## 10. Permissions

No new permission. **[default]**

| Action | Needs |
|---|---|
| **Print once** in the plugin with **Pick on the farm** | `files.upload` |
| **Print once** in the plugin on a printer | `files.upload` and `prints.start` |
| **Print once** in **Link the file**, **Link to a plate…**, **Delete** | `files.confirm` |
| **Print once** on a one-off row, **Repeat** | `prints.start` |
| A service plate in **Link the file** or the plugin | `files.confirm` |
| `oneOffKeepDays`, `oneOffFolderName` | `settings.manage`, as the other **Files** settings |

## 11. Data and API

- `plate_uploads.state` takes `one_off`. A one-off upload keeps its uses of the stored file (`plate_upload`,
  roles `original`, `thumbnail`, `project`).
- `print_runs.upload_id` (uuid, nullable, references `plate_uploads`, on delete set null): the one-off file
  the run printed. Linking the upload (8.2) sets `version_id` on its runs.
- `printer_files.upload_id` (uuid, nullable, references `plate_uploads`, on delete set null).
- `print_runs.started_via` takes `slicer`.
- `plates.service` (boolean, not null, default false).
- `slicer_plate_links`: `plate_id` becomes nullable, with `one_off_printer_id` (references `printers`, on
  delete set null) and a check that a link names a plate or is a one-off link.
- `describeTable` for the new columns; `pnpm docs:schema`.
- The plugin's session (`POST /slicer/<segment>/farm/sessions`) takes `oneOff: { printerId: string | null }`
  and `servicePlate: boolean` beside `target`. `POST …/farm/plate-links/lookup` returns the printers of the
  profile with whether each can start and why not, its loaded spools, and the remembered one-off choice. The
  finish answers with the one-off upload and the run, or the refusal.
- `POST /api/uploads/{id}/one-off` makes an upload one-off (`files.confirm`). `GET /api/one-off-files` lists
  them with their last run and state. `DELETE /api/uploads/{id}` discards one as today.
- `POST /api/printers/{id}/print` takes a third target, `{ uploadId }`, with spools, overrides and power as
  for a version, and no allocation. The start preview takes `uploadId`.
- `POST /api/print-runs/{id}/repeat` accepts a one-off run while its upload is kept.
- Confirming an upload takes `service: true` with a new plate.
- Notification `one_off_waiting`.
- `pnpm api:generate`.

## 12. Decisions

The owner's, on 2026-11-16:

1. **Both ways from the plugin.** **Print once** in the window starts on a chosen printer at once, or sends
   the file to the farm with **Pick on the farm**.
2. **Only a person starts a one-off file.** The scheduler does not; it only sees the printer busy.
3. **Kept until deleted by default**, with a farm setting for a number of days after the last print.
4. **Linking a one-off file to a plate** moves its past runs to the version, without parts.
5. **Service plates are started by hand.** Starting them on a rule is backlog.
6. **The window remembers Print once** for a slicer plate, with its printer; a linked plate wins.
7. **One-off files live on the Plates page**, in a section of their own.
8. **Plates without parts.** The owner asked for service plates during the grill, for a bed-cleaning print.

Values the owner did not rule on **[default]**:

- Every check of a start applies to a one-off file (2.3); a file that needs a pause change does not start
  (2.4).
- Who sees which choice in the window (3.3).
- The plugin's start takes no override: a block refuses, a full budget waits, stray heat refuses (3.5).
- **Print once** in **Link the file** needs `files.confirm` (4.3).
- Ten rows and **Show N more** in the section (4.1).
- `one_off_waiting` for a file left to the farm (4.5).
- Mileage from the job history for every run without a curve (5.3).
- **Repeat** for one-off runs while the file is kept (5.4).
- The folder `One-off` on printers and no marker (6.1).
- A service plate stays one for good (9.2).
- No new permission (10).

## 13. Out of scope

- Starting a service plate on a rule: backlog {12.4bx}.
- A one-off print through a plain slicer's **Upload and print**: it stays a waiting upload.
- Picking spools in the plugin's window: the start uses what is loaded.
- One-off files with filament changes at a pause (2.4).
- Starting one-off files on several printers at once.

## 14. Testing

- Core: a version with no yields is valid on a service plate and refused on any other; the start refusals of
  a one-off target; the one-off state of the plate link proposal.
- Database: the migration, the new columns' descriptions, the one-off uploads list, the mileage with a run
  that has no curve and a history job.
- API, on the simulator: a plugin session with `oneOff` on a free printer starts; on a printer with an
  uncleared plate it leaves a one-off file and the reason; `Pick on the farm` sends `one_off_waiting`; a
  start of an `uploadId` from the web uploads to the one-off folder and pre-heats; **Repeat**; linking a
  one-off with three runs moves them to version 1 and lands nothing; the keep-days cleanup; a start of the
  one-off file from the printer's screen is recognised.
- Plugin: the window's new choice, its permissions, the remembered choice, the notification of a refusal.
- Web: the section on the Plates page, **Print once** in **Link the file**, the service box and mark, the
  setting.

## 15. User documentation

- `docs/user/{en,uk}/getting-started/orcaslicer-plugin.md`: **Print once** in "Where a plate goes".
- `docs/user/{en,uk}/getting-started/slicer-address.md`: "What happens to a file" names one-off files.
- `docs/user/{en,uk}/getting-started/first-print.md`: one-off files on the Plates page beside **Print once**
  of a printer's file, service plates, and that neither delivers parts.
- Screenshots: the plugin window, the Plates page with one-off files, **Link the file** with **Print once**
  and the service box.

The screens were drawn during the grill (the plugin's window and the Plates page); the drawings are not in
the repository.
