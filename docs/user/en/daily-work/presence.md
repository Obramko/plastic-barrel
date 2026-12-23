---
title: Tell the farm when you are there
description: Your week, breaks and days off under Your account, quick changes from the Next visit card, the question about when you leave, and the Calendar.
---

# Tell the farm when you are there

The manager plans visits around the people who can come, and it reminds you only while you are on
shift. The scheduler uses the same hours: a queue such as **Day** prints only plates that end while
someone is here, and **Night** the ones that end after everyone has left (see
[Lay out the queues](queues.md#conditions)). At the end of this page your week is in the manager, and you know how to change a single day
or the next hour.

Changing your own presence needs the `printers.operate` permission; operators and admins have it.
Changing someone else's week needs `presence.manage`, which managers and admins have. Saying for a
colleague that they left, came or are on a break needs `presence.report`; operators, dispatchers, managers
and admins have it.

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
to 13:40 on weekdays. A break counts as away: no reminders during it.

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
| **Not coming tomorrow** | you are away all of tomorrow |
| **Dropping by…** | you come for a short while at that time; a visit is planned for it |
| **My schedule…** | opens the Schedule tab |

**Dropping by…** asks when you come and for how long: press **10 min** up to **1 h**, or **Until…** to type
when you leave, such as from 20:00 until 20:45. **By minutes** brings the lengths back. Nothing is chosen
at first, so the visit is planned for the time you really have.

A time already past today means tomorrow. Above the choices the card shows where you stand, such as
**You are here until 12:40**. When an admin said something for you, the card says that too.

There is no "I am here" choice. You are at the farm when your week, an exception, **Staying until…** or
**Dropping by…** says so.

The Telegram bot takes the same changes as commands, such as `/leaving 18:00` or `/break 14:00`. See
[Work from the chat bot](chat-bot.md).

## Until when are you staying today?

If today's hours have a **maybe until**, and a print ends between your usual end and that later time,
the card asks **Until when are you staying today?** It offers your usual end and a few later times: the
end of each visit that would clear those printers if you stay, with the printers you would clear by
then. While auto starts are on, those prints include the plates the queue player would start while you
stay.

Press a time, or **Other time…** to type one. Your answer changes your presence the way **Staying
until…** does, so the visits and their calls follow it. **Don't know yet** asks again later; **Don't ask
today** stops the questions until tomorrow. Nothing waits for your answer: you can leave it unanswered.
The bot asks the same question in your private chat.

The question comes no earlier than three hours before your usual end. **Ask until when a person stays,
before the shift end (minutes)** in **Farm settings → General** changes that for everyone, and the same
field in **Account → Notifications** for you alone: with 60 and a usual end of 18:00, the first question
comes at 17:00.

### Are you at the farm?

When you clear a plate or confirm a check while the farm does not expect you, the bot asks at once in
your private chat: **Are you at the farm? Until when?** The card in the app asks the same. Say Bob has
no hours today and clears Mittens at 19:40: he is offered the end of each visit before midnight that
would clear a printer, or, with no visit coming, 20:40, 21:40 and 22:00. A time changes his presence the
way **Staying until…** does, so the next visit calls him. **Leaving now** in the chat records that he leaves,
as **Leaving now** in the app does, and stops the question until tomorrow. **Don't ask today** on the
card in the app only stops the question. After **Don't know yet** or no answer, a later
clear asks again, at most three times a day and an hour apart.

The latest time offered is midnight, or the start of your next hours at the farm if that comes first.
A clear in the hour before your own hours begin asks nothing: that is the start of your day. A clear
from the printer's own screen names nobody, so nobody is asked.

## The location's working hours

An admin sets them in **Farm settings → Locations → Working hours**; that needs `locations.manage`.
Under each day, choose what its hours mean:

- **Someone is always there**: someone is at the location during these hours, even when nobody set
  their own. People's own hours add to them. A visit that only these hours cover names nobody and goes
  to the group chat.
- **Someone may be there**: the hours are what the farm expects on a day nobody set their own. It plans
  on them until anyone has hours on that day; from then on only people count, for the whole day.

![Working hours of a location: Monday to Friday 09:00 to 20:00 with Someone is always there, Saturday and Sunday with Someone may be there](../../screenshots/en/location-hours.png)

Say the Cat house is open on Saturday from 10:00 to 18:00, and Saturday is **Someone may be there**.
While nobody has Saturday hours, visits are planned until 18:00. Once Murka sets her Saturday from 12:00
to 16:00, the farm expects nobody before 12:00 or after 16:00; with 10:00 to 19:00 it counts until
19:00. **Dropping by…** and **Staying until…** count the same as a week or an exception. If Murka then
takes that Saturday off and nobody else has hours, the day goes back to 10:00 to 18:00.

Hours belong to the day they start on: a night from Friday 22:00 to Saturday 02:00 is Friday's and
leaves Saturday as it is. The Calendar shows the location's hours only where they count.

## The Calendar

Open **More**, then **Calendar**, to see who is at the farm and which visits are planned.

![The Calendar on a phone: October with a dot for each person on each day, and Monday 26 October below it with socks from 08:00 to 18:00](../../screenshots/en/calendar-month.png)

- **Month** shows a dot for each person on each day; tap a day to see its list under the grid.
- **Week** shows the hours of each person, and the planned visits as lines.
- **People** lists everyone and their week, and the farm's teams under them.

A day's list shows the hours of each person, who is off, and the **Planned visits** with their times
and printers. While auto starts are on, they include the visits that clear the plates the queue player
will start. On your own row, **Change** sets that day only: **Day off on this day**, **Other hours on
this day…**, or **As scheduled** to undo it. The week stays as it is. Days in the past cannot be changed.

### Teams

A team is a named set of people, such as Evening. A queue's conditions can name it in place of each person
(see [Who is on shift](queues.md#conditions)). It gives nobody permissions and says nothing about hours.

Open **People** in the Calendar and find **Teams** under the weeks. **New team** asks for a name and at least
one person. **Change** renames a team or changes its people; the dialog names the queues that name the team,
and they follow at once. Managers and admins can do this; it needs `teams.manage`.

![Teams under the people's weeks: Evening with socks and whiskers, named in one queue, and the button New team](../../screenshots/en/calendar-teams.png)

**Delete the team** in the same dialog puts its people in its place in every queue that named it, so those
queues work as before. A person whose account was removed stays in the team as "no account" and is never here.

## Next

[Clear a plate](clear-plates.md).
