# Print history on the time bars

Date: 2026-12-05. Status: designed with the owner on 2026-12-06, one question at a time; approved by the owner on
2026-12-06, with the design session's own calls. No plan and no code yet.

## Why

The time bars on the **Print schedule** page show one location's printers from today 00:00 to the end of the
forecast. A plate printed earlier today is grey whatever happened to it. Since P6d (#23) a pause shows as a lilac
stretch inside its plate, with its cause on hover. Nothing else from the past is on the bars.

The owner's idea (1 December), after P6d: the bars as a visual print history, with pauses and their causes, failures,
restarts and spool changes. The point is to **see patterns over a week**: which printer fails more often than the
others, which one pauses for filament, where plates wait for a person. That matters more than "what happened
last night".

Example with cats: on Sunday the owner switches the bars to **Week** and presses ← once. The bars show the last seven
days of Whiskers, Mittens, Tom and Luna. Tom has three red plates, each followed by an orange hatched stretch,
waiting for a check. Luna has a grey hatched day and a half when it was off the network. Every night plate of
Whiskers is followed by a dotted line until 08:30, when someone cleared it. A click on one of Tom's red plates
says why it failed, who checked the printer and how many parts were good.

`docs/history/` has nothing on a print history view. One earlier decision is reversed: on 24 November the owner
decided that the strip starts at today 00:00 and that yesterday's prints are in the printer's log
(`docs/design/time-bars/README.md`, section 6). The strip now goes into the past.

## Goals

- The strip of the time bars goes back in time as far as the farm has data, with no limit.
- A printed plate shows how its print ended: finished, cancelled or failed.
- The bars show, in the past, the events of a print and of the printer between prints: pauses with their cause,
  spool changes, rejects at clearing, stretches when the printer could not print, Klipper restarts.
- The past shows the same idle that the forecast shows: how long a plate waited to be cleared, and when someone
  was at the farm.
- A click on a past plate (a tap on a phone) tells everything about that print in a few short lines.

## Non-goals

- A strip on the printer page. The owner agreed to leave it for later (see "Later").
- Numbers and rankings per printer: failure rate, hours printed. That is P20 (printer statistics).
- A person's control actions on the bars: moves, babysteps, fans, macros. They stay in the printer's log.
- Changing the forecast, the player or dragging. The past is read only: a past plate cannot be dragged and has no
  **Raise priority** or **Lower priority**.

## Anti-goals

- A failed print that looks like a finished one, as on today's bars. It hides the pattern the owner looks for.
- A week that takes seconds to load or stalls the server. The bars of a busy location over a week must stay as
  quick as today's bars (see the load test, `docs/research/2026-11-30-load-test-60-printers.md`).
- A mark the owner cannot explain from the legend or a hover.

## How far back

**[owner]** No limit. The strip starts where the location's oldest run is and ends where the forecast ends.
Print runs and the printer log are kept for good, so the data is there.

- The past loads in pieces as the strip scrolls to it. The web asks for the range on screen plus
  a margin. A piece in the past never changes once its runs have settled, so it can be cached.
- **←** is no longer disabled at today 00:00. It is disabled only before the oldest run of the location.
- **Today** stays as it is: it puts now a quarter of the way across.
- **Day**, **Week** and **Month** keep their widths. In **Week**, ← steps a week back, as it already does.
- The range line above the bars shows the dates of the visible stretch, as today.

## What a past plate shows

### How the print ended

**[owner]** The whole plate takes the colour of its end:

| End | Look | Word in the legend (en / uk) |
|---|---|---|
| Finished (`complete`) | grey (`rule`), as today | printed / надруковано |
| Cancelled by a person or by the printer (`cancelled`) | filled `muted` | cancelled / скасовано |
| Failed (`error`) | filled `err` | failed / помилка |

At **Week** an hour is about 7 px, so a plate that failed after an hour and a half is about 11 px wide. A coloured
plate shows at that width, a coloured edge does not. That is why the owner chose the fill over a stripe at the end.
The style guide allows a fill on a mark too small for a word. The word and the reason are in the hover and the
plate's popover.

Cancelled is `muted`, not orange. Orange is already the colour of the Day queue (the stripe on the left of a
plate) and of "waiting for a check".

A plate that prints now and a forecast plate look as today.

### Events inside a print

**[owner]** All of these, drawn in every variant the owner saw:

- **Pause.** As today since P6d: a lilac stretch (`pause` at 40 %), with its cause when the printer gave one:
  filament ran out, filament stuck, planned filament change.
- **Spool change.** A thin vertical line in `text` across the plate with a dot on top, at the moment a slot's
  spool changed (`print_run_spool_changes`).
- **Rejects at clearing.** A small `err` dot at the top right of the plate when the person who cleared it said some
  parts failed (`print_runs.rejects`). The popover says how many of how many were good.

### Between prints

- **Waited for clearing.** **[owner]** The dotted line after a plate, as the forecast draws it, now also in the
  past: from the end of the print to the moment the plate was cleared (`farm_actions`, kind `plate_cleared`).
- **Someone was at the farm.** **[owner]** The lighter background of presence, as in the forecast, now also in the
  past.
- **The printer could not print.** **[owner]** A hatched strip in the middle of the band:
  - `check` hatched: it waited for a check, from the moment the check latched to the moment a person confirmed it;
  - `off` hatched: it was off the network.
- **Klipper restart.** **[owner]** A small `Restart` icon in `muted` at the bottom of the band, at the moment of
  the restart.

A print block stays as today: hatched in `rule`, full height.

### The legend

The legend lists only what is on the visible stretch, as it already does for bed measurements, which it shows only
when the forecast holds one. A week with no
failure shows no "failed" swatch. With everything on screen it holds about fifteen entries and wraps.

## The popover of a past plate

**[owner]** A click on a past plate opens a popover next to it; on a phone a tap opens the same as a sheet from the
bottom, as for a forecast plate today. It holds everything about the print, one short line per event, and a line
appears only when the event happened:

```
Laser mouse shell
Tom · queue Night · row Laser mice, 40 pcs
✕ Failed at 03:30: Move out of range
▶ printed 22:00 – 03:30, 5 h 30 min of 9 h 10 min
❚❚ paused 00:40 – 01:15: filament ran out
◉ 01:12 spool: Black PLA #14 instead of #9
⚠ waited for a check 03:30 – 12:00, checked by Barsik
⋯ cleared by Barsik at 11:50: 0 of 4 good
[ Open the print ]
```

- The end comes first, in its state colour and word, with the reason the printer or the farm gave. A cancelled
  print names who cancelled it when a person did (`print_cancelled` in the printer log).
- The print line gives the start, the end, and for an ended print how long it printed against how long it was
  sliced for.
- Pauses, spool changes and the check are listed in time order.
- The last line is the clear: who cleared it, when, and how many parts were good.
- **Open the print** opens the **History** tab of the printer page at this run.

Hovering a mark (a pause, a spool change, a restart, a hatched stretch) shows its own one line, as the pause
already does.

## Where

**[owner]** Only the **Print schedule** page, the bars of a location. The printer page keeps its **History** tab as
a list.

The bars show the printers that are at the location now. A printer that moved here shows its whole past. A
printer that left the location is not on its bars any more. An archived printer is not on the bars; its history
stays on its archived page.

While auto starts are off the bars show the past and today's prints, and no forecast, as today.

## Data and API

What exists:

| What | Where it is kept |
|---|---|
| End and reason of a run | `print_runs.outcome`, `print_runs.reason`, `reached_at` |
| Pauses with cause | `printer_log`, condition `paused`, `subject` the cause |
| Who paused, resumed or cancelled | `printer_log`, `print_paused`, `print_resumed`, `print_cancelled` |
| Spool changes | `print_run_spool_changes` |
| Rejects, yields | `print_runs.rejects`, `print_runs.yields` |
| When a plate was cleared and by whom | `farm_actions`, kind `plate_cleared` |
| When a check was confirmed and by whom | `farm_actions`, kind `check_confirmed` |
| Restarts from the manager | `printer_log`, `klipper_restart`, `firmware_restart`, `restart_after_print` |
| Presence | the presence calendar (`location_hours`, `person_schedules`, `schedule_exceptions`) |

What is missing:

- **When a check latched.** `printers.needs_check_reason` holds only the current state, and the `needs_check`
  notification may be pruned by the delivery log setting. A new printer log condition `needs_check` (subject the
  reason, raised when it latches, cleared when a person confirms) records the stretch for good.
- **When a printer was off the network.** Nothing durable records it. A new printer log condition `offline`
  (raised when the manager loses the printer, cleared when it is back) records it. A blink of a few seconds is not
  an entry: the builder takes the threshold from the settings the farm already has for a lost printer
  (`offlineNotifyMin`, or the link-loss limits `linkLossIdleS` and `linkLossPrintingMin`).
- **A Klipper restart nobody sent from the manager.** A restart from the printer's own screen is not logged. The
  builder checks whether the printer reports it cheaply (for example Klipper's start time through Moonraker) and
  then logs it as `klipper_restarted`; otherwise only restarts from the manager show.

Both new conditions start recording when the change ships. Weeks before that show no hatched stretches, and the
legend says nothing about them. No backfill.

Presence in the past is the calendar as it stands now. Announced changes ("I stay until 23:00") are pruned, so a
past day may differ from what really happened. That is good enough for "someone was here"; the clears already
show when someone acted.

The API, as the builder's call (see "Approaches"): a new read-only endpoint for the past of a location, by range,
next to the existing `GET /api/locations/{id}/time-bars`, which keeps the forecast and today. The web merges
them on one strip.

## Approaches

1. **One endpoint with a range.** The existing time bars endpoint takes `from` and returns the past too. Simple
   for the web, but every refresh of the forecast drags the past with it, and the forecast is the expensive part.
2. **A separate endpoint for the past (chosen).** `GET /api/locations/{id}/history?from&to` returns the runs, events
   and stretches of that range. A settled range never changes, so the web caches it per piece and the server
   reads it with plain queries. The forecast endpoint stays as it is.
3. **A history table kept up to date.** The farm writes every event into one table built for the bars. Fastest to
   read, but a second copy of facts that already exist, which can drift from them.

The owner talked about what to see and left the build to the design session, which chose approach 2.

## Mockups

Static HTML from the tokens, shown to the owner one question at a time on 2026-12-06, in Ukrainian, at 1440 px.
They are in `docs/design/print-history/`. They are mockups, not the app; where a mockup and this spec differ, the
spec wins.

- `failed-plate.uk.png`: a failed plate filled whole (A, chosen) against a coloured stripe at the end (B).
- `idle-in-the-past.uk.png`: the past with only prints and events (A) against the past with idle and presence too
  (B, chosen).
- `past-plate-popover.uk.png`: the popover with everything (A, chosen) against a short one with **More** (B).

The builder renders the screens at 1728, 1440, 390 and 375 and runs the style guide's Review, as for any UI.

## User documentation

`docs/user/en/daily-work/scheduler.md` and `docs/user/uk/daily-work/scheduler.md`, section "The time bars": the
strip goes back in time, the new marks and their legend words, the popover of a past plate. Retake
`print-schedule` with a week that has a failure, a cancelled print and a check.

## Left to the builder

- The piece size and caching of the past (per day, per week), and how far ahead of the screen it loads.
- How the popover lists several pauses or spool changes on a long print (cap at a few lines with "and 3 more").
- The exact words of the new messages in English and Ukrainian, from the catalog's terms.
- Whether a pause that spans midnight or a print that spans the start of a loaded piece needs care at the edges.
- Which of the existing settings sets the `offline` threshold.

## Later

- A strip of one printer above the list in the printer page's **History** tab. The owner agreed to leave it for
  later: a pattern shows when printers stand side by side.
- Filters on the bars: only failures, only one queue.

## Decided by the owner

1. History is for patterns over a week, more than for last night.
2. The strip goes back with no limit.
3. Six kinds of events: how a print ended, pauses with cause, spool changes, rejects at clearing, stretches when the
   printer could not print, Klipper restarts. A person's control actions stay off the bars.
4. A failed or cancelled plate is filled whole with its colour.
5. The past shows idle until the clear and presence, as the forecast does.
6. The popover of a past plate holds everything about the print.
7. Only the **Print schedule** page; the printer page later.

## Decided by the design session alone

1. Cancelled is `muted`, not orange, because orange is the Day queue's colour. The style guide gives `muted` to an
   idle printer; the bars draw no idle printer with it, so the two do not meet.
2. The look of the spool change line, the rejects dot, the two hatched stretches and the restart icon. The owner
   saw them in every mockup and raised nothing, but was not asked about them one by one.
3. The legend shows only what is on the visible stretch.
4. A past plate cannot be dragged and has no priority buttons.
5. The bars show the printers at the location now; a moved printer brings its whole past.
6. Two new printer log conditions, `needs_check` and `offline`, recorded from the release on, with no backfill.
7. Presence in the past is the calendar as it stands now.
8. A separate endpoint for the past (approach 2).
