---
title: Clear a plate
description: How to tell the manager that you took a print off the bed, with rejected parts, a repeat, a printer that goes to repair, several printers at once, and after a failed print.
---

# Clear a plate

A printer with a finished print on its bed waits: nothing starts on it until someone takes the parts off
and tells the manager. At the end of this page you can clear a plate from any screen, say how many parts
went to rejects, and repeat a print.

Clearing needs the `printers.operate` permission; operators, kiosks and admins have it. Rejects with
numbers need `prints.reject`, and a repeat needs `prints.start`; operators and admins have both. A
kiosk can hold `prints.reject` too when its role has it, never `prints.start`.

## Clear it

Take the parts off the bed, then press **Cleared** in any of these places:

- on the printer's page, under **Plate to clear**;
- on the **Farm** page, under **Needs you**, in the **Clear the plate** group;
- in the walk-through, on the printer's slide;
- on the kiosk by the printers;
- in the Telegram bot, under "print finished".

A plain **Cleared** says every part is good. The parts count as made for the row they were printed for,
and the printer is ready for its next print. With the scheduler on, a printer in **Auto** takes its next
plate from the queues as soon as you clear it.

If the plate is still cooling, the printer shows **Cooling, ready to clear at** and a time. You can
clear it earlier if the parts come off.

## Rejects and a repeat

The arrow beside **Cleared** opens more ways to clear.

![Ginger's page with Plate to clear and the menu under Cleared: All rejected, Some rejected…, Cleared, repeat and, under a rule, Repair, all rejected…](../../screenshots/en/clear-plate-menu.png)

- **All rejected**: no part goes on. The row still needs them, so they are printed again later. The app
  then asks why (see below).
- **Some rejected…**: you count them now (see below).
- **Cleared, repeat**: every part is good, and the printer prints the same plate again at once,
  outside the queues. The app leaves it out when the farm starts this printer's next plate by itself,
  which the farm's mark after the printer's name shows.
- **Repair, all rejected…**: no part goes on, and the printer leaves work for repair (see below).

A repeat starts only when nothing stands in the way. When something does, such as no known spool on
the printer, a colour the order refuses or a print block, the plate is cleared and the print does not
start. A spool that may run short stops a repeat only when nobody comes to change it soon after it runs
out. Say Tiger's spool holds 40 g for a plate of 55 g: while someone is on shift and the next visit
comes soon after the runout, Tiger repeats and pauses at the runout until the spool is changed. With
nobody coming until morning, the repeat does not start. **Stop a repeat when the spool may run short**
under **Farm settings → Files** turns this check off. On a printer with several tools the reason names
the tool: "T1: the plate’s filament profile is not on the printer’s list".

Heaters left on with no print behind them stop a repeat too, with one exception: the heat of the
printer's own preparation, on a printer with the quirk **Starting from the printer's screen prepares the
print** ticked (see [Printer quirks](printer-control.md#printer-quirks-and-your-own-klipper-config)). Some
printers home, heat and wipe the nozzle before any file started on their screen. A file that prints
nothing, such as **Cleared** or **Cleared, repeat** started on that screen, leaves the heat on. Say
Ginger does this: it heats the bed to 50 °C and the nozzle to 150 °C, writes that the print is prepared,
and runs the file. After **Cleared, repeat** the repeat goes on over that heat. After a plain
**Cleared**, Ginger in **Auto** takes its next plate from the queues over the same heat. Either way
Ginger's log says **A print started over the heat of the printer's own preparation**. The manager knows
the preparation by the line `print prepared` in the printer's console, which Creality's stock
`PRINT_PREPARED` macro writes.

That heat never keeps Ginger from its next print, even if the plate is chosen half an hour later. With the
quirk, Klipper forgets a preparation no print used after three minutes, so a later print homes, wipes and
measures the bed again.

Other heat still stops a repeat and the queues: heat with no such line behind it, heat that comes back
after the next print has started, a temperature someone changes more than three minutes after the line, and
the same heat on a printer without the quirk. The printer then waits until someone turns its heaters off.
In **Auto** its tile says **Nothing starts until they are off**.

For the first three minutes the farm shows Ginger as **Prepared for a print**, and after that as **Heaters
on, no print**. While the preparation still runs, before the line, the farm can't tell it from other heat
and says **Heaters on, no print** too. **Turn the heaters off** on the printer's page works in all three
cases.

Without `prints.reject` the menu offers **Some rejected** instead: it clears the plate now, and someone
with the permission enters the numbers later. The menu shows only for a print the manager started and
that ended well. A print started on the printer itself has a plain **Cleared**.

### Count the rejects

**Some rejected…** opens **Rejects on** and the printer's name. For each part, set how many went to
**Rejected**; the rest go on.

![The Rejects on Ginger dialog: Handle, printed 4, for Cat wands for the shop, Rejected 0 of 4, and the Enter later, Cancel and Cleared buttons](../../screenshots/en/rejects-dialog.png)

Press **Cleared** (it reads "Cleared, 1 rejected" once you count one) to finish. **Enter later** clears
the plate now and puts the print on the **Needs details** page, where someone enters the numbers. Until
then its parts neither count as made nor get printed again.

If the printer skipped objects during the print, they count as rejects already, and the number cannot
go below them.

You can change the rejects later on the printer's **History** tab.

### Say why

After **All rejected** the plate is cleared, and the app asks **Why were they rejected?** One tap on a
reason answers and closes the question. **Skip** leaves the print without a reason.

![The question Why were they rejected? after All rejected on Ginger: Came off the bed, Stringing, Layer shift, Wrong colour, Other, and Skip](../../screenshots/en/reject-reason.png)

When you count the rejects, the same reasons wait under the numbers. Tap one to pick it, tap it again to
take it back.

A print takes one reason, and it is always optional. To give or change a reason later, press
**Rejects** beside the print on the printer's **History** tab or on the [Rejects](rejects.md) page. Do
the same for a print you cleared on the printer's own screen or in a chat, where nobody asks why.

### Send the printer to repair

Plain **All rejected** leaves the printer in work: a failed plate usually says nothing about the printer,
so the next plate starts on it. When the printer itself is broken, such as a clogged nozzle, choose
**Repair, all rejected…** at the bottom of the menu instead. It opens **Ginger to repair**.

![The Ginger to repair dialog: All 4 parts go to rejects and Ginger leaves work, the reasons under What happened with Clogged nozzle and Other ticked, the note Cracked fan duct, and the Back and To repair buttons](../../screenshots/en/repair-dialog.png)

Tick what happened, as many as fit, or none: Clogged nozzle, Adhesion problem, Extruder problem,
Mechanical problem, Heating, Sensor or probe, Other. **Other** opens a field for a short note. **To
repair** clears the plate with every part rejected and switches the printer to **Out of service** in the
same step, so nothing can start on it in between.

The printer's page and its tile on the **Farm** page then say why and who sent it, such as "In repair:
clogged nozzle, extruder problem · socks, 09:30".

![Ginger's page in Out of service, with the line In repair: clogged nozzle, extruder problem · socks, 09:30 under the mode switch](../../screenshots/en/printer-in-repair.png)

Everyone with `printers.manage` gets the notification **Sent to repair**, without a sound: "Ginger is in
repair: clogged nozzle, extruder problem · socks". A switch to **Out of service** with the mode switch
sends it too, without reasons. It closes when the printer comes back, and the closed notification stays
on the **Notifications** page and under **Recent events** on the printer's page as the record of that
repair. To stop getting it, set **Sent to repair** to **Off** under
[Single kinds](notification-settings.md#single-kinds).

When the printer is fixed, switch it back to **Auto** or **Manual**. It then needs a check before it
prints again, and the check says what the repair was for: "After repair: clogged nozzle, extruder
problem · socks, 09:30". See [Check a printer](checks.md). A start by hand on a printer in repair offers
the same switch in its dialog, and a test print that leaves the printer in repair; see
[A printer in repair](../getting-started/first-print.md#a-printer-in-repair).

**Repair, all rejected…** needs `prints.reject`, as **All rejected** does. Without it, switch the
printer to **Out of service** with the mode switch, then clear the plate. **Some rejected…** never sends
a printer to repair: for a plate with good parts on a broken printer, switch the printer to **Out of
service** first, then count the rejects.

## Several printers at once

When two or more printers wait in the **Clear the plate** group on the **Farm** page, the group shows
**All 2 cleared** (with the number). It asks first and lists what each printer delivers. Every plate is
cleared as good, except parts the printer skipped. Enter other rejects later in each printer's history.

## A failed or cancelled print

A print that failed or was cancelled delivers nothing. Its plate still needs clearing, so the printer
shows both **Needs a check** and **Plate to clear**. The menu beside **Cleared** then has only **Repair,
all rejected…**, for when the printer is what failed. Take off what is on the
bed, then look the printer over: [Check a printer](checks.md) says what to look at.

In [a file that prints its plate several times](queues.md#a-file-that-prints-its-plate-several-times) every
pass is a print of its own. Say Ginger makes 4 handles in a pass and you cancel in the third: the 8 handles of
the first two passes stay made, and only the third is cancelled.

## During a clearing hold

While clearing is on hold, leave finished prints on the beds. If you press **Cleared** anyway, the
manager asks **Mark the plate as already cleared?** first. See
[Clearing holds and print blocks](holds-and-blocks.md).

## Next

[Check a printer](checks.md).
