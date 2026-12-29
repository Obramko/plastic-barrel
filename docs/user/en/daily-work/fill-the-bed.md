---
title: Fill the bed
description: How to make plates and OrcaSlicer projects with 1, 5, 10 or as many copies of a part as fit a bed, for several printers at once, from a plate that was sliced with one part.
---

# Fill the bed

You sliced one feather clip and want beds with 5, 10 and as many clips as fit, for two kinds of printers.
The farm arranges the copies and gives you a project for each printer, with a bed for each count. At the
end of this page each of those beds is a plate on the farm, ready to print.

Anyone who can open the page of a part or a plate can fill a bed and download the projects. Creating the plates takes
two rights: **Manage the catalog** and **Link files to plates**. Without both you get the projects only.

## Before you start

The plate's version needs its slicer project, the 3MF it was sliced from. The
[OrcaSlicer plugin](../getting-started/orcaslicer-plugin.md#the-project-goes-along) sends it along with
each plate. Without the plugin, press **Add project** in the version's row on the plate's page.

Other printer profiles need no project. When a plate of such a profile has one, the farm takes the printer,
filament and print settings from it. When none has, you choose them in OrcaSlicer.

## Make the projects

1. Open the part under **Catalog → Parts**, or the plate under **Catalog → Plates**, and press **Fill the
   bed**. When the button is off, the reason is under it.
2. Tick the counts you want. **Add a count** takes any other number, and **As many as fit** looks for the
   largest one.
3. Set **Space between parts**. Parts keep half of it from the edge of the bed. A brim of a fixed width is
   added to it. When the slicer decides on the brim, the page says so: leave more space if the parts get one.
4. Under **Printers** tick every printer profile you want beds for. The plate's own profile is ticked
   already. Profiles of one printer model stand together under its name.
5. Under **Settings from the file** choose the plate version the printer's settings come from. The newest one
   is chosen for you; for the plate's own profile it is the version you came from. **Without settings**, the
   last choice, gives a project with the layout alone. A profile that has no project gets that kind, and the
   page says so in place of the list. See [A project without settings](#a-project-without-settings).
6. Under **What to do** choose what you want:
   - **Create plates and download the projects**: every bed gets a plate on the farm, such as "Feather clip
     ×5 – Cat Tower 0.4".
   - **Only download the projects**: nothing changes on the farm.
7. Under **Parts in the project** choose what the parts are in OrcaSlicer:
   - **Separate copies**: every part is an object of its own, so you can change or delete one alone.
   - **Instances**: the parts are instances of one object, and a change to one is a change to all.

   Your device remembers the choice. The project file is about the same size either way.
8. Press the button under the choice. Two or more projects come in one zip. A list under the button has each
   of them alone, with links to its plates.

![Fill the bed for a feather clip: the counts, two printers with their beds drawn, and the choice to create plates](../../screenshots/en/fill-the-bed.png)

The beds appear as they are found, and small counts are ready at once. The largest count takes longer, often
a minute or more: "31 fit, trying 32" means that a bed with 31 is ready. **Enough** ends the search there.
After a search ended, **Search more** tries again and may find room for another copy.

You can download while a search runs; the project then gets the beds found so far.

You do not have to turn the part in OrcaSlicer first. When it lies at an angle there, the farm tries it both ways:
turned so that it takes the smallest rectangle, and as it lies. It keeps the bed with more copies. The search for
the largest count then takes up to two minutes longer. On a bed made from a turned part, the lines on top run at
another angle to the part than on the plate you started from.

## From a part or from a plate

From a plate's page you fill beds with what lies on that plate. From a part's page you fill them with that
part, and the farm picks the plate to take it from: one with only this part if there is one, and the newest of
those. When more than one plate has the part and a slicer project, choose another under **Take the part
from**.

If other parts lie on that plate too, only your part is ticked and laid out. Tick the others to print them
along; [Several different parts](#several-different-parts) says how. When the plate does not say which object
is your part, the page tells you, and you untick the others yourself.

![Fill the bed opened from the page of a feather clip: the plate it is taken from, and the wand handle not ticked](../../screenshots/en/fill-the-bed-part.png)

## In the browser or on the server

**Compute**, above the printers, says where the search runs. Your device remembers the last choice.

- **In the browser**: keep the page open. The beds are gone when you leave it, and the page asks first if you
  have not downloaded them. A phone takes longer than a computer.
- **On the server**: you can close the page. When you open it again for the same plate, on any device, it
  shows your search with everything you had chosen. The beds stay for a week after the search ended.

The server works on one search at a time, and only when it has nothing more urgent to do, so printers and
prints do not wait for it. When other searches come first, the page says how many. You have one unfinished
search: starting one for another plate ends it, and its beds stay.

When you change something, the search on the server follows about a second later and keeps the beds that
still apply.

You can switch the place while a search runs. It goes on by itself in the new place, in both directions, and
keeps the beds found so far.

If the server restarts during a search, for example for an update, the page says that the search stopped
before its end and shows the beds found so far. Press **Go on** to continue.

Computing on the server takes the right **Upload files**. The owner of the farm can decide for everyone
under **Farm settings → Files → Filling beds**: let people choose, always in the browser, or always on the
server. When it is decided, or when you do not have the right, the page has no choice.

![The setting for filling beds: let people choose, always in the browser or always on the server](../../screenshots/en/fill-the-bed-setting.png)

## Several different parts

When the bed of the project holds different parts, each has a checkbox. Untick a part you do not need: it gets
no beds, no project and no plate. Tick it again and the beds found for it are back.

**How to fill** offers two ways:

- **Together, in sets**: a set is what one toy needs, such as a wand handle and three clips. ×5 is then five
  handles and fifteen clips. Change how many of each part a set has next to its name.
- **Each on its own**: every ticked part gets projects of its own.

A set that is exactly one of your products is named after it, such as "Cat wand ×5 – Cat Tower 0.4". Any
other set is named after its parts: "Wand handle + 2 Feather clip ×5 – Cat Tower 0.4".

![Fill the bed for a wand handle and three feather clips, laid out in sets](../../screenshots/en/fill-the-bed-sets.png)

## Names of the parts

Each part has a field with its name. Type another one, and the project comes with it: the objects in OrcaSlicer, the
beds, the file and the new plates. When the plate has only one part, the field is **Name of the part in the project**
at the top of the page.

- The part on your farm keeps its name. A part the farm does not have yet is created under the new name when you send
  the first bed.
- When your farm has the part, **Take the name from the catalog** under the field brings its name back. When you
  renamed several, **Take all names from the catalog** does it for all of them.
- For any part, clear the field and leave it to get the old name back.
- Two parts with the same name get a number, such as "Clip" and "Clip 2".
- The beds found so far stay. You can rename parts at any time before the download.

Rename the parts here and not in OrcaSlicer: the farm also knows a sent bed by the names of its objects. With **Only
download the projects** the farm does not learn the new names. When you link such a file, choose the part yourself.

## What happens to the plates

A new plate has no version yet. Its page and the plate list say that it waits for its file, and it does not
print until it has one.

The page has everything you need to get there, on any device and after you closed **Fill the bed**. **The bed
to slice** lists the parts and the printer, and **Download the project** gives the same file you downloaded when
you made the plate. When the project holds several beds, the page says which one is this plate's.

![The page of a new plate: its parts and printer, the project to download and the button for the sliced file](../../screenshots/en/fill-the-bed-plate.png)

The farm keeps the project until the plate gets its first version or is deleted. Beds of one project share one
file. Wait for the button on **Fill the bed** to finish before you close the page: the project goes to the farm
right after the download. If it did not get there, the page says so, and **Send again** repeats it.

Plates made before the farm kept projects have none, and the page says so. If you still have the file, open
that one. Otherwise press **Fill the bed again** and make a bed with the same parts and count: the project goes
to the same plate.

A bed that has a plate already gets no second one:

- a bed that holds the same as the plate you started from, on the same printer profile, goes to that plate;
- a bed you filled earlier, or a plate of the same name with the same parts, stays the plate for it. You can
  fill the same part again without making copies. An archived plate does not count.

When the name is taken by a plate that holds something else, for example sets with two clips where there were
three, the whole project gets the next number: "Cat wand 2 ×5 – Cat Tower 0.4".

The name says what is really on the bed: the parts under the names you see on **Fill the bed**, how many, and the
printer profile. The name of the plate you started from does not matter. Plates made before this rule keep the name
they have; rename them on their pages if it is wrong.

## In OrcaSlicer

Open the project. Each count is a plate there, named as on the farm, such as "Feather clip ×5 – Cat Tower 0.4".
The parts stand in the middle of the bed, or as near to it as the areas the printer keeps free allow. Slice
the plates you need and send them with the [OrcaSlicer plugin](../getting-started/orcaslicer-plugin.md).
Its window already shows the right plate. The file becomes version 1 there by itself, with the parts and
colours of the plate you started from, even when the farm does not make new versions by itself. A bed
whose plate already has a version, and every later send, work as for any other plate.

The farm knows the bed by the names of the project's file and of the plate in OrcaSlicer, so keep both. A
second download, "Feather clip Cat Tower 0.4 (1).3mf", is fine. The number of parts on the bed must stay the
same too.

Without the plugin, save the G-code in OrcaSlicer and press **Add the sliced file** on the plate's page. The
window for linking opens with this plate chosen. The button takes two rights: **Upload files** and **Link files
to plates**.

The file waits under **Files that need attention** on the Plates page, as any new file does, when:

- it was sent without the plugin;
- you chose **Only download the projects**;
- its filament has no filament profile of that name on the farm;
- the plate you started from does not say which part an object is.

### A project without settings

OrcaSlicer opens it with a notice about customized presets. Press **OK**, then choose your printer. The filament
and the process change to those of your printer, and you can choose others. Until then OrcaSlicer shows the
name of the file in place of the printer and does not slice. The parts, the beds and their names stay as they
are.

When the bed of your printer in OrcaSlicer has another size than on the farm, OrcaSlicer moves the parts of each
bed to its middle. On a smaller bed they may stand over the edge. For a printer with two heads that print the
same thing at once, choose the printer in OrcaSlicer whose bed is the half one head prints on.

The parts of such a project are always separate copies, also when you chose **Instances**.

## Which settings the part gets

The shape, colours, painted supports and modifiers always come from the plate you started from. The settings
depend on the file chosen under **Settings from the file**:

- **It has the same part.** Everything is taken from there: the settings of the printer, the filament and the
  print, and those changed on the part itself. Nothing comes from the plate you started from. The farm knows
  the part by its shape, or by the name of its object.
- **It does not have the part.** The printer, filament and print settings are from the file. The part brings
  what you changed yourself on the plate you started from: settings changed on the part, and walls, infill,
  supports and brim where they differ from the slicer's preset. What only the presets of two printers differ
  in is not brought along.
- **Without settings.** The part brings only what is changed on the part itself. Everything else comes from the
  printer, filament and process you choose in OrcaSlicer.

All parts of a bed print layer by layer.

## When a printer gets no beds

You cannot tick a printer whose bed the farm does not know. For a ticked one the reason is next to it:

- the part is larger than the bed, or taller than the printer prints;
- the settings print a prime tower, whose place is known only after slicing;
- the project has no settings and the parts on one bed use several filaments, which may need a prime tower.
  Choose a file under **Settings from the file**, if there is one;
- the settings are for a spiral vase, which prints one part at a time;
- the chosen file has fewer filaments than the parts use. Choose another file.

On a printer with two heads that print the same thing at once, the bed is the half one head prints on. The
counts are for that half, so one print gives twice as many.
