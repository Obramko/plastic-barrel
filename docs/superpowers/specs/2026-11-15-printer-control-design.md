# Printer control and maintenance: design

Status: designed with the owner on 2026-11-15 (backlog F171, with F34, F35 and F78); the screens and
fan control agreed the same day (section 12). Not built.

The app starts prints, stops a printer in an emergency, restarts Klipper, switches stray heat off and
resumes a print paused at a filament change. Everything else a person does at a printer (pause, cancel,
heat, home, move, load filament, calibrate, run a macro) happens in the printer's own web interface. This
design brings that work into the app.

Decisions the owner made are marked **[owner]**. Values he did not rule on are marked **[default]** and
listed in section 15.

Related designs: the main design (`2026-10-25-farm-manager-design.md`, "the main design"), the
scheduler design (`2026-10-28-scheduler-design.md`), the kiosk design
(`2026-10-29-kiosk-mode-design.md`) and the notifications design (`2026-11-13-notifications-design.md`).

## 1. What the app can do

{1.1} Print actions, on the print that runs or is paused:

| Action | What the printer gets |
|---|---|
| Pause | `printer.print.pause` (Klipper's `PAUSE`, or the printer's own macro of that name) |
| Resume | `printer.print.resume`, for any pause, not only a filament change |
| Cancel | `printer.print.cancel` |

{1.2} Control:

| Action | What the printer gets |
|---|---|
| Set a heater's target | `SET_HEATER_TEMPERATURE` for one heater the printer lists, within its `max_temp` |
| Cool everything | `TURN_OFF_HEATERS` (today's "Switch heaters off") |
| Set a fan's speed | `M106 S<0-255>` for the part cooling fan `[fan]`, `SET_FAN_SPEED FAN=<name> SPEED=<0-1>` for a `[fan_generic]` (4.7) |
| Home | `G28`, all axes |
| Move an axis | a relative move of X, Y or Z by a fixed step, wrapped in `SAVE_GCODE_STATE` / `RESTORE_GCODE_STATE` |
| Motors off | `M84` |
| Babystep | `SET_GCODE_OFFSET Z_ADJUST=… MOVE=1` |

{1.3} Maintenance:

| Action | What the printer gets |
|---|---|
| Load filament | the printer's load macro (section 6) |
| Unload filament | the printer's unload macro (section 6) |
| Level the gantry | `Z_TILT_ADJUST` or `QUAD_GANTRY_LEVEL`, or the macro bound to it |
| Calibrate the bed mesh | `BED_MESH_CALIBRATE`, or the macro bound to it |
| Cold pull | the farm's guided steps, or the macro bound to it (6.5) |
| Save to the config | `Z_OFFSET_APPLY_PROBE` or `Z_OFFSET_APPLY_ENDSTOP` when the offset changed, then `SAVE_CONFIG` (6.6) |

{1.4} Macros: any `gcode_macro` on the printer's allow-list, by its bare name, without parameters
(section 7).

{1.5} There is no free G-code console. Every command is a typed step that the write guard checks
(section 13). People who need a console still have the printer's own interface. **Changed on
2026-12-22:** administrators have a console on the printer page, see
`2026-12-22-printer-console-design.md`, ADR 0024 and ADR 0025.

## 2. When an action is allowed

{2.1} By the printer's job state. **[owner]**

| Action | Printing | Paused | Idle |
|---|---|---|---|
| Pause | yes | — | — |
| Resume | — | yes | — |
| Cancel | yes | yes | — |
| Set a heater's target | yes | yes | yes |
| Set a fan's speed | yes | yes | yes |
| Babystep | yes | yes | no |
| Move an axis | no | yes | yes |
| Home | no | no | yes |
| Motors off | no | no | yes |
| Load and unload filament, cold pull | no | yes | yes |
| Level the gantry, bed mesh, save to the config | no | no | yes |
| Macros | no | no | yes |

{2.2} Homing is refused while paused: homing Z lowers the nozzle onto the print. **[default]** Motors
off is refused while paused for the same reason: the head would lose its place. **[default]**

{2.3} Everything except the emergency stop is refused when the printer is offline or Klipper is not
`ready`, when the server may not write to the printer (`print_writes_off`), and while a start holds the
printer (`start_in_progress`). The emergency stop and the Klipper restart keep their own rules.
**[default]**

{2.4} A printer that waits for a check ("needs check") takes every action except macros, levelling, the
bed mesh and saving to the config. A person checks the printer with exactly these actions: heats it,
homes it, moves the head. **[owner]**

{2.5} A printer out of service takes every action. That is where repairs happen. **[default]**

{2.6} Babystep goes in steps of 0.01, 0.025 and 0.05 mm, and the total offset of one print is held
within ±1 mm. **[default]** Axis moves go in steps of 0.1, 1, 10 and 50 mm for X and Y, and 0.1, 1 and
10 mm for Z. Klipper itself refuses a move on an axis that is not homed or out of its range, and the app
shows Klipper's answer. **[default]** Since 2026-12-22 a switch
sends moves past homing and limits; see `2026-12-22-move-unhomed-axis-design.md`.

## 3. The scheduler

{3.1} The first control or maintenance action on a printer in auto that has no job (idle, or waiting
for a check) switches it to manual. A scheduler job under way on it stops at once, as for any switch to
manual (#246). Print actions (1.1) and any action on a running or paused print do not change the mode:
the scheduler does nothing while a print runs. **[owner]**

{3.2} The switch is an ordinary mode change. A person returns the printer to auto as today. **[owner]**
The printer log gets an entry `switched_to_manual` with the person, the channel and the action that
caused it, and the printer keeps who switched it and when the last control action was, for the
reminder. The printer page says so: "Manual since 14:10: Bob homed the printer". **[default]**

{3.3} A printer out of service stays out of service. A printer already in manual stays in manual.
**[default]**

{3.4} Reminder. When a printer switched to manual this way has no job and nobody has acted on it for
`manualReminderMin` (30 minutes) since the last control action, the farm reminds the person who switched
it: "Tiger is still in manual since 14:10. Return it to auto?", with a button that returns it. **[owner]**
The value sits on the catalogue scale (farm, model, profile, printer); 0 turns the reminder off.
**[default]** It is sent once per switch and closes when the mode changes or a print starts. A switch
from a kiosk has no person to remind; the reminder goes to the people on site and to the dispatcher, by
the routes of the notifications design. **[default]**

## 4. Heat and fans

{4.1} The control tab shows every heater the printer lists with its temperature and target, a field
for the target and two quick values: "the spool's temperature" and "off". The field stays visible under
each heater, and a quick value acts at once, without "Set". **[owner]**

{4.2} The spool's temperature comes, in this order, from the spool's filament in Spoolman (its
extruder and bed temperatures), from the last print file on that tool, and otherwise the person types
it. **[default]**

{4.3} "Cool everything" switches every heater off. With no job on the printer it is today's
`heaters-off` and needs only `printers.operate`; on a paused print it sets every target to 0 and needs
`printers.control`. **[default]**

{4.4} Every target a person sets is a row of `heater_actions` with purpose `person`, as today. **[default]**

{4.5} The farm never lowers a target by itself, also not when a person forgot one. The `left_on`
warning and the reminder of 3.4 deal with that. **[default]**

{4.6} A nozzle a person turned off during a pause is heated back before the resume: the app sets the
target the nozzle had before (the `found_c` of that command), waits until it is reached, then resumes.
Some `RESUME` macros do not heat, and an extrusion from a cold nozzle grinds the filament. **[default]**

{4.7} Fans. The app sets the speed of the part cooling fan (`[fan]`) and of every `[fan_generic]`, in
whole percent from 0 to 100. Fans that Klipper runs by itself (`heater_fan`, `controller_fan`,
`temperature_fan`) are only named, with "they run by themselves". A fan is named by its Klipper object
name (`fan`, `fan_generic chamber`), as a heater is by its reading. Setting a speed is allowed in every
job state, like a heater's target, and needs `printers.control`. During a print the file sets the part
cooling fan again at the next layer, and the row says so. "Cool everything" stays heaters only. A fan the
printer does not offer is refused with `unknown_fan`. **[owner]** The owner added fans on 2026-11-15
while the screens were drawn; the first version of this design left them out.

## 5. Movement

{5.1} Home, the axis pad, motors off and babystep sit together on the control tab. **[owner]**

{5.2} A babystep during a print lasts until the print ends. The offset can be saved afterwards (6.6).
While a print's offset is not saved, the overview carries a hint "Unsaved Z offset −0.05 mm".
**[owner]**

## 6. Maintenance

{6.1} Every maintenance action has a **binding** on the catalogue scale: the macro or command to run,
and optionally the name of its temperature parameter and the name of its tool parameter. For example,
Simba's model binds loading to `FILAMENT_IN` with `EXTRUDER_TEMP` and `TOOL`. A printer's value overrides
its profile's, which overrides its model's, which overrides the farm's. **[owner]**

{6.2} The default binding is what the printer has: `LOAD_FILAMENT` and `UNLOAD_FILAMENT`;
`Z_TILT_ADJUST` or `QUAD_GANTRY_LEVEL`, whichever the printer lists; `BED_MESH_CALIBRATE`. With no binding
and nothing found, the action has no button until someone sets one. **[owner]**

{6.3} Loading and unloading run only the printer's macro. The farm does not extrude by itself.
**[owner]** The temperature is the spool's temperature on that tool (4.2) and can be changed before the
start. When the binding names a temperature parameter, the value goes there. When it does not, the app
first heats the nozzle to that temperature, waits until it is reached and then runs the macro.
*Changed 2026-12-22:* the guided filament change extrudes 50 mm by itself on **Feed more**, see
`2026-12-22-filament-change-wizard-design.md`.
**[default]** On a printer with several tools the person picks the tool; the binding's tool parameter
gets its number. A printer with several tools and no tool parameter in the binding loads on the active
tool only. **[default]**

{6.4} Levelling and the bed mesh home the printer first when it is not homed. After a bed mesh the farm
records the measurement in the bed level history, as a check by a person (trigger `manual`). **[default]**

{6.5} Cold pull. With a bound macro the button runs it. Without one the app leads the person:

1. "Heating to 250 °C." The farm sets the nozzle target and waits.
2. "Push the filament through until it comes out clean, then press Next."
3. "Cooling to 90 °C." The farm sets the target and waits.
4. "Pull the filament out sharply now." The nozzle goes off when the person presses Done or leaves.

The two temperatures are settings on the catalogue scale (`coldPullHotC` 250, `coldPullColdC` 90) and
can be changed before the start. **[owner]** The term stays "cold pull" in Ukrainian as well; it is not
translated. **[owner]** The steps live in the browser; the farm only sends heat
targets. A person who closes the page leaves the nozzle at its last target, and the `left_on` warning
covers that. **[default]**

{6.6} Save to the config. A button "Save to config" is active only on an idle printer when Klipper says
a save is pending (`configfile.save_config_pending`) or a babystep offset is waiting. It first applies
the offset (`Z_OFFSET_APPLY_PROBE` on a printer with a probe, `Z_OFFSET_APPLY_ENDSTOP` otherwise), then
sends `SAVE_CONFIG`. It asks first and says what is saved: the Z offset with the command that applies
it, the sections Klipper holds (`configfile.save_config_pending_items`, such as `bed_mesh default`),
and that Klipper on Tiger restarts, which takes up to a minute. **[owner]** Saving is a routine restart
over a live connection and sets no check (main design 4.1.4).

## 7. Macros

{7.1} The allow-list sits on the catalogue scale (farm, model, profile, printer), the lower level
overriding the higher one as a whole list. It is empty by default: no macro is offered until someone
ticks it in the list the printer reports, which shows each macro's `description` from Klipper. **[owner]**

{7.2} Macros whose names start with `_`, `PRINT_START`, `PRINT_END`, `START_PRINT`, `END_PRINT`,
`PAUSE`, `RESUME`, `CANCEL_PRINT` and `SAVE_CONFIG` never appear in that list: they have their own
buttons or must not run alone. **[default]**

{7.3} A macro runs by its bare name, with no parameters. **[owner]** The app runs it and shows the
printer's answer. It does not ask first: someone allowed it on purpose. **[default]**

{7.4} A macro that is on the list but no longer on the printer is shown greyed out with "Not on the
printer". **[default]**

## 8. Confirmations

Only where no fact can tell whether the person meant it:

- Cancel asks: "Cancel the print on Tiger? The plate is lost." **[owner]** The button that keeps the
  print reads "Keep printing", since "Cancel" next to "Cancel the print" would read as the same thing.
  **[default]**
- Save to the config asks, because Klipper restarts, and lists what is saved (6.6). **[owner]**
- The emergency stop keeps its confirmation.
- Nothing else asks. Pause can be undone by resume, heat by another target, a move by another move.
  **[default]**

## 9. Records

{9.1} Heat goes to `heater_actions` (4.4). **[default]**

{9.2} Every other action is an `info` entry in the printer log, with the person and the channel, as the
emergency stop is today: `paused`, `resumed`, `print_cancelled`, `homed`, `moved`, `motors_off`,
`babystep`, `filament_loaded`, `filament_unloaded`, `levelled`, `bed_mesh`, `cold_pull`,
`config_saved`, `macro`, `fan_set`. **[default]**

{9.3} Repeated presses are one entry: moves, babysteps and fan speeds by the same person within a minute
extend the entry instead of adding one, and a babystep entry carries the total offset. **[default]**

{9.4} A failed command is logged with the printer's answer, so the log shows "Bob ran PURR_CLEAN_NOZZLE:
Unknown command" as well as the successes. **[default]**

{9.5} Control actions do not go to `farm_actions`. That table says who was at the farm; a person
heating a printer from home was not. **[default]**

{9.6} A print cancelled from the app ends its run `cancelled` with the reason `person` and sets a check,
as any cancel does today (main design 4.1.4). **[default]**

## 10. Permissions and the kiosk

{10.1} New permissions. **[owner]**

| Permission | Allows | Granted to |
|---|---|---|
| `prints.pause` | Pause a print and resume it from any pause | `operator`, `admin`, `kiosk` |
| `prints.cancel` | Cancel a print | `operator`, `admin`, `kiosk` |
| `printers.control` | Heater targets, fan speeds, home, move, motors off, babystep | `operator`, `admin`, `kiosk` |
| `printers.maintain` | Load and unload filament, cold pull, levelling, bed mesh, save to the config | `operator`, `admin`, `kiosk` |
| `printers.macros` | Run the macros on the allow-list | `admin` |

{10.2} The allow-list and the bindings are catalogue settings and need `printers.manage`, like the rest
of a model's or a printer's settings. **[owner]**

{10.3} What stays: `printers.operate` switches stray heat off and the emergency stop. Resuming at a
filament change keeps working with `prints.start` as well. Motors off on a printer with no job is
allowed with `printers.operate` too, so the button under a `left_on` warning works for the same people.
**[default]**

{10.4} A kiosk may hold `prints.pause`, `prints.cancel`, `printers.control` and `printers.maintain`,
never `printers.macros`. The built-in `kiosk` role gets the four. **[owner]** The kiosk route list
gains their routes. A kiosk action is recorded under the kiosk's name.

{10.5} API tokens get none of the new permissions by migration. **[default]**

## 11. Notifications and the chat bot

{11.1} The `left_on` warning gets a button "Switch off": heaters and motors, whichever are on. The
warning of a long pause with a hot nozzle (notifications design 7.4) gets "Switch the nozzle off".
**[owner]** Nothing else goes to the bot: no cancel, no heat targets, no moves, no macros. **[owner]**

{11.2} A button acts only for a person who holds the permission: `printers.operate` for the `left_on`
button, `printers.control` for the nozzle. Others get "You may not do that". **[default]**

{11.3} The reminder of 3.4 is a new notification kind, `manual_left`, in the "Now" group of the
notifications design, to the person who switched the printer. **[default]**

{11.4} F78 waited for a control permission before the left-on and pause messages went beyond the app
and group chats. The notifications design already routes them (its section 7); this design adds the
buttons. **[default]**

## 12. The interface

The screens were drawn as mockups in the running app and agreed with the owner one at a time on
2026-11-15. The mockups and their screenshots stay outside the repository.

{12.1} The page header. Under the printer's name it holds two columns on a computer: the actions as
small icon buttons on the left, the mode switch with "Printer settings" under it on the right. The
actions follow the job's state: start a print (a printer icon, brass), pause, resume (a play icon,
brass), cancel (a square), then the filament button (12.2), then the emergency stop behind a hairline (a
red octagon, Carbon's `StopSignFilled`, since the square now means cancel). Every icon has a label for
screen readers and a tooltip. Today's text buttons "Print" and "Emergency stop" go. On a phone the
header stacks: the print actions and the filament button together on the left, the emergency stop at the
right edge with no hairline, then the mode switch at full width. **[owner]** *Changed 2026-12-22:* the
colours of the row and a first menu item "Change filament…", see
`2026-12-22-filament-change-wizard-design.md`.

{12.2} The filament button shows a spool, drawn on Carbon's grid like the nozzle and the bed, since
Carbon has none. It opens a menu with "Load filament…" and "Unload filament…", each with its icon, and
both open the loading dialog of 12.7. While the printer prints, the two items are greyed with the
reason. **[owner]**

{12.3} A tab "Control" between "Print" and "History" holds, in this order: heat and fans; movement
with home, motors off, the axis pad and babystep; maintenance; macros. On a computer they stand in two
columns, heat and fans over maintenance on the left, movement over macros on the right. **[owner]**

{12.4} An action refused now stays where it is, greyed, with its reason under it: "Printing: moves
are not available". **[owner]**

{12.5} Heat and fans is one block. Each heater shows its gauge, the target field, "Set", the spool's
temperature and "Off" (4.1). The fans follow under a hairline (4.7), each drawn like a heater with the
ring as its speed, a percent field in steps of 10, "Set", "Full" and "Off". The block's own button reads
"Switch heaters off". **[owner]**

{12.6} Movement holds "Home all axes", "Motors off" and the head's position, the step (0.1, 1, 10 and
50 mm) and the axis pad. The pad's buttons are square, with a large arrow and the axis name small under
it (Y+, X−), and Z has its own column; Z refuses the 50 mm step with "Z moves 10 mm at most". Under a
hairline follow the Z offset during a print with its current value, its step (0.01, 0.025 and 0.05 mm)
and "Closer to the bed" and "Further from the bed". **[owner]** A dialog with the camera's picture for a person
who is not at the printer came later: `2026-12-22-move-with-camera-design.md`.

{12.7} Maintenance has one row per action, with what it runs ("LOAD_FILAMENT after heating to
215 °C") and its button. Loading and unloading open a dialog: the nozzle temperature from the spool,
which can be changed, a line on what happens and "Load"; then the heating with its progress; then the
printer's answer and a reminder that the nozzle stays hot (4.5). The cold pull without a bound macro is a
dialog with the four steps of 6.5 as a numbered strip (Heat, Push, Cool, Pull; "Step 2 of 4" and a scale
on a phone). The two temperatures can be changed before "Heat", "Next" is greyed while the nozzle heats
or cools, and "Stop" or "Done" switches the nozzle off. The cold pull sits only in this block, not in
the header's filament menu. "Save to config" asks as 6.6 says. **[owner]**

{12.8} While a printer in auto has no job, a line at the top of the tab says that the first action here
switches it to manual and that the scheduler gives it no print until someone returns it to Auto. After
the switch the mode switch shows Manual, with "Manual since 18:52: Bob homed the printer" under it
(3.2). **[owner]**

{12.9} On a phone the blocks stack in the order of 12.3, the axis pad takes the full width with square
buttons, and a row of links at the top of the tab jumps to the blocks: Heat, Movement, Maintenance,
Macros. **[owner]**

{12.10} The kiosk's printer screen gets a "Control" button beside the mode switch. It opens the panel
in place of the printer screen, without macros, with "To the printer", the printer's name, the print
icons and the emergency stop on top. **[owner]** The kiosk's printer header carries the same icons as
the web page instead of its text emergency stop. **[default]**

{12.11} The printer settings page gets two parts in its "Maintenance" section, under the bed level.
"Macros for actions" has a macro field for each action of 1.3; an empty field says where its value comes
from ("From the model: UNLOAD_FILAMENT", "What the printer has: Z_TILT_ADJUST", and for the cold pull
"None: the app guides step by step"). The temperature and tool parameters exist only for loading,
unloading and the cold pull, and stay folded behind "Macro parameters" while they are empty. "Allowed
macros" lists the printer's macros as checkboxes with Klipper's descriptions, leaves out the names of
7.2, keeps a macro that left the printer faint until someone unticks it, and offers "Use the model's
list again". Models and profiles get the same parts. **[owner]**

## 13. The write guard

{13.1} New typed steps: `pause`, `cancel` (as RPCs with no parameters), `move` (axis, distance from the
step list, feed rate), `babystep` (an adjustment from the step list), `save_config`, `apply_z_offset`
(probe or endstop), `level` and `bed_mesh` (fixed names), and `bound_macro`: a macro name with at most a
temperature and a tool parameter, both numbers, the temperature within the tool's `max_temp`, the tool
within the printer's tools. `set_fan` (a fan of 4.7 and a speed from 0 to 100 %, sent as `M106` or
`SET_FAN_SPEED`). **[default]**

{13.2} `run_macro` (a bare name the printer lists) stays as it is.

{13.3} `SAVE_CONFIG` passes the guard only as the `save_config` step and only while the job is idle.

## 14. The API

The routes sketch the capability; the plan names them exactly.

- `POST /api/printers/{id}/pause`, `…/resume` (any pause), `…/cancel-print`.
- `PUT /api/printers/{id}/heaters/{heater}` with a target, `PUT …/fans/{fan}` with `speedPct`,
  `POST …/home`, `…/move`, `…/motors-off`, `…/babystep`.
- `POST /api/printers/{id}/maintenance/{action}` with an optional tool and temperature; `…/save-config`.
- `GET /api/printers/{id}/macros` (the allow-list as it stands on the printer) and
  `POST /api/printers/{id}/macros/{name}`.
- `GET /api/printers/{id}/control`: for every action whether it is allowed now and, when not, why,
  the fans with their speeds and the sections a save would write. The web app and the kiosk draw the
  tab from it.
- `GET /api/printers/{id}/macro-candidates`: every macro the printer lists with its description, for the
  allow-list editor (`printers.manage`).

## 15. Defaults the owner did not rule on

Values marked **[default]** above, gathered:

- Homing and motors off are refused on a pause (2.2).
- Offline, writes off and a start in progress refuse everything but the emergency stop (2.3).
- Out of service takes every action (2.5).
- Babystep and move step sizes, and the ±1 mm limit (2.6).
- Out of service and manual keep their mode; a kiosk's reminder goes to the people on site (3.3, 3.4).
- `manualReminderMin` on the catalogue scale, once per switch (3.4).
- Heat: the source of the spool's temperature, cool everything on a pause, no automatic lowering,
  reheat before a resume (4.2 to 4.6).
- Loading heats first when the macro takes no temperature; tool choice (6.3).
- Levelling homes first; a bed mesh is recorded in the bed level history (6.4).
- Cold pull steps live in the browser (6.5).
- Hidden macro names, no confirmation for macros, missing macros greyed out (7.2 to 7.4).
- Records: printer log entries, merged repeats, failures logged, nothing in `farm_actions` (9).
- Motors off with `printers.operate` on a printer with no job; no new permissions for API tokens (10.3,
  10.5).
- Bot buttons need the permission; `manual_left` notification (11.2, 11.3).
- "Keep printing" on the cancel question (8).
- The kiosk header's print icons (12.10).
- The new write guard steps (13.1).

## 16. Not in this design

- A G-code console (added later, `2026-12-22-printer-console-design.md`).
- Macro parameters other than a binding's temperature and tool.
- Extruding or retracting by the farm itself.
- Lights other than today's, and the power devices of a printer.
- Fans that Klipper runs by itself (`heater_fan`, `controller_fan`, `temperature_fan`).
- Control from the chat bot beyond the two buttons of 11.1.
- A maintenance log built from these records (main design 4.1.5 leaves it to a plugin).
