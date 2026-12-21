# Farm walk-through: design

Status: designed with the owner on 2026-11-01, not built. It is backlog item {12.4bd} of the main design
(`2026-10-25-farm-manager-design.md`). The implementation plan, in phases that each make one issue, is
`docs/superpowers/plans/done/2026-11-03-farm-walkthrough.md`; mockups are in `docs/design/walkthrough/`. It builds on the camera light (`2026-10-31-camera-light-design.md`), the
kiosk mode (`2026-10-29-kiosk-mode-design.md`) and printer archiving (`2026-10-31-printer-archive-design.md`).

To look over the farm today, a person opens a printer, goes back to the dashboard, opens the next printer, goes
back again. This design adds a full-screen walk-through that shows one printer after another, previous and next
buttons on the printer page, an optional slideshow, and a setting that lights the neighbours of the printer on
screen so the picture is already bright when the person moves on. It adds no printer commands and no new
permission; the slide's "Cleared" and "Checked" use the requests the app already has.

Values the owner did not rule on are marked **[default]** and listed in section 12.

## 1. What it does

Example. The farm has two places. "Cat tower" holds Mittens (A1), Whiskers (A2) and Fluffy (B1). "Window rack"
holds Tigger (A1) and Snowball (A2). Ann opens the dashboard and presses "Walk-through". The screen goes to a
page without the menu: Mittens's camera fills it, and under it Mittens's state ("Printing", 62 %, ends at
15:10, "cat wand handle.gcode"). Ann presses the right arrow. Whiskers appears, and his light is already on,
because the setting "Light the neighbours" is 1 and Whiskers was Mittens's neighbour. The picture opens within
a second. When Ann reaches Snowball, the next press shows Mittens again.

Two other ways in. On Fluffy's printer page, the head has "‹ Whiskers" and "Tigger ›": one press opens the
neighbour's printer page. A kiosk board in the workshop can be set to walk the farm by itself, ten seconds per
printer.

## 2. The list and its order

The walk-through and the buttons on the printer page go through one list of printers.

- The order is the dashboard's: places in their order, the cells of a place row by row, printers without a place
  last. The list wraps: after the last printer comes the first, and before the first comes the last.
- Archived printers are not in the list, like everywhere else. Every other printer is, whatever its state: a
  printer without a camera, an offline one and one that is out of service all get a slide. A printer that has
  gone wrong is what a person wants to see, so nothing is skipped.
- Context narrows the list. A printer opened from a filtered dashboard keeps the filter for its previous and
  next buttons, and the "Walk-through" button of a filtered dashboard walks the filtered list. Today the only
  filter is the tag. Filters the dashboard gets later (backlog) work the same way, and each one carries itself
  in the address. A place does not narrow the list: places are already in the order, and every card sits in
  one, so narrowing by place would trap every visit that began on a card.
- A printer opened without context (from a notification, a bookmark or the archive) walks the whole list.
- The list is worked out from the printers the server sends, so a kiosk with a "Shows" limit walks only what
  it may show (kiosk spec 13a).

Example. Ann filters the dashboard by the tag "tall" (Whiskers and Tigger) and opens Whiskers. "Next" shows
Tigger and the one after that shows Whiskers again.

## 3. The walk-through screen

A page of its own at `/walk`, with no sidebar and no page header. The address holds the current printer and
the context (the filters of section 2), so the page can be bookmarked and a kiosk can start on it.

### One slide

A slide is one printer: its camera big, and its state beside or under it.

- The state: the state icon and word, the progress with its end time, the file, and the reason a person is
  needed (check, plate to clear, no filament, paused) in the attention colour, as on the dashboard card. The
  printer's name and place sit above. Temperatures, charts, events and the heaters stay on the printer page.
- A printer without a camera, or with every camera hidden, shows the state alone and the line "This printer has
  no camera". A camera that cannot be reached shows the message the printer page shows.
- A printer with several cameras shows one at a time, with a switch ("Frame | Toolhead") beside the camera.
  The first camera in the printer's order is shown first. Only the camera on screen is open and lit.
- A slide does not repeat the printer page's controls. It has a link "Open printer" that goes to the printer
  page.
- A person with `printers.operate` can confirm a check or a cleared plate on the slide, so they walk the farm
  and clear printers without leaving the screen. "Checked, ready to run" shows while the printer needs a check
  and "Cleared" while its plate waits, the check first when it has both. They send what the same buttons on the
  printer page send, with the same words, the same question during a clearing hold and the same messages when
  the server refuses. The screen stays on the printer. Start, stop, pause and a "Print" button are in the backlog.

### Controls

- Previous and next buttons. Their place is a setting (section 10): beside the camera, above it or below it,
  one value for a computer and one for a phone. The default is beside the camera on a computer and below it on
  a phone, so a thumb reaches them.
- Keyboard: left and right arrows go back and forward, Esc leaves the screen. **[default]** Where the camera
  is full screen, Esc first leaves full screen.
- Phone: a swipe left goes to the next printer, a swipe right to the previous one. **[default]**
- "Close" leaves the walk-through and returns to the page it was started from (the dashboard or a printer
  page), or to the dashboard when there is no such page.
- "Full screen" uses the browser's Fullscreen API, as the camera's full-screen button does (main design
  4.9.1). Where it is missing or refused, an overlay fills the viewport. The screen does not enter full screen by
  itself.
- The slide shows the light's notes that the camera shows today ("Light switched on by hand", "Light not
  responding", "The light turned off because of inactivity"), so a dark picture explains itself.

### When the list changes

The list is live. If a printer is archived or filtered out while the screen is open, it leaves the list. If it
was the current one, the screen moves to the printer that followed it. If the list becomes empty the screen
reads "No printers to show" with a "Close" button. If the printer in the address is not in the list when the
screen opens, it starts from the first printer. **[default]**

## 4. Previous and next on the printer page

The head of the printer page gets two buttons, beside the name. On a computer they carry the neighbour's name
("‹ Whiskers", "Tigger ›"). On a phone they are arrows with the names as accessible labels. **[default]** They
use the list of section 2, wrap at the ends, and keep the current tab (main view or System). **[default]** The
printer page also gets a "Walk-through" button that opens the walk-through at this printer, with the page's
context.

The buttons go to the neighbour's printer page. They are separate from the walk-through screen: that screen is
for looking, the printer page is for working.

## 5. Slideshow

A button "Play" on the walk-through screen starts a slideshow; "Pause" stops it.

- The default is manual. The slideshow does not start by itself on a person's screen.
- It goes to the next printer every N seconds. N is a setting (section 10), 10 seconds by default, from 3 to
  120. **[default]**
- Any press, swipe or key on the screen restarts the countdown; it does not stop the slideshow. **[default]**
  Switching the camera on a printer also restarts the countdown.
- A hidden tab pauses the countdown and resumes when it shows again. **[default]**
- A thin bar at the edge of the screen shows the countdown. **[default]**
- The slideshow follows the same list and wrap-around as manual walking.

## 6. Light on the neighbours

A person who looks at a printer holds a lease on its camera's light (camera light spec, section 4). The setting
"Light the neighbours" makes the walk-through also hold leases on the printers around the one on screen, so
that after switching the picture is bright at once.

- The value is a number of printers on each side, 0 to 2. Farm default: 1. 0 switches the feature off.
- Which printers. Those that come before and after the current one in the list of section 2, with the list
  wrapping at the ends. With 1 and Whiskers on screen, Mittens and Fluffy are the neighbours. With 2, also the
  two beyond them. In a slideshow only the following printers matter in practice, but both sides are lit.
- Which camera. The camera the slide would show first (section 3), and every light that lights it.
- Same rules, no exceptions. A neighbour's lease is an ordinary lease. A light in a manual mode is left alone.
  A light kept "together with the printer" that is already on is left on and is not switched off at the end.
  A printer that is printing is lit like any other, and a power device that Moonraker refuses during a print
  fails the usual way. Failures end in "not responding" marks, with the usual retries. Printers that are
  offline, have no camera or have no light for that camera hold no lease and cost nothing.
- Permission and master switch. The holder needs `lights.use`, and `lightAuto` must be on for the holder, as
  for any lease. With `lightAuto` off, which is the farm default, the neighbour setting does nothing.
- Idle limit. The idle limit of the camera light applies as it is. A slideshow turning pages by itself does not
  count as use of the device. After the limit, the leases end and the slide shows "The light turned off
  because of inactivity". A person who watches from a distance sets their idle limit to "never". A kiosk
  already has "never" (camera light spec, section 11).
- Leaving a neighbour. When the screen moves on, a printer that is no longer a neighbour gives its lease back,
  and the off grace of 10 seconds applies, so paging back and forth does not make lights flicker.
- The same hook. The lease hook of the camera light takes a neighbour's camera as an input that does not need
  a box in the viewport; the rest of its rules (visible tab, heartbeat, idle limit) stay the same, written in
  one place.

## 7. Cameras and load

- One live stream at a time. Only the camera on the current slide opens its stream. A neighbour gets its light
  and nothing else. A snapshot that is loaded early to fill the first second is in the backlog.
- Moving on closes the previous stream and opens the next. A hidden tab closes the stream.
- Streams that are not MJPEG show a snapshot every five seconds, as on the printer page.
- A printer with several cameras opens only the one shown; switching closes one and opens the other.
- At most `2 × (neighbours) + 1` printers hold a lease at once, which is at most five with the largest setting.

## 8. Kiosks

Both kinds of kiosk can walk the farm (kiosk spec, sections 2 and 5).

- Display board. A new kiosk setting "Screen" decides what the board shows: "Overview" (as now) or
  "Walk-through". With "Walk-through" the board runs the slideshow without anyone pressing "Play", over the
  printers it may show, at the interval of the kiosk's own or the farm's value. It has no buttons. The camera
  light follows the kiosk's camera lease and its idle limit of "never" (main design 4.16.2).
- Touch screen. The Printers tab gets a "Walk-through" button. The screen has the same controls as elsewhere,
  with buttons large enough for a finger at the kiosk's size. The bottom bar stays at three tabs.
- Timers on a touch screen. "Back to the overview" and "Screen saver" count touches. A kiosk setting "Timers
  during a walk-through" has three values, with a farm value and a value per kiosk:

  | Value | Meaning |
  |---|---|
  | Both apply | The walk-through is a page like any other: it closes after the "Back to the overview" time and the screen saver starts after its time. |
  | A slideshow stays (**default**) | A manual walk-through closes after the "Back to the overview" time like any page. A running slideshow does not, because someone started it on purpose. The screen saver applies in both. |
  | A slideshow stays and no saver | Neither timer touches a running slideshow. |

- The kiosk's "Shows" limit narrows the list on the server, so a board cannot be used to look at the rest of the
  farm.

## 9. Permissions

No new permission.

- Seeing the walk-through and the buttons needs `printers.view`, the same as the printer page.
- The neighbour leases and the printer's own lease need `lights.use`. Without it the pictures show and no
  light is switched.
- A kiosk, a display board included, holds no `lights.use` (kiosk spec 1); it takes these leases with
  `printers.view` instead (main design 4.16.2), so a board's walk-through switches the lights too.

## 10. Settings

Settings follow ADR 0011 and ADR 0013. The new ones use the existing farm value with a personal override
(main design 9.4a), with the computer and the phone kept apart where a layout differs. None of them uses the
`light` scale of the camera light, because the setting belongs to the viewer, not to a printer.

| Setting | Scale | Default | Meaning |
|---|---|---|---|
| `walkButtonsComputer`, "Walk-through buttons" | farm, person | Beside the camera | Where previous and next sit on a computer: beside the camera, above it or below it. |
| `walkButtonsPhone`, "Walk-through buttons" | farm, person | Below the camera | The same on a phone. |
| `walkIntervalS`, "Slideshow interval" | farm, person | 10 seconds | 3 to 120. |
| `walkLightAhead`, "Light the neighbours" | farm, person | 1 | Printers on each side that hold a light lease, 0 to 2. |
| `kioskWalkTimers`, "Timers during a walk-through" | farm, kiosk | A slideshow stays | Section 8. |
| "Screen" | kiosk only | Overview | Display boards only: overview or walk-through. |

The first four go on the Personalisation tab with the display settings. The kiosk ones go in the kiosk dialog
and the "Every kiosk" block of the Kiosks tab, with the "Farm · Kiosk" level icons.

## 11. Address and data

- Address. `/walk` with the current printer and the context in the search part (the tag today, later each
  dashboard filter). Unknown parameters are ignored. The printer page takes the same context parameters for its
  buttons.
- API. Nothing new. The screen reads the printers and places the dashboard reads, the settings the settings
  API serves, and leases through `/api/camera-leases`. A kiosk's list is already narrowed by the server.
- Data. The five new settings are registered in the settings registry with their scales and defaults. No
  table and no migration beyond that. `docs/schema.md` does not change.
- Strings. New strings go through `pnpm i18n:extract`. The Ukrainian catalog uses the formal «ви».

## 12. Values the owner did not rule on

1. Keyboard: left and right arrows move, Esc leaves; swipe left is next, swipe right is previous.
2. Computer and phone defaults for the button position: beside the camera on a computer, below it on a phone.
3. The slideshow interval range, 3 to 120 seconds.
4. A press, swipe or key restarts the slideshow countdown instead of stopping the slideshow; a hidden tab
   pauses the countdown; a thin bar shows the countdown.
5. A list that loses its current printer moves to the printer that followed it; an address that names a printer
   outside the list starts from the first one; an empty list says "No printers to show".
6. The printer page's previous and next buttons show the neighbour's name on a computer and arrows on a phone,
   and keep the current tab.
7. The printer page gets its own "Walk-through" button.
8. A neighbour's lease is on the camera the slide would show first.
9. Button position applies to the walk-through screen only; the printer page's buttons stay in its head.
10. Both kiosk kinds can walk: the board by a "Screen" setting, the touch screen by a button on the Printers tab.
11. The default of "Timers during a walk-through" is "A slideshow stays".
12. The farm default of "Light the neighbours" is 1, and it takes effect only once `lightAuto` is on.
13. A page without context walks the whole list, and a table sort of the "One table" style is not carried: the
    walk always goes in the places' order.

Decided while planning the build and confirmed by the owner on 2026-11-03:

14. Links from "Needs you" carry no context, because that section is never filtered. A printer page whose
    printer is not in its context's list (a tag it does not have) walks the whole list.
15. Moving to another printer, on the printer page or in the walk-through, replaces the address instead of
    adding to the history, so Back leaves the printer page or the walk-through in one step.
16. The previous and next buttons hide when the list holds only the current printer.
17. On a computer the camera switch, the light's note and the state sit in one column beside the camera;
    on a phone the switch and the note sit under the camera.
18. A slide shows the state as the dashboard's tile draws it, then the file and the check's reason; the
    light switch and the camera's own full-screen button of the printer page are left out.
19. "Full screen" shows only on a computer and only where the browser offers the Fullscreen API. The
    screen already fills the window, so it needs no overlay of its own; a phone that runs the app as
    installed fills the screen already, and some phones have no Fullscreen API.
20. The countdown bar moves smoothly; with animations off (kiosk spec section 11) or a system setting for
    less motion it fills in one-second steps.

Decided while building, 2026-11-06:

21. The slide has the "Cleared" and "Checked" buttons, moved here from the backlog at the owner's request.
22. A slide's tile leaves the name out, since the screen's head says it, and shows the state word on its
    first line, also during a print.
23. "Full screen" takes the whole page, so a dialog opened from a slide shows in it; leaving the walk-through
    leaves full screen.
24. The walk-through opened from a printer outside the tag walks the whole farm, as that printer's page does.
25. The cameras of the walk-through share one record of the person's last activity, so the idle limit counts
    from their last move and not from the moment a slideshow opened a camera.
26. A question open on a slide holds the slideshow until it is answered.

## 13. Backlog

- Actions on a slide beyond the check and the cleared plate: start, stop, pause and "Print". They wait for
  printer control and the start dialog. {12.4bd} in the main design.
- A dashboard display style of very large tiles with cameras, one or two printers per screen. Only the cameras
  inside the browser's viewport open their streams. {12.4be}.
- Filters on the dashboard page, beyond the tag. A walk started from a filtered page inherits the filter, and a
  place filter is among them. {12.4bf}.
- A picture loaded early from each neighbour, shown while the stream opens, if the second before the stream
  appears turns out to annoy people.
- Remembering the chosen camera across printers: "Toolhead" stays selected where the next printer has one.
- Skipping printers that are offline or have no camera, as a switch on the screen.
- A walk-through order of the person's own.

## 14. Effect on other designs

- Main design: a pointer in 4.9 and the backlog items {12.4bd} to {12.4bf}; 9.4a lists the new settings.
- Camera light: the lease hook takes a camera that is not in the viewport as an input for the neighbours
  (section 6 here). The idle limit text mentions that a slideshow's page turns are not use of the device.
- Kiosk: the kiosk settings table gets "Timers during a walk-through", the dialog gets "Screen" for display
  boards, and the touch screen's Printers tab gets the "Walk-through" button.
- Dashboard: the tag filter moves from local state into the address, so a link to a printer can carry it. Cards
  and rows link with the context.
- Printer page: the search parameters accept the context, and the head gets the buttons.

## 15. Mockups

Static prototypes of the slide at computer and phone sizes, two button positions, the camera switch, the
countdown bar, the "no camera" and "light off" states, the printer page head and the settings rows are in
`docs/design/walkthrough/`, checked against the `better-design` principles and review rules (ADR 0010). The
plan turns them into exact layouts. The kiosk sizes wait for the kiosk mode to be built.
