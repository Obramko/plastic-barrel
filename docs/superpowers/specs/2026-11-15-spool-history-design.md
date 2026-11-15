# Spool History: the Past, Filament by Hand and a Screen

Backlog F161, decided with the owner on 15 November 2026. It extends the spool history of the main
design (`2026-10-25-farm-manager-design.md` 4.5.13), which has recorded since 12 November which
Spoolman spool sat on which printer and tool, from when to when.

## What was missing

The record kept since 12 November answers "which spool was on Whiskers at 03:00 last night". It could
not answer three things:

1. Anything before the record started. A filament density per printer (backlog 12.3) needs used-up
   spools, and a spool takes weeks to use up; replaying the scheduler over past starts needs what was
   loaded then.
2. A filament a person entered by hand for a printer without Spoolman. Such a printer had no history.
3. Where to look. There was only `GET /api/spool-history`.

## The past, from the printer's own job history

Moonraker keeps a history of every job it ran. Its Spoolman component adds to each job the ids of the
spools set during it (the auxiliary field `spool_ids` of provider `spoolman`). The farm already reads
that history once per printer into `printer_job_history`, for mileage; each job keeps its spool ids
there too.

From those jobs the farm builds stretches of the past, once per printer:

- Only jobs that began before the printer's first stretch recorded live count. Later ones the live
  record already covers.
- Jobs are taken in the order they began. A run of jobs that each name the same one spool is one
  stretch: from the start of the first job to the end of the last one. A job that ended unseen counts
  to its start plus the time it printed.
- A job that names no spool, or more than one (a spool changed during the job, or a print with
  several tools), breaks the run and makes no stretch.
- The stretch has no tool: the job history does not say which tool held the spool. It ends before the
  next job of the printer begins and before the first live stretch.
- Both ends carry the cause `history`, which says the true moments lie outside: the spool went on at
  some time before the first job and came off at some time after the last.
- The filament is the spool's filament in the farm's Spoolman, archived spools included; null when
  Spoolman does not know the spool.
- Nothing is built while the printer uses another Spoolman than the farm's, as for the live record. A
  printer that already has stretches from its history is not built again.

Example: Whiskers printed with spool 41 on 2, 3 and 5 November, then spool 52 on 6 November. Live
recording began on 12 November with spool 52. The history gives two stretches: spool 41 from the start
of the job on 2 November to the end of the job on 5 November, and spool 52 from 6 November to the end
of its last job before 12 November.

## Filament entered by hand

A filament a person enters by hand for a printer (I18) is a stretch of its own: no spool, the material
and colour as entered. A new stretch starts when the material or the colour changes; a change of weight
alone is the same spool. While the filament entered by hand stands, it is what the printer's active
spool holds, and a Spoolman spool the printer reports is not recorded. Forgetting it ends the stretch,
and the Spoolman spool the printer reports, if any, starts the next. Both ends carry the cause
`picked`.

A printer with tool macros records its tools only; a filament entered by hand for it is not recorded.

## The screen

The printer's History tab shows a Spools section below the runs: the newest stretch first, 20 at a
time with "Show more". Each row shows the spool (its Spoolman id, or "entered by hand"), the filament
(colour swatch, name and material from the farm's Spoolman, or as entered), the tool when the printer
has tool macros, from and to ("now" while it is on), and what put it on and took it off. A stretch from
the printer's job history says so and gives its times as the first and the last job with it.

## Retention

The history is kept for good. A printer adds a few rows a week.

## Not in scope

- Which printers a filament's spools stood on, on the Filaments page.
- The filament density per printer itself (backlog 12.3) and the replay of the scheduler (F160).
