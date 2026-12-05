# Features never used: a walk on the simulator (P31a)

Release plan P31a, release spec section 6. The live farm never used several features. This plan walks
each one a simulator can reach on a farm of its own, fixes what breaks, test first, and hides behind
"Experimental" what fails and is not worth fixing before the release, after asking the owner.

## The stand

Nothing here touches the live farm, a real printer or a real chat.

- A database of its own on the development PostgreSQL and a server on its own port, with the built web app.
- Four simulated printers (`MoonrakerSim`) on ports of their own: Whiskers, Mittens, Tom and Felix, with a
  small control endpoint to finish a print, pause it or take a printer off the network.
- The Telegram bot against `FakeTelegram` (it records whether a message went out without a sound) and the
  Google Chat bot against `pnpm dev:fake-chat`.
- A second database and server for the backup restore.

## The walk

| Feature | How |
|---|---|
| Print blocks with start confirmation | set a block window; the player starts nothing inside it; a start asks for confirmation and goes ahead once confirmed |
| Quiet hours | a window that covers now; a finished print arrives silent in Telegram; a hot-nozzle pause still rings |
| Kiosk | pair by QR link and by the 8-digit code; clear a plate from the kiosk; restart the server; the kiosk stays signed in |
| Google Chat bot | link a space and a person through the fake chat; every command and button |
| External schedulers | register one through the API; the queue and the forecast follow what it says |
| Colour rules on queue rows | a row with a rule; the player and a manual start pick the same printer and spool |
| Light modes | a shared light with each mode; it switches as the mode describes |
| Restoring a farm backup | a backup of the stand restored on the second server; counts compared |

Not walked here, since they need the owner or hardware: Google sign-in, `exclude_object` on a printer, a
cold pull, a bed measurement. Notifications were walked by P31b.

## Faults

For each fault: a failing test, the fix, the test passing, and a line in the walk table of the pull
request (feature, what I did, what I saw, fixed / hidden / left).

## Checks

The tests of the touched files, the typecheck of the touched packages and `pnpm typecheck` at the root
once; `pnpm i18n:extract` and `pnpm i18n:check` if messages change; `pnpm api:generate` if the API
changes; `pnpm docs:user --check` if `docs/user/` changes. The coordinator runs the full check.

## Outcome

Every row of the walk was done; nothing went behind "Experimental". Six faults were fixed, each with
a failing test first:

- a print block that asks for a person after it started the next print by itself;
- a pause right after a print began froze the printer's view and the server's shutdown;
- an outside scheduler's request answered 500 when a plate's print time had a fraction of a second;
- the dispatchers' feed of free printers answered 500 while a printer waited for its visit;
- after a restart, a bot gave a free-printer message to an older group of the same printers;
- the start dialog counted a print by hand for a row whose colour rule refused the loaded spool.

The pull request holds the walk table, the rows not walked and the small things left as they are.

## Departures

- The backup needs PostgreSQL 18's `pg_dump`, which the development machine lacks; the walk used the
  `postgres:18` image behind scripts on `PATH`, as the tests do, rather than the Docker stack.
- The kiosk was paired through the API, and the QR approval page in the browser; a screen showing the QR
  code itself was not walked.
