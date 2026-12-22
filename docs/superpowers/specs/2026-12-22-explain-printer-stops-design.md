# Explaining printer stops, and asking the AI about a printer or a print: design

Agreed with the owner on 2026-12-22. **[owner]** marks the owner's decisions, **[default]** the calls
made while writing this down.

## Why

When a printer stops, the farm shows Klipper's own words: "Lost communication with MCU 'mcu'", then four
lines about `FIRMWARE_RESTART`. An operator who does not know Klipper cannot tell from them what happened
or what to check.

The same operator has questions no message answers, such as why a part came out with gaps.

## What the live farm shows

60 days, read-only:

- The printer log holds 113 Klipper stops, and 109 of them carry one of six messages. The two most common
  are a lost link to the control board (60) and an emergency stop sent by command (31).
- On the printers still in use, the lost link was logged 36 times, on two printers of one model. In 29 of
  those the other printer stopped within two seconds. That points at shared power; nobody has checked the
  wiring. The log of one printer cannot show this. The farm can.
- `klippy.log` grows to about 80 MB a day. Moonraker answers a `Range` request, so the farm can read only
  its end.

So a small table answers nearly every stop at once and for free, and an AI is for what the table does not
know and for free questions.

## Goals

- An **Explain** button at a stop, in the app and under the stop's message in the chat. **[owner]**
- Nothing explains itself. Until a person presses the button or asks, no explanation is shown and nothing
  goes to an AI. Pages and chat messages stay as they are today. **[owner]**
- A stop the farm knows is explained by a text built into the farm, without an AI. **[owner]**
- A stop the farm does not know goes to the AI, on the same press, when one is connected. **[owner]**
- **Ask AI**: a free question about a printer or a print, with or without a photo. **[owner]**
- Klipper's own words stay visible next to every explanation.
- The explanation is in the reader's language.

## Non-goals

- Commands to a printer. The AI only answers.
- Extra text in the notification itself.
- An explanation of stops the farm caused or can already name, such as a bed that did not warm up in time.
- Watching a print for defects by camera (`docs/research/2026-11-07-print-failure-detection.md`).
- Google Chat's button: its bot can follow, the API serves any channel. **[default]**

## Anti-goals

- An operator sent to check a cable when two printers went down together.
- An AI's guess that reads like the farm's own knowledge.
- A log, a photo or a camera picture that leaves the farm without someone's consent.

## Approaches

| | How | For | Against |
|---|---|---|---|
| A | A built-in table for known stops, the AI for the rest, both on request | instant, the same answer every time, works without an AI | the texts must be written and kept |
| B | The AI explains every stop from the log | no texts to write | 109 of 113 stops would be paid for and waited for; one printer's log misses shared causes |

The owner picked A, with a separate way to ask the AI anything. **[owner]**

## Two pull requests

1. **Explain**: the table, the button in the app and in Telegram. No AI. It depends on nothing.
2. **Ask AI**: facts about a printer or a print, the log, photos, and the button. It builds on the
   questions of `2026-12-21-ask-the-farm-design.md` and comes after that pull request.

## Part 1: Explain

### What the farm knows

The farm compares the first lines of the message with the texts in Klipper's source. Some printers wrap the
message as `{"code":"key1","msg":"…","values":[…]}`; the farm looks inside. **[default]**

| Cause | Klipper says | What happened | What to check |
|---|---|---|---|
| `board_lost` | Lost communication with MCU | The printer lost contact with its control board. | power to the printer; the cable to the board, if it has one; restart the firmware |
| `board_unreachable` | Unable to connect; Failed automated reset of MCU | Klipper cannot reach the control board. | switch the printer off and on; the board's cable and power |
| `board_waiting` | Can not update MCU … as it is shutdown | The control board still waits after an earlier stop. | restart the firmware |
| `emergency_stop` | Shutdown due to webhooks request; M112 command; Command request | Someone or a program pressed emergency stop. | ask who and why; look the printer over; restart the firmware |
| `heater_slow` | Heater … not heating at expected rate | The heater is not warming up as it should. | the heater's and the sensor's wires; the silicone sock and the part fan; do not leave the printer alone on the next start |
| `sensor_out_of_range` | ADC out of range | A temperature sensor shows an impossible value. | the sensor's wire and plug |
| `driver_silent` | Unable to read / write tmc uart | A motor driver stopped answering. | power to the printer; switch it off and on; the driver on the board |
| `driver_error` | TMC … reports error | A motor driver reported a fault. | whether the motor turns freely; cooling of the board; the motor's cable |
| `host_too_slow` | Timer too close; Missed scheduling of next | The printer's computer did not keep up. | what else runs on it; its power supply and temperature; the cable to the board |
| `no_trigger` | No trigger on … after full movement | The printer reached the end of the move and the sensor did not react. | something in the way; the endstop or probe and its wire |
| `probe_uneven` | Probe samples exceed samples_tolerance | The probe measured one spot several times and got different heights. | plastic on the nozzle; a loose probe or bed |
| `move_out_of_range` | Move out of range | The file sent the head outside the printer's limits. | whether the file was sliced for this printer |
| `cold_extrude` | Extrude below minimum temp | The file tried to push filament through a cold nozzle. | the temperatures in the slicer's start code |

The exact texts, in both languages, are left to the builder. They say "check", give at most three checks,
and name the heater or the axis when the message does. A check that touches a wire says to switch the
printer off first.

An unknown message has no cause. In part 1 it gets no button. An empty message has none either.

### Printers that stopped together

For `board_lost`, `board_unreachable` and `driver_silent` the farm looks for other printers of the same
location that stopped with one of these causes within ten seconds. When it finds any, the explanation names
them and puts power first: "Tiger stopped at the same moment, so start with the power they share." **[default]**
It says "start with", since the farm sees the moment and cannot see the wiring.

The names follow the reader's permissions, as everywhere. A printer that is archived never counts.

### Where the button is

- The printer page and the walk-through, next to **Restart firmware**, for everyone who sees the printer.
- The **Needs you** list, in the row of a printer in error.
- The print history, in the row of a failed print whose reason the farm knows. A print that ended because
  Klipper shut down has no words of its own, so the farm takes the stop logged on that printer within a
  minute of the print's end. **[default]**
- Telegram, under a `needs_check`, `print_failed` or `print_cancelled` message that carries Klipper's words.
  The answer replies to that message, and in a group everyone sees it. **[owner]** knows this. The button
  stays, so another person can press it. **[default]**

In the app the button opens a dialog:

```
Why Luna stopped                                                  ×

The printer lost contact with its control board.

Tiger stopped at the same moment, so start with the power they share.

What to check
1. Power to the printer: the switch, the plug, the extension lead.
2. Switch the printer off and check the cable to the control board, if it is a separate one.
3. Then switch it on and restart the firmware.

Klipper's message
Lost communication with MCU 'mcu'
```

### API

- `stopCause`, one of the names above or null, on print runs and on notifications, over REST and on the
  event stream. A client shows the button when it is not null. A printer's warnings and log entries carry
  Klipper's message already, which the web app matches with the same function from `core`.
- `GET /api/printers/{id}/log/{entryId}/explanation` and `GET /api/print-runs/{id}/explanation`, with
  `?language=en|uk`, the reader's own when left out. They answer
  `{ cause, message, what, together, checks }`, or 404 `not_explained`. `together` is null or the sentence
  about the printers that stopped at the same moment, with their ids and names.
- `GET /api/channel-links/{channel}/{address}/notifications/{id}/explanation?actor=&language=` for a bot.
  Its answer also has `printerName`, since one message may tell of several printers.
- Permission: `printers.view`; a print's needs what reading that print needs today. A kiosk may read the
  explanations of stops on the printers it shows, for its "Needs you" list, and never a print's, whose
  history it does not show; it can never ask the AI. **[default]**

The texts live in the server, since the app and the bot say the same words. **[default]**

## Part 2: Ask AI

ask-the-farm owns the question and its answer: `POST /api/questions` with an optional
`subject: { type: 'printer' | 'print_run', id }`, the use `farm_questions`, the permission `questions.ask`,
the limits, and the dialog. This part adds what the farm knows about the subject, the log, photos and the
places to ask from.

### Where to ask

- **Ask AI** on the printer page and in a row of the print history. Shown when farm questions are on and
  the person may ask.
- Under a built-in explanation, a field for a follow-up question.
- At a stop the table does not know, **Explain** appears too, in the app and in Telegram, when farm questions
  are on and the person may ask. Pressing it asks the
  AI a fixed question, "Why did this printer stop, and what should I check?". **[default]**, the owner was
  told.

An answer has two parts. `answer` rests on the farm's facts. `advice` is the model's general knowledge and
stands apart under "General advice from the AI. It may be wrong." The whole answer names the connection.

### What the AI gets

For a printer: its state, Klipper's message, the built-in explanation if there is one, printers that stopped
together, and its log entries of the last 24 hours. Entries with a device's message that only
`lights.manage` may read are left out.

For a print: the plate, material and filament, the profile, how long it printed and how it ended, how long
each nozzle temperature was held, pauses, rejects, and the settings the slicer wrote into the file that
matter for quality (layer height, speeds, temperatures, fan), where the farm keeps them.

What a printer said is cleaned wherever it stands in these blocks: addresses, paths, file names, keys, the
printer's host and the logins of the farm's people are replaced by a placeholder.

All blocks together stay within 12 000 characters.

### The end of `klippy.log`

Sent only when the farm setting **Also send the printer's log** is on. It is off by default, on farms that
already use farm questions too. **[owner]**

- Read only when someone asks about a printer or a print that stopped. The farm reads the last 2 MB with a
  `Range` request and waits at most 5 seconds. A printer that is offline or does not answer gives a line
  that says the log could not be read, and the question is still answered. **[default]**
- The farm takes up to 80 lines before the last stop, at most 7 000 characters. When the stop is over and
  the part it read holds no stop, it sends no lines and says that the log no longer reaches back.
- Left out whole: the configuration Klipper logs when it starts, the dumps of API requests and serial
  messages at a stop, `webhooks` lines, and statistics lines except the last three.
- Replaced by a placeholder in what is left: web addresses, IP and MAC addresses, email addresses, device
  and file paths, names of gcode files, and long keys.
- A macro may write any text into the log, and such text can get through. The setting says so.

The farm shows `klippy.log` nowhere today. With the setting on, whoever sees the printer and may ask can get
an answer that draws on it. There is no extra permission. The owner was told. **[default]**

### Photos

A question can carry one photo, from the first version. **[owner]**

- Sources in the app: **Add photo** (the phone's camera or a file) and **Picture from the camera** (the
  printer's own).
- A picture from the printer's camera goes out only with the person's explicit consent and after they have
  seen it. **[owner]** The farm takes the picture, shows it, and the person presses **Attach this picture**
  or **Discard**. Each picture is agreed to on its own.
- In Telegram: a photo with the question as its caption, in a private chat. As a reply to the bot's message
  about one printer it is about that printer, and so is a question in words; otherwise it is a question
  without a subject. In a group the caption must start with `/ask`. The bot does not offer pictures from the printer's camera. **[default]**
- Photos need the farm setting **Allow photos in questions**, off by default, because the text people agreed
  to when they turned farm questions on said pictures are not sent. They also need a connection that accepts
  images. Without either, the photo buttons are not there. **[default]**
- The app makes the photo smaller before it sends it: at most 1568 pixels on the long side, JPEG. The server
  takes JPEG up to 3 MB and removes its metadata, the place it was taken among it, whatever the client did.
- The photo goes with the answering request only. The sorting request is told that a photo is attached. The
  farm keeps no copy: not in the database, the files, the log or the conversation. A follow-up question does
  not carry the earlier photo.

### What the settings say

Under **Farm questions**, two checkboxes, each with its text:

- **Also send the printer's log.** "When someone asks about a printer that stopped: up to 80 lines from the
  end of Klipper's log. The farm removes the printer's configuration, commands, addresses, file names and
  keys, but text a macro wrote may remain."
- **Allow photos in questions.** "A photo a person attaches, or a picture from the printer's camera that a
  person has looked at and attached. People or the room may be in it."

The dialog that turns farm questions on gains two lines: "for a question asked at a printer or a print:
Klipper's message, the farm's explanation of the stop with the printers that stopped at the same time, and
the printer's recent log entries in the farm;" and "for a question asked at a print also: its plate, how it
went and ended, the filament loaded, its rejected parts and spool changes; the slicer and its version, the
profiles and the settings that shape it: nozzle, layers, walls, temperatures, speeds, flow, retraction,
infill, fan, supports and brim." Its line about what is not sent says that pictures and the end of the printer's own log are sent only if
allowed below.

## User documentation

- Part 1: `daily-work/checks` (**Explain**, with a shot of the dialog) and `daily-work/chat-bot` (the button).
- Part 2: `daily-work/checks` (asking about a printer or a print, photos),
  `getting-started/ai-connections` (the two checkboxes and what they send), `daily-work/chat-bot` (photos).

## What is left to the builder

- The texts of the table in both languages.
- Which slicer settings of a print the farm already keeps and can send.
- How the dialogs look on a phone.
- The wording of the prompt for a subject, checked with made-up stops and with at least one small model.
