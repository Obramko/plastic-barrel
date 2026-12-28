---
title: Fill the bed
description: How to make OrcaSlicer projects with 1, 5, 10 or as many copies of a part as fit a bed, for several printers at once, from a plate that was sliced with one part.
---

# Fill the bed

You sliced one feather clip and want beds with 5, 10 and as many clips as fit, for two kinds of printers.
The farm arranges the copies and gives you a project for each printer, with a bed for each count. At the
end of this page you have those projects open in OrcaSlicer.

Anyone who can open the plate's page can do this. The farm changes nothing about its plates: you get files.

## Before you start

The plate's version needs its slicer project, the 3MF it was sliced from. The
[OrcaSlicer plugin](../getting-started/orcaslicer-plugin.md#the-project-goes-along) sends it along with
each plate. Without the plugin, press **Add project** in the version's row on the plate's page.

Every other printer profile you want beds for needs a project too, from any plate. That is where its
printer, filament and print settings come from.

## Make the projects

1. Open the plate under **Catalog → Plates** and press **Fill the bed**. When the button is off, the reason
   is under it.
2. Tick the counts you want. **Add a count** takes any other number, and **As many as fit** looks for the
   largest one.
3. Set **Space between parts**. Parts keep half of it from the edge of the bed. A brim of a fixed width is
   added to it. When the slicer decides on the brim, the page says so: leave more space if the parts get one.
4. For another kind of printer press **Add a printer**. A profile without a project is in the list too, but
   you cannot choose it.
5. Under **Settings from the file** choose the plate version the printer's settings come from. The newest one
   is chosen for you; for the plate's own profile it is the version you came from.
6. Press **Download the project**. Two or more come in one zip, and a list under the button has each of them
   alone.

![Fill the bed for a feather clip: the counts, two printers with their beds drawn, and the button Download 2 projects](../../screenshots/en/fill-the-bed.png)

The beds appear as they are found, and small counts are ready at once. The largest count takes longer, often
a minute or more: "31 fit, trying 32" means that a bed with 31 is ready. **Enough** ends the search there.
After a search ended, **Search more** tries again and may find room for another copy.

You can download while a search runs; the project then gets the beds found so far. The search runs in your
browser, so keep the page open. The beds are gone when you leave it, and the page asks first if you have not
downloaded them.

## Several different parts

When the bed of the project holds different parts, **How to fill** offers two ways:

- **Together, in sets**: a set is what one toy needs, such as a wand handle and three clips. ×5 is then five
  handles and fifteen clips. Change how many of each part a set has; with 0 a part stays off the bed.
- **Each on its own**: every part gets projects of its own.

![Fill the bed for a wand handle and three feather clips, laid out in sets](../../screenshots/en/fill-the-bed-sets.png)

## In OrcaSlicer

Open the project. Each count is a plate there, named after the plate on the farm and the number, such as
"Feather clips ×5". Slice the plates you need and send them to the farm as usual. To the farm each is a new
plate, so the first time you say what it holds, as for any other file.

Colours, painted supports, modifiers and the settings you changed on the part stay as they were. Walls,
infill, supports and brim stay too when the printer's settings come from another plate; speeds, temperatures
and layer height are that plate's. All parts of a bed print layer by layer.

## When a printer gets no beds

The reason is next to the printer:

- the part is larger than the bed, or taller than the printer prints;
- the settings print a prime tower, whose place is known only after slicing;
- the settings are for a spiral vase, which prints one part at a time;
- the chosen file has fewer filaments than the parts use. Choose another file.

On a printer with two heads that print the same thing at once, the bed is the half one head prints on. The
counts are for that half, so one print gives twice as many.
