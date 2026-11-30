# Half-built work leaves settings that do nothing

## What we tried

Large features landed in stages, and a stage that removed or postponed the code reading a value left
the value itself for "the next stage".

## What went wrong

An audit on 27 November 2026 found screens that promised more than the code did: nine bed level
settings that nothing read, a shortest spool change time nobody counted, a wait for the shift-end answer
that no longer waited, a colour mixing switch no check looked at, a mark next to the printer name that
always drew nothing "until stage 5" after stage 5 had shipped, and a spool advice block that was always
empty. Plans did not help find them: 79 of 83 had unticked steps, so the code was the only record.

## What we do now

A change that stops reading a setting or a field hides or removes it in the same pull request. A
comment such as "until stage 5" names a step of a plan that exists, and that step removes the comment.
An audit reads the code and the commits, not the plan's checkboxes.
