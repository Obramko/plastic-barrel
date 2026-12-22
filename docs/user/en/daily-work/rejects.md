---
title: See what gets rejected and why
description: "The Rejects page: how many parts were rejected in a period, the reasons, the printers, plates and filaments behind them, and how to change the list of reasons."
---

# See what gets rejected and why

The **Rejects** page under **Production** adds up the parts people rejected when they cleared plates. At
the end of this page you can find the printer, plate or filament that spoils the most parts, and change
the reasons people choose from.

You need the `rejects.view` permission to open it, `prints.reject` to change a print's rejects, and
`settings.manage` to change the list of reasons.

![The Rejects page for 30 days: the share of rejected parts, then tables by reason, printer, plate and filament](../../screenshots/en/rejects-page.png)

## Read the numbers

**Period** covers the last 7, 30 or 90 days. The line under the heading sums it up, such as "6 of 40
prints had rejects: 14 of 160 parts, 8.8 %". Then come the tables:

- **Why**: each reason, the prints it was given to and the parts rejected in them. **No reason given**
  is always last.
- **Printers**, **Plates** and **Filaments**: rejected parts out of all the parts made, and the reasons
  with the number of prints for each. The ones with the most rejected parts come first, and those with
  none are left out.

Say Ginger shows "9 of 40" and "Came off the bed 2": two of its prints came off the bed, so start with
its bed.

Only finished prints that were cleared count. A print that failed or was cancelled shows under **Failed
prints** on the [Printer condition](printer-condition.md) page instead. A print with two filaments
counts for both, because the app does not know which one spoiled the part.

## Give a reason later

**Latest prints with rejects** lists the last prints that had some. Press **Rejects** beside one to
change its numbers or its reason.

## Change the reasons

Press **Edit reasons**. A new farm starts with five: Came off the bed, Stringing, Layer shift, Wrong
colour and Other. You can rename them, move them, remove them and add your own, up to 20. People see
them in the order you set here, so put the common ones first.

- A renamed reason changes its name on earlier prints too.
- A reason you remove stays on the prints that have it.
- With an empty list the app stops asking why.

The five starting reasons show in each person's language. Once you rename one, everyone sees the name you
typed.

## Next

[Control a printer](printer-control.md).
