# Move with camera: design

A dialog on a printer's Control tab with the camera's picture and the movement controls together, for a
person who is not at the printer. It extends the printer control design
(`2026-11-15-printer-control-design.md`, sections 5 and 12.6). Agreed with the owner on 2026-12-22, one
question at a time, and approved by the owner the same day. **[owner]** marks what the owner decided,
**[default]** what the builder did. The dialog is drawn in `docs/design/remote-move/1-dialog.png`.

## Why

The movement controls suit someone standing at the printer. From afar a person has to see what each press
did, and today the picture is on Overview while the arrows are on Control. On a phone the arrows also start
about 1200 px down their tab, under the heaters and fans. Every press costs two changes of tab.

People move printers from afar for different reasons: to lift a nozzle off a part after a power cut, to get
the head out of the way of the camera, to try an axis. So the dialog has all the movement controls. **[owner]**

## Not in this design

- Anything for knocking parts off the bed with the head. People do it, and the arrows allow it as before.
  There is no button for it, no ban and no warning. **[owner]**
- Arrows that turn with the camera. X+ is the right arrow here, on the tab and in Fluidd, wherever the
  camera hangs. **[owner]**
- Fans, maintenance, macros and the Z offset during a print. They stay on the tab.
- A new way to play a camera, or a shorter delay of its stream.

## The button

{1} **Move with camera…** («Рух з камерою…») stands to the right of the heading **Movement** on the Control
tab, as **Switch heaters off** does beside **Heat and fans**. **[owner]** The controls on the tab stay where
they are.

{2} It shows to people with `printers.control` when the printer has a camera that is enabled, not hidden in
its settings and has an address for a stream or a snapshot. Without one there is no button. A kiosk never has
it: the person there stands at the printer. **[default]**

{3} It opens in any state of the printer. What the printer refuses now is greyed with its reason, as on the
tab. **[default]**

## The dialog

{3a} It fills the whole page, on a phone and on a computer, so the picture is as large as the screen allows.
**[owner]** There is no setting for a smaller one. **[owner]**

{4} Its title is "Movement: Luna". The emergency stop is in its head beside the close button, with the same
question as in the page's header, which the dialog covers. **[owner: the stop is always in sight]** When a poll
of the printer's controls fails, the dialog stays open on what it last knew, so a short break in the network
does not take the stop away. **[default]**

{4a} While the printer is in auto with no print, a line under the title says "In auto: the first action switches
it to manual". The tab's own notice says the same, and the dialog covers it. The line fits the height of the
head's buttons and goes once the printer is in manual. **[default]**

{5} On a phone, from top to bottom:

1. the picture, at the full width of the dialog;
2. the step;
3. the head's position, once it is homed, or how far forced moves took it ({12a});
4. the arrows;
5. **Home all axes** and **Motors off**;
6. **Forced moves (FORCE_MOVE)** with its line, as on the tab;
7. the heat, folded.

On a computer, and on a phone held sideways, the picture is on the left, as large as its shape
allows, and the rest in a narrow column on the right. **[default]**

{6} The picture, the step, the position and all six arrows are in sight together, with no scrolling, on a
phone screen of 390 × 660 px (a browser with its bars) and larger. The picture gives way first: it gets smaller
in its own shape. On a phone the arrows are 56 px here and 80 px on the tab; on a computer they are 64 px in
both. On a lower screen the picture stays at the top while the controls scroll under it. **[default]**

{7} **Heat** is folded each time the dialog opens. **[owner: folded]** Its line shows the temperatures: "Heat:
nozzle 22 °C, bed 22 °C". It comes last, so opening it does not move the arrows. Unfolded, it has the same
rows as the tab for every heater of the printer: the temperature, the target with **Set**, the spool's
temperature and **Off**. **[default]**

{8} The step starts at 10 mm and forced moves start off each time the dialog opens, whatever the tab has.
**[default]**

## The camera

{9} The first camera that is shown on Overview. With several, a `SegmentedControl` with their names stands
above the picture. Only the chosen one plays. **[default]**

{10} The camera's light works as on Overview: it comes on by itself where it is set to, and the **Light**
button opens the same menu. The button lies over the picture's top right corner, so it takes no row. The note
about a light that does not answer comes under the controls. **[default]**

{10a} A camera whose stream a browser cannot play shows snapshots, as on Overview. In the dialog the
next one loads one second after the last arrived, not five, so a slow link still shows a picture. **[default]**

{11} A camera that does not answer shows the usual message in the picture's place, and its box keeps its
size. The controls work as on the tab: they never depend on the picture. **[default]**

## One move at a time

Today a second press during the first is refused by the server with "Another action is under way on this
printer", in red. Once Klipper has queued a move the server answers, though the head is still on its way, and
the next press adds another move behind it. With a camera two seconds behind, a person who sees nothing happen
presses again and drives the nozzle further than they meant.

{12} From a press until the head has arrived, the arrows, **Home all axes** and **Motors off** take no press.
The pressed arrow shows a spinner, the others are greyed. **[owner]** The position then shows where the head is,
which tells a person that the press worked before the picture does. The emergency stop always takes a press.

{12a} Klipper does not notice a forced move: the position is missing on an axis that is not homed, and wrong on
one that is. After the first forced move the position's place shows how far such moves went since the dialog
opened, "By force: Z +10 mm", until the printer is homed. **[default]**

{12b} When no answer to a move comes, because the network dropped or a proxy gave up, the printer may have moved
all the same. The dialog says so and asks to check before the next press, and after a forced move the distance
reads "By force: distance unknown" until the printer is homed. **[default]**

{13} The server knows when the head has arrived: it sends `M400` after the move, and Klipper answers that only
when its moves are finished (`cmd_M400` in `klippy/toolhead.py`). The same goes for forced moves. The printer
is held until then, so a second person's move cannot join the queue either. **[default]**

{14} This is how a move works everywhere: on the tab, on a kiosk and for any client of the API. At the speeds
the farm uses, 50 mm on X takes about half a second and 10 mm on Z about one. A forced move of an axis with
several motors takes longer, since they turn one after another: about 8 seconds for 10 mm on a bed with three
motors and an acceleration of 100 mm/s². The arrows wait that long too. **[default]**

{15} The line "Another action is under way on this printer" and the restart under it stay away for the first 15
seconds of a person's own move, homing or motors off. After that they show, since Klipper may be busy with
something else, such as a heating macro, and the move waits behind it. In the dialog they come under the
arrows, which do not shift. Somebody else's action shows them at once. **[default]**

This does not help with a delay longer than the move. The arrows are ready again while the picture still lags,
and then the position, or the sum of the forced moves, is what to go by.

## Approaches

| Approach | For | Against |
|---|---|---|
| A dialog from a button on the Control tab (chosen by the owner) | the tab stays short for the person at the printer; the picture and the arrows fit one phone screen | one more press |
| The camera inside the Movement block (`2-place-dropped.png`, A) | nothing to open | about 400 px of picture between the heading and the arrows for everyone, and the page's head still pushes them off a laptop's screen |
| The controls on the camera's full screen (`2-place-dropped.png`, B) | the largest picture | starts from Overview; the browser's own full screen hides the app's dialogs, which the stop and the forced moves need |

For the end of a move:

| Approach | For | Against |
|---|---|---|
| `M400` after the move (chosen) | true on any printer, also one slower than the farm asks; holds the printer against everyone | the request takes as long as the move |
| The page counts the seconds from distance and speed | no change on the server | a guess, and only for one person's page |

## The API

No new routes or fields. `POST …/move` and `POST …/force-move` answer once the head has arrived, and their
descriptions say so.

## The write guard

`M400` passes only as the last line of a move or of a forced move. The guard refuses it alone and beside any
other line.

## The simulator

It takes `M400`, and a test can make it hold the answer, as a Klipper whose head is still moving.

## Checks

- Tests: the button's rules ({2}), the dialog's content, that it survives a failed poll, that a second press
  sends nothing during the first, the sum of forced moves, the 15 seconds of {15},
  that `M400` ends both kinds of move, and that the guard refuses it elsewhere.
- Rendered in both languages at 1728, 1440, 390 and 375 px, at 390 × 660, and on a phone held sideways; with a
  camera that does not answer, with two cameras, with a turned one, and while a print runs.
- Not checkable on the simulator: how long a real printer takes to answer `M400`, and a real camera's delay.

## Documentation

`docs/user/en/daily-work/printer-control.md` and its Ukrainian page get a part "Move with camera" under
Movement, with a shot on a phone and one on a computer. The part on movement says that the arrows wait until
the head has arrived.
