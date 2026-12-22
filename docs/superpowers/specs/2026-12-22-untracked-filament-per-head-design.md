# Untracked filament on a printer with several heads

Status: written on 22 December 2026 from the owner's backlog item of 10 December, without a design
interview. It extends `2026-12-10-untracked-filament-design.md` ("the one-tool design"), whose owner
decisions hold here: the list is a filament profile with optional colours and any entry passes, the last
list is offered again, it works during a print, runout warnings go off, and tracking returns when a spool
is chosen anywhere. Everything else below was decided by the building session.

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
the list of its head; otherwise `not_on_list`. A plate for several tools still needs a person
(`several_tools`).

{5.3} The start dialog shows a line per head the plate uses. A head without tracking shows "Not tracked:"
and its list, an empty head shows "Empty". Picking a spool for such a head puts the spool on the head when
the print starts, which brings tracking back. A run records no spool for a head without tracking.

## 6. The scheduler

{6.1} A one-slot plate is matched against its head: the spool, or the list of a head without tracking by
the rules of the one-tool design 8.1 to 8.3. A plate for T1 and a plate for T0 of the same row can get
different answers, so the player asks per plate.

{6.2} A plate for several tools is not taken while one of its heads is empty or without tracking. With
every head tracked the player treats it as before; planning by a spool per head is a separate item.

{6.3} An empty head keeps the plates that use it from starting; the other head's plates go on. The
explanation of "nothing fits" names each head: "T0 Tabby PLA (white); T1 orange PLA".

{6.4} The runout period and the running-out warning come from the head that prints. A head without
tracking has neither. After a runout on it the farm asks "Same filament loaded?" about that head; saving
its list or choosing a spool for it answers the question.

## 7. What people see

- Printer page and kiosk: the block per head of 2.1. Both use the same panel.
- Farm table: the filament column names each head: "T0 not tracked", "T1 orange PLA 640 g".
- Printer tile: unchanged, the active spool's label. Nothing when the active head is empty or not
  tracked.
- History tab: a line per head as before, with "Not tracked" lines on a head.
- Spool picker: a spool on any head shows as being on that printer.
- "Needs you": "Load filament" only when every head is empty, in auto.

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

- A two-colour part printed by both heads, a separate item.
- Charging each head's use to its own spool. Moonraker's one active spool stays the only counter: when
  the printer's `T<n>` macros do not switch it, a head without tracking may be charged to the other
  head's spool.
- An empty head does not clear when a filament sensor reads filament, because the farm cannot tell which
  head a sensor belongs to. Choosing a spool or a list clears it.
