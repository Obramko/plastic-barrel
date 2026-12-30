# M2b files and printing: design

Status: designed with the owner on 2026-10-31. Nothing here is built yet. It is the second third of
milestone M2 ({11.3} of the main design, `2026-10-25-farm-manager-design.md`), after the M2a catalog
(`2026-10-31-m2a-catalog-design.md`) and before M2c, queues and their consequences. Backlog item
{12.4av} points here.

M2b takes gcode files in, reads them, turns them into plate versions, puts them on printers and
starts prints, by hand from the manager and later for the M3 scheduler. It records each print as a
run that knows its plate version, the batches its parts go to and its filaments. It stores files with the file storage
layer (`2026-10-30-file-storage-design.md`, F21). It does not mark rejects, repeat prints, clear with
a token or recover after a restart; section 13 lists what M2c must know.

Values the owner did not rule on are marked **[default]** and listed in section 16.

Revised on 2026-11-02: a run allocates its parts to batches of one order or several (M2a decision 13,
M2a 3.8), where it used to print for one order and one batch.

Revised on 2026-11-04 after the M2a screen review (`docs/design/m2a/README.md`): M2a creates no plates
or versions, so the flow of 2.4 is the only way a plate or a version is made; a filament profile
belongs to one printer profile (M2a decision 14); the UI calls a role "colour of the part".

Revised on 2026-11-04: a printer may not take UTF-8 in file names, and then the manager transliterates
them (decision 17, 3.1); a path prefix can be set down to one printer (decision 18, 3.1).

Revised on 2026-11-05: a sliced file already on a printer can be imported, and the manager adopts it
there (decision 19, 2.1, 3.2).

Revised on 2026-11-05 after the M2b screen review (`docs/design/m2b/README.md`): a file already on a
printer can be printed once without becoming a plate (decision 4, 2.1, 4.1, 5.1).

Where this document and the main design disagree, this document wins. It replaces the path template
of {4.6.4} and the "only under its configured paths" rule of {4.6.6} (decisions 7 and 8), and it adds
the confirmation step to {4.11.3} (decisions 3 and 4).

## 1. The owner's decisions

1. Printing is the core and the scheduler sits on top of it. M2b builds the `Dispatcher` of the M3
   plan and a manual start from the manager: upload, farm-side pre-heat, the power budget, the profile
   check, the start and the run record. The farm prints orders by hand as soon as M2b is done.
2. The manager reads gcode from the PrusaSlicer family: OrcaSlicer, PrusaSlicer, SuperSlicer and Bambu
   Studio, which write their settings the same way. A file from another slicer is accepted, and a
   person fills in what the manager could not read. Cura goes to the backlog.
3. Every uploaded file waits for a person to confirm it, with one exception: a re-sliced file of a known
   plate whose object names, slots and filament profiles match the newest version becomes the next
   version by itself, copying its maps, and the manager sends a notification. A farm setting turns
   that off; it is on by default.
4. A file dropped in the browser opens a confirmation dialog, filled in from the file, so that a correct
   guess takes one click. A file from a slicer endpoint takes the endpoint's printer profile. When the
   file names a different printer than the endpoint, it waits for a person in the list of files that
   need attention, and the menu shows a badge. A file that waits, from any source, cannot be printed.
   A file already on a printer can be printed there once without becoming a plate: a calibration test or
   a file printed a single time does not need a plate or a version (5.1). (Revised on 2026-11-05.)
5. In M2b a printer has one filament slot. Files with a manual filament change at a pause print like
   any other. Files for several tools (an IDEX printer, `T0` and `T1`) can be started by hand on a
   printer of their profile. Multi-material units and printers with several slots go to the backlog.
6. A file goes to a printer when a print starts there and when a person presses "Distribute to
   printers". Pushing every new version to every printer that can print it is a farm setting, off by
   default. Deleting old versions from printers goes to the backlog.
7. Files sit in the `gcodes` root of the printer, with no folder of the manager's own. Their path comes
   from a template with text tokens that the farm sets, because farms sort their files in different
   ways: by customer and product, by product alone, by date or by material.
8. The manager never overwrites a file that it did not put on the printer. It overwrites its own older
   file when that file is not printing, and puts the new one beside the printing one otherwise.
9. Starting a file for several tools asks for a spool per tool, filled in from the printer's per-tool
   macro variables, and records what the person confirms. The copy and mirror modes of an IDEX printer
   are not supported in M2b.
10. A plate version keeps its file as long as the version exists. A person may delete the file of an
    old version that no queued or running work uses. Automatic cleanup goes to the backlog.
11. A manual start proposes which open batches get the plate's parts, in the order M2a uses for stock;
    a person may pick another batch or none for each part. (Revised on 2026-11-02 from one batch per
    run, M2a 3.8.)
12. A manual start never refuses because of the spool. It warns about an incompatible filament, a colour
    the batch does not accept and a spool that may run short, and lets the person decide.
13. A print block and the power budget can both be overridden at a manual start, after a warning. For
    the power budget, the person picks "start now" or "start when power is free". A plate that is not
    cleared or a printer that needs a check opens a window with the printer's camera and the "Checked"
    and "Cleared" buttons, because most of the time a person can see the bed on camera.
14. "Upload and print" from a slicer stores the file like a plain upload. The manager starts nothing; the
    notification links to the start dialog.
15. A printer paused at a manual filament change shows in "Load filament" with what to load and a spool
    picker, and the change goes into the run. The scheduler starts such plates only after a person
    confirms. Planning filament changes around when people are present goes to the backlog.
16. Six permissions, set out in section 8.
17. Whether a printer takes UTF-8 in file names is a setting on the printer model, the printer profile
    and the printer. When a printer does not, the manager transliterates the path it puts there.
18. A path prefix goes in front of every path the template gives. It is a setting on the farm, the
    printer model, the printer profile and the printer, so one printer can keep the manager's files in a
    folder of its own.
19. A sliced file already on a printer can be imported instead of slicing it again. The manager adopts
    the file on that printer, marks it when it is not where the template would put it, and offers to
    move it there or to upload a copy there.

Backlog items that came up are listed in section 15.

## 2. Files coming in

The running example is the cat wand toy of M2a: a handle, a feather clip A and a feather clip B. The
farm has printers Luna, Mittens, Tiger and Socks, and an IDEX printer called Twins. Luna, Mittens and
Tiger share the printer profile "Cat Tower 0.4".

### 2.1 Uploads

An upload is a gcode file that came in and is not a plate version yet. It has the stored file, the
name it came with, its source, the person who sent it (for a slicer endpoint, its owner), what reading it
found (2.2), the plate and profile the manager proposes (2.3), the reasons it needs attention, and a
state: `waiting`, `confirmed` or `discarded`.

Files arrive four ways ({4.6.2}):

- dropped in the browser, which opens the confirmation dialog of 2.4 at once;
- sent by a slicer to the endpoint of a printer profile (2.6);
- posted to the public API, which behaves like the browser without the dialog: the upload waits;
- imported from a printer: a person picks sliced files in the printer's `gcodes` root, the manager
  downloads each (a read; nothing on the printer changes) and it waits like a browser upload. The
  printer's profile takes the place of an endpoint's in 2.3, so a file sliced for another profile
  waits with "sliced for Kitten Mini 0.6, taken from Luna (Cat Tower 0.4)". Once confirmed, the file
  is adopted on that printer (3.2).

A file already on a printer can also be printed once without coming in at all (5.1): nothing is
copied into the manager and no upload is made.

The bytes are stored with kind `gcode` (F21 section 3) as they arrive: streamed to disk, hashed while
received, never held in memory. The upload uses the file with consumer `plate_upload` and role
`original`. A discarded upload releases it.

The `gcode` kind accepts text that starts like gcode. It rejects PrusaSlicer's binary gcode (`.bgcode`),
which Klipper does not read, and 3MF, which comes later ({4.6.3}), each with a reason the person can
read. **[default]**

### 2.2 Reading a file

The manager reads the file itself, on the server, before any printer sees it. Moonraker reads metadata
too, but only once a file is on a printer.

For the PrusaSlicer family it reads the settings block the slicer writes as `; key = value` comments,
and the body for what the settings do not say:

- print time (`estimated printing time`), the first-layer bed temperature of each filament and the
  nozzle diameter of each extruder;
- the printer: `printer_settings_id`, `printer_model`, `printer_variant`;
- the filament slots: per slot the filament profile name (`filament_settings_id`), the material
  (`filament_type`) and the grams (`filament used [g]`);
- how each slot is fed: by a tool of its own (several extruders), by a manual change at a pause
  (`single_extruder_multi_material` with `manual_filament_change`), or by a multi-material unit
  (`single_extruder_multi_material` without it);
- the number of filament changes at a pause (`M600` or the slicer's change gcode) and the share of
  the print time before each, for 6.1;
- the objects of `EXCLUDE_OBJECT_DEFINE`, with their names and outlines;
- whether the file switches an IDEX printer into copy or mirror mode (`SET_DUAL_CARRIAGE` with
  `MODE=COPY` or `MODE=MIRROR`);
- the largest thumbnail.

Every filament profile the file names and the farm has not seen is created through M2a's
`createProfile` for the printer profile of 2.3, which returns the existing one for a known name and
printer profile (M2a decision 14).

The thumbnail is stored with kind `image` and attached to the version with role `thumbnail` once the
upload is confirmed. A part without a picture takes it (M2a 2.1).

A file from any other slicer gives what the manager can find without the settings block: the objects
of `EXCLUDE_OBJECT_DEFINE` and the thumbnail if there is one. The person enters the rest when
confirming: print time, bed temperature, slots with their profiles and grams. A file whose print time
is unknown is printable; M3 treats it as a plate it cannot place in rounds until it has one. **[default]**

### 2.3 Which plate and which profile

The profile comes first, because a file is never printed on a printer it was not sliced for
({4.6.8}).

- From a slicer endpoint, the profile is the endpoint's. When the file names a printer model, variant
  or nozzle that does not belong to that profile, the upload needs attention with the reason "sliced
  for Kitten Mini 0.6, sent through Cat Tower 0.4".
- From the browser or the API, the manager looks for profiles whose model has the file's
  `printer_model` and `printer_variant` (kept for imported models, {4.6.8}) and whose nozzle has the
  file's diameter. When exactly one fits, the dialog picks it; otherwise the person picks.

Revised on 2026-12-21: a farm got files of different projects as `print.gcode`, and a match by name made versions of whichever plate last came from one. The plate is
now found by what the file holds.

The plate is the one of that profile whose current version gives the same parts in the same counts,
with each object's part taken as in 2.4; objects that are no part are compared by name. One clip and
five clips are two plates. The file name, without its extension and without a version suffix ("Wand
handles x4 v3" is "Wand handles x4"), is compared with the plate's name and with the name of the file
its newest version came from, and only supports a match:

- it picks one of several plates with the same parts;
- it finds a plate with the same number of pieces when some of them are the plate's and the farm knows
  nothing about the rest, such as a renamed object;
- it decides alone for a file, or a plate, without objects.

A slicer plate linked to a plate by a person (OrcaSlicer plugin design, release 2) goes to that plate,
unless the farm knows its objects as parts and the plate has none of them. Several plates that fit are
no match. With no match the dialog proposes a new plate named after the file. **[default]**

### 2.4 Confirming an upload

The confirmation dialog shows what the manager read and lets the person set:

- the printer profile and the plate, or a new plate with its name and tags;
- the object-to-part map: each object to a part, a new part made on the spot, or "not a part" for a
  purge tower or a test piece ({4.11.3}). An object takes the part the previous version gave it, else the
  one it was confirmed as in the current version of any plate, for any profile, else the part of its name.
  Object names confirmed as different parts are not guessed, and a file that waits looks its unknown
  objects up again when it is opened. "handle_1" to "handle_4" become four handles;
- the role map of M2a 2.5, which the dialog calls "Which slot prints which colour of the part", filled
  in by itself in the cases M2a lists;
- for each slot, the filament profile (one of the chosen printer profile), the grams and how it is fed,
  with what the file said filled in;
- print time and bed temperature, when the file did not say;
- the products of the parts: a product found by its parts, a new product whose quantities come from
  the ratio of the file's counts, or several, one card each. A part moves between them or stays with
  no product. This needs `catalog.manage`, and products are made in the same transaction as the plate;
- the name of a new plate, picked from proposals built from the object map, with the printer details
  of `plateNameModel` and its neighbours (section 7) added; the file name or an own name also do.

An object named only by a number takes the part of the object above it. Decisions 8 to 12 of F89 and F86
in `docs/design/m2b/README.md` hold the details.

Confirming creates the next version of the plate (M2a 2.5), with its yields counted from the object
map. The upload becomes `confirmed` and releases its use of the file; the version takes it (2.5).

An upload that is byte for byte the original of the plate's newest version creates nothing; the
person sees "this is version 3 already". **[default]**

#### Automatic versions

Revised on 2026-11-07, the owner's decision: a person confirms every new version, so
`plateAutoVersion` is off by default. With it off, a re-slice waits under "Files that need attention"
like any other file, with its plate proposed. The setting stays for farms that want this.

When `plateAutoVersion` is on (section 7), an upload from a slicer endpoint that matches a plate (2.3)
whose newest version has the same object names, the same number of slots, the same filament profile
per slot and the same feed per slot becomes the next version with no dialog, when the file name or a
link points at that plate too. The object map, role map and tags are copied. The notification says "Wand handles x4:
version 3 from OrcaSlicer, maps copied". An upload from the browser always shows the dialog.

#### Files that need attention

Every upload in state `waiting` is listed on the plates screen under "Files that need attention",
each with its reason: new plate, profile mismatch, changed objects,
changed slots, unknown slicer. The menu item shows how many there are to people with `files.confirm`.
A person confirms or discards each one there. An upload waits until someone does; nothing expires it.
**[default]**

The M2a screen review drew this list and the dialog: frames `plate-inbox` and `upload-confirm` in
`docs/design/m2a/`. The plates screen says "Slice in your slicer, send the file here, then link it to a
plate" and has "Upload a file"; the dialog is titled "Link the file" and offers the next version of the
matching plate or a new plate. M2a has no other way to create a plate or a version (M2a 2.5), so this
flow is how a farm sets up its plates.

### 2.5 The files of a plate version

A version has three files, each attached through the file storage layer:

- `original`: the bytes as uploaded;
- `marked`: the original with the marker of {4.6.5}; this is the file that goes to printers;
- `thumbnail`: the picture of 2.2, when the file has one.

The marker is a line that makes the print announce the version on the printer's console where the
printer can (`RESPOND` or `M118`), placed after the settings and thumbnail blocks so that slicer and
metadata detection still work, and harmless where the command does not exist. Its exact form is left
to the builder ({13.3}). The manager keeps the hashes of both files ({4.6.5}).

Versions stay immutable (M2a 2.5), so the files are kept in a table of their own, not on the version
row.

#### Deleting a version's file

A person with `files.confirm` may delete the files of a version that is not the plate's newest and
that no queued or running work uses. The version stays for history with the
mark "file deleted", is no longer printable and never reaches M3. The storage layer removes the bytes
once nothing else uses them (F21 section 5). Nothing deletes version files automatically (backlog
{12.4ba}).

### 2.6 The slicer endpoint

Each person with `files.upload` can have a slicer endpoint for each printer profile ({4.6.2}): an
address and a key of their own, which they create, show and replace on the profile's row in Printer
models. Nobody sees or replaces another person's. The endpoint speaks the part of the OctoPrint API that
slicers use for "Upload" and "Upload and print": `GET /api/version` and `POST /api/files/local` with
the key in `X-Api-Key`, under an address of its own such as `https://farm.example/slicer/<endpoint>/`.
The address and key name the profile and the person, who is recorded as the sender of every file that
comes through it. A wrong key, or an owner who no longer holds `files.upload`, gets 403. The endpoint's
routes do nothing else. Until 2026-11-14 an endpoint belonged to the profile and everyone shared it; see
`2026-11-14-personal-slicer-addresses-design.md`.
The same address also answers the upload part of Moonraker's API (`GET /server/info`, `POST
/server/files/upload`), for slicers set up with host type "Moonraker"; see
`2026-11-14-slicer-moonraker-api-design.md`.

"Upload and print" sends `print=true`. The endpoint answers as if the file was stored and nothing
started, stores it as a plain upload, and the notification about it carries a "Print" link that opens
the start dialog of section 5 with the plate chosen, after the confirmation dialog when the upload
waits (decision 14).

## 3. Files on printers

### 3.1 The path template

`printerPathTemplate` (section 7) gives the path of a version's file under the `gcodes` root, without
the `.gcode` extension, which the manager adds. Its tokens:

| Token | Becomes |
|---|---|
| `{plate}` | the plate's name |
| `{version}` | the version number |
| `{profile}` | the printer profile's name |
| `{customer}` | the one customer of every product whose BOM has a part the plate yields; else the shared folder |
| `{product}` | the one product whose BOM has every part the plate yields; else the shared folder |
| `{material}` | the material of the slots, joined with `+` when they differ ("PLA+TPU") |
| `{date}` | the day the version was created, `YYYY-MM-DD` |

The default is `{customer}/{plate} v{version}`, so the wand handles land at
`Cat Café/Wand handles x4 v3.gcode`. A plate of clips that two customers' products use lands in the
shared folder, `sharedFolderName` ({4.6.7}), "Shared" by default. **[default]**

Each token's value has `/`, `\`, control characters and leading dots replaced, so that a value never
makes a folder of its own or leaves the root. A template that would give an empty path is refused when
saved.

`printerPathPrefix` (section 7) goes in front of that path, empty by default. **[default]** It may hold
folders ("farm/" or "cat-tower/shelf-2"); a slash is added between it and the template's path when it
has none at the end. It takes no tokens. It is checked when saved: no leading `/`, no `..`, no empty
folder, no backslash and no control characters. With the prefix "farm", the wand handles land at
`farm/Cat Café/Wand handles x4 v3.gcode`.

The path is built for each printer. When `printerFileNamesUtf8` (section 7) is off for that printer,
every token's value, the template's own text and the prefix are transliterated to ASCII after the
replacements above: Ukrainian letters by the official 2010 transliteration table (so "Котяча вудка"
becomes "Kotiacha vudka"), letters with diacritics without them, and any other character that is not
ASCII becomes `_`. **[default]** So one version can sit at `Cat Café/Wand handles x4 v3.gcode` on one
printer and at `Cat Cafe/Wand handles x4 v3.gcode` on another; the manager keeps the path it used for
each printer (3.2). When two plates transliterate to the same path on one printer, the file already
there counts as one the manager may not overwrite for the other plate (3.2, rule 5), so the second gets
` v{version}` and then a short hash.

A changed template or prefix applies to files put on printers from then on. Files already there keep their
paths, and the manager still knows them (3.2).

### 3.2 What the manager knows about a printer's files

For every printer the manager remembers each file it put there: the path, the version, the hash of
the bytes and the size and modification time Moonraker reported after the upload. That record is how
it recognises its own files (4.4) and how it knows what it may overwrite.

Before an upload the manager reads the directory of the target path through Moonraker:

1. Nothing at the path: upload there.
2. Its own record for this version, with the same size and time: the file is there already; nothing
   to do ({4.6.4}, the M3 `uploadPlate` contract).
3. Its own file of another version, not printing or paused: overwrite it.
4. Its own file that is printing or paused, which Moonraker refuses to overwrite: put the new file
   beside it, with ` v{version}` added to the name when the template has no version in it.
5. A file the manager did not put there, or one whose size or time changed since: never overwrite it.
   Add ` v{version}` to the name, then a short hash if that is taken too.

An imported file, once confirmed, is adopted: the manager records it on its printer as its own, with
the original's hash and the size and time the printer listed, so a start there uses it without an
upload. It has no marker; its prints are found by path. When its path is not the one the template
gives, the manager marks it "not where the manager would put it" and offers "Move" (rename it on the
printer to the template's path, checked as above) and "Copy there" (upload the marked file to that
path and keep the adopted one). With both on a printer, a start uses the copy.

The write guard (`createWriteGuard`) loses its `plastic-barrel/` prefix: an upload may go anywhere
under `gcodes`, but only to a path the caller has just checked this way. The guard keeps refusing
other roots, `..`, empty segments and backslashes.

#### Printers that share a folder

Several printers can use one `gcodes` folder, such as three printers on one computer with one Moonraker
data folder. A setting on the printer (`filesFromPrinterId`, `printers.manage`) says "takes its files
from the folder of printer X". One printer owns the folder and the others point at it. A printer that
others point at cannot point at another one, and a printer cannot point at one that points elsewhere.

The printers of a folder use the owner's records, path prefix and file names, so a file goes there once
and counts as there for all of them. When a printer starts sharing, the owner gets the records it held;
where both know a path, the later file counts. A printer that stops sharing has its earlier records
again, and the owner keeps what it learned. A printer with a run that has not ended keeps its folder.

Uploads, moves and reads go through the printer that was asked. While it does not answer they go through
another printer of the folder that does. A write needs `PB_PRINT_WRITE_HOSTS` to allow the printer that
was asked and the printer it goes through. Uploads to one path of a folder run one at a time.

Rules 3 and 4, "Move" and "Copy there" treat a file as busy when any printer of the folder prints it,
holds it paused or has an open run with that path. Moonraker refuses to overwrite only the file its own
printer prints, so that refusal does not protect the other printers.

Archiving the owner passes the folder to the oldest printer that shares it: that printer gets the
records and the others point at it. An archived printer leaves the folder and comes back with one of its
own. Only an archived printer can be deleted, so a delete leaves nobody pointing at it.

### 3.3 When a file goes to a printer

- At a start, when the printer does not have it (2 above), before pre-heat begins ({4.2.1}).
- When a person presses "Distribute to printers" on a plate: its newest version goes to the printers
  of its profile they tick. Every working printer is ticked. A printer that is idle gets it now, one
  that is printing after its print, one that is offline when it is back. A printer out of service goes
  only when ticked by hand, and one short of space not at all. A folder several printers share gets
  the file once, through a printer of the folder that is online and not printing.
- When `filesAutoDistribute` is on (section 7): a new version goes out as if someone pressed the
  button.

A distribution is stored, so its waits outlast a restart. A new version of the plate drops the waits for
the older one, because a start prints only the newest (5.2). Anything unfinished can be stopped, a file
on its way included. A broken upload is tried once more a minute later; a printer that fell offline
waits for its return instead. A second failure stays failed until a person tries again, and it blocks
no print, since a start sends the file itself.

A distribution sends at most `printerUploadConcurrency` files and hands over the next one only when one
is done, so a start's upload never waits behind a distribution's line.

Uploads to printers run at most `printerUploadConcurrency` at a time across the farm ({4.2.1}), 2 by
default **[default]**, stream the stored bytes without holding them in memory, and send the SHA-256 as
Moonraker's `checksum`, so a damaged transfer fails with 422 and is tried again once. **[default]**

One printer takes one upload at a time, whatever the farm allows: a second upload to it waits for the
first to finish and holds no farm slot while it waits. Service files, distributions and the file of a
start all queue the same way. Some printers' Moonraker writes every upload to one temporary file, so the
second of two uploads at once fails with 500; on 2026-11-10 that broke a start. (Changed 2026-11-10.)

In M2b the manager deleted no files from printers (backlog {12.4az}). Since 15 November 2026 it keeps
free space on them when someone asks it to (3.4).

### 3.4 Keeping space free on a printer

Added on 15 November 2026 (backlog F114). Printers have small storage, and files pile up until an upload
fails for lack of space. The manager can delete old files so that a set amount of space stays free.

**The target.** `printerKeepFreeMiB` and `printerKeepFreePct` (section 7) say how much space to keep
free, on the farm, a model, a profile or a printer. The target is the larger of the two: with 500 MiB
and 10 % on a 4 GiB card, the manager keeps 500 MiB free; on a 16 GiB card, 1.6 GiB. Both are 0 by
default, and 0 and 0 means the manager deletes nothing. **[default]**

**When it looks.**

- Before each upload to the printer, the file of a start, a distribution or a service file: it makes
  room for the file and the target together, so the upload leaves the target free. This runs in the
  printer's upload turn (3.3), so no second upload slips in between.
- Every 10 minutes, for every printer that answers and that this server may write to: a person or a
  timelapse may have filled the card meanwhile. **[default]**

Each time it reads the folder's free space and every file under `gcodes` from the printer itself, never
a remembered figure. When the free space reaches the target, it deletes nothing.

**What may go.** The manager's own files: those it uploaded and that the printer still lists as it left
them (3.2). With `printerDeleteOthersFiles` on, also files it did not put there: a person's file, an
adopted or bound one (R16, M2c R14), and its own file that changed since. Only print files go
(`.gcode`, `.g`, `.gco`, `.bgcode`), never anything in a hidden folder such as `.thumbs`.
**[default]**

**What never goes.**

- A file any printer of the folder prints or holds paused, and the file of an open run (a start under
  way included).
- The version of a reservation of any printer of the folder: the file a scheduled start is about to
  print.
- The files of plates queued for a printer of the folder: the version of every plate the scheduler
  could give that printer now, from the orders of the queues it serves.
- Service files (M2c 5.1).
- A file used in the last 24 hours: uploaded, changed or started then. Without this, a file just sent
  by a distribution could be deleted by the next look while the card is still short. **[default]**

**Which first.** The file whose last use is oldest goes first. A file's last use is the latest of its
modification time on the printer, when the manager recorded it, and when a run on that path last
started on a printer of the folder. The manager deletes one file at a time until the free space
reaches the target, adding each deleted file's size to the free space it read. When the files it may
delete are not enough, it deletes all of them and the upload goes ahead anyway: it may still fit.
**[default]**

**What it writes down.** Every deletion is an entry in the printer's log, condition `file_deleted`:
the subject is the path, `message` says whose file it was (`own` or `others`), and `value` is the free
space in bytes the manager read before this round. The record of a deleted file goes.

**Failures.** A file the printer refuses to delete because it is in use stays, and the next one is
tried. A printer that stops answering ends the round. A failed round never stops an upload.

**Writes.** A deletion is a write: it needs `PB_PRINT_WRITE_HOSTS` to allow the printer, like an upload
(R1). A file the manager did not record goes through its own check in the write guard: a path the
printer has just listed, inside `gcodes`, with no hidden folder and a print file's extension.

**Printers that share a folder** use the settings of the folder's owner, as for the path prefix (3.2),
and the protections above count for every printer of the folder.

## 4. Print runs

### 4.1 The run

A print run ({3.11}) is one print on one printer. It records:

- the printer with a copy of its name, so the run survives deleting an archived printer (printer archive
  design), and the plate version when the file is known; a one-off print (5.1) has a path and no version;
- its allocation: how many of each part go to which batch, of one order or several, or to none
  (decision 11, M2a 3.8); a one-off print has none and delivers nothing (4.3); a start by the scheduler gets its batches when the run is created (11.1,
  item 1);
- the yields of the version at the time, so that later version changes do not alter it;
- its source: `manager` (started from the manager), `printer` (a file of the manager's started from the
  printer's screen or another client, 4.4) or `external` (a file the manager does not know);
- who started it, when a person did;
- the path on the printer and Moonraker's job id, so M2c can find it in the printer's history;
- its filaments (4.2);
- its state and the times it reached each one;
- for a run that ended complete, how long the job printed, pauses left out (Moonraker's
  `print_duration`), from which the version's real print time comes (scheduler spec 17.7). The time
  each state was reached keeps only the last one, so it cannot give the print time.

States, following {4.2}: `waiting_for_power`, `uploading`, `preheating`, `starting`, `printing`,
`paused`, `ended` with an outcome (`complete`, `cancelled`, `error`), and `unclear` when a start was
sent and its outcome is not known ({4.2.3}). The names and transitions are the builder's ({13.1}).
A printer with a run that has not reached `ended` or `unclear` cannot be archived (printer archive design).

### 4.2 The filaments of a run

For every slot of the version, the run records the spool and the Spoolman filament it started with,
or a manual filament (M3 plan I18), or unknown. When the spool of a slot changes during the print, the
run records the change: the slot, the time, the new spool and filament.

- A printer with one slot reports its spool through Moonraker's active spool. A change seen through
  `notify_active_spool_set` during the print is a change of the slot that is printing then.
- A pause change (6.1) is a change of slot: the spool picked for the next slot is that slot's spool.
- On several tools (6.2), the spools of the start dialog are recorded per tool, and a change of the
  active spool counts for the tool that `toolhead.extruder` names at that moment.
- A spool changed while the start is under way, such as while the bed heats, is a change too. The run
  records it once it prints.

When the run's parts land (4.3), each role's filament is the filament of the slot that prints that role:
one id, or several when the slot changed filament during the print (M2a decision 6).

### 4.3 What a run delivers

M2a counts parts that running prints will deliver as `running` (M2a 3.1) through its `RunningWork` port,
which returns nothing until M2b. M2b implements it: each line of a run's allocation counts for its
batch from the moment the run is created, waiting for power included, until its parts land or the run
ends without parts. **[default]**

Until M2c adds outcomes, M2b settles runs this way:

- a run that ended `complete` delivers every part as good when its plate is cleared ({4.2.10}, one tap
  marks every part good), through M2a's "record good parts from a print run";
- a run that ended `cancelled` or `error` delivers nothing ({4.2.5}).

M2c replaces this with the clearing outcome, rejects and `exclude_object` (section 13). **[default]**

### 4.4 Prints started elsewhere

When a print starts without the manager, the adapter sees the file name in `print_stats.filename`.

- A path the manager recorded (3.2), with the same size and time, or a print that announces the
  version through the marker: the run's source is `printer` and its version is known. It has no
  allocation, so its parts go to free stock (M2a 9.2).
- Anything else is an `external` run with no version. M2c lets a person map it later (M2a 9.2).

## 5. Starting a print by hand

### 5.1 Where a start begins

- On a printer's page: "Print", then a plate.
- On an order's page: "Print for this batch", then printers.
- On a part's page: "Print", then a plate per printer profile and printers. (Added on 2026-11-11.)
  The plates are those not archived whose newest printable version yields the part, the most of the
  part per print first, then by name, each with how many one print gives. A plate under "Where it is
  used" that is among them opens the same dialog on that plate. No order comes first: each start
  allocates as usual.
- On a plate's page: "Print", then printers. (Added on 2026-11-11.) The button is off, with the
  reason beside it, when the plate is archived or has no printable version.
- From the notification about an upload, through its "Print" link (2.6).
- On a printer's page, on a file of that printer that no plate version holds: "Print once". (Revised on
  2026-11-05.) The start dialog has no allocation and says that the print has no plate and no parts. The
  manager did not read the file, so it cannot check the file's profile; the dialog shows the nozzle the
  printer reports for the file beside the profile's. The start sequence of 5.7 runs without step 1, and
  just before the start it checks that the file still has the size and time the person saw. A file
  without a first-layer bed temperature in the printer's metadata skips the farm's pre-heat (steps 3 and
  4) and heats the bed itself. The refusals of 5.3 that concern the printer apply; those that need the
  manager's reading of the file do not. The run (4.1) records the path, no version and no allocation, and
  delivers nothing when the plate is cleared.

The plate picker on a printer's page lists only the plates that printer can print now, and opens that
printer's files behind a button; a file that a plate version holds chooses its plate, any other offers
"Link to a plate…" and "Print once" (`docs/design/m2b/README.md`, decisions 1a and 5).

Revised on 2026-11-07: the picker groups the plates by what is needed now, by product or by part, with
filters and a sort by how close a print comes to a planned visit (F89 in the same README).

The printer picker lists printers that can print the plate first, then the rest with the reason they
cannot. Revised on 2026-11-11, after the owner tried the first picker on a phone: the order's page, the
part's page and the plate's page share one dialog that starts a plate on many printers at once, up to
the whole farm. It has one section per printer profile, one under the other, each with its own plate
field (absent on a plate's page, and a plain line when the profile has one plate) and a tick for each
printer of that profile; "Select all" ticks every printer of the section that can print now. Printers
that need a check or cannot print stay in the list, greyed, with the reason. The button at the bottom
stays in view and counts the ticks across sections ("Start on 4 printers"). There is no camera and no
start dialog: the printers start one after the other, each with its start preview's allocation (this
order first on an order's page), the spool it has and the power wait. A printer whose spool is not
linked to the file's filament profile, or whose colour the order refuses, is not started: its row says
so and offers the usual start dialog ("Start by hand"). Every row then says whether its printer started
or why not.

### 5.2 What the start dialog chooses

- Plate: only plates whose newest version is printable and whose profile is the printer's.
- Allocation: the dialog proposes, for each part the plate yields, the open batches that get it, by
  M2a 3.8 with orders in the order of M2a 3.3 (queue priority, order priority, the order's age). A
  plate of a cat wand handle and a scratching post base shows two lines: "1 handle: batch 2 of Cat
  wands" and "1 base: batch 1 of Scratching posts". The person may pick another open batch that needs
  the part, or "no order", in which case that part goes to free stock. Started from an order's page,
  the dialog puts that order first.
- Spools: for a plate with one slot, the printer's loaded spool. For several tools, one spool
  per tool (6.2). Each choice uses the spool picker of M2a decision 2: compatible spools first, then
  unknown and incompatible ones, marked.

### 5.3 What a start never does

These refuse the start, with the reason shown:

- a file whose profile is not the printer's, or whose objects do not fit the printer's bed, or that was
  sliced for more tools than the printer's profile has ({4.6.8});
- a version without a file, or an upload that still waits (decision 4);
- a printer that is offline, printing, paused, heating for someone else or out of service;
- a file that sets copy or mirror mode (decision 9).

The printer's bed in the first line is what that printer reaches: the rectangle of Klipper's
`toolhead.axis_minimum` and `axis_maximum`, wider or narrower than the catalog's bed, since two printers
of one profile may differ. The catalog's bed counts for a printer that is offline or reports no limits,
and for a bed that is no rectangle, because limits only tell the box around it: a delta reports the
square around its circle. The catalog's excluded area counts either way.

A heater can keep a target with no job on the printer and no run of the manager's behind it: a job that
failed in a start macro leaves its targets on a Klipper whose `on_error_gcode` does not switch them off,
extra bed zones included, and a person can set a heater by hand. Klipper keeps `print_stats` in `error`
until the next print, so once the plate is cleared this printer is `heating`. The state is right, since
a heater has a target, and the refusal stands. It names the heaters ("Bed outer zone: 70 °C"), the
printer shows as "Heaters on, no print", and two ways out are offered: "Turn the heaters off" here
and "Ignore and start" (5.6). A real print, a paused job and a heating that belongs to a run keep the
refusal with neither.

"Turn the heaters off" is on the printer page and in the start dialog for as long as such heat stands,
also while the plate still waits to be cleared. After one confirmation it sends `TURN_OFF_HEATERS`
through the write guard, which switches off every heater of the printer whoever set it. It needs
`printers.operate`, and the printer log names the person.

The printer's own words stay on screen in both cases: `print_stats.message`, which says why a job
stopped, and `display_status.message`, which `M117` sets. The printer page, the walk-through slide and
the start dialog and its check window show them as the printer wrote them. A run that ends in `error` takes
`print_stats.message` as its reason.

### 5.4 Plate not cleared, printer needs a check

When the plate is not marked cleared or the printer needs a check ({4.1.4}), the start dialog does not
offer the start yet. It opens the printer's check window: the camera, what the manager knows ("print
finished at 14:20", "needs check: Klipper error"), and the buttons "Checked" and "Cleared". Each does
what it does elsewhere, with `printers.operate`. Once both are done, the dialog goes on.

### 5.5 Warnings about the spool

The dialog never refuses because of a spool (decision 12). For each slot it may warn:

- The spool's filament is not linked to the slot's filament profile. The person
  chooses "save this compatibility" (`filaments.map`) or "this time only" (M2a decision 2).
- A batch's colour rule does not accept the filament. The dialog says
  "pink ears will not count for batch 2 of Cat Café" and offers another batch that accepts it, "no
  order", or starting anyway; then the parts land as M2a 3.4 says. The proposal of 5.2 already skips
  such batches; the warning comes when the person picks one.
- Spoolman's remaining weight is below the slot's grams: "about 30 g left, the plate
  needs 45 g: a spool change during the print". Spoolman tends to overcount use ({4.5.4}), and the
  filament sensor, not the estimate, says whether filament is there.

### 5.6 Overrides

- A print block ({4.3.17}) is in force: the dialog says which block and until when, and starts after a
  confirmation. Needs `prints.override`.
- The power budget ({4.4}) is full: when the printer's power source has no free slot, the dialog says so and
  offers "start when power is free" (the run waits in `waiting_for_power` and starts on the next
  `power_freed`; it can be cancelled) or "start now", which heats over the budget after a warning and
  needs `prints.override`. A start over the budget is recorded on the run and in the printer's log.
- A heater holds a target with nothing behind it (5.3): the dialog says which, and "Ignore and start"
  starts as on an idle printer: the farm's bed target, when the file has one, replaces the one set, and
  other heaters stay as they are until the print's own G-code sets them. A start that fails switches
  off every bed it set. Needs `prints.override`. It is recorded on the run and
  in the printer's log with the person's name.

### 5.7 The start sequence

A start, by hand or later by M3, runs these steps for one printer under one lock. The run is created
first, with its allocation (4.1).

1. Upload the file when the printer lacks it (3.2).
2. Claim the power slot, or wait for one, unless overridden (5.6).
3. Pre-heat the bed on the farm's side ({4.2.2}): every bed heater, or one when the printer is set so,
   to the version's first-layer bed temperature, clamped to each heater's `max_temp`. With several
   slots, the highest first-layer bed temperature among them. **[default]** On a printer with
   `homeWhileHeating` on, send `G28` right after the bed targets, unless the printer reports every axis
   homed, so the homing runs while the bed heats. The print's own start G-code must skip a homing that
   is done already; the setting is for printers whose start G-code does. A homing that fails ends the
   start at once: the heaters go off, the run ends as `error` with "homing failed: " and the printer's
   message, and the printer needs a check (`homing_failed`), as on a pre-heat timeout. A cancel during
   the homing takes effect when it returns, since Klipper cannot stop a `G28` short of an emergency
   stop.
4. Wait until every bed heater is within tolerance, with a timeout of three times the printer's
   `preheatMin`. Once the bed is within tolerance, release the power slot ({4.4.2}). On timeout switch
   the heaters off, release the slot, end the run as `error` with the reason and mark the printer as
   needing a check ("the bed did not reach 60 °C in 30 min"), so nothing heats it again until a person
   presses "Checked" (11.1, item 4). A printer that drops off the link during the wait keeps heating,
   so the wait goes on for as long as the farm waits before it calls a printer offline
   (`offlineNotifyMin`, 5 minutes by default; 0 ends the start at once). One that stays away longer
   ends the run as `error` ("Tiger went away"), and one whose Klipper shuts down ends it at once
   ("Tiger shut down"). (Changed 2026-11-10: a one-second drop used to end the start.)
5. Wait for the homing of step 3 to finish. Check again that the printer is ready and the file is the
   one recorded, then send `printer.print.start` with the path.
6. A start whose file names no bed temperature skips steps 3 and 4, homing included, and releases its
   slot once the print is confirmed running ({4.4.2}).

A definite refusal switches off the heaters the farm turned on and ends the run without a latch; an
unclear outcome leaves the printer held until reconciliation or a person resolves it ({4.2.3}). A
person can cancel before step 5; after it, the print is the printer's.

These are the `Dispatcher` methods of the M3 plan (`uploadPlate`, `preheat`, `waitForBed`,
`cancelPreheat`, `startPrint`, `heatersOff`), built and tested on the simulator in M2b. Real printers
in the owner's preview stay read-only; writes are tested only on the simulator.

## 6. Pause changes and several tools

### 6.1 Filament changes at a pause

A version whose slots are fed by a pause change prints on any printer of its profile. The manager knows
from the file how many changes there are and roughly when (2.2).

When the printer pauses at a change, it shows in the overview's "Load filament" group ({4.1.9}), not
in "Paused", with what to load: "Luna: load pink for the ears". The Telegram message says the same.
The printer's page offers the spool picker for the next slot. The change goes into the run (4.2). A
person resumes the print on the printer or from that page, which asks first, since a print resumed
without filament goes on empty. (Decided by the owner on 2026-11-07.)

A pause is the change when the job stands at the change's place in the file: Klipper stops at that line,
and `virtual_sdcard.progress` says how far into the file the job is. A file read before the manager kept
that place goes by the job's time around the change. Any other pause, a runout and a jam included, stays
what it is. A person can say a pause is no change, and the change stays ahead.

The M3 scheduler starts a version with pause changes only after a person confirms the start, since
someone has to be there for the change. The printer's console and the Telegram bot can confirm it too (11.1,
item 3). Planning changes around the people's presence is backlog item
{12.4bb}.

### 6.2 Several tools

A version whose slots are fed by tools of their own starts by hand on a printer whose profile has at
least that many extruders, which the profile check of 5.3 ensures.

Moonraker tracks one active spool per printer and nothing per tool. Fluidd and Mainsail keep a spool
per tool by convention, in a `spool_id` variable of each tool's macro (`gcode_macro T0`,
`gcode_macro T1`), saved with `SAVE_VARIABLE` where the printer has `[save_variables]`. The start dialog
asks for a spool per tool and fills it in from those variables, or from Moonraker's active spool for
the active tool when a variable is missing. The person confirms; the run records it (4.2). A tool whose
spool stays unknown asks for one more confirmation before the start, and the run records it as unknown.
(Decided by the owner on 2026-11-07.) The manager writes nothing into the macros. Research: `docs/research/moonraker-multi-tool-spools.md`.

A spool chosen for any tool counts as held by that printer, so it is not offered to another printer
({4.5.5}).

The copy and mirror modes of an IDEX printer print with both tools while Klipper reports one. M2b
refuses files that set them (5.3) and records a print found running in such a mode with the second
tool's use unknown.

The M3 scheduler never picks a version fed by several tools in M2b; they start by hand. Spools per
tool or per multi-material lane, and the scheduler's use of them, are backlog item {12.4ay}.
Section 10 of `2026-12-22-untracked-filament-per-head-design.md` changes this for a printer that keeps
a spool per tool: the player starts such a plate when every head it uses suits it.

## 7. Settings

| Key | Levels | Default | Description |
|---|---|---|---|
| `plateAutoVersion` | farm | off | A re-sliced file from a slicer endpoint that matches a known plate becomes its next version without a person (2.4). Off since 2026-11-07, by the owner's decision. |
| `plateNameModel`, `plateNameProfile`, `plateNameNozzle`, `plateNameNozzleType`, `plateNameFilament` | farm | off, on, off, off, on | What the proposed plate names carry (2.4); the dialogs change it for one plate. |
| `filesAutoDistribute` | farm | off | A new version goes to every printer of its profile, as if someone pressed "Distribute to printers" (3.3). |
| `printerPathTemplate` | farm | `{customer}/{plate} v{version}` | Where a version's file goes under the printer's `gcodes` root, with the tokens of 3.1. **[default]** |
| `printerFileNamesUtf8` | model, profile, printer | on | The printer takes UTF-8 in file names. Off: the manager transliterates the path to ASCII (3.1). **[default]** |
| `homeWhileHeating` | model, profile, printer | off | A start homes the printer (`G28`) while its bed heats (5.7, step 3). Only for printers whose start G-code skips a homing that is done already. Added on 10 November 2026. |
| `printerPathPrefix` | farm, model, profile, printer | empty | Folders in front of every path the template gives, under the printer's `gcodes` root (3.1). **[default]** |
| `sharedFolderName` | farm | "Shared" | What `{customer}` and `{product}` become when a plate belongs to several or none (3.1). **[default]** |
| `printerKeepFreeMiB` | farm, model, profile, printer | 0 | Free space the manager keeps on the printer by deleting old files, in MiB; the larger of this and `printerKeepFreePct` counts, 0 and 0 deletes nothing (3.4). Added 15 November 2026. **[default]** |
| `printerKeepFreePct` | farm, model, profile, printer | 0 | The same as a share of the printer's storage, from 0 to 90 % (3.4). **[default]** |
| `printerDeleteOthersFiles` | farm, model, profile, printer | off | Keeping space free may also delete print files the manager did not put there (3.4). **[default]** |
| `printerUploadConcurrency` | farm | 2 | How many files go to printers at the same time (3.3). **[default]** |
| `gcodeMaxMiB` | farm | 512 | The largest gcode file the manager accepts (F21 section 3). |
| `fileBackendGcode` | farm | `disk` | Which storage backend takes new gcode files, beside `fileBackendImage` and `fileBackendConfig` (F21 section 3). **[default]** |

## 8. Permissions

| Permission | Allows | Built-in roles |
|---|---|---|
| `files.upload` | uploading gcode from the browser or the API | admin, operator |
| `files.confirm` | confirming or discarding uploads, deleting an old version's file | admin, operator |
| `files.distribute` | "Distribute to printers" | admin, operator |
| `prints.start` | starting a print by hand, choosing its allocation and its spools | admin, operator |
| `prints.override` | starting through a print block or over the power budget | admin |

"Checked" and "Cleared" in the check window need `printers.operate`, as they do everywhere. Saving a
compatibility from the spool picker needs M2a's `filaments.map`. Reading uploads, versions and runs
needs a sign-in, like the rest of the farm. **[default]**

## 9. Notifications

| Kind | When | To **[default]** |
|---|---|---|
| `upload_waiting` | an upload needs attention, with its reason and a link to it | people with `files.confirm` |
| `plate_version_added` | a version was created automatically (2.4) | people with `files.confirm` |
| `filament_change_needed` | a printer paused at a pause change (6.1) | as "print paused" today |
| `print_start_failed` | a start was refused, timed out or is unclear | the person who started it, else as "print failed" |
| `distribution_failed` | printers of a distribution did not get the file; one notification names all that failed together | the person who started it, else people with `files.distribute` |

The person who uploaded a file gets the notification about it too, when there is one.

`upload_waiting` closes once its upload is confirmed or discarded (reason `upload_decided`), and
`print_start_failed` once that printer starts a print (reason `print_started`); see the notification
cleanup design, 1.3. (Changed 2026-11-10.)

## 10. Capabilities

Each is a route of the public API and a function in core.

- Upload a gcode file; list uploads; read one with what the manager read from it; confirm it with the
  profile, plate, object map, role map and slot details; discard it.
- Read a plate version's files and thumbnail; download the original or the marked file; delete the
  files of an old version.
- List, create, show and replace slicer endpoints; the OctoPrint-compatible routes of 2.6.
- Preview the path a version would get on a printer under a template, for the settings screen.
- Distribute a plate's newest version to printers; read which printers have which version.
- List the plates a printer can print now, with the reasons for the others; list the printers that can
  print a plate.
- Start a print by hand with a plate version, an allocation (possibly empty), spools per slot and the
  overrides;
  cancel a start that has not reached the printer.
- Read runs: by printer, by order, by batch, by plate version; read one with its filaments and changes.
- Pick a spool for the next slot of a paused pause-change run.

Events on the event stream: `upload_changed` (the count of uploads that need attention changed),
`run_changed` with the run id and printer id, raised on every state change and spool change.

## 11. The contract to M3

The M3 plan's "What M3 needs from M2" and its "Open for M2b and M2c" list what M2b must provide.

| Item in the M3 plan | M2b provides |
|---|---|
| `Dispatcher` (except `runMeasurement`) | built in M2b on the simulator (5.7); M3's Task 7.4 builds its `DispatchJob` around it |
| `uploadPlate` and the plate's file | reads the version's `marked` file from storage by its hash and uploads it as 3.2 says; the path comes from the template |
| `RunningPrint` | gains the fields below |
| `RunningWork` (M2a's port) | implemented from runs (4.3) |
| Spools per slot | one spool per printer in M2b; pause changes need a confirmed start; several tools start by hand only (6.1, 6.2) |
| Runout advice and `mixing` | `RunningPrint.slot` carries the rules of the roles the printing slot prints |
| "keep the clear token and the service files" | M2c (section 13); M2b's run is where the token will live |
| job history for binding a print after a restart | the run keeps Moonraker's job id and path (4.1) |

The changed and new types:

```ts
/** One filament slot of a plate version. From M2a, with `feed` from M2b. */
export interface PlateSlot {
  slot: number;
  compatibleFilamentIds: string[] | null;
  filamentG: number;
  /** How the slot is fed: its own tool, a manual change at a pause, or a multi-material unit. */
  feed: 'tool' | 'pause' | 'unit';
}

/** What a busy printer prints (spec 4.2.4). From M2b. */
export interface RunningPrint {
  printerId: string;
  runId: string;
  /** Null for an external print with no known version. */
  plateId: string | null;
  versionId: string | null;
  /** Where the parts go (M2a 3.8): one line per batch and part; empty when no batch takes them. */
  allocation: Array<{ orderId: string; batchId: string; partId: string; count: number }>;
  /** Parts the print will deliver, by part id; empty for an external print. */
  yields: Record<string, number>;
  /** Kept for the rounds' same-part rule: the keys of `yields`. */
  parts: string[];
  /**
   * When the print ends. Before `printing` it is an estimate (11.1, item 2); an invalid `Date` when
   * the version has no print time.
   */
  endsAt: Date;
  /** Grams the running print still needs, from the file and progress; null when unknown. */
  filamentRemainingG: number | null;
  /**
   * The slot printing now, the filament on it and, for every order in the allocation, that order's
   * rules for the roles the slot prints.
   */
  slot: {
    slot: number;
    filamentId: string | null;
    roles: Array<{ orderId: string; partId: string; rule: RoleRule }>;
  } | null;
}
```

What Phase 7 of M3 changes:

- Task 7.4 no longer creates `packages/api/src/dispatcher.ts` or the simulator's upload, print start,
  heater curve and print end; M2b builds them. `DispatchJob` adds what is M3's: reservations,
  confirmations, block checks, guards and the bed measurement.
- The write guard that M3 built in Phase 6 changes in M2b, not in Phase 7 (11.1, item 5).
- Task 7.1 builds `RunningPrint` from M2b's runs and gives a `printing` run of an external file
  `plateId: null`.
- A version with a `pause` slot is a candidate only for a start a person confirms; a version with more
  than one `tool` slot, or any `unit` slot, is never a candidate in M2b. This replaces M2a plan R24's
  rule of "more than one slot needs a person" (11.1, item 6).
- The runout advice of Phase 6 reads `RunningPrint.slot`: without mixing, a replacement must be in the
  same group as `slot.filamentId`. With several orders in the allocation, a replacement must suit the
  rule of each of them; when none suits all, the advice names the one that suits the order that comes
  first in the allocation. **[default]**

### 11.1 What the M2b plan must carry

Checking the M3 plan against this spec left six points open. The owner settled them on 31 October
2026; the M2b plan carries each one.

1. A start by the scheduler gets its batches when the run is created. The scheduler reserves a plate
   with an allocation to orders (scheduler design 9.5) and knows no batches. Its dispatch job creates
   the run when it begins, after any confirmation and before the upload, and turns the allocation into
   batches by M2a 3.8: within each order, its oldest open batches that need the part and accept the
   loaded spool's filament. Parts an order no longer needs, for example because stock covered them, go
   to none. When the order that set the plate's rank gets nothing, the job stops and the scheduler
   decides again. (Revised on 2026-11-02 from one order and one batch.) The `Dispatcher` gains a
   step that creates the run with its allocation and one that ends it before the print starts;
   its other methods act on the printer's open run. The method names are the plan's.
2. Before `printing`, a run's `RunningPrint.endsAt` is an estimate, recomputed at every decision run:
   now, plus what is left of the printer's `preheatMin`, plus its `startMeshMin`, plus the version's
   print time: its real time from finished prints (`historyS`, scheduler spec 17.7) when it has one,
   else the slicer's (`durationS`). In `waiting_for_power` and `uploading` the whole `preheatMin`
   counts, in `preheating` what is left of it, in `starting` and `unclear` none. A version with
   neither time gives an invalid `Date` (`new Date(NaN)`), which the built rounds and forecast already
   read as "end unknown". Learning heat-up and mesh times from history is the scheduler spec's backlog item {12.3}.
3. The printer's console macro and the Telegram bot may confirm a scheduled start whatever its reason.
   For `filament_unmapped` the bot names the loaded spool and the plate's filament profile and offers
   "this time only" and "save this compatibility", the second only to people with `filaments.map`. It
   also links to the printer's page in the web app, which has the full spool picker. The console macro
   always means "this time only". For a pause change, confirming says only that someone will be there;
   the spool for the next slot is picked at the pause (6.1).
4. The pre-heat timeout is three times the printer's `preheatMin` (30 minutes by default), for a start
   by hand and by the scheduler alike. On timeout the heaters go off, the power slot is released, the
   run ends `error` with the reason, `print_start_failed` goes out and the printer needs a check. The
   scheduler leaves it alone until a person presses "Checked", so a bed that cannot reach its
   temperature in a cold room is not heated again and again (5.7).
5. M3's Phase 6 built the write guard (`packages/adapter-moonraker/src/write-guard.ts`) with uploads
   under a `plastic-barrel/` prefix and no `printer.print.start`. M2b changes it. The prefix goes. An
   upload goes to the `gcodes` root only, and only to a path the dispatcher has just checked against
   the printer's directory (free, or the manager's own file that is not printing, 3.2); the guard
   accepts it only as a type that this check alone produces (`CheckedUploadPath`).
   `printer.print.start` takes only a path the manager recorded on that printer (`printer_files`). The
   tests are the two of M3 Task 6.3 that name M2b 3.2.
6. M2a's plan (R24, Task 14) has the engine ask a person about every plate with more than one slot,
   with the confirmation reason `several_slots`, because M2a has no `feed`. M2b replaces that rule: a
   plate with a `pause` slot needs a confirmed start with the reason `pause_change`, which replaces
   `several_slots`, and a plate with more than one `tool` slot, or any `unit` slot, is not a candidate;
   `explain` says "starts by hand only". This is the candidate work that M3's Task 7.0 leaves to M2b.

## 12. Data

New tables, each with `describeTable` in its migration:

- `plate_uploads`: the upload of 2.1, with its analysis as JSON, its proposals, reasons and state;
- `plate_version_files`: version, role (`original`, `marked`, `thumbnail`), hash, referencing
  `stored_files`; the file storage uses `plate_version` as consumer;
- `plate_version_objects`: version, object name, outline, part or none;
- `plate_version_slots` gains `feed` (and the pause changes' share of the time, 2.2);
- `slicer_endpoints`: profile, address segment, key hash, created and replaced at;
- `printer_files`: printer, path, version, hash, size, modification time, uploaded at (3.2);
- `print_runs`: the run of 4.1;
- `print_run_allocations`: run, batch, part and count, one row per line of the allocation (M2a 3.8);
- `print_run_slots` and `print_run_spool_changes`: the filaments of 4.2.

`stock_movements.run_id` gets its foreign key to `print_runs` (M2a plan R15). `docs/schema.md` is
regenerated with them.

## 13. What M2c must know

- A run is where the clear token of {4.2.6} lives. M2c adds the token, clearing with an outcome per
  part, bulk clear and rejects marked later; it replaces the "every part good on clear" rule of 4.3.
- `exclude_object` rejects map through `plate_version_objects`: an excluded object is a reject of its
  part; an object mapped to "not a part" changes nothing.
- Service files ("Plate cleared", "Spool replaced", {4.2.8}) go to printers through M2b's upload, at a
  fixed path in the root, and are recorded in `printer_files` so they are never taken for external
  prints.
- "Repeat" ({4.2.10}) is a start of the same version through 5.7. M2c 6.1 gives it the allocation of a manual
  start instead of the empty one M2a 9.2 planned.
- Reconciliation ({4.7}) finds runs by Moonraker job id and path, closes those that ended while the
  manager was away, and adopts a running print as a `printer` or `external` run (4.4).
- Queues decide which printers the scheduler uses. A manual start ignores queues: any printer of the
  plate's profile can print it.

## 14. Testing

- The reader is tested on fixture files from each slicer of the family and one unknown slicer: one
  slot, a pause change, two tools, a multi-material unit, objects with and without outlines, copy mode,
  `.bgcode`. The fixtures are small files sliced for this test, with cat names.
- Matching (2.3, 2.4) is tested as pure functions: an endpoint and a file that disagree, two profiles
  that fit one file, a re-slice with a renamed object that must wait, a byte-identical upload.
- The path template is tested with every token, a plate shared by two customers, and values with `/`
  and leading dots. Transliteration is tested with Ukrainian names, letters with diacritics, other
  scripts, and a setting that is off on one printer and on another for the same version. The prefix is
  tested on each of its levels, with and without a trailing slash, and with the values it refuses.
- The upload rules of 3.2 are tested against the simulator, which gains uploads, a directory listing
  and the 403 for a file in use: a person's file at the path, the manager's own older file, the
  printing file.
- The start sequence is tested on the simulator with a fixed `Clock`: power queue, override, pre-heat
  timeout, a refused start, an unclear start, a cancel during pre-heat, a pause change with a spool
  picked for the next slot, a start on Twins with a spool per tool.
- `RunningWork` is tested with M2a's order book: a run waiting for power counts, a cancelled run stops
  counting, a cleared run lands its parts, a "handle + post base" run counts for two orders' batches.
- Memory stays flat while a large file is uploaded and while it goes to a printer (F21 section 4).

## 15. Backlog items

Added to the main design:

- {12.4ax} Reading gcode from Cura and other slicers outside the PrusaSlicer family.
- {12.4ay} Printers with several filament slots: tools of an IDEX printer or a toolchanger, and
  multi-material units such as Happy Hare and AFC, each with a spool per slot, and the scheduler
  planning with them. Research: `docs/research/moonraker-multi-tool-spools.md`.
- {12.4az} Deleting old versions' files from printers. Done as keeping space free (3.4), 15 November 2026.
- {12.4ba} Automatic cleanup of version files in storage, for example "keep the last 3 versions" or
  "files nobody printed for 90 days".
- {12.4bb} Planning filament changes at a pause around when people are at the farm.

Added after the M2b screen review on 2026-11-05 (`docs/design/m2b/README.md`):

- {12.4bi} "Upload and print once": a file from the browser or a slicer printed once without a plate, kept
  for a while and then removed, as a third choice in "Link the file".
- {12.4bj} Picking objects on a picture of the bed in "Link the file", with the file's thumbnail beside it.
- {12.4bk} Exporting a file that OrcaSlicer imports as a printer profile, with the slicer address and key
  filled in.
- {12.4bl} Compressing the gcode files stored on the server.
- {12.4bh}, extended: the printer-side agent downloads files from the server instead of the farm
  uploading them.

## 16. Values the owner did not rule on

Each of these is **[default]** and can be changed.

| Topic | Value |
|---|---|
| Rejected file types | `.bgcode` and 3MF, with a reason (2.1) |
| Unknown print time | printable; M3 cannot place it in rounds (2.2) |
| Matching a plate | by file name within the profile, a version suffix ignored (2.3) |
| Byte-identical upload | creates nothing (2.4) |
| Waiting uploads | wait until confirmed or discarded, never expire (2.4) |
| Path template | `{customer}/{plate} v{version}`, shared folder "Shared" (3.1) |
| Path prefix | empty; no tokens; a slash added after it (3.1) |
| UTF-8 in file names | on; off transliterates Ukrainian by the official 2010 table, drops diacritics, other characters become `_` (3.1) |
| Uploads to printers | 2 at a time, one retry after a checksum failure (3.3) |
| Keeping space free | off; the larger of MiB and %; before each upload and every 10 minutes; oldest last use first; files used in the last 24 hours stay; others' files only with the checkbox (3.4) |
| Running work | each allocation line counts for its batch from the run's creation, waiting for power included (4.3) |
| Runout advice for several orders | a replacement suits every order's rule, else the first order's (11) |
| Settling a run before M2c | complete: every part good when the plate is cleared; cancelled or error: nothing (4.3) |
| Pre-heat with several slots | the highest first-layer bed temperature (5.7) |
| `fileBackendGcode` | `disk` (section 7) |
| Reading | needs only a sign-in (section 8) |
| Notification recipients | as in section 9 |
