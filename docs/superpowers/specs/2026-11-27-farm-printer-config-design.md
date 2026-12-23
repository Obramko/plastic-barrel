# A Klipper config file the farm manages, and printing on after a runout: design

Status: sections 1 to 6 designed with the owner on 2026-11-27 (backlog F213) and built (#408, #409).
Section 7 designed with the owner on 2026-11-28 (backlog F184, quirks). Not built.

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

## 7. Quirks and own Klipper text for a printer model (F184)

{7.1} Some printer models need a change to their stock Klipper config to work on a farm. The first case
is a Creality K1C with Helper Script installed. Its stock `printer.cfg` drives the mainboard fan (pin
`PB2`) together with the hotend fan, under `[multi_pin heater_fans]`, so the mainboard fan stops when
the nozzle cools below 40 °C. Helper Script's `[temperature_fan soc_fan]` drives the same pin but
never switches it back on. At the next start the nozzle heats faster than the fan check reports the
fans running again. The screen software then records "mainboard fan abnormal" (fault 502) or "throat
fan abnormal" (fault 109) and pauses the print a few minutes later. The fix that ended the pauses moves
`PB2` to `soc_fan` alone and shortens the fan check's delays:

```
[multi_pin heater_fans]
pins: nozzle_mcu:PB5

[temperature_fan soc_fan]
target_temp: 30.0

[fan_feedback]
print_delay_time: 1
current_delay_time: 1
```

The farm carries such changes in `plastic-barrel.cfg` (section 3), so every printer of the model gets
them and a new one gets them without hand work. Two kinds exist: quirks and own Klipper text.
**[owner]**

{7.2} **Quirks.** A quirk ("Примха" in Ukrainian) is something one kind of printer does that the farm
has to know about. The farm knows a list of quirks, kept in the code and filled over time. **[owner]**

- Each quirk has its own on/off setting, set on a printer model, a profile or a printer and resolved
  the same way as other settings (the printer's value wins, then the profile's, then the model's); the
  default is off. A profile or a printer can turn off a quirk its model has on. **[owner]**
- A quirk is **only ever on because a person ticked it.** The farm never turns one on because it finds
  a macro or a variable of a known name on a printer: another firmware can mean something else by the
  same name, and a farm acting on it would move or heat a printer blind. Checks of the printer's
  config (below) only hold a ticked quirk back; they never stand in for the tick. **[owner]**
- A quirk can carry sections for `plastic-barrel.cfg`, change what the farm does, or both.
- Each quirk belongs to a group with a free name: a vendor and series ("Creality K1"), a device ("Plate
  ejector"), a home-made add-on ("DIY MMU"). **[owner]**
- A quirk with sections lists the config sections it changes and needs to exist already, and may also
  need a stock macro to read exactly as expected before the farm overrides it. The farm writes the
  quirk's sections only to a printer whose Klipper config passes those checks, so a quirk ticked for
  the wrong model never stops Klipper from starting. A quirk held back shows on the printer page with
  what it misses. **[default]**

The first quirk is `quirkBoardFan` in the group "Creality K1": "The mainboard fan stops with the
nozzle fan", the three sections of 7.1. It needs `multi_pin heater_fans`, `temperature_fan soc_fan`
and `fan_feedback`. A K1C without Helper Script has no Moonraker, so the farm never manages one and
needs no variant for it. **[owner]** The second is "Starting from the printer's screen prepares the
print" (7.10).

{7.3} **Own Klipper text.** An extra setting, `klipperConfigText`, "Own Klipper config", holds Klipper
config in its own syntax for a model, a profile or a printer, for a change no quirk covers yet. **[owner]**
The nearest level wins whole, as with any other setting; the text of a profile does not add to the
model's. **[default]** The farm checks its form and refuses, with the reason: text outside a section,
a line that is not an option, a comment or an indented continuation, an `[include]` section, Klipper's
`#*#` `SAVE_CONFIG` lines, and sections of the farm's own macros (names that start with `_PB_`). Up to
20,000 characters. **[default]** It does not check what the sections mean: a wrong value can keep
Klipper from starting after the next restart, which is why the text has its own permission (7.4).

{7.4} **Who may change them.** Ticking a quirk needs `printers.manage`, like the other settings of a
model, a profile or a printer: a quirk is tested code that cannot stop Klipper from starting (7.2). Changing the own text at any level needs a new permission, `printers.klipper_config`, that no
built-in role holds; the admin has it as it has every permission, and a kiosk never does. A request
that changes the text without it is refused (`missing_permission`). **[owner]**

{7.5} **In the file.** The file holds, in this order: the stamp, the runout macro and sensor sections
(section 4), the sections of each quirk that applies, in the order of the code, under a comment with
its name, and last the own text under a comment that names the level it comes from. Klipper merges
sections of the same name, so the later value wins and the own text can change what a quirk set. The version (3.2) covers all
of it. **[default]** A printer gets the file once it has something for it: a runout length above 0, a
quirk with sections that applies, or own text that is not empty (3.3 extended). Turning everything off writes the file
without those parts; the file is never deleted (3.3). **[default]**

{7.6} **Whether Klipper runs them.** The stamp says Klipper loaded the file, not that its values won: on
18 November a hand-made include that sat too early in `printer.cfg` lost to a stock section further
down. So once Klipper runs the file's version, the farm compares every single-line option the quirks
and the own text set with the merged config Klipper reports (`configfile.config`): the same text, or
the same number (`30` and `30.0` match). An option with another value is overridden by a section that
comes later in `printer.cfg`. Options with multi-line values, such as a macro's G-code, are not
compared. **[default]**

{7.7} **On the printer page.** A panel "Klipper config from the farm" shows the file's state once (the
line to add, the restart needed, or up to date; 3.4) and lists what the file carries, each with the
level it comes from: the runout length, each quirk with sections and the own text. **[default]** Each
of them shows one of:

| State | When | What the page says |
|---|---|---|
| Applied | Klipper runs this version and every option compared holds | "Applied" |
| Pending | Klipper does not run this version of the file yet: the include line is missing or a restart is needed | the file's state line of 3.4 |
| Overridden | Klipper runs this version, but some option has another value | the options and "a section later in printer.cfg overrides it" |
| Held back (quirks only) | the printer's config lacks a section the quirk needs, or a stock macro differs | what is missing |

The panel appears only when the file carries something or waits for a restart. The filament sensor
panel keeps the note on sensors the runout length does not apply to (4.3). **[default]**

{7.8} **Moving printers off a hand-made file.** The farm has no code for a file someone made by hand,
such as a `fan-overrides.cfg` with the same sections. The owner ticks the quirk on the model,
replaces the hand-made include line in `printer.cfg` with `[include plastic-barrel.cfg]` and restarts
Klipper through F208. If both lines stay, nothing breaks: the values are the same and Klipper merges
them. The hand-made file stays on the printer until the owner deletes it; the farm never deletes or
edits a file other than its own. **[owner]**

{7.9} **No automatic resume.** F184 first proposed that the farm resume such a false pause by itself.
It does not: a "mainboard fan" pause (502) and a "throat fan" pause (109) both reach Klipper as a plain
`PAUSE` with no reason in its log, and a real throat fan failure can clog the hotend. The change in 7.1
ended these pauses: six starts after it, cold nozzles included, and no new fault on either printer.
**[owner]**

{7.10} **Starting from the printer's screen prepares the print** (Ukrainian «Запуск з екрана принтера
готує друк»; group "Creality K1", setting `quirkScreenPrepares`). Renamed from "The screen prepares a
print by itself" on 02.12. **[owner]** A K1-series screen prepares every file a person starts on it,
"Cleared" and "Cleared, repeat" included (F139): it homes, wipes the nozzle, heats the bed to 50 °C
and runs the stock `PRINT_PREPARED`, which sets `START_PRINT`'s `prepare` variable to 1 and writes
`print prepared` on the console. The next `START_PRINT` then skips its homing, nozzle wipe and bed
mesh and sets `prepare` back to 0. With the quirk ticked:

- The farm lets a repeat go on over that heat (PR #416's exception). On a printer without the quirk
  a repeat over heat is refused as before. **[owner]**
- After a plain "Cleared" from the screen, the farm also starts its next plate over that heat: the
  queue player takes the printer as ready, its check passes it and the start goes on over the heat,
  logged as a start over the printer's own preparation. Before 02.12 a K1C stood with the bed at
  50 °C until someone turned the heaters off. **[owner, 02.12]**
- Any heat counts as the preparation's while Klipper keeps the preparation, three minutes after
  `print prepared` (the forget below): a start of the farm's in that time takes the preparation.
  Later the heat is still the preparation's as long as every heater that is on has the target the
  preparation left or one the farm set, until a print starts or the heat goes off. A start goes on
  over it, and the print does the full preparation. A target a person changed makes it their heat.
  Heat with no `print prepared` behind it, and the same heat on a printer without the quirk, still
  stop every start of the farm's. A clean restart of the manager keeps the preparation.
  **[my call, 23.12]** Before this the heat became a person's after three minutes, so a K1C that
  waited longer than that for its plate ({7.3a} of the scheduler rethink, no power, an empty queue)
  stood hot with a clear bed until someone turned its heaters off.
- A printer in auto that heat of any other kind keeps from starting says so on its tile, on its page
  and in the decision log. **[my call, 23.12]**
- Klipper forgets a preparation no print used, by itself: the quirk's sections override
  `PRINT_PREPARED` with its two stock lines plus `UPDATE_DELAYED_GCODE ID=_PB_FORGET_PREPARATION
  DURATION=180`, and `[delayed_gcode _PB_FORGET_PREPARATION]` runs the stock `PRINT_PREPARE_CLEAR`.
  A print that starts within three minutes takes the preparation and clears the flag itself; a print
  later does the full preparation. This holds when the farm is down and for a print started from
  Fluidd, and it keeps model-specific code out of the farm's shared start. **[owner]**
- The farm writes these sections only to a printer whose `START_PRINT` has `variable_prepare` and
  whose `PRINT_PREPARED` and `PRINT_PREPARE_CLEAR` read exactly as the stock K1-series macros (or as
  the farm's own override), so the override never drops lines a firmware update added. **[default]**

{7.11} **In the settings.** A model, a profile and a printer have a tab "Quirks" ("Примхи"). It lists
every group, each with its quirks as checkboxes; a group with a ticked quirk is open, the others are
folded. **[owner]** On a profile and a printer a checkbox shows what applies and, below, where it
comes from ("from the model"); once changed, a button "As in the model" (or "As in the profile")
clears the own value. **[owner]** The own Klipper text sits on the same tab, under the list. **[owner]**
