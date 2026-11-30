# Queues of orders

Designed in M2c on 7 November 2026, removed on 23 November 2026 by
[ADR 0021](../../adr/0021-queue-player-replaces-scheduler.md).

## What it was

A queue was a prioritised list of orders. Queues and printers were many to many, an order sat in one queue
with a priority, and the farm had one queue, "Main", that every new printer joined. The design is
[`2026-11-07-m2c-queues-design.md`](../../superpowers/specs/2026-11-07-m2c-queues-design.md).

## Why it went

These queues only grouped orders for [the first scheduler](first-scheduler.md). They did not say what a
printer should print next, which is what a person needed to lay out.

## What replaced it

Queues of rows on locations and printers, with conditions, walked in an order a person sets (main spec
3.4, 4.3.19). An order puts what it still needs into a queue with "Put into queue". Orders lost their
queue and their priority; the "Main" queue went, and every location got Manual, Day, Night and The rest.

## Text removed from the main spec

These statements of `docs/superpowers/specs/2026-10-25-farm-manager-design.md` were cut when the spec
was cleaned for the first public release. Numbers refer to that spec.

<details>
<summary>2 statements</summary>

> {3.4} **Queue.** A prioritised list of orders. Queues and printers are many-to-many: several printers
> serve a queue, and a printer may serve several queues. Typical queues follow a printer group or a
> customer.

> {4.11.5} An order is created from a product or a part, with a quantity, a batch size, a queue, a
> priority and an optional deadline.

</details>
