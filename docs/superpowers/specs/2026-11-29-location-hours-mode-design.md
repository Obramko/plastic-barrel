# Location working hours: two modes

Status: designed with the owner on 2026-11-29. Decisions the owner made are marked **[owner]**; the ones the
agent made are marked **[default]** and listed in the pull request.

## 1. The problem

A location's hours (scheduler design `2026-10-28-scheduler-design.md`, 4.1a, called "staffed hours" until
now) mean that someone is always there. People's own schedules add to them and never narrow them. That
holds on weekdays at a farm where someone really sits until 20:00. It fails at the weekend: the Attic is
open on Saturday until 18:00 and Murka, the only one working that day, set her Saturday until 16:00. The
farm still counts someone there until 18:00, so the scheduler, the queue player's visit plan, the visit
forecast and the notifications call a visit at 17:00 that nobody will make.

## 2. Two modes, per weekday

{2.1} Each weekday of a location's hours has a mode **[owner]**:

- **Someone is always there** («Точно хтось є»): as today. The location's hours count whatever people set,
  and people's schedules add to them.
- **Someone may be there** («Хтось може бути»): the location's hours are an assumption. Nobody has set
  their hours for that day, but we hope someone comes, so we plan on the location's hours. As soon as
  anyone has hours on that day, only people count for the whole day **[owner]**: Murka 12:00 to 16:00
  means nobody 10:00 to 12:00 and nobody after 16:00; Murka until 19:00 means until 19:00.

{2.2} "Anyone has hours on that day" covers every source of presence alike **[owner]**: a weekly schedule,
a date exception, and a change told to the bot ("I'll drop by 13:00 to 14:00", "I'll stay until 20:00").
The behaviour stays the same whichever way the person said it.

{2.3} When everyone who had hours on that day says they are not coming, the day falls back to the
location's hours **[owner]**: the location's hours stand for the people without a schedule.

{2.4} A person's stretch belongs to the local date it starts on, in the location's zone **[default]**.
Murka's night from Friday 22:00 to Saturday 02:00 is Friday's and leaves Saturday's location hours alone.
A location stretch belongs to the date it starts on as well.

{2.5} A location's date exception (extra hours, closed) follows the mode of its weekday **[default]**. A
location's weekly break cuts only the location's hours, as today **[default]**.

{2.6} Every existing location keeps "Someone is always there" on every day **[owner]**, so nothing changes
until someone switches a day.

## 3. Where it is computed

{3.1} Presence is built in one place, `presenceWithBreaks` in `packages/core/src/presence/presence.ts`.
Everything reads it: the scheduler input, the queue player and its forecast, the visit forecast, the
shift-end questions, greetings, farewells and visit messages. The rule goes there and nowhere else. After
the people's stretches, the changes and the breaks are applied, a location stretch on a "may be" day is
dropped when any operating person's stretch starts on the same local date (2.4). Its breaks go with it.

{3.2} The presence calendar shows the location's hours only where they count (it already reads them from
presence), so a replaced Saturday shows Murka and not 10:00 to 18:00 **[default]**.

## 4. Data and API

{4.1} `location_hours.assumed_days`: a JSON array of ISO weekdays (1 is Monday) whose hours are "Someone
may be there"; empty by default. `GET /api/locations/{id}/hours` returns it as `assumedDays`, and the `PUT`
takes it; a `PUT` without it keeps the stored days, as with `breaks`.

## 5. The screen

{5.1} The dialog and the button are renamed from "Staffed hours" to "Working hours" («Робочі години»)
**[owner]**: the old name promises people, which a "may be" day does not.

{5.2} Under each day that has hours, a segmented control "Someone is always there | Someone may be there"
with an information button that explains both **[owner]** (variant A of the mockup: the mode next to the
hours it qualifies). A day without hours shows no control **[default]**.

## 6. Not in scope

- A mode per person or per date.
- Changing what a person without a schedule inherits: still nothing (4.1a).
