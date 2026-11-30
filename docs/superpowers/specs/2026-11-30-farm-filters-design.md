# Filters on the farm page

Status: designed with the owner on 2026-11-30, backlog item 12.4bf of the farm manager design. Decisions the
owner made are marked **[owner]**. The ones the agent made are marked **[default]** and are listed in the pull
request. The mockups are in `docs/design/farm-filters/`. The code waits for the load test report (piece P7 of
the public release plan), because it may change the shape of the data the page loads. This spec covers only
what a person sees and how the filters travel between pages.

## 1. The problem

At 60 printers the farm page is a long scroll. Today it can be narrowed by one tag, nothing else. An operator
in the garage wants the garage only. Someone with a plate for a Tabby 300 wants the Tabby 300 printers that
are free. Someone at the end of the day wants what is broken. A walk-through or a printer page opened from such
a view should keep it.

## 2. What the filters are

{2.1} Four filters, all of which apply at once **[owner]**:

| Filter | Choice | Options |
|---|---|---|
| Place («Місце») | one | Each location, and under it each of its places (a rack, a table, the floor); "Unplaced" when a printer has no place. With one location, only the places |
| Model («Модель») | one | Each printer model on the farm, by its name; "No model" when a printer has no profile |
| State («Стан») | several **[owner]** | The eight groups of {2.2} |
| Tag («Тег») | one | Each tag on the farm, as today |

{2.2} The state groups, in this order, each with the icon, word and colour the tiles use **[default]**:

| Group | Holds the tile states |
|---|---|
| Printing («Друкує») | printing, heating, bed measurement, cooling, past its estimate |
| Paused («На паузі») | paused, paused without filament, filament stuck |
| Finished, clear the plate («Готово, зняти плиту») | finished |
| Idle («Простоює») | idle |
| Needs a check («Потрібна перевірка») | needs a check, heaters on with no print |
| Klipper error («Помилка Klipper») | error |
| Out of service («Не в роботі») | out of service |
| Offline («Немає зв'язку») | offline |

Each state is a checkbox. Several ticked means any of them **[owner]**: "Idle" and "Finished" together are
the printers that can take a plate soon. Each group shows its count, counted with the other three filters
applied **[default]**.

{2.3} A filter that cannot narrow the list is not shown, for example the model filter on a farm with one
model, or the tag filter when every printer has the one tag **[default]**. A filter in use always stays.
The state filter is always shown, so the "Filters" button is there whenever the farm has printers.

{2.4} A filter narrows the places section only. The next visit and "Needs you" always show the whole farm,
as the tag does today.

## 3. How they look

{3.1} One "Filters" («Фільтри») button sits in the heading row of the places section, next to the display
style menu, on a computer and on a phone alike **[owner]**. A badge on the button counts the filters in use.
The heading says how many printers are shown: "Places 6 of 60". The tag select leaves the page header.

{3.2} On a computer the button opens a popover with the four fields: three selects and the state
checkboxes, then "Clear all" («Скинути все»). The page follows each change at once **[owner]**.

{3.3} On a phone the button opens a panel that rises from the bottom, like every dialog there, with the same
fields and "Show 6" («Показати 6») as its main button, which closes it **[default]**. Each checkbox row is at
least 44 px high.

{3.4} Under the heading, each filter in use is a chip, such as "Model: Tabby 300" or "State: Idle,
Finished", with a cross that clears it **[owner]**. The chips wrap onto more lines and never scroll the page
sideways.

{3.5} While a filter is on, a place with no matching printer is not drawn, and neither is a location with
none. A place with some keeps its grid, so a printer stays in its cell and the other cells stay empty
**[default]**.

{3.6} When nothing matches, the section says "No printer fits these filters" with a "Clear filters" button
in place of the places **[default]**.

## 4. The address and memory

{4.1} The filters live in the page address, so a link or a bookmark opens the same view: `place`, `model`,
`state` (a comma-separated list) and `tag`. A changed filter replaces the address and adds no step to the
browser history, as the tag does today. Unknown parameters and values that no longer exist (a deleted
model, a removed tag) are dropped, and the rest still apply **[default]**.

{4.2} The browser remembers the last filters **[owner]**. Opening the farm page with no filters in its
address, from the bottom bar or the sidebar, applies the remembered ones and puts them into the address.
Opening it with filters in the address uses those and remembers them. "Clear all" and the last chip's cross
remember no filters. The memory is per browser, in local storage, not in the person's settings: a kiosk, a
phone and a computer each keep their own **[default]**.

## 5. Pages opened from a filtered page

{5.1} Every printer link in the places section carries the filters in its address, as it carries the tag
today. The printer page's previous and next buttons and its "Other printers" strip walk the filtered list
in the farm's order. The "Walk-through" button walks the filtered list. Links from "Needs you" carry no
filters, because that section is never filtered (walk-through design, decision 14).

{5.2} The list follows the printers live. With a state filter that means a printer leaves the list once its
state no longer matches: clear the plate of a "Finished" printer during a walk filtered by "Finished" and
the walk moves on to the next one, as the walk-through design already says for a printer filtered out
while the screen is open.

{5.3} The printer page keeps its own printer in the list even when it no longer matches, in its place in the
farm's order, so the previous and next buttons keep walking the filtered printers around it **[owner]**.
This replaces the rule of the walk-through design (decisions 14 and 24) that a printer outside its context walks the
whole farm: with a state filter that rule would switch the list under a person's hands every time a print
ended. A filter that matches no printer at all still walks the whole farm.

{5.4} A kiosk's "Shows" limit still applies first, on the server. The filters narrow what is left.

## 6. Checks after a lost sight

Fix list item 9 of the load test report, added to this piece by the owner on 2026-11-30. After a location
loses its network for longer than the link-loss limit, every printer there that was not printing asks for a
check, and the farm page listed each of them twice, in the next visit and under "Needs you".

{6.1} The checks whose reason only says the manager lost sight of the printer (back after a lost
connection, a server restart, an unexpected server stop) fold into one task per location once a location
has three or more of them **[default]**. Other checks stay one row each.

{6.2} Under "Needs you" the task is one row in the "Check" group, before the other checks: "20 printers in
Back room need a check", when the last of them came back, the first three names and "and 17 more", and
"Show all 20", which lists every printer with a link to its page **[default]**.

{6.3} Its one action is "Walk through 20": the walk-through filtered to the checks of that location
(`/walk?state=check&place=<location>`), where each slide has "Checked, ready to run" **[owner: pending]**.
Closing the walk-through leaves the farm page with that filter, which the person clears with its chip.
"Mark all as checked" above the group stays as it is.

{6.4} The next visit shows the same printers as one line, "20 printers in Back room · Check the printers",
where the first of them stood **[default]**.

## 7. Not in this piece

- Several places or several models at once. One of each covers the cases above, and a chip stays short.
- Saved, named views ("Garage, free Tabby 300").
- Filters on the printer list page or the scheduler pages.
- Server-side filtering. The page filters the printers it already loads. Whether the server should narrow
  the list depends on the load test report.
