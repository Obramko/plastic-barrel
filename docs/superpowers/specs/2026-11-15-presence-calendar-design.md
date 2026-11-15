# Presence calendar: design

Status: designed with the owner on 2026-11-15 (backlog F17), from mockups of the real app on a stand with
a simulated farm. Not built. It replaces the schedules page of the scheduler design
(`2026-10-28-scheduler-design.md`, 4.1 to 4.2, "the scheduler design" below) with one page that shows who
is at the farm and when, and lets people change it there.

Decisions the owner made are marked **[owner]**. Values he did not rule on are marked **[default]**; the
pull request that adds this spec lists them too.

## 1. The problem

{1.1} Presence drives the scheduler and the visit notifications, but there is no view of it at a glance.
The schedules page shows one location's week as thin lines, one per person, and the owner reads
everyone's hours one person at a time.

{1.2} The schedules page lists only people who already have something at the location: a weekly
schedule, a date exception or a change said in the last eight weeks. Someone who never set anything does
not appear, and the page offers "Change" only on rows that exist, so nobody can give them a first week.
The work on managing other people's presence (the `operators` list of `GET /api/schedules/week`) adds a
way to pick them; the calendar keeps it (7.3).

{1.3} The example used below: the location "Cat tower" is staffed Monday to Friday 09:00 to 18:00. Murka
works there Monday to Friday 09:00 to 18:00 with lunch 13:00 to 14:00; Barsik Monday, Wednesday and
Friday 14:00 to 20:00, maybe until 22:00 (shift-end spec 2); Pushok at the weekend 10:00 to 16:00.
Ryzhyk works in the "Attic" on Tuesday and Thursday 10:00 to 19:00 and in the Cat tower on Saturday
12:00 to 15:00. On Friday 20 November the tower is closed and Murka has a day off.

## 2. The page

{2.1} One page, "Calendar" («Календар»), at `/calendar`. It replaces the schedules page: the link
"Scheduler → Schedules" goes, and `/schedules` redirects to `/calendar?view=people`. **[owner]**

{2.2} The link sits in the sidebar's top group, under Notifications, with the `Calendar` icon. On a
phone it is under More; the bottom bar keeps its four items (style guide, Layout). **[default]**

{2.3} The page needs `presence.view`, like the schedules page. A kiosk does not show it. **[default]**

{2.4} At the top: a `SegmentedControl` "View" with Month, Week and People **[owner]**, a
`SegmentedControl` "Location" (2.6), and on the right the period with previous and next buttons and
"Today" («Сьогодні»; "This week" in the week view). The People view has no period controls.

{2.5} Month opens by default. **[owner]** The chosen view, location and period live in the URL
(`?view=week&location=…&from=2026-11-16`), so a link opens the same calendar. The last chosen view is
remembered per device in the browser, the way the farm's display style is. **[default]**

{2.6} Locations: with more than one, the control offers "All" first and opens on it; each day is then
split by location (5.3, 6.5). **[owner]** With one location there is no control.

{2.7} A legend under the controls names each person with their colour. A person has the same colour
on every view and every location, taken from `series-1` to `series-6` in the order of their usernames,
as the schedules page does now. **[default]** With more than six people colours repeat; the name is
always written next to the colour, so a repeat costs nothing but a glance.

## 3. What the calendar shows

{3.1} For every local date and location: the staffed hours or "closed" (a staffed `off` exception), and
for every person who works there, either their presence that day or the fact that they will not be
there although their week says they would.

{3.2} Presence is what the scheduler sees: weekly schedules, date exceptions and the changes said so
far, as `presenceWithBreaks` gives it. A day that is past shows what the farm planned with at the time,
not who actually came. **[default]**

{3.3} A person with weekly hours on that date but no presence is shown struck through, with the reason:
"day off" («вихідний») for an `off` exception, "not coming" («не прийде») for a said `not_coming`.
People without weekly hours on that date who are not coming are not listed.

{3.4} A flexible end (shift-end spec 2) shows as "14–20…22" in a month cell, "maybe until 22:00" in the
day's list, and a dashed box from 20:00 to 22:00 in the week view.

{3.5} Breaks show in the week view as a gap with a dashed line in the person's colour, and in the day's
list as "break 13:00–14:00". A month cell has no room for them. **[default]**

{3.6} Planned visits are shown (section 8). **[owner]**

## 4. Times and words

{4.1} Month cells use short hours: "9–18", "9:30–18". Lists and dialogs use "09:00–18:00". Times are in
the location's zone, else the farm's, as everywhere.

{4.2} Ukrainian strings use the catalog's «ви». A planned visit is «обхід» (style guide, Words), so the
month line reads «3 обходи з 15:20» with ICU plurals.

## 5. Month view

{5.1} A grid of the weeks that hold the month, Monday first, on hairlines (no surface). The days of the
months around it are dimmed. Today's number has a `brass-hi` ring. **[owner]** (frame 1A)

{5.2} A cell holds the date with the staffed hours (or "closed") at its top right, then one line per
person: colour, name, hours; the people sorted by when they arrive. At most five lines; more become
"+2 more" («ще 2»), which opens the day. **[default]**

{5.3} With "All" locations, a cell has a small heading per location that has anyone or staffed hours
that day, with its staffed hours beside it, and that location's people under it. **[owner]** (frame 2B)

{5.4} The whole cell is a button that opens the day (section 9). Its accessible name reads the date and
a summary: "Friday 20 November: Cat tower closed, Barsik 14:00–20:00, Murka day off".

{5.5} On a phone the grid keeps seven columns with the date and a dot per person in their colour, at
most four. The chosen day is tinted `brass-tint`; today keeps its ring. Under the grid the chosen day
shows as a list (section 9), today when the page opens. **[owner]** (frame 1A, 390)

## 6. Week view

{6.1} Seven columns, one per day, with hours down the side. The hours shown run from an hour before the
earliest start of the week to an hour after the latest end, at least 08:00 to 20:00. **[default]** The
staffed hours are a `field` band behind the column. **[owner]** (frame 1B)

{6.2} Each person present that day is a block from arrival to leaving, with a left edge in their colour,
their name and hours at the top. People present the same day share the column's width side by side.

{6.3} Breaks cut the block; the gap carries a dashed line in the person's colour. A flexible end is a
dashed box under the block with "…22?".

{6.4} The head of each column names the day and the date, and under it the people who will not be there
("Murka day off") and "closed" when the location is.

{6.5} With "All" locations a block's second line names the location, and a person at two locations on
one day has two blocks. **[default]**

{6.6} On a phone the week is a strip of seven day buttons and one day's column under it, with the hours
down the side. **[owner]** (frame 1B, 390)

{6.7} A block and a column head are buttons that open the day (section 9).

## 7. People view

{7.1} The list from the schedules page: per location, each person who works there with their week
summarised ("Mon–Fri 09:00–18:00 · break Mon–Fri 13:00–14:00") and "Change", which opens the week editor
of the schedules page as it is now. **[owner]** (frame 5)

{7.2} The location's staffed hours head each location's list with their own "Change" for people who
hold `presence.manage` or `locations.manage`. **[default]**

{7.3} "Give someone a week" («Дати тиждень людині») under the list, for `presence.manage`: it picks from
everyone who can operate printers, those with nothing at the location included, and opens the same
editor with an empty week. Saving it puts them on the list. **[owner]** (1.2)

{7.4} The "Nobody tomorrow…" button of the schedules page moves into this view's header row. **[default]**

## 8. Planned visits

{8.1} The visits the scheduler plans (`GET /api/visits/forecast`) show on the dates they fall on. They
exist only for the hours ahead in which printers will finish, so in practice today and tomorrow.
**[owner]** (frame 3B)

{8.2} Week view: a `brass-hi` line across the day's column at the visit's time, with a tag
"15:20 · 3" (the time and how many printers) and the `Pedestrian` icon. Brass here is the colour of the
next visit's "Time to go" (style guide, Colour).

{8.3} Month view: one line at the foot of the cell, "3 visits from 15:20" («3 обходи з 15:20»), in
`brass-hi` with the icon.

{8.4} The day's list: a part "Planned visits" («Заплановані обходи») with each visit's time, the people
present then and the number of printers.

{8.5} Visits need `printers.view`. A person without it sees the calendar without them.

## 9. The day

{9.1} On a computer a day opens in a dialog titled with the date ("20 November, Friday"). On a phone the
same content is the list under the month grid. **[owner]** (frame 4B)

{9.2} The content: per location (with "All"), the staffed hours or "The farm is closed", then each
person: colour, name, and a line with their hours, breaks and flexible end, or the reason they are
away. Then the planned visits (8.4).

{9.3} Changing from the calendar. **[owner]** (frame 4B) Each row has its control, and only for someone
allowed to make that change:

| Row | Control | Who may |
|---|---|---|
| A present person | "Change" menu (9.4) | the person themself with `printers.operate`; anyone else with `presence.manage` |
| A person with a day off | "As scheduled" («Як за розкладом»): removes the `off` exception | the same |
| A person who said they are not coming | none; the line names who said it and when | — |
| The staffed hours | "Change" menu with "Closed on this day" and "Other hours on this day…"; "Open" when closed | `presence.manage` or `locations.manage` |
| Under the list | "Add a person on this day…": picks from everyone who can operate printers and sets a `present` exception | `presence.manage` |

{9.4} The "Change" menu has three items **[owner]** (frame 6B):

- "Day off on this day" («Вихідний цього дня»): one press sets an `off` exception, no dialog;
- "Other hours on this day…" («Інші години цього дня…»): a small dialog with From, Until and Maybe
  until (`ClockTimeField`), which sets a `present` exception for that date in place of the week;
- "Change Barsik's week…" («Змінити тиждень Barsik…»): the People view's week editor for that person.

{9.5} Past dates show without controls. Today's controls are the same as any date's: saying what
happens right now for someone ("leaving now", "break until…") stays on the farm page and in the
work on managing other people's presence, under `presence.report`. **[default]**

{9.6} A change said for that date wins over a date exception, since the scheduler applies changes
after the week and its exceptions (scheduler design 4.2). When the person has a change said for that
date, the "Change" menu says so under its items ("Barsik said on 14 Nov: until 18:00. That stays in
force.") so that nobody wonders why an exception does nothing. **[default]**

{9.7} After a change the calendar and the visit forecast are fetched again, as the schedules page does
now.

## 10. Data

{10.1} One read gives a span of dates for every location the person may see:
`GET /api/presence/calendar?from=2026-10-26&to=2026-12-06` (local dates, at most 42 days, `presence.view`).
The page asks for the whole grid at once, instead of one `GET /api/schedules/week` per week and
location. **[default]**

{10.2} Per location it returns its zone, staffed hours and their exceptions, the people who work there
(as `GET /api/schedules/week` defines them) with their weekly schedule and breaks, and per local date:

- `staffed`: the stretches of the staffed hours, and `closed` when an `off` exception closes the day;
- per person: `stretches` with `from`, `to` and `latestEnd` (the flexible end, which `GET /api/presence`
  does not return today), `breaks`, and `away`: `day_off` or `not_coming` with who said it and when,
  only when their week has hours that day;
- `exceptionId` where an exception made the day what it is, so "As scheduled" can remove it.

{10.3} Presence is worked out once for the whole span with `presenceAndFreeAt`, as the week route does,
and cut into local dates on the server.

{10.4} Writes use the routes that exist: `POST` and `DELETE /api/schedules/exceptions`, `PUT
/api/schedules/users/{userId}/{locationId}`, `PUT /api/locations/{id}/hours`. No new write route.

{10.5} `GET /api/schedules/week` stays for the People view's editor and for anything else that reads
it.

## 11. Loading in parts

{11.1} The owner asked that the code load only when it is needed. **[owner]** Today the schedules page's
route chunk (about 4 KB gzipped) pulls the week editor, the breaks editor, the exceptions list and the
tracks (about 7.5 KB gzipped together) whether or not anyone opens them, and the account page pulls the
same four through "My schedule".

{11.2} So:

- the calendar route loads the month view only;
- the week and People views are `lazy` chunks, loaded when chosen;
- the day dialog's "Change" menu loads the exception dialog and the week editor when an item is
  pressed;
- the account page loads "My schedule" when its tab opens.

{11.3} `bundle-budget.json` gains a `calendar` page so `pnpm size:web` keeps the month view's first
load in check.

{11.4} The message catalog (about 99 KB gzipped for Ukrainian) is one file for the whole app and loads
on every page. Splitting it by page is separate work, not part of the calendar.

## 12. Style guide

{12.1} The guide's "Calendar" element (F117) is the date picker that replaces the browser's date field.
This page is something else; the guide gains a line under "Elements decided but not built" for it:
"Presence calendar: a month grid on hairlines, today ringed in `brass-hi`, a person's colour from the
series with the name always beside it; a week of hour columns with a block per person; planned visits in
`brass-hi`." **[owner]**

{12.2} The dates in the exception dialogs use the date picker element once it is built; until then the
browser's date field, as the other forms.

## 13. Mockups

The owner reviewed screenshots of a prototype in the real app, on a stand with its own database and a
cat farm of two locations and four people, at 1728, 1440, 390 and 375 in both languages. The frames are
kept outside the repository. The prototype took the visits from a fixture, since the stand had no
printers or queue.

| Frame | Question | Answer |
|---|---|---|
| 1 | Month grid or week of hour columns | Both, with a switch; Month by default |
| 2 | One location at a time or "All" | "All", split by location, by default |
| 3 | Planned visits on the calendar | Yes |
| 4 | Change from the calendar or only look | Change, by permission |
| 5 | The calendar beside the schedules page or in its place | In its place: Month / Week / People |
| 6 | Changing a person's day: a dialog of choices or a menu | A menu |

## 14. Not in this design

- Who actually came, from cleared plates and walks: a history, not a plan.
- Recurring exceptions ("every other Friday").
- Splitting the message catalog by page (11.4).
- Choosing a person's colour.
