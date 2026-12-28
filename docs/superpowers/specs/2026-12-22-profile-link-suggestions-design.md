# Links for a new filament profile: design

Written on 2026-12-22 from the owner's backlog, without a design interview. The owner decided that the
farm proposes and a person confirms, and that no AI takes part; every other call is a default made here.

Changed later the same day, after two questions to the owner: the chat bot and the start dialog of a print
by hand link the same filaments as the confirmation in the app. Before, both linked the loaded filament
alone.

Changed on 2026-12-28 by the owner: a plate with such a profile no longer stops its printer, which goes on
with the rest of the queue (rethink spec {6.5b}). The proposal stays a hint for people: the farm links and
starts nothing by it.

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

When the loaded filament is not in the proposal, the dialog warns: "Tabby PETG 18 September, the closest
earlier profile, prints with Tabby Black and Tabby Orange. The loaded spool is not one of them." This is the
case where a start could print with the wrong filament, so everyone sees the warning, with or without
`filaments.map`. People with `filaments.map` can still link the loaded filament alone ("Link Tabby White")
or start this time only, and this time only is chosen from the start.

**In the chat bot.** `/confirm` says under the start what its button **Save this compatibility** links:

| What is loaded | The line | What the button links |
|---|---|---|
| Black, one of the proposal | "Save this compatibility" links Tabby Black and Tabby Orange, as Tabby PETG 18 September. | both |
| White, not one of them | Tabby PETG 18 September, the closest earlier profile, prints with Tabby Black and Tabby Orange; the printer holds Tabby White. The button links Tabby White alone. | white |
| Any, without a proposal | none | the loaded one |

The answer to the press names the filaments that were linked. The button links what the message showed: the
server takes the proposal it worked out when the start began to wait, which the list in the chat reads too.
**[owner: as the app does, and a warning with the loaded filament alone when it is not among them]**

**A print started by hand.** The start dialog warns "PETG is not linked to Tabby PETG 15 December, the
file's profile." When that profile has no links and the loaded filament is in its proposal, **Save the link**
becomes **Link as Tabby PETG 18 September** with the names of the filaments, and links all of them. When the
loaded filament is not in the proposal, the dialog adds the warning about the closest earlier profile, and
**Save the link** links the loaded one. The same holds for a profile that already has links and for one
without a proposal. **This time only** stays the choice from the start. On a printer with a spool per tool each
slot is judged by the spool of its tool. **[owner: the same in all three places]**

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
- The same route's `saveCompatibility` links the whole proposal of a profile when the loaded filament is in
  it, and the loaded filament alone otherwise. `linked` in the answer gets `filamentName`.
- A `suggestion` gets `filaments: [{ id, name }]`, optional for the same reason, so that a client without
  the filament list can name them.
- `POST /api/printers/{id}/print` takes `spool.links`, of the same shape and with the same permission. A
  profile that the version does not use, or that has links, answers 400 `invalid_request` and nothing starts.
  `spool.save` keeps linking the loaded filament.

## Not in this change

- A profile that already has links gets no proposal, even when the earlier one has more: someone may have
  linked fewer on purpose.
- The spool picker's own question about a link still concerns the one spool a person picked in it.
