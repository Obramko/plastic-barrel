# plastic-barrel: farm manager design

Draft for review, 25 October 2026.

Every statement in this document has a number. Reply by number: "4.3.2 no", "C4 fine", "Q3 deadline wins".
Items marked with a C number are calls the designer made without the owner's explicit approval; they are
collected in section 14. Section 15 records where the owner's answers to questions Q1 to Q5 landed.

Sources: the design interview (`docs/design/decisions-log.md`), protocol research
(`docs/research/moonraker-api.md`) and competitor research (`docs/research/fdm-monster.md`,
`docs/research/bambu-ecosystem-tools.md`, `docs/research/farm-tools-landscape.md`). Where this document
and the interview log disagree, this document wins.

## 1. Intent

{1.1} plastic-barrel is a self-hosted, open-source manager for small and medium 3D-printer farms. Klipper
printers behind Moonraker are the first target.

{1.2} There is no working farm manager for Klipper. FDM Monster, the closest open-source tool, cannot
authenticate to Moonraker, has no auto-continue and no notifications, and gets almost no maintenance.
Mainsail and Fluidd manage one printer at a time, Bambuddy and BamDude support only Bambu printers, and
SimplyPrint and Printago are cloud services.

{1.3} The owner runs a mixed Klipper farm on inverter power with a small team. Operators do other work and
visit the printers from time to time. They plan by hand today: they print identical parts or files of similar
length so that several printers finish together, and they make sure long prints cover the night.

{1.4} The product takes over that planning. Operators should come less often and clear everything in one
visit, and printers should not sit idle for hours.

{1.5} Much of the coordination between the owner and the operators happens in chat today. The owner waits
until the operators clear a plate in the evening to start the next print, or interrupts their own work to
start one. Automation should remove that back-and-forth.

## 2. Goals, non-goals, anti-goals

### 2.1 Goals

{2.1.1} One view of the farm: what every printer is doing, when it finishes, and what it does next.

{2.1.2} Queues and scheduling that account for operator availability, visits and power limits.

{2.1.3} "Plate cleared" can be sent from the web UI, a phone, a bot or the printer's own screen, and it
starts the next plate automatically.

{2.1.4} Power-aware start: only as many printers heat at once as the power source can take.

{2.1.5} Spool awareness: advice on when to swap a spool, so runouts happen at convenient times.

{2.1.6} Everything vendor- or channel-specific is a plugin: printer adapters, bots, bed checks, spool
sources.

{2.1.7} English and Ukrainian have equal status from the first release.

{2.1.8} The overview shows the next visit to the printers (4.3.4) with two times. A
person *can go* once the visit's printers are ready: the first printer to need a person and every
printer ready within the tolerance after it make a visit, and the can-go time is when the last of them
is ready, or now when all of them already wait. A person need not wait for the last print, though:
they clear the printers already waiting while it finishes. Both times therefore come earlier, by up to
the shortest clearing duration (4.3.4) for each printer ready before the last one. Each is the earliest
time at which a person who arrives and clears the printers in the order they become ready, the
shortest time each, never waits for one; arriving any earlier would not end the visit sooner. With
nine printers waiting, one ending in 10 minutes and 60 seconds per printer, a person can go in
1 minute. Neither time is before the first printer is ready, and the can-go time is never before now.
A person *should go* when they are called and reminded (4.8.6): never before the can-go time and never
earlier than the minimum interval after the last visit. An idle allowance says how many printers may
stand idle before anyone is called: a visit with that many or fewer counts the visits after it until
it has more, and when it never does, nobody is called. The interval and the idle allowance only move
the should-go time; they never stop anyone from going earlier. A person's reminder plans the visit with
their own tolerance, interval, allowance and shortest clearing duration. The last visit is the last time
a person confirmed a check or cleared a plate on a printer in service; work on an out-of-service
printer is no visit. With a cooling time (4.1.8) a finished plate is ready when cooling ends, and a
running print at its end plus the cooling time. From M3, print blocks also change which printers count
toward a visit; the scheduler design (`2026-10-28-scheduler-design.md`) says how in 5.12. The visit knows
when people are at the location (scheduler design section 4) and warns when a printer becomes ready
shortly after the farm empties, with what staying would save; it never drops the printer or moves the
time for that. The overview's card shows the plan of the people on shift and notes when the viewer's
own values would call them at another time. (ADR 0011, ADR 0017)

### 2.2 Non-goals

{2.2.1} Slicing. Users slice in their own slicer and upload gcode.

{2.2.2} ERP features: finished-goods inventory, assembly, shipping, invoicing, a customer portal.

{2.2.3} Networking. How the manager reaches the printers (LAN, VPN, tunnel) is up to the user.

{2.2.4} Replacing Mainsail or Fluidd for controlling and tuning a single printer.

{2.2.5} Telemetry of any kind, including opt-in.

{2.2.6} A Russian translation. There is none and there will be none.

### 2.3 Anti-goals

These count as failures even if every feature technically works.

{2.3.1} The product looks or reads like yet another AI-generated tool: stock component-library styling,
generic copy, bloated code.

{2.3.2} Users get locked in. Printers stay usable without the manager, files also land on printers in
paths a person can browse, and the manager adopts prints started by hand instead of fighting them.

{2.3.3} A print starts on a printer that is broken, being serviced, or has something on the bed. A print
on a printer with its hotend or bed removed can physically damage the machine.

{2.3.4} Queue state is split between the manager and the printer. This split is the likely cause of
Prusa Connect's long-standing duplicate-print bug.

## 3. Domain model

These names are the shared vocabulary for code, UI and documentation.

{3.1} **Location.** A physical site. It owns the operator schedule, the power sources and the printers.

{3.1a} **Place.** A named spot inside a location where printers stand: a rack, a table or the floor
("central table", "left rack", "floor by the window"). It has a kind, which sets how it is drawn, and a
grid of rows and columns (a rack 3x4, a table 2x2, the floor 1x1). Rows are labelled only when a place
has more than one. (ADR 0011)

{3.2} **Printer.** One machine, served by one adapter instance. It has tags (model, nozzle, build volume
class, anything the user adds), a cell in a place (3.1a) or none, a profile (3.2b) or none, a photo
(3.2c) or none, a mode (4.1) and a list of filament slots. MVP uses one slot per printer; a file for several tools starts by hand
on a printer of its profile (M2b, 12.4av). A printer is active or archived; an archived printer keeps its history and settings but is off the farm (12.4ag).

{3.2a} **Printer model.** A kind of printer as its maker sells it: a vendor, a name, the technology
(filament or pellets), the nozzle variants it comes with, the bed and the maximum print height, and a
picture. The bed is a polygon in G-code coordinates, so a rectangular bed, a round delta bed and a
notched one are the same thing; its shape (rectangle, circle, other) and its width, depth and origin
follow from the polygon. A model is entered by hand or imported from a printer database (4.12); an
imported model keeps where it came from: the source, the file, the release and its commit, and the
file's hash. (ADR 0012)

{3.2b} **Printer profile.** One way a model is set up on the farm, usually one nozzle: a name, the
model it belongs to, the nozzle variant and the diameter of each extruder's nozzle, the nozzle type and
the G-code flavour. A profile uses its model's bed unless it has its own, for the few models whose bed
differs by nozzle. A model has any number of profiles; a printer has one profile or none. A profile in
use by a printer is deleted only together with moving its printers to another profile of the same
model, picked when deleting, in one transaction; while the model has no other profile it cannot be
deleted. A model in use cannot be deleted.

{3.2c} **Photo.** What a printer looks like on the farm and printer pages: a photo uploaded for that
printer, else the picture of its profile's model, else none. Photos and model pictures are stored and
served by the manager; the browser never loads them from anywhere else. They are kept in the file
storage of 4.6.1 (`image` kind) once that is built; until then they are in PostgreSQL.

{3.3} **Power source.** An inverter, generator, circuit or phase. Its capacity is a number of abstract
units, and the API can change it at runtime, for example when the farm switches from grid to generator.
Each printer belongs to at most one power source and has a start cost in the same units. Example:
source A has capacity 4 and six printers costing 1 each; source B has capacity 8 and three printers
costing 1, 1 and 4.

{3.4} **Queue.** A prioritised list of orders. Queues and printers are many-to-many: several printers
serve a queue, and a printer may serve several queues. Typical queues follow a printer group or a
customer.

{3.5} **Customer.** An optional label on products and queues. (C5)

{3.6} **Part.** A logical printable piece, for example "handle" or "feather clip A".

{3.7} **Product.** A kit of parts with a bill of materials (BOM). Example: a cat wand toy is one handle,
one feather clip A and one feather clip B. A BOM line may carry a spare margin, for example 110 clips per
100 kits, so that a single reject does not need a reprint.

{3.8} **Plate.** A gcode file for a printer profile (required tags, nozzle, material, colour) that yields
a set of parts: one handle plus one of each clip, or six A clips. Slicer metadata fills in the
requirements, and the user can adjust them. A plate maps the object names in its gcode
(`EXCLUDE_OBJECT_DEFINE`) to parts. Several plates may produce the same part. A plate may yield parts of
different products, and one print of it may serve several orders (4.3.18).

{3.9} **Order.** N products (or N loose parts) in a queue, with a priority, an optional deadline, a
total quantity and a batch size. Example: 100 kits per box out of several thousand. An order turns into
demand for parts, batch by batch.

{3.10} **Stock.** A per-part counter of good parts that no batch has consumed yet, plus a per-product
counter of complete kits. Overproduction is acceptable: surplus goes to stock, and the next batch takes
from stock before it asks for prints. Both counters can be corrected by hand ("there are 10 spare cat
wands"). Where the items came from does not matter; the counter only tells the scheduler how much less
to print.

{3.11} **Print run.** One plate printed on one printer. It has a lifecycle (4.2), its own clear token,
an ETA, a good/rejected count per part and an allocation: how many of each part go to which batch, of
one order or several. Parts it allocates to no batch go to stock (4.3.18).

{3.12} **Planned visit.** A trip to the printers that the planner expects: when a person is called and
which printers they find. The scheduler plans with the same visits (4.3.4).

{3.13} **Operator schedule.** When each person is at a location: a weekly schedule, date exceptions and
announced changes ("leaving now", "nobody tomorrow"). Together they give each person's stretches of
presence, from which visits follow. A day can be flagged "avoid runouts".

## 4. Behaviour

### 4.1 Printer state and mode

{4.1.1} A printer has two independent dimensions. The adapter reports the technical state: offline, idle,
heating, printing, paused, awaiting clear, error. People set the mode.

{4.1.2} There are three modes. In auto the scheduler may dispatch to the printer. In manual the printer
works normally and the queue leaves it alone; this is also the per-printer auto-continue switch. Out of
service covers both broken and under maintenance and takes an optional reason.

{4.1.3} The scheduler dispatches only to a printer that is in auto, idle and cleared.

{4.1.4} A safety latch, "needs check", keeps a printer out of auto until a person explicitly returns it
(after a lost sight alone, until a print starts on it).
It is set by a Klipper error or shutdown, an emergency stop, a failed or cancelled print, the printer's
first connection, leaving out of service, a restart of the manager, and a lost and regained
connection between the manager and the printer, in each case for a printer that is not printing or
paused at that moment; a printer found printing or paused is adopted as a known state (4.2.12). The
rules for a regained sight, with their time limits, follow below. While
the manager could not see a printer, someone may have printed on it, cleared it or taken it apart, and
neither the printer's state nor Moonraker's job history (which not every printer offers) can prove
otherwise. A routine `FIRMWARE_RESTART` or `SAVE_CONFIG` over a live connection does not set the latch:
the manager watched the whole time. The owner chose this over the earlier exemptions for clean restarts
and short drops on 30 October 2026; a screen that makes the walk after a latch quick is in the backlog.

After a restart of the manager or a lost connection, nothing is known to be wrong with the printer; it
was only out of sight. A print that starts on it then clears the latch. The manager sends nothing to a
latched printer, so whoever started the print took the printer on, and most of the time stood at it.
Every other reason stays until a person returns the printer, because a print started from a slicer
elsewhere says nothing about a failure, an emergency stop or a repair. Resuming a paused print is no
start. When another reason comes up while the latch holds only a lost sight, it takes that reason's
place and notifies again, so a print start cannot clear it. The owner chose this on 2 November 2026.

The first snapshot with Klipper ready decides a regained sight, since only then does the job data mean
anything. Until it arrives the decision waits; a Klipper found in shutdown or error is latched for that
reason meanwhile. The manager times the loss by its own clock, from the snapshot where the connection
stopped being online to the snapshot that decides. A printer found printing or paused is adopted as it
is after a loss of at most `linkLossPrintingMin` (10 minutes by default), and after a restart of the
manager however long it was off. A latch that holds only an earlier lost sight is then lifted and
its notification closes. After a longer loss a printing or paused printer is latched like an idle one.
An idle printer is not latched after a loss of at most `linkLossIdleS` (60 seconds by default) when
nothing changed meanwhile: it shows the same job state and file as before the loss, and its host
reports the same boot time. A host that does not report its boot time may have rebooted, so that
printer is latched. After a longer loss or any change, an idle printer is latched. Either limit at 0
latches after every loss. The owner chose these rules and the 1 and 10 minute limits on 2 November
2026. Both limits are settings of the farm, a printer model, a profile and
a printer, so a farm on a weak wireless network can raise them for the printers that drop often.

A clean stop of the manager keeps the time it stopped and, for each printer it could see then, what
the rule above compares: the connection, Klipper's state, the job state and file and the host's boot
time. The next start times the loss from that stop and applies the same rule, so an idle printer or
one waiting for its plate to be cleared that stood still through a quick restart, such as an update,
is not latched. A printer the manager could not see at the stop, a Klipper that restarted meanwhile
(its job falls back to standby), another job or a host that booted again is latched. The stop
also asks each printer what it can tell of itself, its trail, and the start asks an idle printer
again before it lets it be: the newest job in Moonraker's history, Klipper's count of messages to
its main board (it starts over when Klipper restarts) and the names and modification times of the
`.cfg` config files, leaving out the manager's own file and the file `[save_variables]` writes. A
new job, a changed config file, a Klipper restart, or a mark the printer gave at the stop and cannot
give now latches the check, and its notification says which. A mark the printer did not give at the
stop is not compared. The owner asked for this on 27 November 2026. The start
forgets what the stop kept, and after an unclean shutdown nothing was kept: every printer not on the
job it had is latched (4.7.4). The owner asked for this on 17 November 2026, since every deploy
latched every idle printer.

After an unclean shutdown of the manager (4.7.4) the same first snapshot decides, by a stricter rule.
A printer is adopted only when it prints, or holds paused, the file it was printing or holding paused
when the manager last saw Klipper ready. Every other printer is latched with `unclean_shutdown`: a job
that finished, failed or was cancelled meanwhile, another file, a print running on a printer that was
idle or held a plate, and an idle printer. The manager does not know how long it was down, so it cannot
tell a job that kept running from the same file started again after it finished; as after a clean
restart, the farm takes that risk. A print start does not clear `unclean_shutdown`. The owner chose
this on 11 November 2026, after every redeploy of the farm latched every printer.

While a printer is out of service, a Klipper error or shutdown and a failed or cancelled print set nothing: it
is switched off, repaired and test-printed on purpose, and leaving that mode sets the latch with its own reason.
A check set before the printer went out of service stays.

An emergency stop from the manager is `POST /api/printers/:id/emergency-stop`, which needs
`printers.operate` and goes to Moonraker's `printer.emergency_stop` through the write guard as a typed
call. Queued `M112` G-code stays refused: it would wait behind the lines before it. The printer page
and the walk-through slide show a red button while Klipper can take the stop; one press asks and names
the printer, and Enter or a second press sends. A start under way is cancelled and gives its power slot
back, a run ends in error with the reason `emergency_stop` and lands no parts, the printer latches the
check with that reason, and the printer log names the person. Klipper stays shut down until someone
restarts it.

A restart from the manager is `POST /api/printers/:id/restart` with the kind, `klipper` or `firmware`.
It needs `printers.operate` and goes to Moonraker's `printer.restart` or `printer.firmware_restart`
through the write guard as a typed call, only while Klipper is in `shutdown` or `error`: on a Klipper
that runs it would end the print, so the route and the guard both refuse it. `RESTART` and
`FIRMWARE_RESTART` as G-code stay refused. The printer page and the walk-through slide show both buttons
while Klipper is stopped, with a short confirmation that names the printer. The printer log names the
person. A restart leaves the check as it is: a person still presses "Checked".

A restart after the print (F208, owner, 18 and 27 November 2026) is `PUT
/api/printers/:id/restart-after-print` with the kind, under `printers.operate`, from the printer page's
**Restart** menu. The farm never arms one by itself: only a person's press does. A printer that is free
(Klipper runs with no print running or paused and nothing holds the printer's lock, or Klipper is in
`shutdown` or `error`) restarts at once, after the same confirmation as above. Otherwise the restart is
armed and kept across a restart of the manager: every start meets the hurdle `restart_waiting`, and the
farm restarts the printer under its lock as soon as it is free. The write guard lets a restart reach a
`ready` Klipper only when the call says so and the job it last saw neither prints nor is paused. A person
can take the restart back. The printer log records who armed it, who took it back, and the restart, or
that the printer did not take it, after which starts go on. The host restart is not part of it.

{4.1.5} Mode can be changed from the UI, from bots and from printer macros. Every change is an event. A
maintenance log can be built on these events later, as a plugin.

{4.1.6} A bulk "checked" action clears the latch on several printers at once.

{4.1.7} When a printer is added, the manager probes what it supports. The printer's settings screen lists
every feature the manager can use, each with a green check or a red cross and the reason, and a "check
again" button that repeats the probe.

{4.1.8} Cooling before clearing. Some prints should not come off a hot bed. The farm setting
`coolingMin` (0 to 120 minutes; 0, the default, turns it off) is how long a plate cools after a print
ends before it is ready to clear. While it cools, the printer reads "Cooling, ready to clear at
14:20". Its technical state stays awaiting clear, and the API gives the end of cooling as
`coolingUntil` on the printer.

- Cooling counts from when the manager saw the print end. That time is stored, so a restart neither
  starts cooling again nor drops it. A print that ended while the manager was down counts from when
  the manager saw it, so it cools a little longer than needed. A plate whose end was never recorded
  counts as cooled.
- The next visit, its reminders (4.8.6) and, from M3, visits and the scheduler's idle cost (4.3)
  count a printer as ready when cooling ends: a waiting plate at the end of cooling, a running print
  at its end plus the cooling time.
- A latched check does not wait for cooling: the printer needs a person now. Once the check is
  confirmed, the plate cools for whatever is left of the time.
- A plate cleared while it cools is recorded as usual and counts as a visit, since someone may have
  taken the print off already. The print-finished notification still goes out when the print ends.

The cooling time has a farm value, and a printer model and a printer can each set their own (9.4b):
a printer cools for its own time, else its model's, else the farm's.

{4.1.9} The overview's "Needs you" list groups printers by what a person has to do, each group named
by that action: Check (a latched check or a Klipper error), Clear the plate (finished, then cooling),
Load filament (4.5.10), Paused (any other pause), Past estimate. Empty groups are hidden. That order
is the default. The setting `attentionGroupOrder` changes it, with a farm value and a personal override
(9.4a), on the Personalisation tab. There the groups are a list to drag into order, by a handle that
also works from the keyboard, and each group has up and down buttons that move it one place.

{4.1.10} The overview shows its places in one of five styles, one style for the whole page:

- Cards (the default): a tile per printer with its photo and two lines, the places drawn as furniture.
- Large cards: the same furniture with taller cells (17.5rem by 184 px) that have room for the model,
  the whole state, the progress with its end time, the reason a pause or a check needs a person, and
  the file.
- Small cards: a cell of 8.5rem by 40 px (44 px on a phone) with the state icon and the name, no
  photo, and the progress as a line along the bottom. A legend of the icons stays above the places;
  a state that no printer on the page is in is dimmed, and a screen reader hears "none on this
  page". Each card's full state is its accessible name and its tooltip ("Whiskers: Paused, no
  filament").
- Table by place: a table per place in the order of its cells (printer, cell, state, progress, end
  time, file), with no sorting. On a phone each place becomes a list of rows.
- One table: every printer in one table with its place instead of the cell. Every column header
  sorts it; it starts by name, and each person's last sort is kept. On a phone it is one list with a
  "Sort by" select. It has no places, so nothing folds.

A computer and a phone keep their own style, split at the `desk` breakpoint (a tablet counts as a
computer). Each place, "Unplaced" included, folds from its heading on a computer as well as on a
phone; a folded place reads "Cat tower · 11 printers, 6 need you". A setting decides which places
start open: all, the first one, or none. A fold by hand lasts until the page is loaded again.

The settings `displayStyleComputer`, `displayPlacesComputer`, `displayStylePhone` and
`displayPlacesPhone` have a farm value and a personal override (9.4a). A new farm shows cards on
both, every place open on a computer and every place closed on a phone. The sort of the one table
(`displaySortComputer`, `displaySortPhone`) is each person's alone; the farm has no value for it.
A button beside the "Places" heading shows the current style and opens a menu of the five; a choice
there becomes the person's own style for the kind of screen they are on and changes nothing else.

{4.1.11} A printer can be archived unless it is printing or paused. Archiving takes it off the farm: it
leaves its place, its power source and its shared lights, its open warnings close, and its print blocks are
lifted. It is disconnected and shown read-only in the archive list, with its log, measurements, configuration
backups and settings kept. Restoring brings it back with no place, and the first-connection check (4.1.4)
applies, so it cannot enter auto until someone checks it. Only an archived printer can be deleted. The
details are in `2026-10-31-printer-archive-design.md`.

{4.1.12} One switch puts every printer of the farm in auto or every printer in manual at once. It
leaves printers out of service alone and does not clear "needs check" (4.1.4): a latched printer
switched to auto stays latched until someone checks it. The owner asked for the switch on 12 November
2026; what it leaves alone is the designer's call D12 of the scheduler design.

### 4.2 Print run lifecycle and "plate cleared"

{4.2.1} Dispatch. The scheduler picks a plate for a printer (4.3) and reserves the printer. It uploads
the file if the printer does not have it yet, within a separate upload concurrency limit, then waits for
a power slot (4.4).

{4.2.2} Farm-side pre-heat. The manager heats the bed with non-blocking commands (a supplied macro or
`SET_HEATER_TEMPERATURE`), waits for the temperature itself, and only then sends the print. Klipper
cannot cancel `TEMPERATURE_WAIT`; our pre-heat can be cancelled or switched to another plate before the
printer is committed. It also keeps the heat-up phase, which matters most for power, under our control.
Only the bed is pre-heated: it takes longest to heat, it draws the power, and a hot nozzle would ooze.
The nozzle stays with the printer's own `PRINT_START`. A bed may have several heaters (4.10.2); pre-heat
drives all of them by default, and a printer can be set to pre-heat with one heater only, to spare an
inverter or generator.

{4.2.3} Start. Every command is checked against its JSON-RPC reply and the state change that should
follow. A start that was sent is never rolled back silently. If its outcome is unclear, the printer
stays held until reconciliation (4.7) or a person resolves it.

{4.2.4} Printing. The manager tracks progress and ETA. The ETA starts from the print's whole time and
moves to the extrapolation from progress as the print goes on. The whole time is the real print time
of the run's plate version, the median of its last five complete prints (scheduler spec 17.7), and
the slicer's estimate when the version has none or the print is of no known version. With a real
print time the progress shown is the time printed over that time, so the bar and the end agree; it
stays full when the print runs past it. Without one it is the printer's own progress through the file.
A print under way reads its version's real time again whenever finished times change: a run of the
version completes, or a printer's job history is read back. Objects excluded with `exclude_object`
count as rejects of their mapped parts. Next to the end, the farm tile and the printer page show when
the spool may run out during the print, as a period (4.5.14).

{4.2.5} End. A finished, cancelled or failed print moves the printer to awaiting clear, and nothing
starts until the plate is cleared. A cancelled print rejects every part on the plate. A failed or
cancelled print also sets "needs check". With a cooling time the plate cools first (4.1.8).

{4.2.6} Clearing from the web UI or a bot. The button carries the run's clear token, so stale buttons,
double taps and old browser tabs get HTTP 409.

{4.2.7} Clearing from the printer. A Klipper macro writes a line to the console with
`action_respond_info`, which every Klipper macro can call without a `[respond]` section. Moonraker
broadcasts console output to every client as `notify_gcode_response`, so the adapter sees it and the
printer config holds no secrets. `RESPOND` is optional and used only where it exists.

{4.2.8} Clearing with a service file. Optionally, the manager places a file such as
`Plate cleared.gcode` (with a localised name) in the printer's root folder, and the operator taps it on
the screen. Moonraker treats this as a print, so the manager recognises service-file runs, keeps them
out of print history, and does not mistake them for an external print (4.2.12). "Spool replaced" (4.5.5)
has a service file of its own.

{4.2.9} The macro and the service file act on the printer's current awaiting-clear run. Someone standing
at the printer needs no token.

{4.2.10} Outcome. One tap marks every part good, which is the default. Rejects can be marked per part at
clearing time or later, while the run is in history. Rejects go back into demand unless the margin
covers them. "Repeat" prints the same plate again outside the queue, and a "clear and repeat" button does both in one tap.

{4.2.11} Next plate. The reply shows what starts next and its ETA. The operator can cancel it or switch
to another plate while it pre-heats.

{4.2.12} External starts. When a print starts without the manager (from Mainsail, the printer screen or a
slicer), the manager adopts it. The plate counts as cleared. The run is matched to a known plate by its
marker (4.6.5), then by hash or metadata. If nothing matches, the run is recorded as an external print
without part accounting. An external print in history can later be bound to a plate, a part or a
product, and its parts are then counted.

{4.2.13} Bulk clear. One screen lists every printer that is ready in the current visit. "All good"
takes one tap, and rejects can be marked per printer.

{4.2.14} Automatic bed checks (camera, AI) will come later as guard plugins. A guard can block a start
but can never trigger one. A simpler guard works without AI: before a remote start, the manager shows
the camera snapshot to a person in the UI or a bot and asks whether the bed is clear.

{4.2.15} Clearing hold. A person with the `clearing.hold` permission (granted to admin) puts the
whole farm on hold, for example while visitors are shown around, with a short note saying why and an
optional end time. The hold is a warning to the people who work with the printers: leave finished
prints on the beds until it ends. It concerns clearing only; the farm keeps printing, so visitors see
it at work.

- "Plate cleared" is still recorded from every source. If someone has already taken a print off, the
  app has to know, so the core's clear operation does not refuse; the API, and later macros, service
  files and bots, record the clear as usual, and it counts as a visit. The web app asks first: each
  "Cleared" button opens a confirmation such as "Clearing is on hold until 17:00: visitors on site.
  Mark the plate as already cleared?" and records the clear only on confirm.
- Nobody is called to collect: the visit plan keeps its can-go times, but every should-go time is
  empty and no visit reminder goes out (4.8.6). When the hold ends, the plan is made again, so a
  reminder can follow at once for printers that waited through it.
- Confirming checks works as usual and counts as a visit.

The hold shows on every screen of the web app with its end time, note and who set it. Setting the
hold again while one is in force changes it: the note and end time are replaced, the person who
changed it becomes the one who set it, and the start stays. The hold ends by hand or at its end
time; the end time is exact, and the core records the end within seconds. Setting, changing and
ending a hold is a farm notification (`clearing_hold_set`, `clearing_hold_changed`,
`clearing_hold_ended`) that names who did it, the note and the end time. It goes to every
notification channel and, until schedules exist (M3), to every person allowed to clear plates
(`printers.operate`): Telegram sends it at once, outside the grouping window, in each chat's language
and time zone. From M3 the person who sets, changes or ends the hold chooses whom to tell, as for a
print block, and by default nobody is told (scheduler design 5.8). Ended holds are kept as
history. A hold covers the whole farm; holding chosen printers only stays in the backlog (12.4b).

### 4.3 Scheduling

The M3 scheduler design (`2026-10-28-scheduler-design.md`) works out this section, 4.4 and 4.5.7 in
detail, together with print blocks. Where they disagree, that document wins.

{4.3.1} Candidates. When a printer becomes available, the candidates are plates that yield a part an
order with remaining demand in an open batch needs, where that order comes from a queue this printer
serves, that match the printer's tags, nozzle and loaded filament, and pass every guard. Batches open and close as described in 4.3.13 to
4.3.15.

{4.3.2} Idle cost. For each candidate the scheduler computes the expected idle time: from the plate's
predicted end until the visit at which someone can clear it, plus the wait for a spool swap when the
spool runs out mid-print, plus the idle time of the plate likely to follow (4.3.5). Waiting for power
and time inside a print block do not count. A print that ends after the known visits idles until the
next time someone is scheduled, never zero.

{4.3.3} Priority against idle time. Priority decides by default: queue priority first, then order
priority. A lower-priority candidate may go first only if it saves at least N hours of idle time. N is
a setting on the equipment scale (farm, location, place, printer; ADR 0013), with a default of 2 hours.
Delay is measured at the visit that clears the higher-priority parts: a lower-priority plate may go
first for free when they still reach the same visit. A second setting chooses whether each step down
the list pays N on its own or the cheapest candidate that saves N against the top one wins. An order
whose forecast misses its deadline moves above all priorities, and only another such order can replace
it; otherwise a low-priority queue with an urgent deadline would never run. A plate that serves several
orders ranks as 4.3.18 says.

{4.3.4} Planned visits. The scheduler plans with the grouping of the next visit (2.1.8), inside the
stretches when people are at the farm, with the values of the people on shift. Visits are at least a
minimum interval apart (for example 90 minutes), and a visit waits up to a tolerance (for example 20
minutes) for a finish just after its first printer. Both are each person's next-visit settings (9.4a); in an overlap the one
who comes more often wins. The clearing duration per printer is how long a person takes
to clear one printer. It is a range from a shortest to a longest value, by default 15 seconds and
1.5 minutes, set for the farm with a personal override (9.4a), since some people are faster. Both ends
are one setting shown together, with a description next to it (ADR 0013). The next visit uses the
shortest value, so a person comes
earlier and clears the waiting printers while the last print ends (2.1.8). The scheduler uses the
longest value when it plans the start of the next printer in a visit, so it never promises a start
too early; a faster person only starts it earlier, and the next run replans. The UI shows the total
for a visit. Built so far: the range in settings and its use by the next visit; nothing reads the
longest value until the scheduler exists. There are no fixed visit times.

{4.3.5} One-step lookahead. A short plate now wins when it lets a long plate start before the last visit
of the day. With closing at 23:00 and opening at 08:00, a 2-hour plate at 20:00 followed by a 10-hour
plate at 22:00 beats a 3¼-hour plate that ends at 23:15 and then idles all night.

{4.3.6} Overproduction. The scheduler prefers plates whose output fits the remaining demand of the
orders they serve, and uses a larger plate when nothing else closes the gap. The surplus goes to stock.

{4.3.7} Order of parts within a batch is a queue setting. "Balanced kits" prefers plates that move
complete kits forward, so the farm does not print every clip before the first handle. "Part by part"
finishes one part type first, for example several days of large parts and then half a day of small lids.
New queues default to balanced kits. (C6)

{4.3.8} Explanations. The scheduler records every decision with its reason, and the UI shows a wait
reason on every waiting printer and order. Examples: "skipped order X (priority 1): would end at 23:15
and idle 8 h 45 min", "waiting for a power slot in source A", "awaiting plate clear", "no loaded filament
matches".

{4.3.9} Strategy interface. The selection rule sits behind an interface, so a smarter optimiser can
replace it later.

{4.3.10} Out of scope for now: fair-share between queues and a starvation guard.

{4.3.11} Operator availability comes from three things: each person's weekly schedule at a location,
date exceptions, and quick overrides from the UI and bots ("leaving now", "staying until 01:00",
"nobody tomorrow", "tomorrow I'll be here 10 to 20"). Everyone changes their own; changing someone
else's needs a permission of its own. Parsing such phrases from free text is welcome, and it does not
need an LLM. There is no check-in or check-out in MVP.

{4.3.12} Bots announce planned visits ("visit at 14:30: 5 printers") and update them when ETAs drift.
The announcement goes out a while after the last work at the printers, once the new prints have
settled (4.8.10). The planner accounts for finish times shifted by staggered starts (4.4).
It names what each printer needs: the plates to clear, the spools to change and the paused prints to
look at. "Change the spool" is only for a print the farm knows waits for one: it paused for a runout or a
filament change, or its spool has nothing left. A print paused for any other reason, or for one the
printer did not report, is "see why it paused" (scheduler spec 4.13), for example "Visit at 14:30:
Luna, Mittens (2 printers), change the spool on Tiger, see why Simba is paused".

{4.3.13} Batches are not strictly sequential. When prints in progress already cover the rest of batch k,
the scheduler starts on batch k+1, so printers do not idle at the end of each batch.

{4.3.14} A batch closes on its own when the good count of every part reaches the required quantity. The
margin is planned surplus: it gets printed, but the batch does not wait for it to close.

{4.3.15} Stock is one pool per part, shared by all orders and queues. A batch reserves stock when it
opens.

{4.3.16} Printers that finish in the same visit should, where possible, print the same part, so the
operator can drop everything into one box instead of sorting.

{4.3.17} Print blocks. A print block is a window, one-off or weekly, in which no new print starts, set
on the farm, a location, a place or a printer, with a note and a policy: how long a print may run on
into it, whether pre-heat may begin before it ends, and whether prints start by themselves after it or
wait for a person to confirm the start. The scheduler never stops a running print; it warns instead.
The scheduler design covers blocks in its section 5.

{4.3.18} Plates for several orders. People print in kits: one cat wand handle and one scratching post
base on one bed, often for different products and orders. One print of such a plate serves every order
that needs its parts. The owner settled this on 2 November 2026 (Q6).

- When a print is created, its parts are allocated. Orders from the queues the printer serves come
  first, then the other orders of the farm. Within each group, orders whose deadline is at risk come
  first, then queue priority, order priority and the order's age, the order in which batches take
  stock (4.3.15). A part may split: two of six A clips go to the cat wands, four to another order. An
  order gets only the parts its colour rules accept (M2a design). Parts no order needs go to stock.
- While the print runs, its allocation lowers the demand of every order in it, so no other printer
  prints those parts again. The allocation is fixed when the run is created; when its parts land, a
  finished batch passes them on as M2a 3.4 says.
- Only orders from the printer's queues make a plate a candidate. A plate ranks by the highest
  priority among those of them it serves.
- When an order's forecast misses its deadline, a plate whose every part goes to orders at risk ranks
  above a plate that spends part of its bed on other orders. So when a sliced plate with only the parts
  the late order needs fits the printer, the scheduler takes it to make the deadline, and combined
  plates rank lower. A combined plate that also serves the late order may still go first when it
  saves the idle-time threshold of 4.3.3, like any step down in priority.

The scheduler design works this out in its section 9.

### 4.4 Power budget

{4.4.1} A printer holds its start cost against its power source only while a heat-up the manager started
is under way. The manager claims the units before it heats: the pre-heat of a start, or any other heat-up
it commands, such as a bed measurement. The printer then counts as heating until its bed reaches the
target, and as not heating from then on. With several beds, the heat-up lasts until every bed it heats
is within tolerance of its target.

{4.4.2} The units go back as soon as the bed reaches its target; the start sequence waits for that before
it sends the print (M2b spec 5.7, step 4), and the next start waiting for power goes at once. A heat-up
that ends early gives its units back too: a start cancelled during pre-heat, a bed that misses its
target in time, a start the last checks refuse. A start whose file names no bed temperature has no
heat-up to wait for, so it holds its units until the print is confirmed running.

{4.4.3} Heat the manager did not start holds no units: prints started from the printer's screen or by hand,
manual mode, a heater someone set. The manager does not read bed power or temperatures to guess such
heat. Some beds hold their temperature in on and off pulses, so their power reading jumps between 0 and
1 for the whole print; a guess from those readings kept a printing machine holding a unit long after its
heat-up. Keeping prints started outside the manager within a source is up to the people who start them.
(C3)

{4.4.4} Printers without a power source have no limit.

{4.4.5} Watts measured by smart plugs are a later, optional capability. Units stay the default.

{4.4.6} The scheduler plans every candidate from the printer's earliest power slot, so a staggered start
moves the print's end, its visit and its idle time (scheduler design, section 7).

### 4.5 Filament and spools

{4.5.1} Loaded filament comes from the printer when it can report it. For Klipper that is Moonraker's
Spoolman integration (the active spool). Otherwise the user sets it by hand.

{4.5.2} Spool binding is a plugin point: through Moonraker for Klipper, on the farm side for other
adapters.

{4.5.3} Consumption comes from the adapter. Klipper reports extruder usage to Spoolman itself. Estimates
from gcode metadata are a fallback for adapters that cannot report live usage.

{4.5.4} Remaining weight is an estimate with an error band. Spoolman tends to over-count usage: a 3000 g
spool typically shows 3100 to 3300 g used. When Spoolman says 0 g but the filament sensor sees filament,
the state is "remaining unknown", not empty. The sensor decides whether filament is present. A manual
correction factor covers the gap until density calibration exists. Its first step, a filament's density
from its used-up spools, is 4.5.12; the second, a filament's density on each printer, is 4.5.12a.

{4.5.5} "Spool replaced" (from the UI, a bot, a macro, a service file, or by itself after a runout,
4.5.16) binds a new, full spool of the
same filament from Spoolman. Moonraker and Spoolman write `last_used` only when a print starts, so when
several printers get new spools at once, the manager tracks its own reservations and never offers a
spool it has already handed to another printer.

{4.5.6} "Filament changed" binds a different spool or material.

{4.5.7} Runout advice. On a runout the filament sensor pauses the print; the operator swaps the spool and
resumes, so there is no stub, but the printer idles until someone arrives. At each visit the manager
gives advice per printer using the idle model from 4.3.2. Examples: "runs out ~23:30, you leave at 23:00,
about 8.5 h idle: change it now" (this leaves a stub), and "runs out ~04:00, someone arrives at 08:00:
leave it".

{4.5.8} The maximum acceptable idle time after a runout is configurable. On days flagged "avoid runouts",
the advice is to change the spool in advance. The operator decides; nothing is blocked. When the
scheduler picks a plate, a farm setting decides how a predicted runout weighs: as idle time like any
other (product first, the default), or as a last resort when nobody is there to swap the spool (spool
timing first). A day flagged "avoid runouts" switches the second on for that day (scheduler design
8.3).

{4.5.9} Choosing plates on purpose to use up a spool is a later ranking plugin.

{4.5.10} In practice filament sensors report only whether filament is present. The design does not
assume motion or tangle detection; a motion sensor, where present, is an optional capability. The
adapter reports each switch and motion sensor alike: its name, whether it is switched on and whether it
sees filament. The printer page shows each one as "Filament present", "No filament" or "Sensor off";
an off sensor's reading is not shown (4.10.7). A printer paused while any switched-on sensor sees no
filament is in the "Load filament" group of the overview (4.1.9), and its tile reads "No filament"
under the state. So is a printer that paused while a switched-on sensor saw the filament end, even if
its PAUSE macro then turns the sensor off; the mark stays until the print resumes or the job ends, and
loading a new spool alone does not clear it. The mark also survives a restart of the manager while the
same pause lasts: the same file, paused at the same print time give or take a second. A pause whose
print time moved while the manager was not watching shows as a plain pause. A printer that keeps
printing shows nothing, whatever its sensor says, except while it prints on after a runout: a printer
can print a set length more before it pauses, and then shows the countdown (design
`2026-11-27-farm-printer-config-design.md`).

{4.5.11} Spoolman is an external service (5.4). A farm may use several Spoolman instances, and each
printer is bound to one of them.

{4.5.12} Filament density from used-up spools (step 1 of density calibration, owner, 12 November 2026).
Moonraker reports to Spoolman the length a printer pulled, and Spoolman turns it into grams with the
filament's density of that moment; it stores only the grams. A density that is only nominal therefore
makes every spool of that filament weigh wrong. A used-up spool shows the real density: the grams it
held over the length it gave times the filament's cross-section. Since Spoolman keeps that length as
grams, the farm computes initial weight × the density the spool was counted at ÷ the grams Spoolman
counted as used; the diameter cancels out.

- Used-up spools are Spoolman's archived spools. The initial weight is the spool's, or the
  filament's when the spool has none, as Spoolman does.
- A spool more than 15 % away from the filament's density in Spoolman is left out as bad data, such
  as a spool archived before it was empty; so is a spool without an initial weight or any use.
- The spools left are combined by their median, to three decimals. A spool archived with some
  filament still on it can stay inside 15 % and pull a mean; with three spools or more the median
  ignores one such spool, and with two it equals the mean.
- The Filaments page lists every Spoolman filament with its density in Spoolman, the density from
  history and how many spools it comes from. "Correct" is offered where at least 2 spools remain and
  the two densities differ by 2 % or more. It asks first, then writes the density to Spoolman
  (`PATCH /api/v1/filament/{id}`, only `density`) and reads Spoolman again. It needs the permission
  `filaments.density`, which only admin has by default. The farm writes one other thing to Spoolman:
  the archive mark of an empty spool (4.5.15).
- The farm records every density it writes (filament, old and new density, when, who). Spoolman
  recomputes a spool's length from its grams with the current density, so after a correction the old
  spools would show a new density again and again. The farm instead reads each spool at the density in
  effect when it was last used, and leaves out a spool that was in use while the density changed. A
  density changed by hand in Spoolman is not known to the farm; until it writes one itself, the farm
  takes Spoolman's current density as the one the spools were counted at.

{4.5.12a} Filament density per printer (step 2 of density calibration, F162, 16 November 2026; design in
`2026-11-16-density-per-printer-design.md`). What a printer really pulls differs from the length it
reports, by its extruder's calibration and the flow the slicer sets for it. A used-up spool that stood
on one printer only, by the spool history (4.5.13), gives the filament's density on that printer by the
formula and rules of 4.5.12. From 2 such spools on, their median, to three decimals, is the filament's
density on the printer; it is kept per filament on each printer and worked out afresh, never stored or
written to Spoolman. A spool the history does not know, or one that stood on several printers, counts
for no printer. The runout forecast (4.5.14) counts a spool that stood on that printer only, or nowhere
yet, with it. The Filaments page lists each printer's density under the filament's history.

{4.5.13} Spool history (owner, 12 November 2026). Spoolman does not record which printer a spool is
on, so the farm keeps which Spoolman spool sat on which printer and tool, from when to when (table
`printer_spool_history`). The live record starts on the day this shipped; the time before comes from
each printer's own job history (F161, `2026-11-15-spool-history-design.md`). Later work reads it, such
as a filament density per printer or replaying the scheduler over past starts.

- A printer without tool macros has one stretch at a time: its active spool, as Moonraker reports it
  on connecting and on every change. A printer with `T0`, `T1`… macros (M2b spec 6.2) has one stretch
  per tool, read from the macros when the active spool changes and when a print starts; Fluidd and
  Mainsail set a tool's spool without notifying anyone. Its active spool follows the tool printing and
  is not recorded.
- The same spool seen again, as after a reconnect or a restart of the manager, changes nothing. Another
  spool ends the open stretch and starts one at the moment the farm learns of it; "no active spool"
  ends it; archiving the printer ends all of them. A change while the manager was down counts from
  when it was seen.
- Each end says what caused it: the printer reported it, a person picked the spool or entered the
  filament, "spool replaced" picked it, the spool was taken to another printer, the printer was
  archived, or the stretch comes from the job history.
- Spoolman spools are kept with the spool's filament when the farm knows it. A filament entered by hand
  is a stretch without a spool, its material and colour as entered; a new one starts when either
  changes. Nothing is kept while the printer uses another Spoolman than the farm's.
- Before the live record, Moonraker's job history names the spools of each job. A run of jobs with the
  same one spool is a stretch from the first job's start to the last one's end, with the cause
  `history`; a job with no spool or several breaks the run.
- `GET /api/spool-history` lists the stretches, of one printer or all, that overlap a time span. The
  printer's History tab shows them under Spools, the newest first.

{4.5.14} When the spool runs out (owner, 13 November 2026). The farm estimates when the loaded spool
runs out during a print and shows it as a period, not a minute.

- Each run records its filament use: points of Moonraker's `print_duration` (pauses left out) and
  `print_stats.filament_used` with the active tool, about one a minute of printing, one at each change
  of tool and one when the print completes (`print_runs.filament_curve`). `print_duration` also counts
  heating, homing and the bed mesh of the file's start G-code, and those extrude nothing, so the record
  starts once the file has extruded 60 mm: past a purge line (about 10 to 30 mm; KAMP's default is
  30 mm), while the first layer has barely begun. That moment is the run's time zero.
- Klipper divides the flow multiplier (`M221`) out of `filament_used`, so the record counts the file's
  filament and stays the same whatever the multiplier was. The spool's length is real filament: the
  estimate divides it by the printer's `gcode_move.extrude_factor`.
- A plate version's consumption is the median of the records of its last five complete runs that
  skipped no object, the same runs as its print time from history (4.2.4): at each extrusion, the
  median of the times the runs reached it. It answers how long the plate takes from one extrusion to
  another. A record that began past 120 mm missed its start, as when the manager was down, and does
  not count. A version without a record spreads the slicer's grams of the slot, turned into length,
  evenly over its print time from history, else the slicer's.
- The spool's length left is Spoolman's remaining weight over the filament's density and the
  cross-section of its diameter (1.75 mm when Spoolman gives none), with the density as Spoolman has
  it, corrected or not (4.5.12); nothing else is added. Where the filament has a density on the
  printer (4.5.12a) and the spool stood on no other printer, the length left is the whole spool (used
  plus left) at that density less the used weight at Spoolman's density, and the whole spool counts at
  that density too. The farm reads the remaining weight from its
  own Spoolman each minute, because the printer's reading changes only when its spool does. A filament
  entered by hand, or one without a density, gets no estimate.
- While a print runs at extrusion u with length L left, the spool runs out at extrusion u + L. Past
  the plate's total the spool lasts and nothing is shown. Otherwise the runout comes as long after now
  as the consumption takes from u to u + L. The current run's own pace does not scale it. Before a
  start the same is counted from u = 0 and from the moment the print begins, after the printer's
  pre-heat and start mesh.
- The length between the filament sensor and the nozzle is left out; it is small next to the rest.
  A printer that prints on after a runout (`runoutExtraMm`, design
  `2026-11-27-farm-printer-config-design.md`) pauses closer to Spoolman's end; nothing here changes.
- On a plate of one filament every tool counts. On a plate whose slots are all tools, each tool has
  its own consumption: what a run extrudes between two points belongs to the tool of the first. The
  farm tile and the printer page show the spool of the tool printing now, the only one the printer
  reports live; the start dialog shows each tool. A plate that changes filament at pauses or through a
  unit gets no estimate.
- The period is the runout of L less and L more a width, a share of the whole spool: the spool's
  length when new as far as Spoolman knows (its weight used plus left; Spoolman stops the weight left
  at zero, so a spool that ran on counts what it gave). Spoolman's error lies over the whole spool, a
  few per cent of what it was sold as, so near its end it can be all of L: on 13 November 2026 two
  3 kg spools printed on for 3 and 4 % of the spool after Spoolman said they were empty. A miss is
  measured on each run: when it can first estimate, it keeps the tool's extrusion, the length left,
  the whole spool and the spool (`print_runs.runout_check`); when a runout pauses the print with that
  spool, it keeps the extrusion then. The miss is the length the spool really gave less the length
  predicted, over the whole spool. A check kept before the whole spool was does not count. Neither
  does a miss over 25 % of the spool: the spool that ran out was another than the one predicted,
  swapped without telling the farm, and Spoolman's weight belonged to that other spool (15 November
  2026). The share is the largest miss among the latest ten counted runouts of the same filament,
  else of the same material, and from five such runouts on the second largest, so one bad runout
  cannot set it; at least 1 %, and 5 % with fewer than three such runouts. It is at least 10 g of
  filament either way, as Spoolman counts in whole grams.
- The farm tile shows the period beside the plate's name under the print's progress and end, as "spool
  20:50–21:20" in the warning tone, or "spool from 20:50" when its end reaches the print's end. The
  printer page says it in a sentence under the end. Nothing is shown when the spool lasts. The period
  never passes the end shown beside it, which may come from another estimate: one that would begin
  after the end is not shown, one that would end after it ends there. A pause moves the period on with
  the clock, as it does the end. Notifications show no print end time today, so they
  carry no runout either.
- The start dialog, and the start dialog a repeat opens when the spool may run short, show the period
  with the advice of scheduler spec 17.6: use the spool up or change it first, by the pause from the
  start of the period to the visit that would swap the spool and the limit `runoutIdleMaxMin` (the
  order's limit first). Example: "The spool runs out between 20:50 and 21:20. Nobody comes until
  08:00: a pause of about 11 h. Change the spool now."

{4.5.15} Archiving an empty spool (owner, 13 November 2026). People forget to archive a used-up spool
in Spoolman. Such a spool stays in the spool lists, and the density from history (4.5.12) misses it,
since it learns from archived spools only. The farm setting "Archive an empty spool when it is
replaced" (`spoolAutoArchive`, farm only, off by default) lets the farm do it.

- It acts when the spool history (4.5.13) ends a spool's stretch on a tool, which every spool change
  passes through: "spool replaced" from the web app or the bot, a spool picked from the list, and the
  active spool or tool spools Moonraker reports. A spool taken to another printer is not acted on.
- The farm then reads the spool from Spoolman (`GET /api/v1/spool/{id}`, not the cached list). When
  its `remaining_weight` is 0 or less and it is not archived yet, the farm archives it
  (`PATCH /api/v1/spool/{id}` with only `archived: true`) and writes `spool_archived` to the printer
  log, with the spool's id: "Spool #57 archived in Spoolman: nothing was left on it".
- A spool that still has an open stretch on another printer or tool is left alone, and so is one whose
  remaining weight Spoolman does not know.
- A Spoolman that cannot be read or refuses the write is logged on the server, and nothing else
  happens: the spool change itself is already recorded and never waits for Spoolman or fails with it.
- Off by default, because Spoolman tends to over-count use (4.5.4): a spool it shows at 0 g may still
  hold a little filament, and the owner turns this on knowing that. The switch sits under the farm's
  Spoolman in Farm settings > External services.

{4.5.16} A spool replaced at a runout (owner, 14 November 2026). After a runout a person loads a new
spool and resumes the print, and often forgets to say "spool replaced", so the spool records go wrong.
The farm works it out from what the printer did, and asks only when the facts leave doubt.

- It acts when a print paused for a runout (4.5.10, also a pause kept across a restart) prints on. A
  pause that ends any other way, such as a cancelled print, is not a replacement. The resume itself
  shows the filament is back: the print would pause again without it.
- A spool change the farm heard of during the pause settles it, and nothing more happens: "spool
  replaced" or a spool picked (4.5.5), or another active spool the printer reported (4.5.13).
- Otherwise the farm reads the weight left on the spool that ran out, from its own Spoolman (a filament
  entered by hand: the weight entered). The spool's measurement error is the half-width of the runout
  period (4.5.14): the share from the latest runouts of the filament or material (5 % with fewer than
  three) of the whole spool, at least 10 g. A whole spool Spoolman does not know, as for a filament
  entered by hand without a full weight, is the farm's full spool weight (`fullSpoolG`).
- With 0 g left, or no more than the error, the spool certainly ran out: the farm records "spool
  replaced" by itself, with no person and `via: printer`, exactly as 4.5.5 does (the oldest unused
  spool of the filament becomes the active one in Spoolman). When that is refused, such as when
  Spoolman has no unused spool of the filament, it asks instead, since a person can pick any spool.
- With more left, or a weight nobody knows, it asks "Spool replaced?". The question is the
  notification `spool_replaced_question`, whose reason is the id of the spool it is about. The web
  app shows it in Needs you under Load filament and in the Filament panel of the printer page, with
  "Yes", which opens the spool picker of "spool replaced", and "No". The bot sends it to the group
  chats and to the private chats of the people on shift at the printer's location, with "Yes", which
  does "spool replaced", and "No". The farm cannot tell who resumed: a runout pause is resumed on the
  printer, never from the farm (M2b spec 6.1).
- The question closes on any spool change of the printer (`spool_replaced`), on "No" (`spool_kept`),
  and when the printer leaves service or the farm. It stays open when the print ends, since the
  records are wrong either way, and while it is open a later runout asks nothing new.
- Until someone answers, Spoolman counts the use against the spool that ran out, as it did before.

### 4.6 Files

{4.6.1} The manager stores every uploaded file by the SHA-256 of its bytes, once, in a storage backend: a
volume (`disk`) or the database (`database`), with S3 able to come later. It is the source of truth for
plates. Queued work refers to an immutable file version. The database knows each file and who uses it;
a file nobody uses is deleted. Designed in `2026-10-30-file-storage-design.md` (backlog 12.4aj); the
pictures of 3.2c and the configuration copies of 4.15 move onto it.

{4.6.2} Files arrive by drag-and-drop in the UI, through OctoPrint-compatible upload endpoints that let
slicers upload straight to the farm, and through the public API. Each person has one slicer endpoint per
printer profile (its own URL and key), so each slicer printer preset uploads to the right profile and every
file is recorded as sent by that person (personal slicer addresses design, 2026-11-14). An address speaks
both the OctoPrint and the Moonraker upload API (slicer Moonraker API design, 2026-11-14).

{4.6.3} On upload, the manager reads slicer metadata (print time, filament weight, material,
temperatures, nozzle, thumbnails) and object names. 3MF support comes later.

{4.6.4} Files are also placed on printers, in the `gcodes` root under a path the farm sets as a
template with text tokens (customer, product, plate, version, profile, material, date), so operators
can browse them on the printer's screen. A "distribute files to printers" action pushes plates to every
printer that can print them. At dispatch the manager uploads a missing file with a checksum. Details
in the M2b design (12.4av).

{4.6.5} Marker. The manager adds a marker to files that pass through it. The print emits the marker to
the console, so the manager knows which plate is running even when someone started it from the printer
screen. The marker must not sit at the very top of the file, where it would break Moonraker's slicer and
metadata detection, and it must be harmless on printers without our macros. The main way to recognise a
plate is the unique file name the manager gives it plus the file hash; a console marker is used only where
`RESPOND` or `M118` is available. The manager keeps the hashes of both the original and the modified
file. Hiding a marker in the thumbnail was considered and dropped.

{4.6.6} The manager never overwrites or deletes a file it did not put on the printer, and remembers
every file it did (M2b design, 12.4av).

{4.6.7} A plate shared by products of several customers goes into a configurable shared folder. (C5)

{4.6.8} The manager never runs a file on a printer it was not sliced for. It checks the uploaded file
against the target printer: the profile the file came in through, the printer model and settings the
slicer wrote into the file, and the object bounding boxes against the bed size. A file sliced for a
large bed is never started on a small printer. The bed and nozzle come from the printer's profile
(3.2b); for an imported model the exact model and variant names the slicer writes into its files
(`printer_model`, `printer_variant`) are kept, so a file can be matched without guessing.

### 4.7 Reconciliation and recovery

{4.7.1} The manager regularly compares what it believes with what the printers report, and the printer
wins.

{4.7.2} While the manager was down or disconnected, people may have cleared plates and started new
prints. On reconnect the manager reads Moonraker's job history since the last state it saw, closes the
runs that ended, and adopts whatever is printing now (4.2.12).

{4.7.3} Parts from runs reconstructed this way count as good, flagged "recovered after downtime, check
rejects". (C7)

{4.7.4} After an unclean manager shutdown, new starts on a printer wait until an operator confirms
recovery, unless the printer is still on the job it had (4.1.4). The last step of a stop records it as
clean in the database, so a stop that loses the database before that counts as unclean. The compose
stack therefore stops the server before it recreates the database
([docker-compose.md](../../deployment/docker-compose.md)).

{4.7.5} When Moonraker restarts during a print, its history marks the job "interrupted" while Klipper
keeps printing. The adapter must not treat that as a failure.

### 4.8 Notifications and bots

Redesigned on 13 November 2026 in `2026-11-13-notifications-design.md`, from what four days of a farm's
records showed; not built yet. That design replaces what channels send under 4.8.5 to 4.8.10: one
message per visit in place of the "print finished" lines, the reminder and the announcement; pauses and
failures to private chats at once; messages to the person who starts prints; a record of what was sent.
The paragraphs below describe what is built until then ({12.4br}).

{4.8.1} An in-app notification centre works before any channel is configured.

{4.8.1a} Read state belongs to each person, as in a messenger: one person reading a notification leaves
it new for everyone else, and the badge counts the caller's own unread ones. The centre lists every
unread notification first, whatever its age, then the history by day. Someone with
`notifications.manage` can delete every notification for everyone.

{4.8.2} Channels are extensions. Telegram is in MVP, Google Chat comes after MVP, and more channels may
follow.

{4.8.3} One bot serves the whole farm and routes messages to chats or topics per printer group. It has
quiet hours and inline actions: plate cleared, reject, repeat, schedule overrides, spool replaced.

{4.8.3a} Quiet hours. Each person sets when their phone should stay quiet. Decided with the owner on
15 November 2026; planned in `docs/superpowers/plans/done/2026-11-15-quiet-hours.md`.

- A week of windows: each weekday has at most one, such as Monday 23:00 to 06:30 and Saturday 23:00 to
  10:00. A window that ends at or before its start ends the next day and belongs to the day it starts
  on, as in a weekly schedule (scheduler design 4.1): Friday 23:00 to 10:00 lasts until Saturday 10:00.
  Times are read in the person's own time zone.
- "Do not disturb until…": one quiet stretch on top of the week, set from the Notifications tab of the
  account page or with `/quiet` in the bot, for one hour, three hours, until morning or until a time the
  person picks. Until morning means the end of the quiet window in force or the next one to begin
  within a day, else 08:00. It can be ended early ("Turn the sound back on"); the week stays.
- During quiet hours the bot still writes to the person's private chat, but without a sound
  (`disable_notification` in Telegram). Nothing is held back and nothing is summed up afterwards: the
  messages are in the chat in the morning, and their buttons and edits work as usual.
- Danger to the hardware still rings: heaters left on without a print, a long pause with a hot nozzle
  (notifications design 7.4, once built), an overheating host, MCU or stepper driver, a driver that
  overheated or shorted, and under-voltage. A personal switch, on by default, decides it: a person who
  turns it off gets those silently too. A future "wake me on a failure" switch (notifications design
  7.2) also rings through quiet hours, since the person asked for it.
- Quiet hours outweigh shifts. A person on shift who is in quiet hours gets visit calls silently, and
  the turn of the visit call (notifications design 5.4) passes over them to the next person at once.
  When everyone on site is quiet, the call reaches everyone silently and rings nobody.
- Group chats are not affected: quiet hours belong to a person. The app, its notification centre and
  its badge are not affected either. Answers to the person's own commands and button presses keep
  their sound.
- The server works out the quiet stretches; a channel extension reads them with the linked chats and
  only decides per message whether to ring. Example: Ann's window is 23:00 to 07:00. At 02:10 "Tiger:
  print finished" arrives silently; at 02:30 "Mittens: stepper driver overheating" rings, unless Ann
  turned the switch off.

{4.8.4} A chat is linked to a user account with a one-time code from the UI. The bot ignores unknown
chats, and bot actions run with the linked user's permissions. (C8)

{4.8.4a} Language of bot messages: a private chat uses its linked user's language; a group chat uses
the farm's default language. The bot records the chat kind when the chat is linked.

{4.8.4b} Linking without typing. A channel extension reports the bot account it speaks as when it
starts (`PUT /api/channel-links/{channel}/bot`). Once the Telegram bot has reported its username, the
account page links to the bot and shows a QR code of that link. With a code, it shows a deep link
`https://t.me/<bot>?start=<code>` as a button and as a QR code: a phone camera opens the bot, "Start"
sends `/start <code>`, and the bot redeems it exactly like `/link <code>`. `/link <code>` keeps
working, and until the bot has reported, the page offers only the code and says why there is no QR
code: the bot is not running or not set up. Linking lives on the Notifications tab of the account
page, since a linked chat is how a person's notifications reach them outside the app; per-person
notification choices, such as quiet hours, will join it there. The bot answers text only:
photos, stickers, voice notes, videos and documents get no reply in any chat.

The first report is stored. A later report of the same username, as after a restart, changes
nothing. A different username is not used: any token with `channels.link` could otherwise move
everyone's deep links to a bot it controls. The server keeps it as a pending change, with who
reported it (the token's name) and when, and the page keeps linking to the stored bot. People with
`settings.manage` see the stored and the pending username in Farm settings, External services, Telegram
and either use the new
one (`POST /api/channel-links/{channel}/bot/accept` with the pending username), keep the old one
(`DELETE /api/channel-links/{channel}/bot/pending`), or clear the bot
(`DELETE /api/channel-links/{channel}/bot`), after which the next report is stored again.

{4.8.5} Notifications are grouped. Events that arrive within a short window go out as one message, and
printers finishing in the same visit produce one "visit ready" message instead of one per printer. A
phone should not buzz every minute because eight printers finished one after another.

{4.8.6} Visit reminders. When the should-go time of the next visit comes (2.1.8) and its printers
still wait, each linked chat gets one reminder naming them, for example "Time to go to the farm:
Mittens, Socks, Tiger (3 printers)". A private chat is planned with its user's settings, a group chat
with the farm settings. The server works out which reminders are due
(`GET /api/channel-links/visit-reminders`); a channel extension asks for them and sends each one once.
A reminder with the same should-go minute and any of the same printers counts as already sent.
Reminders do not go into the notification centre. Printers a person has just left waiting bring no
reminder until the minimum interval has passed. A plate that cools (4.1.8) is named only once it
has cooled. During a clearing hold (4.2.15) no reminder goes out. From M3 a reminder goes only to the
people on shift and once to the group chat (scheduler design 4.9). The announcement of planned visits
and the reminder at the should-go time describe one plan.

{4.8.6a} "On my way". A person who gets a reminder can answer "I'm going". The farm then knows who is
on the way, since when, and until when: the farm setting `onMyWayTimeoutMin` (30 minutes by default,
5 to 240) from the answer. One person is on the way at a time; a later answer by anyone replaces the
earlier one. It ends when anyone records a visit (a confirmed check, a cleared plate, a spool replaced
or a paused print resumed, on a printer in service, as in 2.1.8; a print started on a plate that waited
counts as cleared, 4.2.12), when the visit has nothing left because none of its printers waits for a
person any more (which records a visit too), when the person takes it back, or when the time runs out. The answer is kept
across a restart.

- While someone is on the way, nobody else gets a new reminder for that visit: they were told. The
  person on the way still gets theirs. The visit plan does not change; it says who is coming.
- Every other chat that was reminded of the visit, or would be reminded now, gets one new message,
  "<name> is on the way (since 17:12), no need to go", so a person who read the reminder
  and is about to leave hears of it. An edit alone would not ring the phone. The chat gets it once
  per answer; the person on the way gets none.
- If the time runs out, or the person takes the answer back, every chat is reminded again while the
  visit is still due. Taking it back within two minutes of answering reminds nobody, and everyone
  is reminded again at most once in five minutes.
- In Telegram the reminder has an "I'm going" button. In a private chat it answers for the chat's user;
  in a group, for whoever pressed it, through their own linked private chat (a group member without
  one is asked to link it first). The bot edits the reminders it has sent: the person on the way
  reads that they are, with a "Not going" button and the time everyone is reminded again; every other
  chat reads "<name> is on the way (since 14:20)" in its own language, with no button. When a
  reminder is no longer due, or a newer one replaces it, its buttons go. Chats that are not linked
  get no answer from the button.
- On the web, the next visit says who is on the way and since when. People with `printers.operate`
  get an "I'm going" button while a visit is planned, and the person on the way gets "Not going".
- Answering needs `printers.operate`, from the web (`POST`/`DELETE /api/visit/on-my-way`) or through
  a channel extension for a linked chat's user. Every screen hears changes on the event stream.
- Answering "I'm going" while no visit is due or planned is refused (409), so a button left on an old
  reminder, for example after the bot restarted, cannot keep everyone quiet before the next visit.

{4.8.7} A paused print. When the farm sees a print go into pause, it notifies once (`print_paused`),
in the app and the group chats only (4.8.8), with the cause when the readings show it: "Mittens: Print
paused: out of filament" for a runout (4.5.10), "Print paused" otherwise. Every pause notifies,
also one a person made at the printer, since the farm cannot tell who paused. The notification closes
by itself when the print resumes (`resumed`) or the job ends (`print_ended`), judged by the stored job
state, so it stays open while a paused printer is offline. The farm keeps when the pause began, and its
cause, with the printer's runtime state: after a restart of the manager "Needs you" still counts the
wait from the pause. When the pause ends, the printer log gets one entry, "Paused: out of filament,
from 14:20 to 14:35". A pause that ends while the manager is down is logged with the time the manager
next saw the printer, and a print that resumed and paused again meanwhile counts as one pause. Planned
in `docs/superpowers/plans/done/2026-11-03-pause-notification.md`.

{4.8.8} The app and the group chats only. A notification can stay out of private chats: everyone it is
for still sees it in the app, its centre and its badge, and the group chats get it, but no bot writes
to anyone's own chat. The left-on warning (4.13.6) and the paused print (4.8.7) go this way. They
matter to the people who look after the printers, not to an operator who now and then clears a plate
and starts a print; whoever wants every event on their phone turns on the group chat's
notifications. Once a permission to control printers online exists, these go to the people who hold
it instead ({12.4bg}). Planned in `docs/superpowers/plans/done/2026-11-03-group-chat-only-notifications.md`.

{4.8.9} Private chats follow shifts. A notification about a printer that names no one, such as "print
finished", "needs check", "offline", "online", a warning, a filament change or a printer database
mismatch, reaches a person's private chat only while that person is on shift at the printer's
location: from the start of a stretch of their presence (scheduler design 4.1) to its end plus their
own `visitToleranceMin`, the rule the visit reminders use. With a shift until 20:00 and a tolerance of
20 minutes, "Tiger: print finished" at 20:10 reaches the chat and one at 20:25 does not. The farm
works out who is on shift when it creates the notification and stores it with the notification, and
a channel extension sends to those private chats only.

- The app is not affected: the centre and the badge still show the notification to everyone it is for.
  Group chats get it as before.
- A person without a schedule is not on shift and gets none of these in a private chat. At a location
  without presence data, or with staffed hours alone (scheduler design 4.1a), they reach the group
  chats only.
- Notifications that name their people keep them, such as a refused start told to the person who
  pressed "Print". Farm-wide notifications, such as clearing holds and print blocks, keep their own
  choice of recipients, and the notifications of 4.8.8 stay out of private chats.

{4.8.10} The next visit after work at the printers. Some minutes after the last work at a location,
each chat gets a new message with the next planned visit there (4.3.12), for example "Visit at 16:40:
Mittens, Socks (2 printers)". Work means a visit (a confirmed check or a cleared plate on a printer in
service, 2.1.8) or a print that starts on a printer in service, from the manager, the scheduler or the
printer itself; a print that resumes after a pause does not count. Every such event starts the delay
again, so a person who clears three plates and starts three prints between 14:00 and 14:12 gets one
message at 14:27, once every new print has an end time worth telling. A print started remotely at
16:00 brings another message at 16:15.

- The visit is the planned visit, which knows the shifts: prints started at 23:00 that end at 02:00
  are announced as "Visit at 08:00" when the next shift starts then.
- When no visit is planned while printers print or wait, the message says so: "No visit planned yet:
  nobody is on shift. Mittens, Socks will wait". When nothing prints or waits, no message goes out.
- During a clearing hold (4.2.15) no message goes out.
- After it is sent, the message is edited in place as the planned visit changes, without a sound,
  until that visit is over. The next message comes after the next work at the printers.
- The delay is the setting `visitNoticeDelayMin` (15 minutes by default, 0 to 120), farm-wide with a
  personal override, as the other visit settings. 0 turns the message off. A group chat uses the farm
  value, a private chat its user's.
- It goes to the group chats and to the private chats of the people on shift at the location when it
  is due (4.8.9), not to the people of the visit: whoever just started the prints learns when to come
  back, and the next shift is not woken at 23:15; it gets its reminder at the should-go time (4.8.6).
- It does not go into the notification centre. The farm page shows the next visit anyway.
- The farm keeps the time of the last work at each location across a restart. The server works out
  which messages are due (`GET /api/channel-links/visit-notices`); a channel extension asks for them
  and sends each once.

### 4.9 Cameras

{4.9.1} The manager shows each printer's MJPEG stream and snapshot, using the URLs from Moonraker's
webcams API. By default the browser loads them through the manager's server (4.9.6), so a browser that
cannot reach the printers, such as one outside the farm's network, still sees the cameras. The camera
access setting switches a printer to direct access, where the browser loads the printer's own URLs as
before; whether it can reach them is then a networking matter for the user.
- MJPEG services (`mjpegstreamer`, `mjpegstreamer-adaptive`, `uv4l-mjpeg`, `ipstream`) play live as an
  image; any other service shows its snapshot, refreshed every five seconds. With direct access it also
  links to the stream; through the server it does not, since the server does not relay other formats
  (4.9.3) and the link would lead to an address the browser may not reach.
  The page says so when the browser cannot load a camera, rather than showing a broken image: with
  direct access that this browser cannot reach the camera's host, through the server that the server
  cannot reach the camera.
- Each camera has a "Full screen" button that shows its picture alone, at its aspect ratio and with the
  rotation and flip set for the camera. It uses the browser's Fullscreen API; where that is missing
  (Safari on an iPhone) or refused, an overlay fills the viewport instead. Esc or "Exit full screen"
  closes either, and focus goes back to the button.
- A relative webcam URL resolves against the printer's address. When that address is Moonraker's own
  port 7125, the port is dropped, because the web server in front of Moonraker serves the camera.
- Disabled webcams are not shown. In the printer settings an operator can hide any camera from the
  printer page, by name, for everyone; a camera the printer adds later is shown.

{4.9.2} The manager fetches snapshots on the server to attach them to bot messages.

{4.9.3} There is no WebRTC or go2rtc proxy for now. The camera proxy (4.9.6) relays MJPEG streams and
snapshots only.

{4.9.4} The manager controls lighting, for people looking at a camera and for pictures it takes itself.
A light has three modes (auto, on, off). In auto, a client looking at a camera holds a lease on the light,
and the light is off when nobody holds one; a lost client, a forgotten tab and a restart all end up with
the light off. Lighting differs per printer (a Klipper pin or LED, a macro, a Moonraker power device or WLED
strip, WLED over HTTP), a printer can have several lights, and one shared light can serve several printers.
Every command goes through the write guard. Designed in `2026-10-31-camera-light-design.md`.

{4.9.5} A full-screen walk-through shows the farm's printers one after another, each with its camera and state,
and the printer page has previous and next buttons. An optional slideshow turns the pages by itself, and a
setting keeps the light lease on the neighbours of the printer on screen so the next picture is already bright.
Designed in `2026-11-01-farm-walkthrough-design.md`; backlog {12.4bd}.

{4.9.6} The camera proxy. The server relays camera pictures, so the browser never needs the printer's
address.
- Camera access is a setting with its own scale: farm, location, model, profile, printer (ADR 0013),
  values `server` (the default) and `direct`. A place has no say. The printer view carries the value
  that applies, and the client builds the camera addresses from it. The farm value sits on the General
  tab of the farm settings; a location sets its own in the location dialog; a model, a profile and a
  printer in their own settings.
- `GET /api/printers/{id}/cameras/{name}/snapshot` answers one current picture, and
  `GET /api/printers/{id}/cameras/{name}/stream` a `multipart/x-mixed-replace` stream of JPEG frames.
  Both need `printers.view`, through a session or an API token. The server only fetches the URLs the
  printer itself lists for that camera, so a request cannot point it anywhere else. A disabled camera
  or an unknown name is not found. The proxy answers whatever the camera access setting says: the
  setting decides what the client loads, not what the server allows.
- A stream has one upstream connection per camera, shared by every viewer. The server splits it into
  frames and sends each viewer whole frames under its own boundary; a new viewer gets the latest frame
  at once. A viewer whose connection falls behind skips frames instead of piling them up. The upstream
  closes five seconds after the last viewer leaves, and when no frame arrives for fifteen seconds,
  which ends the viewers' responses too; the page tries again as it does for any camera that failed.
- A snapshot is kept for one second, and requests that arrive while one is being fetched wait for it,
  so a walk-through in many tabs asks the camera once.
- A camera that does not answer within five seconds, answers an error, or sends something that is not
  an image answers `502` with the code `camera_unreachable`. Frames and snapshots over 8 MB are refused
  the same way.
- Streams are long responses: they are not compressed, carry `cache-control: no-store` and
  `x-accel-buffering: no`, and have no request timeout, so a reverse proxy or tunnel in front of the
  server passes them on as they come.
- The browser's image policy still allows any http or https source, since a printer with direct access
  needs it.
- Later, if the traffic matters: a setting that caps the frames per second the server passes on. The
  first version passes every frame.

### 4.10 Findings from a real farm

A read-only survey of a real mixed farm (mainline Klipper, a vendor display fork
and a closed vendor Klipper; Moonraker API 1.5.0 on all of them) refined the design as follows.

{4.10.1} Pre-heat targets the file's first-layer bed temperature exactly, taken from Moonraker metadata.
Every surveyed `PRINT_START` waits for the bed within a small tolerance, so a bed at the right temperature
passes straight away, while an overshoot makes the printer wait for it to cool.

{4.10.2} A bed can have several heating zones (a second zone as a `heater_generic`). Pre-heat sets every
zone, and the power budget counts every bed heater.

{4.10.3} Some slicer presets send `M140 S0` right before the start macro, which switches the pre-heat off
and on again. Power units are released only on a sustained drop after the job has started, never on that
short dip.

{4.10.4} Several printers can share one gcodes directory (several Klipper instances on one host). The
manager detects shared storage, treats it as one, gives uploaded files unique names, and never overwrites
or deletes a file that any printer on that storage is printing.

{4.10.5} Cancellation is read from Moonraker's job history. Some firmwares reset the file before the base
cancel, so the live state shows standby instead of cancelled.

{4.10.6} Other firmwares already print their own `// action:` lines. Our actions use a namespaced prefix
(for example `action:plastic_barrel:plate_cleared`), and the adapter ignores everything else.

{4.10.7} Some firmwares disable filament sensors outside prints, so filament presence on an idle printer may
be unknown. Klipper reports no reason for a pause, so the adapter remembers a sensor that saw the
filament end while it was switched on and reports the pause as a runout (4.5.10). The core stores that
cause with the printer's pause (4.8.7), together with the job's file and print time, and after a restart
of the manager fills it into the printer's snapshot while the same pause lasts: the same file, its print
time within a second. A print time that moved means the print ran on and paused again while nobody
watched; that pause shows no cause unless the readings give one. The printer's own cause always wins.
One firmware calls
`M600` from its sensor; the adapter treats that as a runout pause.

{4.10.8} Printers behind a proxy such as Cloudflare may reject default HTTP client user agents. The adapter
sends its own `User-Agent`.

{4.10.9} The minimum supported Moonraker is v0.9.3 (API 1.5.0), which covers every surveyed printer,
including vendor forks on Python 3.8.

### 4.11 Catalog management

{4.11.1} The catalog has screens for parts, products and plates. A part has a name, an optional picture
(taken from a plate thumbnail) and its stock counter with manual correction.

{4.11.2} A product has a name, an optional customer, BOM lines (part, quantity, margin) and a stock
counter of complete kits with manual correction.

{4.11.3} A plate is created by uploading a gcode file, which a person confirms (M2b design, 12.4av). The manager reads the object names and proposes an
object-to-part mapping by matching names against existing parts; the user confirms it and can create new
parts on the spot.

{4.11.4} Uploading a re-sliced file creates a new version of the plate. New work uses the new version;
queued runs keep the version they were created with (4.6.1).

{4.11.5} An order is created from a product or a part, with a quantity, a batch size, a queue, a
priority and an optional deadline.

{4.11.6} Parts, products and plates referenced by history are archived, never deleted.

### 4.12 Printer database import

{4.12.1} A settings button, "Update the printer database from Orca Slicer", opens a picker modelled on
Orca Slicer's setup wizard: a list of vendors, a search, and a card with a picture for each model.
Each model is picked on its own; under a picked model its nozzle variants show as chips, with only the
0.4 mm nozzle picked at first (the first variant when there is no 0.4). Every model is listed, but
pellet (FGF) printers are hidden until the user asks to see them. Models already imported are marked.

{4.12.2} Before anything is stored the manager shows what the import will do: which models and profiles
it creates, which it updates and what changes. Applying it stores each model with its profiles in its
own transaction, so one broken model does not stop the others. A model whose picture cannot be fetched
is stored without one.

{4.12.3} The import reads only the latest stable Orca Slicer release, pinned to that release's commit, so
a tag that moves cannot mix two versions. It fetches the vendor index, the model files, the presets of
the picked nozzles with every preset they inherit from, and the model pictures; never bed textures or
3D bed models. Imported models say where they came from: "From OrcaSlicer v2.4.2 (AGPL-3.0)" with a
link to the files at that commit.

{4.12.4} The server fetches everything itself and serves the pictures from its own storage. It asks
GitHub's API a few times per release and reads files from `raw.githubusercontent.com`, a few at a
time, caching what it read by commit. A farm without internet access can point the server at an Orca
`resources/profiles` folder instead (9.4).

{4.12.5} GitHub limits how often a server may ask without a token. Farm settings take an optional
GitHub token (a classic token with no scopes is enough) and say what it is for and how to create
one. When GitHub refuses the import because of its limit, the import page says what happened, when it
can be tried again and how to add a token, and the farm gets one notification about it.

{4.12.6} Re-importing a model replaces what came from the source: the model's bed, height, nozzle
variants and picture, and the values of its imported profiles, edits made on the farm included; the
preview lists every change first. A model the source has no picture for keeps the one it has. Profiles added by hand stay, and an import never deletes a model or
a profile.

### 4.13 Printer health

Implemented after M1.5 (plan `docs/superpowers/plans/done/2026-10-27-printer-health.md`); this section
replaces backlog item 12.4a.

{4.13.1} Each printer page has a temperature chart in the spirit of Fluidd's: one line per heater and
temperature sensor, the target dashed in the same colour, the last 30 or 60 minutes. A table under it
gives the latest, target, lowest and highest value of each, which is also what a screen reader reads.
Its sensor names are the legend: someone with `printers.operate` presses one to hide or show that
line. The choice is stored on the printer, so everyone sees the same chart and it survives a
restart; a hidden sensor stays in the table, dimmed, and the scale follows the lines still shown.

{4.13.2} The core keeps the history in memory, one point every 5 seconds for 2 hours, fed by
snapshots. After a connection the adapter fills the gap from the printer's own store (Moonraker's
`server.temperature_store`, about 20 minutes), so a restart of the manager leaves no hole. History is
not stored in the database.

{4.13.3} The farm watches what printers report about their own hardware, read-only: the host's CPU
temperature and its power and clock limits (low voltage, throttling), the MCU temperature, stepper
driver flags (overheating, overheated, short circuit), whether its stepper motors are powered
(Klipper's `stepper_enable`), the printer software's own warnings and Klipper shutdowns with their
reason. The temperatures at which the host and MCU boards count as overheating are farm settings
(13.5). A board counts as overheating only when it reads at or above its limit in snapshots at least
ten seconds apart with no cooler snapshot between, and a reading of 150 °C or more is a sensor that
lost power or contact, not heat (F189): a sensor can report one wild value as a printer loses power.

{4.13.4} Each warning is one occurrence from when it appears until it has stayed away for five
minutes, however often snapshots repeat it. It raises one `printer_warning` notification when it
begins, goes to the printer log and shows on the printer page while it lasts. Open warnings
survive a restart of the manager without a second notification. A Klipper shutdown or error goes to
the log only, since the needs-check latch (4.1.4) already notifies. It is a discrete event with no
quiet period: it clears as soon as Klipper is no longer down, and a shutdown with another reason is
a new entry.

{4.13.5} A short dip in voltage shows only in the host's "since boot" flags, so those count too: a
weak power supply notifies once per boot of the host, told apart by when the host started, and goes
to the log without showing as trouble of the moment. Low voltage in force now is a warning of its own
with the usual quiet period, so a later dip still raises one.

{4.13.6} A printer left on. A printer that is online with Klipper ready, has no print running or
paused, and keeps any heater's target above zero (bed, extruder, chamber or any other heater) or any
stepper motor powered for `leftOnWarnMin` minutes opens a `left_on` warning: someone may have
forgotten it after manual work. It shows like any other warning (4.13.4) and notifies once, in the
app and the group chats only (4.8.8), and it closes, with its notification, on the first snapshot that
shows a print running or paused or nothing on. A printer out of service counts too, even one under
repair: this is the one notification of such a printer that stays open. A pre-heat the farm started itself counts like any
other heater. A paused print never counts, however long it waits: a printer paused because its
filament ran out holds its motors on so the head keeps its place. The farm only reports: it never
switches a heater or a motor off, and above all never the motors of a paused print, which would ruin
it. It counts the time in memory, from the first snapshot that shows the
printer left on, and checks every 15 seconds as well as on each snapshot, since a printer that only
holds its motors sends no updates; after a restart of the manager the count starts again, and a
warning already open stays open without a second notification. `leftOnWarnMin` is 30 minutes by
default, 0 to 1440, and 0 turns the check off; it has a farm value and overrides per model, profile
and printer (9.4b). Klipper's own `idle_timeout` usually switches heaters and motors off after 10
minutes, so this warns where that timeout is longer or does something else. Planned in
`docs/superpowers/plans/done/2026-11-03-left-on-warning.md`.

### 4.14 Host details and configuration files

Implemented with printer health (plan `docs/superpowers/plans/done/2026-10-27-printer-health.md`, task 5).

{4.14.1} Each printer page shows what the printer's host reports about itself, read-only: host name,
operating system, Klipper and Moonraker versions, CPU model, cores and usage (overall and per core;
Moonraker reports no load average), CPU temperature, memory, the disk of the print files, network
interfaces with their addresses and traffic, and uptime. Static facts are read on connect, the live
ones follow what Moonraker already streams, and the page asks again every 10 seconds.

{4.14.2} The page lists the printer's configuration files with their sizes and times. A person with
`printers.manage` opens one as plain text, read from the printer on demand and never written; config
files may hold secrets such as API keys, so seeing their content needs that permission. Only a file
the printer lists, of at most 1 MiB, is read, and the adapter sends no other HTTP request.

{4.14.3} The printer log, the host details and the configuration files with their backups sit on the
printer page's System tab, since they are seldom needed; the main view keeps the state, the print, the
cameras, the temperatures and the filament sensors. The tab is in the page's address (`?tab=system`),
so a link opens it.

### 4.15 Configuration backups

Implemented after M2.1 (plan `docs/superpowers/plans/done/2026-10-27-config-backups.md`); this section
replaces backlog item 12.4j.

{4.15.1} The farm keeps copies of each printer's configuration files. It backs a printer up when the
printer connects, every `configBackupIntervalH` hours while it stays online (farm setting, 1 to 168,
24 by default) and when a person with `printers.manage` asks. A backup only lists and reads files,
the same two read-only calls as 4.14.2, so the printer stays read-only. One printer runs one backup at
a time; asking during a run waits for it.

{4.15.2} A backup copies every file the printer lists except archives, pictures and compiled files and
files over 1 MiB. It stores a new version of a file only when the file's SHA-256 differs from the last
copy, and marks a file the printer no longer lists as removed. A file it could not copy this time,
because it grew past the limit, changed during the read or did not arrive in time from a printer that
stays connected, is skipped and never counts as removed; the others are stored as usual. A printer
that cannot be asked, or that goes away during the backup, fails the backup, and nothing is stored. A
printer that loses power still counts as connected for up to half a minute, so after a file that did
not arrive the backup asks for the file list once more before it stores anything; a printer that does
not answer has gone away. It backs up again when it reconnects.

{4.15.3} Content is stored once per printer and hash. The farm keeps the newest
`configBackupKeepVersions` versions of each file (farm setting, 1 to 1000, 50 by default) and deletes
older ones, with content nothing uses any more, at each backup. A printer's copies go when it is
deleted. When the file storage of 4.6.1 is built, the content moves there (kind `config`, backend
`database` by default) and is shared farm-wide by hash; pruning versions and deleting a printer then
release the files explicitly.

{4.15.4} A backup that found a changed, new or removed file writes one entry to the printer log, such
as "Configuration files changed: printer.cfg", as an `info` entry that is no trouble. A printer's first
backup writes none. A change raises no notification: the person who edits a printer's configuration
almost always does it on purpose and knows, and telling every chat about it would be noise. The log
and the history are there for whoever wonders later what changed. A file a connected printer did not
send gets its own `info` entry, "The printer did not send these configuration files: macros.cfg", and
the printer page names it next to the last backup. This raises no notification either: the next backup
tries again.

{4.15.5} The printer page shows each text file's history: its versions with times and sizes, and the
difference between any two, the last two by default. The server computes the difference as a unified
diff with three lines of context; added and removed lines are marked in words for screen readers as
well as in colour. Anyone who sees the printer may list the versions; reading a version or a
difference needs `printers.manage`, as in 4.14.2.

### 4.16 Kiosks

Implemented in November 2026 (design `2026-10-29-kiosk-mode-design.md`, plan
`docs/superpowers/plans/done/2026-10-29-kiosk-mode.md`); this section replaces backlog item 12.4o.

{4.16.1} A kiosk is a shared screen at the farm: a touch screen by the printers, or a display board on a
monitor or TV with nothing to press. It is a user with a row in `kiosks` and no usable password, made and
managed on Farm settings → Kiosks with `kiosks.manage`, and left out of the users on the Access page. A
new kiosk gets the built-in role `kiosk`. Whatever its roles hold, a kiosk holds at most `printers.view`,
`printers.operate` and `notifications.view`, and a display board `printers.view` alone. A kiosk never
holds an `is_admin` role.

{4.16.2} A kiosk screen reaches only the routes a screen at the printers needs; any other answers
`403 kiosk_forbidden`. At the printer it clears plates, confirms checks, changes the mode, confirms a
start the scheduler waits on, says a spool was replaced, switches heaters off and stops a printer in an
emergency. It does not restart Klipper, change the next plate, start prints or touch files (owner,
14 Nov 2026).

{4.16.3} A screen signs in without a keyboard. "Kiosk mode" on the sign-in page turns the browser into a
kiosk screen, which then shows a QR code and a keypad. A phone with `kiosks.manage` scans the code, picks
the kiosk and names the screen; only the screen that holds the pairing's secret gets the session. Or the
Kiosks tab hands out 8 digits to type on the keypad, good once for 10 minutes; five wrong codes in a
minute lock the address for a minute. A screen whose session ends shows the connect screen again.

{4.16.4} A kiosk session lasts `kioskSessionDays` days without contact (14 by default), and every
contact starts the count again. Disconnecting a screen on the Kiosks tab signs it out at once.

{4.16.5} A touch screen has a top strip with the live state, a bottom bar between Overview, Printers and
Notifications, and pages made for a finger: the next visit with the counts by state beside what needs
someone, the places in the kiosk's display style, and one printer with what to do at it. Any other page
says it is not on this screen. After `kioskBackToOverviewMin` minutes without a touch it goes back to the
overview, after `kioskScreenSaverMin` it shows a screen saver whose first touch only wakes it, and with
`kioskKeepAwake` it keeps the screen on. `kioskSize` draws it at 100, 125 or 150 %. A display board shows
the overview and every place on one screen.

{4.16.6} A kiosk can show only part of the farm: whole locations, places and single printers. It then
lists only those printers, the places and locations that hold them, their runs and decisions, plans its
visit from them alone and answers 404 for any other printer, in its event stream too. Notifications are
not narrowed.

{4.16.7} The kiosk settings have a farm value, set on the Kiosks tab, and a value per kiosk, set in its
dialog with its own language and animations (9.4a).

## 5. Architecture

### 5.1 Core and hooks

{5.1.1} The core holds the domain model, the scheduler, the power budget, the state machines and
reconciliation. Domain code gets time from an injected clock and never calls `Date.now()`.

{5.1.2} The core runs as a single instance. The advisory lock only guards against an accidental second
copy; there is no clustering or failover. (C1)

{5.1.3} The design target is up to about 50 printers per instance, which sets how much effort goes into
telemetry fan-out. (C2)

{5.1.4} The core exposes hooks built with tapable 2.3: events as `AsyncParallelHook`, guards as
`AsyncSeriesBailHook` (the first veto wins), and candidate filtering and ranking as waterfall hooks.

{5.1.5} tapable has no timeouts, so we add them. Each guard has a timeout and a fail-closed or fail-open
policy, so a dead extension can neither switch off a safety check without anyone noticing nor stop the
farm.

{5.1.6} Every hook and API is designed as if we did not know who will use it. Work items name a
capability ("API to report plate state from a camera"), never a consumer ("for the AI plugin"). An API
grows only when an implementation shows something is missing.

{5.1.7} Time zones: one global setting with an optional override per location. Schedules, visits and
notifications use the location's zone. Separately, each person can set the zone in which the UI shows
times to them; it does not change when schedules apply.

### 5.2 Printer adapters

{5.2.1} An adapter is a TypeScript package that implements `PrinterAdapter` and runs inside the core
process. It registers itself and ships its own config schema, credential fields included, so the UI can
render the connection form without adapter-specific code.

{5.2.2} An adapter converts vendor data into our model at its boundary; vendor types never leak into the
core. It emits normalised events.

{5.2.3} An adapter declares capabilities. It finds them by probing the printer, not from the model name,
and refreshes them on every reconnect. Core code branches on capabilities, never on adapter type.

{5.2.4} Credential strategies are pluggable from day one. For Moonraker: an API key by default (it never
expires and can be fetched with `GET /access/api_key` during onboarding on a trusted network); a
dedicated user with JWT login and refresh, which must not be a person's account because logging out
kills all of that user's tokens; trusted clients with no credentials; oneshot tokens for streams the
browser opens.

{5.2.5} Printer secrets are encrypted at rest and never returned by the API.

{5.2.6} The Moonraker adapter keeps one WebSocket per printer for commands and subscriptions and uses
HTTP for file transfer. It re-subscribes after every `notify_klippy_ready`. It leaves Moonraker's
`job_queue` unused, because the manager owns the queue.

{5.2.7} We write our own Moonraker client of a few hundred lines. No maintained TypeScript client with a
compatible licence exists.

{5.2.8} Printers whose configuration cannot be edited (no root access, locked vendor firmware) still work,
with fewer features: no clearing by macro, no `RESPOND` marker (hash matching instead), no
`exclude_object` rejects. The UI shows which features each printer lacks and why.

{5.2.9} Supported stacks are mainline Klipper and reasonable vendor forks. The minimum versions are in
4.10.9.

### 5.3 Remote API and extensions

{5.3.1} A thin bridge module taps the core's hooks, translates them to the public remote API and passes
commands back into the core. Switching off the remote API removes only the bridge; the core behaves the
same.

{5.3.2} The public API has three parts: REST described by OpenAPI 3.1 and generated from schemas in code
(TypeBox or zod), an event stream over WebSocket described by AsyncAPI, and remote guards as
request/response with a timeout.

{5.3.3} A typed client is generated from the OpenAPI spec. Our web UI and every extension use it; the UI
has no private shortcuts.

{5.3.4} Extensions (channels, an AI bot, camera CV, a maintenance log, an inverter-state reader) use only
the public API, with scoped API tokens. Built-in extensions run as separate processes from the same
image. Any of them can be switched off, and the core keeps working without it.

{5.3.5} Extensions and adapters declare their own permissions (6.2).

### 5.4 External services

{5.4.1} A settings page, "External services", lists the services the farm talks to. An admin adds
services there; the first type is Spoolman, and later types (smart plugs, MQTT brokers, camera servers)
are managed on the same page.

{5.4.2} A service type may have several instances. Printers and locations refer to the instance they
use.

## 6. Access control

{6.1} Roles work like Drupal's: every action requires a permission, a role is a named set of
permissions, a user may have several roles, and admins can create roles.

{6.2} The core, adapters and extensions declare their permissions. The built-in roles are a constant in
the code: for each, a machine name, a label in every supported language and the default permissions. Today
they are admin, operator, viewer and kiosk (4.16.1). A role is built-in when its machine name is in the constant, and a
feature that wants another built-in role adds an entry; it needs no migration. Every built-in role except
`admin` can be edited and deleted like any other role. Deleting asks first and says who is affected. An
upgrade only adds to them (6.2b). `admin` has an `is_admin` flag instead of a permission list. It holds
every permission the farm knows, including ones that later versions and extensions add; its stored list is
ignored and cannot be edited, it cannot be deleted, and only its labels can change. The last user with the
`admin` role cannot lose it or be deleted. Each permission says whether a kiosk may hold it (4.16.1);
`kiosks.manage` manages kiosks and their screens. The printer archive adds `printers.archive` (archive and restore; the migration gave it to every role that had `printers.manage`) and `printers.delete` (delete an archived printer for good; admin only).

{6.2a} A role's machine name is its identity. Users, API tokens and extensions refer to it, and it never
changes. A role also has labels, the names people see, one per supported language. For a new role the
machine name is a lower-case letter followed by lower-case letters, digits and underscores, 32 characters
at most, and it is locked after the first save. A new role needs at least one label, and a label is at most
80 characters. Roles from before this rule keep their names whatever they look like. A label is picked in
the viewer's language, then the farm's language, then the machine name; for a built-in role each language
first looks at the stored label and then at the label in the code. An untouched built-in role is
therefore translated by the code, and a language added later shows up without a migration. Permissions have
a label and a short hint per language in the same way: the core's come from the web message catalogs, and
adapters and extensions send theirs with the permission they declare. Example: the owner types "Camera
watchers" for a role that only watches the cameras, the form proposes `camera_watchers`, and the Ukrainian
label can be added later without touching the name.

{6.2b} The server keeps a record of what it has already delivered to built-in roles, under the key
`builtin_roles` in `system_state`, so it can tell "the owner removed this" from "this is new". On every
start, after migrations, it compares the constant with the record. A built-in role the record has not seen
is created with its default permissions, unless a role with that name already exists; that role is left
alone. A default permission the record has not seen is added to its role if the role still exists. Either
way the record is updated, and nothing is ever removed from a role. A permission the owner removed is not
added again and a deleted role is not created again. Example: the owner took `printers.operate` away from
`operator` and deleted `viewer`. A new version adds `printers.clear` to both and adds a built-in role
`kiosk`. Afterwards `operator` has `printers.clear` and still lacks `printers.operate`, `viewer` is still
gone, and `kiosk` exists once. The roles page lists deleted built-in roles with a "Restore" button, which
creates the role again with the default permissions and labels. Every other built-in role except `admin`
has "Restore defaults", which replaces its permissions with the defaults and clears its stored labels.
Restoring needs `roles.manage` and does not give the role back to the people who held it.

{6.2c} Seeing production needs a permission of its own. `orders.view` shows orders, `queues.view`
queues, `catalog.view` the catalog (parts, products, plates, filaments and customers), `stock.view`
stock, `rejects.view` the "Needs details" list (print runs whose rejects wait for their numbers or for a
check), and `presence.view` the schedules page with everyone's week. The permission that changes a thing
also shows it: `orders.manage`, `queues.manage`, `catalog.manage`, `stock.adjust`, `prints.reject` and
`presence.manage`. In the role editor the view box of such a role is ticked and locked, with a hint that
the other permission includes it. The built-in `operator` has all six; `viewer` has all but
`presence.view`. Without the permission the menu has no link to the page, and its address shows the page
title and the permission it needs.

On the server, orders, stock, the "Needs details" list with its count, someone else's weekly schedule and
everyone's week are refused without the permission. Queues and the catalog are different: the rest of the
farm reads them as a dictionary. An order names its products, parts and queue, a spool its colour, a
printer the plate it prints. So the lists of parts, products, plates, named colours, filament profiles,
customers and queues stay open to everyone signed in, and so does downloading a plate version's file,
which the print dialog shows. `catalog.view` closes the catalog pages and what only they read: the page
of a part, a product or a plate, the list of a plate version's files and the colour rule preview, which
the order form also reads with `orders.manage`. `queues.view` closes the queues page. Other pages keep showing what they already show: a printer's page
still names the order a run prints for. The list of print runs stays open; only its `details=any` filter
and the count need `rejects.view`, and who is at a location now stays with `printers.view`. The
notification that a printer's runs wait for reject numbers goes to people with `rejects.view` or
`prints.reject`, and to group chats as before. Their private chats get it only while they are on shift
at the printer's location, as with every notification about a printer.

Before this change everyone signed in saw orders, queues, the catalog, stock and the "Needs details"
list. A migration gives `orders.view`, `queues.view`, `catalog.view`, `stock.view` and `rejects.view` to
every role and every API token, so nobody loses a page. `presence.view` needs no migration: whoever saw
everyone's week had `presence.manage`, which includes it, and the built-in operator gets it through
6.2b. A user with no role at all loses these pages. Example: a custom role "Packers" has only
`printers.view`. After the update it also has the five view permissions, and the packer Ginger sees what
they saw the day before. Taking orders away from the role is one unticked box.

{6.3} MVP has local accounts with argon2 password hashes. OIDC comes later.

{6.3a} A signed-in person changes their own password on the account page, from a browser session; an API
token cannot do it. They type their current password and the new one, which follows the same rule as
everywhere else: at least 8 characters. A wrong current password is refused and nothing changes. Each try
costs the server a full password check, as a sign-in does, and no weaker. The form also asks whether to
sign out everywhere else, ticked by default. Ticked, every other session of the person ends; unticked,
they stay signed in. The session that made the change always stays, and the person's API tokens are
never touched, so a chat bot that runs on a token keeps working. Example: signed in on a laptop and a
phone, a person changes the password from the phone. With the box ticked the laptop is signed out and
the phone stays signed in; with it unticked both stay. Changing someone else's password needs
`users.manage`, on the Access page.

{6.4} An API token carries a subset of its owner's permissions. Tokens are stored as hashes, shown once,
and record when they were last used.

{6.5} Permissions are global in MVP. Scoping them per location is in the backlog.

## 7. Stack

{7.1} TypeScript everywhere, on the current Node.js LTS, in a pnpm workspaces monorepo.

{7.2} The backend uses Fastify for HTTP, WebSocket, streaming multipart uploads and schema validation.
No NestJS: its dependency injection and decorators would duplicate what the tapable core does.

{7.3} The database is PostgreSQL only, accessed through Kysely so that another dialect stays possible
(SQLite is more likely than MySQL). The design may rely on LISTEN/NOTIFY, advisory locks, jsonb and
timestamptz.

{7.4} The frontend is a React and Vite single-page app served by Fastify, with no server-side rendering.
TanStack Query and Router handle data and routes, and WebSocket events update the query cache.

{7.5} Components are built on React Aria Components for behaviour and accessibility, styled with
Tailwind v4 and our own design tokens. A lint rule bans Tailwind's default palette.

{7.5a} A form that differs from what it loaded asks before it is left, whether through a link, Back,
another tab of the page or closing its dialog: Save, Discard or Stay. Save goes on only once the save
succeeds; a refusal keeps the person on the form with the reason. Closing or reloading the browser tab
gets the browser's own prompt, since browsers allow no other there. Creating an API token is the one
exception to going on after Save: the person stays to copy the token, which is shown once. Forms that
save each change at once, such as camera choices or role ticks, have nothing to ask about.

{7.6} The operator's phone is a primary target: the app is a PWA with large clear and reject buttons.
The sign-in page and the farm page load first, so they stay small: every other page, the signed-in
frame, the messages of languages not in use and the seldom opened parts of a page load on demand, and
`pnpm check` keeps each first load under its budget in `packages/web/bundle-budget.json`
(`docs/superpowers/plans/done/2026-11-03-web-bundle-size.md`).

{7.7} Translations use Lingui with ICU messages, which handle the three Ukrainian plural forms. Strings
are extracted automatically, and CI fails when a `uk` string is missing.

{7.8} The visual language is designed from mockups before UI work starts. The designer produces the
mockups with a design MCP and the owner reviews them. (C4)

{7.9} Starting package layout, refined when the repository is scaffolded: `core`, `api` (bridge and
HTTP), `adapter-moonraker`, `moonraker-sim`, `ext-telegram`, `sdk` (generated client), `web`.

## 8. Testing

{8.1} Unit tests with vitest cover the core logic with a fake clock, so a whole simulated day runs in
milliseconds.

{8.2} A Moonraker simulator package covers heater physics (including the `heater_bed.power` curve),
accelerated print progress, runouts, errors, Klipper restarts, `exclude_object`, macro gcode responses
and Spoolman-like behaviour.

{8.3} Integration tests use the simulator, and so does the dev compose ("a farm of 20 virtual
printers"). It also powers the README demo, so nobody needs a printer to try the project.

{8.4} Contract tests run against recorded real Moonraker traffic. Recordings are scrubbed before they are
committed: names become cats and keys are removed.

{8.5} A scheduler quality simulation replays a typical week and measures idle hours, the number of
visits and the number of spool stubs. CI fails when these numbers get worse than the recorded
thresholds.

{8.6} The same simulation can replay the owner's real print history. That data stays in a gitignored
directory and is never committed.

{8.7} Playwright end-to-end tests run against the stack with the simulator. CI runs Postgres as a service
container.

{8.8} Release test runs use real Klipper and Moonraker with a simulated MCU (simulavr) in CI. Developers
and agents may run real Klipper locally to explore the API and capture traffic.

## 9. Distribution and operations

{9.1} One multi-arch image (amd64 and arm64) on GHCR. Each container runs one process: the same image
starts the core or a built-in extension depending on its command, and compose runs them as separate
services.

{9.2} The repository ships a `docker-compose.yml` with the app, Postgres and optional extensions.

{9.3} Database migrations run at start under a PostgreSQL advisory lock that the manager takes itself,
on one key, for the whole migration step. A second copy that starts meanwhile waits for the lock, says
in its log that it waits, and gives up after 10 minutes (`PB_MIGRATION_LOCK_WAIT_MIN` changes that) with
an error that names the PostgreSQL process holding the lock. This lock covers migrations only; the single-instance lock of 5.1.2 is separate.

{9.4} Environment variables cover only infrastructure and the first start: database URL, encryption
secret, host and port, secure cookies behind HTTPS, the first admin, where the web build lives, and a
local Orca Slicer profiles folder for farms without internet access (4.12.4). Everything else is
configured in the UI and stored in the database. With the file storage (4.6.1) come two more: the
folder of the `disk` backend (`PB_FILES_DIR`, required) and an optional prefix that lets nginx send the
files (`PB_FILES_ACCEL_PREFIX`). `PB_MIGRATION_LOCK_WAIT_MIN` optionally changes how long a start waits
for another copy's migrations (9.3); it is an override only, left out of the shipped compose file.

{9.4a} Settings that a person may want differently have a farm-wide default and a per-person override:
language, time zone, the next-visit tolerance, minimum interval and idle allowance, the shortest and
longest clearing duration, how the overview shows printers (4.1.10), the animations of the logo, and
later schedules and working hours where that makes sense. The kiosk settings (4.16.7) have a farm value
and a value per kiosk instead of a person's. An empty override
means "use the farm's value". A change that leaves the shortest clearing duration above the longest is
refused, for a person counting the farm values they follow. A later farm change can still do that to
a person's own value (their shortest above the farm's new longest, say); their own value then stands,
the other end moves to it in their effective settings, and their settings page says why. (ADR 0011)
The account page holds them in tabs, each saved on its own: General (language, time zone), Visits (the
visit and clearing values), Notifications (linked chats, 4.8.4), Personalisation (how the overview
looks to the person on a computer and on a phone, 4.1.10, the order of the "Needs you" groups,
4.1.9, and the walk-through's buttons, slideshow interval and lit neighbours, 4.9.5) and Tokens (API tokens, 6.4). The
address names the tab (`/account?tab=visits`), so a link opens it. The farm settings page has two
tabs in the same way: General, and Personalisation with the farm's values of the same settings.

{9.4b} Settings that depend on the printer have a farm value and an override per printer model and per
printer, along the `catalog` scale of ADR 0013 without its profile level: the cooling time (4.1.8) and
how long a printer must stay unreachable before it is reported offline (`offlineNotifyMin`, 5 minutes by
default). A printer that comes back sooner is reported neither offline nor online. How long a printer
with no print may keep a heater or its motors on before it is reported left on (`leftOnWarnMin`,
4.13.6) is set the same way, with a profile level too. A printer uses its own
value, else the value of its profile's model, else the farm's; an empty override inherits, and a printer
without a profile skips the model. The person chain of 9.4a stays apart: no setting has both a personal
and a printer override. The model form and the printer's settings page hold them in an "Own settings"
section, each empty field showing the value it inherits and where from. A new model has no printers yet,
so its form shows them only once it is saved. Next to every settings field a row of icons shows the
levels the setting can be set at (farm, model, printer, person), with a tooltip in words. The overrides
live in one table of values (`setting_values`, ADR 0013); the farm and personal values stay in their own
tables until a setting needs both chains.

{9.5} Releases use semver and release-please over Conventional Commits, with a generated changelog and
image tags `x.y.z`, `x.y` and `latest`.

{9.6} Backups are documented: `pg_dump` first, then a copy of the files volume. The default
`docker-compose.yml` runs nginx in front of the server, with the exact configuration documented (file
storage design, section 9).

{9.7} The documentation describes the networking options (LAN, VPN, Cloudflare tunnel). The product does
not implement any of them.

{9.8} The licence is AGPL-3.0.

## 10. Repository hygiene and privacy

{10.1} The repository is public. It never contains real products, customers, people's names, account
handles, locations or details of the owner's infrastructure. Examples use cats and cat toys. The rule
lives in `AGENTS.md`.

{10.2} Raw private data, such as real print history, lives in a gitignored directory.

{10.3} A local, gitignored `.private-terms` denylist is checked against staged changes by a pre-commit
hook. gitleaks runs in pre-commit and in CI.

{10.4} `AGENTS.md` holds the instructions for all coding agents, and `CLAUDE.md` imports it. The project
configures context7 and the Better Design MCP (ADR 0010). Agents follow the humanizer, avoid-ai-writing and
karpathy-guidelines skills when they write prose and code.

## 11. Milestones

Each milestone is usable on the real farm.

{11.1} M1, "see the farm": the Moonraker adapter (API key) and simulator; the overview with live state,
ETA and shelf grid; camera embeds; the notification centre; printer modes and the "needs check" latch;
local accounts and RBAC; Telegram notifications; English and Ukrainian.

{11.2} M1 builds the backend, adapter and simulator first. UI work starts after the owner has reviewed
the mockups. (C4)

{11.3} M2, "queue and clear": parts, products, plates and orders with batches, margins and stock; queues
with priority; file upload, the slicer endpoint, analysis, markers and distribution; plate cleared from
the UI, bots, macros and service files; rejects, including `exclude_object`; repeat; farm-side pre-heat;
reconciliation and recovery. It is split into M2a catalog, M2b files and printing, and M2c queues and
their consequences; the catalog is designed in `2026-10-31-m2a-catalog-design.md` (12.4ar), files and
printing in `2026-10-31-m2b-files-printing-design.md` (12.4av), queues and their consequences in
`2026-11-07-m2c-queues-design.md`. M2c also brings runs that wait for the numbers of their rejects, a recount
of a pile of parts, five service files with thumbnails drawn for each printer, the same outcomes in Telegram,
and binding an external print to a plate.

{11.4} M3, "smart scheduler", as the scheduler design (`2026-10-28-scheduler-design.md`) describes:
schedules and presence with announced changes; visits and the visit forecast for the overview and the
bots; the idle-versus-priority rule with lookahead, deadline forecast and explanations; the order of
parts within a batch, balanced kits or part by part (4.3.7); print blocks with start confirmation and
their warnings; the power budget; spools through Spoolman ("spool replaced", runout advice and the
runout setting); the settings cascade it needs (ADR 0013); the scheduler simulation on real history.

{11.5} M4, "the first public release", as `2026-11-29-public-release-design.md` describes: a few people
install the manager on their own Klipper farms, one of them with 50 or more printers. It brings a new
public repository with a rewritten history, public images for amd64 and arm64 with versions, release
notes and tested upgrades, the user documentation as a website, a README for strangers, the notification
settings on one page with quiet hours and evening and morning reports, a load test with 60 simulated
printers and its fixes, a walk through every feature never used on the real farm, documentation for agents
(an architecture overview and `docs/history/`), and the backlog items the owner chose for it. The plan is
`docs/superpowers/plans/2026-11-29-public-release.md`.

## 12. Backlog

{12.1} Integrations: Google Chat; a camera bed-check guard; Bambu, OctoPrint, Prusa and Creality Print
adapters; an agent inside Moonraker that connects out to the manager; an inverter-state sidecar that switches power
capacity.

{12.2} Energy and metrics: smart-plug watts with kWh and cost per print; MQTT and Prometheus export.
`/metrics` may come early.

{12.3} Spools: analysis of Spoolman drift (density calibration is 4.5.12 and 4.5.12a); plate ranking that uses up spools; showing spool advice (4.5.7) on the printer's own
screen.

{12.4} Platform: horizontal scaling beyond one instance (for farms past about 50 printers), maintenance
log plugin, OIDC, per-location permissions, SQLite, 3MF, YAML config
export and import, a backup button, a Helm chart, an Unraid template, a Home Assistant add-on.

{12.4a} Printer health: implemented, see 4.13.

{12.4b} Clearing hold on chosen printers. The farm-wide hold is built (4.2.15); holding only some
printers, so the rest of the farm keeps working, is left for later.

{12.4c} Printer models and profiles: moved into the design as 3.2a-3.2c and 4.12, built in M2.1
(`docs/superpowers/plans/done/2026-10-27-m2-1-printer-models.md`).

{12.4d} Telegram linking from a photo: a person who cannot scan the deep-link QR code with their phone
sends the bot a photo of it, and the bot reads the code from the picture. Until then the bot ignores
photos (4.8.4b).

{12.4e} Print block windows. A farm-wide period when no new print may start, set ahead of time (a
planned power cut, a move, maintenance) or as a weekly pattern. Each window has a policy: whether a
print may run on into the window and for how long (for example, finish if it ends within 30 minutes of
the start, but start nothing new), whether beds may be heated, whether the scheduler may plan prints
that would reach into it. When a window ends, the scheduler may start prints on its own. Moved into the
design as 4.3.17 and section 5 of the scheduler design (`2026-10-28-scheduler-design.md`), for M3.

{12.4f} Preferred print windows: the soft opposite of a block window. The scheduler tries to place as
much printing as it can inside them. With a free stretch from 22:00 to 10:00, 8 hours of printing and a
preferred window from 00:00 to 06:00, most of the 8 hours should land in the window. The reason (cheaper
power, for example) is the farm's business; the setting only names the hours.

{12.4g} Cooling before clearing: moved into the design as 4.1.8, 2.1.8 and 4.8.6
(`docs/superpowers/plans/done/2026-10-27-cooling.md`). The farm setting and its model and printer
overrides (9.4b) are built; visits and the scheduler use them from M3.

{12.4h} "On my way" on visit reminders: implemented, see 4.8.6a
(`docs/superpowers/plans/done/2026-10-27-on-my-way.md`).

{12.4i} Bed level check. A limit for the bed's deviation (the highest minus the lowest probed point),
set for the farm, a model or a printer. The farm reads the mesh a printer probed for its current print
and warns when it is far over the limit. An optional controlled measurement between prints, at a set
bed temperature, runs only when the scheduler has time to spare; it would be the first command the
manager sends to a printer, so it needs its own opt-in. Designed in
`2026-10-27-bed-level-check-design.md` and planned in `docs/superpowers/plans/2026-10-30-bed-level-check.md`;
the read-only part (quick meshes, history, warning) is built.

{12.4j} Printer configuration backups: implemented, see 4.15.

{12.4k} Statistics per printer: prints, hours, failures, idle time, how long its bed measurement takes
and how its bed deviation drifts.

{12.4l} Clearing duration per printer as a range: moved into the design as 2.1.8, 4.3.4 and 9.4a
(`docs/superpowers/plans/done/2026-10-27-clearing-time.md`). The next visit uses it; the scheduler's use of
the longest value comes with M3 (scheduler design 4.13).

{12.4m} Roles and permissions matrix. There is no "manager" role between admin and operator for now.
Revisit the matrix of built-in roles once more permissions exist, such as the one for print blocks.

{12.4n} Print speed-up. A control that lets an operator raise a running print's speed factor so it
finishes earlier, for example when a print block or a deadline is near and the scheduler warns that a
plate will not end in time.

{12.4o} Kiosk mode. A shared screen at the farm signs in once without a keyboard, by a QR code that an
administrator scans or an 8-digit code typed on an on-screen keypad, and stays signed in. A kiosk is a
user whose permissions are capped to seeing printers, working with them and reading notifications. It
is either a touch screen (overview, printers and notifications behind a bottom bar, big buttons, a
screen saver) or a display board for a monitor or TV with nothing to press. Kiosks and their screens
are managed on a "Kiosks" tab in the farm settings with a new permission, `kiosks.manage`. The same
work brings the animated logo and an "Animations" setting for everyone. Designed in
`2026-10-29-kiosk-mode-design.md`, with mockups in `docs/design/kiosk/` and the plan in
`docs/superpowers/plans/done/2026-10-29-kiosk-mode.md`. Implemented, see 4.16.

{12.4p} Built-in roles that can change. The built-in roles are the ones a fresh install creates, and
an update that adds a feature adds its permissions to them. An owner can edit and delete them like any
other role, except `admin`; deleting one asks first. Roles get a fixed machine name and labels in
several languages, and permissions get labels too. Implemented, see 6.2; designed in
`2026-10-29-builtin-roles-design.md`.

{12.4q} Printer control on the printer page: load and unload filament, cold pull, motors and
temperatures, in a "Control" tab beside the printer's status. The kiosk design leaves room for it.

{12.4r} A native kiosk app that can turn the screen's backlight off and on and wake the screen when
something needs a person. A browser can only keep the screen on.

{12.4s} An idea, not a plan: a kiosk asks "Who are you?" before an action, so that clears and checks
are recorded with a person's name instead of the screen's.

{12.4t} Password reset. A person who forgot their password can get back in without an administrator.

{12.4u} Two-factor sign-in (2FA).

{12.4v} Passkeys: signing in without a username and password.

{12.4w} Blocking users. An administrator can block a person without deleting them. The last user with
the `admin` role cannot be blocked (see `2026-10-29-builtin-roles-design.md`).

{12.4x} Changing your own password in the account page: moved to {6.3a} and built.

{12.4y} Profile fields for reference: first name, last name, display name, phone, email and messenger
handles.

{12.4z} A badge on the browser tab's icon. A dot in the corner of the barrel and a word in the tab title
say whether to go to the printers: green when you can go, orange (and "Пора") when it is time, red
(and "Біда") when a printer is in error. It reuses the overview's data, has one setting with a farm
value and a personal override, and is absent for people without `printers.view` and on kiosks.
Designed in `2026-10-29-favicon-badge-design.md`; built.

{12.4ad} Notification cleanup. Notifications about a state ("print finished, clear the plate", "needs a
check", "went offline") close by themselves when the state ends: they stay in the history, dimmed, and
leave the unread count. The grouping window `telegramGroupS` becomes `notificationGroupS`, a setting for
every channel with a farm value and a personal override (a private chat uses its user's value, a group
chat the farm's). Designed in `2026-10-30-notification-cleanup-design.md`; built.

{12.4ae} Print history. A record of every print, separate from notifications and kept when they are
deleted; an import of Moonraker's job history where a printer has it; the hours each printer has
worked; statistics on top of that (see also {12.4k}).

{12.4af} Rules for messages a channel already sent. Review whether the manager may edit or delete them.
Ideas: a mode where old messages remove themselves from the chat; a pinned message with the time of
the next visit today that is edited instead of sending a new one each time. The first step, a
`closedMessages` setting, is in the notification cleanup design.

{12.4ag} Archiving printers instead of deleting them. An archived printer is disconnected and off the
farm, but keeps its log, bed measurements, configuration backups, photo and settings, and shows them on a
read-only page in a separate archive list. It can be restored (it comes back without a place and needs a
check). Only an archived printer can be deleted, with its own permissions: `printers.archive` and
`printers.delete`. Names are unique among active printers. Designed in
`2026-10-31-printer-archive-design.md`; built.

{12.4ah} Quiet hours for the camera light. A time of day when auto mode does not switch lights, set with a
checkbox in the settings, for a printer that stands near a neighbour's window. It needs the location's time
zone and exceptions, like print blocks. Left out of `2026-10-31-camera-light-design.md` because the idle
limit, the lease timeout and the enforced mode cover the common cases.

{12.4ai} A shared key/value store for runtime state that must not live in one process: camera light
leases and states, holds and similar. Several instances in a cluster could then see the same state
(ADR 0007 keeps one instance for now).

{12.4aj} File storage: files stored once by hash in a backend (`disk` or `database`), with a table of
who uses each file, deletion when nothing does, and delivery through nginx. Designed in
`2026-10-30-file-storage-design.md`; it is the foundation for 4.6 and M2b.

{12.4ak} Moving stored files from one backend to another, with a screen or an operation for it. It also
covers moving a farm to S3 and back.

{12.4al} Printers fetching a file themselves, from a download address the manager hands out (for
example an S3 address), so the bytes do not pass through a small machine such as a Raspberry Pi. To
research: a command over SSH, or a Moonraker plugin (the agent in 12.1).

{12.4am} Reading many objects by id in one request. The API gets a batch read for its objects
(printers, models, users and the rest): a list of ids in, one response out. The web app collects the
lookups a screen makes at the same moment and sends them as one batch, as DataLoader does. It came up
with pictures: `/api/images/:id` checks on every request that a printer or a model uses the picture
as its photo, so a screen with many printers sends as many requests and runs as many checks.

{12.4an} The deployment image and `docker-compose.yml` from 9.1 and 9.2, needed before the first
release. Neither exists yet: the repository has only the development compose. The file brings up the
app, Postgres, a volume for `PB_FILES_DIR` and nginx in front, which sends stored files through
`PB_FILES_ACCEL_PREFIX`. The example in `docs/deployment/file-storage.md` then becomes this file.

{12.4ao} Dropping `images` and `config_blobs`, the read-only copies that the file storage release keeps
of what it moved (12.4aj). A migration in a later release drops them after checking that every picture
something shows is on the volume with its size and every configuration content is in the database, and
stops with both tables in place if one is not.

{12.4ap} A price for a person's trip in the scheduler. The scheduler's rule of 6.3 in the scheduler
design counts only printer idle hours, so it happily picks a shorter plate that lands before a shift
ends. In the simulation's two-shift farm, averaged over ten seeds, that costs one extra trip to the
printers in two days and 10 to 15% more clears than plain priority, for about the same printing hours.
A setting would give a trip its price in idle hours: a candidate that adds a visit must save more
than that. The simulation would then hold that the idle rule needs no more visits than priority alone.

{12.4aq} Resolving several settings at once. `resolveSetting` takes one key; a caller that needs
several walks the levels once per key. It could take a list of keys and walk the levels once. Look
at the places that read settings one by one (`effectiveSettings`, `resolvePrinterSettings`, the
scheduler's input) and move them to the batch form where it saves work.

{12.4ar} The M2a catalog: parts with colour roles, products, plates sliced for a printer profile and
filament profiles, orders with batches, margins and colour rules, and stock kept per filament. Designed
in `2026-10-31-m2a-catalog-design.md`, which replaces the counter of complete kits in 3.10 and 4.11.2.

{12.4as} Order groups: several orders under one name, for example one customer's cat wands and laser
mice, shown and changed together.

{12.4at} Creating several orders at once: in the order form, a person adds dates with a quantity for
each ("100 cat wands by Monday, 1900 by the end of the month"), and the form creates one order per
date, in a group (12.4as) if the person wants.

{12.4au} An integration with the Orca slicer's cloud, for example to read filament profiles from it.

{12.4av} M2b files and printing: uploads that a person confirms, reading gcode from the PrusaSlicer
family, plate versions with their files, slicer endpoints, files on printers under a path template,
print runs with their filaments, and starting prints by hand with farm-side pre-heat and the power
budget. Designed in `2026-10-31-m2b-files-printing-design.md`.

{12.4aw} The manager as the Spoolman endpoint for the printers' Moonraker. Moonraker on every printer
points at the manager, which passes the requests on to the farm's one Spoolman (5.4). A printer then
cannot use another Spoolman, and the check that compares a printer's Spoolman with the farm's becomes
part of setting up the printer.

{12.4ax} Reading gcode from Cura and other slicers outside the PrusaSlicer family (M2b design, 12.4av).

{12.4ay} Printers with several filament slots: the tools of an IDEX printer or a toolchanger, and
multi-material units such as Happy Hare and AFC, each with a spool per slot, and the scheduler planning
with them. Moonraker tracks one active spool per printer; the research is in
`docs/research/moonraker-multi-tool-spools.md`.

{12.4az} Deleting old versions' files from printers.

{12.4ba} Automatic cleanup of plate version files in storage, for example keeping the last 3 versions
or dropping files nobody printed for 90 days.

{12.4bb} Planning filament changes at a pause around when people are at the farm, so the scheduler can
start such plates without a person confirming each one.

{12.4bc} Print block notifications that close. A notification that a print block was set or changed stays open after the block is lifted, because it does not record which block it is about while several can be in force. Storing the block on the notification lets it close when that block is lifted or runs out, as clearing hold notifications already do. Designed in `docs/superpowers/plans/done/2026-11-01-print-block-notifications-close.md`; built.

{12.4bd} Farm walk-through (see 4.9.5): actions on a slide. The check and the cleared plate are in; start,
stop, pause and "Print" wait for printer control and the start dialog. Designed in `2026-11-01-farm-walkthrough-design.md`, which has the rest of
its backlog.

{12.4be} A dashboard display style of very large tiles with cameras, so that one or two printers fill the
screen. Only the cameras inside the browser's viewport open their streams.

{12.4bf} Filters on the dashboard page beyond the tag (by state, by model and the like, and by place). A
walk-through or a printer page opened from a filtered page inherits the filter.

{12.4bg} Printer notifications for the people who control printers. Once a permission to control
printers online exists (start, stop, pause, temperatures, moves and the like), the left-on warning
(4.13.6) and the paused print (4.8.7) go to the people who hold it, in the app and in their private
chats. Until then the app shows them to everyone and the bots send them only to the group chats
(4.8.8).

{12.4bh} An agent on the printer's side: a small process of its own on the printer's host, like the
companion of Mobileraker, that keeps a log of what happened to the printer and its prints while the
manager could not reach it, and reports it once the connection is back. The manager then knows
whether a start it sent was taken, how a print ended and what was paused, resumed or cancelled in the
meantime, instead of holding the printer for a person to resolve an unclear start (M2b R11) or
ending unfinished starts after a restart (M2b R10). Raised by the owner on 5 November 2026.
The agent should also download files from the manager instead of the manager uploading them to the
printer. That gets past the upload limits of some reverse proxies in front of the printers (a common
default is 100 MB), lets the printer download a compressed gcode ({12.4bl}) and unpack it there, and lets
printers download straight from external storage once the manager has one, for example S3 through a signed
URL. Raised by the owner on 5 November 2026, in the M2b screen review.

{12.4bi} "Upload and print once": a file from the browser or a slicer printed once without becoming a
plate, kept for a while and then removed, offered as a third choice in "Link the file". M2b prints only a
file that is already on a printer once (M2b design 5.1). Raised by the owner on 5 November 2026. Designed on
16 November 2026 as one-off files, together with service plates that yield no parts (F175,
`2026-11-16-plain-printing-design.md`): the OrcaSlicer plugin's window starts a one-off file on a chosen
printer or leaves it on the farm, the Plates page lists one-off files, and a one-off file can become a
plate later.

{12.4bj} Picking objects on a picture of the bed in "Link the file", numbered on the bed and with the file's
thumbnail beside it, for plates whose object names do not say what they are. M2b groups objects by name
(M2b screens, `docs/design/m2b/README.md`, decision 2).

{12.4bk} Exporting a file that OrcaSlicer imports as a printer profile, with the slicer address and its
key already filled in.

{12.4bl} Compressing the gcode files the manager stores. Designed in
`2026-11-07-gcode-compression-design.md`.

{12.4bm} Keeping one copy of a plate version's gcode. Each version stores its original and a marked copy
that differs by one line, so half of the gcode on a farm is duplicate bytes. The manager could keep the
marked copy's hash alone and build the file from the original when it sends it, which halves what
compression leaves. The marker's code would then have to stay byte-stable for good: a marked file built
differently no longer matches its hash, and the printer refuses it. Raised by the owner on 7 November 2026.

{12.4bn} A queue tied to a location. Two farms far apart: a queue may belong to one of them because shipping
from there is easier, and only printers of that location serve it. Raised by the owner on 7 November 2026, in
the M2c design.

{12.4bo} Excluding an object from the manager, on a picture of the bed, as Mainsail does. M2c only counts
objects excluded elsewhere.

{12.4bp} Reasons for rejects, and reject statistics per printer, plate and filament.

{12.4bq} Restoring a farm archive whose `PB_SECRET_KEY` is lost. Restore refuses a key that does not match the
archive (`2026-11-08-backup-restore-design.md`, section 4). A flag could restore it anyway and clear the
secrets that no longer decrypt, such as printer API keys, so the farm asks for them again instead of keeping
bytes nobody can read. Raised by the owner on 8 November 2026.

{12.4br} Notifications that follow the work. Channels speak about visits, as people work in visits: one
message per visit with states, called earlier and in turn; a stopped or lost print goes to private chats
at once with its reason; the person who starts prints is told of free printers; the first call of a shift
carries what happened overnight; a person on no shift who acts at the printers is asked whether they are
at the farm; every message sent and the channel of every action are recorded. Designed in
`2026-11-13-notifications-design.md` with the owner on 12 and 13 November 2026 (ADR 0020).

{12.4bs} Getting the farm ready for a visit. When a person says they are coming, or starts a visit, the
lights of the printers that wait go on, and the nozzle is heated where a spool has to be changed, to the
printing temperature read from the print's file. Designed in `2026-11-13-visit-preparation-design.md`;
built after {12.4br}. Raised by the owner on 13 November 2026.

{12.4bt} Human labels for slicer settings. The settings dialog of a plate version
(`2026-11-14-plate-version-slicer-settings-design.md`) shows keys as the slicer writes them, such as
`sparse_infill_density`. OrcaSlicer's labels and categories ("Sparse infill density", under "Strength") live
in its C++ option definitions, not in its profile files, so the catalog import cannot read them today.

{12.4bu} An OrcaSlicer plugin that sends the project with the gcode. OrcaSlicer 2.5.0 runs plugins written in
Python, and a plugin can save the open project with its models and unsaved changes
(`orca.host.plater().export_3mf_copy`). A plugin of ours would send the gcode to the person's slicer
address and the project to the project routes of `2026-11-14-plate-version-project-design.md`, so nobody
drags the project by hand. OrcaSlicer's plugin API is not final yet. Raised by the owner on 14 November 2026.
Designed in `2026-11-15-orca-plugin-design.md`, in three releases: sending in parts and compressed, links
between slicer plates and farm plates, then the project.

{12.4bv} Slicing on the server. With the project of a version stored, the farm could slice it again with the
OrcaSlicer command line, for example for another printer profile or another filament. The command line
slices a project without a display in seconds; pictures need software OpenGL. Raised by the owner on 14
November 2026 and set aside for later.

{12.4bw} Bed screws. The farm measures a printer's bed screws with Klipper's `SCREWS_TILT_CALCULATE` and
shows how far and which way to turn each one on a picture of the bed, until every screw is within
tolerance. Raised by the owner on 16 November 2026 and designed the same day in
`2026-11-16-bed-screws-design.md`. Left for later: the paper test for printers without a probe
(`[bed_screws]`) and measuring several printers at once.

{12.4bx} Service plates on a rule. A service plate (`2026-11-16-plain-printing-design.md`, section 9), such as
a single layer that cleans the bed, started by the scheduler on a rule: after every N prints of a printer,
or before its first print of the day. Raised by the owner on 16 November 2026; the design starts service
plates by hand only.

{12.5} Doubtful: a customer portal.

## 13. Left to the builder

{13.1} Exact state machine names and transitions, as long as they cover 4.2.

{13.2} Details of the idle cost function and the lookahead implementation, within the rules of 4.3.

{13.3} Marker format and placement, within the constraints of 4.6.5.

{13.4} TypeBox or zod, exact package boundaries, directory layout.

{13.5} Default values for every threshold. All thresholds must be configurable.

## 14. Designer's calls

The designer made these decisions on the owner's behalf. The owner approved all of them on 25 October
2026 (C6 after a change).

{C1} The core runs as a single instance; no clustering or failover (5.1.2).

{C2} The design target is up to about 50 printers per instance (5.1.3).

{C3} Only heat-ups the manager started count against the power budget; heat it did not start holds no
units (4.4.3). Changed on 10 November 2026: before, printers heating outside the scheduler counted too.

{C4} The designer produces UI mockups with a design MCP and the owner reviews them; M1 builds backend,
adapter and simulator first (7.8, 11.2).

{C5} Customer is an optional entity on products and queues; plates shared across customers go into a
configurable shared folder on printers (3.5, 4.6.7).

{C6} The order of parts within a batch is a queue setting, "balanced kits" or "part by part"; new queues
default to balanced kits (4.3.7).

{C7} Parts from runs reconstructed after downtime count as good and carry a "check rejects" flag
(4.7.3).

{C8} Bots link chats to accounts with a one-time code, ignore unknown chats, and act with the linked
user's permissions (4.8.4).

{C9} Catalog management as described in 4.11: parts, products and plates screens, object-to-part mapping
proposed by name, plate versions, archive instead of delete.

## 15. Resolved questions

The owner answered Q1 to Q5 on 25 October 2026 and accepted every recommendation. The answers are now
part of the design.

{Q1} What runs on the farm: 4.2.2 (bed-only pre-heat), 4.5.10 (presence-only filament sensors), 5.2.8
(reduced features without config access), 5.2.9 (supported stacks), 5.4 (external services, several
Spoolman instances), 4.10 (findings from the printer survey).

{Q2} Batches: 4.3.13 to 4.3.15.

{Q3} Deadlines: 4.3.3.

{Q4} "Needs check" latch: 4.1.4 and 4.1.6.

{Q5} Licence: 9.8.

{Q6} Plates for several orders: 3.8, 3.11, 4.3.18. The owner answered on 2 November 2026 and accepted
the designer's defaults that came with the question.
