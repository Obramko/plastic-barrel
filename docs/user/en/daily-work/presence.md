---
title: Tell the farm when you are there
description: Your week, breaks, free hours and days off under Your account, quick changes from the Next visit card, the question about when you leave, and the Calendar.
---

# Tell the farm when you are there

The manager plans visits around the people who can come. It reminds you only while you are on shift,
and with the scheduler on it plans prints to end while someone is there. At the end of this page your
week is in the manager, and you know how to change a single day or the next hour.

Changing your own presence needs the `printers.operate` permission; operators and admins have it.
Changing someone else's week needs `presence.manage`, which only admins have by default.

## Your week

1. Open **Account** and the **Schedule** tab.
2. Under **My week**, add the hours you are at the farm on each day: press **+** beside a day and set
   the times. The copy button beside Monday copies Monday to every day.
3. Press **Save**.

![Your account, Schedule tab: My week with Monday to Thursday 08:00 to 18:00](../../screenshots/en/my-schedule.png)

A stretch can end after midnight: a time at or before its start ends the next day. The clock button on
a stretch adds **maybe until**, a later time you might stay until; the manager may ask you about it
(see [Until when are you staying today?](#until-when-are-you-staying-today)).

**Rows** and **Tracks** show the same week in two ways; pick the one you read more easily. The times
are in the location's time zone, which the blue note at the top names.

### Breaks

Under **Breaks**, press **Add a break** for a pause that repeats every week, such as lunch from 12:40
to 13:40 on weekdays. A break counts as away: no reminders during it, and the scheduler plans prints to
end before or after it.

### Free hours

Under **Free hours**, press **Add free hours** for the hours of the week in which you have time for
plates that take attention, such as many small parts to pick off and sort: for example 10:00 to 16:00
on weekdays. In those hours the scheduler lets such plates go first. Outside them it starts one only
when nothing else fits.

Free hours do not change when you are at the farm. **Busy** on the **Next visit** card ends them for
that day, and **I have time until…** adds to them.

### Days that differ

Under **Exceptions**, press **Add exception** for one day: **I am not here** for a day off, or **Extra
hours** for hours on top of your week.

If an admin changed your week, the tab says who did it and when.

## Change the next few hours

The **Presence** button on the **Next visit** card of the **Farm** page changes your presence right now.
On a computer the same choices sit beside **I'm going**.

| Choice | What it tells the farm |
|---|---|
| **Leaving now** | you leave now; the rest of today counts as away |
| **Break until…** | you are away until that time; no reminders until then |
| **Staying until…** | you stay later than your week says |
| **I have time until…** | until then you have time for plates that take attention, such as many small parts to pick off and sort; your [free hours](#free-hours) say the same for every week |
| **Busy** | you have no time for such plates, for the rest of today's free hours too |
| **Not coming tomorrow** | you are away all of tomorrow |
| **Dropping by…** | you come for a short while at that time; a visit is planned for it |
| **My schedule…** | opens the Schedule tab |

A time already past today means tomorrow. Above the choices the card shows where you stand, such as
**You are here until 12:40**. When an admin said something for you, the card says that too.

There is no "I am here" choice. You are at the farm when your week, an exception, **Staying until…** or
**Dropping by…** says so.

The Telegram bot takes the same changes as commands, such as `/leaving 18:00` or `/break 14:00`. See
[Work from the Telegram bot](chat-bot.md).

## Until when are you staying today?

If today's hours have a **maybe until**, and the scheduler wants to know whether a print can end after
your usual time, the card asks **Until when are you staying today?** It names the printers that wait
for your answer, and offers a few times, each with the printers you would clear by then.

Press a time, or **Other time…** to type one. **Don't know yet** asks again later; **Don't ask today**
stops the questions until tomorrow. The bot asks the same question in your private chat. The question
only comes while the scheduler runs, in shadow mode or on.

## The Calendar

Open **More**, then **Calendar**, to see who is at the farm and which visits are planned.

![The Calendar on a phone: October with a dot for each person on each day, and Monday 26 October below it with socks from 08:00 to 18:00](../../screenshots/en/calendar-month.png)

- **Month** shows a dot for each person on each day; tap a day to see its list under the grid.
- **Week** shows the hours of each person, and the planned visits as lines.
- **People** lists everyone and their week.

A day's list shows the hours of each person, who is off, and the **Planned visits** with their times
and printers. On your own row, **Change** sets that day only: **Day off on this day**, **Other hours on
this day…**, or **As scheduled** to undo it. The week stays as it is. Days in the past cannot be changed.

## Next

[Clear a plate](clear-plates.md).
