# A special case with rules of its own

## What we tried

A file with an `M808` loop prints its plate several times. The first build made it one long print that
counted passes: the scheduler fixed how many passes the row needed at the start, checked the target after
each pass, and ended the loop when the row had enough.

## What went wrong

Every rule of the scheduler needed a second version for such a print. A row removed or an order cancelled
in the middle stopped the check, so the file went on to its last pass for nobody. A print block, a plate
from a higher queue or a condition that stopped holding did nothing until the whole file ended. History,
the schedule, rejects and rows each had to know what a pass was. The owner asked what the ordinary
scheduler would have done in each case, and every answer was already in the code.

## What we do now

Before writing a rule for an unusual print, ask what the farm does with the ordinary ones it stands for.
Four passes are four starts of the same plate, so each pass is a print run, and the scheduler decides
about the next pass as it decides about a free printer. What is left for the special case is what differs:
nobody clears the bed between passes, and the printer has to be told to stop repeating. Test it by
playing the same farm twice, with ordinary prints and with a loop, and comparing the starts.
