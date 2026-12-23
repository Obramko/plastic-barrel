# An order with several dates

Date: 2026-12-23. Status: designed with the owner on 2026-12-23, approved by the owner the same day.

Decisions of the owner carry **[owner]**, mine carry **[my call]** and are listed again in the last section.
"Rethink" is `2026-11-23-scheduler-rethink-design.md`, "shared counter" is
`2026-12-02-shared-order-counter-design.md`.

## Why

A customer orders one product and wants it in parts: 1000 cat wands, 100 of them by Monday, the rest by the end of
January. An order has one quantity and one deadline today, so the farm cannot know about Monday.

It also cannot tell which part of the product matters now. A cat wand is a handle and a feather clip. With 200 handles
made and no clips, the 100 wands for Monday need only clips, but the player looks at visits and idle time and may start
more handles. **[owner]**

The backlog has two entries near this, {12.4as} (order groups) and {12.4at} (one order per date, made in one go).
This design replaces {12.4at}. Groups stay in the backlog **[owner]**.

## Goals

- An order takes several dates, each with its own quantity, and stays one order with one set of queue rows.
- The order page and the list say how the nearest date is doing, and the forecast warns about each date.
- Among rows of equal priority, the player makes the part an order lacks for its nearest date first.
- A farm, a location or a queue can choose less idle time instead.

## Non-goals

- Order groups, and one request that creates several orders.
- Dates with their own colours, margins, pause or cancel. Those belong to the whole order; wands in other colours are
  another order.
- Shipping: the farm does not record that the 100 wands of Monday left.
- Priority between orders, queues or groups of rows. A person sets those, and dates do not move rows.

## Anti-goals

- An order without several dates that looks or works more complicated than today.
- A quantity the form filled in that nobody noticed. **[owner]**

## Approaches

1. **One order per date.** The form makes an order for each date. Nothing changes in the player or the counters. But
   each order needs its own rows in every queue, and the spare parts of the last plate for Monday count for nothing in
   the January order.
2. **One order with several dates.** The rows and the shared counter stay as they are, and what is made fills the
   nearest date first. The order, the forecast and the player have to learn about dates.
3. **Dates on queue rows.** A person would split each row by date, once per part and queue. The order page could not
   say how a date is doing without adding the rows up.

The owner chose the second: "it is handy because one queue is enough". **[owner]**

## Dates and what fills them

An order has one or more dates. Each has a quantity in kits, or in parts for an order of a single part. The quantities
add up to the order's total. At most one date is open ("no deadline"), and it comes last.

The spare parts (margins) are spread over the dates by their quantities, since each delivery gets its own spares.
**[owner]** With 10% spare clips, the 100 wands of 28 December need 110 clips and the 900 of 31 January need 990. A
margin given as a number of parts is spread the same way: a date and the ones before it get their share of it, rounded
up, and all dates together get exactly the whole margin.

What the order has made fills the dates in time order. A date is covered when the order has made every part for its
kits and their spares, and for every date before it. So the last date is covered when the order is done. A date that
passed uncovered stays the nearest one until it is covered.

Example: 100 by 28 December and 900 by 31 January, with 200 handles and 40 clips made. That is 40 kits, so 28 December
has 40 of 100 and 31 January has 0 of 900. A date shows kits; the spares of an earlier date are set aside before the
next date counts its first kit, so they are not shown as wands for January. **[my call]**

What a part lacks for a date is its count in the kits of that date and of the earlier ones with their spares, less what
is made and what prints now, never below 0. With 24 clips printing and no spares ordered, 28 December lacks 0 handles
and 36 clips. A part that a kit needs twice counts twice. For the last date this is the order's **Left** of today, so an
order with one date counts exactly as it does today.

An order is done when all of it is made, as today.

## Data and API

`orders.quantity` stays the total and `orders.deadline` stays the last date, null for none. A new table `order_dates`
holds the earlier dates: order, deadline, quantity. The last date's quantity is the total less the earlier ones, so the
sum cannot disagree with the total. An order with one date has no rows there, and existing orders need no change.
**[my call]**

Rules, checked by the server in one transaction with the rest of the change:

- the earlier quantities are whole numbers above 0 and add up to less than the total;
- no two dates are equal, and each earlier date is before `deadline` when there is one.

The API takes and returns `earlier`, a list of `{deadline, quantity}`; left out of a new order it is empty, and left out
of a change it stays. A change of `quantity`, `deadline` and `earlier` in one request is judged by its result. An order
also returns `dates`: every date in time order with its deadline, quantity and how many are made, and for each part what
it lacks for the nearest uncovered date. A refusal names the rule it broke. A client that knows nothing about dates
keeps working; it sees the total and the last date.

## The order form

Pictures: `docs/design/order-dates/form-b.uk.1240.png`.

The quantity moves next to the deadline, under one heading **How many and when** (uk «Скільки і коли»). With one date
the form has the total and the deadline, as today, and a button **Split by dates** (uk «Розбити за датами»).

The button replaces the deadline with a list of dates. Each row has a quantity, a date and a remove button, and **Add a
date** adds a row. The first row takes over the deadline that was typed. A row's quantity starts empty, and the form
never fills one in. **[owner]**

The total field stays above the list, and there are two ways to fill the form: **[owner]**

- Type the total and split it. Under the list the form says "900 missing" (uk «Не вистачає 900») or "50 too many"
  (uk «Забагато на 50»), and nothing when it adds up.
- Leave the total empty and type the dates. The field shows their sum, greyed, with the hint "The sum of the dates. You
  can type your own number." Typing a number there switches to the first way, and clearing the field switches back.

"Missing" can be saved: the form says beside it that the rest will have no deadline. "Too many" cannot be saved, nor can
a row without a quantity or a date, or two rows with the same date; the message stands at the row. **[my call]**

Removing the last row brings back the single deadline field, empty. The rows can be typed in any order and are saved in
time order. When an order with dates is opened for editing, its total counts as typed, so a changed date shows what no
longer adds up instead of changing the total. **[my call]**

## The order page

An order with one date looks as today. One with several gets a switch with two views: **[owner]**

- **In short** (uk «Коротко»), the default: "40 of 1000 kits made" with one plain bar, as today. The bar has no marks
  for the dates. **[my call]**
- **By dates** (uk «За датами»): a row per date with its own bar, "40 of 100", and what the forecast says. The parts
  table gets a column "Missing for 28 Dec" for the nearest uncovered date.

The browser remembers the view for all orders. The warning that a date will be late shows in both. The chip in the page
header names the nearest uncovered date. **[my call]**

On a phone the switch and the rows take the full width, and "Missing for 28 Dec" goes under the part's name, as the
printing count does.

Picture, view "By dates": the left half of `docs/design/order-dates/order-page.uk.1240.png`. The right half is an
earlier variant that is not built; where a picture and this text differ, the text holds.

## Everywhere else a deadline shows

The **Deadline** column of the orders list shows the nearest uncovered date, and a small plus icon after it when more
dates follow. **[owner]** The icon has a text for a screen reader and a tooltip that lists the other dates. When only
the open rest is left the column shows a dash.

Queue rows, the row dialog, **Put into queue** and the plate picker show the nearest uncovered date where they show the
deadline today. The facts the farm gives an AI list every date with what is made. **[my call]**

## The forecast

The forecast says for each date when it will be covered and whether that is late, with the rules of rethink 9.5 and
shared counter 9.3 applied to what each part lacks for that date: a date is covered when the last plate it needs ends,
and an order in several locations takes the earliest location that can do it alone. A date whose parts are all printing
already is covered when the last of those prints ends, not at the next planned start. The estimate may be too late,
never too early.

What is known gives the earliest possible end, and a date is late when that alone misses its deadline. So a part
whose end nobody knows (its print is paused, or it is in no queue) does not hide that another part is late; with the
rest in time, the forecast says nothing of the date. Nothing that is missing is made before now, so a date that passed
is late whatever else is known. Caps that stop short of the need make a date late, also once the rows have reached
them, and the mark gives the reason in place of the day. An order with one date follows the same rules, so
it waits for running prints too. **[changed 23 December: one date had the rules of rethink 9.5]**

An order is late when any of its dates is. The mark names the first late date: "28 Dec will be late: the forecast ends
it 29 Dec". An order with one date has no date in its text. An open date is never late.

## The player

### The rule

The rule joins rethink 7.3, inside the group the walk reached (7.2), before the choice by visits. Among a printer's
candidates from one order, a plate that makes no part the order lacks for its nearest date drops out when another
candidate of the same order makes one. **[owner]** "Nearest date" here is the first date for which one of these
candidates makes a part the order still lacks, counting what prints as made. So the player moves on as soon as Monday's
last clips are printing, and a missing part that no candidate makes holds nothing up.

Then rules 1 to 4 of rethink 7.3 choose among what is left. So the rule accepts a longer idle time for the sake of the
date **[owner]**, and:

- a printer that can print only handles prints handles, since no other candidate remains;
- rows of other orders, and rows outside orders, are compared as before;
- a lower group or a later queue is never reached because of a date.

It is checked again after each plate the same run gives out: when the first printer takes the last clips Monday needs,
the second may take handles. It applies wherever the player's choice is worked out, so also in the wait for the rest of
a visit (7.3a) and in the forecast. A queue of an outside scheduler does not follow it.

The same date often lacks every part, for example in an order without earlier dates. Then nothing drops out, and idle
time decides as today. When rules 1 to 3 leave a tie between plates of one order, the one whose part has fewer kits
made or printing goes first, before the order of rows (rule 4). **[my call]**

### The setting

**What to take from a group first** (uk «Що брати з групи першим» **[owner]**) has a description under its name: "When a
group has several rows of one order, this decides which of them prints first. Other orders and the order of groups are
not affected." (uk «Коли в групі є кілька рядків з одного замовлення, черга вирішує, який друкувати першим. На інші
замовлення й порядок груп це не впливає.») It has two values:

- **The missing part first** (uk «Спершу деталь, якої бракує»), the default;
- **Less idle time** (uk «Менший простій»), which skips the rule above and keeps today's choice. The tie between
  plates of one order is broken by fewer kits in both.

It can be set on the farm, a location and a queue; the most specific value wins **[owner]**. A printer's own queue takes
its location's value when it has none. The location and queue dialogs offer the inherited value too and say what it is
and where it comes from.

The queue dialog shows it as three choices between the colour and the conditions, each with a line that says what it
does: "As in the location" (which names the value there), and the two values. Picture:
`docs/design/order-dates/queue-dialog.uk.390.png`.

At night an idle printer costs more than the order of parts **[owner]**, so every Night queue the farm made gets the
value "Less idle time" of its own, the existing ones in the migration and new ones when a location is added. A queue a
person named "Night" is not recognised by its name and inherits. **[my call]**

A queue is a new level of settings. A new ADR extends ADR 0013: the scale is farm, location, queue, and whoever may
change a queue may change its settings. Deleting a queue deletes its values.

### What it says

The decision log and the start's sentence name the rule when it dropped something: "the order lacks its parts for
28 December". The candidates that dropped out carry the reason "not needed for the nearest date".

## Documentation

`docs/user/{en,uk}/daily-work/orders.md` (the form, the page, the list), `queues.md` (the queue's setting) and
`scheduler.md` (the rule), with their shots. The backlog entry {12.4at} becomes a pointer to this design, and {12.4as}
says that it waits.

## How to tell it works

- Core tests with cat wands: 200 handles and 0 clips with 100 needed by Monday start clips, although handles end nearer
  a visit; with "Less idle time" they start handles; a printer that fits only handles starts handles; two printers with
  one plate of clips missing take clips and handles.
- A forecast test where 28 December is late and 31 January is not.
- API tests for each refusal, and for a change of the total alone that no longer fits the earlier dates.
- The farm of the simulator with one such order, looked at in both views at 1728, 1440, 390 and 375 in both languages.

## Left to the builder

Names in code and the shape of `dates` in the API; how the counter carries the dates to the player, as long as the
shortcut of rethink 7.6a gives the same decisions; where the two views' switch stands; exact English wording.

## Calls made without the owner

1. A date shows kits, and the spares of earlier dates are set aside first.
2. The last date is the total less the earlier ones, in the data and the API.
3. "Missing" can be saved and leaves the rest without a deadline; "too many" cannot. The owner saw this and did not
   object.
4. The total of a saved order counts as typed.
5. The browser remembers the view; the late warning shows in both; the parts column belongs to "By dates". The owner saw
   these. The short view's bar has no marks, and the header chip names the nearest uncovered date.
6. Every other place shows the nearest uncovered date.
7. A tie between plates of one order goes to the part with fewer kits, whatever the setting says.
8. Night queues start with "Less idle time"; a queue recognised only by a person's name does not. The owner saw the
   first half.
