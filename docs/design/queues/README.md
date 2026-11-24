# Queues and rows: the owner's decisions

The screens of stage 4 of the scheduler rethink (`docs/superpowers/specs/2026-11-23-scheduler-rethink-design.md`,
section 14), walked through with the owner on 23 and 24 November 2026, one question at a time. Each frame is
`<id>.<en|uk>.<1440|390>.png`, a computer and a phone width of the same page. They are static prototypes drawn
with the app's components and tokens, not the app itself; where a picture and the spec disagree, the spec is
right. Data is cats and cat toys: printers Whiskers, Mittens, Tom and Luna, a cat wand toy made of a handle and
feather clips, a laser mouse, a scratching post.

## 1. A location's queues

`location-queues`. Production > Queues, one page tab per location. The queues stand in the order a printer
walks them: Manual, Day, Night, The rest. Under a queue's name are its conditions and a rough end
("Ends ≈ Thu 26 Nov, in 3 days · 61 h of printing"). A row shows its group number, a drag handle, the parts
it makes, its order with the deadline, its plate variants with profile and print time, its colour rule and
its progress: "26 left of 66", "30 made · 10 printing" over a bar of made (green) and printing (blue). Done
rows fold into "Done 2" at the end of the queue. "Printers' own queues" at the bottom links to each printer's
queues.

- Rows of one group are one block: the group number once, a bracket down the side. **[owner]**
- "Add print" is the brass button of each queue (the same action repeated). **[owner]**
- The fourth queue of a new location is "The rest" («Решта»), not "Reserve": a queue with no conditions,
  taken when nothing in Manual, Day or Night passes. **[owner]**
- The rough end of a queue counts the presence windows for a queue that ends while someone is here, one plate
  per printer per night for a queue that ends without people, lets earlier queues and groups take the hours
  first, and scales by the share of time the printers printed lately. Once the player exists (stage 5) the
  end comes from playing it forward. **[owner]**

## 2. A printer's queues

`printer-queues`, `printer-queues-own-only`. A "Queues" tab on the printer page, between Print and Control.
**[owner]** The queues stand in the walk order of spec 4.5, each labelled "Looks here first", "second" and
so on. The printer's own queues are shown in full; the location's take one line each and link to the
location's page. **[owner]** The switch "Only its own queues" sits at the top; when it is on, the location's
lines dim and say "Skipped: only its own queues". **[owner]**

- Whoever may start prints on a printer manages its own queues and the switch, not only admins. **[owner]**
  The location's queues stay with `queues.manage`.

## 3. A row and its editor

`row-editor`, `row-editor-groups`. "Print in the queue", from a row's menu or from "Add print". It holds the
order line, the plate variants with up, down and remove, "Add a variant", how many to make, the colour, the
queue and the priority.

- How many to make is in parts only. Under the field, what is left splits into the row's plates per profile:
  "Tabby 250: 2 × Wand handles x10 + 1 × Wand handles x6 = 26". **[owner]**
- Priority is a list of the groups by their rows ("Group 1, with Feather clip"), and new groups sit between
  them in the same list: "New group, first", "New group between 1 and 2", "New group, last". **[owner]**
- The colour shows as a line with "Change", which opens the order's colour rule editor.

## 4. A queue's conditions

`queue-conditions`. "When the print ends" is one of three cards: Any time, While someone is here, Without
people. "Spool lasts until people come" is a tick of its own. Each carries an example on today's presence.
**[owner]** The two ends cannot be ticked together, so a queue cannot shut itself.

## 5. Put into queue

`put-into-queue`. A brass button on the order page. Where and which queue, by default the location's Day; one
priority for all the order's rows, so they go into one group **[owner]**; a row per part with its plates
ticked as variants and the count left; a rough forecast (plates, printer hours, when it starts and ends,
next to the deadline).

## 6. Print, next, into a queue

`print-tab-busy`, `print-tab-free`, `put-next-confirm`. The plate rows of the printer's Print tab carry their
actions on the right. **[owner]** A busy printer shows "Next" (into this printer's Manual queue) and "Into a
queue ▾" (the location's Manual queue, which is the first free printer, the printer's own queues, the
location's queues); a free printer shows "Print" and "Into a queue ▾". On a phone the buttons go under the
plate, two halves.

- Every one of them asks first: a confirmation with the destination and the count. **[owner]** "Print" keeps
  the usual start window as its confirmation.
- The count in that confirmation is in plates, with the parts and the time under it; the row stores parts.
  **[owner]**
- This replaces a separate "Put next" dialog of spec 14.3.

## 7. The order page

`order-page`. The Parts table gains "Printing" and a "Queue" column whose names link to the queue. **[owner]**
"Made" counts the parts frozen at the move (spec 16.2) and what runs of the order's rows made.

## 8. The next row on the Print tab

`print-tab-next-row`, `start-credit-row`. The Print tab opens with "Next from the queues": the plate the player
would take, its row and how much is left, its queue (a link), when it ends and one sentence on why, with
"Print" and "Another row ▾". The plate list below keeps plain buttons.

- A plate picked from the list that is a variant of an active row counts for that row: the start window has
  "Count it for the row Wand handle" ticked, with the queue, what is left and the order under it. Unticking
  starts the plate without a row. **[owner]**
