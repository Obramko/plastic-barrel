# Farm page filters: implementation plan

Spec: `docs/superpowers/specs/2026-11-30-farm-filters-design.md`. Load test findings that bear on it:
`docs/research/2026-11-30-load-test-60-printers.md` (fix list 1 and 9).

The filters work on the printers the page already has. They add no request per filter and no event
stream subscription; the subscription of fix list 1 (piece P8) can later follow the same filtered list.

## Task 1. The filter model (`features/farm/farmFilters.ts`)

Pure functions, tested first in `farmFilters.test.ts`:

- `STATE_GROUPS` and `stateGroup(legendKey)`: the eight groups of spec {2.2}.
- `walkSearch` keeps `place`, `model`, `state` (comma list of known groups, in their order) and `tag`.
- `matches(printer, search, facts)`: a place id, a location id or `none` for unplaced; a model id or
  `none`; any of the ticked groups; the tag. `facts` give each printer's model and state group.
- `liveSearch(search, printers, places)`: drops values that no longer exist (spec {4.1}).
- `stateCounts(printers, search, facts)`: each group counted with the other filters applied.

`walkList` moves to the new search and keeps its own printer in a filtered list (spec {5.3}).

## Task 2. Address and memory (`pages/FarmPage.tsx`)

The `/` route validates the four parameters. With none in the address on first render, the page puts
the remembered ones there (replace); every change is remembered (`pb.farm.filters` in local storage).

## Task 3. The controls (`features/farm/FarmFilters.tsx`)

The "Filters" button with its badge beside the style menu; a popover on a computer, the bottom panel
(`Modal`) with "Show N" on a phone; the chips; "Places 6 of 60"; the empty state. The tag select leaves
the page header. `Places` hides empty places and locations while a filter is on.

## Task 4. Pages opened from the farm

The walk-through and the printer page read the same four parameters and pass the facts to `walkList`.

## Task 5. Checks

Tests of the touched files, typecheck of `web`, i18n catalogs, the rendered page on a computer and a
phone, user docs in both languages, and a phone measure of a filtered page with `pnpm load:test`.
