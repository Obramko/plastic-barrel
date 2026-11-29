# M2a screens: the owner's decisions

Decided with the owner on 2026-11-04, one question at a time (ten questions, screenshots for each). These
are the screens M2a builds (plan `docs/superpowers/plans/done/2026-10-31-m2a-catalog.md`, Task 16).
Nothing here is built yet; no app code was written.

Each screen state has an id, listed under "Frames". `<id>.1440.png` is its English screenshot at a computer
width and `<id>.375.png` at a phone width; the layout is responsive, so both are the same page.
`strings.tsv` holds every English and Ukrainian string pair the screens use. They are static prototypes
drawn with the app's tokens, not the app itself. Everything is cats and cat toys.

## Rules that came out of the review

1. **The model the UI shows:** product -> parts -> colours of a part. A part has one colour or several
   named colours ("body", "ears"). The UI never says "role". An order is a quantity of products plus a
   colour rule per colour of a part. The quantity is NOT split by colour inside one order (two orders).
2. **Plates have no colour.** A plate is a sliced file. Its slots carry the slicer's filament profile and
   grams. The only colour link is the map slot -> colour of the part, filled from the previous version or
   by itself in trivial cases.
3. **No hand-made plates or versions in M2a.** The flow starts from the slicer (M2b: files wait under
   "Files that need attention", a dialog links each to a new plate or as the next version of a plate).
   Until M2b there is no UI to create plates; tests and seeds do.
4. **Material matters more than colour.** Every colour rule has required materials: one or more, or
   "Any material" chosen on purpose.
5. **Search and filtering in any list of spools or filaments are critical** (100 to 200 spools is normal).
6. **Optional features go to Farm settings > General > Features** (the M3 mechanism), never a new place.
7. **Words:** formal «ви» in the Ukrainian UI; scheduler round «раунд»; no "role". One question per message.

## Screens and decisions

**1. Menu (variant A).** Sidebar group "Production" (Виробництво): Orders, Stock, a collapsible "Catalog"
(Parts, Products, Plates, Filaments) and the "Scheduler" group (Print blocks, Schedules). "Setup" keeps
Printers and places, Printer models, Access, Farm settings. Phone: bottom bar Farm, Notifications, More,
Account; "More" lists the same tree (`nav`, `nav-phone`). The whole menu will be reviewed later.

**2. Parts (`parts-list`, `part-detail`, `part-detail-simple`, `part-add-role`).** The list shows free and
held stock; a part page has picture, colours and stock lots. A one-colour part shows no colour block and
offers "Print in several colours".

**3. Products (`products-list`, `product-detail`).** BOM table: part, quantity, margin per line (None / % /
parts), and an example batch input computing the last column ("10 + 1", "10 + 2").

**4. Filaments (menu item and page "Filaments", formerly "Colours").** Section list on the left: Named
colours and Filament profiles (`colours-named`, `colours-profiles`, `colours-link`).
- A filament profile belongs to ONE printer profile; its key is name + printer profile. The card shows the
  printer profile and the list has a Printer profile filter. A slicer preset cut for one printer does not
  fit another.
- Linking Spoolman filaments to a profile: checkboxes (several at once), filters Search, Material (default
  the profile's), Maker, Colour; "Link 3 filaments".
- A named colour groups Spoolman filaments; a multi-colour filament (coextruded, longitudinal) can be one.

**5. Plates (`plate-list`, `plate-detail`; M2b previews `plate-inbox`, `upload-confirm`).** Read-only plus
metadata (printer profile, tags, archive). The version table shows slot + filament profile + grams, never a
colour. A warning appears when a later version has a colour the earlier ones lacked.

**6. External services (`ext-services`, `ext-down`, `ext-empty`, `printer-spoolman-warning`).** An eighth tab
of Farm settings. One Spoolman; "Add a Spoolman" is disabled with the reason when one exists; a printer
table shows which Spoolman each printer uses; a printer on another one shows "uses another Spoolman" with a
warning on its page.

**7. Spool picker (replaces M3's placeholder "Change filament" and "Spool replaced").** Frames
`spool-picker`, `-confirm`, `-taken`, `-printing`, `-unknown`, `-many`, `-replaced`.
- Context line: the next plate's filament profile and printer profile.
- Search and filters: Material (default = the profile's, this time only), Maker, Colour, Spool state
  All / New / Started (a spool is new when nothing was used from it). Order default "started first".
- Linked spools first; the others marked "not linked" or "other material". Saving a link asks "this time
  only" (default) or "save the link" (needs the permission to map filaments).
- A spool on another printer is marked. Picking it asks to take it off that printer if idle, and is
  refused if that printer is printing from it.
- Many spools: quick colour chips, counts in group titles, a "found N of M" line with reset, bounded groups
  with "show more", the other group folded.
- There is no "By hand" tab on a farm with Spoolman; a manual filament exists only without Spoolman.

**8. Order form (`order-form`, `order-colours-*`, `order-preview-states`).**
- One colour rule per colour of a part. A rule has required Materials, a multi-select (PLA, PETG, ABS,
  TPU or "Any material"; "PLA" and "PLA Matte" may both suit, and sometimes the material does not
  matter; owner, after the review), then a compact mode switch: Any filament / Named colours /
  Close to a colour (hex with a tolerance, drawn as a live ΔE bar) / Exact filaments. A live preview
  lists the filaments the rule accepts, filtered by material. Mixing of spools is a toggle.
- Material is chosen per colour of a part. On the first colour block ONE button "Copy to all parts"
  (uk «Скопіювати у всі деталі») copies the whole rule to every other colour block; shown whenever the
  order has more than one colour block (owner, after the review; the frames drew it for a part with
  several colours).
- With exact filaments the material is theirs.

**9. Orders and batches (`orders-list`, `order-detail`, `batch-close`, `batch-close-open`).** An order page
shows progress, the colour rules and batches ascending: closed, complete (button "Close batch"), open
(required / spare / have / running / remaining per part, "Close anyway…" as a quiet action). Closing a
complete batch with extras asks what happens to them: "Back to stock" (preselected) or "In the box". Closing
an open batch says what is missing. The table column "Have" is «Маємо» (not «Є», which reads as a euro sign).

**10. Stock (`stock-page`, `stock-correct`, `stock-kits`, `stock-history`).** Lots per part and colour, with
who holds them. "Correct" needs a note and lands in the history. "Add kits" takes a product and a number of
kits and adds the parts of its BOM; the colour of those parts defaults to "Unknown" (so only orders that
accept any colour take them), or one colour for all.

**11. Stock is optional (`general-features`, `parts-list-nostock`, `batch-close-nostock`).** A switch "Stock"
in Farm settings > General > Features, next to "Print blocks". Off: no Stock menu item or page, no stock
columns or sections on parts, products and the part page, no "Add kits"; orders print every part new;
closing a batch asks nothing and the extras are not counted (never "in the box" for them). Recorded lots
and movements are kept and count again when the switch is turned on (my assumption, the owner did not
object).

## What the build must know

- **Spec changes the mockups imply.** A filament profile gets a printer profile (key = name + printer
  profile). A colour rule gets `materials` (required). A part's colours are named; the order's rules are per
  colour. An order has a rule per colour of a part, no quantity split by colour. The plate's slot has no
  colour; the version holds a map slot -> colour of the part.
- **The Stock switch** is a farm setting beside the print blocks one. It must hide every stock reading in the
  UI (menu, parts list columns, part and product pages, batch close question, "Add kits") and make the
  engine ignore stock when off (orders print everything). Rows stay.
- **Spool picker data:** it needs, per spool, the material, the filament link state, the printer it sits on,
  and whether anything was used. The list is searched and filtered on the server for 100 to 200 spools.
- **Not reviewed one by one with the owner:** `orders-list` (list layout and states), `stock-history`, the
  empty states of the catalog pages, the English text, and the phone (375) shots of most frames. They are
  built from the same components as the reviewed screens.
- **Design review:** the better-design review rules and the comprehension check were run on the order form
  and the picker (findings: many words on those two screens; the abbreviation "PLA" is not explained).
  `inspect-spacing` was NOT run (spacing checked by eye on the 1440 and 375 shots). On a phone the tab bar scrolls sideways and segmented controls fill the width.

## Frames

| Frame | What it shows |
|---|---|
| `parts-list-nostock` | Parts list with the stock feature switched off: no stock columns, no Stock in the menu |
| `nav` | Menu: Production heading with Orders, Stock, Catalog and Scheduler |
| `nav-phone` | Menu on a phone: the More page |
| `parts-list` | Parts list |
| `part-detail` | A part with two colours: colours, picture and stock |
| `part-detail-simple` | A part with one colour: no colour block, a way to add colours |
| `part-add-role` | A part with one colour gets a second one: name the first |
| `products-list` | Products list |
| `product-detail` | A product with BOM lines and per-line margins |
| `colours-named` | Named colours and their linked filaments |
| `colours-profiles` | Filament profiles: per printer profile, with filters, and the filaments linked to them |
| `colours-link` | Link Spoolman filaments to a profile: filters and several at once |
| `plate-list` | Plates list |
| `plate-detail` | A plate with its versions |
| `plate-inbox` | Plates (M2b flow): files that came from the slicer wait to be linked |
| `upload-confirm` | Confirming a file (M2b flow): new plate or the next version, slots read from the file |
| `ext-services` | External services: one Spoolman, a second one refused, printers checked |
| `ext-down` | External services: Spoolman cannot be reached |
| `ext-empty` | External services: no Spoolman yet |
| `printer-spoolman-warning` | Printer page: uses another Spoolman |
| `spool-picker` | Spool picker: linked spools first, the others after, marked |
| `spool-picker-confirm` | Spool picker: a not-linked spool asks to save the link or use it once |
| `spool-picker-taken` | Spool picker: a spool on another idle printer asks to take it off |
| `spool-picker-printing` | Spool picker: a spool another printer is printing from cannot be taken |
| `spool-picker-many` | Spool picker with 187 spools: quick colour filters, counts, bounded groups |
| `spool-picker-unknown` | Spool picker: a profile with no links at all |
| `spool-picker-replaced` | Spool replaced opens the same picker |
| `order-form` | Order form: named colours (the default), mixing off for the body |
| `order-colours-hex` | Colour rule by hex: tolerance 5 |
| `order-colours-hex-wide` | Colour rule by hex: tolerance moved to 15, a dark blue gets in |
| `order-colours-modes` | The other two modes: any filament and exact filaments |
| `order-colours-material` | Material PETG: the named colour black now accepts only the PETG filament |
| `order-preview-states` | The preview when Spoolman is down and when there is none |
| `orders-list` | Orders list |
| `order-detail` | An order with its batches |
| `batch-close` | Closing a complete batch: extras go back to stock (preselected) or into the box |
| `batch-close-open` | Closing a batch that is still open says what is missing |
| `general-features` | Farm settings, General: the Features section with Print blocks (on) and Stock (off); the menu has no Stock |
| `batch-close-nostock` | Closing a complete batch with the stock feature off: no question about extras |
| `stock-page` | Stock page: lots per part, corrections, add kits |
| `stock-correct` | Correcting a lot needs a note |
| `stock-kits` | Add kits: 10 spare cat wands adds three parts |
| `stock-history` | History of one part: every number is a sum of these |

## Strings

`strings.tsv` lists every string in the final frames, English first, Ukrainian second (formal «ви»).
