# A warning before a spool runs out: design

Settled with the owner on 2026-12-30, one question at a time. It extends the visit message and the farewell of
the notifications design (`2026-11-13-notifications-design.md`, 5.1 and 5.8) and the runout estimate of the main
design ({4.5.14}). Decisions the owner made are marked **[owner]**, the rest **[default]**.

## Why

Three prints started at 08:20 on spools with 39, 53 and 82 g left, on a plate that takes about 125 g. They ran out
between 08:57 and 09:22 and stood until 10:15. The bot had sent the planned visit at 08:30, without a sound, and
said nothing about the spools. The app showed the estimate on the farm tile and the printer page.

Forty days of the same farm's records:

- 40 prints ran out. About ten of them ran out at night and stood for 4 to 17 hours.
- The estimate places a runout late more often than early: spools give a little less than Spoolman says. Half of
  the runouts came more than 21 minutes before the middle of the estimate.
- Moved by the usual miss of the latest runouts, half of the estimates are within 15 minutes and 23 of 28 within 30.

## What counts as a likely runout

- A running print has a likely runout when its spool, less the usual miss, ends before the plate does. **[owner]**
  Over those 40 days this gives 51 warnings, of which 38 came true, and leaves 2 runouts unannounced. Warning about
  every possible runout gives 64 and leaves 1.
- The usual miss is the median of the signed misses the runout period already takes its width from: the latest ten
  counted runouts of the filament, else of the material; none with fewer than three. **[default]**
- The likely time is always given as "around 08:55", to the nearest five minutes. Some estimates miss by an hour or
  more.
- The app keeps showing the period {4.5.14} describes.
- A spool used up on purpose is warned about like any other. There is no button and no switch for one print. **[owner]**

## While someone is there

The setting `spoolRunoutNotice` has a farm, a location and a person level, the person's first. **[owner]**

`visit`, the default **[owner]**: the runout is a reason for a visit, as a finished plate is. The planned message
takes it with the same tolerance and names the spool to bring:

```
Visit around 08:55: Mittens, Socks (2 printers)
Change the spool: Mittens, Socks
Take: Whisker Works PLA Matte Black, 2 spools
```

`line`: the planned message stays with the plates and names the spools that end before that visit:

```
Visit at 10:19: Mittens, Socks, Tiger (3 printers)
The spool runs out before that: Mittens around 08:55, Socks around 09:00
Take: Whisker Works PLA Matte Black, 2 spools
```

- With no plate visit the person will be there for, `line` shows the runout as `visit` does: the line has no message
  to stand in. **[default]**
- A group chat follows the location's value, else the farm's. **[default]**
- Nothing here makes a sound. The phone rings when the print has stopped, as it does today. **[owner]** A runout
  ahead never raises "Time to go", and the call, "I'm going" and the 15-minute repeat do not change.
- The message comes `visitNoticeDelayMin` after the last work, as the planned visit does. A runout due sooner than
  that is told as soon as it is known. **[default]** A delay of 0 turns this message off with the planned visit.
- Once the likely time has passed and the print still runs, the message says "Mittens: the spool runs out any moment"
  in place of the time. **[default]**
- The warning goes when the spool is replaced, the print ends or a new estimate says the spool lasts.

## While nobody is there

A runout belongs here when nobody is on site at its likely time. The setting `spoolRunoutAway` has the same three
levels. **[owner]**

`farewell`, the default **[owner]**: the farewell names it without a sound, in place of the printer's end:

```
That's all for today, thank you. While nobody is here:
Luna: the spool runs out around 00:40, then it waits until 08:00
Next: Ann at 08:00
```

`at_once`: the people on site who chose it are told with a sound as soon as the farm knows:

```
Luna: change the spool now. It runs out around 00:40, and the printer waits until 08:00.
```

- `at_once` rings only when the printer would stand longer than `runoutIdleMaxMin`, the limit behind "Change the spool
  now" in the app, and once per print. The farewell still lists the printer until the spool is changed. **[default]**
- It is a notification of the shelf "Now", so quiet hours, push and the app's centre treat it like the others. It closes
  when the spool is replaced, the print pauses or the print ends. **[default]**
- The farewell waits while a likely runout falls inside the person's shift: the farm still needs them. One whose time
  has passed does not hold it back. **[default]**
- The notification waits while nobody is on site. A group chat gets it when its location, else the farm, chose
  `at_once`; it gets no farewell. **[default]**

## Not changed

- The visit plan that the call, the app's next visit and the scheduler read. A silent warning does not promise that
  someone comes, and the plan is one per location while this setting is one per person. **[default]**
- The start dialog, the farm tile and the advice on the printer page.
- What a queue may start. "Spool lasts until people come" ({4.3.20}) keeps doing that.

## Approaches considered

1. Work the runout into each chat's planned message (chosen). It reuses the visit message and its tolerance, and leaves
   the call alone.
2. Put runouts into the location's visit plan. The app and the scheduler would see them too, but a runout ahead would then
   ring, which the owner declined, and people could not differ.
3. Send a message per spool. Three spools would mean three more messages in a morning that already had seven.
