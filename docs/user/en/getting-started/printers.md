---
title: Add your printers
description: How to add a Klipper printer through Moonraker, give it a profile and a place, choose its mode, and confirm its first check.
---

# Add your printers

At the end of this page each printer is on the farm page, with a profile for its files, a place on a
rack and a mode that says what the manager may do with it. The examples add Luna, a "Cat Tower" with a
0.4 mm nozzle.

Adding and editing printers needs the `printers.manage` permission; managers and admins have it.

## What you need

- The printer's Moonraker address, such as `http://192.168.1.20:7125`. The manager runs in a container,
  so use an IP address or a name your DNS server knows. Names that only mDNS resolves, such as
  `luna.local`, do not work there.
- Moonraker's API key, if Moonraker asks for one. Moonraker answers it at `/access/api_key` to a client
  it trusts.

## 1. Add the printer

1. Open **Printers and places** and press **Add printer**.
2. Fill in **Name** ("Luna"), **Moonraker URL** and **API key**. Leave the key empty if Moonraker does
   not ask for one.
3. **Tags** are optional words to match against plates, such as `big-bed` or `0.6-nozzle`.
4. Under **Place**, pick a place and a free cell, or leave **No place**.
5. Press **Add printer**.

![The Add printer dialog with the name, the Moonraker address, the API key, tags and place](../../screenshots/en/add-printer.png)

The manager connects at once. The printer's tile shows its state within a few seconds. If it stays
offline, open the printer's settings: the **Connection** section says what went wrong, such as an address
it cannot reach or an API key Moonraker refused.

## 2. Give it a profile

The profile says which sliced files fit the printer. Profiles belong to printer models, which you manage
on **Printer models**: press **Add model** for your own model, or **Update the printer database from
Orca Slicer** to import the models Orca Slicer knows. Each model has one or more profiles, usually one
per nozzle size, such as "Cat Tower 0.4".

A model you add by hand has no profile yet: press **Add profile** under it, once for each nozzle. Use the
names your slicer gives the printer, such as "Cat Tower" for the model and "Cat Tower 0.4" for the
profile. A file you upload then finds its profile by itself; with other names you pick the profile when
you link the file.

A printer with two independent heads (IDEX) prints in several modes: one head at a time, both heads
printing the same parts side by side (copy), or the second head printing them mirrored (mirror). Such a
printer is one model whose profiles are its modes. The import from Orca Slicer turns its "COPY MODE" and
"MIRROR MODE" models into copy and mirror profiles of the printer's model, and a profile you add by hand
gets its **Mode** next to the nozzle fields. Give the printer the single profile of its nozzle: it prints
the copy and mirror plates of that nozzle too, and its settings say so under the **Profile**. Starting
copy and mirror plates comes later; for now the farm refuses them with a reason.

Then open Luna's page, press **Printer settings**, pick the **Profile** in the **General** section and
press **Save**. The same section sets the **Files folder** when several printers on one computer share
one gcodes folder.

On a printer whose `T0` and `T1` macros keep a spool each, the section also lists its **Filament
sensors**. Say for each one whether it watches **T0**, **T1** or the **Whole printer**. When the sensor of
T1 sees no filament, only the plates that print with T1 wait, and T0 prints on. A sensor of the whole
printer stops every plate, and that is what each sensor does until you choose. Klipper does not report
where a sensor sits, so the farm cannot fill this in for you.

## 3. Put it in its place

If you skipped the place in step 1, open **Printers and places** and drag Luna into a free cell, or use
the printer's **Move** button. A printer keeps printing while you move it here.

## 4. Choose its mode

The **Mode** switch on the printer's page says what the printer is open to:

- **Auto**: the scheduler may start prints on it from its queues, when the scheduler is on (see
  [Let the farm start prints](../daily-work/scheduler.md)). You can still start prints by hand.
- **Manual**: the printer works as usual, and the scheduler leaves it alone.
- **Out of service**: broken or being repaired. Nothing starts on it.

A new printer starts in **Manual**, so the farm starts nothing on it by itself. When Luna is ready to
take plates from its queues, open its page and switch **Mode** to **Auto**.

Changing the mode needs `printers.operate`; operators and admins have it.

## 5. Confirm the first check

A printer the manager has just connected to shows **Needs a check**, with the reason "First
connection". The manager has never seen this printer, so it cannot know whether its bed is clear. Until
someone looks, nothing starts on it by itself, though its mode stays as you set it. A start by hand opens
the check first.

![Smudge's page with Needs a check after its first connection, and the Checked, ready to run button](../../screenshots/en/printer-needs-check.png)

Go to the printer, take anything off the bed, and press **Checked, ready to run** on its page. The same
check comes back later whenever the manager could not watch the printer, for example after a power cut
or a failed print. Confirming a check needs `printers.operate`.

## Next

[Connect Spoolman](spoolman.md), or skip it and [send files from a slicer](slicer-address.md).
