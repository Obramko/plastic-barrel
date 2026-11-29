# Stock

Built in M2a (early November 2026), removed on 23 November 2026 by
[ADR 0021](../../adr/0021-queue-player-replaces-scheduler.md).

## What it was

A counter of good parts that no batch had used yet, per part and filament, and a counter of complete kits
per product, both with a manual correction ("there are 10 spare cat wands"). Surplus from a plate went to
stock and the next batch took from it before asking for prints. Parts whose colour changed during a
print went to stock as mixed lots. Stock had its own pages, the permissions `stock.view` and
`stock.adjust`, the tables `stock_lots` and `stock_movements`, and a feature switch `stockFeature`.

## Why it went

Nobody used it. On a working farm its 846 movements held one manual correction; the system wrote all the
others for itself. It existed to tell the scheduler how much less to print, and that scheduler went too.

## What replaced it

Nothing. A plate may make more than its row still needs; the spare parts cover later rejects of that row
and count nowhere else (rethink design 8.3). See the lesson
[building before anyone uses it](../lessons/built-before-anyone-used-it.md).

## Text removed from the main spec

These statements of `docs/superpowers/specs/2026-10-25-farm-manager-design.md` were cut when the spec
was cleaned for the first public release. Numbers refer to that spec.

<details>
<summary>5 statements</summary>

> {3.10} **Stock.** A per-part counter of good parts that no batch has consumed yet, plus a per-product
> counter of complete kits. Overproduction is acceptable: surplus goes to stock, and the next batch takes
> from stock before it asks for prints. Both counters can be corrected by hand ("there are 10 spare cat
> wands"). Where the items came from does not matter; the counter only tells the scheduler how much less
> to print.

> {4.3.15} Stock is one pool per part, shared by all orders and queues. A batch reserves stock when it
> opens.

> {4.11.1} The catalog has screens for parts, products and plates. A part has a name, an optional picture
> (taken from a plate thumbnail) and its stock counter with manual correction.

> {4.11.2} A product has a name, an optional customer, BOM lines (part, quantity, margin) and a stock
> counter of complete kits with manual correction.

> {6.2c} Seeing production needs a permission of its own. `orders.view` shows orders, `queues.view`
> queues, `catalog.view` the catalog (parts, products, plates, filaments and customers), `stock.view`
> stock, `rejects.view` the "Needs details" list (print runs whose rejects wait for their numbers or for a
> check), and `presence.view` the schedules page with everyone's week. The permission that changes a thing
> also shows it: `orders.manage`, `queues.manage`, `catalog.manage`, `stock.adjust`, `prints.reject` and
> `presence.manage`. In the role editor the view box of such a role is ticked and locked, with a hint that
> the other permission includes it. The built-in `operator` has all six; `viewer` has all but
> `presence.view`. Without the permission the menu has no link to the page, and its address shows the page
> title and the permission it needs.

</details>
