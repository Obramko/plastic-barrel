# Time bars: the owner's decisions

The screens of stage 6 of the scheduler rethink (`docs/superpowers/specs/2026-11-23-scheduler-rethink-design.md`,
section 14.2), walked through with the owner on 24 November 2026, one question at a time. Each frame is
`<id>.<en|uk>.<1440|390>.png`. They are static prototypes drawn with the app's components and tokens, not the
app itself; where a picture and the spec disagree, the spec is right. Data is cats and cat toys: printers
Whiskers, Mittens, Tom and Luna, wand handles, feather clips, laser mouse shells, a scratching post base.

## 1. Where the bars live

`bars`. The Queues page of a location has one switch: List · Day · Week · Month. List shows the queues as
before; the other three show the bars on the whole page. **[owner]** The choice is remembered on the device.

## 2. Scale and scrolling

`bars`. The bars are one strip from today 00:00 to the end of the forecast. **[owner]**

- Day, Week and Month set how much of the strip fits across the screen. On a phone an hour stays wide enough
  to read: a day shows about five and a half hours, and the printer names stay in place while the strip
  scrolls.
- Above the bars: ←, Today, → and the range that is visible, in one row; the range wraps under a narrow
  screen. The arrows step by a day, a week or a month, and by the visible width when the zoom sits between
  them. Where there is nothing earlier, ← and Today are disabled but keep their place. **[owner]**
- Under the bars, on the right: zoom out and zoom in. On their left, in the same row: "Zoom: Ctrl + mouse
  wheel" on a computer, "Zoom: pinch" on a phone. **[owner]**

## 3. Forecast and printing

`bars`. A plate of the forecast has a dashed edge. A plate that prints now has a solid edge in the printing
colour and fills with it as the print goes; a plate printed earlier is grey. **[owner]** A coloured stripe on
the left of a plate names its queue; a dotted line after it is the time it waits to be cleared; planned visits
are short brass marks above the bands; the lighter background is the time someone is at the farm.

## 4. Dragging

`drag`, `other-queue`. Dropping a plate on another plate puts its row in front of the other plate's row, as a
group of its own, never into the other row's group. **[owner]** A brass line marks the place while dragging,
and a sentence says what will happen: "Wand handle goes first in Night, in front of Scratching post base."

A plate moves only within its queue. While it is dragged, plates of other queues dim and a drop on them does
nothing; the sentence says to change the queue in the row instead. **[owner]**

## 5. On a phone

`plate-sheet`. A tap on a plate opens a sheet from the bottom: the plate, its printer, when it prints and is
cleared, its row, what is left and its place in the queue, with Raise priority and Lower priority (one place in the
queue; the row editor already calls that place priority) and "Open the row". **[owner]** On a computer a click
opens the same as a popover next to the plate, and dragging stays. **[owner]** The `plate-sheet` frames still show the first names, Earlier and Later. A finger does not drag: on a
plate two or three millimetres wide a drop lands on the wrong neighbour, and a long press fights the scroll.
**[owner]**

Raise priority on a row that shares its group first takes it out of the group, in front of the others; the
next press moves it in front of the group before. Lower priority does the same the other way. **[owner]**

## 6. Questions settled afterwards

Asked one at a time on 24 November after the screens were built.

- A printer in manual keeps its band with its forecast and the word "by hand"; the queue ends count it too.
  **[owner]**
- A print block is hatched on its printer's band, so the gap in the forecast has a reason. **[owner]**
- Undo after a move stays in a status line until the next action, not in a toast that fades. **[owner]**
- The strip starts at today 00:00; yesterday's prints are in the printer's log. **[owner]**
- Today puts now a quarter of the way across, so the plate printing now shows whole and most of the screen is
  the forecast. **[owner]**
- The choice of List, Day, Week or Month is kept per device, not per person. **[owner]**
- On a phone an hour of Day stays at least 2.5 rem wide (40 px), of Week 0.25 rem, of Month 0.0625 rem. **[owner]**

## 7. Queue colours

`queue-colour`, taken from the app itself on a stand. Each queue has a colour of its own, chosen in the queue dialog. **[owner]** The dialog shows
eight swatches in one tap each, and "Other colour" last, which opens a shade area, a hue slider and the colour
code. **[owner]** The swatches are the chart colours of the tokens (orange, blue, green, violet, teal, pink,
yellow, slate); the preset queues take the colours the bars drew them in before (Day orange, Night violet,
Manual green, The rest teal). A new queue starts with the first swatch its neighbours lack. A queue keeps a
swatch by its name, so the colour follows the tokens; a colour of its own is kept as `#rrggbb`.
