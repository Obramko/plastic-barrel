# A part into a queue from the print dialog: the owner's decisions

The print dialog of a part's page and a plate's page starts a plate on several printers at once. The owner
wants the same dialog to put the print into a queue instead, as another way to do what "Add print" on the
queue screen and "Put into queue" on an order page do (scheduler rethink spec 9.3, 14.3; ADR 0021). Walked
through with the owner on 24 November 2026, one question at a time. Each frame is
`<id>.<en|uk>.<1440|390>.png`, a computer and a phone width of the same dialog. They are static prototypes
drawn with the app's components and tokens, not the app itself; where a picture and the plan disagree, the
plan is right. Data is cats and cat toys: printers Whiskers, Mittens and Tom (profile Tabby 250) and Luna
(Kitten 180), wand handle plates x10, x6 and x8.

## 1. A switch in the same dialog

`queue-day`. The dialog "Print Wand handle" gets a switch at the top: "Start now" and "Into a queue".
"Start now" is the dialog as it is today. "Into a queue" swaps the printer ticks for the queue's fields:
how many to make, the queue, the colour, the priority and a rough forecast, and the main button becomes
"Put into queue". **[owner]** The owner chose this over a button that opens the queue screen's own
"Print in the queue" dialog filled from the pick.

## 2. Plates are ticks; one queue list

`queue-list`, `queue-day`.

- In "Into a queue" the plates of each profile are ticks, not one choice, so several can be picked at once,
  across profiles. The ticked plates become the variants of one row; on equal terms the one that gives
  more parts goes first. **[owner]**
- The queue is one list: the location's queues (Manual, Day, Night, The rest and any the farm made), then
  the printers' own queues. By default the location's Day queue. **[owner]**
- How many is in parts, and under the field the count splits into each profile's plates, as in the row
  editor ("Tabby 250: 4 × Wand handles x10 = 40, 16 h 40 min").
- The priority list is the row editor's (groups by their rows and new groups between them). A Manual queue
  has no priority field: the row goes first.

## 3. Manual queues of printers

`queue-printers`. The list holds "Manual queues of printers". Choosing it shows each profile's printers as
ticks beside its plates. **[owner]** Each ticked printer gets a row of its own, first in its own Manual
queue, with the ticked plates of its profile. A printer that is printing can be ticked; it takes the row
after its print. The count is for all the ticked printers together and splits equally between them
("Whiskers: 20 · 2 × Wand handles x10", "Luna: 20 · 3 × Wand handles x8 = 24"). **[my call, the owner
agreed]** The main button names the printers: "Put on 2 printers".

## 4. Colour

`queue-day`, `queue-printers`. A "Colour" line with "Change", which opens the row editor's colour rule
editor; by default any colour of the plate's material, with "The printer takes the plate only with a
matching spool loaded" under it. **[my call]** Drawn against no colour field at all (the colour changed
later on the queue screen); the owner told me to go on without choosing.
