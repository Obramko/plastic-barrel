# The longest variant of a row while people are here: design

Status: designed with the owner on 10 December 2026. It adds {7.3d} to the queue player of
`2026-11-23-scheduler-rethink-design.md` and changes nothing else in its rules. Decisions the owner
made are marked **[owner]**, calls this session made on its own **[my call]**.

## 1. Why

On the morning of 10 December two printers of the farm came free together at 08:41: Whiskers, a
slower printer, and Mittens. Their Day group held one row with three variants of the same laser mouse
plate: one, two or three mice. The candidates were ready at:

| | x1 | x2 | x3 |
|---|---|---|---|
| Whiskers | 11:12 | 13:19 | 15:41 |
| Mittens | 10:56 | 12:58 | 15:00 |

Rule 2 of {7.3} tries a window of the visit tolerance at each candidate's ready time. Every window
held both printers, so the smallest spread of their ends decided: 16 minutes for x1, 21 for x2 and 40
for x3. Both took x1. A minute later Tom and Luna came free. Only their x1 landed in the visit that the
first pair had just planned at 11:06, so rule 1 gave them x1 too.

People were there until 20:00, so x3 ending between 15:00 and 15:41 would also have been cleared.
Instead four printers printed one mouse each and needed a visit and a restart before noon. Every
restart costs the heating, a bed measurement before almost every plate on this farm, and about 20
minutes before the first layer. The size of a plate was no criterion anywhere in the player.

The owner's goal: fewer visits where possible, more printing between them.

## 2. Goals and non-goals

Goals:

- While people are here for the rest of the day, a printer takes the largest variant of a row that
  they will still clear today.
- A planned visit still comes first.
- Each decision says in its sentence that the longest variant won.

Non-goals:

- Any preference between different rows. Rows of one group keep the order and rules they have today.
- A setting to turn it off. **[my call]** The behaviour follows from presence the farm already knows;
  a switch nobody needs becomes a dead setting
  (`docs/history/lessons/half-built-leaves-dead-settings.md`).
- Changes to the forecast or the time bars. The forecast plays the same `decide`, so the bars show
  the longer plates by themselves.

Anti-goal: a short row starved for a long row of the same group. The simulation of section 5 shows
that a preference across rows does this.

## 3. History

Nothing like this was tried or dropped before. The two closest decisions are {7.3b} (25 November: a
long plate that ends while people are here counts as near as its nearest rival, so it is not starved
all day) and {7.3c} (9 December: among plates landing in visits, the printer's own wait decides).
Both came from the same cause as this one: geometry around visit times favoured short plates. The
first scheduler (`docs/history/dropped/first-scheduler.md`) weighed idle cost against priority in one
number and nobody could explain its starts; this design keeps one rule with one sentence.

## 4. The rule

{7.3d} A variant is **cleared today** when it is ready while someone is here, no later than today's
presence end (`presenceEnd`). When some of a row's variants for a printer are cleared today, the
longest of them stands for the row: the row's other variants drop out of the choice, the shorter ones
and those ready after people leave alike. **[owner]** Longest means the longest print, from the
print's start to its end. **[my call: cooling is idle, not printing]**

One exception: a variant that lands in a planned visit (rule 1) stays in, so a planned visit still
comes first. **[owner]** Among the variants of a row that land, the longest one cleared today stands
for the row, and the printer's wait of {7.3c} decides only between variants of equal length.
**[owner]**

Rows compete with each other as they do today: rule 2's windows, rule 3's distance to a visit and
rule 4's order are unchanged. **[owner, after the simulation]**

The rule applies in every place the player chooses: a single printer (rules 1, 3 and 4), the printers
of rule 1 ready together, and rule 2's windows, whose candidates are the variants left standing.

### Examples

The morning of section 1, people until 20:00: x1 and x2 drop out for both printers, since x3 is
cleared today. Rule 2 tries the x3 window: Mittens 15:00 and Whiskers 15:41 are 41 minutes apart and
the farm's tolerance is 45, so both take x3 with one visit at 15:41. Tom and Luna then land their x3 in
that visit by rule 1.

The same morning with people leaving at 15:30: Whiskers's x3 is ready at 15:41, after they leave, so it
is not cleared today. x2 is the longest variant cleared today for both printers; x1 and x3 drop out,
and both take x2.

Three printers free at 08:41, the third a slow one whose x3 is ready at 17:30: Whiskers and Mittens
share the x3 visit at 15:41, and the third takes its own x3 alone.

A planned visit at 11:06, Mittens free at 09:00, x1 ready at 11:10 lands in it, x3 ready at 15:20 lands
in nothing: x1 stays in by the exception and wins by rule 1. If x3 landed in a visit planned at
15:40, the longer x3 would win among the landing variants, although the printer waits 10 minutes for
it and none for x1.

At 19:00 with people leaving at 20:00, no variant is cleared today: nothing drops out and the rules
work as before, so the night's long plates are untouched.

## 5. Approaches and the simulation

The owner asked for a simulation of the ways to build it before choosing. It ran `playForward` with the
farm's own visit planner (`visitsFor`) for a week on a farm shaped like the owner's: three, two and
three printers of three profiles (and the four printers in Auto today), a start of 13 minutes plus a
bed measurement of about 8, tolerance 45 and interval 30, opening hours 8 to 20 on weekdays and 10 to
18 at weekends, and Weekend, Day and Night queues as the farm has them. Printers cleared in one visit
chose together, as {7.3a} makes them do live. People came late to visits: 60% by up to 15 minutes, 30%
by 15 to 45, 10% by 45 to 120, and the first morning visit 30 minutes more.

The ways compared:

- **Today's rules.**
- **A, across rows:** the longest variant cleared today wins among all candidates, and rule 2 ranks
  windows by the hours of printing one visit clears.
- **A within a row** (this design): the longest variant cleared today stands for its row only.
- **B, a filter:** each printer keeps only its single longest candidate cleared today, before any
  rule, so a short plate landing in a planned visit can lose.
- **C, one number:** hours of printing per new visit, where a plate joining a planned visit or the
  morning's first visit adds none.

With only the mouse bodies in the Day group, as on the live farm today:

| | print hours a day | visits a day | starts a day |
|---|---|---|---|
| 8 printers, today's rules | 101 | 3.7 | 28.8 |
| 8 printers, A within a row | 116 | 3.8 | 19.9 |
| 4 printers, today's rules | 52 | 3.9 | 14.8 |
| 4 printers, A within a row | 58 | 3.9 | 10.0 |

A across rows, B and C landed within a few hours of A within a row. The visits per day hardly change;
the gain is about 30% fewer restarts and 10 to 15% more printing. Lateness lowers every line but does
not change their order.

The farm's Day group also holds two rows of caps of about one to one and a half hours. With them in
the simulation, A across rows and B nearly stopped the caps: about 41 and 224 caps a day under today's
rules fell to between 1 and 26. A within a row kept the caps exactly as today's rules print them and
lengthened only the mouse bodies. C matched A across rows, because the Day queue's condition "ends
while people are here" hides what makes C different. The owner chose A within a row.

The simulation scripts are not part of this change.

## 6. Explanations

{12.1} gains one clause. A start whose row dropped a variant says so after its usual reason, and the
dropped variants are listed among the others with one of two new reasons: `shorter`, or
`ends_without_people` for a variant ready after people leave. **[owner; the second reason my call]**

| Rule | English | Ukrainian |
|---|---|---|
| planned visit | it ends at 15:30, in the visit at 15:40, the longest that lands in a visit | закінчиться о 15:30, в обхід о 15:40; найдовша з тих, що потрапляють в обхід |
| common end | it ends at 15:41, in one visit with Mittens at 15:41, the longest while people are here | закінчиться о 15:41, в один обхід о 15:41, як і Mittens; найдовша, поки люди на місці |
| nearest visit | it ends at 15:30, nearest the visit at 16:00, the longest while people are here | закінчиться о 15:30, найближче до обходу о 16:00; найдовша, поки люди на місці |
| order | it ends at 15:30, the longest while people are here | закінчиться о 15:30; найдовша, поки люди на місці |
| a lost variant | shorter | коротша |
| a lost variant ready after people leave | ends without people | закінчиться без людей |

The owner approved "the most printing for one visit" for rule 2 while windows were to be ranked by
hours. Within a row that ranking is no longer needed, so rule 2 uses the same clause as rules 3 and 4.
**[my call]**

A start whose rows dropped nothing keeps today's sentence. The time bars do not change.

## 7. Where it lives

- `packages/core/src/player/choose.ts`: the cleared-today test and the row's standing variant, used by
  `chooseOne` for landing and other candidates.
- `packages/core/src/player/player.ts`: `commonEnd` builds its windows from the variants left standing.
- `LostCandidate.why` gains `shorter` and `ends_without_people`; the API schema, the SDK, the web's sentences and the decision log
  follow. A start's sentence finds the clause from its others, so the decision needs no new field.
- `docs/user/{en,uk}/daily-work/scheduler.md`: the paragraph on how the player picks a plate.

## 8. Left to the builder

- The exact clause placement in the core English sentences of `explain.ts`, keeping them in step with
  the web's.
- Tests for every example of section 4, and that the shortcut of {7.6a} gives the same decisions.
