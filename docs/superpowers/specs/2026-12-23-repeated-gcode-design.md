# G-code that repeats itself: design

One file prints the same plate several times: the parts fall off a belt, or the printer pushes them off the
bed, and the file jumps back to its start with `M808`. The farm treats each pass as one ordinary print of the
plate. Four passes of a file are the same as four starts of the plate, except that nobody clears it in
between.

It comes from section 4.2 of `2026-11-29-public-release-design.md`. What the builder decided is marked
**[default]**.

## 1. Decisions of the owner (2026-12-23)

1. **A pass is an ordinary print.** Whatever the scheduler does between two prints of a plate, it does between
   two passes. A question about loops that this rule answers is not a question.
2. **A setting of the plate says that its code clears the plate.** The code that takes the parts off is
   inside the loop, so it runs in every pass, the last one too, and the printer is then free with nobody
   there. The farm cannot see this in the file, so a person says it. The setting shows only when a loop was
   found in the plate's file, and the scheduler goes by it.
3. **A loop looks like a loop in the print schedule**, with the borders of its passes inside it.
4. **Two bars and two end times** for a print under way: the pass and the whole loop, close together with no
   text between.

A first build sized a start by all the passes its row needed and compared the row with the run once a minute
by a check of its own. The scheduler then saw one long print. With 40 handles needed, 4 a pass and an hour a
pass, a printer stood idle before a print block three hours away, stood idle under a queue whose prints end
while people are here, and left a second free printer without work. An ordinary file prints in all three
cases. Rule 1 replaced that build before it was merged.

## 2. Not in this design

- A printer the manager itself drives to eject its parts (F214), and turning repeats on for a file that has
  none.
- A button to end the repeats after this pass.
- One-off files. They have no parts to count; they wait for a clear and show a wrong end time, as today.
- Files whose loop starts inside a printer's macro (`START_PRINT` that calls `SDCARD_LOOP_BEGIN`). The farm
  cannot see such a loop in the file, so it counts one print, as today.
- Versions uploaded before this change. They keep the numbers a person gave them; a new upload of the file
  is read with its loop.
- Files that change filament at a pause inside the loop: the passes count, but the farm does not follow which
  slot prints from the second pass on.

## 3. What Klipper does

Read on 2026-12-23 in Klipper's master branch: `klippy/extras/sdcard_loop.py`, `virtual_sdcard.py`,
`print_stats.py`, `exclude_object.py`, `config/sample-macros.cfg`. Kalico's `sdcard_loop.py` differs from
Klipper's in formatting only.

- Klipper has a stock module, `[sdcard_loop]`, with three commands: `SDCARD_LOOP_BEGIN COUNT=<n>`,
  `SDCARD_LOOP_END` and `SDCARD_LOOP_DESIST`. `M808` is a macro over them in `sample-macros.cfg`: `M808 L5`
  begins, a plain `M808` ends, `M808 K` desists. A printer has them only when its config includes them.
- `COUNT=0`, `M808 L0` and a bare `M808 L` repeat without end. Marlin's `M808` reads the same way.
- Loops nest through a stack with no limit in Klipper; Marlin allows ten by default.
- `BEGIN` and `END` work only from the file being printed. Sent from outside they fail with "Only permitted
  in SD file", so nobody can change the count of a running print. `DESIST` is the reverse: it works only from
  outside. It empties the whole stack, so the current pass runs to its end, the next `END` jumps nowhere, and
  the file goes on to its last line and ends as `complete`.
- At the end of a pass `virtual_sdcard.file_position` goes back to the line after `BEGIN`, and
  `virtual_sdcard.progress`, which is that position over the file's size, falls with it. Nothing else in a
  print moves it back. No status object holds the pass or the count.
- `print_stats.print_duration` and `filament_used` go on growing over all passes. `filament_used` counts the
  file's filament, moves of skipped objects included.
- A cancelled print resets the position to 0 in the same step in which its state becomes `cancelled`.
- `exclude_object` keeps an object skipped in every later pass, unless the loop itself holds
  `EXCLUDE_OBJECT_DEFINE RESET=1`.
- The last line of a file is not run when it has no line end. An `M808` there never jumps, and the file
  prints one pass. People on the Klipper forum run into this.
- Without the module, or without the macro, the commands are unknown: a line on the console, and the print
  goes on. The file prints one pass and ends as `complete`.

Slicers know nothing of the loop. The print time and the filament they write are for one pass.

### Not verified

- None of this was tried on a real printer; the farm's own printers use no such files. That Klipper takes
  `SDCARD_LOOP_DESIST` from Moonraker between two lines of a running file is known from its code only.
- Vendor builds of Klipper (Creality, Qidi, Snapmaker, Elegoo) were not read. A forum post of 2025 has the
  loop working on a Creality K2 Plus.
- Whether every slicer for belt printers marks its layers in a way section 5.1 knows.

## 4. Approaches

What a pass is in the database:

| Approach | For | Against |
|---|---|---|
| A run of its own (chosen) | rows, orders, rejects, history, statistics and the schedule already work per run; a pass may go to another row than the one before; the real borders of the passes are stored | several runs share one job of the printer, which the reconciler has to know |
| One run that counts its passes | one line per file in the history | every place that reads a run's parts or time needs a second rule; this was the first build |

Who decides whether the loop goes on:

| Approach | For | Against |
|---|---|---|
| The scheduler's own decision, shortly before the pass ends (chosen) | conditions, print blocks, pauses, orders, priorities, other printers and outside schedulers hold for passes with no rule of their own | the command cannot be taken back, so a change in the last two minutes comes a pass late |
| A number of passes fixed at the start | the end is known at once | the first build; it differs from ordinary prints wherever something changes, or the whole does not fit |

How the farm learns that a pass ended:

| Approach | For | Against |
|---|---|---|
| The position in the file goes back (chosen) | the farm already gets it with every update; works for any file on any printer, one started from its screen too | a pass that ends while the farm is away is not seen; section 5.5 counts it from the filament |
| A line the farm writes into the file at the end of the loop | an exact sign | changes the file; is missed just the same while the farm is away; a copy sent past the farm lacks it |
| The layer count | shown by some printers | many files never report layers |
| A counter in a macro of the farm's own config file | survives a time without a connection | works only on printers that hold the farm's file and a changed print file |

How the farm ends the repeats:

| Approach | For | Against |
|---|---|---|
| `SDCARD_LOOP_DESIST` (chosen) | the pass runs to its end and the file to its last line | works only from outside the file, and cannot be taken back |
| Cancel after the pass | works without the module | leaves out the end of the file, and cuts a pass when it comes late |
| A copy of the file with another count | nothing is sent during the print | the count is fixed at the start |

## 5. How it works

### 5.1 Reading the file

The reader finds loops written as `M808` or as `SDCARD_LOOP_BEGIN` and `SDCARD_LOOP_END`. The plate's loop is
the innermost one that holds every layer of the file, by the layer comments of the slicers (`;LAYER_CHANGE`,
`; CHANGE_LAYER`, `;LAYER:<n>`), and the loops around it multiply its passes: two times five is ten, and one
of them without end makes the file endless. In a file with no such comments it is an outermost loop that holds
more than half of the file. **[default]** A loop around a few lines, such as a repeated push of an ejector, is
not the plate's loop. A loop with a beginning and no end repeats nothing and is left out, as is one whose end
is the last line of a file with no line end.

The version keeps `repeat`: how many passes the file asks for (null for no end), where the loop begins and ends
as shares of the file, the filament of one pass in millimetres as the slicer wrote it (null when the file does
not say), and the loops inside it. A file that asks for one pass has no `repeat`. The marker line the
farm adds moves these shares by a hundred bytes or so, which the margins below allow for.

The dialog that links an upload to a plate says "The file repeats the plate 5 times. The numbers are for one
pass." or "The file repeats the plate without end. The numbers are for one pass." The version on the plate's
page says the same in short.

### 5.2 A pass is a run

A start of such a file opens a run of one pass, with the parts, grams and time of one pass. When the pass
ends and the file goes on, the run ends `complete` and settles with every part good, and the next pass opens a
run of its own. The runs of one file share a loop id, and each knows its place in it. The filament and the
print time of a run are those since the pass before it.

- The row and the order count the pass under way as printing and the finished ones as made.
- A cancelled or failed print cuts only the pass under way. Its plate waits for a person, as after any failed
  print. The passes before it are finished prints.
- An object the printer skips is a reject of the pass in which it was skipped and of each later one.
- Rejects seen later are corrected in the history of prints, pass by pass.
- A print that the manager did not start becomes such runs too, with no row.

### 5.3 After the last pass

The plate has a setting, **The code clears the plate itself**, off until a person turns it on **[default]**.
It belongs to the plate, so a new version of the file keeps it. While the current version has no loop it is
not shown and does nothing. The farm reads it when the job ends, so a change during the print counts.

| | On | Off |
|---|---|---|
| A job that ends `complete` | leaves no plate: no clear, no visit, no notification to come, no cooling | the last pass waits for a person, who clears it with rejects as today |
| The next print | may start at once | after the clear |
| A queue's "ends while people are here" and the like | the pass is ready when it ends | the pass is ready when it ends and has cooled |

Neither changes the passes in between: the file goes on by itself. On holds for a job that printed a single
pass too. A cancelled or failed print waits for a person either way, and so does one whose end the printer's
history does not tell. A mark that the printer needs a check stays, as for any print.

### 5.4 Whether the loop goes on

In the last two minutes of a pass **[default]**, or in all of a shorter one, the scheduler decides for the
printer. A pass that ends with an inner loop, such as an ejector's pushes, is decided about in the last two
minutes before that loop, since the command below cannot go out while it runs. The scheduler decides as if its
plate had just come free, together with the other free printers and with the same rules, whatever the plate's
setting says.

- It chooses the plate version in the loop: the loop goes on. The next pass prints for the row it chose, which
  may be another one.
- It chooses anything else, or nothing: the farm sends `SDCARD_LOOP_DESIST`. The pass runs to its end, the
  file ends, and the printer starts what the scheduler chooses then, or once its plate is cleared when the
  setting is off. That covers a target that is met, a
  cancelled order, a pause, a print block, a condition of the queue, a plate from a higher queue and a bed
  measurement that is due.
- Auto starts are off, or the printer left auto: the farm starts nothing, so the loop ends too.
- An outside scheduler is asked as it is for a free printer. With no answer by the end of the pass, the loop
  goes on for the first row in list order that takes the plate. **[default]**

A pass needs no heating and no start mesh, so its print time begins at once. A print that a person confirmed
is not asked about again while the printer holds the same filament.

The scheduler decides only about loops it started. A person who starts a file of five passes starts five
prints, so the farm lets them run. One started for a queue row ends once that row takes no more, and a file
without end started from no row runs until somebody cancels it.

The command goes out once the position is past the first hundredth of the loop, since before `BEGIN` it would
do nothing, and while it is outside inner loops, since it would cut them short too. If the printer refuses it,
or another pass begins all the same, the farm notifies "Mittens goes on repeating the plate", once for the
loop, and counts each further pass for no row.

An unknown command is not an error in Klipper. On a printer without the module the file does not repeat
either, so nothing is lost.

### 5.5 Seeing a pass end

The tracker watches the progress of a run with a loop. A fall inside a print that goes on is the end of a
pass, unless both readings lie in the same inner loop.

After a time without readings (the farm restarted, or the printer was out of reach) the tracker works out what
it missed from the filament used since the last reading, or since the pass began after a restart, over the
filament of one pass. When the position went on, that many whole passes ended, and when it went back, one
more; where the rest leaves two answers, the shares of the pass at both readings choose. Less print time than
before means another job, which the printer's history settles. Each missed pass becomes a run for the row of the pass before it, with the time
divided evenly, marked "check rejects", the mark the farm uses today when it did not see an end. A print that
ended meanwhile is counted from the filament in the printer's history. **[default]** Without a filament reading
a print that ended counts the pass under way only.

The printer's history holds one job for the whole loop. The reconciler looks for it from the start of the first
pass, and takes the job's time and filament less those of the passes before.

### 5.6 The forecast and the visits

The forecast plays a loop as the farm does: when a pass ends the printer is free, and a decision for the same
version continues the loop, up to the number of passes in the file. Any other decision ends it. A loop under
way goes on in the forecast the same way. After the loop the printer is free when the plate clears itself, and
the visit plan leaves it out. With the setting off its plate waits for a visit, which the forecast plays as
for any plate.

The number of passes a loop will make, and so its end, is what the forecast says. It changes when the farm
changes, as the end of a queue does. For a loop that a person started it is the number in the file. For a file
without end started from no row there is none.

An outside scheduler sees `repeats` beside each plate's numbers: `passes`, null for a file without end, or no
`repeats` for a file that prints its plate once. A start it answers with is one print of the plate.

### 5.7 What people see

- **Print schedule.** A loop is one bar with the repeat mark, thin borders between its passes, and "Handles,
  pass 3 of 7". Passes that are printed or printing have their real borders. A loop in the forecast is dashed
  and says "Handles, 8 passes". Borders closer than eight pixels are left out **[default]**; the mark and the
  words stay. The past shows loops the same way. The sheet of a bar says when its pass and its loop end. The
  legend explains the mark.
- **Tile, printer page, kiosk.** "Pass 3 of 7", or "Pass 3" when the number is open, with the two bars and both
  end times (rule 4). When the number is open only the pass has them.
- **The setting.** A tick, "The code clears the plate itself", on the plate's page and in the dialog that links
  a file to a plate, in both only when the file has a loop. Its hint: "After the print the farm starts the
  next one with nobody there. When it is off, the plate waits for a person." In Ukrainian: «Автоматичне зняття
  плити є в коді». Whoever may change the plate may change it.
- **Dialogs.** Linking a file says how often it repeats the plate, and so does the version on the plate's page.
  The start dialog says it for a start from no row; for a start from a row it says that the file repeats until
  the row has enough.
- **History of prints.** Each pass is a print, with the repeat mark and its number.
- The bots have no live progress to say it in. The answers of the farm's AI name the pass.

## 6. Checks

The simulator has `[sdcard_loop]`: it follows the loop in the file, moves the position back, keeps time and
filament growing, takes `SDCARD_LOOP_DESIST`, and prints one pass on a printer without the module.

One test runs the scheduler twice over the same farm, once with an ordinary file on a printer that is cleared
the moment it ends and once with a loop, and expects the same prints. It covers a target, a print block, each
condition of a queue, two printers on one row, a paused queue, a cancelled order, a plate from a higher queue
and auto starts switched off. With the plate's setting off, the same farm waits for a clear after the loop, in
the decisions, the forecast and the visits. End-to-end tests cover a file of five passes that ends itself, a file without end
that meets its row, a cancel in the third pass, an object skipped in the second, a pass missed while the farm
was away, a restart in the middle of a pass, and a printer that goes on after the request.
