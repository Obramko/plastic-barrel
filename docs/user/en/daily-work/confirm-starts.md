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
- **spool to confirm**: the plate's filament profile is linked to no filament yet, so the manager cannot
  tell whether the loaded spool is right.

A start you make by hand never waits: you are the person.

![The Farm page with Ginger under Confirm start: Wand handles x4, spool to confirm](../../screenshots/en/farm-next.png)

## Where to confirm

You need `printers.operate`; operators, dispatchers and admins have it, and so does a kiosk.

- On the **Farm** page and on the kiosk, under **Needs you**, in the **Confirm start** group. **Confirm
  start** opens **Confirm the start on** and the printer's name, with the plate, its queue, why the
  scheduler took it and the loaded spool, shown the way the farm shows a spool. The bed heats as soon as you confirm, if the scheduler still
  picks this plate.
- In the chat bot, `/confirm` lists the starts that wait, and `/confirm Luna` confirms Luna's. For a spool
  to confirm, the bot offers **This time only** and **Save this compatibility**.

The printer's **Next print** panel says **Waits for a start confirmation**, and the decision log records
the start as **Waits for a person** with the reason.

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
