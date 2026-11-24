# The simple player: the owner's decisions

The screens of stage 5 of the scheduler rethink (`docs/superpowers/specs/2026-11-23-scheduler-rethink-design.md`,
sections 11.4, 12 and 14.4), walked through with the owner on 24 November 2026, one question at a time. Each
frame is `<id>.<en|uk>.<1440|390>.png` and shows both options the owner chose between, A on the left and B on
the right, with the change outlined. They are static prototypes drawn with the app's components and tokens,
not the app itself; where a picture and the spec disagree, the spec is right. Data is cats and cat toys:
printers Whiskers, Mittens, Tom and Luna, wand handles, feather clips, a laser mouse, a scratching post.

## 1. The scheduler switch

`switch`. The farm page's header holds the switch: Off and Simple player, with who switched and when.

- Pressing "Simple player" asks first (A): "Switch on the simple player?" names what each free printer in
  auto starts at once ("Whiskers: Wand handles x10 from Day") and the printers in manual it leaves alone.
  Switching off takes effect at once. **[owner]**
- Someone without `scheduler.mode`, and a kiosk, sees a line "Scheduler: Simple player" while it runs and
  nothing while it is off.

## 2. The tile of a printer in auto

`tile`. While the player runs, the tile of a printer in auto says what it takes next and from which queue on
its third line (A): "Next: Feather clips x24 · Day", in place of the plate on its bed, which stays on the
printer page. A printer that would start nothing says why in a few words ("Nothing for its white PLA"). A
printer in manual keeps its tile as it was. **[owner]**

## 3. The panel on the printer page

`panel`. The "Next print" panel of the Overview tab says, above what the player would take next, why the
plate on the bed is there (B): "Why this plate · 12:27 — Took Wand handles x10 from Day: it ends at 16:40 with
Mittens, in the visit at 16:45", from the decision log, with a link to all of this printer's decisions. For a
printer that prints, "next" is what it would take if it were free now. **[owner]**

## 4. The decision log

`log`. A page under Production > Scheduler, next to Print blocks, for whoever may see the queues. It shows
everything (A): starts, starts that wait for a person, starts the server's check dropped and the changes of
why a printer stood idle, newest first, by day, for 30 days, with a printer filter. "Why" folds out the
queues passed over and the plates that lost. **[owner]**

## 5. The next row on the Print tab

`next`. Under "Next from the queues", one sentence on why, then the queues passed over as small lines under
it (B), as on the printer page and in the log. **[owner]**
