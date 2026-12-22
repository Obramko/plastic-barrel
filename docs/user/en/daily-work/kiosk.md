---
title: Use the kiosk
description: What the shared screen by the printers shows, what anyone can do on it without signing in, and how an admin connects one.
---

# Use the kiosk

A kiosk is a screen by the printers, such as a tablet on the wall. It is connected to the farm once and
then stays on, so anyone at the printers can clear a plate or confirm a check without taking out a
phone or signing in. At the end of this page you can work on a kiosk, and an admin can connect one.

## What it shows

A kiosk has three tabs at the bottom: **Overview**, **Printers** and **Notifications**.

![The kiosk overview: Time to go, The visit after 10:22, On the farm now with 2 printing and 1 needing you, and Smudge under Needs you with Mark as checked](../../screenshots/en/kiosk-overview.png)

- **Overview** shows the **Next visit**, the counts **On the farm now** (printing, heating, needing
  you, idle, offline, out of service) and **Needs you**, with the same groups and buttons as on the
  **Farm** page, **Confirm start** included. While a printer's start has begun but its bed does not heat yet, the counts add
  **Waiting to start**. **Heating** counts only prints warming up: a printer that measures its bed
  shows under **Measuring the bed**, and heat with no print behind it, such as a nozzle a person
  heated to swap filament, under **Heaters on, no print**. The heat of a printer's own
  [preparation](clear-plates.md) for a print and of a [guided filament
  change](spools.md#change-the-filament-or-the-spool) counts as **Heating**. These rows show only while a printer is in
  them.
- **Printers** shows the places and their printers. Tap a printer to open its page. On a small
  screen a table leaves out the place and the spool, so it fits without scrolling sideways. The small
  spool beside a name says [whether the printer has filament](spools.md#see-whether-a-printer-has-filament).
- **Notifications** lists the farm's notifications.

While auto starts are on, the strip at the top of every tab says **Auto starts: on**.

A printer's page on the kiosk has the same filament mark beside the name; tap it to read it in words. The
page also has the printer's camera and heaters, the **Mode** switch, **Control**, the print
icons with the **Emergency stop** octagon, and under **At the printer** whatever waits there: the
check, the plate to clear, the filament. On a small screen the camera stays in sight on the left
while you scroll the rest. Tap the camera to see it full screen.

![Smudge on the kiosk: Back, the Mode switch, Control, the filament button and Emergency stop at the top, Needs a check with Checked, ready to run, then Last print, Filament and Recent events](../../screenshots/en/kiosk-printer.png)

A kiosk goes back to the **Overview** after a couple of minutes without a touch, and shows a screen
saver after a few more. The first touch only wakes it; it presses nothing.

While a kiosk shows a printer's camera, the camera's light comes on, as it does when someone watches
the camera in the app. It goes off shortly after the kiosk leaves that camera or the screen saver comes
up. A display board that shows cameras lights them too. The kiosk follows **Auto light** as the farm
and the printer have it: with it off, no light comes on. To keep one kiosk from lighting its cameras, such
as a board that shows them all day, set **Light the camera while it is on the screen** to **Off** in that
kiosk's dialog on the **Kiosks** tab of **Farm settings**. The same field under **Every kiosk** sets it
for all of them.

After the manager is updated, a kiosk loads the new version by itself. A touch screen waits until
nobody has touched it for half a minute and no question is open on it; a screen saver that was up stays
up. A display board loads it at once. Nobody has to reload a kiosk by hand.

## What you can do on it

Anyone at the kiosk can:

- confirm a check: **Checked, ready to run**, **Mark as checked**, **Mark all 2 as checked**;
- clear a plate: **Cleared** and **All 2 cleared**. A kiosk whose role has `prints.reject` also gets
  **All rejected**, **Some rejected…** with the count and **Repair, all rejected…**; without it, **Some
  rejected** leaves the count to someone in the app;
- confirm a start the scheduler waits on: **Confirm start**;
- answer **No** to "Spool replaced?";
- say **Spool replaced**, pick the spool on a printer with **Choose a spool** or **Change filament**, also
  while a print is paused for a filament change, or open **Empty or not tracked…** when it has no spool
  or filament the farm does not track;
- switch the printer's **Mode**;
- **Turn the heaters off** on a printer with no print;
- pause, resume and cancel a print, and change, load or unload filament, from the icons at the top;
- open **Control** to heat, set fans, move the head, load filament, do a cold pull, level the gantry or
  measure the bed, as on [Control a printer](printer-control.md), without the macros;
- press **Emergency stop**.

The manager records each of these as done on the kiosk. Everything else needs the app on your own phone
or computer: starting or repeating a print, restarting Klipper, switching a light on or off by hand,
saying "I'm going" and
your presence. A page the kiosk does not have
says **Not on this screen**, with **Go to the overview**.

A display board is a kiosk with nothing to press: it shows the overview and every place at once, for a
screen people only look at.

## For admins: connect a kiosk

Kiosks are managed in **Farm settings**, on the **Kiosks** tab. Managing them needs `kiosks.manage`,
which only admins have by default.

1. On the **Kiosks** tab, press **Add a kiosk**. Give it a **Name**, choose **Touch screen** or
   **Display board**, and under **Shows** keep **All places** or pick **Chosen ones**. Press **Add the
   kiosk**.
2. On the screen by the printers, open the farm's address in a browser and press **Kiosk mode** under
   the sign-in form. The screen shows **Connect this screen** with a QR code and a keypad.
3. Connect it in one of two ways:
   - Scan the QR code with your phone, signed in as an admin. Pick the kiosk, give the screen a
     **Screen name** such as "By the rack", and press **Connect**.
   - Or press **Connect a screen** beside the kiosk on the **Kiosks** tab and type the 8-digit code on
     the screen's keypad. A code works once, for 10 minutes.

The screen then stays connected. It has to be connected again only after 14 days without contact, a
value **Every kiosk** on the same tab can change, along with the size, the look of the printers and
the screen saver. **Keep the screen on** works only when the farm is opened over HTTPS.

To take a screen off the farm, press **Disconnect** beside it. Within seconds it shows the connect
screen again.

## Next

That is the whole of daily work. [The table of contents](../../README.md) lists the other pages.
