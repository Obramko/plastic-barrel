---
title: Watch cameras in other apps
description: How Fluidd, Mobileraker and other apps show a printer's camera through the farm, with the light on while they do.
---

# Watch cameras in other apps

The farm turns a camera's light on while someone watches the camera in the manager, and off when nobody
does. Fluidd, Mobileraker and other apps read a camera straight from the printer, so the farm cannot see
them. If **Who controls the light** is **Enforced by the manager**, the farm switches off within 30
seconds a light you turned on in such an app.

This page lets those apps watch a camera through the farm instead. The farm relays the picture and keeps
the light on for as long as the app shows it. A farm whose apps never show a camera can skip it.

## What you need

- The `lights.manage` permission; admins have it.
- The farm's **Public address**, under **Farm settings**, then **General**, such as
  `https://farm.catfarm.example`. The apps open the camera at that address, so it must work from wherever
  they run: the farm's network, or a phone outside it. Until the address is set, the buttons below are
  off.
- A camera that streams MJPEG. A camera with another stream, such as WebRTC, shows **Not MJPEG, cannot be
  relayed** and has no button.

## Turn a camera on

1. Open **Farm settings**, then **Lights**, and scroll to **Cameras in other apps**. It lists every
   camera of every printer with its status.
2. Press **Turn on** next to a camera, or **Turn on for all** for every camera that is off.

![The cameras in other apps: two turned on, three off, one that is not MJPEG, and an old farm entry on Smudge](../../screenshots/en/camera-feeds.png)

The farm adds an entry to the printer's camera list in Moonraker, named after the camera with `(farm)`
after it, such as `Toolhead (farm)`. The camera's own entry, `Toolhead`, stays as it was. Fluidd on that
printer switches to the new entry by itself, if it showed `Toolhead` before. In Mobileraker, pick
`Toolhead (farm)` once in the printer's camera settings; Mobileraker keeps that choice on the phone.

The light comes on when the app opens the camera and goes off about ten seconds after it closes it.
Fluidd closes the camera when its tab is hidden. A Fluidd left open on a screen keeps the light on.

The entry's address carries a key that opens this one camera and nothing else: no other camera, no
printer and no page of the manager. Anyone who can open Fluidd on the printer can read it.

## What the status says

| Status | What it means |
|---|---|
| **On** | The entry is on the printer and works |
| **Off** | Other apps cannot watch this camera through the farm |
| **Waiting for the printer** | The printer was offline; the farm adds the entry when it is back |
| **Removing when the printer is back** | Turned off while the printer was offline. The entry no longer works and goes when the printer is back |
| **Removed on the printer** | Someone removed the entry, in Fluidd for example. **Turn on** adds it again |
| **Camera is gone** | The printer no longer has the camera the entry shows. **Turn off** removes the entry |
| **Could not write to the printer** | Moonraker refused the last change; the reason is under it. Press the button again |
| **Old farm entry, does not work** | An entry this farm did not add, from a printer added to the farm again, a restored backup or another farm. **Remove** deletes it from the printer |

## Turn a camera off

Press **Turn off**. The entry's address stops working at once, and the farm removes the entry from the
printer. If Fluidd showed it, Fluidd goes back to the camera's own entry.

A change of the **Public address** rewrites the address of every entry the farm added. Renaming or
rotating an entry in Fluidd is kept.

## Next

[A day at the farm](../daily-work/your-day.md).
