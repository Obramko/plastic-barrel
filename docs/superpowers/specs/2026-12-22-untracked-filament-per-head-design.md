# Untracked filament on a printer with several heads

Status: written on 22 December 2026 from the owner's backlog item of 10 December, without a design
interview. It extends `2026-12-10-untracked-filament-design.md` ("the one-tool design"), whose owner
decisions hold here: the list is a filament profile with optional colours and any entry passes, the last
list is offered again, it works during a print, runout warnings go off, and tracking returns when a spool
is chosen anywhere. Everything else below was decided by the building session.

Changed on 22 December 2026, the owner's decision: a plate several heads print behaves as a plate on a
printer with one head does. Section 10 holds the rule. It replaces what 5.2 and 6.2 said of such plates
and the rule of the M2b spec 6.2 that only a person says which spool feeds which tool.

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

{8.1} Table `printer_tools`, a row per head: `printer_id`, `tool`, `spool_id` (last reported),
`untracked`, `untracked_last`, `empty_since`, `empty_by`. At most one of spool, list and empty mark is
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
- An empty head does not clear when a filament sensor reads filament, because the farm cannot tell which
  head a sensor belongs to. Choosing a spool or a list clears it.
- A printer that lists no `T<n>` macros tells the farm one spool. A plate for several tools on it stays as
  it was: the player goes by that spool, and "Repeat" and a one-off start refuse with `several_tools`.
- The player does not compare a loaded spool with the filaments linked to the plate's profile, on one head
  or on several (one-tool design 8.3).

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

{10.5} Each tracked head has its own runout period, from its spool and the grams of its slots. The one that
begins first is the plate's: the queue condition "the spool lasts" reads it, and the running-out warning
during the print shows it with the head's name, whichever head prints at that moment.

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

{10.8} API, all of it added to what is there:

- a decision's `nothing` gets `emptyTools`, the empty heads of 10.3, and its `spool` names only the heads of
  10.4;
- a start's details get `loadedTools`, `[{ tool, spool, untracked }]`, for a plate that several heads print,
  where `loadedSpool` is null; `unmappedSlots` entries get `tool`;
- a repeat that did not start gets `tools`, `[{ tool, reasons }]`, beside the plain codes of `reasons`; the
  notification's reason carries the head as `not_on_list@1`.
