# Reject Reasons Implementation Plan

**Goal:** A print with rejects can carry a reason from a list the farm edits, and a page counts rejects by
reason, printer, plate and filament.

**Architecture:** A `reject_reasons` table and a column on `print_runs`. The reason travels with the clear
through `ClearSaid` and the `plateCleared` hook to the settle, or is set on the run alone. Statistics are a
pure function in core over one row per run.

**Spec:** `docs/superpowers/specs/2026-12-22-reject-reasons-design.md`

## Global constraints

- Defaults, in order: `off_bed`, `stringing`, `layer_shift`, `wrong_colour`, `other`.
- At most 20 reasons; a name is 1 to 40 characters, trimmed.
- A reason is never required. The clear never waits for it.

## Review focus

- A reason given with a clear that another person won: nothing is written to the other run.
- Rejects set back to none: the reason goes; a run in `needs_details` keeps it.
- A reason removed while a dialog shows it: 400, the dialog says so and keeps the counts.
- A run that has a removed reason: changing its counts keeps the reason.
- A run of two filaments counts once in the totals and once for each filament.

### Task 1: core

`packages/core/src/printing/reject-reasons.ts`: `REJECT_REASON_KEYS`, `RejectReason`,
`rejectStats(runs: RejectRun[]): RejectStats`. Tests: totals, grouping, order, two filaments, reason null
last, groups without rejects left out. `ClearSaid` and the `plateCleared` payload get `rejectReasonId?`;
`PrintRun` gets `rejectReasonId: string | null`.

### Task 2: db

Migration `0163-reject-reasons` (number checked at PR time), `RejectReasonRepository`
(`list`, `replace`), `PrintRunRepository.setRejectReason`, `settle`/`settleFrom` records with
`rejectReasonId`, `list({ rejected })`, `rejectRuns(since)`. Tests against PostgreSQL.

### Task 3: api

Routes of spec 5, the settle, `docs/schema.md`, `docs/api/permissions.md`, the generated client. Tests: clear
with a reason, without `prints.reject`, unknown reason; set alone; clear by setting no rejects; list edit;
statistics.

### Task 4: web

`rejectReasons.tsx` (query, label, `RejectReasonPicker`), the ask after "All rejected", both dialogs, the
run rows, `features/rejects/RejectsPage.tsx` with `EditReasonsDialog.tsx`, the route and the menu item.
Tests for each dialog and the page.

### Task 5: docs

`clear-plates.md`, a new `rejects.md`, EN and UK, shots; the main spec's backlog line; this plan to `done/`.
