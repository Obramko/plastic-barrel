# 0015. Camera lights follow leases; a printer's lights come from its model, profile and printer

Status: Accepted · Date: 2026-10-31 · Spec: 4.9.4; camera light design

## Context

A camera shows little when the printer stands in the dark. The farm should switch on the light of a camera
while someone looks at it, and switch it off when nobody does. Three questions followed from that.

Where does a light belong? Most printers of one model have the same lights: a case light on a pin, a
Klipper LED. Storing a copy of each light on each printer means a change to the model has to update every
printer. A few lights serve several printers, such as a lamp over a table, and those need one record.

Who holds the light on? Clients of many kinds need a picture, from a browser tab to a script. None of
them should own the light, and a client that disappears must not leave it on.

Who decides auto mode? The person and the printer can both set it. A person's own choice should win, and
ADR 0013 covers that only if it has a scale for the light settings.

## Decision

- A printer's own lights are described on its model, its profile and the printer itself. The manager works
  them out when they are used, along that chain, and never stores them once per printer. A change to a model
  reaches every printer of that model at once. A shared light, one physical light that serves several
  printers, is a real record that names the printers it serves.
- Auto mode follows leases. A client holds a lease while a camera is in its view and renews it every 15
  seconds. The server ends a lease that has gone 45 seconds without a renewal, and ends it when the holder's
  idle limit passes. A light stays on while at least one lease is alive. Leases and the on or off state live
  in the server's memory. A shared store for a cluster is in the backlog.
- ADR 0013 gets a new scale, `light`: farm, model, profile, printer, user. A person's own value wins over the
  printer's in both directions, so a person can turn auto on where the printer has it off, and off where the
  printer has it on. `lightAuto` and `lightIdleMin` use this scale. The other light settings stay on the
  existing `catalog` scale.

Every command to a light goes through the one write guard of the Moonraker adapter. The guard builds each
line from typed steps and accepts only the names the printer lists. WLED lights over HTTP use their own
client, which sends the two requests the driver needs and nothing else. That client allows private IPv4
networks only and checks the address again when the socket connects, so a changed DNS answer cannot get
past the check. The environment variable `PB_ALLOW_PUBLIC_LIGHT_ADDRESSES` lifts the limit (see
CONTRIBUTING.md).

## Consequences

A new printer of a known model gets its lights without any work. One change to a model reaches all its
printers. The lease rule is written once, so every client behaves the same way.

The farm runs one core instance (ADR 0007), so memory is enough for the state. The cost is that a restart
loses the leases and the on or off state. A light the manager owns and left on is therefore checked and
switched off when its printer connects. A light that the printer keeps on by itself is left alone.

A person who keeps using the device keeps the light on, because the lease lives as long as the idle limit
allows. A kiosk can set the limit to "never", so its light stays on while the kiosk shows the camera. A
client that goes silent keeps the light on for up to 45 seconds after its last renewal.

Each use of a light reads the settings chain again. The cost is small at farm scale. The value 0 for
`lightIdleMin` means "never", as `visitIntervalMin` already does.
