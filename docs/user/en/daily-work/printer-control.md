---
title: Control a printer
description: Pause, resume and cancel a print, heat, set fans, move the head, load filament, do a cold pull, level, measure the bed and run allowed macros from the manager.
---

# Control a printer

Most of what you would open the printer's own web interface for is on its page in the manager: the
print actions under its name and the **Control** tab. The examples use Ginger, an idle "Cat Tower".

## Pause, resume and cancel

Under the printer's name sit its actions as icons; hover or long-press one to see its name.

- **Print** (a printer, brass) opens the start of a print, as on [Print from the
  manager](../getting-started/first-print.md).
- **Pause the print** and **Resume the print** (brass) act at once. Resume works for any pause, and a
  nozzle you switched off during the pause is heated back first.
- **Cancel the print** asks first: "Cancel the print on Ginger? The plate is lost." **Keep printing**
  goes back.
- **Filament** (a spool) opens **Load filament…** and **Unload filament…**. While the printer prints, both
  are greyed with the reason.
- **Emergency stop** (a red octagon) stands apart at the right. It asks once, as before.

On a phone the icons sit on one row with the stop at the right edge, and the mode switch takes the width
under them.

Pausing and resuming need `prints.pause`, cancelling `prints.cancel`; operators, admins and kiosks have
both.

## The Control tab

![Ginger's Control tab: heat and fans and maintenance on the left, movement and macros on the right](../../screenshots/en/printer-control.png)

The tab holds four blocks: **Heat and fans**, **Movement**, **Maintenance** and **Macros**. On a phone
they stack in that order, with links at the top that jump to each.

![Ginger's Control tab on a phone, the blocks stacked under the jump links](../../screenshots/en/printer-control-phone.png)

An action the printer does not take now stays in place, greyed, with the reason under it, such as
"Printing: moves are not available". When the printer is offline or a start holds it, one line at the top
says so instead.

### The printer leaves the scheduler

While a printer in **Auto** has no print, a line at the top of the tab says that the first action here
switches it to manual. After that action the mode switch shows **Manual** with the time and what you did,
such as "Manual since 18:52: Bob homed the printer", and the scheduler gives it no print. Return it to
**Auto** when you are done. If you forget, the manager reminds you after 30 minutes
(`manualReminderMin`). Pausing, resuming and cancelling a print never change the mode.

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

**Z offset during a print** shifts the nozzle by 0.01, 0.025 or 0.05 mm with **Closer to the bed** and
**Further from the bed**, during a print or a pause. The offset lasts until the print ends; save it
afterwards with **Save to config**.

### Maintenance

Each row says what it runs and has its button.

- **Load filament** and **Unload filament** open a dialog with the nozzle temperature from the last print
  on this printer, which you can change. Press **Load**: the nozzle heats, then the printer runs its
  macro. The nozzle stays hot afterwards; switch it off under heat.
- **Cold pull** without a macro of its own leads you through four steps: **Heat** to 250 °C, push the
  filament through and press **Next**, wait while it cools to 90 °C, pull. **Stop**, **Done** or closing
  the dialog switches the nozzle off. Change the two temperatures before **Heat**.
- **Level the gantry** and **Bed mesh** home the printer first. A bed mesh lands in the bed level
  history.
- **Save to config** is active when Klipper holds a change or a Z offset waits. It asks first and lists
  what is saved, then Klipper restarts, which takes up to a minute.

These need `printers.maintain`; heat, fans and movement need `printers.control`. Operators, admins and
kiosks have both.

### Macros

The macros an admin allowed for this printer, each with Klipper's description and **Run**. A macro the
printer no longer has stays greyed with "Not on the printer". Macros run only on an idle printer, need
`printers.macros` (admins), and never show on a kiosk.

## On a kiosk

The kiosk's printer screen has a **Control** button beside the mode switch. It opens the same panel in
place of the printer screen, without the macros, with **To the printer** to go back and the print icons
on top.

## Set up the macros

![The Maintenance section of Ginger's settings: the macros for actions and the allowed macros](../../screenshots/en/printer-maintenance-settings.png)

**Printer settings → Maintenance** holds, under the bed level:

- **Macros for actions**: the macro each maintenance action runs. An empty field says where its value
  comes from, such as "From the model: UNLOAD_FILAMENT" or "None: the app guides step by step" for the cold
  pull. **Macro parameters** names the macro's temperature and tool parameters for loading, unloading and
  the cold pull; with a temperature parameter the macro gets the temperature, without one the manager
  heats the nozzle first.
- **Allowed macros**: the printer's macros with their descriptions. Tick the ones people may run. A list
  set on the printer replaces its model's; **Use the model's list again** goes back.

A printer model and a profile have the same section, for all their printers. Changing it needs
`printers.manage`.
