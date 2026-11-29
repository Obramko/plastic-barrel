# A scheduler nobody can explain

## What we tried

The first scheduler weighed idle time, priority, visits, spool swaps, deadlines, the hassle of a plate
and people's free hours, and reserved plates ahead. Each start that came out wrong got a new rule or a
new threshold.

## What went wrong

Its choices were not the ones a person would make, and nobody could say why it made them, including the
agent that wrote it. Rules in a strict order made it worse: priority came first, so a long night plate
of a lower-priority order could lose to short plates of a higher one, and Whiskers would finish at
midnight and stand idle until morning. The farm switched it off after three days (see
[the first scheduler](../dropped/first-scheduler.md)).

## What we do now

A scheduler decision that cannot be explained in one sentence a person understands counts as a failure,
even when it is a good one. The queue player decides little: the person's order of queues and rows
decides most, and conditions such as "ends without people" say what a rule in the code used to. Judge a
change to how prints are chosen by the idle time it leaves over a whole day and night and by how close
together printers finish, since one visit clears what ends together. Ask the owner for a threshold
instead of inventing one.
