---
title: Confirm a start
description: Which starts of the scheduler wait for a person, where to confirm them, and what a start shows before the bed heats.
---

# Confirm a start

When the scheduler is on (see [Let the farm start prints](scheduler.md)), most starts need nobody. A few
need a person at the printer first, so the scheduler picks the plate and waits:

- **after a print block** that asks for a person when it ends;
- **filament change at a pause**: the plate changes filament during the print, so someone has to be
  there;
- **spool to confirm**: the plate's filament profile is linked to no filament yet, or it is linked to
  others than the one loaded, so the manager cannot tell whether the loaded spool is right.

A start you make by hand never waits: you are the person.

![The Farm page with Ginger under Confirm start: Wand handles x4, spool to confirm](../../screenshots/en/farm-next.png)

## Where to confirm

You need `printers.operate`; operators, dispatchers and admins have it, and so does a kiosk.

- On the **Farm** page and on the kiosk, under **Needs you**, in the **Confirm start** group. **Confirm
  start** opens **Confirm the start on** and the printer's name, with the plate, its queue, why the
  scheduler took it and the loaded spool, shown the way the farm shows a spool. A plate that prints
  with several tools has a line per tool, **T0** and **T1**, with what is on it. The bed heats as soon
  as you confirm, if the scheduler still picks this plate.
- In the chat bot, `/confirm` lists the starts that wait, and `/confirm Luna` confirms Luna's. For a spool
  to confirm, the bot offers **This time only** and **Save this compatibility**, which links the profile
  the plate begins with, and says under the start what the button links: the filaments of the
  [closest earlier profile](#a-new-filament-profile) when the loaded one is among them, else the loaded
  one alone, with a warning. The answer to the press names what was linked. On a plate for several tools
  each tool's profile goes by the filament on that tool. An untracked tool, or a filament that comes
  later at a pause, stays without a link.

For a filament that [the profile is not linked to](#a-filament-the-profile-is-not-linked-to) the bot has
the same two buttons, and saving links the loaded filament alone. When the profile is missing from the
list of an untracked printer, there is only **Confirm start**.

The printer's **Next print** panel says **Waits for a start confirmation**, and the decision log records
the start as **Waits for a person** with the reason.

### A new filament profile

A preset saved under a new name, such as after a new calibration, comes to the farm as a new filament
profile with no filaments linked to it. The farm looks for the closest earlier profile: the same printer
profile and material, and a similar name without its dates and nozzle sizes. "Tabby PETG 15 December"
finds "Tabby PETG 18 September".

![The dialog Confirm the start on Ginger with two choices: Link as Cat PLA Basic 18 September, and This time only](../../screenshots/en/confirm-start-links.png)

When the loaded spool suits that profile, the dialog offers two choices to people with `filaments.map`:

- **Link as** the earlier profile links the filaments it names to the new one. Press **Link and start**;
  later starts need no confirmation. A filament with an effect is named with it, as in "Tabby Black
  (glow)"; check that the preset is for that filament.
- **This time only** starts this print and links nothing.

When the loaded spool is not one of the earlier profile's filaments, the dialog says so: check the spool
before you confirm. If it is the right one after all, choose **Link** and its name to link that filament
alone. **This time only** is chosen until you do.

The dialog of a print you start by hand offers the same links next to its warning that the spool is not
linked to the file's profile.

The same proposal is on the **Filaments** page, under **Filament profiles**: a profile without links asks
**The same filaments as** the earlier profile and lists them, and one button links them all. For other
filaments, use **Link filaments**. The farm never links anything by itself.

### A filament the profile is not linked to

"Tabby PETG 18 September" is linked to black and orange, and the printer holds white PETG. The material is
right, but nobody has said yet that this filament prints with this profile, so the start waits. The dialog
names the filament and the profile. People with `filaments.map` get two choices:

- **Link** and the filament's name adds it to the profile. Press **Link and start**; later starts with
  this filament need no confirmation.
- **This time only** starts this print and changes no links. The next such plate asks again.

The printer keeps the plate while it waits, also at night, and does not look for another. Put on a linked
filament and the plate starts without a question. Any other spool you put on begins the wait again, so a
confirmation given for the spool before it does not count. A button in an old chat message then links and
starts nothing: the bot says that the spool or the plate has changed. Send `/confirm` again.

A printer whose spool is not tracked goes by [its list](spools.md#unlinking-a-spool). When the plate's
profile is not on the list, but one of the same material is, the start waits and the dialog has only
**Confirm start**: the farm does not know which filament to link. Add the profile to the list and such
plates start by themselves.

A filament of another material never waits here: the scheduler
[passes the plate over](scheduler.md#how-the-player-picks-a-plate).

## Before the bed heats

A start does not always heat at once. Once it begins, the printer shows its steps, such as
**Sending the file**, **Waiting for power** while another printer on the same power source heats its
bed, and **Heating the bed**. From that moment its tile, its row in the table and its slide in the
walk-through show the new plate's picture and name, although the printer itself reports the file it
printed before until the new print runs.

**Heating the bed 48/60 °C** gives the bed's temperature and the target it heats to. A bed with two
heating zones shows the zone that heats; when both heat, it shows the one further from its target,
since the start waits for that one.

Right after Klipper starts, for example after **Restart firmware**, the farm waits half a minute before
it heats the bed. Some printers set a heater themselves a few seconds after Klipper is ready: one
stock config switches the inner zone of a two-zone bed off 5 seconds in, and a target set before that
would be lost. The farm reads these delays (`initial_duration` of the `[delayed_gcode]` sections) from
the printer's Klipper config. When one is long, the farm waits until 15 seconds after it, five minutes at
most. Meanwhile a start shows the step before **Heating the bed**, and a printer that waits
for the rest of a visit warms its bed within a minute after that.

On a kiosk, **On the farm now** counts the printers whose start has begun but whose bed does not heat
yet under **Waiting to start**. The chat bot's `/status` counts them the same way.

## Next

[Spools and runouts](spools.md).
