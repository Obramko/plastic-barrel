---
title: Confirm a start
description: Which starts of the scheduler wait for a person, where you find them, and how to confirm one, pick another plate or skip it.
---

# Confirm a start

With the scheduler on, the manager starts the next plate on a printer by itself. A few starts wait for a
person first, because someone has to be there or to look at the spool. At the end of this page you can
find those starts and let them go ahead.

Confirming a start needs the `printers.operate` permission; operators, kiosks and admins have it. All of
this applies only when the scheduler is **On**. In **Shadow mode** nothing reaches the printers, so there
is nothing to confirm in the app.

## Why a start waits

| What the manager says | What it means |
|---|---|
| **after a print block** | a print block has ended, and it was set to let a person start the prints after it |
| **filament change at a pause** | the plate stops halfway for a new filament, so someone has to be there |
| **change the spool first** | the spool on the printer will not last; put a new one on before the start |
| **spool to confirm** | the plate's filament profile is linked to no filament yet, so a person says the loaded spool fits |

A start waits as long as it takes; there is no time limit. The waiting counts as idle time for the
printer.

## Where the waiting starts are

- On the **Farm** page, under **Needs you**, in the **Confirm start** group, right after **Clear the
  plate**. Each row names the printer, the plate and why it waits.
- On the printer's page, the **Next print** panel says **Waits for a start confirmation**. **Details**
  opens the **Print** tab, where the **Next plate** panel has the button.
- On the kiosk, in the same **Confirm start** group.
- In the Telegram bot: `/confirm` lists every start that waits. See
  [Work from the chat bot](chat-bot.md).

## Confirm it

1. Press **Confirm start**. The dialog **Confirm the start on** and the printer's name shows the plate,
   the orders it serves, when it heats, ends and is cleared, and the loaded spool.
2. Read the reasons at the bottom. For **change the spool first**, put the new spool on now.
3. Press **Confirm start**. The bed starts heating at once, unless the power source has no room.

Once confirmed, the plate stays this printer's next one. If the scheduler finds a better plate later,
the panel says so, but it does not swap the plate by itself.

## Before the bed heats

A start the scheduler will run by itself, confirmed or never in need of a confirmation, does not always
heat at once. Until it does, the printer's tile, its row in the table and its page say when it begins
instead of **Idle**:

| What the printer says | What it means |
|---|---|
| **Starts at 22:31** | the plate is reserved; the bed starts heating at that time |
| **Waiting for power · pre-heat at 22:31** | another printer on the same power source is heating its bed; this one heats once a slot is free, which the scheduler expects at that time |

The label stays for the whole wait, however often the scheduler decides again in the meantime. Only
the time changes, when the scheduler moves the start or a power slot frees up early.

Once the start begins, the printer shows its steps, such as **Sending the file** and **Heating the bed**.
From that moment its tile, its row in the table and its slide in the walk-through show the new plate's
picture and name, although the printer itself reports the file it printed before until the new print
runs.
A start that still waits for a person stays under **Needs you**, and the printer keeps saying **Idle**.

On a kiosk, **On the farm now** counts these printers under **Waiting to start**, together with printers
whose start has begun but whose bed does not heat yet. The chat bot's `/status` counts them the same way.

## Another plate, or none

On the printer's **Print** tab, the **Next plate** panel also has:

- **Another plate…**: pick one of the other plates the scheduler weighed for this printer.
- **Do not print**: skip the start. The printer switches to **Manual**, so the scheduler leaves it alone
  until someone switches it back to **Auto**.

At the printer, the Klipper macro `PB_START_CONFIRM` confirms the start without a phone. The owner sets
it up; see [Print from the manager](../getting-started/first-print.md#confirm-a-start-the-scheduler-waits-for).

## Next

[Spools and runouts](spools.md).
