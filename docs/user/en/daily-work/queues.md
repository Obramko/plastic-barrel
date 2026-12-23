---
title: Lay out the queues
description: Queues on a location and on a printer, rows with plate variants, targets in parts and colour rules, conditions, putting an order or a plate into a queue, and files that print their plate several times.
---

# Lay out the queues

A queue is the list of what the farm should print. At the end of this page you can put work into a
queue, set what each queue is for, and see how far each row has got. The printers take their plates from
the queues: a person picks one on the printer's **Print** tab, or the scheduler starts it (see
[Let the farm start prints](scheduler.md)).

## Where the queues are

Open **Queues** under **Production**. A farm with several locations has a tab for each location.

![The Queues page: Manual with a Handle row of the order Cat wands for the shelter, not more than 10 from this queue; Day with the rows Handle and Feather clip A, Feather clip B outside orders; Night with Laser mouse and a Handle row of the same order without a cap](../../screenshots/en/queues-list.png)

A new location comes with four queues, in this order:

| Queue | What it is for | Conditions |
|---|---|---|
| **Manual** | a plate a person wants printed next | none; it always comes first |
| **Day** | plates someone clears the same day | **Ends while someone is here** |
| **Night** | long plates for the night and the days off | **Ends without people**, **spool lasts until people come** |
| **The rest** | whatever is left | none |

A printer looks at the queues from the top down and takes from the first queue that has a plate for it.
So the order matters. With Day before Night, Luna takes a two-hour plate of wand handles at 10:00, and a
night plate of laser mice only late in the afternoon, when no day plate would end before people leave.
With Night first, Luna would take the laser mice at 10:00, finish them in the early afternoon and wait
for the next visit with nothing to do.

Under each queue's name are its conditions and a rough end, such as "Ends ≈ Tue, Oct 27, in 1 day · 1 day
4 hr of printing". The end counts what the queues above it hold too.

## A printer's own queues

A printer's page has a **Queues** tab. It lists every queue the printer looks at, in its order:

1. the printer's own **Manual** queue;
2. the location's **Manual** queue;
3. the printer's other queues, if you added any;
4. the location's other queues.

Each line says **Looks here first**, **Looks here second** and so on. The location's queues take one
line each and link to the **Queues** page. A new printer has only its own **Manual** queue. Add more with
**New queue** when one printer prints something the others do not, for example a big scratching post
base that fits only Ginger's bed.

Switch on **Only its own queues** to keep the printer away from the location's queues. The location's
lines then say **Skipped: only its own queues**.

## Conditions

A condition says which plates of a queue may start now, and a queue without conditions takes any plate. The first three look at when the print would end,
not at who is here now: someone is almost always at a printer when it starts, because they have just cleared it.

| Condition | A plate passes when |
|---|---|
| **While someone is here** | it ends before today's presence ends, so someone clears it today |
| **Without people** | it ends after today's presence, at night or on a day off |
| **Spool lasts until people come** | no spool runs out while nobody is there; a spool of unknown weight passes |
| **Days of the week** | every day it prints on is ticked, from start to end, in the location's time zone |
| **Window** | it starts and ends inside the window: **From** a day and time, **To** a day and time, either may be empty |
| **Who is on shift: Only these people** | the people here when it can be taken off are all in the list, and nobody else is |
| **Who is on shift: Not only these people** | someone outside the list is here when it can be taken off |
| **Who is on shift: Someone of these people** | at least one person of the list is here then; others do not matter |
| **Who is on shift: None of these people** | nobody of the list is here then |

**Spool lasts until people come** passes a spool that runs out while someone is there to change it. The
farm counts when the spool runs out from the grams left on it, give or take 5 % of a whole spool,
since that weight is never exact. Whiskers has 80 g left of a 1 kg spool, and a 4-hour plate of
wand handles takes 200 g. Started at 10:00 it runs out between about 10:40 and 12:40, while people are
there, so it starts. Started at 16:00 it would run out between 16:40 and 18:40, and people leave at
18:00, so it waits. A spool that lasts the whole plate always passes, and so does one that runs out
in the morning after people come.

The days and the window look at the whole print. A queue "Weekend" with Sat and Sun ticked starts a
14-hour scratching post on Saturday at 08:00, since it ends on Saturday, but not on Friday at 22:00. A
window from 1 December 08:00 to 5 December 20:00 takes only prints that start and end between those
two moments.

**Who is on shift** looks at who will be at the location when the plate can be taken off: its end plus
the printer's cooling. Each of its four conditions takes a list of people. Barsik finds scratching posts
awkward to clear on his evenings alone, so the owner puts them in a queue "Not Barsik alone" with
**Not only these people**: Barsik, and a queue "Barsik's evening" above **Day** with **Only these
people**: Barsik gets the wand handles. A plate of feather clips ready at 20:30 passes "Barsik's
evening" when only Barsik is there then; if Murka stays late too, it waits for a later plate or goes to
**Day**. When nobody is there at that moment, the people who come next count, since they clear it: a
plate ready at 03:00 is cleared by whoever comes first in the morning. The location's working hours
stand for nobody in particular, so while they cover the moment **Only these people** fails and **Not
only these people** passes. A person whose account was removed stays in the list, greyed, and is never
there, so a queue for that person alone closes instead of opening to everyone. The decision log says
which condition held a queue back and who is there, such as "Barsik's evening: no plate is ready while only
Barsik is here; Murka is here at 20:30".

The list also takes a team, a named set of people you make in the Calendar (see
[Teams](presence.md#teams)). A queue "Evening work" has **Only these people**: team Evening, which is Barsik,
Murka and Sokil. A plate ready at 20:30, when Barsik and Murka are here, passes; if Ginger is here too, it
waits. When Ginger joins the evenings, add them to the team, and every queue that names it follows at once.
A team counts as one name in the line of the queue: "only team Evening, Ginger".

![The conditions of a queue with Only these people: the team Evening with two people, and a list to add a person or a team](../../screenshots/en/queue-dialog-team.png)

A lunch break does not end the day: a print that ends over lunch still ends while someone is here. The
presence comes from people's weeks and the question about when they leave (see
[Tell the farm when you are there](presence.md)).

### AND, OR and NOT

A queue's conditions sit in a group. **All (AND)** passes a plate when every condition in it holds;
**Any (OR)** needs one of them. A group can hold groups of its own, up to eight levels and 50 lines in
all. **NOT** on a condition or a group turns it over: it holds when what it says does not.

A queue "Weekend" prints on Saturday and Sunday while someone is here, and on the other days only at
night, with a spool that lasts:

- **Any (OR)**
  - **All (AND)**: **Days of the week** Sat, Sun; **While someone is here**
  - **All (AND)**: **NOT** **Days of the week** Sat, Sun; **Without people**; **Spool lasts until
    people come**

The **Queues** page writes it as one line: "(Sat, Sun and while someone is here) or (not Sat, Sun and
without people and spool lasts until people come)". A queue of conditions joined by AND, with no NOT,
keeps the short line it always had, such as "Ends while someone is here · Sat, Sun".

The decision log says why each queue was passed over. For **All (AND)** that is the first condition
that failed; for **Any (OR)**, each branch with its own reason, such as "Weekend: Sat, Sun and while
someone is here — it is Tuesday; not Sat, Sun and without people and spool lasts until people come — it
would be ready at 14:00, while someone is here". **Conditions** beside that line opens the queue's tree
for the plate it tried, with a tick on what passed and a cross on what failed. A queue that started a
plate through **Any (OR)** names the branch that let it through.

### Change the conditions

Open the menu beside a queue and choose **Name, colour and conditions**. Under **Conditions**:

- **Condition** adds a condition at the end of a group. Its menu sorts them under **When the print
  ends**, **Spool**, **Calendar** and **Who is on shift**. **Group** adds an empty group.
- The switch at the top of a group sets **All (AND)** or **Any (OR)**.
- **NOT** on a line turns it over.
- Drag a line by ⋮⋮ to move it, into another group too. Without a mouse, press ⋮⋮ with Enter, go to
  the place with Tab and press Enter there.
- **⋯** on a line holds **Move up**, **Move down** and **Duplicate**. Up and down step into and out of
  groups: the first line of a group goes up out of it, and a line right under a group goes up to the end
  of that group.
- × removes the line.

On a phone the value goes under the condition's name, the switch reads **AND** and **OR**, and **NOT**
and **Remove** move into **⋯**.

A condition with nothing chosen yet, such as **Days of the week** with no day ticked, says what it
needs, and **Save** waits until you fill it in or remove it.

![The queue dialog of Night: Any (OR) of two groups, Sat and Sun while someone is here, or NOT Sat and Sun without people while the spool lasts](../../screenshots/en/queue-dialog-conditions.png)

![The same conditions on a phone, each value under its condition's name](../../screenshots/en/queue-dialog-conditions-phone.png)

The same dialog renames the queue and gives it a
colour for the time bars. The **Manual** queue has no conditions and cannot be renamed, moved or
deleted.

Changing the queues themselves (adding, naming, moving, deleting) needs `queues.manage`, which only
admins have. On a printer's own queues, anyone who may start prints on it can do the same.

## Rows

A row is one thing to print. It holds:

- one or more **variants**, each a plate that makes the same parts, such as "Wand handles x4" and a
  "Wand handles x10" sliced for a bigger bed. The order of the variants breaks a tie between them;
- how many parts it makes, not how many plates: a target of its own, or the count of the order it is
  from (see below);
- a colour rule, by default **any colour of the plate's material**. It may also ask for effects, such as
  matte: a printer with an ordinary black spool then skips a row for matte black;
- a group number, its priority in the queue.

Rows that share a number form a group with equal priority. A printer takes whichever row of the group
fits it better. A lower group gets its turn only when no row of the higher one has a plate for the
printer.

A row is one of two kinds:

- **Outside orders**: it has a target of its own, such as 20 handles, and what it prints counts for no
  order.
- **From an order**: it has no target of its own. It prints while the order still needs the part, and
  every row of that order, in any queue, draws on the same count. You can give it a cap, "not more than
  10 from this queue", so it makes only a share of the order.

A row outside orders shows how many parts are left of its target, how many are made and how many are
printing now. A row from an order leads with what the order still needs, such as "14 left of the order's
40", with "From this queue: 16 made, 4 printing" below it. A row with a cap leads with what its cap still
allows, such as "4 left from this queue · not more than 10", and "The order still needs 14 of 40" below
it. The counts come from the prints. A failed or cancelled print returns its parts to the row,
and so does a reject you count when you clear the plate. When nothing is left and nothing prints, the
row moves to the **Done** list at the end of the queue. A row from an order comes back from **Done** when
the order needs the part again, for example after a reject.

### Add a row

You need `queues.rows`; operators, dispatchers, managers and admins have it.

1. Press **Add print** on the queue.
2. **Print in the queue** opens. Choose a plate. Press **Add a variant** for another plate that makes the
   same parts.
3. Under **For**, keep **Outside orders**, or pick an active order that still needs the plate's part,
   such as "Cat wands · 14 of 40 left". Such orders are marked, the oldest first.
4. For a row outside orders, type the number of parts under **How many to make**. For a row from an
   order, the field is **Not more than from this queue**: leave it empty to print until the order has
   them all, or type a cap. Below the field the dialog shows how that splits
   into plates, such as "Cat Tower 0.4: 10 × Wand handles x4 = 40".
5. The colour line shows the rule; **Change** opens the colour rule editor.
6. Under **Priority**, pick a group, or a new group: **New group, first**, **New group between 1 and 2**
   or **New group, last**.
7. Press **Add print**.

The menu beside a row has **Change**, **Move up**, **Move down** and **Remove from the queue**. Removing a row takes
nothing away from what it made.

**Change** opens the same dialog with **For**, so a row outside orders can be given to an order later,
and a row from an order can be taken out of it with a number under **How many to make**. A row that
changes kind starts its count afresh: what it printed before still counts where it counted then. To
count parts made earlier for the order, use **Correct the parts made** on the order page.

**Priority** starts on the group the row is in. A row with a group of its own reads **Group 2, this print
alone**.

### What a queue takes from a group first

When a group has several rows of one order, the queue decides which of them prints first. Open the menu
beside the queue and choose **Name, colour and conditions**. **What to take from a group first** has three
choices:

- **As in the location**, with the value that applies there now;
- **The missing part first**: the part the order lacks for its nearest date, even if the printer then
  stands idle longer;
- **Less idle time**: the plate after which the printer waits less for a person.

![The queue dialog of Night on a phone: What to take from a group first, with Less idle time chosen](../../screenshots/en/queue-dialog-pick.png)

**Night** starts with **Less idle time**, since a printer that ends at 23:00 stands until morning. The
other queues follow their location. The setting never moves a row in front of another order's rows. How
the player uses it is on
[Let the farm start prints](scheduler.md#the-part-an-order-lacks-comes-first).

## Put an order into a queue

An order page has **Put into queue**. Its dialog lists the parts the order still needs and the plates
that make them. Tick the plates to use: plates that make the same parts become variants of one row. Pick
the location or printer and the queue, by default the location's **Day**, and one priority for all the
order's rows. Each row is a row from the order. Its count is a cap, **Not more than**, empty by default: the
row prints until the order has all it needs, together with the order's rows in other queues. A part that
already has a row of the order in the chosen queue says "Already in Day" and gets no second row there.
Each row copies the order's colour rule. Change the order's colours later, and its rows
in the queues take the new ones: when an order for black cat wands turns pink, its rows wait for a pink
spool. A row whose colours someone changed in the queue keeps them.

**Rough forecast** shows how many plates that is, how many hours of printing, and when the rows would
start and end behind what the queue already holds, next to the order's deadline.

The order's **Parts** table then shows, for each part, what is **Needed**, **Made**, **Printing** and
**Left**, and the **Queue** its rows stand in, with a cap where a row has one: "Night · Manual (not more
than 10)". **Left** is what is needed less what is made and what prints now, so two printers do not both
start the last parts. If the count is off, for example after parts got lost on a
shelf, press **Correct the parts made**.

### When the forecast says an order will be late

The farm plays its queues forward four weeks, the same forecast the time bars draw. When the plates that
bring the order's last parts end after its deadline, the order is marked **Late: the forecast ends it**
with that day, for example an order of 20 cat wands due on Friday whose clips end on Monday. What prints
now counts too. The mark stands on the orders list, on the order's page and on its rows in the queues. An
order with [several dates](orders.md#split-an-order-by-dates) is late when any of them is, and the mark
names the first late one: **Oct 30 will be late: the forecast ends it Nov 2**.

Without a day, the mark says why there is none:

- **Late: not done within four weeks**: the queues bring the parts later than that, and the deadline comes
  sooner.
- **Late: the queues print fewer than it needs**: every row of a part has a cap, and together they stop
  short. The mark stays when the rows have reached their caps. Raise a cap or add a row. You see it also
  when you queued only a part of the order on purpose.
- **Late: the end is not known**: nobody knows when a part is made, because its print is paused or it is
  in no queue. The mark stands when another part misses the deadline, or when the day has passed.

Each location is forecast on its own. When an order has rows in two locations, each location is played
as if the other printed nothing, and the order ends at the first location that would finish it alone.
Both together are faster, so the mark can warn a little too early, but it never misses a late order. A
location whose rows all have a cap cannot finish an order alone and does not count for that.

The scheduler does not move a late order forward on its own: the order of the rows is yours. To start it
earlier, move its rows to a higher priority group, or into the Manual queue. The forecast says nothing
while auto starts are off, or while the end of a part is not known and the others are in time. Once the
deadline has passed, the order is late in any case.

## Pause a queue, a row, a part or a product

Something has to wait: a printer is under repair, the yellow PLA ran out, the stock has enough feather
clips for a week. Pause what has to wait, and nothing of it starts or is suggested until the pause
ends. The time bars leave it out too.

- **The queue**: its menu, **Pause the queue…**. No plate of it starts; its printers go on to their next
  queue. Manual can be paused too.
- **A row**: its menu, **Pause the row…**. Only that row stops, in its queue.
- **A part**: a row's menu, **Pause Wand handle across the farm…**. Every row that makes the part stops,
  in every queue.
- **A product**: a row of an order for a product, **Pause the product … across the farm…**. Every row of
  an order for that product stops, in every queue. Rows added by hand go on.

The pause ends **When someone resumes it**, or **At a set time** you give as a day and a time; then it
lifts by itself. A paused row or queue says so, with until when and who paused it, such as
**Row paused until 10:00 · tiger**. **Resume …** in the same menu ends it at once. To stop a part only at
night, pause its row in Night rather than the part.

Pausing a location's queue needs `queues.manage`; a printer's own queue, `prints.start`. Rows, parts and
products need `queues.rows`. An order is paused on its own page, and its rows say **Order paused: the
row is skipped**.

You can also write "pause the handles until Monday" to the Telegram bot; see
[Tell the farm what to do](chat-bot.md#tell-the-farm-what-to-do).

## Split a row

A row of 100 spare handles outside orders sits in Night, and 20 are needed now. In the row's menu,
**Split…** takes a number out of what the row still has to make and puts it into a new row outside
orders, last in the queue you choose, such as Manual. The row keeps what it has made; you can take out up
to what it still has to make, less one.

A row from an order has **Add to another queue…** instead. An order of 100 cat wands prints in Night,
and you want 20 handles from Manual in the morning: add a row of the same order to Manual with **Not more
than** 20. Both rows draw on the order's count, so the order still gets 100, not 120. The Night row keeps
everything it has.

## Copy a row

You want what a row already does once more: the same plates in the same colours, but in Night, or 20 more
handles after the first 66. In the row's menu, **Copy…** opens a new row filled in with the plates, the
numbers, the colours and the effects of this one. Change what should differ, choose the queue, which may be the same
one, and press **Add the copy**. The row you copied stays as it is.

- A copy of a row outside orders has its own count: a row of 66 handles and its copy make 132.
- A copy of a row from an order belongs to the same order and draws on the same count, so the order gets
  no more than it needs. Choose **Outside orders** in the copy to print on top of the order.

Archived plates are left out of the copy, and the window names them.

## A file that prints its plate several times

On a belt printer, or a printer that pushes its parts off the bed by itself, one G-code file can print the
same plate again and again: at its end it jumps back to the first layer. One such round is a pass. To the farm
each pass is a print of its own, as if you had started the plate anew: it has its own place on the
**History** tab, its own parts and its own row.

A row needs 10 handles and "Belt handles" gives 4 in a pass. The farm prints three passes, 12 handles,
whether the file says five passes or repeats without end.

### What the printer and the file need

The printer's Klipper needs the `[sdcard_loop]` module and the `M808` macro. Both are in
`sample-macros.cfg`, in the `config` folder of Klipper's own repository; copy them into `printer.cfg`. A
printer without them prints the plate once and ends as usual.

In the slicer's printer profile:

1. End the start G-code with `M808 L5` for five passes, or `M808 L0` to repeat without end.
2. Begin the end G-code with the moves that take the parts off, then a line with only `M808`.
3. Leave at least one more line after that `M808`, such as the one that turns the heaters off. Klipper does
   not run the last line of a file when nothing follows it, so an `M808` there never jumps back.

The manager finds the loop when the file comes in. **Link the file** says "The file repeats the plate 5
times. The numbers are for one pass.": the parts, the print time and the filament of the version are those of
one pass. The farm does not see a loop hidden in a macro of the printer, such as one that `START_PRINT`
begins, and counts such a file as one pass. A file uploaded before the farm could read loops counts as one
pass too: upload it again and link it as a new version.

![Link the file for "Belt handles.gcode": the line The file repeats the plate 5 times. The numbers are for one pass.](../../screenshots/en/link-file-repeats.png)

### Who takes the parts off

The page of such a plate, and the window that links its file, have a tick, **The code clears the plate
itself**. It is off until you turn it on.

- On: when the file ends, the farm takes the bed for empty and starts the next print with nobody there. No
  plate to clear, no visit for it.
- Off: after the last pass the plate waits until someone clears it, like any other.

Turn it on only when the code that takes the parts off is inside the loop, before the closing `M808`, so that
it runs after every pass, the last one too. If it is after the loop or missing, the next print starts on top
of the parts. After a cancelled or failed print the plate waits for a person either way.

### While it prints

The printer's page has two bars: the pass on top, the whole print under it, each with its end and the time
left. The tile on the **Farm** page has the same two, with "3/5" beside the pass. A file without end that you
start by hand has only the bar of its pass, because nobody knows when the whole print ends.

![Ginger's page with Pass 3 of 5 and Whole print, each with its bar, end time and time left](../../screenshots/en/printer-passes.png)

The farm decides whether another pass follows in the last two minutes of the one before, by the same rules by
which it picks a plate for a free printer. If it would start the same plate again, the file goes on. If it
would start another plate or nothing, it tells the printer to repeat no more: this pass runs to its end, and
so does the file. That happens when:

- the row has enough, or you removed it, paused it or cancelled its order;
- a plate from a queue above should print now;
- a print block begins, or a condition of the queue no longer holds;
- you turned auto starts off or put the printer in **Manual**.

A change after that comes too late for the pass, so one more prints. When the code pushes the parts off
several times at the end of a pass, the farm decides before the pushes begin: during them it cannot stop the
file.

A file you start by hand runs as many passes as it says, as if you had started that many prints. Started for
a row, it ends once the row has enough. The farm never ends a file without end that you started for no row, so
cancel it yourself.

If the printer goes on after it was told to stop, the farm sends "Ginger goes on repeating the plate". The
parts still count, but for no row. Cancel the print when you have enough.

When the farm was out of touch with the printer while passes ended, it works their number out from the
filament used. Such prints say **Check rejects** on the printer's **History** tab: compare the parts with
what came off the printer.

[The time bars](scheduler.md#the-time-bars) show the passes of one file as one plate with a line at the end of
each pass.

## Print, Next, Into a queue

The **Print** tab of a printer lists the plates the printer can print. Each plate row has its actions on
the right:

- a free printer shows **Print** and **Into a queue**;
- a printer that prints or waits to be cleared shows **Next** and **Into a queue**.

**Next** puts the plate into the printer's own **Manual** queue, so the printer prints it as soon as it
is free. **Into a queue** offers the location's **Manual** queue (the first free printer there takes it),
the printer's own queues and the location's queues. Each asks first, with the count in plates and the
parts and time under it. **Print** opens the usual start window.

## The next row in the start window

The **Print** tab opens with **Next from the queues**: the plate the scheduler would take for this
printer now, its row and what is left, its queue, and one sentence on why. Queues passed over are named
under it with their reason. **Print** starts it; **Another row** picks another one.

![Ginger's Print tab with Next from the queues: the plate, its row, its queue and why](../../screenshots/en/print-tab-next.png)

With auto starts off, the panel says **Auto starts are off, so no scheduler suggests a row.** and
suggests nothing. The plates below it still start by hand.

A plate you pick from the list that is a variant of an active row counts for that row. The start window
then has **Count it for the row «Handle»** ticked. Untick it to print the plate for no row. A row whose
colour rule the loaded spool does not meet is passed over, as the scheduler passes it over: black PLA
does not count for a row of pink handles.

## Next

[Let the farm start prints](scheduler.md).
