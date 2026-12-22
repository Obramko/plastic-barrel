# Unlinking a spool: an empty printer and a spool without tracking

Status: designed with the owner on 10 December 2026. Decisions the owner made are marked **[owner]**.
Calls the designing session made on its own are marked **[my call]** and listed in section 12. The
mockups are in `docs/design/untracked-filament/`; where they and this text differ, the text wins.

## 1. Why

{1.1} A farm keeps leftover spools that Spoolman no longer tracks: ends of spools, spools whose
Spoolman entry was archived or never made. To finish them the owner loads one and clears the
printer's active spool in Fluidd, so Spoolman stops counting what the printer uses against the spool
that was on it. The manager has no button for this. **[owner]**

{1.2} Clearing the spool in Fluidd leaves the printer with "no known filament". The player then
takes any row for it, because a printer without a known filament passes every colour rule
(`player-input.ts`, `takes`). A white leftover can get a red plate. "Repeat" refuses the printer with
"spool unknown", and the spool history closes the stretch as if the printer reported no spool.

{1.3} The manager also cannot tell "nobody chose a spool" from "there is no spool on the printer". A
printer whose spool went to the dryer or to another printer still counts as ready, and a printer in
auto may start a print on an empty nozzle. **[owner]**

## 2. Goals, non-goals, anti-goals

{2.1} Goals:

- A person unlinks the spool from a printer in the manager in one step, at any time, also during a
  print or a pause. **[owner]**
- They say either that the printer is empty, or what is loaded without tracking. **[owner]**
- An empty printer starts nothing, by hand or in auto, and the player says why. **[owner]**
- For a spool without tracking, a list of filament profiles, each with the colours it may be in,
  decides which plates the player sends. **[owner]**
- The panel shows plainly which case the printer is in, and since when. **[owner]**
- Tracking comes back as soon as a spool is chosen anywhere. **[owner]**

{2.2} Non-goals:

- Farms without Spoolman. "Enter the filament" with "I do not know how much is left" already is
  filament without tracking there. **[owner]**
- Printers with several tools (IDEX). Their spools live in the tool macros; unlinking one is a
  separate piece of work, in the backlog. **[owner]**
- Weighing or estimating a leftover. Nothing counts grams while tracking is off. **[owner]**

{2.3} Anti-goals:

- A printer the owner forgot about prints for weeks without tracking and nobody can see it. The panel
  says since when. **[owner]**
- A plate of the wrong colour goes to a printer that finishes leftovers. The list exists for this.
  **[owner]**
- A printer someone emptied on purpose in manual nags in "Needs you". **[owner]**

## 3. Approaches

{3.1} The approaches the designing session weighed for what the player does with a printer whose
spool was cleared. The owner chose the third.

1. Any plate, as after Fluidd today. Nothing to build in the player, but a red plate can go onto a
   white leftover.
2. Keep the material and colour of the spool that came off. One step for the person, but it is
   wrong when the leftover is another colour than the spool unlinked.
3. Ask what is loaded, as a list of filament profiles with colours, any entry passing, the last list
   offered again next time. One more step, but it says what really is on the printer. **[owner]**

{3.2} For the empty printer the designing session found the "filament ran out" mark of the runout
length (F213 design 4.5, `PrinterRuntime.filamentOut`): while it stands every start answers
`no_filament`, and a switched-on sensor that reads filament again clears it. The empty printer works
the same way, set by a person or by a spool leaving for another printer. **[owner]**

## 4. What a printer can hold

{4.1} A printer on a farm with Spoolman is in one of four cases:

- **A spool** (as today): Spoolman's active spool; tracked, with grams and runout advice.
- **No spool chosen** (as today, "has no known filament"): nobody said what is on it. It starts and
  takes any row, as today.
- **Empty** (new): a person said nothing is loaded, or its spool went to another printer. Nothing
  starts on it.
- **Spool not tracked** (new): something is loaded that Spoolman does not count; a list says what.

**[owner]**

## 5. Unlinking

{5.1} "Unlink the spool" («Відв'язати котушку») is a third plain button in the Filament panel's row,
after "Spool replaced" and "Change filament" (`1-button.png`, variant A, with the new name). **[owner]**

{5.2} It opens a dialog titled "Unlink the spool from {printer}" with two choice cards (`ChoiceCards`):
"Printer is empty" («Принтер порожній») and "Spool not tracked" («Котушка без обліку»). The second card
shows the list of section 7 under it (`2-dialog.png`, variant B). The dialog's main button is "Unlink
the spool". **[owner]** for the cards and names, **[my call]** for the main button's words.

{5.3} It may be pressed at any time: idle, heating, printing, paused. Spoolman counts what the printer
uses up to that moment against the spool; after it, against none. **[owner]**

{5.4} The farm clears the printer's active spool through Moonraker (`clearSpool`, already in the
adapter). A printer that already has no active spool skips the clearing. **[my call]**

{5.5} When the clearing fails, because Moonraker or Spoolman does not answer, nothing changes and the
dialog says so: "Could not reach Spoolman through {printer}. Try again in a moment." **[my call]**

{5.6} The panel of a printer with no spool chosen offers the same dialog beside "Choose a spool", under
the name "Empty or not tracked…" («Порожній або без обліку…»), since there is no spool to unlink. This
is how a printer whose spool was cleared in Fluidd gets a list. **[my call]**

{5.7} The farm refuses unlinking on a farm without Spoolman (`spoolman_unconfigured`) and on a printer
whose tool macros hold spools (`several_tools`). The panel does not offer the button there. **[owner]**

## 6. The empty printer

{6.1} An empty printer starts nothing: every start, by hand, "Repeat", a one-off file and the player,
answers `no_filament` ("No filament"), as the "filament ran out" mark does. **[owner]**

{6.2} The player does not count it as ready and explains it: "{printer} is empty: choose a spool or
say what is loaded." The mark of who starts its next print is the person's (`Tools` in `check`).
**[owner]** for the explanation, **[my call]** for the words and the mark.

{6.3} It stands under "Needs you", in "Load filament", only while the printer is in auto: then the
owner expects it to print on. A printer in manual that is empty is so on purpose. **[owner]**

{6.4} It stops being empty when a spool is chosen anywhere (the panel, the start dialog, Fluidd), when
"Spool not tracked" is set, or when a switched-on filament sensor of the printer reads filament. In the
last case the printer has no spool chosen, so it starts again, and the panel asks for a spool.
**[owner]**

{6.5} When a spool chosen for another printer is taken from this one (`Farm.setSpool` with
`takeFromPrinterId`), this printer becomes empty. **[owner]**

{6.6} The panel of an empty printer: a line with an icon, "Empty since 10 Dec, 14:20"
(«Порожній з 10.12, 14:20»), the buttons "Choose a spool" (brass) and "Spool not tracked", which
opens the dialog on the second card. **[my call]**, following `3-panel.png` variant B.

{6.7} The mark is kept on the printer across a restart of the manager, with the time it was set and
how (`by_hand` or `taken`). **[my call]**

## 7. What a person says is loaded without tracking

{7.1} An entry is a filament profile from the slicer (the farm's filament profiles, `FilamentProfile`)
and a set of the farm's named colours. An empty set means any colour of that profile. **[owner]**

{7.2} The list holds one or more entries, at most one per profile. A plate fits the printer when at
least one entry fits it (section 8). **[owner]**

{7.3} A profile is chosen in two steps: first the material, then the profiles of that material. With
one material only, the profiles show at once. **[owner]**

{7.4} The dialog offers the filament profiles of the printer's printer profile. A printer without a
printer profile gets every filament profile. **[my call]**

{7.5} Under a chosen profile the dialog lists the named colours of the filaments linked to that
profile, as checkboxes. A profile whose linked filaments have no named colour shows only the line
"No ticks: any colour". **[owner]** for the checkboxes, **[my call]** for which colours are listed.

{7.6} The dialog opens with the list the printer had last time. A printer that never had one starts
with one entry built from the spool being unlinked: the first filament profile of the printer's
profile linked to the spool's filament, ticked with the spool's named colour. With no such profile the
list starts empty, with "Add a profile". **[owner]** for the last list, **[my call]** for the first one.

{7.7} While tracking is off, the panel's "Change the list" opens the same dialog on the second card,
with the current list. Saving it replaces the list; the time tracking went off stays. **[owner]**

{7.8} Tracking comes back when a spool is chosen anywhere: "Choose a spool" in the panel, the spool
picker of the start dialog, or a spool set in Fluidd, which the printer reports. The list leaves the
printer and stays as its last list. **[owner]**

{7.9} The printer reporting no active spool while the printer is empty or without tracking changes
nothing: it is the echo of the farm's own clearing, or someone cleared it again in Fluidd. **[my call]**

## 8. The player and a spool without tracking

{8.1} For a printer without tracking, a row fits when one entry of the list fits it. An entry's
filaments are the Spoolman filaments linked to its profile; with colours ticked, only those whose
named colour is ticked. The entry fits the row when one of those filaments passes the row's colour
rules the way a loaded spool's filament passes them today (`orderAccepts` with that one filament).
**[owner]** for the rule, **[my call]** for testing filament by filament.

{8.2} An entry with no filament left after the colours are applied counts as an unknown filament: it
fits a row only when every rule of the row takes any colour. **[my call]**

{8.3} The player compares the plate's filament profile with the list, by the rule for a known spool
(scheduler rethink spec {6.5a}). Example: Mittens has "Tabby PETG 18 September" on its list.

| The plate's profile | What the player does |
|---|---|
| Tabby PETG 18 September, or a profile that shares a linked filament with it | starts the plate |
| Whiskers PETG, not on the list | takes the plate and waits for a person |
| Cat PLA | does not take the plate |

With several entries the best one counts, among those that pass the row's colour rules. A profile that is on
the list starts even without any links. The confirmation of the second case has **Confirm start** and links
nothing, because the farm does not know which filament is on the printer; adding Whiskers PETG to the list
makes such plates start by themselves. **[owner, 22 December: the same rule, by the list; before, only the
rows' colour rules decided]**

{8.4} Such a printer has no runout period and no runout advice: no "Nearly empty", no "Change the spool
now", no "Leave the spool on". A leftover that runs out pauses the print on the filament sensor and the
printer goes to "Needs you", "Load filament", as after any runout. **[owner]**

{8.5} A print that paused for a runout on a printer without tracking and prints on asks "Filament ran
out. Same filament loaded?", unless the list changed or a spool was chosen since the pause began. The
question shows where "Spool replaced?" shows: the Filament panel, "Needs you" on the Farm page and the
bot. The answers are "Yes" (the list stays), "Change the list" (saving the dialog answers it) and
"Choose a spool" (tracking comes back, which answers it); the bot offers "Yes" and points to the app
for the other two. It is the notification "Spool replaced?" (`spool_replaced_question`) about no spool,
worded for a printer without tracking, so its routing and closing stay as they are. **[owner]** for
asking, **[my call]** for reusing the notification.

{8.6} The printer's grouping key (`kind`) includes the list, so two printers with different lists are
never grouped. "Nothing fits its …" explanations name the list's profiles. **[my call]**

## 9. Starts by hand

{9.1} "Repeat" on a printer without tracking works when the plate's filament profile is one of the
list's profiles; otherwise it refuses with a new reason, "The plate's filament profile is not on
{printer}'s list". Colours are not checked: the plate already printed on this printer. Nothing warns
that the filament may run short. **[owner]** This matches "Repeat" with a known spool today, which
checks that the spool's filament is linked to the plate's profile and checks no colour rule.

{9.2} A one-off start with spool checks follows the same rule. **[my call]**

{9.3} The start dialog's Filament block shows "Not tracked:" and the list in place of the spool, with
"Other spool", which chooses a spool and so turns tracking back on. It refuses nothing because of the
list. For an empty printer it shows "Empty" and the start is refused as in 6.1, with "Other spool" to
choose one. **[owner]** for the list, **[my call]** for the empty case.

## 10. What people see elsewhere

{10.1} The Filament panel of a printer without tracking (`3-panel.png`, variant B): no chip in the
title; a line with an icon, "Tracking off since 10 Dec, 14:20"; the list, one line per profile with its
colours as swatches and names, or "any colour"; the meta line "Nothing counts grams; no warnings about
the spool running out."; the buttons "Choose a spool" (brass) and "Change the list". **[owner]**

{10.2} The farm page's printer table shows "empty" or "not tracked" in the filament column. **[my call]**

{10.3} The bot's start confirmation for a plate with unmapped filament names the list where it would
name the spool. The OrcaSlicer plugin's printer list and the visit messages treat a printer without
tracking as one with no known filament, as today. **[my call]**

{10.4} The spool history (printer's History tab, "Spools") gets a line "Not tracked" with the list and
its time span. A spool unlinked ends with "unlinked". Changing the list while tracking is off updates
the open line; no new line starts. The line closes when a spool is chosen, with that spool's cause. An
empty printer has no line, as a printer whose spool was cleared has none today. **[owner]** for the
list line, **[my call]** for the empty case.

## 11. Data and API

{11.1} `printers.untracked_filament` (jsonb, null unless without tracking): `{ since, changedAt,
entries }`, an entry `{ filamentProfileId, namedColourIds }`, `changedAt` when the list was last saved
(8.5). `printers.untracked_filament_last` (jsonb, null until the first list): the entries alone.
The empty mark is part of the printer runtime, beside the "filament ran out" mark:
`printers.empty_since` (timestamptz), `printers.empty_by` (`by_hand`, `taken`), both null unless empty,
and `printers.empty_sensor_seen` (whether a switched-on sensor has read no filament since the mark; only
then does a sensor reading filament clear it, so filament left in the sensor when the mark was set does
not clear it at once). At most one of the empty mark and the list is set. **[my call]**

{11.2} `printer_spool_history` gets `untracked` (jsonb, the entries) for a stretch without tracking,
which has neither a spool nor a filament entered by hand; the check on the columns becomes "exactly one
of spool, filament entered by hand, untracked". A new cause, `unlinked`, ends the unlinked spool's
stretch and starts the untracked one. **[my call]**

{11.3} The printer view carries `untracked: { since, entries } | null`, `untrackedLast: entries | null`
and `empty: { since, by } | null`; the web app names profiles and colours from the lists it already
loads. `spool` stays null in both cases. **[my call]**

{11.4} `PUT /api/printers/{id}/loaded` with `{ kind: 'empty' }` or `{ kind: 'untracked', entries }`
unlinks the spool when there is one and sets the case; with `untracked` on a printer already without
tracking it replaces the list. It needs `printers.operate`, answers with the printer view, and refuses
an empty list, a profile or colour the farm does not know, a repeated profile, and the cases of 5.5 and
5.7. **[my call]**

## 12. Documentation

{12.1} `docs/user/en/daily-work/spools.md` and its Ukrainian twin get a section on unlinking a spool:
an empty printer and finishing leftovers without tracking. The shot `spool-question` is retaken (its
row gains the button), and new shots show the dialog and the panel without tracking. **[my call]**

## 13. Calls made without the owner

- 5.2: the dialog's main button is "Unlink the spool".
- 5.4, 5.5: a printer without an active spool skips the clearing; a failed clearing changes nothing.
- 5.6: the no-spool panel opens the dialog as "Empty or not tracked…".
- 6.2: the empty printer's explanation words and its start mark.
- 6.6, 6.7: the empty panel; the mark survives a restart.
- 7.4, 7.5, 7.6: which profiles and colours the dialog offers, and the first list.
- 7.9: a report of no spool while empty or without tracking changes nothing.
- 8.1, 8.2, 8.3: entries are tested filament by filament; an empty entry is an unknown filament; the
  player checks no more than with a known spool.
- 8.5: the runout question reuses the "Spool replaced?" notification.
- 8.6: the list is part of the grouping key and of the explanations.
- 9.2, 9.3: a one-off start follows "Repeat"; the start dialog's empty case.
- 10.2, 10.3, 10.4: the farm table, the bot's confirmation, the history of an empty printer.
- Sections 11 and 12.
