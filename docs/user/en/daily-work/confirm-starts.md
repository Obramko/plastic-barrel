---
title: Confirm a start
description: Why no start waits for a person today, what the confirmation places show, and what a start you made shows before the bed heats.
---

# Confirm a start

A start can need a person first: after a print block, for a plate with a filament change at a pause,
when the spool has to be changed first, or when the plate's filament profile is linked to no filament
yet. Today no start waits for a confirmation, because nothing starts by itself: a person starts every
print with **Print** (see [What the manager does](../getting-started/overview.md)).

The places that would list a waiting start stay empty:

- the **Confirm start** group under **Needs you** does not show, on the **Farm** page or on the kiosk;
- `/confirm` in the chat bot answers "No start waits for a confirmation.";
- the Klipper macro `PB_START_CONFIRM` does nothing.

## Before the bed heats

A start you made does not always heat at once. Once it begins, the printer shows its steps, such as
**Sending the file**, **Waiting for power** while another printer on the same power source heats its
bed, and **Heating the bed**. From that moment its tile, its row in the table and its slide in the
walk-through show the new plate's picture and name, although the printer itself reports the file it
printed before until the new print runs.

On a kiosk, **On the farm now** counts the printers whose start has begun but whose bed does not heat
yet under **Waiting to start**. The chat bot's `/status` counts them the same way.

## Next

[Spools and runouts](spools.md).
