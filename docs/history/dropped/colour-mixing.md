# Colour mixing

Designed in M2a (early November 2026); the switch was removed by migration 0136 on 27 November 2026.

## What it was

Each colour rule of an order, and later of a queue row, had a mixing switch. With mixing on, a print could
start on one allowed colour and go on with another when the spool ran out; parts printed that way went to
[stock](stock.md) as mixed lots that only orders allowing mixing would take. With mixing off, a black
print could move from one black filament to another but not to blue. See
[`2026-10-31-m2a-catalog-design.md`](../../superpowers/specs/2026-10-31-m2a-catalog-design.md), decisions 4 to 6.

## Why it went

No check ever read the switch, and the mixed lots lived in stock, which went first. Migration
`0136-unread-fields` dropped the column together with two settings nothing read.

## What replaced it

A colour rule says which filaments a part may be printed in. The player and the start dialog check the
loaded spools against it, and the player never swaps a spool.
