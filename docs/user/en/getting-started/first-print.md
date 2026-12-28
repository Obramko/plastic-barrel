---
title: Printing from the manager
description: How to take a sliced file to a print on a printer, and the parts to their row and order when you clear the plate.
---

# Printing from the manager

This page takes a sliced file from your slicer to a print on a printer, and to the parts that count for
their row and order when you clear the plate. To let the farm start prints by itself, put the plate into
a queue (see [Lay out the queues](../daily-work/queues.md)); this page is about starting one by hand.

## Get a file in

[Set up a slicer address](slicer-address.md) for the printer profile, then send the file from your slicer.
You can also upload a file on the **Plates** screen, or import one from a printer.

The file waits in **Files that need attention** until a person links it to a plate. Press **Link…**,
check the proposed plate, parts and filament, and confirm. That makes a plate version. A later re-slice
of the same plate with the same objects and slots waits there too, with that plate proposed, and one
click makes the next version. With the farm setting **Make a new version by itself when a re-sliced file
matches its plate** on (it is off at first), a re-slice sent from the slicer becomes the next version by
itself. A file uploaded on the **Plates** screen always waits.

The **Plate** field in **Link the file** has two more choices below the plates: **A new plate**, and
**Print once** for a file you do not want as a plate (see [One-off files](#one-off-files)).

### Parts and products of a new plate

For a new plate, **Which part is each object** maps the file's objects to parts. An object the catalog
does not know becomes **New part…** with a name taken from the object; you can change the name. An object
you linked before, on any plate and for any printer profile, opens with the part you gave it, even when the
part has another name. If you gave objects of one name to different parts, the manager does not guess. An object
named only by a number takes the part of the row above.

To pick a part the farm already has, open the list on the row. The parts stand under their products, so
the lid of a cat wand and the lid of a laser mouse are easy to tell apart, and once you pick one the field
says "Lid ×2 · Cat wand". A part of several products stands under each of them, with the others named below
it; whichever you press, it is the same part. Parts of no product come last. **New part…** and
**Not a part** are at the top. The list looks the same when you add a part to a product or order a part.

Objects that share a name but for their number make one row, so `handle_1` to `handle_4` is one row
and gets one part. When the slicer named the objects so that the names
say nothing, say `object_1` to `object_6` for three wand handles and three feather clips, the picture of the
bed beside the rows helps: it draws every object where it lies, numbered, and each row says which numbers it
holds ("On the bed: 1–6"). Pick objects on the picture, or with the number buttons under it, and press
**Give them a row**: they move to a row of their own, "Picked on the bed: 4–6", which starts with the part
they had and takes any other. **Put back** returns them to their row. The next version of the plate opens
with the same rows when the objects keep their names.

![Link the file for a file whose objects are named by numbers: the bed with six objects, the three clips picked, and the rows On the bed: 1–3 and Picked on the bed: 4–6](../../screenshots/en/link-file-pick-on-bed.png)

#### Ask an AI which part it is

**Ask AI** appears above the rows when the farm [uses an AI for part suggestions](ai-connections.md) and
the file has an object the farm does not know. Nothing is sent until you press it. The answer takes up to
a minute, and you can keep working in the dialog meanwhile. Under each unknown object you then see one of:

- a part of the farm, for an object such as `WAND_GRIP_V3` when the farm has a part "Handle";
- a name for a new part, close to the way your parts are named;
- **not a part**, for a calibration tower or a spare part of a printer;
- **AI has no suggestion**.

These are guesses, and a wrong part counts wrong in the stock and the orders, so check each one. The field
above a hint stays as it was until you press **Use it**, and you can still change it after that. When the
AI does not answer, the dialog says why, and **Ask AI** asks again.

![Ask AI in Link the file: hints under three objects, an existing part, a new part whose name is taken already, and not a part](../../screenshots/en/link-file-ask-ai.png)

#### Put the parts into products

Below the parts, **Products** puts them into products. A file with parts that are already in a product
shows that product, and those parts cannot move. For new parts, press **New product from these parts**
and type the product's name in **Product**. A name that is not on the list makes a new product, marked
**new**. The quantities of one product come from the file's counts: a file with 8 handles and 16 clips
makes a product of 1 handle and 2 clips. You can change them.

![Products in Link the file for "Twin wand.gcode": a new product Twin cat wand with a left and a right wand handle, one of each](../../screenshots/en/link-file-new-product.png)

**Move** next to a part puts it into another product, a new one, or **No product**. **Each part its own
product** and **All in one product** do that for every part at once. A part goes into one product here;
add it to a second product on that product's page. The products are made when you confirm, together with
the plate. Making or changing a product needs the `catalog.manage` permission; without it you can only
pick a product that exists.

**Name of the plate** then offers names built from the product and its parts, such as "Twin cat wand – kit
x1".

With [the plugin for OrcaSlicer 2.5](orcaslicer-plugin.md), you link the file in OrcaSlicer as you send it:
a plate you picked there gets the new version at once when the objects and slots match its current
version and **New version right away** is ticked, as it is by default.

### Merge parts that are the same thing

Say the cat wand and the feather mouse use the same clip, but it was sliced twice and the catalog has it as
"Feather clip A" and "Tail clip". Merge them, and the farm has one clip for both products.

1. Open the page of one of the parts and press **Merge**.
2. Pick the other part. The search finds it by its name or by a product. You can pick several.
3. Under **Which one stays**, choose the part whose name and picture you keep. If it has no picture, it
   takes the other part's.
4. For parts with several colours, check which colour of one is which colour of the other.
5. Read **What changes** and press **Merge**.

![Merge with another part for Feather clip A: Tail clip picked, Feather clip A stays, and the product, plate and order that change](../../screenshots/en/merge-parts.png)

Products, plates, orders, queue rows and past prints then name the part that stays. A print that is running
goes on. A product that had both parts needs their quantities together. An order that needed both
counts what was printed of either, so it can become done at once; the dialog names such orders. The two
plates stay as they are, and either one makes the part. Files whose objects carry the old name still find
the part, and so does the search.

**A merge cannot be undone.** The dialog refuses while one unfinished order, queue row or plate prints
both parts, each in its own colour, and names each place. Different colours in different orders are fine.
Parts with different numbers of colours and archived parts do not merge.

Merging needs the `catalog.merge` permission; admins and managers have it. On a farm upgraded from an
earlier version, every role that could manage the catalog has it too.

### Versions of a plate

The plate page lists the plate's versions, newest first. New prints, sends to printers and the check
of a re-slice use the **current** version. That is the newest version that can print, unless a person
picked another one. A version can print when it has its file, a print time and a bed temperature.
Queued and running prints keep the version they started with.

Say version 3 of "Wand handles x4" prints worse than version 2. Open **⋯** on the row of version 2 and
pick **Make current**. After you confirm, version 2 carries the **current** chip and new prints use it.
The next version that can print becomes current by itself.

**Delete version** in the same menu removes a version for good. Its files go and it cannot print again.
Print history keeps it under its number, and the next version never takes that number. Copies already
on printers stay. When you delete the current version, the newest other one that can print becomes
current. The dialog says which.

The manager refuses when:

- the version is the plate's only one: archive the plate instead;
- a print uses the version;
- queue rows print the plate and the version that would become current makes other parts than they
  count.

Both actions need the `files.confirm` permission.

![The versions of Wand handles x4 with the menu of version 2 open: Make current and Delete version](../../screenshots/en/plate-versions-menu.png)

## Start a print

You need the `prints.start` permission (operators and admins have it).

1. Open the printer's page and its **Print** tab. At the top, **Next from the queues** shows the plate the
   queues would give this printer now, when auto starts are on. Below it are the plates this printer can print.
2. Press **Print** on the plate. If the printer needs a check or its plate is not cleared, the check
   window opens first: look at the camera, press **Checked** and **Cleared**, then **Go on to print**.
3. In the start dialog, a plate that belongs to a row in a queue has **Count it for the row** ticked, with
   the row's name. Its parts then count for that row and its order. Untick it to print the plate for no
   row.
4. Press **Start printing**.

The printer's **Overview** tab shows four steps while the start runs: **File**, **Power**, **Bed** and
**Start**. You can cancel with **Cancel the start** until the start command is sent. After that the print
belongs to the printer, and you stop it on the printer.

To print a file that is already on the printer and belongs to no plate, such as a calibration cube, open
**Files on Luna** in the picker or the **Files** tab and press **Print once**. It goes through the same
start, without a plate and without parts.

A printer's files come newest first. **Name** sorts them A to Z, and **Print time** puts the longest
print first. On a phone the order is a list. Each device keeps the order you chose, in the picker, on the
**Files** tab and in the import dialog alike.

![Luna's Files tab with four files, newest first, and Newest, Name and Print time beside List and Cards](../../screenshots/en/printer-files.png)

## One-off files

A one-off file is a file the farm keeps and prints without a plate, such as a "Keychain cat" made once
for a visitor. It has no plate version and yields no parts. The farm read it, so its start gets the same
checks and the same start dialog as a plate's. Its prints count for the printer's mileage and spool use.

A file becomes one-off in two ways:

- In OrcaSlicer, with **Print once** in [the plugin's window](orcaslicer-plugin.md#print-once).
- In **Link the file**, with **Print once** in the **Plate** field. This works for a file that waits
  under **Files that need attention**: one you dropped in the browser, sent from a plain slicer or
  imported from a printer. The button at the bottom then says **Print once…** and opens the printer
  picker. Without the `prints.start` permission it says **Keep as a one-off file**, and the file waits
  among the one-off files. This choice needs `files.confirm` (operators and admins have it).

The same file printed once again stays one one-off file. Drop "Keychain cat.gcode" in the browser a week
later and choose **Print once**, and the farm prints the row it already keeps, with its count of prints,
instead of adding a second one.

![One-off files on the Plates page: Keychain cat printing on Ginger, a laser mouse that needs a plate for its filament changes at a pause, a whisker comb not printed yet and a cat bookmark printed 3 times](../../screenshots/en/one-off-files.png)

One-off files have their own section, **One-off files**, on the Plates page, below **Files that need
attention**. The section shows only when there is at least one. The newest file is on top. Ten show at
first, and a button such as **Show 14 more** shows the rest. Each row has the picture and the file name,
then who sent it, from where, for which printer profile and when, then what became of it:

- "Printing on Tiger, 34 %";
- "Printed 3 times, last on Luna today at 08:40";
- "Not printed yet";
- a reason it cannot start. "Sliced for another printer profile, so it starts on no printer" means the
  file was sliced for a profile other than the one it came through; slice it again for the right one.
  "Filament changes at a pause need a plate" means only a plate version can plan those changes; link the
  file to a plate to print it.

The row has three buttons:

- **Print once** opens the printer picker with the printers of the file's profile, such as Luna,
  Mittens and Tiger for "Cat Tower 0.4". Pick one, and the start dialog opens as for a plate: the camera,
  the spools, the warnings and the pre-heat. It has no **Where the parts go** and says that the print has
  no plate and no parts. You need `prints.start`. The button is missing while the file prints and when it
  cannot start.
- **Link to a plate…** opens **Link the file**; see [From a one-off file to a plate](#from-a-one-off-file-to-a-plate).
- The bin icon deletes the file. It asks once. The file's prints stay in the printers' history, but
  **Repeat** no longer offers it.

**Link to a plate…** and the bin need `files.confirm`.

A person starts a one-off file, like every print. While it prints, the manager counts the printer as busy
until the print should end.

A print of a one-off file shows like any other print: on the printer page, on the farm, in the history,
in the bot and in notifications. Its title is the file name without `.gcode`, and the history says "no
plate". The printer's **History** tab offers **Repeat** for it while the farm keeps the file. When the
print is done, clear the plate with **Cleared** as usual.

### How long the farm keeps them

By default the farm keeps a one-off file until someone deletes it. An admin can change that in **Farm
settings → Files → One-off files** (`settings.manage`, admins have it):

- **Keep one-off files (days)** (`oneOffKeepDays`). 0, the default, keeps the files until someone deletes
  them. A number, such as 30, removes a file 30 days after its last print ended, or 30 days after it
  arrived if it never printed. A file is never removed while it prints. Each row then says when it goes,
  such as "Removed in 12 days". The farm checks once an hour. The prints stay in the history.
- **Folder for one-off files** (`oneOffFolderName`), `One-off` by default. When a one-off file starts,
  the farm copies it to this folder on the printer, after the printer's **Path prefix**:
  `One-off/Keychain cat.gcode`. If someone starts that copy from the printer's screen, the farm counts it
  as a print of the one-off file. When the file is deleted, the farm clears its copies off the printers
  like any other file it no longer uses.

### From a one-off file to a plate

Sometimes a one-off file turns out to be worth keeping, for example when the "Keychain cat" starts to
sell. Press **Link to a plate…** on its row. **Link the file** opens with the same choices as for a waiting
file, the service plate box included. Confirm, and the file becomes a plate version.

All earlier prints of the file then belong to that version. The history names the plate and the version,
and the version's real print time counts the complete prints. No parts land for those prints, because
nobody counted them when they were made. If the keychains count for an order, open the order and press
**Correct the parts made** to add them.

## Service plates

A service plate is a plate that yields no parts. Use one for a print the farm runs again and again but
that makes nothing to count, such as a "Bed sweep": a single layer over the whole bed that cleans it. A
service plate has versions, files, a picture, a real print time and a history like any other plate. Its
versions map filament slots to filament profiles. There are no objects to map to parts and no products.

![Link the file for "Bed sweep.gcode" with A new plate chosen, Service plate, no parts ticked, and the Plate list open with Print once at the bottom](../../screenshots/en/link-file-print-once.png)

To make one, in **Link the file** choose **A new plate** in the **Plate** field and tick **Service plate,
no parts**. The parts and products leave the dialog, and the button says **Create the plate**. The plugin
for OrcaSlicer has the same box under **New plate**. A plate is a service plate, or not, from the moment
it is made. You cannot change that later.

A service plate has the mark **Service** in the plates list and on its page. In the plate list of a
printer's **Print** tab, service plates come last, in a group **Service**.
Order, part and product pages never offer them.

A person starts a service plate, like every print. Its print delivers nothing. Clear the plate with
**Cleared** as usual: the film of a cleaning pass still has to come off.

## Printers that share a folder

Printers on one computer can use one `gcodes` folder. The manager does not find that out by itself. On
the settings page of each printer that uses another printer's folder, set **Files folder** to **Folder
of Luna** and press **Save**; this needs `printers.manage`. Leave the printer that owns the folder on
**Its own folder**. The setting only tells the manager; it does not link the folders on the computer.

A file then goes to the folder once and counts for all of these printers. The **Files** tab, **Import
from a printer** and the path on the settings page show the same folder on each of them and say that it
is shared. The owner's **Path prefix** and **UTF-8 in file names** apply to the whole folder.

The manager does not replace or move a file that any of these printers is printing. If you archive the
owner, the oldest printer that shares its folder takes it over.

## What the dialog warns about

No spool warning stops a start.

- **Not linked to the file's profile.** The spool's filament is not linked to the slot's filament profile.
  Choose **This time only**, or **Save the link** if you have `filaments.map`. For a new profile the farm may
  offer **Link as** and an earlier one, which links all of that profile's filaments
  (see [A new filament profile](../daily-work/confirm-starts.md#a-new-filament-profile)).
- **A spool change during the print.** Less is left on the spool than the plate needs. Spoolman tends to
  count high until the farm [corrects the grams](../daily-work/spools.md#corrected-grams), and the filament
  sensor pauses the printer if the filament runs out.

Two things can hold a start back:

- **A print block.** Nothing new starts until the block ends. An admin can tick **Start anyway, during the
  block**; the override is recorded on the print.
- **A full power source.** **Start when power is free** lets the printer wait and start by itself. An admin
  can choose **Start now, over the limit**, which is recorded on the print and in the printer's log.

A power source counts only the beds the manager is warming up for a start, and frees each unit as soon
as that bed reaches its temperature. A print started from the printer's screen takes no units.

### A printer in repair

A printer in **Out of service** refuses a start. The **Print** tab says so above the plates, and the
start dialog says it first, with what the repair is for. Two ways go on from there, both for anyone with
`printers.operate`:

- **Switch to manual mode** takes the printer out of repair. It then needs a check: the check window
  opens with the camera, and after **Checked** and **Go on to print** the start dialog comes back. The
  **Print** tab has this button too.
- **Print in repair** prints this once and leaves the printer in repair, such as a test print after a
  fix. The farm starts nothing on it by itself. The start button then reads **Start printing in
  repair**, and the print and the printer's log record who started it.

![The start dialog for Wand handles x4 on Ginger in repair: Ginger is out of service, In repair: clogged nozzle, extruder problem, with Switch to manual mode and Print in repair](../../screenshots/en/start-in-repair.png)

## Home while the bed heats

A printer model, a profile or a printer can turn on **Home while the bed heats** in its own settings.
A start then homes the printer (`G28`) as soon as the bed starts heating, so the print's own start
G-code finds it homed. Turn it on only where that start G-code skips homing when the printer is homed
already; otherwise the printer homes twice and gains nothing.

## When a start goes wrong

- **The bed does not heat in time.** After three times the printer's pre-heat time the heaters go off, the
  run ends with the reason, and the printer needs a check before anything heats it again.
- **Homing fails while the bed heats.** This happens only on printers with **Home while the bed heats**
  on. The heaters go off, the run ends with the printer's message, and the printer needs a check.
- **The printer refuses the start.** The heaters go off and the run ends with the reason. The printer does
  not need a check.
- **The manager does not know whether it started.** The page shows "We do not know whether Luna started".
  Look at the camera. If the printer reports the print, the message clears by itself; otherwise answer
  **It is printing** or **It did not start**.
- **The manager restarts during a start.** The run ends with "the manager restarted during the start".
  Start it again.

## Stop a printer at once

The red **Emergency stop** button is on the printer page, as an octagon at the right of the print icons,
and on the printer's slide in the walk-through, for anyone who may operate printers, whenever Klipper can
take the stop. It works during a print and while heating. Press it, then press **Stop now** or Enter in the dialog that names the printer.

The printer halts as it would on `M112`. What it was printing is lost: the run ends with the reason
"emergency stop" and no parts land, and a start still under way is cancelled. The printer log records
who pressed it.

Klipper then stays shut down, and the page says so. To bring it back, see the next section.

If the dialog says the printer did not confirm the stop, it may still be running. Switch it off at the
machine.

## Restart a stopped Klipper

While Klipper is shut down or stopped with an error, the printer page and the printer's slide in the
walk-through show restart buttons, for anyone who may operate printers:

- **Restart firmware** resets the printer's boards and starts Klipper again. It is the only button during
  a shutdown, an emergency stop included: the boards are stopped, and Klipper cannot start on them.
- **Restart Klipper** reloads the configuration and leaves the boards as they are. It shows only after an
  error. Use it after you fix a configuration error.

Each asks once, naming the printer. Klipper comes back by itself after that, and the printer log records
who pressed the button. A restart does not settle the check: look the printer over and press **Checked**;
nothing starts on it before that.

## When the print is done

The parts count as printing for their row from the moment the print starts. When a complete print's
plate is cleared, every part counts as made, less the rejects you count. A cancelled or failed print
makes nothing, and its parts go back to the row to be printed again. A print started with **Print once**,
of a one-off file or of a service plate, counts for no row.

Each printer's page lists its last runs under **Prints from the manager**.

## Start confirmation

A start you make by hand never waits for a confirmation. A start the scheduler picks can wait for a
person, for example after a print block; see [Confirm a start](../daily-work/confirm-starts.md). It
can be confirmed in two ways:

- on the **Farm** page or the kiosk, with **Confirm start**;
- in the chat bot, with `/confirm`.

## Next

That is the whole of getting started. [The table of contents](../../README.md) lists the other pages.
