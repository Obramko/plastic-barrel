# A Klipper config file the farm manages, and printing on after a runout: design

Status: designed with the owner on 2026-11-27 (backlog F213). Not built.

The farm writes one Klipper config file, `plastic-barrel.cfg`, into each printer's config folder, and
keeps it up to date. The owner includes it in `printer.cfg` once; from then on the farm decides what is
in it. Its first use: when the filament sensor sees the filament end, the printer prints N more
millimetres before it pauses, so the filament in the tube between the sensor and the head is used.

Decisions the owner made are marked **[owner]**. Values the owner did not rule on are marked
**[default]**.

Related designs: the main design (`2026-10-25-farm-manager-design.md`: 4.5.10 filament sensors, 4.5.14
the runout forecast, 4.5.16 a spool replaced at a runout, 4.10.7 sensors and pause causes), the printer
control design (`2026-11-15-printer-control-design.md`, the write guard) and F208, restart after print
(PR #406: `restartAfterPrint`, the `restart_waiting` start hurdle).

## 1. The problem

{1.1} Some printers have their filament sensor far from the head. Whiskers has 600 mm of tube from the
sensor to the extruder. Klipper pauses as soon as the sensor sees the filament end (`pause_on_runout`),
and the 600 mm in the tube is thrown away at every runout. On a farm that runs a spool a day per printer
that adds up.

{1.2} Klipper has no setting for "print on for N mm after a runout". A `filament_switch_sensor` either
pauses at once (`pause_on_runout: True`) or runs its `runout_gcode` and nothing else. So `printer.cfg`
has to change whatever the farm does.

## 2. Where it lives **[owner]**

{2.1} A Klipper macro counts the N mm and pauses, not the farm. Klipper keeps counting when the farm
loses the connection or restarts. If the farm counted and sent the `PAUSE` itself, a dropped Wi-Fi link
in the middle would leave the printer printing without filament to the end of the plate.

{2.2} The owner does not copy macros by hand. The farm writes the file and the owner adds one line,
once, at the very end of `printer.cfg`, before Klipper's `SAVE_CONFIG` block (the
`#*# <---------------------- SAVE_CONFIG ---------------------->` comment):

```
[include plastic-barrel.cfg]
```

Klipper merges sections of the same name and the later value wins, so a file included last can change
options of sections defined earlier, such as a sensor's `pause_on_runout`.

## 3. The managed file **[owner]**

{3.1} The file is a general mechanism through which the farm manages a printer's Klipper config. The
runout length is its first case; later features add their own sections to it. The farm owns the file
whole: it starts with a comment that says so, and the farm overwrites any edit.

{3.2} The file holds a stamp, a macro with no G-code of its own:

```
[gcode_macro _PB_CONFIG]
variable_version: "<hash>"
gcode:
```

The hash covers everything in the file except the values the farm can change live (3.5). Klipper reports
a macro's variables in its status, so the farm sees which version Klipper loaded.

{3.3} The farm writes the file through Moonraker (`POST /server/files/upload`, `root=config`) when it
connects to a printer whose Klipper is ready and whenever what the file should hold changes, but only if
the file on the printer differs from it. The file goes only to printers the farm may write to
(`PB_PRINT_WRITE_HOSTS`), and the name `plastic-barrel.cfg` is the only config file the farm ever writes.
A refused or failed write is logged on the server and tried again at the next connection. **[default]**
A printer gets the file only once it has something for it: today a runout length above 0 once the
model, profile and printer values are merged. A printer with nothing for the file and no file from the
farm gets no upload at all. **[owner]** A file the farm put there is never deleted: when the length
goes back to 0 the farm writes the version with 0, since Klipper does not start when a file that
`printer.cfg` includes is missing. **[owner]**

{3.4} The printer page shows the file's state, from the facts:

| State | How the farm knows | What the page says |
|---|---|---|
| Not included | `printer.cfg` has no `[include plastic-barrel.cfg]` line (the farm reads the file) | the line to add and where |
| Restart needed | the line is there, but the version Klipper loaded (3.2) is missing or older than the file | "plastic-barrel.cfg changed. Restart Klipper to apply it", with F208's restart after print |
| Up to date | the loaded version is the file's | nothing more |

A printer whose length is 0 shows none of this, whatever the state, unless Klipper waits for a restart.
The farm never restarts Klipper for this by itself: only a person's press does, through F208's "Restart
after print" (owner, 27 November 2026, in F208). **[owner]** A printer whose settings need the file
(a runout length above 0, 4.1) and whose file is not up to date also shows the state as a warning on the
printer page, since the setting does nothing yet. **[default]**

{3.5} Values that change often go into the file as macro variables and also reach Klipper live:
`SET_GCODE_VARIABLE MACRO=<macro> VARIABLE=<name> VALUE=<number>` sets a macro's variable without a
restart. The farm sends it whenever the value Klipper reports differs from the setting, and the file
carries the same value for Klipper's next start. The write guard lets this command through only for the
farm's own macros (names that start with `_PB_`) and only with a number. **[default]**

## 4. Printing on after a runout

{4.1} The setting `runoutExtraMm`, "Print on after the filament runs out, mm", is set on a printer
model, a profile or a printer, never on the farm. **[owner]** Integer, 0 to 5000, default 0: pause at
once, as today. The owner sets it to the length from the sensor to the nozzle less a margin: 550 for
Whiskers' 600 mm tube.

{4.2} The file holds the runout macro and a watcher:

```
[gcode_macro _PB_RUNOUT]
variable_extra_mm: 550
variable_start_mm: -1
gcode:
  # Runs from the sensor's runout_gcode while a print runs.
  # Without a length it pauses at once; otherwise it notes the filament used so far and starts watching.

[delayed_gcode _PB_RUNOUT_WATCH]
gcode:
  # Once a second: pauses when the print used extra_mm since start_mm and clears start_mm;
  # waits while the print is paused; stops and clears start_mm when the print ended or was cancelled.
```

The macro measures with `print_stats.filament_used` times `gcode_move.extrude_factor`, so the flow
multiplier counts as real filament. A print a person pauses in the middle keeps the count, and the
watcher goes on after the resume. **[default]**

{4.3} For every `filament_switch_sensor` the printer has, the file adds

```
[filament_switch_sensor <name>]
pause_on_runout: False
runout_gcode: _PB_RUNOUT
```

but only while the printer's runout length is above 0, and only for a sensor that pauses on a runout
(`pause_on_runout: True`) and has no `runout_gcode` of its own, as Klipper reported it before the file
took over. A sensor with its own runout G-code is left alone, and the printer page says the length does
not apply to it. Motion sensors are never touched: they report a jam, and a jam pauses at once.
**[default]** Changing the length from 0 to more, or back to 0, changes the file and needs a restart;
changing it between two lengths above 0 does not (3.5). **[default]**

{4.4} While the macro counts, the sensor reads no filament and the print runs. The farm reads the
macro's `start_mm` and `extra_mm` and shows the printer as "running out" on its tile and its page:
"Spool ran out, pause in about 12 min" when the plate's consumption gives a time (4.5.14), else "Spool
ran out, pause in about 550 mm". **[owner]** No notification and no bot message: the pause that follows
notifies as today ("Print paused: out of filament"). **[owner]** The pause is a runout pause as before:
the sensor still reads no filament, so the adapter marks it (4.5.10) and the spool question (4.5.16)
works as it does now.

{4.5} When the print ends before the N mm are used, the spool is out and the sensor still reads no
filament, but no pause happened. Klipper fires a runout only when the sensor changes during a print, so
the next print would start and run without filament to its end. The farm therefore starts nothing on
a printer without filament. **[owner]**

- A start hurdle `no_filament` holds a printer whose switched-on switch sensor reads no filament, or
  whose last print ended while the macro counted. The player skips it and a manual start names the
  hurdle, as with `not_cleared`.
- The farm keeps the second case in the printer's runtime, so it survives a restart of the manager,
  because many firmwares switch the sensor off outside prints (4.10.7) and the reading alone says
  nothing then. It clears when a switched-on sensor reads filament again or the printer records a
  spool change (4.5.5, 4.5.13). **[default]**
- The tile shows such a printer in the Load filament group, as a runout pause does. **[default]**
- The filament left in the tube is lost in this case. The macro does not carry the count over to the
  next print: Klipper restarts the count at each print, and a restart in between would lose it.
  **[owner]**

## 5. The runout forecast and the advice

{5.1} Nothing changes in the forecast (4.5.14). It already leaves the tube out. With a runout length the
pause comes N mm later than the sensor's runout, closer to the end of the spool Spoolman counts, and the
miss each runout measures (`runout_check`) is taken at the pause, so the learned width follows by
itself. The runout advice and the start dialog of a repeat use the same forecast and change with it.
**[default]**

## 6. Out of scope

- Printers that are not Klipper. The setting has no effect there.
- Several sensors at different distances on one printer: one length per printer applies to every
  switch sensor it has.
- A sensor's own `runout_gcode` run after the farm's (4.3 leaves such a sensor alone).
- Writing any other config file, editing `printer.cfg`, or restarting a printer without a person.
