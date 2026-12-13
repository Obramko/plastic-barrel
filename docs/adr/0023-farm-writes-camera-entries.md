# 0023. The farm writes its own camera entries into a printer's Moonraker

Status: Accepted · Date: 2026-12-13 · Spec: cameras in other apps design

## Context

The camera light design (section 6) says the manager never changes a printer's configuration. Until now
the farm only read Moonraker's settings and sent commands: G-code steps, power devices, print control.

Fluidd, Mobileraker and other apps take a printer's cameras from Moonraker's webcam list and read them
straight from the printer, so the farm cannot hold a camera's light for them. The cameras in other apps
design lets them watch a camera through the farm instead, with a key in the URL. Someone has to put that
URL into each printer's webcam list. A farm of nine printers with long URLs that carry keys is easy to get
wrong by hand, and the farm must also notice when its address changes.

## Decision

- The farm writes and removes webcam entries of its own in a printer's Moonraker: entries whose stream and
  snapshot URLs point at the farm's `/api/camera-feeds/` routes. It recognises them by that path and never
  changes or removes any other entry.
- The farm reads and writes one value of Fluidd's settings in Moonraker's database, the camera Fluidd shows
  (`fluidd` / `webcams.activeWebcam`). It only swaps a camera for the farm's twin of it and back, so a
  printer shows the farm's entry once it is added and the direct camera again when the entry is removed.
- These writes go through the write guard like every other call. They follow a person with
  `lights.manage` who turns a camera on or off or removes an old farm entry, or a change of the farm's
  public address, and a write that waited for an offline printer happens when it connects.

Nothing else of a printer's configuration is written. `printer.cfg`, `moonraker.conf`, other webcam entries
and other apps' settings stay the printer owner's.

## Consequences

Turning a camera on for outside apps takes one button for one camera, or one for all. A changed public
address reaches every printer without a visit.

The farm now changes state that people also change in Fluidd. It therefore never overrides a person: it
does not put back an entry someone removed, keeps a rename or a rotation someone made to its entry, and
changes Fluidd's camera only while Fluidd shows the twin it swaps. A printer removed from the farm keeps the farm's entries, whose URLs stop working.
