---
title: Check a printer
description: Why a printer needs a check, what to look at for each reason, and how to confirm the check for one printer or several.
---

# Check a printer

Sometimes the manager cannot know what is on a printer's bed: it lost sight of the printer, or a print
went wrong. Then the printer shows **Needs a check**, and nothing starts on it by itself until a person
has looked. At the end of this page you know what to look at and how to say the printer is ready.

Confirming a check needs the `printers.operate` permission; operators, kiosks and admins have it.

## Where you see it

- On the **Farm** page, under **Needs you**, in the **Check** group, with the reason on each row.
- On the printer's tile and in the walk-through: **Needs a check**.
- On the printer's page: a **Needs a check** panel with the reason.
- In the Telegram bot: "needs a check". Check the printer in the app or on the kiosk; the bot has a
  button only for [a bed the camera sees something on](#when-the-camera-sees-something-on-the-bed).

![Needs you on a phone: Check 2 with Mark all 2 as checked, Ginger back after a lost connection, Smudge with its first connection, and Luna to clear](../../screenshots/en/needs-you-checks.png)

## What to look at

Go to the printer. Whatever the reason, make sure the bed is empty and nothing is in the way of the
nozzle. Then look at what the reason points to:

| Reason | What happened | What to look at |
|---|---|---|
| **First connection** | the manager has just been connected to the printer | the bed, and that the printer is the one its name says |
| **Back after a lost connection** | the manager lost sight of the printer for a while | the bed: someone may have taken a print off or left something |
| **The server restarted** / **The server stopped unexpectedly** | the manager itself restarted while the printer was not printing, and cannot vouch for it: the server was off for more than a minute or stopped unexpectedly, or the printer changed meanwhile. Before it lets an idle printer be, the manager asks Moonraker what happened while it was off: a print that ran, a changed config file or a Klipper restart brings the check, and the notification names which. A printer that stood still through a quick restart, such as an update, gets no check | the bed |
| **Print failed** | the print stopped with an error | the bed, the nozzle, and the message the printer gave (see below) |
| **Print cancelled** | someone cancelled the print | the bed and what is left of the print |
| **Klipper error** | the printer's firmware stopped with an error | the printer's message; restart Klipper (see below) |
| **Emergency stop** | someone pressed **Emergency stop**, or the firmware shut down | why it was stopped; restart the firmware (see below) |
| **Back from out of service** | the printer was out of service and is back | that the repair is done and the printer is put together |
| **The bed did not heat in time** | the bed did not reach its temperature at a start | the bed heater and its cable |
| **Homing failed before a print** | the printer could not find its axes at a start | the end stops and anything blocking an axis |
| **The camera sees something on the bed** | the farm was about to start a print and saw something on the bed (see below) | the bed: the picture shows what the farm saw |
| **The farm was restored from an archive** | the farm went back to an earlier moment, and what it knows of the printer is out of date | the bed, the loaded spool, and whether the printer prints something the farm did not start |

On the printer's page, a red box above the check panel shows what the printer itself said, such as
"Tom says: Heater extruder not heating at expected rate". Warnings about the hardware appear there too.

![Tom's page after a failed print: Tom says Heater extruder not heating at expected rate, Needs a check with Print failed, the Checked, ready to run button, and Plate to clear below](../../screenshots/en/printer-failed-print.png)

## Confirm the check

When the printer is fine and the bed is clear, press **Checked, ready to run** on its page, in the
walk-through or on the kiosk, or **Mark as checked** on its row under **Needs you**.

When two or more printers wait for a check, the **Check** group shows **Mark all 2 as checked** (with
the number). It asks first and names the printers: by confirming you say you looked at each of them.

Confirming a check does not clear a plate and does not change the printer's mode. A printer with a
failed print needs both: press **Cleared** as well (see [Clear a plate](clear-plates.md)). Confirming a
check counts as a visit, just like clearing a plate.

## When the camera sees something on the bed

Someone pressed **Cleared** on Ginger, but a cat wand handle stayed on the bed. If the owner has [picked an
AI for empty bed checks](../getting-started/ai-connections.md#2-pick-what-it-is-used-for), the farm looks at
the bed through the printer's camera before it starts a print by itself. When the AI sees something there,
the bed heater goes off, the print waits, and Ginger needs a check. The printer's page, the walk-through and
the kiosk show the picture and when it was taken.

![Ginger on a phone: Needs a check, The camera sees something on the bed, the camera's picture with its time, and the Checked, ready to run button](../../screenshots/en/printer-bed-not-empty.png)

Go and look. Take off what is there, or make sure the camera was wrong, then press **Checked, ready to run**,
or **The bed is empty, print** under the message in the chat. The farm picks a plate again, usually the same
one, and starts it without another look. Until someone answers, the farm starts nothing on this printer.

This is a safeguard for the day somebody overlooks a part. Keep checking the bed before you press
**Cleared**: the camera misses things.

- When the AI cannot tell, because the picture is dark or blurred or the head hides the bed, the farm looks
  once more a few seconds later. If it still cannot tell, the print starts and nobody is asked. The same
  happens when the camera, its light or the AI does not answer.
- A small part, a purge line or a part of the bed's colour is easy to miss.
- A printer that [homes while the bed heats](../getting-started/first-print.md#home-while-the-bed-heats) is
  looked at twice, before and after homing. Before homing the bed may stand low or the head may be in the
  way, so the farm may notice a part only after the nozzle has already gone down to home. A printer that homes
  in the print's own start G-code is looked at once, before that.
- Prints that people start are not checked. Whoever starts one looks at the bed.

The printer's log keeps what each look found, without the picture. If a camera does not see its bed well,
turn off **Look at the bed before a print** in the printer's own settings, or in those of its model or
profile.

## After a network loss or a server restart

When a location loses its network, or the server restarts, every printer there that was not printing
comes back asking for a check, each for the same reason. Three or more such printers of one location
show as one task under **Check**, such as **20 printers in Back room need a check**, with the time they
came back and the first names. **Show all** lists every printer with a link to its page, and **Next
visit** has one line for them too.

**Walk through** with the number opens the walk-through of the location's printers that need a check:
look at each one's camera and bed, and press **Checked, ready to run** on its slide. When you close the
walk-through, the **Farm** page keeps that filter until you clear it. **Mark all** with the number, above the
group, still confirms every check at once.

## Restart a stopped Klipper

After an emergency stop or a firmware error, the printer's page says **Klipper is shut down.** or that
Klipper stopped with an error, with **Restart firmware** (and **Restart Klipper** after an error).
Restarting does not mark the printer as checked: look it over and press **Checked, ready to run**
afterwards. The kiosk cannot restart Klipper.

The restart goes at once, even while a cancel or another action still waits for the printer. A firmware
restart also helps a Klipper that runs but is stuck in a command; see [When Klipper is
busy](printer-control.md#when-klipper-is-busy). Once Klipper is back, the farm heats the printer's bed
only after half a minute or more; see [Before the bed heats](confirm-starts.md#before-the-bed-heats).

## Ask why a printer stopped

**Explain** says in plain words what a stop means and what to look at first. The button is next to
**Restart firmware** on the printer's page, on the printer's row in **Needs you**, and under a failed print
in the printer's **History**. On a kiosk it stands in **Needs you** only. Nothing is explained until you
press it.

![The Why Tom stopped dialog on a phone: the printer lost contact with its control board, Smudge stopped at the same moment, three things to check in order, and Klipper's message at the bottom](../../screenshots/en/explain-stop.png)

- **What to check** lists the steps in order, the easiest first.
- When other printers stopped within ten seconds for a similar reason, the window names them: look at what
  they share, such as the power.
- **Klipper's message** at the bottom keeps the original words, for a search or for someone who knows
  Klipper.

The texts are part of the app and nothing is sent anywhere. The button shows only for the stops the farm
knows, such as a lost control board, a heater that does not heat, a wrong thermistor reading or a failed
homing. For any other stop, go by Klipper's own message. If the farm answers
[questions with an AI](../getting-started/ai-connections.md), **Explain** stands there too, and pressing it
asks the AI.

## Ask the AI about a printer

When the owner has connected an AI for **Farm questions**, you can ask it about one printer or one print,
such as "why might parts have gaps here?". **Ask AI** is on the printer's page, next to **Printer settings**,
and at each print in the printer's **History**. Under an explanation there is a field for a further
question. A kiosk has none of these.

![Ask AI about Tom on a phone: Klipper's message, a question, the answer from the farm's data, general advice from the AI under it, a field for the next question and Add photo](../../screenshots/en/ask-ai-printer.png)

- The first part of an answer comes from what the farm knows about the printer or the print. **General advice
  from the AI. It may be wrong.** marks the rest, which is what the model knows about 3D printing.
- The AI only answers. It does not touch the printer.
- If the owner allowed photos, **Add photo** takes one with the phone or from a file. **Picture from the
  camera** shows you what the printer's camera sees; it goes with your question only after you press
  **Attach this picture**. Check that nobody and nothing private is in it. The farm keeps no copy of a photo
  you ask about.

You need the `questions.ask` permission. The Telegram bot answers such questions too: see
[Ask the farm](chat-bot.md#ask-the-farm).

## Next

[Lay out the queues](queues.md).
