# Migration numbers are taken at pull request time

## What we tried

Parallel branches were given migration numbers up front: 0106, 0107, 0108 and 0110.

## What went wrong

Migrations run strictly in order (Kysely, no unordered migrations), so a deployed 0108 makes a later
0107 fail on that database. The pull requests opened in another order than their numbers, and two had
to renumber at merge time.

## What we do now

A branch takes the next free number on `main` when it opens its pull request, with no gaps, and checks
again right before merging.
