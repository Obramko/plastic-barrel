# Filament Density per Printer

Backlog F162, step 2 (main design 12.3). Step 1, a filament's density from its used-up spools, is
main design 4.5.12. This step needs the spool history on printers (4.5.13, F161).

## Why

Moonraker reports to Spoolman the length of filament a printer says it pulled. What the printer really
pulls differs from printer to printer: its extruder's calibration and the flow the slicer sets for it
both move the real length away from the reported one. Spoolman turns the reported length into grams
with one density per filament, so on a printer that pulls 3 % more than it reports, every spool runs
out about 3 % before Spoolman says it is empty. Step 1 corrects the filament's density for the farm as
a whole. Some printers stay off that average.

## What a density per printer is

A used-up spool that stood on one printer only shows that printer's density for its filament, by
the formula of step 1: initial weight × the density the spool was counted at ÷ the grams Spoolman
counted as used. It is not the plastic's density. It is the density at which the printer's reported
length gives the real weight, so it holds the printer's extruder and flow as well.

- The used-up spools are the archived spools of step 1, with the same rules: no initial weight or no
  use, in use while the farm changed the density, or more than 15 % away from the density in Spoolman,
  and the spool is left out.
- A spool counts for a printer when every stretch of the spool history names that printer. A spool
  the history does not know, or one that stood on two printers, counts for no printer. It still counts
  for the filament in step 1.
- A filament gets a density on a printer from 2 such spools on. The density is their median, to three
  decimals.
- It is kept per filament on each printer, not per printer for all filaments: a soft and a hard
  filament grip the drive gears differently, and the slicer's flow is set per filament.
- Nothing is stored. The farm works it out from Spoolman's archived spools, the densities it wrote and
  the spool history whenever it needs it.

Example: Spoolman gives the green catnip PLA 1.24 g/cm³. Three used-up spools that stood only on
Whiskers give 1.268, 1.271 and 1.275, so the PLA has 1.271 on Whiskers. Two spools that stood only on
Tom give 1.238 and 1.244, so it has 1.241 on Tom. A spool that went from Whiskers to Tom counts for
neither.

## What uses it

The spool's length left in the runout forecast (4.5.14). For a spool whose history names only the
printer the forecast is for (a new spool that stood nowhere yet counts too) and a filament with a
density on that printer:

- length left = initial weight ÷ (printer density × cross-section) − used weight ÷ (density in
  Spoolman × cross-section), at least zero. The first term is the whole spool in the printer's own
  millimetres; the second is what Spoolman counted, turned back into the millimetres the printer
  reported. The initial weight is Spoolman's weight used plus left, as in 4.5.14.
- The whole spool and the width of the runout period use the printer density too.
- Any other spool, and any filament without a density on the printer, keeps Spoolman's density as
  before.

The used weight is turned back with today's density in Spoolman. A spool in use while the farm wrote
a new density was counted partly at the old one; the error is the size of that correction over the
part counted before it, and the next spool is exact again.

The remaining weight the farm shows elsewhere (spool card, spool lists, the start dialog's grams, the
scheduler's check that a spool holds the plate) stays Spoolman's. Those compare grams with the
slicer's grams, which carry the slicer's own density, so a printer density would not make them truer.

## Where it shows

The Density section of the Filaments page. Under a filament with a density on any printer, a line
lists each such printer with its density and the number of spools, the printers in name order:
"Whiskers 1.271 (3) · Tom 1.241 (2)". There is no button: nothing is written anywhere, and the
forecast takes the density by itself. `GET /api/spoolman/filament-density` gives each filament a
`printers` list of `{printerId, density, spools}`.

## Not in scope

- A density per printer for a filament across all printers, or per material.
- Writing anything to a printer (its extruder's rotation distance) or to the slicer's flow.
- Splitting a spool that stood on several printers by what each printer pulled.
