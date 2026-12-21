---
title: Connect Spoolman
description: What the manager reads from Spoolman, how to connect it, how it shows a spool, how to give filaments colour names with the farm's suggestions, and how a farm works without it.
---

# Connect Spoolman

[Spoolman](https://github.com/Donkie/Spoolman) keeps a list of your spools and how much filament is left
on each. At the end of this page the manager reads that list, knows which spool sits on which printer,
and counts each filament under a colour name that orders can ask for.

A farm can skip this page. Without Spoolman the manager still prints and plans; you tell it what is
loaded on each printer by hand, with **Enter the filament** on the printer's page, and it cannot tell how
much is left on a spool. The printer's **History** tab keeps what you entered, and when.

## What the manager gets from it

- The spools and filaments of the farm, read straight from Spoolman.
- The spool loaded on each printer, which the printer reports through Moonraker's Spoolman support.
- How much is left on a spool, so the manager can warn before a print runs out of filament. Spoolman
  tends to count a little more than was used, so the manager treats what it says as an estimate.
- **Spool replaced**: when you load a new spool of the same filament, the manager picks a full spool of
  that filament from Spoolman and never offers one it has already given to another printer.
- If you want it, Spoolman's list stays clean: the manager can archive a spool at 0 g when it leaves a
  printer.
- Which spool sat on which printer and when, under **Spools** on the printer's **History** tab. Spoolman
  does not keep this, so the manager does. It also reads it from each printer's own job history, back to
  before the manager was installed; such an older row gives only the first and the last print with the
  spool.
- A truer filament density, on the **Filaments** page under **Density**. Spoolman turns the length a
  printer uses into grams with one density per filament, so a density that is only nominal makes every
  spool weigh wrong. A used-up spool shows the real one, and **Correct** writes it to Spoolman once two
  spools show it and it is 2 % or more off. Printers also differ: a spool that stood on one printer only
  gives the density on that printer, with its extruder and flow in it. The page lists it under the
  filament, such as `Whiskers: 1.271, 3 spools`, and the manager uses it by itself when it says when a
  spool on that printer runs out. Nothing of it is written to Spoolman.

## 1. Point the printers at Spoolman

Each printer's Moonraker needs Spoolman in its `[spoolman]` section, so the printer reports which spool
it has loaded. Use the same Spoolman for every printer. Moonraker's documentation describes the section.

## 2. Add Spoolman to the farm

You need the `settings.manage` permission; admins have it.

1. Open **Farm settings**, then **External services**, then **Spoolman**.
2. Fill in **Name**, and **Address** with Spoolman's http or https address, such as
   `http://192.168.1.30:7912`. Fill in **Login** and **Password** only if Spoolman sits behind a login.
3. Press **Add Spoolman**. The Spoolman card then says when the manager last read it and how many
   filaments and spools it found. **Test connection** asks Spoolman again and shows its version.

The same tab lists **Printers and this Spoolman**. A printer marked **Same** reports this Spoolman, and its
spools are known by filament. **Uses another Spoolman** means its Moonraker points elsewhere: fix the
printer's `[spoolman]` section and restart Moonraker. The manager checks the printer again when it
reconnects, and the mark and its warning go. **No Spoolman** means the printer reports none and uses a
filament entered by hand.

Under **Empty spools**, tick **Archive an empty spool when it is replaced** if the manager should archive
spools at 0 g in Spoolman when they leave a printer.

### How a spool is shown

Every page and the chat bot show a spool the same way: its colour, a first line, and a second line with
the details and how much is left. The start dialog, the printer's **Filament** panel, the farm tiles,
the tables and the spool list all use it. Under **How to show a spool**, on the same tab, you choose what
it says:

- **First line**: **Filament name** is the name Spoolman has for the filament, such as
  `Whiskers Red PETG`; the material is added when the name lacks it. **Farm colour name** is the
  material with the colour name the farm gave the filament, such as `PETG, red`. A filament with no
  colour name yet shows its filament name.
- **Second line**: tick **Maker**, **Spool number in Spoolman** and **Spool comment from Spoolman** for
  the fields you want. How much is left is always shown.

The example under the choices shows a spool that is on a printer now, as it will look once you save. A
tile on the **Farm** page shows the first line only. A filament entered by hand always reads as its
material and colour, such as `PETG, orange`, with **Entered by hand** on the second line.

![How to show a spool: the first line, the three fields of the second line and an example spool](../../screenshots/en/spoolman-spool-display.png)

## 3. Give filaments colour names

Orders ask for colours by a word the whole farm uses, such as "black" or "pink". A named colour counts
every filament linked to it, whatever brand it is.

1. Open **Catalog**, then **Filaments**.
2. On the **Named colours** tab, the filaments Spoolman has that no colour claims yet are under
   **Filaments without a colour name**. Press **Name it** next to one and pick its **Named colour**. For
   a colour the farm does not have yet, press **Add a colour** first.
3. To add a filament to a colour from the colour's side, press **Link a filament** under it.

![The Filaments page with the named colours and two Spoolman filaments without a colour name](../../screenshots/en/filaments-colour-names.png)

A filament belongs to one colour. Linking filaments needs `filaments.map`; operators and admins have it.

### Let the farm suggest colours

With many filaments, press **Suggest colours** next to **Filaments without a colour name**. The farm looks at
each filament without a colour name and suggests one:

- **word**: the name of a colour, or one of its other names, appears in the filament's name as a whole
  word, such as "Black" in `Whiskers Black PLA`;
- **hex**: the filament's hex value is close to the colour's, or to a filament already linked to it;
- **AI**: the model you [connected](ai-connections.md) picked the colour. Only the AI suggests a colour
  the farm does not have yet; such a row says **New:** and lets you change the name. A new name changes
  that row only. Rows that keep one name become one colour; a row you rename gets a colour of its own.
  When the AI gives one name to filaments whose colours differ, they show as two new colours of that
  name: rename one of them, or the farm refuses the second.

![Suggested colours: two filaments, each with its colour and the signals behind it](../../screenshots/en/colour-suggestions.png)

Each row names the signals behind it. A row is ticked when two signals agree, and when you change its
colour yourself. Press **Apply selected** to link the ticked rows; the rest stay in the table. Adding a
new colour also needs `catalog.manage`; admins have it.

The filaments the farm found nothing for are listed last, under **No suggestion for N filaments**. Pick a
colour there, or leave them for the table.

With an AI connection, the rows from words and hex values show at once and the dialog says
**AI is checking…** with the seconds. The AI's rows join them when it answers, and a row you changed
keeps your choice. When the AI gives no answer within a minute, or refuses, the dialog says why; **Try
again** asks it once more.

A filament of several colours may only join a colour whose filaments have the same colours in the same
order. A new colour the AI suggests for one gets no hex: the colours come from its filaments. Its name
must name each of the colours, such as `Black-blue-purple`; a name that leaves one out, or one word such
as `Rainbow`, is dropped, and the filament goes under **No suggestion**.

Suggestions get better when colours have **Other names**: press a colour's edit button and add the
words that mean exactly that colour, such as the same word in another language. A neighbouring shade,
such as graphite next to black, is a colour of its own.

## Next

[Connect an AI](ai-connections.md) for better colour suggestions, or skip it and
[set up the Telegram bot](telegram-bot.md).
