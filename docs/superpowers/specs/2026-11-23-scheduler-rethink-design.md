# Replacing the scheduler with a queue player: design

Status: designed with the owner on 21 and 23 November 2026, stage 7 on 25 November. Stages 1 to 6
are built. It replaces the scheduler of `2026-10-28-scheduler-design.md` ("the old scheduler" below),
stock and batches of
`2026-10-31-m2a-catalog-design.md`, the queues of `2026-11-07-m2c-queues-design.md` and hassle, with
ordered queues of plates that a person lays out and a simple player that starts them. ADR 0021 records
the decision.

This is a plan. It changes no code. Each stage of section 17 gets its own implementation plan and its own
pull request.

Decisions the owner made are marked **[owner]**. Calls the planning session made on its own are marked
**[my call]** and listed in section 19, so the owner can check them.

## 1. Why

{1.1} The old scheduler tried to cover every case with a rule: hassle, free hours, reservations ahead,
spool swaps, deadline margins, shadow comparison. It grew so complex that nobody could say why it chose a
plate, the agent that wrote it included. On 16 and 17 November the farm switched it between on and shadow
twelve times, and on 19 November it was switched off. The farm has run without it since, and laying out
plates by hand turned out simpler. **[owner]**

{1.2} Stock was never used: one manual correction in 846 movements, all the others written by the
system. Batches only fed stock. **[owner]**

{1.3} The new scheduler plays a queue a person lays out. It decides little and can say why in one
sentence. Other schedulers may come later, for example one that weighs parameters, and the farm picks
which one runs. **[owner]**

## 2. Goals, non-goals, anti-goals

{2.1} Goals:

- A person lays out what to print for a day, a week or a month, per location or per printer, and the
  printers in auto follow that order without a person pressing Print.
- The farm keeps everything that is not the scheduler: planned visits, presence, the visit forecast,
  notification recipients, print blocks, print times, the start dialog, the bed check, the power budget.
- A scheduler is a part behind one interface. The player is the first one; another can replace it inside
  the server or, later, from outside through the API, with the same contract.

{2.2} Non-goals: stock in any form, batches, spool swaps planned by the scheduler, reservations ahead,
deadline warnings, shadow mode, hassle and free hours.

{2.3} Anti-goal: a decision the player cannot explain in one sentence a person understands. Such a
decision is a failure even when it is a good one. **[owner]**

## 3. Words

| Word | uk | Meaning |
|---|---|---|
| queue | черга | an ordered list of rows on a location or a printer, with conditions |
| row | рядок | one thing to print: one or more plate variants, a target in parts, a colour rule |
| variant | варіант | one plate of a row; variants of a row make the same parts |
| group | група | rows of a queue that share a number and so have equal priority |
| condition | умова | a rule on a queue that says which of its plates may start now |
| scheduler | планувальник | the part that decides what a ready printer in auto starts |
| player | програвач | the first scheduler: it plays the queues |

The Ukrainian terms of the project glossary apply: «плита» for a plate, «обхід» for a planned visit.

## 4. Queues

{4.1} A location has queues and a printer has queues. A printer's queues override the location's: a
printer looks at its own first. **[owner]**

{4.2} Each location and each printer has several queues in an order a person sets. **[owner]**

{4.3} Every location and every printer has a queue named Manual. It has no conditions, it is always
first, and it cannot be deleted, renamed or moved. A person can do anything with every other queue:
rename it, change its conditions, move it, delete it. **[owner]**

{4.4} A new location gets three more queues, in this order: **[owner]**

| Queue | Conditions |
|---|---|
| Day | ends while someone is here |
| Night | ends without people; spool lasts until people come |
| The rest («Решта») | none |

The fourth was first called Reserve; the owner renamed it The rest, since it takes whatever is left when
nothing in Manual, Day or Night passes. **[owner, 24 November]**

A new printer gets only its Manual queue. **[my call]** Most printers follow their location, and
three empty queues on every printer page would be noise.

{4.5} A printer walks queues in this order: its own Manual, its location's Manual, its other queues, its
location's other queues. A tick on the printer, "only my own queues", stops it from taking anything from
the location. **[owner, order of the two Manual queues: my call]** A person who puts a plate into the
location's Manual queue expects the next free printer to take it, so both Manual queues come before
everything else.

{4.6} Order matters. Day goes before Night. If Night came first, Whiskers would take a fourteen-hour
plate at 10:00, finish at midnight and stand idle until morning. With Day first, Whiskers takes a day
plate at 10:00. At 17:30, when no day plate would finish before people leave, Day has nothing that
passes, so Whiskers takes a night plate that finishes near 08:00. **[owner]**

## 5. Rows

{5.1} A row holds: **[owner]**

- one or more variants, each a plate. Plates belong to a printer profile, so a row for both profiles
  of the farm lists one plate per profile, for example "Wand handles x10" for one profile and "Wand
  handles x8" for the other;
- a target in parts (section 8);
- a colour rule, the same kind as an order's colour rule; by default any colour of the plate's material.

{5.2} Variants of one row make the same parts. They may make different counts of them, and they may
take different times. **[owner: variants; my call: same parts, any counts]** A person can slice variants
on purpose, for example handles x10 in four hours and handles x6 in two and a half, and the player picks
the one that fits the visit best (section 7).

{5.3} The order of variants in a row is the last word between them. A person puts the bigger plate first
when that is what they prefer on equal terms. There is no separate rule for bigger plates. **[owner]**

{5.4} Rows that share a number in a queue form a group with equal priority. A row with a number of its
own is a group of one. **[owner]**

{5.5} A row from an order belongs to that order (section 9). A row a person adds by hand belongs to no
order.

{5.6} A row whose target is met and that has nothing running is done. It leaves the active list and
stays in a "Done" list of the queue until a person removes it or its order closes. **[my call]**

## 6. Conditions

{6.1} A condition is a rule on a queue. A plate of the queue passes when it meets every condition of
the queue. A queue is open when at least one of its plates passes. The player takes only plates that
pass. **[owner: a condition belongs to a queue; my call: it filters plates and opens the queue]**

{6.2} Conditions look at when the print would end, not at who is at the farm now. Someone is almost
always at a printer when it starts, because they have just cleared its plate, so "nobody is here now"
would almost never hold. **[owner agreed]**

{6.3} The conditions:

| Condition | uk | A plate passes when |
|---|---|---|
| ends while someone is here | закінчиться, поки хтось є | it finishes before the end of today's presence at the location, with the clear of its visit |
| ends without people | закінчиться без людей | it finishes after today's presence ends (nights and weekends alike) |
| spool lasts until people come | котушки вистачить до приходу людей | none of its spools runs out while nobody is at the location: the runout period (main spec 4.5.14, its width 5 % of the whole spool and at least 10 g) lies inside one window of presence, today's or a later day's; a spool that lasts the plate or whose weight Spoolman does not know passes **[changed 28 November: it used to pass only a spool that lasts the plate]** |

**[owner]** The end of today's presence is the end of the current presence window, from schedules,
exceptions and presence changes, as the visit forecast already computes it. The shift-end question
("until when are you here today?") moves that end, and the conditions follow.

{6.3a} Breaks inside the day do not end today's presence for these conditions: a print that ends over
lunch waits for the visit after lunch and still "ends while someone is here". Today's presence ends at
the first gap in presence that is longer than a break. A printer that becomes ready when nobody is
expected for the rest of the day, for example cleared by someone who came by at 22:00, has nothing that
"ends while someone is here", and every plate "ends without people". **[my call]**

{6.4} The old scheduler's built-in rule "look lower for a plate that ends before people leave" and its
spool rule are gone. A person builds the same thing from queues and conditions. **[owner]**

{6.5} Hard fits come before conditions and are not conditions: the plate's profile and required tags
match the printer, the loaded spools meet the row's colour rule (the player never swaps a spool), the
plate version can reach the printer, the printer is in auto, idle, cleared, with no latch, and no print
block covers the start.

{6.5a} The loaded filament is also compared with the filament profile the plate was sliced for. Until 22
December only the row's colour rule decided, and a rule names a material only when a person ticks one: on the
simulator a PLA plate in a row without a rule started by itself on grey PETG, while a row that asked for PLA was
passed over. Example: "Wand handles x4" is sliced with "Tabby PETG 18 September", which is linked to Tabby
Black and Tabby Orange.

| On the printer | What the player does |
|---|---|
| Tabby Black, linked to the profile | starts the plate |
| Tabby White, PETG but not linked | passes the plate over while it has others, and waits for a person with it once it has none ({6.5b}) |
| Grey PLA | does not take the plate and goes on to the next that fits |

**[owner: another material is passed over; the same material without a link waits for a person, also at
night]** The details are **[my call]**:

- A link wins over the material: a filament someone linked to the profile starts, whatever Spoolman calls it.
- A profile without any links waits for a person as before (`filament_unmapped`), but another material is
  passed over there too.
- Materials are the same when their first words are equal, or when every word of one is in the other: "PLA+",
  "PLA-CF" and "Silk PLA" all count as PLA, PETG and PET do not. A loaded filament also has the right material
  when it has that of a filament linked to the profile. In doubt the farm asks a person and does not pass
  the plate over in silence.
- The colour rule and the profile are judged on the same filament. A plate the colour rule refuses is passed
  over, whatever the profile says.
- A spool the farm does not know, and a filament typed in by hand, are not compared, as they meet every
  colour rule.
- The slots compared are those the printer feeds by itself. A slot changed at a pause already waits for a
  person.
- When nothing else fits, the printer says "Nothing in Whiskers's queues fits its grey PLA", as for a colour.
- A print a person starts by hand still counts for its row by the colour rule alone.
- The server's check of a start ({11.3}) asks the same again, for every scheduler: a filament of another
  material put on after the decision drops the start with `other_material`.

A printer without tracking follows its list: untracked filament design 8.3.

{6.5b} A plate whose filament needs a person waits alone. **[owner, 28 December: it must not stop the whole
queue, only the plate with the unknown filament]** Until then the printer took such a plate and stood with
it, for both reasons of {6.5a}. Example: Whiskers has printed "Feather clips x24" all week. Someone slices
"Wand handles x4" with a filament profile the farm has not seen and puts it first in the queue. Whiskers goes
on with the feather clips, and "Needs you" says that the wand handles wait and for which profile.

| In Whiskers's queues | What Whiskers does |
|---|---|
| the wand handles, then the feather clips | prints the feather clips; the wand handles wait |
| the wand handles alone | takes them, waits for a person ({10.4}) and says why |
| the wand handles, and someone links the filament | prints them in their place in the queue once it is free |

The names of profiles decide nothing here: the farm starts and links nothing because two names are alike.
The details are **[my call]**:

- The rule is the same for a profile without links and for one not linked to the loaded filament. A filament
  change at a pause and a print block keep the printer waiting as before.
- The farm walks every printer past such plates first, then sends the printers left with nothing back for
  them. A plate that waits takes no parts of a row from a printer that can print them by itself.
- A printer that waits with such a plate takes another as soon as one appears that needs nobody.
- A person's confirmation lets that plate start on that printer, once, with the filament they saw. A file
  that repeats its plate (repeated G-code design 5.4) asks no more until its filament is changed.
- The forecast ({14.1a}) does not plan a start that waits for such an answer, since nobody knows when it
  comes. A row that only such a plate can fill gets no end, and an order with a date shows as late once the
  forecast reaches the date.
- `GET /api/scheduler/waiting-plates` lists the plates that no printer in auto can start without a person,
  whatever the printers do now, with the order and its nearest open date. "Needs you" shows them by profile.
  A row that some printer or some other variant fills without a person is left out. Chats get no message.
- An outside scheduler gets such a plate with the refusal `filament` and not among its candidates. When it
  names the plate anyway, the start waits for a person.

{6.6} Two more conditions look at the whole print, its start and its end alike: the days of the week
it may print on, every day from start to end ticked in the location's zone, and a window, a start
and an end either of which may be open, that the print starts and ends inside. No day ticked means any
day. **[owner, 27 November: days of the week and a date and time window, on the whole print; my call:
the location's zone, open sides]**

## 7. How the player picks

{7.1} The player runs when a printer in auto becomes ready to start, when the queues, the presence or a
print block change, and once a minute, since time alone moves plates in and out of the conditions. It
decides for every printer that is ready at that moment. **[my call: the timer and the block changes]**

{7.2} For each ready printer: **[owner]**

1. Walk the queues in the order of {4.5} and take the first open one.
2. In that queue, walk the groups from the top and take the first group with a row that still needs
   parts and has a variant that fits the printer and passes the conditions.
3. The printer's candidates are those variants of that group.

The player never takes a plate from a lower group or a later queue while an earlier one has a candidate.

{7.3} Among the candidates, in this order: **[owner]**

1. A variant whose print lands in a visit that is already planned, within the visit tolerance, wins.
2. When several printers are ready together, the player tries the common end times their candidates
   offer and picks the assignment that puts the most of them into one visit. On a tie, the smallest
   spread of their ends wins.
3. A single ready printer takes the variant that ends nearest to a planned visit. For a plate that ends
   without people, the visit that clears it is the first one of the next presence window.
4. On a remaining tie, the order of rows in the group, then the order of variants in the row, decides.

The owner's words: if the first printer takes a longer print, the others adapt to it.

{7.3a} Printers are cleared one after another, a minute or so apart. A cleared printer that has a choice
of plates waits before it chooses while another printer at its location still has a plate for a person
to clear in the visit under way, and will choose a plate of its own after that, so that the printers of
one visit choose together. The wait ends when the visit has no such printer left, or `chooseTogetherMin`
minutes after the printer's clear (a setting on the farm and on a
location, default 10; 0 turns the wait off), whichever comes first. A printer alone in its visit, and a
printer with nothing it could print, chooses at once. While it waits, the printer heats its bed to the
lowest bed temperature among the plates it could take, and homes when `homeWhileHeating` is on.
**[owner, 5 December]** Before this, the player decided for each printer the moment it was cleared and
never waited: identical printers cleared a minute apart took different variants of one plate, because a
start between their clears planned a new visit that only the later printers saw.

A printer has a choice when at least two different plates could still win for it. The plates that could
win come from its candidates ({7.2}): the variants that stand for their rows by {7.3d}, among all the
candidates and among those that land in a planned visit, started now or at the end of the wait. So a
printer starts at once when:

- one plate is all it could take, also when that plate is in several rows. Plates of later groups and
  queues do not count while an earlier one has a candidate;
- every other variant of the row loses to a longer one. A shorter variant that lands in a planned visit
  counts, since rule 1 may choose it.

A row with fewer plates left than there are printers makes nobody wait: the printer cleared first takes
the last plate, and the next one looks further. On a queue of an outside scheduler ({11.6b}) any two
plates of the queue are a choice, since that scheduler follows none of these rules.
**[owner, 23 December: no wait without alternatives; my call: what counts as one]** Before this, five
printers with one possible plate between them stood for seven minutes until the sixth was cleared, and
then started that plate.

A printer waits only for printers that will choose a plate themselves as soon as they are cleared: in
auto, on the network, with a cooled plate on the bed and a candidate of their own. It does not wait for
a printer in manual or out of service **[owner, 23 December]**, nor for one that needs a check, has
nothing loaded, is off the network, is archived, or is under a print block whose pre-heat lead has not
begun **[my call: none of them chooses when its plate is cleared]**. When a printer stops being one to
wait for, the player runs at once, without waiting for the minute timer, and it runs again after a start
that may have taken the last plate such a printer could print. The visits people see do not change: a
manual printer with a finished plate or an open check is still on the list. Before this, six printers
stood for ten minutes for a manual one whose check had been open since the day before.

Printers that start without waiting can still end up on different plates than their twins cleared
minutes later, when the longest plate ends before people leave for the first and after it for the
second. Waiting would have taken the long plate from both. **[my call]**

A wait takes over the heat of the printer's own preparation (farm printer config {7.10}): the bed goes to
the wait's temperature and the nozzle goes off. The preparation heats the nozzle only to wipe it, the
start macro heats it for the print in any case, and filament oozes from a nozzle that stands hot for ten
minutes. Without power to spare the farm sends nothing and the preparation's heat stays. The heat of a
wait that a restart of the manager cut off goes off when the printer answers again; the wait then heats
anew. **[my call, 23.12]**

When the printers of a visit choose in one run, each printer that has a candidate landing in a planned
visit takes it first, and the rest are assigned together by rule 2. Rule 2 also covers printers ready
at the same moment for other reasons: the switch was just turned on, a print block ended, or the
player was restarted. **[my call, from the owner's words above]**

{7.3b} A candidate that ends while someone is there, with no planned visit after its end, counts in
rule 3 as near as the nearest of the other candidates, so rule 4 decides between them. Nothing that is
planned says such a candidate is farther away. A candidate that is farther from a planned visit than
the nearest one still loses. **[owner, 25 November]** Before this, the player counted such a candidate
as the farthest: the longest plate of a group ends after every printer still busy is cleared, so it
lost to any short plate, and a forecast with a long and two short rows in one group gave the long row
no plate all day.

{7.3c} When several candidates land in planned visits, rule 3 measures each by how long the printer
waits for the visit it lands in: a candidate ready before the visit's time waits until that time, and
one ready after it, while the visit still takes it, waits for nothing. Rule 4 decides between equal
waits. For example, a visit is planned at 12:40 and takes ready times up to 13:15. Feather clips ready
at 12:00 leave the printer idle for 40 minutes; wand handles ready at 12:45 are cleared as soon as
they are ready, so they win. **[owner, 9 December]** Before this, the player measured only to a visit
at or after the ready time, found none for the wand handles and counted them as near as the clips by
{7.3b}, so the order of rows chose the clips. The owner chose the printer's own idle time over the
distance either side of the visit: with that distance, a long plate that lands late in a visit loses to
a short one that lands a few minutes after it, and the forecast of {7.3b} gave the long row no plate
all day again.

{7.3d} A variant is cleared today when it is ready while someone is here, no later than today's
presence end. When some of a row's variants for a printer are cleared today, the longest of them
stands for the row: the row's other variants drop out of the choice, the shorter ones and those ready
after people leave alike. A variant that lands in a planned visit stays in, so rule 1 still comes
first; among the landing variants of a row, the longest cleared today stands for it, and {7.3c}'s wait
decides only between equal lengths. Rows compete with each other as before. For example, Whiskers and
Mittens come free at 08:41 with one, two and three laser mice in one row, ready at 11:12, 13:19 and
15:41 for Whiskers and 10:56, 12:58 and 15:00 for Mittens, and people stay until 20:00: both take three
mice, cleared in one visit at 15:41. **[owner, 10 December]** Before this, the smallest spread of rule
2 chose one mouse for both, and the visit it planned at 11:06 pulled the next printers into one mouse
too. The design and a simulation of the alternatives are in `2026-12-10-longest-variant-design.md`.

{7.4} Targets bind across printers: two printers ready together do not both take the last parts a row
needs when one plate covers them. When the plate given to one printer meets a row's target, a printer
that counted on that row walks its queues again from {7.2}.

{7.5} A printer with no candidate in any queue stays idle, and the player says why ("Nothing in
Whiskers's queues fits its white PLA").

{7.6} The player decides only for printers that are ready now. It plans nothing ahead and reserves no
plate for a printer that is still printing. **[my call]** Reservations ahead were the old scheduler's
largest source of decisions nobody could explain.

{7.6a} Printers that are alike count once. Printers with the same profile, the same tags, the same
loaded filaments and the same queues and conditions, ready at the same moment, have the same
candidates, so the player works them out once for the whole set while the rows still need parts, and
only the assignment of {7.3} and {7.4} tells them apart. The forecast does the same. This is a shortcut
that must not change any decision; a test compares it with the plain computation. **[owner]**

{7.7} A printer that is ready while a print block covers it is still ready. The player decides for it
when the block's pre-heat lead (`preheatBeforeEndMin`) before the block's end begins, the bed heats
then, and the print starts when the block ends, as the blocks do today. **[my call]**

## 8. Counting parts

{8.1} A row counts parts, not plates. **[owner]** Its target is a number for each part its variants
make, typed in parts only. Under the field the screen shows how what is left splits into the row's
plates on each profile, for example "Tabby 250: 2 × Wand handles x10 + 1 × Wand handles x6 = 26".
**[owner, 24 November]** The one place that counts in plates is the confirmation of a plate action on
the Print tab ({14.3}), which stores the parts.

{8.2} The counts come from runs, not from a counter that the code increments: **[my call]**

- made: for each run of the row that ended complete, its yield less its rejects;
- running: for each run of the row that has started and not ended, its yield;
- still needed: the target less made and less running.

A row needs a plate while any of its parts is still needed. A run that fails or is cancelled leaves
"running" and adds nothing to "made", so its parts return to the row. A reject lowers "made", so a
rejected part returns too. **[owner]** A change of rejects in a run's history later moves the counts
with it, because the counts are read from the runs.

{8.3} A plate may make more than the row still needs. With 3 handles still needed and variants of 10 and
6, the player still starts a whole plate; the spare handles cover later rejects without another print.
There is no stock to put them in.

{8.4} A run belongs to a row when it starts from that row: by the player, or by a person who chose the
row in the start dialog. A person who picks a plate from the list that is a variant of an active row
gets that row ticked in the start window ("Count it for the row Wand handle"); unticking starts the
plate without a row. **[owner, 24 November]** A run started without a row counts for no row.

{8.5} A run records its row and, when the row belongs to an order, the order, at the moment it starts.
An order's progress is read from the runs that carry it, so removing a done row or a cancelled order's
rows takes nothing away from what was made. **[my call]**

## 9. Orders

{9.1} Orders keep their product or part, quantity, margins, colour rules, customer and deadline. They
lose their queue, their priority in the queue, their batch size and their batches. **[owner]**

{9.2} An order's progress is the parts made by its rows (section 8), added to the parts it had before
the move (section 16). It is done when every part it needs is made. **[owner]**

{9.3} An order page has a button "Put into queue". Its dialog: **[owner]**

- lists the parts the order still needs, with its margins;
- offers the plates that make them, across profiles, and lets the person choose plates and counts;
  plates that make the same parts become variants of one row;
- asks for the location or printer and the queue, by default the location's Day queue, and one
  priority for all the order's rows, so they form one group **[owner, 24 November]**;
- copies the order's colour rule into each row. A later change of the order's rule reaches every row
  that still holds the copy, so the player and a start by hand judge a spool alike; a row whose rule a
  person changed in the queue keeps it, and the order form says so **[changed 28 November: rows used
  to keep the old rule, and the form did not warn]**;
- shows a rough forecast before the person confirms: how many plates, how many printer hours, and when
  the rows would finish behind what the queue already holds.

{9.4} A paused order's rows are skipped. A cancelled order's rows are removed; its running prints finish
and count for nothing. **[my call]**

{9.5} The deadline stays as information on the order and in the forecast. The warnings "the order will
not make it" go, as do their settings. They were declared and never sent. **[my call]**

{9.5a} The forecast marks an order that will be late. An active order with a deadline ends when the last
of its rows ends in the queue forecast ({11.2}), each row in the forecast of its own location. It is late
when that end falls after the deadline, or when a row is not done within the 28 days and the deadline
comes before they are over. The orders list, the order page and the order's rows in the queues say
"Late" with the end. Nothing is said while a part the order still needs is in no queue, while no row has
a plate left to start, or while auto starts are off. The mark is no notification and has no settings.
**[changed 28 November: the deadline used to be only shown]** **[changed 23 December: an order ends with the
prints and plates that bring its last parts, and what is known is enough to call it late; see "The
forecast" in `2026-12-23-order-dates-design.md`]**

The deadline changes no decision of the player. The order of queues, groups and rows is a person's
({4.5}, {7.2}), and the player never takes a plate from a lower group while an earlier one has a
candidate; a deadline that moved rows would take that order away and give the farm the old scheduler's
deadline margins back. A person who sees "Late" moves the rows up or into a Manual queue. **[my call]**

## 10. Starts

{10.1} The player starts printers in auto. It never starts printers in manual or out of service. A
one-off file is never in a queue (plain printing design 5.5). **[owner]**

{10.2} The start dialog of every printer shows the next row the scheduler would take for it, with the
explanation. The person can start it, pick another row, or start a plate without a row. When the
scheduler switch is off, no scheduler runs and nothing suggests a row: the dialog shows the queues
without a pick. **[owner: next row in the dialog; owner, 25 November: nothing suggests while the
switch is off, see {11.6c}]** The
printer's Print tab opens with it as "Next from the queues": the plate, its row and what is left, its
queue, when it ends and why, with "Print" and "Another row". **[owner, 24 November]**

{10.3} A person who wants a plate next puts it into a Manual queue, the printer's or the location's, as
they choose. The old "next plate" pick of a person goes. **[owner]**

{10.4} Starts that wait for a person stay as the confirm-start page describes them: after a print block
that asks for a person, a filament change at a pause, and a spool to confirm. "Change the spool first"
goes, since the player never plans a swap. **[my call]** A spool to confirm is one of two cases: the plate's
filament profile is linked to no filament, or it is linked to others than the loaded one ({6.5a}). Such a
plate holds the printer only when there is nothing else to start ({6.5b}). In the
second the confirmation offers to link the loaded filament and start, or to start this time only. Another
spool put on while the start waits begins a new wait, so nobody's confirmation counts for a spool they did
not see; a spool that is linked starts the plate at once. A decision that waits carries `waitId`, which
names its plate and spool. The app and the bot's buttons send it back, and a confirmation for another plate
or spool answers 409 `start_changed` and links nothing.

{10.5} Heating, homing while heating, the start mesh and the power budget work as today. A start the
power source cannot take yet waits for a slot and says so.

{10.6} Automatic controlled bed measurement stays (bed level check design 6.2). The player puts a due
measurement in front of the plate it chose when the plate still ends in the same visit with it. A forced
measurement goes in front anyway, as 6.5 there says. **[owner: keep it; my call: the rule moves into
the player unchanged]**

## 11. The scheduler interface and the API

{11.1} A scheduler is a pure function of a snapshot of the farm. **[owner: one interface for every
scheduler]**

```ts
interface Scheduler {
  /** Stable id, such as 'player'; each queue names the scheduler that picks its plates ({11.6b}). */
  id: string;
  /** What each ready printer should start now, with the reasons. */
  decide(input: SchedulerInput): SchedulerDecision[];
}
```

The input holds the time from a `Clock`, the ready printers with their profiles, tags and loaded spools,
the queues with their rows and counts, the presence windows, the planned visits and the print times.
A decision names a printer, a row and a variant, or "nothing", with one sentence for people and the
reasons as data: the queue taken, the queues passed over and why, the group, and what decided between
the candidates. The builder settles the exact types.

{11.2} The start dialog and the queue forecast call the same `decide` with a snapshot shaped for the
question: one printer, or the farm played forward on predicted ends. A queue on an outside scheduler
is forecast through imagined situations it answers in batches ({11.6i}). **[owner, 25 November]**

{11.2a} The forecast clears plates by the visits the farm would plan for them, not the moment each is
ready. At every step it plans the visits for the plates waiting at the location, as the visit plan does:
a visit takes the plates ready within the visit tolerance, the interval between visits holds, and the
walk clears the printers one after another. A visit is played when its time comes, and the plan is made
again after every start, so a plate started later can still join a visit. The player in the forecast
sees those planned visits, as the running player sees the visit plan. A printer stands idle from its
plate being ready to its visit, and the time bars draw the visits the forecast plays. **[owner, 25
November: "it has to group, otherwise there is no point"]** At a location with no presence known, a
plate is cleared when it is ready.

{11.3} The server checks every decision before it acts: the fits of {6.5}, the row still needing parts,
and the safety rules of the start. A decision that fails the check is logged with the reason and
dropped. This holds for the built-in player and for any later scheduler.

{11.4} The switch on the farm page turns automatic starts on and off ({11.6c}); each queue names its
scheduler ({11.6b}). The switch stays behind the existing permission `scheduler.mode`, which admins and
operators have. The history of switches and its notification stay. **[my call; owner, 25 November: on
and off]**

{11.4a} Two permissions cover the queues. `queues.manage` (create, rename, delete and reorder queues,
change conditions) stays with admins, as today. A new `queues.rows` (add, edit, reorder and remove rows,
"Put into queue", "Put next") goes to admins and operators, so the person on shift lays out the day.
**[my call]** `queues.view` stays.

A printer's own queues and its tick "only my own queues" belong to whoever may start prints on that
printer (`prints.start`), not only to `queues.manage`. **[owner, 24 November]**

{11.5} The API keeps its current shape where it can, so the bots and the web change little:

| Path | Fate |
|---|---|
| `GET /api/scheduler/decisions` | stays, with the new decision shape |
| `GET`, `PUT /api/scheduler/mode`, `GET /api/scheduler/mode-changes` | stay |
| `GET /api/scheduler/decision-log` | stays over the new log (section 12) |
| `GET /api/printers/:id/candidates` | becomes the next row for the start dialog |
| `POST /api/printers/:id/start-confirmation` and its channel variant | stay |
| `GET /api/visits/forecast` | stays; it is not the scheduler's |
| `PUT /api/printers/:id/next-plate`, `POST .../next-plate/cancel` | go; Manual queues replace them |
| `GET /api/orders/:id/why`, `GET /api/printers/:id/shadow-comparison`, `GET /api/scheduler/catalog` | go |
| `/api/stock*`, `POST /api/allocations/proposal`, `POST /api/batches/{id}/close` | go |
| `/api/queues*`, `/api/printers/{id}/queues` | rebuilt for the new queues and rows |

New paths for rows, conditions, "Put into queue" and the forecast come with their stages. The stream
messages `scheduler`, `scheduler_mode` and `visits` stay.

{11.6} Outside schedulers and a scheduler per queue. **[owner, 25 November]**

{11.6a} Every scheduler is equal. A scheduler outside the server is an extension (ADR 0005): a process
of its own that talks to the public API with an API token. The simple player stays inside the server
and becomes a module (ADR 0018) in a stage of its own once modules exist (stage 8). The player has no
place above any other scheduler: the server asks a scheduler for decisions, checks each one ({11.3}),
writes it to the decision log and acts on it or drops it, in the same way whoever answered. The player
answers at once from inside the server; an outside scheduler answers through the API when it can.
Nothing falls back to the player when another scheduler is slow or gone. **[owner]**

{11.6b} A scheduler per queue. Every queue names the scheduler that picks its plates: the simple
player, or an outside scheduler that registered itself ({11.6h}). A new queue, the Manual queues
included, takes the simple player. **[owner; my call: the player as the default]** Whoever may change
the queue chooses its scheduler: `queues.manage` for a location's queues, `prints.start` for a
printer's own queues ({11.4a}). **[my call]**

The walk belongs to the farm. A ready printer walks its queues in the order of {4.5}; the first queue
with a plate that passes the hard fits of {6.5} and the queue's conditions ({6}) is open, and the farm
asks that queue's scheduler which plate the printer takes from it. It hands the scheduler that queue
and the queues right after it on the same scheduler, so with every queue on one scheduler that scheduler
walks them all itself, as the player did. The scheduler picks inside those queues: the row, the variant,
and nothing more. Groups and the order of rows are the person's advice to
the scheduler, which the player follows and the check does not enforce; the conditions are enforced
({11.6g}). When the scheduler answers "nothing", the printer walks on to the next open queue. When it
does not answer, the printer waits ({11.6d}). **[owner: the farm walks, the queue's scheduler picks;
my call: "nothing" walks on]**

Printers ready at the same moment whose walks reach queues of the same scheduler are asked together,
so that scheduler shares the rows between them and can line their ends up ({7.3a}, {7.4}). A plate
given out counts against its row before the next printer walks. For the player the walk moves out of
`decide` into the farm; with every queue on the player it starts the same plates as before.

{11.6c} The switch. The farm switch of {11.4} becomes "Auto: on | off". On, every queue's scheduler
starts printers in auto; off, nothing starts by itself and nothing suggests: the print dialog shows the
queues without a pick, and there are no "Next" on the tiles, no time bars forecast and no queue ends.
**[owner: on and off; owner: nothing suggests while it is off, which replaces "the player suggests
while the switch is off"]** The setting `schedulerMode` keeps its name and takes `on` or `off`; a farm on
`player` moves to `on`. The permission `scheduler.mode`, the history of switches and its notification
stay.

{11.6d} Asking. When a run of {7.1} brings printers to a queue whose scheduler is outside, the server
opens a decision request for that scheduler: an id, the time, and the printers it asks about, each with
the queue it reached. The printers asked about are the ones the player would decide for: in auto and
ready, or under a print block whose pre-heat lead has begun ({7.7}). The server announces the request on
the event stream and serves it with its input on a read of the API, for a scheduler that polls or
restarts and catches up. **[my call: both; the stream answers within a second, polling costs up to one
polling interval]**

A request stays open until the scheduler answers for its printers. A run that finds another set of
printers at the scheduler's queues, or that follows a change of queues, presence, settings or print
blocks, replaces the open request with a new one. The minute timer replaces it too when a printer got
"nothing" there or waits for a person, and carries the printers still unanswered into the new request,
so a printer is asked again once a minute, as the player decides once a minute. **[my call]**

A printer waits until the scheduler of the queue it reached answers for it. The farm page says which
scheduler keeps which printers waiting and since when, for example "Longest plate first has not
answered for Whiskers since 21:00", so a person can move the queue to another scheduler. **[owner: the
printer waits]**

{11.6e} The input as data. A request's input is the snapshot the player decides on, narrowed to the
queues the request is about, with the parts that are functions in the server turned into data:

- per printer, the rows of the queue that its loaded spools can print under the rows' colour rules,
  its print block stretches for the next eight days, and the grams left on its spools;
- per plate, the grams of filament it takes;
- per printer asked about, its candidates in the queue it reached: every plate of every row, with
  whether it passes the hard fits of {6.5}, the server's start checks and the queue's conditions if
  started now, the reason when it does not, and when it would end;
- per location, the presence windows, the end of today's presence, the planned visits, the visit
  tolerance and the interval between visits, and the printers that print or wait to be cleared, with
  when each plate is ready for a person.

Every object carries its ids: printers, places, locations, queues, rows, plates, versions, orders,
customers, parts, profiles, spools and filaments. A scheduler that needs more reads it through the API,
with the read permissions its token holds. **[owner: every id; my call: the shape]**

{11.6f} Answers. A decision names a printer and either a row and a plate of the queue it was asked
about, or nothing. Each carries one sentence for people ({12.1}), which the farm shows as it comes, in
whatever language the scheduler writes it. The reasons as data of {11.1} are optional for an outside
scheduler. The server fills in what it knows itself: the row's queue and order, the version it prints,
when the print begins and ends from the print times and the print block the printer is under ({7.7}),
and why the start waits for a person ({10.4}). A due bed measurement is not placed in front of an
outside scheduler's start in this stage, since the farm has no measurement runner yet. **[my call]**

A start that waits for a person waits as a player's start does: the printer is asked again in the next
requests, a different answer replaces the waiting start, and a person's confirmation opens a new
request and starts the print only when the answer names the same row and plate. **[my call: the
player's rule]**

The answer may cover some printers of the request; the request stays open for the rest. An answer to a
request that a newer one replaced still counts for every printer that still waits at that scheduler's
queue, since the check reads the farm as it is now. An answer for a printer that does not wait there
any more is logged as dropped with the reason `not_waiting`. The server answers the post with what it
did with each decision: started, waiting for a person, or dropped and why. **[my call]**

{11.6g} Checks. The check of {11.3} gains, for every scheduler alike, what the player kept by itself:
the row lies in the queue the printer reached, the printer has the plate's required tags, its loaded
spools meet the row's colour rule, and the plate passes the queue's conditions now. A decision that
breaks a condition is dropped with the reason `conditions`. **[owner: conditions are checked for every
scheduler; my call: the other three]**

{11.6h} Registration and permission. An outside scheduler registers with an id and a name, such as
`longest-plate-first` and "Longest plate first", and says whether it answers imagined situations
({11.6i}). It needs an API token with the new permission `scheduler.decide`, which lets it register,
read its requests and their input, answer them and answer imagined situations, and nothing else. The id
is bound to the token that registered it: only that token answers for the scheduler, and another token
takes the id over only after the first one is revoked. The id `player` is reserved. A queue's scheduler
field lists the player and every registered scheduler. Whoever holds `scheduler.mode` removes a
registration; the queues on it move to the player. **[my call]**

{11.6i} Forecasts and suggestions. The forecast of {11.2} plays the farm forward in the server, and at
each step the queue a printer reaches decides with its scheduler. The player answers in the server. An
outside scheduler answers imagined situations: the same question as a request, about a moment ahead and
the farm as the forecast has played it so far. **[owner, 25 November: forecasts in rounds of batches,
two days ahead]**

1. The server plays the forecast with the plates of an outside scheduler's queue taken in list order
   (the first plate that passes the fits and the conditions), and notes each situation where it did.
2. It sends that scheduler the situations of the first two days in one batch.
3. It plays the forecast again with the answers. Where an answer took the plate the list order took,
   nothing after it changes; where it did not, it sends the situations after it that changed as the
   next batch.
4. It stops when no new situation comes up or ten seconds have passed. A printer's forecast is a
   chain: the moment of its next situation is known only once the one before is answered, so each
   round settles one more plate per printer, and four rounds, as first planned, would cover hours, not
   two days. A situation still unanswered, and every situation after the first two days, keeps the list
   order, and the time bars mark those plates. **[my call while building, 27 November: no fixed number
   of rounds]**

A scheduler that does not answer imagined situations gets the list order in all of its forecast.
Real starts never use the list order: a printer waits for its answer.

The other places that ask what a printer would take use the same imagined situations, one at a time,
with ten seconds to answer: the print dialog's "Next from the queues" for a printer as if it were ready
({10.2}), "Next" on the tiles ({14.4}), and the previews that play rows not saved yet ("Put into queue")
or another visit tolerance (the time bars' field). Without an answer in time they take the list order
and say so. **[my call: ten seconds]**

{11.6j} The decision log names the scheduler behind each entry. An outside scheduler's dropped decision
shows its reason there as a player's does.

{11.6k} The repository ships a small outside scheduler as an example, "Longest plate first", with an
end-to-end test against the simulator, and developer documentation for writing one under
`docs/schedulers/`.

{11.7} Pauses and split rows. **[owner, 27 November]**

{11.7a} A person pauses four things: a queue, a row of a queue, a part, and a product. Nothing paused
starts or is suggested, and the forecast leaves it out while the pause lasts. The server refuses a start
of anything paused with the reason `paused`, for every scheduler, as it refuses one that breaks a
queue's conditions ({11.6g}).

- A queue's pause stops the whole queue: the walk passes it over as `paused`, and the printer walks on.
- A row's pause stops that row in its queue.
- A part's pause stops every row of the farm whose targets name that part, in every queue.
- A product's pause stops every row of an order for that product, in every queue. Rows added by hand
  and rows of orders for a single part are not a product's, so only a part's pause stops them.
  **[my call: a product is reached through its orders, so a part shared with another product is not
  stopped]**

An order's pause already exists on the order's page and stops its rows ({9.4}); the queue shows such a
row as stopped by its order.

{11.7b} A pause ends when a person resumes it, or by itself at a moment set when it was made, such as
tomorrow 10:00 for parts the stock does not need yet. **[owner: by hand or until a time]** Each pause
shows who made it and when, and until when.

{11.7c} Who pauses: `queues.manage` pauses a location's queue, `prints.start` a printer's own queue;
`queues.rows` pauses a row and a part or a product. **[my call]** Pauses are set from the queue: the
queue's menu, and a row's menu, which offers to pause the row, its part, and its order's product.

{11.7d} A row of an order can be split (owner's example: an order of 100 bodies, 20 needed now into
Manual, 30 whenever into The rest). "Split" takes a number of parts out of what the row still has to
make and puts them into a new row of the same order, plates and colour rules, in another queue or the
same one, as a group of its own at the end. The row keeps what it made and what prints; it cannot give
away more than it has left. Every piece stays the order's, and the order counts them together.
**[owner; my call: what was made stays with the first row]** A row of several parts splits each part
by the same share, rounded up. **[my call]**

## 12. Explanations and the decision log

{12.1} Every decision carries one sentence, for example "Whiskers takes Wand handles x10 from Day: it
ends at 16:40 with Mittens, in the visit at 16:45." Queues passed over are named with their reason:
"Night: no plate ends without people before 17:30." **[owner: anti-goal]**

{12.2} The player writes every decision to a new decision log, with the input that mattered and the
reasons as data, so a wrong start can be traced. **[owner]** The log keeps 30 days. **[my call]**

{12.3} The old log's rows are deleted with the old scheduler. **[owner]**

## 13. What stays outside the scheduler

{13.1} These are not the scheduler and stay, moved out of `core/src/scheduler/` into modules of their
own: **[owner]**

- planned visits and the visit forecast (ADR 0017), with presence and the presence calendar;
- notification recipients and the shift resolver;
- print blocks, their schedule and warnings;
- print times from history;
- the runout advice, which looks at the current print and may ask the active scheduler what follows;
- the shift-end question, which runs from a timer and the visit forecast instead of the old scheduler's
  decision runs;
- the power budget and pre-heat.

{13.2} The types these share sit in `core/src/scheduler/model.ts` today: spools, announcements,
presence changes, weekly stretches and breaks, power holds and sources, print blocks, the dispatcher's
run opening. Stage 1 moves each next to the code that keeps it. The dispatcher's run allocation and the
hassle and free-hours types go.

## 14. Screens

The screens follow `docs/design/style-guide.md` and are drawn, one screen at a time, before their stage
is built.

{14.1} Queue screen, per location and per printer: the queues in order, each with its conditions and
its rows; a row shows its variants, its target, made and running, its colour rule and its group number.
The list is the truth. **[owner]** A location's queues are a page under Production > Queues, one tab per
location; a printer's are a "Queues" tab on its page, with the location's queues as one line each in
the order the printer walks them. **[owner, 24 November]** The frames are in `docs/design/queues`.

{14.1a} Each queue shows a rough end ("Ends ≈ Thu 26 Nov, in 3 days · 61 h of printing"). Until the
player can be played forward, the end is counted from the time windows a queue's conditions allow: the
presence hours for "ends while someone is here", one plate per fitting printer per night for "ends
without people", any hour for a queue without an end condition. Queues and groups before it take those
hours first, and the hours are scaled by the share of time the location's printers printed over the last
14 days. Once the player exists (stage 5), the end comes from playing it forward ({11.2}). **[owner, 24
November; the 14 days: my call]**

{14.2} Time bars for a day, a week or a month, in the manner of the schedule screen: one band per
printer with the plates the scheduler's forecast puts there. Dragging a bar reorders the rows in the
list; the bars only show the forecast. **[owner]**

{14.3} The "Put into queue" dialog of {9.3}, and actions on the plate rows of a printer's Print tab in
place of a separate "Put next" dialog: a busy printer shows "Next" (into the printer's Manual queue) and
"Into a queue" (the location's Manual queue, the printer's own queues, the location's queues); a free
printer shows "Print" and "Into a queue". Each asks first: a confirmation with the destination and a
count in plates, with the parts and the time under it, and a priority for a queue with groups. "Print"
keeps the usual start window as its confirmation. **[owner, 24 November]**

{14.3a} The order page's parts table shows, per part, what is needed, made, printing and left, and the
queue the order's row stands in, as a link. **[owner, 24 November]**

{14.4} The farm page: the switch of {11.4}; a printer tile in auto says what it will take next and from
which queue; the decision panel on the printer page shows the sentence and the queues passed over.

{14.4a} What a printer takes next depends on when it is free. A free printer is decided as if it alone
were ready now. A printer that prints or waits to be cleared is free only when a visit clears it, so
its "Next" is its first planned start in its location's forecast, the one the time bars draw ({11.2},
{14.2}), with the player's reasons; the panel says when the plate prints and when the printer is
cleared. When the forecast starts nothing on it, the panel says why, as for a free printer that gets
nothing. Decided as if free now, a printer that prints until 20:42 would take a one-hour plate that
lands in the visit clearing it, though the forecast rightly gives it a long night plate after that
visit. **[owner, 25 November]**

## 15. Inventory: what goes, what stays, what changes

{15.1} Goes, with its tests and fixtures:

- core: `scheduler/decide.ts`, `dispatch.ts`, `loop.ts`, `farm-plan.ts`, the shadow comparison, the
  hassle and free-hours logic (`freeMarks` in `presence.ts`), the candidate and ranking hooks
  (`filterCandidates`, `rankCandidates`), the spool swap and reservation logic, `production/order-book.ts`
  (lots, batches, allocation, landing), `queues.ts` in its present shape;
- settings: `swapThresholdMin`, `swapStrategy`, `reservationMinSavingMin`, `runoutPolicy`,
  `visitCostMin`, `deadlineWarningLeadH`, `deadlineMarginPct`, `stockFeature`;
- permissions: `stock.view`, `stock.adjust`, `batches.close`;
- tables: `stock_lots`, `stock_movements`, `batches`, `batch_parts`, `scheduler_reservations`,
  `scheduler_person_picks`, the old `scheduler_decision_log`; the columns `plates.hassle`,
  `orders.queue_id`, `orders.priority`, `orders.batch_size`, `orders.last_batch_number`,
  `print_run_allocations.batch_id`, `print_runs.rejects_untaken`, free hours in `person_schedules`,
  `schedule_exceptions.avoid_runouts` and its tick on day exceptions **[owner]**: the condition "spool
  lasts until people come" takes over the choice of plates, and the runout advice keeps its usual rule
  (change now when the printer would stand idle longer than `runoutIdleMaxMin`); none of the live
  farm's two exceptions has it set;
- web: stock pages, batch views, swap settings in the location, place and printer dialogs, the shadow
  comparison, "Likely next" from reservations, the hassle field on plates;
- bots: `/free` and `/busy`; the notification kind `deadline_at_risk`.

{15.2} Stays as it is: print blocks, planned visits and the visit forecast, presence, recipients, the
bed check with automatic measurement, the power budget, pre-heat and start costs, start confirmation,
the scheduler switch and its history, the settings `dropInMin`, `clearMaxS`, `spoolChangeMinS`,
`spoolChangeMaxS`, `fullSpoolG`, `runoutIdleMaxMin`, `homeWhileHeating`, `shiftEndAskLeadMin`,
`shiftEndWaitMin`, and the block and bed settings.

{15.3} Changes:

- `api/scheduler-input.ts`: a `PresenceInputs` with presence, recent presence, breaks and the visit
  input splits out of `SchedulerInputs`, for the recipients' shift resolver, the visit routes, visit
  messages, farewells and events;
- `api/print-start.ts`: the scheduled start takes a decision of the new shape; manual starts stop
  building a scheduler plate with hassle; the allocation of a start to batches goes;
- printer storage protects the plate versions the queues hold instead of reservations;
- `routes/printers.ts`: a new printer gets its Manual queue instead of joining "Main";
- parts and colours: their delete no longer checks stock;
- run outcomes and the run tracker stop landing parts in batches and stock;
- the settings page: the Scheduler tab loses the keys that go; the visit keys move to a Visits section;
- the bots' `/status` and the day thread read the new decisions.

## 16. Data and the transition

{16.1} Stock, batches, reservations, person picks, hassle, free hours and the old decision log are
deleted. The farm's regular backup keeps them. **[owner]** The live farm today holds 30 stock lots with
846 movements, 8 batches, 2139 log rows, 2 person picks and 14 hassle plates.

{16.2} Orders keep quantity and progress. The migration that removes batches writes each order's parts
made so far into the order, as a count per part, before it drops the batches. **[owner: keep progress;
my call: how]** A part counts when a complete run put it, good, into one of the order's batches; the
rejects taken back later come off; the count stops at what the order needs with its margin. Boxing and
releasing parts do not change it. If a number comes out wrong, the owner corrects the order by hand;
the migration needs no review of its numbers. **[owner]**

{16.3} The queue "Main" goes. Every location gets the queues of {4.4} and every printer its Manual queue.
The new queues start empty; nobody migrates orders into rows, since the farm lays out plates by hand
today. **[owner]**

{16.4} `schedulerMode` values `on` and `shadow` become `off`. The live farm is at `off` already.

{16.5} The farm runs with the switch off while stages 1 to 4 land, as it does now. Starts by hand keep
working through every stage.

## 17. Stages

Each stage is one implementation plan and one or more pull requests. The owner reviews them one stage at
a time and deploys each when it lands. **[owner]**

**Stage 1. Carve out what stays.** Moves blocks, presence, visits and the visit forecast, print time,
runout advice and the shared types out of `core/src/scheduler/`, splits `PresenceInputs` out of
`SchedulerInputs`, and drives the shift-end question from a timer. Removes nothing a person sees.
Risk: the move touches the visit messages, recipients and farewells, which run the live farm's bots
every day. The existing tests of those must pass unchanged; any test that needs a change is a sign the
move changed behaviour.

**Stage 2. Remove the old scheduler.** Removes decide, dispatch, the loop, the shadow mode, reservations,
person picks, hassle, free hours, `/free` and `/busy`, swap settings, deadline warnings and the old
decision log. Keeps the switch with only "Off", the start dialog, start confirmation and automatic bed
measurement, which stage 5 hands to the player. Risk: automatic bed measurement has no placer between
stages 2 and 5. Either stage 2 keeps the old placement code alive until stage 5, or measurements run
only by hand or forced in between; the stage's plan picks one and says so.

**Stage 3. Remove stock and batches.** Removes lots, movements, batches, allocations to batches, the
stock pages and permissions, and the order queue, priority and batch size. Order progress comes from
runs: the frozen count of {16.2} plus nothing yet, since rows arrive in stage 4. Risk: the migration
drops data and must write the frozen progress before it does. A wrong count is fixed by editing the
order.

**Stage 4. Queues and rows.** Adds queues on locations and printers with conditions, the Manual queues,
rows with variants, targets and colour rules, the queue screen, "Put into queue" with its forecast,
"Put next", and the next row in the start dialog with runs credited to rows. The player is not running
yet; the dialog shows the first fitting row. Risk: the queue screen is the largest new screen and needs
its mockups approved before it is built.

**Stage 5. The scheduler interface and the player.** Adds the `Scheduler` interface, the player of
section 7, the switch position "Simple player", automatic starts on printers in auto, the explanations,
the new decision log and automatic bed measurement in front of a plate. Risk: this stage starts real
printers. It must run against the simulator for a full simulated day and night first, and the owner
switches it on by hand on the live farm.

**Stage 6. Time bars.** Adds the day, week and month bars of {14.2}, with dragging that reorders the
list. Risk: the forecast plays the player forward, so a slow player makes a slow screen. Stages 5 and
6 measure the player and the forecast on simulated farms of 10, 50 and 100 printers. **[owner]**

**Stage 7. Outside schedulers, a scheduler per queue, paused rows.** Opens the scheduler's input and
decisions through the API as {11.6} says, so a scheduler can run outside the server under the checks of
{11.3}. Moves the walk of the queues from the player into the farm, gives every queue its scheduler and
turns the farm switch into "Auto: on | off". Adds registration, the permission `scheduler.decide`, the
forecast in rounds, the example "Longest plate first" and the developer documentation. A second pull
request lets a person pause a queue or a part of it (designed with the owner when that pull request
starts). Planned with the owner on 25 November. Risk: the player's runtime and its walk are rewritten on
a farm that runs on them; with every queue on the player, `tools/player-day` must give the same starts
before and after.

**Stage 8, after modules exist. The player as a module.** Moves the simple player into a module of ADR
0018 once the farm has modules, with nothing a person sees changing. **[owner, 25 November]**

Every stage that changes what a farm owner or operator sees updates `docs/user/` in English and
Ukrainian in the same pull request, as AGENTS.md requires. Pages that change: confirm starts, your day,
the farm overview, the chat bot, presence, printer control, holds and blocks, and the kiosk.

## 18. What is left to the builder

- The exact types of `SchedulerInput` and `SchedulerDecision`, and the shape of the new log.
- Table and column names for queues, conditions, rows, variants and targets, and how a row's number is
  stored.
- How the forecast of {11.2} plays the farm forward, within the rules of section 7.
- How the queue screen and the time bars look, drawn and approved before stages 4 and 6.

## 19. Calls made without the owner

1. A new printer gets only its Manual queue; Day, Night and The rest sit on locations ({4.4}).
2. The printer's Manual queue comes first, then the location's, then the other queues ({4.5}).
3. Variants of a row make the same parts, in any counts ({5.2}).
4. A done row moves to a "Done" list of its queue ({5.6}).
5. Conditions filter plates, and a queue is open when one plate passes ({6.1}).
6. The player plans nothing ahead and reserves no plate ({7.6}).
7. Counts are read from runs, never kept as a counter ({8.2}).
8. Paused orders' rows are skipped; cancelled orders' rows are removed ({9.4}).
9. Order deadlines stay as information; the deadline warnings go ({9.5}).
10. ~~With the switch off, the start dialog still asks the player for a suggestion ({10.2}).~~ The
    owner decided otherwise on 25 November: with the switch off nothing suggests ({11.6c}).
11. "Change the spool first" leaves start confirmation ({10.4}).
12. Automatic bed measurement moves into the player with its rule unchanged ({10.6}).
13. ~~A scheduler without a forecast shows no time bars ({11.2}).~~ The owner made the forecast a
    question of imagined situations each queue's scheduler answers, in rounds of batches, on 25 November
    ({11.6i}).
14. The switch stays behind `scheduler.mode`, for admins and operators ({11.4}).
15. The new decision log keeps 30 days ({12.2}).
16. Order progress before the move is frozen into the order as a count per part ({16.2}).
17. Breaks inside the day do not end today's presence for the conditions ({6.3a}).
18. The player runs once a minute and on block changes, besides ready printers and edits ({7.1}).
19. Printers cleared minutes apart are decided one at a time, with no waiting; the joint choice is only
    for printers ready at the same moment ({7.3a}).
20. Pre-heat before a block's end stays ({7.7}).
21. Runs carry their row and order, so removing rows keeps order progress ({8.5}).
22. "Put into queue" copies the order's colour rule into the rows ({9.3}).
23. Operators get a new `queues.rows` permission; queue structure stays with admins ({11.4a}).
24. A new queue, Manual included, takes the simple player; the queue's own permission chooses its
    scheduler ({11.6b}).
25. A scheduler that answers "nothing" sends the printer on to the next open queue ({11.6b}).
26. A decision request is announced on the event stream and read through the API; both, not one
    ({11.6d}).
27. A request is replaced when the printers at its queues or the input change, and by the minute timer
    when a printer got "nothing" or waits for a person ({11.6d}).
28. The input carries, per asked printer, its candidates in its queue with the result of the hard fits,
    the start checks and the conditions ({11.6e}).
29. The server fills in the queue, order, version, print times and confirmations of an outside
    scheduler's start; its reasons as data are optional; no bed measurement goes in front of it
    ({11.6f}).
30. A start of an outside scheduler that waits for a person follows the player's rule ({11.6f}).
31. An answer to a replaced request still counts for printers that still wait ({11.6f}).
32. The check gains the queue the printer reached, the tags and the colour rule ({11.6g}).
33. Registration binds a scheduler id to one token; `scheduler.decide` holds nothing else; removing a
    scheduler moves its queues to the player ({11.6h}).
34. Single imagined situations (dialog, tiles, previews) get ten seconds, then the list order
    ({11.6i}).
35. Groups and row order are advice the check does not enforce; conditions are enforced ({11.6b}).
36. The setting keeps the name `schedulerMode`, with the values `on` and `off` ({11.6c}).
37. The farm hands a scheduler the queue a printer reached and the queues right after it on the same
    scheduler ({11.6b}).
38. The forecast asks in rounds until nothing new comes up or ten seconds pass, with no fixed number of
    rounds ({11.6i}).
39. A product's pause reaches the rows of orders for it, not hand rows sharing its parts ({11.7a}).
40. Queue pauses follow the queue's own permission; row, part and product pauses take `queues.rows`
    ({11.7c}).
41. A split row takes from what the row has left; a row of several parts splits each by the same share,
    rounded up ({11.7d}).
42. When two material names count as the same, that a link wins over the material, and that a print by hand
    counts for its row by the colour rule alone ({6.5a}).
