# The first scheduler

Built in M3 (late October to mid November 2026), removed on 23 November 2026 by
[ADR 0021](../../adr/0021-queue-player-replaces-scheduler.md).

## What it was

A scheduler that ranked every plate that could go on a free printer. For each candidate it estimated
the idle time until someone could clear the plate, added the wait for a spool change and the idle time
of the plate likely to follow, and weighed that against queue and order priority: a lower-priority
plate could jump ahead only if it saved at least N hours of idle time (2 by default). On top of that it
looked one step ahead, preferred plates that fit the remaining demand of an order, put an order that
would miss its deadline above every priority, planned each start from the printer's earliest power
slot, and let a farm setting decide how a predicted runout weighed. People had a "hassle" value per
plate and "free hours" in their week, the scheduler could take person picks, planned spool swaps,
warned about deadlines and kept its own decision log. Later additions were a price for a visit and a
plan for the whole farm, a quality simulation over a typical week, and a replay of the farm's real
print history.

The design is [`2026-10-28-scheduler-design.md`](../../superpowers/specs/2026-10-28-scheduler-design.md); the build
plan is [`2026-10-30-m3-scheduler.md`](../../superpowers/plans/done/2026-10-30-m3-scheduler.md), and the visit price and
farm plan are in [`2026-11-16-visit-price-farm-plan.md`](../../superpowers/plans/done/2026-11-16-visit-price-farm-plan.md).

## Why it went

On its first days in charge, 16 and 17 November 2026, the farm switched it between on and shadow
twelve times, and on 19 November it was switched off. Its starts were not the ones a person would make,
and nobody could say why it made them, the agent that wrote it included. It tried to cover every case
with a rule of its own, so each new rule made the next decision harder to explain.
Laying out plates by hand turned out simpler than correcting it.

## What replaced it

The queue player ([`2026-11-23-scheduler-rethink-design.md`](../../superpowers/specs/2026-11-23-scheduler-rethink-design.md)).
A person orders the work in queues with conditions, the player takes the first open queue and the first
group that fits, and it explains every decision in one sentence. Deadlines became information and a
"Late" mark on the order; the runout rule became the queue condition "spool lasts until people come";
the decision log became the player's own decisions (`player_decisions`). Planned visits, presence,
print blocks, the power budget, pre-heat and runout advice were not the scheduler and stayed.

See also [shadow mode](shadow-mode.md), [reservations](reservations.md), [batches](batches.md),
[stock](stock.md) and the lesson [a scheduler nobody can explain](../lessons/scheduler-nobody-can-explain.md).

## Text removed from the main spec

These statements of `docs/superpowers/specs/2026-10-25-farm-manager-design.md` were cut when the spec
was cleaned for the first public release. Numbers refer to that spec.

<details>
<summary>19 statements</summary>

> {3.13} **Operator schedule.** When each person is at a location: a weekly schedule, date exceptions and
> announced changes ("leaving now", "nobody tomorrow"). Together they give each person's stretches of
> presence, from which visits follow. A day can be flagged "avoid runouts".

> {4.3.1} Candidates. When a printer becomes available, the candidates are plates that yield a part an
> order with remaining demand in an open batch needs, where that order comes from a queue this printer
> serves, that match the printer's tags, nozzle and loaded filament, and pass every guard. Batches open and close as described in 4.3.13 to
> 4.3.15.

> {4.3.2} Idle cost. For each candidate the scheduler computes the expected idle time: from the plate's
> predicted end until the visit at which someone can clear it, plus the wait for a spool swap when the
> spool runs out mid-print, plus the idle time of the plate likely to follow (4.3.5). Waiting for power
> and time inside a print block do not count. A print that ends after the known visits idles until the
> next time someone is scheduled, never zero.

> {4.3.3} Priority against idle time. Priority decides by default: queue priority first, then order
> priority. A lower-priority candidate may go first only if it saves at least N hours of idle time. N is
> a setting on the equipment scale (farm, location, place, printer; ADR 0013), with a default of 2 hours.
> Delay is measured at the visit that clears the higher-priority parts: a lower-priority plate may go
> first for free when they still reach the same visit. A second setting chooses whether each step down
> the list pays N on its own or the cheapest candidate that saves N against the top one wins. An order
> whose forecast misses its deadline moves above all priorities, and only another such order can replace
> it; otherwise a low-priority queue with an urgent deadline would never run. A plate that serves several
> orders ranks as 4.3.18 says.

> {4.3.5} One-step lookahead. A short plate now wins when it lets a long plate start before the last visit
> of the day. With closing at 23:00 and opening at 08:00, a 2-hour plate at 20:00 followed by a 10-hour
> plate at 22:00 beats a 3¼-hour plate that ends at 23:15 and then idles all night.

> {4.3.6} Overproduction. The scheduler prefers plates whose output fits the remaining demand of the
> orders they serve, and uses a larger plate when nothing else closes the gap. The surplus goes to stock.

> {4.3.7} Order of parts within a batch is a queue setting. "Balanced kits" prefers plates that move
> complete kits forward, so the farm does not print every clip before the first handle. "Part by part"
> finishes one part type first, for example several days of large parts and then half a day of small lids.
> New queues default to balanced kits. (C6)

> {4.3.8} Explanations. The scheduler records every decision with its reason, and the UI shows a wait
> reason on every waiting printer and order. Examples: "skipped order X (priority 1): would end at 23:15
> and idle 8 h 45 min", "waiting for a power slot in source A", "awaiting plate clear", "no loaded filament
> matches".

> {4.3.9} Strategy interface. The selection rule sits behind an interface, so a smarter optimiser can
> replace it later.

> {4.3.10} Out of scope for now: fair-share between queues and a starvation guard.

> {4.3.16} Printers that finish in the same visit should, where possible, print the same part, so the
> operator can drop everything into one box instead of sorting.

> {4.3.18} Plates for several orders. People print in kits: one cat wand handle and one scratching post
> base on one bed, often for different products and orders. One print of such a plate serves every order
> that needs its parts. The owner settled this on 2 November 2026 (Q6).
> 
> - When a print is created, its parts are allocated. Orders from the queues the printer serves come
>   first, then the other orders of the farm. Within each group, orders whose deadline is at risk come
>   first, then queue priority, order priority and the order's age, the order in which batches take
>   stock (4.3.15). A part may split: two of six A clips go to the cat wands, four to another order. An
>   order gets only the parts its colour rules accept (M2a design). Parts no order needs go to stock.
> - While the print runs, its allocation lowers the demand of every order in it, so no other printer
>   prints those parts again. The allocation is fixed when the run is created; when its parts land, a
>   finished batch passes them on as M2a 3.4 says.
> - Only orders from the printer's queues make a plate a candidate. A plate ranks by the highest
>   priority among those of them it serves.
> - When an order's forecast misses its deadline, a plate whose every part goes to orders at risk ranks
>   above a plate that spends part of its bed on other orders. So when a sliced plate with only the parts
>   the late order needs fits the printer, the scheduler takes it to make the deadline, and combined
>   plates rank lower. A combined plate that also serves the late order may still go first when it
>   saves the idle-time threshold of 4.3.3, like any step down in priority.
> 
> The scheduler design works this out in its section 9.

> {4.4.6} The scheduler plans every candidate from the printer's earliest power slot, so a staggered start
> moves the print's end, its visit and its idle time (scheduler design, section 7).

> {4.5.8} The maximum acceptable idle time after a runout is configurable. On days flagged "avoid runouts",
> the advice is to change the spool in advance. The operator decides; nothing is blocked. When the
> scheduler picks a plate, a farm setting decides how a predicted runout weighs: as idle time like any
> other (product first, the default), or as a last resort when nobody is there to swap the spool (spool
> timing first). A day flagged "avoid runouts" switches the second on for that day (scheduler design
> 8.3).

> {8.5} A scheduler quality simulation replays a typical week and measures idle hours, the number of
> visits and the number of spool stubs. CI fails when these numbers get worse than the recorded
> thresholds.

> {8.6} The same simulation can replay the owner's real print history. That data stays in a gitignored
> directory and is never committed.

> {11.4} M3, "smart scheduler", as the scheduler design (`2026-10-28-scheduler-design.md`) describes:
> schedules and presence with announced changes; visits and the visit forecast for the overview and the
> bots; the idle-versus-priority rule with lookahead, deadline forecast and explanations; the order of
> parts within a batch, balanced kits or part by part (4.3.7); print blocks with start confirmation and
> their warnings; the power budget; spools through Spoolman ("spool replaced", runout advice and the
> runout setting); the settings cascade it needs (ADR 0013); the scheduler simulation on real history.

> {13.2} Details of the idle cost function and the lookahead implementation, within the rules of 4.3.

> {Q3} Deadlines: 4.3.3.

</details>
