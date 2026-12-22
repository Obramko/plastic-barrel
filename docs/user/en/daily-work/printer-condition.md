---
title: Watch the printers' condition
description: "The Printer condition page: which printers need attention, their rejects, failed prints and idle time over a period, their beds, and the columns you can add."
---

# Watch the printers' condition

The **Farm** page shows what each printer does now. The **Printer condition** page shows how each one is
holding up: open checks and warnings, the bed, the nozzle and spool, how many rejects and failed
prints it had lately and how much of its time it stood idle. At the end of this page you can find the
printer that needs care first and the one that stands idle most.

Everyone who can see printers can open it (`printers.view`).

## Open it

On a phone, open **More**, then **Printer condition**. On a computer it is in the menu on the left, under
**Printers and places**; if you cannot open that page, it stands on its own under **Setup**.

![Printer condition on a phone: 4 printers, 1 needs attention, the All and Need attention filter, Period 30 days, Columns, Sort by Worst first, Smudge first with Needs a check, and each printer's bed and idle share](../../screenshots/en/printer-condition.png)

The line under the title counts the printers and those that need attention. A printer **needs
attention** when any of these is true:

- it needs a check;
- it is out of service;
- it has an open warning;
- its bed is out of level beyond the farm's limit;
- 5 % or more of its parts were rejected in the period;
- 10 % or more of its prints failed in the period.

## Read it

- **All** and **Need attention** filter the list.
- **Period** (7, 30 or 90 days) sets the span for **Rejects**, **Failed prints**, **Time in the period**
  and **Bed drift**.
- **Columns** chooses what to show: the state and why to check, warnings, **Last checked**, the bed
  level and its measurement, the nozzle and spool, rejects and failed prints, the time in the period,
  hours and filament used, and the printer's host. **Default set** brings back the first choice. Your
  choice is kept for you alone.
- **Sort by** (on a phone) or a click on a column header (on a computer) orders the list. **Worst
  first** puts checks first, then printers out of service, warnings, the bed, and the shares of rejects
  and failures.

A value past its limit gets a warning mark. Tap a printer to see all its values and its bed, with a link
to its page.

## See where the time went

**Time in the period** draws how each printer spent the period as one bar:

- **Printing**, in blue: from the start of a print, the upload and heating included, to its end.
- **Waiting for a person**, in green: a pause, and the time from the end of a print until its plate was
  cleared.
- **Idle**, in stripes: the printer could print and nothing started.
- **Unavailable**, in grey: the farm could not reach the printer, Klipper stopped with an error, or the
  printer was out of service.

The number over the bar is the idle share with the waits for a person: the part of the period the
printer could have printed and did not. Sort by the column to find the printers that stand idle
longest. The printer's panel lists each part in hours.

![Printer condition on a computer: the table with Time in the period, and Smudge's panel with its time in 30 days, 207 h printing, 209 h waiting for a person, 296 h idle and 8 h unavailable](../../screenshots/en/printer-condition-time.png)

The farm keeps unavailable time from the update that added this column. Time before it counts as idle.

Two more columns watch the bed:

- **Bed measurement** is how long the measurement the farm runs itself takes, the middle of the last
  five.
- **Bed drift** is how far the bed level moved in the period: the newest measurement minus the oldest.
  **+0.10 mm** means the bed is 0.10 mm further out of level than at the start of the period.

## Next

[See what gets rejected and why](rejects.md).
