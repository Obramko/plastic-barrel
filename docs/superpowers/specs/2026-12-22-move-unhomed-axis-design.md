# Moving an axis that is not homed: design

The owner asked for this on 2026-12-21, without a design interview, so the decisions here are the
builder's and are marked **[default]**. It extends the printer control design
(`2026-11-15-printer-control-design.md`, sections 2, 5 and 12.6), which left it out.

## Why

The power goes out during a print. When it comes back the nozzle sits on the part, on the bed or against
the frame, and Klipper has forgotten where the axes are. An ordinary move is refused ("Must home axis
first"), and homing drives the nozzle across whatever it sits on. A person needs to lift it a few
millimetres first. Today they open the printer's own interface for that.

## Goals

- From the control tab, move an axis that is not homed by a small step, as Klipper's `FORCE_MOVE` does.
- Say why it is not available and what to add to `printer.cfg` when Klipper has it switched off.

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

## Approaches

| Approach | For | Against |
|---|---|---|
| `FORCE_MOVE` per motor (chosen) | never tells Klipper anything untrue; a failure in the middle leaves the axis unhomed, as it was; the same command in old and vendor Klippers | one motor at a time, so an axis of several motors goes in small turns |
| `SET_KINEMATIC_POSITION`, an ordinary move, then clear the homed state | all motors move together | clearing the homed state is a recent parameter, and an older Klipper ignores it: the axis would then count as homed at an invented place, and the next ordinary move could hit the frame |

## The rules

1. **Which axes. [default]** The farm reads the kinematics and the motors from Klipper's settings:

   | Axis | Offered on | How |
   |---|---|---|
   | X, Y | `cartesian`, one motor on the axis | that motor |
   | X, Y | `corexy`, one motor each on `stepper_x` and `stepper_y` | both motors, in turns of at most 0.5 mm, so the head leaves its line by a quarter of a millimetre |
   | Z | `cartesian`, `corexy`, `hybrid_corexy`, `ratos_hybrid_corexy` | every Z motor, in turns of at most 0.5 mm, so the bed or the gantry never tilts by more |

   Refused with a reason: X on a printer with two heads on it (`dual_carriage`), since nobody knows how far
   apart the heads are; X and Y with several motors on one axis, since they pull the same belt and Klipper
   turns only one of them; any other kinematics.
2. **Only an axis that is not homed.** A homed axis has the ordinary move, which knows its limits, and a
   forced one would make its position wrong without Klipper knowing. The farm asks Klipper which axes are
   homed right before it sends the move.
3. **Distances. [default]** 0.1, 1 and 10 mm. Towards the bed (Z−) 0.1 and 1 mm only: nothing stops the
   nozzle there. The other way is what the feature is for.
4. **Speed. [default]** 10 mm/s on X and Y, 5 mm/s on Z, at an acceleration of 100 mm/s².
5. **When. [default]** Only with no job: refused while a print runs or is paused, while a start or another
   action holds the printer, and while Klipper is not ready. A printer that waits for a check and one out of
   service take it; that is when it is needed.
6. **It asks first, every time.** The question names the axis, the direction and the distance.
7. The axis is not homed afterwards, so the next ordinary move still needs homing.
8. As any control action, the first one on an idle printer in auto switches it to manual, and the printer
   log records it (`force_moved`, `Z +10`). Presses by one person within a minute extend one entry.
9. **Permission. [default]** `printers.control`, as an ordinary move. The route is closed to kiosks: the
   person must see the printer and read the question, and a kiosk's roles are given to everyone at it.

## The screen

The arrows of the axis pad stay where they are. An arrow of an axis that is not homed asks before it moves:

> **Move Z by +10 mm without homing?**
> The nozzle and the bed move apart. Klipper does not know where this axis is, so nothing stops it at the
> end of its travel. Look at the printer first. The axis still has to be homed afterwards.
> [Cancel] [Move Z by +10 mm]

Under the pad one line says which axes are not homed and what the arrows do. When the move is not
available the arrows of those axes are greyed and the line says why. With `enable_force_move` off it shows
what to add to the printer's config:

```
[force_move]
enable_force_move: True
```

On a kiosk the pad works as before: Klipper refuses the move of an axis that is not homed and the screen
shows its answer.

## The API

- `GET /api/printers/{id}/control` gains `forceMove`: null while the printer cannot be asked, else `enabled`
  and for each axis null or the reason it is not offered (`two_heads`, `several_motors`,
  `unknown_kinematics`); `actions.force_move`; and `steps.forceMoveMm` with the distances by axis and
  direction.
- `POST /api/printers/{id}/force-move` with `axis` and `distanceMm`. New refusals: `force_move_off`,
  `force_move_unavailable` and `axis_homed`.

## The write guard

A new typed step `force_move` for one motor. The guard checks the lines of a move all at once, since half of
one would leave a bed tilted: they pass only while nothing prints and only as a whole move the farm plans for
one axis of this printer, with every motor, turn, distance and speed as rules 1, 3 and 4 say, and no other
line beside them.

## The simulator

It runs `FORCE_MOVE` as Klipper does: unknown (a console line, no error) without `enable_force_move`, an error
for a motor it does not have, the motor on afterwards, homed axes and position unchanged. It keeps how far
each motor went, so a test can tell where the head really is.
