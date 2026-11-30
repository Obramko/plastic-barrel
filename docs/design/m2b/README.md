# M2b screens, Part 1: the owner's decisions

Decided with the owner on 2026-11-05, one question at a time (twelve questions and one the owner raised,
screenshots for each). These are the screens of Part 1 of the M2b plan
(`docs/superpowers/plans/done/2026-11-05-m2b-files-printing.md`, section "Mockups", screens M1 to M10 and M17).
Part 2's screens are here too, in their own sections below: M15, and M11 to M14 with M16. No app code was
written for Part 1's frames.

Each screen state has an id, listed under "Frames". `<id>.1440.png` is its English screenshot at a computer
width and `<id>.375.png` at a phone width; the layout is responsive, so both show the same page.
`strings.tsv` holds every English and Ukrainian string pair the frames use. The frames are static prototypes
drawn with the app's tokens, not the app itself; where a picture and the spec disagree on behaviour, the
decisions below and then the spec win. Everything is cats and cat toys.

## Decisions

**1a. A file does not have to become a plate (raised by the owner).** Calibration tests and one-off files
can be printed from the manager without a plate. Part 1 adds "Print once" for a file that is already on a
printer: a button on the file's row, which opens the same start dialog without "Where the parts go". The
start goes through the same sequence and safety as any other (check window, power, print block, pre-heat,
cancel). The run has no version and no parts; it shows in the printer's history as
"calibration-cube.gcode, no plate". Nothing is copied into the manager. The manager cannot tell which
printer such a file was sliced for, so the dialog says so and shows what the printer reports (nozzle
0.4 mm, as Luna has). Frames `print-once`, `run-history`. "Upload and print once" from the browser or a
slicer goes to the backlog.

**1. Files that need attention stay on the Plates screen (D3 holds).** Each waiting file shows where it
came from, what the manager makes of it and its reasons (new plate, other printer profile, objects changed,
slots changed, unknown slicer). A file sent with "Upload and print" is marked and its button is "Link and
print…". The Plates menu item has a badge with the count. "Discard" asks once. The page has "Upload a file",
"Import from a printer" and accepts files dropped anywhere on it. Frames `files-attention`, `files-discard`.

**2. "Link the file" groups objects by name (D7 holds).** `handle_1 … handle_5` is one row, "Wand handle
×5", with a hint when the count differs from the previous version. The dialog shows the file's thumbnail
next to what it read, as a visual hint (owner). A new part is made on the spot; a purge tower is "Not a
part". Slots carry the filament profile, grams and feed; "Which slot prints which colour of the part" is
filled in from the previous version or by itself. Picking objects on a picture of the bed goes to the
backlog (`link-bedmap` shows the idea). Frames `link-next`, `link-new`, `link-mismatch`, `link-unknown`,
`link-already`.

**3. The slicer address lives on the printer profile, in Printer models (D2, variant A).** Each profile row
says whether it has an address and when the last file came, with "Show the address", "Replace the key…" or
"Set up a slicer address". The address and the key are shown once, each with "Copy". Replacing the key asks
first. The block is visible to people with `slicer.keys` (since 2026-11-14: each person has their own address and the block shows to `files.upload`; see `docs/superpowers/specs/2026-11-14-personal-slicer-addresses-design.md`). The page of its own (`slicer-page`) was not
chosen. Frames `slicer-models`, `slicer-created`, `slicer-replace`.

**4. A version's files on the plate page, as drawn.** The newest version has a card with the thumbnail,
where the file came from, who linked it, its path on printers and two downloads, "Original" and "For
printers" (the marked file), with their sizes. The versions table has the same downloads. Frame
`plate-files`.

**5. "Print" opens a plate picker, then one start dialog (D1 holds).** The picker lists only the plates the
printer can print now; the owner dropped the section "Cannot print on Luna". Below the plates, a button
"Files on Luna" opens the printer's files: a linked file picks its plate ("Choose the plate"), any other file
offers "Link to a plate…" and "Print once". The start dialog is one screen: the camera, the plate, "Where the
parts go" with one line per part (another open batch or "No order: to free stock"), the spool, power.
Frames `print-picker`, `print-picker-files`, `print-picker-cards`, `start-dialog`, `start-alloc`, `print-off`.

**5b. One file browser for a printer's files (owner).** The plate picker, the printer's Files tab and
"Import from a printer" use the same component:

- folders with a breadcrumb from `gcodes` and an "Up a folder" row;
- the folder the manager puts its files in (the prefix folder) has its own icon and the mark "the
  manager's folder";
- a List or Cards view; a card is a large thumbnail with the file name under it;
- every thumbnail carries a zoom button (a magnifier with a plus) that opens the large picture over the page;
- wherever a file offers "Print once" it also offers "Link to a plate…".

The Ukrainian UI says «тека», never «папка». Frames `printer-files`, `printer-files-folder`,
`printer-files-cards`, `file-preview`, `plates-import`.

**6. Warnings in the start dialog, as drawn.** None of the spool warnings refuses the start: a filament not
linked to the file's profile ("This time only" or "Save the link"), a colour a batch does not take (give
the parts to another batch, no order, or keep the batch and the parts land in stock), a spool that may run
short. A print block: an admin ticks "Start anyway, during the block" and the button becomes "Start through
the block"; an operator sees why the button is off. A full power source: "Start when power is free" (the
default) or "Start now, over the limit" for admins. Frames `start-warnings`, `start-block`,
`start-block-operator`, `start-power`.

**7. The check window, as drawn.** A large camera, what the manager knows (needs a check with the Klipper
message, the last print still on the bed), "Checked" and "Cleared" on their items, and "Go on to print"
once both are done. Frames `check-window`, `check-window-half`.

**8. A start on the printer page shows four steps, and the upload has a progress bar (D6 changes).** A card
at the top of the Overview: the plate, where the parts go, who started it, the steps "Send the file", "Power",
"Heat the bed", "Start" with a short line under each, and "Cancel the start" until the start command is
sent. The upload shows a bar with the bytes sent, the speed and the time left ("1.1 MB/s, about 7 s left").
If speed and time left do not fit Part 1, they go to the backlog; the bar stays. Frames `run-upload`,
`run-power`, `run-heat`, `run-starting`; `run-upload-plain` is the plan's version without a bar and was not
chosen.

**9. An unclear start, a failed start and the history, as drawn.** Unclear: "We do not know whether Luna
started" with "It is printing" and "It did not start" (R11). Failed: the step that failed and what the
manager did (heaters off, power slot free, no parts), with the usual "Needs a check" panel under it. The
Overview lists "Prints from the manager": plate, when and who, result with its reason, parts. Frames
`run-unclear`, `run-failed`, `run-history`.

**10. The step of a start shows on the overview tiles and in the table (D4 holds).** Both read the open runs
(R14), so `PrinterView` stays as it is. Tiles say "Heating the bed 48/60 °C", "Waiting for power", "Sending
the file 40%", "Start unclear". The "Next visit" header stays. The kiosk is not changed. Frames
`farm-tiles`, `farm-table`.

**11. A file not where the manager would put it, as drawn.** An imported file away from the template's path
shows the path the manager would use, with "Move" and "Copy there". "Move" asks first and warns that a print
started from the printer's own screen under the old name will not find the file. "Import from a printer" on
the Plates screen uses the file browser with ticks and "Import N files". Frames `printer-files-folder`,
`printer-files-move`, `plates-import`.

**12. File settings get a Farm settings tab "Files" (D5 holds).** A section list on the left: Paths on
printers, New files, Sending to printers. The path template has buttons that insert the tokens and a live
preview on a real plate (a printer with UTF-8, a printer with Latin letters only, a plate of two customers in
the shared folder). A template that gives no file name cannot be saved. Model, profile and printer carry
"File names" (inherited, any letters, Latin letters only) and the path prefix; the printer's settings show
the path that printer gets. Frames `settings-files`, `settings-files-err`, `settings-files-new`,
`settings-files-send`, `settings-printer-files`.

## What changes in the plan

Plan decisions: D1, D3, D4, D5 and D7 hold. D2 is decided as variant A. D6 changes: the upload reports its
progress.

| Task | Change |
|---|---|
| Spec 2.1, 4.1, 5.1, decision 4 | A one-off print: a file already on a printer starts by its path, with no plate, no version and no allocation (1a). |
| 3.6 | "Link the file" shows the upload's thumbnail; the upload route answers with its URL. "Link to a plate…" on a printer file imports that one file and opens the dialog; from the plate picker the start dialog follows. |
| 3.7 | Slicer endpoints go on each profile row of Printer models, shown to `slicer.keys`; the profile route carries the endpoint's state and the time of its last file. |
| 4.4 | The printer's files are read one folder at a time (folders and files, with each file's thumbnail and slicer from Moonraker's metadata), so the browser never loads the whole `gcodes` tree. |
| 4.7 | One file browser component (folders, breadcrumb, up, the manager's folder mark, List or Cards kept per person in the browser, a zoom overlay for thumbnails) for the Files tab, "Import from a printer" and the plate picker. Each unlinked file has "Link to a plate…" and "Print once". |
| 5.2, 5.3 | A run may have no version and no allocation; its path is all it knows. |
| 5.6 | The dispatcher reports bytes sent and the total on `run_changed` while it uploads. |
| 5.7 | The start sequence takes either a version or a printer path. With a path it skips the upload and the version check. |
| 5.8 | Start options for a printer file: no allocation; the profile cannot be checked, so the warning shows what the printer reports (nozzle). |
| 5.9 | `GET /api/printers/:id/plates` returns only the printable plates (no `others` with refusals). `POST /api/printers/:id/print` accepts a printer path instead of `versionId`. |
| 5.10 | The picker lists printable plates and opens the file browser; the start dialog has a variant without "Where the parts go". |
| 5.11 | The run card shows the upload bar with speed and time left; the overview table (`PrinterTables.tsx`) shows the step as the tile does. |
| Global constraints | A plate is «плита» in Ukrainian, not «пластина»; the scheduler's strings with «пластина» follow. |
| 5.12 | A ninth Farm settings tab "Files" with a section list; the printer, model and profile settings show the path preview from `GET /api/printers/:id/printer-path`. |

## Backlog

- "Upload and print once": a file from the browser or a slicer printed once without a plate, kept for a
  while and then removed, as a third choice in "Link the file".
- Picking objects on a picture of the bed in "Link the file", with the thumbnail beside it (D7 variant B).
- Export a file that OrcaSlicer imports as a printer profile, with the slicer address and key filled in.
- Compress the gcode files stored on the server.
- The agent on the printer's side ({12.4bh}) downloads files from the server instead of the farm uploading
  them. It gets past the upload limits of some reverse proxies (a common default is 100 MB), lets a printer
  download a compressed gcode and unpack it there, and lets printers download straight from external storage
  once there is one, for example S3 through a signed URL.
- Upload speed and time left, if they do not fit Part 1.

## What the build must know

- **Words.** The Ukrainian UI keeps «ви». A plate is «плита» (owner, 2026-11-05), as the catalog already
  says; the plan's global constraints and the scheduler strings that say «пластина» change to «плита». A folder
  is «тека». Sizes in Ukrainian use a decimal comma and «МБ».
- **Monospace and Cyrillic.** Paths are set in Geist Mono, which has no Cyrillic. In the frames the
  Ukrainian part of a path falls back to another font. Pick a monospace font with Cyrillic, or set paths in
  Geist.
- **Small buttons** in rows and cards are drawn 36 px high, as in the M2a screens. Give them a 44 px hit area
  in the build.
- **Not reviewed one by one with the owner:** `print-off`, `link-mismatch`, `link-unknown`, `link-already`,
  `slicer-replace`, `settings-files-send`, and most phone (375) shots. They are built from the same
  components as the reviewed frames.
- **Design checks.** The better-design principles (layout, multi-step dialogs, visible states) were loaded
  before drawing and the review rules read after. `check-comprehension` on the start dialog with all three
  spool warnings found 175 words; the copy was cut to about 110, which is the worst case (each warning is
  rare on its own). On the unclear start it found 77 words; cut to about 60. `inspect-spacing` was not run;
  spacing was checked by eye on the 1440 and 375 shots. Fonts are Geist, icons are Carbon, colours are the
  tokens of `packages/web/src/styles/tokens.css`.

## Frames

| Frame | What it shows |
|---|---|
| `files-attention` | Plates: files that need attention with their reasons, the menu badge, upload, import, drop |
| `files-discard` | Discarding a waiting file asks once |
| `link-next` | Link the file: the guess is right, one click makes version 4; thumbnail from the file |
| `link-new` | Link the file: a new plate, a new part, two colours fed at a pause |
| `link-mismatch` | Link the file: sliced for another printer profile than the address it came through |
| `link-unknown` | Link the file: an unknown slicer, the person fills in time, bed and slots |
| `link-already` | A file that is byte for byte the newest version: nothing new is made |
| `link-bedmap` | Not chosen (backlog): objects picked on a picture of the bed |
| `slicer-models` | The slicer address on each printer profile in Printer models (chosen) |
| `slicer-page` | Not chosen: a page of its own for slicer addresses |
| `slicer-created` | A new slicer address: the address and the key shown once |
| `slicer-replace` | Replacing the key asks first |
| `plate-files` | A version's files on the plate page: thumbnail, the original and the file for printers |
| `print-picker` | Print on a printer page: the plates it can print and "Files on Luna" |
| `print-picker-files` | The printer's files opened in the picker: choose the plate, link to a plate, print once |
| `print-picker-cards` | Inside the manager's folder in the picker, as cards |
| `print-off` | A server that may not print to this printer (R1) |
| `start-dialog` | Start dialog: camera, where the parts go, the spool, power |
| `start-alloc` | Start dialog: another batch or no order for a part |
| `start-warnings` | Start dialog: the three spool warnings, none of them refuses |
| `start-block` | Start dialog: a print block, an admin may start through it |
| `start-block-operator` | Start dialog: a print block, an operator cannot |
| `start-power` | Start dialog: the power source is full |
| `check-window` | The check window: camera, what the manager knows, Checked and Cleared |
| `check-window-half` | The check window: checked, the plate still to clear |
| `run-upload` | A start sends the file: progress bar, speed, time left (chosen) |
| `run-upload-plain` | Not chosen: sending the file without a percentage |
| `run-power` | A start waits for power |
| `run-heat` | A start heats the bed: 48 of 60 °C |
| `run-starting` | The start command is sent; the print is the printer's now |
| `run-unclear` | An unclear start and its two answers |
| `run-failed` | A failed start with its reason; the printer needs a check |
| `run-history` | The printer page lists its last prints from the manager, a one-off print among them |
| `farm-tiles` | Starting printers on the overview tiles |
| `farm-table` | Starting printers in the overview table |
| `printer-files` | A printer's Files tab: folders, the manager's folder, two files ticked for import |
| `printer-files-folder` | Inside a folder: an imported file away from the template's path, Move and Copy there |
| `printer-files-cards` | The manager's folder as cards, a zoom on each picture |
| `file-preview` | The zoom opens the large picture over the page |
| `printer-files-move` | Move asks first and says what happens |
| `print-once` | Print once: a file on the printer, the same start, no plate and no parts |
| `plates-import` | Import from a printer, opened from the Plates screen |
| `settings-files` | Farm settings, Files: template, live preview, prefix, shared folder |
| `settings-files-err` | A template that gives no file name cannot be saved |
| `settings-files-new` | Farm settings, Files: automatic versions, largest file, storage |
| `settings-files-send` | Farm settings, Files: how many files go to printers at once |
| `settings-printer-files` | Printer settings: file names and the prefix, with the printer's own path |

## M15: distribute to printers

Decided with the owner on 2026-11-07, one question at a time (seven questions, screenshots for each). A person
puts a plate's newest version on printers
ahead of time, so a start needs no upload. Files above a reverse proxy's upload limit take the same road: the
slicer sends the file to one printer, the farm imports it and sends it on to the others. The example printers
are the seven of Cat Tower 0.4.

**1. "On printers" is a list on the plate page.** One row per printer of the profile, under the newest
version's card: what it does now, whether it holds this version and since when, which older versions it
holds. The card has "Distribute to printers…" and "1 of 7 printers", which links to the list, and the versions
table gains a count. The owner preferred this to a count on the card with the list in a dialog. A long list
folds after eight rows, which is not drawn. Frames `dist-plate`, `dist-empty`.

**2. The dialog ticks every working printer.** An idle printer gets the file now, a printing one after its
print, an offline one when it is back. A printer out of service is not ticked and can be ticked by hand. A
printer short of space cannot be ticked. Spec 3.3 covers the printing printer; the wait for an offline one is
new. A printer that waits drops the wait when a newer version appears, because a start prints only the newest.
Frames `dist-dialog`, `dist-big-dialog`.

**3. Progress shows on the plate page and on the farm (owner, against the recommendation).** The plate page
has a strip above the list and a bar in each row, and the server does the work, so leaving the page stops
nothing. The farm tile keeps its state, "Idle", because the printer can still take a print, which "Sending the
file" of a start cannot. Beside the name it adds a muted "Getting a file 62%", without a bar, so that a wide
distribution does not fill the farm with bars. The table puts the note in the Progress column. A printer in
line, waiting or failed shows nothing on the farm. Frames `dist-sending`, `dist-later`, `dist-done`,
`dist-farm`, `dist-farm-table`.

**4. Anything unfinished can be stopped.** Each unfinished row has a cross, and "Cancel the rest" stops files on
their way too. A large file takes minutes, and a wrong one should not have to arrive first. This holds if a
stopped upload leaves nothing on the printer, which the build checks first. The cross is in the frames
`dist-sending` and `dist-big-sending`.

**5. The farm tries a broken upload once more by itself.** The rest carry on. A minute later the farm tries the
printer again, and a printer that fell offline joins the wait for its return. Red and "Try Socks again" come
only after a second failure on a printer that is online. A failure never blocks a print, because a start sends
the file itself. One notification names the printers that failed together, since the server cannot know who has
seen the page. Frames `dist-retry`, `dist-failed`, `dist-notice`.

**6. A large file: import in the background, then link and distribute.** The import runs behind the page with a
bar, because one HTTP request would outlast a proxy's read timeout. The link dialog of a file from a printer has
"Link only" and "Link and distribute…"; the second opens the same choice of printers. The printer the file came
from keeps it and is marked "Here: taken from this printer". Frames `dist-import`, `dist-link`,
`dist-big-dialog`, `dist-big-sending`.

**7. Automatic distribution is one farm setting, off by default.** It sits in Farm settings, Files, "Sending to
printers", as spec section 7 says. With it on, "Link only" would be untrue, so the link dialog has one button,
"Link", and a line saying the version goes out by itself. Frames `dist-settings`, `dist-link-auto`.

Task 7.4 of the plan holds what the build needs, and spec 3.3, 7 and 9 change in its first step. A waiting
printer has to survive a restart, so distributions are stored. A start's upload goes ahead of a distribution,
which `Turns` does not do yet, and a start of a version a printer is receiving waits for that upload.

Not looked at by the owner one by one: `dist-empty`, `dist-link-auto`, and the phone (375) shots. `dist-failed`
and `dist-notice` were redrawn after the owner agreed to the change in words.

Design checks. The better-design principles were loaded before drawing and the review rules read after.
`check-comprehension` found 83 words in the dialog, cut to 78; that is above its limit of 60 because most of the
words are the rows of six printers. On the failure strip it found 47 words and three actions, counting the
button on the page. `inspect-spacing` was not run; a script checked every frame for overflow and hit areas
under 44 px at 1440, 1728, 390 and 375, and spacing was checked by eye.

| Frame | What it shows |
|---|---|
| `dist-plate` | The plate page: "Distribute to printers…" on the card, "On printers" under it |
| `dist-empty` | A profile with no printers: nothing to send to |
| `dist-dialog` | Choosing printers: what each one holds and when the file goes there |
| `dist-sending` | Several uploads: two sending, one in line, two later, a cross on each |
| `dist-later` | Sent where it could go; a printing and an offline printer get it later |
| `dist-retry` | A broken upload: the farm tries once more, nothing is red yet |
| `dist-failed` | A second failure on one printer: the rest carry on, it can be tried again |
| `dist-done` | Done: the list says where the version is, the strip is gone |
| `dist-farm` | The farm tiles during a distribution: the state stays, a muted note gives the percent |
| `dist-farm-table` | The farm table during a distribution: the note in the Progress column |
| `dist-import` | A large file comes from a printer: the import runs behind the page, with a bar |
| `dist-link` | Link the file: a file from a printer offers "Link and distribute…" |
| `dist-link-auto` | Link the file with automatic distribution on: one button |
| `dist-big-dialog` | A file taken from Luna: Luna has it, a printer short of space cannot be ticked |
| `dist-big-sending` | The large file goes from the farm to the rest; Luna is marked as the source |
| `dist-notice` | One notification for the printers that failed together |
| `dist-settings` | Farm settings, Files: a new version goes out by itself |

## F89 and F86: printing and linking a file

Decided with the owner on 2026-11-07, frame by frame. The print dialog's flat list of plates did not suit the
owner, and "Link the file" could make a part but not a product. Both changes replace decision 5's list and
extend decision 2; everything else in those decisions holds.

**1. The print dialog is one list with a switch.** "Needed now", "Products", "Parts" and "All" regroup the same
plates. "Needed now" lists open batches by priority, what each lacks and the plates that give it; picking a
plate under a batch opens the start dialog with that order first. The dialog opens there, or on "Products"
when nothing is needed. Groups fold, and "List" and "Cards" apply to every tab. The other option, groups on the
left and cards on the right, was dropped: a phone would need a second screen and the build two layouts. Frames
`pd-need`, `pd-products`, `pd-parts`, `pd-cards`.

**2. A plate's product stays derived from its parts.** A part in two products shows its plate in both groups.
No column on plates.

**3. Filters instead of "Only on Luna".** Customer, product, and a tick for what fits the spool on the printer.
The owner dropped a filter for what the printer holds: sending a file takes seconds. A filter stays on when
the tab changes and during a search. On a phone the filters fold behind one button. When they leave nothing
the dialog says why and offers "Reset the filters". Frames `pd-filtered`, `pd-filter-open`, `pd-filter-none`.

**4. The sort order is "closest to a visit".** The aim is to bring a printer that ran ahead or fell behind back
into step with the others. Each plate shows the planned visit that would clear it and the wait before it, and
says so when it misses a visit by less than the tolerance. The count runs over all the planned visits,
measured to those already planned, not to one the plate's own finish would make. With no visit planned the
order is "longest". Batches keep their priority; the sort applies inside them. A line above the list names the
next visits. The file being on the printer moved from the right of the row into its facts. Frame `pd-sort`.

**5. Search covers plates, parts, products and file names.** It drops the tabs and the groups and says why a
plate matched. When it finds nothing and a plate of another profile has that name, one line says so: the
section the owner dropped in decision 5 does not come back. Frames `pd-search`, `pd-search-none`.

**6. "Files on Luna" takes the place of the list**, with a way back. Frames `pd-files`, `pd-empty`, `pd-noneed`.

**7. A folder's card shows what is inside.** In the Cards view of the one file browser, up to four thumbnails
of the newest files directly in that folder, inside a drawn folder. The manager's own folder keeps its icon.
Frame `pd-files-cards`.

**8. The list of parts offers the new parts of the form.** An object list like `handle`, `2`, `3`, `4`, `5` used
to need the name pasted into each row. An object named only by a number now takes the part of the row above
by itself, and the list can correct it. Frames `lf-map-same`, `lf-map-done`.

**9. The product is found by the parts, and made on the spot.** The blocks are cards, one per product. A new
product takes its parts from the file, with quantities from their ratio (8 and 16 give 1 and 2). Each part moves
with its own button to another product, a new one or none; "Each part its own product" and "All in one product"
do it in one click, so one product and several are the same screen. A part already in a product is shown and
cannot change. Confirming makes the products in the same transaction as the plate, because new parts exist only
then. Making or changing a product needs `catalog.manage`. In this dialog a part goes to one product; a second
one is added on the product page. Frames `lf-found`, `lf-pick`, `lf-new`, `lf-split`, `lf-split-move`,
`lf-split-mixed`, `lf-add`, `lf-none`, `lf-long`.

**10. A plate's name is picked, not typed.** The proposals come from the object map: product and part, product
and kit when the counts fit the BOM, parts only, the file name, or an own name. A name that is taken warns and
offers the next version of that plate. Frames `lf-taken`.

**11. Names tell plates of different printers apart.** Five ticks add the printer model, the profile, the nozzle
diameter, the nozzle type and the filament type to the proposals, in that order. A value already in the name is
not repeated. The defaults are set once in Farm settings, Files, "Plate names", with the profile and the filament
ticked; the dialogs override them for one plate. Existing plates keep their names. Frame `fs-names`.

**12. A re-slice still finds its plate.** A picked name no longer equals the file's, so a plate also matches the
name of the file its newest version came from. No new column: `plate_uploads` holds it. The plate can be chosen
by hand, with search and the plates holding this file's parts first. Frames `lf-next`, `lf-plate-pick`.

**13. Renaming a plate offers the same names**, built from its newest version. When a plate's profile changes and
its name holds the old one, the dialog offers to update the name. An own name stays. Frame `lf-rename`.

## M11 to M14 and M16: Part 2's other screens

Decided with the owner on 2026-11-07, one screen at a time. The design MCP was out of its limit, so the review
was by hand against the 1440 and 375 shots, with the screens also rendered from the app on a simulator.

**1. A filament change on the printer's page (M11).** A card at the top says what to load, which change it is
and how many grams the slot needs. "Pick the spool" opens the shared spool picker, as M2a decision 19 asks, and
"Enter by hand" takes a filament without Spoolman. The first drawing listed the spools on the card; that frame
stays as `pause-load-list`. On a tile the state's line says "Load filament" and the third line names the
filament and the colour, which would truncate on one line. Frames `pause-load`, `pause-load-list`.

**2. Resume from the manager.** The owner wants the button on that card, beside the printer's own. It asks
first, because a print resumed without filament goes on empty, and the printer log names the person. It needs
`prints.start`.

**3. A spool per tool in the start dialog (M12).** Each tool shows the colours it prints, its spool and where
the spool came from. A warning names its tool. When a tool's spool is not known, "Start printing" asks first; the
start still goes on, since a spool never refuses a start, and the run records that tool as unknown. Frame
`start-tools`.

**4. Print for this batch (M13).** The dialog picks a plate that gives what the batch lacks and lists the printers
in three groups: can print now, after a look at the printer, cannot print it now. The camera of the picked
printer stays, above the list on a phone. Frame `order-print`.

**5. Prints on an order (M14).** Each batch lists its own prints, folded into one line once it needs nothing more.
The owner chose this over one list for the whole order (`runs-order-list`), because a batch's prints explain what
it still lacks. A plate's page lists all its prints in one list. Frames `runs-order`, `runs-order-list`.

**6. Deleting an old version's file (M16).** An old version has "Delete file", which asks first; the newest has no
such button. The version stays with "File deleted". Frames `version-delete`, `version-delete-ask`.

**7. "This is not a change".** A person who paused a print to look at it says so on the card of the change, with
its own button. The card goes, the printer shows as paused and the change stays ahead. The owner chose this over
a second choice inside "Resume the print" (`pause-not-change-b`), which is easy to pass by, and which a resume from
the printer's screen never reaches. Frames `pause-not-change-a`, `pause-not-change-b`.

## Strings

`strings.tsv` lists every string in the frames, English first, Ukrainian second (formal «ви»). It is
generated from the build of the mockups.
