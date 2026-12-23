# Elements the app does not have yet

Drawn examples the owner reviewed on 2026-11-07 for `docs/design/style-guide.md`, which holds each decision. They
are static prototypes in the app's tokens, Geist and Carbon icons, not the app itself, and their labels are in
Ukrainian. `.desk.png` is 1440 px wide, `.phone.png` 390 px. Everything is cats and cat toys.

| Frames | Element | Decision |
|---|---|---|
| `1-toast` | A short message at the bottom with Undo | Taken, for actions that remove their row or can be undone |
| `3-stats` | Counts by state under the next visit | Taken, without charts |
| `4-table` | Shared table: sorting, page numbers, cards on a phone | Taken |
| `5-crumbs` | The path above the title, a back link on a phone | Taken |
| `6-drawer` | A side panel with a printer's details | Later, on a printer list page about upkeep |
| `7-palette` | Quick search on Ctrl+K | Built (`features/search`); it opens things and has no actions |
| `8-calendar` | Our own date picker | Taken |
| `9-stepper` | Steps in a dialog, on the add-printer example | Only for four or more dependent steps; no flow needs it today |

A skeleton in place of the loading line was also drawn and turned down.
