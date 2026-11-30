# Reservations ahead

Built in M3, removed on 23 November 2026 by [ADR 0021](../../adr/0021-queue-player-replaces-scheduler.md).

## What it was

The first scheduler reserved a plate for a printer that was still printing, so that printer would take it
when it came free. The printer page showed the reservation as "Likely next", and a setting
(`reservationMinSavingMin`) said how much idle time a reservation had to save. Reserved plate versions
were protected from storage cleanup on the printer.

## Why it went

Reservations were the largest source of decisions nobody could explain (scheduler rethink design 7.6). A
reservation made hours earlier decided a start long after its reasons had changed, and the farm page at
one point showed a reserved printer as idle.

## What replaced it

The player decides only for printers that are ready now and reserves nothing. What a busy printer takes
next comes from the forecast, played forward from the queues (rethink design 14.4a). Printer storage now
protects the plate versions the queues hold.
