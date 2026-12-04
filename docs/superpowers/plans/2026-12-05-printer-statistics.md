# Statistics per printer (P20, 12.4k): plan

> **For agentic workers:** one session, one branch, one pull request. Follow
> superpowers:test-driven-development for each task.

**Goal:** the Printer condition page answers how each printer spent its time in a period (printing, waiting
for a person, idle, unavailable), how long its bed measurement takes and how its bed deviation drifts.

**What is there already:** the Printer condition page (F75) counts prints, print hours, failures, rejects
and filament per printer from print runs and the printer's own job history (`PrinterStatsRepository`,
`GET /api/printer-stats`). The printer page's System tab draws the bed deviation over time. Missing from
12.4k: idle time, the bed measurement's duration and the drift as a number to compare printers by.

**Architecture:** no new service shape. A small table records when a printer could not print (offline,
Klipper in error, out of service); the time split comes from print runs, pause entries in `printer_log` and
those spans, cut to the period with PostgreSQL multiranges. The stats route returns the new numbers beside
the old ones, and the condition table shows them as columns.

## Definitions

For a printer and a period `[since, now)`, cut to start no earlier than the printer was added:

- **Printing**: from a run's creation (upload and heating included) to its end, without its pauses.
- **Waiting for a person**: a run's pauses (`printer_log` `paused` entries and the open pause on the
  printer), and the time from a run's end until its plate was cleared (`settled_at`), the next run's start
  or now, whichever comes first.
- **Unavailable**: spans of `printer_downtime` (offline, Klipper in error, out of service) outside the two
  above. Recorded from this change on; earlier time counts as idle.
- **Idle**: the rest of the period.
- **Bed measurement**: the median duration of the printer's last five controlled measurements that ended
  `done`; quick meshes are part of a print and are left out.
- **Bed drift**: the newest deviation in the period minus the oldest, of the same kind the table shows as
  the bed level (controlled when there is one, else quick); none with fewer than two.

## Tasks

1. Migration `printer_downtime` (`printer_id`, `kind`, `started_at`, `ended_at`), one open span per printer
   and kind, `describeTable`, `pnpm docs:schema`.
2. `PrinterDowntimeRepository`: open and close spans, and close what no longer holds at start.
3. `DowntimeRecorder` in the API: follows `printerUpdated`, opens and closes spans from the view's state and
   mode; `connecting` keeps what was there.
4. `PrinterStatsRepository.timeSplit(since, until)` and `bed(since)`, tested against real-looking rows.
5. `GET /api/printer-stats` returns the new numbers; `pnpm api:generate`.
6. The condition table and its side panel show them, in the shape the owner picks from the mockup.
7. `docs/user` page in English and Ukrainian, the `printer-condition` shot retaken.
