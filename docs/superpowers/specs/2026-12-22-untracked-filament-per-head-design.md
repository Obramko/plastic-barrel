# Untracked filament on a printer with several heads

Status: written on 22 December 2026 from the owner's backlog item of 10 December, without a design
interview. It extends `2026-12-10-untracked-filament-design.md` ("the one-tool design"), whose owner
decisions hold here: the list is a filament profile with optional colours and any entry passes, the last
list is offered again, it works during a print, runout warnings go off, and tracking returns when a spool
is chosen anywhere. Everything else below was decided by the building session.

Changed on 22 December 2026, the owner's decision: a plate several heads print behaves as a plate on a
printer with one head does. Section 10 holds the rule. It replaces what 5.2 and 6.2 said of such plates
and the rule of the M2b spec 6.2 that only a person says which spool feeds which tool. The owner settled
five open points the same day: 10.3, 10.5, 10.7, 10.9 and section 11.

Example: Tiger is an IDEX printer with heads T0 and T1. T0 finishes a leftover white spool that Spoolman
does not know; T1 has orange spool 57.

## 1. Where a head's spool lives

{1.1} Moonraker has one active spool per printer. Which spool is on which head is a convention of Fluidd
and Mainsail: the `spool_id` variable of the macro `T<n>`, copied to the saved variable
`t<n>__spool_id` when the printer has `[save_variables]`. The farm reads the variable first and the saved
value when the variable holds none.

{1.2} A real IDEX configuration (read, never written) has `variable_spool_id: None` on `T0` and `T1`,
saved values for both, and no macro that restores the variables after a restart. After a restart its
variables are `None` and the saved values are the only record. Clearing the variable alone would bring
the old spool back, so taking a spool off clears both.

{1.3} A printer has heads for this design when it lists `T<n>` macros. One without them stays with the
one-tool design.

## 2. Taking a spool off a head

{2.1} The Filament panel of a printer with heads has a block per head, "T0" and "T1", each with its own
state and buttons: "Change filament" and "Unlink the spool" with a spool on, "Choose a spool" and "Empty
or not tracked…" without one. The dialog is the one-tool dialog, titled for the head: "Unlink the spool
from Tiger T0". It offers "T0 is empty" and "Spool not tracked" with the list. A farm without Spoolman
keeps one filament per printer, entered by hand, so its panel has no blocks per head.

{2.2} The farm sends one script: the saved variable to `None`, then the macro's variable to `None`, as
Fluidd does. It then reads the head back. When the head is the printer's active one, or its spool is the
active spool, the farm also clears Moonraker's active spool.

{2.3} Each head has its own mark, `untracked` or `empty`, and its own last list. Tiger's T0 can be without
tracking while T1 keeps spool 57 with its grams and warnings.

{2.4} It works while the printer prints. Klipper runs the script between two lines of the file. A
command that holds Klipper up, such as heating the bed, holds the script up too; when it does not answer
in time nothing is marked, and the dialog says to try again.

{2.5} Tracking returns to a head when its macro reports a spool, whoever set it: Fluidd, Mainsail, the
farm's panel or the start dialog. The farm subscribes to the macros' `spool_id` and to the saved
variables, so a spool chosen in Fluidd ends the mark at once. An active spool set in Fluidd without
naming a tool belongs to the active head, unless it is another head's spool, which a tool change makes
active.

{2.5a} Added on 28 December 2026. Such a spool is only in Moonraker: the head's macro and saved variable
still name the old one, and the farm does not write to the printer because of an event. So the farm keeps
two things for a head: the spool on it and the spool the printer last named for it.

- A report that names the same spool as before changes nothing. This holds after a reconnect, a Klipper
  restart and a farm restart. A report that names another one wins.
- When a tool change makes the old, still named spool active, the head keeps the new one. Moonraker then
  charges the old spool until a person chooses the new one in the farm, which writes the macro. The print
  records no spool change. When the old spool becomes active right after the head's own, a person chose it
  again.
- Clearing the active spool leaves the spool on the head, since a tool change can clear it too. The spool
  goes only from a head for which the printer names none.
- After a change while the farm was off, a new value in the macro counts first, then an active spool that
  differs from the one the farm last saw. It goes on the head that is active when the farm is back.

{2.6} Choosing a spool for a head in the farm writes the same two values and, for the active head,
Moonraker's active spool. A spool on another head of the printer moves: the head it leaves is empty.
"Spool replaced" and other changes that name no head go to the active head.

## 3. Macros that cannot hold an empty spool

{3.1} A `T<n>` macro without a `spool_id` variable and without a saved value keeps no spool, so there is
nothing to clear. The head can be marked empty or not tracked. Choosing a spool for it works while it is
the active head, through Moonraker's active spool; otherwise the farm refuses with
`tool_keeps_no_spool` and names the missing variable.

{3.2} When the head still reports a spool after the script, for example because the printer's own macro
puts it back, the farm marks nothing and refuses with `tool_spool_kept`: "T0 of Tiger still names spool
57. Clear it on the printer." The farm decides this by reading the value back and never from a macro's
or a model's name.

{3.3} No printer is known that needs another value than `None`, such as 0, for "no spool". If one turns
up, it gets a quirk checkbox like the others (`docs/history/lessons/quirks-opt-in.md`). Until then such a
printer gets the refusal of 3.2.

## 4. Which heads a plate uses

{4.1} A slot fed by a tool prints with the head of its number. A plate whose slots change at pauses or
through a unit prints with T0.

{4.2} In copy and mirror mode both heads print the one slot of the file, so both must suit the plate: the
list of a head without tracking is checked against the same slot, and one empty head stops the plate. The
farm starts no copy or mirror plate yet (IDEX design, phase 2), so only the shared function knows this
rule and the refusal `copy_mode` still comes first.

{4.3} A copy print started at the printer uses filament from both heads while Moonraker charges the
active spool alone (IDEX design 11.3). A mark on either head changes nothing about that. A runout question
is about the active head, T0 in these modes, because the farm does not know which sensor belongs to which
head.

## 5. Starts by hand

{5.1} Starts on a printer with heads read the heads the plate uses, also for a plate with one slot. An
empty head refuses with `no_filament` only the plates that use it. When every head is empty the printer
is empty, with everything the one-tool design says of that.

{5.2} "Repeat" and a one-off start with spool checks pass a one-slot plate when its filament profile is on
the list of its head; otherwise `not_on_list`. A plate for several heads follows 10.6.

{5.3} The start dialog shows a line per head the plate uses. A head without tracking shows "Not tracked:"
and its list, an empty head shows "Empty". Picking a spool for such a head puts the spool on the head when
the print starts, which brings tracking back. A run records no spool for a head without tracking.

{5.4} Added on 30 December 2026, the owner's decision: a spool picked for a head that holds another one goes
on that head too, by the rule of 2.6, before the print starts. Until then only the run named it, so Moonraker
charged the old spool and the head kept showing it. Example: T1 has orange, a person starts "Two-colour mice"
with green for T1, and T1's macro names green from then on.

- A spool the head holds already is not written again.
- When the printer does not take the spool, nothing starts and the answer says why.
- A macro that cannot keep a spool (3.1) does not stop the start: the run alone names the spool, as before.
- A spool named for two heads goes on neither, because putting it on one takes it off the other. The run
  records it for both.

## 6. The scheduler

{6.1} A one-slot plate is matched against its head: the spool, or the list of a head without tracking by
the rules of the one-tool design 8.1 to 8.3. A plate for T1 and a plate for T0 of the same row can get
different answers, so the player asks per plate.

{6.2} A plate for several heads is judged head by head (10.2).

{6.3} An empty head keeps the plates that use it from starting; the other head's plates go on. The
explanation of "nothing fits" names the heads that did not fit (10.4).

{6.4} The runout period and the running-out warning come from the heads that print; with several, the
earliest counts (10.5). A head without tracking has neither. After a runout on it the farm asks "Same
filament loaded?" about that head; saving its list or choosing a spool for it answers the question.

## 7. What people see

- Printer page and kiosk: the block per head of 2.1. Both use the same panel.
- Farm table: the filament column names each head: "T0 not tracked", "T1 orange PLA 640 g".
- Printer tile: unchanged, the active spool's label. Nothing when the active head is empty or not
  tracked.
- History tab: a line per head as before, with "Not tracked" lines on a head.
- Spool picker: a spool on any head shows as being on that printer.
- "Needs you": "Load filament" when every head is empty, or when an empty head keeps a plate of the
  queues from starting and the printer starts nothing else (10.3). In auto only.

## 8. Data and API

{8.1} Table `printer_tools`, a row per head: `printer_id`, `tool`, `spool_id` (on the head),
`reported_spool_id` (last named by the printer, 2.5a), `untracked`, `untracked_last`, `empty_since`, `empty_by`. At most one of spool, list and empty mark is
set. The rows let the farm show the heads of a printer that is off after the server restarts.

{8.2} The printer view gets `tools`: `[{ tool, spool, untracked, untrackedLast, empty }]`, empty for a
printer without heads. `empty` of the printer is set when every head is empty.

{8.3} `PUT /api/printers/{id}/loaded` and the spool form of `PUT /api/printers/{id}/filament` take an
optional `tool`. On a printer with heads `loaded` without `tool` answers 409 `several_tools`; a tool the
printer does not have answers 409 `no_such_tool`.

{8.4} The write guard lets two new lines through: `SAVE_VARIABLE VARIABLE=t<n>__spool_id` and
`SET_GCODE_VARIABLE MACRO=T<n> VARIABLE=spool_id`, for a macro the printer lists and a value that is a
positive whole number or `None`.

## 9. Not covered

- Charging each head's use to its own spool. Moonraker's one active spool stays the only counter: when
  the printer's `T<n>` macros do not switch it, a head without tracking may be charged to the other
  head's spool.
- A filament sensor whose head nobody named (section 11). It speaks for the whole printer, as before: while
  it reads none nothing starts, and it does not clear an empty head.
- A printer that lists no `T<n>` macros tells the farm one spool. A plate for several tools on it stays as
  it was: the player goes by that spool, and "Repeat" and a one-off start refuse with `several_tools`.
- Until 22 December the player did not compare a loaded spool with the filaments linked to the plate's
  profile. It does now, for each head by the slot it begins with (scheduler rethink spec {6.5a}, one-tool
  design {8.3}).

## 10. Plates that several heads print

Example: "Two-colour mice" has handles on slot 0 and ears on slot 1. On Tiger T0 prints the handles and T1
the ears.

{10.1} Each head is judged on its own, by the rule a printer with one head uses for its only spool, against
the slots it prints (4.1). A slot the file uses no filament of is not judged. The plate starts when every
head it uses passes. One head behaves as a printer with one head, so nothing changes for plates that one
head prints, nor for plates that change filament at a pause or through a unit: T0 prints those. Copy and
mirror plates are still refused with `copy_mode`.

{10.2} The player asks each head about the row's colour rules for the roles its slots print:

- A tracked spool must pass all of them.
- A head without tracking passes when one filament of its list passes all of them (one-tool design 8.1,
  8.2). The player then starts the plate by itself.
- A head with no known filament, neither chosen nor marked, takes any row.
- An empty head takes nothing.

A row can have rules for roles the plate does not print. With several heads those are left out, because no
head of the plate prints them. All of this is one function per head, so a rule about the plate's profile
could be added to it for one head and for several at once.

{10.3} An empty head the plate uses refuses every start with `no_filament`. When the player starts nothing on
a printer in auto and an empty head was among the reasons, the printer stands under "Needs you", in "Load
filament", since the head was marked. While the other head has plates to print, nobody is asked to fill it.

{10.4} "Nothing fits" names the heads that did not take a plate, with what is on each: "Nothing in Tiger's
queues fits its T1 orange PLA." An empty one reads "T1 is empty". Heads that would have taken their part are
not named. "Repeat" that did not start says the head before each reason about filament: "T1: the plate's
filament profile is not on the printer's list". So does the line of the visit message about "Cleared,
repeat".

{10.5} Each tracked head has its own runout period, from its spool and the grams of its slots. The queue
condition "Spool lasts until people come" holds when every one of them falls while people are there: T0
running out at 19:00 with people around does not excuse T1 running out at 02:00 with nobody. The
running-out warning during the print shows the period that begins first, with the head's name, whichever
head prints at that moment.

{10.6} "Repeat" and a one-off start with spool checks pass when every head passes what a one-slot plate has
to pass: the spool is known (`spool_unknown`), its filament is linked to the profile of the slot
(`not_linked`), it lasts or the advice is to use it up (`may_run_short`), and for a head without tracking the
profile is on its list (`not_on_list`). A file sliced for two heads that prints with one of them is a
plate of one head here too. The run records the spool of each head, none for a head without tracking.

{10.7} A start that waits because a slot's filament profile is linked to no filament shows what is on the
head of that slot. "Save this compatibility" links the profile to the filament on that head. A head
without tracking, or with a spool entered by hand, links nothing, as on one head. A slot the file uses no
filament of asks for no confirmation. This holds for a plate that only T1 prints too: until now its profile
was linked to the active spool, which can be T0's.

For a plate that changes filament at a pause, "Save this compatibility" links the profile the print begins
with and no other, on one head too. The later filaments are not on the printer yet. Until now the chat bot
linked all of them to the first spool. Their profiles stay without links, so the next start asks again.
Links already saved stay.

{10.8} API, all of it added to what is there:

- a decision's `nothing` gets `emptyTools`, the empty heads of 10.3, and its `spool` names only the heads of
  10.4;
- a start's details get `loadedTools`, `[{ tool, spool, untracked }]`, for a plate that several heads print,
  where `loadedSpool` is null; `unmappedSlots` entries get `tool`;
- a repeat that did not start gets `tools`, `[{ tool, reasons }]`, beside the plain codes of `reasons`; the
  notification's reason carries the head as `not_on_list@1`.

{10.9} A print started at the printer, from a file the farm knows, records the spool of each head its slots
use, as a start from the farm does. A file the farm does not know keeps the active spool alone, since
nothing says which heads it uses.

{10.10} Added on 30 December 2026. A printer's `T<n>` macros can switch the active spool at every tool change.
A run therefore records a spool change by the head the active spool is on, for the slot that head prints. The
news of the spool and of the head may come in either order.

- A head that comes back with the spool its slot has already is a tool change and records nothing.
- A spool changed on T1 while T0 prints is recorded once, for T1's slot, when T1 starts to print with it.
- With the same spool on both heads the active head counts.
- A file the farm does not know has one slot. It follows the head that was active when the run began, so a
  spool changed on the other head is not recorded.

## 11. Which head a filament sensor watches

Example: each head of Tiger has a sensor. T1 is empty and its sensor reads no filament. Nothing started on
Tiger until now, not even a plate that T0 prints alone.

{11.1} The printer's settings list its filament sensors with a choice for each: a head, or "Whole printer".
"Whole printer" is the default and what every sensor is today. The choice shows only on a printer with
`T<n>` macros and is part of editing the printer. Klipper does not say which head a sensor watches and the
farm does not guess from its name. A choice for a sensor the printer no longer lists is kept, so it is
there when the printer comes back online.

{11.2} The sensor of a head does for that head what a sensor does for a printer with one:

- while it is on and reads none, plates that use the head are refused with `no_filament` and the player
  passes them over as for an empty head (10.2 to 10.4). Plates of the other head go on;
- it ends the "Empty" mark of its head once it has read none and then filament;
- when a print goes on after a runout and ends, the head it ran out on needs filament, and only that head;
- a paused print is "Paused, no filament" by the sensors of the active head and those of the whole printer.
  The farm judges the cause of a pause the same way, so an empty T1 does not make a runout of a pause a
  person asked for while T0 prints.

A runout that no sensor watches any more, because the choice changed after it, ends when all sensors of
the printer read filament.

A start with no plate chosen yet is refused for want of filament when no head has any.

{11.3} API and data: `printers.sensor_tools`, a map from the sensor's name to its head;
`printers.filament_out_tool`; `printer_tools.empty_sensor_seen`. The printer view gets `sensorTools`, and
`PATCH /api/printers/{id}` takes it. A head the printer does not have answers 409 `no_such_tool`.
