---
title: Use the printer's console
description: Read what the printer says, send it a G-code command, find a command in the printer's list, and know what the console refuses during a print.
---

# Use the printer's console

The **Console** tab on a printer's page shows what the printer says and sends it G-code. Use it for work
that has no button in the manager, such as tuning a heater's PID or running a macro with a parameter. Only
admins see the tab, unless you give the permission **Use the printer console** to another role. A kiosk
never has it, and the chat bots send no G-code.

A wrong command can damage the printer. For heat, movement, filament and leveling use the
[Control tab](printer-control.md), which checks what it sends.

![Ginger's Console tab: commands and the printer's answers with one error in red, the command field with Send, and the list of the printer's commands on the right](../../screenshots/en/printer-console.png)

## Read the output

The console shows the last 500 lines and adds new ones about once a second. Commands start with `>` and
include those sent from the printer's own web interface. An error is red and starts with "Error:".

The output follows the newest line. Scroll up to read earlier ones, and press **To the newest** to go back.
The manager doesn't store the output: the printer keeps the last thousand lines until its Moonraker
restarts.

## Send a command

1. Type one line into **G-code command**, such as `PID_CALIBRATE HEATER=extruder TARGET=220`.
2. Press **Send** or Enter.

If Klipper refuses the command, its answer shows under the field and the line stays there for you to
correct. The up and down arrows bring back the last 50 commands sent from this browser.

A long command keeps the printer busy. A line at the top then says what runs, since when and who sent it,
and the next command waits. If it must stop, use **Emergency stop** or **Restart firmware**.

**Commands of this printer** lists the commands that Klipper describes, with your macros among them. Search
by name or description and press one to put it into the field. Basic G-code such as `G1` or `M104` works too,
though Klipper doesn't list it.

## What the console refuses

- **During a print**, running or paused, it sends only commands that neither move nor heat: questions such as
  `M105` and `STATUS`, messages such as `M117`, and tuning such as `M220`, `M221`, `SET_FAN_SPEED` and
  `SET_PRESSURE_ADVANCE`. It refuses your macros too, because the manager can't tell what they do.
- **Starting a print** (`SDCARD_PRINT_FILE`, `M23`, `M24`) is refused at any time. Start it on the **Print**
  tab, where the manager checks the plate and the spool.
- **An offline printer**, or one whose Klipper has stopped, takes no commands. You still see the output while
  the printer's Moonraker answers.

`M112` works at any time and doesn't wait for other commands: it is the same as **Emergency stop**.

## What happens to the printer

A command switches a printer in **Auto** to **Manual**, as the Control tab does, so the scheduler starts
nothing while you work. Return it to **Auto** when you are done. Questions such as `M105` don't change the
mode.

The **Printer log** on the **System** tab records each command with the person who sent it, and Klipper's
answer when it refused. After a command that heats, moves or homes, the manager shows what Klipper reports,
as after any other action.
