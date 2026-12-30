---
title: Spools and runouts
description: How to tell the manager which spool is on a printer, what to do when a spool runs out during a print, and how to answer "Spool replaced?".
---

# Spools and runouts

The manager plans with the filament on each printer: it warns before a spool runs out and does not start
a plate the spool cannot finish. For that it has to know what is loaded. At the end of this page you can
tell it about a new spool and handle a spool that ran out in the middle of a print.

Everything on this page needs the `printers.operate` permission; operators and admins have it.

## The Filament panel

Each printer's page has a **Filament** panel, under the cameras. It shows the spool the way the farm
chose to show one (see [How a spool is shown](../getting-started/spoolman.md#how-a-spool-is-shown)),
such as `Cat PLA Black`, then `Whisker Works · №11`, and how much is **Left on the spool**. A filament
entered by hand says **Entered by hand** in place of the maker and the number. When a spool is nearly empty, the panel says **Nearly empty:
have a new spool ready.** The panel may also say **Change the spool now.** or **Leave the spool on.**,
with the time it runs out. Once that time has passed and the print still runs, the spool can run out
any moment, so the panel says **Change the spool now.** A print that has already paused for a new
spool gets neither: the pause asks for the change.

A printer the manager knows nothing about shows that it **has no known filament**. Tell it first:

- With Spoolman: press **Choose a spool** and pick the spool that is on the printer now.
- Without Spoolman: press **Enter the filament** and fill in the **Material**, the **Colour** and how
  much is **Left on the spool**. Tick **I do not know how much is left** if you cannot weigh it.

### Corrected grams

Printers differ a little: one takes 3 % more plastic than another for the same length, and Spoolman counts
them all the same. Once two spools of a filament were used up on one printer alone, the farm knows how much
that printer really takes and corrects the grams left on the spool you see.

A scales icon after the number says it is corrected. Hover over it to see for which printer and what
Spoolman has. Press it, or tap it on a phone, to see Spoolman's number in its place; press again to go
back. It changes only the number you pressed, and only until you leave the page. Warnings and plans always
use the corrected one.

For example, Spoolman shows 640 g left on the black spool on Luna. Luna takes 3.6 % more than Spoolman
counts, so 627 g are really left, and that is what the panel shows.

![The Filament panel on Luna: 627 g of 1000 g with the scales icon, and its explanation](../../screenshots/en/spool-corrected.png)

If you weigh a spool and type its weight into Spoolman, the farm takes it as true and counts on from there.
Do it while the printer is not printing: during a print the farm cannot tell a weight you lowered from
filament the print used.

## Change the filament or the spool

Swap a spool this way when it runs low, or to load another colour or material. The farm leads you through
it: the printer unloads, the screen says when to pull the old filament out and when to put the new one in,
and at the end the farm knows which spool is on. It works on an idle printer and during a pause, on the
printer's page and on a kiosk.

1. Press **Filament** (the spool icon under the printer's name), then **Change filament…**.
   On a printer with several tools, pick the **Tool** first.
2. Look at **Put in**: the farm suggests a spool and says why, for example that the next plate needs it.
   Press **Another spool** to take a different one. Check the **Nozzle temperature, °C** and press
   **Start**. If you do not know the spool yet, press **Decide later**: the farm then asks at the end.
3. Wait while the printer heats the nozzle and unloads.
4. **Pull the old filament out**, then press **It is out**. A filament sensor that saw the filament moves
   on by itself. If the filament is stuck, press **Unload again** rather than pull hard.
5. **Put the new filament in** until it stops, then press **It is in, load it**. Nothing feeds before you
   press.
6. **Does it run clean?** Look at the nozzle and answer:
   - **Yes, clean** when only the new filament comes out.
   - **Feed more** when the old colour still shows: the printer pushes out 50 mm more. Press it as often
     as you need.
   - **It did not load, try again** when nothing came out. Free the filament, cut its tip at an angle and
     put it in again. **Unload first** helps when the gears hold it.
7. Read which spool the farm wrote down. Press **Another spool was put in** if it was a different one,
   then end the change: **Done, back to auto** or **Leave in manual** on a printer the change took from
   auto, **Resume the print** or **Not yet** during a pause.

![The dialog Filament change on Ginger: Cat PLA Black on the printer now, Cat PLA Pink to put in, the nozzle temperature and Start](../../screenshots/en/filament-change-start.png)

The steps that wait for you say **Your move** in yellow. While the printer works, the dialog says so and
asks for nothing.

On a printer with a filament sensor, **Filament sensor** in the dialog shows live what it sees: **Filament
present** or **No filament**. Watch it to know that the old filament has left the sensor and that the new
one has reached it. A sensor that only sees filament move is not shown, since it says nothing while nothing
prints.

![The step Your move: Pull the old filament out, with Filament sensor: Filament present, It is out, Unload again and Stop the change](../../screenshots/en/filament-change-pull.png)

![The step Your move: Does it run clean? with Yes, clean, Feed more and It did not load, try again](../../screenshots/en/filament-change-check.png)

### When a change waits or cannot start

You can close the dialog at any step. The change waits, and the printer's page shows whose move it is, with
**Continue**; another person can carry on from their own phone. No print starts on the printer until the
change ends. When nobody acts for 15 minutes, the nozzle goes off, and the printer heats it again for the
next step that needs it. **Stop the change** ends it early. If the old filament is already out by then, the
farm marks the printer as empty.

If **Change filament…** is grey, the text under it
says why. A printer with nothing set to run for loading and unloading cannot be led through a change:
an admin sets both under **Maintenance** in the printer's settings, or you change the filament at the
printer itself and press **Spool replaced** or **Change filament** in the **Filament** panel. Until
you do, the farm plans with the old spool.

**Load filament…** and **Unload filament…** in the same menu do one part each, as do the buttons on the
**Control** tab under [Maintenance](printer-control.md#maintenance). After them the rest is yours: say in
the **Filament** panel which spool went in, press **Switch heaters off** on the **Control** tab, and return
the printer to **Auto** if it was there. Changing, loading and unloading need the `printers.maintain`
permission, which operators, kiosks and admins have.

## You put on a new spool of the same filament

Press **Spool replaced**.

- With Spoolman, a list opens with the unused spools of the same filament first. Pick the one you put
  on and press **Use this spool**.
- Without Spoolman, the manager counts the filament as a full spool at once.

You can also say it at the printer: start the file **Spool replaced** on its screen. With Spoolman the
manager then takes the oldest unused spool of the same filament by itself. Sometimes it cannot: Spoolman
has no unused spool of that filament, Spoolman does not answer, or nobody has said yet what was on the
printer. The people on shift then get **“Spool replaced” was not recorded** with the reason. Open the
printer and pick the spool, or enter the filament; the notification closes by itself. A printer with
filament the manager does not track sends none.

## You load another filament

Press **Change filament** and pick the spool that is on the printer now, or enter the new filament by
hand. A spool that sits on another printer can be taken from it, unless that printer prints from it.
The printer it was taken from is then empty: see below. The search finds a spool by its name, its colour
name and its effect, such as "matte".

The list opens with what the manager last read from Spoolman and reads Spoolman again at once, so a
spool you added there a moment ago shows up. While it reads, the list says **Checking Spoolman for new
spools…**.

## You change the spool while a print is paused

A print can pause for a filament change the plate plans, or because you paused it. Press **Pick the
spool** on the printer's page during a planned change, or **Change filament** in the **Filament** panel.
The list is for the slot the new spool goes to, and two boxes narrow it, both ticked:

- **Compatible only** keeps the spools whose filament is linked to that slot's filament profile, the
  same link the start dialog checks. It shows when the profile has links.
- **Order colours only** keeps the spools the colour rules of the print's orders take for the parts that
  slot prints, for example only black for an order of black laser mice. It shows when an order has
  such a rule.

Untick a box to see more spools, for the rare case when the print goes on with another filament.

![The dialog Filament on Ginger during a paused print: Compatible only and Order colours only ticked, two Cat PLA Black spools linked to Cat PLA Basic](../../screenshots/en/spool-paused-print.png)

## Unlinking a spool

Sometimes a spool should stop counting: you want to use up a leftover that Spoolman no longer tracks,
or you took the spool off and put nothing on. Press **Unlink the spool** in the **Filament** panel. It
works with Spoolman, at any time, even during a print. Spoolman counts what the printer used up to that
moment against the spool and nothing after it.

The dialog asks what is on the printer now:

- **Printer is empty**: nothing is loaded. Nothing starts on the printer, by hand, by **Repeat** or by
  the farm, until you choose a spool or say what is loaded. The panel says **Empty since 10 Dec,
  14:20**. A printer in auto stands under **Needs you**, in **Load filament**; one in manual does not,
  since you made it empty on purpose. A switched-on filament sensor that reads filament again also ends
  it.
- **Spool not tracked**: a leftover the farm does not count. Add the filament profiles from the slicer
  that the filament fits: pick the material first, then the profile. Under each profile tick the
  colours it may be; no ticks means any colour. A plate starts by itself when a line of the list suits
  its colours and names its filament profile, or one that shares a linked filament with it. When a line
  has only the material right, the start [waits for a person](confirm-starts.md#a-filament-the-profile-is-not-linked-to).
  A plate of another material is passed over. The dialog remembers the list for next time.

![The dialog Unlink the spool from Luna: Printer is empty, Spool not tracked chosen, Cat PLA Basic with black ticked and pink not, Add a profile, Cancel and Unlink the spool](../../screenshots/en/spool-unlink.png)

While the spool is not tracked, the panel says **Tracking off since …** and shows the list. Nothing
counts grams, so the panel gives no warnings that the spool runs out, and the farm does not wait for a
spool change before a long plate. **Repeat** works when the plate's filament profile is on the list.
Press **Change the list** to edit it.

![The Filament panel on Luna: Tracking off since, Cat PLA Basic black, Cat PETG any colour, Nothing counts grams, Choose a spool and Change the list](../../screenshots/en/spool-untracked.png)

Tracking comes back as soon as a spool is chosen: **Choose a spool** in the panel, **Other spool** in
the start dialog, or a spool set on the printer in Fluidd or Mainsail.

A printer whose spool was cleared outside the manager has no spool chosen. Its panel offers **Empty or
not tracked…** beside **Choose a spool**, which opens the same dialog.

### A printer with several tools

An IDEX printer, or another one whose `T0` and `T1` macros keep a spool each, has a part per tool in the
**Filament** panel. Every button there is about that tool alone, so T1 can hold a leftover without
tracking while T0 keeps its spool, grams and warnings. This needs Spoolman; without it the panel shows
one filament for the whole printer.

![The Filament panel on Luna: T0 with Cat PLA Black, 640 g of 1000 g, and its buttons; T1 with Tracking off since, Cat PETG any colour, Choose a spool and Change the list](../../screenshots/en/spool-per-tool.png)

- **Unlink the spool** also clears the spool in the tool's macro on the printer, so Fluidd and Mainsail
  show the tool without one. In the dialog, **T1 is empty** takes the place of **Printer is empty**.
- An empty tool stops only the plates that print with it.
- The start dialog shows each tool the plate prints with: its spool, **Not tracked** with the list, or
  **Empty**. A spool you pick there goes on that tool when the print starts, also in place of another one.
  For example, T1 has orange and you pick green for it: the tool's macro then names green, and the grams
  come off green. If the printer does not take the spool, nothing starts and the dialog says why.
- A plate that prints with several tools starts by itself, and repeats, when every tool it uses suits
  it: the spool's colour, or for an untracked tool the plate's profile on its list. The print records
  the spool of each tool. The farm does the same for a print of a plate it knows that you start at the
  printer.
- When a tool stops the plates of the queues, the farm names it: "Nothing in its queues fits its T1
  orange PLA." or "T1 is empty: choose a spool or say what is loaded." A printer that starts nothing
  because of an empty tool stands under **Needs you**, in **Load filament**. While its other tool has
  plates to print, nobody is asked to fill the empty one.
- The warning that the spool runs out is about the tool that runs out first, and names it.
- A tool that was unlinked goes back to tracking when you choose a spool for it here or in Fluidd or
  Mainsail. A filament sensor ends **Empty** on a tool only when the printer's settings say that it
  watches that tool (see [Add your printers](../getting-started/printers.md#2-give-it-a-profile)).
- Fluidd and Mainsail can also set the printer's active spool without naming a tool, for example when you
  start a print there. The farm puts that spool on the tool that is active, unless it is already on another
  one. The tool's macro on the printer keeps the old spool, so after a tool change Moonraker may count
  against the old one again. Choose the spool here to change the macro too.
- The printer's macros may switch the active spool at every tool change. The print does not count that as a
  new spool. When you change the spool of T1 while T0 prints, the print records it once T1 takes over. For a
  file the farm does not know, it records only the changes on the tool that was active when the print began.

Moonraker counts filament against one active spool per printer. If the printer's macros do not switch it
at a tool change, what the untracked tool uses may be counted against the other tool's spool.

If the dialog says **The printer’s macro still names the old spool**, the printer put the spool back by
itself. Clear it there, for example in Fluidd, and unlink again.

## See whether a printer has filament

A printer with a filament sensor shows a small spool beside its name: on the **Farm** page, at the top of
its own page and on the [kiosk](kiosk.md). **Printer condition** has it in the **Filament sensor** column.

| The mark | What it says |
|---|---|
| A full green spool | **Filament present** |
| An empty grey spool | **No filament**. Nothing prints, so it can wait |
| An empty orange spool with an exclamation mark | **No filament, load some to print**: a print stopped on it, or a printer in **Auto** cannot start without it |
| A crossed-out grey spool | **Filament sensor off in Klipper**, so the farm does not know |
| A dashed spool with a question mark | **Filament unknown, the printer does not answer** |

A sensor that watches the filament move says **Filament not moving** instead: in orange during a print, in
grey while nothing prints.

Hover over the mark to read it in words. At the top of the printer's page or on the kiosk, tap it: it also
names the sensor. A printer without a sensor has no mark.

A printer with several heads has a spool for each, with **T0** or **T1** before it. Where there is no room
for all of them, the farm shows the one that needs you most.

## A spool runs out during a print

The printer's filament sensor pauses the print. The printer shows **Paused, no filament**, and the
**Farm** page lists it under **Needs you**, in the **Load filament** group. The bot says the print
paused, out of filament. When the farm sees it coming, the bot
[tells you ahead](chat-bot.md#a-spool-that-will-run-out), so you can change the spool before the print stops.

1. Go to the printer and load a new spool.
2. Resume the print on the printer itself, or press **Resume the print** on its page. The manager never
   resumes a runout pause by itself.
3. Press **Spool replaced** on the printer's page or under the bot's message.

## Printing on after a runout

On some printers the filament sensor sits far from the head, and a long tube runs from it to the
extruder. Whiskers has 600 mm of tube: when the sensor sees the end of the spool, those 600 mm are still
good filament. The manager can let such a printer print on for a set length and pause only then.

1. Set **Print on after the filament runs out (mm)** in **Own settings** of the printer, or of its
   model or profile. Use the length from the sensor to the nozzle less a margin: 550 for Whiskers.
   0 pauses at once, as before.
2. Once the printer has a length, the manager writes a file, `plastic-barrel.cfg`, into the
   printer's config folder; a printer with 0 gets no file. Add this line once, at the very end of
   `printer.cfg`, before the `SAVE_CONFIG` block:

   ```
   [include plastic-barrel.cfg]
   ```

3. Restart Klipper: **Restart after the print** in the menu at the top of the printer's page. The
   **Klipper config from the farm** panel says when the printer still needs the line or a restart.

Klipper counts the length itself, so the printer pauses in time even when the manager loses the
connection. While it prints on, the tile and the printer's page say **spool out, pause in 312 mm**;
the pause that follows is a runout pause as above. If the print ends before the length is used, the
printer goes to **Load filament** and starts nothing until it has a new spool: its sensor sees
filament again, or someone presses **Spool replaced**. The manager never restarts a printer for this
by itself.

## "Spool replaced?"

If the print goes on after a runout and nobody told the manager about the spool, it asks: **The print
went on after a runout. Spool replaced?** The question shows in the **Filament** panel, under **Needs
you** on the **Farm** page and in the bot.

![The Filament panel on Luna: PLA, 640 g of 1000 g, and the question The print went on after a runout. Spool replaced? with Yes, No and Change filament](../../screenshots/en/spool-question.png)

- **Yes**: a new spool is on. With Spoolman, the app asks which one; the bot takes the oldest unused
  spool of the same filament.
- **No**: the same spool is still on, for example because it only got stuck.
- **Change filament**: you loaded something else.

Until someone answers, Spoolman keeps counting the filament against the old spool. If the spool that
ran out was empty by the manager's count, it records the new spool by itself and does not ask.

On a printer whose spool is not tracked, the manager asks instead: **The filament ran out. Same
filament loaded?** Answer **Yes** if the new filament fits the list, **Change the list** if it does
not, or **Choose a spool** to track it again. The bot offers **Yes** only. The manager does not ask
when someone changed the list or chose a spool after the pause began. On a printer with several tools
the question names the tool, and the answer is about that tool.

## Which spools a printer had

The printer's **History** tab lists under **Spools** what stood on it, the newest first: the spool or
**Entered by hand**, the filament, from when to when (**now** while it is on), and how it went on and came
off, such as **“Spool replaced”** or **taken to another printer**. A time without tracking shows as
**Not tracked** with its list; the spool unlinked before it ends with **unlinked**. A printer with
several tools names the tool on each line. Rows from before the manager followed the printer come from
the printer's own job history; they give only the first and the last print with the spool.

## Next

[Clearing holds and print blocks](holds-and-blocks.md).
