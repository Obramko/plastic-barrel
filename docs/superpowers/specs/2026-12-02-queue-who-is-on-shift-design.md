# A queue condition: who is on shift

Date: 2026-12-02. Status: approved by the owner on 2026-12-03. No plan and no code yet.

## Why

Some evenings the people who stay at the farm find certain products awkward to clear. The owner wants to give
them other work. Today a queue cannot tell who will be there: "While someone is here", "Without people" and
"Spool lasts until people come" merge the presence of everyone into one "someone is here"
(`windowsOf` in `packages/core/src/visits/visits.ts`, `passes` in `packages/core/src/player/candidates.ts`).

The owner lays out the queues, for example a queue "Barsik's evening" above **Day** whose plates
pass only when Barsik is alone at the farm. This design adds the condition and leaves the layout to the owner.

`docs/history/` has nothing on conditions about particular people, so this was not tried before. Groups of people
do not exist in the farm: the "Night shift" in the notification settings is a chat group, not a set of people.

## Goals

- A queue condition on which people are at the location when a plate is ready to be cleared.
- Four kinds of it, any of them at once, all of them holding together.
- The decision log, the "Next from the queues" panel and the forecast explain a plate that waits for a person in
  one sentence, as they explain the other conditions.

## Non-goals

- Conditions joined by OR, or groups of conditions (see "Later").
- Skills or groups of people ("who can clear scratching posts"). The owner asked for people; groups come later
  (see "Later").
- Changing who gets the visit calls or the reminders.
- Advice on how to lay out the queues.

## Anti-goals

- A wait nobody can explain. Every plate passed over by this condition gets a sentence that names the people
  line that failed and who is there at that moment (lesson "A scheduler nobody can explain").
- A queue that opens to everyone by accident. A person who can no longer be at the farm never makes a line pass
  that names them (see "People who leave the farm").

## The condition

The queue dialog gets a section **Who is on shift** with four fixed lines. Each line is a field of people. An
empty field means the line is off. A plate passes when every filled line passes.

Let *here* be the set of people at the location at the moment described under "The moment", and *L* the people
of a line.

| Line (en) | Line (uk) | Under the name (en / uk) | Passes when |
|---|---|---|---|
| **Only these people** | **Лише ці люди** | and nobody else / і більше нікого | *here* is not empty, every person in *here* is in *L*, and no unnamed hours (below) cover the moment |
| **Not only these people** | **Не лише ці люди** | someone else is here too / є ще хтось, крім них | someone in *here* is not in *L*, or unnamed hours cover the moment |
| **Someone of these people** | **Хтось із цих людей** | others do not matter / інші не заважають | at least one person of *L* is in *here* |
| **None of these people** | **Нікого з цих людей** | (none) | no person of *L* is in *here* |

The owner's examples, with Barsik, Murka and Sokil at the Cat house:

- "Only Barsik is on shift": **Only these people**: Barsik. Luna's plate is ready at 20:30. If only Barsik is there
  then, it passes; if Murka stays late too, it waits.
- "Barsik and someone else": **Someone of these people**: Barsik, plus **Not only these people**: Barsik.
- "Murka is not on shift": **None of these people**: Murka.

Each kind appears once per queue. Two lists of the same kind are rare enough to wait for the AND/OR work.

### Unnamed hours

A location's working hours stand for nobody in particular: **Someone is always there** always, **Someone may be
there** on a day nobody set their own hours (presence spec, location hours mode spec). In the code they are
presence with `userId` null. They count as one unknown person: **Only these people** fails while they cover the
moment, **Not only these people** passes, and the other two lines ignore them.

### The moment

The condition looks at the moment the plate can be taken off: its end plus the printer's cooling (`readyAt` in
`candidates.ts`). That is the moment "While someone is here" already looks at, and the person there is the one who
clears the plate.

- *here* is everyone whose presence holds that moment: their week, an exception, **Staying until…**, **Dropping
  by…**, the answer to "Until when are you staying today?".
- If nobody is there at that moment, *here* is the people at the start of the next window of presence, since they
  clear it. A plate of Luna ready at 03:00 is cleared by whoever comes first in the morning.
- If no presence is known ahead, *here* is empty: **Only these people** and **Someone of these people** fail,
  **Not only these people** fails, **None of these people** passes.

A break is an absence like any other: a plate ready during Barsik's break, with nobody else there, is cleared by
whoever comes next, which is usually Barsik after his break.

### With the other conditions

The new lines are one more condition, held together with the others, as all conditions are now. The usual pair is
**While someone is here** and **Only these people**: Barsik.

## Where it shows

### The queue dialog

The section **Who is on shift** comes after **Window**, as in variant B of
`docs/design/queue-who-is-on-shift/dialog.uk.1440.png`. Each line has its name and the short line under it on the
left and a field of people on the right; on a phone the field goes under the name. A field shows the chosen people
as chips with each person's colour from the calendar, and **Off** (uk «Не діє») while empty. The hint under the
section: "Looks at who will be here when the plate can be taken off. A plate passes when every filled line holds."

The people to choose from are the farm's accounts that can have presence, sorted by name.

### The queue's line on the Queues page

The conditions line under a queue's name (`queueText.ts`) names the filled lines after the others, such as "Ends
while someone is here · only Barsik" and "someone of Barsik · not only Barsik · none of Murka". A list of more
than two people shows the first two and "+2".

### Decisions, the "Next from the queues" panel and the forecast

A queue passed over by this condition gets a sentence of its own in `explain.ts`, naming the first line that failed
and who is there:

- "Barsik's evening: no plate is ready while only Barsik is here; Murka is here at 20:30."
- "Barsik's evening: Barsik is not here when a plate is ready at 20:30."
- "Day: Murka is here when a plate is ready at 20:30."

The forecast and the time bars play the same rule forward with each person's presence, so a plate that waits for
Barsik's evening shows where it really starts. That needs the presence per person, not only the merged windows, in
`DecideLocation` and in the forecast's view of each location.

### The bots

No new messages. Wherever a bot repeats the player's reasons, it repeats the new sentence.

### The API

A queue carries the four lists as user ids in the queue API and the SDK, readable by outside schedulers (scheduler
switch spec), and writable through the same `PATCH /api/queues/{id}` as the other conditions.

### Who may set it

The same people who may change a queue's other conditions: `queues.manage` on a location's queue, `prints.start`
on a printer's own queue.

## People who leave the farm

A person whose account is removed or switched off stays in the lists, shown greyed with "no account", and is never
*here*. **Only these people** with only that person then never passes, so the queue closes instead of opening to
everyone. An admin takes the person out of the list by hand.

## Approaches

1. **Four fixed lines (chosen, variant B).** Every kind is visible with its meaning; an empty field is off. Each
   kind once per queue. The owner chose it because the lines plainly all hold together.
2. **Rows added one by one, each with a kind and people (variant A).** More compact and allows a kind twice, but
   the owner could not tell whether the rows were joined by AND or OR.
3. **Groups or skills of people.** A list per skill ("clears scratching posts") reused across queues. Not what
   the owner asked for, and the farm has no groups of people to build on.

On which queue the condition goes was left to the owner: the condition is general, and the owner lays out the queues.

## Mockups

`docs/design/queue-who-is-on-shift/`: the dialog in Ukrainian at 1440 and 390, variants A and B, with the new
section outlined. The owner chose B on 2026-12-02. The English render and the Review checklist on the built
screen belong to the build.

## User documentation

`docs/user/{en,uk}/daily-work/queues.md`: a line for each kind in the "Conditions" table, the moment and the
unnamed hours in a paragraph with the Barsik example, and the dialog's new section. The shots that show the
queue dialog, if any, are retaken.

## Left to the builder

- The storage: a table of (queue, kind, person) rows or a column per kind, with `describeTable` either way.
- How the presence per person reaches the player and the forecast.
- The exact Ukrainian of the sentences, from the catalog's terms.

## Later

- Several conditions and groups of conditions joined by AND or OR (owner, 2026-12-02). This design keeps one AND
  over the four lines and over the other conditions; the AND/OR work would replace that with groups.
- Groups of people (owner, 2026-12-03): a named set of people, such as "Evening staff", that a line of **Who is on
  shift** can take in place of listing each person. Changing the group then changes every queue that uses it. Built as teams: `2026-12-23-teams-design.md`.

## Decided by the design session, not by the owner

- The moment is when the plate can be taken off, and nobody there means the next people to come.
- Unnamed working hours count as one unknown person.
- "Not only these people" means someone outside the list is here; it does not require the listed people.
- Each kind once per queue.
- A person who left stays in the lists and is never here.
- The section sits after **Window** in the dialog.
- Who may set it follows the other conditions.
- The wording of the line names, the hint and the sentences.
