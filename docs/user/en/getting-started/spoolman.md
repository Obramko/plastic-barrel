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
- How much is left on a spool, so the manager can warn before a print runs out of filament. The manager
  corrects it for the printers the spool was on once it knows how much they really take, see
  [Corrected grams](../daily-work/spools.md#corrected-grams). Until then it is Spoolman's estimate, which
  tends to count a little more than was used.
- **Spool replaced**: when you load a new spool of the same filament, the manager picks a full spool of
  that filament from Spoolman and never offers one it has already given to another printer.
- If you want it, Spoolman's list stays clean and true: the manager can archive an empty spool when it
  leaves a printer, and correct the weight of one that is not empty.
- Which spool sat on which printer and when, under **Spools** on the printer's **History** tab. Spoolman
  does not keep this, so the manager does. It also reads it from each printer's own job history, back to
  before the manager was installed; such an older row gives only the first and the last print with the
  spool.
- A truer filament density, on the **Filaments** page under **Density**. Spoolman turns the length a
  printer uses into grams with one density per filament, so a density that is only nominal makes every
  spool weigh wrong. A used-up spool shows the real one, and **Correct** writes it to Spoolman once two
  spools show it and it is 2 % or more off. Printers also differ: a spool that stood on one printer only
  gives the density on that printer, with its extruder and flow in it. The page lists it under the
  filament, such as `Whiskers: 1.271, 3 spools`, and the manager uses it by itself for the grams left on
  a spool, for how much a plate needs and for when a spool runs out. The density itself is not written to
  Spoolman.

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

Under **Spools taken off a printer** you choose what the manager does in Spoolman a minute after a spool
leaves a printer. Both are off at first, and both leave a line in the printer log:

- **Archive an empty spool when it is replaced** archives a spool with nothing left on it. A spool that ran
  out during a print counts as empty even while a few grams still show on it. For example, a spool runs out
  at 14 g, you load a new one, and the old one leaves the spool lists.
- **Correct the weight in Spoolman when a spool leaves a printer** writes the grams really left to Spoolman,
  so Spoolman and the scales agree. For example, Spoolman counted 1501 g and the farm 1496 g: Spoolman now
  shows 1496 g. A difference under 1 g is not written.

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
4. The pencil on a card changes the colour or deletes it.

![The Filaments page with the named colours and two Spoolman filaments without a colour name](../../screenshots/en/filaments-colour-names.png)

A filament belongs to one colour. You can delete a colour once no order or queue row in work asks for it;
until then the farm names the order or the queue that does. Finished orders keep the name of a deleted
colour and show it as "black (deleted)". Add a colour with the same name and they name it again, but link
its filaments anew.

Linking filaments needs `filaments.map`; operators and admins have it.

### Mark matte, glow and other effects

An effect is what a filament has besides its colour. A glowing orange and a matte orange are both
"orange", but a print that must glow needs the first one. The **Effects** tab of the **Filaments** page
starts with twelve: matte, silk, transparent, glitter, glow, neon, metallic, wood, marble, chameleon,
pearl and thermochromic.

1. Under an effect, press **Link a filament** and pick its filaments. **Name it** on the
   **Named colours** tab sets a filament's **Effect** together with its colour.
2. If your farm uses another effect, press **Add an effect**. The pencil on a card changes the name and
   the other names, or deletes the effect. Deleting works as for colours: orders and queue rows in work
   keep an effect, finished ones do not.

![The Effects tab: a card for each effect with its other names and linked filaments](../../screenshots/en/filaments-effects.png)

A filament has one effect. One that nobody marked counts as ordinary, so mark the matte and glowing ones
before a [colour rule](../daily-work/orders.md#make-an-order) asks for ordinary filaments. When you
unlink a filament from an effect, the farm remembers it as **Ordinary** and does not suggest the effect
again. The farm keeps effects itself and writes nothing to Spoolman.

Linking needs `filaments.map`; adding, renaming and deleting effects needs `catalog.manage`.

### Let the farm suggest colours and effects

With many filaments, press **Suggest colours and effects** on the **Named colours** or the **Effects**
tab. The farm looks at each filament without a colour name and suggests one:

- **word**: the name of a colour, or one of its other names, appears in the filament's name as a whole
  word, such as "Black" in `Whiskers Black PLA`;
- **hex**: the filament's hex value is close to the colour's, or to a filament already linked to it;
- **AI**: the model you [connected](ai-connections.md) picked the colour. Only the AI suggests a colour
  the farm does not have yet; such a row says **New:** and lets you change the name. A new name changes
  that row only. Rows that keep one name become one colour; a row you rename gets a colour of its own.
  When the AI gives one name to filaments whose colours differ, they show as two new colours of that
  name: rename one of them, or the farm refuses the second.

![Suggested colours and effects: each filament with its colour, its effect and the signals behind them](../../screenshots/en/colour-suggestions.png)

An effect comes from a word in the filament's name, such as "Glow" in `Tabby Glow Orange`, or from the
AI. When a name has words of two effects, the farm suggests the first one. A row with no effect found has
a quiet **Effect** button that opens the list.

Each row names the signals behind it. A row is ticked when everything it would set is certain: two
signals agree on the colour, and one word names the effect with nothing against it. It is also ticked
when you change it yourself. Press **Apply selected** to apply the ticked rows; the rest stay as they
are. In the effect list, **Ordinary** says that the filament has no effect, and the farm will not ask
again; **Not marked** leaves the question open. Adding a new colour or effect also needs
`catalog.manage`; admins have it.

Filaments that already have a colour name are listed under **The colour is set, an effect is possible**
when an effect was found for them. Their colour does not change.

The filaments the farm found no colour for are listed last, under **No colour suggestion for N
filaments**. Pick a colour there, or leave them for the table.

With an AI connection, the rows from words and hex values show at once and the dialog says
**AI is checking…** with the seconds. The AI's rows join them when it answers, and a row you changed
keeps your choice. When the AI gives no answer within a minute, or refuses, the dialog says why; **Try
again** asks it once more. It asks about filaments without a colour name first. If it runs out of time on
the others, the colours stay and the dialog says how many filaments it did not check for effects.

A filament of several colours may only join a colour whose filaments have the same colours in the same
order. A new colour the AI suggests for one gets no hex: the colours come from its filaments. Its name
must name each of the colours, such as `Black-blue-purple`; a name that leaves one out, or one word such
as `Rainbow`, is dropped, and the filament goes under **No colour suggestion**.

Suggestions get better when colours and effects have **Other names**: press the edit button and add the
words that mean exactly that colour or effect, such as the same word in another language. A neighbouring shade,
such as graphite next to black, is a colour of its own.

## Next

[Connect an AI](ai-connections.md) for better suggestions, or skip it and
[set up the Telegram bot](telegram-bot.md).
