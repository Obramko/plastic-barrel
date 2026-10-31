# Camera light mockups

Screenshots for `docs/superpowers/specs/2026-10-31-camera-light-design.md`, in English. The printers are the test
farm used by every mockup: printers named after cats, and a cat toy as the thing being printed. The pictures from
the cameras are drawn, not photographed.

| File | What it shows |
|---|---|
| `c-camera.desk.png`, `c-camera.phone.png` | The printer page of Mittens in auto mode. Each of her two cameras (Frame and Toolhead) has a quiet "Light" button by its name; nothing else shows while auto works |
| `c-menu.desk.png`, `c-menu.phone.png` | The light menu open on the Frame light, Auto chosen: Auto, On and Off, each with one line |
| `c-manual.desk.png`, `c-manual.phone.png` | On chosen for an LED light: the brightness slider and the colour choice appear, and the note "Light switched on by hand" shows by the camera |
| `c-manual-switch.desk.png`, `c-manual-switch.phone.png` | On chosen for a power device (the shared table lamp on Tiger): no slider and no colour, and the menu says which printer shares it |
| `c-notes.desk.png`, `c-notes.phone.png` | The three notes by a camera on one sheet: on by hand, turned off because of inactivity (no button to turn it on again), and not responding (a small mark, nothing blocked) |
| `s-lights-block.desk.png` | A printer model's "Lights" block. Left: the list (Frame, Head) and the form for Head, with the pin name drop-down of what the printers report. Right: the same form with the kind drop-down open, with the macro warning, and with the note for a power device that is locked while printing |
| `s-shared.desk.png` | Farm settings, "Lights" tab: the shared lights "Rack strip" and "Table lamp", and the add form with the address field and its private-network rule |
| `s-personal.desk.png`, `s-personal.phone.png` | Your account, "Lights" tab: "Auto light" and "Idle limit" with a "Never" choice, each with the farm's value it overrides |
| `s-control.desk.png` | Printer settings: the "Who controls the light" choice with its three values and one line for each |

Desk frames are 1280 px wide and phone frames 390 px wide, both at 100 %, each as tall as its content (about 400 to
1900 px on a desk, 690 to 1070 px on a phone, which is a scrolled page, not one screen). Pages with the sidebar are
the normal app shell; `c-notes` and `s-lights-block` are bare sheets, because they show parts of a page or a dialog.
In `s-lights-block` each form fades out where the dialog continues.

Checks with the better-design MCP (ADR 0010), run on the copy and the markup of every screen:

- `get-ui-principle` and `get-ux-principle` before building (tap targets, icons, forms after intent, labels, 16 px
  fields on phones), and `get-review-rules` for accessibility, content, visual design and comprehension after.
- Findings fixed: the light button had only an icon and now has the word "Light" (screenshot test); dot-joined meta
  lines became commas (`rule/no-dot-joined-meta-lines`); the menu lost a caption that repeated the camera name; the
  PWM abbreviation is gone from the brightness hint; the "Add a light" button shows its open state, because the form
  appears only after it (`rule/creation-forms-behind-cta`).
- `check-comprehension` passes the mom test and the screenshot test on every screen. The camera screens and menus pass
  all three tests. The four settings screens still fail the 15 second test on word count (59 to 92 words, one to two
  actions): they are administrator forms whose lines are the content. They were shortened, not cut further.
- Not run: `inspect-spacing` (it needs a deployed page and the MCP's capture script). The mockup CSS uses px, the
  app's tokens use rem; the real build must use the tokens.
