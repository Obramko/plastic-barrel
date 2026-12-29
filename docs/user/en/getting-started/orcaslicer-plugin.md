---
title: The plugin for OrcaSlicer
description: How to install the Plastic Barrel plugin in OrcaSlicer 2.5, which sends files to your slicer address compressed and in parts, links each slicer plate to a farm plate and sends the project along.
---

# The plugin for OrcaSlicer

OrcaSlicer 2.5 runs plugins, and the manager ships one. With it, **Send** and **Print** in OrcaSlicer
compress the plate's gcode and send it to your slicer address in parts. A file of any size the farm takes
then gets through a proxy that limits a request body, such as a Cloudflare tunnel, and it travels at about a
quarter of its size. After each file, OrcaSlicer tells you what the manager made of it.

The plugin also asks which plate of the farm a slicer plate goes to and remembers the answer, so the next
re-slice becomes the next version of that plate without a stop under **Files that need attention**. It
sends the open project with each plate, so the version has the 3MF it was sliced from. And **Print once**
prints a file on a printer you pick, with no plate and no parts.

You need a slicer address for the printer profile first: see [Send files from a slicer](slicer-address.md).
The plugin uses the same address and key, so there is nothing new to sign in with. PrusaSlicer, Bambu Studio
and OrcaSlicer before 2.5 keep sending through the address without a plugin.

## Install it

1. In the manager, open **Printer models**, find the profile "Cat Tower 0.4" and press **Show the address**.
   Press **Download the plugin for OrcaSlicer 2.5**. You get one file, `plastic_barrel_orca.py`.
2. In OrcaSlicer, open **Plugins**, choose **Install local plugin** and pick that file, then restart
   OrcaSlicer: the plugin's printer agent shows up only after a restart. When it loads the plugin,
   OrcaSlicer asks once whether it may start threads and read OrcaSlicer's own temporary folder: say yes,
   since it sends files on a thread of its own and reads the sliced file OrcaSlicer leaves there. If you
   say no, OrcaSlicer does not load the plugin.
3. In **Preferences**, **Developer**, turn on **Use printer agents instead of print hosts**.
4. In the printer profile "Cat Tower 0.4", set **Printer agent** to "Plastic Barrel" and save the profile.
   The field is in the advanced view of **Basic information**.
5. In the same profile, press **Configure…** next to **Capabilities**. The window shows the plugin's
   settings: **Slicer address**, **Key** and **Send the project with each plate**. In the manager's address
   dialog, copy **Settings for the plugin** and paste them into **Slicer address**: that fills both fields.
   Press **Save**, close the window and save the profile again.

The address dialog shows the key only right after the address was made or its key was replaced. Later,
**Settings for the plugin** come without it: type the key you kept into **Key**, or replace the key and
copy the settings again.

With the switch in step 3 on, OrcaSlicer hides the physical printer's host and API key. A profile that
already has them keeps working: when the plugin's settings are empty, it reads the slicer address and the
key from there.

The switch is OrcaSlicer's, and it applies to every printer that is not a Bambu Lab one. A printer profile
that sends straight to a printer's own Moonraker needs **Printer agent** set to "Moonraker", or its **Send**
stops working: OrcaSlicer's default agent for such printers sends nothing.

The printer list of OrcaSlicer's send window then has one device, "Cat Tower 0.4 on the farm". The first
time the plugin reaches the farm, OrcaSlicer asks whether it may connect to the farm's host: say yes. The
answer covers every request to that host.

When the profile had a physical printer with the same farm address before, the device is in the list at
once. Otherwise OrcaSlicer may first show it on the **Device** tab among other devices with a lock and ask
for an access code when you pick it: leave the field empty and press **Confirm**. The farm key stays in
the plugin's settings; OrcaSlicer's access code is for its own printers and the plugin does not use it.

The send window warns that the printer's model is unknown and its compatibility cannot be checked. That
is expected: the device stands for a printer profile on the farm, not for one printer, and the farm checks
what fits. For the same reason the **Device** tab shows no temperatures or progress for it, and fills the
empty places with OrcaSlicer's Bambu Lab pictures.

## What Send does

Slice a plate and press **Send**. OrcaSlicer's send window shows "Compressing", then "Sending to the farm
34 %", then "Reading the file on the farm". The file is the plate's gcode, named after the project as a
plain upload would be, and it arrives as an upload sent by you through the "Cat Tower 0.4" address. What
happens next is the same as for any file through the address (see
[What happens to a file](slicer-address.md#what-happens-to-a-file)), and a notification in OrcaSlicer's 3D
view says which way it went:

- "Waiting on the farm: Cat wand.gcode", with **Open the farm**, when it waits under **Files that need
  attention**;
- "Wand handles x4: version 4, maps copied" when it became the next version with the object and slot maps
  of version 3;
- "This is version 3 of Wand handles x4 already" when the manager has these exact bytes.

**Print** does the same and marks the upload "Upload and print". Nothing starts on a printer. After
**Print**, OrcaSlicer switches to the **Device** tab, which has nothing to show for the farm; after
**Send** it stays where it was, so **Send** is the one to use.

When the manager refuses the file, OrcaSlicer's send window shows the manager's reason, for example that the
file is larger than the farm setting `gcodeMaxMiB` allows. When the network drops a part, the plugin waits and goes on from where the farm's copy
stopped, for up to ten tries in a row. **Cancel** stops between parts; the manager forgets the half-sent
file an hour later.

The plugin's words in OrcaSlicer (its settings, its device, the send progress and its notifications)
follow OrcaSlicer's language: Ukrainian when OrcaSlicer is in Ukrainian, English otherwise. The farm sends
the reasons a printer cannot start in the same language.

## Where a plate goes

**Send** first asks where the plate goes. Say you slice plate 1 of the project "Cat wand" for the first
time. OrcaSlicer shows the window **Where does plate 1 of “Cat wand” go?** with these choices:

- the plate the manager proposes, such as "Wand handles x4": the one whose current version prints the same
  parts in the same counts (see [how the manager finds a plate](slicer-address.md#set-up-the-slicer));
- **Another plate…**, with a list of the plates of "Cat Tower 0.4";
- **New plate**, with a name field and the box **Service plate, no parts**;
- **Decide on the farm**: the file waits under **Files that need attention**, as without the plugin;
- **Print once**, under a line: no plate and no parts, the file stays on the farm among one-off files (see
  [Print once](#print-once)).

Below them are two boxes, both ticked:

- **New version right away**: when the objects, the filament slots and their profiles are those of the
  plate's current version, the file becomes the next version at once, with the object and slot maps copied.
  When they changed, the file waits with the plate picked and the reason ("objects changed"). For a new
  plate, the manager makes the plate and its version 1 at once when every object is named like exactly one
  part and every slot like exactly one filament profile of "Cat Tower 0.4"; otherwise the file waits with
  the plate's name filled in.
- **Remember for this slicer plate**: the manager links plate 1 of "Cat wand" to the plate you picked.

Press **Send** or Enter to send; **Cancel** or Escape stops the send before anything leaves OrcaSlicer.

The next time you send plate 1 of "Cat wand", the window has the linked plate chosen and hides **Remember**
until you pick another plate. Enter sends it. Two projects can have the same name, so a new project can find
the link of an older one. When the manager knows the objects as parts the linked plate does not print, it
proposes a plate by the objects for this send; the link stays until you move it. To try a variant without
touching the linked plate, pick **New plate**, name it "Wand handles x4 hollow" and untick **Remember**: the next send goes to "Wand
handles x4" again.

A plate you named in OrcaSlicer is known by its name, so "Feather clips" keeps its link when you move it to
another place in the project. A renamed project or plate has no link yet, and the window asks again. The
link lives in the manager, so everyone who slices the same project file for the same printer profile
shares it.

Save a new project before you send it from OrcaSlicer's AppImage on Linux. A project you never saved goes by
the name of its first object, and the AppImage loses that name when it has letters outside the English
alphabet, such as "Котяча вудка". The file then arrives as `print.gcode`, or under a number such as
`12345.4.gcode` when you press **Print** in OrcaSlicer. The manager cannot tell such projects apart, so the
window shows no linked plate and hides **Remember for this slicer plate**. It still proposes a plate by the
objects. A saved project keeps its name in any alphabet.

**Service plate, no parts** makes the new plate a service plate: a plate whose print yields no parts, such
as a nozzle wipe or a bed levelling pattern. The manager makes it at once when the file was sliced for
"Cat Tower 0.4" and each slot's filament profile is found by name; otherwise the file waits with the name
and the box filled in.

### Print once

**Print once** is for a file you print once and do not keep as a plate, such as a "Keychain cat" for a
visitor. The file gets no plate and yields no parts. It stays on the farm among one-off files on the
Plates page, where a person can print it again or link it to a plate later.

Under **Print once** are the printers of "Cat Tower 0.4", the ones that can start now first, and
**Pick on the farm** last:

- A printer that can start is a choice, with its loaded spool and what is left on it: "Free · PLA orange,
  about 640 g left" (the spool's name as the farm records it). When the spool holds less than the file needs, the line says so ("about 30 g left,
  the file needs 45 g"), and the printer stays a choice.
- A printer that cannot start is greyed, with the reason: "Plate not cleared", "Printing, until 18:40",
  "Needs a check", "Offline", "Print block until 08:00".
- **Pick on the farm**: the file waits among one-off files, and the people who start prints, and you,
  get a notification to start it from there.

The button names the printer: **Print on Tiger**. With **Pick on the farm** it says **Send**. The boxes
**New version right away** and **Remember for this slicer plate** are hidden, since the window remembers
**Print once** by itself.

With a printer chosen, the manager starts the print as soon as the file arrives, in your name, with the
spools loaded on the printer. OrcaSlicer cannot show the start dialog, so nothing is
overridden: a print block in force refuses the start, a full power budget makes the print wait for power,
and heaters left on with nothing behind them refuse it. The notification in OrcaSlicer says how it went,
with **Open the farm**:

- "Keychain cat.gcode: starting on Tiger";
- "Keychain cat.gcode: starts on Tiger by itself when power is free";
- "Tiger: plate not cleared. The file waits among one-off files." when Tiger stopped being free while the
  file was on its way; start it from the Plates page once the plate is cleared;
- "Keychain cat.gcode waits among one-off files" after **Pick on the farm**.

The next send of plate 1 of "Keychain cat" opens on **Print once** with Tiger when Tiger can start,
otherwise on the first printer that can, otherwise on **Pick on the farm**. A slicer plate linked to a
farm plate opens on that plate instead.

### Who sees what

- The plate choices and **Service plate, no parts** need the `files.confirm` permission, which operators
  and admins have.
- The printers under **Print once** need `prints.start`.
- **Decide on the farm** and **Print once** with **Pick on the farm** need only `files.upload`.

So a person whose role has `files.upload` and nothing else gets the window with **Decide on the farm** and
**Print once** with **Pick on the farm** only. A file they leave to the farm waits with the linked plate
proposed.

## Linked plates in the manager

The plate page lists its links under the plate's name: "Linked slicer plates: plate 1 of Cat wand". A
person who may confirm files removes one with the cross next to it; the next send of that slicer plate asks
again.

![The page of "Wand handles x4" with "Linked slicer plates: plate 1 of Cat wand" under its name and a cross to remove the link](../../screenshots/en/plate-slicer-links.png)

A file that waits after a send from the plugin says where it came from in **Link the file**: "From plate 1
of Cat wand". The box **Remember for this slicer plate** links that slicer plate to the plate you confirm
the file into. It is ticked when the send asked for it or a link exists; **Remove the link** removes an
existing one.

![Link the file for "Cat wand.gcode", from plate 1 of Cat wand, with the plate "Wand handles x4" chosen in the slicer and Remember for this slicer plate ticked](../../screenshots/en/link-file-from-slicer.png)

When the window in OrcaSlicer picked a plate and the file still waits, as here because **New version right
away** was not ticked, **Plate** already shows that plate with "Chosen in the slicer or linked to its
plate". Check the objects and slots and press **Create version 2**.

## The project goes along

Each **Send** also saves a copy of the open project, unsaved changes included, and sends it after the
gcode. It goes to the version the file became, or to the waiting upload or the one-off file, which hands
it to the version when someone links the file (see the plate version's **Project**). OrcaSlicer's send
window shows "Sending the project 40 %" after the gcode. A version or a one-off file that has a project
already keeps it. From a version with a project the farm can make beds with more copies of the part: see
[Fill the bed](../daily-work/fill-the-bed.md).

When the copy cannot be saved or sent, the gcode stays as it is and a notification says "Sent the file;
the project was not sent", with the reason. To send the gcode alone, untick **Send the project with each
plate** in the plugin's settings (step 5 of [Install it](#install-it)).

## Updating

When the manager has a newer plugin than the one installed, OrcaSlicer says so once per run, with
**Open the farm**. Download it from the address dialog again and install it over the old one. A manager
older than the plugin, without the routes it uses, still gets files: the plugin then sends them
uncompressed and in one request, as OrcaSlicer would without it, and says so once per run.

After you install the new file, restart OrcaSlicer. The address and the key stay in your printer profiles,
so there is nothing to paste again. Versions 1.4.1 and 1.4.2 were an exception: they did not find settings
saved with an earlier version, and sending stopped. Version 1.4.3 finds them again, along with those saved
in 1.4.1 and 1.4.2.

If **Configure…** says that a profile set up with 1.4.1 or 1.4.2 uses no plugins, choose another **Printer
agent** in that profile, then "Plastic Barrel" again, and save the profile.

## When it does not connect

When the plugin cannot reach the farm, its device says why instead of the profile's name, and picking it
in the send window shows the full reason:

- "Plastic Barrel: farm address not set": the plugin's settings have no address, and the profile has no
  physical printer host or the host is not a slicer address, such as the printer's own. Paste **Settings
  for the plugin** as in step 5.
- "Plastic Barrel: farm key not set": the address is there, the key is not. Type it into **Key**.
- "Plastic Barrel: not a farm slicer address": the address must be the whole one, with `/slicer/…` at the
  end, as the address dialog shows it.
- "Plastic Barrel: the farm refused the key": the key was replaced, or your account lost the
  `files.upload` permission. Put the current key into the plugin's settings.
- "Plastic Barrel: the farm does not answer": OrcaSlicer cannot reach the manager at that address.

OrcaSlicer writes what its plugins do to `log/python_*.log` in its configuration folder.

## Next

[Print from the manager](first-print.md).
