---
title: What the manager does
description: What plastic-barrel is for, how a day on a farm goes with it, and the words the other pages use.
---

# What the manager does

plastic-barrel is a manager for a farm of 3D printers that run Klipper with Moonraker. You run it on your
own machine, and everyone on the farm opens it in a browser, on a computer or a phone.

It is built for a small farm where the people who clear the printers also do other work. They come to the
printers from time to time instead of standing next to them. The manager plans around those visits: it
tells people when to come, so they can clear several printers in one trip, and it starts the next plate
once a printer is cleared, so printers do not stand idle for hours.

## A day on the farm

Say the farm has four printers named after cats: Luna, Tom, Ginger and Smudge. All four are printing parts
of a cat wand toy.

![The Farm page: the Scheduler switch in Shadow, Smudge needs a check now, and the visit after that clears Luna and Tom at 10:22](../../screenshots/en/farm-overview.png)

1. The **Farm** page shows every printer: what it prints, how far along it is and when it finishes.
2. Luna and Tom finish within half an hour of each other. The manager puts them into one visit, and the
   **Next visit** card shows two times: when you can go, and when you should go at the latest. If you
   set up the Telegram bot, it tells you too.
3. You come, take the parts off Luna's and Tom's beds and mark both plates as cleared, on the printer's
   page, on a kiosk screen by the printers, or from the bot.
4. The manager counts the handles and clips the plates made toward their order. With the scheduler on,
   it heats Luna's bed and starts the next plate by itself.
5. Ginger's power went out for a minute while nobody was there. When the manager sees Ginger again, it
   does not know what happened to the bed, so Ginger shows **Needs a check**. Nothing starts on Ginger
   until a person looks at it and presses **Checked**.

You do not have to use the scheduler. With it off, the manager is a dashboard for the farm and you start
every print yourself.

## The words

The other pages use these words the way the screens do.

**Location.** A site with printers, such as a workshop. It has its own time zone and its own schedule of
when people are there.

**Place.** A spot inside a location where printers stand: a rack, a table, the floor by the window.

**Printer.** One machine that the manager reaches through Moonraker.

**Printer model** and **printer profile.** The model is what the maker sells, such as the "Cat Tower".
A profile is one way your farm sets that model up, usually one nozzle size: "Cat Tower 0.4". Files are
sliced for a profile.

**Mode.** What a printer is open to. In **Auto** the scheduler may start prints on it. In **Manual** it
works as usual, but the scheduler leaves it alone. **Out of service** means broken or being repaired.
While the scheduler runs, a small mark at the end of each printer's name says who starts its next
print: green for the farm (scheduler in **Auto**), grey for a person after the farm's hint (scheduler
in **Shadow**) and orange for a printer in **Manual**.

**Needs a check.** A printer the manager could not watch, or one whose print failed. Someone may have
left something on the bed, so it waits for a person to look and press **Checked**.

**Part** and **product.** A part is one printed piece, such as the wand's handle or a feather clip. A
product is a kit of parts: one cat wand toy is one handle and two feather clips.

**Plate.** One sliced file for a printer profile and the parts it makes, for example "one handle and two
clips" or "six clips". A re-sliced file of the same plate becomes its next **version**.

**Order** and **batch.** An order asks for a number of products, such as 200 cat wand toys. The manager
splits it into batches, such as boxes of 50, and fills one batch after another.

**Stock.** Good parts that no batch has used yet.

**Queue.** A list of orders in priority order. Printers serve one or more queues.

**Visit.** A trip to the printers to clear the ones that are ready. The **Next visit** card shows the next
one.

**Clearing a plate.** Taking the parts off the bed and telling the manager, so the printer can print again.

**Power source.** A circuit, an inverter or a generator that can carry only so many heating printers at
once. The manager never heats more printers on a source than it can take.

**Spool.** A roll of filament. If you run Spoolman, the manager reads your spools from it and warns before
one runs out.

**Kiosk.** A screen by the printers, such as a tablet on the wall. You connect it to the farm once, and
then anyone can clear plates and confirm checks on it without signing in.

**Scheduler.** The part of the manager that picks the next plate for each printer. It has three modes:
**Off** (it decides nothing), **Shadow** (it decides and shows what it would start, and starts
nothing) and **Auto** (it heats the bed and starts the next plate by itself). The **Scheduler** switch
on the Farm page moves it between **Auto** and **Shadow**; only the farm settings turn it off or on.

## Next

[Install the manager](install.md).
