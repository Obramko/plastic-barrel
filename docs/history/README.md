# History: what was dropped and what we learned

Check this list before you propose a new concept, a feature or a change of approach. If it was tried or
dropped, say so and say what is different now.

`dropped/` holds concepts that were built or designed and then removed: what each was, why it went, what
replaced it, and the text cut from the main spec. `lessons/` holds mistakes: what we tried, what went
wrong, what we do now. Decisions that undid something are also recorded as ADRs in `docs/adr/`.

## Dropped

| Entry | In one line |
|---|---|
| [The first scheduler](dropped/first-scheduler.md) | ranked plates by idle cost against priority; nobody could explain its starts; the queue player replaced it (ADR 0021) |
| [Shadow mode](dropped/shadow-mode.md) | the scheduler decided without starting and was compared with people; the switch is now Auto on or off |
| [Reservations ahead](dropped/reservations.md) | plates reserved for printers still printing; the player decides only for printers ready now |
| [Batches](dropped/batches.md) | orders split into batches of demand; progress now comes from the runs of an order's rows |
| [Stock](dropped/stock.md) | counters of spare parts and kits that nobody used; spare parts now only cover a row's rejects |
| [Queues of orders](dropped/orders-in-queues.md) | prioritised lists of orders shared by printers; replaced by queues of rows on locations and printers |
| [Colour mixing](dropped/colour-mixing.md) | a switch to let a print change colour at a runout; nothing read it |
| [Rounds](dropped/rounds.md) | the scheduler's own model of trips to the printers; planned visits replaced it (ADR 0017) |
| [A price for a person's trip](dropped/trip-price.md) | a visit's cost in idle hours for the first scheduler; the player prefers plates that end at a planned visit |
| [The contributor licence agreement](dropped/cla.md) | a licence grant before taking an issue; removed with the issue flow (ADR 0022) |
| [SQLite instead of PostgreSQL](dropped/sqlite.md) | a database without a server; closed, the code relies on PostgreSQL |
| [A customer portal](dropped/customer-portal.md) | customers following their orders; closed, not what the manager is for |
| [Two printers needing a check at once](dropped/unexplained-needs-check.md) | an investigation of a one-off latch; closed |
| [Renaming a part that failed once](dropped/part-rename-on-preview.md) | a one-off failure on the preview; not reproduced, closed |

## Lessons

| Entry | In one line |
|---|---|
| [A hard kill makes every printer need a check](lessons/hard-kill-latches-needs-check.md) | stop a server with SIGTERM |
| [Read the printer's own logs first](lessons/printer-logs-first.md) | `klippy.log` and `moonraker.log` before any conclusion about a real printer |
| [Firmware fixes are ticked, never detected](lessons/quirks-opt-in.md) | a quirk checkbox, never a guess from a macro name |
| [A scheduler nobody can explain](lessons/scheduler-nobody-can-explain.md) | one sentence per decision, or it is a failure |
| [A special case with rules of its own](lessons/special-case-with-its-own-rules.md) | ask what the ordinary print would do before writing a rule for an unusual one |
| [Built before anyone used it](lessons/built-before-anyone-used-it.md) | build what the farm needs now; look at the data before keeping a feature |
| [Half-built work leaves settings that do nothing](lessons/half-built-leaves-dead-settings.md) | remove a setting in the change that stops reading it |
| [Migration numbers are taken at pull request time](lessons/migration-numbers.md) | the next free number on `main`, no gaps |
| [A worktree has no private denylist](lessons/worktree-private-terms.md) | copy `.private-terms` before the first commit |
| [The simulator follows Klipper's source](lessons/simulator-from-klipper-source.md) | the simulator guessed that removing a profile cancels a pending save; Klipper keeps it |
| [`pkill -f` can kill the shell that runs it](lessons/pkill-matches-itself.md) | a call of its own, with the bracket trick |
| [No buttons for what the farm can see](lessons/no-buttons-for-known-facts.md) | infer from facts the farm records |
| [Chats are for running the farm](lessons/chats-are-for-running-the-farm.md) | a chat gets only what someone at the farm must act on now |
| [Plain Ukrainian, not literal translation](lessons/plain-ukrainian-terms.md) | the farm's words from the catalog, formal address |
