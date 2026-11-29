# A hard kill makes every printer need a check

## What we tried

Agents stopped a development server with their tool's "stop task" button, which kills the process at
once, and started it again.

## What went wrong

The server records a clean shutdown when it gets SIGTERM. Killed hard, it never does, so on the next
start `FarmRuntime.start` sees an unclean run and latches "Needs a check: the server stopped
unexpectedly" on every printer. On a server that talks to real printers, a person then has to confirm
each one by hand while they are printing fine, and stops trusting the latch.

## What we do now

Stop a server with SIGTERM to the Node process that listens on its port: find it with
`ss -ltnp 'sport = :18080'` and run `kill -TERM <pid>`, then wait for the port to close. A hard kill is
fine only for a scratch server on simulated printers. Since F190 a clean restart leaves an unchanged
printer unlatched; a hard kill still latches.
