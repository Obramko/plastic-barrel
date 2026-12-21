# plastic-barrel: bed level check

Design, approved by the owner on 28 October 2026. Section 12 records the owner's answers.

Status: step 1 of part A is built: quick meshes, the history chart, the `bed_out_of_level` warning, the
settings (on a Maintenance tab; farm, model, profile and printer) and the menu badge, with no command
sent to a printer (plan:
`docs/superpowers/plans/2026-10-30-bed-level-check.md`, tasks A1-A15). Step 2, measuring on request
(A16-A21), is built and tested on the simulator; the check on a real printer (A22) waits for the owner.
Part B, automatic and forced measurements through the queue player, follows the plan's section "Changes
after the scheduler rethink".

Every statement has a number, as in the farm manager design (`2026-10-25-farm-manager-design.md`, "the
spec" below). Items marked with a D number are calls the designer made on the owner's behalf; they are
collected in section 11 so the owner can check them.

## 1. Intent

{1.1} A bed whose surface varies too much lays the first layer badly. Mesh compensation does not always
save the print, and it bends the geometry of the part a little. How much variation is acceptable is a
matter of taste: one owner keeps beds within 0.2 mm, another tunes to 0.1 mm, a third is happy with
0.5 mm or even 1.0 mm.

{1.2} The bed level check tells the farm owner when a printer's bed varies more than they accept. It is a
warning that asks a person to look. A large deviation may mean a problem or may not, so the check
blocks nothing (9.1).

{1.3} A careful measurement takes a heated, soaked bed and half an hour of the printer's time, so in
practice nobody runs one by hand. The farm runs it on its own, in time the scheduler would otherwise
spend idle.

{1.4} The check keeps a history, so a chart can show how a printer's bed drifted over a year.

## 2. Goals and non-goals

{2.1} Goals:

- read the mesh every print already takes and warn when it is far off (section 4);
- measure each bed under controlled conditions about once a week, without costing idle time (sections
  5 and 6);
- keep every measurement, show the history as a chart on the printer page, and learn how long a
  measurement takes on each printer (section 8);
- let a person measure a bed on demand, for example right after adjusting it (5.9).

{2.2} Non-goals for this design: deviation against a reference mesh, drift of single regions, or any
other measure than the range (3.2); per-printer statistics as a feature of their own (the owner has put
that in the backlog; this design only feeds it); levelling the bed or adjusting screws for the user.

{2.3} Anti-goals, failures even if everything else works:

- the farm moves or heats a printer without being told it may (5.1);
- a measurement makes a plate finish in a later round than it would have without it (6.2), except when
  a forced measurement is due (6.5);
- a measurement overwrites the user's saved mesh profile or leaves the printer in a state that changes
  how the next print starts (5.4).

## 3. Measurements and deviation

{3.1} A measurement is one bed mesh read from a printer: the probed points, the area they cover, the bed
temperature, the time, and its kind. There are two kinds: a quick mesh, taken by the printer itself at
the start of a print (section 4), and a controlled measurement, run by the farm under fixed conditions
(section 5).

{3.2} Deviation is the range of the probed points: the highest point minus the lowest. It is computed
from Moonraker's `bed_mesh.probed_matrix`, never from `mesh_matrix`, because interpolation overshoots
the probed points (a survey of real printers found 0.44 mm interpolated against 0.42 mm probed). A
shift of the whole mesh, such as a changed Z offset or a zero reference position, does not change the
range.

{3.3} An adaptive mesh covers only part of the bed. The range of a part is never larger than the range of
the whole bed, so a partial mesh can miss a problem but can never invent one. The check treats it like
any other mesh and records the area it covers. (D1)

{3.4} Each kind has its own limit. The controlled limit L is the deviation the owner accepts. A quick mesh
is taken on a hot but unsoaked bed, often with a probe warmed by the bed, so its limit defaults to 2L:
a bed that is badly off still shows, and small differences count as measurement error. The quick limit
can be set on its own.

## 4. Quick meshes from prints

{4.1} The adapter subscribes to one field of the `bed_mesh` object, `probed_matrix`. The whole object
is large because it carries every saved profile, so it stays out of the subscription (Moonraker
research, `bed_mesh` row), but Moonraker sends a subscribed field only when it changes, and
`probed_matrix` changes once when a mesh is probed or loaded. A change while a print is starting is the
quick mesh of that print; the update arrives when meshing has finished, so the adapter needs no hook in
the start macro; 13.4 lists the other moments it changes. This is a read and needs no new permission
on the printer. (D9)

{4.2} A loaded profile is not a measurement. Klipper reports a profile loaded with `BED_MESH_PROFILE
LOAD` in `probed_matrix` just like a fresh mesh, so the object alone cannot tell them apart. A fresh
probe always differs a little from the previous one, because probing is noisy. When the points equal
the previous quick mesh of that printer to the last digit, the check records nothing. (D2)

{4.3} A saved profile is not trusted either. The survey found three printers of one model with the same
saved `default` mesh to the third decimal: the configuration had been copied, and the mesh described
none of their beds. The check never reads saved profiles as measurements.

## 5. Controlled measurement

{5.1} Two switches control the feature, each set on the levels of section 7:

- "bed level check" turns the feature on: quick meshes are read, the history is kept and warnings are
  raised. Off by default. With it off, the feature does nothing at all.
- "automatic controlled measurement" lets the farm run measurements by itself. It is available only
  when the first switch is on and is off by default even then, so a farm can turn the check on
  everywhere and allow automatic measurements one model or one printer at a time, once the owner has
  seen how that printer behaves.

{5.2} A controlled measurement is the first time the farm sends commands that move or heat a printer on
its own. The Moonraker adapter today sends only the read-only JSON-RPC methods in `READ_ONLY_METHODS`
and refuses anything else. The measurement adds a narrow write path for exactly the commands in 5.3 to
5.5, tested against the simulator only, in the spirit of that guard. (Details left to the builder,
13.3.)

{5.3} Preparation. The manager runs every step itself, the way farm-side pre-heat does (spec 4.2.2).
Heating and waiting use non-blocking commands and stop at once; Klipper cannot cancel
`TEMPERATURE_WAIT`, so the manager never sends it. `G28`, gantry levelling and probing hold Klipper's
G-code queue until they finish, and only an emergency stop (`M112`, which sets the latch) aborts them,
so a cancel takes effect when the running command returns. These commands get a timeout longer than
the probing they do.

1. `G28` when the printer is not homed.
2. Heat every bed zone (spec 4.10.2) to the measurement temperature (5.6), and the nozzle to its
   measurement temperature when one is set (5.7).
3. Move the head over the centre of the bed at the soak height, 10 mm by default, so a probe in the head
   warms the way it does when printing.
4. Wait for the temperatures, then for the soak time, 20 minutes by default.

{5.4} Measurement. Before measuring, the manager reads `bed_mesh.profile_name`, the mesh that is active
now. Klipper loads the `default` profile at startup, so many printers print with a mesh that no start
macro loads. The manager then sends the printer's measurement command, a setting with the default
`BED_MESH_CALIBRATE PROFILE=plastic_barrel ADAPTIVE=1`. A printer that needs gantry levelling first,
or whose macro wrapper does not pass `PROFILE` on, gets its own command, such as `Z_TILT_ADJUST`
followed by `BED_MESH_CALIBRATE PROFILE=plastic_barrel ADAPTIVE=1`.

Klipper saves every mesh `BED_MESH_CALIBRATE` probes into a profile, `default` without `PROFILE`, and
each save is a pending change for `SAVE_CONFIG`. Removing the profile again does not take the change
back: Klipper's `configfile.remove_section` marks the section for removal, the item stays as null and
`save_config_pending` stays true until `SAVE_CONFIG` or a restart (checked on a real printer, 9 December
2026). The one mesh Klipper does not save is an adaptive one over the objects of a print. So on a
printer with `[exclude_object]` and a rectangular mesh (`mesh_min`, `mesh_max`), the manager sends
`EXCLUDE_OBJECT_DEFINE RESET=1` and then defines one object, `PLASTIC_BARREL_BED`, over that rectangle
just before the command. `ADAPTIVE=1` then probes the whole rectangle with the configured probe count
and keeps the mesh in no profile. Without `[exclude_object]`, on a round bed, or with a command
without `ADAPTIVE=1`, Klipper saves the mesh into `plastic_barrel`, and `PROFILE` keeps it from
replacing the user's `default`.

After reading `probed_matrix`, the manager restores the state from before:

1. `EXCLUDE_OBJECT_DEFINE RESET=1`, when the printer has `[exclude_object]`;
2. `BED_MESH_PROFILE REMOVE=plastic_barrel` when the measurement saved that profile, so a later
   `SAVE_CONFIG` cannot write the farm's mesh into the user's `printer.cfg`;
3. `BED_MESH_PROFILE LOAD=<name>` when a profile was active before, else `BED_MESH_CLEAR`.

The farm never sends `SAVE_CONFIG`. A printer whose `BED_MESH_CALIBRATE` is a macro that passes no
parameter on saves the farm's mesh into `default` whatever the command says; the farm does not go
around such a macro, since it may attach a probe or do other work first.

{5.5} Afterwards. When the scheduler's next plate for this printer should already be pre-heating, the
bed stays hot and pre-heat takes over from the measurement temperature. Otherwise the manager switches
off every heater it turned on and the motors (`M84`). (D3)

{5.6} Measurement temperature: a setting on the levels of section 7 with two forms, "as the next plate"
or a fixed number. On a production farm "as the next plate" nearly always means the temperature the
printer always prints at. The default is "as the next plate". When no plate follows, the measurement
uses a second setting, the temperature without a plate, on the same levels, 60 °C by default. (D4)
Every measurement records its temperature.

{5.7} Soak height, soak time and nozzle temperature are settings on the levels of section 7. The nozzle is not
heated by default; printers whose nozzle is the probe (a strain gauge in the hotend) need it warm. (D5)

{5.8} Failures. A command that fails, such as a probe that triggers before it moves, ends the
measurement: the manager switches off heaters and motors, records the measurement as failed with the
printer's error text, and, for an automatic measurement, sets "needs check" with the reason "bed
measurement failed: ...". A probe that fails at night would most likely spoil the next print's start
too, so the printer waits for a person. A failed manual measurement does not set the latch: the person
is there and sees the error. A Klipper shutdown sets the latch by the existing rule (spec 4.1.4). A
print started from the printer's screen during a measurement cancels the measurement without the latch,
and the manager adopts the print (spec 4.2.12). Once the printer is no longer idle, the manager sends
nothing more: switching heaters off or restoring the mesh would spoil the print that has just started. A lost connection is handled as for a print: when the
printer is back, the manager reconciles with what it reports.

{5.8a} A Klipper restart (added 22 December 2026). Klipper forgets its targets when it restarts, and its
own start-up G-code may switch a heater off some seconds after it is ready. Three rules follow:

1. A measurement sends nothing while the farm holds its heat after a Klipper start (the same hold that
   pre-heats wait for). It waits before it takes a power slot and again before every command, and shows
   "waiting for Klipper to finish starting".
2. A restart during the measurement ends it as interrupted, as soon as the manager sees it, with
   "Klipper restarted during the measurement". An automatic one stays due, so the scheduler places it
   again by itself, after the hold. A manual one is not repeated: the person may have restarted Klipper
   on purpose and may have their hands in the printer. A restart that cuts a command short counts as a
   restart and not as a failed command, so it sets no "needs check". A shutdown is a failure, told in the
   printer's words. The measurement looks at the printer every five seconds, so it does not rely on seeing
   Klipper away: the manager counts how many times each Klipper went away, and a count that changed since
   the measurement homed means a restart. Klipper switches the heaters and the motors off about half a
   second before it goes away, so a measurement that finds them off with no restart counted looks once
   more before it says that it does not know the cause.
3. The bed is probed only when the printer reports the measurement's own target and a temperature within
   2 °C of it, checked right before the probe. A bed that went off, or that someone set to another
   target, ends the measurement; one that cooled gets up to 30 minutes to come back.

{5.9} Measure now. The printer page has a "measure bed" button whenever the bed level check is on,
whether or not automatic measurement is. It needs a new permission, `printers.measure`, granted to
admin and operator by default: it is the first action that moves a machine and does not belong under
`printers.operate`. The printer must be idle, Klipper ready, and the plate cleared; a printer awaiting
clear refuses, since a print may be on the bed. It works in every mode and with "needs check" set, and
changes neither. On a printer out of service it opens a confirmation dialog with a red warning that
the hotend or the bed may be removed (spec 2.3.3). Before every command it re-checks idle, Klipper
ready and cleared; the stricter check of 6.2a is for automatic and forced measurements. A manual
measurement waits for a power slot like any pre-heat (6.4) and shows "waiting for power" meanwhile.
Under a print block a manual measurement is allowed after a confirmation that names the block and its
note, for example "Block 'neighbours sleep' until 07:00. Measure anyway?" The person is there and takes
the decision.

## 6. Scheduling

{6.1} A controlled measurement is due when the last one is older than the interval, a setting on the
levels of section 7, one week by default.

{6.2} The scheduler places a due measurement only on a printer it may dispatch to (in auto, idle, cleared,
no latch, spec 4.1.3), and only before a plate, since the bed must be empty. A measurement fills free
time only: time the printer would stand idle anyway. It plays the printer's best
candidate forward twice, with and without the measurement in front. The measurement goes first when
the plate still ends in the round that would clear it anyway, so no idle time is added. A printer with
nothing to print has time for it whenever it is ready. The duration comes from the printer's history of
measurements (8.3).

{6.2a} The safety check of automatic and forced measurements is hard (manual ones: 5.9). Before every command that moves or heats the printer (each step of
5.3 and the command of 5.4), the manager checks again, from the printer's current state and not from the
plan, that the printer is in auto, idle, cleared, with no latch, and not covered by a print block that
forbids measurements. If any condition fails, it sends nothing more, switches off what it turned on,
and records the measurement as interrupted. A bed that may hold a print is never moved under: an
"awaiting clear" state, a manual clear that has not been confirmed, or an unknown state all count as
not cleared (anti-goal 2.3.3 of the spec).

{6.3} A measurement never goes in front of an order whose forecast misses its deadline (spec 4.3.3): there
every minute counts. (D6)

{6.4} The measurement holds a power slot while it heats, like a pre-heat (spec 4.4.1).

{6.5} Forced measurement: a setting on the levels of section 7, "force a measurement every X days", off by
default. When the last controlled measurement is older than X, the measurement goes in front of the
next plate even when it adds idle time or delays an order at risk. It still needs every safety
condition of 6.2, a power slot, and a print block that allows it (6.7). (D7)

{6.6} Overdue. When the last controlled measurement is older than twice the interval and no forced
measurement has run, the printer page shows a quiet note, for example "controlled measurement overdue:
no free time for 15 days", next to the measure-now button. It raises no notification.

{6.7} Print blocks (scheduler draft 4b). A print block gains a flag "measurements allowed", off by
default: by default a block forbids measurements as well as prints, since a block for moving a
printer, a power cut or sleeping neighbours means nothing should move or heat. When windows overlap,
a measurement is allowed only if every window allows it, the same strictest-wins rule as the other
fields (4b.4). (D8) A block that comes into force during a measurement cancels it: heaters off, the
head stays where it is, and the measurement is recorded as interrupted.

{6.8} The clearing hold (spec 12.4b) keeps finished prints on their beds while visitors look; it does
not stop prints on printers that are already cleared. Automatic measurements run during a hold on the
same terms: only on empty, cleared beds, under the check of 6.2a.

## 7. Settings

{7.1} Every setting of this feature uses the `catalog` scale of ADR 0013: the farm, the printer model,
the printer profile, and the printer. A printer's value comes from the most specific level that has
one, else from the default in code. There is no personal level: these settings describe machines, not
a person's taste.

{7.2} The settings cascade of ADR 0013 provides the levels, the resolver and the screen that shows the
chain. This design adds settings to it and nothing to the mechanism.

{7.3} The settings of this feature:

| Setting | Default |
|---|---|
| Bed level check | off |
| Automatic controlled measurement | off |
| Controlled limit L | 0.5 mm |
| Quick limit | 2L |
| Measurement interval | 7 days |
| Forced measurement every | off |
| Measurement temperature | as the next plate |
| Temperature without a plate | 60 °C |
| Soak height | 10 mm |
| Soak time | 20 min |
| Nozzle temperature while measuring | off |
| Measurement command | `BED_MESH_CALIBRATE PROFILE=plastic_barrel ADAPTIVE=1` |

{7.4} The settings form opens with the "bed level check" switch; the rest of the form applies only when it
is on.

## 8. History

{8.1} Every measurement is stored: printer, kind (quick or controlled), outcome (done, failed,
interrupted), time, duration, bed and nozzle temperatures, the probed points, the area they cover,
the deviation, and the limit that applied.

{8.2} The printer page shows the deviation over time as a chart, with controlled measurements and quick
meshes as separate series: the quick series is noisy but frequent, the controlled one rare but
comparable. Example: Mittens shows controlled values of 0.18, 0.19 and 0.21 mm over three months,
while its quick meshes scatter between 0.15 and 0.30 mm.

{8.3} The duration of a controlled measurement on each printer is learned from its history. Until there
is one, the scheduler estimates it as homing, plus heat-up taken from the printer's pre-heat history,
plus the soak time, plus the number of probe points times a time per point. The duration also goes
to the per-printer statistics once that feature exists.

## 9. Warnings

{9.1} A new printer warning condition, `bed_out_of_level`, severity warning, in the printer log of
printer health (spec 4.13). It opens when a measurement exceeds its limit, shows on the dashboard and
the printer page, and raises one notification, in the notification centre and in Telegram, such as
"Mittens: bed deviation 0.67 mm, limit 0.5 (controlled measurement)". Further bad measurements while
it is open raise nothing. A warning opened by a controlled measurement closes only with a controlled
measurement within L; one opened by a quick mesh closes with any good measurement. A controlled
measurement over L while a quick-mesh warning is open turns it into a controlled one, which only a
controlled measurement within L closes. When L or the quick limit changes, the latest measurement is
checked again against the new limit, which may open or close the warning. Switching the feature off
closes open warnings without a notification. The warning blocks nothing and does not enter the
needs-you list.

{9.2} The Printers item of the main menu gets a count badge like the one on notifications: the number of
printers with at least one open warning or problem (a bad bed, needs check, an error, a hot host and so
on). A printer with three warnings counts once. Above 99 the badge reads "99+". The badge is general and
not part of this feature alone; it lands with printer health.

## 10. Printers without a probe

{10.1} The capability probe (spec 4.1.7) reports whether the printer has a probe and a `bed_mesh`
section. On a printer that lacks either, the feature is unavailable, and its settings show a red cross
with the reason, such as "no bed probe".

## 11. Designer's calls

The owner confirmed all of these on 28 October, with the changes noted.

{D1} Adaptive meshes are treated as ordinary measurements, with their area recorded (3.3).

{D2} A quick mesh identical to the previous one is taken as a loaded profile and not recorded (4.2).

{D3} The bed stays hot after a measurement only when the next plate's pre-heat is already due (5.5).

{D4} The measurement temperature defaults to "as the next plate". With no plate following, it uses the
temperature without a plate, a setting of its own, 60 °C by default (5.6).

{D5} Soak height (10 mm), soak time (20 minutes) and nozzle temperature (off) are settings on the levels
of section 7 (5.7).

{D6} A measurement only fills time the printer would stand idle anyway, and never goes in front of an
order at risk of missing its deadline (6.2, 6.3).

{D7} A forced measurement, off by default, overrides idle time and deadlines but none of the safety
conditions; the printer must still be in auto (6.2a, 6.5).

{D8} Overlapping print blocks allow a measurement only when all of them allow it (6.7).

{D9} The adapter learns of a quick mesh from a subscription to `bed_mesh.probed_matrix` alone (4.1).
This is the designer's reading of Moonraker's behaviour; the builder confirms it against the simulator
and a real printer before relying on it.

## 12. Answers

{12.1} Warnings: a dashboard warning and one notification that block nothing, with the lifecycle of
9.1, plus a count badge on the Printers menu item (9.2).

{12.1a} Manual measurement under a print block: allowed after a confirmation that names the block
(5.9).

{12.2} Default limits: L is 0.5 mm; the quick limit is 2L by default and can be set on its own.

{12.3} Quick mesh read: see 4.1 and D9.

{12.4} Printers without a probe: the feature is unavailable, with the reason shown (10.1).

{12.5} Clearing hold: automatic measurements run on empty, cleared beds during a hold (6.8).

{12.6} Milestones: quick meshes, history, warnings and the menu badge come first. They build on printer
health (spec 4.13, already in place) and on the settings cascade of ADR 0013, and need no command to
the printer. The measure-now button lands in M2 with farm-side pre-heat, the first
commands that move and heat a printer. Automatic and forced measurements land in M3 with the scheduler.

{12.7} Backlog candidates: deviation against a reference mesh, per-region drift, a heat map of the mesh
on the printer page.

## 13. Left to the builder

{13.1} The table layout of the measurement history and how the probed points are stored.

{13.2} How the scheduler represents a measurement in its decisions and explanations, within section 6.

{13.3} The write path: the shape of the adapter's write guard, as long as it permits only the commands
this design names, and how the simulator models a probe and a mesh.

{13.4} Telling quick meshes apart (4.1, 4.2, D9). `probed_matrix` also changes on `BED_MESH_CLEAR`
(to an empty matrix), when Klipper loads `default` at startup, on every subscribe or reconnect (the
current value), and during the farm's own measurement. Ignore empty matrices and the initial snapshot,
tag the farm's own runs, and also compare a new mesh with the saved profiles (`bed_mesh.profiles`,
queried on demand) so the first load of a copied profile (4.3) is not recorded. A mesh probed while the
printer is idle, for example from another interface, counts as a quick mesh.

{13.5} The interval (6.1) counts from the last controlled measurement that finished, manual ones
included; failed and interrupted runs do not reset it, and an interrupted automatic run is tried again
at the next free slot. The overdue note (6.6) shows only when automatic measurement is on.

{13.6} Print blocks ahead (6.7). The scheduler applies the end margin of the scheduler draft (4b.3) to
the measurement's estimated duration, so a measurement does not run into a window that forbids it.
When the hand-over of 5.5 falls inside a window that forbids pre-heat, the heaters go off.

{13.7} The quick limit is stored as unset and resolves to twice the resolved L of that printer; the
settings screen shows it as "2 × L". The centre of the bed (5.3, step 3) comes from the configured axis
limits, or from the bed size of the printer model when one is set.
