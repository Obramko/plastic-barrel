# Bed screws: design

Status: designed with the owner on 2026-11-16 (backlog F174), screens agreed the same day. Not built.

Klipper can measure how far each bed levelling screw is off: `SCREWS_TILT_CALCULATE` probes the bed above
every screw and says how much to turn each one, and which way, to bring it level with the first. Today a
person runs it in the printer's own web interface and reads the answer from the console. This design runs
it from the printer's maintenance in the app, shows each screw's turn on a picture of the bed and repeats
the measurement until every screw is within tolerance.

It extends the printer control design (`2026-11-15-printer-control-design.md`, "the control design"): the
same Maintenance block, bindings, rules, permissions and records. Decisions the owner made are marked
**[owner]**. Values the owner did not rule on are marked **[default]** and listed in section 10.

## 1. What Klipper does

{1.1} A printer measures its screws when its config has a `[screws_tilt_adjust]` section. The section lists
at least three screws as the nozzle positions that put the probe over each screw (`screw1: 30, 30`), with
optional names (`screw1_name: front left screw`), and the screw thread (`screw_thread`: `CW-M3` by
default, up to `CCW-M6`; a turn is 0.5 mm on M3, 0.7 on M4, 0.8 on M5 and 1.0 on M6). The command needs
a probe and a homed printer.

{1.2} Without parameters the first screw is the base: Klipper assumes it is right and gives every other
screw a turn relative to it. A turn is written `HH:MM`, full turns and minutes of a clock face, so `01:15`
is one turn and a quarter and `00:20` a third of a turn.

{1.3} Klipper keeps the last result in its status object `screws_tilt_adjust` until it restarts:
`results`, keyed `screw1`, `screw2` and so on, each with `z` (the probed height), `sign` (`CW` or `CCW`),
`adjust` (`HH:MM`) and `is_base`. The farm reads the result there and never parses it out of the console.

{1.4} The probe prints a line for every touch: `probe at 205.000,30.000 is z=2.360000`. The farm counts the
distinct positions in these lines to tell which screw the printer is measuring.

{1.5} When the probe cannot reach a screw, the config names the nearest point it can reach and Klipper's
answer is approximate. The farm cannot tell and does not correct it. **[default]**

## 2. Which printers

{2.1} The maintenance action is `screws_tilt`, "Bed screws". It is offered on a printer whose config has
`[screws_tilt_adjust]` (a new capability, `screws_tilt`) and on a printer with a bound macro for it.
**[owner]**

{2.2} Printers without a probe adjust their screws with a sheet of paper under the nozzle (Klipper's
`[bed_screws]` and `BED_SCREWS_ADJUST`). That stays in the backlog. **[owner]**

{2.3} The farm measures one printer at a time. Measuring several printers at once, with one list of turns
to walk along, stays in the backlog. **[owner]**

{2.4} Like every maintenance action (control design 6.1), it has a binding on the catalogue scale,
`screwsTiltMacro`. The default is `SCREWS_TILT_CALCULATE` on a printer that has the section. The binding
takes no temperature or tool parameter, since the farm heats the bed itself (3.1). Whatever runs, the
farm reads the result from the status object (1.3). When the results did not change over the run, the
farm reports that the macro measured nothing (`no_result`). **[default]**

## 3. A measurement

{3.1} Heat. The farm first heats the bed to the spool's bed temperature and waits until it is reached,
within the same limits as heating a nozzle for loading (3 °C, at most 10 minutes). The bed temperature
comes from the control design (4.2); today that is the bed temperature of the last print on the printer.
The person can change it before the start, and 0 measures the bed as it is, without heating. With no
temperature known the field is empty and the person types one. The farm does not wait for the bed to soak
after it is hot. **[owner]**

{3.2} Home. Every measurement homes all axes first, even on a homed printer, because turning a screw moves
the bed under the Z endstop or the probe. **[default]**

{3.3} Then the printer runs the binding, by default `SCREWS_TILT_CALCULATE` with no parameters: no
`DIRECTION`, so the first screw stays the base, and no `MAX_DEVIATION`. **[default]**

{3.4} The request answers once the printer has measured, as the bed mesh does. Meanwhile `GET …/control`
reports the run: heating, homing, or measuring screw 2 of 4. A person may close the dialog; the printer
carries on, and the dialog shows the result when it is opened again. **[default]**

{3.5} A measurement leaves the bed hot, because the person turns the screws and measures again. "Done" in
the dialog switches the bed off when the farm heated it for the measurement. A person who leaves without
"Done" leaves the bed on, and the `left_on` warning covers that. **[owner]**

## 4. When it is allowed

{4.1} On an idle printer only, not while it prints or is paused, like levelling and the bed mesh.
**[default]**

{4.2} A printer that waits for a check may measure its screws, unlike levelling and the bed mesh. Turning
the screws is work done with hands at the printer and is part of checking it. **[owner]** The bed mesh
offered after the screws (5.4) keeps its own rule and waits until someone marks the printer checked.

{4.3} A printer out of service may measure. Offline, Klipper not ready, writes off and a start in progress
refuse it (control design 2.3, 2.5). **[default]**

{4.4} The first measurement on a printer in auto with no job switches it to manual (control design 3.1).
**[default]**

{4.5} It needs `printers.maintain`, which operators, admins and kiosks hold. **[default]**

## 5. Tolerance and the loop

{5.1} A screw is level when its probed height is within `screwsToleranceMm` of the base screw's. The
setting sits on the catalogue scale (farm, model, profile, printer) with a default of 0.05 mm. The farm
compares heights, not Klipper's turns, so the tolerance means the same on any thread. Klipper's guide calls
a bed level below 6 minutes of a turn, which is 0.05 mm on an M3 screw. **[owner]**

{5.2} Every screw but the base shows its turn: the direction in words with Carbon's `RotateClockwise` or
`RotateCounterclockwise` icon, the amount in words ("1¼ turns", "⅓ turn", "20 min of a turn"), and under
it Klipper's `01:15` and the height difference in millimetres. A screw within tolerance shows "Level" with
a check. The base screw shows "Base, leave it" with a lock. **[owner]**

{5.3} While any screw is out of tolerance the dialog says "2 of 3 out of tolerance" and "Turn 2 screws,
then measure again", with "Measure again" as its main button and "Done". "Measure again" starts at once at
the same bed temperature, without the start step. **[owner]** (The skipped start step is a **[default]**.)

{5.4} When every screw is level the dialog says "Screws level" and offers "Measure the bed mesh" as its main
button. It runs the bed mesh action of the control design on the bed that is still hot, and the farm
records that mesh in the bed level history as a check by a person. "Done" and a quiet "Measure again" stand
beside it. **[owner]**

## 6. Records

{6.1} Screw measurements have no history of their own. Each one is a printer log entry `screws_measured`
with the person and the channel. Its message lists the screws out of tolerance with their turns ("front
right CW 01:15, back right CCW 00:20; 2 of 3 out of 0.05 mm", or "all level within 0.05 mm"), and its
value is the largest difference from the base in millimetres. A failed measurement is logged with the
printer's answer (control design 9.4). **[owner]**

{6.2} The dialog opens on the last result while Klipper holds it (1.3), with the time and the bed
temperature of the last `screws_measured` entry. After a Klipper restart it opens on the start step.
**[owner]**

## 7. The interface

The screens were drawn as mockups with the app's own components and agreed with the owner one at a time on
2026-11-16. The mockups and their screenshots stay outside the repository.

{7.1} The Maintenance block of the Control tab gets a row "Bed screws" between "Level the gantry" and
"Bed mesh". Its line says what runs: "SCREWS_TILT_CALCULATE after heating the bed to 60 °C", or the bound
macro's name. Its button "Measure…" opens the dialog. **[owner]**

{7.2} The dialog, "Bed screws on Tiger", opens on the start step: the bed temperature field ("From the last
print: 60 °C. 0 measures it cold."), one line on what happens ("The bed heats to 60 °C, then the printer
homes and measures the height over each of the 4 screws. It takes a few minutes."), "Cancel" and
"Measure". Then it shows the heating with a progress bar ("Heating the bed: 42 of 60 °C"), the homing, and
"Measuring: screw 2 of 4" with a progress bar and "Keep your hands off the bed while the printer measures".
Under each stage: "You may close this; the printer carries on." **[owner]**

{7.3} The result has a header with the state and a line "Measured at 18:52 · bed 60 °C · tolerance
0.05 mm". Below it is the bed as a person standing in front of the printer sees it: the back at the top,
"Front, where you stand" under it, the outline from the printer's X and Y axis limits, and each screw a ring
at its position with its state's icon and colour (5.2). **[owner]** How the turns stand next to it depends
on the bed:

- Four screws, two on the left half and two on the right half, one of each pair at the front and one at
  the back: each screw's label stands beside its ring, left of the bed for the left screws and right of it
  for the right ones, at the screw's height. On a phone the back screws' labels stand above the bed and the
  front ones' below it, in two columns, so the whole result and its buttons fit on one screen. **[owner]**
- Any other bed: the rings carry numbers, and a list beside the bed (under it on a phone) gives each screw
  by its number. **[owner]**

{7.4} Screws are named by their place on the bed in the interface language, not by Klipper's
`screwN_name`, which is often English ("front left screw"). The bed is cut into thirds each way: front,
middle and back; left, centre and right. A screw in the middle of the bed is "Centre". **[default]**

{7.5} The kiosk opens the same dialog from its Control panel. At the kiosk's 150 % text size the bed is
drawn smaller so the dialog fits without scrolling, and the buttons are `lg`. **[default]**

{7.6} Printer settings, Maintenance section (the same on models and profiles): "Macros for actions" gains
"Bed screws", with the placeholder "What the printer has: SCREWS_TILT_CALCULATE" and no macro parameters.
The tolerance sits under the bed level settings: "Screw tolerance, mm", described as "A screw closer than
this to the base screw counts as level. 0.05 mm is about 6 minutes of a turn on an M3 screw." **[default]**

## 8. The write guard and the API

{8.1} A new typed step `screws_tilt`, the line `SCREWS_TILT_CALCULATE` with no parameters. A bound macro
runs as the control design's `bound_macro` step without parameters. **[default]**

{8.2} `POST /api/printers/{id}/maintenance/screws_tilt` takes an optional `bedC` (0 to the bed's
`max_temp`). Without one it uses the spool's bed temperature, and with none known it answers 409
`temperature_needed`. It answers 204 once the printer has measured, 409 `no_result` when a bound macro
measured nothing, and the refusals of the other maintenance actions.

{8.3} `GET /api/printers/{id}/control` gains `screwsTilt`, null on a printer without the section and
without a bound macro. Otherwise it holds the screws with their positions, the thread, the bed's X and Y
limits, the tolerance, the run under way (its stage and the screw being measured, or null) and the last
result (its time, its bed temperature and each screw's height, sign, turn and whether it is the base, or
null).

{8.4} The adapter gains the capability `screws_tilt` from the config section, reads the screws and the
thread from `configfile.settings.screws_tilt_adjust` and the result from the status object.

## 9. Not in this design

- The paper test for printers without a probe (`[bed_screws]`).
- Measuring several printers at once.
- A history of screw measurements beyond the printer log.
- `DIRECTION`, for screws that can only turn one way, and `MAX_DEVIATION`.
- Correcting the answer of a probe that cannot reach a screw.
- An icon drawn for screws; Carbon's rotate icons stand in.

## 10. Defaults the owner did not rule on

- Nothing corrects a probe that cannot reach its screw (1.5).
- The binding without parameters, and `no_result` (2.4).
- Every measurement homes first (3.2); no `DIRECTION` or `MAX_DEVIATION` (3.3).
- The dialog may close while the printer measures; the run shows in `GET …/control` (3.4).
- Idle only; out of service allowed; the usual refusals; the switch to manual; `printers.maintain` (4.1,
  4.3 to 4.5).
- "Measure again" skips the start step (5.3).
- Names by place in thirds of the bed (7.4).
- The kiosk dialog with a smaller bed (7.5).
- Where the binding and the tolerance sit in the settings (7.6).
- The write guard step (8.1).
