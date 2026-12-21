---
title: Sending files from a slicer
description: How to give your slicer its own address for a printer profile, so the files it sends land in the manager.
---

# Sending files from a slicer

Each person has their own slicer address for each printer profile. A slicer sends its files there the way
it sends them to Moonraker or to OctoPrint; every file that arrives is taken for that printer profile and
recorded as sent by the address's owner. This page sets one up for the profile "Cat Tower 0.4" in
OrcaSlicer; PrusaSlicer, SuperSlicer and Bambu Studio work the same way.

## Make the address

You need the `files.upload` permission (operators and admins have it) and `printers.view`. Your address is
yours alone: nobody else sees it or replaces its key, and files sent through it show your name under
**Files that need attention** and in the plate's **Versions** table.

1. Open **Printer models**, under **Printers and places** in the menu, and find the profile "Cat Tower
   0.4". Without `printers.manage` the page is read-only apart from the slicer addresses.
2. Press **Set up a slicer address**. The manager shows the address and the key once. Copy both now: the
   key is not shown again, and the manager keeps only a hash of it.

The address looks like `https://farm.example/slicer/Xy3kP0qWm8sT1aB2/`, where the last part is random.
Do not share it with the key: anything sent with them is recorded as yours.

Through the API: `POST /api/slicer-endpoints` with `{ "printerProfileId": "…" }` answers your address and
its `key`.

The address stops working when your account is deleted or loses `files.upload`.

## Set up the slicer

In OrcaSlicer, open the printer "Cat Tower 0.4" and add a physical printer:

- **Host type**: "Moonraker (Klipper)" or "Octo/Klipper". Both work with the same address and key, so pick
  either. OrcaSlicer before 2.4.0 has only "Octo/Klipper"; PrusaSlicer calls them "Moonraker" and
  "OctoPrint".
- **Hostname, IP or URL**: the address you copied
- **API key**: the key you copied

The manager finds a file's plate by what the file prints: the plate of the same printer profile whose
current version gives the same parts in the same counts. One feather clip and five feather clips are two
plates, whatever the files are called. The file name, without `.gcode` and without a version suffix such as
` v3`, helps in three cases: it picks one of several plates with the same parts, it keeps the plate when you
renamed an object the manager does not know yet, and it is all there is to go by when the slicer does not
name the objects in the file. Slicers put the filament and the print time into the name by default (OrcaSlicer writes
`{input_filename_base}_{filament_type[0]}_{print_time}.gcode`), so a re-slice of the same project comes
under another name. Set the output file name to `{input_filename_base}.gcode` in the slicer's print
settings, and name the project after the plate.

**Test** should answer that the connection works. With host type "Moonraker" the slicer asks
`GET …/server/info`, and the manager answers like Moonraker v0.11.0 with Klipper ready. With
"Octo/Klipper" it asks `GET …/api/version`, and the manager answers like OctoPrint 1.10.0. Both check the
key in `X-Api-Key`; a wrong key gets 403.

The address answers only what slicers use to send files. The slicer's **Device** tab, a live view of one
printer, does not work with it: the address stands for a printer profile, not for one printer.

## What happens to a file

**Upload** sends the file to the manager, which reads it on the server. Then:

- It is a re-slice of a plate you have, with the same object names, slots, filament profiles and feeds as
  the current version (see [Versions of a plate](first-print.md#versions-of-a-plate)). It waits under **Files that need attention** with that plate proposed, and one click
  makes the next version. With the farm setting `plateAutoVersion` on, and the file name or a link
  remembered by the plugin naming the same plate, it becomes the next version by itself, with the object map and the colour map copied, and the people who link files get a notification such as
  "Wand handles x4: version 3 from OrcaSlicer, maps copied".
- It is byte for byte the newest version's file. Nothing changes.
- Anything else waits under **Files that need attention** on the Plates screen, with its reasons: a new
  plate, sliced for another printer profile, changed objects, changed slots, or a slicer the manager does
  not read. Someone with `files.confirm` links it to a plate or discards it.

With [the plugin for OrcaSlicer 2.5](orcaslicer-plugin.md#where-a-plate-goes), you pick the plate in
OrcaSlicer before the file leaves it, and the manager remembers your choice for the next send. The
plugin's [Print once](orcaslicer-plugin.md#print-once) makes the file a one-off file instead: no plate and
no parts. It starts on the printer you picked or waits among one-off files on the Plates page.

A file sliced for another printer, such as "Kitten Mini 0.6" sent through the "Cat Tower 0.4" address,
always waits, with the reason "sliced for Kitten Mini 0.6, sent through Cat Tower 0.4".

**Upload and print** stores the file in the same way and starts nothing. The notification about it links
to the start of a print; a file that waits is linked to a plate first. Through "Moonraker" the manager
tells the slicer the print is queued, so the slicer does not try to start it.

The manager takes plain gcode only. Binary gcode (`.bgcode`) is refused, since Klipper does not read it;
turn binary G-code off in the slicer's printer settings. A 3MF project is refused here too: slice it and
send the gcode, then add the project to the version with **Add project** on its row on the plate page, or in
**Link the file**. The OrcaSlicer plugin [sends the project](orcaslicer-plugin.md#the-project-goes-along)
after the gcode by itself. The sliced plate file (`.gcode.3mf`) that OrcaSlicer sends when its printer
profile has **Use 3MF instead of G-code** on is refused as well: turn that option off for printers that send
to the manager. Files larger than the farm setting `gcodeMaxMiB` (512 MiB unless changed) are refused before
they are read.

## Replacing the key

**Replace the key…** gives the address a new key. The old key stops working at once, so paste the new one
into every slicer that sends files there. The address stays the same.

## When the farm is behind a reverse proxy

The slicer routes live under `/slicer/`, next to `/api/`. Pass both through to the manager, with the
original `Host` header and without a body size limit lower than `gcodeMaxMiB`.

A slicer sends the whole file in one request and cannot split it. Behind a proxy that limits a request
body, such as a Cloudflare tunnel (100 MB on its Free and Pro plans), a larger file fails at the proxy
with 413 before it reaches the farm. For such files, point the slicer at the farm's address on the local
network, which does not pass the proxy, or upload the file in the web app, which sends a large file in
parts. In OrcaSlicer 2.5, [the Plastic Barrel plugin](orcaslicer-plugin.md) sends files in parts too.

## Next

[Print from the manager](first-print.md).
