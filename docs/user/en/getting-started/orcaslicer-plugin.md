---
title: The plugin for OrcaSlicer
description: How to install the plastic-barrel plugin in OrcaSlicer 2.5, which sends files to your slicer address compressed and in parts.
---

# The plugin for OrcaSlicer

OrcaSlicer 2.5 runs plugins, and the manager ships one. With it, **Send** and **Print** in OrcaSlicer
compress the plate's gcode and send it to your slicer address in parts. A file of any size the farm takes
then gets through a proxy that limits a request body, such as a Cloudflare tunnel, and it travels at about a
quarter of its size. After each file, OrcaSlicer tells you what the manager made of it.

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
- "Wand handles x4: version 4" when the farm setting `plateAutoVersion` made it the next version;
- "This is version 3 of Wand handles x4 already" when the manager has these exact bytes.

**Print** does the same and marks the upload "Upload and print". Nothing starts on a printer.

When the manager refuses the file, OrcaSlicer's send window shows the manager's reason, for example that the
file is larger than the farm setting `gcodeMaxMiB` allows. When the network drops a part, the plugin waits and goes on from where the farm's copy
stopped, for up to ten tries in a row. **Cancel** stops between parts; the manager forgets the half-sent
file an hour later.

The plugin's notifications follow the language you set in the manager, English or Ukrainian.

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
