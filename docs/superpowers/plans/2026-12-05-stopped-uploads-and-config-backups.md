# Stopped uploads and incomplete config backups (P30)

Release plan item P30: backlog F100 (a stopped upload may leave part of a file on the printer) and F103/F108
(a slow file or a power cut leaves the configuration backup incomplete).

## What main already does

- F103 was fixed on 7 Nov (`931f3ae28`): a file that does not arrive from a printer that stays connected is
  skipped and logged, and the other files are stored.
- F108 was fixed the same day (`6fa761da3`): after a file that did not arrive, the backup lists the files once
  more before it stores anything, so a printer that lost power fails the run and nothing is stored.
- F100 on the manager's side: an upload goes out with a `checksum`, the answered size is checked, and a file
  at the wanted path counts as the version's copy only when a record matches its size and time
  (`sameEntry`). Moonraker streams an upload into `/tmp/moonraker.upload-<seconds>.mru` and moves it into
  the folder only from `post()`, after the whole body arrived, so a dropped connection should leave nothing
  in `gcodes`. The simulator behaves the same way. No test says so.

## What is left

1. A file that did not arrive, or a backup that failed while the printer stayed online, waits for the next
   interval: 24 hours by default. The backup stays incomplete all that time.
2. Nothing tests that a stopped upload leaves no file and that the next start sends the file whole.

## Tasks

1. Core, test first: a backup that left a file unread, or failed, while the printer stays online is tried
   once more an hour later (or at the interval, if that is sooner). The retry happens once; after it the
   interval applies again, so a file that never arrives writes one log entry per interval plus one, not one
   per hour. Update spec 4.15.4.
2. Adapter test: an upload stopped by its signal halfway leaves no file on the simulator, and the simulator
   recorded no upload.
3. API test: after a stopped `ensure`, the next `ensure` sends the file whole and records it once.
4. PR body: a short checklist for the owner to confirm F100 on a real printer.
