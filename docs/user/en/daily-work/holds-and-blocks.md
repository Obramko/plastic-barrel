---
title: Clearing holds and print blocks
description: What a clearing hold and a print block stop, what still works during them, and where to see them.
---

# Clearing holds and print blocks

Two kinds of pauses can stop part of the farm's work. An admin sets both, and everyone sees them as a
strip at the top of every screen. At the end of this page you know which is which and what you can still
do during each.

| | A clearing hold | A print block |
|---|---|---|
| What it asks | leave finished prints on the beds | start no new prints |
| Where | the whole farm | the whole farm, a location, a place or one printer |
| Printing goes on | yes | yes: running prints are never stopped |
| Clearing plates | asks first, then records it | works as usual |
| Visit reminders | none while it lasts | none for finished prints on blocked printers |
| Who sets it | admins (`clearing.hold`) | admins (`blocks.manage`) |

## A clearing hold

An admin puts the farm on hold when finished prints should stay on the beds for a while, for example
while visitors are shown round. The strip says **Clearing on hold**, until when, why and who set it.

![The Farm page during a hold: the strip Clearing on hold until 12:30: Visitors on site, Go now with Luna and Smudge, Nobody is called while clearing is on hold, and the note under Needs you to leave the print on the bed](../../screenshots/en/clearing-hold.png)

While it lasts:

- Nobody is called to the farm. The **Next visit** card says **Nobody is called while clearing is on
  hold**, and the bot sends no reminders.
- **Needs you** asks you to leave the prints on the beds and says how many printers wait for the end.
- If you press **Cleared** anyway, the manager asks **Mark the plate as already cleared?** first. Use it
  when the plate really came off.
- Confirming checks works as usual.
- The scheduler keeps printing on clear beds, but it does not count on a held plate coming off: the
  forecast puts the next plate on that printer only after the hold ends, and not at all while a hold
  without an end lasts.

The hold ends at its time or when an admin ends it. Then the visits are planned again, and the bot tells
the people the admin chose.

## A print block

A print block is a window in which no new print starts: a night when nobody is at home, a planned power
cut, a printer being moved. The strip says **Print block in force**, where, and who set it.

![The Print blocks page on a phone: a block on Ginger in force now until 12:00, and the weekly Night at home block from 22:00 to 07:00](../../screenshots/en/print-blocks.png)

During a block:

- Prints that already run go on. The manager only warns on the **Farm** page when one will not end
  before the block, so you know to expect it.
- No new print starts where the block applies; only an admin can start one by hand through it.
- You can clear plates and confirm checks as usual. A finished print on a blocked printer calls nobody,
  and the **Next visit** card lists it as **Blocked**.
- After the block, the scheduler starts the next print by itself, or waits for a person to confirm it,
  as the block says (see [Confirm a start](confirm-starts.md)). With the scheduler off, a person starts
  it.

To see every block, open **More**, then **Print blocks** under **Scheduler**. **In force now** lists
the blocks that hold now, **Weekly** the ones that repeat, and **Coming up** the ones ahead. Each says what happens around it, such as **prints must end before it** or
**pre-heat 10 min before the end**.

When an admin lifts a block with **Lift**, the bot tells the people who heard of the block that prints
may start again.

## Next

[Watch the printers' condition](printer-condition.md).
