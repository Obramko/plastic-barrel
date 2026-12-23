# Teams: a named set of people for "Who is on shift"

Date: 2026-12-23. Status: designed with the owner on 2026-12-23, approved by the owner the same day.

## Why

The four conditions of **Who is on shift** list people one by one. At the Cat house Barsik, Murka and Sokil stay in
the evenings, so every queue about the evening names all three. When Luna starts staying too, someone has to find
and change each of those queues.

A **team** (uk **Команда**) is a named set of people. A condition takes "Evening" in place of the three names, and
a change to the team reaches every queue that uses it. The idea stands under "Later" in
`2026-12-02-queue-who-is-on-shift-design.md` (owner, 2026-12-03). `docs/history/` has nothing on it.

## Goals

- A condition of **Who is on shift** can name teams, people or both.
- Changing a team changes what its queues let through from the next decision on.
- The sentences that explain a queue name the team, and still name the person who made the condition fail.

## Non-goals

- Rights. A team gives nobody a permission; roles do that.
- Hours. A team says who its people are; the calendar says when they are here.
- Teams anywhere else. The web app has no other place that lists people one by one. The API of print blocks and
  the clearing hold can take a list of people, but no screen offers it.
- Teams inside teams, and teams per location. A team belongs to the farm, as accounts do.

## Anti-goals

- A queue that opens to everyone by accident because its team went away or lost its people.

## The team

A team has a name, 1 to 60 characters, unique whatever the case, and 1 to 100 people. A team without people cannot
be saved: **None of these people** with nobody in the list would let every plate through.

A person whose account is removed stays in the team, shown greyed with "no account", and is never here. This is
what a condition does with such a person today.

A condition's people are the people it names plus the people of its teams, each once. Everything else about the four
conditions stays: the moment they look at, unnamed working hours, NOT.

Example: **Only these people**: team Evening, Luna. A plate of Whiskers is ready at 20:30, when Barsik and Luna are
here: it passes. If Ginger is here too, it waits.

## Where it shows

`docs/design/teams/screens.uk.png` is a drawing of the screens below.

### Calendar, People

A section **Teams** stands under **People and their weeks**. Each row has the team's name, how many queues use it,
its people with their calendar colours, and **Change**. **New team** is at the end. Someone who may not manage teams
sees the rows without the buttons, and no section while there are no teams.

The dialog of a team has its name and the farm's people to tick. For a team that queues use, it names the queues and
says they follow the change at once. **Delete** is in this dialog.

### Deleting a team

The team's people take its place in every condition that names it, so the queues decide as they did (owner,
2026-12-23). The question before it names the queues and the people. Deletion and replacement are one transaction.

### The queue dialog

The people field of a condition also offers teams, in a section above the people. A team is a chip with its name and
the number of its people. A condition with a team and no person has a value and can be saved.

### The sentences

A team reads as "team Evening" (uk «команда Вечірня») and counts as one name.

- The queue's line: "only team Evening, Luna".
- Passed over: "Evening work: no plate is ready while only team Evening is here; Ginger is here at 20:30."
- Passed over: "Evening work: none of team Evening is here when a plate is ready at 20:30."

A stored decision keeps the teams as they were when it was made, so an old line does not change with the team.

## Data and API

- Tables `teams` (id, name, created_at) and `team_people` (team_id, user_id). As with the people of a condition,
  `user_id` has no foreign key, so a removed account stays.
- A who-is-on-shift condition takes an optional `teamIds: string[]` beside `userIds`. Stored trees need no change.
  At least one of the two lists has someone in it.
- A queue in the API carries `teams`: the teams its conditions name, with name and `userIds`. A passed-over queue's
  `tried` carries the same.
- `GET /api/teams` gives the teams with the queues that use them; `POST /api/teams`, `PATCH /api/teams/{id}` and
  `DELETE /api/teams/{id}` change them. A taken name is 409 `team_exists`; a condition that names an unknown team is
  400 `unknown_team`.
- An outside scheduler gets each condition with its teams already turned into `userIds`, so one written before
  teams still decides correctly.
- After a team changes or is deleted, the farm announces each queue that uses it as changed. The player and open
  pages then read it again, as after a change to the queue itself.

## Who may change teams

A new permission, `teams.manage`, held by the admin and the manager by default. It includes seeing the calendar.
Whoever may change a queue's conditions may put a team in them.

## Approaches

1. **The condition keeps the team's id, and the queue is read with its teams (chosen).** One place holds the list,
   and the player checks what it checks now.
2. **Copy the people into the queues on every change of the team.** The player needs no change, but the queue
   loses the team's name, and a copy can fall behind.
3. **Use roles as the sets.** Nothing new to manage, but "who stays in the evening" would then also decide what a
   person may do.

## User documentation

`docs/user/{en,uk}/daily-work/queues.md` (teams in **Who is on shift**) and `presence.md` (the **Teams** section),
with shots of the section and of a condition with a team.

## Decided by the owner

- The name: **Team**, **Команда**. "Crew" was chosen first and changed; "group" already has four meanings here.
- Teams live in the calendar beside the people, not on the **Access** page.
- Deleting a team writes its people into the queues.

## Decided by the design session, not by the owner

- A team has at least one person and belongs to the whole farm.
- Teams and people mix in one condition.
- The permission of its own, and that the manager has it.
- A removed account stays in a team.
- An outside scheduler gets people, not teams.
- Old decisions keep the team as it was.
