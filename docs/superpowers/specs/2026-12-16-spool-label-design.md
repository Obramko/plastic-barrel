# One label for a spool: design

Agreed with the owner on 2026-12-16. **[owner]** marks the owner's decisions, **[default]** the calls
made while writing this down.

## Why

The owner starts a plate by hand and the confirmation dialog says "PETG, Spoolman #1378, ≈ 728 g left".
It does not show the colour, so it is hard to tell which spool is loaded without walking to the
printer. Other screens show a spool in their own way, each with different fields. The web app writes the
spool number six different ways ("Spoolman №", "Spoolman #", "#", "Spool #", "Spool №", "Spool 1378"),
and the colour comes before the material on some screens and after it on others.

The owner wants to recognise a spool at a glance wherever it appears, by its colour, its maker and
its name.

## Goals

- One spool label used everywhere in the web app. **[owner]**
- The label always shows the colour as a swatch, with multi-colour filaments drawn as they are.
- A setting next to the Spoolman settings decides what the label says. **[owner]**
- The farm page tiles show the loaded spool. **[owner]**
- The Telegram bot names a spool the same way. **[owner]**

## Non-goals

- Texts that explain colour matching keep the farm's colour names, as in "Nothing in its queues fits
  its black PLA", the dispatcher's "nothing takes its black PLA" and the colour rules of rows and
  orders. They are about which colours an order
  accepts, not about one spool. **[default]**
- No per-person or per-printer setting. The label is the same for everyone on the farm. **[default]**
- Spoolman's lot number, location and extra fields stay unread.

## What a label holds

A label has two lines next to a colour swatch.

**First line**, chosen by the setting "First line" **[owner]**:

- **Filament name** (default **[owner]**): the filament's name as Spoolman has it, such as
  "Whiskers Red PETG". If the name does not contain the material (case ignored), the material is
  appended after a space: a filament "Whiskers Red" of PETG reads "Whiskers Red PETG". **[default]**
- **Farm colour name**: the material and the farm's named colour, such as "PETG, red". A filament with
  no named colour falls back to the filament name, as above.

A spool whose Spoolman gives no filament name, for example a printer on another Spoolman whose
filament has an empty name, reads as material and colour name when the farm has one, else the material
alone. **[default]**

A filament entered by hand has no Spoolman data. Its first line is the material and the words typed
for the colour, "PETG, orange", in both modes. **[default]**

**Second line**, its fields chosen by three checkboxes of the same setting **[owner]**, joined with
" · ":

| Field | Default | Example |
|---|---|---|
| Maker (Spoolman's vendor) | on | Meow Filaments |
| Spool number in Spoolman | on | №1378 |
| Spool comment from Spoolman | off | dried 12.12 |

How much is left always ends the line when the screen shows it, as "≈ 728 g left". **[owner]**
A field with no value is left out, never shown as a dash. A hand-entered filament shows "Entered by
hand" in place of the Spoolman fields. **[default]**

The number is written "№1378" in both languages, everywhere in the label and in sentences that name a
spool. **[default]**

**Swatch**: a disc of the filament's colour. A multi-colour filament is drawn as the printer page does
today: slices for a coextruded filament, rings for one that changes along its length. A spool with no
colour code shows an empty ring. A hand-entered filament has words, not a code, so it shows the empty
ring. **[default]**

## Two sizes

- **Line**: swatch 28 px and both lines, for dialogs and lists. **[default]**
- **Tile**: a 16 px swatch and the first line alone in `text-meta`, under the state on a farm-page
  tile. The rest is on the printer page. **[owner]**

The printer page's Filament panel keeps its grams meter and its warnings. Its title becomes the label
line.

## On a phone

At 390 px the label shows the same fields as on a computer. **[owner]** The second line wraps
between whole fields, so "№1378" or "≈ 728 g left" never breaks in the middle. In the start dialog the
"Other spool" button goes to its own full-width row under the label. **[default]**

## The setting

On Farm settings > External services, inside the Spoolman section, under the Spoolman card: a part
"How to show a spool". **[owner]**

- "First line": a segmented control, "Filament name" | "Farm colour name", with a line explaining
  both and their example.
- "Second line": three checkboxes, Maker, Spool number in Spoolman, Spool comment from Spoolman, and
  the line "How much is left is always shown."
- An example: the label of a spool loaded on one of the farm's printers right now, redrawn as the
  choices change. With no spool loaded anywhere, a labelled illustration with a cat-toy filament.
- The part shows only while the farm has a Spoolman. Without one, every spool is entered by hand and
  nothing here applies. **[default]**

Four farm-level settings, saved like the other farm settings, need no migration **[default]**:
`spoolTitle` (`filament` | `colourName`, default `filament`), `spoolShowVendor` (`on`),
`spoolShowNumber` (`on`), `spoolShowComment` (`off`). Only someone who may change farm settings can
change them.

## Where the label goes

Web, line size:

- the start dialog, the filament of a single-tool printer and each tool of a multi-tool one;
- the printer page's Filament panel, on a computer, a phone and the kiosk;
- the spool chooser ("Other spool", "Choose a spool", "Spool replaced", "Change filament");
- the printer's spool history;
- the scheduler's start confirmation (this also fixes a hand-entered colour drawn as `#orange`).

Web, as text (the first line, and "№" where a number is named):

- the farm table views and the printer condition table;
- the printer chooser and "Plates into queue", which show a printer's spool next to its state;
- sentences that name a spool: the unlink dialog, the warning that a spool was archived in Spoolman,
  the pause filament change line, "not linked to the file's profile".

Web, tile size: the farm page tiles of the card styles.

Bot (Telegram, and Google Chat, which shares the same texts) **[owner]**:

- the start confirmation: "Confirm the start on Whiskers: Whiskers Red PETG · Meow Filaments · №1378";
- the visit message's "Take" line names a filament, not a spool, so it takes the first line and the
  maker, never the number or the comment: "Take: Whiskers Red PETG · Meow Filaments, 2 spools".
  **[default]**

## Data

The label is computed in one place, `@plastic-barrel/core`, from the spool's facts and the four
settings. It gives language-free parts: the first line, the maker, the number and the comment. The
web app adds the translated words ("№", "≈ … g left", "Entered by hand"). The server builds the same
parts for the bot, which joins them.

The facts a label needs:

- **A printer's loaded spool.** The adapter already fetches the whole spool from Moonraker's Spoolman
  proxy and reads only the material and the colour. It reads the filament name, the vendor's name,
  the multi-colour codes and kind, and the spool comment from the same answer. They flow to the printer
  view and the start preview. No new request. **[default]**
- **Spools in the farm's Spoolman** (chooser, history). The filament list already has the name, the
  vendor and the multi-colour codes. The spool list also reads the spool comment. **[default]**
- **The farm's colour names.** The web app reads them once from the filaments list it already uses,
  and only when the first line is "Farm colour name". The server uses the colour names it already
  loads for the bot. **[default]**

## Approaches

1. **One label computed in core, drawn by one web component (chosen).** The adapter reads the extra
   fields from the answer it already gets. The web and the bot share the rule for what the label says.
   This needs a few more fields on the spool views.
2. **The web app joins each spool with the farm's filament list**, as the printer page does today. This
   adds no fields to the API, but it fails for a printer on another Spoolman, and the bot would need a
   second copy of the rule. Dropped.
3. **Only the start dialog.** The cheapest, but the owner chose one label everywhere. Dropped.

## Left to the builder

- Component and file names, and how the shared swatch replaces `SpoolDisc` and the multi-colour helpers
  that the production screens duplicate.
- Long names: the first line wraps. A 60-character filament name must not push the "Other spool"
  button off the dialog or widen a tile.
