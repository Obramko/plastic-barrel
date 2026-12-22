# A console for the printer: design

The owner asked for this on 2026-12-21, without a design interview, so the decisions here are the
builder's and are marked **[default]**. It takes back section 1.5 of the printer control design
(`2026-11-15-printer-control-design.md`), which left a console to the printer's own interface. The change
of the rule behind it is ADR 0024.

**Reworked on 2026-12-22.** The first version refused most commands during a print, print starts and
anything while another command ran. The owner decided that the console works as Fluidd's does, without
limits, and that the person who sends a command answers for it (ADR 0025).

## Why

Some work has no button in the farm: tuning a heater's PID, asking a sensor what it reads, running a macro
with a parameter, reading what Klipper said when something failed. For that a person opens Fluidd or
Mainsail on the printer, which the farm cannot see: nothing records who sent what, and the printer stays in
auto while somebody works on it.

## Goals

- Show what the printer says, with the commands every program sent it.
- Send any G-code, with an own command history and the list of the printer's commands.
- Record every command with the person who sent it.

## Not in this design

- Sending a file.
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
- A script may have several lines. Moonraker keeps it as one entry of its store, and Klipper runs the lines in
  order and stops at the first that fails.
- A line is one command. Klipper cuts it at `;` and reads the name by its own rule: `N10 G28` is `G28`,
  `m117hello` is `M117`, and `M104S200` is `M104`.
- Commands wait for each other. A bed mesh holds the queue for minutes, and `M112` in a script waits
  behind it.
- `printer.gcode.help` returns the commands that have a description, macros included. `G1`, `M104` and the
  like have none.

## What Fluidd does

Read in its source at `b9923c5` (`ConsoleCommand.vue`, `ConsoleBrowser.vue`, `store/console`):

| Fluidd | Here |
|---|---|
| Sends the text as one `printer.gcode.script`, with no check and no question, whatever the printer does | the same |
| The field takes several lines: Enter sends, Shift+Enter starts a line | the same |
| The field empties at once, and the next command goes without waiting for the one before | the same |
| The arrows walk the history from the first and the last line of the text | the same |
| `M112` alone in the field calls the emergency stop, and is sent as G-code too | `M112` on any line calls the farm's emergency stop, and no line of the text is sent |
| The field is off while Moonraker has no Klipper; a Klipper that is shut down still takes commands | the same |
| Errors come as `!!` lines of the console | the same, and under the field when they come within five seconds |
| Tab completes a command, or lists those that fit in the console | the list of commands beside the console, with a search; Tab moves on, as everywhere in the app |
| Filters, clearing, the newest line on top | not here |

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
3. **A command.** What the person typed, one line or several, goes to Klipper as it is, during a print, a
   pause, a print start or another command too. The farm refuses nothing and asks nothing; what Klipper or
   Moonraker refuses is shown as their answer. Only a printer with no Klipper to send to answers `offline`. A
   command that starts a print (`SDCARD_PRINT_FILE`, `M24`) goes too, and the farm follows that print as one
   started from Fluidd.
4. **Nothing waits for it.** The command does not take the printer's lock, so the farm's buttons and the next
   command go at once and wait in Klipper's queue, as they do behind a command from Fluidd. The answer comes
   when Klipper is done. After five seconds the request answers that the command still runs, and what comes of
   it is on the console.
5. **`M112`** goes to the farm's emergency stop at any time, past the queue, from any line of the text. Typed in
   panic, it must stop the printer.
6. **Auto and manual.** A printer in auto with no print turns manual before the command goes, as with every
   control: a person works on it, and the scheduler would start a print into that. During a print, a pause or a
   print start the mode stays. It also stays when every line only asks or shows something: `M105`, `M114`,
   `M115`, `M117`, `M118`, `STATUS`, `HELP`, `ECHO`, `GET_POSITION`, `QUERY_ADC`, `QUERY_FILAMENT_SENSOR`,
   `BED_MESH_OUTPUT`, `SET_DISPLAY_TEXT`. **[default]**
7. **A printer that waits for a check** takes commands: the console is a tool for finding out what happened.
8. **Homing after a forced move.** The farm skips homing when Klipper calls every axis homed. After
   `FORCE_MOVE` or `SET_KINEMATIC_POSITION` from the console it homes all the same, as after its own forced
   moves.
9. **The farm sees the real state.** Temperatures, homed axes and the job come from Klipper's own
   status, never from what the farm sent. Two things need care: the farm compares every heater's target
   before and after the command and records the changed ones as set by this person, as its own buttons do;
   and the control tab reads the printer again. While a print or its start runs, the farm records no heat for
   the person: the print sets the same heaters, and the farm cannot tell the two apart.
10. **The log.** Every command is an entry `console` with the person, the channel and the text; one that
    Klipper refused has its answer after it. A command that takes longer than five seconds is logged then, so
    the entry is there even if the server stops, and a refusal after that is a second entry. The output is not
    logged.
11. **Commands and history. [default]** The list of the printer's commands with their descriptions, with a
    search; a press puts the name into the field. The arrow keys walk the last 50 texts sent from this
    browser, which stay in the browser.

## The write guard

Only typed steps go to a printer as G-code (rule H19). The console is the one exception: its text does not go
through the guard at all, and nothing else may use its way.

## The screen

A tab **Console** on the printer page, after Control, for those with the permission. On top the output in a
frame of its own that follows the newest line unless the person scrolled up. Commands stand out from
answers, and errors are red and start with "Error:". A line above it says when the printer is offline or when
the next command takes it out of auto. The field with **Send** is below it and grows to eight lines. The list
of commands stands beside them, on a phone under the field. The tab loads on its own.
