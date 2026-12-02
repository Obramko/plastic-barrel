# Rows of one order share the order's counter: design

Status: draft for the owner's review, 2 December 2026, with the owner's corrections in section 0 not yet worked into sections 2 to 12. No plan and no code yet.

This spec changes how a queue row that belongs to an order counts its parts. It builds on the scheduler
rethink design (`2026-11-23-scheduler-rethink-design.md`), sections 5, 8, 9 and 11.7d, referred to below
as "rethink {n}". Owner decisions carry **[owner]**; the calls I made carry **[my call]** and are listed
again in section 12.

## 0. Corrections after the first draft (owner, 2 December): these win over sections 2 to 12

The weekly limit stopped the session before the sections below were rewritten. Where they disagree with
this section, this section is right; the rewrite is left open.

{0.1} A row of an order is one of two kinds. **[owner]**

- **Own count**: a target of its own, counting only its own runs, as today (rethink {8.2}). It still
  belongs to the order, and its runs count for the order.
- **Bound to the order's counter**: no target of its own, with an optional cap "not more than N from this
  queue" (sections 5 to 7 describe this kind).

{0.2} A bound row takes only what is left after the order's own-count rows: **[owner]**

`bound left = required + margin − made − printing − Σ own left of the order's own-count rows for the part`

where an own-count row's own left is its target less its made and printing, never below 0. With a cap,
`row left = min(bound left, cap − row made − row printing)`. Example: 40 handles, nothing made, an
own-count row of 20 in Manual and a bound row in Night: Night shows "20 left of the order's 40", and
together they make 40, not 60.

{0.3} **Split…** stays on rows with an own count, with or without an order, as today. A bound row has
**Add to another queue…** («Додати в іншу чергу…») instead: it adds another bound row of the same order
to another queue, with an optional cap. **[owner, replaces {6.3}]**

{0.4} **Put into queue** on an order page offers both kinds per part. Bound, with an empty cap, is the
default; **Own count** is the alternative and fills the count with what the order still needs, as today.
**[owner, replaces {6.2a}]**

```
Wand handle   (•) By the order's counter   not more than: [    ]
              ( ) Own count                how many:      [ 40 ]
```

{0.5} **Add print** in a queue: choosing an order makes a bound row, and the one count field is its
optional cap; **No order** keeps the count required ({6.1a}, {6.1b} stand). **[owner]**

{0.6} Existing rows of orders: per part, a row becomes bound without a cap when its own left is at least
what the order still needs of that part; every other row keeps its own count. **[owner, replaces
{10.2}]** Examples: 40 handles queued twice, in Day and Night with 40 each, 22 made: the order needs 18,
both rows have at least 18 left, both become bound and make 18 together. An order of 100 split into
Night 80 and Manual 20: both are below 100, nothing changes.

{0.7} Data, replacing {10.1}: a row needs a flag for its kind, such as `queue_rows.bound_to_order`, true
only with an order; `queue_row_targets.count` may be null only on a bound row (no cap). **[my call]**

{0.8} Open for the rewrite: what an own-count row of an order shows (my proposal: its own "N left of M"
as today, with "The order still needs 14 of 40" below it), and the mockup of the **Put into queue**
choice.

## 1. Why

The owner puts the same part of one order into several queues by hand: some handles into Day, the rest
into Night, a few into Manual for the morning. Each of those rows has its own target and counts only its
own runs, so after a day nobody can say how many handles the order still needs. **[owner, 2 December]**

The code makes it worse in three places:

1. "Put into queue" on an order page fills each new row with everything the order still needs and ignores
   the rows already queued. An order of 40 cat wand handles put into Day and then into Night holds 80
   handles in the queues.
2. The player skips an order's rows only when the order stops being active (`player/walk.ts`). An order
   for a product stays active while any of its parts is short, so a row of handles goes on printing to its
   own target after the order has all the handles it needs, because the feather clips are not done yet.
3. Rethink {7.4} keeps two ready printers from both taking the last parts of one row. Two rows of one
   order are not bound, so Whiskers and Mittens can each start a plate for the same last 4 handles from
   different queues.

The owner's words: the order holds the quantity, and which queue makes the parts does not matter.
**[owner]**

## 2. Goals, non-goals, anti-goals

Goals:

- Every row of an order draws on one counter per part: the order's own.
- Any row of the order shows how many the order still needs, so the number means the same in every
  queue.
- A row can still be held to a part of the order, such as 20 of 100 in Manual for the morning.
- A row added from a queue can join an order as easily as a row put in from the order page.

Non-goals:

- Rows without an order keep their own target and their own count, as today. **[owner]**
- No pooling across orders. Two orders for handles keep two counters; a plate counts for the order of
  the row it started from (rethink {8.5}).
- No change to how the player picks between queues, groups and rows (rethink {7.2}, {7.3}).

Anti-goals:

- Printing more than the order needs because its rows sit in several queues.
- A Manual row of an order taking every printer until the whole order is done, when the person meant
  only a few parts for now.

## 3. Approaches

**A. The order's counter on its rows, with an optional cap per row (chosen).** A row of an order has no
target of its own. It needs parts while the order needs them. A person may give it a cap, "not more than
N from this queue", which only limits it. Rows without an order keep their target. This is what the
owner described, and the cap keeps the "20 now into Manual" case that Split was made for (rethink
{11.7d}). **[owner]**

**B. Keep a target per row, and have "Put into queue" share out what is left.** Rows stay as they are;
the order page splits its remaining parts among the queues and warns when the targets add up to more
than the order needs. It fixes the 40 + 40 case and nothing else: rejects, a correction of the parts
made or a change of the order's quantity leave the targets wrong again, and each row still shows a number
that means nothing for the order.

**C. One row of the order that stands in several queues.** A row would hold a list of queues, each with
its group. It breaks the model of a queue as an ordered list of its own rows (group, position, move up and
down, pause the row in Night only), and the screens would have to show one row in several places.

## 4. Words

| English | Українською | Meaning |
|---|---|---|
| the order's counter | лічильник замовлення | what the order still needs of a part, the same number for all its rows |
| cap | межа | "not more than N from this queue": an optional limit on one row of an order |
| share | внесок | what one row has made and prints now for its order |

## 5. Counting

{5.1} An order's part has one counter. What it still needs is its required count plus margin, less what
is made, less what prints now:

`order left = required + margin − made − printing`

Made and printing come from every run that carries the order (rethink {8.2}, {8.5}) plus the parts made
outside its rows (`order_made_parts`, rethink {16.2}). Printing is new in this number: today an order's
**Left** leaves it out. With it, two printers do not both start plates for the last parts from different
queues. **[my call]** The order page's **Left** column shows the same number, so the page and the rows
agree.

{5.2} A row of an order has no target of its own for a part. It needs that part while the order's counter
for it is above 0. **[owner]**

{5.3} A row of an order may have a cap per part. The cap counts only that row's share, what the row made
plus what it prints:

`row left = min(order left, cap − row made − row printing)`, never below 0.

A row without a cap has `row left = order left`. **[owner: the cap; my call: it counts the row's share]**

{5.4} Rethink {7.4} binds across all rows of an order. When the plate given to one printer covers what an
order still needs of a part, a printer that counted on any row of that order for that part walks its
queues again. **[my call]**

{5.5} A plate may still make more than is left (rethink {8.3}). With 3 handles left and variants of 10
and 6, the player starts a whole plate as today.

{5.6} A row of an order is done when, for each of its parts, its row left is 0 and nothing of the row
prints (rethink {5.6}). It leaves for the Done list. When the order needs that part again, because its
quantity went up, a person lowered the parts made, or a reject came back, a done row without a reached
cap returns to the active list in its old place. **[my call]**

{5.7} Rows without an order count as in rethink {8.2}: their own target, made and printing.

## 6. Making rows

### 6.1 Add print in a queue

{6.1a} The row dialog (**Add print**, **Print in the queue**) gets a choice under the plate: **No order**,
or one of the active orders that need a part the chosen plate makes. **No order** is the default. When an
active order needs the plate's part, its line is highlighted so it stands out. Each order line names what
the order still needs, such as "Cat wands, 14 of 40 handles left". **[owner]**

{6.1b} There is one count field. Its label follows the choice: **How many to make** for **No order**,
where it is required as today; **Not more than from this queue** for an order, where it may stay empty for
no cap. The plates hint under it ("Tabby 250: 2 × Wand handles x10 = 20") shows for the number typed, or
for what the order still needs when the field is empty. **[owner: one field, its label changes; my call:
the hint]**

```
Plate        [ Wand handles x10            ▾ ]   + Add a variant

For          ( ) No order
             (•) Cat wands · 14 of 40 handles left        ← highlighted
             ( ) Cat wands, big box · 60 of 100 handles left

Not more than from this queue   [      ]   empty: until the order has them all
```

{6.1c} Several active orders that need the part each get a line, oldest first. **[my call]**

{6.1d} **Change** on a row offers the same choice, so a row added without an order can join one later
and leave it again. A row that joins an order keeps what its runs made as its share; it does not move
those parts into the order. **[my call]** The order counts only runs that carried it when they started
(rethink {8.5}); a person who wants older parts counted uses **Correct the parts made**.

### 6.2 Put into queue on an order page

{6.2a} The count per part becomes the cap, labelled **Not more than from this queue**, empty by default.
The dialog no longer fills it with what the order still needs. **[my call, from the owner's answer on
Add print]**

{6.2b} A part that already has a row of this order in the chosen queue gets no second row there. The
dialog says "Already in Night" against that part. **[my call]**

{6.2c} The rough forecast counts what the order still needs, less what its rows in other queues are
expected to print first. **[my call]** See section 9 for how far that goes.

### 6.3 Split becomes "Also into a queue"

{6.3} **Split…** on a row of an order becomes **Also into a queue…**: it adds a row of the same order,
plates and colour rules to another queue, with an optional cap, as a group of its own at the end. The
first row keeps everything it has; nothing is taken out of it. A row without an order keeps **Split…** as
it is today. **[owner: the cap replaces the split; my call: the name and that a row by hand keeps Split]**

## 7. What a row shows

{7.1} The main number of a row of an order is what the order still needs of that part: "14 left of the
order's 40". Below it, smaller, is the row's share: "From this queue: 16 made, 4 printing". The bar shows
the order: made and printing of all its rows against the order's required count plus margin. **[owner:
variant A of the mockup]**

{7.2} A row with a cap leads with its own row left and the cap: "4 left from this queue · not more than
10". Below it: "The order still needs 14 of 40". The bar shows the row's share against its cap.
**[owner: variant A]**

{7.3} A row of a product order with several parts shows one such line per part, as today.

{7.4} Rows without an order show what they show today.

The mockup is `docs/design/shared-order-counter/row.uk.1440.png`, with the HTML it was drawn from in the
same folder: one order, 40 handles, 22 made (16 from Night, 6 from Manual), 4 printing on one printer; Manual
capped at 10.

| | Ukrainian |
|---|---|
| "14 left of the order's 40" | «ще 14 із 40 замовлення» |
| "From this queue: 16 made, 4 printing" | «З цієї черги: 16 зроблено, 4 друкується» |
| "4 left from this queue · not more than 10" | «ще 4 з цієї черги · не більше 10» |
| "The order still needs 14 of 40" | «У замовленні ще 14 з 40» |
| **For** / **No order** | **Для** / **Без замовлення** |
| **Not more than from this queue** | **Не більше з цієї черги** |
| **Also into a queue…** | **Ще в чергу…** |

The Ukrainian wording is a draft; the build checks it against the catalog's terms.

## 8. The order page and order changes

{8.1} The **Parts** table keeps **Needed**, **Made**, **Printing** and **Left**. **Left** now subtracts
what prints ({5.1}). The **Queue** column already lists every queue where the order has a row for the
part; it adds the cap where a row has one: "Night · Manual (not more than 10)". **[my call]**

{8.2} A change of the order's quantity, its margins, or **Correct the parts made** moves the counter, and
every row of the order follows at once, since a row has no number of its own to fix. A row that was done
may come back ({5.6}). **[my call]**

{8.3} Pausing, resuming and cancelling an order work as today (rethink {9.4}). When the order is done,
all its rows are done.

## 9. Player, forecast, time bars, bots

{9.1} The player reads a row's left from {5.3} instead of the row's target. The walk, the groups, the
conditions and the choice between candidates stay. When two rows of one order both have a candidate for
a printer, the queue order decides, as for any two rows today.

{9.2} The forecast and the time bars play the order's counter forward across all its rows: a plate
started from Night in the forecast lowers what the order's Manual row still needs. **[my call]**

{9.3} The forecast plays each location on its own (`api/src/queue-outlook.ts`). An order with rows in two
locations is played in each as if the other location printed nothing more. The order's end for the
**Late** mark is the earliest of those ends. Each location alone is no faster than both together, so
this end is never earlier than the real one, and the mark can warn too early but never miss a late order.
Playing locations together is left for later. **[my call]**

{9.4} The bots and the day thread say what they say today about a row; where they show a row's count,
they show the row left of {5.3}. **[my call]**

## 10. Data and the move

{10.1} `queue_row_targets.count` becomes nullable. Null means no cap and is allowed only for a row with
an order; a row without an order keeps a count above 0, as today. A check constraint enforces it. The
table keeps listing the parts a row makes for its order. The migration describes the changed column
with `describeTable`, and `docs/schema.md` is regenerated. **[my call]**

{10.2} Existing rows of orders: for each part, a row keeps its target as a cap only when its own left
(target less its made and printing) is smaller than what the order still needs of that part. Otherwise
the cap could never limit it, and the target becomes null. **[my call]** Examples:

- An order of 40 handles put into Day and into Night with 40 each, 22 made: each row's left is
  at least 18, the order's left is 18, so both lose their number and share the counter.
- An order of 100 handles split into Manual with 20: Manual's left is 20, the order's left is 80, so
  Manual keeps 20 as its cap.

{10.3} The API: a row's targets accept null for a row with an order; the row's progress adds the
order's counter next to the row's share. `pnpm api:generate` follows. Field names are the builder's.

## 11. What is left to the builder

- The exact API shape for {10.3} and how the web reads the order's counter for rows on a queue page
  without one request per row.
- Whether the player computes the order's counter once per decision or per printer; {7.6a} shortcuts must
  give the same decisions.
- The user documentation: `docs/user/{en,uk}/daily-work/queues.md` sections "Rows", "Add a row", "Put an
  order into a queue" and "Split a row", the order page, and the shots they use.
- Rendering the row and the dialog at 1728, 1440, 390 and 375 in both languages and running the style
  guide's Review on them.

## 12. Calls made without the owner

1. A cap counts only its row's share ({5.3}).
2. An order's **Left** subtracts what prints, on rows and on the order page ({5.1}).
3. Rethink {7.4} binds across all rows of an order ({5.4}).
4. A done row returns when the order needs its part again ({5.6}).
5. Several orders for the plate's part each get a line in **Add print**, oldest first ({6.1c}).
6. A row that joins an order later keeps its old runs as its own share ({6.1d}).
7. **Put into queue** leaves the cap empty and adds no second row to a queue that already has one of
   the order's for that part ({6.2a}, {6.2b}).
8. The name **Also into a queue…**, and rows without an order keep **Split…** ({6.3}).
9. The **Queue** column shows caps ({8.1}).
10. Forecast across locations: each location alone, earliest end for **Late** ({9.3}).
11. The data change and the migration rule for existing rows ({10.1}, {10.2}).
