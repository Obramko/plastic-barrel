# M2c screens

Frames for the five screen groups of `docs/superpowers/plans/done/2026-11-07-m2c-queues.md`, drawn on 8 November 2026
to `docs/design/style-guide.md`. Each frame is `<id>.1440.png` and `<id>.375.png`, in Ukrainian. The owner was
away when they were drawn, so the build followed the recommended option of each question below. The owner answered
the five questions on 8 November and chose option A in each, so those answers are **[owner]**; the choices still
marked **[default, owner to confirm]** were not asked. `service-icons.png` and `service-icons-logo.png` are the thumbnails the owner
approved on 7 November.

## Q1. Queues (task 2.3)

`q1-list`, `q1-dialog`, `q1-delete`, `q1-operator`, `q1-printer`, `q1-add-a`, `q1-add-b`.

- Production > Queues lists queues in priority order with up and down buttons and "Change"; a printer in no queue
  is named under the list. The dialog holds the name, the order of parts as two choice cards, the customer and
  the printers with ticks. Deleting asks which queue takes the orders. An operator sees the list only. Printer
  settings gain a "Queues" section after Connection.
- Question 1: "Add printer" lists every queue with the top one ticked (A, built) or one tick for the top queue
  (B). A. **[owner]**
- A queue's name is data and is shown as stored: the migration keeps the name "Main", and the frames' «Основна»
  is only what a farm sees after renaming it. **[default, owner to confirm]**

## O1. Clearing with an outcome (task 3.6)

`o1-farm-a`, `o1-farm-b`, `o1-farm-menu`, `o1-printer`, `o1-rejects`, `o1-stale`, `o1-all`, `o1-repeat`.

- The split button "Cleared | ▾" sits on the rows of "Needs you > Clear the plate" and on the printer page; its
  menu holds «Усе в брак», «Частковий брак…», «Знято, повторити». The rejects dialog has a stepper per part, opens
  with excluded clips filled in, and has "Enter later". "All cleared" asks once, as "Mark all as checked" does.
  A repeat that cannot start opens the start dialog with the reason and the version that just printed.
- Question 2: the split button only on the rows of the waiting group (A, built) or also on every printer tile (B,
  as spec 4.5 first said). A tile stays one link to its printer. A. **[owner]**

## O2. Needs details (task 3.7)

`o2-list`, `o2-preview-b`, `o2-good`, `o2-refused`, `o2-history`, `o2-history-edit`.

- Production > Needs details, with a badge in the menu: the runs, ticked; the recount rows per part and filament
  with "Rejected | Good"; what each run gets. A run in history shows its rejects and changes them.
- Question 3: the preview of what each run gets stays under the rows and follows the typing (A, built) or comes
  in a dialog before saving (B). A. **[owner]**

## S1. Service files (task 5.5, Part 2)

`s1-farm`, `s1-profile`, `s1-repeat-marks` (uk and en sheets).

- Farm settings > Files > "Service files": six files with picture, file name, what it does and a switch with its
  levels; thumbnail sizes and style; the macros with "Copy". The profile shows the same settings with examples at
  its own sizes.
- Question 4: the mark of "Cleared, repeat": a tick inside a loop arrow (A, recommended), a tick with a small loop
  (B), a tick and a play triangle (C). A. **[owner]**
- File names: `Знято.gcode`, `Усе в брак.gcode`, `Частковий брак.gcode`, `Знято, повтор.gcode`,
  `Котушку замінено.gcode`. **[default, owner to confirm]**
- The sixth file, Repair (`Ремонт.gcode`), was added on 8 November after the frames were drawn, so the frames
  show five. Its picture is a wrench on a grey ground; it puts the printer out of service. Every service file is on by default. **[owner]**

## O3. External and recovered runs (task 8.2, Part 2)

`o3-card`, `o3-bind-a`, `o3-bind-b`, `o3-recovered`.

- Question 5: pick the plate from the profile's plates with the nearest name first (A, recommended) or from a
  search field (B). A. **[owner]**

Not drawn: loading, empty and failed states, 40-character names, the widths 1728 and 390, the Telegram buttons.
