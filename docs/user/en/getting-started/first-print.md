---
title: Printing from the manager
description: How to take a sliced file to a print on a printer, and the parts to their batch when you clear the plate.
---

# Printing from the manager

This page takes a sliced file from your slicer to a print on a printer, and to the parts that land in
their batch when you clear the plate.

## Get a file in

[Set up a slicer address](slicer-address.md) for the printer profile, then send the file from your slicer.
You can also upload a file on the **Plates** screen, or import one from a printer.

The file waits in **Files that need attention** until a person links it to a plate. Press **Link…**,
check the proposed plate, parts and filament, and confirm. That makes a plate version. A later re-slice
of the same plate with the same objects and slots becomes the next version by itself, unless the farm
setting **Make a new version by itself** is off.

The **Plate** field in **Link the file** has two more choices below the plates: **A new plate**, and
**Print once** for a file you do not want as a plate (see [One-off files](#one-off-files)).

With [the plugin for OrcaSlicer 2.5](orcaslicer-plugin.md), you link the file in OrcaSlicer as you send it:
a plate you picked there gets the new version at once when the objects and slots match its newest version
and **New version right away** is ticked, as it is by default.

## Start a print

You need the `prints.start` permission (operators and admins have it).

1. Open the printer's page and press **Print**, the brass printer icon under its name. The picker lists
   the plates this printer can print now.
2. Pick a plate. If the printer needs a check or its plate is not cleared, the check window opens first:
   look at the camera, press **Checked** and **Cleared**, then **Go on to print**.
3. In the start dialog, check **Where the parts go**. Each part goes to the batch the manager proposes;
   you can give it to another open batch, or to free stock with **No order: to free stock**.
4. Press **Start printing**.

The printer's **Overview** tab shows four steps while the start runs: **File**, **Power**, **Bed** and
**Start**. You can cancel with **Cancel the start** until the start command is sent. After that the print
belongs to the printer, and you stop it on the printer.

To print a file that is already on the printer and belongs to no plate, such as a calibration cube, open
**Files on Luna** in the picker or the **Files** tab and press **Print once**. It goes through the same
start, without a plate and without parts.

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

The scheduler never starts a one-off file. A person starts it. While it prints, the scheduler counts the
printer as busy until the print should end.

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
nobody counted them when they were made. If the keychains are on a shelf, count them, open **Stock**, find
the part by its name and press **Set count** beside it. Type how many free ones you have into the first field
and save; a note is optional. Parts that batches hold stay as they are. Under that field each batch that holds
the part has a line for its box, such as **Batch 4 box, Cat wand toys**; change it only if you counted the parts
in that box too. If an open batch still needs the part, it takes free ones as soon as you save; the dialog says
before that which batch takes how many, so you can put them in its box, and how many stay free. The dialog
adds everything up under **In all**. A part on hand in several colours gets the same lines per colour, the free ones first. The
part's history shows each count as **Counted**, with what was counted (the free parts or the batch's) and the
old and new numbers.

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

A service plate has the mark **Service** in the plates list and on its page. In the plate picker of a
printer page, service plates come last, in a group **Service**, after the plates the orders need now.
Order, part and product pages never offer them.

Only a person starts a service plate. The scheduler never picks one, because no order needs it. Its print
delivers nothing. Clear the plate with **Cleared** as usual: the film of a cleaning pass still has to come
off.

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
  Choose **This time only**, or **Save the link** if you have `filaments.map`.
- **Will not count for this batch.** The batch's colour rule does not take this filament. The parts land
  in stock instead of the batch, unless you pick another batch or **No order: to free stock**.
- **A spool change during the print.** Spoolman says less is left than the plate needs. Spoolman tends to
  count high, and the filament sensor pauses the printer if the filament runs out.

Two things can hold a start back:

- **A print block.** Nothing new starts until the block ends. An admin can tick **Start anyway, during the
  block**; the override is recorded on the print.
- **A full power source.** **Start when power is free** lets the printer wait and start by itself. An admin
  can choose **Start now, over the limit**, which is recorded on the print and in the printer's log.

A power source counts only the beds the manager is warming up for a start, and frees each unit as soon
as that bed reaches its temperature. A print started from the printer's screen takes no units.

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

The parts count as running for their batch from the moment the run is created. When a complete print's
plate is cleared, every part lands as good in its batch. A cancelled or failed print delivers nothing,
and so does a print started with **Print once**, of a one-off file or of a service plate.

Each printer's page lists its last runs under **Prints from the manager**.

## Confirm a start the scheduler waits for

When **Farm settings → Scheduler → Mode** (`schedulerMode`) is not **Off**, the
scheduler picks each printer's next plate. Some starts wait for a person: after a print block that
does not start by itself, for a plate with a filament change at a pause, when the spool should be
changed first, or when the plate's filament profile is linked to no filament yet. One confirmation
covers all of these, and it keeps that plate as the printer's next one. In **Shadow** a confirmation
changes only what the scheduler records; nothing reaches the printer.

You can confirm in three places:

- In the Telegram bot: `/confirm` lists the printers that wait, each with a button, and
  `/confirm Mittens` confirms that printer's start. For an unlinked filament the bot names the loaded
  spool and the plate's filament profile, and offers **This time only** and, if you may link
  filaments (`filaments.map`), **Save this compatibility**, which links the profile to that filament
  so later starts of it need no confirmation.
- At the printer, with the Klipper macro `PB_START_CONFIRM`. It confirms for this print only.
- Through the API: `POST /api/printers/{id}/start-confirmation`.

The macro only writes a line to the console, which the manager reads; it holds no secret and changes
nothing on the printer. Copy it into `printer.cfg`, or take it with the other macros from
**Farm settings → Files → Service files**, under **Macros**:

```ini
[gcode_macro PB_START_CONFIRM]
description: Tell the plastic-barrel manager: start the plate that waits for a confirmation
gcode:
  {action_respond_info("action:plastic_barrel_start_confirm")}
```

Running the macro on a printer where nothing waits does nothing.

## Next

That is the whole of getting started. [The table of contents](../../README.md) lists the other pages.
