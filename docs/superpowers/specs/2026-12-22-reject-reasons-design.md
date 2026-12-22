# Reasons for rejects, and reject statistics

Date: 2026-12-22. Backlog item 12.4bp of the main spec. The coordinator asked for it without a design
interview; section 8 lists what was decided alone.

## 1. Why

The farm knows how many parts of a print were rejected and not why. Three plates that came off the bed on
one printer and three with the wrong colour look the same. Rejects are rare: on a farm of ten printers
about 11 prints of 870 in a month had any, and in nearly all of them every part was rejected. So the
question must cost one tap, never stand between a person and the clear, and the statistics must read
well with ten prints in them.

## 2. The reason

A print with rejects has at most one reason, from a list the farm keeps. No reason is always fine. The
reason belongs to the print, not to each part: parts of one plate fail together, and a reason per part
would turn one tap into several.

The list starts with: came off the bed, stringing, layer shift, wrong colour, other. These five are
translated; a name the farm types shows as typed in every language. Someone with `settings.manage`
renames, adds, reorders and removes reasons. A removed reason is no longer offered and stays on the prints
that have it, and in the statistics. An empty list turns the question off.

## 3. Where a person gives it

- **All rejected** in the menu beside **Cleared** clears the plate at once, as today. Then a dialog asks
  "Why were they rejected?" with one button per reason. A tap saves it and closes the dialog; closing it
  gives no reason. The plate is cleared either way.
- **Some rejected…** and the change of a print's rejects show the reasons under the counts. A tap picks
  one, a second tap takes it back; the dialog's own button saves it with the counts. "Enter later" keeps a
  reason picked already.
- The printer's history, an order's and a plate's prints show the reason beside the rejects. Rejects marked
  on the printer's own screen or in a chat get their reason through the **Rejects** button there.

**Repair, all rejected…** keeps its own reasons, which are about the printer. The recount of a pile covers
several prints and asks nothing. Chats ask nothing in this version.

## 4. Data

- `reject_reasons`: `id`, `key` (one of the five, null for the farm's own), `name` (null shows the
  translated name of `key`), `position`, `archived_at`.
- `print_runs.reject_reason_id`, null for none. Saving a print's rejects as none clears it; a print that
  waits for its numbers (`needs_details`) keeps it.

## 5. API

- `GET /api/reject-reasons` (signed in, kiosks too): every reason in order, removed ones with
  `archived: true`.
- `PUT /api/reject-reasons` (`settings.manage`): the whole list in order, items with an `id` kept or
  renamed, items without one added, reasons left out removed.
- `POST /api/printers/plate-cleared` takes `rejectReasonId` with the outcomes `all_rejected`,
  `some_rejected` and `rejects`; it needs `prints.reject`.
- `PUT /api/print-runs/{id}/rejects` takes `reasonId`: null for none, left out keeps the one there.
- `PUT /api/print-runs/{id}/reject-reason` (`prints.reject`, kiosks too) sets the reason alone; 409
  `run_has_no_rejects` for a print with no rejects.
- `GET /api/reject-stats?days=30` (`rejects.view`): totals, and groups by reason, printer, plate and
  filament.
- `GET /api/print-runs?rejected=true` (`rejects.view`): the newest prints with rejects.

An unknown or removed reason is 400 `reject_reason_not_found`; a print may keep a removed one.

## 6. The Rejects page

**Production → Rejects**, for `rejects.view`. A period of 7, 30 or 90 days, as on Printer condition, and
one line: "11 of 868 prints had rejects: 46 of 3,120 parts, 1.5 %". Then:

1. **Why**: each reason with its prints and parts, "No reason given" last.
2. **Printers**, **Plates**, **Filaments**: only those with rejects, the most rejected parts first, each
   with "6 of 72 parts", the share, and its reasons with their number of prints.
3. **Latest prints with rejects**: the same rows as an order's prints, with the **Rejects** button.

Counted are prints that ended complete and were cleared, as on Printer condition. A print with several
filaments counts for each of them. A print whose filament the farm does not know is left out of
**Filaments** only. Archived printers are left out of **Printers** only.

**Edit reasons** on the page (`settings.manage`) opens the list in a dialog.

## 7. Not in this version

A note beside "other", photos, a reason per part, questions in chats, warnings by reason.

## 8. Decided alone

One reason per print; the question after "All rejected" and not before; one page instead of columns on
Printer condition, since plates and filaments are not printers; `settings.manage` edits the list;
nothing in the chat bots.
