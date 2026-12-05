# Camera tiles on the farm page (12.4be, release piece P24)

The farm page gets a seventh display style, "Cameras": a very large tile per printer with its camera, so
that one or two printers fill a computer's screen. Only the cameras inside the browser's viewport open
their streams.

## Decisions

- The owner chose the tile from an A|B mockup (5 December): the state lines sit under the picture, so the
  bed, which a camera shows at the bottom of its frame, is never covered.
- The style id is `cameras`. It joins `DISPLAY_STYLES`, so the computer, the phone and a kiosk can each
  choose it; no migration, since settings store the id as text and validate it against the list.
- Places stay as folding headings, as in the other card styles, with the printers in the order of their
  cells. The furniture grid is not drawn: a tile of this size cannot keep a rack's shape. At most two
  tiles share a row (`minmax(max(34rem, 40%), 1fr)`), one on a phone.
- A tile shows the first camera the printer shows (enabled, not hidden). A printer without one says so
  in the picture's place, in the words the printer page uses.
- The whole tile is the link to the printer page, as the other cards are. The picture has no controls:
  full screen and the light switch stay on the printer page. A stream the browser cannot play shows its
  snapshot, without the "Open stream" link, which cannot sit inside the tile's link.
- A camera opens its stream while its box is in the viewport and the tab is shown, and closes it when
  it leaves (an `IntersectionObserver` on the box; an environment without one counts the box as in
  view). A snapshot refreshes only while in view. The light follows the camera light spec as it does
  everywhere: a lease while the person looks.

## Tasks

1. Core: `cameras` in `DISPLAY_STYLES`, the API's description of the style, `pnpm api:generate`.
2. `useInView(ref)` out of `useCameraLight`, shared by the light and the camera picture.
3. `CameraView` layout `tile`: the picture alone, played only while in view and the tab is shown.
4. `CameraCard` in `PrinterCards.tsx`: the picture over the large card's lines (name, mode mark,
   state, progress and end, notes, warnings, file), sharing those lines with `LargeCard`.
5. `Places`: the `cameras` style draws each place as a heading over a grid of camera cards.
6. The style menu and the settings name it: "Cameras", "Places as headings, a large camera picture per
   printer".
7. `docs/user`: the line about the styles in "A day at the farm", English and Ukrainian.

Tests first for 1, 3, 5: the setting accepts `cameras`; a tile out of view opens no stream and opens it
once it scrolls in; the farm page in this style shows a camera per printer and "no camera" for one without.
