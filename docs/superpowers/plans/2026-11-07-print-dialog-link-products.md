# Print dialog and products at linking

**Goal:** Build F89 and F86 as the owner decided them on 2026-11-07.

**Decisions:** `docs/design/m2b/README.md`, section "F89 and F86". **Spec:** M2b 2.3, 2.4, 5.1 and 7.

Failing test first in every task. `pnpm api:generate` after a route change, `pnpm i18n:extract` after a UI string.
No database change.

## Tasks

1. **Core, names.** `plate-names.ts`: the proposals, the printer details and BOM quantities from a file's counts.
2. **Core, matching.** `proposeObjectMap` carries a part to an object named by a number; `matchPlate` also takes
   the file name of a plate's newest version.
3. **Core, visits.** `visitFit`: the planned visit that clears a print ready at a time, the wait, a visit it misses.
4. **Settings.** The five `plateName…` farm settings, with a "Plate names" section on the Files tab.
5. **Route, products at linking.** `POST /api/uploads/{id}/confirm` takes `products`: new ones with their lines, or
   lines added to existing ones, in the transaction that makes the plate. `catalog.manage` is checked when the
   list is not empty. Repository methods take the transaction.
6. **Route, the picker's data.** `GET /api/printers/{id}/plates` adds per plate its parts, products, customers,
   file name, held version, spool fit and visit fit, and per printer the batches that need parts, the next visits
   and the plates of other profiles.
7. **Screen, Link the file.** Parts of the form in the list, product cards with Move, picked names with the ticks,
   a searchable plate list.
8. **Screen, renaming.** The same proposals in "Rename the plate"; the offer to update the name when the profile
   changes.
9. **Screen, the print dialog.** Tabs, groups, filters, sort, cards, search, files in place of the list.
10. **Screen, folder cards.** Four thumbnails in the Cards view.
