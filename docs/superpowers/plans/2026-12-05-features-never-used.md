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
