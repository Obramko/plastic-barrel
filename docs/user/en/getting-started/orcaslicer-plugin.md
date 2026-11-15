---
title: The plugin for OrcaSlicer
description: How to install the plastic-barrel plugin in OrcaSlicer 2.5, which sends files to your slicer address compressed and in parts, links each slicer plate to a farm plate and sends the project along.
---

# The plugin for OrcaSlicer

OrcaSlicer 2.5 runs plugins, and the manager ships one. With it, **Send** and **Print** in OrcaSlicer
compress the plate's gcode and send it to your slicer address in parts. A file of any size the farm takes
then gets through a proxy that limits a request body, such as a Cloudflare tunnel, and it travels at about a
quarter of its size. After each file, OrcaSlicer tells you what the manager made of it.

The plugin also asks which plate of the farm a slicer plate goes to and remembers the answer, so the next
re-slice becomes the next version of that plate without a stop under **Files that need attention**. And it
sends the open project with each plate, so the version has the 3MF it was sliced from.

You need a slicer address for the printer profile first: see [Send files from a slicer](slicer-address.md).
The plugin uses the same address and key, so there is nothing new to sign in with. PrusaSlicer, Bambu Studio
and OrcaSlicer before 2.5 keep sending through the address without a plugin.

## Install it

1. In the manager, open **Printer models**, find the profile "Cat Tower 0.4" and press **Show the address**.
   Press **Download the plugin for OrcaSlicer 2.5**. You get one file, `plastic_barrel_orca.py`.
2. In OrcaSlicer, open **Plugins**, choose **Install local plugin** and pick that file. OrcaSlicer asks once
   whether the plugin may start threads: say yes, since it sends files on a thread of its own.
3. In **Preferences**, **Developer**, turn on **Use printer agents instead of print hosts**.
4. In the printer profile "Cat Tower 0.4", set **Printer agent** to "plastic-barrel". The field is in the
   advanced view of **Basic information**. Keep the physical printer's host and API key as they are: the
   plugin reads the slicer address and the key from there.

The switch in step 3 is OrcaSlicer's, and it applies to every printer that is not a Bambu Lab one. A
printer profile that sends straight to a printer's own Moonraker needs **Printer agent** set to
"Moonraker", or its **Send** stops working: OrcaSlicer's default agent for such printers sends nothing.

When OrcaSlicer connects, the **Device** tab shows one device, "Cat Tower 0.4 on the farm". It shows no
temperatures or progress: the address stands for a printer profile, not for one printer.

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

**Print** does the same and marks the upload "Upload and print". Nothing starts on a printer.

When the manager refuses the file, OrcaSlicer's send window shows the manager's reason, for example that the
file is larger than the farm setting `gcodeMaxMiB` allows. When the network drops a part, the plugin waits and goes on from where the farm's copy
stopped, for up to ten tries in a row. **Cancel** stops between parts; the manager forgets the half-sent
file an hour later.

The plugin's notifications follow the language you set in the manager, English or Ukrainian.

## Where a plate goes

When your account may confirm files (the `files.confirm` permission, which operators and admins have),
**Send** first asks where the plate goes. Say you slice plate 1 of the project "Cat wand" for the first
time. OrcaSlicer shows the window **Where does plate 1 of “Cat wand” go?** with these choices:

- the plate the manager proposes, such as "Wand handles x4": one with the file's name, one whose newest
  version came from a file of that name, or the one plate whose newest version has the same objects;
- **Another plate…**, with a list of the plates of "Cat Tower 0.4";
- **New plate**, with a name field;
- **Decide on the farm**: the file waits under **Files that need attention**, as without the plugin.

Below them are two boxes, both ticked:

- **New version right away**: when the objects, the filament slots and their profiles are those of the
  plate's newest version, the file becomes the next version at once, with the object and slot maps copied.
  When they changed, the file waits with the plate picked and the reason ("objects changed"). For a new
  plate, the manager makes the plate and its version 1 at once when every object is named like exactly one
  part and every slot like exactly one filament profile of "Cat Tower 0.4"; otherwise the file waits with
  the plate's name filled in.
- **Remember for this slicer plate**: the manager links plate 1 of "Cat wand" to the plate you picked.

Press **Send** or Enter to send; **Cancel** or Escape stops the send before anything leaves OrcaSlicer.

The next time you send plate 1 of "Cat wand", the window has the linked plate chosen and hides **Remember**
until you pick another plate. Enter sends it. To try a variant without touching the linked plate, pick
**New plate**, name it "Wand handles x4 hollow" and untick **Remember**: the next send goes to "Wand
handles x4" again.

A plate you named in OrcaSlicer is known by its name, so "Feather clips" keeps its link when you move it to
another place in the project. A renamed project or plate has no link yet, and the window asks again.

When your account may upload files but not confirm them (a role with `files.upload` and without
`files.confirm`), there is no window: the file waits as before, with the linked plate proposed. The link
lives in the manager, so everyone who slices the same project file for the same printer profile shares it.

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
gcode. It goes to the version the file became, or to the waiting upload, which hands it to the version
when someone links the file (see the plate version's **Project**). OrcaSlicer's send window shows
"Sending the project 40 %" after the gcode. A version that has a project already keeps it.

When the copy cannot be saved or sent, the gcode stays as it is and a notification says "Sent the file;
the project was not sent", with the reason. To send the gcode alone, open **Plugins**, the plugin's
**Config** tab, and set `send_project_with_each_plate` to `false`.

## Updating

When the manager has a newer plugin than the one installed, OrcaSlicer says so once per run, with
**Open the farm**. Download it from the address dialog again and install it over the old one. A manager
older than the plugin, without the routes it uses, still gets files: the plugin then sends them
uncompressed and in one request, as OrcaSlicer would without it, and says so once per run.

## When it does not connect

- "The printer's host is not a farm slicer address": the physical printer's host must be the whole
  address, with `/slicer/…` at the end, as the address dialog shows it.
- "The farm refused the address or the key": the key was replaced, or your account lost the `files.upload`
  permission. Paste the current key into the physical printer.
- "The farm does not answer": OrcaSlicer cannot reach the manager at that address.

OrcaSlicer writes what its plugins do to `log/python_*.log` in its configuration folder.

## Next

[Print from the manager](first-print.md).
