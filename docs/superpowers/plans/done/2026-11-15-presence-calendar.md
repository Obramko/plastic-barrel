# Presence Calendar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan
> task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One page, "Calendar", that shows who is at the farm and when across all locations, as a month
grid, a week of hour columns or a list of people's weeks, with the planned visits, and lets people change
a day from it. It replaces the schedules page.

**Architecture:** A new read, `GET /api/presence/calendar`, returns a span of local dates for every
location, worked out once with `presenceAndFreeAt` and cut into dates on the server, with the flexible
end and the reason someone is away. The web app gets `features/calendar/`: a page shell with the view,
location and period in the URL, and three views loaded lazily. The day opens in a dialog (computer) or
under the grid (phone); its "Change" menu writes through the exception and schedule routes that exist.
The People view and the week editor move from `PeopleSchedulesPage`, which goes.

**Spec:** `docs/superpowers/specs/2026-11-15-presence-calendar-design.md` ("the spec"), backlog F17.

**Start after** the work on managing other people's presence is on `main`: it adds `presence.report`,
the `operators` list of `GET /api/schedules/week` and the person picker this plan reuses. Rebase on it
and read what it changed in `PeopleSchedulesPage.tsx` before task 5.

**Where `main` stands (15 November 2026, `0a9cf9b7`):**

- `presenceAndFreeAt(deps, location, from, to)` (`packages/api/src/presence.ts`) gives stretches with
  `latestEnd` and breaks; `GET /api/presence` drops `latestEnd` from its schema.
- `GET /api/schedules/week` (`routes/schedule-week.ts`) reads one location's week: hours, people with
  weekly and breaks, exceptions, presence, breaks. `peopleAt` decides who works at a location.
- `PeopleSchedulesPage.tsx` holds the week's lines, the legend, the people list, `PersonDialog` (week
  editor with `WeeklyEditor` and `BreaksEditor`) and `NobodyDialog`. `WeekTracks.tsx` has `Lane`,
  `TrackDay`, `HourScale`; `WeeklyEditor.tsx` has `useWeekSummary`.
- The route `/schedules` is lazy in `app/router.tsx`; the link is in `navItems.tsx` under the Scheduler
  fold. The bottom bar (`Shell.tsx`) is `main` plus More and Account.
- `GET /api/visits/forecast` lists the planned visits per location (`printers.view`).

No migration.

## Tasks

### Task 1: api — the calendar read

- [ ] Failing tests in `packages/api/src/routes/presence-calendar.test.ts` against a test app: one
  location over two weeks gives every date; a weekly stretch, a `present` exception and a `coming`
  change show as stretches; a flexible end comes back as `latestEnd` and goes once a `stay_until`
  closes it; an `off` exception gives `away: day_off` with its `exceptionId`; a `not_coming` gives
  `away: not_coming` with who said it and when; a person without weekly hours that day is absent, not
  away; a staffed `off` gives `closed`; a stretch past midnight lands on both dates; a DST change day
  has the right hours; two locations each in their own zone; more than 42 days or `to` before `from` is
  400; without `presence.view` 403.
- [ ] `GET /api/presence/calendar` in `routes/presence-calendar.ts`, registered in `app.ts`, using
  `presenceAndFreeAt` once per location and `localDate`/`zoneOf` to cut by date. Schema per spec 10.2,
  every field described.
- [ ] `docs/api/permissions.md`: the route under `presence.view`.
- [ ] `pnpm api:generate`; `pnpm --filter @plastic-barrel/api typecheck`.

### Task 2: web — the page shell

- [ ] Failing tests in `packages/web/src/features/calendar/CalendarPage.test.tsx`: the view, location
  and period come from the URL and change it; Month is the default; "All" leads the location control
  and is chosen with two locations; one location has no control; the last view is remembered per
  device; without `presence.view` the page refuses as the schedules page does.
- [ ] Route `/calendar` (lazy) with search `view`, `location`, `from`; `/schedules` redirects to
  `/calendar?view=people`. Link in the top group of `navItems.tsx` under Notifications, `Calendar`
  icon, `presence.view`; left out of the bottom bar, listed on More. Remove the Scheduler fold's
  Schedules link.
- [ ] `useCalendar(span)` in `features/calendar/data.ts` over the new read, with colours per person by
  username across all locations (spec 2.7).
- [ ] Legend, toolbar (view, location, period, Today/This week).

### Task 3: web — Month view and the day

- [ ] Failing tests: a cell lists people by arrival with short hours and `…22` for a flexible end;
  away people struck through with the reason; "closed"; more than five people give "+N more"; with
  "All" the cell has location headings; the cell's accessible name summarises the day; the phone grid
  shows at most four dots and the chosen day's list.
- [ ] `MonthView.tsx`, `DayList.tsx` (the day's content, spec 9.2) and `DayDialog.tsx` (`Modal`).
- [ ] Today ringed in `brass-hi`; chosen day `brass-tint` on the phone.

### Task 4: web — Week view

- [ ] Failing tests: the hour range follows the week's earliest start and latest end (at least
  08:00–20:00); a block per person per day with breaks cut out; a dashed box for a flexible end; the
  column head lists who is away and "closed"; with "All" the block names its location; on a phone one
  day with a strip of seven day buttons.
- [ ] `WeekView.tsx`, loaded with `lazy`. Blocks and heads open the day.

### Task 5: web — People view

- [ ] Move the people list, `PersonDialog` and `NobodyDialog` out of `PeopleSchedulesPage.tsx` into
  `features/calendar/PeopleView.tsx` (lazy) with their tests (`Schedule.test.tsx` parts); delete the
  page.
- [ ] Failing test first for "Give someone a week": someone who can operate printers and has nothing at
  the location is offered, gets a week and then shows on the list (spec 1.2, 7.3).
- [ ] The staffed hours' row with its "Change" (spec 7.2).

### Task 6: web — changing a day

- [ ] Failing tests: the controls of spec 9.3 appear only for those allowed (own row with
  `printers.operate`; others and "Add a person" with `presence.manage`; staffed hours with
  `presence.manage` or `locations.manage`); "Day off on this day" posts an `off` exception at once;
  "Other hours on this day…" posts a `present` exception with from/to; "As scheduled" deletes the
  exception by its id; a row away by a said change has no control and names who said it; a person
  with a change said for the date sees the note of spec 9.6 in the menu; past dates have no controls;
  after a change the calendar and the forecast are fetched again.
- [ ] `ChangeDayMenu.tsx` (React Aria `MenuTrigger`), `OtherHoursDialog.tsx` (`ClockTimeField` ×3),
  "Add a person on this day…" with the operators picker; the dialogs and the week editor load lazily.

### Task 7: web — planned visits

- [ ] Failing tests: the forecast's visits show on their dates in the week (line and tag "15:20 · 3"),
  the month ("3 visits from 15:20", ICU plural) and the day's list; nothing without `printers.view`.
- [ ] Read `GET /api/visits/forecast` with the existing `VISIT_FORECAST_KEY`.

### Task 8: loading in parts

- [ ] `AccountView.tsx` loads `MySchedulePanel` lazily.
- [ ] `bundle-budget.json` gains `calendar` (`index.html`, the uk catalog, `Shell.tsx`, the calendar
  page module) at the size measured after tasks 2–7 plus a small margin; `pnpm size:web` passes. Check
  in the built `dist` that the week editor, `WeekView` and `PeopleView` are chunks of their own and not
  in the calendar's first load.

### Task 9: words, guide and review

- [ ] `pnpm i18n:extract`; Ukrainian for every message («ви», «обхід» for a planned visit, «вихідний»,
  «можливо до»); `pnpm i18n:check`.
- [ ] Style guide: the line of spec 12.1 under "Elements decided but not built" (move it to the built
  components once the page lands).
- [ ] Render on your own stand (two locations, four people, a flexible end, a break, a day off, a
  closed day, a said `not_coming`, a person at two locations, a 40-character name, seven people on one
  day) at 1728, 1440, 390 and 375 in both languages, and run the style guide's Review section.
- [ ] `pnpm typecheck` at the root; the touched packages' tests.
