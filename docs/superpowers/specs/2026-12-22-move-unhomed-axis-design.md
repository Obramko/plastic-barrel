# Forced moves: design

A switch on the control tab that moves an axis past homing and limits, by Klipper's `FORCE_MOVE`. It
extends the printer control design (`2026-11-15-printer-control-design.md`, sections 2, 5 and 12.6).

The first version (2026-12-21, #132) moved only an axis that was not homed, 10 mm at most and 1 mm towards
the bed, asked before every press and refused some axes. The owner took that back on 2026-12-22: the mode
is switched on separately, with one confirmation and a warning, its buttons are red, and it has no limits,
since what follows is the person's responsibility. This text describes what replaced it. What the builder
decided is marked **[default]**.

## Why

The power goes out during a print. When it comes back the nozzle sits on the part, on the bed or against
the frame, and Klipper has forgotten where the axes are. An ordinary move is refused ("Must home axis
first"), and homing drives the nozzle across whatever it sits on. A person needs to move it away first.

## Not in this design

- Telling Klipper where an axis is (`SET_KINEMATIC_POSITION`). See "Approaches".
- Editing `printer.cfg`. The farm says what to add and a person adds it.
- The kiosk and the chat bots.

## What Klipper does

Read in `klippy/extras/force_move.py`, `stepper.py` and `kinematics/`:

- `FORCE_MOVE STEPPER=<name> DISTANCE=<mm> VELOCITY=<mm/s> [ACCEL=<mm/s²>]` exists only with
  `[force_move] enable_force_move: True`. Without it the command is unknown, and an unknown command is a
  line on the console and not an error, so the caller hears "ok" while nothing moved.
- It moves **one stepper motor**, not an axis. It switches that motor on and leaves it on, checks no
  limits, and changes neither the homed axes nor the position Klipper holds.
- On a cartesian printer the motor of `stepper_x` is the X axis. On a CoreXY both `stepper_x` and
  `stepper_y` move the head: X is both motors the same way, Y is `stepper_x` forward and `stepper_y`
  back. One motor alone moves the head diagonally.
- An axis with several motors (`stepper_z1`, `stepper_z2`) needs each of them moved, one after another.

## What Fluidd does

Read in Fluidd's source (commit `b9923c5`): `ToolheadCard.vue`, `Toolhead.vue`, `ToolheadControlCross.vue`,
`ToolheadControlBars.vue`, `mixins/toolhead.ts`.

| Fluidd | Here |
|---|---|
| A `FORCE_MOVE` button turns the mode on after one question and off without one; it is off after a reload | the same, as a switch; it is off again each time the tab opens |
| The button shows only when `enable_force_move` is on | the switch always shows; without the setting it is greyed and says what to add |
| No button on `delta`, `polar`, `rotary_delta` and `winch` | the same |
| The arrows turn red | the same |
| An arrow sends `FORCE_MOVE` with the step chosen for ordinary moves, homed or not, with no question | the same |
| `STEPPER=stepper_<axis>`: one motor | every motor of the axis, see rule 3 |
| An axis of several motors that is not homed stays greyed in the cross | moves too, all its motors in turns |
| The speed of an ordinary move; acceleration `max_accel` of the toolhead, for Z `max_z_accel` or 100 | the farm's own speed of an ordinary move; the same accelerations, from the printer's config |
| Hidden while a print runs, there while it is paused | refused while a print runs, taken while it is paused |

## Approaches

| Approach | For | Against |
|---|---|---|
| `FORCE_MOVE` per motor (chosen) | never tells Klipper anything untrue; a failure in the middle leaves the axis as it was; the same command in old and vendor Klippers | one motor at a time, so an axis of several motors goes in small turns |
| `SET_KINEMATIC_POSITION`, an ordinary move, then clear the homed state | all motors move together | clearing the homed state is a recent parameter, and an older Klipper ignores it: the axis would then count as homed at an invented place |

## The rules

1. **The switch.** Turning it on asks once and warns; turning it off asks nothing. It starts off when the
   tab opens and for each printer.
2. **No limits.** The steps of an ordinary move (0.1, 1, 10 and 50 mm on X and Y, 0.1, 1 and 10 mm on Z),
   either way, towards the bed too, for homed and unhomed axes alike.
3. **Which motors.** On a CoreXY, X and Y take the motors of both belts. Everywhere else an axis takes the
   motors named after it (`stepper_y`, `stepper_y1`). The farm does not know better for a hybrid CoreXY
   or a second head: there it does what Fluidd does, so Y may go at an angle and X moves the first head. A
   motor that does not exist is Klipper's to refuse.
4. **Turns.** An axis of several motors goes in turns of at most half a millimetre each, over any distance,
   so the bed never tilts and the head never leaves its line by more. This is how a move is carried out and
   not a limit.
5. **When.** Not while a print runs. A paused print, a printer that waits for a check and one out of service
   take it.
6. **Homing afterwards. [default]** The farm's "Home all axes" skips a printer that Klipper calls homed.
   After a forced move that would leave a homed axis at a false position, so the farm then homes always,
   until the next homing.
7. As any control action, the first one on an idle printer in auto switches it to manual, and the printer
   log records it (`force_moved`, `Z +10`). Presses by one person within a minute extend one entry.
8. **Permission. [default]** `printers.control`, as an ordinary move. The route is closed to kiosks and a
   kiosk has no switch: the person must see the printer, and a kiosk's roles are given to everyone at it.

With the switch off nothing is different from an ordinary move: Klipper refuses one on an axis that is not
homed, and the tab shows its answer.

## The screen

The switch **Forced moves (FORCE_MOVE)** stands under the arrows with a line that says what it does. Turning
it on asks:

> **Turn on forced moves?**
> **This can damage the printer.**
> Klipper does not know where the axis is, so nothing stops it at the end of its travel or at the bed. The
> arrows move at once, without asking again.
> Home the axes afterwards, even if they were homed before.
> [Cancel] [Turn on]

While it is on the arrows take the `danger` look of `Button`, their names say "Force Z by 10 mm", and the
line under the switch says that the red arrows have no limits. With `enable_force_move` off the switch is
greyed and the tab shows what to add to the printer's config:

```
[force_move]
enable_force_move: True
```

## The API

- `GET /api/printers/{id}/control`: `forceMove` is null while the printer cannot be asked and on a round bed,
  else `{ enabled }`; `actions.force_move` says whether it goes now. The steps are `steps.moveMm`.
- `POST /api/printers/{id}/force-move` with `axis` and `distanceMm`. Refusals of its own: `force_move_off`,
  and `not_supported` where `forceMove` is null.

## The write guard

A typed step `force_move` for one motor. The guard checks the lines of a move all at once, since half of
one would leave a bed tilted: they pass while no print runs and only as a whole move the farm plans for one
axis of this printer, with no other line beside them.

## The simulator

It runs `FORCE_MOVE` as Klipper does: unknown (a console line, no error) without `enable_force_move`, an error
for a motor it does not have, the motor on afterwards, homed axes and position unchanged. It keeps how far
each motor went, so a test can tell where the head really is.
