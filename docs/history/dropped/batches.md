# Batches

Built in M2a (early November 2026), removed on 23 November 2026 by
[ADR 0021](../../adr/0021-queue-player-replaces-scheduler.md).

## What it was

An order had a total quantity and a batch size, and turned into demand for parts one batch at a time:
100 cat wand toys per box out of several thousand. A batch closed when the good count of every part
reached its quantity; the margin was planned surplus that the batch printed but did not wait for. The
scheduler could start on the next batch while prints still covered the current one, and a queue setting
chose the order of parts inside a batch, "balanced kits" or "part by part". Each print run allocated its
parts to batches of one order or several. The design is in
[`2026-10-31-m2a-catalog-design.md`](../../superpowers/specs/2026-10-31-m2a-catalog-design.md), sections 2.6 to 2.8 and 3.1 to 3.9.

## Why it went

Batches fed [stock](stock.md) and [the first scheduler](first-scheduler.md), and both went. Without
them a batch only split an order into pieces nobody looked at.

## What replaced it

An order's progress is the parts made by the runs of its rows, counted per part, and it is done when every
part it needs is made (rethink design, sections 8 and 9). The migration that dropped batches first wrote
each order's progress so far into the order. The tables `batches` and `batch_parts`, the columns
`orders.batch_size`, `orders.last_batch_number` and `print_run_allocations.batch_id`, and the permission
`batches.close` went.

## Text removed from the main spec

These statements of `docs/superpowers/specs/2026-10-25-farm-manager-design.md` were cut when the spec
was cleaned for the first public release. Numbers refer to that spec.

<details>
<summary>7 statements</summary>

> {3.9} **Order.** N products (or N loose parts) in a queue, with a priority, an optional deadline, a
> total quantity and a batch size. Example: 100 kits per box out of several thousand. An order turns into
> demand for parts, batch by batch.

> {3.11} **Print run.** One plate printed on one printer. It has a lifecycle (4.2), its own clear token,
> an ETA, a good/rejected count per part and an allocation: how many of each part go to which batch, of
> one order or several. Parts it allocates to no batch go to stock (4.3.18).

> {4.3.13} Batches are not strictly sequential. When prints in progress already cover the rest of batch k,
> the scheduler starts on batch k+1, so printers do not idle at the end of each batch.

> {4.3.14} A batch closes on its own when the good count of every part reaches the required quantity. The
> margin is planned surplus: it gets printed, but the batch does not wait for it to close.

> {11.3} M2, "queue and clear": parts, products, plates and orders with batches, margins and stock; queues
> with priority; file upload, the slicer endpoint, analysis, markers and distribution; plate cleared from
> the UI, bots, macros and service files; rejects, including `exclude_object`; repeat; farm-side pre-heat;
> reconciliation and recovery. It is split into M2a catalog, M2b files and printing, and M2c queues and
> their consequences; the catalog is designed in `2026-10-31-m2a-catalog-design.md` (12.4ar), files and
> printing in `2026-10-31-m2b-files-printing-design.md` (12.4av), queues and their consequences in
> `2026-11-07-m2c-queues-design.md`. M2c also brings runs that wait for the numbers of their rejects, a recount
> of a pile of parts, five service files with thumbnails drawn for each printer, the same outcomes in Telegram,
> and binding an external print to a plate.

> {C6} The order of parts within a batch is a queue setting, "balanced kits" or "part by part"; new queues
> default to balanced kits (4.3.7).

> {Q2} Batches: 4.3.13 to 4.3.15.

</details>
