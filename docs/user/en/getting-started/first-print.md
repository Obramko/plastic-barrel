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
and so does a print started with **Print once**.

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
