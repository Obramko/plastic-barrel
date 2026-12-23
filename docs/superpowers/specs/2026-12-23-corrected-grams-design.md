# Spool Grams Corrected for the Printer

Extends the density per printer (`2026-11-16-density-per-printer-design.md`, main design 4.5.12a). It replaces
that design's last paragraph of "What uses it", which kept the grams shown and compared as Spoolman's.

## Why

A printer pulls a little more or less filament than it reports, so Spoolman's grams drift from what is on the
spool. The farm knows by how much for each filament on each printer, but uses it only to forecast when a spool
runs out. Whiskers takes 3.5 % more than Spoolman counts: on a 3 kg spool that is empty, Spoolman still shows
about 100 g, the farm says a 60 g plate fits, and the spool is never archived.

The owner asked for four things (23 December 2026): show the grams with the correction and make it plain that
they are corrected; count with it when an empty spool is archived; write the right weight to Spoolman when a
spool leaves a printer, so the next count starts from a truer point; and allow for the slicer's density.

## Goals and limits

- One number for what is left, used by every screen, decision and outside reader, in agreement with the runout
  forecast.
- A person sees that a number is corrected and can look at Spoolman's.
- The learned densities do not feed on the farm's own corrections.
- Not in scope: flow calibration on the printer, a density per material, correcting a filament entered by hand,
  the weight a plate shows on its own pages (it stays the slicer's).

## Approaches

1. **Only show the corrected number.** Smallest, but a spool that stood on two printers has no right number, and
   Spoolman stays wrong.
2. **Write the correction to Spoolman all the time, during a print.** Every program would see the same number,
   but the farm would race the printer's own reports every few seconds.
3. **Correct in the farm while the spool is on a printer, write once when it leaves.** The owner's idea, and the
   one chosen. One write per stretch, made when nothing else counts the spool.

## What is left on a spool

For each Spoolman spool the farm keeps a **settled point**: Spoolman's used weight at a moment and the weight
really used by then. After it only the new use is corrected:

    really used = real used at the point + (Spoolman's used now − Spoolman's used at the point) × k
    left        = the whole spool − really used, at least 0
    k           = the filament's density on the printer ÷ its density in Spoolman

- The whole spool is Spoolman's initial weight of the spool, else the filament's. It is not "used plus left":
  Spoolman stops the weight left at 0, so that sum grows once a spool runs on past it.
- A spool without a point counts from 0 used and 0 really used. The printer is then the only one its history
  names; with several or none known, k is 1. Its use was counted at the density of the time it was used, by the
  rule the density history has (`densityAtUse`); when that rule cannot tell, k is 1.
- With a point, the printer is the one the spool is on, or the last one it was on.
- k is 1 where the filament has no density on that printer. The number is then Spoolman's.
- A weight a person set in Spoolman is taken as it is (see "A weight set by hand").
- Without a whole weight nothing is corrected and the number is what Spoolman gives, as before.

Example: a 3000 g spool of green catnip PETG, 1.213 in Spoolman and 1.256 on Whiskers. Spoolman counted 2882 g
used and shows 118 g left. Really used is 2882 × 1.256 ÷ 1.213 = 2984 g, so 16 g are left.

A point is set:

- when a spool comes on a printer, new or used: the farm reads its weight from Spoolman then and remembers it with
  what was really used until then, by the printer it was on before. This is what the correction starts from when
  the spool leaves;
- when the farm writes to Spoolman (next section);
- when the farm writes a filament's density to Spoolman (4.5.12): every spool of the filament that is not
  archived gets one, worked out with the old density, because k changes at that moment.

The farm also keeps the used weight it last saw for each spool, from the list it reads every minute. When Spoolman
does not answer at loading, the point takes that weight: a spool on the shelf is not used, so it is still right
unless a person changed it in between. The densities may be missing then,
as when the archived spools were not read since a start. The used weight is stored at once and the really used one
is worked out when the densities are known; until then the number is Spoolman's and has no icon. "Not read" must
not pass for "no densities". When the farm learns of a change late (the manager was down, or a tool's spool was
read at the next print start), the use until then counts for the earlier printer, as in the spool history.

0 g while a filament sensor sees filament is "unknown" today, and unknown counts as enough. That stays for a number
without a correction, which can be a hundred grams and more off. A corrected 0 g stays 0 g: its error is some tens
of grams, and "unknown" would let a plate start on a spool that is all but empty.

### A weight set by hand

A person may weigh a spool and enter the result in Spoolman. Correcting that number again would be wrong.

- The used weight went down: a person did it, whatever the printer does.
- It went up while the spool was on no printer: a person did it as well. A spool that left a printer and is not
  settled yet still counts as on it.
- It went up by 10 g or more on a printer that has not printed since the farm last looked: a person did it.
  Moonraker reports use within seconds, and the farm allows a minute after a print for that. Less than 10 g is use:
  Moonraker counts everything the extruder pushes, so loading or purging filament without a print adds a few grams.
- The point moves to the new weight, with really used equal to it.
- An increase entered during a print cannot be told from use and is corrected as use. The user page says to enter a
  weighed spool while the printer is not printing.

## Writing to Spoolman

A farm setting, "Correct the weight in Spoolman when a spool leaves a printer" (`spoolWeightWrite`, farm only, off
by default, as archiving is), beside "Archive an empty spool" in Farm settings, External services.

- A spool that left a printer is settled a minute later, not at once: Moonraker sends the last millimetres with
  its next report, seconds after the change. The wait is stored, so a restart does not lose it.
- The farm then reads the spool from Spoolman. An empty one is archived (see "Archiving an empty spool"). Any other
  one gets its really used weight as `used_weight` (`PATCH /api/v1/spool/{id}`). A difference under 1 g is not
  written. Setting the weight, unlike adding to it (`PUT …/use`), can be repeated safely and leaves Spoolman's
  "last used" alone, which the density history reads.
- The farm stores the used weight it saw and the one it is about to write before it writes. After a time-out or a
  crash it reads the spool again: the new weight is there, so the write is done; the old one is there, so it writes
  again; any other weight means something else changed, and the sum starts over from it.
- After the write the point is the weight written.
- A spool that went on a printer again within the minute is left alone; its point was set when it was loaded.
- Spoolman down: the spool stays due and is tried again with the farm's regular round. Until then the farm shows
  the corrected number itself.
- With the setting off nothing is written. The points alone keep the farm's number right, on several printers too.
- The printer's log says "Spool #57 corrected in Spoolman: 1501 g to 1496 g left".
- Spools that left a printer before this shipped are not written. They show the corrected number until they are
  loaded and leave again.

## Learning stays honest

The density history works out a spool's density from what the printers reported. The farm keeps, per spool, the sum
of every change that was not printing: what it wrote itself and what a person set by hand, up or down. The history
takes that sum off: used weight as counted = Spoolman's used weight − the sum. Without this an empty corrected
spool would show the whole spool as used, give Spoolman's own density back, and the correction would fade away.
This applies to the filament's density (4.5.12) and the density per printer (4.5.12a).

## Archiving an empty spool

With `spoolAutoArchive` on, a spool that left a printer is archived when one of these holds:

- 0 g or less is left by the corrected number;
- a runout paused a print on this spool, and what is left is within the measuring error: the one the farm already
  measures from the latest runouts of the filament (`runoutErrorG`, 4.5.16).

The runout is remembered with the spool when it pauses the print, because by the time the spool leaves, the print
may have gone on. "No" to "Spool replaced?" forgets it. More left than the error means the farm does not know which
spool was really on, so it is not archived.

Archiving at 0 g alone would take only spools that gave more than usual. The learning sees archived spools only, so
the density would slide down with every one of them. In a simulation of 300 spools with a true density of 1.256 it
ended near 1.242; with the runout rule it stayed within 0.002.

An archived empty spool is not corrected in Spoolman: nobody uses its weight again.

## What a plate needs

The slicer's grams carry the density of the slicer's own filament profile, often a nominal one such as 1.27. The
need on a printer is

    need = the slicer's grams × the density on the printer ÷ the density in the slicer

with Spoolman's density of the loaded filament where the printer has none of its own. Without the slicer's density,
or any density for the loaded filament, the need stays the slicer's grams.

- The slicer's density of each slot (`filament_density`) is kept with the version's slot. A migration fills it for
  old versions from the slicer settings already stored; new files give it when they are read. A one-off file keeps
  it in its analysis.
- A plate without recorded runs is forecast from the slicer's grams turned into length at the slicer's density. It
  used Spoolman's, which made the plate too long by the difference.

Example: 236 g by a slicer at 1.27 are 233 g on Whiskers (1.256) and 227 g on Tom (1.219).

## The runout forecast

Length left = the corrected weight left ÷ (the density on the printer × the filament's cross-section), and the
whole spool likewise, with Spoolman's density where the printer has none. For a spool that stood on one printer this
is today's formula, so the correction is never applied twice. It now also holds for a spool that stood on several.
Two old cases change on purpose: a spool that ran on past Spoolman's zero counts its initial weight as the whole,
and a spool without a point that was in use while the farm changed the density gets no correction.

## Where each number is used

| Place | Left on the spool | Need of the plate |
|---|---|---|
| Filament panel, start dialog, start confirmation, tool spools, filament change | corrected, the icon switches | |
| Printer tables, condition page, spool picker, colour rule preview | corrected, the icon explains only | |
| "May not last" warnings, repeats | corrected | corrected |
| Queue condition "the spool lasts", the player, visits | corrected | corrected |
| Choice of the next spool, "Spool replaced?" | corrected | corrected |
| Answers of the AI, AI clients (MCP) | corrected | |
| Slicer window, OrcaSlicer plugin | corrected | the slicer's: they send grams without a density |
| API, the outside scheduler | corrected, with Spoolman's beside it | the slicer's |
| Spool label settings (example) | as the label | |
| Chat bots, notifications, farm tile | no grams there | |

In the API `remainingG` becomes the corrected number everywhere. Beside it come `spoolmanG`, what Spoolman shows,
and `correction`, null when the number is Spoolman's: the printer's id and name and the share it takes more or less
(0.035). When the difference comes from use on several printers, the printer and the share are null. `initialG` of
a spool is its whole weight.

## How it looks

Mockups agreed with the owner on 23 December 2026.

- A corrected number has `Scales` in `muted` right after it, when it differs from Spoolman's in whole grams.
- Hovering explains: "Corrected for this printer: it takes 3.5 % more plastic than Spoolman counts. Spoolman has
  118 g." When the difference comes from another printer it names that one: "Corrected for Whiskers: …". When it
  comes from several: "Corrected for the printers it was on. Spoolman has 118 g."
- A click or a tap switches this one number to Spoolman's and the icon to `DataBase`; the same explanation opens and
  says "Spoolman's weight. Corrected for this printer: 16 g". Another click or tap switches back. Touch screens and
  the kiosk do the same as the mouse.
- The switch belongs to that number while its page or dialog is open. It is not stored. The bar and the words under
  the number follow the number shown; warnings, the player and archiving always use the corrected one.
- Inside a link or a choice in a list the icon is a plain mark with a title and `sr-only` text, as `PrintTimeSource`.
- The sums in the colour rule preview carry the plain mark when any spool in them is corrected.
- "Spoolman tends to count high" in the "may not last" warning shows only for a number without a correction. Its
  need is the corrected one.
- The style guide gets the rule beside the one for print times.

## What is stored

- Table `spool_weights`, a row per Spoolman spool: the point (Spoolman's used weight, really used, when), the used
  weight last seen, the sum of changes that were not printing, the last printer, when a runout ended it, when it is
  due to be settled, and the write under way.
- Column for the slicer's density on `plate_version_slots`.
- The setting `spoolWeightWrite`; a printer log kind for a corrected spool.
- A row also keeps when Spoolman registered the spool. A spool with the same id and another date is a different one,
  as after a change to another Spoolman, and starts from nothing. The same Spoolman under a new address or password
  keeps its rows, and with them what the learning needs.

## Left to the builder

- Names in code, how the correction reaches the farm's readings, and how often due spools are looked at.
- The words in both languages, within the style guide.

## Checks that must exist

- One spool through Whiskers, the shelf and Tom, with writing on and off: the same grams left in both.
- The learned density of a printer is the same whether or not the farm wrote corrections.
- The forecast's length for a spool of one printer is unchanged, but for the two cases named above.
- A spool loaded at 1500 g left that leaves after 400 g by Spoolman's count is corrected for those 400 g only.
- Spoolman down when a spool leaves and when one is loaded, a restart within the minute, and a spool loaded again
  within the minute.
- A write that Spoolman took but the farm did not hear of is not applied twice.
- A weight a person sets, down at any time or up while nothing prints, is shown as set and does not change the
  learned density.
- A corrected 0 g with filament at the sensor warns and fails "the spool lasts"; an uncorrected one does not.
- A runout with 14 g left archives; 200 g left does not; 14 g without a runout does not.
