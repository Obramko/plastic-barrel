# A worktree has no private denylist

## What we tried

Agents committed from git worktrees, trusting the pre-commit check that scans staged changes for
private terms.

## What went wrong

`.private-terms` is local and gitignored, so a fresh worktree does not have it, and
`tools/private-terms/check.ts` treats a missing file as "nothing to check" and passes. A plan committed
this way nearly published a private place name that a test used as its time zone.

## What we do now

Copy `.private-terms` from the main checkout into a worktree before its first commit and run
`node tools/private-terms/check.ts --staged` again. Use neutral examples, such as `Europe/Paris` for a
time zone and cats for everything else.
