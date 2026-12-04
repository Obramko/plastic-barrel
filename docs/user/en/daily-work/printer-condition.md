---
title: Watch the printers' condition
description: "The Printer condition page: which printers need attention, their rejects and failed prints over a period, and the columns you can add."
---

# Watch the printers' condition

The **Farm** page shows what each printer does now. The **Printer condition** page shows how each one is
holding up: open checks and warnings, the bed, the nozzle and spool, and how many rejects and failed
prints it had lately. At the end of this page you can find the printer that needs care first.

Everyone who can see printers can open it (`printers.view`).

## Open it

On a phone, open **More**, then **Printer condition**. On a computer it is in the menu on the left, under
**Printers and places**; if you cannot open that page, it stands on its own under **Setup**.

![Printer condition on a phone: 4 printers, 1 needs attention, the All and Need attention filter, Period 30 days, Columns, Sort by Worst first, and Smudge first with Needs a check](../../screenshots/en/printer-condition.png)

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
- **Period** (7, 30 or 90 days) sets the span for **Rejects** and **Failed prints**.
- **Columns** chooses what to show: the state and why to check, warnings, **Last checked**, the bed
  level, the nozzle and spool, rejects and failed prints, hours and filament used, and the printer's
  host. **Default set** brings back the first choice. Your choice is kept for you alone.
- **Sort by** (on a phone) or a click on a column header (on a computer) orders the list. **Worst
  first** puts checks first, then printers out of service, warnings, the bed, and the shares of rejects
  and failures.

A value past its limit gets a warning mark. Tap a printer to see all its values and its bed, with a link
to its page.

## Next

[Work from the chat bot](chat-bot.md).
