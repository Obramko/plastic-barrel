---
title: What the manager does
description: What Plastic Barrel is for, how a day on a farm goes with it, and the words the other pages use.
---

# What the manager does

Plastic Barrel is a manager for a farm of 3D printers that run Klipper with Moonraker. You run it on your
own machine, and everyone on the farm opens it in a browser, on a computer or a phone.

It is built for a small farm where the people who clear the printers also do other work. They come to the
printers from time to time instead of standing next to them. The manager plans around those visits: it
tells people when to come, so they can clear several printers in one trip and the printers do not stand
idle for hours.

These pages come with the manager: **Help** at the bottom of its menu opens them in a new tab. On a farm
with an [AI for questions](ai-connections.md), **Help** first takes a question in plain words, and
**Open the documentation** in it leads here. Your own server serves the pages at `/docs`, in the language
you use the manager in, so they open without internet access too. The **?** beside the title of a page,
such as **Queues**, opens the page about it.

## A day on the farm

Say the farm has four printers named after cats: Luna, Tom, Ginger and Smudge. All four are printing parts
of a cat wand toy.

![The Farm page: Smudge needs a check now, and the visit after that clears Luna and Tom at 10:22](../../screenshots/en/farm-overview.png)

1. The **Farm** page shows every printer: what it prints, how far along it is and when it finishes.
2. Luna and Tom finish within half an hour of each other. The manager puts them into one visit, and the
   **Next visit** card shows two times: when you can go, and when you should go at the latest. If you
   set up the Telegram bot, it tells you too.
3. You come, take the parts off Luna's and Tom's beds and mark both plates as cleared, on the printer's
   page, on a kiosk screen by the printers, or from the bot.
4. The manager counts the handles and clips the plates made toward their row in the queue and their
   order. With the scheduler on, Luna and Tom take their next plates from the queues by themselves;
   with it off, you start Luna's next plate with **Print** on its page.
5. Ginger's power went out for a minute while nobody was there. When the manager sees Ginger again, it
   does not know what happened to the bed, so Ginger shows **Needs a check**. Nothing starts on Ginger
   until a person looks at it and presses **Checked**.

People lay out what to print in queues. With auto starts on, the simple player plays those queues: each
printer in **Auto** takes its next plate from them as it is cleared, and picks plates that end in the
same visit as the others. See [Lay out the queues](../daily-work/queues.md) and
[Let the farm start prints](../daily-work/scheduler.md).

## The words

The other pages use these words the way the screens do.

**Location.** A site with printers, such as a workshop. It has its own time zone and its own schedule of
when people are there.

**Place.** A spot inside a location where printers stand: a rack, a table, the floor by the window.

**Printer.** One machine that the manager reaches through Moonraker.

**Printer model** and **printer profile.** The model is what the maker sells, such as the "Cat Tower".
A profile is one way your farm sets that model up, usually one nozzle size: "Cat Tower 0.4". Files are
sliced for a profile.

**Mode.** What a printer is open to. **Auto** lets the scheduler start prints on it; you can still
start prints by hand. **Manual** keeps the scheduler away from it, such as while someone works on it by
hand. **Out of service** means broken or being repaired.

**Needs a check.** A printer the manager could not watch, or one whose print failed. Someone may have
left something on the bed, so it waits for a person to look and press **Checked**.

**Part** and **product.** A part is one printed piece, such as the wand's handle or a feather clip. A
product is a kit of parts: one cat wand toy is one handle and two feather clips.

**Plate.** One sliced file for a printer profile and the parts it makes, for example "one handle and two
clips" or "six clips". A re-sliced file of the same plate becomes its next **version**.

**Order.** Asks for a number of products or parts, such as 200 cat wand toys. You put it into a queue,
and its progress counts the parts its rows made.

**Queue** and **row.** A queue is a list of what to print, on a location or on a printer, such as
**Day** or **Night**. A row in it is one thing to print: one or more plates that make the same parts,
how many parts to make, and a colour rule. A queue's **conditions** say which plates may start now, such
as plates that end while someone is here.

**Visit.** A trip to the printers to clear the ones that are ready. The **Next visit** card shows the next
one.

**Clearing a plate.** Taking the parts off the bed and telling the manager, so the printer can print again.

**Power source.** A circuit, an inverter or a generator that can carry only so many heating printers at
once. The manager does not start more printers heating on a source than it can take, unless an admin
starts one over the limit.

**Spool.** A roll of filament. If you run Spoolman, the manager reads your spools from it and warns before
one runs out.

**Kiosk.** A screen by the printers, such as a tablet on the wall. You connect it to the farm once, and
then anyone can clear plates and confirm checks on it without signing in.

**Scheduler.** The part that picks what a printer in **Auto** prints from a queue. Every queue has one:
the simple player, or a scheduler that runs outside the farm. The **Auto starts** switch at the top of
the **Farm** page has two positions: **Off**, where people start every print, and **On**, where the
queues' schedulers start them.

## Next

[Install the manager](install.md).
