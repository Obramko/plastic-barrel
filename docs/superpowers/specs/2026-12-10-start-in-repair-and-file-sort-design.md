# A way out of repair in the start dialog, and sorting a printer's files

Two small fixes to a start by hand, asked for by the owner after starting prints from a printer's page.

## 1. Why

- **Repair blocks a start too late.** A printer out of service (`out_of_service`, "in repair") refuses
  a start. The person learns it in the start dialog, after picking a plate or a file, and has no way
  out there: close everything, switch the mode on the printer's page, pick the file again.
- **The file list has no order.** A printer's files show in the order the printer sends them. The owner
  wants the newest first, and a choice of order.

## 2. Repair in the start dialog

### What stays

Repair is the printer mode `out_of_service` (clear-to-repair spec 3). Leaving it for Auto or Manual
latches "needs a check" with the reason `left_out_of_service`, and nothing starts until someone marks
the printer checked (clear-to-repair spec 8). That rule stays **[owner]**.

### Two ways out, next to the refusal **[owner]**

The `out_of_service` refusal in the start dialog comes first in the dialog's right column. It shows the
repair line ("In repair: clogged nozzle · Murka, 14:20") under it **[default]**, then:

1. **Switch to Manual** (`Switch to manual mode`). It switches the mode, as the mode switch on the
   printer's page does (`PUT /api/printers/{id}/mode`). The check this latches is a separate step
   **[owner]**: the flow's check window opens with the camera and **Checked**, then **Go on to print**
   returns to the start dialog.
2. **Print in repair**, a checkbox, as **Ignore and start** is for stray heat. The printer stays out
   of service after the print, and the scheduler keeps skipping it. Use: a test print after a fix.
   Ticked, the refusal turns from an error into a warning and the start button reads **Start printing
   in repair** **[default]**. The start is recorded on the run (`overrides.inRepair`) and in the
   printer's log (`start_in_repair`, with the person's name).

No general "ignore errors": offline, printing, paused and the rest still refuse **[owner]**.

### Who may **[owner]**

Both need `printers.operate`, the permission of the mode switch, so an operator may use them. Print in
repair is not a `prints.override`: whoever may take the printer out of repair could print on it anyway.

### Earlier, on the Print tab **[owner]**

The plate picker already warns "Whiskers is out of service." above its plates. The warning gets the same
**Switch to manual mode** button. **Print in repair** stays in the start dialog, since it is about one
print. The Files tab gets nothing: "Print once" from there and "Repeat" from the history open the start
dialog straight away, which is then their first screen.

### The server

- `POST /api/printers/{id}/print` takes `printInRepair: boolean` (optional). Without
  `printers.operate` it answers 403 `override_needed`. It lets the start past the `out_of_service`
  refusal and nothing else.
- The start sequence's own checks (`readyForCommand` in the start's last checks and in the pre-heat)
  accept a printer out of service for such a start.
- The run records `overrides.inRepair: true` when the printer was out of service at the start; the
  printer log gets `start_in_repair`. No migration: `overrides` is JSON, and the field is optional.
- Downtime keeps counting the printer as out of service while it test-prints **[default]**: it is not
  in service.

## 3. Sorting a printer's files

- One sort for the printer's file list wherever it shows: the Files tab, **Files on Whiskers** in the
  plate picker and the import dialog **[default]**.
- Orders **[owner]**: **Newest** (the default, by modified time, newest first), **Name** (A to Z,
  numbers in number order) and **Print time** (longest first; files without a time last).
- Buttons on a computer, a list on a phone (owner's rule for a few choices changed often), next to the
  List and Cards switch.
- Each device remembers the choice, as the List and Cards switch already does (`localStorage`).
- Folders stay above files, the manager's folder first.
- A file's line shows its print time when the file has one, so the order by it can be seen
  **[default]**.

## 4. Approaches considered

- **Repair: one press that switches the mode and counts the check.** Fewer clicks; the owner keeps
  the check separate.
- **Repair: print in repair only for admins (`prints.override`), as other overrides.** Protects
  nothing, since an operator may switch the mode; it would push operators to leave repair for a test
  cube, where the scheduler may hand the printer real work.
- **Sorting: four orders with size.** Size mostly follows print time, and a fourth button crowds the
  row on a narrow screen.

## 5. Left to the builder

- The exact wording of messages, through the catalog, with Ukrainian.
- Tests: the refusal filter and the start's checks in `core`, the route's permission and record in
  `api`, the dialog and the picker in `web`, the sort as a pure function.
