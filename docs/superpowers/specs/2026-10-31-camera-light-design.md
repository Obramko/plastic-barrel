# Camera light: design

Status: designed with the owner on 2026-10-31 and built on 2026-10-31. It fills in {4.9.4} of the main design
(`2026-10-25-farm-manager-design.md`) and is planned in `docs/superpowers/plans/done/2026-10-31-camera-light.md`.

A camera shows little when the printer is dark. This design lets the farm switch the light that belongs to a
camera while someone is looking at it, and switch it off again when nobody is. It is the first feature that
sends commands to printers, and to a device that is not a printer, because somebody asked for it on screen, so
safety and permissions get as much space as the behaviour.

Values the owner did not rule on are marked **[default]** and listed in section 11.

## 1. What it does

A light has three modes in the manager: **auto**, **on** and **off**. Physically a light is only on (with a
brightness and a colour where the hardware has them) or off. Auto is the manager's own mode: the light follows
whoever is looking at a camera.

Example. Mittens prints in a dark room. Nobody is looking, so her light is off. Ann opens Mittens's page and
the camera scrolls into view: the light comes on. Ann scrolls past the camera: after a short grace period the
light goes off. Ann leaves the tab open and goes to bed: after five minutes without a mouse move or a touch
the light goes off. Ann's laptop loses its connection for good: 45 seconds later the server switches the
light off by itself. Bob opens the same camera on his phone while Ann still looks: the light stays on until
both have stopped.

The same holds for any client, not only the browser: a mobile app, a kiosk, the chat bot, a script. Anyone who
looks at a camera, or who needs a camera picture, holds a lease on the light for as long as they do (section 4).

## 2. Lights

A light is a named thing that can be switched. Two kinds exist.

Own lights of a printer. Described on a printer model, a printer profile or a printer, never stored once per
printer. A model says "light `Head`: Klipper pin `case_light`", and every printer of that model has that light.
A profile or a printer can replace a light of the same name or switch it off (`disabled`). The printer's lights
are worked out when they are used, along model, profile, printer, so changing a model reaches every printer of
it at once and needs no update, no job and no queue. A light's runtime state (mode, on or off, leases) is kept
per printer and light name.

Shared lights. A real record: one physical light that several printers use, such as a lamp over a table
or a strip along a rack. It lists the printers it serves.

A light may name the cameras it lights, by the camera's name on the printer. An empty list means all cameras
of the printer. Looking at a camera turns on every light that lights it; looking at a camera of any printer a
shared light serves turns that light on. A printer can have several lights, for example a frame strip for the
frame camera and a toolhead diode for the toolhead camera.

## 3. Kinds of light

Each kind is a typed driver. A driver builds its commands from typed fields; it never sends text a person wrote.

| Kind | Reached through | What it can do |
|---|---|---|
| Klipper `output_pin` or `pwm_tool` | the printer's Moonraker, `SET_PIN PIN=<name> VALUE=<0..1>` | on and off; brightness when the pin is PWM. State from `printer.objects.query` (`value`). |
| Klipper LED (`led`, `neopixel`, `dotstar`, and the other LED sections) | the printer's Moonraker, `SET_LED LED=<name> RED GREEN BLUE SYNC=0` | on and off, brightness, colour. State from `color_data`. |
| Klipper macro | the printer's Moonraker | a pair of macros, one for on and one for off. The state cannot be read. |
| Moonraker power device | `machine.device_power.post_device` with `on` or `off` | on and off only. A device with `locked_while_printing` is refused by Moonraker during a print (section 9). |
| Moonraker WLED strip | `machine.wled.post_strip` with `on` or `off` | on and off, brightness (1-255). No colour: the Moonraker call has none. |
| WLED over HTTP | the controller's own address, `POST /json/state` | on and off, brightness, colour. |

A shared light is driven through one printer's Moonraker (the record names that printer) or, for WLED, directly.
Smart plugs over their own protocols are not in this version.

A WLED strip that Moonraker already knows is better driven through Moonraker. WLED over HTTP exists for a
controller that is not behind a printer, which is the case on the owner's farm.

The manager never trusts a light's read-back state to decide that the camera sees well. A dazzled camera and
a slowly brightening strip both look "on" while the picture is bad. Section 6 says what the read-back is used
for.

## 4. Auto mode and leases

A lease says "someone looks at this camera". A client asks for one, keeps it alive and gives it back.

- Who holds one. A person's client (browser, app, kiosk), an API token, a chat user whose bot sends a picture
  on request, and the server itself for its own automatic pictures (section 4.5). Holding one needs
  `lights.use` (section 8).
- A client holds a lease only while it looks. In the browser that means the tab is visible and the camera's
  box is inside the viewport. Everywhere a camera can appear (the printer page, an overview, a kiosk, a future
  place) goes through the same hook, so the rule is written once. A camera the person is about to see, such
  as a neighbour of the printer on the walk-through screen, has no box: the hook takes it without one and
  holds its lease while the tab is visible (walk-through spec, section 6). Every other rule is the same.
- Heartbeat. A lease must be renewed every 15 seconds **[default]**. The server ends a lease that has not
  been renewed for 45 seconds, so a client that disappears (lost connection, killed app, closed lid) cannot keep
  the light on.
- Idle limit. The heartbeat carries how long it has been since the person last used the device (pointer,
  touch, key, scroll). When that passes the idle limit, the client stops, and the server ends the lease on its
  own as well, so a client that forgets cannot hold the light. A slideshow turning pages by itself is not
  use of the device. The client then shows "The light turned off because of inactivity". There is no button to turn it on again: moving the mouse starts a new lease.
- Many holders. The light stays on while at least one lease is alive.
- Off grace. After the last lease ends the light stays on for another 10 seconds **[default]**, so a camera
  scrolled out of view and back does not flicker.
- Sources of leases share one rule. A lease does nothing unless the light's mode is auto and the
  `light auto` setting (section 7) is on for the holder.

### 4.5 Pictures the server takes by itself

A feature that takes a camera picture without a person (the snapshot at the end of a print for a report or the
history, a check) calls one helper, `withCameraLight(printer, camera, purpose, action)`. It takes a lease for the
server, waits the turn-on delay, runs the action and gives the lease back, after which the off grace applies.
It uses the printer-level settings, with no user level. In manual mode it just runs the action. If the light
fails, the action runs anyway (section 9). The wait ends at the longest turn-on delay among the camera's lights
plus 30 seconds; a command still queued on the printer goes on, so the light may come on after the picture.
Features name the capability ("a picture of this camera"); none of them knows how a light works.

## 5. Manual mode

On and off are manual modes of the light, kept on the light and shared by everyone, and they do not expire.
Manual means manual. Leases do not touch a light in a manual mode. Brightness and colour have sliders next to
the camera in manual mode; auto takes them from the settings (section 7).

To keep people from forgetting a light on, the manual controls are hidden in a menu behind the camera's light
control rather than shown as buttons, and while a light is in a manual mode a note by the camera says "Light
switched on by hand" (or "off by hand"). Auto is the mode a light starts in. A light that is disabled or
removed forgets its manual mode, so enabling it again starts it in auto rather than in an "on" set weeks
before (answer 3 in the [tails plan](../plans/done/2026-10-31-camera-light-tails.md#questions-for-the-owner)).

Changing the mode needs `lights.control` (section 8).

## 6. Printers that control their own light

Some printers switch their own light: the firmware of some printers turns it on when a print starts and off at
the end (OpenNeptune does). The manager never changes a printer's configuration (ADR 0023 allows one exception: the farm's own webcam
entries), so it cannot silence that.
Instead a setting says who is in charge of the light, per printer, per model and per profile, with three values:

| Value | Meaning |
|---|---|
| Together with the printer | At the start of a lease the manager reads the light. If it is already on, the manager leaves it alone and does not turn it off at the end. If it is off, the manager turns it on and, when the last lease and the grace are over, off again. If the printer changes the light during a lease, the manager leaves it as it is. A light whose state cannot be read counts as off. |
| Manager only (**default**) | The manager owns the light. Nobody else touches it, so after the last lease the light is off. |
| Enforced by the manager | The manager owns the light and checks it every 30 seconds **[default]**. When the light differs from what the manager wants (on during a lease, off otherwise), the manager corrects it. This answers a print that starts at night and lights the room. |

When the manager starts, or when a printer's connection is made, a light that is owned by the manager (manager
only or enforced) and in auto mode, with no lease, is read and switched off if it is on. A light kept "together
with the printer" is left alone.

## 7. Settings

Settings follow ADR 0013. This feature adds one scale, `light`: farm, model, profile, printer, user. The
nearest value wins, so a person's own value beats the printer's, both ways. The others use the existing
`catalog` scale (farm, model, profile, printer).

| Setting | Scale | Default | Meaning |
|---|---|---|---|
| Auto light | `light` | off | Whether the holder's looking switches the light. Off at the farm until the owner turns it on, so an upgrade changes nothing by itself. |
| Idle limit | `light` | 5 minutes, or "never" | How long without use before the client lets go. A kiosk user sets "never". |
| Turn-on delay | `catalog` | 2 seconds | Time from the on command until the picture is useful. Everything that needs a picture waits it out in full (section 3). |
| Off grace | `catalog` | 10 seconds | Section 4. |
| Who controls | `catalog` | Manager only | Section 6. |
| Light level | `catalog` | 100 %, white | Brightness 1-100 % and, for kinds that have it, a colour. Kinds without them ignore it and the screen does not offer it. |

A light (own or shared) may carry its own turn-on delay, grace, who-controls and level, which win over the printer's.
That covers a printer with a slow strip and a quick diode. A shared light has no printer-wide value, so its
record holds them.

Where it appears: a "Lights" block in the settings of a model, a profile and a printer, with a drop-down of
what the printer reports (below), and a "Lights" tab in the farm settings for shared lights (`lights.manage`).
The user level sits in the person's own settings, next to the other personal values.

Candidates. The adapter reads, without writing, the pins, LEDs and macros in `printer.objects.list`, the
devices in `machine.device_power.devices` and the strips of `machine.wled.strips`. A light's form offers them
in a list; for a model it offers those of any printer of the model. A name can be typed when the printer is
offline. A name that a printer does not have makes that printer's light "not responding", with the reason
"`case_light` not found on this printer".

## 8. Safety and permissions

Permissions.

| Permission | Allows | By default |
|---|---|---|
| `lights.use` | Hold a lease: looking at a camera switches its light in auto. An API token needs it too. | viewer, operator, admin |
| `lights.control` | Change a light's mode, brightness and colour by hand. | operator, admin |
| `lights.manage` | Create and change lights, their kinds, names, addresses, descriptors on models, profiles and printers, and the settings of section 7 that are not the person's own. **Restricted**, like `users.manage`, because it chooses addresses the server will call. | admin |

The server's own automatic pictures need no person's permission; they follow the printer's settings. A kiosk
never holds `lights.use`; it takes a lease with `printers.view` instead, for the printers it shows, and never
changes a light's mode (main design 4.16.2, owner, 21 Dec 2026). This replaces the first default here, a kiosk
holding `lights.use`, which the kiosk build never allowed.

The write guard. The commands go through the one write guard the bed level and scheduler plans introduce
(`createWriteGuard`); this feature adds to its allowed list and does not build another. The guard builds each
line from typed fields:

- `SET_PIN` only for a pin the printer lists as `output_pin` or `pwm_tool`; the value is a finite number from 0
  to 1, and only 0 or 1 for a pin without PWM. A name is one token of letters, digits and underscores.
- `SET_LED` only for an LED the printer lists; colours from 0 to 1; always `SYNC=0`, so it does not reset the
  printer's idle timeout.
- A macro only by a name the printer lists as `gcode_macro`, with no parameters. A macro can do anything, so it
  is the administrator's responsibility; the form says so. It runs during a print too, queued with the print.
- A power device or a WLED strip only by a name the printer itself lists, with `on` or `off` and never `toggle`,
  because a toggle has no definite result.
- Anything else, such as `M112`, `SAVE_CONFIG`, `RESTART`, another macro or another method, is refused with
  `WriteRefusedError`.

WLED over HTTP. A typed driver, not general HTTP. It sends `POST /json/state` with `on` and `bri` (1-255)
and, for a colour, one segment with `col`; and `GET /json/state`. Nothing else: no other path, method or body.
Only addresses in private networks (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`) and names that resolve to
them are allowed; the address is checked again when the connection is made, so a changed DNS answer cannot
get around the check. No redirects are followed, a request times out after 3 seconds and a reply over 64 KB is
dropped. An environment variable of the server lifts the private-address limit, for a farm that wants it; the
web interface cannot.

## 9. Failures

- The camera and the pictures work whatever the light does. A dark picture beats none, so an automatic
  picture is taken anyway and marked "the light did not come on".
- "On": one retry after 5 seconds, then the light is marked "not responding" (a small mark by the camera;
  nothing is blocked).
- A light that is "not responding" or "stuck on" says why: its view carries the most recent failure as a code
  (`not_found` when the device does not have the light, `failed` otherwise) with a detail, the missing name or
  the device's message, that only `lights.manage` sees. The screen shows it as one muted line under the mark
  ([light failure reason plan](../plans/done/2026-11-01-light-failure-reason.md)).
- "Off": retried after 10 seconds, 30 seconds, 1 minute and then every minute until it works or someone takes
  the light into manual mode. After 3 minutes of failure the printer gets the warning "Could not switch the
  light off": one notification, also to chat extensions, cleared by itself when the light goes off.
- A light changed, disabled or deleted while it may be on is switched off through the driver it had. That "off"
  follows the same schedule and goes out at once when the printer connects. It stops when it works, when the
  device says it has no such light, when a new light takes over the same device, or when the printer leaves the
  farm. After 3 minutes of failure the printer gets the same warning under the light's old name. The retries live
  in memory, so a server restart ends them (answers 1 and 2 in the
  [tails plan](../plans/done/2026-10-31-camera-light-tails.md#questions-for-the-owner)).
- Moonraker refusing a power device that is `locked_while_printing`, a printer in the `error` or `shutdown`
  state, and a controller that is off the network all take these paths.
- Every command to a light is written to the printer's event log with who or what held the lease, what was sent
  and what came back. Everyone who sees the printer reads that line. The device's message of a failed command is
  kept apart from it and shown only to `lights.manage`, because it can name a pin or an address (section 8).

## 10. API, events and data

By capability, not by consumer.

- Leases. `POST /api/camera-leases` (`printerId`, `camera`) answers with the lease, its time to live, the
  holder's idle limit, and whether it will switch anything (`active`: false when the holder's auto setting is
  off or a light is in a manual mode); `PUT /api/camera-leases/{id}` renews it and carries `idleS`;
  `DELETE` gives it back. `lights.use`; a kiosk screen needs `printers.view` in its place. A lease belongs to
  the session or token that took it.
- Lights. `GET /api/lights` and a printer's lights with their mode, state and, when one is not ok, the reason
  (`printers.view`; the reason's detail only for `lights.manage`);
  `POST`, `PUT /{id}`, `DELETE` for shared lights and `PUT` for the descriptors on models, profiles and
  printers (`lights.manage`); `PUT /api/lights/{id}/mode` for mode, brightness and colour (`lights.control`);
  `GET` of the candidates of a printer.
- Events. A light's mode, state, "not responding" and "stuck on" changes, and a new reason, go out on the event stream, so every
  screen shows the note and marks without asking.
- Data. Descriptors for model, profile and printer lights, one table with an owner kind and owner id; shared
  lights and their printers; the manual mode and level of a light. Leases and the on or off state live in the
  server's memory in this version (see the backlog). Every new table and column gets its description in the
  migration that creates it, and `docs/schema.md` is regenerated.
- The picture helper of section 4.5, in core, with the simulator able to play a slow light and a failing one.

## 11. Values the owner did not rule on

1. Heartbeat every 15 seconds; the server ends a lease after 45 seconds without one.
2. Off grace of 10 seconds; turn-on delay of 2 seconds.
3. In "Enforced by the manager" the check runs every 30 seconds.
4. The server ends a lease itself when the heartbeat's `idleS` passes the idle limit.
5. A light may carry its own delay, grace, who-controls and level.
6. A light owned by the manager and left on across a restart is switched off when the printer connects.
7. A kiosk's lease has no idle limit ("never"): nobody touches a kiosk while it shows a camera. It takes the
   lease with `printers.view` (section 8).
8. A Telegram picture on request holds a lease for the linked user, with that user's settings and
   `lights.use`. The picture at the end of a print uses the printer's settings.
9. Colour is offered only for Klipper LEDs and WLED over HTTP; Moonraker's WLED call cannot set it.
10. Auto light is off at the farm until switched on.
11. The retry and warning times of section 9.

## 12. Backlog

- Quiet hours: a time of day when auto does not switch lights, with a checkbox in the settings. It needs the
  location's time zone and exceptions, like print blocks. {12.4ah} in the main design.
- A shared key/value store for runtime state such as leases and light states, which several instances in a
  cluster can use. {12.4ai}.
- Smart plugs over their own protocols; WLED presets; per-user quiet rules.

## 13. Effect on other designs

- The write guard of the bed level and scheduler plans gets the light commands in its allowlist. Whichever
  plan lands first creates it.
- `docs/api/permissions.md` gets the three permissions, with the kiosk flag of `lights.use`; the event and
  error docs get the new events and `WriteRefusedError` cases.
- Camera pictures taken by the server (main design 4.9.2) go through the helper of section 4.5.
- The camera component (`Cameras.tsx`) and every place that shows a camera use one hook for the lease.
- Mockups for the light control by the camera and the settings blocks go through the `better-design` skill
  and its review rules (ADR 0010) before any screen is built.
