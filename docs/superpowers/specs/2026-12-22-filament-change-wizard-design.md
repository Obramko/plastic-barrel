# Guided filament change: design

A flow that leads a person through changing the filament of a printer: the printer unloads, the person
pulls the old filament out, puts the new one in, says whether it runs clean, and the farm knows the new
spool at the end. It extends the printer control design (`2026-11-15-printer-control-design.md`, section 6)
and changes one of its rules (see "What changes in an older design").

The owner settled the questions on 2026-12-22. What the builder decided is marked **[default]**.

## Why

Today a change is three separate things: Unload, Load, and choosing the spool in the Filament panel. The
person has to know the order, stand by the printer to see when to act, and remember to tell the farm which
spool went in. A forgotten spool means wrong weights and plates started on the wrong colour.

## Not in this design

- The chat bots. Changing filament is work with hands at the printer. Since 2026-12-26 the bot writes down a changed spool, and
  loads or unloads when told to (bot commands design, "The spool and the filament"); it does not lead through a change.
- Printers without load and unload macros. The flow does not start there; the menu item is grey and says
  what to set.
- Loading and unloading on their own. They stay in the menu as they are.

## Where it starts

The spool icon in the row of buttons at the top of the printer page, on a kiosk too. Its menu gets a first
item, **Change filament…**, above **Load filament…** and **Unload filament…**.

The colours of the row change with it (mockup `docs/design/filament-change/3-row-colours.png`):

| Button | Look |
|---|---|
| Print | brass |
| Filament | brass while filament can be changed (idle or paused), plain while it cannot |
| Pause | brass |
| Resume | green |
| Cancel the print | red outline |
| Restart | plain |
| Emergency stop | filled red, the only one |

The Filament panel and "Needs you" keep their places.

## The steps

The flow is a dialog over the page. Every step where the person must act is headed by a hand icon, **Your
move**, and a large line that says what to do; a step where the printer works is headed **The printer is
working** in blue and asks for nothing.

1. **What goes in.** The spool on the printer now, the spool to put in with the reason it is suggested,
   the nozzle temperature. **Another spool** opens the list in place. **Decide later** starts at once and
   asks at the end. On a printer with several heads the head comes first; the one that needs filament is
   chosen **[default]**.
2. **Unloading** (the printer). It heats the nozzle and runs the unload macro.
3. **Pull the old filament out** (the person). **It is out**, or **Unload again** when it is stuck. A
   filament sensor moves this step on by itself, only here and only when it read filament as the step began
   and then none.
4. **Put the new filament in** (the person). **It is in, load it.** Nothing feeds before the press.
5. **Loading** (the printer).
6. **Does it run clean?** (the person). **Yes, clean**; **Feed more**, which extrudes 50 mm at 5 mm/s, as
   many times as pressed; **It did not load, try again**, for filament that caught somewhere on the way.
   That goes back to step 4 with the words to free the filament, cut its tip and put it in again, and with
   **Unload first** for filament the gears hold.
7. **Done.** Which spool the farm wrote down, with **Another spool was put in**. With **Decide later** the
   step asks for the spool and the flow ends only once the farm has it. On a farm without Spoolman the
   filament is typed in here, as in the Filament panel.

Every step up to **Does it run clean?** shows what the filament sensors of the head see, live (owner,
2026-12-22). No filament is no alarm there. A sensor that only sees movement is left out **[default]**: it
says nothing while nothing prints.

The last buttons depend on where the flow began:

- idle, and the flow took the printer from auto: **Done, back to auto** and **Leave in manual**;
- idle, and the printer was in manual: **Done**;
- in a pause: **Resume the print** and **Not yet**.

A printer a person marked empty has nothing to unload: its flow starts with step 4 **[default]**.

**Stop the change** is on every step after the first and asks once. On an idle printer the nozzle goes off.
When the old filament is out and the new one has not loaded, the printer is marked empty, so nothing starts
on it **[default]**.

## Rules

1. **Nothing the printer would refuse today.** Unloading and loading are the existing maintenance actions,
   with their checks, their lock, their heating and their log entries. Feeding more has the same rule as
   loading: idle or paused, never while a print runs, never offline.
2. **The server keeps the step.** One change per printer, in the database. Any device and any person with
   the permission can carry on; the printer page and the kiosk show **The filament change goes on: …** with
   **Continue**. A press names the step it was made on, and one made on a step already left is refused
   (`change_moved_on`), so two people cannot feed twice.
3. **The nozzle goes off after 15 minutes** in which nobody acted while the flow waits for a person. The
   step stays. Whatever the printer does next heats first.
4. **A failure stays on its step** with the printer's own answer, **Try again**, and a way past it: after a
   failed unload the person may say the filament is out. A server that restarts while the printer works
   shows the step as interrupted, with the same choices.
5. **No print starts during a change.** Every start is refused with `filament_change_open`, the
   scheduler's too, whatever the mode.
6. **A print that resumes ends the change**, from the farm or from the printer's screen.
7. **The first action takes an auto printer to manual**, as any control action does. The flow remembers
   that it did.
8. In a pause, the nozzle returns to the target it had before the change once the filament runs clean, so
   the print goes on as its file asks **[default]**. On an idle printer the nozzle goes off at the end.
9. The permission is `printers.maintain`, as for loading. Writing the spool down comes with it, as the
   flow is one piece of work. Back to auto needs the permission the mode switch needs, resuming the one
   Resume needs; without it the button is not there.

## Which spool is suggested

| When | Suggested |
|---|---|
| Paused at a planned change | the filament of the next slot |
| Paused for any other reason | the filament that is on the printer |
| Idle, and a plate in the printer's queues does not take what is loaded | filament for the first such plate |
| Idle, and every plate takes it, or there is none | the filament that is on the printer |

Among the spools of that filament, those on another printer are left out. Started spools come before new
ones while they hold enough for the plate; then the order of the spool list. When nothing fits, the step
says so and opens the list.

The temperature is the hotter of the last print's on that head and the file's for the plate or the slot
**[default]**: the old filament has to melt too.

## Approaches

| Approach | For | Against |
|---|---|---|
| The server keeps the step and runs the printer (chosen) | the phone may sleep; two people see one state; the sensor and the 15 minutes work with nobody looking | a table and routes |
| The dialog keeps the step, as the cold pull does | no server work | the step is lost with the tab, and a hot nozzle has nobody to switch it off |
| One macro on the printer (`M600`) | the printer's own screen shows it | not every printer has one, and it knows nothing about spools |

## What changes in an older design

Printer control design, 6.3: "The farm does not extrude by itself." It does now, in one case: **Feed more**
of this flow, 50 mm at 300 mm/min, as one typed step of the write guard that saves and restores the G-code
state around it. 50 mm is Klipper's own default limit for a move that only extrudes
(`max_extrude_only_distance`), so a printer with default settings takes it. Klipper refuses it on a nozzle
colder than `min_extrude_temp`.
