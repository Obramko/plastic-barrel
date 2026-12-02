# M2c: queues and their consequences, design

Superseded on 23 November 2026 by `2026-11-23-scheduler-rethink-design.md` and ADR 0021: queues of
plates on locations and printers replace these queues of orders.

Status: designed with the owner and approved on 7 November 2026. Nothing here is built. M2c comes after M2a catalog
(`2026-10-31-m2a-catalog-design.md`) and M2b files and printing (`2026-10-31-m2b-files-printing-design.md`), both
merged. It answers the list "Open for M2c" in the M3 plan (`docs/superpowers/plans/done/2026-10-30-m3-scheduler.md`).
Braces such as {4.2.10} point into the main design, `2026-10-25-farm-manager-design.md`.

Marks: **[owner]** the owner decided it in this design; **[default]** the designer's choice, open to change.
Points without a mark restate an earlier spec or the code.

## 1. Scope

Agreed with the owner. **[owner]**

M2c builds:

1. Several queues: creating them, their priority, the printers that serve them, the order of parts.
2. Clearing with an outcome: rejects at clearing and later, runs that need details, a recount, the bulk clear,
   the clear token.
3. `exclude_object` as rejects.
4. "Repeat" and "Cleared, repeat".
5. Clearing from the printer: service files and macros, "Spool replaced" included.
6. Telegram buttons for the same outcomes, the numbers of rejects and "Spool replaced".
7. Reconciliation and recovery, which also replaces the buttons "It is printing" and "It did not start" of an
   unclear start (M2b plan R11).
8. Binding an external print to a plate later.
9. Two leftovers of M2b Part 2 (section 9.2).

M2c leaves out:

- A button in the manager that excludes an object. People exclude objects in Mainsail or on the printer's screen,
  and the manager counts them. Backlog (section 13).
- Reasons for rejects and reject statistics per printer. Backlog (section 13).
- The live queue example in the scheduler settings and the "what starts next" reply after a clear ({4.2.11}). Both
  need the scheduler's automatic starts, Phase 7 of the M3 plan.

Queues start nothing by themselves until Phase 7. Before it they change only which batch a manual start offers
first (M2b decision 11) and where a run's parts go first ({4.3.18}).

## 2. Settled before this design

### 2.1 Queues

- The `queues` table has a name and a priority, 1 being the highest, and one queue "Main" (M2a plan R16).
- Queues and printers are many-to-many ({3.4}).
- The order of parts in a batch is a queue setting, `balanced_kits` or `part_by_part`; a new queue takes balanced
  kits ({4.3.7}).
- A manual start ignores queues: any printer of the plate's profile can print it (M2b section 13).

### 2.2 Outcomes

- One tap marks every part good. Rejects can be marked per part at clearing or later, while the run is in history
  ({4.2.10}). Rejects raise demand by themselves unless the margin covers them (M2a 9.2).
- A complete batch that falls below its required count reopens; a closed batch never does (M2a 2.7).
- When a run gave one part to several batches, a reject takes it from the batch whose order came last in the
  allocation. A reject on a closed batch changes only stock (M2a 9.2). `StockRepository.takeBack` already works
  this way: the lots the run landed in first, then free and unclosed lots of the same filaments, never boxed
  parts (M2a 9.2).
- A cancelled or failed print delivers nothing ({4.2.5}, M2b 4.3).
- An excluded object is a reject of the part it maps to; an object mapped to "not a part" changes nothing (M2b
  section 13).
- The clear button carries the run's token, so a stale button gets HTTP 409 ({4.2.6}). A macro or a service file
  needs no token and acts on the run waiting for a clear ({4.2.9}).

### 2.3 Printer-side clearing and recovery

- Service files go through M2b's upload to a fixed path in the printer's root and are recorded in `printer_files`,
  so they are never taken for external prints (M2b section 13).
- The printer wins over what the manager believes ({4.7.1}). Reconciliation finds runs by Moonraker's job id and
  path, closes those that ended while the manager was away and adopts what is printing (M2b section 13). It never
  clears a needs-check latch (M3 plan H11).
- Parts of reconstructed runs count as good with the flag "check rejects" ({4.7.3}).
- Moonraker's `interrupted` job status is not a failure ({4.7.5}).
- After an unclean shutdown every printer not still on its job is latched `unclean_shutdown`, so new
  starts wait for a person ({4.7.4}). The code has done this since M1, so M2c adds no farm-wide "confirm recovery" button.

## 3. Queues

### 3.1 Which printers serve a queue

- The migration puts every printer that is not archived into "Main", so an upgraded farm needs no setup.
  **[owner]**
- A new printer joins the queue with the highest priority. The add dialog shows this, and a person can untick it.
  **[owner]**
- A queue's printers are an explicit list, not a tag or a place: a printer can leave a queue for a week without its
  tags changing. The list is edited from both sides, with ticks on the queue's page and in the printer's settings.
  **[owner]**
- A printer that serves no queue gets no work from the scheduler and shows the wait reason `no_queue`. It prints by
  hand as usual. **[owner]**

### 3.2 What a queue holds

- A name, a priority, the order of parts, the printers and, optionally, a customer. **[owner]**
- No location, although M2a 9.2 planned one. A queue's printers say where it prints, and the deadline warnings of M3
  Task 7.8 read the location from them. A queue tied to a location is a backlog item (section 13). **[owner]**
- The customer is a label. Its one effect: creating an order for a customer that has a queue offers that queue
  first, and the person can change it. **[owner]**

### 3.3 Priority and managing queues

- Queues are an ordered list with no ties. A person moves a queue up or down on the queues page, and its priority
  is its position; nobody types a number. **[owner]**
- A queue is deleted only by naming the queue that takes all its orders, finished ones included. **[default]**
- The last queue cannot be deleted. "Main" is an ordinary queue that can be renamed and deleted. **[default]**
- Creating, ordering and deleting queues and changing which printers serve them needs the new permission
  `queues.manage`, granted to admin. **[default]**

## 4. Clearing with an outcome

### 4.1 The split button and rejects

- "Cleared" becomes a split button. A plain press clears the plate with every part good, apart from parts already
  known to be rejected (4.4). The dropdown holds the other outcomes: "All rejected", "Some rejected…" and
  "Cleared, repeat" (section 6). **[owner]**
- "Some rejected…" opens a dialog that lists the plate's parts with their counts. The person sets how many of each
  are rejected and confirms; the plate is cleared and the rest of the parts land. **[owner]** The dialog also has
  "Enter later", which marks the run as needing details (4.2). **[default]**
- A run keeps its rejects as one number per part. The number can be changed at any time while the run is in
  history: lowering it brings parts back, raising it takes them. **[owner]**
- Rejects cannot exceed what the plate yields. **[owner]**
- A cancelled or failed run has no dialog, since it delivered nothing. **[owner]**
- With the batch closed and the parts boxed, the number on the run changes and stock does not (M2a 9.2).
- The run remembers, per part, how many recorded rejects took nothing back, because their parts were boxed or
  otherwise not found. Lowering the rejects forgives those first and lands only the rest, so the books never show
  more parts than the plate made: 10 landed and boxed, rejects 0 to 3 (nothing leaves stock), then back to 0
  (nothing lands). **[default, owner to confirm]**
- Changing rejects after the clear, and binding an external print (9.1), needs the new permission `prints.reject`,
  granted to admin and operator. Clearing stays `printers.operate`. **[default]**

Example. A plate yields 6 clips A. Ann sets 2 rejected, then finds one of them under the table and it is fine. She
opens the run in history and sets 1: one clip goes back to the batch. With entries of "minus N" she would have to
add a reverse entry, and nobody could see how many rejects the run has now.

### 4.2 Runs that need details

- "Some rejected" without numbers, from the web, a service file or the bot, clears the plate and marks the run as
  needing details. The printer is free. **[owner]**
- Until the numbers come, the run's parts wait: they do not land and they keep counting as running work. The batch
  does not complete, demand does not rise and nothing prints them again. **[owner]**
- The mark shows in print history, on the printer and on the batch. The menu shows a counter, as "files need
  attention" does, and a notification goes out that closes when the numbers are in. **[owner]**
- A run is resolved on its own or in a recount (4.3). **[owner]**

Example. A batch of 100 cat wands lacks 6 clips, and Mittens prints them. Ann taps "Cleared, some rejected" on the
printer and goes home. Overnight the batch stays incomplete and nobody prints those clips again. In the morning she
enters 2 rejected: 4 clips land in the batch, and 2 are wanted again. Landing all 6 at once and taking 2 back later
would complete the batch overnight, open the next one, and reopen this one in the morning.

### 4.3 Recount

People can count a pile instead of going through runs one by one. **[owner]**

Example. Ten runs need details: nine of 6 pink clips and one of 12, 66 clips in all. Ann counts the pile on the
table, finds 15 rejected and enters that one number. The run of 12 gets 3, three of the nine get 2 and six get 1.

- The screen "Needs details" lists every run that needs details or carries "check rejects" (8.1), all ticked. The
  person unticks those not in this pile. **[owner]**
- Below the list is one row per part and filament, because stock keeps pink and black clips apart, with the number
  printed. **[owner]**
- In each row the person enters either the rejected count or the good count, whichever was easier to count. An
  empty row means no rejects. **[owner]**
- The manager spreads the rejects in proportion to how many of that part each run yields. It rounds down, then
  gives what is left to the runs with the largest remainder, the oldest run first on a tie. No run gets more than
  it yields. **[owner]** (the tie **[default]**)
- Before confirming, the person sees what each run gets. Afterwards these are ordinary numbers on the runs and can
  be changed in history. **[owner]**
- A recount covers only the ticked runs. A run that needs no details stays out of it, even if its parts lie in the
  same pile. **[owner]**

### 4.4 Objects excluded during a print

Klipper's `exclude_object.excluded_objects` lists the excluded names during the print and keeps them after it ends,
until the next print starts or Klipper restarts. A person can also take an object off the list again.

- The adapter follows that list, and the run stores the latest list whenever it changes, so a restart of the
  manager does not lose it. **[owner]**
- An exclusion counts at once. From that moment the part stops counting as running work and demand for it rises
  while the print still runs, so another printer can print the replacement. Taking the object off the list undoes
  this. **[owner]**
- A plain "Cleared" from any source, the printer's service file included, is then a clear with the rejects already
  known. The excluded parts stay rejected and do not land, and nobody enters anything. **[owner]**
- The dialog of 4.1 and the bot's stepper (section 7) open with these numbers filled in, and a person can change
  them like any reject. **[owner]**
- An external run with no version counts nothing, since it knows no parts. A printer without `exclude_object` shows
  that it lacks the feature ({5.2.8}). **[owner]**

Example. Mittens has 8 hours left on 6 clips. One comes loose, and Ann excludes it in Mainsail. From that minute
the batch lacks one clip, and Whiskers, who is idle, can print it now instead of tomorrow.

### 4.5 Bulk clear and the token

- The farm page groups the printers waiting to be cleared. The group has "All cleared", which clears each with its
  own token and the rejects already known, after one confirmation; each row of the group and the printer page carry
  the split button, and a printer tile stays a link to its printer. This is the screen of {4.2.13}. **[owner]**
  (`docs/design/m2c/README.md`, question 2)
- The printer view carries the token of the run waiting for a clear. A clear request names the printer and the
  token; a token that is not the current one gets 409 and changes nothing. **[default]**
- A plate waiting for a clear with no run, from before M2b, clears without a token as today. **[default]**

## 5. Clearing from the printer

### 5.1 Service files

There are six files, each with its own thumbnail and its own switch. **[owner]**

| File | What it does |
|---|---|
| "Cleared" | Clears the plate; parts land, rejects already known (4.4) stay |
| "Cleared, all rejected" | Clears the plate; no part lands |
| "Cleared, some rejected" | Clears the plate; the run needs details (4.2) |
| "Cleared, repeat" | Clears the plate and repeats it (section 6) |
| "Spool replaced" | Binds a new full spool of the same filament ({4.5.5}) |
| "Repair" | Puts the printer out of service; it comes back only from the app **[owner]** |

- "Cleared, repeat" starts from a bed a person has just emptied with their own hands. When something stands in the
  way the plate is cleared, nothing starts, and a notification gives the reason, since the printer's
  screen shows nothing. **[owner]**
- "Repair" does what the "Out of service" button does: it sets the printer's mode to `out_of_service`, with nobody
  behind it. Coming back is for the app alone (Auto or Manual, which
  leaves the printer needing a check as the button does); there is no "repaired" file. The plate is not touched: a
  plate waiting for a clear keeps waiting. **[owner]**
- Each file's switch is a setting on the `catalog` scale of ADR 0013 (farm, model, profile, printer), and every
  file is on by default; the owner changed this on 8 November 2026, after "Repair" alone was on. Turned on, the manager puts the file on the printer whenever it is online. Turned off, it removes its own
  file and never touches anyone else's. **[owner]**
- Every ten minutes the manager compares the service files of each online printer with its records and
  puts back a file that is missing or not the one it put there, so a file a person deleted returns without a
  reconnect. After putting a file it reads the file back and records the SHA-256 of what the printer holds:
  a printer that ignores the upload's checksum, such as an old Moonraker fork, can store other bytes and
  still answer that all went well. A file that stays wrong after a second try is recorded as it is, so the
  next check replaces it. Any upload whose stored size differs from the size sent counts as damaged and is
  tried again once. (Changed 2026-11-10, after two service files came out holding a plate's G-code.)
  **[default]**
- File names are in the farm's language, such as `Cleared.gcode` or `Знято.gcode`. **[default]**
- A printer without UTF-8 in file names (`printerFileNamesUtf8` off, M2b spec 3.1) gets the names
  transliterated the way print paths are, such as `Zniato.gcode`. Changing the setting renames the files on the
  next sync. In a shared folder the owner's setting decides, as it does for print paths. **[default]**
- Moonraker runs a service file as a print. The manager knows it by its path in `printer_files`: it raises the
  action, does not move the printer to "awaiting clear", and keeps the job out of print history ({4.2.8}).
- A service file run for no reason, such as "Cleared" with nothing waiting, does nothing. It stays in the printer's
  log and is not a print. **[owner]**

### 5.2 Macros

- The same six actions exist as Klipper macros, for a button or a menu of one's own. The manager writes nothing
  into the printer's configuration: the settings page offers the text to copy. **[owner]**
- A macro only writes a line to the console with `action_respond_info`, such as `action:plastic_barrel_cleared`,
  the way the version marker already does (M2b 4.4), so the printer holds no secrets ({4.2.7}). **[owner]** (the
  wording of the line **[default]**)
- A service file and a macro act the same way, through one capability in core.

### 5.3 Thumbnail sizes

- The sizes and formats are a setting on the `catalog` scale: farm, model, profile, printer. The farm value is the
  fallback, PNG 32x32 and 300x300. **[owner]**
- Orca's printer presets have a `thumbnails` field, such as `380x380/COLPIC`. The printer database import ({4.12})
  reads it into the profile. The profile export {12.4bk} can later write the same value back. No backlog item covered
  thumbnails before. **[default]**
- A file that arrives for a profile with no value fills the value in from the thumbnails it carries. A value a
  person set is never replaced. **[default]**
- A format the manager cannot draw, such as COLPIC, falls back to PNG of the same size, and the settings say so.
  **[default]**
- When the value changes, the manager uploads the service files again to the printers it applies to. **[default]**

### 5.4 How the thumbnails look

- Each file has its own mark: a tick, a cross, a half-filled circle, a spool in side view, for "Cleared,
  repeat" a tick inside a loop arrow and, for "Repair", a wrench on a grey ground (the colour of "off"): the
  coloured style has the grey as its ground with a dark wrench and dark text, the dark style the dark ground with
  a grey wrench. **[owner]** From 96 pixels on, a short label in the farm's language sits with the mark;
  smaller sizes show the mark alone. **[owner]**
- The style is a setting on the same `catalog` scale: a dark ground with a coloured mark, or a coloured ground with
  a dark mark. The farm's default is the coloured ground, which stands out among the dark thumbnails of plates.
  **[owner]**
- From 220 pixels wide, the project's mark sits in the top right corner: the bars alone on a dark ground, on their
  own dark badge on a coloured ground. Narrower thumbnails leave it out: at 96 pixels it touches the tick and cannot
  be read. **[owner]**
- The farm values live in Farm settings > Files, in a new section "Service files" after "Sending to printers". The
  section also holds the sizes of 5.3 and the macro text of 5.2. **[owner]**
- The settings show each file's thumbnail with a description of what the file is and what it does. From the model
  level on, the sizes are known, and the examples appear at those exact sizes. **[owner]**
- The drawn examples are `docs/design/m2c/service-icons.png` and `docs/design/m2c/service-icons-logo.png`.

## 6. Repeat

### 6.1 Where a repeat's parts go

- This changes M2a 9.2 and M2b section 13, which gave a repeat an empty allocation. A repeat allocates its parts
  like a manual start: the open batches that need them first, in the usual order, and what nobody needs goes to
  free stock. **[owner]**
- Why: with an empty allocation the parts do not count as running work. The batch still shows the gap, and the
  scheduler prints it a second time.
- "Outside the queue" now means only that queues do not limit it: a repeat can run on any printer of the plate's
  profile. **[owner]**
- A repeat prints the version that just printed, even when a newer one exists ({4.2.10}, M2b section 13). A person
  confirms new versions, so a repeat never picks one up by itself.

Example. Mittens yields 6 clips, 2 are rejected, and the batch lacks two. Ann presses "Cleared, repeat". The run
gives 2 to the batch and 4 to stock, and Whiskers no longer prints the clip, since two are running.

### 6.2 One tap

- When nothing stands in the way, one tap clears the plate and starts the print with no dialog, through the start
  sequence of M2b 5.7. **[owner]**
- When something does, the plate is cleared and the print does not start. The start dialog opens with the plate and
  printer chosen and shows why: too little filament, the wrong filament, a print block, a check waiting. **[owner]**
- No free power is not in the way. A repeat whose power source has no free unit now starts like any start from the
  dialog: the run waits for power and heats up once a unit comes free (M2b 5.7). This was changed on 2026-11-11;
  before, a repeat refused with `power_busy`. **[owner]**
- After a cancelled or failed print, repeat is not offered until a person presses "Checked". **[owner]**
- Decided on 2026-11-13, built on 2026-11-25: a spool that may run short stops a repeat only when the
  advice of main design 4.5.14 is to change the spool first. When the advice is to use the spool up, the
  repeat starts (`2026-11-13-notifications-design.md`, 5.7). A spool the farm cannot place a runout for, such
  as one entered by hand, still stops it. **[owner]**
- The setting "Stop a repeat when the spool may run short" (`repeatStopsOnShortSpool`, set for the farm, a
  model, a profile or a printer, on by default) turns that warning off for a repeat. Off, a repeat starts
  even when the spool holds less than the plate needs, for a person who watches the spools; every other reason
  still stops it. It has no margin in grams. Decided on 2026-11-09. **[owner]**
- A repeat needs `prints.start`, like any start. **[owner]**

Example. Mittens, Whiskers, Socks, Tiger and Luna share a power source of four units. Ann clears all five with
"Cleared, repeat" within a few seconds. Four start heating. Luna's run waits for power and starts heating two
minutes later, when the first bed reaches its target. Before the change Luna refused, and the bot said the
repeat did not start.

## 7. Telegram

This widens item 6 of the scope as first agreed, where rejects went through a link: the owner asked for the same
outcomes in the bot. **[owner]**

- Under "print finished" the buttons are "Cleared", "Cleared, repeat" and "Rejects…". The last opens "All
  rejected", "Some rejected" (the run needs details) and a stepper for the numbers. **[owner]**
- ~~The stepper edits the same message: one row per part with its count of rejects and minus and plus buttons, then
  "Done". Excluded objects are filled in (4.4). Buttons work in a group chat, where a reply with a number would
  have to know whom it answers. **[default]**~~ Replaced on 2026-12-02: minus and plus are awkward in Telegram.
- The count asks one part at a time in the same message: the part, a button for each count it may have, from the
  objects the printer excluded (4.4) up to what the plate made, and a pencil "✏️" that asks for a typed number.
  A part with more than ten on the plate gets the fewest count and the pencil alone. The last part's count clears
  the plate with the numbers; "Back" asks for the part before, and from the first part shows the plate's buttons
  again. **[owner]** (2026-12-02)
- The pencil sends a prompt with a forced reply that names the person who pressed it. Only that person's reply
  counts, in a group chat too; in a private chat the next message counts as the reply. A number out of range gets
  a plain answer and the prompt again. **[owner]** (2026-12-02)
- "Say how many parts were rejected", which follows "Some rejected", is one notification per run, and the answer is
  tied to the message it answers: its "Rejects…" opens the same count for that run, without "All rejected" and
  "Some rejected", and a number typed as a reply to the message fills the part asked now, with or without the
  pencil. Two runs waiting on one printer are two messages, each answering its own run. The last count gives the
  run its numbers and closes its question; a press after the numbers were entered elsewhere answers that they are
  entered already. **[owner]** (2026-12-02)
- "Cleared, repeat" starts the print when nothing stands in the way, and otherwise sends the reason with a link to
  the start dialog (6.2). **[owner]**
- A grouped message has one row per printer, and every button in it names the printer: "Mittens: Cleared", "Mittens: Cleared, repeat" and "Mittens: Rejects…", so a press in the wrong row is easy to see (changed 2026-11-10: a person pressed "Cleared, repeat" in the wrong row). **[default]**
- A press acts as the person who pressed, in a group chat too. Someone unlinked, or without the permission, gets a
  short refusal and nothing changes. **[default]**
- After a clear the buttons go and the text says who did what. A stale button answers "already cleared".
  **[default]**
- "Spool replaced" is a button on the notifications that mean a spool ran out ({4.5.5}, {4.8.3}). It calls the
  request the app already has, `POST /api/printers/:id/spool-replaced`. **[owner]**

## 8. Reconciliation and recovery

### 8.1 Parts of runs the manager did not see end

- Parts of a reconstructed run land as good at once ({4.7.3}): rejects are rare, and the farm should not wait.
  **[owner]**
- Such a run carries the mark "check rejects" and appears on the screen "Needs details" (4.3). There a person
  enters numbers, or presses "All good", which removes the mark. **[owner]**
- These runs can join a recount. Rejects then take back parts that already landed. **[owner]**
- The same holds for a run whose end the manager saw but whose print it partly missed, since it may have missed an
  exclusion. **[owner]**
- The difference from "Some rejected": there a person said something is wrong, so the parts wait. Here nobody said
  anything, so the manager assumes they are good.

### 8.2 Starts nobody knows the outcome of

This replaces the buttons "It is printing" and "It did not start" of M2b plan R11. **[owner]**

- When the printer is back, the manager looks in Moonraker's job history for a job with the run's path that began
  after the start command. With one, the run carries on or ends with the job's real outcome. With none and the
  printer idle, the run ends with no parts and the reason "did not start", and nobody has to press anything.
  **[owner]**
- The buttons stay only on a printer without Moonraker's history, which has nothing to compare. **[owner]**
- M2b plan R10 stays: a start that a restart of the manager cut off while waiting for power, uploading or heating
  ends, and a person starts it again. A start cut off at the command itself goes through this check. **[owner]**

Example. Whiskers drops off the network right after the start command and comes back ten minutes later, idle. The
history has no job for "Wand handles x4", so the run ends as "did not start" and the batch asks for those parts
again.

### 8.3 What reconciliation does

- It runs whenever a printer comes back and when the manager starts. There is no timer: while the connection holds,
  the state arrives by itself. **[default]**
- It reads Moonraker's history since the last job the manager saw on that printer, oldest first, with
  `server.history.list` and `since`. **[default]**
- An open run whose job ended is closed with the job's outcome and end time. A job the manager has no run for
  becomes a run like M2b 4.4 makes one: `printer` with its version when the file is known, `external` otherwise.
  **[default]**
- A job that ended and was followed by another job had its plate cleared, so its run is settled and its parts land
  with "check rejects". The last job's plate waits for a clear as usual. **[default]**
- The history status `klippy_shutdown` (Klipper went down during the print) is a failure; `interrupted` is not
  ({4.7.5}). **[default]**
- Adopting a print raises the new hook `externalPrintAdopted` with the run, the event the M3 loop listens for as
  `external_print_adopted`. **[default]**

## 9. External prints and the leftovers of M2b

### 9.1 Binding an external print to a plate

- The card of an external run has "Bind to a plate". The list offers the plates of the printer's profile with the
  nearest name first. The parts are allocated as for a manual start, and rejects can be set at once. **[owner]**
- The manager remembers the binding: this file on this printer (path, size and time) is that version. The next
  print of the same file is a known `printer` run and delivers parts by itself. **[owner]**
- When the same file printed several times, the manager offers to bind all those runs in one step. **[owner]**
- Binding needs `prints.reject`, since it corrects the count like a reject. **[owner]**

Example. Someone started `mouse_v2.gcode` three times from Mittens's screen. Ann binds one run to "Laser mouse,
version 4", and the manager asks whether to bind the other two. The fourth print of that file is known at once.

### 9.2 Leftovers of M2b Part 2

- When a print started from the printer implies that the old plate was cleared, the old run's parts land at once,
  not at the next press of "Cleared" (Part 2 review, finding 11). **[default]**
- Landing a run's parts and marking it settled happen in one transaction (finding 13). **[default]**

## 10. Data, permissions and events

The names are the builder's. What has to exist:

- `queues`: a position that is the priority, `parts_order`, an optional customer; a table of which printers serve
  which queue. Each new table and column gets its description through `describeTable`.
- Runs: rejects per part, the latest excluded objects, whether they need details or carry "check rejects", the
  clear token.
- Remembered bindings of a printer's file to a version (9.1), which may extend `printer_files`.
- Settings on the `catalog` scale: one switch per service file, the thumbnail sizes, the thumbnail style.
- Permissions: `queues.manage` (admin), `prints.reject` (admin, operator).
- Hooks: `externalPrintAdopted`; the existing `plateCleared` gains the outcome.
- Events on the stream: `queue_changed`; `run_changed` also when rejects or the "needs details" mark change.

## 11. The contract to M3

| Item in the M3 plan | M2c provides |
|---|---|
| `SchedulerQueue` | `id`, `name`, `priority` (the position), `partsOrder`, `printerIds` from 3.1 to 3.3 |
| `SchedulerPrinter.queueIds` | the queues the printer serves |
| The queue's customer and location | the customer stays off `SchedulerQueue`; no location (3.2) |
| Outcomes | rejects, needs details, exclusions and recovery change only stock and demand; nothing in Phases 0 to 6 changes |
| `RunningWork` | a run stops counting an excluded part at once (4.4) and keeps counting the parts of a run that needs details (4.2) |
| `external_print_adopted` | raised by reconciliation and by the run tracker when it adopts a print (8.3) |
| I17, a reservation found printing | the dispatch job opens its run before the start (M2b Part 2), so reconciliation follows that run |
| Task 7.8, the people at the queue's printers' locations | read from the printers of 3.1 |
| `compareOptions` and `partsOrder` | `partsOrder` arrives; the test "balanced kits prefer the part the kit lacks" can go into Task 5.5 |

## 12. Testing

- Queues: the migration puts every active printer into "Main"; moving a queue renumbers the others; deleting moves
  every order; the last queue stays.
- Rejects as pure functions with a fixed `Clock`: lowering and raising a number, a reject that reopens a batch, a
  reject on a closed batch, a run that needs details counting as running work, an exclusion lowering running work
  during the print and an exclusion undone.
- The recount: the example of 4.3 gives 3, 2, 2, 2 and six 1s; a good count instead of a rejected one; a run that
  yields fewer than its share; a tie that goes to the oldest run.
- Service files and macros on the simulator: each of the six actions, a file run with nothing waiting, a service
  file job that does not leave the printer awaiting a clear, "Cleared, repeat" with something in the way.
- Thumbnails: every size and format of the setting, a label that wraps, the project's mark from 220 pixels.
- Reconciliation on the simulator with history: a run that ended while the manager was away, two jobs in a row, an
  unclear start that printed, one that did not, `interrupted` and `klippy_shutdown`.
- The bot: each button, a stale button, a press by an unlinked person, the stepper in a group chat.

## 13. Backlog items this design adds

They are {12.4bn} to {12.4bp} in the main design.

- A queue tied to a location. Two farms far apart: a queue may belong to one of them because shipping from there is
  easier, and only printers of that location serve it. **[owner]**
- Excluding an object from the manager, on a picture of the bed, as Mainsail does.
- Reasons for rejects, and reject statistics per printer, plate and filament.

## 14. Open

The screens were drawn on 8 November 2026 while the owner was away; `docs/design/m2c/README.md` lists five
questions. The owner answered them the same day and kept the recommended answer of each: every queue in the add
dialog, the split button on the rows and the printer page only, the recount preview under the rows, the mark of
"Cleared, repeat" as a tick inside a loop arrow, and a list of plates with the nearest name first when binding.
The owner also confirmed that the outcome routes live under `/api/print-runs`. **[owner]**

- The screens are drawn and reviewed one at a time before the build, following `docs/design/style-guide.md`: the
  queues page, the split button and the rejects dialog, "Needs details" with the recount, the run card with binding,
  the "Service files" settings section.
