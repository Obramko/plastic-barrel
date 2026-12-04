# A price for a person's trip

Logged in the backlog as 12.4ap after the first scheduler's simulations (November 2026); closed on 5 December
2026 while the first public release was being prepared.

## What it was

The [first scheduler](first-scheduler.md) chose a plate by the idle hours it saved (rule 6.3 of its design).
It counted printer hours only, so it gladly took a shorter plate that ended before a shift did. In its
simulated farm with two shifts that cost one extra trip to the printers every two days and 10 to 15% more
clears than plain priority, for about the same printing hours. The idea was a setting that gave a trip its
price in idle hours: a plate that added a visit had to save more than that.

A first version of the price was built: the farm setting `visitCostMin` of
[`2026-11-16-visit-price-farm-plan.md`](../../superpowers/plans/done/2026-11-16-visit-price-farm-plan.md).
Migration `0124-remove-old-scheduler` dropped it with the rest of that scheduler.

## Why it went

It weighed a rule that no longer exists. The queue player has no idle-hour sum to trade a trip against: it
takes the first open queue and the first group that fits, then prefers the plate that ends in a visit already
planned, or nearest to one. Clearing several printers in one trip is built into that choice, and a person
orders the work in the queues.

## What replaced it

The player's preference for plates that end at a planned visit, and the visit tolerance that says how far
apart two prints may end and still be cleared in one visit (see the user guide's scheduler page).
