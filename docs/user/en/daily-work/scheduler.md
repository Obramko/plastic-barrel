---
title: Let the farm start prints
description: The auto starts switch, how the simple player picks a plate, a queue's scheduler, what each printer takes next, the decision log and the time bars.
---

# Let the farm start prints

With auto starts on, the farm starts prints by itself: when a printer in **Auto** is cleared, the
scheduler of its first open queue picks a plate and the farm starts it. At the end of this page you can
switch it on, read why a printer took a plate, and see on the time bars what the farm will print over
the next days. The queues themselves are on
[Lay out the queues](queues.md).

## Switch it on

The **Farm** page has the **Auto starts** switch at the top: **Off** and **On**. Switching needs
`scheduler.mode`; operators, dispatchers and admins have it.

- **Off**: nothing starts by itself, and nothing suggests. People start every print; the print dialog
  shows the queues without a pick, the tiles show no **Next**, and the time bars hold no forecast.
- **On**: printers in **Auto** take plates from their queues by themselves, as they are cleared. Each
  queue's scheduler picks the plate; at first that is the simple player for every queue.

Pressing **On** asks first, and **Turn on** confirms it. **Turn auto starts on?** lists what starts at
once, such as "Ginger: Wand handles x4 from Day", and the printers in **Manual**, where nothing starts by
itself. **Off** takes effect at once. Under the switch is who switched it and when. The group chats hear
about every switch.

![Turn auto starts on? with These start right away: Ginger: Wand handles x4 from Day, and the Turn on button](../../screenshots/en/scheduler-switch.png)

Someone who may not switch, and a kiosk, see a line **Auto starts: on** while they are on.

No scheduler touches a printer in **Manual** or **Out of service**, or starts a one-off file.

## How the player picks a plate

When a printer in **Auto** is free and cleared:

1. It looks at the printer's queues in their order (see [A printer's own queues](queues.md#a-printers-own-queues))
   and takes the first queue with a plate that passes its conditions.
2. In that queue it takes the highest group with a row that still needs parts and a plate that fits the
   printer. A plate fits when it is for the printer's profile, has the tags the plate asks for, and the
   loaded spool meets the row's colour rule and is of the material the plate was sliced for. With grey
   PLA loaded, a PETG plate is passed over even in a row that takes any colour. A plate that prints with
   several tools is checked tool by tool, each against its own filament. The player never plans a spool
   change.
3. Among the plates of that group it prefers the one that ends in a visit already planned, so one trip
   clears several printers. When several plates end in planned visits, it takes the one the printer
   waits least for: a plate that ends before the visit waits for it, and one that ends after the
   visit's time, while the visit can still take it, is cleared at once. Without such a visit, it takes
   the plate that ends nearest to one. A plate that ends while someone is here, with no visit planned
   after it, counts as near as the nearest. On a tie between rows of one order, the part the order has
   the fewest kits of comes first. After that the order of the rows in the group decides, then the order
   of the variants in the row.
4. While people are here, a row's variants that end before they leave give way to the longest of
   them. A row with wand handles x6 and x10, both cleared today, gives the printer x10; x6 drops out, and
   so does any variant of the row that would end after people leave. A variant that ends in a visit
   already planned still comes first. Rows do not give way to each other: a short row of feather clips
   keeps its place next to a long row. The decision then says so, such as "ends at 12:00, the longest
   while people are here", and the decision log lists the dropped variants as "shorter" or "ends
   without people".

For example, Mittens is cleared at 14:00 and Day holds one group with wand handles (two hours) and
feather clips (one hour). Luna finishes at 16:10, so a visit is planned then. Mittens takes the wand
handles, which end at 16:00 and are cleared in the same visit as Luna.

Another example: Whiskers and Mittens are free at 08:41 and people stay until 20:00. Day holds one row of
laser mice in three sizes: one, two or three mice on a plate. Both take three mice, which end at 15:00
and 15:41 and are cleared in one visit (the visit tolerance is 45 minutes), instead of one mouse each and a restart before noon. If people
left at 15:30, both would take two mice, the largest plates that still end before they leave.

Two printers do not both print the last handles a row needs. When one plate covers what is left, the
other printer looks further.

A printer that finds nothing stays idle and says why, such as "Nothing in its queues fits its white PLA".

A printer whose heaters someone left on takes nothing either, and says "Its heaters are on with no print
behind them". Press **Turn the heaters off** on its page, and it chooses a plate at once. The heat a
printer's own screen leaves after **Cleared** does not count (see [Clear a
plate](clear-plates.md)).

### The part an order lacks comes first

A group can hold several rows of one order, such as the handles and the clips of a cat wand. Before it
looks at when the plates end, the player leaves out those that make nothing the order still lacks for
its nearest date, as long as another plate the printer could take does. Rows of other orders keep their
place, and so does the order of the groups.

For example, an order for 1000 cat wands has 100 due on Monday and the rest at the end of January. 200
handles are made and no clips. Both rows stand in one group of Day. A free printer takes clips, even when
a plate of handles would end closer to a visit. A printer that fits only the handles prints handles. Once
the clips on the beds cover Monday, the next printer looks at January, for which the order lacks both,
and chooses by when the plates end.

The decision says so, such as "makes what the order lacks for December 28", and the decision log lists the
handles as "not needed for the nearest date".

**What to take from a group first** turns this off where idle printers matter more. It has two values:

- **The missing part first**, the rule above. It applies on every farm, including one updated from an
  older version, except in the **Night** queues.
- **Less idle time**: the player goes straight to when the plates end. The **Night** queues start with
  it.

Set it for the farm in the scheduler settings under **Mode**, for a location in its dialog, or for one
queue (see [What a queue takes from a group first](queues.md#what-a-queue-takes-from-a-group-first)). The
queue's own value wins over the location's, and that one over the farm's. An outside scheduler does not
read it.

### Printers cleared in one visit choose together

When you clear several printers one after another, a printer that could take more than one plate does
not choose at once. While another printer here still has a finished plate on it, it waits until you
have cleared that one too, and then they choose together, so identical printers take the same
plate. Its tile says so meanwhile, such as "Chooses its plate together with Murka and Barsik, by
12:07". It waits at most **Wait for the rest of the visit (minutes)**, 10 minutes unless you change it
in the scheduler settings. A location can have its own value: edit the location and fill in the same
field; left empty, it follows the farm. 0 lets each printer
choose the moment it is cleared.

A printer does not wait when waiting would change nothing:

- One plate is all it could take now, for example because the queue holds a single file for its model.
- No other printer here is about to choose. Nobody waits for a printer in **Manual** or **Out of service**,
  or for one that needs a check, is offline, has no filament or has nothing to print.

If you put a printer in **Manual** or **Out of service** while others wait for it, they stop waiting for it
at once.

The wait is not lost time. A waiting printer heats its bed to the lowest temperature among the plates
it could take, and homes if **Home while the bed heats** is on, so the print it gets starts sooner. If
the farm's power limit has no room, it waits cold. If it ends up with nothing to print, its bed turns
off again.

A printer that prepared a print at its own screen is hot already. The wait takes that heat over: the bed
goes to the temperature above, and the nozzle goes off, so that filament does not ooze from it for
minutes. The print heats the nozzle again when it starts. If the power limit has no room, the printer
keeps its own heat as it is.

For example, the queue holds wand handles and feather clips, and you clear Whiskers at 11:57, Murka at
11:58 and Barsik a few seconds later. Whiskers and Murka wait; once Barsik is cleared, all three take the
same wand handles, even if another printer started a long plate in between. With only wand handles in the
queue, each of the three starts them as soon as you clear it.

The player also runs once a minute, because time alone moves plates in and out of the conditions, and
whenever the queues, the presence or a print block change.

### Starts that wait for a person

A few starts need someone at the printer first: after a print block that asks for a person, a plate with
a filament change at a pause, and a plate whose filament profile has no filaments linked or is not
linked to the loaded one. The player picks the plate and waits: the printer's **Next print** panel says **Waits for a start confirmation**,
and the **Farm** page lists it under **Confirm start**.

A plate with a question about its filament waits alone: the player passes it over while the printer has
other plates, and picks it only when nothing else is left. See
[Confirm a start](confirm-starts.md#what-the-printer-does-meanwhile).

## What a printer takes next

While auto starts are on, the tile of a printer in **Auto** on the **Farm** page says what it takes next and
from which queue, such as **Next: Feather clips · Day**. A printer that would start nothing says why in a
few words, such as **Nothing for its white PLA**.

![The Farm page with Auto starts on, Ginger under Confirm start, and the tiles of Ginger, Luna and Tom saying Next: Wand handles x4 · Day](../../screenshots/en/farm-next.png)

While auto starts are on, each printer's name ends with a small mark of who starts its next print.
Hover over it, or read it aloud with a screen reader, to see why.

- Green: the farm starts it by itself. Its queues give it a plate now, or will once a queue's
  conditions allow, such as Night after 22:00.
- Orange: a person must. The printer is in **Manual**, its next start waits for a confirmation, or its
  queues give it nothing, such as "Nothing in its queues fits its white PLA".

While auto starts are off there is no mark, since a person starts every print. A printer out of service
has none either.

The printer's page says the same in words under its mode, such as **Auto: the farm starts the next
print here by itself**, and while auto starts are off, **Auto starts are off: a person starts the prints
here**.

The printer's page shows the **Next print** panel on the **Overview** tab:

- **Why this plate** and the time: why the plate on the bed is there, from the decision log, with a link
  to **All decisions of this printer**;
- what the printer takes next and why, with the queues passed over.

![Ginger's page with the Next print panel: Waits for a start confirmation, Wand handles x4 from Day, the Manual queues passed over and Details](../../screenshots/en/printer-next-print.png)

A free printer is decided as if it were ready now. A printer that prints, or waits to be cleared, is free
only when a visit clears it. Its next plate is the first start the forecast plans for it after that
visit, and the panel says when it prints and when the printer is cleared. A printer that needs a check,
or whose print is paused, takes nothing before the visit that checks it, changes its spool or looks at
it; a paused print then prints to its end and waits to be cleared first. A printer that measures its bed
is free when the measurement ends.

## A queue's scheduler

The simple player picks the plates of every queue until someone sets up a scheduler that runs outside
the farm, a program a developer writes against the farm's API. Once one has registered, each queue on
the **Queues** page says who picks its plates, such as **Picked by Simple player**, and its menu has
**Scheduler**, Manual's too. Changing it needs `queues.manage`, or `prints.start` for a printer's own
queues.

The farm still walks a printer's queues in their order. The first queue with a plate the printer may
start now goes to that queue's scheduler, which picks the row and the plate. An outside scheduler's
picks pass the same checks as the player's, the queue's conditions included; a pick that fails is
dropped and the decision log says why. When it picks nothing, the printer goes on to its next queue.

A printer waits for its outside scheduler as long as it takes. When one does not answer, the **Farm**
page says so above the tiles, such as "Longest plate first has not answered for Whiskers since 21:00".
Give the queue back to the simple player under **Scheduler** if it does not come back.

## The decision log

**Decision log** is under **Scheduler** in the menu. It lists every start of the schedulers, the starts
that wait for a person, the starts that were dropped, and the changes in why a printer stood idle, newest
first, by day. An outside scheduler's entry carries its own sentence and its name. It keeps 30 days. Filter by printer at the top. **Why** folds out the queues passed over
and the plates that lost, with the reason for each. A queue its conditions held back has **Conditions**
beside it, which opens its conditions with a tick or a cross on each (see
[Conditions](queues.md#and-or-and-not)). An entry written before conditions became a tree says only
that no plate passed them.

![The decision log on a phone: at 09:30 Ginger took Wand handles x4 from Day and waits for a person, with the reason under it and Why folded](../../screenshots/en/decision-log.png)

## The time bars

The **Print schedule** page shows what the farm printed and what it will print as time bars. It sits under **Calendar** in the menu,
and under **More** on a phone. **Day**, **Week** and **Month** at the top set the scale, and the device
keeps the choice. Each printer has a band with its plates, from the first print at the location to the
end of the forecast. The page opens at now; the past loads as you go back to it.

![The time bars for a day: the legend, Today, the visit tolerance, and a band for each of Ginger, Luna, Smudge and Tom with wand handles and feather clips from Day and laser mice from Night](../../screenshots/en/print-schedule.png)

- A plate of the forecast has a dashed edge. A plate that prints now fills with colour as it goes.
- A pause shows as a lilac stretch inside its plate: a print that paused for a filament runout and went
  on is still one plate from its first start. Hover over the pause, or tap the plate, for its time and
  why the print paused, when the printer said: the filament ran out or got stuck, or a planned change.
- Two round arrows on a plate mark
  [a file that prints its plate several times](queues.md#a-file-that-prints-its-plate-several-times). Its passes
  are one plate, with a line where each ends, and its name says how many there are or which one prints now.
  How many passes will come is a forecast too, and changes with the queues.
- A coloured stripe on the left of a plate names its queue, in the queue's colour.
- A dotted line after a plate is the time it waits, or waited, to be cleared.
- Short brass marks above the bands are the planned visits; the lighter background is the time someone
  is at the farm.
- A printer in **Manual** keeps its band, marked **by hand**. A print block is hatched.
- Black and yellow stripes, like the tape around a repair zone, mark a bed measurement the player will
  run, with a chart mark where there is room: in front of a plate once one falls due, or on a printer
  with nothing to print. The plate after it starts when it
  ends. Hover over it, or tap it, for its time and whether it is forced. The legend shows it only when
  the forecast holds one.
- A print whose printer gives no end time says **end unknown**, with a dotted line to the end of the
  strip. The bars put no other plate on that printer until the end is known.
- A printer that needs a check or has a paused print gets no plate before the visit that sees to it, as
  the player does.
- A plate with a dotted edge is in list order: its queue's outside scheduler gave no forecast for that
  moment, so the bars show the first fitting plate of the queue. An outside scheduler is asked about the
  first two days ahead; after that its queues are always in list order.

While auto starts are off the bars show what was printed and no forecast.

![The time bars with Belt handles on every printer: on Ginger pass 3 of 5 prints now, and Luna, Smudge and Tom are to print it in three or four passes, with a line between the passes](../../screenshots/en/print-schedule-repeats.png)

**←**, **Today** and **→** move along the strip; **Today** puts now a quarter of the way across. Zoom
with the buttons under the bars, with Ctrl and the mouse wheel on a computer, or with a pinch on a phone.
The legend names the marks on the part you see, so it changes as you move.

### What happened before now

Go back with **←** to see how the plates ended and why a printer stood still:

![A week of the time bars: grey plates, a red one of Tom that failed with a hatched wait for a check after it, a light one of Luna that was cancelled, a spool change on Ginger, and Smudge offline for a day and a half; the failed plate is open and lists what happened to it](../../screenshots/en/print-schedule-past.png)

- A grey plate finished, a light one was cancelled and a red one failed.
- A red dot on the corner of a plate means that some of its parts were rejects at clearing.
- A light pin across a plate is a spool change. Hover over it for the time and both spools.
- Orange stripes are the time a printer waited for a check, and grey stripes the time it was offline. The
  farm keeps both only since the version that put them on the bars, so older weeks show none.
- A small round arrow under the plates is a restart of Klipper.

Click a plate, or tap it on a phone, for everything about its print: how and why it ended, how long it
printed against how long it was sliced for, its pauses and spool changes, the wait for a check after it,
and who cleared it with how many good parts. **Open the print** goes to that print on the **History** tab
of the printer.

The bars only show the forecast; the list is what the player follows. To change the order from the bars:

- On a computer, drag a plate onto another plate of the same queue. Its row goes in front of the other
  plate's row, as a group of its own. Plates of other queues dim while you drag.
- Click a plate, or tap it on a phone, for its printer, when it prints and is cleared, and its row. **Raise
  priority** and **Lower priority** move the row one place in the queue; **Open the row** opens it.

**Undo** stays in the line above the bars until your next action.

### Try another visit tolerance

The visit tolerance is how far apart two prints may end and still be cleared in one visit. Above the bars,
change **Visit tolerance (minutes)** to see the visits and plates with another value. Nothing changes for
the farm until you press **Save … min for the farm**; that needs `settings.manage`.

## Next

[Confirm a start](confirm-starts.md).
