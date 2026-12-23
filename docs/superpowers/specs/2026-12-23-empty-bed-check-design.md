# Checking the bed with the camera before the farm starts a print: design

Agreed with the owner on 2026-12-23. **[owner]** marks the owner's decisions, **[default]** the calls made
while writing this down. Measurements: `docs/research/2026-12-23-empty-bed-from-camera.md`.

## Why

A person presses **Cleared** on Whiskers and a cat wand handle stays on the bed. The scheduler starts the
next plate a few minutes later, and the nozzle runs into the handle. Whoever cleared the printer is often
still near it when the bed heats, so a question at that moment can be answered.

The check is one more safeguard against a person's mistake. The person's word stays the main one. **[owner]**

## Goals

- Before the scheduler starts a print, the farm looks at the bed through the printer's camera.
- When the model clearly sees something on the bed, the farm holds the start and asks in the chat, with the
  picture. **[owner]**
- The start waits until a person answers, however long that takes. **[owner]** The owner wants to revisit
  this if it works badly.
- When the model cannot tell, the farm looks once more a few seconds later, since the light may not have
  come on yet or the camera may be blinded. If it still cannot tell, the print starts as today and nobody
  is asked. **[owner]**
- Nothing leaves the farm until the owner picks an AI connection for this use.

## Non-goals

- Starts a person asks for. Whoever starts a print by hand answers for the bed. **[default]** A start of
  the scheduler's that a person confirmed is still the scheduler's, and the farm looks.
- Clearing a plate, or starting anything, because the camera saw an empty bed ({4.2.14} of the main spec).
- Watching a running print.
- Comparison with a saved picture of the empty bed. The research shows why it fails where the bed moves.
- A route for programs outside the farm to report what is on a bed. The hook below is named and shaped for
  it; the route waits for someone who needs it. **[default]**

## Anti-goals

- An "empty" that makes the farm less careful than it is today.
- A printer that stands still because a camera, a light or a provider failed.
- So many needless questions that people press the button without looking.

## Approaches

| | How | For | Against |
|---|---|---|---|
| A | The held start becomes a check: the run ends as cancelled and the printer shows **Needs a check** with the new reason "something is on the bed" | the state, its places in the app and on the kiosk, the notification and its routing exist; it survives a restart of the server | the run appears in the history as cancelled; the bed heats again after the answer |
| B | The run stays open and waits, like a start that waits for power | the start goes on where it stopped | the printer's lock, the power slot and the bed heat need rules for a wait of hours; a restart of the server loses the wait |
| C | A new reason under **Confirm start** | the words fit | that question is asked before the farm reserves the start and heats the bed, and the bed is best seen after homing |

A, as the builder's call. **[default]** The owner decided what people see and not how it is kept.

## What happens

1. The scheduler starts a plate. The file uploads and the bed heats, as today.
2. The farm looks at the bed as soon as the heating begins. A printer that homes while heating is looked at
   before the homing, for at most 30 seconds, and again after it. The bed keeps heating meanwhile.
3. The look:
   - "empty": the start goes on.
   - "something is there": the start is held at once.
   - "cannot tell": five seconds later the farm looks again. **[default]** for the five seconds. A second
     "cannot tell" lets the start go on. The look before the homing is not repeated: the one after it
     follows anyway.
4. If the bed is warm before the look is over, the start waits for it. The looks after the homing get 60
   seconds together. **[default]** After that the start goes on as today.
5. The start goes on too when the printer has no camera that gives pictures, when the light, the camera or
   the provider fails, or when the model's answer cannot be read.

6. A start that ends for any other reason takes its look along: nothing homes, asks the model or keeps the
   light on after it.

### Why look before the homing too

Homing moves the nozzle down to the bed, so a handle left there is hit before a look that waits for the
homing. In the research frames with the head and the bed where the last print left them, the model
recognised the finished part in 4 of 6 lit frames, and gave no false alarm in 4 frames taken right after a
clear. So the early look is worth having, and it can only hold a start, never replace the later look.

**The limit.** The early look sees less. On an enclosed printer whose bed sinks after a print, small things
are out of the camera's sight until the homing brings the bed up. There the nozzle can still touch a
leftover while homing, and the farm notices it only afterwards. A printer that homes in the print's own
start G-code gets one look, before that code runs. The user documentation says so.

### A held start

- The bed's heat goes off, the power slot is given back and the run ends as cancelled with the reason
  `bed_not_empty`. Its row in the queue gets its plate back, as after any cancelled start.
- The printer needs a check with the reason `bed_not_empty`. Its plate stays cleared. A failed-start
  notification is not sent besides, since the check already says it. **[default]**
- Any later way to say the check is done answers the question: the chat button, **Checked, ready to run** on
  the printer's page, in the walk-through and on the kiosk, **Mark as checked** on the **Farm** page.
- After that the scheduler decides again. It normally picks the same plate, but an urgent order may have
  come in meanwhile.
- The next start does not look at the bed: a person has just answered for it. Otherwise the same shadow
  would hold the same start again. The answer counts until a print begins on that printer. It is kept in
  memory, so a restart of the server costs at most one more question. **[default]**

### In the chat

The message is the printer's usual check notification, with its routing, quiet hours and closing:

```
Whiskers: needs a check: the camera sees something on the bed. The next print waits
[ The bed is empty, print ]
```

It does not name the plate: the scheduler decides again after the answer and may pick another one.

The picture the model judged follows as a silent reply to that message. **[default]** The notification stays
a text message, so everything that edits or closes it works as before. When the picture cannot be sent, the
message is still there. The picture goes only to chats whose person may see printers. A chat that removes
closed messages loses the picture with its message, unless the bot restarted in between: the bot does not
write down which picture belongs to which message.

The owner was first offered a second button, "Something is there". It would change nothing: the print waits
anyway until someone says the bed is empty. So there is one button. **[default]**

A press needs `printers.operate` and does what **Checked, ready to run** does, for this reason only. An old
message whose check was already confirmed, or that now waits for another reason, says so and changes
nothing. A press counts as a visit, as confirming any check does today. Google Chat gets the message and the
button without the picture. **[default]**

### In the app

Where the check is shown on the printer's page, in the walk-through and on the kiosk, the picture stands
above the button with the time it was taken (the picture's `Last-Modified`). The farm keeps only the last held picture of each printer, in
memory, until the check is confirmed. It needs the permission that the camera itself needs.

## The look

One look is: take a lease on the camera's light, wait for it, take pictures one second apart until two in a
row agree, at most eight, and give the lease back. A fixed delay would not do: one kind of printer needed 5 s
to recover from the light and others 1 to 2 s.

- Two pictures agree when their mean difference in brightness, shrunk to 64×48 grey, is under 4 of 255.
  **[default]**
- A last picture darker than 8 of 255 on average is "cannot tell" and is not sent anywhere. **[default]** The
  darkest usable frame in the research had 26, a black one 2.
- The camera is the one the app shows first, turned upright as in the app. Hidden cameras are never used.
- The printer's own light settings decide whether its light comes on. A dark picture then usually gives
  "cannot tell".

The model gets one picture per request, never two, and answers one of three words. The question says what
belongs to the printer (head, cables, the logo and stains on the bed, glare) and that a doubtful picture is
"cannot tell". The answer is a code, so no text of the model is ever shown to anyone.

`max_tokens`, the timeout and errors work as for the other uses. A request has 20 seconds.

## Settings and permission

- A new AI use, `bed_check`, that needs a connection with images: **Settings → AI**, off until the owner
  picks one. Its text says that a picture of the bed goes to the provider before every start the scheduler
  makes, that people near the printer may be in it, and that it costs a fraction of a cent.
- A setting `cameraBedCheck`, on by default, for a printer model, profile or printer. **[default]** Picking the
  connection switches the check on for the farm in one step; the setting leaves out a printer whose camera
  is of no use.

## What the farm records

The printer's log gets one entry per check: `bed_check` with `empty`, `not_empty`, `cannot_tell` or
`failed`. **[owner]** was told that "cannot tell" is written down. Counting them per printer shows where the
camera is of no use. No picture is stored.

## Where the code goes

- `core`: the reason `bed_not_empty`, the setting, the use, and the hook `lookAtBed`, an
  `AsyncSeriesBailHook` that is given the printer and an abort signal and answers `empty`, `not_empty` or
  `cannot_tell` with an optional picture. The first listener that answers wins. It is an extension point for
  anything that can tell the state of a plate from a camera.
- `api`: the built-in listener (pictures, light, model) and the look inside the start sequence.
- `db`: a migration that allows the reason.
- `channel-kit`, `ext-telegram`: the button and the picture. `web`: the picture and the words.

A listener that throws or runs past its time counts as "cannot tell", so it can never hold a start.

## What is not proven

The research holds six prints of one afternoon, no real small leftover and no night. On printers whose
camera sits level with the bed, 9 of 13 empty beds came out as "cannot tell", and two finished parts out of
four did too. There the check will often stay silent. A clean record of 0 false alarms in 24 empty frames
still allows about one in eight.
