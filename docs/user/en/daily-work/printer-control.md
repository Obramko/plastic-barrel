---
title: Control a printer
description: Pause, resume and cancel a print, exclude an object of it, heat, set fans, move the head, load filament, do a cold pull, level, measure the bed screws and the bed, take a controlled bed measurement, and run allowed macros from the manager.
---

# Control a printer

Most of what you would open the printer's own web interface for is on its page in the manager: the
print actions under its name and the **Control** tab. The examples use Ginger, an idle "Cat Tower".

## Pause, resume and cancel

Under the printer's name sit its actions as icons; hover or long-press one to see its name.

- **Print** (a printer, brass) opens the start of a print, as on [Print from the
  manager](../getting-started/first-print.md).
- **Pause the print** (brass) and **Resume the print** (green) act at once. Resume works for any pause, and a
  nozzle you switched off during the pause is heated back first.
- **Cancel the print** (a square in a red outline) asks first: "Cancel the print on Ginger? The plate is lost." **Keep printing**
  goes back. A cancelled print delivers no parts, and the printer then needs a check before anything
  starts on it (see [Check a printer](checks.md)).
- **Filament** (a spool, brass while you can change filament) opens **Change filament…**, which [leads you
  through the change](spools.md#change-the-filament-or-the-spool), and **Load filament…** and **Unload
  filament…** on their own. While the printer prints, all three are greyed with the reason.
- **Restart** (a circular arrow) opens **Restart Klipper…** and **Restart firmware…**. While a print
  runs or is paused they read **…after the print**: see [Restart after the print](#restart-after-the-print).
  Only for people who may operate printers, and never on a kiosk.
- **Emergency stop** (a red octagon) stands apart at the right. It asks once, as before. It reaches the
  printer at once, whatever else the printer or the manager is doing, and answers as soon as the printer
  has stopped.

On a phone the icons sit on one row with the stop at the right edge, and the mode switch takes the width
under them.

### When Klipper is busy

Klipper takes a pause or a cancel only after the command it is running. At the start of a print that can
be a bed mesh, which takes minutes. When the printer has not answered within five seconds, the question
closes and the page says that the cancel waits: Klipper cancels when the command ends. Pause and cancel
are gone from the row until then.

![Luna's page on a phone: the cancel waits while Klipper is still running a command, with the emergency stop and Restart firmware](../../screenshots/en/printer-cancel-waiting.png)

If the printer must stop now, use **Emergency stop**, or **Restart firmware**. The restart asks first and
says that the print is lost: it resets the printer's boards and ends whatever they run, and the printer
then needs a check. Neither waits for the cancel. The kiosk shows the stop but not the restart.

Another action, such as a bed mesh from the **Control** tab, holds the printer the same way: the tab says
so at the top and offers **Restart firmware** under it.

## Exclude an object

When one object of a plate goes wrong, say a wand handle comes off the bed, the printer can skip it and
finish the others. Under **Current print** on the printer's page, **Exclude an object…** opens a picture of
the bed as you see it from the front, with every object of the print numbered where it lies. The object
printing now is drawn in the colour of printing and reads **Printing now** in the list; an object already
skipped is dashed and reads **Excluded**.

![Luna's page on a phone: four wand handles on the bed, the second printing now, the third excluded, the fourth picked, with Exclude object 4 under them](../../screenshots/en/printer-exclude-object.png)

Pick the object on the bed or in the list. The dialog says what follows: the printer skips it for the rest
of the print, this cannot be undone, and its parts count as rejects. **Exclude object 4** sends it. The last
object still printing cannot be excluded; cancel the print instead.

The button is there while a print runs or is paused, for a printer whose Klipper config has
`[exclude_object]`, to people who may cancel prints. The objects come from the file, so its slicer must
have labelled them for Klipper; for a file without them the dialog says so. The kiosk does not offer it.

## Restart after the print

After you change Klipper's configuration, the printer has to restart before the change takes effect, and a
restart in the middle of a print loses it. **Restart** under the printer's name lets the manager wait for
you:

- On a printer that is free (no print running or paused), **Restart Klipper…** and **Restart firmware…** ask
  the same question as the restart of a stopped Klipper and restart at once. **Restart Klipper** reloads the
  configuration; **Restart firmware** also resets the printer's boards.
- While a print runs or is paused, the same items read **Restart Klipper after the print…** and **Restart
  firmware after the print…**. They ask first: "Restart firmware on Luna after the print?" Once you press
  **Restart after the print**, the manager waits. When the print ends, or you cancel it, and nothing else
  holds the printer, it restarts the printer the way you chose.

![Luna's page on a phone while it prints: the firmware restarts once the print ends, as asked, with Do not restart](../../screenshots/en/printer-restart-after-print.png)

While the restart waits:

- The printer page says what waits, who asked and when, with **Do not restart** to take it back.
- The printer's card on the farm page reads **Restart after the print**.
- No print starts on the printer, from the scheduler, a repeat, the slicer or by hand, until the restart has
  gone. The start says **Restarts after the print**.

The manager never restarts a printer by itself: only a press arms it. The **Printer log** on the
**System** tab records who asked, who took it back and the restart itself: "Firmware restarted after the
print, as Bob asked". If the printer does not take the restart, the log says so, and prints start again as
usual. A restart does not mark the printer as checked, and a routine restart over a live connection does not
ask for a check either.

## The Control tab

![Ginger's Control tab: heat and fans and maintenance on the left, movement and macros on the right](../../screenshots/en/printer-control.png)

The tab holds four blocks: **Heat and fans**, **Movement**, **Maintenance** and **Macros**. On a phone
they stack in that order, with links at the top that jump to each.

![Ginger's Control tab on a phone, the blocks stacked under the jump links](../../screenshots/en/printer-control-phone.png)

An action the printer does not take now stays in place, greyed, with the reason under it, such as
"Printing: moves are not available". When the printer is offline or a start holds it, one line at the top
says so instead.

A printer that waits for a check takes heat, fans, moves, loading, the cold pull and the bed screws, so you
can look it over with them. The macros, **Level**, **Measure** and **Save…** wait until someone presses **Checked**,
with "Waits for a check: mark the printer as checked first". A printer out of service takes every action:
that is where repairs happen.

### The printer switches to manual

While a printer in **Auto** has no print, a line at the top of the tab says that the first action here
switches it to manual. After that action the mode switch shows **Manual** with the time and what you did,
such as "Manual since 18:52: Bob homed the printer". Return it to
**Auto** when you are done. If you forget, the manager reminds you after 30 minutes; **Remind about a
printer left in manual after (minutes)** under **Maintenance** in the printer's, its model's, its
profile's or the farm's settings changes that, and 0 turns the reminder off. In the Telegram bot it reads "Ginger is still in manual. Return it to auto?", with
**Back to auto**. When the switch came from a kiosk, there is nobody to remind, so the reminder goes to
everyone Ginger's notifications reach and to the group chats. Pausing, resuming and cancelling a print never
change the mode.

### Heat and fans

Each heater shows its temperature and target, a field for the target with **Set**, the spool's
temperature (the last print's on this printer) and **Off**. The spool's temperature and **Off** act at
once. **Switch heaters off** switches every heater off; it waits while a print runs.

Fans follow under a line: the part cooling fan and any `fan_generic`, in per cent, with **Set**, **Full**
and **Off**. During a print the file sets the part cooling fan again at the next layer. The fans Klipper
runs by itself, such as the hotend fan, are only named.

### Movement

**Home all axes** and **Motors off** come first, with the head's position once it is homed. Pick a step
of 0.1, 1, 10 or 50 mm and press an arrow; Z moves 10 mm at most. Moves wait while a print runs, and
homing and motors off wait during a pause, since the nozzle would come down on the print or the head would
lose its place.

The arrow you pressed shows a spinner until the head arrives. The other arrows, homing and motors off take no
press until then.

#### Move with the camera

When you are not at the printer, press **Move with camera…** beside the heading. It opens the camera's picture
and the movement controls together, over the whole page.

![Ginger's movement dialog: the camera's picture on the left, the step, the arrows, homing and the folded heat on the right](../../screenshots/en/move-with-camera.png)

The arrows, homing and forced moves work as on the tab. The emergency stop is at the top right, and **Light**
lies over the corner of the picture when the camera has a light you may switch. **Heat** at the bottom shows
the temperatures; press it to set them. With several cameras, pick one above the picture.

![The same dialog on a phone: the picture at the top, the step and the arrows under it](../../screenshots/en/move-with-camera-phone.png)

The picture may lag behind the head by a second or more, so before you press again wait for the picture as
well as for the arrow. The arrows are not turned to the camera: **X+** moves the way the printer calls X+,
even where the camera shows that as left.

The button is there when the printer has a camera that its page shows. A kiosk doesn't have it.

#### Forced moves

After a power cut the nozzle may sit on the part or against the bed, and homing would drag it across.
Klipper no longer knows where the axes are, so it refuses a normal move too. **Forced moves (FORCE_MOVE)**
under the arrows moves the head anyway, as the same switch does in Fluidd.

Turning it on asks once: "Turn on forced moves?" Nothing stops the axis at the end of its travel or at the
bed, so look at the printer before you press **Turn on**.

![The question before forced moves turn on: this can damage the printer, and nothing stops the axis at the end of its travel or at the bed](../../screenshots/en/force-move-dialog.png)

While it is on, the arrows are red. Each press moves the axis at once by the step you picked, in any
direction, homed or not. To lift a nozzle off a part, pick 1 or 10 mm and press **Z+**. Turning the switch
off asks nothing, and it is off again whenever you open the tab or the dialog with the camera.

![Ginger's Movement block with forced moves on: the switch is brass and the arrows are red](../../screenshots/en/force-move-on.png)

Klipper doesn't notice a forced move. An axis that wasn't homed still isn't, and one that was homed is no
longer where Klipper believes it is. The dialog with the camera therefore shows how far the forced moves
went, such as "By force: Z +10 mm", instead of the position. If the connection drops during a forced move,
nobody knows whether it went, so the dialog says "By force: distance unknown": look before you press again.
Once the way is clear, press **Home all axes**.

Forced moves wait while a print runs and work during a pause. If you force the head aside in a pause, the
print goes on shifted by as much. A kiosk doesn't have the switch, and neither do printers with a round bed,
such as a delta.

Klipper must allow the command. When the switch is grey, the tab shows what to add to the printer's config.
Add it to `printer.cfg` yourself and restart Klipper; the manager doesn't edit that file.

```
[force_move]
enable_force_move: True
```

An axis with several motors turns them one after another, half a millimetre at a time, so the bed stays
nearly level. That takes time: 10 mm on a bed with three motors may take 8 seconds. On a CoreXY printer both
belt motors turn, so the head moves straight. On other belt arrangements, such as a hybrid CoreXY or a
printer with two heads, only the motors named after the axis turn: the head may move at an angle, and **X**
moves the first head.

#### Z offset

**Z offset during a print** shifts the nozzle by 0.01, 0.025 or 0.05 mm with **Closer to the bed** and
**Further from the bed**, during a print or a pause. One print's offset stays within 1 mm either way. The
offset lasts until the print ends; save it afterwards with **Save to config**.

### Maintenance

Each row says what it runs and has its button.

- **Load filament** and **Unload filament** (**Load…**, **Unload…**) open a dialog with the nozzle
  temperature from the last print on this printer, which you can change. On a printer with several tools,
  pick the **Tool** first. Press **Load**: the nozzle heats, then the printer runs its macro. The nozzle
  stays hot afterwards; switch it off under heat. Both work during a pause too. To change filament step by
  step, use **Change filament…** [under the printer's name](#pause-resume-and-cancel).
- **Cold pull** cleans a clogged nozzle. Without a macro of its own it has **Start…**, which leads you
  through four steps: **Heat** to 250 °C, push the filament through and press **Next**, wait while it cools
  to 90 °C, pull. **Stop**, **Done** or closing the dialog switches the nozzle off. Change the two
  temperatures before **Heat**; the dialog starts from the printer's **Cold pull** settings under
  **Maintenance**.
  With a macro bound to the cold pull, the row has **Run** instead.

  ![The cold pull dialog on Ginger at step 1 of 4, with the hot and cold temperatures and Heat](../../screenshots/en/cold-pull-dialog.png)

- **Level the gantry** (**Level**) and **Bed mesh** (**Measure**) home the printer first. A bed mesh lands
  in the bed level history while the bed level check is on (**Printer settings → Maintenance**). With the
  check off the printer still measures and keeps the mesh, but the manager records nothing.
- **Bed screws** (**Measure…**) shows on a printer with `[screws_tilt_adjust]` in its config, or with a
  macro bound to it. See the next part.

#### Bed screws

Klipper's `SCREWS_TILT_CALCULATE` probes the bed over each levelling screw and works out how far to turn
it. The manager runs it and draws the answer on the bed.

1. **Measure…** opens the dialog on the bed temperature, from the last print on the printer. Change it if
   you like; 0 measures the bed as it is. Press **Measure**.
2. The bed heats ("Heating the bed: 42 of 60 °C"), the printer homes, then the probe goes over each screw
   ("Measuring: screw 2 of 4"). Keep your hands off the bed meanwhile. You may close the dialog; the
   printer carries on, and **Measure…** opens it again on the progress.
3. The result shows the bed as you see it standing in front of the printer, the back at the top. The first
   screw is the base: "Base, leave it". Every other screw says "Level" or how far to turn it and which way,
   such as "1¼ turns clockwise", with Klipper's `01:15` and its height above the base under it. A screw
   counts as level within the screw tolerance, 0.05 mm unless set otherwise.
4. Turn the screws the result names and press **Measure again**. It starts at once, at the same bed
   temperature.

![The bed screws of Ginger: two of three out of tolerance, each screw beside its corner of the bed with its turn](../../screenshots/en/bed-screws-dialog.png)

With four screws in the corners the labels stand beside them; any other bed numbers its screws and lists
them. When every screw is level the dialog says "Screws level" and offers **Measure the bed mesh** while the
bed is still hot; with the bed level check on, that mesh lands in the bed level history. A printer that waits for a check measures its
mesh only after someone presses **Checked**.

The bed stays hot between measurements. **Done** switches it off when the manager heated it. The dialog
shows Klipper's last result until Klipper restarts.
- **Save to config** (**Save…**) is active when Klipper holds a change or a Z offset waits; the row says
  which. It asks first and lists what is saved, then Klipper restarts, which takes up to a minute.

### Macros

The macros an admin allowed for this printer, each with Klipper's description and **Run**. **Run** starts
the macro at once, without parameters and without asking: someone allowed it on purpose. A macro the
printer no longer has stays greyed with "Not on the printer". Macros run only on an idle printer, need
`printers.macros` (admins), and never show on a kiosk.

## Measure the bed

A quick mesh from a print says roughly how flat a bed is. A controlled measurement is the careful one:
the bed at a fixed temperature, soaked, probed the same way each time, so the values over months can be
compared. It needs the bed level check on, a probe and a `[bed_mesh]` section in the printer's
configuration, and the permission `printers.measure`.

On the printer page, the **Bed level** panel has **Measure bed** under the latest values. The printer
must be idle with Klipper ready and its plate cleared; otherwise the button is off and says why, such as
"Clear the plate first." A printer out of service asks first, since its hotend or bed may be out. The
measurement works in manual mode and with a check open, and changes neither. Under a print block that
forbids measurements it names the block first, such as "Block “neighbours sleep” until 07:00.", and
measures only after **Measure anyway**.

![The Bed level panel of Ginger: the newest mesh as a picture, the controlled measurement against its limit and Measure bed](../../screenshots/en/bed-level-measure.png)

The manager then:

1. waits for a power slot when the printer's power source is busy;
2. homes the printer when it is not homed;
3. heats the bed to the measurement temperature (the fixed one in the settings, or the temperature
   without a plate, 60 °C unless set otherwise) and, when set, the nozzle;
4. moves the head over the middle of the bed at the soak height and waits for the heat, then for the
   soak time, 20 minutes unless set otherwise;
5. homes the printer again, even when it is homed, so that it takes its height reference with the bed and
   the head at the measuring temperature: a printer that checks its Z height against that reference after
   the mesh would otherwise report lost steps;
6. runs the measurement command, `BED_MESH_CALIBRATE PROFILE=plastic_barrel ADAPTIVE=1` unless set
   otherwise. On a printer with `[exclude_object]` and a rectangular bed, the manager first defines one
   object over the whole area the mesh covers. Klipper then probes all of that area and keeps the mesh in
   no profile, so nothing waits for **SAVE CONFIG** in Mainsail or Fluidd afterwards;
7. forgets that object, removes the `plastic_barrel` profile if Klipper saved the mesh there after all,
   loads the mesh that was active before (or clears it) and switches off what it heated and the motors.
   It never sends `SAVE_CONFIG`.

Klipper keeps a removed profile as a change to save until it restarts. So a printer without
`[exclude_object]`, or with a round bed, still offers **SAVE CONFIG** after a measurement. So does a
printer whose `BED_MESH_CALIBRATE` is a macro that passes none of the parameters on (adaptive meshing
macros often do this): it saves every mesh as `default`, the farm's and those of its own start macro
alike. Saving there writes nothing of the farm's, but Klipper restarts.

The panel shows the step under way. **Stop the measurement** stops it after the command that runs; the
heaters go off. The measurement lands in the bed level history as done, failed with the printer's words,
or interrupted. A controlled value over the limit opens the bed warning; one within it closes it. A
failed measurement on request sets no check: you are there and see the error.

A measurement can be done and still fail to put the earlier mesh back, for example when the printer drops
off the network at the end. The line under it in **History and chart** says so: the measured mesh is then
the active one.

A changed limit, for the farm, a profile or one printer, judges the latest controlled measurement and the
latest quick mesh again, as if they had just been taken. A raised limit closes the bed warning when no
result is over it any more; a lowered one opens it, with its notification, when a result now is. A quick
mesh counts only when it came after the controlled measurement, so it never closes a warning a controlled
one opened. A warning that stays shows the new limit.

The manager stops at once and sends nothing more when a print starts from the printer's screen.

When the printer drops off the network or Klipper is not ready for a moment, the manager waits up to 90
seconds and carries on; the soak time keeps counting, since the printer holds the heat by itself. When the
printer is still out of reach after that, the measurement stops as interrupted, and the bed level history
lists it under **Runs that did not finish** with the reason, such as "Ginger is offline; the farm waited
90 s for it to come back". Heat it could not switch off goes off once the printer is back and idle, unless
someone set the heater to another temperature meanwhile.

A Klipper restart switches the heaters off, and some printers switch a heater off again a few seconds
later, from their own start-up macros. So right after a restart the manager first lets Klipper finish: the
panel shows "Waiting for Klipper to finish starting" and nothing is sent. When Klipper restarts during a
measurement, the measurement stops without probing and is listed as interrupted, with "Klipper restarted
during the measurement". Press **Measure bed** again when you are ready; a measurement the farm started by
itself is repeated without you.

The manager probes only a bed that is at the temperature of the measurement. It checks this right before
the probe, and stops when the bed was switched off or set to another temperature on the way.

### Measurements the farm runs by itself

With **Automatic controlled measurement** on as well (farm, model or printer settings, under the bed
level), the scheduler measures a bed once the last controlled measurement is older than the interval, 7
days unless set otherwise. It does so only on a printer in auto that is idle, cleared, without a check
and outside a block that forbids measurements:

- in front of the plate the scheduler chose, when that plate still ends in the same visit with the
  measurement first. The decision log then says "Bed measurement first", and the plate starts once the
  measurement is done; a start you confirmed stays confirmed;
- on a printer with nothing to print, whenever it is ready, at the temperature without a plate.

**Forced measurement** ("Every" so many days) sets a longer limit: past it the measurement goes first even when it delays
the plate. The panel shows "Automatic measurement" with the step under way; there is no stop button, but
switching the printer to manual stops the measurement before its next command. A measurement the farm
started that fails sets a check, "Bed measurement failed", since the next print would likely fail too.
When the farm finds no free time for more than twice the interval, the panel says so quietly under the
button, such as "Controlled measurement overdue: no free time for 15 days."; nothing is notified.

## On a kiosk

The kiosk's printer screen has a **Control** button beside the mode switch. It opens the same panel in
place of the printer screen, without the macros, with **To the printer** to go back and the print icons
on top. The manager records what was done there under the kiosk's name.

![Control for Ginger on the kiosk: To the printer, the filament button and the emergency stop on top, heat and fans on the left, movement on the right](../../screenshots/en/kiosk-control.png)

## Who may do what

| What | Permission | Who has it by default |
|---|---|---|
| Pause and resume a print | `prints.pause` | operators, admins, kiosks |
| Cancel a print, exclude an object of it | `prints.cancel` | operators, admins, kiosks |
| Heat, fans, home, move, motors off, Z offset | `printers.control` | operators, admins, kiosks |
| Move an axis that is not homed | `printers.control` | operators, admins; a kiosk never |
| Load and unload filament, cold pull, level, bed screws, bed mesh, save to config | `printers.maintain` | operators, admins, kiosks |
| Run the allowed macros | `printers.macros` | admins; a kiosk never |
| Use the [console](printer-console.md) | `printers.console` | admins; a kiosk never |
| Switch the heaters or the motors off on a printer with no print, emergency stop | `printers.operate` | operators, admins, kiosks |
| Restart Klipper or the firmware, now or after the print | `printers.operate` | operators, admins; a kiosk never |
| Measure the bed under fixed conditions | `printers.measure` | operators, admins; a kiosk never |
| Set up the macros (next section) | `printers.manage` | admins |

The Telegram bot does none of this, apart from **Switch off** under the warning about heaters or motors left
on and **Back to auto** under the reminder about manual (see [Work from the chat bot](chat-bot.md)).

## What the manager records

Every action except a heater's target lands in the **Printer log** on the printer's **System** tab, with who
did it: "Axes homed by Bob", "Macro run by Bob", "Object excluded by Bob" with the object's name. Moves, Z offset steps and fan speeds by one person within a
minute make one entry. A move of an axis that was not homed reads "Axis moved without homing by Bob". A command the printer refused is logged too, with the printer's answer. A bed screw
measurement reads "Bed screws measured by Bob", with the screws to turn and the bed temperature:
"front right CW 01:15; 1 of 3 out of 0.05 mm; bed 60 °C".

The log also keeps, from when until when, what stopped the printer from printing: "Waiting for a check:
Print failed" until someone confirms the check, and "Offline" while the farm could not reach the
printer. A loss no longer than **Lost connection without a check, idle printer (seconds)** is left
out. "Klipper restarted" with
no name is a restart nobody asked for in the manager, for example one from the printer's own screen.

## Set up the macros

![The Maintenance section of Ginger's settings: the bed level, the screw tolerance, the cold pull temperatures and the macros for actions](../../screenshots/en/printer-maintenance-settings.png)

**Printer settings → Maintenance** holds, under the bed level:

- **Bed screws**: **Screw tolerance, mm**. A screw closer than this to the base screw counts as level. The
  default 0.05 mm is about 6 minutes of a turn on an M3 screw. **Farm settings → Maintenance** sets it for
  every printer.
- **Cold pull**: the nozzle temperature to push the filament through at, 250 °C by default, and to pull
  it out at, 90 °C. They apply when no macro is bound to the cold pull. Set them on a model for all its
  printers, such as 280 and 110 for a model that prints hot, and on one printer only where it differs.
- **Remind about a printer left in manual after (minutes)**: see
  [The printer switches to manual](#the-printer-switches-to-manual).
- **Macros for actions**: the macro each maintenance action runs. An empty field says where its value
  comes from, such as "From the model: UNLOAD_FILAMENT" or "None: the app guides step by step" for the cold
  pull. **Bed screws** takes a macro without parameters: the manager heats the bed and homes first, and
  reads the result from Klipper either way. **Macro parameters** names the macro's temperature and tool parameters for loading, unloading and
  the cold pull; with a temperature parameter the macro gets the temperature, without one the manager
  heats the nozzle first.
- **Allowed macros**: the printer's macros with their descriptions. Tick the ones people may run. Macros
  whose names start with `_`, and `PRINT_START`, `PRINT_END`, `START_PRINT`, `END_PRINT`, `PAUSE`, `RESUME`,
  `CANCEL_PRINT` and `SAVE_CONFIG`, are not in the list: they have their own buttons or must not run alone.
  A list set on the printer replaces its model's; **Use the model's list again** goes back.

A printer model and a profile have the same section, for all their printers. Changing it needs
`printers.manage`.

## Printer quirks and your own Klipper config

Some printers do things the farm has to know about, such as a stock Klipper config that needs a change
before the printer runs well on a farm. The manager knows a list of such **quirks**. A quirk is on only
where you tick it; the manager never turns one on because a printer looks like a model it knows. Where a
quirk changes the Klipper config, the manager keeps the change in its own file, `plastic-barrel.cfg`, on
every printer the quirk is ticked for, so a new printer of the same model gets it too.

**Printer settings → Quirks** holds them. A printer model and a profile have the same tab, for all their
printers.

![The Quirks section of Tom's settings: the Creality K1 group with The mainboard fan stops with the nozzle fan ticked from the model, and Own Klipper config under it](../../screenshots/en/printer-quirks-settings.png)

- The quirks come in groups, such as **Creality K1**. A group with a ticked quirk is open; click a group's
  name to open the others.
- On a model, tick a quirk for all its printers. On a profile or a printer the checkbox shows what applies
  and says **From the model** while it follows the model; once you change it, **As in the model** goes
  back.
- **The mainboard fan stops with the nozzle fan** is for a Creality K1-series printer with Helper Script.
  There the mainboard fan stops when the nozzle cools, and at the next start the printer's own fan check
  pauses the print with a fan error. The quirk keeps the fan running whenever the printer is on. The
  manager writes it only to a printer whose config has `[multi_pin heater_fans]`,
  `[temperature_fan soc_fan]` and `[fan_feedback]`; on any other printer it stays out of the file.
- **Starting from the printer's screen prepares the print** is for the same printers. Before any file
  started on its screen, **Cleared** and **Cleared, repeat** included, the printer heats, wipes the
  nozzle and marks the print as prepared, so the next print skips its homing, wipe and bed mesh. With the
  quirk the manager starts its next print over that heat, the repeat or the next plate from the queues
  (see [Clear a plate](clear-plates.md)), and Klipper forgets a preparation that no print used after three
  minutes. The manager changes the printer's config only where its `START_PRINT`, `PRINT_PREPARED` and
  `PRINT_PREPARE_CLEAR` are the stock ones; otherwise the panel says **Not written** and names the macro
  that differs.
- **Own Klipper config**, under the quirks, takes Klipper sections in Klipper's own syntax, for a change
  no quirk covers. The manager puts them last in the file, so they win over the quirks. It refuses text
  outside a section, an `[include]`, the `SAVE_CONFIG` block and the manager's own `_PB_` macros, and says
  which line is wrong. It does not check what the values mean: a wrong one can keep Klipper from starting
  after the next restart. An empty field follows the level above; a printer's text replaces its model's
  whole, it does not add to it.

Ticking a quirk needs `printers.manage`. Changing your own Klipper config needs
`printers.klipper_config` as well, which only the admin has unless you give it to another role.

Once the file carries something, the printer's page shows the **Klipper config from the farm** panel:

![The Klipper config from the farm panel on Tom: printer.cfg does not include the farm's file yet, the line to add, and The mainboard fan stops with the nozzle fan from the model, not running yet](../../screenshots/en/printer-klipper-config.png)

1. Add `[include plastic-barrel.cfg]` once, at the very end of `printer.cfg`, before the `SAVE_CONFIG`
   block. Klipper takes the last value of a section it reads twice, so the line has to come after the stock
   sections the quirks change.
2. Restart Klipper: **Restart after the print** in the menu at the top. The manager never restarts a
   printer for this by itself.
3. Each line of the panel then says **Applied**, or **Overridden** with the option that a section later in
   `printer.cfg` sets to another value. A quirk the printer's config lacks sections for says **Not written**
   and names them.

If you made such a change by hand before, in a file of your own that `printer.cfg` includes, replace that
include line with `[include plastic-barrel.cfg]` and restart. Nothing breaks if both lines stay for a
while: the values are the same. The manager never edits or deletes a file other than its own, so delete the
old file in Fluidd or Mainsail when you no longer need it.
