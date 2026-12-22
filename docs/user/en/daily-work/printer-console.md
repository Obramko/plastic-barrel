---
title: Use the printer's console
description: Read what the printer says, send it a G-code command, find a command in the printer's list, and know what the console doesn't check.
---

# Use the printer's console

The **Console** tab on a printer's page shows what the printer says and sends it G-code. Use it for work
that has no button in the manager, such as tuning a heater's PID or running a macro with a parameter. Only
admins see the tab, unless you give the permission **Use the printer console** to another role. A kiosk
never has it, and the chat bots send no G-code.

A wrong command can damage the printer, and the console doesn't stop you. For heat, movement, filament and
leveling use the [Control tab](printer-control.md), which checks what it sends.

![Ginger's Console tab: commands and the printer's answers with one error in red, the command field with Send, and the list of the printer's commands on the right](../../screenshots/en/printer-console.png)

## Read the output

The console shows the last 500 lines and adds new ones about once a second. Commands start with `>` and
include those sent from the printer's own web interface. An error is red and starts with "Error:".

The output follows the newest line. Scroll up to read earlier ones, and press **To the newest** to go back.
The manager doesn't store the output: the printer keeps the last thousand lines until its Moonraker
restarts.

## Send a command

1. Type into **G-code command**, such as `PID_CALIBRATE HEATER=extruder TARGET=220`. For several commands
   at once, start each new line with Shift+Enter or paste them.
2. Press **Send** or Enter.

The field empties and the command appears in the output. If Klipper refuses it, its answer is there in red.
The up and down arrows bring back the last 50 commands sent from this browser, so you can correct one and
send it again.

You don't have to wait for a long command. Klipper runs commands one after another, so the next one, or a
button of the manager, takes effect when the long one ends. If it must stop now, use **Emergency stop** or
**Restart firmware**.

**Commands of this printer** lists the commands that Klipper describes, with your macros among them. Search
by name or description and press one to put it into the field. Basic G-code such as `G1` or `M104` works too,
though Klipper doesn't list it.

## The console doesn't protect the printer

The console sends what you type at any time, also during a print, and doesn't ask whether you are sure.

- **During a print** a command that moves or heats can ruin it. Use the buttons for heat, pause and cancel.
- **A print you start here** (`SDCARD_PRINT_FILE`, `M24`) skips the checks of the plate and the spool. The
  **Print** tab makes them.

Only an offline printer takes nothing. After an emergency stop Klipper answers most commands with an error,
but `FIRMWARE_RESTART` works.

`M112` works as **Emergency stop** and doesn't wait for other commands. The lines sent with it are dropped.

## What happens to the printer

With no print, a command switches a printer in **Auto** to **Manual**, as the Control tab does, so the
scheduler starts nothing while you work. Return it to **Auto** when you are done. Questions such as `M105`
don't change the mode, and neither does a command sent during a print or a pause.

The **Printer log** on the **System** tab records each command with the person who sent it, and Klipper's
answer when it refused. After a command that heats, moves or homes, the manager shows what Klipper reports,
as after any other action.
