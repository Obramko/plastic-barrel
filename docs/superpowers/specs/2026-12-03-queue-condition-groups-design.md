# Queue conditions as a tree of AND, OR and NOT

Date: 2026-12-03. Status: designed with the owner on 2026-12-03, every call confirmed in a second round; approved by the owner on 2026-12-04. No plan and no code yet.

## Why

Today every condition of a queue holds together: one AND over **When the print ends**, **Spool lasts until people
come**, **Days of the week**, **Window** and the four lines of **Who is on shift** (`passes` in
`packages/core/src/player/candidates.ts`). A queue cannot say "or".

The owner's case, with cats: the farm has a queue "Weekend" above **Day**. It holds wand handles and long
scratching posts, plates that are easy to clear or long, so the one person at the farm on a Saturday is called
less often. Its conditions are **While someone is here** and Sat and Sun. On a weekday when only Murka is on
shift, the same plates are the right work for the same reason. The owner wants to set:

> (Sat, Sun **and** While someone is here) **or** (Mon to Fri **and** Only these people: Murka)

A second queue "Murka alone" with the same products does not do it: a row belongs to one queue, so an order's
target would have to be split by hand between two queues.

The on-shift spec (`2026-12-02-queue-who-is-on-shift-design.md`, "Later") recorded this request. `docs/history/`
has nothing on condition groups, so it was not tried before.

## Goals

- A queue's conditions are a tree: groups joined by AND or OR, nested to any depth, with NOT on any group or
  condition.
- The queue dialog edits the tree: add conditions and groups, switch a group between AND and OR, turn NOT on,
  move things by dragging.
- A plate passed over by a tree with an OR still gets one sentence that says why each branch failed, and the
  tree with a tick or a cross on every node one click away.
- A start through a tree with an OR names the branch that let the plate through.

## Non-goals

- New kinds of condition. The tree holds the conditions there are today.
- Groups of people ("Evening staff"); still under "Later" of the on-shift spec.
- Conditions on the Manual queue; it stays without any, as now.
- Reusing one tree across queues (named condition sets).
- Copying a queue row into another queue (see "Later").

## Anti-goals

- A wait nobody can explain (lesson "A scheduler nobody can explain"). A tree that blocks a plate must say which
  condition failed in each branch, in words.
- Existing queues that behave differently after the migration.

## The tree

A queue has one root **group**. A group has an operator, **All (AND)** or **Any (OR)**, a **NOT** switch and a
list of children: conditions and groups, in order. A **condition** is one leaf with its own **NOT** switch.

| Condition (en) | Condition (uk) | Value | A plate passes when |
|---|---|---|---|
| **While someone is here** | **Поки хтось є** | none | it ends before today's presence ends (today's `ends: here`) |
| **Without people** | **Без людей** | none | it ends after today's presence (today's `ends: away`) |
| **Spool lasts until people come** | **Котушки вистачить, доки прийдуть** | none | as today's `spoolLasts` |
| **Days of the week** | **Дні тижня** | the ticked days | every day it prints on is ticked, as today |
| **Window** | **Вікно** | from and to, either may be empty | it starts and ends inside the window, as today |
| **Only these people** | **Лише ці люди** | people | as the on-shift spec |
| **Not only these people** | **Не лише ці люди** | people | as the on-shift spec |
| **Someone of these people** | **Хтось із цих людей** | people | as the on-shift spec |
| **None of these people** | **Нікого з цих людей** | people | as the on-shift spec |

Each condition keeps the meaning, the moment it looks at and the edge cases it has now (the on-shift spec's
moment, unnamed hours and people who leave the farm included). Any condition may appear any number of times, in
any group. "Each kind once per queue" of the on-shift spec no longer holds.

How a tree is read:

- An AND group passes when every child passes; an OR group when at least one does. NOT turns a node's result
  over.
- No conditions means TRUE (owner, 2026-12-03). An empty tree passes every plate, as today's queue with **Any
  time** and nothing else does. An empty group anywhere in the tree passes too, and is kept as it is; with NOT on
  it, it fails.
- A condition with no value (no day ticked, a window with both sides empty, a people list with nobody) cannot be
  saved: the dialog marks it ("Choose the people") and saves only once it is filled or removed (owner,
  2026-12-03). Today the same empty values mean "off"; in a tree, "off" is a condition that is not there.

The tree is checked per plate, as the conditions are now: a plate printing from `printAt` to `endsAt` and ready
at `readyAt`, on a printer at a location. The forecast and the time bars play the same check forward, so nothing
in them changes besides reading the tree instead of the fields.

## The queue dialog

`docs/design/queue-condition-groups/dialog.uk.png` shows the owner's "Weekend" queue as a schematic: a computer
width, the **+ Condition** menu and a phone width. The owner agreed with it on 2026-12-03. It is a drawing, not
the app; the rendered screens and the style guide's Review belong to the build.

- The section **Conditions** (uk **Умови**) replaces **When the print ends**, **Spool lasts until people come**,
  **Days of the week**, **Window** and **Who is on shift** in the dialog. Name and colour stay above it as now.
- A new queue starts with an empty root group **All (AND)**.
- A group's header: a drag handle, a switch **All (AND) / Any (OR)** (uk **Усі (І) / Будь-яка (АБО)**; on a phone
  **І / АБО**), **NOT** (uk **НЕ**) and, below the root, a remove button.
- A group's children sit indented under a hairline. Between two children the group's word, "and" or "or"
  (uk «і» / «або»), stands in small muted capitals, so the tree reads aloud.
- A condition's line: a drag handle, its name, its value (day chips, the window, people as chips with each
  person's calendar colour), **NOT** and a remove button. Clicking the value edits it in place or in a popover.
- At the end of every group: **+ Condition** and **+ Group**. **+ Condition** opens a menu of the nine conditions
  in four parts: when the print ends, spool, calendar, who is on shift.
- Dragging moves a condition or a group anywhere in the tree, into another group too, and the keyboard can do the
  same (React Aria's drag and drop has a keyboard mode).
- On a phone the value goes under the condition's name, and NOT, up, down, duplicate and remove go into a "⋯"
  menu on each line. Dragging still works there; up and down are the dependable way on a touch screen. **Up** on
  the first child of a group takes it out of the group, above it; **Down** on the last child takes it out below.
  **Up** on a line right under a group puts it at the end of that group, and **Down** on a line right above a
  group puts it at the start, so the buttons alone can reach every place in the tree.
- The "⋯" menu (and a button on a computer) has **Duplicate** for a group or a condition: the owner's trees repeat
  conditions across branches, such as `(A and B) or (B and C)`.
- The hint under the section: "Empty: every plate passes. Drag ⋮⋮ to move a condition or a group."

## The queue's line on the Queues page

`queueText.ts` writes the tree in one line, the same short form the decisions use (below):

- A tree with no OR and no NOT is written as now, its conditions joined by " · ", so today's queues look the same:
  "Ends while someone is here · Sat, Sun".
- Otherwise groups go in brackets with "and" and "or" between their children, NOT as "not (…)", the root without
  brackets: "(Sat, Sun and while someone is here) or (Mon–Fri and only Murka)".
- A line too long for its place ends with "…"; the whole line is in its tooltip.
- The people in a condition follow the on-shift rule: the first two names and "+2".

## Why a queue was passed over

A queue the player passes over because of its conditions gets one sentence, as now (`passedOverText` in
`explain.ts`). The sentence is built from the tree for the plate the walk tried first:

- A failed condition gives its own clause. A failed AND group gives the clause of its first failed child. A failed
  OR group gives the clauses of all its children, each after the short form of that child, joined by "; ", at
  most three, then "+N".
- A failed NOT gives the clause of what held, "not only Murka: only Murka is here at 20:30".
- A tree with no OR reads as today's sentences do.

The owner's example: Wednesday, 20:30, Murka and Barsik at the farm, a plate of Whiskers ready then:

> Weekend: Sat, Sun — it is Wednesday; Mon–Fri and only Murka — Barsik is here too at 20:30.

Every condition needs a clause of its own. **Days of the week** and **Window** have none today: a plate held by
them is explained with the text of **While someone is here** or of the spool (`passedOverText` falls through to
those). This work adds:

- Days of the week: "it is Wednesday" when the start falls on an unticked day, "it runs into Monday" when a
  later day of the print does (a 14-hour scratching post from Sunday 22:00 on a "Sat, Sun" queue).
- Window: "it would start before 1 December 08:00", "it would end after 5 December 20:00".

The sentences for the other conditions stay as they are, cut to the clause after the queue's name.

**Ticks and crosses** (owner, 2026-12-03). Where a passed-over sentence is shown (the decision log, the "Next from
the queues" panel, the forecast's reasons), it opens to the queue's tree with a tick or a cross on every
condition and group, for that plate. A NOT node shows its result after the NOT. For this, a passed-over queue in
a decision carries the result of every node of the tree, not only the first failure (today's `ShiftMiss`).

## Why a plate started

When a plate starts from a queue whose tree has an OR, the start's sentence names the branch it passed through, in
the short form, after the queue's name (owner, 2026-12-03):

> Whiskers: a wand handle from Weekend (Mon–Fri and only Murka).

The branch is the first child of the topmost OR group on the plate's path that passed. A tree with no OR adds
nothing, so today's sentences stay as they are.

## Data and API

- A queue carries `conditions`: the root group, as JSON. A group is
  `{ "type": "group", "op": "and" | "or", "not": boolean, "children": [...] }`; a condition is
  `{ "type": "<kind>", "not": boolean, ... }` with its value: `days: number[]`, `from` and `to` (ISO or null),
  `userIds: string[]`. The kinds: `here`, `away`, `spoolLasts`, `days`, `window`, `only`, `notOnly`, `someOf`,
  `noneOf`.
- `GET` returns it, and `POST /api/queues` and `PATCH /api/queues/{id}` take it whole; there is no editing of
  single nodes. The SDK and `openapi.json` are regenerated.
- The fields `ends`, `spoolLasts`, `days`, `from`, `to` and `shift` leave the queue API and the SDK. Outside
  schedulers read `conditions` (scheduler switch spec). The farm has no outside scheduler that reads them today.
- The server refuses a tree of more than 50 nodes or deeper than 8 levels with 400 `too_many`, and a condition
  without a value or a window that ends before it starts with 400 `bad_window` or a new `bad_condition`. The
  limits keep the editor and the sentences sane; they are far above the owner's trees.
- Who may change it: as now, `queues.manage` on a location's queue, `prints.start` on a printer's own queue.

## Migration

Every queue becomes a root AND group with one condition per condition it has now, in the dialog's order:
`ends: here` → **While someone is here**, `ends: away` → **Without people**, `spoolLasts` → **Spool lasts until
people come**, ticked days → **Days of the week**, a window with any side set → **Window**, every filled line of
**Who is on shift** → its condition with the same people. `ends: any` and empty values give nothing. The preset
queues the farm makes for a new location get their conditions the same way.

The migration keeps every queue's behaviour: an AND of the same conditions is what the player checks now. The old
columns and the on-shift table go in the same migration, after their data is moved. Each queue decides exactly
as before; only the dialog and the API change shape.

## User documentation

`docs/user/{en,uk}/daily-work/queues.md`: "Conditions" becomes the tree: the nine conditions in the table, groups,
AND, OR and NOT, the "Weekend or Murka alone" example, how to drag on a computer and use "⋯" on a phone. The
sentences with several branches and the ticks and crosses in the decision log's page. Every shot that shows the
queue dialog or a queue's line is retaken.

## Approaches

1. **Several sets of conditions joined by OR** (one level). Each set is today's form; a plate passes when any set
   passes. Simple to explain, but `(A and B) or (B and (D or E))` cannot be written without repeating sets.
2. **Conditions for the whole queue plus OR sets.** Fewer repeats, but two places to look, and the owner's own
   rule has no condition common to both branches.
3. **A free tree of AND, OR and NOT (chosen by the owner).** Any nesting; the owner sees the editor as a tree
   with groups, conditions and drag and drop. The costs are a harder editor on a phone and longer sentences; the
   explanation rules and the ticks and crosses above answer the second.

## Mockups

`docs/design/queue-condition-groups/dialog.uk.png`, one schematic, agreed by the owner. No A|B choice was needed:
the owner described the tree editor and checked the drawing. The English render, the light theme and the
Review checklist on the built screen belong to the build.

## Left to the builder

- Storage: a JSON column on the queue (simplest, read with the queue) or a table of nodes; `describeTable` and
  `docs/schema.md` either way.
- The drag and drop component; React Aria's `useDragAndDrop` with its keyboard mode is the first candidate.
- The exact clauses in Ukrainian, from the catalog's terms.
- How the per-node results travel in a decision and in the decision log's stored records.

## Later

- Duplicate a queue row with its plates, targets and colour rules and move the copy into another queue at once
  (owner, 2026-12-03). A separate feature, not part of this work. A row of an order needs care: a copy with the
  same target would print the order twice, so it probably takes part of the target, as **Split** does now.
  Built on 2026-12-22 as **Copy…** in a row's menu. The shared order counter (`2026-12-02-shared-order-counter-design.md`) came first, so a copy of
  an order's row draws on the order's count and takes nothing from the row it copies.

## Decided by the owner in a second round

The design session first made these calls alone; the owner went through each on 2026-12-03 and confirmed it, or
changed it where noted:

- NOT on every group and every condition, not only on groups.
- No conditions means TRUE, for the tree and for any empty group (changed: empty groups are no longer dropped on
  save).
- A condition without a value cannot be saved.
- **While someone is here** and **Without people** stay two conditions, though **Without people** is exactly NOT
  **While someone is here**; **Any time** is no condition.
- **Duplicate** on groups and conditions. Duplicating a queue row into another queue went to "Later".
- On a phone, up and down in the "⋯" menu beside dragging, and they move in and out of groups.
- At most three branch clauses in a passed-over sentence, then "+N".
- The clauses for **Days of the week** and **Window**, added in this work.
- A start names the first branch that passed, in tree order, not every one.
- The API carries the tree whole, and the old fields leave it at once.
- Limits of 50 nodes and 8 levels.
- The Manual queue stays without conditions.
- The migration turns every queue into one AND group with the same conditions, so no queue changes its decisions;
  the owner rebuilds "Weekend" by hand.

## Decided by the design session, not by the owner

- The short form of a tree: " · " for an AND tree without NOT, brackets with "and" / "or" otherwise.
- The branch named in a start is the first passing child of the topmost OR group on the plate's path.
- Validation codes: `too_many` for the limits, `bad_window`, a new `bad_condition` for a condition without a value.
