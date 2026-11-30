# Built before anyone used it

## What we tried

Stock and batches were designed and built in full before the farm worked with orders that way: counters
per part and filament, mixed lots, manual corrections, pages and permissions.

## What went wrong

In the weeks it ran on a working farm, stock recorded 846 movements and one of them was a person's
correction; the system wrote the rest for itself. The code cost tests, migrations and screens, and
other features had to respect it until it was removed (see [stock](../dropped/stock.md)).

## What we do now

Build the smallest thing the farm needs now and grow it from what people do with it. Before keeping a
feature through a redesign, look at its data: who wrote it, and whether a person ever did.
