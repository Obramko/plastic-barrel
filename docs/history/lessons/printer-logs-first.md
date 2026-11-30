# Read the printer's own logs first

## What we tried

A bug on a real printer was investigated from the manager's side only: its log, its database and the
events it recorded. The cause could not be found and was guessed.

## What went wrong

The printer's `klippy.log` answered it at once: a second bed heater on Tabby had stayed at its target,
and nothing the manager records shows that.

## What we do now

For any bug on a real printer, fetch the printer's `klippy.log` and `moonraker.log` read-only through
Moonraker first (`/server/files/logs/klippy.log`, with a `Range: bytes=-6000000` header for the tail).
Keep the API key in a script and never print it. The `Stats` lines carry every heater's `target=`, and
`Traceback` blocks carry the real error. Say which logs were read.
