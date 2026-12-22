# A console for the printer: design

The owner asked for this on 2026-12-21, without a design interview, so the decisions here are the
builder's and are marked **[default]**. It takes back section 1.5 of the printer control design
(`2026-11-15-printer-control-design.md`), which left a console to the printer's own interface. The change
of the rule behind it is ADR 0024.

## Why

Some work has no button in the farm: tuning a heater's PID, asking a sensor what it reads, running a macro
with a parameter, reading what Klipper said when something failed. For that a person opens Fluidd or
Mainsail on the printer, which the farm cannot see: nothing records who sent what, and the printer stays in
auto while somebody works on it.

## Goals

- Show what the printer says, with the commands every program sent it.
- Send one line of G-code, with an own command history and the list of the printer's commands.
- Keep a print safe from a command typed by mistake.
- Record every command with the person who sent it.

## Not in this design

- Sending several lines or a file.
- The kiosk and the chat bots.
- Keeping the console's output in the database. Moonraker holds the last thousand lines, and what a person
  sent is in the printer log.

## What Klipper and Moonraker do

Read in `klippy/gcode.py`, `klippy/webhooks.py` and Moonraker's `data_store.py`, `klippy_connection.py`:

- `server.gcode_store` returns up to 1000 lines `{message, time, type}`, `type` being `command` or
  `response`. It holds the commands of **every** program that goes through Moonraker, the farm included.
  Over the websocket only the responses are pushed (`notify_gcode_response`), never the commands.
- A failed command puts `!! <message>` on the console and fails the request with the same message. An
  unknown command puts `// Unknown command:"…"` there and the request succeeds.
- A line is one command. Klipper cuts it at `;` and reads the name by its own rule: `N10 G28` is `G28`,
  `m117hello` is `M117`, and `M104S200` is `M104`. A newline starts another command.
- Commands wait for each other. A bed mesh holds the queue for minutes, and `M112` in a script waits
  behind it.
- `printer.gcode.help` returns the commands that have a description, macros included. `G1`, `M104` and the
  like have none.

## Approaches

| Approach | For | Against |
|---|---|---|
| The browser asks the server every second, and the server asks Moonraker for the lines after the last one seen (chosen) | shows the commands of other programs; the server keeps nothing; no console, no traffic | a line shows up to a second late |
| The server collects `notify_gcode_response` and streams it | immediate | misses every command sent from elsewhere; a buffer per printer to seed, trim and rebuild after each reconnect |

## The rules

1. **Who.** A permission of its own, `printers.console`. Only `admin` has it; another role gets it on the
   roles page. A kiosk can never hold it, the routes are closed to kiosks, and no bot route sends a console
   command.
2. **Output. [default]** The last 500 lines when the console opens, then the new ones about once a second
   while the tab is open. The time of the last line is the cursor: when Moonraker no longer has that line,
   because it restarted or a thousand newer ones came, the browser starts over.
3. **A command. [default]** One line of at most 500 characters with no control characters. It takes the
   printer's lock as every action does, so it never runs into a print start. The answer comes when Klipper
   is done; after five seconds the request answers that the command still runs, and the console shows it
   until it ends. Until then the printer takes no other action from the farm but the emergency stop and a
   firmware restart.
4. **During a print, and while it is paused. [default]** Only commands known neither to move, heat, wait
   nor change what the print does next:

   | Group | Commands |
   |---|---|
   | Questions and messages | `M105`, `M114`, `M115`, `M117`, `M118`, `STATUS`, `HELP`, `ECHO`, `GET_POSITION`, `QUERY_ADC`, `QUERY_FILAMENT_SENSOR`, `BED_MESH_OUTPUT`, `SET_DISPLAY_TEXT` |
   | Tuning | `M106`, `M107`, `SET_FAN_SPEED`, `M204`, `M220`, `M221`, `SET_PRESSURE_ADVANCE`, `SET_VELOCITY_LIMIT`, `SET_LED` |

   Everything else is refused: macros, commands the farm does not know, and a listed command that the
   printer's config replaces with a macro of the same name, since the macro may do anything. The refusal
   says so. Heat, pause and cancel have their own buttons, which work during a print. The other option was
   to ask "are you sure?"; refusing is the safer one, and the owner is asked about it.
5. **With no print.** Everything goes but the starts of a print (`SDCARD_PRINT_FILE`, `M23`, `M24`): the
   farm checks the plate and the spool before a print, and a console would go around both. `SAVE_CONFIG`,
   `RESTART` and `FIRMWARE_RESTART` go, as nothing is lost.
6. **`M112`** goes to the farm's emergency stop at any time, past the lock and the queue. Typed in panic, it
   must stop the printer.
7. **A printer that waits for a check** takes commands: the console is a tool for finding out what
   happened. An offline printer or a Klipper that is not ready takes none, but the output still shows while
   Moonraker answers. **[default]**
8. **Auto and manual.** A command switches an auto printer to manual, as every control does. The first group
   of the table does not: a question changes nothing. **[default]**
9. **The farm sees the real state.** Temperatures, homed axes and the job come from Klipper's own
   status, never from what the farm sent. Two things need care: the farm compares every heater's target
   before and after the command and records the changed ones as set by this person, as its own buttons do;
   and the control tab reads the printer again.
10. **The log.** Every command is an entry `console` with the person, the channel and the line; one that
    Klipper refused has its answer after the line. What the farm refuses is not logged, as nothing went to
    the printer, and neither is the output.
11. **Commands and history. [default]** The list of the printer's commands with their descriptions, with a
    search; a press puts the name into the field. The arrow keys walk the last 50 commands sent from this
    browser, which stay in the browser.

## The write guard

Until now nothing but typed steps went to a printer as G-code (rule H19). The console is the one exception,
through a check of its own in the guard: one line, the same rules 3 to 6 on the printer's last known job and
macros, and refused while the job is unknown. The typed steps keep their check, and nothing else can use the
console's.

## The screen

A tab **Console** on the printer page, after Control, for those with the permission. On top the output in a
frame of its own that follows the newest line unless the person scrolled up. Commands stand out from
answers, and errors are red and start with "Error:". A line above it says what the printer takes now, the
field with **Send** is below it, and the list of commands stands beside it, on a phone under the field. The
tab loads on its own.
