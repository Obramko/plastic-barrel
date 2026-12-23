# Can the camera tell that the bed is empty?

*Measured 2026-12-23 on a working farm: seven printers of three kinds, one afternoon, six prints that ended,
were taken off and were followed by the next one. 103 frames went to a vision model with the owner's
consent; every other number was computed locally. The sample is small, see "What was not tested".*

## Answer

A small vision model is good enough for a hint and not good enough for a gate.

- It never called a bed empty when something was on it (0 of 25 frames) and never reported an object on an
  empty bed (0 of 24).
- It answered "cannot tell" for 10 of 18 empty, lit beds. A gate that needs a clear "empty" would hold more
  than half of the starts on the printers whose camera sits level with the bed.
- Thin leftovers (a purge line, a skirt, a first layer) were seen in 1 frame of 5. The other four got
  "cannot tell".
- Comparing with a saved picture of the empty bed fails on printers whose bed moves in the picture.

So only one answer should make the farm act: "something is on the bed". "Empty" must not relax anything the
farm does today, and "cannot tell" must not be shown as a problem.

## Three kinds of view

| Printer | Camera | What it sees after the bed is cleared |
|---|---|---|
| A, enclosed, bed moves up and down (2) | in a corner, above the bed | nearly the whole bed once the printer has homed; half of it lies in a hard shadow |
| B, open, bed moves back and forth (4) | level with the bed | the bed edge-on, a strip about a tenth of the picture high; part of it is burnt out by the light and part is black |
| C, enclosed, large (1) | high in a corner | the whole bed |

The bed and the head stand in different places after a print, right after clearing and after homing. On
kind B the bed was partly out of the picture in the first seconds after one clear.

## Light

Without the printer's own light the room decides. By late afternoon kind B gave 2 of 255 mean brightness,
which is a black frame. With the light on:

| Printer | Time until the picture settles |
|---|---|
| A | about 5 s; at 3 to 4 s the picture is almost white |
| B | about 2 s |
| C | about 1 s |

A fixed delay of 2 s is too short for A. Taking frames until two in a row agree works for all three. One
frame of kind B stayed black although the light had been requested 8 s earlier. The cause was not found, so
a check has to recognise a black frame and say "cannot tell".

## Vision model

Claude Haiku, one question per picture, three allowed answers. File names were random, frames were shuffled,
and pictures of kind B were turned the right way up. The model ran through an agent, so the farm's own
connection and prompt path were not exercised.

| What was on the bed | Frames | "not empty" | "cannot tell" | "empty" |
|---|---|---|---|---|
| finished part, light on | 6 | 4 | 2 | 0 |
| finished part, light off | 6 | 0 | 6 | 0 |
| first layer and purge line of a running print | 5 | 1 | 4 | 0 |
| small handle drawn into a real empty frame | 8 | 7 | 1 | 0 |
| empty, light on | 18 | 0 | 10 | 8 |
| empty, light off or black frame | 6 | 0 | 6 | 0 |

Empty and lit, by kind of printer: A 3 of 4 recognised, B 4 of 13, C 1 of 1.

- Zero wrong answers in 25 frames still allows a true rate of roughly one in nine (95 % bound, and the
  frames are not independent, so the real bound is wider).
- Both missed finished parts were on kind B: a tall dark part, close to the camera, half out of the picture.
- Two almost identical frames of the same empty bed got "empty" once and "cannot tell" once.
- In a batch of seven pictures one agent swapped three answers between files. Asked one picture at a time,
  all three were right. A check should send one picture per question.

Cost: a 1280×960 frame is about 1,610 input tokens, so a check costs about $0.0003 at $0.10 per million
input tokens and $0.50 per million output tokens. Twenty checks a day come to less than one cent. Reading
the question, opening one picture and answering took an agent 3.6 to 4.2 s, so a single request should take
less. The request itself was not timed.

### The question as built

The table above comes from a question that also asked the model to describe the bed. The farm asks for one
word. Eight frames went through that shorter question, one per request:

| What was on the bed | Frames | "not empty" | "cannot tell" | "empty" |
|---|---|---|---|---|
| finished part, light on | 3 | 2 | 1 | 0 |
| handle drawn into an empty frame | 2 | 2 | 0 | 0 |
| empty, light on | 3 | 0 | 3 | 0 |

The three empty frames had all got "empty" before, so the short question seems more cautious. That costs a
second look and a log entry that says less; the print starts either way. Eight frames are too few to say
more. Two of the eight answers added an explanation after the word, so the farm accepts "not_empty" with
text behind it.

## Comparison with a picture of the empty bed

Correlation with a lit frame of the same bed, empty, taken in the same visit (1.00 is identical):

| Printer | Other empty frames | Finished part on the bed |
|---|---|---|
| A | 1.00 | -0.02 to 0.00 |
| B | -0.14 to 1.00 | -0.19 to 0.34 |

On A the bed returns to the same place after homing and the method separates the two cases cleanly. On B the
ranges overlap, because the bed, the head and the daylight behind the printer all move. The reference came
from the same visit, so even the result for A is the best case: another day, another plate or a new stain
was not tried. The method would also need a reference per printer, plate and light.

## A small model on the farm's own server

Not tried. There is no public set of pictures of empty and occupied beds with a stated accuracy that we
could find, and this farm has too few labelled frames to train on.

## What others do

| Project | Method | What it says about errors |
|---|---|---|
| [SimplyPrint Bed Check AI](https://help.simplyprint.io/en/article/the-simplyprint-bed-check-ai-feature-wfux8s/) | cloud model; clear, print detected, object detected, could not confirm | [bright objects, shadows, glare and the head over the bed](https://help.simplyprint.io/en/article/autoprint-says-the-bed-isnt-clear-ai-bed-check-1v25bd3/) cause wrong calls; no accuracy published |
| [OctoPrint-BedReady](https://github.com/jneilliii/OctoPrint-BedReady) | compares with a reference picture | sensitive to light, camera angle and filament close to the bed's colour |
| [OctoPrint-BedCheckAI](https://github.com/printpal-io/OctoPrint-BedCheckAI) | baseline picture and an outside service | accuracy not stated |
| Bambu Lab firmware | built in | [owners report false alarms on coloured plates](https://forum.bambulab.com/t/foreign-object-detection-error-every-single-print-since-01-02-00-00-update/257780) |

None of them publishes how often it is wrong.

## When to look

On this farm half of the prints start more than 3 minutes after the bed is marked cleared, and a tenth start
within 0.9 minutes. The bed heats during that time, so a check of about 10 s (light, settling, one request)
fits without delaying most starts. The best frame comes after the printer has homed: the bed is then in the
same place each time.

## What was not tested

- A real small part left behind. The handles were drawn into the frame and are easier to see than a real one.
- A thin purge line or skirt on an empty bed. The frames with thin lines came from running prints.
- More than one shape of part per kind of printer, other plate colours, other filament colours than black.
- The night, with no light in the room at all.
- The same bed on different days.
