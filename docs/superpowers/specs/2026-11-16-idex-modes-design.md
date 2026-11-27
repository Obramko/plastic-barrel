# Printers with several modes (IDEX copy and mirror): design

Status: designed with the owner on 2026-11-16 (backlog F183). The catalog part (sections 3, 4, 5 and
10.1-10.2) was built on 2026-11-27; the rest follows the plan's phases after the scheduler rethink. One
IDEX printer becomes one printer model with a profile per mode. A copy or mirror plate yields a set of
parts per head, the farm starts such plates by hand and by the scheduler, and it refuses to start a
normal plate on a printer left in copy or mirror mode.

Decisions the owner made are marked **[owner]**. Values he did not rule on are marked **[default]** and
listed in section 12.

Related designs: the main design (`2026-10-25-farm-manager-design.md`, 3.2a-3.2b printer models and
profiles, 3.8 plates, 4.12 the printer database import), M2b files and printing
(`2026-10-31-m2b-files-printing-design.md`, decision 9 and section 6.3, which refuse copy and mirror
files today), and the research note `docs/research/moonraker-multi-tool-spools.md` (section 2.3, IDEX).

## 1. The problem

{1.1} An IDEX printer has two print heads that move on their own carriages along one X axis. It prints
in one of three modes:

| Mode | What the heads do | Print area of a 500 mm bed |
|---|---|---|
| Single | One head prints; the other parks or takes over at a tool change. | the whole bed, 500 × 500 |
| Copy | Both heads print the same moves side by side. | a strip 250 mm wide in the middle |
| Mirror | The second head prints the first head's moves mirrored in X. | a narrower strip still |

{1.2} OrcaSlicer describes each mode as a printer model of its own. A vendor's IDEX printer comes as
three models: "Whiskers Works Cat Tower 500", "Whiskers Works Cat Tower 500 COPY MODE" and
"Whiskers Works Cat Tower 500 MIRROR MODE", each with presets for its nozzles (0.4, 0.5, 0.6, 0.8). The
copy and mirror presets have the narrower print area and start their G-code with a macro that switches
the mode (`IDEX_COPY` or `IDEX_MIRROR`) before `START_PRINT`. The firmware's macros switch the printer
back to single mode when a print completes.

{1.3} The farm's import (main design 4.12) takes each OrcaSlicer model as a farm model. The owner's
IDEX printer is now two printer models on the farm, although it is one machine. A printer has one
profile (3.2b) and prints only plates of that profile (I21), so a printer bound to the single-mode
profile can never be given a copy plate.

{1.4} M2b refuses files that set copy or mirror mode (its decision 9). The file reader looks only for
`SET_DUAL_CARRIAGE … MODE=COPY|MIRROR`, not for the macros OrcaSlicer's presets call, so a copy file
from those presets passes as an ordinary file and the farm counts half the parts it gives.

Example used below. Tiger is an IDEX printer of the model "Whiskers Works Cat Tower 500" with 0.4 mm
nozzles. A copy plate holds four laser mice on the left half of the strip; one print gives four mice
from each head, eight in all.

## 2. Which modes

{2.1} The farm supports single, copy and mirror. The owner prints in single and copy mode; mirror comes
with them because it differs from copy only in what the second head's parts are (section 6).
**[owner]**

{2.2} A single-mode plate with both heads as two tools (`T0` and `T1`, two colours or two materials)
stays as M2b left it: a person starts it by hand, and the scheduler leaves it alone. Planning with a
spool per tool is backlog item 12.4ay. **[default]**

## 3. A mode is a printer profile

{3.1} A mode is a printer profile of the printer's one model. Tiger's model "Whiskers Works Cat Tower
500" has the profiles "… 0.4 nozzle", "… COPY MODE 0.4 nozzle" and "… MIRROR MODE 0.4 nozzle". **[owner]**
The owner chose this over a separate mode inside a profile, because plates, slicer addresses, slicer
project links and filament profiles all hang off a profile already, and every OrcaSlicer preset stays one
farm profile.

{3.2} A profile gets a mode: `single` (the default), `copy` or `mirror`. A copy or mirror profile has
its own bed, the strip its OrcaSlicer preset gives, through the profile's own bed that 3.2b already
allows.

{3.3} A printer is still bound to one profile, a single-mode one. A copy or mirror profile cannot be a
printer's profile. **[default]**

{3.4} A printer prints the plates of its own profile and of its mode profiles: the copy and mirror
profiles of the same model whose nozzle variant and nozzle diameters equal its profile's. The farm works
this out; nobody sets it per printer. Tiger, bound to "… 0.4 nozzle", prints plates of "… COPY MODE 0.4
nozzle" and "… MIRROR MODE 0.4 nozzle", and no plate of "… COPY MODE 0.6 nozzle". **[owner]**

{3.5} This one rule replaces "the plate's profile is the printer's" everywhere it is checked: the
scheduler's candidates, the start checks of a manual start, the printers a one-off file may go to and
the printers a plate's files are distributed to. **[default]**

{3.6} A profile made by hand gets its mode in the profile dialog, next to the nozzle fields: "Mode:
Single / Copy / Mirror". Changing the mode of a profile that has plates is refused, as a change of the
model is today: the plates were sliced for that mode. **[default]**

## 4. Import from OrcaSlicer

{4.1} The import folds mode models into their single-mode model. An OrcaSlicer model whose name is
another model's name of the same vendor followed by " COPY MODE" or " MIRROR MODE" (in any case) is a
mode model. Its presets are imported as profiles of the single-mode model, with mode `copy` or
`mirror`, their own bed, and their OrcaSlicer model name kept in the profile's source reference.
**[default]**

{4.2} The catalog picker lists only the single-mode model. Picking it with a nozzle variant imports that
variant's single, copy and mirror presets that the source has. The preview counts the mode profiles with
the rest.

{4.3} A mode model without a single-mode model in its vendor is imported as before, as a model of its
own. Its profiles still get their mode from the name, so a later import of the single-mode model folds
them in.

{4.4} Folding what is already stored. When the import stores a single-mode model, it looks for stored
mode models of the same source and vendor whose names fold into it. It moves their profiles to it (a
profile keeps its id, so plates, slicer addresses, project links and filament profiles stay with it),
sets the profiles' mode and own bed, and deletes the empty mode model, releasing its picture. Its light
descriptors and settings overrides move to the single-mode model when that has none of the same kind,
and are dropped otherwise. **[default]**

{4.5} A printer bound to a profile that becomes a copy or mirror profile is moved to the single-mode
profile of the same nozzle when there is one, and keeps the old profile with a "needs a profile" note on
its page when there is none.

{4.6} The farm's own data is folded once by a migration with the same rule, so the two models the owner
imported on 26 October 2026 become one model with two profiles without waiting for the next import. On
16 November 2026 no printer, plate, slicer address or project link uses either profile, so nothing else
moves. The owner asked for the merge **[owner]**; the counts come from a read-only look at the farm.

{4.7} An upload matches its profile as before (M2b 2.3). The profile's model names include the
OrcaSlicer model name kept in 4.1, so a copy file that names "… COPY MODE" as its printer model fits the
copy profile of the folded model.

## 5. Files

{5.1} The file reader recognises the mode a file sets by the macros `IDEX_COPY` and `IDEX_MIRROR` as
well as by `SET_DUAL_CARRIAGE … MODE=COPY|MIRROR`. **[default]**

{5.2} The farm never switches a printer's mode itself. The file does it at its start, as OrcaSlicer's
copy and mirror presets do. **[default]**

{5.3} A file whose mode differs from its profile's is a mismatch: a copy file sent through the slicer
address of a single profile, or a single file on a copy profile. It waits for a person like any other
mismatch of an upload (M2b decision 4), and a start of it is refused with "The file is for another
printer mode". This replaces M2b's refusal of every copy and mirror file. **[default]**

## 6. What a plate yields

{6.1} A copy or mirror file defines the objects of one head (`EXCLUDE_OBJECT_DEFINE`); the second head
prints the same objects again. The plate maps those objects to parts as today. One print yields that
set once per head. Tiger's plate of four laser mice yields four mice from the left head and four from
the right. **[default]**

{6.2} Each head is counted on its own. The set of the first head takes the filament of the first head's
spool, the set of the second head takes the second head's. The two spools may hold different
filaments, and each set goes to the orders that accept its colour. Tiger with orange PLA on the left and
white on the right gives four orange mice and four white mice from one print. **[owner]**

{6.3} A part has an optional mirror twin, set once on the part's page. A mirror plate yields the
mapped part from the first head and its twin from the second; a part without a twin counts twice, since
its mirror image is the same part. A mirror plate of three left feather clips yields three left clips
and three right clips; a mirror plate of laser mice yields six mice. **[owner]**

{6.4} Twins come in pairs: setting the right clip as the left clip's twin makes the left clip the right
clip's twin, and clearing one clears both. A part cannot be its own twin, and an archived part cannot
become a twin. Twins must have the same colour roles by name, because the second head prints the twin
with the slot map of the first head's part; a pair whose roles differ is refused with "Twin parts need
the same colours". **[default]**

{6.5} A copy plate never uses twins. A copy is the same part.

{6.6} Everywhere a plate's count per print is shown (the plate list, the farm page, the bot, the start
dialog), it is the total of both heads: "Laser mouse ×8". The plate page shows the sets per head under
the yields, as "Left head: 4 laser mice. Right head: 4 laser mice" or "Left head: 3 left clips. Right
head: 3 right clips". **[default]**

{6.7} An object the printer skips is skipped by both heads, since they share the moves. A skipped
object of a copy or mirror plate is a reject of its part on each head (the part and its twin on a mirror
plate). **[default]**

## 7. Starting by hand

{7.1} A copy or mirror plate starts by hand on a printer that prints its profile (3.4), with the start
dialog of a file for several tools: it asks for a spool per head, filled in from the printer's per-tool
macro variables (M2b decision 9), and records what the person confirms. **[default]**

{7.2} The run records the spool each head began with, and the parts land per head with that head's
filament (6.2). The allocation proposal (M2b decision 11) proposes batches per head.

{7.3} The start checks of M2b apply with the plate's own bed, the strip, so a copy plate whose objects
leave the strip is refused as `bed_too_small`.

## 8. A mode left behind

{8.1} The farm reads the printer's current mode from Klipper (`dual_carriage`, as the research note
section 2.3 describes): `carriage_1` reports `PRIMARY` or `INACTIVE` in single mode, `COPY` or `MIRROR`
otherwise. A printer without `dual_carriage` has no mode.

{8.2} The firmware returns to single mode after a print that completes; after a cancelled or failed
print it may not. A normal file started on a printer still in copy mode would print with both heads.

{8.3} When the farm sees a printer that is not printing and reports copy or mirror mode, it marks the
printer as needing a check, with the reason "Left in copy mode" or "Left in mirror mode". It starts
nothing on it, by hand or by the scheduler, and does not switch the mode itself. A person switches the
printer to single mode at the printer or from its console and confirms the check. **[owner]**

{8.4} The check cannot be confirmed while Klipper still reports copy or mirror mode: the confirmation
says "Tiger is still in copy mode. Switch it to single mode first." **[default]**

{8.5} The farm looks at the mode when a print ends, when it connects to the printer and before every
start. A print that runs in copy mode is not a left-behind mode.

## 9. The scheduler

{9.1} A copy or mirror plate is a candidate for every printer that prints its profile (3.4), in auto
mode, under the scheduler switch, with the rules of the scheduler design. **[owner]** (2.1: the owner
wants copy plates planned)

{9.2} The engine sees an IDEX printer's two head spools. A copy or mirror candidate fills orders per head:
the first head's set against the first spool, the second head's against the second spool, each with the
colour rules of M2a. A head whose spool suits no open order still prints; its parts go to free stock.
**[default]**

{9.3} Each head's spool must hold the slot's grams. A head whose spool may run short is judged as the
single spool is today (scheduler spec 17.6).

{9.4} The value of a candidate counts the parts both heads give orders, so a copy plate that fills two
orders' worth of mice in the time of one wins over a single plate of four mice, by the scoring the engine
already has.

{9.5} A printer marked "Left in copy mode" has no candidates (8.3).

{9.6} Single-mode plates on an IDEX printer use the first head's spool, as today. Single-mode plates fed
by both heads as tools stay with people (2.2).

## 10. Screens

{10.1} The profile dialog gets the field "Mode" with Single, Copy and Mirror (3.6). The model page lists
the profiles grouped by nozzle, each with its mode: "0.4 nozzle: Single, Copy, Mirror".

{10.2} The printer page's settings show, under the profile, the modes the printer prints: "Also prints
copy and mirror plates of this model." While a copy or mirror print runs, the printer's state says
"Copy mode, both heads printing".

{10.3} The part page gets "Mirror twin" with a part picker and a clear button (6.3, 6.4).

{10.4} The plate page shows the plate's mode next to its profile and the sets per head (6.6). The plate
list marks copy and mirror plates with the mode.

{10.5} The start dialog shows a spool picker per head for a copy or mirror plate (7.1).

{10.6} The needs-check reason of 8.3 appears where the other reasons do: the printer tile, the printer
page, the walk-through and the bot's check notification.

{10.7} The screens follow `docs/design/style-guide.md`. The build draws the plate page and the start
dialog with a copy plate and shows them to the owner before building them.

## 11. Later: other printers with several modes

{11.1} Not designed now. **[owner]** A toolchanger or a printer with several heads that prints several
sets at once fits the same shape: a mode profile that says how many sets one print gives and which heads
print them. IDEX copy and mirror are the case of two sets on two heads. When such a printer comes, the
mode grows from three values into a count of sets with a head per set, and the per-head records of
sections 6 and 7 already have a head number.

{11.2} A printer with several nozzles of different sizes on one carriage is a single-mode profile with
several nozzle diameters, as 3.2b allows now.

{11.3} Spoolman charges filament only to the active spool. In copy and mirror mode the second head's
spool is not charged by Moonraker, so its remaining weight drifts until a person weighs it. Charging
both spools belongs to backlog item 12.4ay. **[default]**

## 12. Defaults to confirm

Values the owner did not rule on, chosen as the most reasonable:

- 2.2: a two-tool single-mode plate stays a manual start.
- 3.3: a printer's own profile is always a single-mode one.
- 3.5: one shared rule decides which plates a printer prints.
- 3.6: the mode of a profile with plates cannot change.
- 4.1-4.5: the import folds mode models by name; the stored ones fold when the single-mode model is
  imported; overrides and light descriptors move when the target has none.
- 5.1-5.3: the reader knows the mode macros; the farm never switches modes; a mode mismatch waits for a
  person.
- 6.1, 6.4-6.7: one set of objects per head; twins pair both ways and share role names; counts shown are
  totals; a skipped object is a reject on both heads.
- 7.1: a copy plate starts with a spool per head, as a two-tool file does.
- 8.4: the left-behind check cannot be confirmed while the printer is still in that mode.
- 9.2: a head whose spool fits no order still prints into free stock.
- 11.3: the second head's spool is not charged by Spoolman in copy mode.
