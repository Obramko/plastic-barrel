# Links for a new filament profile: design

Written on 2026-12-22 from the owner's backlog, without a design interview. The owner decided that the
farm proposes and a person confirms, and that no AI takes part; every other call is a default made here.

## Why

A sliced file names its filament profile, and the farm adds a profile it has not seen. The new one is
linked to no Spoolman filament, so the scheduler cannot tell whether the loaded spool suits it: it picks
the plate and waits for a person. On a farm that calibrates a filament and saves the preset under a new
date this happens a few times a month. "Tabby PETG 15 December" follows "Tabby PETG 18 September", and the
same filaments belong to both, yet someone has to find that out and link them one by one.

## What the farm proposes

For a profile with no links, the farm looks among the profiles that

- belong to the same printer profile,
- have the same material (without regard to case), and
- have links,

and takes the one whose name is closest. It proposes all of that profile's links.

**Closest name.** The words of both names are compared, in lower case. Words that say nothing about the
filament are left out: those that begin with a digit (dates, nozzle sizes, temperatures), month names in
English and Ukrainian, `mm`, `nozzle` and the words of the material. The likeness is twice the number of
words in common over the number of words in both, and it has to be at least 0.6. Two names with no words
left are alike. Of equally close profiles the newest wins, as its links are the latest a person confirmed.

| New profile | Earlier profile | Words | Likeness |
|---|---|---|---|
| Tabby PETG 15 December | Tabby PETG 18 September | tabby / tabby | 1, proposed |
| Tabby Matte PETG | Tabby PETG | tabby matte / tabby | 0.67, proposed |
| Tabby Matte PETG | Tabby Silk PETG | tabby matte / tabby silk | 0.5, not proposed |
| Whiskers PETG December | Tabby PETG December | whiskers / tabby | 0, not proposed |

A filament that Spoolman no longer lists is left out while the farm has Spoolman's list; a proposal with no
filament left is none.

Nothing is stored. The proposal is worked out when it is shown, so it follows the links as they change and
goes away with the first link a person makes.

## Where a person confirms

**Where the start waits.** The dialog **Confirm the start on Luna** gets a choice when a slot's profile has a
proposal that holds the loaded filament, for people with `filaments.map`:

- **Link as Tabby PETG 18 September**: "Links Tabby Black and Tabby Orange. Later starts need no
  confirmation." Chosen from the start.
- **This time only**: "The profile stays without links."

The button reads **Link and start** or **Confirm start** to match. The dialog names the filaments, and one
press does both. The request carries the links the person saw, so a proposal that changed meanwhile links
nothing else.

When the loaded filament is not in the proposal, the dialog offers no links and warns: "Tabby PETG 18
September, the closest earlier profile, prints with Tabby Black and Tabby Orange. The loaded spool is not one
of them." This is the case where a start could print with the wrong filament, so everyone sees the warning,
with or without `filaments.map`.

**Filaments → Filament profiles.** The card of a profile without links shows "The same filaments as Tabby PETG 18
September?" with the filaments and a button **Link these 2 filaments**. **Link filaments** stays beside it.

## API

- `GET /api/filament-profiles/link-suggestions` (any signed-in person): a list of
  `{ filamentProfileId, from: { id, name }, filamentIds }`.
- A decision's `unmappedSlots` get an optional `suggestion`, `{ from: { id, name }, filamentIds }` or null.
  It is optional because the decision log keeps older entries.
- `POST /api/printers/{id}/start-confirmation` takes `links: [{ filamentProfileId, filamentIds }]`, with
  `filaments.map`. A profile that is not one of the waiting plate's profiles without links answers 400
  `invalid_request`.

## Not in this change

- The chat bot keeps **This time only** and **Save this compatibility**, which links the loaded filament
  alone.
- The start dialog of a print by hand keeps **Save the link**, also for the loaded filament alone.
- A profile that already has links gets no proposal, even when the earlier one has more: someone may have
  linked fewer on purpose.
